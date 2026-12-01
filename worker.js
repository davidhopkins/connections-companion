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

async function companionUrl() {
  const r = await fetch('https://www.nytimes.com/games/connections', {
    cf: { cacheTtl: 900 },
  });
  if (!r.ok) throw new Error(`Connections page returned ${r.status}`);
  const page = await r.text();

  for (const match of page.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const label = match[2].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!/Connections Companions/i.test(label)) continue;

    const url = new URL(match[1].replace(/&amp;/g, '&'), 'https://www.nytimes.com');
    if (url.protocol !== 'https:' || url.hostname !== 'www.nytimes.com') {
      throw new Error('Unexpected companion link host');
    }
    return url.href;
  }
  throw new Error('Could not find the Connections Companions link');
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
  const [puzzle, articleUrl] = await Promise.all([fetchPuzzle(date), companionUrl()]);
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
