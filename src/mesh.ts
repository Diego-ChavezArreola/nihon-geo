// Polygon → GPU mesh (shared by the main thread and the mesh workers).
import earcut from 'earcut';

/** v: projected xy pairs · t: triangle indices · l: border line-segment indices · r: ring start vertices (+ end). */
export interface Mesh { v: Float32Array; t: Uint32Array; l: Uint32Array; r: Uint32Array }

/** Triangulate polygon rings (projected to map units). Rings are stored contiguously so `r` can rebuild outlines. */
export function buildMesh(polys: number[][][][], project: (p: number[]) => [number, number], withTris: boolean): Mesh {
  const verts: number[] = [];
  const tris: number[] = [];
  const lines: number[] = [];
  const rings: number[] = [];
  for (const poly of polys) {
    const base = verts.length / 2;
    const flat: number[] = [];
    const holes: number[] = [];
    for (let r = 0; r < poly.length; r++) {
      const ring = poly[r];
      let n = ring.length;
      if (n > 1 && ring[0][0] === ring[n - 1][0] && ring[0][1] === ring[n - 1][1]) n--;
      if (n < 3) continue;
      if (r > 0) holes.push(flat.length / 2);
      const start = base + flat.length / 2;
      rings.push(start);
      for (let i = 0; i < n; i++) {
        const p = project(ring[i]);
        flat.push(p[0], p[1]);
      }
      for (let i = 0; i < n; i++) lines.push(start + i, start + ((i + 1) % n));
    }
    if (!flat.length) continue;
    if (withTris) {
      const idx = earcut(flat, holes.length ? holes : undefined, 2);
      for (const i of idx) tris.push(base + i);
    }
    for (const c of flat) verts.push(c);
  }
  rings.push(verts.length / 2);
  return { v: new Float32Array(verts), t: new Uint32Array(tris), l: new Uint32Array(lines), r: new Uint32Array(rings) };
}
