import { DynamicMesh } from './dynamicMesh';
import { CutError, type SurfacePoint, type Vec3 } from './types';
import { add, cross, dist, dot, length, lerp, normalize, sub } from './vec';

/**
 * Incisione del percorso chiuso nella mesh ("path embedding").
 *
 * Input: punti di superficie (posizione + faccia) in ordine, percorso chiuso.
 * Output: ciclo di vertici della mesh in cui ogni coppia consecutiva è uno
 * spigolo reale. È il prerequisito per separare topologicamente la superficie.
 *
 * Algoritmo per ogni tratto u→w (vedi docs/GEOMETRY-ENGINE.md §3):
 *  1. "Plane walk": si interseca la superficie con il piano che contiene u, w e la
 *     normale media della superficie. Si cammina di faccia in faccia lungo la curva
 *     di intersezione, spezzando gli spigoli attraversati (i nuovi vertici giacciono
 *     esattamente sulla superficie originale). La curva risultante aderisce alla
 *     superficie ed è la "sezione normale" tra i due punti.
 *  2. Fallback: se il piano non porta a w (zone molto curve/degeneri), percorso più
 *     breve sugli spigoli esistenti (Dijkstra). Il fallback è contato nel report.
 */
export interface EmbedResult {
  loop: number[];
  fallbackSegments: number;
  splitEdges: number;
  insertedControlVertices: number;
}

export function embedClosedPath(mesh: DynamicMesh, points: SurfacePoint[]): EmbedResult {
  if (points.length < 3) throw new CutError('PATH_TOO_SHORT', 'Il percorso deve avere almeno 3 punti.');
  const v0 = mesh.nV;
  const ctrl: number[] = [];
  for (const p of points) {
    const v = mesh.insertSurfacePoint(p.faceIndex, p.position);
    if (ctrl.length === 0 || ctrl[ctrl.length - 1] !== v) ctrl.push(v);
  }
  while (ctrl.length > 1 && ctrl[0] === ctrl[ctrl.length - 1]) ctrl.pop();
  if (ctrl.length < 3) {
    throw new CutError('PATH_TOO_SHORT', 'Dopo la proiezione sulla mesh il percorso ha meno di 3 punti distinti.');
  }
  const seen = new Set<number>();
  for (const v of ctrl) {
    if (seen.has(v)) {
      throw new CutError('PATH_SELF_INTERSECTION', 'Il percorso passa due volte per lo stesso punto della superficie.', mesh.p(v));
    }
    seen.add(v);
  }
  const insertedControlVertices = mesh.nV - v0;

  const used = new Set<number>(ctrl);
  const loopEdges = new Set<string>();
  const ek = (a: number, b: number) => (a < b ? a + ':' + b : b + ':' + a);
  const loop: number[] = [ctrl[0]];
  let fallbackSegments = 0;
  const nBefore = mesh.nV;

  for (let i = 0; i < ctrl.length; i++) {
    const u = ctrl[i];
    const w = ctrl[(i + 1) % ctrl.length];
    let seg = planeWalk(mesh, u, w, used, loopEdges, ek);
    if (!seg) {
      fallbackSegments++;
      const avoid = new Set(used);
      avoid.delete(u);
      avoid.delete(w);
      seg = dijkstra(mesh, u, w, avoid);
      if (!seg) {
        throw new CutError(
          'PATH_EMBED_FAILED',
          'Impossibile collegare due punti consecutivi del percorso sulla superficie (zona non connessa o percorso che si chiude su se stesso).',
          mesh.p(u),
        );
      }
    }
    let prev = u;
    for (const v of seg) {
      loopEdges.add(ek(prev, v));
      prev = v;
      if (v !== w) used.add(v);
      if (i === ctrl.length - 1 && v === ctrl[0]) break;
      loop.push(v);
    }
  }
  // ultimo elemento == ctrl[0]? (non dovrebbe, lo escludiamo sopra)
  if (loop[loop.length - 1] === loop[0]) loop.pop();

  const check = new Set<number>();
  for (const v of loop) {
    if (check.has(v)) {
      throw new CutError('PATH_SELF_INTERSECTION', 'Il percorso inciso si auto-interseca.', mesh.p(v));
    }
    check.add(v);
  }
  for (let i = 0; i < loop.length; i++) {
    if (!mesh.hasEdge(loop[i], loop[(i + 1) % loop.length])) {
      throw new CutError('PATH_EMBED_FAILED', 'Errore interno: il ciclo inciso non è formato da spigoli della mesh.', mesh.p(loop[i]));
    }
  }
  return { loop, fallbackSegments, splitEdges: mesh.nV - nBefore, insertedControlVertices };
}

type Candidate = { kind: 'v'; v: number; prog: number } | { kind: 'e'; a: number; b: number; t: number; x: Vec3; prog: number };

function planeWalk(
  mesh: DynamicMesh,
  u: number,
  w: number,
  used: Set<number>,
  loopEdges: Set<string>,
  ek: (a: number, b: number) => string,
): number[] | null {
  const Pu = mesh.p(u);
  const Pw = mesh.p(w);
  const D = sub(Pw, Pu);
  const len = length(D);
  if (len === 0) return [w];
  const Dn: Vec3 = [D[0] / len, D[1] / len, D[2] / len];
  const navg = normalize(add(mesh.vertexNormal(u), mesh.vertexNormal(w)));
  let N = cross(D, navg);
  if (length(N) < 1e-9 * len) return null;
  N = normalize(N);
  const eps = 1e-9 * len;
  const sd = (v: number) => dot(N, sub(mesh.p(v), Pu));
  const progOf = (x: Vec3) => dot(sub(x, Pu), Dn);

  const path: number[] = [];
  const visited = new Set<number>([u]);
  let cur = u;
  let curProg = 0;
  const minStep = 1e-7 * len;
  for (let step = 0; step < 100000; step++) {
    if (mesh.hasEdge(cur, w)) {
      if (loopEdges.has(ek(cur, w))) return null;
      path.push(w);
      return path;
    }
    let best: Candidate | null = null;
    for (const f of mesh.vf[cur]) {
      const t = mesh.face(f);
      const k = t.indexOf(cur);
      const a = t[(k + 1) % 3];
      const b = t[(k + 2) % 3];
      const sa = sd(a);
      const sb = sd(b);
      for (const [x, sx] of [[a, sa], [b, sb]] as const) {
        if (Math.abs(sx) <= eps && !visited.has(x) && (x === w || !used.has(x))) {
          const pr = progOf(mesh.p(x));
          if (pr > curProg + minStep && (!best || pr > best.prog)) best = { kind: 'v', v: x, prog: pr };
        }
      }
      if ((sa > eps && sb < -eps) || (sa < -eps && sb > eps)) {
        const tt = sa / (sa - sb);
        const X = lerp(mesh.p(a), mesh.p(b), tt);
        const pr = progOf(X);
        if (pr > curProg + minStep && (!best || pr > best.prog)) best = { kind: 'e', a, b, t: tt, x: X, prog: pr };
      }
    }
    if (!best) return null;
    if (best.prog > len * 1.05 + eps) return null; // ha superato w senza raggiungerlo
    let next: number;
    if (best.kind === 'v') {
      next = best.v;
    } else {
      const { a, b, t, x } = best;
      // attraversare uno spigolo già inciso = il percorso si incrocia
      if (loopEdges.has(ek(a, b))) return null;
      // snap a un estremo se l'attraversamento cade praticamente sul vertice
      // (evita triangoli degeneri); lo scostamento dal piano è < 0.1% dello spigolo
      const snap = 1e-3;
      if (t < snap && !visited.has(a) && (a === w || !used.has(a))) next = a;
      else if (1 - t < snap && !visited.has(b) && (b === w || !used.has(b))) next = b;
      else next = mesh.splitEdge(a, b, x);
    }
    // vertice già appartenente al percorso: il percorso si toccherebbe
    if (next !== w && used.has(next)) return null;
    // lo spigolo (cur,next) non deve essere già nel ciclo
    if (loopEdges.has(ek(cur, next))) return null;
    path.push(next);
    visited.add(next);
    cur = next;
    curProg = best.prog;
    if (cur === w) return path;
  }
  return null;
}

/** Percorso minimo sugli spigoli (fallback). */
function dijkstra(mesh: DynamicMesh, s: number, t: number, avoid: Set<number>): number[] | null {
  const distMap = new Map<number, number>([[s, 0]]);
  const prev = new Map<number, number>();
  const heap: [number, number][] = [[0, s]];
  const push = (item: [number, number]) => {
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0) {
      const pIdx = (i - 1) >> 1;
      if (heap[pIdx][0] <= heap[i][0]) break;
      [heap[pIdx], heap[i]] = [heap[i], heap[pIdx]];
      i = pIdx;
    }
  };
  const pop = (): [number, number] => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  let expanded = 0;
  while (heap.length) {
    const [d, v] = pop();
    if (d > (distMap.get(v) ?? Infinity)) continue;
    if (v === t) break;
    if (++expanded > 500000) return null;
    const pv = mesh.p(v);
    for (const n of mesh.neighbors(v)) {
      if (avoid.has(n)) continue;
      const nd = d + dist(pv, mesh.p(n));
      if (nd < (distMap.get(n) ?? Infinity)) {
        distMap.set(n, nd);
        prev.set(n, v);
        push([nd, n]);
      }
    }
  }
  if (!prev.has(t)) return null;
  const path: number[] = [];
  for (let v = t; v !== s; v = prev.get(v)!) path.push(v);
  return path.reverse();
}
