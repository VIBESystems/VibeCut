import { planeCut, PlaneCutError, type CutPlane, type PlaneRegion, type SectionCheck } from '../engine/planeCut';
import { diagnoseMesh, type MeshDiagnostics } from '../engine/repair/meshDiagnostics';
import { registerOperation } from './operations';

/** Operazioni di taglio: planare (Fase 4). Il taglio lungo la superficie è in surfaceCutOps.ts (Fase 5). */
declare module './operations' {
  interface OperationRegistry {
    planeCut: { type: 'planeCut'; geometryId: string; planes: CutPlane[]; keep: 'both' | 'positive' | 'negative'; splitDisconnected: boolean; regions?: (PlaneRegion | null)[] };
  }
}

export interface PlaneCutData {
  [k: string]: unknown;
  pieces: { volume: number; sides: number[]; triangles: number }[];
  /** per ogni parte mantenuta: facce di taglio con la normale verso la parte compagna */
  cutFaces: { plane: number; positions: number[]; indices: number[]; area: number; normal: [number, number, number] }[][];
  sections: SectionCheck[];
  originalVolume: number;
  keptVolume: number;
  discarded: number;
  analyses: MeshDiagnostics[];
  limited?: { plane: number; kept: number; cut: number }[];
  verdict: string[];
  ok: boolean;
}

registerOperation('planeCut', async (req, { store, manifold, progress }) => {
  const src = store.get(req.geometryId);
  const wasm = await manifold();
  progress('Taglio con Manifold-3D');
  let res;
  try {
    res = planeCut(wasm, src.mesh, req.planes, { splitDisconnected: req.splitDisconnected, regions: req.regions });
  } catch (e) {
    if (e instanceof PlaneCutError) throw new Error(e.message);
    throw e;
  }
  // lato da mantenere (riferito al primo piano)
  const kept = res.pieces.filter((p) => req.keep === 'both' || (req.keep === 'positive' ? p.sides[0] > 0 : p.sides[0] < 0));
  if (!kept.length) throw new Error('Nessuna parte sul lato da mantenere.');
  progress('Verifica delle parti');
  const geometries = kept.map((p, i) => store.create(p.mesh, `Taglio planare (${i + 1}/${kept.length})`, { from: [src] }));
  const analyses = geometries.map((g) => diagnoseMesh(g.mesh, wasm, { selfIntersections: false }));
  const total = res.pieces.reduce((s, p) => s + p.volume, 0);
  const verdict: string[] = [];
  let ok = true;
  analyses.forEach((a, i) => {
    const solid = a.topology.closed && a.manifold.ok && a.invertedShells === 0;
    if (!solid) ok = false;
    verdict.push(`${solid ? '✔' : '✘'} Parte ${i + 1}: ${solid ? 'solido chiuso e manifold' : 'NON valida'} (${a.topology.signedVolume.toFixed(2)} mm³)`);
  });
  for (const s of res.sections) {
    const match = s.mismatch < 1e-4;
    if (!match) ok = false;
    verdict.push(`${match ? '✔' : '✘'} Piano ${s.plane + 1}: facce di taglio corrispondenti (${s.areaPositive.toFixed(2)} / ${s.areaNegative.toFixed(2)} mm²)`);
  }
  for (const l of res.limited ?? []) {
    verdict.push(`✔ Piano ${l.plane + 1}, taglio limitato alla zona: ${l.cut} ${l.cut === 1 ? 'sezione tagliata' : 'sezioni tagliate'}, ${l.kept} ${l.kept === 1 ? 'lasciata intera' : 'lasciate intere'}`);
  }
  const volErr = Math.abs(total - res.originalVolume) / Math.abs(res.originalVolume);
  const volOk = volErr < 1e-4;
  if (!volOk) ok = false;
  verdict.push(`${volOk ? '✔' : '✘'} Volume conservato: ${total.toFixed(2)} / ${res.originalVolume.toFixed(2)} mm³`);
  const data: PlaneCutData = {
    pieces: res.pieces.map((p) => ({ volume: p.volume, sides: p.sides, triangles: p.mesh.indices.length / 3 })),
    sections: res.sections,
    limited: res.limited,
    originalVolume: res.originalVolume,
    keptVolume: kept.reduce((s, p) => s + p.volume, 0),
    discarded: res.pieces.length - kept.length,
    cutFaces: kept.map((pc) =>
      pc.caps.map((c) => {
        const n = req.planes[c.plane].normal;
        const s = c.side > 0 ? -1 : 1; // dal lato della parte verso l'altro lato del piano
        return { ...c, normal: [n[0] * s, n[1] * s, n[2] * s] as [number, number, number] };
      }),
    ),
    analyses,
    verdict,
    ok,
  };
  return { geometries, data };
});
