// Learning-aid colours for the map (自由探索 → 色分け): municipalities by how their 市・町・村 is read
// (し / まち・ちょう / むら・そん / く), by type, by region, or painted by hand. Each view gives a colour per
// place plus a legend; a legend entry can be picked to light up just those places.
// Also: which places share a name or a reading (search + the place card).
import { db, type Muni } from './data';
import { dataChanged, type ColorView } from './config';

export interface LegendEntry { key: string; label: string; sub?: string; color: string; ids: string[] }
export interface ColorResult { tints: Map<string, string>; legend: LegendEntry[] }

export const COLOR_VIEWS: [ColorView, string][] = [['none', 'なし'], ['suffix', '読み方（し・まち・ちょう…）'], ['type', '種別'], ['region', '地方'], ['paint', '自分で塗る']];

const SUFFIX: { key: string; label: string; sub: string; color: string }[] = [
  { key: 'し', label: '市（し）', sub: '市', color: '#4aa3df' },
  { key: 'く', label: '区（く）', sub: '区', color: '#a06cd5' },
  { key: 'まち', label: '町（まち）', sub: '町', color: '#47b36b' },
  { key: 'ちょう', label: '町（ちょう）', sub: '町', color: '#f2c037' },
  { key: 'むら', label: '村（むら）', sub: '村', color: '#f08c3a' },
  { key: 'そん', label: '村（そん）', sub: '村', color: '#e0474f' },
];
const TYPE_MUNI: { key: string; label: string; color: string; test: (m: Muni) => boolean }[] = [
  { key: 'designated', label: '政令指定都市', color: '#a06cd5', test: (m) => m.type === 'designated' || (m.type === 'ward' && !!m.cityCode) },
  { key: 'city', label: '市', color: '#4aa3df', test: (m) => m.type === 'city' },
  { key: 'special', label: '特別区（東京23区）', color: '#e05fa0', test: (m) => m.type === 'special' },
  { key: 'town', label: '町', color: '#47b36b', test: (m) => m.type === 'town' },
  { key: 'village', label: '村', color: '#f08c3a', test: (m) => m.type === 'village' },
];
const TYPE_PREF: Record<string, [string, string]> = { 都: ['都', '#e0474f'], 道: ['道', '#4aa3df'], 府: ['府', '#a06cd5'], 県: ['県', '#47b36b'] };
const PREF_READ: Record<string, string> = { 都: 'と', 道: 'どう', 府: 'ふ', 県: 'けん' };
const REGION_COLORS = ['#4aa3df', '#47b36b', '#f2c037', '#f08c3a', '#e0474f', '#a06cd5', '#e05fa0', '#3fc1b0'];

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
    for (const c of PAINT) entry(c, '', c);
    for (const id of ids) { const c = paint[id]; if (c) put(id, entry(c, '', c)); }
    return { tints, legend };
  }
  const muniLayer = layer === 'muni';
  if (view === 'suffix') {
    if (muniLayer) for (const s of SUFFIX) entry(s.key, s.label, s.color, s.sub);
    for (const id of ids) {
      if (!muniLayer) {
        const k = db.prefByCode.get(id)?.name.slice(-1) ?? '';
        if (TYPE_PREF[k]) put(id, entry(k, `${k}（${PREF_READ[k]}）`, TYPE_PREF[k][1]));
        continue;
      }
      const m = db.muniByCode.get(id);
      const s = m && SUFFIX.find((x) => x.key === m.suffixKana);
      if (s) put(id, entry(s.key, s.label, s.color, s.sub));
    }
  } else if (view === 'type') {
    if (muniLayer) for (const t of TYPE_MUNI) entry(t.key, t.label, t.color);
    for (const id of ids) {
      if (!muniLayer) {
        const k = db.prefByCode.get(id)?.name.slice(-1) ?? '';
        const t = TYPE_PREF[k];
        if (t) put(id, entry(k, t[0], t[1]));
        continue;
      }
      const m = db.muniByCode.get(id);
      const t = m && TYPE_MUNI.find((x) => x.test(m));
      if (t) put(id, entry(t.key, t.label, t.color));
    }
  } else if (view === 'region') {
    db.regions.forEach(([r], i) => entry(r, r, REGION_COLORS[i % REGION_COLORS.length]));
    const regionOf = new Map<string, string>();
    for (const [r, codes] of db.regions) for (const c of codes) regionOf.set(c, r);
    for (const id of ids) {
      const pref = id.length === 2 ? id : db.muniByCode.get(id)?.pref;
      const r = pref && regionOf.get(pref);
      if (r) put(id, legend.find((x) => x.key === r)!);
    }
  }
  // on the municipality layer every kind is listed (a 0 says "none in this range"); elsewhere only the ones present
  return { tints, legend: legend.filter((e) => e.ids.length || (muniLayer && (view === 'suffix' || view === 'type'))) };
}

// ---------------------------------------------------------------- hand painting
export const PAINT = ['#e0474f', '#f08c3a', '#f2c037', '#47b36b', '#3fc1b0', '#4aa3df', '#a06cd5', '#e05fa0', '#8a8f98'];
const PAINT_KEY = 'nihongeo-paint';
let paintCache: Record<string, string> | null = null;
export function getPaint(): Record<string, string> {
  if (!paintCache) { try { paintCache = JSON.parse(localStorage.getItem(PAINT_KEY) || '{}'); } catch { paintCache = {}; } }
  return paintCache!;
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
