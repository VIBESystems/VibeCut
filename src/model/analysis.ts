import type { ManifoldWasm } from '../engine/manifoldAdapter';
import { diagnoseMesh, type MeshDiagnostics } from '../engine/repair/meshDiagnostics';
import type { IndexedMesh } from '../engine/types';

/** Analisi completa di una versione di geometria (eseguita nel worker). */
export type MeshAnalysis = MeshDiagnostics;

export function analyzeMesh(mesh: IndexedMesh, wasm: ManifoldWasm, opts: { selfIntersections: boolean }): MeshAnalysis {
  return diagnoseMesh(mesh, wasm, opts);
}
