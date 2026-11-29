// Cloudflare Worker: GET /YYYY-MM-DD returns that day's Connections puzzle JSON from NYT,
// with a CORS header so the companion page can read it. Nothing is stored.
const ALLOWED = ['https://davidhopkins.github.io', 'http://localhost:8765'];

export default {
  async fetch(req) {
    const date = new URL(req.url).pathname.slice(1);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return new Response('Use /YYYY-MM-DD', { status: 400 });
    const r = await fetch(`https://www.nytimes.com/svc/connections/v2/${date}.json`, { cf: { cacheTtl: 3600 } });
    const origin = req.headers.get('Origin');
    const headers = { 'Content-Type': 'application/json', Vary: 'Origin' };
    if (ALLOWED.includes(origin)) headers['Access-Control-Allow-Origin'] = origin;
    return new Response(r.body, { status: r.status, headers });
  },
};
