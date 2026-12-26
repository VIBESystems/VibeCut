import type { SurfacePoint, Vec3 } from '../engine/types';
import type { SurfaceHit, SurfaceQuery } from './surfaceQuery';

/**
 * Anello attorno a un arto (1.12.0): dal punto cliccato su un braccio, una gamba, un dito…
 * il percorso chiuso che gira attorno all'arto passando per quel punto, anche sul lato
 * nascosto (verso il busto) che non si riesce a cliccare.
 *
 * Il piano dell'anello passa per il punto cliccato; fra i piani "di traverso" all'arto (asse a
 * meno di 25° dal piano dello schermo) si sceglie quello con la sezione CHIUSA più corta che
 * circonda il centro della parte vista sotto il clic (a metà del suo spessore lungo la vista), con
 * il solido che continua da entrambe le parti (non una calotta, una punta, un disco in rilievo).
 * Fino a 3 anelli con orientamenti diversi (es. sotto la spalla oppure di traverso, all'attaccatura
 * col busto): il primo è il migliore, gli altri con "Altro orientamento".
 */
export interface LimbRing {
  points: SurfacePoint[];
  /** normale del piano dell'anello (asse dell'arto) */
  axis: Vec3;
  center: Vec3;
  length: number;
  /** punto del piano dell'anello (il clic) */
  origin: Vec3;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const addS = (a: Vec3, b: Vec3, s: number): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

function polyLength(loop: Vec3[]): number {
  let L = 0;
  for (let i = 0; i < loop.length; i++) L += len(sub(loop[(i + 1) % loop.length], loop[i]));
  return L;
}

/** distanza minima tra p e i segmenti della polilinea chiusa */
function distToLoop(p: Vec3, loop: Vec3[]): number {
  let best = Infinity;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    const ab = sub(b, a), l2 = dot(ab, ab);
    const t = l2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2)) : 0;
    best = Math.min(best, len(sub(p, addS(a, ab, t))));
  }
  return best;
}

function centroid(loop: Vec3[]): Vec3 {
  // baricentro della polilinea pesato sulla lunghezza dei tratti
  let L = 0;
  const c: Vec3 = [0, 0, 0];
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    const l = len(sub(b, a));
    for (let k = 0; k < 3; k++) c[k] += ((a[k] + b[k]) / 2) * l;
    L += l;
  }
  return L > 0 ? [c[0] / L, c[1] / L, c[2] / L] : loop[0];
}

/**
 * Normale media della superficie attorno al punto (disco di raggio r nel piano tangente):
 * su superfici lavorate (maglia, squame) la normale del singolo triangolo cambia di molto.
 */
function smoothNormal(hit: SurfaceHit, q: SurfaceQuery, r: number): Vec3 {
  const n0 = norm(hit.normal);
  const u = norm(Math.abs(n0[0]) < 0.9 ? cross(n0, [1, 0, 0]) : cross(n0, [0, 1, 0]));
  const v = cross(n0, u);
  const acc: Vec3 = [n0[0], n0[1], n0[2]];
  for (const rr of [r * 0.5, r]) {
    for (let i = 0; i < 12; i++) {
      const t = (i / 12) * 2 * Math.PI;
      const h = q.closestPoint(addS(addS(hit.position, u, rr * Math.cos(t)), v, rr * Math.sin(t)));
      if (!h) continue;
      const nn = norm(h.normal);
      const s = dot(nn, n0) < 0 ? -1 : 1; // normali opposte (altro lato sottile): non si annullano
      for (let k = 0; k < 3; k++) acc[k] += nn[k] * s;
    }
  }
  return norm(acc);
}

/** il punto x (proiettato sul piano dell'anello) è dentro la polilinea chiusa? */
function encloses(loop: Vec3[], axis: Vec3, x: Vec3): boolean {
  const u = norm(Math.abs(axis[0]) < 0.9 ? cross(axis, [1, 0, 0]) : cross(axis, [0, 1, 0]));
  const v = cross(axis, u);
  const px = dot(x, u), py = dot(x, v);
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const xi = dot(loop[i], u), yi = dot(loop[i], v), xj = dot(loop[j], u), yj = dot(loop[j], v);
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** due anelli sono "diversi" se i loro assi formano più di 35° */
const DISTINCT = Math.cos((35 * Math.PI) / 180);

/**
 * Inclinazione massima dell'asse dell'anello verso la direzione di vista: sin 25°. Il piano
 * dell'anello passa così vicino al centro della parte vista sotto il clic (a meno di ~0,2 volte
 * il suo spessore): un anello attorno a una sporgenza (un disco, un bottone) non è valido.
 */
const MAX_TILT = Math.sin((25 * Math.PI) / 180);

interface Section { axis: Vec3; off: number; loop: Vec3[]; length: number; score: number; center: Vec3 }

/**
 * Anello migliore attorno all'arto sotto il punto `hit`, visto dalla direzione `view` (verso
 * l'osservatore). null se il punto non è su una parte "a tubo" (nessuna sezione chiusa vicina).
 */
export function limbRingAt(hit: SurfaceHit, view: Vec3 | null, q: SurfaceQuery): LimbRing | null {
  return limbRingsAt(hit, view, q)[0] ?? null;
}

/**
 * Anelli possibili attorno al punto, dal migliore: fino a 3 con orientamenti diversi
 * (pulsante "Altro orientamento"). Vuoto se il punto non è su una parte "a tubo".
 */
export function limbRingsAt(hit: SurfaceHit, view: Vec3 | null, q: SurfaceQuery): LimbRing[] {
  if (!q.planeSection) return [];
  const p = hit.position;
  const e = q.meanEdgeLength;
  // direzione di profondità: la vista (verso l'osservatore). La parte cliccata è ciò che si vede
  // sotto il cursore, attraversata in tutto il suo spessore; la normale locale inganna sulle
  // superfici in rilievo (bordo di un disco, maglia). Senza vista: normale media attorno al clic.
  const n = view && len(view) > 0 ? norm(view) : smoothNormal(hit, q, e * 8);
  // spessore della parte cliccata lungo la normale: mediana dei raggi verso il lato opposto da un
  // dischetto attorno al clic (sulle superfici a maglia un raggio solo può finire in una piega)
  const u0 = norm(Math.abs(n[0]) < 0.9 ? cross(n, [1, 0, 0]) : cross(n, [0, 1, 0]));
  const v0 = cross(n, u0);
  const depths: number[] = [];
  for (let i = 0; i <= 12; i++) {
    const t = (i / 12) * 2 * Math.PI, rr = i === 12 ? 0 : e * 8;
    const sp = i === 12 ? p : q.closestPoint(addS(addS(p, u0, rr * Math.cos(t)), v0, rr * Math.sin(t)))?.position;
    if (!sp) continue;
    const b = q.raycast(addS(sp, n, -e * 0.01), [-n[0], -n[1], -n[2]]);
    if (b) depths.push(len(sub(b.position, sp)));
  }
  if (depths.length < 5) return [];
  depths.sort((a, b) => a - b);
  const w = depths[depths.length >> 1];
  if (!(w > e * 0.5)) return [];
  /** centro della parte sotto il clic: ogni anello valido lo deve circondare */
  const inner: Vec3 = addS(p, n, -w / 2);

  /** Sezione col piano di normale `axis` (spostato di `off` lungo l'asse dal punto cliccato). */
  const sectionFor = (axis: Vec3, off: number, center: Vec3, R: number): Section | null => {
    // l'asse dell'arto è di traverso alla superficie cliccata: piani quasi tangenti esclusi
    if (Math.abs(dot(axis, n)) > MAX_TILT) return null;
    const o = addS(p, axis, off);
    let best: Vec3[] | null = null, bd = Infinity;
    for (const l of q.planeSection!(o, axis, center, R)) {
      // l'anello deve circondare il centro della parte cliccata (non una sporgenza, non una piega)
      if (!encloses(l, axis, inner)) continue;
      const d = distToLoop(o, l);
      if (d < bd) { bd = d; best = l; }
    }
    if (!best) return null;
    const length = polyLength(best);
    // una sezione trasversale di una parte spessa w ha perimetro almeno ~2w: più corta è una
    // calotta laterale o una maglia della superficie
    if (length < 2 * w) return null;
    const cen = centroid(best);
    // da entrambe le parti del piano il solido continua per un tratto (non una calotta o una
    // punta): raggi lungo ±asse dal centro della sezione fino all'uscita dal solido
    for (const sg of [1, -1]) {
      const dir: Vec3 = [axis[0] * sg, axis[1] * sg, axis[2] * sg];
      const h = q.raycast(cen, dir, w * 4);
      if (h && len(sub(h.position, cen)) < 0.6 * w && dot(h.normal, dir) > 0) return null;
    }
    return { axis, off, loop: best, length, score: length * (1 + (0.2 * Math.abs(off)) / w), center: cen };
  };
  const axisOf = (th: number, ph: number): Vec3 =>
    norm(addS(addS(addS([0, 0, 0], u0, Math.cos(th) * Math.cos(ph)), v0, Math.sin(th) * Math.cos(ph)), n, Math.sin(ph)));

  // 1) ricerca grossolana: direzioni nel piano tangente (± inclinazione verso la normale)
  const coarse: Section[] = [];
  const R0 = w * 2.5;
  for (let i = 0; i < 18; i++) {
    for (const ph of [-24, -12, 0, 12, 24]) {
      const s = sectionFor(axisOf((i * Math.PI) / 18, (ph * Math.PI) / 180), 0, inner, R0);
      if (s) coarse.push(s);
    }
  }
  if (!coarse.length) return [];
  // 2) fino a 3 anelli con orientamenti diversi (assi a più di 35°): il migliore e le alternative
  //    (es. attorno al braccio sotto la spalla oppure di traverso, all'attaccatura col busto)
  coarse.sort((a, b) => a.score - b.score);
  const seeds: Section[] = [];
  for (const s of coarse) {
    if (seeds.every((t) => Math.abs(dot(t.axis, s.axis)) < DISTINCT)) seeds.push(s);
    if (seeds.length === 3) break;
  }
  const refined = seeds.map(refine).sort((a, b) => a.score - b.score);
  const rings: LimbRing[] = [];
  for (const best of refined) {
    if (rings.some((r) => Math.abs(dot(r.axis, best.axis)) >= DISTINCT)) continue;
    const r = toRing(best);
    if (r) rings.push(r);
  }
  return rings;

  /** affinamento attorno a una sezione, con la sfera centrata sulla sezione trovata */
  function refine(start: Section): Section {
    let best = start;
    for (let it = 0; it < 3; it++) {
      const c = best.center;
      const r = Math.max(...best.loop.map((x) => len(sub(x, c))));
      const R = r * 1.6 + e * 2;
      const a = best.axis;
      const ua = norm(Math.abs(a[0]) < 0.9 ? cross(a, [1, 0, 0]) : cross(a, [0, 1, 0]));
      const va = cross(a, ua);
      const step = (8 / (it + 1)) * (Math.PI / 180);
      let improved: Section = best;
      for (let du = -2; du <= 2; du++) {
        for (let dv = -2; dv <= 2; dv++) {
          if (!du && !dv) continue;
          const ax = norm(addS(addS(a, ua, Math.tan(du * step)), va, Math.tan(dv * step)));
          const s = sectionFor(ax, 0, c, R);
          if (s && s.score < improved.score) improved = s;
        }
      }
      best = improved;
    }
    return best;
  }

  function toRing(best: Section): LimbRing | null {
    // 3) punti di controllo fitti (passo ~1,5 spigoli medi, da 12 a 256): il percorso è la
    //    sezione esatta, senza tratti ricostruiti tra punti radi (superfici lavorate, a maglia)
    const L = best.length;
    const M = Math.max(12, Math.min(256, Math.round(L / (e * 1.5))));
    // si parte dal punto della sezione più vicino al clic
    const out = resampleLoop(best.loop, L, M, p, q);
    if (out.length < 6) return null;
    return { points: out, axis: best.axis, center: best.center, length: L, origin: addS(p, best.axis, best.off) };
  }
}

/**
 * Lo stesso anello con il piano spostato di `delta` lungo l'asse (stesso orientamento): se la
 * superficie di taglio non supera le verifiche su una superficie lavorata (maglia), pochi decimi
 * più in là di solito passa. null se lì la sezione non è più un anello chiuso attorno al centro.
 */
export function shiftRing(ring: LimbRing, delta: number, q: SurfaceQuery): LimbRing | null {
  if (!q.planeSection) return null;
  const a = ring.axis;
  const o = addS(ring.origin, a, delta);
  const c = addS(ring.center, a, delta);
  const R = Math.max(...ring.points.map((x) => len(sub(x.position, ring.center)))) * 1.6 + q.meanEdgeLength * 2;
  let loop: Vec3[] | null = null, bd = Infinity;
  for (const l of q.planeSection(o, a, c, R)) {
    if (!encloses(l, a, c)) continue;
    const d = len(sub(centroid(l), c));
    if (d < bd) { bd = d; loop = l; }
  }
  if (!loop) return null;
  const L = polyLength(loop);
  if (L > ring.length * 1.5 || L < ring.length * 0.5) return null;
  const e = q.meanEdgeLength;
  const M = Math.max(12, Math.min(256, Math.round(L / (e * 1.5))));
  const pts = resampleLoop(loop, L, M, ring.points[0].position, q);
  return pts.length < 6 ? null : { points: pts, axis: a, center: centroid(loop), length: L, origin: o };
}

/** M punti a passo costante lungo la polilinea chiusa, a partire dal punto più vicino a `start`. */
function resampleLoop(loop: Vec3[], L: number, M: number, start: Vec3, q: SurfaceQuery): SurfacePoint[] {
  let i0 = 0, d0 = Infinity;
  loop.forEach((x, i) => { const d = len(sub(x, start)); if (d < d0) { d0 = d; i0 = i; } });
  const ordered = [...loop.slice(i0), ...loop.slice(0, i0)];
  const out: SurfacePoint[] = [];
  let acc = 0, k = 0;
  for (let j = 0; j < ordered.length && k < M; j++) {
    const a = ordered[j], b = ordered[(j + 1) % ordered.length];
    const l = len(sub(b, a));
    while (k < M && acc + l >= (k * L) / M) {
      const t = l > 0 ? ((k * L) / M - acc) / l : 0;
      const h = q.closestPoint(addS(a, sub(b, a), t));
      if (h) out.push({ position: h.position, faceIndex: h.faceIndex });
      k++;
    }
    acc += l;
  }
  return out;
}

