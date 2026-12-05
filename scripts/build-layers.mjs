// Builds the extra map layers in public/data/layers/ from official open data:
//   sea.json   – depth bands + neighbouring countries' land, contoured from GEBCO_2026 (public domain)
//   rail.json  – Shinkansen + rail lines, Shinkansen stations: MLIT 国土数値情報 N02 (2025, CC BY 4.0)
//   peaks.json – GSI 日本の主な山岳標高 (1003山, 2026-03-31) + 都道府県の最高地点 (PDL1.0),
//                JMA 活火山 (111, 日本活火山総覧 第4版 + 追補) with 常時観測火山 marks
//   stats.json – 2025 census (人口等基本集計 第1-1表, e-Stat, 2026-09-29) + konbini store counts per prefecture
//                (each chain's own published table; dates below)
//
// Usage: node scripts/build-layers.mjs <download dir>
// The download dir holds (see the URLs in each section):
//   depth2/gebco_2026_n52.0_s15.0_w110.0_e160.0_geotiff.tif  GEBCO download app, 110–160°E 15–52°N, GeoTIFF
//   n02/N02-25_GML/UTF-8/N02-25_RailroadSection.geojson, N02-25_Station.geojson
//                    https://nlftp.mlit.go.jp/ksj/gml/data/N02/N02-25/N02-25_GML.zip
//   gsi/1003zan.csv  https://www.gsi.go.jp/KOKUJYOHO/MOUNTAIN/1003zan20260331.csv (Shift_JIS)
//   gsi/todofuken.pdf https://www.gsi.go.jp/KOKUJYOHO/MOUNTAIN/todofuken.pdf (coordinates from its map links)
//   jma/v_active.html https://www.data.jma.go.jp/vois/data/filing/bulletin/catalog/appendix/v_active.html
//   jma/*.html       JMA regional lists (volcanotk01/02, sapporo volcanosp, sendai volcanosn, fukuoka volcanofk)
//   census/t1-1.xlsx  e-Stat statInfId=000040506423
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contours } from 'd3-contour';
import { feature } from 'topojson-client';
import XLSX from 'xlsx';

const DL = process.argv[2];
if (!DL) { console.error('usage: node scripts/build-layers.mjs <download dir>'); process.exit(1); }
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public/data/layers');
fs.mkdirSync(OUT, { recursive: true });
const only = process.argv[3]; // build one layer: sea | rail | peaks | stats

// ---------------------------------------------------------------- projection (same LCC as build-map.sh)
// +proj=lcc +lat_1=30 +lat_2=42 +lat_0=36 +lon_0=137 +datum=WGS84
const A = 6378137, F = 1 / 298.257223563, E = Math.sqrt(2 * F - F * F);
const rad = Math.PI / 180;
const mF = (p) => Math.cos(p) / Math.sqrt(1 - E * E * Math.sin(p) ** 2);
const tF = (p) => Math.tan(Math.PI / 4 - p / 2) / ((1 - E * Math.sin(p)) / (1 + E * Math.sin(p))) ** (E / 2);
const p1 = 30 * rad, p2 = 42 * rad, p0 = 36 * rad, l0 = 137 * rad;
const N = (Math.log(mF(p1)) - Math.log(mF(p2))) / (Math.log(tF(p1)) - Math.log(tF(p2)));
const FF = mF(p1) / (N * tF(p1) ** N);
const R0 = A * FF * tF(p0) ** N;
function lcc(lon, lat) {
  const r = A * FF * tF(lat * rad) ** N, th = N * (lon * rad - l0);
  return [r * Math.sin(th), R0 - r * Math.cos(th)];
}
{ // check against a landmark projected by mapshaper (五稜郭)
  const [x, y] = lcc(140.75696111, 41.7969);
  if (Math.abs(x - 312060.4) > 2 || Math.abs(y - 647116.2) > 2) throw new Error(`projection mismatch ${x} ${y}`);
}

// ---------------------------------------------------------------- helpers
/** Douglas–Peucker on [x, y][] (metres). */
function simplify(pts, tol) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  const t2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    let best = -1, bd = t2;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i];
      let d;
      if (!L) d = (px - ax) ** 2 + (py - ay) ** 2;
      else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L));
        d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
      }
      if (d > bd) { bd = d; best = i; }
    }
    if (best > 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
const ringArea = (r) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return s / 2; };
/** Flat, delta-encoded integers in `unit` metres: [x0, y0, dx1, dy1, …]. */
function enc(pts, unit) {
  const out = [];
  let px = 0, py = 0;
  for (const [x, y] of pts) {
    const ix = Math.round(x / unit), iy = Math.round(y / unit);
    if (out.length && ix === px && iy === py) continue;
    out.push(ix - px, iy - py);
    px = ix; py = iy;
  }
  return out;
}
const write = (name, obj) => {
  const s = JSON.stringify(obj);
  fs.writeFileSync(path.join(OUT, name), s);
  console.log(`${name}: ${(s.length / 1024).toFixed(0)} KB`);
};
const prefCodes = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/meta.json'), 'utf8')).prefectures;
const prefByName = new Map(prefCodes.map((p) => [p.name, p.code]));
const prefByBase = new Map(prefCodes.map((p) => [p.base, p.code]));
/** 沖縄県 (drawn in the inset): islands south-west of 与論島, plus 硫黄鳥島. */
const isOkinawa = (lon, lat) => (lon < 128.3 && lat < 28) || (lat < 26.95 && lon < 131.5);

// ---------------------------------------------------------------- sea: depth bands + foreign land
function buildSea() {
  const file = path.join(DL, 'depth2/gebco_2026_n52.0_s15.0_w110.0_e160.0_geotiff.tif');
  const W0 = 110, N0 = 52, STEP = 4; // 15″ grid → 1′
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(16384);
  fs.readSync(fd, head, 0, head.length, 0);
  if (head.toString('ascii', 0, 2) !== 'II') throw new Error('expected a little-endian TIFF');
  const ifd = head.readUInt32LE(4);
  const tags = new Map();
  for (let i = 0, n = head.readUInt16LE(ifd); i < n; i++) {
    const e = ifd + 2 + i * 12;
    const type = head.readUInt16LE(e + 2), cnt = head.readUInt32LE(e + 4);
    tags.set(head.readUInt16LE(e), { type, cnt, v: type === 3 && cnt === 1 ? head.readUInt16LE(e + 8) : head.readUInt32LE(e + 8) });
  }
  const w = tags.get(256).v, h = tags.get(257).v;
  if (tags.get(259).v !== 1 || tags.get(258).v !== 16) throw new Error('expected uncompressed int16');
  const so = tags.get(273);
  const offs = Buffer.alloc(so.cnt * 4);
  fs.readSync(fd, offs, 0, offs.length, so.v);
  const gw = Math.floor(w / STEP), gh = Math.floor(h / STEP);
  const grid = new Float64Array(gw * gh);
  const row = Buffer.alloc(w * 2);
  for (let r = 0; r < gh * STEP; r++) {
    fs.readSync(fd, row, 0, row.length, offs.readUInt32LE(r * 4)); // one row per strip
    const gr = Math.floor(r / STEP);
    for (let c = 0; c < gw * STEP; c++) grid[gr * gw + Math.floor(c / STEP)] += row.readInt16LE(c * 2);
  }
  fs.closeSync(fd);
  for (let i = 0; i < grid.length; i++) grid[i] /= STEP * STEP;
  const cell = 1 / 60;
  const lonOf = (x) => W0 + x * cell, latOf = (y) => N0 - y * cell;

  // Japanese land, found island by island: a land component (8-connected) is Japan's if one of its cells lies
  // in a municipality of the map (coarse geometry). Those are left to the map; the rest is neighbouring land.
  const topo = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/coarse.json'), 'utf8'));
  const polys = [];
  for (const f of feature(topo, topo.objects.m).features) {
    const g = f.geometry;
    if (!g) continue;
    for (const p of g.type === 'Polygon' ? [g.coordinates] : g.coordinates) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of p[0]) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      polys.push({ p, b: [x0, y0, x1, y1] });
    }
  }
  const inRing = (r, x, y) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { if ((r[i][1] > y) !== (r[j][1] > y) && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; } return c; };
  const inJapan = (lon, lat) => {
    const [x, y] = lcc(lon, lat);
    for (const { p, b } of polys) if (x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3] && inRing(p[0], x, y) && !p.slice(1).some((hole) => inRing(hole, x, y))) return true;
    return false;
  };
  const comp = new Int32Array(gw * gh).fill(-1);
  const japan = [];
  for (let s = 0; s < grid.length; s++) {
    if (grid[s] <= 0 || comp[s] >= 0) continue;
    const id = japan.length;
    const cells = [s];
    comp[s] = id;
    for (let q = 0; q < cells.length; q++) {
      const i = cells[q], x = i % gw, y = (i / gw) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const j = ny * gw + nx;
        if (grid[j] > 0 && comp[j] < 0) { comp[j] = id; cells.push(j); }
      }
    }
    // only components near Japan need the test; test up to 40 cells spread over the island
    let jp = false;
    const lon = lonOf(cells[0] % gw), lat = latOf((cells[0] / gw) | 0);
    if (cells.length < 4000 || (lon > 122 && lon < 150 && lat > 24 && lat < 46)) {
      const stride = Math.max(1, Math.floor(cells.length / 40));
      for (let q = 0; q < cells.length && !jp; q += stride) { const i = cells[q]; jp = inJapan(lonOf((i % gw) + 0.5), latOf(((i / gw) | 0) + 0.5)); }
    }
    japan.push(jp);
  }
  const foreign = new Float64Array(grid.length);
  for (let i = 0; i < grid.length; i++) foreign[i] = grid[i] > 0 && !japan[comp[i]] ? 1 : 0;

  // open ocean (4000–6000 m) is left to the page background, so the grid's edge never shows; shallower steps are
  // drawn lighter on top, trenches (deeper than 7000 / 8500 m, contoured on the negated grid) darker
  const LEVELS = [-4000, -2000, -1000, -200], DEEP = [7000, 8500];
  const toPolys = (multi, tol, minArea) => {
    const out = [];
    for (const poly of multi.coordinates) {
      const rings = [];
      for (const ring of poly) {
        const pts = simplify(ring.map(([x, y]) => lcc(lonOf(x), latOf(y))), tol);
        if (pts.length < 4 || Math.abs(ringArea(pts)) < minArea) { if (!rings.length) break; continue; }
        rings.push(enc(pts, 100));
      }
      if (rings.length) out.push(rings);
    }
    return out;
  };
  const gen = contours().size([gw, gh]).smooth(true);
  const land = toPolys(gen.thresholds([0.5])(foreign)[0], 700, 4e6);
  const bands = LEVELS.map((t) => toPolys(gen.thresholds([t])(grid)[0], t < -1500 ? 1500 : 900, t < -1500 ? 30e6 : 8e6));
  const neg = grid.map((v) => -v);
  const deep = DEEP.map((t) => toPolys(gen.thresholds([t])(neg)[0], 1500, 30e6));
  write('sea.json', {
    src: 'GEBCO_2026 Grid (GEBCO Compilation Group 2026), 1′ means, contoured',
    unit: 100, levels: LEVELS, bands, deepLevels: DEEP, deep, land,
  });
}

// ---------------------------------------------------------------- rail
function buildRail() {
  const dir = path.join(DL, 'n02/N02-25_GML/UTF-8');
  const lines = JSON.parse(fs.readFileSync(path.join(dir, 'N02-25_RailroadSection.geojson'), 'utf8')).features;
  const stations = JSON.parse(fs.readFileSync(path.join(dir, 'N02-25_Station.geojson'), 'utf8')).features;
  const SHINKANSEN = ['北海道新幹線', '東北新幹線', '上越新幹線', '北陸新幹線', '東海道新幹線', '山陽新幹線', '九州新幹線', '西九州新幹線'];
  const OPS = { 北海道旅客鉄道: 'JR北海道', 東日本旅客鉄道: 'JR東日本', 東海旅客鉄道: 'JR東海', 西日本旅客鉄道: 'JR西日本', 四国旅客鉄道: 'JR四国', 九州旅客鉄道: 'JR九州' };
  const parts = (g) => (g.type === 'LineString' ? [g.coordinates] : g.coordinates);
  /** Sections of one line joined end to end into as few polylines as possible (N02 cuts lines at every station). */
  function chain(secs) {
    const key = (p) => `${p[0]},${p[1]}`;
    const ends = new Map();
    const used = new Uint8Array(secs.length);
    secs.forEach((s, i) => { for (const k of [key(s[0]), key(s[s.length - 1])]) { if (!ends.has(k)) ends.set(k, []); ends.get(k).push(i); } });
    const out = [];
    const next = (k) => (ends.get(k) ?? []).find((j) => !used[j]);
    for (let i = 0; i < secs.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      let line = [...secs[i]];
      for (let dir = 0; dir < 2; dir++) {
        for (;;) {
          const j = next(key(line[line.length - 1]));
          if (j === undefined) break;
          used[j] = 1;
          const s = secs[j];
          line = line.concat(key(s[0]) === key(line[line.length - 1]) ? s.slice(1) : [...s].reverse().slice(1));
        }
        line.reverse();
      }
      out.push(line);
    }
    return out;
  }
  const shin = new Map(); // line|operator → { line, op, segs }
  const groups = new Map(); // other lines: kind|line|operator → sections
  for (const f of lines) {
    const p = f.properties;
    const kind = String(p.N02_002);
    const key = kind === '1' ? `${p.N02_003}|${p.N02_004}` : `${kind === '2' ? 'jr' : 'other'}|${p.N02_003}|${p.N02_004}`;
    if (kind === '1' && !shin.has(key)) shin.set(key, { line: p.N02_003, op: OPS[p.N02_004] ?? p.N02_004, segs: [] });
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(...parts(f.geometry));
  }
  const jr = [], other = [], okinawa = [];
  for (const [key, secs] of groups) {
    for (const c of chain(secs)) {
      const pts = c.map(([lon, lat]) => lcc(lon, lat));
      if (shin.has(key)) { shin.get(key).segs.push(enc(simplify(pts, 15), 10)); continue; }
      const seg = enc(simplify(pts, 40), 10);
      if (seg.length < 4) continue;
      if (isOkinawa(c[0][0], c[0][1])) okinawa.push(seg);
      else (key.startsWith('jr') ? jr : other).push(seg);
    }
  }
  // Shinkansen stations: one per station group, with every line through it
  const st = new Map();
  for (const f of stations) {
    const p = f.properties;
    if (String(p.N02_002) !== '1') continue;
    const g = p.N02_005g;
    const c = f.geometry.coordinates;
    const mid = c[Math.floor(c.length / 2)];
    let s = st.get(g);
    if (!s) st.set(g, (s = { name: p.N02_005, at: lcc(mid[0], mid[1]), lines: [] }));
    if (!s.lines.includes(p.N02_003)) s.lines.push(p.N02_003);
  }
  const order = (l) => SHINKANSEN.indexOf(l);
  write('rail.json', {
    src: '国土数値情報（鉄道データ N02, 2025年12月31日時点）（国土交通省）を加工して作成',
    unit: 10,
    shinkansen: [...shin.values()].sort((a, b) => order(a.line) - order(b.line)),
    jr, other, okinawa,
    stations: [...st.values()].map((s) => ({ name: s.name, x: Math.round(s.at[0] / 10), y: Math.round(s.at[1] / 10), lines: s.lines.sort((a, b) => order(a) - order(b)) })),
  });
}

// ---------------------------------------------------------------- mountains + volcanoes
function buildPeaks() {
  const csv = new TextDecoder('shift_jis').decode(fs.readFileSync(path.join(DL, 'gsi/1003zan.csv')));
  const rows = csv.trim().split(/\r?\n/).slice(1).map((l) => l.split(','));
  const peaks = [];
  for (const [, , name, kana, elev, kind, prefs, lat, lon] of rows) {
    const pref = prefs.split(/\s+/).map((n) => prefByName.get(n)).filter(Boolean);
    const [x, y] = lcc(+lon, +lat);
    peaks.push({ name, kana, h: +elev, pref, x: Math.round(x / 10), y: Math.round(y / 10), ...(isOkinawa(+lon, +lat) ? { ok: 1 } : {}) });
  }
  // 都道府県の最高地点 (GSI, 2025-04-01): names from the table, positions from its 地理院地図 links (same order)
  const HIGH = [
    ['北海道', '大雪山＜旭岳＞', 'たいせつざん＜あさひだけ＞', 2291], ['青森県', '岩木山', 'いわきさん', 1624], ['岩手県', '岩手山', 'いわてさん', 2038],
    ['宮城県', '蔵王山＜屏風岳＞', 'ざおうざん＜びょうぶだけ＞', 1825], ['秋田県', '鳥海山東側の山腹', 'ちょうかいさん', 1757], ['山形県', '鳥海山＜新山＞', 'ちょうかいさん＜しんざん＞', 2236],
    ['福島県', '燧ヶ岳＜柴安嵓＞', 'ひうちがたけ＜しばやすぐら＞', 2356], ['茨城県', '八溝山', 'やみぞさん', 1022], ['栃木県', '白根山', 'しらねさん', 2578],
    ['群馬県', '白根山', 'しらねさん', 2578], ['埼玉県', '三宝山', 'さんぽうさん', 2483], ['千葉県', '愛宕山', 'あたごやま', 408],
    ['東京都', '雲取山', 'くもとりやま', 2017], ['神奈川県', '丹沢山＜蛭ヶ岳＞', 'たんざわさん＜ひるがたけ＞', 1673], ['新潟県', '小蓮華山', 'これんげさん', 2766],
    ['富山県', '立山＜大汝山＞', 'たてやま＜おおなんじやま＞', 3015], ['石川県', '白山＜御前峰＞', 'はくさん＜ごぜんがみね＞', 2702], ['福井県', '三ノ峰南側の頂', 'さんのみね', 2095],
    ['山梨県', '富士山＜剣ヶ峯＞', 'ふじさん＜けんがみね＞', 3776], ['長野県', '奥穂高岳', 'おくほたかだけ', 3190], ['岐阜県', '奥穂高岳', 'おくほたかだけ', 3190],
    ['静岡県', '富士山＜剣ヶ峯＞', 'ふじさん＜けんがみね＞', 3776], ['愛知県', '茶臼山', 'ちゃうすやま', 1416], ['三重県', '大台ヶ原山＜日出ヶ岳＞', 'おおだいがはらざん＜ひでがたけ＞', 1695],
    ['滋賀県', '伊吹山', 'いぶきやま', 1377], ['京都府', '皆子山', 'みなこやま', 971], ['大阪府', '金剛山南東の頂', 'こんごうさん', 1056],
    ['兵庫県', '氷ノ山', 'ひょうのせん', 1510], ['奈良県', '八経ヶ岳', 'はっきょうがだけ', 1915], ['和歌山県', '龍神岳', 'りゅうじんだけ', 1382],
    ['鳥取県', '大山＜剣ヶ峰＞', 'だいせん＜けんがみね＞', 1729], ['島根県', '恐羅漢山', 'おそらかんざん', 1346], ['岡山県', '後山', 'うしろやま', 1344],
    ['広島県', '恐羅漢山', 'おそらかんざん', 1346], ['山口県', '寂地山', 'じゃくちさん', 1337], ['徳島県', '剣山', 'つるぎさん', 1955],
    ['香川県', '竜王山', 'りゅうおうざん', 1060], ['愛媛県', '石鎚山＜天狗岳＞', 'いしづちさん＜てんぐだけ＞', 1982], ['高知県', '三嶺', 'さんれい', 1894],
    ['福岡県', '釈迦岳南西の頂', 'しゃかだけ', 1229], ['佐賀県', '多良岳＜経ヶ岳＞', 'たらだけ＜きょうがだけ＞', 1076], ['長崎県', '雲仙岳＜平成新山＞', 'うんぜんだけ＜へいせいしんざん＞', 1483],
    ['熊本県', '国見岳', 'くにみだけ', 1739], ['大分県', 'くじゅう連山＜中岳＞', 'くじゅうれんざん＜なかだけ＞', 1791], ['宮崎県', '祖母山', 'そぼさん', 1756],
    ['鹿児島県', '宮之浦岳', 'みやのうらだけ', 1936], ['沖縄県', '於茂登岳', 'おもとだけ', 526],
  ];
  const pdf = fs.readFileSync(path.join(DL, 'gsi/todofuken.pdf')).toString('latin1');
  const at = [...pdf.matchAll(/maps\.gsi\.go\.jp\/#\d+\/([\d.]+)\/([\d.]+)\//g)].map((m) => [+m[2], +m[1]]);
  if (at.length !== 47) throw new Error(`todofuken.pdf: ${at.length} links`);
  const high = HIGH.map(([pref, name, kana, h], i) => {
    const [x, y] = lcc(at[i][0], at[i][1]);
    return { pref: prefByName.get(pref), name, kana, h, x: Math.round(x / 10), y: Math.round(y / 10), ...(isOkinawa(...at[i]) ? { ok: 1 } : {}) };
  });

  // JMA active volcanoes: the national table (degrees / minutes / seconds; first row = the main summit)
  const cells = (s) => [...s.matchAll(/<t[dh][^>]*>([\s\S]*?)(?=<t[dh]|<\/tr|$)/gi)].map((c) => c[1].replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim());
  const vt = fs.readFileSync(path.join(DL, 'jma/v_active.html'), 'utf8');
  const volc = [];
  for (const part of vt.split(/<tr/i).slice(1)) {
    const r = cells(part);
    if (!/^\d+$/.test(r[0]) || r.length < 10) continue;
    const lat = +r[3] + r[4] / 60 + r[5] / 3600, lon = +r[6] + r[7] / 60 + r[8] / 3600;
    const [x, y] = lcc(lon, lat);
    volc.push({ no: +r[0], name: r[1].replace(/\s+/g, ''), roma: r[2].replace(/\s+/g, ' ').trim(), h: +r[9], x: Math.round(x / 10), y: Math.round(y / 10), ...(isOkinawa(lon, lat) ? { ok: 1 } : {}) });
  }
  if (volc.length !== 111) throw new Error(`volcanoes: ${volc.length}`);
  // 常時観測火山: ○ in the regional lists
  const watched = new Set();
  for (const f of fs.readdirSync(path.join(DL, 'jma')).filter((f) => /volcano(tk0[12]|sp|sn|fk)\.html$/.test(f))) {
    const t = fs.readFileSync(path.join(DL, 'jma', f), 'utf8');
    for (const part of t.split(/<tr/i).slice(1)) {
      if (!part.includes('○')) continue;
      const a = part.match(/<a [^>]*index\.html"[^>]*>([^<]+)</);
      if (a) watched.add(a[1].trim());
    }
  }
  for (const v of volc) if (watched.has(v.name) || [...watched].some((w) => w.startsWith(v.name))) v.watch = 1;
  // readings: from the GSI list where it has the same mountain, else none
  const kanaOf = new Map();
  for (const p of peaks) { const base = p.name.replace(/＜.*$/, '').replace(/（.*$/, ''); if (!kanaOf.has(base)) kanaOf.set(base, p.kana.replace(/＜.*$/, '').replace(/（.*$/, '')); }
  for (const v of volc) { const k = kanaOf.get(v.name); if (k) v.kana = k; }
  // the rest (islands, sea mounts, volcano groups, 北方領土) by JMA number
  const KANA = {
    1: 'しれとこいおうざん', 3: 'てんちょうざん', 4: 'ましゅう', 8: 'まるやま', 14: 'くったら', 17: 'にせこ', 18: 'ほっかいどうこまがたけ',
    20: 'おしまおおしま', 21: 'おそれざん', 24: 'とわだ', 25: 'あきたやけやま', 28: 'あきたこまがたけ', 31: 'なるこ', 32: 'ひじおり',
    34: 'あづまやま', 37: 'ぬまざわ', 42: 'にっこうしらねさん', 45: 'くさつしらねさん', 48: 'にいがたやけやま', 50: 'みだがはら',
    52: 'あかんだなやま', 58: 'いずとうぶかざんぐん', 59: 'いずおおしま', 60: 'としま', 61: 'にいじま', 62: 'こうづしま', 63: 'みやけじま',
    64: 'みくらじま', 65: 'はちじょうじま', 66: 'あおがしま', 67: 'べよねーすれつがん', 68: 'すみすじま', 69: 'いずとりしま', 70: 'そうふがん',
    71: 'にしのしま', 72: 'かいかたかいざん', 73: 'かいとくかいざん', 74: 'ふんかあさね', 75: 'いおうとう', 76: 'きたふくとくたい',
    77: 'ふくとくおかのば', 78: 'みなみひよしかいざん', 79: 'にっこうかいざん', 81: 'あぶかざんぐん', 82: 'つるみだけ・がらんだけ', 84: 'くじゅうさん',
    87: 'ふくえかざんぐん', 89: 'よねまる・すみよしいけ', 90: 'わかみこ', 91: 'さくらじま', 92: 'いけだ・やまがわ', 94: 'さつまいおうじま',
    95: 'くちのえらぶじま', 96: 'くちのしま', 97: 'なかのしま', 98: 'すわのせじま', 99: 'いおうとりしま', 100: 'いりおもてじまほくほくとうかいていかざん',
    101: 'もよろだけ', 102: 'ちりっぷさん', 103: 'さしうすだけ', 104: 'おだもいさん', 105: 'えとろふやけやま', 106: 'えとろふあとさぬぷり',
    107: 'べるたるべさん', 108: 'るるいだけ', 109: 'ちゃちゃだけ', 110: 'らうすやま', 111: 'とまりやま',
  };
  for (const v of volc) { if (KANA[v.no]) v.kana = KANA[v.no]; if (v.no >= 101) v.nt = 1; } // 101–111: 北方領土
  console.log(`volcanoes: ${volc.length}, 常時観測 ${volc.filter((v) => v.watch).length}, with kana ${volc.filter((v) => v.kana).length}`);
  write('peaks.json', {
    src: ['国土地理院「日本の主な山岳標高」(2026年3月31日)・「都道府県の最高地点」(2025年4月1日)', '気象庁「日本の活火山表」(日本活火山総覧 第4版・追補版)'],
    unit: 10, peaks, high, volcanoes: volc,
  });
}

// ---------------------------------------------------------------- census + konbini
function buildStats() {
  const wb = XLSX.readFile(path.join(DL, 'census/t1-1.xlsx'));
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
  const pop = {};
  for (const r of rows) {
    const code = r[5], name = String(r[6] ?? '');
    if (!/^\d{5}$/.test(code ?? '') || name.includes('旧：') || typeof r[7] !== 'number') continue;
    const id = code.endsWith('000') ? code.slice(0, 2) : code;
    if (id === '00') continue;
    pop[id] = [r[7], r[10], r[15]]; // 2025, 2020 (組替), density per km²
  }
  // Konbini store counts by prefecture, as each chain publishes them
  const SEJ = { 北海道: 988, 青森: 112, 岩手: 167, 宮城: 446, 秋田: 127, 山形: 187, 福島: 456, 茨城: 650, 栃木: 483, 群馬: 494, 埼玉: 1276, 千葉: 1199, 東京: 2946, 神奈川: 1542, 新潟: 431, 富山: 139, 石川: 139, 福井: 73, 山梨: 209, 長野: 452, 岐阜: 194, 静岡: 762, 愛知: 1073, 三重: 177, 滋賀: 222, 京都: 351, 大阪: 1324, 兵庫: 695, 奈良: 137, 和歌山: 87, 鳥取: 65, 島根: 74, 岡山: 321, 広島: 596, 山口: 313, 徳島: 83, 香川: 124, 愛媛: 139, 高知: 52, 福岡: 1061, 佐賀: 193, 長崎: 210, 熊本: 388, 大分: 190, 宮崎: 209, 鹿児島: 214, 沖縄: 212 };
  const FM = { 北海道: 257, 青森: 179, 岩手: 187, 宮城: 322, 秋田: 122, 山形: 123, 福島: 176, 茨城: 328, 栃木: 220, 群馬: 113, 埼玉: 777, 千葉: 651, 東京: 2444, 神奈川: 1012, 山梨: 82, 長野: 263, 新潟: 163, 富山: 150, 石川: 245, 福井: 150, 岐阜: 343, 静岡: 509, 愛知: 1625, 三重: 398, 滋賀: 156, 京都: 331, 大阪: 1362, 兵庫: 520, 奈良: 149, 和歌山: 106, 鳥取: 66, 島根: 62, 岡山: 230, 広島: 251, 山口: 91, 徳島: 77, 香川: 118, 愛媛: 208, 高知: 98, 福岡: 556, 佐賀: 77, 長崎: 153, 熊本: 193, 大分: 117, 宮崎: 134, 鹿児島: 250, 沖縄: 337 };
  const LAWSON = { 北海道: 730, 青森: 279, 秋田: 180, 岩手: 180, 宮城: 264, 山形: 106, 福島: 166, 栃木: 197, 群馬: 234, 埼玉: 683, 千葉: 589, 茨城: 214, 東京: 1639, 神奈川: 1067, 新潟: 226, 山梨: 135, 長野: 173, 石川: 105, 富山: 171, 福井: 109, 静岡: 280, 愛知: 707, 岐阜: 175, 三重: 142, 京都: 327, 滋賀: 149, 奈良: 139, 和歌山: 156, 大阪: 1200, 兵庫: 692, 岡山: 248, 広島: 315, 山口: 135, 鳥取: 135, 島根: 137, 香川: 134, 愛媛: 209, 徳島: 135, 高知: 138, 福岡: 535, 佐賀: 78, 長崎: 130, 大分: 203, 熊本: 169, 宮崎: 111, 鹿児島: 202, 沖縄: 269 };
  const SECOMA = { 北海道: 1087, 茨城: 92, 埼玉: 10 };
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  if (sum(SEJ) !== 21982 || sum(FM) !== 16481 || sum(LAWSON) !== 14697) throw new Error('konbini totals');
  const chains = [
    { key: 'sej', name: 'セブン‐イレブン', asOf: '2026年11月末', src: 'https://www.sej.co.jp/company/tenpo.html', n: SEJ },
    { key: 'fm', name: 'ファミリーマート', asOf: '2026年10月31日', src: 'https://www.family.co.jp/company/familymart/store.html', n: FM },
    { key: 'lawson', name: 'ローソン', asOf: '2026年2月末', src: 'https://www.lawson.co.jp/company/corporate/data/sales/', note: 'ナチュラルローソン・ローソンストア100を含む', n: LAWSON },
    { key: 'secoma', name: 'セイコーマート', asOf: '2026年9月末', src: 'セコマ公表の道県別店舗数（同社の採用情報に掲載）', n: SECOMA },
  ];
  const konbini = {};
  for (const p of prefCodes) konbini[p.code] = chains.map((c) => c.n[p.base] ?? 0);
  write('stats.json', {
    census: { src: '令和7年国勢調査 人口等基本集計 第1-1表（総務省統計局, 2026年9月29日公表, e-Stat）を加工して作成', pop },
    konbini: { chains: chains.map(({ n, ...c }) => c), n: konbini },
  });
}

if (!only || only === 'stats') buildStats();
if (!only || only === 'peaks') buildPeaks();
if (!only || only === 'rail') buildRail();
if (!only || only === 'sea') buildSea();
