// Dev-server helper for the GeoGuessr practice maps (map-making.app).
// The API key stays on this machine: put it in .env.local (git-ignored), never in the page:
//   MMA_API_KEY=…           map-making.app → Settings → API keys
//   MMA_BASE_MAP=434217     「市区町村」: one location per municipality, tagged [都道府県, 名前, code]
//   MMA_PRACTICE_MAP=528095 「日本geo 練習」: rewritten with the places you pick in 学習
import { defineConfig, loadEnv } from 'vite';

const API = 'https://map-making.app/api';

function mapMaking(env) {
  const key = env.MMA_API_KEY;
  const base = env.MMA_BASE_MAP;
  const practice = env.MMA_PRACTICE_MAP;
  const call = async (path, init = {}) => {
    const r = await fetch(API + path, { ...init, headers: { Authorization: 'API ' + key, 'content-type': 'application/json', ...(init.headers ?? {}) } });
    if (!r.ok) throw new Error(`map-making.app ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return r.json();
  };
  /** Base-map locations for these municipality codes (a location's code is one of its tags). */
  const pick = async (codes) => {
    const want = new Set(codes);
    const all = await call(`/maps/${base}/locations`);
    const found = all.filter((l) => l.tags.some((t) => want.has(t)));
    const have = new Set(found.flatMap((l) => l.tags));
    return { found, missing: codes.filter((c) => !have.has(c)) };
  };
  const body = (req) => new Promise((res, rej) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => { try { res(JSON.parse(s || '{}')); } catch (e) { rej(e); } });
  });
  const send = (res, code, data) => {
    res.statusCode = code;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(data));
  };

  return {
    name: 'map-making-app',
    configureServer(server) {
      server.middlewares.use('/api/mma', async (req, res) => {
        try {
          if (req.url === '/status') return send(res, 200, { enabled: !!(key && base && practice), practiceUrl: `https://map-making.app/maps/${practice}` });
          if (!key || !base || !practice) return send(res, 503, { error: 'MMA_API_KEY / MMA_BASE_MAP / MMA_PRACTICE_MAP are not set in .env.local' });
          if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
          const { codes = [], name = '日本geo 練習' } = await body(req);
          const { found, missing } = await pick(codes);
          if (req.url === '/practice') {
            // replace everything in the practice map with copies of the picked base locations
            const old = await call(`/maps/${practice}/locations`);
            const create = found.map((l, i) => ({ id: -(i + 1), location: l.location, panoId: l.panoId, heading: l.heading, pitch: l.pitch, zoom: l.zoom, tags: l.tags, flags: l.flags }));
            await call(`/maps/${practice}/locations`, { method: 'POST', body: JSON.stringify({ edits: [{ action: { type: 4 }, create, remove: old.map((l) => l.id) }] }) });
            return send(res, 200, { count: create.length, missing, url: `https://map-making.app/maps/${practice}` });
          }
          if (req.url === '/geoguessr') {
            // GeoGuessr map maker → Import: { name, customCoordinates }
            const customCoordinates = found.map((l) => ({
              lat: l.location.lat, lng: l.location.lng, heading: l.heading ?? 0, pitch: l.pitch ?? 0, zoom: l.zoom ?? 0,
              panoId: l.panoId ?? null, countryCode: 'jp', stateCode: null, extra: { tags: l.tags },
            }));
            return send(res, 200, { name, customCoordinates, missing });
          }
          send(res, 404, { error: 'unknown endpoint' });
        } catch (e) {
          send(res, 502, { error: String(e.message ?? e) });
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => ({
  base: './', // relative asset paths: works at the site root and under GitHub Pages' /<repo>/
  // font files stay files: inlined, all their small subsets would sit in the CSS every visitor waits for
  build: { assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined) },
  plugins: [mapMaking(loadEnv(mode, process.cwd(), ''))],
}));
