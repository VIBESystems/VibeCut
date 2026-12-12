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
export function densifyPath(ctrl: SurfacePoint[], closed: boolean, q: SurfaceQuery, targetLen = q.meanEdgeLength * 1.5, along?: Vec3): SurfacePoint[] {
  const out: SurfacePoint[] = [];
  const n = ctrl.length;
  const segs = closed ? n : n - 1;
  const rec = (a: SurfacePoint, b: SurfacePoint, depth: number) => {
    if (depth > 14 || dist(a.position, b.position) <= targetLen) {
      out.push(b);
      return;
    }
    // con `along` (contorni proiettati: cerchio, contorno liscio) il punto medio è proiettato
    // lungo quella direzione: niente salti laterali sui bozzetti della superficie
    const mid = lerp(a.position, b.position, 0.5);
    const m = (along && alongHit(mid, along, q, dist(a.position, b.position) + q.meanEdgeLength * 4)) || q.closestPoint(mid);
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
  for (let i = 0; i < segs; i++) rec(ctrl[i], ctrl[(i + 1) % n], 0);
  if (closed) out.pop(); // l'ultimo coincide con il primo
  return out;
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
