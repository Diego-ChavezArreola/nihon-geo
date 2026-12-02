// Photo galleries + flags for every prefecture, municipality and landmark.
//  - photos: ja.wikipedia REST media-list (page order → infobox montage first), filtered to real photos,
//    sizes via imageinfo. Thumbnails are hot-linked from upload.wikimedia.org at standard widths.
//  - flags:  Wikidata P41 (flag image) matched by 全国地方公共団体コード (P429); fallback = "Flag of …" file
//    found on the article. Downloaded as PNG to public/flags/<code>.png.
// Usage: node scripts/fetch-media.mjs <work dir> [--skip-photos] [--skip-flags]
// Optional: set WIKI_CONTACT in your environment to add a contact to the User-Agent.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = process.argv[2];
const skipPhotos = process.argv.includes('--skip-photos');
const skipFlags = process.argv.includes('--skip-flags');
const UA = `NihonGeoGame/1.0 (personal geography study app${(process.env.WIKI_CONTACT || process.env.WIKIMEDIA_CONTACT) ? '; ' + (process.env.WIKI_CONTACT || process.env.WIKIMEDIA_CONTACT) : ''})`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/meta.json'), 'utf8'));
const wiki = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/wiki.json'), 'utf8'));
const landmarks = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/landmarks.json'), 'utf8'));
const cachePath = path.join(work, 'media.cache.json');
const cache = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, 'utf8')) : { lists: {}, info: {} };
const saveCache = () => fs.writeFileSync(cachePath, JSON.stringify(cache));

async function get(url, as = 'json') {
  for (let i = 0; i < 6; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, 'Api-User-Agent': UA } });
      if (r.ok) return as === 'json' ? r.json() : Buffer.from(await r.arrayBuffer());
      if (r.status === 404) return null;
      if (r.status === 429) console.warn('429 rate limited – backing off');
    } catch {}
    await sleep(1500 * (i + 1) ** 2);
  }
  throw new Error('failed ' + url);
}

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
}

// ---------------------------------------------------------------- targets
const targets = []; // { key, title }
for (const [key, w] of Object.entries(wiki)) targets.push({ key, title: w.t });
for (const l of landmarks) targets.push({ key: 'lm:' + l.id, title: l.wikiTitle });

const SKIP = /\.(svg|gif|tiff?|pdf|webm|ogv|ogg|oga|djvu|mid|mp3|wav)$/i;
const NOT_PHOTO = /(map|地図|位置|locat|locator|demograph|flag|旗|emblem|章|symbol|logo|ロゴ|seal|coat_of_arms|aerial|空中写真|chart|graph|人口|population|気候|climate|diagram|route|路線図|icon|wiki|commons|question_book|ambox|disambig|no_?image|signature|署名|portrait_of|肖像|_mark\b|mark_of|marker|図$)/i;
const OFFICE = /(役所|役場|庁舎|office|city_hall|town_hall|village_hall|ward_hall|庁$|hall_of_)/i;
const FLAG = /^(flag_of_|旗_|.*_flag\.)/i;

// ---------------------------------------------------------------- photos
if (!skipPhotos) {
  const todo = targets.filter((t) => !cache.lists[t.key]);
  console.log('media-list for', todo.length, 'pages');
  await pool(todo, 4, async (t) => {
    const j = await get(`https://ja.wikipedia.org/api/rest_v1/page/media-list/${encodeURIComponent(t.title.replace(/ /g, '_'))}`).catch(() => null);
    const items = (j?.items ?? []).filter((it) => it.type === 'image' && typeof it.title === 'string').map((it) => ({
      f: it.title.replace(/^(ファイル|File|画像):/, ''),
      c: (it.caption?.text ?? '').replace(/\s+/g, ' ').trim(),
    }));
    cache.lists[t.key] = items;
    await sleep(120);
  });
  saveCache();

  // pick candidates, then fetch sizes in batches of 50
  const picks = {};
  const need = new Set();
  for (const t of targets) {
    const list = cache.lists[t.key] ?? [];
    const photos = list.filter((x) => !SKIP.test(x.f) && !NOT_PHOTO.test(x.f) && !/位置|地図|旗|章/.test(x.c));
    const seen = new Set();
    const uniq = photos.filter((x) => !seen.has(x.f) && seen.add(x.f));
    const ordered = [...uniq.filter((x) => !OFFICE.test(x.f + x.c)), ...uniq.filter((x) => OFFICE.test(x.f + x.c))];
    const max = t.key.length === 2 || t.key.startsWith('lm:') ? 10 : 7;
    picks[t.key] = ordered.slice(0, max + 3); // a few spares in case some are too small
    for (const p of picks[t.key]) if (!cache.info[p.f]) need.add(p.f);
  }
  const files = [...need];
  console.log('imageinfo for', files.length, 'files');
  const batches = [];
  for (let i = 0; i < files.length; i += 50) batches.push(files.slice(i, i + 50));
  await pool(batches, 2, async (b) => {
    const u = new URL('https://ja.wikipedia.org/w/api.php');
    Object.entries({ action: 'query', format: 'json', formatversion: '2', prop: 'imageinfo', iiprop: 'url|size|mime', titles: b.map((f) => 'File:' + f).join('|') })
      .forEach(([k, v]) => u.searchParams.set(k, v));
    const j = await get(u);
    const norm = Object.fromEntries((j?.query?.normalized ?? []).map((n) => [n.to, n.from]));
    for (const p of j?.query?.pages ?? []) {
      const ii = p.imageinfo?.[0];
      const from = (norm[p.title] ?? p.title).replace(/^(File|ファイル):/, '');
      if (!ii) { cache.info[from] = { bad: 1 }; continue; }
      cache.info[from] = { p: ii.url.split('?')[0].replace('https://upload.wikimedia.org/wikipedia/', ''), w: ii.width, h: ii.height, m: ii.mime };
    }
    await sleep(200);
  });
  saveCache();

  const media = {};
  let total = 0;
  for (const t of targets) {
    const max = t.key.length === 2 || t.key.startsWith('lm:') ? 10 : 7;
    const imgs = [];
    for (const p of picks[t.key] ?? []) {
      const ii = cache.info[p.f.replace(/_/g, ' ')] ?? cache.info[p.f];
      if (!ii || ii.bad || !/jpeg|png|webp/.test(ii.m) || ii.w < 320 || ii.h < 200) continue;
      if (ii.w / ii.h > 3.2) continue; // skip extreme panoramas
      imgs.push({ p: ii.p, w: ii.w, h: ii.h, ...(p.c && p.c.length < 70 ? { c: p.c } : {}) });
      if (imgs.length >= max) break;
    }
    if (imgs.length) { media[t.key] = imgs; total += imgs.length; }
  }
  fs.writeFileSync(path.join(ROOT, 'public/data/media.json'), JSON.stringify(media));
  console.log('photos:', total, 'for', Object.keys(media).length, 'of', targets.length, 'pages');
}

// ---------------------------------------------------------------- flags
if (!skipFlags) {
  const sparql = `SELECT ?code ?flag WHERE { ?item wdt:P429 ?code . ?item wdt:P41 ?flag . }`;
  const res = await get('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(sparql));
  const wd = new Map();
  for (const b of res.results.bindings) {
    const c = b.code.value.replace(/\D/g, '').slice(0, 5);
    const f = decodeURIComponent(b.flag.value.split('/').pop()).replace(/_/g, ' ');
    if (!wd.has(c) || /^flag of/i.test(f)) wd.set(c, f);
  }
  console.log('wikidata flags', wd.size);
  const codes = [
    ...meta.prefectures.map((p) => ({ key: p.code, wd: p.code + '000' })),
    ...meta.municipalities.map((m) => ({ key: m.code, wd: m.code })),
    ...meta.designatedCities.map((d) => ({ key: d.code, wd: d.code })),
  ];
  const FLAG_DIR = path.join(ROOT, 'public/flags');
  fs.mkdirSync(FLAG_DIR, { recursive: true });
  const flags = {};
  const jobs = [];
  for (const c of codes) {
    let file = wd.get(c.wd);
    if (!file) {
      const f = (cache.lists[c.key] ?? []).find((x) => FLAG.test(x.f) && /\.(svg|png)$/i.test(x.f));
      if (f) file = f.f.replace(/_/g, ' ');
    }
    if (file) jobs.push({ ...c, file });
  }
  console.log('flags to fetch', jobs.length);
  await pool(jobs, 6, async (j) => {
    const out = path.join(FLAG_DIR, j.key + '.png');
    const width = j.key.length === 2 ? 500 : 330;
    if (!fs.existsSync(out)) {
      const buf = await get(`https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(j.file)}?width=${width}`, 'buf').catch(() => null);
      if (!buf || buf.length < 100 || buf[0] !== 0x89) { // not a PNG (e.g. jpg flag) – keep whatever came back if it's an image
        if (buf && buf.length > 100 && buf[0] === 0xff) fs.writeFileSync(out, buf);
        else return;
      } else fs.writeFileSync(out, buf);
      await sleep(80);
    }
    flags[j.key] = j.file;
  });
  fs.writeFileSync(path.join(ROOT, 'public/data/flags.json'), JSON.stringify(flags));
  console.log('flags saved', Object.keys(flags).length, 'of', codes.length);
}
