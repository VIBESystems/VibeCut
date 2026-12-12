import { cutMeshAlongPath, type CutReport } from '../engine/cutEngine';
import { diagnoseMesh, type MeshDiagnostics } from '../engine/repair/meshDiagnostics';
import { CutError, type CutErrorCode, type IndexedMesh, type SurfacePoint } from '../engine/types';
import { registerOperation } from './operations';

/**
 * Taglio lungo un percorso disegnato sulla superficie (Fase 5): integra il motore
 * della Fase 0 (`cutMeshAlongPath`). Garanzia: se il risultato non supera TUTTE le
 * verifiche del motore, l'operazione fallisce con un messaggio comprensibile e non
 * produce geometrie (nessun risultato corrotto entra nel documento).
 */
declare module './operations' {
  interface OperationRegistry {
    surfaceCut: { type: 'surfaceCut'; geometryId: string; path: SurfacePoint[]; checkSelfIntersections: boolean; /** fondo piatto (1.7.0); assente = membrana */ flatBottom?: boolean };
  }
}

/** Superficie di taglio condivisa dalle due parti (per gli incastri, Fase 6). */
export interface CutFace {
  positions: number[];
  indices: number[];
  centroid: [number, number, number];
  /** normale media orientata dalla parte principale verso la parte staccata */
  normal: [number, number, number];
  area: number;
  planar: boolean;
}

export interface SurfaceCutData {
  [k: string]: unknown;
  report: CutReport;
  names: string[];
  analyses: MeshDiagnostics[];
  /** superficie di taglio nello spazio locale, orientata verso la parte 0 (staccata) */
  cutFace: CutFace;
}

const ADVICE: Record<CutErrorCode, string> = {
  PATH_TOO_SHORT: 'Aggiungi almeno 3 punti e chiudi il percorso.',
  PATH_SELF_INTERSECTION: 'Il percorso si incrocia o passa due volte molto vicino a sé stesso: sposta i punti, usa "Leviga" o "Ricampiona".',
  PATH_EMBED_FAILED: 'Due punti consecutivi non sono collegabili sulla superficie: aggiungi punti intermedi nella zona indicata.',
  LOOP_NOT_SEPARATING: 'Il percorso deve circondare completamente la parte da staccare (un anello attorno a un foro o a una maniglia non separa il modello).',
  LOOP_INCONSISTENT_SIDES: 'Il percorso attraversa gusci diversi: separa prima i componenti scollegati.',
  CAP_PROJECTION_NOT_SIMPLE: 'Il contorno è troppo contorto per una superficie di taglio: leviga il percorso o rendilo più regolare.',
  CAP_FAILED: 'Impossibile generare la superficie di taglio: semplifica il percorso.',
  INPUT_INVALID: 'La mesh non è un solido valido nella zona del percorso: usa "Analisi e riparazione" prima del taglio.',
};

export function friendlyCutError(e: CutError): string {
  return `${e.message} ${ADVICE[e.code]}`;
}

function extractCap(mesh: IndexedMesh, capMask: Uint8Array): CutFace {
  const P = mesh.positions, I = mesh.indices;
  const remap = new Map<number, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  const n = [0, 0, 0];
  const c = [0, 0, 0];
  let area = 0;
  for (let f = 0; f < capMask.length; f++) {
    if (!capMask[f]) continue;
    const ids = [I[3 * f], I[3 * f + 1], I[3 * f + 2]];
    for (const v of ids) {
      if (!remap.has(v)) {
        remap.set(v, positions.length / 3);
        positions.push(P[3 * v], P[3 * v + 1], P[3 * v + 2]);
      }
      indices.push(remap.get(v)!);
    }
    const a = 3 * ids[0], b = 3 * ids[1], d = 3 * ids[2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[d] - P[a], vy = P[d + 1] - P[a + 1], vz = P[d + 2] - P[a + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const ar = Math.hypot(cx, cy, cz) / 2;
    n[0] += cx / 2; n[1] += cy / 2; n[2] += cz / 2;
    area += ar;
    for (let k = 0; k < 3; k++) c[k] += ((P[a + k] + P[b + k] + P[d + k]) / 3) * ar;
  }
  const ln = Math.hypot(n[0], n[1], n[2]) || 1;
  // planarità: deviazione massima dei vertici dal piano medio
  const cc: [number, number, number] = [c[0] / area, c[1] / area, c[2] / area];
  const nn: [number, number, number] = [n[0] / ln, n[1] / ln, n[2] / ln];
  let dev = 0;
  for (let i = 0; i < positions.length; i += 3) dev = Math.max(dev, Math.abs((positions[i] - cc[0]) * nn[0] + (positions[i + 1] - cc[1]) * nn[1] + (positions[i + 2] - cc[2]) * nn[2]));
  return { positions, indices, centroid: cc, normal: nn, area, planar: dev < Math.sqrt(area) * 1e-4 };
}

registerOperation('surfaceCut', async (req, { store, manifold, progress }) => {
  const src = store.get(req.geometryId);
  const wasm = await manifold();
  let res;
  try {
    res = cutMeshAlongPath(src.mesh, req.path, { manifold: wasm, checkSelfIntersections: req.checkSelfIntersections, flatCap: !!req.flatBottom, onProgress: progress });
    // fondo piatto che non supera le verifiche (es. la parete attraversa la superficie):
    // si riprova con la superficie di taglio normale, già validata
    if (!res.report.ok && res.report.flatCap?.applied) {
      progress('Fondo piatto non valido: riprovo con la superficie normale');
      const retry = cutMeshAlongPath(src.mesh, req.path, { manifold: wasm, checkSelfIntersections: req.checkSelfIntersections, onProgress: progress });
      retry.report.flatCap = { requested: true, applied: false };
      retry.report.warnings.unshift('Fondo piatto non possibile: in quella zona il tappo piatto attraversa la superficie del modello. Usata la superficie di taglio normale.');
      res = retry;
    }
  } catch (e) {
    if (e instanceof CutError) throw new Error(friendlyCutError(e));
    throw e;
  }
  if (!res.report.ok) {
    const failed = res.report.verdict.filter((v) => !v.startsWith('✔')).join(' ');
    const outside = res.report.capContainment && res.report.capContainment.outside + res.report.capContainment.ambiguous > 0;
    const selfInt = res.parts.some((p) => (p.selfIntersections?.pairsInvolvingMarked ?? 0) > 0);
    throw new Error(
      `Il taglio non supera le verifiche e non è stato applicato. ${failed} ` +
        (outside
          ? 'La superficie di taglio esce dal modello: succede in zone concave o sottili. Sposta il percorso in una zona più convessa (es. più lontano dall\'ascella) o rendilo più regolare.'
          : selfInt
            ? 'La superficie di taglio attraversa la superficie del modello: il percorso è troppo frastagliato o passa in una zona molto stretta. Usa "Leviga" o sposta il percorso; per zone tonde (occhi, naso, musetto) usa "Adatta a ellisse" o la modalità Cerchio: un contorno liscio che non segue le incisioni passa quasi sempre.'
            : 'Verifica la mesh con "Analisi e riparazione".'),
    );
  }
  progress('Preparazione delle parti');
  // la superficie di taglio, orientata come nella parte staccata (parts[0]): lì il cap
  // ha la normale uscente verso la parte principale → si inverte per puntare verso la staccata
  const capDetached = extractCap(res.parts[0].mesh, res.parts[0].capMask);
  const cutFace: CutFace = { ...capDetached, normal: [-capDetached.normal[0], -capDetached.normal[1], -capDetached.normal[2]] };
  const geometries = res.parts.map((p) => store.create(p.mesh, `Taglio lungo la superficie: ${p.name}`, { from: [src] }));
  const analyses = geometries.map((g) => diagnoseMesh(g.mesh, wasm, { selfIntersections: false }));
  const data: SurfaceCutData = { report: res.report, names: res.parts.map((p) => p.name), analyses, cutFace };
  return { geometries, data };
});
