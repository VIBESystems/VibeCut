import { Matrix4, Quaternion, Vector3 } from 'three';
import type { ManifoldWasm } from './manifoldAdapter';
import { fromManifold } from './repair/meshRepair';
import type { IndexedMesh, Vec3 } from './types';

/**
 * Incastri tra due parti (Fase 6), con booleane Manifold-3D.
 *
 * Sistema locale di ogni incastro: origine nel punto sulla faccia di taglio,
 * asse Z = direzione di inserimento da A verso B (normale della faccia di taglio).
 *
 *  - maschio/femmina: il perno (da −baseDepth a +height) viene UNITO ad A; in B si
 *    scava la sede (raggio + tolleranza, profondità height + tolleranza di profondità).
 *  - perno separato: si scavano sedi in A (profondità baseDepth) e in B (height);
 *    i perni diventano componenti indipendenti da stampare a parte.
 * Smussi: in punta al perno e all'imbocco delle sedi (invito).
 * Le tolleranze sono sempre quelle impostate dall'utente: nessun valore imposto.
 */
/**
 * 'dkey' (1.9.0): cilindro con un lato piatto (sezione a D), non ruota nella sede.
 * 'lkey' (1.11.0): sezione a L (lato = diametro, braccia spesse LKEY_ARM·diametro), non ruota.
 */
export type ConnectorShape = 'cylinder' | 'cone' | 'rect' | 'polygon' | 'extension' | 'dkey' | 'lkey';
export type ConnectorMode = 'malefemale' | 'dowel';

export interface ConnectorParams {
  shape: ConnectorShape;
  mode: ConnectorMode;
  /** diametro (cilindro, poligono: diametro circoscritto; cono: diametro di base) */
  diameter: number;
  /** cono: diametro in punta */
  tipDiameter: number;
  /** rettangolare: lati (asse X e Y del sistema dell'incastro) */
  width: number;
  depth: number;
  /** poligono: numero di lati */
  sides: number;
  /** lunghezza del perno dentro B (sporgenza) */
  height: number;
  /** lunghezza del perno dentro A (radice del maschio / sede in A per il perno separato) */
  baseDepth: number;
  /** gioco radiale (per lato) */
  tolerance: number;
  /** profondità aggiuntiva delle sedi */
  depthTolerance: number;
  /** smusso in punta e all'imbocco delle sedi (0 = nessuno) */
  chamfer: number;
  /** rotazione attorno all'asse (gradi): orienta rettangoli e poligoni */
  rotation: number;
  /**
   * Rastremazione verso la punta (cilindro, rettangolo, poligono), in % della sezione:
   * 0 = nessuna; 15 = in punta la sezione è l'85% di quella nominale. La sede segue
   * lo stesso profilo allargato del gioco radiale (gioco costante su tutta l'altezza).
   * Facoltativa: gli incastri salvati prima della 1.4 non la hanno (= 0).
   */
  taper?: number;
  /** quota (in % dell'altezza in B) da cui inizia il restringimento; prima la sezione è piena */
  taperStart?: number;
  /**
   * Prolungamento (shape 'extension', dalla 1.6.0): il perno ha la forma del contorno della
   * faccia di taglio della parte A e la prolunga dentro B. `profile`: contorni (xy, mm) nel
   * sistema dell'incastro; `profileZ`: quota minima del contorno e quota più profonda della
   * faccia (verso B); `height` è la lunghezza oltre il punto più profondo; `inset` il rientro
   * del perno dal bordo della faccia.
   */
  profile?: [number, number][][];
  profileZ?: [number, number];
  inset?: number;
}

export interface ConnectorPlacement {
  point: Vec3;
  /** asse di inserimento (da A verso B), unitario */
  axis: Vec3;
}

export interface ConnectorCheck {
  index: number;
  /** volume della sede che esce da B (o da A per il perno separato): parete sfondata */
  holeOutsideB: number;
  holeOutsideA: number;
  /** volume della radice del perno che resta fuori da A (maschio non ancorato) */
  baseOutsideA: number;
  /** interferenza nell'assemblaggio: volume del perno che compenetra le parti forate */
  interference: number;
  ok: boolean;
  problems: string[];
}

export interface ConnectorResult {
  a: IndexedMesh;
  b: IndexedMesh;
  dowels: IndexedMesh[];
  checks: ConnectorCheck[];
  spacing: { minDistance: number; required: number; ok: boolean };
  ok: boolean;
  volumes: { aBefore: number; aAfter: number; bBefore: number; bAfter: number; dowels: number };
}

type M = {
  add(o: M): M;
  subtract(o: M): M;
  intersect(o: M): M;
  transform(m: number[]): M;
  translate(v: Vec3): M;
  volume(): number;
  isEmpty(): boolean;
  status(): string;
  delete(): void;
  getMesh(): never;
};

/** Raggio dell'ingombro in pianta (per distanze dai bordi e tra incastri). */
export function footprintRadius(p: ConnectorParams): number {
  if (p.shape === 'extension') {
    let m = 0;
    for (const poly of p.profile ?? []) for (const [x, y] of poly) m = Math.max(m, Math.hypot(x, y));
    return m + p.tolerance;
  }
  const r = p.shape === 'rect' ? Math.hypot(p.width, p.depth) / 2 : p.shape === 'lkey' ? (p.diameter / 2) * Math.SQRT2 : p.diameter / 2;
  return r + p.tolerance + p.chamfer;
}

/**
 * Fattore di scala della sezione nominale alla quota z (sistema dell'incastro):
 * 1 fino a taperStart·altezza, poi lineare fino a 1 − taper in punta (z = altezza);
 * oltre la punta (fondo della sede) resta quello della punta. Il cono ha la sua conicità.
 */
export function taperScale(p: ConnectorParams, z: number): number {
  const t = (p.taper ?? 0) / 100;
  if (!(t > 0) || p.shape === 'cone') return 1;
  const zs = (p.height * (p.taperStart ?? 50)) / 100;
  if (z <= zs) return 1;
  return 1 - t * Math.min(1, (z - zs) / Math.max(1e-9, p.height - zs));
}

export function validateParams(p: ConnectorParams): string[] {
  const e: string[] = [];
  if (p.shape === 'extension') {
    if (!p.profile?.length || p.profile.some((c) => c.length < 3) || !p.profileZ) e.push('Contorno della faccia di taglio non disponibile per il prolungamento.');
    if (p.mode !== 'malefemale') e.push('Il prolungamento è un incastro maschio/femmina.');
    if (!(p.height > 0)) e.push('La lunghezza del prolungamento deve essere maggiore di zero.');
    if (!((p.inset ?? 0) >= 0)) e.push('Il rientro dal bordo non può essere negativo.');
    if (!(p.tolerance >= 0)) e.push('La tolleranza non può essere negativa.');
    if (!(p.depthTolerance >= 0)) e.push('La tolleranza di profondità non può essere negativa.');
    if (p.taper !== undefined && !(p.taper >= 0 && p.taper <= 60)) e.push('La rastremazione deve essere tra 0 e 60%.');
    if (p.taperStart !== undefined && !(p.taperStart >= 0 && p.taperStart < 100)) e.push("L'inizio della rastremazione deve essere tra 0 e 99% dell'altezza.");
    return e;
  }
  const pos = (v: number, n: string) => !(v > 0) && e.push(`${n} deve essere maggiore di zero.`);
  if (p.shape === 'rect') {
    pos(p.width, 'Larghezza');
    pos(p.depth, 'Profondità del rettangolo');
  } else pos(p.diameter, 'Diametro');
  if (p.shape === 'cone' && !(p.tipDiameter > 0 && p.tipDiameter < p.diameter)) e.push('Il diametro in punta del cono deve essere positivo e minore del diametro di base.');
  if (p.shape === 'polygon' && !(p.sides >= 3 && p.sides <= 64)) e.push('Il poligono deve avere da 3 a 64 lati.');
  pos(p.height, 'Altezza');
  pos(p.baseDepth, 'Profondità nella parte A');
  if (!(p.tolerance >= 0)) e.push('La tolleranza non può essere negativa.');
  if (!(p.depthTolerance >= 0)) e.push('La tolleranza di profondità non può essere negativa.');
  if (!(p.chamfer >= 0)) e.push('Lo smusso non può essere negativo.');
  if (p.taper !== undefined && !(p.taper >= 0 && p.taper <= 60)) e.push('La rastremazione deve essere tra 0 e 60%.');
  if (p.taperStart !== undefined && !(p.taperStart >= 0 && p.taperStart < 100)) e.push("L'inizio della rastremazione deve essere tra 0 e 99% dell'altezza.");
  const minSize = (p.shape === 'rect' ? Math.min(p.width, p.depth) : p.shape === 'cone' ? p.tipDiameter : p.shape === 'lkey' ? p.diameter * LKEY_ARM : p.diameter) * taperScale(p, p.height);
  if (p.chamfer * 2 >= minSize) e.push('Lo smusso è troppo grande rispetto alla sezione del perno.');
  if (p.chamfer >= p.height) e.push('Lo smusso è maggiore dell\'altezza del perno.');
  return e;
}

/** Matrice: sistema dell'incastro (Z = asse) → spazio della mesh. */
export function connectorFrame(pl: ConnectorPlacement, rotationDeg: number): Matrix4 {
  const axis = new Vector3(...pl.axis).normalize();
  const q = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), axis);
  const qr = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), (rotationDeg * Math.PI) / 180);
  return new Matrix4().compose(new Vector3(...pl.point), q.multiply(qr), new Vector3(1, 1, 1));
}

/** Profondità del lato piatto del perno a D, in frazione del raggio. */
export const DKEY_CUT = 0.5;
/** Spessore delle braccia del perno a L, in frazione del lato (diametro). */
export const LKEY_ARM = 0.4;

/**
 * Contorno (antiorario) della sezione a L: quadrato di lato `2h` centrato nell'origine, braccia
 * spesse `t` lungo il lato inferiore e sinistro, allargato di `g` per lato (spigoli vivi: è
 * l'offset esatto del poligono). Stellato rispetto al vertice 0: si triangola a ventaglio.
 */
export function lkeyRing(h: number, t: number, g: number): [number, number][] {
  const o = h + g, c = -h + t + g;
  return [[-o, -o], [o, -o], [o, c], [c, c], [c, o], [-o, o]];
}

/**
 * Solido del perno o della sede nel sistema locale: sezione `grow` più grande
 * della nominale, da z0 a z1, smusso in punta (z1) e/o alla base (z0).
 */
function profileSolid(w: ManifoldWasm, p: ConnectorParams, grow: number, z0: number, z1: number, chamferTop: number, chamferBottom: number): M {
  const Man = w.Manifold;
  const segs = p.shape === 'polygon' ? Math.round(p.sides) : 48;
  const parts: M[] = [];
  // raggio alla quota z: per il cono la conicità è definita sull'intervallo NOMINALE del
  // perno [−baseDepth, height], uguale per perno e sede (stesso angolo → gioco costante);
  // per le altre forme la rastremazione scala la sezione NOMINALE e poi aggiunge `grow`
  const rAt = (z: number) => {
    if (p.shape !== 'cone') return (p.diameter / 2) * taperScale(p, z) + grow;
    const t = (z + p.baseDepth) / (p.baseDepth + p.height);
    return p.diameter / 2 + (p.tipDiameter / 2 - p.diameter / 2) * t + grow;
  };
  const ct = Math.max(0, chamferTop), cb = Math.max(0, chamferBottom);
  // riduzione (smusso) del raggio o del semilato alla quota z: lineare tra i punti di rottura
  const red = (z: number) => Math.max(0, cb - (z - z0)) + Math.max(0, ct - (z1 - z));
  const seg = (za: number, zb: number) => {
    if (zb - za <= 1e-9) return;
    const sa = red(za), sb = red(zb);
    if (p.shape === 'rect') {
      const ka = taperScale(p, za), kb = taperScale(p, zb);
      const Wa = p.width * ka + 2 * grow - 2 * sa, Da = p.depth * ka + 2 * grow - 2 * sa;
      const Wb = p.width * kb + 2 * grow - 2 * sb, Db = p.depth * kb + 2 * grow - 2 * sb;
      const cs = w.CrossSection.square([Wa, Da], true);
      const ex = Man.extrude(cs, zb - za, 0, 0, [Wb / Wa, Db / Da]) as M;
      cs.delete();
      parts.push(ex.translate([0, 0, za]));
      ex.delete();
    } else if (p.shape === 'lkey') {
      // sezione a L: anelli esatti alle due quote (rastremazione e smussi) uniti da un loft
      const ring = (z: number, s: number) => {
        const k = taperScale(p, z);
        return lkeyRing((p.diameter / 2) * k, LKEY_ARM * p.diameter * k, grow - s);
      };
      const A = ring(za, sa), B = ring(zb, sb);
      const n = A.length;
      const vp = new Float32Array(n * 2 * 3);
      A.forEach(([x, y], i) => vp.set([x, y, za], 3 * i));
      B.forEach(([x, y], i) => vp.set([x, y, zb], 3 * (n + i)));
      const tv: number[] = [];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        tv.push(i, j, n + j, i, n + j, n + i);
      }
      for (let i = 1; i + 1 < n; i++) tv.push(0, i + 1, i, n, n + i, n + i + 1);
      const mesh = new w.Mesh({ numProp: 3, vertProperties: vp, triVerts: new Uint32Array(tv) });
      parts.push(new w.Manifold(mesh) as M);
    } else if (p.shape === 'dkey') {
      // sezione a D: cerchio tagliato da un lato piatto a metà raggio (nominale) dal bordo; il
      // gioco sposta anche il piatto (gioco costante). Estrusione con scala per la rastremazione.
      const Ra = rAt(za) - sa, Rb = rAt(zb) - sb;
      const flatA = Ra - DKEY_CUT * (p.diameter / 2) * taperScale(p, za);
      const circ = w.CrossSection.circle(Ra, segs);
      const box = w.CrossSection.square([2 * Ra, 4 * Ra], true).translate([flatA - Ra, 0]);
      const cs = circ.intersect(box);
      const ex = Man.extrude(cs, zb - za, 0, 0, [Rb / Ra, Rb / Ra]) as M;
      [circ, box, cs].forEach((x: { delete(): void }) => x.delete());
      parts.push(ex.translate([0, 0, za]));
      ex.delete();
    } else {
      const c = Man.cylinder(zb - za, rAt(za) - sa, rAt(zb) - sb, segs, false) as M;
      parts.push(c.translate([0, 0, za]));
      c.delete();
    }
  };
  // punti di rottura del profilo: estremi, fine/inizio degli smussi, inizio della rastremazione
  const breaks = [z0, z0 + cb, z1 - ct, z1];
  if ((p.taper ?? 0) > 0 && p.shape !== 'cone') breaks.push((p.height * (p.taperStart ?? 50)) / 100, p.height);
  const zs = [...new Set(breaks.filter((z) => z >= z0 && z <= z1).sort((a, b) => a - b))];
  for (let i = 0; i + 1 < zs.length; i++) seg(zs[i], zs[i + 1]);
  let s = parts[0];
  for (let i = 1; i < parts.length; i++) {
    const u = s.add(parts[i]);
    s.delete();
    parts[i].delete();
    s = u;
  }
  return s;
}

/** Smusso d'invito: allargamento verso l'imbocco (negativo = sede più larga all'estremo). */
function holeSolid(w: ManifoldWasm, p: ConnectorParams, z0: number, z1: number, entryAtTop: boolean): M {
  // sede con invito: unione della sede + tronco all'imbocco, che è SEMPRE sulla faccia di
  // taglio (z = 0): per la sede in B l'invito va da 0 a +c, per la sede in A da −c a 0
  const base = profileSolid(w, p, p.tolerance, z0, z1, 0, 0);
  if (!(p.chamfer > 0)) return base;
  const c = p.chamfer;
  z0 = entryAtTop ? z0 : 0;
  z1 = entryAtTop ? 0 : z1;
  // invito: tronco che parte allargato di `c` all'imbocco e si raccorda alla sede
  // (profileSolid riduce la sezione di `chamferTop` in z1 e di `chamferBottom` in z0:
  //  con sezione allargata di c, l'estremo NON ridotto è quello più largo = imbocco)
  const entry = entryAtTop ? profileSolid(w, p, p.tolerance + c, z1 - c, z1, 0, c) : profileSolid(w, p, p.tolerance + c, z0, z0 + c, c, 0);
  const u = base.add(entry);
  base.delete();
  entry.delete();
  return u;
}

/**
 * Prolungamento: prisma con la sezione del contorno della faccia di taglio (rientrata di
 * `inset`, allargata di `grow`), dalla quota del contorno (con 0,3 mm di margine verso A)
 * fino a `profileZ[1] + height` (+ `extra` per la sede), che si restringe verso la punta da
 * taperStart. La conicità è definita sul raggio equivalente della sezione nominale, uguale
 * per perno e sede (gioco ≈ costante). Il perno vero è questo prisma ∩ (A ∪ B).
 */
function extensionSolid(w: ManifoldWasm, p: ConnectorParams, grow: number, extra: number): M {
  const [zMin, zDeep] = p.profileZ!;
  const z0 = zMin - 0.3, tip = zDeep + p.height;
  const raw = new w.CrossSection(p.profile as never, 'EvenOdd');
  const nominal = raw.offset(-(p.inset ?? 0), 'Round', 2, 48);
  const cs = (grow ? nominal.offset(grow, 'Round', 2, 48) : nominal).simplify(1e-3);
  const area0 = nominal.area();
  raw.delete();
  if (cs !== nominal) nominal.delete();
  if (!(area0 > 1e-6) || !(cs.area() > 1e-6)) {
    cs.delete();
    throw new ConnectorError('Il rientro dal bordo è troppo grande: il prolungamento non ha sezione.');
  }
  const R = Math.sqrt(area0 / Math.PI);
  const t = (p.taper ?? 0) / 100;
  const kTip = t > 0 ? ((1 - t) * R + grow) / (R + grow) : 1;
  const zs = Math.min(tip, Math.max(z0, zDeep + (p.height * (p.taperStart ?? 50)) / 100));
  const parts: M[] = [];
  const put = (m: M, z: number) => {
    parts.push(m.translate([0, 0, z]));
    m.delete();
  };
  if (zs - z0 > 1e-6) put(cs.extrude(zs - z0) as never, z0);
  if (tip - zs > 1e-6) put(cs.extrude(tip - zs, 0, 0, kTip) as never, zs);
  if (extra > 0) {
    const ct = cs.scale(kTip);
    put(ct.extrude(extra) as never, tip);
    ct.delete();
  }
  cs.delete();
  let s = parts[0];
  for (let i = 1; i < parts.length; i++) {
    const u = s.add(parts[i]);
    s.delete();
    parts[i].delete();
    s = u;
  }
  return s;
}

function toManifold(w: ManifoldWasm, m: IndexedMesh): M {
  const mesh = new w.Mesh({ numProp: 3, vertProperties: new Float32Array(m.positions), triVerts: new Uint32Array(m.indices) });
  mesh.merge();
  return new w.Manifold(mesh) as M;
}

export class ConnectorError extends Error {}

export function buildConnectors(w: ManifoldWasm, meshA: IndexedMesh, meshB: IndexedMesh, placements: ConnectorPlacement[], p: ConnectorParams): ConnectorResult {
  const errs = validateParams(p);
  if (errs.length) throw new ConnectorError(errs.join(' '));
  if (!placements.length) throw new ConnectorError('Nessun incastro da creare.');
  let A: M, B: M;
  try {
    A = toManifold(w, meshA);
    B = toManifold(w, meshB);
  } catch {
    throw new ConnectorError('Le parti non sono solidi chiusi e manifold: ripararle prima di creare gli incastri.');
  }
  const trash: M[] = [];
  const keep = <T extends M>(x: T) => (trash.push(x), x);
  try {
    const vA0 = A.volume(), vB0 = B.volume();
    const eps = Math.max(0.01, 0.02 * (p.shape === 'rect' ? Math.min(p.width, p.depth) : p.diameter));
    const checks: ConnectorCheck[] = [];
    const males: M[] = [], holesA: M[] = [], holesB: M[] = [], dowels: M[] = [];
    const model = keep(A.add(B)); // solido originale (A ∪ B)
    placements.forEach((pl, i) => {
      const T = connectorFrame(pl, p.rotation).elements as unknown as number[];
      const place = (m: M) => {
        const t = keep(m.transform(T));
        m.delete();
        return t;
      };
      // Le sedi coprono l'intera lunghezza del perno: su una faccia di taglio CURVA parte
      // del perno sotto il punto d'appoggio può trovarsi nell'altra parte. Sottrarre una
      // sede da una parte rimuove solo il materiale di quella parte, quindi è sicuro.
      if (p.shape === 'extension') {
        // il prolungamento segue la forma del pezzo: solo la parte dentro il modello originale
        // (le zone vuote attraversate dal prisma, es. un solco attorno al pezzo, restano vuote)
        males.push(keep(place(extensionSolid(w, p, 0, 0)).intersect(model)));
        holesB.push(place(extensionSolid(w, p, p.tolerance, p.depthTolerance)));
      } else if (p.mode === 'malefemale') {
        males.push(place(profileSolid(w, p, 0, -p.baseDepth, p.height, p.chamfer, 0)));
        holesB.push(place(holeSolid(w, p, -(p.baseDepth + eps), p.height + p.depthTolerance, false)));
      } else {
        dowels.push(place(profileSolid(w, p, 0, -p.baseDepth, p.height, p.chamfer, p.chamfer)));
        holesA.push(place(holeSolid(w, p, -(p.baseDepth + p.depthTolerance), p.height + eps, true)));
        holesB.push(place(holeSolid(w, p, -(p.baseDepth + eps), p.height + p.depthTolerance, false)));
      }
      checks.push({ index: i, holeOutsideA: 0, holeOutsideB: 0, baseOutsideA: 0, interference: 0, ok: true, problems: [] });
    });
    const union = (list: M[]) => {
      let u: M | null = null;
      for (const m of list) u = u ? keep(u.add(m)) : m;
      return u;
    };
    let A2 = A, B2 = B;
    if (males.length) A2 = keep(A.add(union(males)!));
    if (holesA.length) A2 = keep(A2.subtract(union(holesA)!));
    if (holesB.length) B2 = keep(B.subtract(union(holesB)!));
    if (A2.status() !== 'NoError' || B2.status() !== 'NoError') throw new ConnectorError('Le operazioni booleane non sono riuscite.');

    // verifiche per incastro
    const holeR = footprintRadius(p);
    const tolV = (h: M) => 1e-3 + 1e-4 * h.volume();
    placements.forEach((pl, i) => {
      const c = checks[i];
      const T = connectorFrame(pl, p.rotation).elements as unknown as number[];
      // sfondamento: parte della sede fuori dal modello originale (verso l'aria)
      const air = (h: M) => keep(h.subtract(model)).volume();
      if (p.shape === 'extension') {
        // solo oltre il punto più profondo della faccia: prima la sede attraversa il pezzo
        // tagliato e l'eventuale solco attorno (vuoto ma non è una parete sfondata)
        const L = 4 * holeR + 2, zd = p.profileZ![1];
        const box0 = w.Manifold.cube([L, L, p.height + p.depthTolerance + 2], false) as M;
        const box = keep(box0.translate([-L / 2, -L / 2, zd]).transform(T));
        box0.delete();
        c.holeOutsideB = air(keep(holesB[i].intersect(box)));
      } else c.holeOutsideB = air(holesB[i]);
      if (c.holeOutsideB > tolV(holesB[i])) c.problems.push(`la sede esce dalla parte B (${c.holeOutsideB.toFixed(2)} mm³ nel vuoto): parete troppo sottile o incastro troppo vicino al bordo`);
      if (p.mode === 'dowel') {
        c.holeOutsideA = air(holesA[i]);
        if (c.holeOutsideA > tolV(holesA[i])) c.problems.push(`la sede esce dalla parte A (${c.holeOutsideA.toFixed(2)} mm³ nel vuoto)`);
        const d = dowels[i];
        c.interference = keep(d.intersect(A2)).volume() + keep(d.intersect(B2)).volume();
      } else if (p.shape === 'extension') {
        c.interference = keep(males[i].intersect(B2)).volume();
      } else {
        const rootSolid = profileSolid(w, p, 0, -p.baseDepth, 0, 0, 0);
        const root = keep(rootSolid.transform(T));
        rootSolid.delete();
        // la radice deve stare dentro il modello e prevalentemente in A (ancoraggio)
        c.baseOutsideA = keep(root.subtract(A)).volume();
        const rootAir = air(root);
        if (rootAir > tolV(root) || c.baseOutsideA > 0.5 * root.volume()) c.problems.push(`la radice del perno non è ancorata nella parte A (${c.baseOutsideA.toFixed(2)} mm³ fuori da A): parte A troppo sottile in quel punto`);
        // perno intero nella posizione di assemblaggio contro B forata: non deve compenetrare
        c.interference = keep(males[i].intersect(B2)).volume();
      }
      if (c.interference > 1e-3) c.problems.push(`interferenza nell'assemblaggio di ${c.interference.toFixed(3)} mm³ (tolleranza insufficiente)`);
      c.ok = c.problems.length === 0;
    });
    // distanza tra incastri
    let minD = Infinity;
    for (let i = 0; i < placements.length; i++)
      for (let j = i + 1; j < placements.length; j++) {
        const a = placements[i].point, b = placements[j].point;
        minD = Math.min(minD, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
      }
    const required = 2 * holeR + 0.4;
    const spacing = { minDistance: placements.length > 1 ? minD : Infinity, required, ok: placements.length < 2 || minD >= required };
    const ok = checks.every((c) => c.ok) && spacing.ok;
    const dowelMeshes = dowels.map((d) => fromManifold(d as never));
    return {
      a: fromManifold(A2 as never),
      b: fromManifold(B2 as never),
      dowels: dowelMeshes,
      checks,
      spacing,
      ok,
      volumes: { aBefore: vA0, aAfter: A2.volume(), bBefore: vB0, bAfter: B2.volume(), dowels: dowels.reduce((s, d) => s + d.volume(), 0) },
    };
  } finally {
    for (const t of new Set([...trash, A, B])) {
      try {
        t.delete();
      } catch {
        /* già liberato */
      }
    }
  }
}

/**
 * Profilo del prolungamento da una faccia di taglio (triangoli, spazio della mesh):
 * contorni di bordo concatenati e proiettati sul piano perpendicolare all'asse,
 * origine nel baricentro del contorno. Restituisce il punto d'incastro e i dati del
 * profilo per `ConnectorParams` (profile, profileZ). I contorni lunghi vengono
 * ricampionati (al più `maxPoints` punti ciascuno).
 */
export function extensionProfile(positions: ArrayLike<number>, indices: ArrayLike<number>, axis: Vec3, maxPoints = 400): { point: Vec3; profile: [number, number][][]; profileZ: [number, number] } | null {
  // saldatura per posizione (le facce possono avere vertici duplicati)
  const key = (i: number) => `${Math.round(positions[3 * i] * 1e5)},${Math.round(positions[3 * i + 1] * 1e5)},${Math.round(positions[3 * i + 2] * 1e5)}`;
  const id = new Map<string, number>();
  const rep: number[] = [];
  const nV = positions.length / 3;
  const canon = new Int32Array(nV);
  for (let i = 0; i < nV; i++) {
    const k = key(i);
    let c = id.get(k);
    if (c === undefined) {
      c = rep.length;
      id.set(k, c);
      rep.push(i);
    }
    canon[i] = c;
  }
  // spigoli di bordo: usati da un solo triangolo (orientati come nel triangolo)
  const count = new Map<string, number>();
  const tri = indices.length / 3;
  for (let t = 0; t < tri; t++)
    for (let k = 0; k < 3; k++) {
      const a = canon[indices[3 * t + k]], b = canon[indices[3 * t + ((k + 1) % 3)]];
      const ek = a < b ? `${a}_${b}` : `${b}_${a}`;
      count.set(ek, (count.get(ek) ?? 0) + 1);
    }
  const next = new Map<number, number>();
  for (let t = 0; t < tri; t++)
    for (let k = 0; k < 3; k++) {
      const a = canon[indices[3 * t + k]], b = canon[indices[3 * t + ((k + 1) % 3)]];
      if (count.get(a < b ? `${a}_${b}` : `${b}_${a}`) === 1) next.set(a, b);
    }
  if (next.size < 3) return null;
  const loops: number[][] = [];
  const seen = new Set<number>();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop: number[] = [];
    let v: number | undefined = start;
    while (v !== undefined && !seen.has(v)) {
      seen.add(v);
      loop.push(v);
      v = next.get(v);
    }
    if (loop.length >= 3 && v === start) loops.push(loop);
  }
  if (!loops.length) return null;
  const P = (c: number): Vec3 => [positions[3 * rep[c]], positions[3 * rep[c] + 1], positions[3 * rep[c] + 2]];
  // origine: baricentro (per lunghezza) del contorno più lungo
  const main = loops.reduce((a, b) => (b.length > a.length ? b : a));
  const center: Vec3 = [0, 0, 0];
  let L = 0;
  for (let i = 0; i < main.length; i++) {
    const a = P(main[i]), b = P(main[(i + 1) % main.length]);
    const l = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    for (let c = 0; c < 3; c++) center[c] += ((a[c] + b[c]) / 2) * l;
    L += l;
  }
  if (!(L > 0)) return null;
  for (let c = 0; c < 3; c++) center[c] /= L;
  const inv = connectorFrame({ point: center, axis }, 0).invert();
  const local = (p: Vec3) => new Vector3(...p).applyMatrix4(inv);
  let zMin = Infinity, zDeep = -Infinity;
  const profile = loops.map((loop) => {
    const step = Math.max(1, Math.ceil(loop.length / maxPoints));
    const out: [number, number][] = [];
    for (let i = 0; i < loop.length; i += step) {
      const q = local(P(loop[i]));
      out.push([q.x, q.y]);
    }
    for (const v of loop) zMin = Math.min(zMin, local(P(v)).z);
    return out;
  });
  for (let i = 0; i < nV; i++) zDeep = Math.max(zDeep, local([positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]]).z);
  return { point: center, profile, profileZ: [zMin, Math.max(zDeep, zMin)] };
}
