import type { IndexedMesh } from './types';

/**
 * Buffer di visualizzazione calcolati nel worker, così il thread dell'interfaccia
 * non esegue lavoro proporzionale alla dimensione del modello.
 */

/** Normali ai vertici pesate per area (Float32, unitarie). */
export function computeVertexNormals(mesh: IndexedMesh): Float32Array {
  const P = mesh.positions;
  const I = mesh.indices;
  const N = new Float32Array(P.length);
  for (let f = 0; f < I.length; f += 3) {
    const a = 3 * I[f], b = 3 * I[f + 1], c = 3 * I[f + 2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) {
      N[v] += nx;
      N[v + 1] += ny;
      N[v + 2] += nz;
    }
  }
  for (let i = 0; i < N.length; i += 3) {
    const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1;
    N[i] /= l;
    N[i + 1] /= l;
    N[i + 2] /= l;
  }
  return N;
}

/**
 * Indice degli spigoli unici (coppie di vertici) per il wireframe.
 * Ogni spigolo una sola volta, anche su mesh aperte o non-manifold
 * (il wireframe nativo di three.js duplica gli spigoli condivisi e viene
 * costruito sul thread principale).
 */
export function computeEdgeIndex(mesh: IndexedMesh): Uint32Array {
  const I = mesh.indices;
  const nV = mesh.positions.length / 3;
  // CSR: per ogni vertice minore, elenco dei vertici maggiori collegati
  const count = new Uint32Array(nV + 1);
  for (let f = 0; f < I.length; f += 3) {
    for (let k = 0; k < 3; k++) {
      const a = I[f + k], b = I[f + ((k + 1) % 3)];
      count[Math.min(a, b) + 1]++;
    }
  }
  for (let v = 0; v < nV; v++) count[v + 1] += count[v];
  const nbr = new Uint32Array(I.length);
  const fill = count.slice(0, nV);
  for (let f = 0; f < I.length; f += 3) {
    for (let k = 0; k < 3; k++) {
      const a = I[f + k], b = I[f + ((k + 1) % 3)];
      const lo = Math.min(a, b);
      nbr[fill[lo]++] = Math.max(a, b);
    }
  }
  const out: number[] = [];
  for (let v = 0; v < nV; v++) {
    const s = count[v], e = count[v + 1];
    if (e - s > 1) nbr.subarray(s, e).sort();
    for (let i = s; i < e; i++) {
      if (i > s && nbr[i] === nbr[i - 1]) continue;
      out.push(v, nbr[i]);
    }
  }
  return new Uint32Array(out);
}

export interface BoundingBox {
  min: [number, number, number];
  max: [number, number, number];
}

export function computeBounds(positions: ArrayLike<number>): BoundingBox {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max };
}
