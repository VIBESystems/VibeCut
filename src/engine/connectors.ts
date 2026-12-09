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
export type ConnectorShape = 'cylinder' | 'cone' | 'rect' | 'polygon';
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
  const r = p.shape === 'rect' ? Math.hypot(p.width, p.depth) / 2 : p.diameter / 2;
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
  const minSize = (p.shape === 'rect' ? Math.min(p.width, p.depth) : p.shape === 'cone' ? p.tipDiameter : p.diameter) * taperScale(p, p.height);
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
      if (p.mode === 'malefemale') {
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
    const model = keep(A.add(B)); // solido originale (A ∪ B)
    const tolV = (h: M) => 1e-3 + 1e-4 * h.volume();
    placements.forEach((pl, i) => {
      const c = checks[i];
      const T = connectorFrame(pl, p.rotation).elements as unknown as number[];
      // sfondamento: parte della sede fuori dal modello originale (verso l'aria)
      const air = (h: M) => keep(h.subtract(model)).volume();
      c.holeOutsideB = air(holesB[i]);
      if (c.holeOutsideB > tolV(holesB[i])) c.problems.push(`la sede esce dalla parte B (${c.holeOutsideB.toFixed(2)} mm³ nel vuoto): parete troppo sottile o incastro troppo vicino al bordo`);
      if (p.mode === 'dowel') {
        c.holeOutsideA = air(holesA[i]);
        if (c.holeOutsideA > tolV(holesA[i])) c.problems.push(`la sede esce dalla parte A (${c.holeOutsideA.toFixed(2)} mm³ nel vuoto)`);
        const d = dowels[i];
        c.interference = keep(d.intersect(A2)).volume() + keep(d.intersect(B2)).volume();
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
