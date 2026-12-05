import type { IndexedMesh } from '../types';

/**
 * Colori per triangolo ("pittura"): un byte per triangolo con il numero del
 * filamento (1 = primo) oppure 0 = non dipinto (colore/filamento base del componente).
 */
export const MAX_FILAMENTS = 32;

const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) || 0);

/**
 * Unisce i filamenti di un file importato a quelli del progetto: stesso colore → stesso
 * filamento, altrimenti uno nuovo (oltre il massimo: il colore più simile).
 * `map[k]` = filamento del progetto per il filamento k del file (1-based; map[0] = 0).
 */
export function mergeFilaments(existing: string[], file: string[]): { list: string[]; map: number[] } {
  if (!existing.length) return { list: file.slice(0, MAX_FILAMENTS), map: [0, ...file.map((_, i) => Math.min(i + 1, MAX_FILAMENTS))] };
  const list = existing.slice();
  const map = [0];
  for (const c of file) {
    let k = list.findIndex((x) => x.toLowerCase() === c.toLowerCase());
    if (k < 0 && list.length < MAX_FILAMENTS) {
      list.push(c);
      k = list.length - 1;
    }
    if (k < 0) {
      const [r, g, b] = rgb(c);
      let best = 0, bd = Infinity;
      list.forEach((x, i) => {
        const [r2, g2, b2] = rgb(x);
        const d = (r - r2) ** 2 + (g - g2) ** 2 + (b - b2) ** 2;
        if (d < bd) [best, bd] = [i, d];
      });
      k = best;
    }
    map.push(k + 1);
  }
  return { list, map };
}

/**
 * Corrispondenza tra due ordini degli stessi triangoli (es. prima e dopo la
 * costruzione del BVH, che riordina le terne dell'indice senza cambiarle).
 * Restituisce perm: nuovo triangolo → vecchio triangolo.
 */
export function matchTriangleOrder(before: ArrayLike<number>, after: ArrayLike<number>, vertexCount: number): Int32Array {
  const nT = before.length / 3;
  // bucket per primo vertice (CSR)
  const start = new Int32Array(vertexCount + 1);
  for (let t = 0; t < nT; t++) start[before[3 * t] + 1]++;
  for (let v = 0; v < vertexCount; v++) start[v + 1] += start[v];
  const fill = start.slice(0, vertexCount);
  const bucket = new Int32Array(nT);
  for (let t = 0; t < nT; t++) bucket[fill[before[3 * t]]++] = t;
  const used = new Uint8Array(nT);
  const perm = new Int32Array(after.length / 3);
  for (let t = 0; t < perm.length; t++) {
    const a = after[3 * t], b = after[3 * t + 1], c = after[3 * t + 2];
    let found = -1;
    for (let k = start[a]; k < start[a + 1]; k++) {
      const o = bucket[k];
      if (!used[o] && before[3 * o + 1] === b && before[3 * o + 2] === c) {
        found = o;
        break;
      }
    }
    if (found < 0) throw new Error('Riordino dei triangoli non riconosciuto.');
    used[found] = 1;
    perm[t] = found;
  }
  return perm;
}

export function permuteColors(colors: Uint8Array, perm: Int32Array): Uint8Array {
  const out = new Uint8Array(perm.length);
  for (let t = 0; t < perm.length; t++) out[t] = colors[perm[t]];
  return out;
}

/** true se almeno un triangolo è dipinto. */
export function hasPaint(colors: Uint8Array | null | undefined): colors is Uint8Array {
  if (!colors) return false;
  for (let i = 0; i < colors.length; i++) if (colors[i]) return true;
  return false;
}

export interface PaintGroup {
  color: number;
  /** primo elemento dell'indice (multiplo di 3) */
  start: number;
  count: number;
}

/**
 * Indice dei soli triangoli dipinti ordinati per colore + gruppi (uno per colore):
 * il viewer lo disegna con un materiale per filamento, sopra la mesh di base.
 */
export function buildPaintIndex(indices: Uint32Array, colors: Uint8Array): { index: Uint32Array; groups: PaintGroup[] } {
  const counts = new Uint32Array(256);
  for (let t = 0; t < colors.length; t++) if (colors[t]) counts[colors[t]]++;
  const offs = new Uint32Array(256);
  const groups: PaintGroup[] = [];
  let acc = 0;
  for (let c = 1; c < 256; c++) {
    if (!counts[c]) continue;
    offs[c] = acc;
    groups.push({ color: c, start: acc * 3, count: counts[c] * 3 });
    acc += counts[c];
  }
  const index = new Uint32Array(acc * 3);
  for (let t = 0; t < colors.length; t++) {
    const c = colors[t];
    if (!c) continue;
    const o = 3 * offs[c]++;
    index[o] = indices[3 * t];
    index[o + 1] = indices[3 * t + 1];
    index[o + 2] = indices[3 * t + 2];
  }
  return { index, groups };
}

/** Triangoli per colore (indice 0 = non dipinti). */
export function colorCounts(colors: Uint8Array | null | undefined, nT: number): Record<number, number> {
  const out: Record<number, number> = {};
  if (!colors) {
    out[0] = nT;
    return out;
  }
  for (let t = 0; t < colors.length; t++) out[colors[t]] = (out[colors[t]] ?? 0) + 1;
  return out;
}

const neighborCache = new WeakMap<Uint32Array, Int32Array>();

/**
 * Vicini attraverso i lati: per ogni triangolo, 3 valori (lato 0 = v0-v1, 1 = v1-v2,
 * 2 = v2-v0) con il triangolo adiacente o -1 (bordo, o lato condiviso da più di due triangoli).
 */
export function triangleNeighbors(mesh: IndexedMesh): Int32Array {
  const I = mesh.indices;
  const cached = neighborCache.get(I);
  if (cached) return cached;
  const nT = I.length / 3;
  const nb = new Int32Array(nT * 3).fill(-1);
  const nV = mesh.positions.length / 3;
  const key = (a: number, b: number) => (a < b ? a * nV + b : b * nV + a);
  // primo passaggio: quanti triangoli usano ogni lato
  const count = new Map<number, number>();
  for (let t = 0; t < nT; t++) for (let e = 0; e < 3; e++) {
    const k = key(I[3 * t + e], I[3 * t + ((e + 1) % 3)]);
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  // secondo passaggio: collega solo i lati condivisi da esattamente due triangoli
  const first = new Map<number, number>();
  for (let t = 0; t < nT; t++) for (let e = 0; e < 3; e++) {
    const k = key(I[3 * t + e], I[3 * t + ((e + 1) % 3)]);
    if (count.get(k) !== 2) continue;
    const prev = first.get(k);
    if (prev === undefined) first.set(k, t * 3 + e);
    else {
      nb[3 * t + e] = Math.floor(prev / 3);
      nb[prev] = t;
    }
  }
  neighborCache.set(I, nb);
  return nb;
}

export function faceNormal(mesh: IndexedMesh, t: number, out: number[] = [0, 0, 0]): number[] {
  const P = mesh.positions, I = mesh.indices;
  const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
  const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
  const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz) || 1;
  out[0] = nx / l;
  out[1] = ny / l;
  out[2] = nz / l;
  return out;
}

export interface FillOptions {
  /** angolo massimo (gradi) tra le normali; ≥ 180 = tutta la superficie collegata */
  maxAngle: number;
  /** 'edges': confronto tra triangoli adiacenti (si ferma agli spigoli);
   *  'seed': confronto con il triangolo cliccato (solo facce quasi parallele a quella cliccata) */
  mode: 'edges' | 'seed';
  /** si ferma ai confini di colore (default true) */
  sameColor?: boolean;
}

/**
 * Riempimento: triangoli collegati al triangolo `seed` attraverso lati condivisi,
 * senza attraversare spigoli più acuti di `maxAngle` né cambi di colore.
 */
export function fillRegion(mesh: IndexedMesh, colors: Uint8Array | null, seed: number, opt: FillOptions): number[] {
  const nT = mesh.indices.length / 3;
  if (seed < 0 || seed >= nT) return [];
  const nb = triangleNeighbors(mesh);
  const all = opt.maxAngle >= 180;
  const cosMax = Math.cos((Math.min(opt.maxAngle, 180) * Math.PI) / 180) - 1e-9;
  const seedColor = colors ? colors[seed] : 0;
  const same = opt.sameColor !== false;
  const visited = new Uint8Array(nT);
  const out: number[] = [];
  const stack = [seed];
  visited[seed] = 1;
  const nSeed = faceNormal(mesh, seed, [0, 0, 0]);
  const n1 = [0, 0, 0], n2 = [0, 0, 0];
  while (stack.length) {
    const t = stack.pop()!;
    out.push(t);
    if (!all && opt.mode === 'edges') faceNormal(mesh, t, n1);
    for (let e = 0; e < 3; e++) {
      const u = nb[3 * t + e];
      if (u < 0 || visited[u]) continue;
      if (same && (colors ? colors[u] : 0) !== seedColor) continue;
      if (!all) {
        faceNormal(mesh, u, n2);
        const ref = opt.mode === 'edges' ? n1 : nSeed;
        if (ref[0] * n2[0] + ref[1] * n2[1] + ref[2] * n2[2] < cosMax) continue;
      }
      visited[u] = 1;
      stack.push(u);
    }
  }
  return out;
}
