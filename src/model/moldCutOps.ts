import { moldCut, type MoldCutParams } from '../engine/moldCut';
import { diagnoseMesh, type MeshDiagnostics } from '../engine/repair/meshDiagnostics';
import type { IndexedMesh } from '../engine/types';
import type { CutFace } from './surfaceCutOps';
import { registerOperation } from './operations';

/**
 * Taglio a stampo (1.9.0, `engine/moldCut.ts`): contorno estruso lungo la direzione di taglio e
 * booleane Manifold. Come gli altri tagli, se una parte non è un solido valido l'operazione
 * fallisce e nessuna geometria entra nel documento.
 */
declare module './operations' {
  interface OperationRegistry {
    /** `more`: altri contorni CHIUSI tagliati nella stessa operazione, in sequenza sulla parte che resta */
    moldCut: { type: 'moldCut'; geometryId: string; params: MoldCutParams; more?: MoldCutParams[] };
  }
}

export interface MoldCutData {
  [k: string]: unknown;
  open: boolean;
  names: string[];
  /** linea aperta: quante parti stanno dal lato sinistro */
  leftCount: number;
  volumes: { model: number; parts: number[]; removedByGap: number; removedByEdge: number };
  analyses: MeshDiagnostics[];
  /** fondo della sede (contorno chiuso), orientato dalla sede verso il pezzo */
  cutFace: CutFace | null;
  /** contorni chiusi: una faccia per ogni pezzo staccato (stesso ordine delle parti) */
  cutFaces: CutFace[];
  /** contorni chiusi: numero di pezzi staccati (le parti 0…n−1; l'ultima è la parte principale) */
  pieceCount: number;
  warnings: string[];
}

function meanEdge(m: IndexedMesh): number {
  const P = m.positions, I = m.indices;
  const step = Math.max(1, Math.floor(I.length / 3 / 20000));
  let s = 0, n = 0;
  for (let t = 0; t < I.length; t += 3 * step) {
    const a = 3 * I[t], b = 3 * I[t + 1];
    s += Math.hypot(P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]);
    n++;
  }
  return n ? s / n : 1;
}

registerOperation('moldCut', async (req, { store, manifold, progress }) => {
  const src = store.get(req.geometryId);
  const wasm = await manifold();
  const all = [req.params, ...(req.more ?? [])];
  if (all.length > 1 && all.some((p) => p.open)) throw new Error('Con più contorni nello stesso taglio servono solo contorni chiusi.');
  const me = meanEdge(src.mesh);
  const open = !!req.params.open;
  type Res = ReturnType<typeof moldCut>;
  const results: Res[] = [];
  let cur = src.mesh;
  for (let i = 0; i < all.length; i++) {
    progress(all.length > 1 ? `Contorno ${i + 1} di ${all.length}: stampo e booleane` : 'Costruzione dello stampo e booleane');
    try {
      const r = moldCut(wasm, cur, all[i], me);
      results.push(r);
      if (!open) cur = r.parts[1];
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(all.length > 1 ? `Contorno ${i + 1}: ${msg}` : msg);
    }
  }
  progress('Verifica delle parti');
  const n = results.length;
  const parts = open ? results[0].parts : [...results.map((r) => r.parts[0]), cur];
  const leftCount = open ? results[0].leftCount : 1;
  const names = open
    ? parts.map((_, i) => (i < leftCount ? `lato A${leftCount > 1 ? ' ' + (i + 1) : ''}` : `lato B${parts.length - leftCount > 1 ? ' ' + (i - leftCount + 1) : ''}`))
    : [...results.map((_, i) => (n > 1 ? `pezzo staccato ${i + 1}` : 'pezzo staccato')), 'parte principale'];
  const geometries = parts.map((m, i) => store.create(m, `Taglio a stampo: ${names[i]}`, { from: [src] }));
  const analyses = geometries.map((g) => diagnoseMesh(g.mesh, wasm, { selfIntersections: false }));
  const bad = analyses.findIndex((a) => !(a.topology.closed && a.manifold.ok));
  if (bad >= 0) throw new Error(`Taglio non applicato: la parte "${names[bad]}" non è un solido valido.`);
  const toFace = (cf: Res['cutFace']): CutFace | null => {
    if (!cf) return null;
    let cx = 0, cy = 0, cz = 0;
    const k = cf.positions.length / 3;
    for (let i = 0; i < cf.positions.length; i += 3) (cx += cf.positions[i] / k), (cy += cf.positions[i + 1] / k), (cz += cf.positions[i + 2] / k);
    return { positions: cf.positions, indices: cf.indices, centroid: [cx, cy, cz], normal: cf.normal, area: cf.area, planar: true };
  };
  const cutFaces = open ? [] : results.map((r) => toFace(r.cutFace)!).filter(Boolean);
  const cutFace = cutFaces[0] ?? null;
  const volumes = open
    ? results[0].volumes
    : {
        model: results[0].volumes.model,
        parts: [...results.map((r) => r.volumes.parts[0]), results[n - 1].volumes.parts[1]],
        removedByGap: results.reduce((s, r) => s + r.volumes.removedByGap, 0),
        removedByEdge: results.reduce((s, r) => s + r.volumes.removedByEdge, 0),
      };
  const warnings = results.flatMap((r, i) => r.warnings.map((w) => (n > 1 ? `Contorno ${i + 1}: ${w}` : w)));
  const data: MoldCutData = { open, names, leftCount, volumes, analyses, cutFace, cutFaces, pieceCount: open ? 0 : n, warnings };
  return { geometries, data };
});
