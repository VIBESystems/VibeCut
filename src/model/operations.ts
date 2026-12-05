import type { ManifoldWasm } from '../engine/manifoldAdapter';
import type { IndexedMesh } from '../engine/types';
import type { GeometryRecord, GeometryStore } from './geometryStore';

/**
 * Operazioni geometriche eseguite nel worker.
 * Regola: un'operazione legge versioni esistenti e CREA nuove versioni; non
 * modifica mai una geometria esistente. Il chiamante (thread principale) decide
 * come le nuove versioni entrano nel documento (e quindi nella cronologia).
 *
 * Matrici: 16 valori column-major (convenzione three.js `Matrix4.elements`).
 */
export type Mat4 = number[];

/**
 * Registro dei tipi di operazione: ogni modulo di fase lo estende con
 * `declare module './operations' { interface OperationRegistry { ... } }`.
 */
export interface OperationRegistry {
  scale: { type: 'scale'; geometryId: string; factor: number };
  bakeTransform: { type: 'bakeTransform'; geometryId: string; matrix: Mat4 };
}

export type OperationRequest = OperationRegistry[keyof OperationRegistry];

/** Dati aggiuntivi restituiti dalle operazioni (rapporti, avvisi). */
export interface OperationResultData {
  warnings?: string[];
  [k: string]: unknown;
}

export interface OperationContext {
  store: GeometryStore;
  manifold: () => Promise<ManifoldWasm>;
  progress: (stage: string) => void;
}

export interface OperationOutput {
  geometries: GeometryRecord[];
  data: OperationResultData;
}

type Handler<T extends OperationRequest['type']> = (req: Extract<OperationRequest, { type: T }>, ctx: OperationContext) => Promise<OperationOutput> | OperationOutput;

const handlers: { [K in OperationRequest['type']]?: Handler<K> } = {};

export function registerOperation<T extends OperationRequest['type']>(type: T, h: Handler<T>) {
  (handlers as Record<string, unknown>)[type] = h;
}

export async function runOperation(req: OperationRequest, ctx: OperationContext): Promise<OperationOutput> {
  const h = handlers[req.type] as Handler<typeof req.type> | undefined;
  if (!h) throw new Error(`Operazione sconosciuta: ${req.type}`);
  return h(req as never, ctx);
}

/** Applica una matrice affine alle posizioni (calcolo in doppia precisione). */
export function transformMesh(mesh: IndexedMesh, m: Mat4): IndexedMesh {
  const P = mesh.positions;
  const out = new Float32Array(P.length);
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2];
    out[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
    out[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    out[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  }
  // una trasformazione speculare inverte l'orientamento: si ripristina invertendo i triangoli
  const det =
    m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);
  let indices = mesh.indices;
  if (det < 0) {
    indices = new Uint32Array(mesh.indices);
    for (let f = 0; f < indices.length; f += 3) [indices[f + 1], indices[f + 2]] = [indices[f + 2], indices[f + 1]];
  } else indices = new Uint32Array(mesh.indices);
  return { positions: out, indices };
}

// ------------------------------------------------------------------ Fase 2

registerOperation('scale', (req, { store }) => {
  if (!(req.factor > 0) || !Number.isFinite(req.factor)) throw new Error('Fattore di scala non valido.');
  const src = store.get(req.geometryId);
  const f = req.factor;
  const m = [f, 0, 0, 0, 0, f, 0, 0, 0, 0, f, 0, 0, 0, 0, 1];
  return { geometries: [store.create(transformMesh(src.mesh, m), `Scala ×${f}`, { faceColors: src.faceColors })], data: {} };
});

registerOperation('bakeTransform', (req, { store }) => {
  const src = store.get(req.geometryId);
  return { geometries: [store.create(transformMesh(src.mesh, req.matrix), 'Trasformazione applicata', { faceColors: src.faceColors })], data: {} };
});
