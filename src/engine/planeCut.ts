import type { ManifoldWasm } from './manifoldAdapter';
import { fromManifold } from './repair/meshRepair';
import type { IndexedMesh, Vec3 } from './types';

/**
 * Taglio planare (Fase 4) con Manifold-3D (`splitByPlane`): ogni parte risultante è
 * un solido chiuso, con la faccia di taglio generata da Manifold.
 *
 * Piano: { normal (unitaria), offset } con n·x = offset, nello spazio della mesh.
 * Lato positivo = n·x > offset.
 */
export interface CutPlane {
  normal: Vec3;
  offset: number;
}

export interface PlanePiece {
  mesh: IndexedMesh;
  /** facce di taglio della parte (triangoli complanari a ciascun piano) */
  caps: { plane: number; positions: number[]; indices: number[]; area: number }[];
  /** per ogni piano: +1 lato positivo, -1 negativo */
  sides: number[];
  volume: number;
}

export interface SectionCheck {
  plane: number;
  /** area della faccia di taglio sul lato positivo e su quello negativo (mm²) */
  areaPositive: number;
  areaNegative: number;
  /** differenza relativa: le due facce devono coincidere */
  mismatch: number;
}

export interface PlaneCutResult {
  pieces: PlanePiece[];
  sections: SectionCheck[];
  originalVolume: number;
}

export class PlaneCutError extends Error {}

function toManifold(wasm: ManifoldWasm, m: IndexedMesh) {
  const mesh = new wasm.Mesh({ numProp: 3, vertProperties: new Float32Array(m.positions), triVerts: new Uint32Array(m.indices) });
  mesh.merge();
  return new wasm.Manifold(mesh);
}

/** Triangoli complanari al piano (faccia di taglio) di una mesh, con l'area. */
function capOf(m: IndexedMesh, p: CutPlane, tol: number): { positions: number[]; indices: number[]; area: number } {
  const P = m.positions, I = m.indices;
  const n = p.normal;
  let area = 0;
  const remap = new Map<number, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  for (let f = 0; f < I.length / 3; f++) {
    let on = true;
    for (let k = 0; k < 3 && on; k++) {
      const v = 3 * I[3 * f + k];
      if (Math.abs(n[0] * P[v] + n[1] * P[v + 1] + n[2] * P[v + 2] - p.offset) > tol) on = false;
    }
    if (!on) continue;
    const a = 3 * I[3 * f], b = 3 * I[3 * f + 1], c = 3 * I[3 * f + 2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    for (let k = 0; k < 3; k++) {
      const v = I[3 * f + k];
      let r = remap.get(v);
      if (r === undefined) {
        r = positions.length / 3;
        remap.set(v, r);
        positions.push(P[3 * v], P[3 * v + 1], P[3 * v + 2]);
      }
      indices.push(r);
    }
  }
  return { positions, indices, area };
}

/**
 * Esegue uno o più tagli. Con più piani ogni parte viene ritagliata da ogni piano
 * successivo. `splitDisconnected` separa le parti non connesse (es. due gambe
 * tagliate dallo stesso piano).
 */
export function planeCut(wasm: ManifoldWasm, mesh: IndexedMesh, planes: CutPlane[], opts: { splitDisconnected: boolean }): PlaneCutResult {
  if (!planes.length) throw new PlaneCutError('Nessun piano di taglio.');
  let input;
  try {
    input = toManifold(wasm, mesh);
  } catch {
    throw new PlaneCutError('Il modello non è un solido chiuso e manifold: ripararlo prima del taglio (strumento "Analisi e riparazione").');
  }
  const originalVolume = input.volume();
  type Work = { man: { volume(): number; isEmpty(): boolean; splitByPlane(n: Vec3, o: number): [Work['man'], Work['man']]; decompose(): Work['man'][]; delete(): void; getMesh(): never }; sides: number[] };
  let work: Work[] = [{ man: input as Work['man'], sides: [] }];
  const toDelete: { delete(): void }[] = [];
  try {
    planes.forEach((p) => {
      const next: Work[] = [];
      for (const w of work) {
        const [pos, neg] = w.man.splitByPlane(p.normal, p.offset);
        toDelete.push(w.man);
        if (!pos.isEmpty()) next.push({ man: pos, sides: [...w.sides, 1] });
        else pos.delete();
        if (!neg.isEmpty()) next.push({ man: neg, sides: [...w.sides, -1] });
        else neg.delete();
      }
      work = next;
    });
    if (work.length < 2 && planes.length === 1) {
      throw new PlaneCutError('Il piano non attraversa il modello: nessuna parte da separare.');
    }
    let finals: Work[] = work;
    if (opts.splitDisconnected) {
      finals = [];
      for (const w of work) {
        const parts = w.man.decompose();
        if (parts.length > 1) {
          toDelete.push(w.man);
          for (const q of parts) finals.push({ man: q, sides: w.sides });
        } else {
          for (const q of parts) q.delete();
          finals.push(w);
        }
      }
    }
    const pieces: PlanePiece[] = finals.map((w) => ({ mesh: fromManifold(w.man as never), sides: w.sides, volume: w.man.volume(), caps: [] }));
    for (const w of finals) toDelete.push(w.man);
    // verifica: per ogni piano l'area della faccia di taglio deve essere uguale sui due lati
    let diag = 0;
    {
      const P = mesh.positions;
      const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) {
        mn[k] = Math.min(mn[k], P[i + k]);
        mx[k] = Math.max(mx[k], P[i + k]);
      }
      diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]);
    }
    const tol = Math.max(diag * 1e-6, 1e-5);
    const sections: SectionCheck[] = planes.map((p, i) => {
      let ap = 0, an = 0;
      for (const pc of pieces) {
        const cap = capOf(pc.mesh, p, tol);
        if (cap.area > 0) pc.caps.push({ plane: i, ...cap });
        const a = cap.area;
        if (pc.sides[i] > 0) ap += a;
        else an += a;
      }
      return { plane: i, areaPositive: ap, areaNegative: an, mismatch: Math.abs(ap - an) / Math.max(ap, an, 1e-12) };
    });
    return { pieces, sections, originalVolume };
  } finally {
    for (const d of new Set(toDelete)) {
      try {
        d.delete();
      } catch {
        /* già liberato */
      }
    }
  }
}
