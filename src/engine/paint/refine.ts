import type { PaintNode } from './paintCodec';

/**
 * Trasforma la pittura "suddivisa" degli slicer in triangoli veri.
 *
 * Gli slicer dipingono anche parti di triangolo: il triangolo viene diviso (a metà dei
 * lati) solo nella pittura, la mesh resta quella originale. VibeCut assegna invece un
 * colore per triangolo, quindi le foglie dell'albero diventano triangoli della mesh.
 *
 * Per mantenere la mesh chiusa (nessun vertice a "T"), i punti creati su un lato
 * vengono aggiunti anche ai triangoli che lo condividono (vicini non dipinti compresi),
 * che vengono suddivisi di conseguenza.
 *
 * Aritmetica esatta: ogni punto è espresso in coordinate baricentriche intere
 * (somma S = 2^24) rispetto al triangolo originale; i punti su un lato hanno una
 * chiave canonica (indici dei due vertici + peso) e la stessa posizione calcolata
 * sempre nello stesso modo, quindi i triangoli adiacenti la condividono esattamente.
 */
const D = 24;
const S = 1 << D;

type B = [number, number, number];

export interface RefineInput {
  verts: ArrayLike<number>;
  tris: ArrayLike<number>;
  /** per triangolo: stato intero (0 = non dipinto) oppure albero di suddivisione */
  paint: (number | PaintNode)[];
}

export interface RefineOutput {
  verts: number[];
  tris: number[];
  states: number[];
  /** triangoli originali suddivisi */
  splitTriangles: number;
  /** alberi troppo profondi o troppo grandi: colore prevalente sull'intero triangolo */
  collapsed: number;
}

/** Aree relative dei figli per numero di lati divisi (stesso ordine di perform_split). */
const CHILD_AREA: Record<number, number[]> = { 1: [0.5, 0.5], 2: [0.25, 0.25, 0.5], 3: [0.25, 0.25, 0.25, 0.25] };

/** Colore prevalente (per area) di un albero. */
export function dominantState(node: PaintNode): number {
  const acc = new Map<number, number>();
  const rec = (n: PaintNode, a: number) => {
    if ('state' in n) acc.set(n.state, (acc.get(n.state) ?? 0) + a);
    else n.children.forEach((c, i) => rec(c, a * CHILD_AREA[n.split][i]));
  };
  rec(node, 1);
  let best = 0, bestA = -1;
  for (const [s, a] of acc) if (a > bestA) [best, bestA] = [s, a];
  return best;
}

const mid = (a: B, b: B): B => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];

export function refinePaintedMesh(inp: RefineInput, maxLeaves = 4_000_000): RefineOutput {
  const nT = inp.tris.length / 3;
  const V = inp.verts;
  const verts: number[] = Array.from(V);
  const tris: number[] = [];
  const states: number[] = [];
  let collapsed = 0;
  let split = 0;

  // 1) foglie dei triangoli suddivisi (coordinate baricentriche intere)
  const leaves = new Map<number, { p: B[]; s: number }[]>();
  let budget = maxLeaves;
  for (let t = 0; t < nT; t++) {
    const node = inp.paint[t];
    if (typeof node === 'number' || 'state' in node) continue;
    const out: { p: B[]; s: number }[] = [];
    let ok = true;
    const rec = (n: PaintNode, p: B[], depth: number) => {
      if (!ok) return;
      if ('state' in n) {
        out.push({ p, s: n.state });
        if (--budget < 0) ok = false;
        return;
      }
      if (depth >= D) {
        out.push({ p, s: dominantState(n) });
        return;
      }
      const k = n.special;
      const v = [p[k], p[(k + 1) % 3], p[(k + 2) % 3]];
      let ch: B[][];
      if (n.split === 1) {
        const m = mid(v[2], v[1]);
        ch = [[v[0], v[1], m], [m, v[2], v[0]]];
      } else if (n.split === 2) {
        const m01 = mid(v[1], v[0]), m02 = mid(v[0], v[2]);
        ch = [[v[0], m01, m02], [m01, v[1], m02], [v[1], v[2], m02]];
      } else {
        const m01 = mid(v[0], v[1]), m12 = mid(v[1], v[2]), m20 = mid(v[2], v[0]);
        ch = [[v[0], m01, m20], [m01, v[1], m12], [m12, v[2], m20], [m01, m12, m20]];
      }
      n.children.forEach((c, i) => rec(c, ch[i], depth + 1));
    };
    rec(node, [[S, 0, 0], [0, S, 0], [0, 0, S]], 0);
    if (!ok) {
      collapsed++;
      continue; // trattato come triangolo intero con il colore prevalente
    }
    leaves.set(t, out);
    split++;
  }

  // 2) punti sui lati originali (chiave canonica: vertice minore, vertice maggiore → pesi del minore)
  const edgePts = new Map<string, Set<number>>();
  const corner = (t: number, i: number) => inp.tris[3 * t + i];
  for (const [t, ls] of leaves) {
    for (const l of ls) for (const b of l.p) {
      const nz = (b[0] ? 1 : 0) + (b[1] ? 1 : 0) + (b[2] ? 1 : 0);
      if (nz !== 2) continue;
      const z = b[0] === 0 ? 0 : b[1] === 0 ? 1 : 2;
      const i = (z + 1) % 3, j = (z + 2) % 3;
      const gi = corner(t, i), gj = corner(t, j);
      const lo = Math.min(gi, gj), hi = Math.max(gi, gj);
      const wlo = gi === lo ? b[i] : b[j];
      const key = lo + '_' + hi;
      let set = edgePts.get(key);
      if (!set) edgePts.set(key, (set = new Set()));
      set.add(wlo);
    }
  }

  // 3) vertici nuovi (posizione calcolata in modo canonico)
  const vmap = new Map<string, number>();
  const pos = (g: number, k: number) => V[3 * g + k];
  const vertexOf = (t: number, b: B): number => {
    const nz = (b[0] ? 1 : 0) + (b[1] ? 1 : 0) + (b[2] ? 1 : 0);
    if (nz === 1) return corner(t, b[0] ? 0 : b[1] ? 1 : 2);
    let key: string;
    let p: [number, number, number];
    if (nz === 2) {
      const z = b[0] === 0 ? 0 : b[1] === 0 ? 1 : 2;
      const i = (z + 1) % 3, j = (z + 2) % 3;
      const gi = corner(t, i), gj = corner(t, j);
      const lo = Math.min(gi, gj), hi = Math.max(gi, gj);
      const wlo = gi === lo ? b[i] : b[j];
      key = `e${lo}_${hi}_${wlo}`;
      const whi = S - wlo;
      p = [0, 1, 2].map((k) => (wlo * pos(lo, k) + whi * pos(hi, k)) / S) as [number, number, number];
    } else {
      key = `i${t}_${b[0]}_${b[1]}`;
      const [ga, gb, gc] = [corner(t, 0), corner(t, 1), corner(t, 2)];
      p = [0, 1, 2].map((k) => (b[0] * pos(ga, k) + b[1] * pos(gb, k) + b[2] * pos(gc, k)) / S) as [number, number, number];
    }
    let id = vmap.get(key);
    if (id === undefined) {
      id = verts.length / 3;
      verts.push(p[0], p[1], p[2]);
      vmap.set(key, id);
    }
    return id;
  };

  // 4) triangoli: foglie (o triangolo intero) con i punti a "T" dei lati inseriti
  const keyB = (b: B) => b[0] + ',' + b[1];
  for (let t = 0; t < nT; t++) {
    const node = inp.paint[t];
    const ls = leaves.get(t);
    const ga = corner(t, 0), gb = corner(t, 1), gc = corner(t, 2);
    // punti dei lati originali provenienti dai vicini
    const extra: B[] = [];
    const sides: [number, number, number, number][] = [[ga, gb, 0, 1], [gb, gc, 1, 2], [gc, ga, 2, 0]];
    for (const [gi, gj, i, j] of sides) {
      const lo = Math.min(gi, gj), hi = Math.max(gi, gj);
      const set = edgePts.get(lo + '_' + hi);
      if (!set) continue;
      for (const wlo of set) {
        const b: B = [0, 0, 0];
        b[i] = gi === lo ? wlo : S - wlo;
        b[j] = S - b[i];
        extra.push(b);
      }
    }
    const fallback = typeof node === 'number' ? node : 'state' in node ? node.state : dominantState(node);
    if (!ls && extra.length === 0) {
      tris.push(ga, gb, gc);
      states.push(fallback);
      continue;
    }
    const list = ls ?? [{ p: [[S, 0, 0], [0, S, 0], [0, 0, S]] as B[], s: fallback }];
    // insieme dei punti del triangolo (vertici delle foglie + punti dei lati)
    const pts = new Map<string, B>();
    for (const l of list) for (const b of l.p) pts.set(keyB(b), b);
    for (const b of extra) pts.set(keyB(b), b);
    const all = [...pts.values()];
    for (const l of list) {
      const poly: B[] = [];
      let sidesWithPts = 0, sideIdx = -1;
      for (let e = 0; e < 3; e++) {
        const p = l.p[e], q = l.p[(e + 1) % 3];
        poly.push(p);
        const dx = q[0] - p[0], dy = q[1] - p[1];
        const len2 = dx * dx + dy * dy;
        const on: { b: B; d: number }[] = [];
        for (const x of all) {
          const ex = x[0] - p[0], ey = x[1] - p[1];
          if (dx * ey - dy * ex !== 0) continue;
          const d = ex * dx + ey * dy;
          if (d > 0 && d < len2) on.push({ b: x, d });
        }
        if (on.length) {
          sidesWithPts++;
          sideIdx = e;
          on.sort((a, b) => a.d - b.d);
          for (const o of on) poly.push(o.b);
        }
      }
      const ids = poly.map((b) => vertexOf(t, b));
      if (sidesWithPts === 0) {
        tris.push(ids[0], ids[1], ids[2]);
        states.push(l.s);
      } else if (sidesWithPts === 1) {
        // ventaglio dal vertice opposto al lato con i punti
        const startIdx = poly.indexOf(l.p[sideIdx]);
        const rot = [...ids.slice(startIdx), ...ids.slice(0, startIdx)]; // [a, m1..mk, b, c]
        const c = rot[rot.length - 1];
        for (let k = 0; k + 1 < rot.length - 1; k++) {
          tris.push(c, rot[k], rot[k + 1]);
          states.push(l.s);
        }
      } else {
        // ventaglio dal baricentro della foglia (vertice nuovo, interno al triangolo)
        const cid = verts.length / 3;
        const c3 = [0, 1, 2].map((k) => (verts[3 * ids[0] + k] + verts[3 * vertexOf(t, l.p[1]) + k] + verts[3 * vertexOf(t, l.p[2]) + k]) / 3);
        verts.push(c3[0], c3[1], c3[2]);
        for (let k = 0; k < ids.length; k++) {
          tris.push(ids[k], ids[(k + 1) % ids.length], cid);
          states.push(l.s);
        }
      }
    }
  }
  return { verts, tris, states, splitTriangles: split, collapsed };
}
