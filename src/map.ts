// Map engine: projected TopoJSON, d3-zoom, three levels of detail, animated states, hit-testing,
// HTML labels. Land is drawn with WebGL from meshes that are triangulated in background workers,
// so neither opening a map nor zooming into detail ever blocks the main thread. Drawing is batched
// per prefecture (a frame is ~100 draw calls). Canvas 2D (Path2D) is the fallback renderer.
import { geoPath, geoIdentity, type GeoPath, type GeoProjection } from 'd3-geo';
import { select, type Selection } from 'd3-selection';
import { zoom as d3zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from 'd3-zoom';
import { interpolateZoom } from 'd3-interpolate';
import 'd3-transition';
import { feature, merge } from 'topojson-client';
import type { GeometryObject } from 'topojson-specification';
import type { Feature, Geometry, MultiPolygon, Polygon } from 'geojson';
import { db, indexTopo, loadDetail, type Topo } from './data';
import { config } from './config';
import { toast } from './ui';
import { GLRenderer, type GLGroup, type GLUnder } from './glmap';
import { NO_LAYERS, SEA_ORDER, loadSea, loadRail, loadPeaks, type LayerSet, type SeaData, type RailData, type PeaksData, type Peak, type Station, type LayerItem } from './layers';
import { lineColors } from './colorviews';
import { hexOf, inkFor, inkOn } from './tokens';
import { buildMesh, type Mesh } from './mesh';
import type { MeshItem, WorkerIn, WorkerOut } from './meshworker';

export interface RegionDef { id: string; pref: string; parts: string[] }
export interface PinDef { id: string; x: number; y: number }
export interface Scene {
  context?: RegionDef[];
  regions?: RegionDef[];
  outlines?: RegionDef[];
  pins?: PinDef[];
  /** draw non-interactive land at full brightness (landmark / explore modes) */
  brightContext?: boolean;
  /** this prefecture is drawn as an inset next to the mainland (like Hawaii on US maps); it glides back to its
   *  real place when you zoom out past the fitted view */
  inset?: string;
  /** these prefectures' islands get a clickable patch of sea around them (island groups' hulls) */
  zones?: string[];
}
export interface Arrow { from: string; to: string }
interface Badge { el: HTMLElement; at: [number, number]; pref: string }

// ---------------------------------------------------------------- camera paths
/** Views are [centre x, centre y, width] in map units (d3-zoom's interpolate contract). */
type View = [number, number, number];
type PathKind = 'pivot' | 'line' | 'fly';
// a flatter curve than d3's default (√2): less zooming out on the way, easier on the eyes
// (the typings put rho on the interpolator, but it lives on the factory)
const flyZoom = (interpolateZoom as unknown as { rho(r: number): typeof interpolateZoom }).rho(1);
/** Pick how to move between two views: zoom around the one point that stays put (when it is on screen),
 *  a straight glide for short hops, or a gentle zoom-out-and-in (van Wijk) for long ones. */
function cameraPath(a: View, b: View): { kind: PathKind; at: (t: number) => View; ms: number } {
  const la = Math.log(a[2]), lb = Math.log(b[2]);
  const dl = Math.abs(lb - la);
  const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (dl > 0.05) {
    // the map point that sits at the same screen spot in both views
    const mx = (a[0] * b[2] - b[0] * a[2]) / (b[2] - a[2]);
    const my = (a[1] * b[2] - b[1] * a[2]) / (b[2] - a[2]);
    if (Math.abs(mx - a[0]) / a[2] <= 0.55 && Math.abs(my - a[1]) / a[2] <= 0.55) {
      return {
        kind: 'pivot',
        ms: Math.min(800, 300 + 150 * (dl / Math.LN2)),
        at: (t) => {
          const w = Math.exp(la + (lb - la) * t);
          return [mx - ((mx - a[0]) * w) / a[2], my - ((my - a[1]) * w) / a[2], w];
        },
      };
    }
  }
  const span = Math.max(a[2], b[2]);
  if (dist <= 1.4 * span) {
    return {
      kind: 'line',
      ms: Math.min(800, 320 + 260 * (dist / span) + 110 * (dl / Math.LN2)),
      at: (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, Math.exp(la + (lb - la) * t)],
    };
  }
  const iz = flyZoom(a, b);
  return { kind: 'fly', ms: Math.max(550, Math.min(1200, iz.duration * 0.75)), at: (t) => iz(t) as View };
}
const easeInOutSine = (t: number) => (1 - Math.cos(Math.PI * t)) / 2;
/** The 沖縄 inset leaves its frame below this share of the fitted zoom and comes back above the second one. */
const INSET_OUT = 0.6, INSET_IN = 0.72, INSET_MS = 450;
export type VisualState = 'correct' | 'wrong' | 'selected' | 'revealed';
/** coarse ≈ 800 m (whole-country views), base ≈ 100 m, detail ≈ 15 m (per prefecture, zoomed in) */
type Level = 'coarse' | 'base' | 'detail';
type Bounds = [[number, number], [number, number]];
type RGB = [number, number, number];
type Src = { topo: Topo; idx: Map<string, GeometryObject> };

const W = 1000;
const COARSE_REL = 2.6; // below this zoom (relative to the whole-map fit) the overview geometry is sub-pixel exact
const DETAIL_REL = 8; // from here on, the prefectures in view switch to 15 m detail
const MAX_DETAIL_PREFS = 10;
const DETAIL_CACHE = 16; // prefectures whose detail meshes stay in memory

// ---------------------------------------------------------------- geometry store
class GeoStore {
  baseIdx: Map<string, GeometryObject>;
  coarse: Src | null = null;
  detail = new Map<string, Src>();
  proj: GeoProjection;
  path: GeoPath;
  H: number;
  private pCache = new Map<string, Path2D>();
  private bCache = new Map<string, Bounds>();
  private partB = new Map<string, Bounds>(); // projected bounds of each base geometry
  private cCache = new Map<string, [number, number]>();
  private aCache = new Map<string, number>();
  private gCache = new Map<string, Geometry | null>();
  // WebGL meshes (built by the workers)
  private meshes = new Map<string, Mesh>();
  private inflight = new Map<string, Promise<void>>();
  private detailKeys = new Map<string, string[]>(); // pref → its detail mesh keys, least recently used first
  private hitCache = new WeakMap<Mesh, Path2D>();
  private workers: Worker[] | null = null;
  private waiting = new Map<number, (o: WorkerOut) => void>();
  private rid = 0;
  private coarseP: Promise<void> | null = null;
  private warmed = false;

  constructor() {
    this.baseIdx = indexTopo(db.base);
    // Bounding boxes straight from the quantized arcs: no GeoJSON conversion or polygon merging needed.
    const raw = rawBounds(db.base, this.baseIdx);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [id, b] of raw) {
      if (id === '13421') continue; // 小笠原 stays out of the fit
      x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]);
    }
    const extent: Geometry = { type: 'MultiPoint', coordinates: [[x0, y0], [x1, y1]] };
    this.proj = (geoIdentity().reflectY(true) as unknown as GeoProjection).fitWidth(W, extent);
    this.path = geoPath(this.proj);
    this.H = Math.ceil(this.path.bounds(extent)[1][1]);
    for (const [id, b] of raw) {
      const tl = this.proj([b[0], b[3]])!, br = this.proj([b[2], b[1]])!; // y is flipped
      this.partB.set(id, [[tl[0], tl[1]], [br[0], br[1]]]);
    }
  }

  private src(level: Level, pref: string): Src | null {
    return level === 'base' ? { topo: db.base, idx: this.baseIdx } : level === 'coarse' ? this.coarse : this.detail.get(pref) ?? null;
  }

  private extract(src: Src, parts: string[]): Geometry | null {
    const geoms = parts.map((p) => src.idx.get(p)).filter(Boolean) as GeometryObject[];
    if (geoms.length === 1) return (feature(src.topo, geoms[0]) as Feature).geometry;
    if (geoms.length > 1) return merge(src.topo as never, geoms as never) as MultiPolygon;
    return null;
  }

  geometry(def: RegionDef, level: Level): Geometry | null {
    const key = level + '|' + def.id;
    if (this.gCache.has(key)) return this.gCache.get(key)!;
    const src = this.src(level, def.pref);
    if (!src) return null;
    const g = this.extract(src, def.parts);
    this.gCache.set(key, g);
    return g;
  }

  path2d(def: RegionDef, level: Level): Path2D | null {
    const key = level + '|' + def.id;
    let p = this.pCache.get(key);
    if (!p) {
      const g = this.geometry(def, level);
      if (!g) return null;
      p = new Path2D();
      this.path.context(p as unknown as CanvasRenderingContext2D)(g);
      this.path.context(null);
      this.pCache.set(key, p);
    }
    return p;
  }

  // ------------------------------------------------ WebGL meshes (off the main thread)
  private meshKey(def: RegionDef, level: Level, fill: boolean): string {
    return `${level}|${def.id}|${fill ? 'f' : 'l'}`;
  }

  /** Triangulated mesh for WebGL if it has been built (lines only when `fill` is false). */
  cachedMesh(def: RegionDef, level: Level, fill = true): Mesh | undefined {
    return this.meshes.get(this.meshKey(def, level, fill));
  }

  private pool(): Worker[] {
    if (this.workers) return this.workers;
    this.workers = [];
    if (typeof Worker === 'undefined') return this.workers;
    const n = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 1));
    const [tx, ty] = this.proj.translate();
    const init: WorkerIn = { type: 'init', k: this.proj.scale(), tx, ty };
    for (let i = 0; i < n; i++) {
      try {
        const w = new Worker(new URL('./meshworker.ts', import.meta.url), { type: 'module' });
        w.onmessage = (e: MessageEvent<WorkerOut>) => {
          const cb = this.waiting.get(e.data.rid);
          this.waiting.delete(e.data.rid);
          cb?.(e.data);
        };
        w.onerror = () => {
          // worker could not start: fail what is pending and build on the main thread from now on
          this.workers = [];
          for (const [rid, cb] of this.waiting) cb({ rid, out: [], error: 'worker' });
          this.waiting.clear();
        };
        w.postMessage(init);
        this.workers.push(w);
      } catch {
        break;
      }
    }
    return this.workers;
  }

  private async run(level: Level, pref: string, items: MeshItem[]): Promise<{ key: string; m: Mesh }[]> {
    const pool = this.pool();
    if (pool.length) {
      const src = new URL(level === 'detail' ? `data/detail/${pref}.json` : `data/${level}.json`, location.href).href;
      const rid = ++this.rid;
      const o = await new Promise<WorkerOut>((ok) => {
        this.waiting.set(rid, ok);
        pool[(parseInt(pref, 10) || 0) % pool.length].postMessage({ type: 'build', rid, src, items } satisfies WorkerIn);
      });
      if (!o.error) return o.out;
      if (o.error !== 'worker') throw new Error(o.error);
    }
    // no workers available: build here
    if (level === 'detail') await this.ensureDetail(pref);
    if (level === 'coarse') await this.ensureCoarse();
    const src = this.src(level, pref);
    if (!src) throw new Error('no ' + level);
    const project = (p: number[]) => this.proj(p as [number, number]) as [number, number];
    return items.map((it) => {
      const g = this.extract(src, it.parts);
      const polys = !g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
      return { key: it.key, m: buildMesh(polys as number[][][][], project, it.fill) };
    });
  }

  /** Builds (in a worker) the meshes that are still missing for `items` at `level`. */
  loadMeshes(items: { def: RegionDef; fill: boolean }[], level: Level, pref: string): Promise<void> {
    const need: MeshItem[] = [];
    const waits = new Set<Promise<void>>();
    for (const { def, fill } of items) {
      const key = this.meshKey(def, level, fill);
      if (this.meshes.has(key)) continue;
      const p = this.inflight.get(key);
      if (p) waits.add(p);
      else need.push({ key, parts: def.parts, fill });
    }
    if (level === 'detail') this.touchDetail(pref);
    if (need.length) {
      const p = this.run(level, pref, need)
        .then((out) => {
          for (const { key, m } of out) this.meshes.set(key, m);
          if (level === 'detail') {
            if (!this.detailKeys.has(pref)) this.touchDetail(pref);
            this.detailKeys.get(pref)!.push(...out.map((o) => o.key));
          }
        })
        .finally(() => { for (const it of need) this.inflight.delete(it.key); });
      for (const it of need) this.inflight.set(it.key, p);
      waits.add(p);
    }
    return Promise.all(waits).then(() => undefined);
  }

  /** Mark a prefecture's detail as recently used; forget the least recently used beyond DETAIL_CACHE. */
  private touchDetail(pref: string): void {
    const keys = this.detailKeys.get(pref) ?? [];
    this.detailKeys.delete(pref);
    this.detailKeys.set(pref, keys);
    while (this.detailKeys.size > DETAIL_CACHE) {
      const [old, ks] = this.detailKeys.entries().next().value!;
      this.detailKeys.delete(old);
      for (const k of ks) this.meshes.delete(k);
    }
  }

  /** Hit-test path from the mesh actually on screen (falls back to the base geometry). */
  hitPath(def: RegionDef, level: Level): Path2D | null {
    const m = this.cachedMesh(def, level) ?? this.cachedMesh(def, 'base') ?? this.cachedMesh(def, 'coarse');
    if (!m) return this.path2d(def, 'base');
    let p = this.hitCache.get(m);
    if (!p) {
      p = new Path2D();
      const { v, r } = m;
      for (let i = 0; i + 1 < r.length; i++) {
        const s = r[i], e = r[i + 1];
        p.moveTo(v[s * 2], v[s * 2 + 1]);
        for (let j = s + 1; j < e; j++) p.lineTo(v[j * 2], v[j * 2 + 1]);
        p.closePath();
      }
      this.hitCache.set(m, p);
    }
    return p;
  }

  /** Build the overview meshes every map starts from in the background, so opening a map never waits. */
  prewarm(): void {
    if (this.warmed) return;
    this.warmed = true;
    for (const p of db.prefs) {
      const pd = prefDef(p.code);
      const items: { def: RegionDef; fill: boolean }[] = [{ def: pd, fill: true }, { def: pd, fill: false }];
      for (const w of ['city', 'ward'] as const) {
        const d = muniDefs(p.code, w, true);
        for (const def of [...d.regions, ...d.context]) items.push({ def, fill: true });
      }
      void this.loadMeshes(items, 'coarse', p.code).catch(() => {});
    }
  }

  /** Overview topology on the main thread (only the Canvas 2D fallback needs it). */
  ensureCoarse(): Promise<void> {
    return (this.coarseP ??= fetch('data/coarse.json')
      .then((r) => r.json() as Promise<Topo>)
      .then((topo) => { this.coarse = { topo, idx: indexTopo(topo) }; })
      .catch(() => {}));
  }

  /** Projected bounds of one base geometry (a municipality). */
  partBounds(id: string): Bounds | undefined { return this.partB.get(id); }

  bounds(def: RegionDef): Bounds {
    let b = this.bCache.get(def.id);
    if (!b) {
      let out: Bounds | null = null;
      for (const p of def.parts) {
        const pb = this.partB.get(p);
        if (!pb) continue;
        out = out ? [[Math.min(out[0][0], pb[0][0]), Math.min(out[0][1], pb[0][1])], [Math.max(out[1][0], pb[1][0]), Math.max(out[1][1], pb[1][1])]] : pb;
      }
      b = out ?? [[0, 0], [0, 0]];
      this.bCache.set(def.id, b);
    }
    return b;
  }

  private largest(def: RegionDef): Geometry | null {
    const g = this.geometry(def, 'base');
    if (!g || g.type !== 'MultiPolygon') return g;
    let best: Polygon | null = null;
    let area = -1;
    for (const coords of g.coordinates) {
      const p: Polygon = { type: 'Polygon', coordinates: coords };
      const a = this.path.area(p);
      if (a > area) { area = a; best = p; }
    }
    return best;
  }

  /** Label anchor: centroid of the largest polygon. */
  center(def: RegionDef): [number, number] {
    let c = this.cCache.get(def.id);
    if (!c) {
      const g = this.largest(def);
      c = g ? (this.path.centroid(g) as [number, number]) : [0, 0];
      this.cCache.set(def.id, c);
    }
    return c;
  }

  /** Cheap position for sorting: centroid of the largest ring of the overview mesh (built in the background
   *  at startup); falls back to the exact label centre, which needs the full geometry. */
  roughCenter(def: RegionDef): [number, number] {
    const c = this.cCache.get(def.id);
    if (c) return c;
    const m = this.cachedMesh(def, 'coarse');
    if (!m) return this.center(def);
    const { v, r } = m;
    let best = 0, cx = 0, cy = 0;
    for (let i = 0; i + 1 < r.length; i++) {
      let a = 0, x = 0, y = 0;
      for (let j = r[i], e = r[i + 1]; j < e; j++) {
        const k = j + 1 < e ? j + 1 : r[i];
        const f = v[j * 2] * v[k * 2 + 1] - v[k * 2] * v[j * 2 + 1];
        a += f;
        x += (v[j * 2] + v[k * 2]) * f;
        y += (v[j * 2 + 1] + v[k * 2 + 1]) * f;
      }
      if (Math.abs(a) > best) { best = Math.abs(a); cx = x / (3 * a); cy = y / (3 * a); }
    }
    return best ? [cx, cy] : this.center(def);
  }

  mainArea(def: RegionDef): number {
    let a = this.aCache.get(def.id);
    if (a === undefined) {
      const g = this.largest(def);
      a = g ? this.path.area(g) : 0;
      this.aCache.set(def.id, a);
    }
    return a;
  }

  private sCache = new Map<string, { path: Path2D; b: Bounds } | null>();
  /** Outline for a memo stamp: the main polygon plus the islands right next to it (not far-off ones). */
  stampShape(def: RegionDef): { path: Path2D; b: Bounds } | null {
    if (this.sCache.has(def.id)) return this.sCache.get(def.id)!;
    const g = this.geometry(def, 'base');
    const polys: Polygon[] = !g ? [] : g.type === 'Polygon' ? [g] : g.type === 'MultiPolygon' ? g.coordinates.map((c) => ({ type: 'Polygon', coordinates: c })) : [];
    let out: { path: Path2D; b: Bounds } | null = null;
    if (polys.length) {
      const all = polys.map((p) => ({ p, b: this.path.bounds(p) as Bounds, a: this.path.area(p) }));
      const main = all.reduce((m, x) => (x.a > m.a ? x : m));
      const [[x0, y0], [x1, y1]] = main.b;
      const mx = (x1 - x0) * 0.35 + 1, my = (y1 - y0) * 0.35 + 1;
      const path = new Path2D();
      let b: Bounds = main.b;
      for (const x of all) {
        const cx = (x.b[0][0] + x.b[1][0]) / 2, cy = (x.b[0][1] + x.b[1][1]) / 2;
        if (cx < x0 - mx || cx > x1 + mx || cy < y0 - my || cy > y1 + my) continue;
        this.path.context(path as unknown as CanvasRenderingContext2D)(x.p);
        b = [[Math.min(b[0][0], x.b[0][0]), Math.min(b[0][1], x.b[0][1])], [Math.max(b[1][0], x.b[1][0]), Math.max(b[1][1], x.b[1][1])]];
      }
      this.path.context(null);
      out = { path, b };
    }
    this.sCache.set(def.id, out);
    return out;
  }

  point(x: number, y: number): [number, number] {
    return this.proj([x, y]) as [number, number];
  }

  async ensureDetail(pref: string): Promise<void> {
    if (this.detail.has(pref)) return;
    const topo = await loadDetail(pref);
    if (!this.detail.has(pref)) this.detail.set(pref, { topo, idx: indexTopo(topo) });
  }
}

/** Unprojected [x0, y0, x1, y1] of every geometry, from the delta-encoded quantized arcs. */
function rawBounds(topo: Topo, idx: Map<string, GeometryObject>): Map<string, [number, number, number, number]> {
  const [sx, sy] = topo.transform!.scale;
  const [tx, ty] = topo.transform!.translate;
  const arcB = topo.arcs.map((arc) => {
    let x = 0, y = 0, ax0 = Infinity, ay0 = Infinity, ax1 = -Infinity, ay1 = -Infinity;
    for (const p of arc) {
      x += p[0]; y += p[1];
      if (x < ax0) ax0 = x; if (x > ax1) ax1 = x;
      if (y < ay0) ay0 = y; if (y > ay1) ay1 = y;
    }
    return [ax0 * sx + tx, ay0 * sy + ty, ax1 * sx + tx, ay1 * sy + ty];
  });
  const out = new Map<string, [number, number, number, number]>();
  for (const [id, g] of idx) {
    const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    const rings = g.type === 'Polygon' ? g.arcs : g.type === 'MultiPolygon' ? g.arcs.flat() : [];
    for (const ring of rings) for (const a of ring) {
      const ab = arcB[a < 0 ? ~a : a];
      if (ab[0] < b[0]) b[0] = ab[0]; if (ab[1] < b[1]) b[1] = ab[1];
      if (ab[2] > b[2]) b[2] = ab[2]; if (ab[3] > b[3]) b[3] = ab[3];
    }
    if (b[0] <= b[2]) out.set(id, b);
  }
  return out;
}

let store: GeoStore | null = null;
export function geo(): GeoStore {
  return (store ??= new GeoStore());
}
/** Start building the overview meshes in the background (call once the data has loaded). */
export function prewarmMaps(): void {
  geo().prewarm();
}

let gpuHintShown = false;
function gpuHint(): void {
  if (gpuHintShown) return;
  gpuHintShown = true;
  toast('グラフィックのハードウェアアクセラレーションがオフのため、地図が重くなります。ブラウザの設定 → システム →「グラフィック アクセラレーションが使用可能な場合は使用する」をオンにしてください。', 9000);
}

// ---------------------------------------------------------------- colours
function hex(c: string): RGB {
  let h = c.trim().replace('#', '');
  if (h.length === 3 || h.length === 4) h = h.slice(0, 3).split('').map((x) => x + x).join('');
  const n = parseInt(h.slice(0, 6), 16);
  return Number.isNaN(n) ? [128, 128, 128] : [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] * t + b[0] * (1 - t), a[1] * t + b[1] * (1 - t), a[2] * t + b[2] * (1 - t)];
/** WCAG contrast between two colours (1…21). */
function contrast(a: RGB, b: RGB): number {
  const y = (c: RGB) => { const f = (v: number) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const x = y(a), z = y(b);
  return (Math.max(x, z) + 0.05) / (Math.min(x, z) + 0.05);
}
const css = (c: RGB, a = 1) => (a < 1 ? `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})` : `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`);
/** Perceived distance between two colours (OKLab). */
function deltaE(x: RGB, y: RGB): number {
  const lab = (c: RGB) => {
    const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  };
  const p = lab(x), q = lab(y);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}
const ease = (t: number) => (t >= 1 ? 1 : 1 - Math.pow(1 - t, 3));

interface Palette {
  bg: RGB; sub: RGB; subRaw: RGB; text: RGB; main: RGB; err: RGB; land: RGB; border: RGB; outline: RGB; hover: RGB; dim: RGB;
  correct: RGB; wrong: RGB; strike: RGB; revealed: RGB;
  /** settings → テーマの配色 → 前の色: names, labels, outlines and sea are toned as before v1.3 */
  old: boolean;
}
function readPalette(): Palette {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => hex(cs.getPropertyValue(n) || '#888');
  // (on the map the theme's main colour stands clear of the land: --t-correct is that shade of it)
  const main = v('--t-correct'), land = v('--land');
  const set = document.documentElement.dataset.colors !== 'theme' ? 'c' : 't';
  return {
    bg: v('--bg-color'), sub: v('--sub-color'), subRaw: v('--sub-raw'), text: v('--text-color'), main, err: v('--error-color'), land,
    border: v('--map-border'), outline: v('--map-outline'),
    hover: v('--land-hover'),
    dim: v('--land-dim'),
    correct: v(`--${set}-correct`),
    wrong: v(`--${set}-wrong`),
    strike: v(`--${set}-strike`),
    revealed: mix(main, land, 0.5),
    old: document.documentElement.dataset.look === 'old',
  };
}

// ---------------------------------------------------------------- map view
interface Vis {
  state: VisualState | null;
  anim: { from: RGB; start: number; dur: number } | null;
  pop: number;
  flash: { color: RGB; start: number; dur: number } | null;
  timer: number;
}
interface Item { def: RegionDef; layer: 'context' | 'regions' | 'outlines' }
/** One prefecture's worth of the scene. `level` = what is built and on screen, `want` = what LOD asks for. */
interface Group { pref: string; level: Level | null; want: Level; bounds: Bounds; context: Item[]; regions: Item[]; outlines: Item[]; ctxPath?: Path2D; regPath?: Path2D; gl?: GLGroup }
/** `at` is in map units before any inset shift; `pref` picks up the shift of an inset prefecture. */
interface Label { el: HTMLDivElement; at: [number, number]; pref?: string; id?: string; timer?: number; ms?: number; gone?: boolean }
/** A place name on the map canvas: where it is, and when it started fading in (born) or out (gone). */
interface NameShown { at: [number, number]; pref?: string; pin: boolean; born: number; gone: number }
/** A name pre-rendered once (text + halo) at the screen's pixel density; w / h in CSS px. */
interface NameSprite { img: HTMLCanvasElement; w: number; h: number }
/** How a name is set (fonts, measured size): cheap, so every candidate gets one; the image is only drawn for the shown. */
interface NameLook { name: string; kana: string; nameFont: string; kanaFont: string; spacing: string; pref: boolean; lh: number; kh: number; w: number; h: number }
const SPRITES_PER_FRAME = 8; // new name images drawn per frame at most (the rest fade in a frame or two later)
const NAME_IN = 220, NAME_OUT = 160; // fade in / out (ms)
const NAME_HALO = 4; // px kept around every name for its soft glow (in the land's colour, so it lifts the letters off borders and fills without a hard outline)
interface Pin extends PinDef { px: number; py: number }
/** Clickable sea around an island group: hull polygon (x, y pairs, map units). */
interface Zone { id: string; poly: number[]; b: Bounds }
/** A prefecture's placement: x' = x·s + ox (map units). Identity for everything but the inset. */
type XF = [ox: number, oy: number, s: number];
const NO_XF: XF = [0, 0, 1];

/** Convex hull (monotone chain) of x, y pairs. */
function hull(pts: number[]): number[] {
  const n = pts.length / 2;
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => pts[a * 2] - pts[b * 2] || pts[a * 2 + 1] - pts[b * 2 + 1]);
  const cross = (o: number, a: number, b: number) =>
    (pts[a * 2] - pts[o * 2]) * (pts[b * 2 + 1] - pts[o * 2 + 1]) - (pts[a * 2 + 1] - pts[o * 2 + 1]) * (pts[b * 2] - pts[o * 2]);
  const lower: number[] = [], upper: number[] = [];
  for (const i of idx) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], i) <= 0) lower.pop();
    lower.push(i);
  }
  for (let j = idx.length - 1; j >= 0; j--) {
    const i = idx[j];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], i) <= 0) upper.pop();
    upper.push(i);
  }
  const h = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  return h.flatMap((i) => [pts[i * 2], pts[i * 2 + 1]]);
}
function inPoly(poly: number[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const xi = poly[i], yi = poly[i + 1], xj = poly[j], yj = poly[j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
/** Squared distance from a point to a mesh's rings (its coastline / borders). */
function meshDist2(m: Mesh, x: number, y: number, limit2: number): number {
  const { v, r } = m;
  let best = limit2;
  for (let i = 0; i + 1 < r.length; i++) {
    const s = r[i], e = r[i + 1];
    for (let j = s; j < e; j++) {
      const k = j + 1 < e ? j + 1 : s;
      const ax = v[j * 2], ay = v[j * 2 + 1], bx = v[k * 2], by = v[k * 2 + 1];
      const dx = bx - ax, dy = by - ay;
      const l2 = dx * dx + dy * dy;
      let t = l2 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + t * dx - x, ey = ay + t * dy - y;
      const d = ex * ex + ey * ey;
      if (d < best) best = d;
    }
  }
  return best;
}

export class MapView {
  readonly root: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private glCanvas: HTMLCanvasElement;
  private glr: GLRenderer | null;
  private hit: CanvasRenderingContext2D;
  private overlay: HTMLDivElement;
  private tooltip: HTMLDivElement;
  private zoom: ZoomBehavior<HTMLCanvasElement, unknown>;
  private sel: Selection<HTMLCanvasElement, unknown, null, undefined>;
  private groups = new Map<string, Group>();
  /** previous scene's land per prefecture, drawn until the new scene's group for it is built */
  private retired = new Map<string, GLGroup>();
  private buildQ = new Map<Group, Level>();
  private regionDefs = new Map<string, RegionDef>();
  private regionList: RegionDef[] = [];
  private pins = new Map<string, Pin>();
  private vis = new Map<string, Vis>();
  private labels = new Set<Label>();
  /** Place names (自由探索), drawn on the 2D canvas: no DOM, so any number of them pans and zooms smoothly. */
  private names = new Map<string, NameShown>();
  private sprites = new Map<string, NameSprite>();
  private looks = new Map<string, NameLook>();
  private lastSprite = new Map<string, NameSprite>(); // each name's latest image, shown while a new one waits its turn
  private nameFam = 'sans-serif';
  private spriteBudget = 0; // what the place names left of this frame's budget, for the landmark names
  private spriteKey = '';
  /** typical side of one region of the scene (map units), for how firm the borders are drawn */
  private regionSide = 0;
  /** the region each landmark stands on (its name is set against that region's colour) */
  private pinHost = new Map<string, string | null>();
  /** glyphs already asked of the web font (canvas text does not load fonts by itself) */
  private fontAsked = new Set<string>();
  private fontNeed = new Map<string, string>();
  private fontTimer = 0;
  private pal: Palette = readPalette();
  private brightContext = false;
  private hovered: string | null = null;
  private selected: string | null = null;
  private frame = 0;
  private lodTimer = 0;
  private namesTimer = 0;
  private namesAt = 0;
  // pictures over places: id → image; shown big-places-first, none on top of another
  private badgeSrc: Map<string, string> | null = null;
  private badges = new Map<string, Badge>();
  private badgeTimer = 0;
  private badgesAt = 0;
  private k0 = 1;
  private dpr = 1;
  private cw = 0;
  private ch = 0;
  private moving = false;
  private sized = false;
  private locked = false;
  private resolveReady!: () => void;
  private ro: ResizeObserver;
  private mo: MutationObserver;
  // 沖縄 inset: its main islands, magnified, in a framed box at the bottom right (like printed maps of Japan).
  // insetSrc = the framed area where it really is; insetXF = the full move (scale + shift) at the fitted zoom
  private insetPref: string | null = null;
  private insetXF: XF = NO_XF;
  private insetSrc: Bounds | null = null;
  private homeK = 0;
  // clickable sea around island prefectures
  private zonePrefs: string[] = [];
  private zones: Zone[] | null = null;
  // learning-aid colours, search highlights, recap arrows
  private tints = new Map<string, RGB>();
  private highlights = new Set<string>();
  private arrows: Arrow[] = [];
  /** A place shown magnified in a corner lens while it's too small (or off screen) to see. */
  private loupe: string | null = null;
  // extra layers (layers.ts): sea depth under the land; rail, mountains and volcanoes over it
  private layerSet: LayerSet = { ...NO_LAYERS };
  private seaData: SeaData | null = null;
  private seaGL: GLGroup | null = null;
  private rail: RailData | null = null;
  private peaks: PeaksData | null = null;
  /** symbols drawn last frame (screen px, hit radius), for hover and click */
  private marks: { x: number; y: number; r: number; tip: string; item: LayerItem }[] = [];
  private lineColors = new Map<string, string>();
  private layerFocus: string | null = null;
  private layerSel: string | null = null;
  private hoverItem: string | null = null;
  t: ZoomTransform = zoomIdentity;
  readonly ready: Promise<void>;
  insets = { top: 0, right: 0, bottom: 0, left: 0 };
  showNames = false;
  hoverNames = false;

  onRegionClick?: (id: string, ev: MouseEvent) => void;
  onPinClick?: (id: string, ev: MouseEvent) => void;
  /** a station, mountain, volcano or Shinkansen line was clicked (layers on) */
  onLayerClick?: (item: LayerItem, ev: MouseEvent) => void;
  onHover?: (id: string | null, ev: PointerEvent) => void;
  /** a label on the map was double-clicked (詳しく) */
  /** the user dragged or zoomed the map */
  onUserMove?: () => void;
  tooltipText?: (id: string) => string;
  nameFor?: (id: string) => string;
  /** Furigana drawn over a place name; undefined → none */
  nameKana?: (id: string) => string | undefined;

  constructor(parent: HTMLElement) {
    geo();
    this.ready = new Promise((r) => (this.resolveReady = r));
    this.root = document.createElement('div');
    this.root.className = 'map';
    // WebGL draws the land underneath; a 2D canvas on top draws pins (and everything, if WebGL2 is unavailable)
    this.glCanvas = document.createElement('canvas');
    this.glCanvas.className = 'gl';
    const forceCanvas = new URLSearchParams(location.search).get('renderer') === 'canvas';
    this.glr = forceCanvas ? null : GLRenderer.create(this.glCanvas);
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { alpha: true })!;
    this.hit = document.createElement('canvas').getContext('2d')!;
    this.overlay = document.createElement('div');
    this.overlay.className = 'map-overlay';
    this.tooltip = document.createElement('div');
    this.tooltip.className = 'map-tooltip';
    this.root.append(...(this.glr ? [this.glCanvas] : []), this.canvas, this.overlay, this.tooltip);
    this.root.dataset.renderer = this.glr ? 'webgl' : 'canvas';
    parent.append(this.root);
    if (!this.glr) void geo().ensureCoarse().then(() => this.scheduleLOD());
    if ((!this.glr && !forceCanvas) || this.glr?.software) gpuHint();

    this.sel = select(this.canvas);
    this.zoom = d3zoom<HTMLCanvasElement, unknown>()
      .clickDistance(6)
      // locked: the mouse can't move the map (buttons / keys / the game still can)
      .filter((e: MouseEvent & WheelEvent) => !this.locked && (!e.ctrlKey || e.type === 'wheel') && !e.button)
      // camera moves: pivot zoom / straight glide / gentle fly (see cameraPath), never d3's big swoop for short hops
      .interpolate(((a: View, b: View) => cameraPath(a, b).at) as never)
      // the hover tooltip sits in screen space: hide it as soon as the map moves, or it drifts off its place
      .on('start', (e) => { this.moving = true; this.root.classList.add('moving'); this.tooltip.classList.remove('show'); if (e.sourceEvent) this.onUserMove?.(); })
      .on('zoom', (e) => this.onZoom(e.transform, !!e.sourceEvent))
      .on('end', () => { this.moving = false; this.root.classList.remove('moving'); this.settleInset(this.t.k); this.scheduleLOD(); });
    this.sel.call(this.zoom).on('dblclick.zoom', null);

    const clickAt = (x: number, y: number, ev: MouseEvent, skip?: string) => {
      const pin = this.pinAt(x, y);
      if (pin) { if (pin !== skip) this.onPinClick?.(pin, ev); return; }
      // rail / mountains / volcanoes: a station or peak first, then a Shinkansen line, then the place under it
      const item = this.layerItemAt(x, y);
      if (item && this.onLayerClick) { this.onLayerClick(item, ev); return; }
      const id = this.regionAt(x, y);
      if (id && id !== skip) this.onRegionClick?.(id, ev);
    };
    this.canvas.addEventListener('click', (ev) => clickAt(ev.offsetX, ev.offsetY, ev));
    this.canvas.addEventListener('pointermove', (ev) => {
      if (this.moving || ev.buttons) return;
      const pinHit = this.pinAt(ev.offsetX, ev.offsetY);
      const item = pinHit ? null : this.layerItemAt(ev.offsetX, ev.offsetY);
      if ((item?.key ?? null) !== this.hoverItem) { this.hoverItem = item?.key ?? null; this.invalidate(); }
      this.root.classList.toggle('on-item', !!item);
      if (item) {
        this.setHover(null);
        this.tooltip.textContent = item.kind === 'line' ? `${item.line}（${(this.rail?.opsOf.get(item.line) ?? []).join('・')}）` : this.marks.find((m) => m.item.key === item.key)?.tip ?? '';
        this.tooltip.style.transform = `translate(${ev.offsetX + 14}px, ${ev.offsetY + 16}px)`;
        this.tooltip.classList.add('show');
        return;
      }
      const id = pinHit ?? this.regionAt(ev.offsetX, ev.offsetY);
      this.setHover(id);
      this.onHover?.(id, ev);
      const sea = !id && this.hoverNames ? this.seaAt(ev.offsetX, ev.offsetY) : null;
      if (sea) {
        this.tooltip.textContent = sea;
        this.tooltip.style.transform = `translate(${ev.offsetX + 14}px, ${ev.offsetY + 16}px)`;
        this.tooltip.classList.add('show');
      } else if (this.hoverNames && id) {
        this.tooltip.textContent = this.tooltipText?.(id) ?? id;
        this.tooltip.style.transform = `translate(${ev.offsetX + 14}px, ${ev.offsetY + 16}px)`;
        this.tooltip.classList.add('show');
      } else this.tooltip.classList.remove('show');
    });
    this.canvas.addEventListener('pointerleave', () => {
      this.setHover(null);
      this.tooltip.classList.remove('show');
      if (this.hoverItem) { this.hoverItem = null; this.invalidate(); }
    });

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.root);
    if (import.meta.env.DEV) (window as unknown as { __map: MapView }).__map = this; // perf debugging
    if (config.mapLayers.sea) this.setLayers({ sea: true }); // the sea floor under every map
    // theme / colour-mode changes → new palette
    this.mo = new MutationObserver(() => { this.pal = readPalette(); this.lineColors.clear(); this.checkSprites(); this.invalidate(); });
    this.mo.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-colors', 'class'] });
  }

  private hideLabel(l: Label): void {
    if (l.gone) return;
    l.gone = true;
    clearTimeout(l.timer);
    l.el.classList.remove('show');
    window.setTimeout(() => { l.el.remove(); this.labels.delete(l); }, 300);
  }

  private setHover(id: string | null): void {
    if (id === this.hovered) return;
    if (this.hovered) this.badges.get(this.hovered)?.el.classList.remove('hover');
    this.hovered = id;
    if (id) this.badges.get(id)?.el.classList.add('hover');
    this.root.classList.toggle('over', !!id);
    this.invalidate();
  }

  /** Mouse can't drag / zoom the map while locked (clicks always land, even with a shaky hand). */
  setLocked(on: boolean): void {
    this.locked = on;
    this.root.classList.toggle('locked', on);
  }
  get isLocked(): boolean { return this.locked; }

  // ------------------------------------------------ inset (沖縄 next to the mainland)
  // The inset is either in its frame or back home, never parked halfway at some zoom: crossing the threshold
  // (with a little hysteresis, so it doesn't flicker on the edge) slides it over in a short animation of its own.
  private insetAnim = { from: 1, to: 1 as 0 | 1, t0: 0, ms: 0 };
  private insetTimer = 0;
  /** Where the inset belongs at zoom k: 1 = in its frame, 0 = home. */
  private insetTarget(k: number): 0 | 1 {
    const home = this.homeK || this.k0 * 1.1;
    return k >= home * (this.insetAnim.to ? INSET_OUT : INSET_IN) ? 1 : 0;
  }
  /** How far the inset is in: right now (mid-slide included), or where it settles at zoom k. */
  private insetF(k?: number): number {
    if (!this.insetPref) return 0;
    if (k !== undefined) return this.insetTarget(k);
    const a = this.insetAnim;
    const p = a.ms ? Math.min(1, (performance.now() - a.t0) / a.ms) : 1;
    return a.from + (a.to - a.from) * easeInOutSine(p);
  }
  private insetSliding(): boolean {
    const a = this.insetAnim;
    return !!this.insetPref && a.ms > 0 && performance.now() - a.t0 < a.ms;
  }
  /** Send the inset to where it belongs at zoom k (a slide when that changes). */
  private settleInset(k: number): void {
    if (!this.insetPref) return;
    const to = this.insetTarget(k);
    if (to === this.insetAnim.to) return;
    const still = !config.smoothZoom || matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.insetAnim = { from: this.insetF(), to, t0: performance.now(), ms: still ? 0 : INSET_MS };
    this.hovered = null;
    clearTimeout(this.insetTimer);
    // once it has landed: labels, names and detail for where it is now
    this.insetTimer = window.setTimeout(() => {
      for (const l of this.labels) this.placeLabel(l);
      this.placeBadges();
      this.scheduleLOD();
      this.invalidate();
    }, this.insetAnim.ms + 20);
    this.invalidate();
  }
  /** Current placement of a prefecture (or where it settles at zoom k): the inset is moved and magnified. */
  private xfOf(pref: string | undefined, k?: number): XF {
    if (!pref || pref !== this.insetPref) return NO_XF;
    const f = this.insetF(k);
    if (!f) return NO_XF;
    const [ox, oy, s] = this.insetXF;
    return [ox * f, oy * f, 1 + (s - 1) * f];
  }
  private shifted(b: Bounds, o: XF): Bounds {
    const [ox, oy, s] = o;
    return ox || oy || s !== 1 ? [[b[0][0] * s + ox, b[0][1] * s + oy], [b[1][0] * s + ox, b[1][1] * s + oy]] : b;
  }
  private fwd(o: XF, p: readonly number[]): [number, number] { return [p[0] * o[2] + o[0], p[1] * o[2] + o[1]]; }
  private inv(o: XF, x: number, y: number): [number, number] { return [(x - o[0]) / o[2], (y - o[1]) / o[2]]; }

  /** The inset's frame on screen (CSS px), or null. Zoomed out, the clip opens up so the far islands glide home. */
  private insetClip(): [number, number, number, number] | null {
    const f = this.insetF();
    if (!this.insetSrc || f <= 0) return null;
    const b = this.shifted(this.insetSrc, this.xfOf(this.insetPref!));
    const { k, x, y } = this.t;
    const grow = (1 - f) * (1 - f) * 4000;
    return [b[0][0] * k + x - grow, b[0][1] * k + y - grow, b[1][0] * k + x + grow, b[1][1] * k + y + grow];
  }
  private outsideInset(pref: string, sx: number, sy: number): boolean {
    if (pref !== this.insetPref) return false;
    const c = this.insetClip();
    return !!c && (sx < c[0] || sy < c[1] || sx > c[2] || sy > c[3]);
  }

  /** Frame the prefecture's main islands (沖縄本島 and the islands around it; 宮古・八重山・大東 stay out), blow
   *  them up and put them in the empty Pacific at the bottom right of the mainland. */
  private placeInset(pref: string): void {
    const g = this.groups.get(pref);
    // a scene of municipalities has no region for the prefecture itself: its outline stands in
    const def = this.regionDefs.get(pref) ?? (g ? prefDef(pref) : undefined);
    if (!g || !def) { this.insetPref = null; this.insetSrc = null; return; }
    const gs = geo();
    const { H } = gs;
    const c = gs.center(def);
    let core: Bounds | null = null;
    for (const id of def.parts) {
      const b = gs.partBounds(id);
      if (!b) continue;
      const mx = (b[0][0] + b[1][0]) / 2, my = (b[0][1] + b[1][1]) / 2;
      if (Math.hypot(mx - c[0], my - c[1]) > 28) continue; // ~65 km: 沖縄本島 and the islands right next to it
      core = core ? [[Math.min(core[0][0], b[0][0]), Math.min(core[0][1], b[0][1])], [Math.max(core[1][0], b[1][0]), Math.max(core[1][1], b[1][1])]] : b;
    }
    if (!core) core = g.bounds;
    // land to keep clear of: every municipality's box (a whole prefecture's box is too coarse: 東京都's reaches 小笠原)
    const land: Bounds[] = [];
    for (const o of this.groups.values()) {
      if (o === g) continue;
      for (const it of [...o.regions, ...o.context]) for (const id of it.def.parts) { const b = gs.partBounds(id); if (b && id !== '13421') land.push(b); }
    }
    let main: Bounds | null = null;
    for (const b of land) main = main ? [[Math.min(main[0][0], b[0][0]), Math.min(main[0][1], b[0][1])], [Math.max(main[1][0], b[1][0]), Math.max(main[1][1], b[1][1])]] : b;
    if (!main) { this.insetPref = null; this.insetSrc = null; return; }
    main = [[Math.max(0, main[0][0]), Math.max(0, main[0][1])], [Math.min(W, main[1][0]), Math.min(H, main[1][1])]];
    const m = 6; // margin inside the frame (source units)
    const src: Bounds = [[core[0][0] - m, core[0][1] - m], [core[1][0] + m, core[1][1] + m]];
    const sw = src[1][0] - src[0][0], sh = src[1][1] - src[0][1];
    const s = Math.max(1, Math.min(5, (W * 0.2) / Math.max(sw, sh)));
    const w = sw * s, h = sh * s;
    const pad = W * 0.02;
    const hits = (x: number, y: number) => {
      for (const b of land) if (b[1][0] + pad > x && b[0][0] - pad < x + w && b[1][1] + pad > y && b[0][1] - pad < y + h) return true;
      return false;
    };
    // bottom right corner of the mainland's box, nudged up / left until it sits on open sea
    let x = main[1][0] - w - pad, y = main[1][1] - h - pad;
    for (let i = 0; i < 60 && hits(x, y); i++) { y -= H * 0.02; if (y < main[0][1]) { y = main[1][1] - h; x -= W * 0.02; } }
    this.insetPref = pref;
    this.insetSrc = src;
    this.insetXF = [x - src[0][0] * s, y - src[0][1] * s, s];
    this.insetAnim = { from: 1, to: 1, t0: 0, ms: 0 };
  }

  // ------------------------------------------------ clickable sea around island groups
  /** Island groups of each zone prefecture (from the overview mesh), grown into rounded hulls. Built once the
   *  meshes exist (they come from the workers). */
  private ensureZones(): Zone[] | null {
    if (this.zones || !this.zonePrefs.length) return this.zones;
    const gs = geo();
    const out: Zone[] = [];
    const GAP = 9, GROW = 6; // map units (W = 1000 ≈ the width of Japan): ~20 km between islands of a group, ~14 km of sea around
    for (const pref of this.zonePrefs) {
      const def = this.regionDefs.get(pref);
      const m = def && (gs.cachedMesh(def, 'coarse') ?? gs.cachedMesh(def, 'base'));
      if (!m) return null; // not built yet: try again on a later frame
      const { v, r } = m;
      const rings: { b: Bounds; s: number; e: number; a: number }[] = [];
      for (let i = 0; i + 1 < r.length; i++) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let j = r[i]; j < r[i + 1]; j++) {
          const x = v[j * 2], y = v[j * 2 + 1];
          if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
        rings.push({ b: [[x0, y0], [x1, y1]], s: r[i], e: r[i + 1], a: (x1 - x0) * (y1 - y0) });
      }
      // union-find on ring boxes closer than GAP
      const par = rings.map((_, i) => i);
      const find = (i: number): number => (par[i] === i ? i : (par[i] = find(par[i])));
      for (let i = 0; i < rings.length; i++) for (let j = i + 1; j < rings.length; j++) {
        const a = rings[i].b, b = rings[j].b;
        if (a[0][0] - GAP <= b[1][0] && b[0][0] - GAP <= a[1][0] && a[0][1] - GAP <= b[1][1] && b[0][1] - GAP <= a[1][1]) par[find(i)] = find(j);
      }
      const groups = new Map<number, number[]>();
      rings.forEach((_, i) => { const k = find(i); groups.set(k, [...(groups.get(k) ?? []), i]); });
      for (const members of groups.values()) {
        const pts: number[] = [];
        for (const i of members) for (let j = rings[i].s; j < rings[i].e; j++) pts.push(v[j * 2], v[j * 2 + 1]);
        const h = hull(pts);
        const grown: number[] = [];
        for (let i = 0; i < h.length; i += 2) for (let a = 0; a < 12; a++) grown.push(h[i] + GROW * Math.cos((a * Math.PI) / 6), h[i + 1] + GROW * Math.sin((a * Math.PI) / 6));
        const poly = hull(grown);
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let i = 0; i < poly.length; i += 2) {
          x0 = Math.min(x0, poly[i]); x1 = Math.max(x1, poly[i]); y0 = Math.min(y0, poly[i + 1]); y1 = Math.max(y1, poly[i + 1]);
        }
        out.push({ id: pref, poly, b: [[x0, y0], [x1, y1]] });
      }
    }
    return (this.zones = out);
  }

  /** A click in the sea: the zone prefecture whose island group it is in, if that is also the nearest land. */
  private zoneAt(vx: number, vy: number): Zone | null {
    const zones = this.ensureZones();
    if (!zones) return null;
    let hit: Zone | null = null;
    for (const z of zones) {
      const [x, y] = this.inv(this.xfOf(z.id), vx, vy);
      if (x < z.b[0][0] || x > z.b[1][0] || y < z.b[0][1] || y > z.b[1][1] || !inPoly(z.poly, x, y)) continue;
      hit = z;
      break;
    }
    if (!hit) return null;
    // nearest coast among the prefectures around the click (another prefecture's shore closer by → not this one)
    const gs = geo();
    const R = 40;
    let best = Infinity, bestId: string | null = null;
    for (const def of this.regionList) {
      const [x, y] = this.inv(this.xfOf(def.pref), vx, vy);
      const b = gs.bounds(def);
      if (x < b[0][0] - R || x > b[1][0] + R || y < b[0][1] - R || y > b[1][1] + R) continue;
      const m = gs.cachedMesh(def, 'coarse') ?? gs.cachedMesh(def, 'base');
      if (!m) continue;
      const d = meshDist2(m, x, y, best);
      if (d < best) { best = d; bestId = def.id; }
    }
    return bestId === null || bestId === hit.id ? hit : null;
  }

  private resize(): void {
    const w = this.root.clientWidth, h = this.root.clientHeight;
    if (!w || !h) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.checkSprites();
    this.cw = w;
    this.ch = h;
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    if (this.glr) {
      this.glCanvas.width = this.canvas.width;
      this.glCanvas.height = this.canvas.height;
      this.glCanvas.style.width = w + 'px';
      this.glCanvas.style.height = h + 'px';
    }
    const { H } = geo();
    this.k0 = Math.min(w / W, h / H);
    this.zoom.scaleExtent([this.k0 * 0.5, this.k0 * 900]).translateExtent([[-W * 0.6, -H * 0.6], [W * 1.6, H * 1.6]]);
    // the fitted zoom the inset is tuned to belongs to this window size
    if (this.homeK) { this.homeK = this.fitTransform(this.allBounds(), 30).k; this.settleInset(this.t.k); }
    if (!this.sized) { this.sized = true; this.resolveReady(); }
    if (this.badgeSrc) { clearTimeout(this.badgeTimer); this.badgeTimer = window.setTimeout(() => this.renderBadges(), 60); }
    this.invalidate();
  }

  // ------------------------------------------------ scene
  setScene(scene: Scene): void {
    for (const b of this.badges.values()) b.el.remove();
    this.badges.clear();
    for (const v of this.vis.values()) clearTimeout(v.timer);
    this.vis.clear();
    const old = this.groups;
    this.groups = new Map();
    this.buildQ.clear();
    this.regionDefs.clear();
    this.regionSide = 0;
    this.pinHost.clear();
    this.pins.clear();
    this.clearLabels();
    this.hovered = null;
    this.selected = null;
    this.brightContext = !!scene.brightContext;
    this.zonePrefs = scene.zones ?? [];
    this.zones = null;
    this.tints.clear();
    this.highlights.clear();
    this.arrows = [];
    this.loupe = null;
    this.homeK = 0;
    const gs = geo();
    const add = (defs: RegionDef[] | undefined, layer: Item['layer']) => {
      for (const def of defs ?? []) {
        let g = this.groups.get(def.pref);
        const b = gs.bounds(def);
        if (!g) {
          g = { pref: def.pref, level: null, want: 'coarse', bounds: b, context: [], regions: [], outlines: [] };
          this.groups.set(def.pref, g);
        } else {
          g.bounds = [[Math.min(g.bounds[0][0], b[0][0]), Math.min(g.bounds[0][1], b[0][1])], [Math.max(g.bounds[1][0], b[1][0]), Math.max(g.bounds[1][1], b[1][1])]];
        }
        g[layer].push({ def, layer });
        if (layer === 'regions') this.regionDefs.set(def.id, def);
      }
    };
    add(scene.context, 'context');
    add(scene.regions, 'regions');
    add(scene.outlines, 'outlines');
    this.regionList = [...this.regionDefs.values()];
    if (scene.inset) this.placeInset(scene.inset);
    else { this.insetPref = null; this.insetSrc = null; }
    if (this.glr) {
      // keep drawing the previous scene's land per prefecture until its replacement is built (no blank flash)
      for (const [pref, g] of old) {
        if (!g.gl) continue;
        if (this.groups.has(pref)) {
          const r = this.retired.get(pref);
          if (r) this.glr.freeGroup(r);
          this.retired.set(pref, g.gl);
        } else this.glr.freeGroup(g.gl);
      }
      for (const [pref, r] of this.retired) if (!this.groups.has(pref)) { this.glr.freeGroup(r); this.retired.delete(pref); }
    }
    const target = this.sized ? this.lodTargets() : () => 'coarse' as Level;
    for (const g of this.groups.values()) this.ensureLevel(g, target(g));
    this.processBuilds(40); // whatever is already built in memory goes on screen right away
    for (const p of scene.pins ?? []) {
      const [px, py] = gs.point(p.x, p.y);
      this.pins.set(p.id, { ...p, px, py });
    }
    if (this.sized) this.scheduleLOD();
    this.invalidate();
  }

  private groupItems(g: Group): { def: RegionDef; fill: boolean }[] {
    return [
      ...g.context.map((it) => ({ def: it.def, fill: true })),
      ...g.regions.map((it) => ({ def: it.def, fill: true })),
      ...g.outlines.map((it) => ({ def: it.def, fill: false })),
    ];
  }

  /** Get a group to `want`: build now if the geometry is ready, otherwise load it (in a worker) and build after. */
  private ensureLevel(g: Group, want: Level): void {
    g.want = want;
    if (g.level === want) { this.buildQ.delete(g); return; }
    const gs = geo();
    const current = () => this.groups.get(g.pref) === g && g.want === want;
    if (this.glr) {
      const items = this.groupItems(g);
      if (items.every((i) => gs.cachedMesh(i.def, want, i.fill))) { this.queueBuild(g, want); return; }
      void gs.loadMeshes(items, want, g.pref).then(() => { if (current()) this.queueBuild(g, want); }).catch(() => {});
      return;
    }
    // Canvas 2D fallback: geometry on the main thread
    const have = want === 'base' || (want === 'coarse' ? !!gs.coarse : gs.detail.has(g.pref));
    if (have) { this.queueBuild(g, want); return; }
    if (g.level === null) this.queueBuild(g, 'base'); // something to show meanwhile
    const ready = want === 'detail' ? gs.ensureDetail(g.pref) : gs.ensureCoarse();
    void ready.then(() => { if (current()) this.queueBuild(g, want); }).catch(() => {});
  }

  private queueBuild(g: Group, level: Level): void {
    this.buildQ.set(g, level);
    this.invalidate();
  }

  /** Upload queued groups, within a time budget so a frame never stalls on it. */
  private processBuilds(budget: number): void {
    const t0 = performance.now();
    for (const [g, level] of this.buildQ) {
      this.buildQ.delete(g);
      if (this.groups.get(g.pref) !== g) continue;
      this.buildGroup(g, level);
      if (performance.now() - t0 > budget) break;
    }
    if (this.buildQ.size) this.invalidate();
  }

  private buildGroup(g: Group, level: Level): void {
    const gs = geo();
    g.level = level;
    if (this.glr) {
      const meshOf = (def: RegionDef, fill = true) => gs.cachedMesh(def, level, fill) ?? gs.cachedMesh(def, 'base', fill) ?? gs.cachedMesh(def, 'coarse', fill);
      const feats = (items: Item[]) => items.map((it) => ({ id: it.def.id, mesh: meshOf(it.def)! })).filter((f) => f.mesh);
      g.gl = this.glr.buildGroup({
        context: feats(g.context),
        regions: feats(g.regions),
        outlines: g.outlines.map((it) => meshOf(it.def, false)!).filter(Boolean),
      }, g.gl);
      const r = this.retired.get(g.pref);
      if (r) { this.glr.freeGroup(r); this.retired.delete(g.pref); }
      return;
    }
    const combine = (items: Item[]) => {
      const p = new Path2D();
      for (const it of items) {
        const pp = gs.path2d(it.def, level) ?? gs.path2d(it.def, 'base');
        if (pp) p.addPath(pp);
      }
      return p;
    };
    g.ctxPath = g.context.length ? combine(g.context) : undefined;
    g.regPath = g.regions.length ? combine(g.regions) : undefined;
  }

  hasRegion(id: string): boolean { return this.regionDefs.has(id); }
  hasPin(id: string): boolean { return this.pins.has(id); }
  regionIds(): string[] { return [...this.regionDefs.keys()]; }

  // ------------------------------------------------ rendering
  invalidate(): void {
    if (!this.frame) this.frame = requestAnimationFrame((now) => this.draw(now));
  }
  /** While the inset slides: keep its DOM labels on it, and ask for the next frame. */
  private slideFrame(): boolean {
    if (!this.insetSliding()) return false;
    for (const l of this.labels) this.placeLabel(l);
    this.placeBadges();
    return true;
  }

  /** Resting colour of a region: its learning-aid tint, a search highlight, or plain land. While something is
   *  highlighted, the highlighted places keep their own colour at full strength (the theme colour when they have
   *  none) and everything else steps back to one quiet grey, so the picked places are the only colour on the map. */
  private baseOf(id: string, land: RGB): RGB {
    const t = this.tints.get(id);
    if (this.highlights.size) {
      if (this.highlights.has(id)) return t ?? this.pal.main;
      return this.restLand();
    }
    return t ?? land;
  }
  /** Border colour: the theme's border shade (its background, deepened until it shows on the land) once places are a good size on screen; while they are tiny (all 1,741
   *  municipalities at once) the lines blend halfway into the land, so the map reads as shapes, not a web of lines. */
  private borderColor(): RGB { return mix(this.pal.border, this.restLand(), 0.3 + 0.7 * this.closeness()); }
  /** Prefecture outlines over the towns: full strength close up, lighter while the whole country is in view. */
  private outlineColor(): RGB { return this.pal.old ? this.pal.outline : mix(this.pal.outline, this.restLand(), 0.5 + 0.5 * this.closeness()); }
  /** 0 while the scene's regions are tiny on screen … 1 once they are a good size. */
  private closeness(): number {
    if (!this.regionSide) {
      const gs = geo();
      let a = 0;
      for (const def of this.regionDefs.values()) a += gs.mainArea(def);
      this.regionSide = Math.sqrt(a / Math.max(1, this.regionDefs.size)) || 1;
    }
    return Math.max(0, Math.min(1, (this.regionSide * this.t.k - 10) / 34));
  }
  /** Plain land: one step quieter while something is highlighted. */
  private restLand(): RGB { return this.highlights.size ? mix(this.pal.land, this.pal.dim, 0.5) : this.pal.land; }

  private displayed(id: string, now: number, land: RGB): { c: RGB; busy: boolean } {
    const v = this.vis.get(id);
    const p = this.pal;
    const base = this.regionDefs.has(id) ? this.baseOf(id, land) : land;
    let busy = false;
    const target = (s: VisualState | null): RGB =>
      s === 'correct' ? p.correct : s === 'wrong' ? p.wrong : s === 'selected' ? p.main : s === 'revealed' ? p.revealed : base;
    let c = id === this.selected ? p.main : target(v?.state ?? null);
    if (v?.anim) {
      const k = (now - v.anim.start) / v.anim.dur;
      if (k >= 1) v.anim = null;
      else { c = mix(c, v.anim.from, ease(k)); busy = true; }
    }
    if (v?.flash) {
      const k = (now - v.flash.start) / v.flash.dur;
      if (k >= 1) v.flash = null;
      else { c = k < 0.65 ? v.flash.color : mix(c, v.flash.color, ease((k - 0.65) / 0.35)); busy = true; }
    }
    if (v?.pop) {
      const k = (now - v.pop) / 450;
      if (k >= 1) v.pop = 0;
      else { c = mix(p.text, c, 0.45 * (1 - k)); busy = true; }
    }
    if (id === this.hovered && !this.moving) c = v?.state || id === this.selected ? mix(p.text, c, 0.18) : p.hover;
    return { c, busy };
  }

  private draw(now: number): void {
    this.frame = 0;
    if (!this.sized) return;
    if (this.buildQ.size) this.processBuilds(6);
    if (this.glr) return this.drawGL(now);
    const ctx = this.ctx;
    const { k, x, y } = this.t;
    const dpr = this.dpr;
    const p = this.pal;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * x, dpr * y);
    ctx.lineJoin = 'round';
    const vx0 = -x / k, vy0 = -y / k, vx1 = (this.cw - x) / k, vy1 = (this.ch - y) / k;
    const inView = (b: Bounds) => !(b[1][0] < vx0 || b[0][0] > vx1 || b[1][1] < vy0 || b[0][1] > vy1);
    const px = 1 / k;
    const gs = geo();
    let busy = this.slideFrame();
    const visible: Group[] = [];
    for (const g of this.groups.values()) if (inView(this.shifted(g.bounds, this.xfOf(g.pref)))) visible.push(g);
    const pathOf = (def: RegionDef) => gs.path2d(def, this.groups.get(def.pref)?.level ?? 'base') ?? gs.path2d(def, 'base');
    // the inset prefecture is drawn moved, scaled and clipped to its frame
    const clip = this.insetClip();
    let clipped = false, lw = px;
    const at = (pref: string) => {
      const inset = !!clip && pref === this.insetPref;
      if (clipped && !inset) { ctx.restore(); clipped = false; }
      if (inset && !clipped) {
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.beginPath();
        ctx.rect(clip![0], clip![1], clip![2] - clip![0], clip![3] - clip![1]);
        ctx.clip();
        clipped = true;
      }
      const [ox, oy, s] = this.xfOf(pref);
      ctx.setTransform(dpr * k * s, 0, 0, dpr * k * s, dpr * (x + ox * k), dpr * (y + oy * k));
      ctx.lineWidth = lw / s;
    };

    // 0) the sea floor and the neighbours' coasts, under everything (and again inside the inset's frame)
    if (this.layerSet.sea && this.seaData) {
      const tones = this.seaTones();
      const fillSea = () => { for (const id of SEA_ORDER) { const path = this.seaData!.paths.get(id); if (path) { ctx.fillStyle = css(tones[id]); ctx.fill(path); } } };
      fillSea();
      // soft edge: keep only what lies inside the fade ellipse (only the sea is on the canvas yet)
      const [cx, cy, rx, ry] = this.seaFade();
      ctx.save();
      ctx.globalCompositeOperation = 'destination-in';
      ctx.translate(cx, cy);
      ctx.scale(rx, ry);
      const gr = ctx.createRadialGradient(0, 0, 0.52, 0, 0, 1);
      gr.addColorStop(0, '#000');
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = gr;
      ctx.fillRect(-20, -20, 40, 40);
      ctx.restore();
      const fr = this.insetFrame();
      if (fr) {
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.beginPath();
        ctx.rect(fr[0], fr[1], fr[2] - fr[0], fr[3] - fr[1]);
        ctx.clip();
        ctx.fillStyle = css(p.bg);
        ctx.fill();
        const [ox, oy, s] = this.xfOf(this.insetPref!);
        ctx.setTransform(dpr * k * s, 0, 0, dpr * k * s, dpr * (x + ox * k), dpr * (y + oy * k));
        fillSea();
        ctx.restore();
      }
    }

    // 1) land, one fill per prefecture
    ctx.fillStyle = css(this.brightContext ? p.land : p.dim);
    for (const g of visible) if (g.ctxPath) { at(g.pref); ctx.fill(g.ctxPath); }
    ctx.fillStyle = css(this.restLand());
    for (const g of visible) if (g.regPath) { at(g.pref); ctx.fill(g.regPath); }

    // 2) regions with a colour / animation, then selected + hovered on top
    for (const id of this.specialIds()) {
      const def = this.regionDefs.get(id);
      if (!def || !inView(this.shifted(gs.bounds(def), this.xfOf(def.pref)))) continue;
      const path = pathOf(def);
      if (!path) continue;
      const { c, busy: b } = this.displayed(id, now, p.land);
      busy ||= b;
      at(def.pref);
      ctx.fillStyle = css(c);
      ctx.fill(path);
    }

    // 3) borders
    ctx.strokeStyle = css(this.borderColor());
    lw = 0.6 * px;
    for (const g of visible) if (g.ctxPath) { at(g.pref); ctx.stroke(g.ctxPath); }
    lw = 0.8 * px;
    for (const g of visible) if (g.regPath) { at(g.pref); ctx.stroke(g.regPath); }
    ctx.strokeStyle = css(this.outlineColor());
    lw = 1.4 * px;
    for (const g of visible) for (const it of g.outlines) {
      const path = pathOf(it.def);
      if (path) { at(g.pref); ctx.stroke(path); }
    }
    if (clipped) ctx.restore();

    // 4) rail, mountains; names, pins, inset frame, arrows (screen space)
    this.drawLayers2D();
    busy = this.drawNames(now, false) || busy;
    busy = this.drawPins(now) || busy;
    busy = this.drawNames(now, true) || busy;
    this.drawOverlay2D();
    if (busy) this.invalidate();
  }

  /** Regions drawn in their own colour this frame: states / animations, tints, highlights, selected, hovered. */
  private specialIds(): Set<string> {
    const special = new Set<string>();
    for (const id of this.tints.keys()) special.add(id);
    for (const id of this.highlights) special.add(id);
    for (const [id, v] of this.vis) if (v.state || v.anim || v.flash || v.pop) special.add(id);
    if (this.selected) special.add(this.selected);
    if (this.hovered && !this.moving) special.add(this.hovered);
    return special;
  }

  private drawGL(now: number): void {
    const { k, x, y } = this.t;
    const p = this.pal;
    const vx0 = -x / k, vy0 = -y / k, vx1 = (this.cw - x) / k, vy1 = (this.ch - y) / k;
    const inView = (b: Bounds) => !(b[1][0] < vx0 || b[0][0] > vx1 || b[1][1] < vy0 || b[0][1] > vy1);
    let busy = this.slideFrame();
    const visible: GLGroup[] = [];
    const clip = this.insetClip();
    for (const g of this.groups.values()) {
      const gl = g.gl ?? this.retired.get(g.pref);
      if (!gl) continue;
      const o = this.xfOf(g.pref);
      gl.xf = o === NO_XF ? undefined : o;
      gl.clip = g.pref === this.insetPref && clip ? clip : undefined;
      if (inView(this.shifted(g.bounds, o))) visible.push(gl);
    }
    const specials: { group: GLGroup; id: string; color: [number, number, number, number] }[] = [];
    for (const id of this.specialIds()) {
      const def = this.regionDefs.get(id);
      if (!def) continue; // (not culled to the view: the lens may show it)
      const g = this.groups.get(def.pref)?.gl;
      if (!g) continue;
      const { c, busy: b } = this.displayed(id, now, p.land);
      busy ||= b;
      specials.push({ group: g, id, color: [c[0] / 255, c[1] / 255, c[2] / 255, 1] });
    }
    const f = (c: RGB, a = 1): [number, number, number, number] => [c[0] / 255, c[1] / 255, c[2] / 255, a];
    const colors = { context: f(this.brightContext ? p.land : p.dim), land: f(this.restLand()), border: f(this.borderColor()), outline: f(this.outlineColor()) };
    const view = { k, x, y, dpr: this.dpr, w: this.glCanvas.width, h: this.glCanvas.height };
    // the sea floor under the land (a GL group of its own, built once)
    let under: GLUnder | undefined;
    if (this.layerSet.sea && this.seaData) {
      this.seaGL ??= this.glr!.buildGroup({ context: this.seaData.meshes, regions: [], outlines: [] });
      const tones = this.seaTones();
      const fr = this.insetFrame();
      under = {
        group: this.seaGL,
        parts: SEA_ORDER.map((id) => ({ id, color: f(tones[id]) })),
        inset: fr ? { xf: this.xfOf(this.insetPref!), clip: fr, bg: f(p.bg) } : undefined,
        fade: this.seaFade(),
      };
    }
    this.glr!.render(view, visible, specials, colors, undefined, under);
    // the lens: the same scene again, real geography, zoomed in on the place, in a box in the corner
    const lens = this.lensView();
    if (lens) {
      const { rect, t } = lens;
      const lx0 = -t.x / t.k, ly0 = -t.y / t.k, lx1 = (this.cw - t.x) / t.k, ly1 = (this.ch - t.y) / t.k;
      const inLens = (b: Bounds) => !(b[1][0] < lx0 || b[0][0] > lx1 || b[1][1] < ly0 || b[0][1] > ly1);
      const groups: GLGroup[] = [];
      for (const g of this.groups.values()) { const gl = g.gl ?? this.retired.get(g.pref); if (gl && inLens(g.bounds)) groups.push(gl); }
      this.glr!.render({ ...view, k: t.k, x: t.x, y: t.y }, groups, specials, colors, { rect, bg: f(p.bg) }, under && { ...under, inset: undefined });
    }
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.drawLayers2D();
    busy = this.drawNames(now, false) || busy;
    busy = this.drawPins(now) || busy;
    busy = this.drawNames(now, true) || busy;
    this.drawOverlay2D();
    if (busy) this.invalidate();
  }

  // ---------------------------------------------------------------- extra layers
  /** Turn layers on / off; their data loads on first use. */
  setLayers(on: Partial<LayerSet>): void {
    Object.assign(this.layerSet, on);
    const L = this.layerSet;
    const after = (p: Promise<unknown>) => p.then(() => this.invalidate(), (e) => console.warn('layer', e));
    if (L.sea && !this.seaData) after(loadSea().then((d) => { this.seaData = d; }));
    if ((L.shinkansen || L.rail) && !this.rail) after(loadRail().then((d) => { this.rail = d; }));
    if ((L.peaks || L.volcanoes) && !this.peaks) after(loadPeaks().then((d) => {
      // priority order: high points, watched volcanoes, other volcanoes, then peaks from the highest down
      const vol = [...d.volcanoes].sort((a, b) => (b.watch ?? 0) - (a.watch ?? 0) || b.h - a.h);
      this.peaks = { high: d.high, volcanoes: vol, peaks: [...d.peaks].sort((a, b) => b.h - a.h) };
    }));
    if (!L.shinkansen && !L.rail && !L.peaks && !L.volcanoes) this.marks = [];
    this.invalidate();
  }
  get layers(): LayerSet { return { ...this.layerSet }; }

  /** Sea-floor tones from the theme: open ocean = the page; shelves rise toward the land's tone, trenches go darker.
   *  Where the theme's own grey would barely show (nearly the page's colour, a near-black page), the land's colour is
   *  used until each band stands out. Never an accent: the sea stays quiet under the map. */
  private seaTones(): Record<string, RGB> {
    const p = this.pal;
    const lum = (c: RGB) => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
    const dark = lum(p.bg) < 128;
    const grey = mix(p.subRaw, p.main, 0.93); // the theme's grey with a whisper of its colour: calm, never muddy
    // the shelves rise toward the land: where that grey lies on the other side of the page's tone, the land's own colour
    const T = p.old || lum(grey) > lum(p.bg) === lum(p.land) > lum(p.bg) ? grey : p.land;
    const own = [p.main, p.text, p.sub, p.err].sort((a, b) => lum(a) - lum(b)); // (the old look's: darkest … lightest)
    /** The first colour that, mixed into the sea (share `t`, at least `t0`, at most 0.7), stands `want` away from it. */
    // a theme whose own steps show (past `weak`) keeps them; a faint one is lifted all the way to `want`
    const step = (cands: RGB[], t0: number, weak: number, want: number): [RGB, number] => {
      if (deltaE(cands[0], p.bg) * t0 >= weak) return [cands[0], t0];
      for (const c of cands) {
        const full = deltaE(c, p.bg);
        if (full * 0.7 >= want) return [c, Math.max(t0, want / full)];
      }
      return [cands[0], t0];
    };
    const [hi, ts] = step([T, p.old ? own[3] : p.land], 0.14, 0.045, 0.1);
    const [lo, td] = step(p.old ? [dark ? [0, 0, 0] : p.sub, own[0], p.err] : dark ? [[0, 0, 0], p.land] : [p.subRaw, p.text], dark ? 0.38 : 0.13, 0.045, 0.15);
    const toward = (c: RGB, t: number) => mix(c, p.bg, t);
    let s = ts / 0.14;
    while (!p.old && s > 0.3 && deltaE(toward(hi, 0.14 * s), p.land) < 0.085) s *= 0.9; // the shelf never runs into the coast
    return {
      d0: toward(lo, td * 0.58),
      d1: toward(lo, td),
      s4000: toward(hi, 0.024 * s),
      s2000: toward(hi, 0.06 * s),
      s1000: toward(hi, 0.085 * s),
      s200: toward(hi, 0.14 * s),
      land: mix(p.land, p.bg, 0.45),
    };
  }
  /** What the sea floor layer shows under the pointer: a depth band, or a neighbouring country's land. */
  private seaAt(sx: number, sy: number): string | null {
    if (!this.layerSet.sea || !this.seaData) return null;
    const { k, x, y } = this.t;
    const [cx, cy, rx, ry] = this.seaFade();
    const mx = (sx - x) / k, my = (sy - y) / k;
    if (Math.hypot((mx - cx) / rx, (my - cy) / ry) > 0.8) return null; // faded out there
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const inside = (id: string) => { const p = this.seaData!.paths.get(id); return !!p && ctx.isPointInPath(p, mx, my); };
    let out: string;
    if (inside('land')) out = '日本の周りの国・地域';
    else if (inside('s200')) out = '海の深さ 0〜200 m（大陸棚）';
    else if (inside('s1000')) out = '海の深さ 200〜1,000 m';
    else if (inside('s2000')) out = '海の深さ 1,000〜2,000 m';
    else if (inside('s4000')) out = '海の深さ 2,000〜4,000 m';
    else if (inside('d1')) out = '海の深さ 8,500 m 以上（海溝）';
    else if (inside('d0')) out = '海の深さ 7,000〜8,500 m（海溝）';
    else out = '海の深さ 4,000〜7,000 m';
    ctx.restore();
    return out;
  }
  /** The depth steps for the legend, shallow to deep, in the colours on the map. */
  seaKey(): { label: string; title: string; color: string }[] {
    const t = this.seaTones();
    return [
      { label: '200', title: '0〜200 m（大陸棚）', color: css(t.s200) },
      { label: '1000', title: '200〜1,000 m', color: css(t.s1000) },
      { label: '2000', title: '1,000〜2,000 m', color: css(t.s2000) },
      { label: '4000', title: '2,000〜4,000 m', color: css(t.s4000) },
      { label: '', title: '4,000〜7,000 m', color: css(this.pal.bg) },
      { label: '7000', title: '7,000〜8,500 m（海溝）', color: css(t.d0) },
      { label: '8500 m', title: '8,500 m より深い（海溝）', color: css(t.d1) },
    ];
  }
  /** The ellipse (map units: centre, radii) the sea floor fades out on, well inside its data's edge
   *  (GEBCO 110–160°E, 15–52°N) and wide enough for all of Japan's islands. */
  private seaFade(): [number, number, number, number] {
    const g = geo();
    const c = g.point(-200e3, -250e3), e = g.point(2100e3, -250e3), n = g.point(-200e3, 1700e3);
    return [c[0], c[1], Math.abs(e[0] - c[0]), Math.abs(n[1] - c[1])];
  }
  /** The inset's frame (CSS px) while it is out, without the growth used while it slides. */
  private insetFrame(): [number, number, number, number] | null {
    if (!this.insetSrc || !this.insetPref || this.insetF() <= 0.02) return null;
    const b = this.shifted(this.insetSrc, this.xfOf(this.insetPref));
    const { k, x, y } = this.t;
    return [b[0][0] * k + x, b[0][1] * k + y, b[1][0] * k + x, b[1][1] * k + y];
  }
  /** The station / peak / volcano drawn nearest the pointer (within its size), else the Shinkansen line under it. */
  private layerItemAt(sx: number, sy: number): LayerItem | null {
    let best: LayerItem | null = null, bd = Infinity;
    for (const m of this.marks) {
      const d = (m.x - sx) ** 2 + (m.y - sy) ** 2;
      if (d < Math.max(m.r, 7) ** 2 && d < bd) { bd = d; best = m.item; }
    }
    if (best) return best;
    const line = this.lineAt(sx, sy);
    return line ? { kind: 'line', key: 'l:' + line, line } : null;
  }

  /** Rail lines, stations, mountains and volcanoes, in screen space over the land (under the names). What is drawn
   *  is also remembered (marks) so it can be hovered and clicked. A legend pick (layerFocus) dims everything else. */
  private drawLayers2D(): void {
    this.marks = [];
    const L = this.layerSet;
    const showRail = (L.shinkansen || L.rail) && this.rail, showPeaks = (L.peaks || L.volcanoes) && this.peaks;
    if (!showRail && !showPeaks) return;
    const ctx = this.ctx;
    const p = this.pal;
    const { k, x, y } = this.t;
    const dpr = this.dpr;
    const rel = k / this.k0;
    const focus = this.layerFocus;
    const hov = this.hoverItem, sel = this.layerSel;
    const frame = this.insetPref === '47' ? this.insetFrame() : null;
    const okXF = frame ? this.xfOf('47') : NO_XF;
    const sliding = !frame && this.insetPref === '47' && this.insetF() > 0;
    const toScreen = (px: number, py: number, ok?: unknown): [number, number] => {
      const o = ok ? okXF : NO_XF;
      return [(px * o[2] + o[0]) * k + x, (py * o[2] + o[1]) * k + y];
    };
    const inFrame = (sx: number, sy: number) => !frame || (sx >= frame[0] && sy >= frame[1] && sx <= frame[2] && sy <= frame[3]);
    const onScreen = (sx: number, sy: number) => sx > -20 && sy > -20 && sx < this.cw + 20 && sy < this.ch + 20;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const placed: [number, number, number, number][] = []; // label boxes, so labels never overlap
    const free = (b: [number, number, number, number]) => !placed.some((q) => b[0] < q[2] && b[2] > q[0] && b[1] < q[3] && b[3] > q[1]);
    const font = (px: number, w = 500) => `${w} ${px}px ${this.nameFam}`;
    /** "name  1234" — the name in `ink`, the number smaller and quieter, both on a soft halo of the land's
     *  colour, and always readable on it */
    const base = this.restLand(), onLand = [hexOf(base)];
    const inks = new Map<string, RGB>();
    const readable = (c: RGB): RGB => { if (p.old) return c; const h = hexOf(c); let o = inks.get(h); if (!o) inks.set(h, (o = hex(inkFor(h, onLand, 4.5)))); return o; };
    const label = (name: string, num: string, sx: number, sy: number, tone: RGB, r: number, strong = false): boolean => {
      const ink = readable(tone);
      const size = strong ? 12 : 10.5;
      ctx.font = font(size, strong ? 600 : 500);
      const wn = ctx.measureText(name).width;
      ctx.font = font(size - 2, 500);
      const wh = num ? ctx.measureText(num).width + 3 : 0;
      const w = wn + wh;
      for (const [dx, dy, align] of [[r + 4, 0, 'l'], [-r - 4, 0, 'r'], [0, -r - 8, 'c'], [0, r + 9, 'c']] as const) {
        const x0 = align === 'l' ? sx + dx : align === 'r' ? sx + dx - w : sx - w / 2;
        const cy = sy + dy;
        const b: [number, number, number, number] = [x0 - 2, cy - size / 2 - 2, x0 + w + 2, cy + size / 2 + 2];
        if (!free(b)) continue;
        placed.push(b);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = p.old ? 3.2 : 3.6;
        ctx.strokeStyle = p.old ? css(p.bg, 0.8) : css(base, 0.85);
        ctx.font = font(size, strong ? 600 : 500);
        ctx.strokeText(name, x0, cy);
        ctx.fillStyle = css(ink);
        ctx.fillText(name, x0, cy);
        if (num) {
          ctx.font = font(size - 2, 500);
          ctx.strokeText(num, x0 + wn + 3, cy + 0.5);
          ctx.fillStyle = css(readable(mix(p.sub, ink, 0.55)));
          ctx.fillText(num, x0 + wn + 3, cy + 0.5);
        }
        return true;
      }
      return false;
    };
    const ring = (sx: number, sy: number, r: number, c: RGB) => {
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.lineWidth = 2;
      ctx.strokeStyle = css(c, 0.95);
      ctx.stroke();
    };

    // rail: everything else thin and quiet, JR a little stronger, then the Shinkansen in a colour per line
    if (showRail) {
      const r = this.rail!;
      const stroke = (path: Path2D, color: string, w: number, ok = false) => {
        if (ok) {
          if (sliding) return;
          const [ox, oy, s] = okXF;
          ctx.setTransform(dpr * k * s, 0, 0, dpr * k * s, dpr * (x + ox * k), dpr * (y + oy * k));
          ctx.lineWidth = w / (k * s);
        } else {
          ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * x, dpr * y);
          ctx.lineWidth = w / k;
        }
        ctx.strokeStyle = color;
        ctx.stroke(path);
      };
      const clipFrame = (fn: () => void) => {
        if (!frame) return fn();
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.beginPath();
        ctx.rect(frame[0], frame[1], frame[2] - frame[0], frame[3] - frame[1]);
        ctx.clip();
        fn();
        ctx.restore();
      };
      const thin = Math.min(1.3, 0.55 + 0.17 * Math.log2(Math.max(1, rel)));
      const dimRail = focus && focus !== 'jr' && focus !== 'other';
      if (L.rail) {
        const a = (key: string) => (dimRail || (focus && focus !== key) ? 0.25 : 1);
        stroke(r.other, css(p.sub, 0.7 * a('other')), thin);
        stroke(r.jr, css(p.text, 0.38 * a('jr')), thin + 0.4);
        clipFrame(() => stroke(r.okinawa, css(p.sub, 0.7 * a('other')), thin + 0.2, true));
      }
      if (L.shinkansen) {
        const w = Math.min(3.4, 1.7 + 0.5 * Math.log2(Math.max(1, rel)));
        const lineOn = (line: string) => !focus || focus === 'line:' + line;
        const anyLine = !focus || focus.startsWith('line:');
        const lit = (line: string) => hov === 'l:' + line || sel === 'l:' + line;
        // halo first (one pass, so crossings stay clean), then the colours; the focused / hovered line last, on top
        const order = [...r.shinkansen].sort((a, b) => Number(lineOn(a.line)) - Number(lineOn(b.line)) || Number(lit(a.line)) - Number(lit(b.line)));
        for (const s of order) stroke(s.path, css(p.bg, anyLine && lineOn(s.line) ? 0.85 : 0.4), (lit(s.line) ? w + 2 : w) + 2.4);
        for (const s of order) {
          const on = anyLine && lineOn(s.line);
          ctx.globalAlpha = on ? 1 : 0.22;
          stroke(s.path, this.lineColor(s.line), lit(s.line) ? w + 2 : w);
        }
        ctx.globalAlpha = 1;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        // stations: from a little zoom in, or always for the focused line
        const shown: { s: Station; sx: number; sy: number; big: boolean }[] = [];
        for (const s of r.stations) {
          const on = anyLine && s.lines.some(lineOn);
          if (!on || (rel < 2 && !(focus && on) && !lit(s.lines[0]) && sel !== s.key && hov !== s.key)) continue;
          const [sx, sy] = toScreen(s.x, s.y);
          if (!onScreen(sx, sy)) continue;
          const big = s.lines.length > 1;
          const rr = (big ? w * 0.9 + 2 : w * 0.7 + 1.2) + (hov === s.key ? 1.5 : 0);
          ctx.beginPath();
          ctx.arc(sx, sy, rr, 0, Math.PI * 2);
          ctx.fillStyle = css(p.bg);
          ctx.fill();
          ctx.lineWidth = big ? 2 : 1.5;
          ctx.strokeStyle = big ? css(p.text, 0.9) : this.lineColor(s.lines[0]);
          ctx.stroke();
          if (sel === s.key) ring(sx, sy, rr + 4, p.main);
          this.marks.push({ x: sx, y: sy, r: rr + 3, tip: `${s.name}駅 — ${s.lines.join('・')}`, item: { kind: 'station', key: s.key, station: s } });
          shown.push({ s, sx, sy, big });
        }
        // names: the busy junctions first, then the rest as room allows
        if (rel >= 3 || focus?.startsWith('line:')) {
          shown.sort((a, b) => Number(b.big) - Number(a.big));
          for (const { s, sx, sy, big } of shown) if (big || rel >= 4.5 || focus) label(s.name, '', sx, sy, mix(p.text, p.sub, 0.85), w + 2, big);
        }
      }
    }

    // mountains and volcanoes: the most important first; nothing drawn on top of what is already there
    if (showPeaks) {
      const d = this.peaks!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const railPick = !!focus && (focus.startsWith('line:') || focus === 'jr' || focus === 'other');
      ctx.globalAlpha = railPick ? 0.3 : 1; // a rail pick: mountains step back, unnamed
      const want = (q: Peak) => {
        if (!focus || railPick) return true;
        return focus === (q.kind === 'volcano' ? (q.watch ? 'watch' : 'volc') : q.kind);
      };
      const list: Peak[] = [];
      if (L.peaks) list.push(...d.high);
      if (L.volcanoes) list.push(...d.volcanoes.filter((v) => v.watch || rel >= 1.6 || focus === 'volc'));
      if (L.peaks) {
        const min = focus === 'peak' ? (rel < 1.6 ? 2000 : 0) : rel < 1.6 ? 3000 : rel < 3.5 ? 2000 : 0;
        for (const q of d.peaks) { if (q.h < min) break; list.push(q); }
      }
      // the hovered / selected one is always drawn and labelled
      const pin = list.find((q) => q.key === sel) ?? list.find((q) => q.key === hov);
      if (pin) { list.splice(list.indexOf(pin), 1); list.unshift(pin); }
      const dots: [number, number][] = [];
      const prefName = (c: string) => db.prefs.find((q) => q.code === c)?.name ?? c;
      const tri = (sx: number, sy: number, r: number) => {
        ctx.beginPath();
        ctx.moveTo(sx, sy - r);
        ctx.lineTo(sx + r * 0.95, sy + r * 0.62);
        ctx.lineTo(sx - r * 0.95, sy + r * 0.62);
        ctx.closePath();
      };
      /** a volcano: a cone with a flat, open top */
      const cone = (sx: number, sy: number, r: number) => {
        ctx.beginPath();
        ctx.moveTo(sx - r * 1.05, sy + r * 0.62);
        ctx.lineTo(sx - r * 0.32, sy - r * 0.78);
        ctx.lineTo(sx + r * 0.32, sy - r * 0.78);
        ctx.lineTo(sx + r * 1.05, sy + r * 0.62);
        ctx.closePath();
      };
      const sz = Math.min(1.35, 1 + 0.08 * Math.log2(Math.max(1, rel)));
      for (const q of list) {
        if (!want(q)) continue;
        const [sx, sy] = toScreen(q.x, q.y, q.ok);
        if (!onScreen(sx, sy) || (q.ok && (sliding || !inFrame(sx, sy)))) continue;
        const special = q === pin;
        if (!special && dots.some(([a, b]) => (a - sx) ** 2 + (b - sy) ** 2 < 64)) continue;
        dots.push([sx, sy]);
        const up = hov === q.key ? 1.25 : 1;
        let tip: string, r: number, ink: RGB;
        const kana = q.kana ? `（${q.kana}）` : '';
        if (q.kind === 'volcano') {
          r = (q.watch ? 5.6 : 4.8) * sz * up;
          cone(sx, sy, r);
          ctx.fillStyle = css(q.watch ? p.wrong : p.bg);
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = q.watch ? css(p.bg, 0.9) : css(p.wrong);
          ctx.stroke();
          tip = `${q.name}${kana}　${q.h} m\n${q.watch ? '常時観測火山' : '活火山'}${q.nt ? '（北方領土）' : ''}`;
          ink = mix(p.wrong, p.text, 0.55);
        } else if (q.kind === 'high') {
          r = 5.8 * sz * up;
          tri(sx, sy, r);
          ctx.fillStyle = css(p.main);
          ctx.fill();
          ctx.lineWidth = 1.4;
          ctx.strokeStyle = css(p.bg, 0.9);
          ctx.stroke();
          tip = `${q.name}${kana}　${q.h} m\n${(q.prefs ?? []).map(prefName).join('・')}の最高地点`;
          ink = mix(p.main, p.text, 0.6);
        } else {
          r = 4.2 * sz * up;
          tri(sx, sy, r);
          ctx.fillStyle = css(mix(p.text, p.sub, 0.65));
          ctx.fill();
          ctx.lineWidth = 1.1;
          ctx.strokeStyle = css(p.bg, 0.75);
          ctx.stroke();
          tip = `${q.name}${kana}　${q.h} m`;
          ink = mix(p.text, p.sub, 0.8);
        }
        if (sel === q.key) ring(sx, sy - r * 0.1, r + 5, p.main);
        this.marks.push({ x: sx, y: sy, r: r + 3, tip, item: { kind: q.kind, key: q.key, peak: q } });
        const named = special || (!railPick && (focus === (q.kind === 'volcano' ? (q.watch ? 'watch' : 'volc') : q.kind) || rel >= 6
          || (rel >= 3 && q.h >= 2000) || (rel >= 1.3 && (q.kind === 'high' || q.h >= 3000 || (q.kind === 'volcano' && !!q.watch)))));
        if (named) label(q.name.replace(/＜.*＞|（.*）/g, ''), String(q.h), sx, sy, ink, r, special || q.kind === 'high');
      }
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }
  /** One colour per Shinkansen line, from the theme. */
  lineColor(line: string): string {
    const lines = this.rail?.lines ?? [];
    if (this.lineColors.size !== lines.length) {
      const cs = lineColors(lines.length);
      this.lineColors = new Map(lines.map((l, i) => [l, cs[i]]));
    }
    return this.lineColors.get(line) ?? css(this.pal.main);
  }
  /** The Shinkansen line under the pointer (CSS px), or null. */
  private lineAt(sx: number, sy: number): string | null {
    if (!this.layerSet.shinkansen || !this.rail) return null;
    const ctx = this.ctx;
    const { k, x, y } = this.t;
    const dpr = this.dpr;
    ctx.save();
    ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * x, dpr * y);
    ctx.lineWidth = 10 / k;
    let hit: string | null = null;
    for (const s of this.rail.shinkansen) {
      if (this.layerFocus?.startsWith('line:') && this.layerFocus !== 'line:' + s.line) continue;
      if (ctx.isPointInStroke(s.path, sx * dpr, sy * dpr)) { hit = s.line; break; }
    }
    ctx.restore();
    return hit;
  }
  /** What a legend entry picks: 'line:<name>', 'high', 'peak', 'watch', 'volc', 'jr', 'other' (null = everything). */
  setLayerFocus(key: string | null): void { this.layerFocus = key; this.invalidate(); }
  /** The layer item shown in the card (ringed on the map). */
  setLayerSelected(key: string | null): void { this.layerSel = key; this.invalidate(); }
  /** Where a layer item is, in map units (for fitting the view). */
  layerItemBounds(item: LayerItem): Bounds | null {
    if (item.kind === 'line') {
      const st = this.rail?.stations.filter((s) => s.lines.includes(item.line)) ?? [];
      if (!st.length) return null;
      const xs = st.map((s) => s.x), ys = st.map((s) => s.y);
      return [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]];
    }
    const q = item.kind === 'station' ? item.station : item.peak;
    const o = 'ok' in q && q.ok ? this.xfOf('47') : NO_XF;
    const [px, py] = this.fwd(o, [q.x, q.y]);
    const d = 8;
    return [[px - d, py - d], [px + d, py + d]];
  }

  /** Screen-space extras on the 2D canvas: the inset's frame, recap arrows. */
  private drawOverlay2D(): void {
    const ctx = this.ctx;
    const p = this.pal;
    const { k, x, y } = this.t;
    const dpr = this.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const sx = (vx: number) => vx * k + x, sy = (vy: number) => vy * k + y;
    // inset frame
    const clip = this.insetClip();
    const f = this.insetF();
    if (clip && f > 0.02) {
      const [x0, y0, x1, y1] = clip;
      ctx.beginPath();
      ctx.roundRect(x0, y0, x1 - x0, y1 - y0, 10);
      ctx.fillStyle = css(p.sub, 0.05 * f);
      ctx.fill();
      ctx.strokeStyle = css(p.sub, 0.4 * f);
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
      ctx.stroke();
    }
    // the lens frame, and a ring on the place itself with a faint line to the lens
    const lens = this.lensView();
    if (lens) {
      const [x0, y0, x1, y1] = lens.rect;
      if (lens.at) {
        const [ax, ay] = lens.at;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(x0 + 6, y0 + 6);
        ctx.strokeStyle = css(p.main, 0.35);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(ax, ay, 9, 0, Math.PI * 2);
        ctx.strokeStyle = css(p.main, 0.9);
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.roundRect(x0, y0, x1 - x0, y1 - y0, 12);
      ctx.strokeStyle = css(p.main, 0.8);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      // magnifier mark in the corner
      ctx.beginPath();
      ctx.arc(x0 + 16, y0 + 15, 5, 0, Math.PI * 2);
      ctx.moveTo(x0 + 19.6, y0 + 18.6);
      ctx.lineTo(x0 + 24, y0 + 23);
      ctx.strokeStyle = css(p.main, 0.9);
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }
    // recap arrows: from where you clicked to where the place really is
    if (this.arrows.length) {
      const YOU = p.strike; // the colour your clicks are tinted with, so it reads on red land
      ctx.lineCap = 'round';
      for (const a of this.arrows) {
        const from = this.centerOf(a.from), to = this.centerOf(a.to);
        if (!from || !to) continue;
        const x0 = sx(from[0]), y0 = sy(from[1]), x1 = sx(to[0]), y1 = sy(to[1]);
        const len = Math.hypot(x1 - x0, y1 - y0);
        if (len < 6) continue;
        // a gentle arc so arrows that cross don't hide each other
        const mx = (x0 + x1) / 2 - ((y1 - y0) / len) * len * 0.18, my = (y0 + y1) / 2 + ((x1 - x0) / len) * len * 0.18;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(mx, my, x1, y1);
        ctx.strokeStyle = css(p.bg, 0.7);
        ctx.lineWidth = 5;
        ctx.stroke();
        ctx.strokeStyle = css(YOU, 0.95);
        ctx.lineWidth = 2;
        ctx.stroke();
        const ang = Math.atan2(y1 - my, x1 - mx);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x1 - 9 * Math.cos(ang - 0.45), y1 - 9 * Math.sin(ang - 0.45));
        ctx.lineTo(x1 - 9 * Math.cos(ang + 0.45), y1 - 9 * Math.sin(ang + 0.45));
        ctx.closePath();
        ctx.fillStyle = css(YOU, 0.95);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x0, y0, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  /** Landmark pins in screen space on the 2D canvas. Returns true while animating. */
  private drawPins(now: number): boolean {
    let busy = false;
    const ctx = this.ctx;
    const p = this.pal;
    const { k, x, y } = this.t;
    const dpr = this.dpr;
    if (this.pins.size) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const s = Math.min(1, 0.5 + 0.1 * (k / this.k0));
      const small = k / this.k0 < 3; // zoomed out: plain dots, so a country of pins doesn't read as clutter
      for (const [id, pin] of this.pins) {
        const sx = pin.px * k + x, sy = pin.py * k + y;
        if (sx < -20 || sy < -20 || sx > this.cw + 20 || sy > this.ch + 20) continue;
        const v = this.vis.get(id);
        const colored = !!v?.state || id === this.selected || !!v?.flash;
        const { c, busy: b } = this.displayed(id, now, p.sub);
        busy ||= b;
        const hov = id === this.hovered && !colored;
        let scale = s;
        if (v?.pop) scale *= 1 + 0.8 * (1 - Math.min(1, (now - v.pop) / 450));
        if (small && !colored && !hov && !v?.pop) {
          ctx.beginPath();
          ctx.arc(sx, sy, 2.6, 0, Math.PI * 2);
          ctx.fillStyle = css(p.sub);
          ctx.fill();
          ctx.lineWidth = 1.2;
          ctx.strokeStyle = css(p.bg, 0.8);
          ctx.stroke();
          continue;
        }
        ctx.beginPath();
        ctx.arc(sx, sy, 7 * scale, 0, Math.PI * 2);
        ctx.fillStyle = css(colored ? c : p.bg);
        ctx.fill();
        ctx.lineWidth = 2.2 * Math.max(0.7, scale);
        ctx.strokeStyle = css(hov ? p.main : colored ? c : p.sub);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(sx, sy, 3.2 * scale, 0, Math.PI * 2);
        ctx.fillStyle = css(colored ? p.bg : hov ? p.main : p.sub);
        ctx.fill();
      }
    }
    return busy;
  }

  // ------------------------------------------------ hit testing
  private regionAt(sx: number, sy: number): string | null {
    const [vx, vy] = this.t.invert([sx, sy]);
    const gs = geo();
    for (const def of this.regionList) {
      if (this.outsideInset(def.pref, sx, sy)) continue;
      const [x, y] = this.inv(this.xfOf(def.pref), vx, vy);
      const b = gs.bounds(def);
      if (x < b[0][0] || x > b[1][0] || y < b[0][1] || y > b[1][1]) continue;
      const lvl = this.groups.get(def.pref)?.level ?? 'base';
      const path = this.glr ? gs.hitPath(def, lvl) : gs.path2d(def, lvl) ?? gs.path2d(def, 'base');
      if (path && this.hit.isPointInPath(path, x, y)) return def.id;
    }
    // the sea around an island prefecture counts as that prefecture
    const z = this.zonePrefs.length ? this.zoneAt(vx, vy)?.id ?? null : null;
    return z && !this.outsideInset(z, sx, sy) ? z : null;
  }

  private pinAt(sx: number, sy: number): string | null {
    if (!this.pins.size) return null;
    const { k, x, y } = this.t;
    const r = 12 * Math.min(1, 0.5 + 0.1 * (k / this.k0));
    let best: string | null = null;
    let bd = r * r;
    for (const [id, p] of this.pins) {
      const dx = p.px * k + x - sx, dy = p.py * k + y - sy;
      const d = dx * dx + dy * dy;
      if (d <= bd) { bd = d; best = id; }
    }
    return best;
  }

  // ------------------------------------------------ zoom / view
  /** `user`: a wheel / drag / pinch step (camera moves started in code settle the inset where they're headed). */
  private onZoom(t: ZoomTransform, user = false): void {
    this.t = t;
    if (user) this.settleInset(t.k);
    for (const l of this.labels) this.placeLabel(l);
    this.placeBadges();
    if (this.badgeSrc && this.moving && performance.now() - this.badgesAt > 120) this.renderBadges();
    // names are drawn with the map every frame; which ones are shown is refreshed several times a second
    if (this.showNames && this.moving && performance.now() - this.namesAt > 90) this.renderNames();
    this.invalidate();
  }

  private viewOf(t: ZoomTransform): View {
    const w = Math.max(this.cw, this.ch);
    return [(this.cw / 2 - t.x) / t.k, (this.ch / 2 - t.y) / t.k, w / t.k];
  }

  /** Animate to `t`. Longer moves get a duration that fits the distance (see cameraPath); short UI nudges keep theirs. */
  private apply(t: ZoomTransform, duration: number): void {
    this.settleInset(t.k);
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (duration > 0 && config.smoothZoom && !reduce) {
      const ms = duration >= 300 ? cameraPath(this.viewOf(this.t), this.viewOf(t)).ms : duration;
      this.sel.transition().duration(ms).ease(easeInOutSine).call(this.zoom.transform, t);
    } else this.sel.call(this.zoom.transform, t);
  }

  /** The transform that fits `b` into the unobstructed view (and its zoom). */
  private fitTransform(b: Bounds, pad = 40, maxRel = 120): ZoomTransform {
    const { top, right, bottom, left } = this.insets;
    const w = Math.max(100, this.cw - left - right);
    const h = Math.max(100, this.ch - top - bottom);
    const bw = Math.max(b[1][0] - b[0][0], 0.01);
    const bh = Math.max(b[1][1] - b[0][1], 0.01);
    const k = Math.min(Math.min((w - pad * 2) / bw, (h - pad * 2) / bh), this.k0 * maxRel);
    const cx = (b[0][0] + b[1][0]) / 2;
    const cy = (b[0][1] + b[1][1]) / 2;
    return zoomIdentity.translate(left + w / 2 - k * cx, top + h / 2 - k * cy).scale(k);
  }

  fitBounds(b: Bounds, duration = 650, pad = 40, maxRel = 120): number {
    const t = this.fitTransform(b, pad, maxRel);
    this.apply(t, duration);
    return t.k;
  }

  /** The whole scene (the inset counted where it sits when zoomed in to the fitted view). */
  private allBounds(): Bounds {
    let b: Bounds | null = null;
    const ext = (a: Bounds | null, c: Bounds): Bounds => (a ? [[Math.min(a[0][0], c[0][0]), Math.min(a[0][1], c[0][1])], [Math.max(a[1][0], c[1][0]), Math.max(a[1][1], c[1][1])]] : c);
    const gs = geo();
    for (const g of this.groups.values()) {
      if (!(g.regions.length || !this.regionDefs.size)) continue;
      if (g.pref === this.insetPref) { b = ext(b, this.shifted(this.insetSrc ?? g.bounds, this.insetXF)); continue; }
      // the municipalities' boxes, 小笠原 left out (it would leave a band of empty sea under the map)
      let gb: Bounds | null = null;
      for (const it of g.regions.length ? g.regions : g.context) for (const id of it.def.parts) {
        if (id === '13421') continue;
        const pb = gs.partBounds(id);
        if (pb) gb = ext(gb, pb);
      }
      b = ext(b, gb ?? g.bounds);
    }
    if (this.pins.size && !this.regionDefs.size) for (const p of this.pins.values()) b = ext(b, [[p.px, p.py], [p.px, p.py]]);
    const { H } = gs;
    if (!b) b = [[0, 0], [W, H]];
    return [[Math.max(b[0][0], 0), Math.max(b[0][1], 0)], [Math.min(b[1][0], W), Math.min(b[1][1], H)]];
  }

  fitAll(duration = 650, pad = 30): void {
    const b = this.allBounds();
    if (this.insetPref) {
      // the inset's box is already in its "in" place; make that the view the inset is tuned to
      this.homeK = this.fitTransform(b, pad).k;
    }
    this.fitBounds(b, duration, pad);
  }

  /** Zoom of the fitted whole-scene view. */
  get homeZoom(): number { return this.homeK || this.fitTransform(this.allBounds(), 30).k; }

  /** Magnify this place in a corner lens whenever it is too small to see (or off screen); null = no lens. */
  setLoupe(id: string | null): void {
    if (id === this.loupe) return;
    this.loupe = id && this.regionDefs.has(id) ? id : null;
    this.scheduleLOD();
    this.invalidate();
  }

  /** Main-body span (map units) of a region: far-flung islands (小笠原 of 東京都) don't count. */
  private spanOf(def: RegionDef): number {
    const b = geo().bounds(def);
    const main = Math.sqrt(geo().mainArea(def)) * 1.6;
    return Math.max(Math.min(Math.max(b[1][0] - b[0][0], b[1][1] - b[0][1]), main * 2.2), 2);
  }

  /** Where the lens sits (CSS px) and the view inside it, when it's needed this frame. */
  private lensView(): { rect: [number, number, number, number]; t: { k: number; x: number; y: number }; at: [number, number] | null } | null {
    if (!this.loupe || !this.glr) return null;
    const def = this.regionDefs.get(this.loupe);
    if (!def) return null;
    const span = this.spanOf(def);
    const c = this.centerOf(this.loupe);
    const sc = c ? this.t.apply(c) : null;
    const onScreen = !!sc && sc[0] > 0 && sc[1] > 0 && sc[0] < this.cw && sc[1] < this.ch;
    if (onScreen && span * this.xfOf(def.pref)[2] * this.t.k >= 22) return null; // big enough to see as it is
    const size = Math.round(Math.max(150, Math.min(240, Math.min(this.cw, this.ch) * 0.28)));
    const x1 = this.cw - 76, y1 = this.ch - 28 - this.insets.bottom;
    const rect: [number, number, number, number] = [x1 - size, y1 - size, x1, y1];
    const k = Math.min((size * 0.5) / span, this.k0 * 120);
    const g = geo().center(def);
    return { rect, t: { k, x: x1 - size / 2 - g[0] * k, y: y1 - size / 2 - g[1] * k }, at: onScreen ? [sc![0], sc![1]] : null };
  }

  /** Centre a place in the unobstructed view. The zoom stays as it is unless the place would be too small to read
   *  or too big to see whole, so moving from question to question is mostly a calm pan. */
  centerOn(id: string, duration = 650): void {
    const def = this.regionDefs.get(id);
    const pin = this.pins.get(id);
    if (!def && !pin) return;
    const { top, right, bottom, left } = this.insets;
    const w = Math.max(100, this.cw - left - right), h = Math.max(100, this.ch - top - bottom);
    let k = this.t.k;
    if (def) {
      const span = this.spanOf(def) * (def.pref === this.insetPref ? this.insetXF[2] : 1);
      const lo = Math.min(w, h) * 0.12, hi = Math.min(w, h) * 0.5;
      if (span * k < lo) k = lo / span;
      else if (span * k > hi) k = hi / span;
      k = Math.max(this.homeZoom * 0.95, Math.min(k, this.k0 * 120));
    } else k = Math.max(k, this.homeZoom * 2);
    const [cx, cy] = this.fwd(def ? this.xfOf(def.pref, k) : NO_XF, def ? geo().center(def) : [pin!.px, pin!.py]);
    this.apply(zoomIdentity.translate(left + w / 2 - k * cx, top + h / 2 - k * cy).scale(k), duration);
  }

  /** Glide so that a place is centred and fills about `fill` of the view, zooming by at most `maxStep`× from
   *  where the map is now (gentler on the eyes). */
  focusOn(id: string, opts: { fill?: number; maxStep?: number; duration?: number } = {}): void {
    const def = this.regionDefs.get(id);
    const pin = this.pins.get(id);
    if (!def && !pin) return;
    const fill = opts.fill ?? 0.35, maxStep = opts.maxStep ?? 4;
    let span = 12;
    if (def) {
      // a region with far-flung islands (東京都) is framed on its main body
      const b = geo().bounds(def);
      const main = Math.sqrt(geo().mainArea(def)) * 1.6;
      span = Math.max(Math.min(Math.max(b[1][0] - b[0][0], b[1][1] - b[0][1]), main * 2.2), 4);
      if (def.pref === this.insetPref) span = Math.min(span, main * 2.2) * this.insetXF[2];
    }
    const { top, right, bottom, left } = this.insets;
    const w = Math.max(100, this.cw - left - right), h = Math.max(100, this.ch - top - bottom);
    let k = (Math.min(w, h) * fill) / span;
    k = Math.max(this.t.k / maxStep, Math.min(this.t.k * maxStep, k, this.k0 * 120));
    // keep the inset where it is while focusing on it (it only slides home below the fitted zoom)
    if (def && def.pref === this.insetPref) k = Math.max(k, this.homeZoom * 0.92);
    const raw = def ? geo().center(def) : [pin!.px, pin!.py];
    const [cx, cy] = this.fwd(def ? this.xfOf(def.pref, k) : NO_XF, raw);
    const t = zoomIdentity.translate(left + w / 2 - k * cx, top + h / 2 - k * cy).scale(k);
    this.apply(t, opts.duration ?? 650);
  }

  /** Current view, to come back to later (see restoreView). */
  saveView(): ZoomTransform { return this.t; }
  restoreView(t: ZoomTransform, duration = 650): void { this.apply(t, duration); }

  fitRegions(ids: string[], duration = 650, pad = 50, maxRel = 120): void {
    const gs = geo();
    let b: Bounds | null = null;
    for (const id of ids) {
      const def = this.regionDefs.get(id);
      let rb: Bounds | null = def ? this.shifted(def.pref === this.insetPref && this.insetSrc ? this.insetSrc : gs.bounds(def), this.xfOf(def.pref, this.homeZoom)) : null;
      const p = this.pins.get(id);
      if (p) rb = [[p.px - 2, p.py - 2], [p.px + 2, p.py + 2]];
      if (!rb) continue;
      b = b ? [[Math.min(b[0][0], rb[0][0]), Math.min(b[0][1], rb[0][1])], [Math.max(b[1][0], rb[1][0]), Math.max(b[1][1], rb[1][1])]] : rb;
    }
    if (b) this.fitBounds(b, duration, pad, maxRel);
  }

  /** Fit to the main cluster of the given regions, ignoring far-flung islands (e.g. 小笠原 for 東京都). */
  fitCore(ids: string[], duration = 0): void {
    const cs = ids.map((id) => [id, this.centerOf(id)] as const).filter((c): c is readonly [string, [number, number]] => !!c[1]);
    if (!cs.length) return this.fitAll(duration);
    const med = (a: number[]) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
    const mx = med(cs.map((c) => c[1][0]));
    const my = med(cs.map((c) => c[1][1]));
    const ds = cs.map(([id, c]) => [id, Math.hypot(c[0] - mx, c[1] - my)] as const).sort((a, b) => a[1] - b[1]);
    const p80 = ds[Math.min(ds.length - 1, Math.floor(ds.length * 0.8))][1];
    const lim = Math.max(75, p80 * 3);
    this.fitRegions(ds.filter((d) => d[1] <= lim).map((d) => d[0]), duration, 40);
  }

  zoomBy(f: number): void {
    const [lo, hi] = this.zoom.scaleExtent();
    this.settleInset(Math.max(lo, Math.min(hi, this.t.k * f)));
    if (config.smoothZoom) this.sel.transition().duration(220).call(this.zoom.scaleBy, f);
    else this.sel.call(this.zoom.scaleBy, f);
  }

  inView(id: string): boolean {
    const c = this.centerOf(id);
    if (!c) return false;
    const [x, y] = this.t.apply(c);
    return x > 0 && y > 0 && x < this.cw && y < this.ch;
  }

  /** On-screen size (px, larger side) of a region whose centre is inside the unobstructed view; 0 when it is not. */
  shownSize(id: string): number {
    const c = this.centerOf(id);
    if (!c) return 0;
    const [x, y] = this.t.apply(c);
    const { top, right, bottom, left } = this.insets;
    if (x < left || y < top || x > this.cw - right || y > this.ch - bottom) return 0;
    const def = this.regionDefs.get(id);
    if (!def) return 40; // pin
    const b = geo().bounds(def);
    return Math.max(b[1][0] - b[0][0], b[1][1] - b[0][1]) * this.t.k;
  }

  /** Where a place's label sits on the map right now (the inset's shift included). */
  centerOf(id: string): [number, number] | null {
    const def = this.regionDefs.get(id);
    if (def) {
      return this.fwd(this.xfOf(def.pref), geo().center(def));
    }
    const p = this.pins.get(id);
    return p ? [p.px, p.py] : null;
  }

  /** Label anchor before any inset shift, plus the prefecture whose shift applies. */
  private anchorOf(id: string): { at: [number, number]; pref?: string } | null {
    const def = this.regionDefs.get(id);
    if (def) return { at: geo().center(def), pref: def.pref };
    const p = this.pins.get(id);
    return p ? { at: [p.px, p.py] } : null;
  }

  // ------------------------------------------------ level of detail
  private scheduleLOD(): void {
    clearTimeout(this.lodTimer);
    this.lodTimer = window.setTimeout(() => this.updateLOD(), 80);
    if (this.badgeSrc) {
      clearTimeout(this.badgeTimer);
      this.badgeTimer = window.setTimeout(() => this.renderBadges(), 40);
    }
    if (this.showNames) {
      clearTimeout(this.namesTimer);
      this.namesTimer = window.setTimeout(() => this.renderNames(), 30);
    }
  }

  /** Level each group should have at the current zoom: overview → base → detail for the prefectures in view. */
  private lodTargets(): (g: Group) => Level {
    const rel = this.t.k / this.k0;
    const lp0 = this.loupe ? this.regionDefs.get(this.loupe)?.pref : undefined;
    if (rel < COARSE_REL) return (g) => (g.pref === lp0 ? 'base' : 'coarse');
    const [x0, y0] = this.t.invert([0, 0]);
    const [x1, y1] = this.t.invert([this.cw, this.ch]);
    // prefectures well outside the view stay on the cheap overview geometry until panned to
    const mx = (x1 - x0) * 0.5, my = (y1 - y0) * 0.5;
    const near = (b: Bounds) => !(b[1][0] < x0 - mx || b[0][0] > x1 + mx || b[1][1] < y0 - my || b[0][1] > y1 + my);
    const detail = new Set<string>();
    if (rel >= DETAIL_REL) {
      const cand: [string, number][] = [];
      for (const [pref, g] of this.groups) {
        const b = this.shifted(g.bounds, this.xfOf(pref));
        if (b[1][0] < x0 || b[0][0] > x1 || b[1][1] < y0 || b[0][1] > y1) continue;
        const ix = Math.min(b[1][0], x1) - Math.max(b[0][0], x0);
        const iy = Math.min(b[1][1], y1) - Math.max(b[0][1], y0);
        cand.push([pref, ix * iy]);
      }
      cand.sort((a, b) => b[1] - a[1]).slice(0, MAX_DETAIL_PREFS).forEach(([p]) => detail.add(p));
    }
    const lp = this.loupe ? this.regionDefs.get(this.loupe)?.pref : undefined;
    return (g) => (detail.has(g.pref) ? 'detail' : g.pref === lp || near(this.shifted(g.bounds, this.xfOf(g.pref))) ? 'base' : 'coarse');
  }

  private updateLOD(): void {
    const target = this.lodTargets();
    for (const g of this.groups.values()) this.ensureLevel(g, target(g));
  }

  // ------------------------------------------------ states
  private v(id: string): Vis {
    let v = this.vis.get(id);
    if (!v) { v = { state: null, anim: null, pop: 0, flash: null, timer: 0 }; this.vis.set(id, v); }
    return v;
  }

  setState(id: string, state: VisualState | null, dur = 160): void {
    if (!this.regionDefs.has(id) && !this.pins.has(id)) return;
    const v = this.v(id);
    clearTimeout(v.timer);
    const from = this.displayed(id, performance.now(), this.pins.has(id) ? this.pal.sub : this.pal.land).c;
    v.state = state;
    v.anim = dur > 0 ? { from, start: performance.now(), dur } : null;
    this.invalidate();
  }

  hasState(id: string, state: VisualState): boolean {
    return this.vis.get(id)?.state === state;
  }

  /** Fill with a state; optionally fade back to neutral after `fadeAfter` ms (hard mode). */
  mark(id: string, state: 'correct' | 'wrong', fadeAfter = 0): void {
    this.setState(id, state, 120);
    const v = this.v(id);
    v.pop = performance.now();
    if (fadeAfter > 0) v.timer = window.setTimeout(() => this.setState(id, null, 1200), fadeAfter);
    this.invalidate();
  }

  /** Brief colour flash (strike = yellow). */
  flash(id: string, kind: 'strike' | 'wrong' = 'strike', ms = 1000): void {
    if (!this.regionDefs.has(id) && !this.pins.has(id)) return;
    const v = this.v(id);
    v.flash = { color: kind === 'strike' ? this.pal.strike : this.pal.wrong, start: performance.now(), dur: ms };
    this.invalidate();
  }

  setSelected(id: string | null): void {
    this.selected = id;
    this.invalidate();
  }

  clearStates(): void {
    for (const v of this.vis.values()) clearTimeout(v.timer);
    this.vis.clear();
    this.invalidate();
  }

  // ------------------------------------------------ labels
  private placeLabel(l: Label): void {
    const [ax, ay] = this.fwd(this.xfOf(l.pref), l.at);
    const x = ax * this.t.k + this.t.x;
    // pin labels float a fixed number of pixels above the pin
    const y = ay * this.t.k + this.t.y - (l.pref === undefined && l.id && this.pins.has(l.id) ? 16 : 0);
    l.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -50%)`;
  }

  /** Pop a label over a place. `ms` = how long it stays (Infinity = until cleared). Labels never take the mouse. */
  showLabel(id: string, html: string, kind: 'info' | 'wrong' | 'correct' | 'answer' | 'strike' | 'recap' = 'info', ms = config.labelTime): void {
    const a = this.anchorOf(id);
    if (!a) return;
    // one label per place: a new one replaces the old
    for (const o of this.labels) if (o.id === id && !o.gone) this.hideLabel(o);
    const el = document.createElement('div');
    el.className = `map-label ${kind}`;
    el.dataset.id = id;
    el.innerHTML = html;
    this.overlay.append(el);
    const l: Label = { el, at: a.at, pref: a.pref, id, ms };
    this.labels.add(l);
    this.placeLabel(l);
    requestAnimationFrame(() => el.classList.add('show'));
    if (isFinite(ms)) l.timer = window.setTimeout(() => this.hideLabel(l), ms);
  }

  hideLabelFor(id: string): void {
    for (const l of this.labels) if (l.id === id) this.hideLabel(l);
  }

  clearLabels(): void {
    for (const l of this.labels) { clearTimeout(l.timer); l.el.remove(); }
    this.labels.clear();
    this.names.clear();
    this.invalidate();
  }

  setShowNames(on: boolean): void {
    this.showNames = on;
    this.renderNames();
  }

  /** Place names (自由探索), like a road map: the biggest places get their name first, a name that would crowd
   *  one already placed waits until you zoom in, and names fade in and out instead of popping. */
  renderNames(): void {
    const now = performance.now();
    this.namesAt = now;
    if (!this.showNames) {
      for (const n of this.names.values()) n.gone ||= now;
      this.invalidate();
      return;
    }
    const gs = geo();
    const k = this.t.k;
    const out: { id: string; at: [number, number]; pref?: string; size: number; pin?: boolean }[] = [];
    const m = 60; // names just off screen are placed too, so they are already there when panned in
    for (const [id, def] of this.regionDefs) {
      const o = this.xfOf(def.pref);
      const side = Math.sqrt(gs.mainArea(def)) * k * o[2];
      if (side < 30) continue;
      const c = gs.center(def);
      const [cx, cy] = this.fwd(o, c);
      const x = cx * k + this.t.x, y = cy * k + this.t.y;
      if (this.outsideInset(def.pref, x, y)) continue;
      if (x < -m || y < -m || x > this.cw + m || y > this.ch + m) continue;
      out.push({ id, at: c, pref: def.pref, size: side });
    }
    // zoomed out on the municipality layer the towns are too small to name: the prefectures carry the map until then
    const first: string | undefined = this.regionDefs.keys().next().value;
    if (first && first.length > 2 && k / this.k0 < 3) {
      const prefs = new Set<string>();
      for (const def of this.regionDefs.values()) prefs.add(def.pref);
      for (const code of prefs) {
        const def = prefDef(code);
        const o = this.xfOf(code);
        const side = Math.sqrt(gs.mainArea(def)) * k * o[2];
        if (side < 22) continue;
        const c = gs.center(def);
        const [cx, cy] = this.fwd(o, c);
        const x = cx * k + this.t.x, y = cy * k + this.t.y;
        if (this.outsideInset(code, x, y) || x < -m || y < -m || x > this.cw + m || y > this.ch + m) continue;
        out.push({ id: code, at: c, pref: code, size: side + 1e4 }); // before any town
      }
    }
    if (k / this.k0 >= 4) {
      for (const [id, p] of this.pins) {
        const [x, y] = this.t.apply([p.px, p.py]);
        if (x < -m || y < -m || x > this.cw + m || y > this.ch + m) continue;
        out.push({ id, at: [p.px, p.py], size: 1, pin: true });
      }
    }
    out.sort((a, b) => b.size - a.size);
    const keep = new Set<string>();
    const placed: number[] = [];
    const gap = 5; // px of air between two names
    for (const o of out) {
      if (keep.size >= 320) break;
      const s = this.look(o.id, !!o.pin);
      const w = s.w - NAME_HALO * 2, h = s.h - NAME_HALO * 2;
      // a place carries its name only once it is roughly as wide as the name
      if (!o.pin && o.size < w * 0.6) continue;
      const [ax, ay] = this.fwd(this.xfOf(o.pref), o.at);
      const x = ax * k + this.t.x, y = ay * k + this.t.y - (o.pin ? 18 : 0);
      const x0 = x - w / 2 - gap, x1 = x + w / 2 + gap, y0 = y - h / 2 - gap / 2, y1 = y + h / 2 + gap / 2;
      let hit = false;
      for (let i = 0; i < placed.length && !hit; i += 4) hit = x0 < placed[i + 2] && x1 > placed[i] && y0 < placed[i + 3] && y1 > placed[i + 1];
      if (hit) continue;
      placed.push(x0, y0, x1, y1);
      keep.add(o.id);
      const n = this.names.get(o.id);
      if (!n) this.names.set(o.id, { at: o.at, pref: o.pref, pin: !!o.pin, born: now, gone: 0 });
      else if (n.gone) {
        // coming back while fading out: fade in again from where it is
        const a = Math.max(0, 1 - (now - n.gone) / NAME_OUT);
        n.gone = 0;
        n.born = now - a * NAME_IN;
      }
    }
    for (const [id, n] of this.names) if (!keep.has(id) && !n.gone) n.gone = now;
    this.invalidate();
  }

  /** Redraw every name (after the furigana toggle, say). */
  refreshNames(): void {
    this.clearNameImages();
    this.renderNames();
  }
  private clearNameImages(): void {
    this.sprites.clear();
    this.looks.clear();
    this.lastSprite.clear();
  }

  /** Names on the 2D canvas: each a pre-rendered image put down on whole device pixels (crisp at any zoom).
   *  `pins` = the landmark names, drawn above the pins; place names go under them. */
  private drawNames(now: number, pins: boolean): boolean {
    if (!this.names.size) return false;
    const ctx = this.ctx, dpr = this.dpr;
    const { k, x, y } = this.t;
    let busy = false;
    let budget = pins ? this.spriteBudget : SPRITES_PER_FRAME;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (const [id, n] of this.names) {
      if (n.pin !== pins) continue;
      let a = n.gone ? 1 - (now - n.gone) / NAME_OUT : (now - n.born) / NAME_IN;
      if (n.gone && a <= 0) { this.names.delete(id); continue; }
      if (a < 1) busy = true;
      const lk = this.look(id, n.pin);
      const [ax, ay] = this.fwd(this.xfOf(n.pref), n.at);
      const sx = ax * k + x, sy = ay * k + y - (n.pin ? 18 : 0);
      if (sx + lk.w < 0 || sy + lk.h < 0 || sx - lk.w > this.cw || sy - lk.h > this.ch) continue;
      if (n.pref && this.outsideInset(n.pref, sx, sy)) continue;
      let s = this.sprite(id, n.pin, false);
      if (!s && budget > 0) { budget--; s = this.sprite(id, n.pin, true); }
      else if (!s) {
        // only a few new images per frame, so zooming into a new area never stalls on a burst of new names: until
        // its turn a name keeps its old image (its fill just changed), or waits to fade in
        busy = true;
        s = this.lastSprite.get(id);
        if (!s) { if (!n.gone) n.born = now; continue; }
      }
      a = a <= 0 ? 0 : a >= 1 ? 1 : a * a * (3 - 2 * a);
      ctx.globalAlpha = a;
      ctx.drawImage(s.img, Math.round(sx * dpr - s.img.width / 2), Math.round(sy * dpr - s.img.height / 2));
    }
    ctx.globalAlpha = 1;
    if (!pins) this.spriteBudget = budget;
    return busy;
  }

  /** A name's colour in the old look: the text eased toward its fill, or the page's colour where that shows better. */
  private oldInk(fill: RGB, pin: boolean, pref: boolean): RGB {
    const p = this.pal, ink = pin ? mix(p.main, p.land, 0.9) : mix(p.text, fill, pref ? 0.74 : 0.88);
    if (contrast(ink, fill) >= 3) return ink;
    if (pin) return mix(p.main, p.text, 0.5);
    const alt = mix(p.bg, fill, 0.85);
    return contrast(alt, fill) > contrast(ink, fill) ? alt : ink;
  }
  /** The look of the names depends on the theme, font and pixel density: when any of them changes, re-render. */
  private checkSprites(): void {
    const fam = getComputedStyle(document.documentElement).getPropertyValue('--font-jp').trim() || 'sans-serif';
    const key = [this.pal.text, this.pal.land, this.pal.main, this.pal.bg, this.pal.old].join() + this.dpr + fam;
    if (key === this.spriteKey) return;
    this.spriteKey = key;
    this.nameFam = fam;
    this.clearNameImages();
    if (this.names.size) this.renderNames();
  }

  /** How a name is set: furigana (small, quieter) over the name, medium weight. Prefectures are the biggest (and
   *  spaced out), then cities, then towns and villages. */
  private look(id: string, pin: boolean): NameLook {
    let l = this.looks.get(id);
    if (l) return l;
    const fam = this.nameFam;
    const name = this.nameFor?.(id) ?? id;
    const kana = this.nameKana?.(id) ?? '';
    const pref = !pin && id.length === 2;
    const size = pin ? 11.5 : pref ? 14 : name.endsWith('市') ? 12.5 : 12;
    const ks = Math.round(size * 0.7 * 2) / 2;
    const nameFont = `500 ${size}px ${fam}`, kanaFont = `500 ${ks}px ${fam}`;
    const spacing = pref ? '0.12em' : '0px';
    this.needFont(nameFont, name);
    if (kana) this.needFont(kanaFont, kana);
    const mc = this.hit;
    mc.font = nameFont;
    mc.letterSpacing = spacing;
    const nw = mc.measureText(name).width;
    mc.letterSpacing = '0px';
    mc.font = kanaFont;
    const kw = kana ? mc.measureText(kana).width : 0;
    const lh = size * 1.2, kh = kana ? ks * 1.2 : 0;
    l = { name, kana, nameFont, kanaFont, spacing, pref, lh, kh, w: Math.ceil(Math.max(nw, kw) + NAME_HALO * 2 + 2), h: Math.ceil(lh + kh + NAME_HALO * 2) };
    this.looks.set(id, l);
    return l;
  }

  /** A name as an image, softly glowing in the colour of the place under it (so it reads over borders and fills
   *  without a hard outline), the text eased a little toward the land: easy on the eyes. Landmarks in the theme colour.
   *  With `make` false, only an image already drawn. */
  private sprite(id: string, pin: boolean, make: true): NameSprite;
  private sprite(id: string, pin: boolean, make: boolean): NameSprite | undefined;
  private sprite(id: string, pin: boolean, make: boolean): NameSprite | undefined {
    const p = this.pal;
    let under: string | null = id;
    if (pin && p.old) under = null;
    else if (pin) {
      under = this.pinHost.get(id) ?? null;
      const at = this.pins.get(id);
      if (at && !this.pinHost.has(id)) { const [x, y] = this.t.apply([at.px, at.py]); this.pinHost.set(id, (under = this.regionAt(x, y))); }
    }
    const fill = !under || !this.regionDefs.has(under) ? this.restLand() : this.baseOf(under, p.land);
    const key = id + css(fill);
    let s = this.sprites.get(key);
    if (s || !make) return s;
    if (this.sprites.size > 1500) { this.sprites.clear(); this.lastSprite.clear(); }
    const { name, kana, nameFont, kanaFont, spacing, pref, lh, kh, w, h } = this.look(id, pin);
    const dpr = this.dpr;
    const img = document.createElement('canvas');
    img.width = Math.ceil(w * dpr);
    img.height = Math.ceil(h * dpr);
    const c = img.getContext('2d')!;
    c.scale(dpr, dpr);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.lineJoin = 'round';
    const ky = NAME_HALO + kh / 2 + 0.5, ny = NAME_HALO + kh + lh / 2;
    // the glow first — a wide faint stroke under a narrow one, so it feathers out (a blur costs ten times more) —
    // then the letters on top
    for (const [lw, al] of [[6, 0.3], [3, 0.6]]) {
      c.lineWidth = lw;
      c.strokeStyle = css(fill, al);
      if (kana) { c.font = kanaFont; c.letterSpacing = '0px'; c.strokeText(kana, w / 2, ky); }
      c.font = nameFont;
      c.letterSpacing = spacing;
      c.strokeText(name, w / 2, ny);
    }
    // the theme's text, or on a fill it can't be read on the page's colour (else a deeper / lighter one), then eased
    // toward the fill as far as it still reads; a landmark in the theme colour the same way
    const on = hexOf(fill);
    const full = hex(pin ? inkFor(hexOf(p.main), [on], 5.5) : inkOn(on, [hexOf(p.text), hexOf(p.bg)], 5));
    const ease = (c: RGB, t: number, min: number) => { for (; t < 1; t += 0.06) if (contrast(mix(c, fill, t), fill) >= min) return mix(c, fill, t); return c; };
    const ink = p.old ? this.oldInk(fill, pin, pref) : pin ? full : ease(full, pref ? 0.76 : 0.88, 4.5);
    if (kana) { c.font = kanaFont; c.letterSpacing = '0px'; c.fillStyle = css(p.old ? mix(ink, fill, 0.66) : ease(full, 0.7, 3.6)); c.fillText(kana, w / 2, ky); }
    c.font = nameFont;
    c.letterSpacing = spacing;
    c.fillStyle = css(ink);
    c.fillText(name, w / 2, ny);
    s = { img, w, h };
    this.sprites.set(key, s);
    this.lastSprite.set(id, s);
    return s;
  }

  /** Canvas text doesn't load a web font's glyphs by itself: ask for them, then re-render once they're in. */
  private needFont(font: string, text: string): void {
    if (!document.fonts || document.fonts.check(font, text)) return;
    let fresh = '';
    for (const ch of text) if (!this.fontAsked.has(font + ch)) { this.fontAsked.add(font + ch); fresh += ch; }
    if (!fresh) return;
    this.fontNeed.set(font, (this.fontNeed.get(font) ?? '') + fresh);
    if (this.fontTimer) return;
    this.fontTimer = window.setTimeout(() => {
      const jobs = [...this.fontNeed];
      this.fontNeed.clear();
      this.fontTimer = 0;
      void Promise.all(jobs.map(([f, t]) => document.fonts.load(f, t).catch(() => []))).then(() => {
        this.clearNameImages();
        if (this.names.size) this.renderNames();
      });
    }, 0);
  }

  // ------------------------------------------------ learning aids
  /** Colour regions (learning-aid views); null clears. */
  setTints(t: Map<string, string> | null): void {
    this.tints.clear();
    if (t) for (const [id, c] of t) if (this.regionDefs.has(id)) this.tints.set(id, hex(c));
    this.invalidate();
  }

  /** Emphasise these regions (search results); the rest stay as they are. */
  setHighlights(ids: Iterable<string>): void {
    this.highlights = new Set([...ids].filter((id) => this.regionDefs.has(id) || this.pins.has(id)));
    this.invalidate();
  }

  /** A picture over each of these places (id → image URL; a prefecture code also works on the municipality layer,
   *  for when the towns are still too small). The biggest places on screen get theirs first, a picture that would
   *  cover one already placed waits until you zoom in. They never take the mouse: a click lands on the place. */
  setBadges(src: Map<string, string> | null): void {
    this.badgeSrc = src && src.size ? src : null;
    for (const b of this.badges.values()) b.el.remove();
    this.badges.clear();
    this.renderBadges();
  }
  private renderBadges(): void {
    this.badgesAt = performance.now();
    if (!this.badgeSrc || !this.sized) return;
    const gs = geo();
    const k = this.t.k;
    const rel = k / this.k0;
    const m = 40;
    const cand: { id: string; src: string; at: [number, number]; pref: string; x: number; y: number; side: number }[] = [];
    for (const [id, src] of this.badgeSrc) {
      let def = this.regionDefs.get(id);
      let side0 = 0;
      if (!def) {
        // a prefecture over its towns: only while zoomed out, and before any town
        if (id.length !== 2 || rel >= 3) continue;
        def = prefDef(id);
        side0 = 1e4;
      }
      const o = this.xfOf(def.pref);
      const side = Math.sqrt(gs.mainArea(def)) * k * o[2];
      if (side < (side0 ? 7 : 16)) continue;
      const c = gs.center(def);
      const [cx, cy] = this.fwd(o, c);
      const x = cx * k + this.t.x, y = cy * k + this.t.y;
      if (x < -m || y < -m || x > this.cw + m || y > this.ch + m || this.outsideInset(def.pref, x, y)) continue;
      cand.push({ id, src, at: c, pref: def.pref, x, y, side: side + side0 });
    }
    cand.sort((a, b) => b.side - a.side);
    const placed: number[] = [];
    const keep = new Set<string>();
    for (const c of cand) {
      if (keep.size >= 160) break;
      const size = c.side >= 1e4 ? Math.max(20, Math.min(54, (c.side - 1e4) * 0.9)) : Math.max(24, Math.min(68, c.side * 0.62));
      const r = size / 2 + 3;
      let hit = false;
      for (let i = 0; i < placed.length && !hit; i += 3) {
        const dx = placed[i] - c.x, dy = placed[i + 1] - c.y, rr = placed[i + 2] + r;
        hit = dx * dx + dy * dy < rr * rr;
      }
      if (hit) continue;
      placed.push(c.x, c.y, r);
      keep.add(c.id);
      let b = this.badges.get(c.id);
      if (!b) {
        const el = document.createElement('div');
        el.className = 'map-badge';
        const img = document.createElement('img');
        img.referrerPolicy = 'no-referrer';
        img.decoding = 'async';
        img.alt = '';
        img.src = c.src;
        img.addEventListener('load', () => el.classList.add('show'), { once: true });
        img.addEventListener('error', () => el.remove(), { once: true });
        el.append(img);
        if (c.id === this.hovered) el.classList.add('hover');
        this.overlay.append(el);
        b = { el, at: c.at, pref: c.pref };
        this.badges.set(c.id, b);
      }
      b.el.style.setProperty('--s', `${size.toFixed(0)}px`);
      this.placeBadge(b);
    }
    for (const [id, b] of this.badges) if (!keep.has(id)) { b.el.remove(); this.badges.delete(id); }
  }
  private placeBadge(b: Badge): void {
    const [ax, ay] = this.fwd(this.xfOf(b.pref), b.at);
    b.el.style.transform = `translate3d(${(ax * this.t.k + this.t.x).toFixed(1)}px, ${(ay * this.t.k + this.t.y).toFixed(1)}px, 0) translate(-50%, -50%)`;
  }
  private placeBadges(): void { for (const b of this.badges.values()) this.placeBadge(b); }

  /** Arrows from where you clicked to where the place was (result recap). */
  setArrows(list: Arrow[]): void {
    this.arrows = list;
    this.invalidate();
  }

  destroy(): void {
    this.ro.disconnect();
    this.mo.disconnect();
    clearTimeout(this.lodTimer);
    clearTimeout(this.namesTimer);
    clearTimeout(this.badgeTimer);
    cancelAnimationFrame(this.frame);
    for (const v of this.vis.values()) clearTimeout(v.timer);
    this.buildQ.clear();
    this.clearLabels();
    if (this.glr) {
      for (const g of this.groups.values()) if (g.gl) this.glr.freeGroup(g.gl);
      for (const r of this.retired.values()) this.glr.freeGroup(r);
      this.retired.clear();
      if (this.seaGL) { this.glr.freeGroup(this.seaGL); this.seaGL = null; }
      this.glr.gl.getExtension('WEBGL_lose_context')?.loseContext(); // free the GPU context right away
    }
    this.sel.interrupt();
    this.root.remove();
  }
}

// ---------------------------------------------------------------- scene builders
const prefPartsCache = new Map<string, string[]>();
export function prefParts(pref: string): string[] {
  let out = prefPartsCache.get(pref);
  if (!out) {
    out = [];
    for (const id of geo().baseIdx.keys()) if (id.startsWith(pref)) out.push(id);
    prefPartsCache.set(pref, out);
  }
  return out;
}

export function prefDef(pref: string): RegionDef {
  return { id: pref, pref, parts: prefParts(pref) };
}

/** Region for any place code: prefecture, designated city (all its wards) or municipality / ward. */
export function regionDef(code: string): RegionDef {
  if (code.length === 2) return prefDef(code);
  const m = db.muniByCode.get(code);
  if (m?.type === 'designated' && m.wards?.length) return { id: code, pref: m.pref, parts: m.wards };
  return { id: code, pref: code.slice(0, 2), parts: [code] };
}

export function allPrefDefs(): RegionDef[] {
  return db.prefs.map((p) => prefDef(p.code));
}

/** Municipality region defs for a prefecture. wards: 'ward' = 政令市の区, 'city' = merged designated cities. */
export function muniDefs(pref: string, wards: 'city' | 'ward', northern: boolean): { regions: RegionDef[]; context: RegionDef[] } {
  const regions: RegionDef[] = [];
  const context: RegionDef[] = [];
  const doneCity = new Set<string>();
  for (const id of prefParts(pref)) {
    const m = db.muniByCode.get(id);
    if (!m) { context.push({ id: 'u' + id, pref, parts: [id] }); continue; }
    if (m.nt && !northern) { context.push({ id: 'n' + id, pref, parts: [id] }); continue; }
    if (m.type === 'ward' && wards === 'city') {
      if (doneCity.has(m.cityCode!)) continue;
      doneCity.add(m.cityCode!);
      const city = db.muniByCode.get(m.cityCode!)!;
      regions.push({ id: city.code, pref, parts: city.wards! });
      continue;
    }
    regions.push({ id, pref, parts: [id] });
  }
  return { regions, context };
}
