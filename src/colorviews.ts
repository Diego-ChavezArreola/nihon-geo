// Learning-aid colours for the map (自由探索 → 色分け): municipalities by how their 市・町・村 is read
// (し / まち・ちょう / むら・そん / く), by type, by region, or painted by hand. Each view gives a colour per
// place plus a legend; a legend entry can be picked to light up just those places.
// Also: which places share a name or a reading (search + the place card).
import { db, type Muni } from './data';
import { dataChanged, type ColorView } from './config';
import { statsNow } from './layers';
import { addons } from './addons';

export interface LegendEntry { key: string; label: string; sub?: string; color: string; ids: string[] }
export interface ColorResult { tints: Map<string, string>; legend: LegendEntry[] }

export const COLOR_VIEWS: [ColorView, string][] = [
  ['none', 'なし'], ['suffix', '読み方（し・まち・ちょう…）'], ['type', '種別'], ['region', '地方'],
  ['gyo', '読みの頭文字（あ行・か行…）'], ['nchars', '名前の文字数'], ['kanji', '名前の漢字（山・川・田…）'], ['samename', '同じ名前（ほかにもある？）'],
  ['pop', '人口（2025年）'], ['density', '人口密度'], ['popchange', '人口の増減（2020→2025年）'], ['konbini', 'コンビニ（県で一番多いチェーン）'],
  ['paint', '自分で塗る'],
];
/** Views coloured from the census / konbini numbers (layers/stats.json, loaded on first use). */
export const STAT_VIEWS: ColorView[] = ['pop', 'density', 'popchange', 'konbini'];

// Colours come from the theme's palette (themeTones): one hue per family ([family, shade]), the first being the
// theme's own colour, and two readings of one kanji (まち・ちょう, むら・そん) share a hue in its two shades.
type Tone = [number, 0 | 1];
const SUFFIX: { key: string; label: string; sub: string; t: Tone }[] = [
  { key: 'し', label: '市（し）', sub: '市', t: [0, 0] },
  { key: 'く', label: '区（く）', sub: '区', t: [2, 0] },
  { key: 'まち', label: '町（まち）', sub: '町', t: [1, 0] },
  { key: 'ちょう', label: '町（ちょう）', sub: '町', t: [1, 1] },
  { key: 'むら', label: '村（むら）', sub: '村', t: [3, 0] },
  { key: 'そん', label: '村（そん）', sub: '村', t: [3, 1] },
];
const TYPE_MUNI: { key: string; label: string; t: Tone; test: (m: Muni) => boolean }[] = [
  { key: 'designated', label: '政令指定都市', t: [2, 0], test: (m) => m.type === 'designated' || (m.type === 'ward' && !!m.cityCode) },
  { key: 'city', label: '市', t: [0, 0], test: (m) => m.type === 'city' },
  { key: 'special', label: '特別区（東京23区）', t: [2, 1], test: (m) => m.type === 'special' },
  { key: 'town', label: '町', t: [1, 0], test: (m) => m.type === 'town' },
  { key: 'village', label: '村', t: [3, 0], test: (m) => m.type === 'village' },
];
const TYPE_PREF: Record<string, [string, Tone]> = { 県: ['県', [0, 0]], 都: ['都', [1, 0]], 道: ['道', [2, 0]], 府: ['府', [3, 0]] };
const PREF_READ: Record<string, string> = { 都: 'と', 道: 'どう', 府: 'ふ', 県: 'けん' };

/** Colours for `view` on the given layer ('pref' | 'muni'); `ids` = the regions on the map. */
export function colorsFor(view: ColorView, layer: 'pref' | 'muni' | 'lm', ids: string[]): ColorResult {
  const tints = new Map<string, string>();
  const legend: LegendEntry[] = [];
  const entry = (key: string, label: string, color: string, sub?: string) => {
    let e = legend.find((x) => x.key === key);
    if (!e) { e = { key, label, color, sub, ids: [] }; legend.push(e); }
    return e;
  };
  const put = (id: string, e: LegendEntry) => { tints.set(id, e.color); e.ids.push(id); };
  if (view === 'none') return { tints, legend };
  for (const a of addons) { const r = a.colors?.(view, layer, ids); if (r) return r; }
  if (view === 'paint') {
    const paint = getPaint();
    for (const c of PAINT) entry(c, '', paintColor(c));
    for (const id of ids) { const c = paint[id]; if (c) put(id, entry(c, '', paintColor(c))); }
    return { tints, legend };
  }
  const muniLayer = layer === 'muni';
  if (view === 'suffix') {
    const tone = themeTones(4);
    if (muniLayer) for (const s of SUFFIX) entry(s.key, s.label, tone(s.t), s.sub);
    for (const id of ids) {
      if (!muniLayer) {
        const k = db.prefByCode.get(id)?.name.slice(-1) ?? '';
        if (TYPE_PREF[k]) put(id, entry(k, `${k}（${PREF_READ[k]}）`, tone(TYPE_PREF[k][1])));
        continue;
      }
      const m = db.muniByCode.get(id);
      const s = m && SUFFIX.find((x) => x.key === m.suffixKana);
      if (s) put(id, entry(s.key, s.label, tone(s.t), s.sub));
    }
  } else if (view === 'type') {
    const tone = themeTones(4);
    if (muniLayer) for (const t of TYPE_MUNI) entry(t.key, t.label, tone(t.t));
    for (const id of ids) {
      if (!muniLayer) {
        const k = db.prefByCode.get(id)?.name.slice(-1) ?? '';
        const t = TYPE_PREF[k];
        if (t) put(id, entry(k, t[0], tone(t[1])));
        continue;
      }
      const m = db.muniByCode.get(id);
      const t = m && TYPE_MUNI.find((x) => x.test(m));
      if (t) put(id, entry(t.key, t.label, tone(t.t)));
    }
  } else if (view === 'region') {
    const pal = themePalette(db.regions.length);
    db.regions.forEach(([r], i) => entry(r, r, pal[i]));
    const regionOf = new Map<string, string>();
    for (const [r, codes] of db.regions) for (const c of codes) regionOf.set(c, r);
    for (const id of ids) {
      const pref = id.length === 2 ? id : db.muniByCode.get(id)?.pref;
      const r = pref && regionOf.get(pref);
      if (r) put(id, legend.find((x) => x.key === r)!);
    }
  } else if (view === 'konbini') {
    const st = statsNow();
    if (!st) return { tints, legend };
    const pal = themePalette(st.konbini.chains.length);
    st.konbini.chains.forEach((c, i) => entry(c.key, c.name, pal[i]));
    for (const id of ids) {
      const n = st.konbini.n[id.length === 2 ? id : db.muniByCode.get(id)?.pref ?? id.slice(0, 2)];
      if (!n) continue;
      const top = n.indexOf(Math.max(...n));
      put(id, legend[top]);
    }
  } else if (view === 'pop' || view === 'density') {
    const st = statsNow();
    if (!st) return { tints, legend };
    const classes = (view === 'pop' ? POP_SIZE : DENSITY)[muniLayer ? 'muni' : 'pref'];
    const cs = seqColors(classes.length);
    classes.forEach(([, label], i) => entry('c' + i, label, cs[i]));
    for (const id of ids) {
      const p = st.census.pop[id];
      const v = p && (view === 'pop' ? p[0] : p[2]);
      if (!v || !(v > 0)) continue;
      put(id, legend[classes.findIndex(([below]) => v < below)]);
    }
  } else if (view === 'gyo') {
    const pal = themePalette(GYO.length);
    GYO.forEach(([k], i) => entry(k, k + '行', pal[i]));
    for (const id of ids) {
      const c = placeById(id)?.baseKana[0];
      const i = c ? GYO.findIndex(([, s]) => s.includes(c)) : -1;
      if (i >= 0) put(id, legend[i]);
    }
  } else if (view === 'nchars') {
    const tone = themeTones(4);
    const labels = ['1文字', '2文字', '3文字', '4文字以上'];
    labels.forEach((l, i) => entry('n' + i, l, tone([i, 0])));
    for (const id of ids) {
      const b = placeById(id)?.base;
      if (b) put(id, legend[Math.min([...b].length, 4) - 1]);
    }
  } else if (view === 'kanji') {
    const pal = themePalette(KANJI.length);
    KANJI.forEach(([k, label], i) => entry(k, label, pal[i]));
    for (const id of ids) {
      const b = placeById(id)?.base ?? '';
      for (const ch of b) {
        const i = KANJI.findIndex(([, , set]) => set.includes(ch));
        if (i >= 0) { put(id, legend[i]); break; }
      }
    }
  } else if (view === 'samename') {
    const tone = themeTones(3);
    entry('same', '同じ漢字の名前がほかにもある', tone([0, 0]));
    entry('read', '同じ読みの名前がある（漢字はちがう）', tone([1, 0]));
    entry('only', 'ほかにない名前', mixHex(themeVar('--sub-color'), themeVar('--sub-alt-color'), 0.3));
    for (const id of ids) {
      const p = placeById(id);
      if (!p) continue;
      put(id, legend[otherSameName(p).length ? 0 : otherSameReading(p).length ? 1 : 2]);
    }
  } else if (view === 'popchange') {
    const st = statsNow();
    if (!st) return { tints, legend };
    const cs = changeColors();
    POP_CLASSES.forEach((c, i) => entry(c.key, c.label, cs[i]));
    for (const id of ids) {
      const ch = popChange(id);
      if (ch === null) continue;
      put(id, legend[POP_CLASSES.findIndex((c) => ch < c.below)]);
    }
  }
  // on the municipality layer every kind is listed (a 0 says "none in this range"); elsewhere only the ones present
  return { tints, legend: legend.filter((e) => e.ids.length || (muniLayer && (view === 'suffix' || view === 'type'))) };
}

// ---------------------------------------------------------------- census: population and density (2025)
/** [upper bound, label] per class, smallest first; prefectures and municipalities on their own scales. */
type Classes = [number, string][];
const POP_SIZE: { pref: Classes; muni: Classes } = {
  pref: [[1e6, '100万人未満'], [1.5e6, '100万〜150万人'], [2.5e6, '150万〜250万人'], [5e6, '250万〜500万人'], [Infinity, '500万人以上']],
  muni: [[5e3, '5千人未満'], [2e4, '5千〜2万人'], [5e4, '2万〜5万人'], [2e5, '5万〜20万人'], [1e6, '20万〜100万人'], [Infinity, '100万人以上']],
};
const DENSITY: { pref: Classes; muni: Classes } = {
  pref: [[100, '100人/km² 未満'], [200, '100〜200人/km²'], [400, '200〜400人/km²'], [1000, '400〜1,000人/km²'], [Infinity, '1,000人/km² 以上']],
  muni: [[25, '25人/km² 未満'], [100, '25〜100人/km²'], [400, '100〜400人/km²'], [1500, '400〜1,500人/km²'], [5000, '1,500〜5,000人/km²'], [Infinity, '5,000人/km² 以上']],
};
/** Up to n classes with about as many values in each: each class's upper bound (repeats merged). */
export function evenClasses(vals: number[], n = 5): number[] {
  const v = [...vals].sort((a, b) => a - b);
  return [...new Set(Array.from({ length: Math.min(n, v.length) }, (_, i) => v[Math.min(v.length - 1, Math.ceil((v.length * (i + 1)) / n) - 1)]))];
}
/** 「3〜5 枚」: class i of evenClasses' bounds over whole numbers from `min`; the last one open ended. */
export function classLabel(bounds: number[], i: number, min: number, unit = ''): string {
  const lo = i ? bounds[i - 1] + 1 : min, hi = bounds[i];
  return lo >= hi ? `${hi}${unit}` : i === bounds.length - 1 ? `${lo}${unit}以上` : `${lo}〜${hi}${unit}`;
}
/** Sequential: from just off the plain land to the theme's own colour — or, when that is too close to the land
 *  (a theme whose land and accent share a hue), whichever of its colours stands furthest from it. */
export function seqColors(n: number): string[] {
  const land = mixHex(themeVar('--sub-color'), themeVar('--sub-alt-color'), 0.58);
  const L = oklab(land);
  const far = (h: string) => { const q = oklab(h); return Math.hypot(q[0] - L[0], q[1] - L[1], q[2] - L[2]); };
  const own = [themeVar('--main-color'), slotColor(mainSlot())].sort((a, b) => far(b) - far(a))[0];
  const c = far(own) > 0.22 ? own : [own, themeVar('--text-color'), ...SLOTS.map((s) => slotColor(s))].sort((a, b) => far(b) - far(a))[0];
  return Array.from({ length: n }, (_, i) => mixHex(c, land, 0.24 + 0.76 * (i / (n - 1)) ** 0.9));
}

// ---------------------------------------------------------------- names
const GYO: [string, string][] = [
  ['あ', 'あいうえおぁぃぅぇぉゔ'], ['か', 'かきくけこがぎぐげご'], ['さ', 'さしすせそざじずぜぞ'], ['た', 'たちつてとだぢづでど'],
  ['な', 'なにぬねの'], ['は', 'はひふへほばびぶべぼぱぴぷぺぽ'], ['ま', 'まみむめも'], ['や', 'やゆよゃゅょ'], ['ら', 'らりるれろ'], ['わ', 'わをん'],
];
/** Nature kanji in place names: the first one in the name wins (山田 → 山). */
const KANJI: [string, string, string][] = [
  ['山', '山', '山'], ['川', '川・河', '川河'], ['田', '田', '田'], ['島', '島', '島嶋'], ['野', '野', '野'],
  ['原', '原', '原'], ['沢', '沢', '沢澤'], ['井', '井', '井'], ['木', '木・林・森', '木林森'], ['岡', '岡', '岡'],
];
/** Other places written / read like this one (by base name, so 府中市 and 府中町 match). */
export function otherSameName(p: Place): Place[] { return sameName(p.base).filter((q) => q.id !== p.id); }
export function otherSameReading(p: Place): Place[] { return sameReading(p.baseKana).filter((q) => q.id !== p.id); }

// ---------------------------------------------------------------- census: population change 2020 → 2025
const POP_CLASSES = [
  { key: 'm10', label: '−10% 以上減', below: -10 },
  { key: 'm5', label: '−5〜−10%', below: -5 },
  { key: 'm2', label: '−2〜−5%', below: -2 },
  { key: 'm0', label: '0〜−2%', below: 0 },
  { key: 'p0', label: '0〜+2%', below: 2 },
  { key: 'p2', label: '+2% 以上増', below: Infinity },
];
/** % change 2020 → 2025 (a designated city: the whole city when its wards are not split out), or null. */
export function popChange(id: string): number | null {
  const p = statsNow()?.census.pop[id];
  return p && p[0] > 0 && p[1] > 0 ? ((p[0] - p[1]) / p[1]) * 100 : null;
}
/** Diverging: decline in the theme's red (deeper = more), growth in its main colour's hue (blue when that is a red). */
function changeColors(): string[] {
  const land = mixHex(themeVar('--sub-color'), themeVar('--sub-alt-color'), 0.58);
  const down = slotColor('red');
  const m = mainSlot();
  const up = slotColor(m === 'red' || m === 'orange' || m === 'pink' ? 'blue' : m);
  // the mildest classes sit near the plain land, the strongest are the palette colour itself
  const at = (c: string, t: number) => mixHex(c, land, 0.18 + 0.82 * t);
  return [at(down, 1), at(down, 0.62), at(down, 0.32), at(down, 0.08), at(up, 0.3), at(up, 0.85)];
}

// ---------------------------------------------------------------- theme colours
// Every theme has a full palette (theme.ts → --pal-red … --pal-pink, each with a second shade --pal-*-2): its
// published one, or one grown from its own colours. The map uses those colours as they are — no muted wheel.
type Lab = [number, number, number];
const SLOTS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'] as const;
type Slot = (typeof SLOTS)[number];
const toLin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const rgbOf = (hex: string): [number, number, number] => {
  let h = hex.trim().replace('#', '');
  if (h.length === 3) h = h.split('').map((x) => x + x).join('');
  const n = parseInt(h.slice(0, 6), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
function oklab(hex: string): Lab {
  const [r, g, b] = rgbOf(hex).map((v) => toLin(v / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const hexOf = (c: number[]) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
/** `a` at weight t, `b` at 1 − t. */
export const mixHex = (a: string, b: string, t: number) => { const x = rgbOf(a), y = rgbOf(b); return hexOf(x.map((v, i) => v * t + y[i] * (1 - t))); };
export const themeVar = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || '#888888';
const slotColor = (s: Slot, shade: 0 | 1 = 0) => themeVar(`--pal-${s}${shade ? '-2' : ''}`);
/** The palette hue the theme's main colour belongs to (its caret's or sub colour's when the main colour is grey). */
function mainSlot(): Slot {
  for (const v of ['--main-color', '--caret-color', '--sub-color']) {
    const [, a, b] = oklab(themeVar(v));
    if (Math.hypot(a, b) < 0.05) continue;
    const lab = oklab(themeVar(v));
    let best: Slot = 'blue', d = Infinity;
    for (const s of SLOTS) {
      const q = oklab(slotColor(s));
      const e = Math.hypot(lab[1] - q[1], lab[2] - q[2]); // by colour, not lightness: a shade moved off the land still counts
      if (e < d) { d = e; best = s; }
    }
    return best;
  }
  return 'blue';
}
/** The palette's hues in the order they are handed out: the main colour's first, then each next one three steps
 *  round the wheel (red → green → purple → orange …), so places listed next to each other — neighbouring regions,
 *  the commonest kinds — get clearly different colours, and a short list still spans the whole palette. */
function slotOrder(): Slot[] {
  const i0 = SLOTS.indexOf(mainSlot());
  return SLOTS.map((_, i) => SLOTS[(i0 + i * 3) % 8]);
}
/** `n` colours of the current theme's palette (regions, chains): the main shades first, then the second shades. */
export function themePalette(n: number): string[] {
  const order = slotOrder();
  return Array.from({ length: n }, (_, i) => slotColor(order[i % 8], i >= 8 ? 1 : 0));
}
/** `n` line colours (Shinkansen by operator): the palette's hues in the same order, each in whichever of its two
 *  shades stands further from the land, so a thin line still reads. */
export function lineColors(n: number): string[] {
  const land = oklab(mixHex(themeVar('--sub-color'), themeVar('--sub-alt-color'), 0.58));
  const far = (h: string) => { const q = oklab(h); return Math.hypot(q[0] - land[0], q[1] - land[1], q[2] - land[2]); };
  return slotOrder().concat(slotOrder()).slice(0, n).map((s) => {
    const [a, b] = [slotColor(s), slotColor(s, 1)];
    return far(b) > far(a) * 1.15 ? b : a;
  });
}
/** `families` hues of the palette, each in its two shades. */
function themeTones(families: number): (t: Tone) => string {
  const order = slotOrder().slice(0, families);
  return (t) => slotColor(order[t[0]], t[1]);
}

// ---------------------------------------------------------------- hand painting
/** Paint colours are stored as slots (p0…p8) so they follow the theme: the palette's eight hues (red, orange,
 *  yellow, green, cyan, blue, purple, pink) and a neutral. */
export const PAINT = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'];
export function paintColor(slot: string): string {
  const i = PAINT.indexOf(slot);
  if (i < 0) return slot.startsWith('#') ? slot : '#888888';
  return i === 8 ? themeVar('--sub-color') : slotColor(SLOTS[i]);
}
// before slots: the fixed colours, in slot order
const OLD_PAINT = ['#e0474f', '#f08c3a', '#f2c037', '#47b36b', '#3fc1b0', '#4aa3df', '#a06cd5', '#e05fa0', '#8a8f98'];
const PAINT_KEY = 'nihongeo-paint';
let paintCache: Record<string, string> | null = null;
export function getPaint(): Record<string, string> {
  if (!paintCache) {
    try { paintCache = JSON.parse(localStorage.getItem(PAINT_KEY) || '{}') as Record<string, string>; } catch { paintCache = {}; }
    for (const [id, c] of Object.entries(paintCache)) {
      const i = OLD_PAINT.indexOf(c.toLowerCase());
      if (c.startsWith('#')) paintCache[id] = i >= 0 ? PAINT[i] : 'p8';
    }
  }
  return paintCache;
}
export function setPaint(id: string, color: string | null): void {
  const p = getPaint();
  if (color) p[id] = color;
  else delete p[id];
  try { localStorage.setItem(PAINT_KEY, JSON.stringify(p)); } catch { /* full */ }
  dataChanged();
}
export function clearPaint(ids?: string[]): void {
  const p = getPaint();
  if (ids) for (const id of ids) delete p[id];
  else for (const k of Object.keys(p)) delete p[k];
  try { localStorage.setItem(PAINT_KEY, JSON.stringify(p)); } catch { /* full */ }
  dataChanged();
}

// ---------------------------------------------------------------- same name / same reading
/** `short` = a ward's own name (中央区 of 札幌市中央区). */
export interface Place { id: string; name: string; kana: string; base: string; baseKana: string; pref: string; kind: 'pref' | 'muni'; short?: string; shortKana?: string }
let places: Place[] | null = null;
/** Prefectures, designated cities and municipalities (wards included) as one searchable list. */
export function allPlaces(): Place[] {
  if (places) return places;
  places = [
    ...db.prefs.map((p) => ({ id: p.code, name: p.name, kana: p.kana, base: p.base, baseKana: p.baseKana, pref: p.code, kind: 'pref' as const })),
    ...[...db.designated, ...db.munis].map((m) => ({
      id: m.code, name: m.display, kana: m.type === 'ward' ? (m.cityKana ?? '') + m.kana : m.kana,
      base: m.base, baseKana: m.baseKana, pref: m.pref, kind: 'muni' as const,
      ...(m.type === 'ward' ? { short: m.name, shortKana: m.kana } : {}),
    })),
  ];
  return places;
}
const byBase = () => group((p) => p.base);
const byKana = () => group((p) => p.baseKana);
const groups = new Map<string, Map<string, Place[]>>();
function group(key: (p: Place) => string): Map<string, Place[]> {
  const name = key.toString();
  let g = groups.get(name);
  if (!g) {
    g = new Map();
    for (const p of allPlaces()) {
      const k = key(p);
      if (!k) continue;
      let a = g.get(k);
      if (!a) g.set(k, (a = []));
      a.push(p);
    }
    groups.set(name, g);
  }
  return g;
}
/** Places written the same (base name without 市・町・村・県), e.g. 府中市（東京）・府中市（広島）・府中町. */
export function sameName(base: string): Place[] { return byBase().get(base) ?? []; }
/** Places read the same, e.g. ふちゅう. */
export function sameReading(baseKana: string): Place[] { return byKana().get(baseKana) ?? []; }
let index: Map<string, Place> | null = null;
export function placeById(id: string): Place | undefined { return (index ??= new Map(allPlaces().map((p) => [p.id, p]))).get(id); }
