// Fetches short ja.wikipedia summaries for every prefecture and municipality (for 自由探索 info panel).
// Titles are resolved exactly through Wikidata (P429 全国地方公共団体コード → jawiki sitelink).
// Usage: WIKI_CONTACT="you@example.com" node scripts/fetch-muni-wiki.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UA = `NihonGeoGame/1.0 (personal geography study app${(process.env.WIKI_CONTACT || process.env.WIKIMEDIA_CONTACT) ? '; ' + (process.env.WIKI_CONTACT || process.env.WIKIMEDIA_CONTACT) : ''})`;
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/meta.json'), 'utf8'));
const OUT = path.join(ROOT, 'public/data/wiki.json');
const prev = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, json = true) {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: json ? 'application/json' : '*/*' } });
    if (r.ok) return json ? r.json() : r.text();
    console.warn('retry', r.status, url.slice(0, 90));
    await sleep(2000 * (i + 1));
  }
  throw new Error('failed ' + url);
}

// 1) code -> jawiki title via Wikidata SPARQL (6-digit code incl. check digit; we match the first 5)
const sparql = `SELECT ?code ?title WHERE { ?item wdt:P429 ?code . ?article schema:about ?item ; schema:isPartOf <https://ja.wikipedia.org/> ; schema:name ?title . }`;
const res = await get('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(sparql));
const titleByCode = new Map();
for (const b of res.results.bindings) {
  const c = b.code.value.replace(/\D/g, '');
  if (c.length >= 5) titleByCode.set(c.slice(0, 5), b.title.value);
}
console.log('wikidata codes', titleByCode.size);

const targets = [
  ...meta.prefectures.map((p) => ({ key: p.code, code: p.code + '000', name: p.name })),
  ...meta.municipalities.map((m) => ({ key: m.code, code: m.code, name: m.display })),
  ...meta.designatedCities.map((d) => ({ key: d.code, code: d.code, name: d.name })),
];
const todo = targets.filter((t) => !prev[t.key]);
for (const t of todo) t.title = t.key.length === 2 ? t.name : titleByCode.get(t.code); // prefectures: article = name
const missingTitle = todo.filter((t) => !t.title);
if (missingTitle.length) console.warn('no wikidata title for', missingTitle.length, missingTitle.slice(0, 10).map((t) => t.code + t.name));

const clean = (s) => {
  const t = (s || '').replace(/\s+/g, ' ').trim();
  if (t.length <= 220) return t;
  const cut = t.slice(0, 220);
  const i = cut.lastIndexOf('。');
  return i > 60 ? cut.slice(0, i + 1) : cut + '…';
};

const out = { ...prev };
const withTitle = todo.filter((t) => t.title);
for (let i = 0; i < withTitle.length; i += 20) {
  const chunk = withTitle.slice(i, i + 20);
  const u = new URL('https://ja.wikipedia.org/w/api.php');
  Object.entries({
    action: 'query', format: 'json', formatversion: '2', redirects: '1', titles: chunk.map((c) => c.title).join('|'),
    prop: 'extracts|info', inprop: 'url', exintro: '1', explaintext: '1', exlimit: 'max',
  }).forEach(([k, v]) => u.searchParams.set(k, v));
  const j = await get(u);
  const norm = Object.fromEntries([...(j.query.normalized || []), ...(j.query.redirects || [])].map((n) => [n.from, n.to]));
  const pages = new Map(j.query.pages.map((p) => [p.title, p]));
  for (const c of chunk) {
    const p = pages.get(norm[c.title] || c.title);
    if (!p || p.missing) continue;
    out[c.key] = { t: p.title, s: clean(p.extract) };
  }
  process.stdout.write(`\r${Math.min(i + 20, withTitle.length)}/${withTitle.length}`);
  await sleep(250);
}
fs.writeFileSync(OUT, JSON.stringify(out));
console.log('\nsaved', Object.keys(out).length, 'of', targets.length);
