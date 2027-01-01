// Pronunciation recordings for every place, from your own Yomitan-style audio server.
// A backup audio API is used only for places the local server has no usable recording for.
//
//   node scripts/fetch-audio.mjs collect <work>            ask the local server, download candidates
//   node scripts/fetch-audio.mjs check <work>              screen the downloads in a browser (prints a URL)
//   node scripts/fetch-audio.mjs collect <work> --backup   ask the backup for places still without a good clip
//   node scripts/fetch-audio.mjs check <work>
//   node scripts/fetch-audio.mjs collect <work> --forvo <scan dir>   forvo.com recordings for places still without one
//   node scripts/fetch-audio.mjs check <work>
//   node scripts/fetch-audio.mjs apply <work>              write public/audio/* + public/data/audio.json
//
// Text-to-speech for the public site (the recordings above are copyrighted and stay on this machine):
//   node scripts/fetch-audio.mjs pitch <work> [--all|--missing]  dictionary accents → <work>/pitch.json
//   node scripts/fetch-audio.mjs tts <work> [--missing] [--dry]  public/tts/* + public/data/tts.json
// The accent comes only from a dictionary entry for the place's full name and reading (NHK16 → Daijisen →
// Shinmeikai → the TTS server's own pitch DB). Labels already in <work>/candidates.json are used first; the list
// API is asked for prefectures, designated cities and landmarks (every place with --all; answers are cached in
// <work>/lists.json, so a re-run never asks twice). Places no dictionary lists are read with the TTS default
// accent, never a guessed one. scripts/tts-pitch.json records the accent each clip was made with, so `tts`
// only calls the server for places that have no clip yet or whose accent changed.
//
// env: AUDIO_LOCAL_URL  (default http://127.0.0.1:5050/)
//      AUDIO_BACKUP_URL (list endpoint, e.g. https://…/audio/list) and AUDIO_BACKUP_KEY
//      For pitch/tts on the default endpoint the key can also come from the ignored .env.local.
//
// Which clip wins, per place (first one that passes the screening):
//   1. local, full name, reading-verified: NHK16 → JapanesePod101 → Shinmeikai (NHK/SMK readings are checked here)
//   2. local Forvo (no reading info; see FORVO_SAYS for names read differently in different places)
//   3. the same for a ward's short name (東区 for 札幌市東区)
//   4. backup: "Expression+Reading" matches, then its Forvo clips under the same rule. TTS sources are never used.
//   5. forvo.com (a word-page scan from a logged-in browser: <scan dir>/forvo-list.json = [key, terms[]][],
//      forvo-results.json = { index: "h:<path>" | "m:<path>" | [those…] }), same rule.
//   When nothing passes the screening, the least cut-off recording is still used: any recording beats TTS.
// Screening (in a browser, which can decode Ogg/MP3): rejects clips whose speech starts or stops right at the
// file edge (cut off), that are too short for the reading, too long, or silent.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [cmd, work, ...flags] = process.argv.slice(2);
if (!cmd || !work) {
  console.log('usage: node scripts/fetch-audio.mjs <collect|check|apply|pitch|tts> <work dir> [--backup]');
  process.exit(1);
}
const LOCAL = process.env.AUDIO_LOCAL_URL || 'http://127.0.0.1:5050/';
const BACKUP = process.env.AUDIO_BACKUP_URL || '';
const TTS_LIST = BACKUP || 'https://yomitan-audio.animecards.site/audio/list';
const envFile = path.join(ROOT, '.env.local');
const BACKUP_KEY = process.env.AUDIO_BACKUP_KEY || (['pitch', 'tts'].includes(cmd) && !BACKUP && fs.existsSync(envFile)
  ? parseEnv(fs.readFileSync(envFile, 'utf8')).AUDIO_BACKUP_KEY : '') || '';
const STAGE = path.join(work ?? '.', 'stage');
const CANDS = path.join(work ?? '.', 'candidates.json');
const METRICS = path.join(work ?? '.', 'metrics.json');
if (work) fs.mkdirSync(STAGE, { recursive: true });
const readJson = (f, d) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : d);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- places
function entries() {
  const meta = readJson(path.join(ROOT, 'public/data/meta.json'));
  const lms = readJson(path.join(ROOT, 'public/data/landmarks.json'));
  const out = [];
  for (const p of meta.prefectures) out.push({ key: p.code, terms: [[p.name, p.kana]] });
  for (const m of meta.municipalities) {
    out.push({ key: m.code, terms: m.type === 'ward' ? [[m.display, (m.cityKana ?? '') + m.kana], [m.name, m.kana]] : [[m.name, m.kana]] });
  }
  for (const d of meta.designatedCities) out.push({ key: d.code, terms: [[d.name, d.kana]] });
  for (const l of lms) out.push({ key: 'lm:' + l.id, terms: [[l.name, l.kana]] });
  return out;
}

/** Names read differently in different places, where we know (by ear) which reading the Forvo clip uses: those clips
 *  only go to places with that reading. Other Forvo clips (native speakers) are used for every place of that name. */
const FORVO_SAYS = { 池田町: 'いけだちょう' };
const forvoOk = (term, reading) => !FORVO_SAYS[term] || FORVO_SAYS[term] === reading;

// ---------------------------------------------------------------- readings
const hira = (s) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
const VOWEL = {};
for (const [v, row] of Object.entries({
  a: 'あかさたなはまやらわがざだばぱぁゃゎ', i: 'いきしちにひみりぎじぢびぴぃ', u: 'うくすつぬふむゆるぐずづぶぷぅゅ',
  e: 'えけせてねへめれげぜでべぺぇ', o: 'おこそとのほもよろをごぞどぼぽぉょ',
})) for (const c of row) VOWEL[c] = v;
/** Comparable form of a reading: hiragana, no accent marks, long vowels as ー (ホッカイドー = ほっかいどう). */
function norm(s) {
  s = hira(s.replace(/\[\d+\]/g, ''))
    .replace(/([かきくけこ])[゚゜]/g, (_, c) => String.fromCharCode(c.charCodeAt(0) + 1)) // 鼻濁音 カ゚ = が
    .replace(/[＼\\'’\s・゚゜]/g, '');
  let out = '', v = '';
  for (const c of s) {
    const long = (c === 'う' && (v === 'o' || v === 'u')) || (c === 'い' && (v === 'e' || v === 'i')) || (c === 'お' && v === 'o') || (c === 'え' && v === 'e') || (c === 'あ' && v === 'a');
    if (long || c === 'ー') out += 'ー';
    else { out += c; v = VOWEL[c] ?? ''; }
  }
  return out;
}
const morae = (r) => [...r].filter((c) => !'ゃゅょぁぃぅぇぉゎャュョァィゥェォヮ'.includes(c)).length;

// ---------------------------------------------------------------- sources
const RANK = { nhk: 0, jpod: 1, smk: 2, daijisen: 1, other: 3, forvo: 10 };
async function getJson(url, tries = 4) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20000), redirect: url.searchParams.has('apiKey') ? 'error' : 'follow' });
      if (r.status === 429 && i < tries) { await sleep(3000 * (i + 1)); continue; }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) {
      if (i >= tries) throw e;
      await sleep(800 * (i + 1));
    }
  }
}

/** Local server → candidates for one name. NHK16 / SMK8 carry their reading in the label: check it. */
async function askLocal(term, reading) {
  const u = new URL(LOCAL);
  u.searchParams.set('term', term);
  u.searchParams.set('reading', reading);
  const j = await getJson(u);
  const out = [];
  for (const s of j.audioSources ?? []) {
    const n = s.name;
    let kind;
    if (/^NHK16/i.test(n)) kind = 'nhk';
    else if (/^SMK/i.test(n)) kind = 'smk';
    else if (/^Jpod/i.test(n)) kind = 'jpod';
    else if (/^Forvo/i.test(n)) kind = 'forvo';
    else kind = 'other';
    if ((kind === 'nhk' || kind === 'smk') && norm(n.replace(/^\S+\s+/, '')) !== norm(reading)) continue; // other reading of the same word
    if (kind === 'forvo' && !forvoOk(term, reading)) continue;
    if (kind === 'other') continue; // unknown source: no way to tell what it says
    out.push({ src: 'local', kind, label: n, url: s.url });
  }
  return out;
}

/** Backup API → candidates. Only "(Expression+Reading)" matches, plus Forvo ("Only Expression") for unambiguous names. */
async function askBackup(term, reading) {
  const u = new URL(BACKUP);
  u.searchParams.set('term', term);
  u.searchParams.set('reading', reading);
  u.searchParams.set('apiKey', BACKUP_KEY);
  const j = await getJson(u);
  const out = [];
  const seen = new Set();
  for (const s of j.audioSources ?? []) {
    const n = s.name;
    if (/^TTS/i.test(n) || /\/audio\/tts\?/.test(s.url)) continue;
    const forvo = /^forvo/i.test(n);
    if (!(/\(Expression\+Reading\)/.test(n) || (forvo && /\(Only Expression\)/.test(n) && forvoOk(term, reading)))) continue;
    const url = s.url.replace(/([?&])apiKey=[^&]*&?/, '$1').replace(/[?&]$/, '');
    if (seen.has(url)) continue;
    seen.add(url);
    const kind = forvo ? 'forvo' : /^daijisen/i.test(n) ? 'daijisen' : /^jpod/i.test(n) ? 'jpod' : /^nhk/i.test(n) ? 'nhk' : /^(smk|shinmeikai)/i.test(n) ? 'smk' : 'other';
    out.push({ src: 'backup', kind, label: n, url });
  }
  return out;
}

const FORVO_URL = (v) => (v.startsWith('h:') ? `https://audio12.forvo.com/audios/mp3/${v.slice(2)}` : `https://audio12.forvo.com/mp3/${v.slice(2)}`);
const FORVO_HEADERS = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36', Referer: 'https://forvo.com/' };

async function download(c) {
  const id = crypto.createHash('sha1').update(c.url).digest('hex').slice(0, 16);
  const existing = fs.readdirSync(STAGE).find((f) => f.startsWith(id + '.'));
  if (existing) return existing;
  let url = c.url;
  if (c.src === 'backup') url += (url.includes('?') ? '&' : '?') + 'apiKey=' + encodeURIComponent(BACKUP_KEY);
  for (let i = 0; ; i++) {
    const r = await fetch(url, c.src === 'forvo.com' ? { headers: FORVO_HEADERS } : {});
    if (r.status === 429 && i < 4) { await sleep(3000 * (i + 1)); continue; }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 500) throw new Error('too small');
    const head = buf.subarray(0, 4).toString('latin1');
    const ext = head === 'OggS' ? 'ogg' : head.startsWith('ID3') || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) ? 'mp3'
      : head === 'RIFF' ? 'wav' : /ogg|opus/.test(r.headers.get('content-type') ?? '') ? 'ogg' : 'mp3';
    const f = `${id}.${ext}`;
    fs.writeFileSync(path.join(STAGE, f), buf);
    return f;
  }
}

async function pool(items, n, fn) {
  let i = 0, done = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) {
      const it = items[i++];
      await fn(it);
      if (++done % 100 === 0) process.stdout.write(`\r${done}/${items.length}`);
    }
  }));
  process.stdout.write(`\r${done}/${items.length}\n`);
}

// ---------------------------------------------------------------- screening rule
/** Does this clip sound complete? (metrics come from the browser check) */
function passes(m, reading) {
  if (!m || m.err) return false;
  const n = morae(reading);
  return m.peak >= 0.02 && m.lead >= 0.03 && m.tail >= 0.03 && m.speech >= 0.085 * n && m.speech <= 0.42 * n + 1.2;
}
const best = (cands, metrics) => cands.find((c) => c.file && passes(metrics[c.file], c.reading));
/** Nothing passed: the recording whose speech is furthest from the file edges (still better than TTS). */
function leastBad(cands, metrics) {
  let pick = null, score = -1;
  for (const c of cands) {
    const m = metrics[c.file];
    if (!m || m.err || m.peak < 0.02) continue;
    const sc = Math.min(m.lead, m.tail);
    if (sc > score) { score = sc; pick = c; }
  }
  return pick;
}

// ---------------------------------------------------------------- commands
async function collect() {
  const list = entries();
  const cands = readJson(CANDS, {});
  const metrics = readJson(METRICS, {});
  const backup = flags.includes('--backup');
  if (backup && (!BACKUP || !BACKUP_KEY)) throw new Error('set AUDIO_BACKUP_URL and AUDIO_BACKUP_KEY');
  const fi = flags.indexOf('--forvo');
  const ki = flags.indexOf('--keys'); // only these places (a JSON array of keys)
  const only = ki >= 0 ? new Set(readJson(flags[ki + 1])) : null;
  if (fi >= 0) return collectForvo(list, cands, metrics, flags[fi + 1], only);
  // backup: only places with no candidate that passed the screening
  const todo = (backup ? list.filter((e) => !best(cands[e.key] ?? [], metrics)) : list).filter((e) => !only || only.has(e.key));
  const cache = new Map();
  let failed = 0;
  await pool(todo, backup ? 2 : 6, async (e) => {
    const found = (cands[e.key] ?? []).filter((c) => c.src !== (backup ? 'backup' : 'local')); // keep the other sources' clips
    for (const [ti, [term, reading]] of e.terms.entries()) {
      const k = term + '|' + reading;
      try {
        if (!cache.has(k)) cache.set(k, (backup ? askBackup : askLocal)(term, reading));
        const got = await cache.get(k);
        for (const c of got) found.push({ ...c, term, reading, rank: ti * 100 + (c.src === 'backup' ? 50 : 0) + (RANK[c.kind] ?? 5) });
      } catch { failed++; }
      if (backup) await sleep(150);
    }
    found.sort((a, b) => a.rank - b.rank);
    const keep = [];
    let fromBackup = 0;
    for (const c of found) {
      if (keep.length >= 6 || keep.some((x) => x.url === c.url)) continue;
      if (c.src === 'backup' && ++fromBackup > 2) continue; // spend as little of the backup quota as possible
      try { c.file = await download(c); keep.push(c); } catch { failed++; }
    }
    cands[e.key] = keep;
  });
  fs.writeFileSync(CANDS, JSON.stringify(cands));
  const have = list.filter((e) => cands[e.key]?.length).length;
  console.log(`${todo.length} places asked, ${have}/${list.length} have candidates, ${failed} failed requests`);
}

/** forvo.com scan results → candidates, for places with no recording that passed the screening. */
async function collectForvo(list, cands, metrics, dir, only) {
  if (!dir) throw new Error('--forvo <scan dir>');
  const scan = readJson(path.join(dir, 'forvo-list.json'));
  const res = readJson(path.join(dir, 'forvo-results.json'));
  const found = new Map();
  scan.forEach(([key, terms], i) => {
    const v = res[i];
    if (!v || (Array.isArray(v) && !v.length)) return;
    found.set(key, Array.isArray(v) ? v : [v]);
  });
  const todo = list.filter((e) => found.has(e.key) && !best(cands[e.key] ?? [], metrics) && forvoOk(...e.terms[0]) && (!only || only.has(e.key)));
  let failed = 0;
  await pool(todo, 4, async (e) => {
    const keep = cands[e.key] ?? [];
    const reading = e.terms[e.terms.length - 1][1]; // short name for wards: lenient length check
    for (const v of found.get(e.key)) {
      const c = { src: 'forvo.com', kind: 'forvo', label: 'forvo.com ' + v, url: FORVO_URL(v), term: e.terms[0][0], reading, rank: 300 };
      if (keep.some((x) => x.url === c.url)) continue;
      try { c.file = await download(c); keep.push(c); } catch { failed++; }
      await sleep(100);
    }
    cands[e.key] = keep;
  });
  fs.writeFileSync(CANDS, JSON.stringify(cands));
  console.log(`forvo.com: ${todo.length} places, ${failed} failed downloads`);
}

function check() {
  const cands = readJson(CANDS, {});
  const metrics = readJson(METRICS, {});
  const all = flags.includes('--all');
  const files = all ? fs.readdirSync(STAGE) : [...new Set(Object.values(cands).flat().map((c) => c.file))].filter((f) => f && !metrics[f]);
  console.log(`${files.length} clips to screen`);
  if (!files.length) return;
  const page = `<!doctype html><meta charset="utf-8"><title>audio check</title><body style="font:14px sans-serif;background:#222;color:#ddd">
<p id="s">starting…</p><script type="module">
const files = ${JSON.stringify(files)};
const ctx = new OfflineAudioContext(1, 1, 44100);
const out = {};
let n = 0;
async function one(f) {
  try {
    const buf = await ctx.decodeAudioData(await (await fetch('/stage/' + f)).arrayBuffer());
    const d = buf.getChannelData(0), sr = buf.sampleRate, win = Math.round(sr * 0.01), rms = [];
    for (let i = 0; i + win <= d.length; i += win) { let s = 0; for (let j = i; j < i + win; j++) s += d[j] * d[j]; rms.push(Math.sqrt(s / win)); }
    let peak = 0; for (const r of rms) peak = Math.max(peak, r);
    const first = (t) => rms.findIndex((r) => r > peak * t), last = (t) => { for (let i = rms.length - 1; i >= 0; i--) if (rms[i] > peak * t) return i; return -1; };
    const edge = (a) => +(Math.max(...a) / peak).toFixed(3);
    const sorted = [...rms].sort((a, b) => a - b);
    out[f] = { dur: +buf.duration.toFixed(3), peak: +peak.toFixed(4), lead: +(first(0.03) * 0.01).toFixed(3), tail: +((rms.length - 1 - last(0.03)) * 0.01).toFixed(3), speech: +((last(0.1) - first(0.1) + 1) * 0.01).toFixed(3),
      e0: edge(rms.slice(0, 3)), e1: edge(rms.slice(-3)), floor: +(sorted[Math.floor(sorted.length * 0.05)] / peak).toFixed(3) };
  } catch (e) { out[f] = { err: String(e) }; }
}
const send = (done) => fetch('/metrics' + (done ? '?done=1' : ''), { method: 'POST', body: JSON.stringify(out) });
for (let i = 0; i < files.length; i += 8) {
  await Promise.all(files.slice(i, i + 8).map(one));
  n = Math.min(files.length, i + 8);
  document.getElementById('s').textContent = n + ' / ' + files.length;
  if (n % 200 < 8) await send(false);
}
await send(true);
document.getElementById('s').textContent = 'done: ' + files.length + ' clips';
</script>`;
  const srv = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(page); }
    if (req.method === 'GET' && req.url.startsWith('/stage/')) {
      const f = path.join(STAGE, path.basename(decodeURIComponent(req.url.slice(7))));
      if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': f.endsWith('.ogg') ? 'audio/ogg' : f.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg' });
      return fs.createReadStream(f).pipe(res);
    }
    if (req.method === 'POST' && req.url.startsWith('/metrics')) {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        Object.assign(metrics, JSON.parse(body));
        fs.writeFileSync(METRICS, JSON.stringify(metrics));
        res.writeHead(204);
        res.end();
        if (req.url.includes('done=1')) { console.log(`screened ${files.length} clips → ${METRICS}`); srv.close(); process.exit(0); }
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  srv.listen(5199, '127.0.0.1', () => console.log('open http://127.0.0.1:5199/ in a browser'));
}

function apply() {
  const list = entries();
  const cands = readJson(CANDS, {});
  const metrics = readJson(METRICS, {});
  const OUT = path.join(ROOT, 'public/audio');
  const old = readJson(path.join(ROOT, 'public/data/audio.json'), {});
  const audio = {};
  const by = {};
  for (const e of list) {
    const c = best(cands[e.key] ?? [], metrics) ?? leastBad(cands[e.key] ?? [], metrics);
    if (!c) continue;
    const name = e.key.replace(':', '-') + path.extname(c.file);
    fs.copyFileSync(path.join(STAGE, c.file), path.join(OUT, name));
    audio[e.key] = name;
    const tag = `${c.src} ${c.kind}`;
    by[tag] = (by[tag] ?? 0) + 1;
  }
  // old recordings that were not replaced by a file of the same name
  let removed = 0;
  const keep = new Set(Object.values(audio));
  for (const f of Object.values(old)) {
    if (keep.has(f)) continue;
    const p = path.join(OUT, f);
    if (fs.existsSync(p)) { fs.unlinkSync(p); removed++; }
  }
  fs.writeFileSync(path.join(ROOT, 'public/data/audio.json'), JSON.stringify(audio));
  console.log(`recordings: ${Object.keys(audio).length}/${list.length} (old files removed: ${removed})`);
  console.log('by source:', by);
  const miss = list.filter((e) => !audio[e.key]);
  console.log(`without a recording (browser TTS reads the kana): ${miss.length} — prefs ${miss.filter((e) => e.key.length === 2).length}, landmarks ${miss.filter((e) => e.key.startsWith('lm:')).length}`);
}

// ---------------------------------------------------------------- pitch accent (dictionaries only) + TTS
const kata = (s) => s.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
const SMALL = 'ゃゅょぁぃぅぇぉゎャュョァィゥェォヮ';
/** Morae of a kana string (small kana belong to the mora before them). */
function moraeOf(s) {
  const out = [];
  for (const c of s) {
    if (SMALL.includes(c) && out.length) out[out.length - 1] += c;
    else out.push(c);
  }
  return out;
}
/** The TTS server's pitch notation: katakana with ' after the accented mora (none = heiban). */
const pitchParam = (reading, n) => moraeOf(kata(reading)).map((m, i) => (i + 1 === n ? m + "'" : m)).join('');
const PITCH_RANK = { nhk: 0, daijisen: 1, smk: 2, db: 3 };

/** A dictionary accent from one audio-source label, if the label is for this exact reading. */
function accentOf(label, reading) {
  if (/\((Only Reading|Only Expression)\)/.test(label)) return null; // matched by reading or by spelling alone: maybe another word
  const d = label.match(/^(nhk16|daijisen|shinmeikai8|smk8)[:\s]\s*(\S+)\s*\[(\d+)\]/i);
  if (d) {
    const kind = /^nhk/i.test(d[1]) ? 'nhk' : /^daijisen/i.test(d[1]) ? 'daijisen' : 'smk';
    if (norm(d[2]) !== norm(reading)) return null;
    return { n: Number(d[3]), src: kind, label: `${d[1].toLowerCase()} ${d[2]} [${d[3]}]` };
  }
  const t = label.match(/^TTS \((\S+) Pitch DB\)/);
  if (t) {
    const marked = t[1];
    if (norm(marked.replace(/'/g, '')) !== norm(reading)) return null;
    const i = marked.indexOf("'");
    // the server's own notation is passed as it is (compounds can carry more than one accent)
    return { n: i < 0 ? 0 : moraeOf(marked.slice(0, i)).length, p: marked, src: 'db', label: `tts-db ${marked}` };
  }
  return null;
}
const bestAccent = (labels, reading) => labels.map((l) => accentOf(l, reading)).filter(Boolean).sort((a, b) => PITCH_RANK[a.src] - PITCH_RANK[b.src])[0] ?? null;

const ttsDir = path.join(ROOT, 'public/tts');
const indexFile = path.join(ROOT, 'public/data/tts.json');
const missing = (index, key) => !index[key] || !fs.existsSync(path.join(ttsDir, index[key]));

async function pitch() {
  const onlyMissing = flags.includes('--missing');
  const index = readJson(indexFile, {});
  const list = entries().filter(e => !onlyMissing || missing(index, e.key));
  const cands = readJson(CANDS, {});
  const LISTS = path.join(work, 'lists.json');
  const lists = readJson(LISTS, {}); // key → audio-source labels from the list API (names only: no URLs, no key)
  const all = onlyMissing || flags.includes('--all');
  const meta = readJson(path.join(ROOT, 'public/data/meta.json'));
  const designated = new Set(meta.designatedCities.map((d) => d.code));
  const ask = list.filter((e) => !(e.key in lists) && (all || e.key.length === 2 || e.key.startsWith('lm:') || designated.has(e.key)));
  if (ask.length) {
    if (!BACKUP_KEY) throw new Error('set AUDIO_BACKUP_KEY (and AUDIO_BACKUP_URL)');
    let failed = 0;
    await pool(ask, 2, async (e) => {
      const [term, reading] = e.terms[0];
      const u = new URL(TTS_LIST);
      u.searchParams.set('term', term);
      u.searchParams.set('reading', reading);
      u.searchParams.set('apiKey', BACKUP_KEY);
      try { lists[e.key] = ((await getJson(u)).audioSources ?? []).map((s) => s.name); } catch { failed++; }
      await sleep(150);
    });
    fs.writeFileSync(LISTS, JSON.stringify(lists));
    console.log(`list API: ${ask.length} asked, ${failed} failed`);
    if (failed) process.exitCode = 1;
  }
  const out = readJson(path.join(work, 'pitch.json'), {});
  const by = {};
  for (const e of list) {
    const [, reading] = e.terms[0];
    // recordings' labels were looked up per name: only those for the full name count (not a ward's short name)
    const local = (cands[e.key] ?? []).filter((c) => c.term === e.terms[0][0]).map((c) => c.label);
    const a = bestAccent([...local, ...(lists[e.key] ?? [])], reading);
    if (!a) continue;
    out[e.key] = a;
    by[a.src] = (by[a.src] ?? 0) + 1;
  }
  fs.writeFileSync(path.join(work, 'pitch.json'), JSON.stringify(out, null, 1));
  console.log(`dictionary accents found for ${Object.values(by).reduce((a, b) => a + b, 0)}/${list.length} places checked`, by);
}

/** One TTS clip per place for the public site: dictionary accent when known, otherwise the TTS default. */
async function tts() {
  fs.mkdirSync(ttsDir, { recursive: true });
  const stateFile = path.join(ROOT, 'scripts/tts-pitch.json');
  const index = readJson(indexFile, {});
  const state = readJson(stateFile, {}); // key → { p: pitch param ('' = default), src }
  const accents = readJson(path.join(work, 'pitch.json'), {});
  const list = entries();
  // A new or partial work directory must never erase a previously verified accent.
  const want = (e) => { const a = accents[e.key]; return !a ? state[e.key]?.p ?? '' : a.p ?? pitchParam(e.terms[0][1], a.n); };
  const todo = list.filter((e) => missing(index, e.key) || (!flags.includes('--missing') && state[e.key]?.p !== want(e)));
  console.log(`${todo.length} clips to make (${list.length - todo.length} up to date)`);
  if (flags.includes('--dry') || !todo.length) return;
  if (!BACKUP_KEY) throw new Error('set AUDIO_BACKUP_KEY');
  const limit = Number(flags.find((f) => f.startsWith('--limit='))?.slice(8)) || Infinity;
  if (todo.length > limit) todo.length = limit;
  const base = TTS_LIST.replace(/\/list.*$/, '/tts');
  const { decodeClip } = await import('./tts-audio.mjs');
  let ok = 0, failed = 0, stop = '';
  const flush = () => {
    fs.writeFileSync(indexFile, JSON.stringify(index));
    fs.writeFileSync(stateFile, JSON.stringify(Object.fromEntries(Object.entries(state).sort()), null, 0).replace(/},"/g, '},\n"'));
  };
  await pool(todo, 2, async (e) => {
    if (stop) return;
    const [term, reading] = e.terms[0];
    const p = want(e);
    const u = new URL(base);
    u.searchParams.set('term', term);
    u.searchParams.set('reading', reading);
    u.searchParams.set('pitch', p);
    u.searchParams.set('apiKey', BACKUP_KEY);
    for (let i = 0; i < 4; i++) {
      try {
        const r = await fetch(u, { signal: AbortSignal.timeout(30000), redirect: 'error' });
        if (r.status === 429 && i < 3) { await sleep(4000 * (i + 1)); continue; }
        if (!r.ok) {
          const msg = (await r.text().catch(() => '')).slice(0, 200);
          // out of quota: stop at once instead of retrying (every retry would be refused too)
          if ([401, 403].includes(r.status) || /limit|quota|key not found/i.test(msg)) { stop = 'authentication or quota error (HTTP ' + r.status + ')'; return; }
          throw new Error('HTTP ' + r.status);
        }
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length < 500) throw new Error('too small');
        await decodeClip(buf);
        const name = e.key.replace(':', '-') + '.mp3';
        fs.writeFileSync(path.join(ttsDir, name), buf);
        index[e.key] = name;
        state[e.key] = p ? { p, src: accents[e.key]?.label ?? state[e.key]?.src } : { p: '' };
        if (++ok % 50 === 0) flush();
        break;
      } catch (err) {
        if (i < 3) { await sleep(1000 * (i + 1)); continue; }
        if (++failed <= 8) console.warn(`  ${e.key} ${term}（${reading}）${p ? ' pitch ' + p : ''}: ${err.message}`);
      }
    }
    await sleep(150);
  });
  flush();
  if (stop) console.warn(`stopped: the TTS server said ${stop}`);
  console.log(`tts: ${ok} made, ${failed} failed, ${Object.keys(index).length}/${list.length} places have a clip`);
  if (stop || failed || ok !== todo.length) process.exitCode = 1;
}

if (cmd === 'pitch') await pitch();
else if (cmd === 'tts') await tts();
else if (cmd === 'collect') await collect();
else if (cmd === 'check') check();
else if (cmd === 'apply') apply();
else console.log('unknown command ' + cmd);
