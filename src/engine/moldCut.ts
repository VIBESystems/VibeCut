import earcut from 'earcut';
import type { ManifoldWasm } from './manifoldAdapter';
import type { IndexedMesh, Vec3 } from './types';

/**
 * Taglio a stampo (1.9.0).
 *
 * Invece di incidere il percorso sulla superficie e chiuderlo con una membrana, il contorno
 * disegnato viene ESTRUSO lungo la direzione di taglio come uno stampino per biscotti: un solido
 * ("stampo") a pareti dritte fino al contorno, poi eventualmente svasato e con il fondo smussato.
 * Le parti si ottengono con le booleane di Manifold:
 *   pezzo = modello ∩ stampo ristretto del gioco;   resto = modello − stampo.
 * Il bordo sulla superficie è l'intersezione delle pareti dritte con il modello: netto anche su
 * superfici bitorzolute, dove un percorso inciso seguirebbe ogni bozzetto.
 *
 * Con un percorso APERTO ("linea aperta") lo stampo è il semispazio a sinistra della linea,
 * estruso attraverso tutto il modello: separa il modello lungo una superficie a pareti dritte
 * (es. staccare la base sotto gli zoccoli con una sola linea).
 *
 * Coordinate: tutto nello spazio locale della geometria. `direction` va dall'osservatore verso
 * l'interno del modello; la "profondità" h = dot(p, direction) cresce entrando nel modello.
 */
export interface MoldCutParams {
  /** contorno (punti sulla superficie, in ordine); chiuso salvo `open` */
  outline: Vec3[];
  open?: boolean;
  /** direzione di taglio (dall'osservatore verso il modello) */
  direction: Vec3;
  /** profondità del fondo oltre il punto più interno del contorno (mm) */
  depth: number;
  /** restringimento verso il fondo, in % del raggio equivalente del contorno (0 = pareti dritte) */
  taper: number;
  /** raggio dello smusso del bordo del fondo (mm, 0 = spigolo vivo) */
  bevel: number;
  /**
   * smusso del bordo VISIBILE (mm, 0 = nessuno; dalla 1.10.0): a 45° sia sul pezzo sia sulla sede,
   * largo `edgeBevel` per lato sulla superficie (una scanalatura a V lungo il contorno)
   */
  edgeBevel?: number;
  /** gioco tra pezzo e sede (mm): le pareti del pezzo sono arretrate di tanto (il fondo no) */
  gap: number;
}

export interface MoldFrame {
  d: Vec3;
  e1: Vec3;
  e2: Vec3;
  /** contorno nel piano (x, y), semplificato; antiorario */
  poly: [number, number][];
  /** profondità di ogni punto di `poly` (stesso ordine) */
  hs: number[];
  /** profondità minima / massima dei punti del contorno */
  hMin: number;
  hMax: number;
  /** raggio equivalente (perimetro / 2π) */
  rEq: number;
}

export class MoldCutError extends Error {}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  if (!(l > 0)) throw new MoldCutError('Direzione di taglio non valida.');
  return [a[0] / l, a[1] / l, a[2] / l];
};

function basis(d: Vec3): [Vec3, Vec3] {
  const h: Vec3 = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const k = dot(h, d);
  const u = norm([h[0] - d[0] * k, h[1] - d[1] * k, h[2] - d[2] * k]);
  return [u, cross(d, u)];
}

function area2(p: [number, number][]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[i], r = p[(i + 1) % p.length];
    a += q[0] * r[1] - r[0] * q[1];
  }
  return a / 2;
}

/** Poligono (chiuso o aperto) senza auto-intersezioni. */
export function isSimple(p: [number, number][], closed = true): boolean {
  const n = p.length;
  const o = (a: [number, number], b: [number, number], c: [number, number]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = p[i], b = p[(i + 1) % n];
    for (let j = i + 2; j < segs; j++) {
      if (closed && i === 0 && j === n - 1) continue;
      const c = p[j], d = p[(j + 1) % n];
      if (o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0) return false;
    }
  }
  return true;
}

/** Sistema di riferimento dello stampo e contorno proiettato (semplificato a passo minimo `minStep`). */
export function moldFrame(outline: Vec3[], direction: Vec3, open = false, minStep = 0): MoldFrame {
  if (outline.length < (open ? 2 : 3)) throw new MoldCutError(open ? 'La linea ha bisogno di almeno 2 punti.' : 'Il contorno ha bisogno di almeno 3 punti.');
  const d = norm(direction);
  const [e1, e2] = basis(d);
  let hMin = Infinity, hMax = -Infinity;
  const raw: [number, number][] = [];
  const rawH: number[] = [];
  for (const p of outline) {
    const h = dot(p, d);
    hMin = Math.min(hMin, h);
    hMax = Math.max(hMax, h);
    raw.push([dot(p, e1), dot(p, e2)]);
    rawH.push(h);
  }
  // via i punti troppo vicini (visti lungo la direzione): evitano triangoli degeneri
  const poly: [number, number][] = [];
  const hs: number[] = [];
  raw.forEach((q, i) => {
    const last = poly[poly.length - 1];
    if (!last || Math.hypot(q[0] - last[0], q[1] - last[1]) > Math.max(minStep, 1e-6)) poly.push(q), hs.push(rawH[i]);
  });
  if (!open && poly.length > 3) {
    const f = poly[0], l = poly[poly.length - 1];
    if (Math.hypot(f[0] - l[0], f[1] - l[1]) <= Math.max(minStep, 1e-6)) poly.pop(), hs.pop();
  }
  if (poly.length < (open ? 2 : 3)) throw new MoldCutError('Visto lungo la direzione di taglio il contorno è quasi un punto: gira la vista.');
  let perim = 0;
  for (let i = 0; i < poly.length - (open ? 1 : 0); i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    perim += Math.hypot(a[0] - b[0], a[1] - b[1]);
  }
  if (!open) {
    if (!isSimple(poly)) throw new MoldCutError('Visto lungo la direzione di taglio il contorno si sovrappone a sé stesso: gira la vista (guarda la zona di fronte) o sposta i punti che si incrociano.');
    if (area2(poly) < 0) poly.reverse(), hs.reverse();
  } else if (!isSimple(poly, false)) throw new MoldCutError('Visto lungo la direzione di taglio la linea si incrocia: gira la vista o sposta i punti.');
  return { d, e1, e2, poly, hs, hMin, hMax, rEq: perim / (2 * Math.PI) };
}

/**
 * Contorno spostato verso l'interno di `off` (mm; negativo = verso l'esterno): ogni vertice lungo la bisettrice delle normali
 * dei due lati (con limite allo spigolo); se il risultato non è semplice, scalatura attorno al
 * baricentro con lo stesso arretramento medio.
 */
function inset(poly: [number, number][], off: number, rEq: number): [number, number][] {
  // off < 0 = verso l'esterno (smusso del bordo visibile)
  if (!off) return poly;
  const n = poly.length;
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = poly[(i - 1 + n) % n], b = poly[i], c = poly[(i + 1) % n];
    const t1 = [b[0] - a[0], b[1] - a[1]], t2 = [c[0] - b[0], c[1] - b[1]];
    const l1 = Math.hypot(t1[0], t1[1]) || 1, l2 = Math.hypot(t2[0], t2[1]) || 1;
    // antiorario: normale interna = (−ty, tx)
    const n1 = [-t1[1] / l1, t1[0] / l1], n2 = [-t2[1] / l2, t2[0] / l2];
    let bx = n1[0] + n2[0], by = n1[1] + n2[1];
    const bl = Math.hypot(bx, by);
    if (bl < 1e-9) (bx = n1[0]), (by = n1[1]);
    else (bx /= bl), (by /= bl);
    const cosHalf = Math.max(0.35, bx * n1[0] + by * n1[1]);
    out.push([b[0] + (bx * off) / cosHalf, b[1] + (by * off) / cosHalf]);
  }
  if (isSimple(out) && area2(out) > 0) return out;
  let cx = 0, cy = 0;
  for (const p of poly) (cx += p[0] / n), (cy += p[1] / n);
  const s = Math.max(0.05, 1 - off / Math.max(rEq, 1e-9));
  return poly.map((p) => [cx + (p[0] - cx) * s, cy + (p[1] - cy) * s]);
}

/** Sezioni dello stampo: (profondità h, arretramento dal contorno) dall'esterno verso il fondo. */
function sections(f: MoldFrame, p: MoldCutParams, hFront: number, shrink: number): { h: number; off: number }[] {
  // il gioco arretra solo le pareti: il fondo del pezzo appoggia su quello della sede (le due
  // facce coincidono e gli incastri sul fondo restano validi)
  const hB = f.hMax + Math.max(p.depth, 0);
  const top = Math.min(hFront, f.hMin) - 1;
  const span = Math.max(hB - f.hMax, 1e-6);
  const taperOff = (Math.max(0, Math.min(p.taper, 90)) / 100) * f.rEq;
  const offAt = (h: number) => shrink + taperOff * Math.min(1, Math.max(0, (h - f.hMax) / span));
  const out: { h: number; off: number }[] = [{ h: top, off: shrink }];
  // pareti dritte per tutta l'altezza del contorno: il bordo sulla superficie coincide col contorno
  if (f.hMax > top + 1e-6) out.push({ h: f.hMax, off: shrink });
  const bevel = Math.max(0, Math.min(p.bevel, span * 0.9, f.rEq * 0.45));
  if (bevel > 1e-6) {
    const h0 = hB - bevel;
    if (h0 > out[out.length - 1].h + 1e-6) out.push({ h: h0, off: offAt(h0) });
    const base = offAt(hB);
    for (let k = 1; k <= 5; k++) {
      const th = (k / 5) * (Math.PI / 2);
      out.push({ h: h0 + bevel * Math.sin(th), off: base + bevel * (1 - Math.cos(th)) });
    }
  } else if (hB > out[out.length - 1].h + 1e-6) out.push({ h: hB, off: offAt(hB) });
  return out;
}

/** Solido da una serie di sezioni (stesso numero di vertici) tra due tappi piani. */
function loft(f: MoldFrame, secs: { h: number; poly: [number, number][] }[]): IndexedMesh {
  const n = secs[0].poly.length;
  const positions = new Float32Array(secs.length * n * 3);
  secs.forEach((s, k) =>
    s.poly.forEach(([x, y], i) => {
      const o = 3 * (k * n + i);
      for (let c = 0; c < 3; c++) positions[o + c] = f.e1[c] * x + f.e2[c] * y + f.d[c] * s.h;
    }),
  );
  const idx: number[] = [];
  for (let k = 0; k + 1 < secs.length; k++)
    for (let i = 0; i < n; i++) {
      const a = k * n + i, b = k * n + ((i + 1) % n), c = (k + 1) * n + i, e = (k + 1) * n + ((i + 1) % n);
      idx.push(a, c, b, b, c, e);
    }
  const capTop = earcut(secs[0].poly.flat());
  for (let t = 0; t < capTop.length; t += 3) idx.push(capTop[t], capTop[t + 1], capTop[t + 2]);
  const last = secs.length - 1;
  const capBot = earcut(secs[last].poly.flat());
  for (let t = 0; t < capBot.length; t += 3) idx.push(last * n + capBot[t], last * n + capBot[t + 2], last * n + capBot[t + 1]);
  const mesh: IndexedMesh = { positions, indices: new Uint32Array(idx) };
  if (signedVolume(mesh) < 0) {
    const I = mesh.indices;
    for (let t = 0; t < I.length; t += 3) [I[t + 1], I[t + 2]] = [I[t + 2], I[t + 1]];
  }
  return mesh;
}

function signedVolume(m: IndexedMesh): number {
  const P = m.positions, I = m.indices;
  let v = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
    v += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
  }
  return v / 6;
}

/** Profondità minima e massima di un insieme di punti lungo d (es. gli 8 angoli della bounding box). */
export function depthRange(points: Vec3[], d: Vec3): [number, number] {
  let a = Infinity, b = -Infinity;
  for (const p of points) {
    const h = dot(p, d);
    a = Math.min(a, h);
    b = Math.max(b, h);
  }
  return [a, b];
}

/**
 * Mesh dello stampo (anche per l'anteprima nell'interfaccia). `range` = profondità minima e
 * massima del modello lungo la direzione (bastano gli angoli della bounding box). `shrink` =
 * arretramento aggiuntivo delle pareti (il gioco, per il pezzo).
 */
export function buildMoldMesh(p: MoldCutParams, range: [number, number], minStep = 0, shrink = 0): { mesh: IndexedMesh; frame: MoldFrame; bottom: [number, number][]; hBottom: number } {
  const f = moldFrame(p.outline, p.direction, p.open, minStep);
  if (p.open) {
    // linea aperta: prolungata oltre il modello e chiusa da un rettangolo sul lato sinistro
    const ext = (range[1] - range[0]) + 4 * f.rEq + 100;
    const pts = f.poly;
    const a0 = pts[0], a1 = pts[1], z1 = pts[pts.length - 2], z0 = pts[pts.length - 1];
    const dirS = norm([a0[0] - a1[0], a0[1] - a1[1], 0]);
    const dirE = norm([z0[0] - z1[0], z0[1] - z1[1], 0]);
    const start: [number, number] = [a0[0] + dirS[0] * ext, a0[1] + dirS[1] * ext];
    const end: [number, number] = [z0[0] + dirE[0] * ext, z0[1] + dirE[1] * ext];
    // lato sinistro rispetto alla direzione complessiva della linea
    const gx = end[0] - start[0], gy = end[1] - start[1];
    const gl = Math.hypot(gx, gy) || 1;
    const left: [number, number] = [-gy / gl, gx / gl];
    const far = 3 * ext;
    const poly: [number, number][] = [start, ...pts, end, [end[0] + left[0] * far, end[1] + left[1] * far], [start[0] + left[0] * far, start[1] + left[1] * far]];
    if (!isSimple(poly)) throw new MoldCutError('La linea, prolungata oltre il modello, si incrocia: usa una linea più semplice o gira la vista.');
    if (area2(poly) < 0) poly.reverse();
    const fr: MoldFrame = { ...f, poly };
    const top = range[0] - 1, bot = range[1] + 1;
    return { mesh: loft(fr, [{ h: top, poly }, { h: bot, poly }]), frame: fr, bottom: poly, hBottom: bot };
  }
  const secs = sections(f, p, range[0], shrink).map((s) => ({ h: s.h, poly: inset(f.poly, s.off, f.rEq) }));
  return { mesh: loft(f, secs), frame: f, bottom: secs[secs.length - 1].poly, hBottom: secs[secs.length - 1].h };
}

/**
 * Anteprima dello stampo per l'interfaccia (contorno chiuso): come lo stampo, ma le pareti partono
 * dalla superficie (ogni punto alla propria profondità) e manca il tappo esterno, così non sporge
 * fuori dal modello. Non è un solido: solo da visualizzare.
 */
export function buildMoldPreview(p: MoldCutParams, minStep = 0): IndexedMesh {
  const f = moldFrame(p.outline, p.direction, false, minStep);
  const secs = sections(f, p, f.hMin, 0).slice(1);
  const n = f.poly.length;
  const rings = [f.poly.map(([x, y], i) => [x, y, f.hs[i]] as Vec3), ...secs.map((s) => inset(f.poly, s.off, f.rEq).map(([x, y]) => [x, y, s.h] as Vec3))];
  const positions = new Float32Array(rings.length * n * 3);
  rings.forEach((r, k) => r.forEach(([x, y, h], i) => {
    for (let c = 0; c < 3; c++) positions[3 * (k * n + i) + c] = f.e1[c] * x + f.e2[c] * y + f.d[c] * h;
  }));
  const idx: number[] = [];
  for (let k = 0; k + 1 < rings.length; k++)
    for (let i = 0; i < n; i++) {
      const a = k * n + i, b = k * n + ((i + 1) % n), c = (k + 1) * n + i, e = (k + 1) * n + ((i + 1) % n);
      idx.push(a, c, b, b, c, e);
    }
  const last = rings.length - 1;
  const capBot = earcut(rings[last].flatMap(([x, y]) => [x, y]));
  for (let t = 0; t < capBot.length; t += 3) idx.push(last * n + capBot[t], last * n + capBot[t + 2], last * n + capBot[t + 1]);
  return { positions, indices: new Uint32Array(idx) };
}

/** Smussi effettivi (fondo e bordo visibile) dopo i limiti dovuti a contorno e profondità. */
export function effectiveBevels(p: MoldCutParams, minStep = 0): { bevel: number; edgeBevel: number } {
  const f = moldFrame(p.outline, p.direction, false, minStep);
  const span = Math.max(Math.max(p.depth, 0), 1e-6);
  return { bevel: Math.max(0, Math.min(p.bevel, span * 0.9, f.rEq * 0.45)), edgeBevel: edgeBevelSize(f, p) };
}

/** Larghezza effettiva dello smusso del bordo visibile (limitata da contorno e profondità). */
export function edgeBevelSize(f: MoldFrame, p: MoldCutParams): number {
  const c = Math.max(0, p.edgeBevel ?? 0);
  return Math.min(c, f.rEq * 0.25, (f.hMax + Math.max(p.depth, 0) - f.hMin) * 0.6);
}

/**
 * Smusso del bordo visibile: anello a sezione triangolare lungo il contorno (scanalatura a V a 45°).
 * Ogni punto del contorno alla propria profondità h: in alto (h − c) l'anello va da 2c fuori a 2c
 * dentro, in basso (h + c) si chiude sul contorno; sulla superficie (h) è largo c per lato. Tolto sia
 * dal pezzo sia dalla sede. null se lo smusso è nullo.
 */
export function buildEdgeGroove(p: MoldCutParams, minStep = 0): IndexedMesh | null {
  if (p.open) return null;
  const f = moldFrame(p.outline, p.direction, false, minStep);
  const c = edgeBevelSize(f, p);
  if (!(c > 1e-6)) return null;
  const out = inset(f.poly, -2 * c, f.rEq), inn = inset(f.poly, 2 * c, f.rEq);
  if (!isSimple(out) || !isSimple(inn) || area2(inn) <= 0) throw new MoldCutError('Smusso del bordo troppo largo per questo contorno: riducilo.');
  const n = f.poly.length;
  // anelli: 0 = esterno in alto, 1 = interno in alto, 2 = contorno in basso
  const rings = [out.map(([x, y], i) => [x, y, f.hs[i] - c]), inn.map(([x, y], i) => [x, y, f.hs[i] - c]), f.poly.map(([x, y], i) => [x, y, f.hs[i] + c])];
  const positions = new Float32Array(3 * n * 3);
  rings.forEach((r, k) => r.forEach(([x, y, h], i) => {
    for (let q = 0; q < 3; q++) positions[3 * (k * n + i) + q] = f.e1[q] * x + f.e2[q] * y + f.d[q] * h;
  }));
  const idx: number[] = [];
  for (let k = 0; k < 3; k++) {
    const k2 = (k + 1) % 3;
    for (let i = 0; i < n; i++) {
      const a = k * n + i, b = k * n + ((i + 1) % n), cc = k2 * n + i, e = k2 * n + ((i + 1) % n);
      idx.push(a, cc, b, b, cc, e);
    }
  }
  const mesh: IndexedMesh = { positions, indices: new Uint32Array(idx) };
  if (signedVolume(mesh) < 0) {
    const I = mesh.indices;
    for (let t = 0; t < I.length; t += 3) [I[t + 1], I[t + 2]] = [I[t + 2], I[t + 1]];
  }
  return mesh;
}

export interface MoldCutResult {
  /** chiuso: [pezzo, resto]; aperto: [lato sinistro…, lato destro…] (un elemento per guscio) */
  parts: IndexedMesh[];
  /** per la linea aperta: quante delle `parts` stanno dal lato dello stampo */
  leftCount: number;
  /** fondo della sede (faccia piana per gli incastri), solo per il contorno chiuso */
  cutFace: { positions: number[]; indices: number[]; normal: Vec3; area: number } | null;
  /** removedByEdge: volume tolto dallo smusso del bordo visibile (pezzo + sede) */
  volumes: { model: number; parts: number[]; removedByGap: number; removedByEdge: number };
  warnings: string[];
}

type M = { add(o: M): M; intersect(o: M): M; subtract(o: M): M; volume(): number; isEmpty(): boolean; decompose(): M[]; getMesh(): { vertProperties: Float32Array; triVerts: Uint32Array; numProp: number }; delete(): void; status(): string };

function toMan(w: ManifoldWasm, m: IndexedMesh): M {
  const mesh = new w.Mesh({ numProp: 3, vertProperties: new Float32Array(m.positions), triVerts: new Uint32Array(m.indices) });
  mesh.merge();
  return new w.Manifold(mesh) as M;
}
function fromMan(m: M): IndexedMesh {
  const g = m.getMesh();
  const np = g.numProp;
  const n = g.vertProperties.length / np;
  const positions = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) positions[3 * i + c] = g.vertProperties[i * np + c];
  return { positions, indices: new Uint32Array(g.triVerts) };
}

/** Quanti punti stanno entro `tol` dalla superficie della mesh (distanza punto–triangolo). */
function touchCount(m: IndexedMesh, pts: Vec3[], tol: number): number {
  const P = m.positions, I = m.indices;
  let n = 0;
  for (const p of pts) {
    for (let t = 0; t < I.length; t += 3) {
      const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
      // scarto rapido con la bounding box del triangolo
      if (p[0] < Math.min(P[a], P[b], P[c]) - tol || p[0] > Math.max(P[a], P[b], P[c]) + tol) continue;
      if (p[1] < Math.min(P[a + 1], P[b + 1], P[c + 1]) - tol || p[1] > Math.max(P[a + 1], P[b + 1], P[c + 1]) + tol) continue;
      if (p[2] < Math.min(P[a + 2], P[b + 2], P[c + 2]) - tol || p[2] > Math.max(P[a + 2], P[b + 2], P[c + 2]) + tol) continue;
      if (pointTriangleDistance(p, [P[a], P[a + 1], P[a + 2]], [P[b], P[b + 1], P[b + 2]], [P[c], P[c + 1], P[c + 2]]) <= tol) {
        n++;
        break;
      }
    }
  }
  return n;
}

/** Distanza di p dal triangolo abc (Ericson, Real-Time Collision Detection §5.1.5). */
function pointTriangleDistance(p: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  const sub = (u: Vec3, v: Vec3): Vec3 => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  const at = (q: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  if (d1 <= 0 && d2 <= 0) return at(a);
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return at(b);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return at([a[0] + ab[0] * v, a[1] + ab[1] * v, a[2] + ab[2] * v]);
  }
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return at(c);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return at([a[0] + ac[0] * w, a[1] + ac[1] * w, a[2] + ac[2] * w]);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return at([b[0] + (c[0] - b[0]) * w, b[1] + (c[1] - b[1]) * w, b[2] + (c[2] - b[2]) * w]);
  }
  const den = 1 / (va + vb + vc);
  const v = vb * den, w = vc * den;
  return at([a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w]);
}

/** Esegue il taglio a stampo. */
export function moldCut(w: ManifoldWasm, model: IndexedMesh, p: MoldCutParams, meanEdge: number): MoldCutResult {
  if (!p.open) {
    if (!(p.depth >= 0)) throw new MoldCutError('Profondità non valida.');
    if (!(p.gap >= 0) || p.gap > 5) throw new MoldCutError('Gioco non valido (0–5 mm).');
  }
  const d = norm(p.direction);
  const P = model.positions;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < P.length; i += 3) {
    const h = P[i] * d[0] + P[i + 1] * d[1] + P[i + 2] * d[2];
    if (h < lo) lo = h;
    if (h > hi) hi = h;
  }
  const range: [number, number] = [lo, hi];
  const minStep = meanEdge * 0.25;
  const warnings: string[] = [];
  let A: M;
  try {
    A = toMan(w, model);
    if (A.status() !== 'NoError') throw new Error(A.status());
  } catch {
    throw new MoldCutError('Il modello non è un solido chiuso e manifold: usa prima "Analisi e riparazione".');
  }
  const trash: M[] = [A];
  try {
    const vModel = A.volume();
    const cutter = buildMoldMesh(p, range, minStep, 0);
    const C = toMan(w, cutter.mesh);
    trash.push(C);
    if (C.status() !== 'NoError') throw new MoldCutError('Impossibile costruire lo stampo: semplifica il contorno.');
    if (p.open) {
      const L = A.intersect(C), R = A.subtract(C);
      trash.push(L, R);
      if (L.isEmpty() || R.isEmpty()) throw new MoldCutError('La linea non attraversa il modello: deve passare sopra al modello da un bordo all\'altro (visto da questa direzione).');
      const ls = L.decompose(), rs = R.decompose();
      trash.push(...ls, ...rs);
      const minVol = vModel * 1e-6;
      const keep = (xs: M[]) => xs.filter((x) => x.volume() > minVol);
      const lk = keep(ls), rk = keep(rs);
      const dropped = ls.length + rs.length - lk.length - rk.length;
      if (dropped) warnings.push(`${dropped} frammenti microscopici scartati.`);
      const parts = [...lk, ...rk].map(fromMan);
      return { parts, leftCount: lk.length, cutFace: null, volumes: { model: vModel, parts: [...lk, ...rk].map((x) => x.volume()), removedByGap: 0, removedByEdge: 0 }, warnings };
    }
    // pezzo: stampo ristretto del gioco; resto: modello meno lo stampo intero
    let Cp = C;
    // fondo comune a pezzo e sede: quello dello stampo ristretto (il gioco sposta solo le pareti,
    // la quota del fondo è la stessa), così la faccia sta sulla superficie di ENTRAMBE le parti
    let botPoly = cutter.bottom;
    if (p.gap > 0) {
      const inner = buildMoldMesh(p, range, minStep, p.gap);
      botPoly = inner.bottom;
      Cp = toMan(w, inner.mesh);
      trash.push(Cp);
      if (Cp.status() !== 'NoError') throw new MoldCutError('Gioco troppo grande per questo contorno.');
    }
    let piece = A.intersect(Cp), rest = A.subtract(C);
    trash.push(piece, rest);
    // lo stampo attraversa il modello lungo la direzione di taglio: le zone che incontra ma che
    // non toccano il contorno disegnato (es. l'altro braccio dietro la spalla) restano al loro
    // posto, invece di diventare un buco nella parte principale
    const full = A.intersect(C);
    trash.push(full);
    const fullShells = full.decompose();
    trash.push(...fullShells);
    if (fullShells.length > 1) {
      // vertici del contorno usati dallo stampo: stanno sulla superficie del modello E sulle pareti
      // → esattamente sulla superficie della zona tagliata dal contorno
      const fr = cutter.frame;
      const ctrl = fr.poly.map(([x, y], i) => [0, 1, 2].map((c) => fr.e1[c] * x + fr.e2[c] * y + fr.d[c] * fr.hs[i]) as Vec3);
      const step = Math.max(1, Math.floor(ctrl.length / 64));
      const probe = ctrl.filter((_, i) => i % step === 0);
      const tol = Math.max(1e-3, fr.rEq * 1e-3);
      const near = fullShells.map((sh) => touchCount(fromMan(sh), probe, tol));
      const best = Math.max(...near);
      const stray = fullShells.filter((_, i) => near[i] < Math.max(1, best * 0.05));
      if (stray.length && stray.length < fullShells.length) {
        let S = stray[0];
        for (let i = 1; i < stray.length; i++) {
          S = S.add(stray[i]);
          trash.push(S);
        }
        piece = piece.subtract(S);
        rest = rest.add(S);
        trash.push(piece, rest);
        warnings.push(`Lo stampo attraversava anche ${stray.length === 1 ? "un'altra zona" : `${stray.length} altre zone`} del modello lungo la direzione di taglio: ${stray.length === 1 ? 'è rimasta' : 'sono rimaste'} nella parte principale.`);
      }
    }
    const v0 = piece.volume() + rest.volume();
    // smusso del bordo visibile: la scanalatura a V viene tolta da entrambe le parti
    const groove = buildEdgeGroove(p, minStep);
    if (groove) {
      const G = toMan(w, groove);
      trash.push(G);
      if (G.status() !== 'NoError') throw new MoldCutError('Impossibile costruire lo smusso del bordo: riducilo o semplifica il contorno.');
      piece = piece.subtract(G);
      rest = rest.subtract(G);
      trash.push(piece, rest);
    }
    if (piece.isEmpty() || piece.volume() < vModel * 1e-7) throw new MoldCutError('Lo stampo non racchiude nessuna parte del modello: controlla direzione e profondità.');
    if (rest.isEmpty()) throw new MoldCutError('Lo stampo racchiude tutto il modello: riduci il contorno o la profondità.');
    let pieceShells = piece.decompose();
    trash.push(...pieceShells);
    // schegge microscopiche rimaste dalla sottrazione delle zone attraversate
    const big = pieceShells.filter((x) => x.volume() > vModel * 1e-6);
    if (big.length < pieceShells.length && big.length) {
      let K = big[0];
      for (let i = 1; i < big.length; i++) {
        K = K.add(big[i]);
        trash.push(K);
      }
      piece = K;
      pieceShells = big;
    }
    if (pieceShells.length > 1) warnings.push(`Il pezzo staccato è formato da ${pieceShells.length} parti separate: lo stampo attraversa anche altre zone del modello lungo la direzione di taglio (es. qualcosa davanti alla zona). Controlla il risultato.`);
    const vPiece = piece.volume(), vRest = rest.volume();
    // fondo della sede: faccia piana per gli incastri (normale dalla sede verso il pezzo)
    const bot = botPoly;
    const tri = earcut(bot.flat());
    const f = cutter.frame;
    const positions: number[] = [];
    for (const [x, y] of bot) for (let c = 0; c < 3; c++) positions.push(f.e1[c] * x + f.e2[c] * y + f.d[c] * cutter.hBottom);
    const nrm: Vec3 = [-f.d[0], -f.d[1], -f.d[2]];
    let area = 0;
    const indices: number[] = [];
    for (let t = 0; t < tri.length; t += 3) {
      const [i, j, k] = [tri[t], tri[t + 1], tri[t + 2]];
      const a = bot[i], b = bot[j], c = bot[k];
      area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
      indices.push(i, k, j); // orientata come la normale −d
    }
    return {
      parts: [fromMan(piece), fromMan(rest)],
      leftCount: 1,
      cutFace: { positions, indices, normal: nrm, area },
      volumes: { model: vModel, parts: [vPiece, vRest], removedByGap: vModel - v0, removedByEdge: v0 - vPiece - vRest },
      warnings,
    };
  } finally {
    for (const x of trash) {
      try {
        x.delete();
      } catch {
        /* già liberato */
      }
    }
  }
}
