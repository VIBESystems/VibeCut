import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { diagnoseMesh, type MeshDiagnostics, type RepairId } from '../engine/repair/meshDiagnostics';
import {
  fillHoles,
  mergeCloseVertices,
  orientFaces,
  removeDegenerateFaces,
  removeDuplicateFaces,
  removeSmallShells,
  splitShells,
  unglueNonManifold,
  unionShells,
  voxelRemesh,
} from '../engine/repair/meshRepair';
import type { IndexedMesh } from '../engine/types';
import { MeshoptSimplifier } from 'meshoptimizer';
import { registerOperation } from './operations';

/**
 * Operazioni di riparazione (Fase 3). Ogni riparazione:
 *  1. crea una NUOVA versione (l'originale non viene toccato; il documento decide
 *     se sostituire la geometria del componente o crearne una copia);
 *  2. viene VERIFICATA rianalizzando il risultato: il resoconto riporta i
 *     problemi prima e dopo, mai solo ciò che l'algoritmo "dichiara" di aver fatto.
 */
export type RepairKind = RepairId | 'auto' | 'simplify';

export interface RepairStep {
  step: string;
  detail: string;
}

export interface RepairResultData {
  [k: string]: unknown;
  repair: RepairKind;
  steps: RepairStep[];
  before: MeshDiagnostics;
  after: MeshDiagnostics[];
  warnings?: string[];
}

declare module './operations' {
  interface OperationRegistry {
    repair: { type: 'repair'; geometryId: string; repair: RepairKind; params?: { tolerance?: number; maxHoleEdges?: number; minShellFraction?: number; remeshEdge?: number; selfIntersections?: boolean; targetTriangles?: number } };
  }
}

const diagOf = (m: IndexedMesh) => {
  const P = m.positions;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) {
    mn[k] = Math.min(mn[k], P[i + k]);
    mx[k] = Math.max(mx[k], P[i + k]);
  }
  return Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1;
};

/** Pipeline automatica: tutte le correzioni topologiche, nell'ordine corretto. */
export function autoRepair(mesh: IndexedMesh, opts: { tolerance?: number; maxHoleEdges?: number } = {}) {
  const steps: RepairStep[] = [];
  const tol = opts.tolerance ?? diagOf(mesh) * 1e-6;
  let m = mesh;
  const d2 = mergeCloseVertices(m, tol);
  m = d2.mesh;
  steps.push({ step: 'Vertici duplicati', detail: `${d2.merged} vertici uniti (tolleranza ${tol.toExponential(1)} mm), ${d2.collapsedFaces} triangoli collassati` });
  const d1 = removeDuplicateFaces(m);
  m = d1.mesh;
  steps.push({ step: 'Facce duplicate', detail: `${d1.sameRemoved} copie e ${d1.oppositeRemoved} facce opposte rimosse` });
  const d3 = removeDegenerateFaces(m);
  m = d3.mesh;
  steps.push({ step: 'Triangoli degeneri', detail: `${d3.collapsed} lati collassati, ${d3.flips} flip, ${d3.remaining} residui` });
  const d4 = orientFaces(m);
  m = d4.mesh;
  steps.push({ step: 'Orientamento', detail: `${d4.flipped} triangoli capovolti, ${d4.shellsInverted} gusci invertiti corretti${d4.conflicts ? `, ${d4.conflicts} conflitti (superficie non orientabile)` : ''}` });
  const d5 = unglueNonManifold(m);
  m = d5.mesh;
  steps.push({ step: 'Non-manifold', detail: `${d5.nonManifoldEdges} spigoli e ${d5.splitVertices} vertici separati` });
  const d6 = fillHoles(m, { maxEdges: opts.maxHoleEdges });
  m = d6.mesh;
  steps.push({ step: 'Buchi', detail: `${d6.filled}/${d6.holes} chiusi (${d6.addedTriangles} triangoli${d6.fanFallback ? `, ${d6.fanFallback} a ventaglio` : ''}${d6.skipped ? `, ${d6.skipped} troppo grandi` : ''})` });
  const d7 = orientFaces(m);
  m = d7.mesh;
  if (d7.flipped) steps.push({ step: 'Orientamento finale', detail: `${d7.flipped} triangoli capovolti` });
  const d8 = removeDuplicateFaces(m);
  m = d8.mesh;
  return { mesh: m, steps };
}

registerOperation('repair', async (req, { store, manifold, progress }) => {
  const src = store.get(req.geometryId);
  const wasm = await manifold();
  const p = req.params ?? {};
  const si = p.selfIntersections ?? false;
  progress('Analisi iniziale');
  const before = diagnoseMesh(src.mesh, wasm, { selfIntersections: si });
  const steps: RepairStep[] = [];
  let outs: IndexedMesh[] = [];
  const warnings: string[] = [];
  progress('Riparazione');
  switch (req.repair) {
    case 'auto': {
      const r = autoRepair(src.mesh, { tolerance: p.tolerance, maxHoleEdges: p.maxHoleEdges });
      steps.push(...r.steps);
      outs = [r.mesh];
      break;
    }
    case 'removeDuplicates': {
      // prima si saldano i vertici: la saldatura può rendere duplicate altre facce
      const b = mergeCloseVertices(src.mesh, p.tolerance ?? diagOf(src.mesh) * 1e-6);
      const a = removeDuplicateFaces(b.mesh);
      steps.push({ step: 'Vertici duplicati', detail: `${b.merged} uniti` }, { step: 'Facce duplicate', detail: `${a.sameRemoved} copie, ${a.oppositeRemoved} opposte` });
      outs = [a.mesh];
      break;
    }
    case 'removeDegenerate': {
      const r = removeDegenerateFaces(src.mesh);
      steps.push({ step: 'Triangoli degeneri', detail: `${r.collapsed} collassi, ${r.flips} flip, ${r.remaining} residui` });
      outs = [r.mesh];
      break;
    }
    case 'fixNormals': {
      const r = orientFaces(src.mesh);
      steps.push({ step: 'Orientamento', detail: `${r.flipped} capovolti, ${r.shellsInverted} gusci invertiti, ${r.conflicts} conflitti` });
      outs = [r.mesh];
      break;
    }
    case 'fixNonManifold': {
      const o = orientFaces(src.mesh);
      const r = unglueNonManifold(o.mesh);
      steps.push({ step: 'Non-manifold', detail: `${r.nonManifoldEdges} spigoli, ${r.splitVertices} vertici separati` });
      outs = [r.mesh];
      break;
    }
    case 'fillHoles': {
      const o = orientFaces(src.mesh);
      const r = fillHoles(o.mesh, { maxEdges: p.maxHoleEdges });
      const o2 = orientFaces(r.mesh);
      steps.push({ step: 'Buchi', detail: `${r.filled}/${r.holes} chiusi, ${r.addedTriangles} triangoli${r.skipped ? `, ${r.skipped} oltre il limite` : ''}${r.fanFallback ? `, ${r.fanFallback} a ventaglio` : ''}` });
      outs = [o2.mesh];
      break;
    }
    case 'removeSmallShells': {
      const r = removeSmallShells(src.mesh, p.minShellFraction ?? 0.001);
      steps.push({ step: 'Gusci piccoli', detail: `${r.removed} rimossi, ${r.kept} mantenuti (soglia ${((p.minShellFraction ?? 0.001) * 100).toFixed(2)}% del volume del maggiore)` });
      outs = [r.mesh];
      break;
    }
    case 'splitShells': {
      outs = splitShells(src.mesh);
      steps.push({ step: 'Separazione', detail: `${outs.length} componenti` });
      break;
    }
    case 'unionShells': {
      progress('Unione booleana dei gusci (Manifold)');
      const r = unionShells(src.mesh, wasm);
      steps.push({ step: 'Unione gusci', detail: `${r.shellsIn} gusci → ${r.shellsOut}` });
      outs = [r.mesh];
      break;
    }
    case 'simplify': {
      // Semplificazione (1.9.0, meshoptimizer – MIT): collasso degli spigoli con errore quadratico,
      // poi la pipeline automatica per garantire un solido chiuso e manifold
      const tri0 = src.mesh.indices.length / 3;
      const target = Math.max(100, Math.min(tri0, Math.round(p.targetTriangles ?? tri0 / 2)));
      progress(`Semplificazione: ${tri0.toLocaleString('it-IT')} → ${target.toLocaleString('it-IT')} triangoli`);
      await MeshoptSimplifier.ready;
      const w = mergeCloseVertices(src.mesh, diagOf(src.mesh) * 1e-6).mesh;
      const pos = new Float32Array(w.positions);
      const [idx, err] = MeshoptSimplifier.simplify(new Uint32Array(w.indices), pos, 3, target * 3, 1, []);
      const [remap, unique] = MeshoptSimplifier.compactMesh(idx);
      const np = new Float32Array(unique * 3);
      for (let v = 0; v < remap.length; v++) if (remap[v] !== 0xffffffff) for (let k = 0; k < 3; k++) np[3 * remap[v] + k] = pos[3 * v + k];
      const r = autoRepair({ positions: np, indices: idx }, {});
      const tri1 = r.mesh.indices.length / 3;
      steps.push({ step: 'Semplificazione', detail: `${tri0.toLocaleString('it-IT')} → ${tri1.toLocaleString('it-IT')} triangoli (${((100 * tri1) / tri0).toFixed(1)}%), scostamento massimo ≈ ${(err * MeshoptSimplifier.getScale(pos, 3)).toFixed(3)} mm` }, ...r.steps.filter((x) => !/^0(\/0)? /.test(x.detail)));
      if (src.faceColors) warnings.push('La semplificazione cambia i triangoli: i colori dipinti sono stati riportati per vicinanza, controllali (meglio semplificare prima di colorare).');
      outs = [r.mesh];
      break;
    }
    case 'remesh': {
      const edge = p.remeshEdge ?? diagOf(src.mesh) / 200;
      progress(`Ricostruzione volumetrica (lato ${edge.toFixed(3)} mm)`);
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(src.mesh.positions), 3));
      g.setIndex(new BufferAttribute(new Uint32Array(src.mesh.indices), 1));
      const bvh = new MeshBVH(g, { verbose: false });
      const v = new Vector3();
      const hit = { point: new Vector3(), distance: 0, faceIndex: 0 };
      outs = [voxelRemesh(src.mesh, wasm, edge, (q) => (bvh.closestPointToPoint(v.set(q[0], q[1], q[2]), hit as never), hit.distance))];
      g.dispose();
      steps.push({ step: 'Ricostruzione volumetrica', detail: `risoluzione ${edge.toFixed(3)} mm: dettagli più piccoli vengono persi` });
      warnings.push('La ricostruzione volumetrica ricampiona la superficie: confrontare il risultato con l\'originale.');
      break;
    }
  }
  progress('Verifica del risultato');
  const geometries = outs.map((m, i) => store.create(m, `Riparazione: ${req.repair}${outs.length > 1 ? ` (${i + 1})` : ''}`, { from: [src], relTol: req.repair === 'remesh' || req.repair === 'simplify' ? 0.02 : 1e-4 }));
  const after = geometries.map((g) => diagnoseMesh(g.mesh, wasm, { selfIntersections: si }));
  const data: RepairResultData = { repair: req.repair, steps, before, after, analyses: after, warnings };
  return { geometries, data };
});
