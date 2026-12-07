import type { Vec3 } from './types';
import { anyPerpendicular, cross, normalize } from './vec';

/**
 * Posizionamento automatico degli incastri sulla faccia di taglio (Fase 6).
 *
 * La faccia (triangoli nello spazio della mesh) viene proiettata sul piano
 * perpendicolare all'asse di inserimento. Si campionano punti interni, si tiene
 * conto della distanza dal bordo (spigoli con un solo triangolo) e si scelgono gli
 * incastri con il campionamento del punto più lontano: il primo è il punto più
 * distante dal bordo, i successivi massimizzano la distanza dagli incastri già scelti.
 */
export interface FaceMesh {
  positions: number[];
  indices: number[];
}

export interface PlacementResult {
  points: Vec3[];
  /** distanza dal bordo di ogni punto (mm) */
  clearance: number[];
  warnings: string[];
}

interface Frame {
  o: Vec3;
  e1: Vec3;
  e2: Vec3;
  n: Vec3;
}

const to2 = (f: Frame, p: Vec3): [number, number] => {
  const d = [p[0] - f.o[0], p[1] - f.o[1], p[2] - f.o[2]];
  return [d[0] * f.e1[0] + d[1] * f.e1[1] + d[2] * f.e1[2], d[0] * f.e2[0] + d[1] * f.e2[1] + d[2] * f.e2[2]];
};

function boundarySegments(face: FaceMesh): [number, number][] {
  const cnt = new Map<string, [number, number, number]>();
  const I = face.indices;
  for (let f = 0; f < I.length; f += 3) {
    for (let k = 0; k < 3; k++) {
      const a = I[f + k], b = I[f + ((k + 1) % 3)];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      const e = cnt.get(key);
      if (e) e[2]++;
      else cnt.set(key, [a, b, 1]);
    }
  }
  return [...cnt.values()].filter((e) => e[2] === 1).map((e) => [e[0], e[1]]);
}

class Face2D {
  tris: { a: [number, number]; b: [number, number]; c: [number, number]; pa: Vec3; pb: Vec3; pc: Vec3 }[] = [];
  segs: [number, number, number, number][] = [];
  min = [Infinity, Infinity];
  max = [-Infinity, -Infinity];
  area = 0;
  private grid: number[][] = [];
  private G = 48;
  constructor(face: FaceMesh, f: Frame) {
    const P = face.positions;
    const v = (i: number): Vec3 => [P[3 * i], P[3 * i + 1], P[3 * i + 2]];
    for (let t = 0; t < face.indices.length; t += 3) {
      const pa = v(face.indices[t]), pb = v(face.indices[t + 1]), pc = v(face.indices[t + 2]);
      const a = to2(f, pa), b = to2(f, pb), c = to2(f, pc);
      this.tris.push({ a, b, c, pa, pb, pc });
      this.area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
      for (const q of [a, b, c]) for (let k = 0; k < 2; k++) {
        this.min[k] = Math.min(this.min[k], q[k]);
        this.max[k] = Math.max(this.max[k], q[k]);
      }
    }
    // griglia di accelerazione: per cella, i triangoli che la toccano (bounding box)
    const G = this.G;
    this.grid = Array.from({ length: G * G }, () => []);
    const sx = (this.max[0] - this.min[0]) / G || 1, sy = (this.max[1] - this.min[1]) / G || 1;
    this.tris.forEach((t, i) => {
      const x0 = Math.max(0, Math.floor((Math.min(t.a[0], t.b[0], t.c[0]) - this.min[0]) / sx));
      const x1 = Math.min(G - 1, Math.floor((Math.max(t.a[0], t.b[0], t.c[0]) - this.min[0]) / sx));
      const y0 = Math.max(0, Math.floor((Math.min(t.a[1], t.b[1], t.c[1]) - this.min[1]) / sy));
      const y1 = Math.min(G - 1, Math.floor((Math.max(t.a[1], t.b[1], t.c[1]) - this.min[1]) / sy));
      for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) this.grid[gx * G + gy].push(i);
    });
    for (const [ia, ib] of boundarySegments(face)) {
      const a = to2(f, v(ia)), b = to2(f, v(ib));
      this.segs.push([a[0], a[1], b[0], b[1]]);
    }
  }
  /** punto 3D sulla faccia sopra il punto 2D, o null se esterno */
  lift(x: number, y: number): Vec3 | null {
    const G = this.G;
    const gx = Math.floor(((x - this.min[0]) / (this.max[0] - this.min[0] || 1)) * G);
    const gy = Math.floor(((y - this.min[1]) / (this.max[1] - this.min[1] || 1)) * G);
    if (gx < 0 || gy < 0 || gx >= G || gy >= G) return null;
    for (const ti of this.grid[gx * G + gy]) {
      const t = this.tris[ti];
      const { a, b, c } = t;
      const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
      if (Math.abs(d) < 1e-18) continue;
      const l1 = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / d;
      const l2 = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / d;
      const l3 = 1 - l1 - l2;
      if (l1 >= -1e-9 && l2 >= -1e-9 && l3 >= -1e-9) {
        return [l1 * t.pa[0] + l2 * t.pb[0] + l3 * t.pc[0], l1 * t.pa[1] + l2 * t.pb[1] + l3 * t.pc[1], l1 * t.pa[2] + l2 * t.pb[2] + l3 * t.pc[2]];
      }
    }
    return null;
  }
  boundaryDistance(x: number, y: number): number {
    let d = Infinity;
    for (const [ax, ay, bx, by] of this.segs) {
      const dx = bx - ax, dy = by - ay;
      const L = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L));
      d = Math.min(d, Math.hypot(x - ax - dx * t, y - ay - dy * t));
    }
    return d;
  }
}

export function faceFrame(face: FaceMesh, axis: Vec3): Frame {
  const n = normalize(axis);
  const e1 = anyPerpendicular(n);
  const e2 = cross(n, e1);
  const P = face.positions;
  const o: Vec3 = [0, 0, 0];
  const nv = P.length / 3;
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) o[k] += P[i + k] / nv;
  return { o, e1, e2, n };
}

/** Distanza dal bordo della faccia di un punto (proiettato sul piano dell'incastro). */
export function clearanceAt(face: FaceMesh, axis: Vec3, p: Vec3): number {
  const f = faceFrame(face, axis);
  const F = new Face2D(face, f);
  const q = to2(f, p);
  const onFace = F.lift(q[0], q[1]);
  if (!onFace) return 0;
  // il punto deve stare SULLA faccia, non solo proiettarsi dentro il suo contorno
  const tol = Math.sqrt(F.area) * 0.01 + 1e-3;
  if (Math.hypot(onFace[0] - p[0], onFace[1] - p[1], onFace[2] - p[2]) > tol) return 0;
  return F.boundaryDistance(q[0], q[1]);
}

/**
 * @param minClearance distanza minima dal bordo del CENTRO dell'incastro
 *   (= distanza dai bordi richiesta + raggio d'ingombro del foro)
 * @param minSpacing distanza minima tra i centri di due incastri
 * @param partnerFace faccia della parte compagna: se fornita, i punti devono
 *   trovarsi anche dentro di essa (con la stessa distanza dal bordo)
 */
export function autoPlace(face: FaceMesh, axis: Vec3, count: number, minClearance: number, minSpacing: number, partnerFace?: FaceMesh): PlacementResult {
  const f = faceFrame(face, axis);
  const F = new Face2D(face, f);
  const G = partnerFace ? new Face2D(partnerFace, f) : null;
  const warnings: string[] = [];
  const step = Math.max(Math.sqrt(F.area / 2500), 1e-3);
  const cand: { p: Vec3; x: number; y: number; clr: number }[] = [];
  for (let x = F.min[0] + step / 2; x < F.max[0]; x += step) {
    for (let y = F.min[1] + step / 2; y < F.max[1]; y += step) {
      const p = F.lift(x, y);
      if (!p) continue;
      let clr = F.boundaryDistance(x, y);
      if (G) {
        if (!G.lift(x, y)) continue;
        clr = Math.min(clr, G.boundaryDistance(x, y));
      }
      if (clr >= minClearance) cand.push({ p, x, y, clr });
    }
  }
  if (!cand.length) {
    warnings.push(`Nessuna posizione sulla faccia di taglio rispetta la distanza dal bordo richiesta (${minClearance.toFixed(2)} mm dal centro): ridurre il diametro o la distanza dai bordi.`);
    return { points: [], clearance: [], warnings };
  }
  const chosen: typeof cand = [];
  // primo: il più lontano dal bordo
  chosen.push(cand.reduce((a, b) => (b.clr > a.clr ? b : a)));
  while (chosen.length < count) {
    let best: (typeof cand)[number] | null = null;
    let bestD = -1;
    for (const c of cand) {
      let d = Infinity;
      for (const q of chosen) d = Math.min(d, Math.hypot(c.x - q.x, c.y - q.y));
      if (d >= minSpacing && d > bestD) {
        bestD = d;
        best = c;
      }
    }
    if (!best) break;
    chosen.push(best);
  }
  if (chosen.length < count) warnings.push(`Spazio sufficiente solo per ${chosen.length} incastri su ${count} con le distanze richieste.`);
  return { points: chosen.map((c) => c.p), clearance: chosen.map((c) => c.clr), warnings };
}

export interface LayoutOptions {
  /** numero di incastri, o 'auto' (in base alla lunghezza utile della faccia, 1–3) */
  count: number | 'auto';
  /** direzione lungo cui allinearli (spazio della mesh); null = lato più lungo della faccia */
  direction?: Vec3 | null;
  minClearance: number;
  minSpacing: number;
  partnerFace?: FaceMesh;
  /** verifica facoltativa che l'incastro nel punto stia dentro il pezzo (sede e radice non escono) */
  fits?: (p: Vec3) => boolean;
}

export interface LayoutResult extends PlacementResult {
  /** numero scelto (utile con 'auto') */
  count: number;
  /** direzione di allineamento usata (spazio della mesh) */
  direction: Vec3;
  /** lunghezza utile della faccia lungo la direzione (mm) */
  usableLength: number;
}

/**
 * Disposizione automatica (1.2.0): gli incastri vengono allineati lungo la faccia di
 * taglio — sul lato più lungo della faccia (analisi delle direzioni principali) o in
 * una direzione scelta — e distribuiti in modo uniforme sulla lunghezza utile
 * (punti abbastanza lontani dal bordo, anche sulla faccia della parte compagna).
 * L'asse di inserimento resta quello richiesto (normale della faccia di taglio).
 */
export function autoLayout(face: FaceMesh, axis: Vec3, o: LayoutOptions): LayoutResult {
  const f = faceFrame(face, axis);
  const F = new Face2D(face, f);
  const G = o.partnerFace ? new Face2D(o.partnerFace, f) : null;
  const warnings: string[] = [];
  const step = Math.max(Math.sqrt(F.area / 4000), 1e-3);
  const cand: { p: Vec3; x: number; y: number; clr: number }[] = [];
  for (let x = F.min[0] + step / 2; x < F.max[0]; x += step) {
    for (let y = F.min[1] + step / 2; y < F.max[1]; y += step) {
      const p = F.lift(x, y);
      if (!p) continue;
      let clr = F.boundaryDistance(x, y);
      if (G) {
        if (!G.lift(x, y)) continue;
        clr = Math.min(clr, G.boundaryDistance(x, y));
      }
      if (clr >= o.minClearance) cand.push({ p, x, y, clr });
    }
  }
  const fallbackDir: Vec3 = f.e1;
  if (!cand.length) {
    warnings.push(`Nessuna posizione sulla faccia di taglio rispetta la distanza dal bordo richiesta (${o.minClearance.toFixed(2)} mm dal centro): ridurre il diametro o la distanza dai bordi.`);
    return { points: [], clearance: [], warnings, count: 0, direction: fallbackDir, usableLength: 0 };
  }
  // direzione 2D: richiesta (proiettata sul piano della faccia) o principale dei punti utili
  let dx = 0, dy = 0;
  if (o.direction) {
    const d = o.direction;
    dx = d[0] * f.e1[0] + d[1] * f.e1[1] + d[2] * f.e1[2];
    dy = d[0] * f.e2[0] + d[1] * f.e2[1] + d[2] * f.e2[2];
  }
  if (Math.hypot(dx, dy) < 1e-6) {
    let mx = 0, my = 0;
    for (const c of cand) {
      mx += c.x / cand.length;
      my += c.y / cand.length;
    }
    let sxx = 0, sxy = 0, syy = 0;
    for (const c of cand) {
      sxx += (c.x - mx) ** 2;
      sxy += (c.x - mx) * (c.y - my);
      syy += (c.y - my) ** 2;
    }
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy); // autovettore principale
    dx = Math.cos(ang);
    dy = Math.sin(ang);
  }
  const l = Math.hypot(dx, dy);
  dx /= l;
  dy /= l;
  const dir3: Vec3 = [dx * f.e1[0] + dy * f.e2[0], dx * f.e1[1] + dy * f.e2[1], dx * f.e1[2] + dy * f.e2[2]];
  // verifica di ingombro in profondità (con cache): i punti in cui sede o radice escono dal pezzo vengono scartati
  const fitCache = new Map<(typeof cand)[number], boolean>();
  let tested = 0;
  const fits = (c: (typeof cand)[number]) => {
    if (!o.fits) return true;
    let r = fitCache.get(c);
    if (r === undefined) {
      tested++;
      fitCache.set(c, (r = o.fits(c.p)));
    }
    return r;
  };
  // linea passante per il punto più lontano dal bordo (in cui l'incastro sta dentro il pezzo)
  const byClr = [...cand].sort((a, b) => b.clr - a.clr);
  const center = byClr.slice(0, 400).find(fits) ?? null;
  if (!center) {
    warnings.push('In nessun punto della faccia la sede e la radice del perno restano dentro il pezzo: la parte è troppo sottile per questo incastro. Riduci altezza, radice o diametro.');
    return { points: [], clearance: [], warnings, count: 0, direction: fallbackDir, usableLength: 0 };
  }
  const along = (c: { x: number; y: number }) => (c.x - center.x) * dx + (c.y - center.y) * dy;
  const across = (c: { x: number; y: number }) => Math.abs(-(c.x - center.x) * dy + (c.y - center.y) * dx);
  let band = cand.filter((c) => across(c) <= step * 1.5);
  if (band.length < 2) band = cand;
  let tmin = Infinity, tmax = -Infinity;
  for (const c of band) {
    const t = along(c);
    if (t < tmin) tmin = t;
    if (t > tmax) tmax = t;
  }
  const L = tmax - tmin;
  const gap = Math.max(2.5 * o.minSpacing, 12);
  let n = o.count === 'auto' ? Math.min(3, 1 + Math.floor(L / gap)) : Math.max(1, Math.round(o.count));
  if (L < o.minSpacing && n > 1) {
    warnings.push(`Spazio sufficiente solo per 1 incastro su ${n} lungo la faccia.`);
    n = 1;
  }
  const chosen: typeof cand = [];
  if (n === 1) chosen.push(center);
  else {
    for (let k = 0; k < n; k++) {
      const target = tmin + (L * (k + 0.5)) / n;
      const order = band
        .filter((c) => !chosen.some((q) => Math.hypot(c.x - q.x, c.y - q.y) < o.minSpacing))
        .map((c) => ({ c, d: Math.abs(along(c) - target) + across(c) }))
        .sort((a, b) => a.d - b.d);
      const best = order.slice(0, 300).find((x) => fits(x.c))?.c;
      if (best) chosen.push(best);
    }
    if (chosen.length < n) warnings.push(`Spazio sufficiente solo per ${chosen.length} incastri su ${n} con le distanze richieste${o.fits ? ' (scartati i punti in cui la sede uscirebbe dal pezzo)' : ''}.`);
  }
  void tested;
  return { points: chosen.map((c) => c.p), clearance: chosen.map((c) => c.clr), warnings, count: chosen.length, direction: dir3, usableLength: L };
}
