import type { SurfacePoint, Vec3 } from '../engine/types';
import { dist, lerp } from '../engine/vec';
import type { SurfaceQuery } from './surfaceQuery';

/**
 * Operazioni sul percorso di controllo (lista di punti di superficie).
 * Tutte le operazioni riproiettano i punti sulla superficie: il percorso resta
 * sempre associato alla geometria 3D (posizione + faccia), mai allo schermo.
 */

/**
 * Densifica il percorso: suddivide ricorsivamente ogni tratto proiettandone il
 * punto medio sulla superficie, finché i tratti sono più corti di `targetLen`.
 * Il risultato è la polilinea che viene mostrata in anteprima e inviata al motore.
 */
export function densifyPath(ctrl: SurfacePoint[], closed: boolean, q: SurfaceQuery, targetLen = q.meanEdgeLength * 1.5, along?: Vec3 | 'segment'): SurfacePoint[] {
  const out: SurfacePoint[] = [];
  const n = ctrl.length;
  const segs = closed ? n : n - 1;
  // 'segment': ogni tratto ha la sua direzione fissa (media delle normali agli estremi, resa
  // perpendicolare al tratto) → il tratto è la sezione della superficie con un piano che passa
  // per i due punti: segue i punti scelti invece di "saltare" da un triangolo all'altro
  let segDir: Vec3 | undefined = along === 'segment' ? undefined : along;
  // punto messo a mano: direzione della vista con cui è stato scelto → il tratto è dritto sullo schermo
  let fromView = false;
  // punto messo a mano con la posizione dell'occhio: il tratto è ciò che si vede sotto la linea
  // dritta tra i due clic (raggio dall'occhio attraverso il punto della corda)
  let eye: Vec3 | undefined;
  const rec = (a: SurfacePoint, b: SurfacePoint, depth: number) => {
    if (depth > 14 || dist(a.position, b.position) <= targetLen) {
      out.push(b);
      return;
    }
    // con `along` (contorni proiettati: cerchio, contorno liscio) il punto medio è proiettato
    // lungo quella direzione: niente salti laterali sui bozzetti della superficie
    const mid = lerp(a.position, b.position, 0.5);
    const ab = dist(a.position, b.position);
    const L = ab + q.meanEdgeLength * 4;
    // vista: il raggio parte appena davanti al tratto (metà corda + margine), non da lontano;
    // partendo da L un'altra parte del modello davanti alla zona (l'altra gamba, un braccio)
    // veniva presa per prima e la linea saltava da una parte all'altra dell'oggetto
    const R = ab * 0.5 + q.meanEdgeLength * 2;
    const m = eye ? eyeHit(eye, mid, q, R) : (segDir && (fromView ? frontHit(mid, segDir, q, R) : alongHit(mid, segDir, q, L))) || q.closestPoint(mid);
    if (!m) {
      out.push(b);
      return;
    }
    const mp: SurfacePoint = { position: m.position, faceIndex: m.faceIndex };
    rec(a, mp, depth + 1);
    rec(mp, b, depth + 1);
  };
  if (n === 0) return out;
  out.push(ctrl[0]);
  for (let i = 0; i < segs; i++) {
    const a = ctrl[i], b = ctrl[(i + 1) % n];
    if (along === 'segment') {
      const ea = (a as ViewPoint).eye, eb = (b as ViewPoint).eye;
      // punti messi da viste diverse (si è girato il modello, es. anello attorno a un braccio):
      // il primo può non essere visibile dall'occhio del secondo → il tratto gira attorno alla
      // superficie con la sezione piana tra i due punti, non con la vista
      const mixed = !!ea && !!eb && dist(ea, eb) > 0.05 * dist(eb, b.position);
      eye = mixed ? undefined : eb ?? ea;
      const v = mixed ? undefined : (b as ViewPoint).view ?? (a as ViewPoint).view;
      fromView = !!v;
      segDir = v ? perpTo(v, a, b) : chordNormal(a, b, q);
    }
    rec(a, b, 0);
  }
  if (closed) out.pop(); // l'ultimo coincide con il primo
  return out;
}

/** Punto di controllo con la direzione della vista (verso l'osservatore) di quando è stato messo. */
export type ViewPoint = SurfacePoint & { view?: Vec3; /** posizione dell'occhio (camera) al clic, spazio locale */ eye?: Vec3 };

/**
 * Punto visibile dall'occhio in direzione di p (p = punto della corda tra due clic): il primo
 * incontro del raggio occhio→p, cioè ciò che si vede sullo schermo in quel pixel. Se il primo
 * incontro è lontano dal tratto (qualcosa davanti alla zona, es. un braccio) si riparte appena
 * prima di p lungo lo stesso raggio; se ancora niente, il punto più vicino.
 */
function eyeHit(eye: Vec3, p: Vec3, q: SurfaceQuery, reach: number): SurfacePoint | null {
  const d: Vec3 = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]];
  const l = Math.hypot(d[0], d[1], d[2]);
  if (l > 0) {
    const u: Vec3 = [d[0] / l, d[1] / l, d[2] / l];
    const h = q.raycast(eye, u, l + reach * 2);
    if (h && dist(h.position, p) <= reach) return { position: h.position, faceIndex: h.faceIndex };
    const s = Math.min(reach, l);
    const o: Vec3 = [p[0] - u[0] * s, p[1] - u[1] * s, p[2] - u[2] * s];
    const h2 = q.raycast(o, u, s + reach);
    if (h2) return { position: h2.position, faceIndex: h2.faceIndex };
  }
  const c = q.closestPoint(p);
  return c ? { position: c.position, faceIndex: c.faceIndex } : null;
}

/** `v` senza la componente lungo il tratto a→b (unitario), undefined se quasi parallelo. */
function perpTo(v: Vec3, a: SurfacePoint, b: SurfacePoint): Vec3 | undefined {
  const n: Vec3 = [v[0], v[1], v[2]];
  const L = dist(a.position, b.position);
  if (L > 0) {
    const t: Vec3 = [(b.position[0] - a.position[0]) / L, (b.position[1] - a.position[1]) / L, (b.position[2] - a.position[2]) / L];
    const k = n[0] * t[0] + n[1] * t[1] + n[2] * t[2];
    n[0] -= k * t[0];
    n[1] -= k * t[1];
    n[2] -= k * t[2];
  }
  const l = Math.hypot(n[0], n[1], n[2]);
  return l > 0.2 ? [n[0] / l, n[1] / l, n[2] / l] : undefined;
}

/**
 * Punto VISIBILE dall'osservatore sulla retta per p lungo dir: il raggio parte dal lato
 * dell'osservatore e si prende la prima superficie incontrata (come il clic sullo schermo).
 */
function frontHit(p: Vec3, dir: Vec3, q: SurfaceQuery, reach: number): SurfacePoint | null {
  const o: Vec3 = [p[0] + dir[0] * reach, p[1] + dir[1] * reach, p[2] + dir[2] * reach];
  const h = q.raycast(o, [-dir[0], -dir[1], -dir[2]], reach * 2);
  return h ? { position: h.position, faceIndex: h.faceIndex } : null;
}

/** Direzione di proiezione di un tratto: normali medie agli estremi, senza la componente lungo il tratto. */
function chordNormal(a: SurfacePoint, b: SurfacePoint, q: SurfaceQuery): Vec3 | undefined {
  const na = q.closestPoint(a.position)?.normal;
  const nb = q.closestPoint(b.position)?.normal;
  if (!na || !nb) return undefined;
  const n: Vec3 = [na[0] + nb[0], na[1] + nb[1], na[2] + nb[2]];
  const L = dist(a.position, b.position);
  if (L > 0) {
    const t: Vec3 = [(b.position[0] - a.position[0]) / L, (b.position[1] - a.position[1]) / L, (b.position[2] - a.position[2]) / L];
    const k = n[0] * t[0] + n[1] * t[1] + n[2] * t[2];
    n[0] -= k * t[0];
    n[1] -= k * t[1];
    n[2] -= k * t[2];
  }
  const l = Math.hypot(n[0], n[1], n[2]);
  // spigolo vivo (normali opposte): si torna al punto più vicino
  return l > 0.2 ? [n[0] / l, n[1] / l, n[2] / l] : undefined;
}

/** Punto di superficie lungo ±dir più vicino a p (null se nessuno entro maxDist). */
function alongHit(p: Vec3, dir: Vec3, q: SurfaceQuery, maxDist: number): SurfacePoint | null {
  const a = q.raycast(p, dir, maxDist);
  const b = q.raycast(p, [-dir[0], -dir[1], -dir[2]], maxDist);
  const da = a ? dist(a.position, p) : Infinity;
  const db = b ? dist(b.position, p) : Infinity;
  const h = da <= db ? a : b;
  return h ? { position: h.position, faceIndex: h.faceIndex } : null;
}

/**
 * Levigatura di Taubin (λ/μ) dei punti di controllo + riproiezione sulla superficie.
 * Taubin evita il "restringimento" tipico del laplaciano semplice: il percorso
 * attorno alla spalla non collassa verso il centro.
 * Su percorso aperto gli estremi restano fissi.
 */
export function smoothPath(ctrl: SurfacePoint[], closed: boolean, q: SurfaceQuery, iterations = 4, lambda = 0.5, mu = -0.53): SurfacePoint[] {
  let pts: Vec3[] = ctrl.map((p) => p.position);
  const n = pts.length;
  if (n < 3) return ctrl;
  const step = (k: number) => {
    const next: Vec3[] = pts.map((p) => [...p] as Vec3);
    for (let i = 0; i < n; i++) {
      if (!closed && (i === 0 || i === n - 1)) continue;
      const a = pts[(i - 1 + n) % n];
      const b = pts[(i + 1) % n];
      const p = pts[i];
      for (let c = 0; c < 3; c++) next[i][c] = p[c] + k * ((a[c] + b[c]) / 2 - p[c]);
    }
    pts = next;
  };
  for (let it = 0; it < iterations; it++) {
    step(lambda);
    step(mu);
  }
  return pts.map((p, i) => {
    if (!closed && (i === 0 || i === n - 1)) return ctrl[i];
    const h = q.closestPoint(p);
    return h ? { position: h.position, faceIndex: h.faceIndex } : ctrl[i];
  });
}

/** Ricampiona i punti di controllo a passo costante lungo il percorso (proiettati sulla superficie). */
export function resamplePath(ctrl: SurfacePoint[], closed: boolean, q: SurfaceQuery, spacing: number): SurfacePoint[] {
  const dense = densifyPath(ctrl, closed, q, spacing / 4);
  if (dense.length < 2) return ctrl;
  const pts = dense.map((p) => p.position);
  if (closed) pts.push(pts[0]);
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += dist(pts[i - 1], pts[i]);
  const count = Math.max(closed ? 3 : 2, Math.round(total / spacing));
  const stepLen = total / (closed ? count : count - 1);
  const out: SurfacePoint[] = [];
  let acc = 0;
  let seg = 0;
  for (let k = 0; k < count; k++) {
    const target = k * stepLen;
    while (seg < pts.length - 2 && acc + dist(pts[seg], pts[seg + 1]) < target) {
      acc += dist(pts[seg], pts[seg + 1]);
      seg++;
    }
    const L = dist(pts[seg], pts[seg + 1]) || 1;
    const p = lerp(pts[seg], pts[seg + 1], Math.min(1, Math.max(0, (target - acc) / L)));
    const h = q.closestPoint(p);
    if (h) out.push({ position: h.position, faceIndex: h.faceIndex });
  }
  return out;
}
