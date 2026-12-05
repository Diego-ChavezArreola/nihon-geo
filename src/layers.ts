// Extra map layers (scripts/build-layers.mjs): sea depth + neighbouring land, Shinkansen / rail, mountains and
// volcanoes. Loaded on first use, decoded to map units once. The sea goes under the land (WebGL meshes); rail and
// peaks are drawn on the 2D canvas above it, in screen space, so lines and symbols stay the same size at any zoom.
import { geo } from './map';
import { buildMesh, type Mesh } from './mesh';

export type LayerName = 'sea' | 'shinkansen' | 'rail' | 'peaks' | 'volcanoes';
export type LayerSet = Record<LayerName, boolean>;
export const NO_LAYERS: LayerSet = { sea: false, shinkansen: false, rail: false, peaks: false, volcanoes: false };

type Poly = number[][][]; // rings of [x, y]
type Enc = number[];

const cache = new Map<string, Promise<unknown>>();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function load<T>(name: string, decode: (raw: any) => T): Promise<T> {
  let p = cache.get(name) as Promise<T> | undefined;
  if (!p) {
    p = fetch(`${import.meta.env.BASE_URL}data/layers/${name}.json`).then((r) => {
      if (!r.ok) throw new Error(`${name}: ${r.status}`);
      return r.json();
    }).then(decode);
    p.catch(() => cache.delete(name));
    cache.set(name, p);
  }
  return p;
}
/** Delta-encoded LCC integers → map-unit points. */
function pts(e: Enc, unit: number): number[][] {
  const gs = geo();
  const out: number[][] = [];
  let x = 0, y = 0;
  for (let i = 0; i + 1 < e.length; i += 2) {
    x += e[i]; y += e[i + 1];
    out.push(gs.point(x * unit, y * unit));
  }
  return out;
}
const at = (x: number, y: number, unit: number): [number, number] => geo().point(x * unit, y * unit);

// ---------------------------------------------------------------- sea
/** Bands, shallowest last: deep trenches (darker than the background), then shelf steps up to −200 m (lighter). */
export interface SeaData {
  /** id → mesh: 'd0' (deeper than 7000 m), 'd1' (8500 m), then 's4000', 's2000', 's1000', 's200' (shallower than), 'land' */
  meshes: { id: string; mesh: Mesh }[];
  paths: Map<string, Path2D>;
}
export const SEA_ORDER = ['d0', 'd1', 's4000', 's2000', 's1000', 's200', 'land'] as const;
export function loadSea(): Promise<SeaData> {
  return load('sea', (raw: { unit: number; levels: number[]; bands: Enc[][][]; deep: Enc[][][]; deepLevels: number[]; land: Enc[][] }) => {
    const polys = (list: Enc[][]): Poly[] => list.map((p) => p.map((r) => pts(r, raw.unit)));
    const byId = new Map<string, Poly[]>();
    raw.deep.forEach((b, i) => byId.set('d' + i, polys(b)));
    raw.bands.forEach((b, i) => byId.set('s' + -raw.levels[i], polys(b)));
    byId.set('land', polys(raw.land));
    const meshes: SeaData['meshes'] = [];
    const paths = new Map<string, Path2D>();
    for (const id of SEA_ORDER) {
      const list = byId.get(id);
      if (!list) continue;
      meshes.push({ id, mesh: buildMesh(list, (p) => p as [number, number], true) });
      const path = new Path2D();
      for (const poly of list) for (const ring of poly) {
        ring.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
        path.closePath();
      }
      paths.set(id, path);
    }
    return { meshes, paths };
  });
}

// ---------------------------------------------------------------- rail
export interface ShinLine { line: string; op: string; path: Path2D }
export interface Station { key: string; name: string; x: number; y: number; lines: string[] }
/** `lines` = the Shinkansen lines in data order (北陸 is one line run by two companies); `opsOf` line → companies */
export interface RailData { shinkansen: ShinLine[]; jr: Path2D; other: Path2D; okinawa: Path2D; stations: Station[]; ops: string[]; lines: string[]; opsOf: Map<string, string[]> }
export function loadRail(): Promise<RailData> {
  return load('rail', (raw: { unit: number; shinkansen: { line: string; op: string; segs: Enc[] }[]; jr: Enc[]; other: Enc[]; okinawa: Enc[]; stations: { name: string; x: number; y: number; lines: string[] }[] }) => {
    const path = (segs: Enc[]) => {
      const p = new Path2D();
      for (const s of segs) pts(s, raw.unit).forEach(([x, y], i) => (i ? p.lineTo(x, y) : p.moveTo(x, y)));
      return p;
    };
    const ops: string[] = [];
    const lines: string[] = [];
    const opsOf = new Map<string, string[]>();
    for (const s of raw.shinkansen) {
      if (!ops.includes(s.op)) ops.push(s.op);
      if (!lines.includes(s.line)) lines.push(s.line);
      const o = opsOf.get(s.line) ?? [];
      if (!o.includes(s.op)) o.push(s.op);
      opsOf.set(s.line, o);
    }
    return {
      shinkansen: raw.shinkansen.map((s) => ({ line: s.line, op: s.op, path: path(s.segs) })),
      jr: path(raw.jr), other: path(raw.other), okinawa: path(raw.okinawa),
      stations: raw.stations.map((s) => { const [x, y] = at(s.x, s.y, raw.unit); return { key: 's:' + s.name, name: s.name, x, y, lines: s.lines }; }),
      ops, lines, opsOf,
    };
  });
}

// ---------------------------------------------------------------- mountains, volcanoes
/** key: h:<pref> (最高地点), p:<name>@<x>,<y> (山), v:<no> (火山) — the keys of layers/wiki.json */
export interface Peak { key: string; name: string; kana: string; h: number; x: number; y: number; ok?: 1; kind: 'peak' | 'high' | 'volcano'; watch?: 1; nt?: 1; prefs?: string[]; roma?: string }
export interface PeaksData { peaks: Peak[]; high: Peak[]; volcanoes: Peak[] }
export function loadPeaks(): Promise<PeaksData> {
  return load('peaks', (raw: { unit: number; peaks: (Peak & { pref: string[] })[]; high: (Peak & { pref: string })[]; volcanoes: (Peak & { kana?: string; no: number })[] }) => {
    const put = <T extends { x: number; y: number }>(p: T): T => { const [x, y] = at(p.x, p.y, raw.unit); return { ...p, x, y }; };
    return {
      peaks: raw.peaks.map((p) => ({ ...put(p), key: `p:${p.name}@${p.x},${p.y}`, kind: 'peak' as const, prefs: p.pref })),
      high: raw.high.map((p) => ({ ...put(p), key: 'h:' + p.pref, kind: 'high' as const, prefs: [p.pref] })),
      volcanoes: raw.volcanoes.map((p) => ({ ...put(p), key: 'v:' + p.no, kana: p.kana ?? '', kind: 'volcano' as const })),
    };
  });
}

// ---------------------------------------------------------------- things on the layers you can click
export type LayerItem =
  | { kind: 'peak' | 'high' | 'volcano'; key: string; peak: Peak }
  | { kind: 'station'; key: string; station: Station }
  | { kind: 'line'; key: string; line: string };
/** ja.wikipedia intro + photos per item key (scripts/fetch-layer-wiki.mjs) */
export interface LayerWiki { t: string; s?: string; m?: { p: string; w: number; h: number; c?: string }[] }
export function loadLayerWiki(): Promise<Record<string, LayerWiki>> {
  return load('wiki', (raw: Record<string, LayerWiki>) => raw);
}

// ---------------------------------------------------------------- census + konbini (colour views)
export interface Chain { key: string; name: string; asOf: string; src: string; note?: string }
export interface Stats {
  census: { src: string; pop: Record<string, [number, number, number]> };
  konbini: { chains: Chain[]; n: Record<string, number[]> };
}
let stats: Stats | null = null;
export function loadStats(): Promise<Stats> {
  return load('stats', (raw: Stats) => (stats = raw));
}
/** Already loaded (colour views are computed synchronously). */
export function statsNow(): Stats | null { return stats; }

/** Short credits for whatever is shown. */
export const CREDITS: Record<LayerName | 'census' | 'konbini', string> = {
  sea: '海底地形: GEBCO_2026 Grid',
  shinkansen: '鉄道: 国土数値情報（鉄道 N02, 2025年）を加工',
  rail: '鉄道: 国土数値情報（鉄道 N02, 2025年）を加工',
  peaks: '山: 国土地理院「日本の主な山岳標高」「都道府県の最高地点」',
  volcanoes: '火山: 気象庁「日本の活火山表」',
  census: '人口: 令和7年国勢調査（総務省統計局, e-Stat）を加工',
  konbini: '店舗数: 各社公表の都道府県別店舗数',
};
