// Learning-aid colours for the map (自由探索 → 色分け): municipalities by how their 市・町・村 is read
// (し / まち・ちょう / むら・そん / く), by type, by region, or painted by hand. Each view gives a colour per
// place plus a legend; a legend entry can be picked to light up just those places.
// Also: which places share a name or a reading (search + the place card).
import { db, type Muni } from './data';
import { dataChanged, type ColorView } from './config';
import { statsNow } from './layers';

export interface LegendEntry { key: string; label: string; sub?: string; color: string; ids: string[] }
export interface ColorResult { tints: Map<string, string>; legend: LegendEntry[] }

export const COLOR_VIEWS: [ColorView, string][] = [['none', 'なし'], ['suffix', '読み方（し・まち・ちょう…）'], ['type', '種別'], ['region', '地方'], ['konbini', 'コンビニ（県で一番多いチェーン）'], ['popchange', '人口の増減（2020→2025年）'], ['paint', '自分で塗る']];

// Colours come from the theme (themeTones): one soft hue per family ([family, shade]), the first being the theme's
// own colour, and two readings of one kanji (まち・ちょう, むら・そん) share a hue in two shades — four gentle hues,
// never a rainbow. The two commonest kinds (市, 町) sit next to each other on the colour wheel, never opposite.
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
/** Diverging: decline in the theme's error hue (deeper = more), growth in its main hue. */
function changeColors(): string[] {
  const { dark, L } = themeBase();
  const hueOf = (v: string) => { const [, a, b] = oklab(themeVar(v)); return Math.hypot(a, b) < 0.04 ? null : Math.atan2(b, a); };
  const down = hueOf('--error-color') ?? 0.5;
  let up = hueOf('--main-color') ?? down + Math.PI;
  if (angle(up, down) < 1.2) up = down + Math.PI * 0.8;
  // the mildest classes sit near the plain land; the strongest are bright on dark themes, deep on light ones
  const at = (hue: number, t: number) => shown(dark ? L - 0.05 + 0.24 * t : L + 0.04 - 0.3 * t, 0.012 + 0.15 * t, hue);
  return [at(down, 1), at(down, 0.62), at(down, 0.32), at(down, 0.08), at(up, 0.3), at(up, 0.85)];
}

// ---------------------------------------------------------------- theme colours
type Lab = [number, number, number];
const toLin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
function oklab(hex: string): Lab {
  let h = hex.trim().replace('#', '');
  if (h.length === 3) h = h.split('').map((x) => x + x).join('');
  const n = parseInt(h.slice(0, 6), 16) || 0;
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => toLin(v / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
/** sRGB of an OKLCH colour, or null when it is outside the screen's gamut. */
function rgbOf(L: number, C: number, hue: number): [number, number, number] | null {
  const a = C * Math.cos(hue), b = C * Math.sin(hue);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  if (rgb.some((v) => v < -0.0005 || v > 1.0005)) return null;
  return rgb.map((v) => Math.round(Math.max(0, Math.min(1, toSrgb(v))) * 255)) as [number, number, number];
}
const hexOf = (c: [number, number, number]) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
const themeVar = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || '#888888';
/** Lightness and softness of the fills for the current theme: deep and rich on dark themes (a step above the land,
 *  dark enough that the light names on them read), pale on light ones (under dark names) — calm enough to fill a
 *  whole map, distinct enough to tell apart, and none louder than another. */
function themeBase() {
  const [, ma, mb] = oklab(themeVar('--main-color'));
  const bgL = oklab(themeVar('--bg-color'))[0];
  const landL = oklab(themeVar('--sub-color'))[0] * 0.58 + oklab(themeVar('--sub-alt-color'))[0] * 0.42; // the map's land
  const dark = bgL < 0.6;
  const mC = Math.hypot(ma, mb);
  const L = dark ? Math.max(0.44, Math.min(0.52, landL + 0.07)) : Math.max(0.76, Math.min(0.86, landL + 0.07));
  const C0 = Math.max(0.065, Math.min(dark ? 0.085 : 0.08, mC * 0.65));
  return { dark, L, C0 };
}
const TAU = Math.PI * 2;
const angle = (a: number, b: number) => { const d = Math.abs(a - b) % TAU; return d > Math.PI ? TAU - d : d; };
/** `n` hues for the current theme. A monkeytype theme has only a few colours of its own (main, caret, error), so
 *  those come first: the main colour's hue starts the wheel, the others replace the evenly spaced hue nearest to
 *  them, and only the gaps are filled with hues in between. */
function themeHues(n: number): number[] {
  const hueOf = (v: string, min = 0.05) => { const [, a, b] = oklab(themeVar(v)); return Math.hypot(a, b) < min ? null : Math.atan2(b, a); };
  // a grey main colour has no hue: the caret's, else the tint of the background, else blue
  const h0 = hueOf('--main-color') ?? hueOf('--caret-color') ?? hueOf('--bg-color', 0.02) ?? hueOf('--sub-alt-color', 0.02) ?? 4.3;
  const out = Array.from({ length: n }, (_, i) => h0 + (i * TAU) / n);
  const taken = new Set([0]);
  for (const v of ['--error-color', '--caret-color']) {
    const h = hueOf(v);
    if (h === null || angle(h, h0) < 0.6) continue;
    let best = -1;
    for (let i = 1; i < n; i++) if (!taken.has(i) && (best < 0 || angle(out[i], h) < angle(out[best], h))) best = i;
    if (best > 0 && angle(out[best], h) < Math.PI / n + 0.2) { out[best] = h; taken.add(best); }
  }
  return out;
}
/** The colour at (L, C, hue), its chroma pulled in until the screen can show it. */
function shown(L: number, C: number, hue: number): string {
  // yellows and yellow-greens only look like themselves when light: deep, they turn olive and muddy, so there they
  // lean to amber and bronze; light, they are lifted a little
  const d = (((hue * 180) / Math.PI) % 360 + 360) % 360;
  const y = Math.max(0, 1 - Math.abs(d - 105) / 50);
  if (L < 0.6) hue -= y * 0.5;
  else L = Math.min(0.9, L + 0.13 * y * Math.max(0, Math.min(1, (0.8 - L) / 0.25)));
  let c = rgbOf(L, C, hue);
  while (!c && C > 0.01) c = rgbOf(L, (C -= 0.005), hue);
  return hexOf(c ?? rgbOf(L, 0, hue) ?? [128, 128, 128]);
}
/** `n` soft colours of the current theme (regions, hand painting). */
export function themePalette(n: number): string[] {
  const { L, C0 } = themeBase();
  return themeHues(n).map((h) => shown(L, C0, h));
}
/** `n` clear line colours of the current theme (Shinkansen by operator): brighter and more saturated than the
 *  fills, so thin lines read on the land. */
export function lineColors(n: number): string[] {
  const dark = oklab(themeVar('--bg-color'))[0] < 0.6;
  return themeHues(n).map((h) => shown(dark ? 0.76 : 0.55, 0.14, h));
}
/** `families` soft hues of the theme, each in two shades: on light themes a step apart in lightness, on dark ones
 *  (where the fills must stay deep under light names) a step apart in hue. Family 0 is the most common kind (市, 県)
 *  and covers half the map, so it is the calm base: a little softer. */
function themeTones(families: number): (t: Tone) => string {
  const { dark, L, C0 } = themeBase();
  const hues = themeHues(families);
  return (t) => {
    const C = C0 * (t[0] ? 1 : 0.8);
    if (dark) return shown(L + (t[1] ? 0.035 : 0), C, hues[t[0]] + (t[1] ? 0.4 : 0));
    return shown(t[1] ? Math.max(0.62, L - 0.1) : t[0] ? L : L + 0.03, C * (t[1] ? 0.9 : 1), hues[t[0]]);
  };
}

// ---------------------------------------------------------------- hand painting
/** Paint colours are stored as slots (p0…p8) so they follow the theme: eight hues and a neutral. */
export const PAINT = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'];
export function paintColor(slot: string): string {
  const i = PAINT.indexOf(slot);
  if (i < 0) return slot.startsWith('#') ? slot : '#888888';
  return i === 8 ? themeVar('--sub-color') : themePalette(8)[i];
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
