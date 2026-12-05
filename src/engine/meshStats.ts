import type { BoundingBox } from './meshBuffers';
import type { IndexedMesh } from './types';

/**
 * Statistiche geometriche rapide (O(n)), calcolate per ogni versione di geometria:
 * dimensioni, bounding box, volume, area e GUSCI SCOLLEGATI.
 * Un guscio è un insieme di triangoli connessi tramite vertici condivisi
 * (definizione usata dagli slicer per "oggetti/parti separate").
 */
export interface ShellInfo {
  index: number;
  triangles: number;
  volume: number;
  area: number;
  bounds: BoundingBox;
}

export interface GeometryStats {
  triangles: number;
  vertices: number;
  bounds: BoundingBox;
  size: [number, number, number];
  volume: number;
  area: number;
  shellCount: number;
  /** gusci ordinati per volume assoluto decrescente (al massimo `maxShells`) */
  shells: ShellInfo[];
}

export function computeStats(mesh: IndexedMesh, maxShells = 500): GeometryStats {
  const P = mesh.positions;
  const I = mesh.indices;
  const nV = P.length / 3;
  const nF = I.length / 3;
  const parent = new Int32Array(nV);
  for (let v = 0; v < nV; v++) parent[v] = v;
  const find = (x: number) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a: number, b: number) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[ra < rb ? rb : ra] = ra < rb ? ra : rb;
  };
  for (let f = 0; f < nF; f++) {
    union(I[3 * f], I[3 * f + 1]);
    union(I[3 * f], I[3 * f + 2]);
  }
  const shellOf = new Map<number, number>();
  const acc: { tri: number; vol: number; area: number; min: number[]; max: number[] }[] = [];
  let used = 0;
  const usedV = new Uint8Array(nV);
  let volume = 0;
  let area = 0;
  const gmin = [Infinity, Infinity, Infinity];
  const gmax = [-Infinity, -Infinity, -Infinity];
  for (let f = 0; f < nF; f++) {
    const ia = I[3 * f], ib = I[3 * f + 1], ic = I[3 * f + 2];
    const root = find(ia);
    let s = shellOf.get(root);
    if (s === undefined) {
      s = acc.length;
      shellOf.set(root, s);
      acc.push({ tri: 0, vol: 0, area: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
    }
    const a = 3 * ia, b = 3 * ib, c = 3 * ic;
    const ax = P[a], ay = P[a + 1], az = P[a + 2];
    const bx = P[b], by = P[b + 1], bz = P[b + 2];
    const cx = P[c], cy = P[c + 1], cz = P[c + 2];
    const v = (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const wx = cx - ax, wy = cy - ay, wz = cz - az;
    const ar = Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2;
    const sh = acc[s];
    sh.tri++;
    sh.vol += v;
    sh.area += ar;
    volume += v;
    area += ar;
    for (const vi of [ia, ib, ic]) {
      if (!usedV[vi]) {
        usedV[vi] = 1;
        used++;
      }
      for (let k = 0; k < 3; k++) {
        const x = P[3 * vi + k];
        if (x < sh.min[k]) sh.min[k] = x;
        if (x > sh.max[k]) sh.max[k] = x;
        if (x < gmin[k]) gmin[k] = x;
        if (x > gmax[k]) gmax[k] = x;
      }
    }
  }
  const shells: ShellInfo[] = acc
    .map((s, index) => ({
      index,
      triangles: s.tri,
      volume: s.vol,
      area: s.area,
      bounds: { min: s.min as [number, number, number], max: s.max as [number, number, number] },
    }))
    .sort((a, b) => Math.abs(b.volume) - Math.abs(a.volume) || b.triangles - a.triangles)
    .slice(0, maxShells);
  const bounds: BoundingBox = nF
    ? { min: gmin as [number, number, number], max: gmax as [number, number, number] }
    : { min: [0, 0, 0], max: [0, 0, 0] };
  return {
    triangles: nF,
    vertices: used,
    bounds,
    size: [bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]],
    volume,
    area,
    shellCount: acc.length,
    shells,
  };
}

/** Indice del guscio di ogni triangolo (stessa definizione di computeStats). */
export function shellIdPerTriangle(mesh: IndexedMesh): { ids: Int32Array; count: number } {
  const I = mesh.indices;
  const nV = mesh.positions.length / 3;
  const nF = I.length / 3;
  const parent = new Int32Array(nV);
  for (let v = 0; v < nV; v++) parent[v] = v;
  const find = (x: number) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  for (let f = 0; f < nF; f++) {
    for (const k of [1, 2]) {
      const ra = find(I[3 * f]), rb = find(I[3 * f + k]);
      if (ra !== rb) parent[rb] = ra;
    }
  }
  const map = new Map<number, number>();
  const ids = new Int32Array(nF);
  for (let f = 0; f < nF; f++) {
    const r = find(I[3 * f]);
    let id = map.get(r);
    if (id === undefined) {
      id = map.size;
      map.set(r, id);
    }
    ids[f] = id;
  }
  return { ids, count: map.size };
}

/** Estrae un sottoinsieme di triangoli in una mesh compatta. */
export function extractTriangles(mesh: IndexedMesh, keep: (f: number) => boolean): IndexedMesh {
  const I = mesh.indices;
  const P = mesh.positions;
  const remap = new Int32Array(P.length / 3).fill(-1);
  const pos: number[] = [];
  const idx: number[] = [];
  for (let f = 0; f < I.length / 3; f++) {
    if (!keep(f)) continue;
    for (let k = 0; k < 3; k++) {
      const v = I[3 * f + k];
      if (remap[v] < 0) {
        remap[v] = pos.length / 3;
        pos.push(P[3 * v], P[3 * v + 1], P[3 * v + 2]);
      }
      idx.push(remap[v]);
    }
  }
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}
