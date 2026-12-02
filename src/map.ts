// Map engine: projected TopoJSON, d3-zoom, three levels of detail, animated states, hit-testing,
// HTML labels. Land is drawn with WebGL from meshes that are triangulated in background workers,
// so neither opening a map nor zooming into detail ever blocks the main thread. Drawing is batched
// per prefecture (a frame is ~100 draw calls). Canvas 2D (Path2D) is the fallback renderer.
import { geoPath, geoIdentity, type GeoPath, type GeoProjection } from 'd3-geo';
import { select, type Selection } from 'd3-selection';
import { zoom as d3zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from 'd3-zoom';
import 'd3-transition';
import { feature, merge } from 'topojson-client';
import type { GeometryObject } from 'topojson-specification';
import type { Feature, Geometry, MultiPolygon, Polygon } from 'geojson';
import { db, indexTopo, loadDetail, type Topo } from './data';
import { config } from './config';
import { toast } from './ui';
import { GLRenderer, type GLGroup } from './glmap';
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
}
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
const css = (c: RGB, a = 1) => (a < 1 ? `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})` : `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`);
const ease = (t: number) => (t >= 1 ? 1 : 1 - Math.pow(1 - t, 3));

interface Palette {
  bg: RGB; sub: RGB; text: RGB; main: RGB; land: RGB; hover: RGB; dim: RGB;
  correct: RGB; wrong: RGB; strike: RGB; revealed: RGB;
}
function readPalette(): Palette {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => hex(cs.getPropertyValue(n) || '#888');
  const bg = v('--bg-color'), sub = v('--sub-color'), subAlt = v('--sub-alt-color'), text = v('--text-color'), main = v('--main-color'), err = v('--error-color');
  const classic = document.documentElement.dataset.colors !== 'theme';
  const land = mix(sub, subAlt, 0.58);
  return {
    bg, sub, text, main, land,
    hover: mix(sub, text, 0.7),
    dim: mix(sub, subAlt, 0.22),
    correct: classic ? hex('#47b36b') : main,
    wrong: classic ? hex('#e0474f') : err,
    strike: hex('#f2c037'),
    revealed: mix(main, land, 0.5),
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
interface Label { el: HTMLDivElement; at: [number, number] }
interface Pin extends PinDef { px: number; py: number }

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
  private nameLabels: Label[] = [];
  private pal: Palette = readPalette();
  private brightContext = false;
  private hovered: string | null = null;
  private selected: string | null = null;
  private frame = 0;
  private lodTimer = 0;
  private namesTimer = 0;
  private k0 = 1;
  private dpr = 1;
  private cw = 0;
  private ch = 0;
  private moving = false;
  private sized = false;
  private resolveReady!: () => void;
  private ro: ResizeObserver;
  private mo: MutationObserver;
  t: ZoomTransform = zoomIdentity;
  readonly ready: Promise<void>;
  insets = { top: 0, right: 0, bottom: 0, left: 0 };
  showNames = false;
  hoverNames = false;

  onRegionClick?: (id: string, ev: MouseEvent) => void;
  onPinClick?: (id: string, ev: MouseEvent) => void;
  onHover?: (id: string | null, ev: PointerEvent) => void;
  tooltipText?: (id: string) => string;
  nameFor?: (id: string) => string;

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
      .on('start', () => { this.moving = true; this.root.classList.add('moving'); })
      .on('zoom', (e) => this.onZoom(e.transform))
      .on('end', () => { this.moving = false; this.root.classList.remove('moving'); this.scheduleLOD(); });
    this.sel.call(this.zoom).on('dblclick.zoom', null);

    this.canvas.addEventListener('click', (ev) => {
      const pin = this.pinAt(ev.offsetX, ev.offsetY);
      if (pin) return this.onPinClick?.(pin, ev);
      const id = this.regionAt(ev.offsetX, ev.offsetY);
      if (id) this.onRegionClick?.(id, ev);
    });
    this.canvas.addEventListener('pointermove', (ev) => {
      if (this.moving || ev.buttons) return;
      const id = this.pinAt(ev.offsetX, ev.offsetY) ?? this.regionAt(ev.offsetX, ev.offsetY);
      this.setHover(id);
      this.onHover?.(id, ev);
      if (this.hoverNames && id) {
        this.tooltip.textContent = this.tooltipText?.(id) ?? id;
        this.tooltip.style.transform = `translate(${ev.offsetX + 14}px, ${ev.offsetY + 16}px)`;
        this.tooltip.classList.add('show');
      } else this.tooltip.classList.remove('show');
    });
    this.canvas.addEventListener('pointerleave', () => { this.setHover(null); this.tooltip.classList.remove('show'); });

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.root);
    if (import.meta.env.DEV) (window as unknown as { __map: MapView }).__map = this; // perf debugging
    // theme / colour-mode changes → new palette
    this.mo = new MutationObserver(() => { this.pal = readPalette(); this.invalidate(); });
    this.mo.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-colors', 'class'] });
  }

  private setHover(id: string | null): void {
    if (id === this.hovered) return;
    this.hovered = id;
    this.canvas.style.cursor = id ? 'pointer' : '';
    this.invalidate();
  }

  private resize(): void {
    const w = this.root.clientWidth, h = this.root.clientHeight;
    if (!w || !h) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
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
    if (!this.sized) { this.sized = true; this.resolveReady(); }
    this.invalidate();
  }

  // ------------------------------------------------ scene
  setScene(scene: Scene): void {
    for (const v of this.vis.values()) clearTimeout(v.timer);
    this.vis.clear();
    const old = this.groups;
    this.groups = new Map();
    this.buildQ.clear();
    this.regionDefs.clear();
    this.pins.clear();
    this.clearLabels();
    this.hovered = null;
    this.selected = null;
    this.brightContext = !!scene.brightContext;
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

  // ------------------------------------------------ rendering
  invalidate(): void {
    if (!this.frame) this.frame = requestAnimationFrame((now) => this.draw(now));
  }

  private displayed(id: string, now: number, base: RGB): { c: RGB; busy: boolean } {
    const v = this.vis.get(id);
    const p = this.pal;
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
    let busy = false;
    const visible: Group[] = [];
    for (const g of this.groups.values()) if (inView(g.bounds)) visible.push(g);
    const pathOf = (def: RegionDef) => gs.path2d(def, this.groups.get(def.pref)?.level ?? 'base') ?? gs.path2d(def, 'base');

    // 1) land, one fill per prefecture
    ctx.fillStyle = css(this.brightContext ? p.land : p.dim);
    for (const g of visible) if (g.ctxPath) ctx.fill(g.ctxPath);
    ctx.fillStyle = css(p.land);
    for (const g of visible) if (g.regPath) ctx.fill(g.regPath);

    // 2) regions with a colour / animation, then selected + hovered on top
    const special = new Set<string>();
    for (const [id, v] of this.vis) if (v.state || v.anim || v.flash || v.pop) special.add(id);
    if (this.selected) special.add(this.selected);
    if (this.hovered && !this.moving) special.add(this.hovered);
    for (const id of special) {
      const def = this.regionDefs.get(id);
      if (!def || !inView(gs.bounds(def))) continue;
      const path = pathOf(def);
      if (!path) continue;
      const { c, busy: b } = this.displayed(id, now, p.land);
      busy ||= b;
      ctx.fillStyle = css(c);
      ctx.fill(path);
    }

    // 3) borders
    ctx.strokeStyle = css(p.bg);
    ctx.lineWidth = 0.6 * px;
    for (const g of visible) if (g.ctxPath) ctx.stroke(g.ctxPath);
    ctx.lineWidth = 0.8 * px;
    for (const g of visible) if (g.regPath) ctx.stroke(g.regPath);
    ctx.strokeStyle = css(p.sub, 0.9);
    ctx.lineWidth = 1.4 * px;
    for (const g of visible) for (const it of g.outlines) {
      const path = pathOf(it.def);
      if (path) ctx.stroke(path);
    }

    // 4) pins (screen space)
    busy = this.drawPins(now) || busy;
    if (busy) this.invalidate();
  }

  private drawGL(now: number): void {
    const { k, x, y } = this.t;
    const p = this.pal;
    const vx0 = -x / k, vy0 = -y / k, vx1 = (this.cw - x) / k, vy1 = (this.ch - y) / k;
    const inView = (b: Bounds) => !(b[1][0] < vx0 || b[0][0] > vx1 || b[1][1] < vy0 || b[0][1] > vy1);
    const gs = geo();
    let busy = false;
    const visible: GLGroup[] = [];
    for (const g of this.groups.values()) {
      const gl = g.gl ?? this.retired.get(g.pref);
      if (gl && inView(g.bounds)) visible.push(gl);
    }
    const special = new Set<string>();
    for (const [id, v] of this.vis) if (v.state || v.anim || v.flash || v.pop) special.add(id);
    if (this.selected) special.add(this.selected);
    if (this.hovered && !this.moving) special.add(this.hovered);
    const specials: { group: GLGroup; id: string; color: [number, number, number, number] }[] = [];
    for (const id of special) {
      const def = this.regionDefs.get(id);
      if (!def || !inView(gs.bounds(def))) continue;
      const g = this.groups.get(def.pref)?.gl;
      if (!g) continue;
      const { c, busy: b } = this.displayed(id, now, p.land);
      busy ||= b;
      specials.push({ group: g, id, color: [c[0] / 255, c[1] / 255, c[2] / 255, 1] });
    }
    const f = (c: RGB, a = 1): [number, number, number, number] => [c[0] / 255, c[1] / 255, c[2] / 255, a];
    this.glr!.render(
      { k, x, y, dpr: this.dpr, w: this.glCanvas.width, h: this.glCanvas.height },
      visible, specials,
      { context: f(this.brightContext ? p.land : p.dim), land: f(p.land), border: f(p.bg), outline: f(p.sub, 0.9) },
    );
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    busy = this.drawPins(now) || busy;
    if (busy) this.invalidate();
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
      const b = gs.bounds(def);
      if (vx < b[0][0] || vx > b[1][0] || vy < b[0][1] || vy > b[1][1]) continue;
      const lvl = this.groups.get(def.pref)?.level ?? 'base';
      const path = this.glr ? gs.hitPath(def, lvl) : gs.path2d(def, lvl) ?? gs.path2d(def, 'base');
      if (path && this.hit.isPointInPath(path, vx, vy)) return def.id;
    }
    return null;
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
  private onZoom(t: ZoomTransform): void {
    this.t = t;
    for (const l of this.labels) this.placeLabel(l);
    this.invalidate();
  }

  private apply(t: ZoomTransform, duration: number): void {
    if (duration > 0 && config.smoothZoom) this.sel.transition().duration(duration).call(this.zoom.transform, t);
    else this.sel.call(this.zoom.transform, t);
  }

  fitBounds(b: Bounds, duration = 650, pad = 40, maxRel = 120): void {
    const { top, right, bottom, left } = this.insets;
    const w = Math.max(100, this.cw - left - right);
    const h = Math.max(100, this.ch - top - bottom);
    const bw = Math.max(b[1][0] - b[0][0], 0.01);
    const bh = Math.max(b[1][1] - b[0][1], 0.01);
    const k = Math.min(Math.min((w - pad * 2) / bw, (h - pad * 2) / bh), this.k0 * maxRel);
    const cx = (b[0][0] + b[1][0]) / 2;
    const cy = (b[0][1] + b[1][1]) / 2;
    this.apply(zoomIdentity.translate(left + w / 2 - k * cx, top + h / 2 - k * cy).scale(k), duration);
  }

  fitAll(duration = 650, pad = 30): void {
    let b: Bounds | null = null;
    const ext = (a: Bounds | null, c: Bounds): Bounds => (a ? [[Math.min(a[0][0], c[0][0]), Math.min(a[0][1], c[0][1])], [Math.max(a[1][0], c[1][0]), Math.max(a[1][1], c[1][1])]] : c);
    for (const g of this.groups.values()) if (g.regions.length || !this.regionDefs.size) b = ext(b, g.bounds);
    if (this.pins.size && !this.regionDefs.size) for (const p of this.pins.values()) b = ext(b, [[p.px, p.py], [p.px, p.py]]);
    const { H } = geo();
    if (!b) b = [[0, 0], [W, H]];
    b = [[Math.max(b[0][0], 0), Math.max(b[0][1], 0)], [Math.min(b[1][0], W), Math.min(b[1][1], H)]];
    this.fitBounds(b, duration, pad);
  }

  fitRegions(ids: string[], duration = 650, pad = 50, maxRel = 120): void {
    const gs = geo();
    let b: Bounds | null = null;
    for (const id of ids) {
      const def = this.regionDefs.get(id);
      let rb: Bounds | null = def ? gs.bounds(def) : null;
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

  centerOf(id: string): [number, number] | null {
    const def = this.regionDefs.get(id);
    if (def) return geo().center(def);
    const p = this.pins.get(id);
    return p ? [p.px, p.py] : null;
  }

  // ------------------------------------------------ level of detail
  private scheduleLOD(): void {
    clearTimeout(this.lodTimer);
    this.lodTimer = window.setTimeout(() => this.updateLOD(), 80);
    if (this.showNames) {
      clearTimeout(this.namesTimer);
      this.namesTimer = window.setTimeout(() => this.renderNames(), 30);
    }
  }

  /** Level each group should have at the current zoom: overview → base → detail for the prefectures in view. */
  private lodTargets(): (g: Group) => Level {
    const rel = this.t.k / this.k0;
    if (rel < COARSE_REL) return () => 'coarse';
    const [x0, y0] = this.t.invert([0, 0]);
    const [x1, y1] = this.t.invert([this.cw, this.ch]);
    // prefectures well outside the view stay on the cheap overview geometry until panned to
    const mx = (x1 - x0) * 0.5, my = (y1 - y0) * 0.5;
    const near = (b: Bounds) => !(b[1][0] < x0 - mx || b[0][0] > x1 + mx || b[1][1] < y0 - my || b[0][1] > y1 + my);
    const detail = new Set<string>();
    if (rel >= DETAIL_REL) {
      const cand: [string, number][] = [];
      for (const [pref, g] of this.groups) {
        const b = g.bounds;
        if (b[1][0] < x0 || b[0][0] > x1 || b[1][1] < y0 || b[0][1] > y1) continue;
        const ix = Math.min(b[1][0], x1) - Math.max(b[0][0], x0);
        const iy = Math.min(b[1][1], y1) - Math.max(b[0][1], y0);
        cand.push([pref, ix * iy]);
      }
      cand.sort((a, b) => b[1] - a[1]).slice(0, MAX_DETAIL_PREFS).forEach(([p]) => detail.add(p));
    }
    return (g) => (detail.has(g.pref) ? 'detail' : near(g.bounds) ? 'base' : 'coarse');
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
    const [x, y] = this.t.apply(l.at);
    l.el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
  }

  showLabel(id: string, html: string, kind: 'info' | 'wrong' | 'correct' | 'answer' | 'strike' = 'info', ms = config.labelTime): void {
    const at = this.centerOf(id);
    if (!at) return;
    const el = document.createElement('div');
    el.className = `map-label ${kind}`;
    el.innerHTML = html;
    this.overlay.append(el);
    const l: Label = { el, at: this.pins.has(id) ? [at[0], at[1] - 16 / this.t.k] : at };
    this.labels.add(l);
    this.placeLabel(l);
    requestAnimationFrame(() => el.classList.add('show'));
    window.setTimeout(() => {
      el.classList.remove('show');
      window.setTimeout(() => { el.remove(); this.labels.delete(l); }, 300);
    }, ms);
  }

  clearLabels(): void {
    for (const l of this.labels) l.el.remove();
    this.labels.clear();
    for (const l of this.nameLabels) l.el.remove();
    this.nameLabels = [];
  }

  setShowNames(on: boolean): void {
    this.showNames = on;
    this.renderNames();
  }

  /** Permanent name labels (自由探索) – rebuilt after each pan/zoom, hidden while moving. */
  renderNames(): void {
    for (const l of this.nameLabels) l.el.remove();
    this.nameLabels = [];
    if (!this.showNames) return;
    const gs = geo();
    const k = this.t.k;
    const out: { id: string; at: [number, number]; size: number; pin?: boolean }[] = [];
    for (const [id, def] of this.regionDefs) {
      const side = Math.sqrt(gs.mainArea(def)) * k;
      if (side < 34) continue;
      const c = gs.center(def);
      const [x, y] = this.t.apply(c);
      if (x < -20 || y < -20 || x > this.cw + 20 || y > this.ch + 20) continue;
      out.push({ id, at: c, size: side });
    }
    if (k / this.k0 >= 4) {
      for (const [id, p] of this.pins) {
        const [x, y] = this.t.apply([p.px, p.py]);
        if (x < 0 || y < 0 || x > this.cw || y > this.ch) continue;
        out.push({ id, at: [p.px, p.py - 16 / k], size: 1, pin: true });
      }
    }
    out.sort((a, b) => b.size - a.size);
    const frag = document.createDocumentFragment();
    for (const o of out.slice(0, 450)) {
      const el = document.createElement('div');
      el.className = 'name-label' + (o.pin ? ' pin-name' : '');
      el.textContent = this.nameFor?.(o.id) ?? o.id;
      frag.append(el);
      const l: Label = { el, at: o.at };
      this.placeLabel(l);
      this.nameLabels.push(l);
    }
    this.overlay.append(frag);
  }

  destroy(): void {
    this.ro.disconnect();
    this.mo.disconnect();
    clearTimeout(this.lodTimer);
    clearTimeout(this.namesTimer);
    cancelAnimationFrame(this.frame);
    for (const v of this.vis.values()) clearTimeout(v.timer);
    this.buildQ.clear();
    if (this.glr) {
      for (const g of this.groups.values()) if (g.gl) this.glr.freeGroup(g.gl);
      for (const r of this.retired.values()) this.glr.freeGroup(r);
      this.retired.clear();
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
