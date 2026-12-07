import type { CutReport } from '../engine/cutEngine';
import type { ModelFormat } from '../engine/io/types';
import type { WeldStats } from '../engine/stl';
import type { GeometryStats } from '../engine/meshStats';
import type { CutErrorCode, SurfacePoint, Vec3 } from '../engine/types';
import type { PaintGroup } from '../engine/paint/faceColors';
import type { MeshAnalysis } from '../model/analysis';
import type { OperationRequest, OperationResultData } from '../model/operations';

/**
 * Protocollo thread principale ↔ worker geometrico.
 * Il worker possiede tutte le geometrie (versioni immutabili, `geometryId`);
 * il thread principale riceve copie dei buffer di visualizzazione e metadati.
 */
export type WorkerRequest =
  | { type: 'import'; id: number; buffer: ArrayBuffer; fileName: string; unitScale: number; filaments: string[]; splitPartialPaint?: boolean }
  | { type: 'fetch'; id: number; geometryId: string; known?: string[] }
  | { type: 'analyze'; id: number; geometryId: string; selfIntersections: boolean }
  | { type: 'op'; id: number; op: OperationRequest; known?: string[] }
  | { type: 'retain'; id: number; keep: string[] }
  | { type: 'cut'; id: number; geometryId: string; path: SurfacePoint[]; checkSelfIntersections: boolean };

/** Buffer di visualizzazione di una mesh. */
export interface MeshBuffers {
  positions: Float32Array;
  /** indice RIORDINATO dalla costruzione del BVH: è quello usato anche dal motore */
  indices: Uint32Array;
  normals: Float32Array;
  edges: Uint32Array;
  bvhRoots: ArrayBuffer[];
}

/** Triangoli dipinti ordinati per colore (indice di vertici) + un gruppo per colore. */
export interface PaintPayload {
  index: Uint32Array;
  groups: PaintGroup[];
}

/**
 * Versione di geometria per il thread principale. Le versioni dipinte condividono la
 * mesh (`meshId`): se il thread principale l'ha già (`known`), `mesh` è null.
 */
export interface GeometryPayload {
  geometryId: string;
  label: string;
  meshId: string;
  mesh: MeshBuffers | null;
  paint: PaintPayload | null;
  stats: GeometryStats;
}

export interface ImportedObjectPayload {
  name: string;
  warnings: string[];
  weld: WeldStats;
  material?: { name?: string; color?: string };
  /** filamento dell'oggetto (numerazione del progetto) */
  filament?: number;
  geometry: GeometryPayload;
}

export interface PartPayload {
  name: string;
  positions: Float32Array;
  indices: Uint32Array;
  capMask: Uint8Array;
  topology: import('../engine/meshValidation').TopologyReport;
  manifold?: import('../engine/manifoldAdapter').ManifoldCheck;
  selfIntersections?: import('../engine/selfIntersection').SelfIntersectionReport;
}

export interface MemoryInfo {
  geometries: number;
  bytes: number;
}

export type WorkerResponse =
  | { type: 'progress'; id: number; stage: string }
  | { type: 'imported'; id: number; format: ModelFormat; objects: ImportedObjectPayload[]; filaments: string[] | null; ms: number; memory: MemoryInfo }
  | { type: 'fetched'; id: number; geometry: GeometryPayload }
  | { type: 'analyzed'; id: number; geometryId: string; analysis: MeshAnalysis }
  | { type: 'opDone'; id: number; geometries: GeometryPayload[]; data: OperationResultData; ms: number; memory: MemoryInfo }
  | { type: 'retained'; id: number; released: string[]; memory: MemoryInfo }
  | { type: 'cutDone'; id: number; parts: PartPayload[]; loop: Float32Array; report: CutReport; ms: number }
  | { type: 'error'; id: number; code?: CutErrorCode; message: string; where?: Vec3 };
