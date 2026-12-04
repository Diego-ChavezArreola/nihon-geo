// 学習 (study) mode: the list of places to work through, in reading order, and the places ticked off as 覚えた.
// Ticks are global (a place learned once stays learned in every list), like the memos.
import { db } from './data';
import { geo, regionDef, muniDefs, type RegionDef } from './map';
import { shuffle, prefItems, muniItems, landmarkItems, type Item } from './game';
import { config, dataChanged, type Category } from './config';
import { audioKey } from './voice';

type P = [number, number];

/** Reading order: rows from north to south, each row left → right. Row height ≈ typical spacing between places. */
export function scanOrder<T>(items: T[], pos: (t: T) => P): T[] {
  const pts = items.map((t) => ({ t, p: pos(t) }));
  if (pts.length < 3) return pts.sort((a, b) => a.p[1] - b.p[1]).map((o) => o.t);
  // robust extent (ignore far-off islands) → spacing a place "owns"
  const q = (a: number[], f: number) => a[Math.round(f * (a.length - 1))];
  const xs = pts.map((o) => o.p[0]).sort((a, b) => a - b);
  const ys = pts.map((o) => o.p[1]).sort((a, b) => a - b);
  const w = Math.max(q(xs, 0.9) - q(xs, 0.1), 1e-3);
  const hgt = Math.max(q(ys, 0.9) - q(ys, 0.1), 1e-3);
  const band = Math.sqrt((w * hgt) / pts.length) * 0.9;
  pts.sort((a, b) => a.p[1] - b.p[1]);
  const out: T[] = [];
  let row: typeof pts = [];
  let top = pts[0].p[1];
  const flush = () => {
    row.sort((a, b) => a.p[0] - b.p[0]);
    for (const o of row) out.push(o.t);
    row = [];
  };
  for (const o of pts) {
    if (o.p[1] > top + band) { flush(); top = o.p[1]; }
    row.push(o);
  }
  flush();
  return out;
}

export type ListKind = 'pref' | 'muni' | 'lm';
export const kindOf = (c: Category): ListKind => (c === 'landmark' ? 'lm' : c);
export const categoryOf = (k: ListKind): Category => (k === 'lm' ? 'landmark' : k);

let cache: { key: string; items: Item[] } | null = null;
/** The places in a study list (scope = the same prefecture filter the game uses). */
export function listItems(kind: ListKind, wards: 'city' | 'ward' = config.wards): Item[] {
  const prefs = kind === 'muni' ? (config.muniPrefs.length ? config.muniPrefs : db.prefs.map((p) => p.code)) : kind === 'lm' ? config.landmarkPrefs : [];
  const key = [kind, wards, config.northern, prefs.join(',')].join('|');
  if (cache?.key === key) return cache.items;
  let items: Item[];
  if (kind === 'pref') items = prefItems();
  else if (kind === 'lm') items = landmarkItems(prefs);
  else {
    const regions: RegionDef[] = [];
    for (const p of prefs) regions.push(...muniDefs(p, wards, config.northern).regions);
    items = muniItems(regions);
  }
  cache = { key, items };
  return items;
}

export interface Group { pref: string | null; items: Item[] }

/** North → south (prefectures in reading order, then each prefecture's places the same way), or shuffled. */
export function studyOrder(items: Item[], order: 'geo' | 'random', kind: ListKind): Group[] {
  if (order === 'random') return [{ pref: null, items: shuffle([...items]) }];
  const gs = geo();
  const lm = new Map(db.landmarks.map((l) => [l.id, l]));
  const pos = (it: Item): P => {
    const l = lm.get(it.id);
    return l ? gs.point(l.x, l.y) : gs.roughCenter(regionDef(it.id));
  };
  if (kind === 'pref') return [{ pref: null, items: scanOrder(items, pos) }];
  const byPref = new Map<string, Item[]>();
  for (const it of items) {
    let a = byPref.get(it.pref);
    if (!a) byPref.set(it.pref, (a = []));
    a.push(it);
  }
  const prefs = scanOrder([...byPref.keys()], (c) => gs.roughCenter(regionDef(c)));
  return prefs.map((p) => ({ pref: p, items: scanOrder(byPref.get(p)!, pos) }));
}

// ---------------------------------------------------------- 覚えた ticks
const KEY = 'nihongeo-learned';
function load(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch { return new Set(); }
}
/** Keys are the same as memo keys: a region code, or 'lm:<id>' for landmarks. */
export const learned: Set<string> = load();
export const isLearned = (id: string) => learned.has(audioKey(id));

type Listener = (key: string, on: boolean) => void;
const listeners = new Set<Listener>();
export function setLearned(id: string, on: boolean): void {
  const key = audioKey(id);
  if (on === learned.has(key)) return;
  if (on) learned.add(key);
  else learned.delete(key);
  try { localStorage.setItem(KEY, JSON.stringify([...learned])); } catch { /* storage full */ }
  dataChanged();
  for (const l of listeners) l(key, on);
}
export function onLearnedChange(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}
