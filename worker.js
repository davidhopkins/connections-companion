// Cloudflare Worker routes:
//   GET /YYYY-MM-DD       returns that day's Connections puzzle JSON from NYT
//   GET /hints/YYYY-MM-DD returns the four color-coded hints from the companion page
const ALLOWED = ['https://davidhopkins.github.io', 'http://localhost:8765'];
const COLORS = ['yellow', 'green', 'blue', 'purple'];
const COLOR_MARKERS = ['🟨', '🟩', '🟦', '🟪'];

function response(body, status, origin) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
  if (ALLOWED.includes(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers });
}

function validDate(date) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) &&
    new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
}

async function fetchPuzzle(date) {
  const r = await fetch(`https://www.nytimes.com/svc/connections/v2/${date}.json`, {
    cf: { cacheTtl: 3600 },
  });
  if (!r.ok) throw new Error(`Puzzle service returned ${r.status}`);
  const puzzle = await r.json();
  if (puzzle.print_date !== date || !Array.isArray(puzzle.categories)) {
    throw new Error('Puzzle data did not match the requested date');
  }
  return puzzle;
}

function companionUrl(date) {
  // The live game constructs this link in client-side JavaScript, so it is not
  // present in the static HTML a Worker fetches. Mirror its date/number scheme.
  const puzzleDate = new Date(`${date}T00:00:00Z`);
  const launchDate = Date.UTC(2023, 5, 12);
  const puzzleTime = Date.UTC(
    puzzleDate.getUTCFullYear(),
    puzzleDate.getUTCMonth(),
    puzzleDate.getUTCDate(),
  );
  const puzzleNumber = Math.round((puzzleTime - launchDate) / 86400000) + 1;

  if (date < '2023-06-12') {
    throw new Error('NYT has no Connections companion article for this date');
  }
  if (puzzleNumber < 1) throw new Error('No Connections companion article for this date');

  // NYT's URL helper uses same-day URLs through May 22, 2024, then returns to
  // previous-day URLs. Dec 2, 2024 is a one-day exception. May 22 is unnumbered.
  const sameDay = date <= '2024-05-22' || date === '2024-12-02';
  const articleTime = puzzleTime + (sameDay ? 0 : -86400000);
  const numberedArticle = date !== '2024-05-22';
  // The Oct 16, 2023 puzzle has no companion page.
  if (articleTime === Date.UTC(2023, 9, 16)) {
    throw new Error('NYT has no Connections companion article for this date');
  }
  const articleDate = new Date(articleTime);
  const year = articleDate.getUTCFullYear();
  const month = String(articleDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(articleDate.getUTCDate()).padStart(2, '0');
  const suffix = numberedArticle ? `-${puzzleNumber}` : '';
  return `https://www.nytimes.com/${year}/${month}/${day}/crosswords/connections-companion${suffix}.html`;
}

function parseHints(html, puzzle) {
  const cards = new Map();
  for (const category of puzzle.categories) {
    for (const card of category.cards || []) {
      cards.set(String(card.content).toLocaleUpperCase(), category.title);
    }
  }

  const answers = new Map();
  // NYT stores each reveal as an escaped JSON string in its article data. Decode
  // those values instead of relying on presentation-specific HTML class names.
  for (const match of html.matchAll(/"data":"((?:\\.|[^"\\])*)"/g)) {
    let block;
    try {
      block = JSON.parse(JSON.parse(`"${match[1]}"`));
    } catch {
      continue;
    }
    if (block?.type !== 'ExperimentalBlock_Reveal' || !block.answer || !block.clue) continue;

    const colorIndex = COLOR_MARKERS.findIndex(marker => block.clue.includes(marker));
    if (colorIndex < 0) continue;
    const answer = String(block.answer).trim().toLocaleUpperCase();
    const category = cards.get(answer);
    if (!category) throw new Error(`Hint answer ${answer} is not in the requested puzzle`);
    answers.set(COLORS[colorIndex], { color: COLORS[colorIndex], answer, category });
  }

  const result = COLORS.map(color => answers.get(color));
  if (result.some(answer => !answer) || new Set(result.map(answer => answer.answer)).size !== 4) {
    throw new Error('The companion article did not provide four distinct color hints for this puzzle');
  }
  return result;
}

async function getHints(date) {
  const articleUrl = companionUrl(date);
  const puzzle = await fetchPuzzle(date);
  const r = await fetch(articleUrl, { cf: { cacheTtl: 900 } });
  if (!r.ok) throw new Error(`Companion article returned ${r.status}`);
  const answers = parseHints(await r.text(), puzzle);
  return { date, articleUrl, answers };
}

export default {
  async fetch(req) {
    const origin = req.headers.get('Origin');
    const pathname = new URL(req.url).pathname;
    if (req.method === 'OPTIONS') return response({}, 204, origin);

    const hintsMatch = pathname.match(/^\/hints\/(.+)$/);
    const date = hintsMatch ? hintsMatch[1] : pathname.slice(1);
    if (!validDate(date)) {
      return response({ error: 'Use /YYYY-MM-DD or /hints/YYYY-MM-DD' }, 400, origin);
    }

    try {
      if (hintsMatch) return response(await getHints(date), 200, origin);
      const puzzle = await fetchPuzzle(date);
      return response(puzzle, 200, origin);
    } catch (error) {
      return response({ error: error.message || 'Unable to load Connections data' }, 502, origin);
    }
  },
};
