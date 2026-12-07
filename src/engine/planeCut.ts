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

/**
 * Zona del taglio limitato (dalla 1.3.0): parallelogramma nel piano con centro e
 * semiassi `u`, `v` (spazio della mesh). Un punto x è dentro se x − center = a·u + b·v
 * (+ componente lungo la normale) con |a| ≤ 1 e |b| ≤ 1. Le coordinate (a, b) sono
 * invarianti per trasformazioni affini: l'interfaccia le calcola in coordinate mondo.
 */
export interface PlaneRegion {
  center: Vec3;
  u: Vec3;
  v: Vec3;
}

/** Coordinate (a, b) di un punto nella zona (minimi quadrati sulla base u, v). */
export function regionCoords(r: PlaneRegion, x: ArrayLike<number>): [number, number] {
  const d = [x[0] - r.center[0], x[1] - r.center[1], x[2] - r.center[2]];
  const uu = r.u[0] * r.u[0] + r.u[1] * r.u[1] + r.u[2] * r.u[2];
  const vv = r.v[0] * r.v[0] + r.v[1] * r.v[1] + r.v[2] * r.v[2];
  const uv = r.u[0] * r.v[0] + r.u[1] * r.v[1] + r.u[2] * r.v[2];
  const du = d[0] * r.u[0] + d[1] * r.u[1] + d[2] * r.u[2];
  const dv = d[0] * r.v[0] + d[1] * r.v[1] + d[2] * r.v[2];
  const det = uu * vv - uv * uv || 1e-30;
  return [(du * vv - dv * uv) / det, (dv * uu - du * uv) / det];
}

/**
 * Una sezione (regione connessa della faccia di taglio) è tagliata se il centro del suo
 * rettangolo d'ingombro, in coordinate (a, b) della zona, è dentro la zona.
 */
export function sectionInRegion(aMin: number, aMax: number, bMin: number, bMax: number): boolean {
  return Math.abs((aMin + aMax) / 2) <= 1 && Math.abs((bMin + bMax) / 2) <= 1;
}

export interface PlanePiece {
  mesh: IndexedMesh;
  /** facce di taglio della parte (triangoli complanari a ciascun piano) */
  caps: { plane: number; positions: number[]; indices: number[]; area: number; side: number }[];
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
  /** taglio limitato: sezioni lasciate intere (fuori dalla zona) e sezioni tagliate, per piano */
  limited?: { plane: number; kept: number; cut: number }[];
}

export class PlaneCutError extends Error {}

function toManifold(wasm: ManifoldWasm, m: IndexedMesh) {
  const mesh = new wasm.Mesh({ numProp: 3, vertProperties: new Float32Array(m.positions), triVerts: new Uint32Array(m.indices) });
  mesh.merge();
  return new wasm.Manifold(mesh);
}

/**
 * Triangoli complanari al piano (faccia di taglio) di una mesh, con l'area. Con `side`
 * solo quelli della parte che sta da quel lato del piano (normale uscente = −side·n).
 */
function capOf(m: IndexedMesh, p: CutPlane, tol: number, side?: number): { positions: number[]; indices: number[]; area: number } {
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
    if (side !== undefined) {
      const dn = (uy * vz - uz * vy) * n[0] + (uz * vx - ux * vz) * n[1] + (ux * vy - uy * vx) * n[2];
      if (dn * side > 0) continue;
    }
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

/** Regioni connesse (per vertici condivisi) di una faccia di taglio. */
function capComponents(cap: { positions: number[]; indices: number[] }): number[][] {
  const nt = cap.indices.length / 3;
  const parent = new Int32Array(cap.positions.length / 3).map((_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  for (let f = 0; f < nt; f++) {
    const a = find(cap.indices[3 * f]);
    for (let k = 1; k < 3; k++) {
      const b = find(cap.indices[3 * f + k]);
      if (a !== b) parent[b] = a;
    }
  }
  const groups = new Map<number, number[]>();
  for (let f = 0; f < nt; f++) {
    const r = find(cap.indices[3 * f]);
    let g = groups.get(r);
    if (!g) groups.set(r, (g = []));
    g.push(f);
  }
  return [...groups.values()];
}

/** Punto (baricentro del triangolo più grande) interno a una regione di faccia di taglio. */
function interiorPoint(cap: { positions: number[]; indices: number[] }, tris: number[]): Vec3 {
  const P = cap.positions, I = cap.indices;
  let best = -1, bestA = -1;
  for (const f of tris) {
    const a = 3 * I[3 * f], b = 3 * I[3 * f + 1], c = 3 * I[3 * f + 2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const ar = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    if (ar > bestA) (bestA = ar), (best = f);
  }
  const a = 3 * I[3 * best], b = 3 * I[3 * best + 1], c = 3 * I[3 * best + 2];
  return [(P[a] + P[b] + P[c]) / 3, (P[a + 1] + P[b + 1] + P[c + 1]) / 3, (P[a + 2] + P[b + 2] + P[c + 2]) / 3];
}

/** Il punto (sul piano) cade in un triangolo della faccia di taglio? (test nel piano, con tolleranza) */
function capContains(cap: { positions: number[]; indices: number[] }, n: Vec3, p: Vec3, tol: number): boolean {
  const P = cap.positions, I = cap.indices;
  for (let f = 0; f < I.length / 3; f++) {
    let sgn = 0;
    let ok = true;
    for (let k = 0; k < 3 && ok; k++) {
      const a = 3 * I[3 * f + k], b = 3 * I[3 * f + ((k + 1) % 3)];
      const ex = P[b] - P[a], ey = P[b + 1] - P[a + 1], ez = P[b + 2] - P[a + 2];
      const px = p[0] - P[a], py = p[1] - P[a + 1], pz = p[2] - P[a + 2];
      // (e × (p − a)) · n
      const s = (ey * pz - ez * py) * n[0] + (ez * px - ex * pz) * n[1] + (ex * py - ey * px) * n[2];
      const len = Math.hypot(ex, ey, ez) || 1;
      if (Math.abs(s) / len <= tol) continue;
      const sg = Math.sign(s);
      if (sgn === 0) sgn = sg;
      else if (sg !== sgn) ok = false;
    }
    if (ok) return true;
  }
  return false;
}

/**
 * Esegue uno o più tagli. Con più piani ogni parte viene ritagliata da ogni piano
 * successivo. `splitDisconnected` separa le parti non connesse (es. due gambe
 * tagliate dallo stesso piano).
 */
export function planeCut(
  wasm: ManifoldWasm,
  mesh: IndexedMesh,
  planes: CutPlane[],
  opts: { splitDisconnected: boolean; regions?: (PlaneRegion | null | undefined)[] },
): PlaneCutResult {
  const regions = planes.map((_, i) => opts.regions?.[i] ?? null);
  const limited = regions.some((r) => r);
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
    // taglio limitato: le parti vanno separate per poter riunire quelle unite da sezioni fuori zona
    if (opts.splitDisconnected || limited) {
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
        if (cap.area > 0) pc.caps.push({ plane: i, side: pc.sides[i], ...cap });
        const a = cap.area;
        if (pc.sides[i] > 0) ap += a;
        else an += a;
      }
      return { plane: i, areaPositive: ap, areaNegative: an, mismatch: Math.abs(ap - an) / Math.max(ap, an, 1e-12) };
    });
    if (!limited) return { pieces, sections, originalVolume };

    // ---- taglio limitato: riunisce le parti separate da sezioni fuori dalla zona
    const parent = pieces.map((_, i) => i);
    const find = (x: number): number => {
      while (parent[x] !== x) x = parent[x] = parent[parent[x]];
      return x;
    };
    const stats: NonNullable<PlaneCutResult['limited']> = [];
    regions.forEach((r, i) => {
      if (!r) return;
      const st = { plane: i, kept: 0, cut: 0 };
      stats.push(st);
      const n = planes[i].normal;
      pieces.forEach((pc, k) => {
        if (pc.sides[i] < 0) return;
        const cap = pc.caps.find((c) => c.plane === i);
        if (!cap) return;
        for (const tris of capComponents(cap)) {
          let aMin = Infinity, aMax = -Infinity, bMin = Infinity, bMax = -Infinity;
          for (const f of tris) for (let q = 0; q < 3; q++) {
            const v = 3 * cap.indices[3 * f + q];
            const [a, b] = regionCoords(r, [cap.positions[v], cap.positions[v + 1], cap.positions[v + 2]]);
            aMin = Math.min(aMin, a), aMax = Math.max(aMax, a), bMin = Math.min(bMin, b), bMax = Math.max(bMax, b);
          }
          if (sectionInRegion(aMin, aMax, bMin, bMax)) {
            st.cut++;
            continue;
          }
          st.kept++;
          const p = interiorPoint(cap, tris);
          const other = pieces.findIndex((o) => o.sides[i] < 0 && o.caps.some((c) => c.plane === i && capContains(c, n, p, tol * 10)));
          if (other < 0) throw new PlaneCutError('Taglio limitato: impossibile riunire una sezione fuori dalla zona (faccia corrispondente non trovata).');
          const ra = find(k), rb = find(other);
          if (ra !== rb) parent[rb] = ra;
        }
      });
    });
    if (stats.every((s) => s.cut === 0)) throw new PlaneCutError('Nessuna sezione dentro la zona di taglio: allargare la zona o spostarla sul contorno da tagliare.');
    const groups = new Map<number, number[]>();
    pieces.forEach((_, k) => {
      const g = find(k);
      groups.set(g, [...(groups.get(g) ?? []), k]);
    });
    if (groups.size < 2) {
      throw new PlaneCutError('Il taglio limitato non separa il modello: le parti restano collegate fuori dalla zona (es. da un braccio o da un oggetto). Allargare la zona o aggiungere un piano.');
    }
    const merged: PlanePiece[] = [];
    for (const ks of groups.values()) {
      if (ks.length === 1) {
        merged.push(pieces[ks[0]]);
        continue;
      }
      let man = finals[ks[0]].man as unknown as { add(o: unknown): typeof man; volume(): number; delete(): void; getMesh(): never };
      for (const k of ks.slice(1)) {
        const next = man.add(finals[k].man);
        if (man !== (finals[ks[0]].man as unknown)) man.delete();
        man = next;
      }
      toDelete.push(man);
      // lati: quelli della parte più voluminosa del gruppo
      const main = ks.reduce((a, b) => (pieces[a].volume >= pieces[b].volume ? a : b));
      const m = fromManifold(man);
      const caps = planes.flatMap((p, i) =>
        [1, -1].flatMap((side) => {
          const c = capOf(m, p, tol, side);
          return c.area > 0 ? [{ plane: i, side, ...c }] : [];
        }),
      );
      merged.push({ mesh: m, sides: pieces[main].sides, volume: man.volume(), caps });
    }
    return { pieces: merged, sections, originalVolume, limited: stats };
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
