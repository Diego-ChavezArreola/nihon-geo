// ja.wikipedia summaries + photos for the map layers (mountains, volcanoes, Shinkansen stations and lines), all
// matched automatically: each point is looked up by ja.wikipedia geosearch around its coordinates and the article
// whose title is its name (「富士山」, 「新横浜駅」, 「御嶽山 (長野県・岐阜県)」…) is taken; failing that, a direct
// title lookup whose article lies within 8 km. Nothing is written by hand. Places without an article keep their
// card (name, height…) without a summary.
// Usage: node scripts/fetch-layer-wiki.mjs <work dir>      (WIKI_CONTACT / WIKIMEDIA_CONTACT adds a contact to the UA)
// Output: public/data/layers/wiki.json  { key: { t: title, s: summary, m: [{ p, w, h, c? }] } }
//   keys: h:<pref> 最高地点 · p:<name>@<x>,<y> 山 · v:<no> 火山 · s:<name> 駅 · l:<line> 新幹線
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = process.argv[2];
if (!work) throw new Error('usage: node scripts/fetch-layer-wiki.mjs <work dir>');
fs.mkdirSync(work, { recursive: true });
const contact = process.env.WIKI_CONTACT || process.env.WIKIMEDIA_CONTACT;
const UA = `NihonGeoGame/1.0 (personal geography study app${contact ? '; ' + contact : ''})`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cachePath = path.join(work, 'layerwiki.cache.json');
const cache = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, 'utf8')) : {};
for (const k of ['geo', 'direct', 'ext', 'lists', 'info']) cache[k] ??= {};
const saveCache = () => fs.writeFileSync(cachePath, JSON.stringify(cache));

async function get(url) {
  for (let i = 0; i < 6; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, 'Api-User-Agent': UA } });
      if (r.ok) return r.json();
      if (r.status === 404) return null;
      if (r.status === 429) console.warn('429 – backing off');
    } catch {}
    await sleep(1500 * (i + 1) ** 2);
  }
  throw new Error('failed ' + url);
}
const api = (params) => {
  const u = new URL('https://ja.wikipedia.org/w/api.php');
  Object.entries({ action: 'query', format: 'json', formatversion: '2', ...params }).forEach(([k, v]) => u.searchParams.set(k, v));
  return get(u);
};
async function pool(items, n, fn) {
  let i = 0, done = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) {
      const it = items[i++];
      await fn(it);
      if (++done % 100 === 0) { process.stdout.write(`\r${done}/${items.length}`); saveCache(); }
    }
  }));
  process.stdout.write(`\r${done}/${items.length}\n`);
  saveCache();
}

// ---------------------------------------------------------------- LCC → lon/lat (inverse of build-layers.mjs)
const A = 6378137, F = 1 / 298.257223563, E = Math.sqrt(2 * F - F * F);
const rad = Math.PI / 180;
const mF = (p) => Math.cos(p) / Math.sqrt(1 - E * E * Math.sin(p) ** 2);
const tF = (p) => Math.tan(Math.PI / 4 - p / 2) / ((1 - E * Math.sin(p)) / (1 + E * Math.sin(p))) ** (E / 2);
const p1 = 30 * rad, p2 = 42 * rad, p0 = 36 * rad, l0 = 137 * rad;
const N = (Math.log(mF(p1)) - Math.log(mF(p2))) / (Math.log(tF(p1)) - Math.log(tF(p2)));
const FF = mF(p1) / (N * tF(p1) ** N);
const R0 = A * FF * tF(p0) ** N;
function unlcc(x, y) {
  const dy = R0 - y, r = Math.hypot(x, dy), th = Math.atan2(x, dy);
  const t = (r / (A * FF)) ** (1 / N);
  let phi = Math.PI / 2 - 2 * Math.atan(t);
  for (let i = 0; i < 8; i++) phi = Math.PI / 2 - 2 * Math.atan(t * ((1 - E * Math.sin(phi)) / (1 + E * Math.sin(phi))) ** (E / 2));
  return [(th / N + l0) / rad, phi / rad];
}

// ---------------------------------------------------------------- targets
const peaks = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/layers/peaks.json'), 'utf8'));
const rail = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/layers/rail.json'), 'utf8'));
const targets = []; // { key, names: string[], lon, lat, r, kind }
const at = (o, unit) => unlcc(o.x * unit, o.y * unit);
/** 大雪山＜旭岳＞ → 旭岳, 大雪山; 八甲田山（大岳） → 八甲田山, 大岳 */
const variants = (name) => {
  const inner = [...name.matchAll(/[＜（(]([^＞）)]+)[＞）)]/g)].map((m) => m[1]);
  const outer = name.replace(/[＜（(][^＞）)]*[＞）)]/g, '').trim();
  return [...new Set([...inner.flatMap((s) => s.split(/[・、]/)), outer, name].filter(Boolean))];
};
for (const h of peaks.high) { const [lon, lat] = at(h, peaks.unit); targets.push({ key: 'h:' + h.pref, names: variants(h.name), lon, lat, r: 4000, kind: 'mtn' }); }
for (const p of peaks.peaks) { const [lon, lat] = at(p, peaks.unit); targets.push({ key: `p:${p.name}@${p.x},${p.y}`, names: variants(p.name), lon, lat, r: 3000, kind: 'mtn' }); }
for (const v of peaks.volcanoes) { const [lon, lat] = at(v, peaks.unit); targets.push({ key: 'v:' + v.no, names: variants(v.name), lon, lat, r: 6000, kind: 'mtn' }); }
for (const s of rail.stations) { const [lon, lat] = at(s, rail.unit); targets.push({ key: 's:' + s.name, names: [s.name + '駅'], lon, lat, r: 1500, kind: 'stn' }); }
const lines = [...new Set(rail.shinkansen.map((s) => s.line))];
{ // sanity: 富士山 should come out near 138.73, 35.36
  const fuji = targets.find((t) => t.names.includes('富士山'));
  if (fuji && (Math.abs(fuji.lon - 138.73) > 0.05 || Math.abs(fuji.lat - 35.36) > 0.05)) throw new Error(`inverse projection off: ${fuji.lon} ${fuji.lat}`);
}
console.log('targets', targets.length, '+ lines', lines.length);

// ---------------------------------------------------------------- 1) geosearch around each point
const base = (t) => t.replace(/\s*[（(].*?[)）]\s*$/, '').trim();
await pool(targets.filter((t) => !cache.geo[t.key]), 4, async (t) => {
  const j = await api({ list: 'geosearch', gscoord: `${t.lat.toFixed(5)}|${t.lon.toFixed(5)}`, gsradius: String(Math.min(10000, t.r)), gslimit: '100', gsnamespace: '0' });
  cache.geo[t.key] = (j?.query?.geosearch ?? []).map((g) => [g.title, Math.round(g.dist)]);
  await sleep(80);
});
const match = new Map(); // key -> title
for (const t of targets) {
  const cands = cache.geo[t.key] ?? [];
  for (const n of t.names) {
    const hit = cands.filter(([title]) => base(title) === n || title === n).sort((a, b) => a[1] - b[1])[0];
    if (hit) { match.set(t.key, hit[0]); break; }
  }
}
console.log('geosearch matched', match.size, 'of', targets.length);

// ---------------------------------------------------------------- 2) direct titles for the rest (and the lines)
const direct = [...new Set([
  ...targets.filter((t) => !match.has(t.key)).flatMap((t) => t.names),
  ...lines,
])].filter((n) => !(n in cache.direct));
for (let i = 0; i < direct.length; i += 50) {
  const chunk = direct.slice(i, i + 50);
  const j = await api({ titles: chunk.join('|'), redirects: '1', prop: 'coordinates|pageprops', ppprop: 'disambiguation', coprimary: 'primary' });
  const redir = Object.fromEntries([...(j?.query?.normalized ?? []), ...(j?.query?.redirects ?? [])].map((r) => [r.from, r.to]));
  const pages = Object.fromEntries((j?.query?.pages ?? []).map((p) => [p.title, p]));
  for (const n of chunk) {
    let tt = n; for (let k = 0; k < 3 && redir[tt]; k++) tt = redir[tt];
    const p = pages[tt];
    cache.direct[n] = !p || p.missing || p.pageprops?.disambiguation !== undefined ? null : { t: p.title, c: p.coordinates?.[0] ? [p.coordinates[0].lon, p.coordinates[0].lat] : null };
  }
  await sleep(150);
}
saveCache();
const km = (a, b) => Math.hypot((a[0] - b[0]) * 111 * Math.cos(b[1] * rad), (a[1] - b[1]) * 111);
for (const t of targets) {
  if (match.has(t.key)) continue;
  for (const n of t.names) {
    const d = cache.direct[n];
    if (d && d.c && km(d.c, [t.lon, t.lat]) < 8) { match.set(t.key, d.t); break; }
  }
}
for (const l of lines) if (cache.direct[l]) match.set('l:' + l, cache.direct[l].t);
console.log('matched in all', match.size, 'of', targets.length + lines.length);

// ---------------------------------------------------------------- 3) intro text
const clean = (s) => {
  const t = (s || '').replace(/\s+/g, ' ').replace(/（[^（）]*(?:（[^（）]*）[^（）]*)*）/, (m) => (m.length > 40 ? '' : m)).trim();
  if (t.length <= 230) return t;
  const cut = t.slice(0, 230);
  const i = cut.lastIndexOf('。');
  return i > 60 ? cut.slice(0, i + 1) : cut + '…';
};
const titles = [...new Set(match.values())];
const needExt = titles.filter((t) => !(t in cache.ext));
for (let i = 0; i < needExt.length; i += 20) {
  const chunk = needExt.slice(i, i + 20);
  const j = await api({ titles: chunk.join('|'), redirects: '1', prop: 'extracts', exintro: '1', explaintext: '1', exlimit: 'max' });
  const redir = Object.fromEntries([...(j?.query?.normalized ?? []), ...(j?.query?.redirects ?? [])].map((r) => [r.to, r.from]));
  for (const p of j?.query?.pages ?? []) cache.ext[redir[p.title] ?? p.title] = p.extract ?? '';
  for (const t of chunk) cache.ext[t] ??= '';
  await sleep(150);
}
saveCache();

// ---------------------------------------------------------------- 4) photos (same filters as fetch-media.mjs)
const SKIP = /\.(svg|gif|tiff?|pdf|webm|ogv|ogg|oga|djvu|mid|mp3|wav)$/i;
const NOT_PHOTO = /(map|地図|位置|locat|locator|relief|地形図|陰影|demograph|flag|旗|emblem|章|symbol|logo|ロゴ|seal|coat_of_arms|chart|graph|気候|climate|diagram|route|路線図|配線|icon|wiki|commons|question_book|ambox|disambig|no_?image|signature|署名|_mark\b|mark_of|marker|図$|時刻表|timetable)/i;
console.log('media-list for', titles.filter((t) => !cache.lists[t]).length, 'pages');
await pool(titles.filter((t) => !cache.lists[t]), 4, async (t) => {
  const j = await get(`https://ja.wikipedia.org/api/rest_v1/page/media-list/${encodeURIComponent(t.replace(/ /g, '_'))}`).catch(() => null);
  cache.lists[t] = (j?.items ?? []).filter((it) => it.type === 'image' && typeof it.title === 'string').map((it) => ({
    f: it.title.replace(/^(ファイル|File|画像):/, ''),
    c: (it.caption?.text ?? '').replace(/\s+/g, ' ').trim(),
  }));
  await sleep(100);
});
const MAX = 5;
const picks = {};
const need = new Set();
for (const t of titles) {
  const seen = new Set();
  picks[t] = (cache.lists[t] ?? []).filter((x) => !SKIP.test(x.f) && !NOT_PHOTO.test(x.f) && !/位置|地図|旗|章|路線図/.test(x.c) && !seen.has(x.f) && seen.add(x.f)).slice(0, MAX + 3);
  for (const p of picks[t]) if (!cache.info[p.f]) need.add(p.f);
}
const files = [...need];
console.log('imageinfo for', files.length, 'files');
const batches = [];
for (let i = 0; i < files.length; i += 50) batches.push(files.slice(i, i + 50));
await pool(batches, 2, async (b) => {
  const j = await api({ prop: 'imageinfo', iiprop: 'url|size|mime', titles: b.map((f) => 'File:' + f).join('|') });
  const norm = Object.fromEntries((j?.query?.normalized ?? []).map((n) => [n.to, n.from]));
  for (const p of j?.query?.pages ?? []) {
    const ii = p.imageinfo?.[0];
    const from = (norm[p.title] ?? p.title).replace(/^(File|ファイル):/, '');
    cache.info[from] = ii ? { p: ii.url.split('?')[0].replace('https://upload.wikimedia.org/wikipedia/', ''), w: ii.width, h: ii.height, m: ii.mime } : { bad: 1 };
  }
  for (const f of b) cache.info[f] ??= { bad: 1 };
  await sleep(200);
});

// ---------------------------------------------------------------- output
const out = {};
let nSum = 0, nImg = 0;
for (const [key, t] of match) {
  const imgs = [];
  for (const p of picks[t] ?? []) {
    const ii = cache.info[p.f.replace(/_/g, ' ')] ?? cache.info[p.f];
    if (!ii || ii.bad || !/jpeg|png|webp/.test(ii.m) || ii.w < 320 || ii.h < 200 || ii.w / ii.h > 3.2) continue;
    imgs.push({ p: ii.p, w: ii.w, h: ii.h, ...(p.c && p.c.length < 70 ? { c: p.c } : {}) });
    if (imgs.length >= MAX) break;
  }
  const s = clean(cache.ext[t]);
  out[key] = { t, ...(s ? { s } : {}), ...(imgs.length ? { m: imgs } : {}) };
  if (s) nSum++;
  nImg += imgs.length;
}
fs.writeFileSync(path.join(ROOT, 'public/data/layers/wiki.json'), JSON.stringify(out));
const by = (pre) => [...match.keys()].filter((k) => k.startsWith(pre)).length;
const all = (pre) => targets.filter((t) => t.key.startsWith(pre)).length;
console.log(`articles: 最高地点 ${by('h:')}/${all('h:')}, 山 ${by('p:')}/${all('p:')}, 火山 ${by('v:')}/${all('v:')}, 駅 ${by('s:')}/${all('s:')}, 路線 ${by('l:')}/${lines.length}`);
console.log(`summaries ${nSum}, photos ${nImg}`);
