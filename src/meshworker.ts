// Mesh worker: loads TopoJSON, merges/extracts the requested regions, projects and triangulates them
// off the main thread, and hands the typed arrays back (transferred, not copied).
import { feature, merge } from 'topojson-client';
import type { GeometryObject, Topology, GeometryCollection } from 'topojson-specification';
import type { Feature, Geometry } from 'geojson';
import { buildMesh, type Mesh } from './mesh';

type Topo = Topology<{ [k: string]: GeometryCollection }>;
interface Src { topo: Topo; idx: Map<string, GeometryObject> }
export interface MeshItem { key: string; parts: string[]; fill: boolean }
export type WorkerIn =
  | { type: 'init'; k: number; tx: number; ty: number }
  | { type: 'build'; rid: number; src: string; items: MeshItem[] };
export interface WorkerOut { rid: number; out: { key: string; m: Mesh }[]; error?: string }

const scope = self as unknown as { onmessage: ((e: MessageEvent<WorkerIn>) => void) | null; postMessage(m: WorkerOut, t: Transferable[]): void };
let P = { k: 1, tx: 0, ty: 0 };
const project = (p: number[]): [number, number] => [p[0] * P.k + P.tx, -p[1] * P.k + P.ty];
const sources = new Map<string, Promise<Src>>();

function load(url: string): Promise<Src> {
  let s = sources.get(url);
  if (!s) {
    s = fetch(url).then((r) => {
      if (!r.ok) throw new Error(url + ' ' + r.status);
      return r.json() as Promise<Topo>;
    }).then((topo) => {
      const idx = new Map<string, GeometryObject>();
      for (const g of Object.values(topo.objects)[0].geometries) idx.set(String(g.id), g);
      return { topo, idx };
    });
    s.catch(() => sources.delete(url));
    sources.set(url, s);
  }
  return s;
}

scope.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'init') { P = { k: msg.k, tx: msg.tx, ty: msg.ty }; return; }
  const out: WorkerOut['out'] = [];
  const transfer: Transferable[] = [];
  try {
    const { topo, idx } = await load(msg.src);
    for (const it of msg.items) {
      const geoms = it.parts.map((p) => idx.get(p)).filter(Boolean) as GeometryObject[];
      let g: Geometry | null = null;
      if (geoms.length === 1) g = (feature(topo, geoms[0]) as Feature).geometry;
      else if (geoms.length > 1) g = merge(topo as never, geoms as never) as Geometry;
      const polys = !g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
      const m = buildMesh(polys as number[][][][], project, it.fill);
      out.push({ key: it.key, m });
      transfer.push(m.v.buffer, m.t.buffer, m.l.buffer, m.r.buffer);
    }
    scope.postMessage({ rid: msg.rid, out }, transfer);
  } catch (err) {
    scope.postMessage({ rid: msg.rid, out: [], error: String(err) }, []);
  }
};
