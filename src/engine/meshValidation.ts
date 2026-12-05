import type { IndexedMesh } from './types';

/**
 * Verifica topologica e geometrica di una mesh (indipendente da librerie esterne).
 * Le verifiche "di libreria" (Manifold) e le auto-intersezioni (BVH) sono in
 * manifoldAdapter.ts e selfIntersection.ts.
 */
export interface TopologyReport {
  vertices: number;
  triangles: number;
  edges: number;
  /** spigoli con una sola faccia → bordi aperti (buchi) */
  openEdges: number;
  /** spigoli con più di 2 facce */
  nonManifoldEdges: number;
  /** spigoli percorsi due volte nella stessa direzione → normali incoerenti */
  inconsistentOrientationEdges: number;
  /** vertici non-manifold (il ventaglio di facce attorno al vertice non è un unico disco/semidisco) */
  nonManifoldVertices: number;
  components: number;
  eulerCharacteristic: number;
  /** genere (solo se chiusa, orientabile e 1 componente) */
  genus: number | null;
  closed: boolean;
  signedVolume: number;
  area: number;
  degenerateTriangles: number;
  /** normali rivolte verso l'esterno (volume con segno > 0) */
  outwardNormals: boolean;
}

export function analyzeTopology(mesh: IndexedMesh): TopologyReport {
  const P = mesh.positions;
  const I = mesh.indices;
  const nV = P.length / 3;
  const nF = I.length / 3;

  // CSR delle semi-spigoli uscenti: per ogni vertice a, lista (b, faccia)
  const count = new Uint32Array(nV + 1);
  for (let h = 0; h < nF * 3; h++) count[I[h] + 1]++;
  for (let v = 0; v < nV; v++) count[v + 1] += count[v];
  const outTo = new Uint32Array(nF * 3);
  const outFace = new Uint32Array(nF * 3);
  const fill = count.slice(0, nV);
  for (let f = 0; f < nF; f++) {
    for (let k = 0; k < 3; k++) {
      const a = I[3 * f + k];
      const b = I[3 * f + ((k + 1) % 3)];
      const slot = fill[a]++;
      outTo[slot] = b;
      outFace[slot] = f;
    }
  }
  const countDir = (a: number, b: number) => {
    let c = 0;
    for (let s = count[a]; s < count[a + 1]; s++) if (outTo[s] === b) c++;
    return c;
  };

  // union-find sulle facce
  const parent = new Int32Array(nF);
  for (let f = 0; f < nF; f++) parent[f] = f;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  let edges = 0;
  let openEdges = 0;
  let nonManifoldEdges = 0;
  let inconsistent = 0;
  for (let a = 0; a < nV; a++) {
    for (let s = count[a]; s < count[a + 1]; s++) {
      const b = outTo[s];
      const fwd = countDir(a, b);
      const back = countDir(b, a);
      const total = fwd + back;
      // conta ogni spigolo non orientato una sola volta
      const isCanonical = back === 0 ? firstSlot(a, b) === s : a < b && firstSlot(a, b) === s;
      if (isCanonical) {
        edges++;
        if (total === 1) openEdges++;
        if (total > 2) nonManifoldEdges++;
        if (fwd > 1 || back > 1) inconsistent++;
      }
      // unisci con le facce dall'altra parte
      for (let s2 = count[b]; s2 < count[b + 1]; s2++) if (outTo[s2] === a) union(outFace[s], outFace[s2]);
      // spigoli percorsi nella stessa direzione da due facce: comunque connesse
      if (fwd > 1) for (let s2 = count[a]; s2 < count[a + 1]; s2++) if (outTo[s2] === b) union(outFace[s], outFace[s2]);
    }
  }
  function firstSlot(a: number, b: number) {
    for (let s = count[a]; s < count[a + 1]; s++) if (outTo[s] === b) return s;
    return -1;
  }

  const roots = new Set<number>();
  for (let f = 0; f < nF; f++) roots.add(find(f));

  // vertici non-manifold: le facce incidenti devono formare un solo ventaglio connesso
  let nonManifoldVertices = 0;
  for (let v = 0; v < nV; v++) {
    const deg = count[v + 1] - count[v];
    if (deg === 0) continue;
    // ventaglio: facce incidenti a v connesse tramite spigoli (v,x)
    const faces: number[] = [];
    for (let s = count[v]; s < count[v + 1]; s++) faces.push(outFace[s]);
    // per ogni faccia, i due vicini del ventaglio: vertice "successivo" (v→b) e "precedente" (c→v)
    const fanParent = new Map<number, number>();
    for (const f of faces) fanParent.set(f, f);
    const ff = (x: number): number => {
      let r = x;
      while (fanParent.get(r) !== r) r = fanParent.get(r)!;
      return r;
    };
    const byOther = new Map<number, number[]>();
    for (const f of faces) {
      for (let k = 0; k < 3; k++) {
        const w = I[3 * f + k];
        if (w === v) continue;
        const l = byOther.get(w);
        if (l) l.push(f);
        else byOther.set(w, [f]);
      }
    }
    for (const [, l] of byOther) for (let i = 1; i < l.length; i++) fanParent.set(ff(l[i]), ff(l[0]));
    const fanRoots = new Set<number>();
    for (const f of faces) fanRoots.add(ff(f));
    if (fanRoots.size > 1) nonManifoldVertices++;
  }

  let vol = 0;
  let area = 0;
  let degenerate = 0;
  let maxExtent = 0;
  for (let i = 0; i < P.length; i++) maxExtent = Math.max(maxExtent, Math.abs(P[i]));
  const areaEps = (maxExtent * 1e-7) ** 2;
  for (let f = 0; f < nF; f++) {
    const a = 3 * I[3 * f];
    const b = 3 * I[3 * f + 1];
    const c = 3 * I[3 * f + 2];
    const ax = P[a], ay = P[a + 1], az = P[a + 2];
    const bx = P[b], by = P[b + 1], bz = P[b + 2];
    const cx = P[c], cy = P[c + 1], cz = P[c + 2];
    vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const a2 = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    area += a2;
    if (a2 <= areaEps) degenerate++;
  }

  let usedV = 0;
  for (let v = 0; v < nV; v++) if (count[v + 1] > count[v]) usedV++;
  const chi = usedV - edges + nF;
  const closed = openEdges === 0 && nonManifoldEdges === 0;
  const genus = closed && inconsistent === 0 && roots.size === 1 ? (2 - chi) / 2 : null;
  return {
    vertices: usedV,
    triangles: nF,
    edges,
    openEdges,
    nonManifoldEdges,
    inconsistentOrientationEdges: inconsistent,
    nonManifoldVertices,
    components: roots.size,
    eulerCharacteristic: chi,
    genus,
    closed,
    signedVolume: vol,
    area,
    degenerateTriangles: degenerate,
    outwardNormals: vol > 0,
  };
}
