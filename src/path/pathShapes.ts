import type { SurfacePoint, Vec3 } from '../engine/types';
import type { SurfaceQuery } from './surfaceQuery';

/**
 * Percorsi a forma geometrica (cerchio, ellisse) sulla superficie.
 *
 * La forma è definita in un piano (centro, normale, assi u/v, semiassi) e ogni suo
 * punto viene proiettato sulla superficie LUNGO LA NORMALE del piano: visto lungo la
 * normale il contorno è un cerchio/ellisse perfetto anche su superfici irregolari
 * (es. modelli generati con molto rumore), mentre a mano libera il percorso segue
 * ogni piccola irregolarità e il taglio risulta frastagliato.
 */
export interface PathShape {
  center: Vec3;
  normal: Vec3;
  /** asse maggiore (ellisse) / asse di riferimento (cerchio), unitario, nel piano */
  u: Vec3;
  v: Vec3;
  /** semiassi lungo u e v (mm); uguali per il cerchio */
  ra: number;
  rb: number;
  /** numero di punti del contorno (assente = automatico, in base al perimetro) */
  count?: number;
}

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Base ortonormale (u, v) del piano di normale n; u il più possibile vicino a `hint`. */
function basis(n: Vec3, hint?: Vec3): [Vec3, Vec3] {
  let h = hint ?? (Math.abs(n[2]) < 0.9 ? ([0, 0, 1] as Vec3) : ([1, 0, 0] as Vec3));
  let u = sub(h, [n[0] * dot(h, n), n[1] * dot(h, n), n[2] * dot(h, n)]);
  if (Math.hypot(...u) < 1e-6) {
    h = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    u = sub(h, [n[0] * dot(h, n), n[1] * dot(h, n), n[2] * dot(h, n)]);
  }
  u = norm(u);
  return [u, cross(n, u)];
}

/** Autovalori/autovettori di una matrice simmetrica 3×3 (Jacobi), in ordine crescente. */
function eigSym3(m: number[][]): { values: number[]; vectors: Vec3[] } {
  const a = m.map((r) => r.slice());
  const V = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let it = 0; it < 50; it++) {
    let p = 0, q = 1;
    for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) if (Math.abs(a[i][j]) > Math.abs(a[p][q])) (p = i), (q = j);
    if (Math.abs(a[p][q]) < 1e-14) break;
    const th = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]);
    const c = Math.cos(th), s = Math.sin(th);
    for (let k = 0; k < 3; k++) {
      const akp = a[k][p], akq = a[k][q];
      a[k][p] = c * akp - s * akq;
      a[k][q] = s * akp + c * akq;
    }
    for (let k = 0; k < 3; k++) {
      const apk = a[p][k], aqk = a[q][k];
      a[p][k] = c * apk - s * aqk;
      a[q][k] = s * apk + c * aqk;
    }
    for (let k = 0; k < 3; k++) {
      const vkp = V[k][p], vkq = V[k][q];
      V[k][p] = c * vkp - s * vkq;
      V[k][q] = s * vkp + c * vkq;
    }
  }
  const order = [0, 1, 2].sort((i, j) => a[i][i] - a[j][j]);
  return { values: order.map((i) => a[i][i]), vectors: order.map((i) => norm([V[0][i], V[1][i], V[2][i]])) };
}

/** Covarianza dei punti attorno al loro baricentro. */
function covariance(pts: Vec3[]): { mean: Vec3; cov: number[][] } {
  const mean: Vec3 = [0, 0, 0];
  for (const p of pts) for (let c = 0; c < 3; c++) mean[c] += p[c] / pts.length;
  const cov = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (const p of pts) {
    const d = sub(p, mean);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i][j] += (d[i] * d[j]) / pts.length;
  }
  return { mean, cov };
}

/**
 * Proietta un punto del piano sulla superficie lungo ±n: il punto di superficie più
 * vicino al piano su quella retta (null se la retta non incontra la superficie).
 */
export function projectAlong(p: Vec3, n: Vec3, q: SurfaceQuery, maxDist: number): SurfacePoint | null {
  const a = q.raycast(p, n, maxDist);
  const b = q.raycast(p, [-n[0], -n[1], -n[2]], maxDist);
  const da = a ? Math.hypot(...sub(a.position, p)) : Infinity;
  const db = b ? Math.hypot(...sub(b.position, p)) : Infinity;
  const h = da <= db ? a : b;
  return h ? { position: h.position, faceIndex: h.faceIndex } : null;
}

/** Numero di punti di controllo: passo ~4 spigoli medi, da 24 a 160 punti. */
function pointCount(s: PathShape, q: SurfaceQuery): number {
  const perim = Math.PI * (3 * (s.ra + s.rb) - Math.sqrt((3 * s.ra + s.rb) * (s.ra + 3 * s.rb)));
  return Math.max(24, Math.min(160, Math.round(perim / (q.meanEdgeLength * 4))));
}

/** Punti della forma nel piano (prima della proiezione). */
function planePoints(s: PathShape, count: number): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i < count; i++) {
    const t = (2 * Math.PI * i) / count;
    out.push(add(add(s.center, s.u, s.ra * Math.cos(t)), s.v, s.rb * Math.sin(t)));
  }
  return out;
}

/**
 * Percorso chiuso della forma proiettato sulla superficie. I punti che non trovano la
 * superficie vengono scartati; se se ne perdono troppi la forma esce dal modello (null).
 */
export function shapePath(s: PathShape, q: SurfaceQuery, count = s.count ?? pointCount(s, q)): SurfacePoint[] | null {
  const reach = Math.max(s.ra, s.rb) * 1.5 + q.meanEdgeLength * 10;
  const out: SurfacePoint[] = [];
  for (const p of planePoints(s, count)) {
    const h = projectAlong(p, s.normal, q, reach);
    if (h) out.push(h);
  }
  return out.length >= Math.max(3, count * 0.9) ? out : null;
}

/**
 * Cerchio di raggio r attorno a un punto della superficie. Il piano viene adattato
 * alla superficie sotto il cerchio (normale del piano che meglio approssima l'anello
 * proiettato, qualche iterazione), così il contorno non dipende dal singolo triangolo
 * cliccato. `normalHint` orienta la normale (verso l'esterno / l'osservatore).
 */
export function circleAt(center: Vec3, r: number, q: SurfaceQuery, normalHint?: Vec3): PathShape | null {
  const h0 = q.closestPoint(center);
  if (!h0 || !(r > 0)) return null;
  // normale iniziale: quella suggerita (es. verso l'osservatore) o quella del triangolo
  let n = norm(normalHint ?? h0.normal);
  let c: Vec3 = h0.position;
  for (let it = 0; it < 3; it++) {
    const [u, v] = basis(n);
    const ring = shapePath({ center: c, normal: n, u, v, ra: r, rb: r }, q, 24);
    if (!ring) break;
    const pts = ring.map((p) => p.position);
    const { mean, cov } = covariance([...pts, h0.position]);
    let nn = eigSym3(cov).vectors[0];
    if (dot(nn, n) < 0) nn = [-nn[0], -nn[1], -nn[2]];
    n = nn;
    // centro: il punto cliccato riportato sul piano dell'anello
    c = add(h0.position, n, dot(sub(mean, h0.position), n));
  }
  const [u, v] = basis(n);
  return { center: c, normal: n, u, v, ra: r, rb: r };
}

/**
 * Cerchio o ellisse che meglio approssima un percorso chiuso (es. disegnato a mano
 * attorno a un occhio): piano dei minimi quadrati, centro e assi dalla distribuzione
 * dei punti ricampionati a passo costante. `normalHint` orienta la normale.
 */
export function fitShape(points: Vec3[], kind: 'circle' | 'ellipse', normalHint?: Vec3): PathShape | null {
  if (points.length < 5) return null;
  // ricampionamento a passo costante: i tratti disegnati più lentamente non pesano di più
  const loop = [...points, points[0]];
  let total = 0;
  for (let i = 1; i < loop.length; i++) total += Math.hypot(...sub(loop[i], loop[i - 1]));
  if (!(total > 0)) return null;
  const N = 256, step = total / N, pts: Vec3[] = [];
  let seg = 0, acc = 0;
  for (let k = 0; k < N; k++) {
    const target = k * step;
    while (seg < loop.length - 2 && acc + Math.hypot(...sub(loop[seg + 1], loop[seg])) < target) acc += Math.hypot(...sub(loop[seg + 1], loop[seg++]));
    const L = Math.hypot(...sub(loop[seg + 1], loop[seg])) || 1;
    const t = Math.min(1, Math.max(0, (target - acc) / L));
    pts.push(add(loop[seg], sub(loop[seg + 1], loop[seg]), t));
  }
  const { mean, cov } = covariance(pts);
  const { values, vectors } = eigSym3(cov);
  let n = vectors[0];
  if (normalHint && dot(n, normalHint) < 0) n = [-n[0], -n[1], -n[2]];
  // per un'ellisse campionata uniformemente varianza lungo un asse ≈ semiasse²/2
  const a = Math.sqrt(2 * Math.max(values[2], 0)), b = Math.sqrt(2 * Math.max(values[1], 0));
  if (!(a > 0 && b > 0)) return null;
  if (kind === 'circle') {
    // raggio medio delle distanze dal centro nel piano
    let r = 0;
    for (const p of pts) {
      const d = sub(p, mean);
      const dn = dot(d, n);
      r += Math.hypot(d[0] - n[0] * dn, d[1] - n[1] * dn, d[2] - n[2] * dn) / pts.length;
    }
    const [u, v] = basis(n, vectors[2]);
    return { center: mean, normal: n, u, v, ra: r, rb: r };
  }
  const u = vectors[2];
  return { center: mean, normal: n, u, v: cross(n, u), ra: a, rb: b };
}

/**
 * Sposta una forma su un nuovo centro: il piano si riadatta alla superficie nel nuovo punto
 * (come `circleAt`), gli assi mantengono l'orientamento (proiettati sul nuovo piano) e le
 * dimensioni restano quelle della forma.
 */
export function moveShape(s: PathShape, center: Vec3, q: SurfaceQuery): PathShape | null {
  const fit = circleAt(center, (s.ra + s.rb) / 2, q, s.normal);
  if (!fit) return null;
  const n = fit.normal;
  let u = sub(s.u, [n[0] * dot(s.u, n), n[1] * dot(s.u, n), n[2] * dot(s.u, n)]);
  if (Math.hypot(u[0], u[1], u[2]) < 1e-6) u = fit.u;
  u = norm(u);
  return { center: fit.center, normal: n, u, v: cross(n, u), ra: s.ra, rb: s.rb };
}

/** Distanza di un punto dal centro della forma misurata nel suo piano. */
export function planarDistance(s: PathShape, p: Vec3): number {
  const d = sub(p, s.center);
  return Math.hypot(dot(d, s.u), dot(d, s.v));
}

/** Intensità del contorno liscio: numero di armoniche di Fourier conservate. */
export const CONTOUR_LEVELS = { strong: 8, medium: 16, light: 32 } as const;
export type ContourLevel = keyof typeof CONTOUR_LEVELS;

/**
 * Contorno liscio (1.8.0) di un percorso chiuso disegnato a mano: lo stesso principio del
 * Cerchio applicato a una forma qualunque.
 *  1. piano dei minimi quadrati del percorso (normale verso l'osservatore con `normalHint`);
 *  2. ricampionamento a passo costante e coordinate 2D nel piano;
 *  3. filtro passa-basso di Fourier sulla curva chiusa (x + iy): restano le prime `harmonics`
 *     armoniche → la forma generale resta, i dentini dei bozzetti spariscono;
 *  4. ogni punto viene proiettato sulla superficie LUNGO LA NORMALE (non "al punto più
 *     vicino", che su superfici bitorzolute salta di lato a ogni bozzetto).
 * Restituisce null se il percorso non è "a disco" visto lungo la normale (es. un anello
 * attorno a un braccio): curva 2D non semplice, punti che non trovano la superficie o che
 * finiscono su un lato nascosto o lontano dal percorso originale.
 */
export function smoothContour(points: Vec3[], q: SurfaceQuery, normalHint: Vec3 | undefined, harmonics: number = CONTOUR_LEVELS.medium): { points: SurfacePoint[]; normal: Vec3 } | null {
  if (points.length < 5) return null;
  const loop = [...points, points[0]];
  let total = 0;
  for (let i = 1; i < loop.length; i++) total += Math.hypot(...sub(loop[i], loop[i - 1]));
  if (!(total > 0)) return null;
  // 1–2. ricampionamento e piano
  const N = 512, step = total / N, pts: Vec3[] = [];
  let seg = 0, acc = 0;
  for (let k = 0; k < N; k++) {
    const target = k * step;
    while (seg < loop.length - 2 && acc + Math.hypot(...sub(loop[seg + 1], loop[seg])) < target) acc += Math.hypot(...sub(loop[seg + 1], loop[seg++]));
    const L = Math.hypot(...sub(loop[seg + 1], loop[seg])) || 1;
    pts.push(add(loop[seg], sub(loop[seg + 1], loop[seg]), Math.min(1, Math.max(0, (target - acc) / L))));
  }
  const { mean, vectors } = (() => {
    const { mean, cov } = covariance(pts);
    return { mean, vectors: eigSym3(cov).vectors };
  })();
  let n = vectors[0];
  if (normalHint && dot(n, normalHint) < 0) n = [-n[0], -n[1], -n[2]];
  const [u, v] = basis(n, vectors[2]);
  const xy = pts.map((p) => {
    const d = sub(p, mean);
    return [dot(d, u), dot(d, v)] as [number, number];
  });
  // 3. Fourier: coefficienti c_k per |k| ≤ K, ricostruzione su M punti
  const K = Math.max(2, Math.min(harmonics, N / 4));
  const coef: [number, number, number][] = [];
  for (let k = -K; k <= K; k++) {
    let re = 0, im = 0;
    for (let j = 0; j < N; j++) {
      const a = (-2 * Math.PI * k * j) / N, c = Math.cos(a), s = Math.sin(a);
      re += (xy[j][0] * c - xy[j][1] * s) / N;
      im += (xy[j][0] * s + xy[j][1] * c) / N;
    }
    coef.push([k, re, im]);
  }
  const M = Math.max(32, Math.min(240, Math.round(total / (q.meanEdgeLength * 4))));
  const out2: [number, number][] = [];
  for (let j = 0; j < M; j++) {
    let x = 0, y = 0;
    for (const [k, re, im] of coef) {
      const a = (2 * Math.PI * k * j) / M, c = Math.cos(a), s = Math.sin(a);
      x += re * c - im * s;
      y += re * s + im * c;
    }
    out2.push([x, y]);
  }
  if (!isSimple2D(out2)) return null;
  // 4. proiezione lungo la normale: il punto di superficie rivolto verso l'osservatore più
  // vicino al piano; deve restare vicino al percorso originale
  let spread = 0;
  for (const p of pts) spread = Math.max(spread, Math.abs(dot(sub(p, mean), n)));
  const reach = spread + total / Math.PI + q.meanEdgeLength * 10;
  const tol = Math.max(spread * 2, total / (2 * Math.PI) * 0.5, q.meanEdgeLength * 4);
  const out: SurfacePoint[] = [];
  for (const [x, y] of out2) {
    const p = add(add(mean, u, x), v, y);
    let best: { position: Vec3; faceIndex: number } | null = null, bd = Infinity;
    for (const dir of [n, [-n[0], -n[1], -n[2]] as Vec3]) {
      const h = q.raycast(p, dir, reach);
      if (!h || dot(h.normal, n) <= 0) continue; // lato nascosto
      const d = Math.abs(dot(sub(h.position, mean), n));
      if (d < bd) (bd = d), (best = h);
    }
    if (!best || bd > tol) return null;
    out.push({ position: best.position, faceIndex: best.faceIndex });
  }
  return { points: out, normal: n };
}

/** Poligono 2D chiuso senza auto-intersezioni (O(n²), n ≤ 240). */
function isSimple2D(p: [number, number][]): boolean {
  const n = p.length;
  const orient = (a: [number, number], b: [number, number], c: [number, number]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i < n; i++) {
    const a = p[i], b = p[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = p[j], d = p[(j + 1) % n];
      if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) return false;
    }
  }
  return true;
}

/** Forma ruotata di `deg` gradi attorno alla propria normale. */
export function rotateShape(s: PathShape, deg: number): PathShape {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), k = Math.sin(a);
  const u: Vec3 = [s.u[0] * c + s.v[0] * k, s.u[1] * c + s.v[1] * k, s.u[2] * c + s.v[2] * k];
  return { ...s, u, v: cross(s.normal, u) };
}

/** Numero di punti che la forma userebbe in automatico. */
export function autoPointCount(s: PathShape, q: SurfaceQuery): number {
  return pointCount({ ...s, count: undefined }, q);
}

/**
 * Adatta al bordo (1.9.0): ogni punto di un contorno chiuso visto lungo `n` (verso
 * l'osservatore) viene spostato lungo il proprio raggio, tra 0,6 e 1,5 volte la distanza dal
 * centro, sul FONDO DEL SOLCO più marcato (minimo dell'altezza lungo n, tolta la pendenza generale,
 * con la maggiore profondità rispetto ai due lati) oppure, senza solco, sull'attaccatura più concava
 * (massimo della derivata seconda): il bordo di un occhio in rilievo, l'attaccatura di un naso…
 * Dove non c'è un solco evidente il punto resta dov'è. I raggi trovati vengono filtrati con una
 * mediana (5 punti) per non seguire i bozzetti isolati. null se il contorno non è utilizzabile.
 */
export function snapToRim(points: Vec3[], n: Vec3, q: SurfaceQuery): { points: SurfacePoint[]; moved: number } | null {
  const N = points.length;
  if (N < 5) return null;
  const nn = norm(n);
  const c: Vec3 = [0, 0, 0];
  for (const p of points) for (let k = 0; k < 3; k++) c[k] += p[k] / N;
  const flat = (p: Vec3): Vec3 => {
    const d = sub(p, c);
    const h = dot(d, nn);
    return [d[0] - nn[0] * h, d[1] - nn[1] * h, d[2] - nn[2] * h];
  };
  let spread = 0, rMean = 0;
  for (const p of points) {
    spread = Math.max(spread, Math.abs(dot(sub(p, c), nn)));
    rMean += Math.hypot(...flat(p)) / N;
  }
  if (!(rMean > 0)) return null;
  const reach = spread + rMean * 3 + q.meanEdgeLength * 20;
  /** altezza (lungo n) della superficie visibile sopra il punto del piano x */
  const heightAt = (x: Vec3): { h: number; hit: SurfacePoint } | null => {
    const from = add(x, nn, reach);
    const hit = q.raycast(from, [-nn[0], -nn[1], -nn[2]], 2 * reach);
    if (!hit || dot(hit.normal, nn) <= 0) return null;
    return { h: dot(sub(hit.position, c), nn), hit: { position: hit.position, faceIndex: hit.faceIndex } };
  };
  const S = 48;
  const radii: number[] = [];
  const dirs: Vec3[] = [];
  let moved = 0;
  for (const p of points) {
    const f = flat(p);
    const rho = Math.hypot(...f);
    const rHat = rho > 1e-9 ? norm(f) : ([0, 0, 0] as Vec3);
    dirs.push(rHat);
    if (rho < 1e-9) {
      radii.push(rho);
      continue;
    }
    const t0 = 0.6 * rho, t1 = 1.5 * rho, dt = (t1 - t0) / (S - 1);
    const hs: number[] = [];
    for (let i = 0; i < S; i++) {
      const r = heightAt(add(c, rHat, t0 + i * dt));
      hs.push(r ? r.h : NaN);
    }
    // media mobile a 3 per non seguire i singoli triangoli
    const sm = hs.map((h, i) => (i === 0 || i === S - 1 ? h : (hs[i - 1] + h + hs[i + 1]) / 3));
    // 1) fondo di una valle: minimo dell'altezza tolta la pendenza generale (retta dei minimi
    //    quadrati), scelto per "profondità" rispetto ai massimi ai due lati
    let sx = 0, sy = 0, sxx = 0, sxy = 0, cnt = 0;
    sm.forEach((h, i) => {
      if (!Number.isFinite(h)) return;
      sx += i; sy += h; sxx += i * i; sxy += i * h; cnt++;
    });
    const den = cnt * sxx - sx * sx;
    const slope = den ? (cnt * sxy - sx * sy) / den : 0, icpt = cnt ? (sy - slope * sx) / cnt : 0;
    const res = sm.map((h, i) => h - (icpt + slope * i));
    let best = -1, bestProm = Math.max(0.03 * rho, q.meanEdgeLength * 0.5);
    for (let i = 2; i < S - 2; i++) {
      if (!Number.isFinite(res[i]) || res[i] > res[i - 1] || res[i] > res[i + 1]) continue;
      let lm = -Infinity, rm = -Infinity;
      for (let j = 0; j < i; j++) if (Number.isFinite(res[j])) lm = Math.max(lm, res[j]);
      for (let j = i + 1; j < S; j++) if (Number.isFinite(res[j])) rm = Math.max(rm, res[j]);
      const prom = Math.min(lm, rm) - res[i];
      if (prom > bestProm) (bestProm = prom), (best = i);
    }
    // 2) senza valle: attaccatura concava (massimo della derivata seconda)
    if (best < 0) {
      let bestK = 0.25 / rho;
      for (let i = 2; i < S - 2; i++) {
        const k = (sm[i - 1] - 2 * sm[i] + sm[i + 1]) / (dt * dt);
        if (Number.isFinite(k) && k > bestK) (bestK = k), (best = i);
      }
    }
    if (best >= 0) {
      radii.push(t0 + best * dt);
      moved++;
    } else radii.push(rho);
  }
  // mediana circolare a 5
  const med = radii.map((_, i) => {
    const w = [-2, -1, 0, 1, 2].map((o) => radii[(i + o + N) % N]).sort((a, b) => a - b);
    return w[2];
  });
  const out: SurfacePoint[] = [];
  for (let i = 0; i < N; i++) {
    const r = heightAt(add(c, dirs[i], med[i]));
    if (!r) return null;
    out.push(r.hit);
  }
  return { points: out, moved };
}
