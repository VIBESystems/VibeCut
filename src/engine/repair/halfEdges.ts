import type { IndexedMesh } from '../types';

/**
 * Struttura degli spigoli di una mesh triangolare (anche non-manifold).
 * Semi-spigolo h = 3·f + k va da I[3f+k] a I[3f+(k+1)%3].
 * Gli spigoli non orientati sono raggruppati: `edgeStart[e]..edgeStart[e+1]`
 * indicizza `edgeHalf` con tutti i semi-spigoli dello spigolo e.
 */
export interface EdgeTable {
  /** per spigolo: vertice minore e maggiore */
  edgeA: Uint32Array;
  edgeB: Uint32Array;
  edgeStart: Uint32Array;
  edgeHalf: Uint32Array;
  /** per semi-spigolo: indice dello spigolo */
  halfEdge: Uint32Array;
  edgeCount: number;
}

export const halfFrom = (I: Uint32Array, h: number) => I[h];
export const halfTo = (I: Uint32Array, h: number) => I[3 * Math.floor(h / 3) + ((h % 3) + 1) % 3];

export function buildEdgeTable(mesh: IndexedMesh): EdgeTable {
  const I = mesh.indices;
  const nV = mesh.positions.length / 3;
  const nH = I.length;
  // CSR per vertice minore
  const count = new Uint32Array(nV + 1);
  for (let h = 0; h < nH; h++) {
    const a = I[h], b = halfTo(I, h);
    count[Math.min(a, b) + 1]++;
  }
  for (let v = 0; v < nV; v++) count[v + 1] += count[v];
  const bucket = new Uint32Array(nH);
  const fill = count.slice(0, nV);
  for (let h = 0; h < nH; h++) {
    const a = I[h], b = halfTo(I, h);
    bucket[fill[Math.min(a, b)]++] = h;
  }
  const edgeA: number[] = [];
  const edgeB: number[] = [];
  const edgeStart: number[] = [];
  const edgeHalf = new Uint32Array(nH);
  const halfEdge = new Uint32Array(nH);
  let w = 0;
  for (let v = 0; v < nV; v++) {
    const s = count[v], e = count[v + 1];
    if (s === e) continue;
    // ordina il secchio per vertice maggiore (secchi piccoli)
    const items: [number, number][] = [];
    for (let i = s; i < e; i++) {
      const h = bucket[i];
      items.push([Math.max(I[h], halfTo(I, h)), h]);
    }
    items.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    for (let i = 0; i < items.length; i++) {
      if (i === 0 || items[i][0] !== items[i - 1][0]) {
        edgeStart.push(w);
        edgeA.push(v);
        edgeB.push(items[i][0]);
      }
      edgeHalf[w++] = items[i][1];
      halfEdge[items[i][1]] = edgeA.length - 1;
    }
  }
  edgeStart.push(w);
  return {
    edgeA: Uint32Array.from(edgeA),
    edgeB: Uint32Array.from(edgeB),
    edgeStart: Uint32Array.from(edgeStart),
    edgeHalf,
    halfEdge,
    edgeCount: edgeA.length,
  };
}

/** Semi-spigolo gemello (opposto) se lo spigolo è manifold e orientato coerentemente, altrimenti -1. */
export function buildTwins(mesh: IndexedMesh, et: EdgeTable): Int32Array {
  const I = mesh.indices;
  const twin = new Int32Array(I.length).fill(-1);
  for (let e = 0; e < et.edgeCount; e++) {
    const s = et.edgeStart[e], n = et.edgeStart[e + 1] - s;
    if (n !== 2) continue;
    const h1 = et.edgeHalf[s], h2 = et.edgeHalf[s + 1];
    if (I[h1] === halfTo(I, h2) && I[h2] === halfTo(I, h1)) {
      twin[h1] = h2;
      twin[h2] = h1;
    }
  }
  return twin;
}

/**
 * Anelli di bordo (buchi): sequenze chiuse di semi-spigoli senza gemello.
 * Su vertici di bordo non-manifold (più semi-spigoli uscenti) si sceglie il
 * successivo in ordine e si spezzano gli anelli in cicli semplici.
 */
export function boundaryLoops(mesh: IndexedMesh, twin: Int32Array): number[][] {
  const I = mesh.indices;
  const out = new Map<number, number[]>(); // vertice → semi-spigoli di bordo uscenti
  for (let h = 0; h < I.length; h++) {
    if (twin[h] >= 0) continue;
    const a = I[h];
    const l = out.get(a);
    if (l) l.push(h);
    else out.set(a, [h]);
  }
  const used = new Set<number>();
  const loops: number[][] = [];
  for (const [, list] of out) {
    for (const h0 of list) {
      if (used.has(h0)) continue;
      const path: number[] = [];
      const idx = new Map<number, number>();
      let h = h0;
      let last = h0;
      for (let guard = 0; guard <= I.length; guard++) {
        used.add(h);
        last = h;
        const a = I[h];
        const k = idx.get(a);
        if (k !== undefined) {
          // il cammino ripassa da un vertice: estrai il ciclo semplice
          const cyc = path.splice(k);
          for (const v of cyc) idx.delete(v);
          if (cyc.length >= 3) loops.push(cyc);
        }
        idx.set(a, path.length);
        path.push(a);
        const next = out.get(halfTo(I, h))?.find((x) => !used.has(x));
        if (next === undefined) break;
        h = next;
      }
      if (path.length >= 3 && halfTo(I, last) === path[0]) loops.push(path);
    }
  }
  return loops;
}
