import { manifoldCheck, type ManifoldCheck, type ManifoldWasm } from '../manifoldAdapter';
import { shellIdPerTriangle } from '../meshStats';
import { analyzeTopology, type TopologyReport } from '../meshValidation';
import { findSelfIntersections } from '../selfIntersection';
import type { IndexedMesh } from '../types';
import { buildEdgeTable } from './halfEdges';
import { classifyNegativeShells } from './meshRepair';

/**
 * Diagnostica completa di una mesh per la stampa e le operazioni booleane.
 * Ogni problema è classificato per gravità, con il numero di elementi coinvolti
 * e la riparazione disponibile.
 */
export type Severity = 'critico' | 'grave' | 'avviso' | 'info';
export type RepairId = 'removeDuplicates' | 'removeDegenerate' | 'fixNormals' | 'fixNonManifold' | 'fillHoles' | 'unionShells' | 'removeSmallShells' | 'splitShells' | 'remesh';

export interface Issue {
  id: string;
  label: string;
  severity: Severity;
  count: number;
  unit: string;
  description: string;
  repair: RepairId | null;
}

export interface MeshDiagnostics {
  topology: TopologyReport;
  manifold: ManifoldCheck;
  holes: { count: number; boundaryEdges: number };
  nearDuplicateVertices: number;
  duplicateFaces: number;
  invertedShells: number;
  /** gusci interni con normali verso l'interno contenuti in un altro guscio: vuoti legittimi */
  cavities: number;
  degenerateTriangles: number;
  intersections?: { pairs: number; betweenShells: number; withinShell: number; ms: number };
  shells: number;
  /** solido chiuso, manifold e senza intersezioni (verificato): pronto per tagli e incastri */
  booleanReady: boolean | null;
  printable: boolean | null;
  issues: Issue[];
  /** geometria di evidenziazione per il viewer (coordinate locali) */
  overlay: { boundary: Float32Array; nonManifold: Float32Array; intersections: Float32Array };
  ms: number;
}

const MAX_SEG = 60000;

export function diagnoseMesh(mesh: IndexedMesh, wasm: ManifoldWasm, opts: { selfIntersections: boolean; nearTol?: number }): MeshDiagnostics {
  const t0 = performance.now();
  const P = mesh.positions;
  const I = mesh.indices;
  const topology = analyzeTopology(mesh);
  const manifold = manifoldCheck(wasm, mesh);
  const et = buildEdgeTable(mesh);

  // bordi e buchi
  const boundary: number[] = [];
  let boundaryEdges = 0;
  for (let h = 0; h < I.length; h++) {
    const e = et.halfEdge[h];
    if (et.edgeStart[e + 1] - et.edgeStart[e] !== 1) continue; // solo bordi veri (1 faccia)
    boundaryEdges++;
    if (boundary.length < MAX_SEG * 6) {
      const a = I[h], b = I[3 * Math.floor(h / 3) + ((h % 3) + 1) % 3];
      boundary.push(P[3 * a], P[3 * a + 1], P[3 * a + 2], P[3 * b], P[3 * b + 1], P[3 * b + 2]);
    }
  }
  // buchi = componenti connesse degli spigoli con una sola faccia (indipendente
  // dall'orientamento: con normali incoerenti gli anelli orientati non sono affidabili)
  let holeCount = 0;
  if (boundaryEdges) {
    const parent = new Map<number, number>();
    const find = (x: number): number => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r)!;
      parent.set(x, r);
      return r;
    };
    for (let e = 0; e < et.edgeCount; e++) {
      if (et.edgeStart[e + 1] - et.edgeStart[e] !== 1) continue;
      const a = et.edgeA[e], b = et.edgeB[e];
      if (!parent.has(a)) parent.set(a, a);
      if (!parent.has(b)) parent.set(b, b);
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent.set(ra, rb);
    }
    const roots = new Set<number>();
    for (const v of parent.keys()) roots.add(find(v));
    holeCount = roots.size;
  }


  // spigoli non-manifold
  const nm: number[] = [];
  for (let e = 0; e < et.edgeCount && nm.length < MAX_SEG * 6; e++) {
    if (et.edgeStart[e + 1] - et.edgeStart[e] <= 2) continue;
    const a = et.edgeA[e], b = et.edgeB[e];
    nm.push(P[3 * a], P[3 * a + 1], P[3 * a + 2], P[3 * b], P[3 * b + 1], P[3 * b + 2]);
  }

  // facce duplicate: due facce sono duplicate se condividono uno spigolo e il terzo vertice
  const isDup = new Uint8Array(I.length / 3);
  for (let e = 0; e < et.edgeCount; e++) {
    const s0 = et.edgeStart[e], n = et.edgeStart[e + 1] - s0;
    if (n < 2) continue;
    for (let i = 0; i < n; i++) {
      const fi = Math.floor(et.edgeHalf[s0 + i] / 3);
      const ci = I[3 * fi] + I[3 * fi + 1] + I[3 * fi + 2] - et.edgeA[e] - et.edgeB[e];
      for (let j = 0; j < i; j++) {
        const fj = Math.floor(et.edgeHalf[s0 + j] / 3);
        if (fj === fi) continue;
        const cj = I[3 * fj] + I[3 * fj + 1] + I[3 * fj + 2] - et.edgeA[e] - et.edgeB[e];
        if (ci === cj) isDup[Math.max(fi, fj)] = 1;
      }
    }
  }
  let duplicateFaces = 0;
  for (let f = 0; f < isDup.length; f++) duplicateFaces += isDup[f];

  // vertici quasi coincidenti (indici diversi, distanza ≤ tol): griglia con chiavi numeriche
  let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) {
    mn[k] = Math.min(mn[k], P[i + k]);
    mx[k] = Math.max(mx[k], P[i + k]);
  }
  const diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1;
  const tol = opts.nearTol ?? diag * 1e-6;
  const hash = (x: number, y: number, z: number) => ((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) | 0;
  const grid = new Map<number, number[]>();
  let nearDup = 0;
  for (let v = 0; v < P.length / 3; v++) {
    const x = P[3 * v], y = P[3 * v + 1], z = P[3 * v + 2];
    const gx = Math.floor(x / tol), gy = Math.floor(y / tol), gz = Math.floor(z / tol);
    let dup = false;
    outer: for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const l = grid.get(hash(gx + dx, gy + dy, gz + dz));
      if (!l) continue;
      for (const r of l) {
        if (Math.hypot(P[3 * r] - x, P[3 * r + 1] - y, P[3 * r + 2] - z) <= tol) {
          dup = true;
          break outer;
        }
      }
    }
    if (dup) nearDup++;
    const key = hash(gx, gy, gz);
    const l = grid.get(key);
    if (l) l.push(v);
    else grid.set(key, [v]);
  }
  mn = mx = [];

  // gusci invertiti (volume negativo)
  const { ids, count: shells } = shellIdPerTriangle(mesh);
  const vol = new Float64Array(shells);
  for (let f = 0; f < I.length / 3; f++) {
    const a = 3 * I[3 * f], b = 3 * I[3 * f + 1], c = 3 * I[3 * f + 2];
    vol[ids[f]] += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
  }
  const neg = classifyNegativeShells(mesh, ids, shells, vol);
  const invertedShells = neg.inverted.size;
  const cavities = neg.cavities.size;

  // triangoli degeneri: altezza relativa (stesso criterio della riparazione)
  const hTol = diag * 1e-6;
  let degenerate = 0;
  for (let f = 0; f < I.length / 3; f++) {
    const a = 3 * I[3 * f], b = 3 * I[3 * f + 1], c = 3 * I[3 * f + 2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const wx = P[c] - P[b], wy = P[c + 1] - P[b + 1], wz = P[c + 2] - P[b + 2];
    const maxL = Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz), Math.hypot(wx, wy, wz));
    const area2 = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    if (maxL === 0 || area2 / maxL <= hTol) degenerate++;
  }

  // intersezioni
  let intersections: MeshDiagnostics['intersections'];
  let interPts = new Float32Array(0);
  if (opts.selfIntersections) {
    const si = findSelfIntersections(mesh, undefined, 2000, ids);
    const between = si.pairsBetweenGroups ?? 0;
    intersections = { pairs: si.intersectingPairs, betweenShells: between, withinShell: si.intersectingPairs - between, ms: si.ms };
    interPts = new Float32Array(si.samples.flat());
  }

  const issues: Issue[] = [];
  const add = (i: Issue) => i.count > 0 && issues.push(i);
  add({ id: 'holes', label: 'Buchi nella superficie', severity: 'critico', count: holeCount, unit: 'buchi', description: `${boundaryEdges} bordi aperti formano ${holeCount} contorni. Il modello non è un solido chiuso.`, repair: 'fillHoles' });
  if (!holeCount) add({ id: 'open', label: 'Bordi aperti', severity: 'critico', count: boundaryEdges, unit: 'spigoli', description: 'Spigoli con una sola faccia.', repair: 'fillHoles' });
  add({ id: 'nmEdges', label: 'Spigoli non-manifold', severity: 'critico', count: topology.nonManifoldEdges, unit: 'spigoli', description: 'Spigoli condivisi da più di due facce (es. solidi che si toccano su uno spigolo).', repair: 'fixNonManifold' });
  add({ id: 'nmVerts', label: 'Vertici non-manifold', severity: 'critico', count: topology.nonManifoldVertices, unit: 'vertici', description: 'Vertici in cui si toccano superfici distinte ("a farfalla").', repair: 'fixNonManifold' });
  add({ id: 'orient', label: 'Normali incoerenti', severity: 'grave', count: topology.inconsistentOrientationEdges, unit: 'spigoli', description: 'Facce adiacenti con orientamento opposto.', repair: 'fixNormals' });
  add({ id: 'inverted', label: 'Normali invertite', severity: 'grave', count: invertedShells, unit: 'gusci', description: 'Gusci con le normali verso l\'interno (volume negativo).', repair: 'fixNormals' });
  add({ id: 'dupFaces', label: 'Facce duplicate', severity: 'grave', count: duplicateFaces, unit: 'facce', description: 'Triangoli ripetuti sugli stessi vertici.', repair: 'removeDuplicates' });
  add({ id: 'dupVerts', label: 'Vertici duplicati', severity: 'avviso', count: nearDup, unit: 'vertici', description: `Vertici distinti a meno di ${tol.toExponential(1)} mm da un altro: cuciture non saldate.`, repair: 'removeDuplicates' });
  add({ id: 'degenerate', label: 'Triangoli degeneri', severity: 'avviso', count: degenerate, unit: 'triangoli', description: 'Triangoli con area nulla.', repair: 'removeDegenerate' });
  if (intersections) {
    add({ id: 'interShell', label: 'Intersezioni tra superfici', severity: 'avviso', count: intersections.betweenShells, unit: 'coppie', description: 'Gusci diversi che si compenetrano (pareti interne): le booleane richiedono l\'unione.', repair: 'unionShells' });
    add({ id: 'selfInter', label: 'Geometria autointersecante', severity: 'grave', count: intersections.withinShell, unit: 'coppie', description: 'Lo stesso guscio attraversa sé stesso.', repair: 'remesh' });
  }
  if (cavities) add({ id: 'cavities', label: 'Cavità interne', severity: 'info', count: cavities, unit: 'cavità', description: 'Vuoti chiusi all\'interno del solido (normali verso l\'interno, corretto).', repair: null });
  if (shells - cavities > 1) add({ id: 'shells', label: 'Componenti scollegati', severity: 'info', count: shells - cavities, unit: 'gusci', description: 'Parti non connesse tra loro (possono essere separate o rimosse).', repair: 'splitShells' });
  if (!manifold.ok) add({ id: 'boolean', label: 'Non utilizzabile per operazioni booleane', severity: 'critico', count: 1, unit: '', description: `Manifold-3D rifiuta la mesh (${manifold.error}).`, repair: null });

  const solidOk = topology.closed && topology.nonManifoldVertices === 0 && topology.inconsistentOrientationEdges === 0 && invertedShells === 0 && manifold.ok;
  const booleanReady = intersections ? solidOk && intersections.pairs === 0 : solidOk ? null : false;
  return {
    topology,
    manifold,
    holes: { count: holeCount, boundaryEdges },
    nearDuplicateVertices: nearDup,
    duplicateFaces,
    invertedShells,
    cavities,
    degenerateTriangles: degenerate,
    intersections,
    shells,
    booleanReady,
    printable: intersections ? solidOk && intersections.withinShell === 0 : solidOk ? null : false,
    issues,
    overlay: { boundary: new Float32Array(boundary), nonManifold: new Float32Array(nm), intersections: interPts },
    ms: performance.now() - t0,
  };
}
