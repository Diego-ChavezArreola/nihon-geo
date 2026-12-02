// Fetches Wikipedia (ja) summaries, coordinates, photos and a Japanese YouTube video for each landmark.
// Writes <work>/landmarks.raw.json and downloads photos to public/landmarks/.
// Usage: node scripts/fetch-landmarks.mjs <work dir> [--only id,id] [--skip-video]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANDMARKS } from './landmarks.list.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = process.argv[2];
const onlyArg = process.argv.indexOf('--only');
const only = onlyArg > 0 ? new Set(process.argv[onlyArg + 1].split(',')) : null;
const skipVideo = process.argv.includes('--skip-video');
const videoOnly = process.argv.includes('--video-only');
const UA = `NihonGeoGame/1.0 (personal geography study app${(process.env.WIKI_CONTACT || process.env.WIKIMEDIA_CONTACT) ? '; ' + (process.env.WIKI_CONTACT || process.env.WIKIMEDIA_CONTACT) : ''})`;
const IMG_DIR = path.join(ROOT, 'public/landmarks');
fs.mkdirSync(IMG_DIR, { recursive: true });

const rawPath = path.join(work, 'landmarks.raw.json');
const prev = fs.existsSync(rawPath) ? JSON.parse(fs.readFileSync(rawPath, 'utf8')) : {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'ja' } });
    if (r.ok) return r.json();
    await sleep(1000 * (i + 1));
  }
  throw new Error('fetch failed ' + url);
}

function trimExtract(text) {
  const t = (text || '').replace(/\s+/g, ' ').replace(/（[^）]{0,80}）/u, (m) => m).trim();
  if (t.length <= 260) return t;
  const cut = t.slice(0, 260);
  const i = cut.lastIndexOf('。');
  return i > 80 ? cut.slice(0, i + 1) : cut + '…';
}

async function wiki(titles) {
  const u = new URL('https://ja.wikipedia.org/w/api.php');
  Object.entries({
    action: 'query', format: 'json', formatversion: '2', redirects: '1', titles: titles.join('|'),
    prop: 'coordinates|pageimages|extracts|info|pageprops', ppprop: 'wikibase_item|disambiguation', inprop: 'url', piprop: 'thumbnail|name', pithumbsize: '960',
    exintro: '1', explaintext: '1', exlimit: 'max', colimit: 'max', coprimary: 'primary',
  }).forEach(([k, v]) => u.searchParams.set(k, v));
  const j = await getJson(u);
  const map = new Map();
  const norm = Object.fromEntries((j.query.normalized || []).map((n) => [n.from, n.to]));
  const redir = Object.fromEntries((j.query.redirects || []).map((n) => [n.from, n.to]));
  for (const p of j.query.pages) map.set(p.title, p);
  return (t) => {
    let k = norm[t] || t;
    k = redir[k] || k;
    return map.get(k);
  };
}

const wdCache = new Map();
async function wikidata(qid) {
  if (wdCache.has(qid)) return wdCache.get(qid);
  await sleep(400);
  const j = await getJson(`https://www.wikidata.org/wiki/Special:EntityData/${qid}.json`);
  const c = j.entities[qid]?.claims || {};
  const co = c.P625?.[0]?.mainsnak?.datavalue?.value;
  const img = c.P18?.[0]?.mainsnak?.datavalue?.value;
  const r = {
    lat: co?.latitude, lon: co?.longitude,
    image: img ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(img)}?width=960` : null,
    imageName: img,
  };
  wdCache.set(qid, r);
  return r;
}

async function youtube(query, attempt = 0) {
  const url = 'https://www.youtube.com/results?hl=ja&gl=JP&search_query=' + encodeURIComponent(query);
  const html = await (await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36', 'Accept-Language': 'ja-JP,ja;q=0.9' } })).text();
  const m = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
  if (!m) {
    if (attempt < 3) { await sleep(6000 * (attempt + 1)); return youtube(query, attempt + 1); }
    console.warn('no ytInitialData', query);
    return null;
  }
  const data = JSON.parse(m[1]);
  const vids = [];
  (function walk(o) {
    if (!o || typeof o !== 'object') return;
    if (o.videoRenderer) vids.push(o.videoRenderer);
    for (const v of Object.values(o)) walk(v);
  })(data);
  const jp = /[぀-ヿ一-鿿]/;
  for (const v of vids) {
    const title = v.title?.runs?.map((r) => r.text).join('') ?? '';
    const len = v.lengthText?.simpleText ?? '';
    const parts = len.split(':').map(Number);
    const secs = parts.reduce((a, b) => a * 60 + b, 0);
    if (!jp.test(title) || !len || secs < 50 || secs > 30 * 60) continue;
    const ok = await fetch(`https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v=${v.videoId}`);
    if (!ok.ok) continue; // not embeddable
    return { id: v.videoId, title, channel: v.ownerText?.runs?.[0]?.text ?? '', length: len };
  }
  return null;
}

// Alternate search terms where the plain name finds nothing suitable.
const VIDEO_QUERY = {
  'sendai-jo': '青葉城址 仙台 散策', 'sengan-en': '仙巌園 鹿児島 散策', chukagai: '横浜中華街 食べ歩き 散策',
  meotoiwa: '夫婦岩 二見興玉神社 参拝', 'daisen-kofun': '大仙陵古墳 堺 百舌鳥古墳群 観光',
};

const list = LANDMARKS.filter(([id]) => !only || only.has(id));
const out = { ...prev };
for (let i = 0; i < (videoOnly ? 0 : list.length); i += 20) {
  const chunk = list.slice(i, i + 20);
  const get = await wiki(chunk.map((l) => l[2]));
  for (const [id, name, title, kana, alt] of chunk) {
    const p = get(title);
    if (!p || p.missing) { console.warn('MISSING wiki', id, title); continue; }
    const rec = out[id] || {};
    rec.id = id; rec.name = name; rec.kana = kana; rec.alt = alt || [];
    rec.wikiTitle = p.title; rec.wikiUrl = p.fullurl;
    rec.summary = trimExtract(p.extract);
    if (p.pageprops && 'disambiguation' in p.pageprops) console.warn('DISAMBIGUATION', id, p.title);
    rec.qid = p.pageprops?.wikibase_item;
    if (p.coordinates?.[0]) { rec.lat = p.coordinates[0].lat; rec.lon = p.coordinates[0].lon; }
    if (!p.thumbnail?.source && rec.qid) {
      const wd = await wikidata(rec.qid);
      if (wd.image) { p.thumbnail = { source: wd.image }; p.pageimage = wd.imageName; }
    }
    if (rec.lat == null && rec.qid) {
      const wd = await wikidata(rec.qid);
      if (wd.lat != null) { rec.lat = wd.lat; rec.lon = wd.lon; rec.coordSource = 'wikidata'; }
    }
    if (rec.lat == null) console.warn('NO COORDS', id, p.title);
    if (p.thumbnail?.source) {
      rec.imageSrc = p.thumbnail.source; rec.imageName = p.pageimage;
      let ext = path.extname(new URL(p.thumbnail.source).pathname).toLowerCase().replace('.jpeg', '.jpg');
      if (!['.jpg', '.png', '.webp', '.gif'].includes(ext)) ext = path.extname(p.pageimage || '').toLowerCase().replace('.jpeg', '.jpg') || '.jpg';
      if (ext === '.tif' || ext === '.tiff') ext = '.jpg';
      const file = id + ext;
      if (!fs.existsSync(path.join(IMG_DIR, file)) || rec.image !== 'landmarks/' + file) {
        const r = await fetch(p.thumbnail.source, { headers: { 'User-Agent': UA } });
        if (r.ok) { fs.writeFileSync(path.join(IMG_DIR, file), Buffer.from(await r.arrayBuffer())); rec.image = 'landmarks/' + file; }
        else console.warn('IMG FAIL', id, r.status);
        await sleep(150);
      }
    } else console.warn('NO IMAGE', id, p.title);
    out[id] = rec;
  }
}

if (!skipVideo) {
  for (const [id, name] of list) {
    if (!out[id] || (out[id].video && !only)) continue;
    try {
      const v = (VIDEO_QUERY[id] && await youtube(VIDEO_QUERY[id])) || await youtube(`${name} 観光`) || await youtube(name);
      if (v) out[id].video = v; else console.warn('NO VIDEO', id);
      process.stdout.write('.');
    } catch (e) { console.warn('VIDEO ERR', id, e.message); await sleep(8000); }
    await sleep(1500);
    fs.writeFileSync(rawPath, JSON.stringify(out, null, 1));
  }
  console.log();
}
fs.writeFileSync(rawPath, JSON.stringify(out, null, 1));
console.log('saved', Object.keys(out).length, 'landmarks; with video', Object.values(out).filter((r) => r.video).length);
