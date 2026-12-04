// Official websites of every prefecture and municipality: Wikidata P856, matched by 全国地方公共団体コード (P429).
//   node scripts/fetch-sites.mjs          → public/data/sites.json  { code: url }
// Optional: set WIKI_CONTACT (or WIKIMEDIA_CONTACT) in your environment to add a contact to the User-Agent.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const contact = process.env.WIKI_CONTACT || process.env.WIKIMEDIA_CONTACT;
const UA = `NihonGeoGame/1.0 (personal geography study app${contact ? '; ' + contact : ''})`;
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/meta.json'), 'utf8'));

// items with a code that are not dissolved (P576); several sites per item → prefer the Japanese / shortest one
const sparql = `SELECT ?code ?site WHERE {
  ?item wdt:P429 ?code ; wdt:P856 ?site .
  FILTER NOT EXISTS { ?item wdt:P576 ?end }
}`;
const r = await fetch('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(sparql), {
  headers: { 'User-Agent': UA, Accept: 'application/sparql-results+json' },
});
if (!r.ok) throw new Error('wikidata ' + r.status);
const res = await r.json();
const byCode = new Map();
for (const b of res.results.bindings) {
  const c = b.code.value.replace(/\D/g, '').slice(0, 5);
  const url = b.site.value;
  if (!/^https?:\/\//.test(url)) continue;
  const old = byCode.get(c);
  // a page in another language (…/en/, /english/) loses to the main site
  const score = (u) => (/\/(en|english|eng|foreign|multilingual)(\/|$|\.)/i.test(u) ? 100 : 0) + u.length / 100 + (u.startsWith('https') ? 0 : 1);
  if (!old || score(url) < score(old)) byCode.set(c, url);
}
const codes = [
  ...meta.prefectures.map((p) => ({ key: p.code, wd: p.code + '000' })),
  ...meta.municipalities.map((m) => ({ key: m.code, wd: m.code })),
  ...meta.designatedCities.map((d) => ({ key: d.code, wd: d.code })),
];
const out = {};
for (const c of codes) {
  const u = byCode.get(c.wd);
  if (u) out[c.key] = u;
}
fs.writeFileSync(path.join(ROOT, 'public/data/sites.json'), JSON.stringify(out));
const prefs = meta.prefectures.filter((p) => out[p.code]).length;
console.log(`sites: ${Object.keys(out).length}/${codes.length} (prefectures ${prefs}/47)`);
const miss = meta.prefectures.filter((p) => !out[p.code]).map((p) => p.name);
if (miss.length) console.log('prefectures without a site:', miss.join(' '));
