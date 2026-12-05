import { BufferAttribute, BufferGeometry } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { computeEdgeIndex, computeVertexNormals } from '../engine/meshBuffers';
import { computeStats, type GeometryStats } from '../engine/meshStats';
import type { IndexedMesh } from '../engine/types';

/**
 * Archivio centrale delle geometrie (vive nel worker).
 *
 * Ogni geometria è una VERSIONE IMMUTABILE con un id: importazioni e operazioni
 * creano sempre nuove versioni, non modificano mai quelle esistenti. Così:
 *  - la geometria originale importata resta intatta;
 *  - le copie di lavoro sono indipendenti;
 *  - la cronologia (undo/redo) può riferirsi alle versioni per id, senza
 *    duplicare dati;
 *  - le versioni non più referenziate vengono rilasciate esplicitamente (`release`).
 *
 * Ogni versione è "preparata": indice riordinato dal BVH (invariante del progetto),
 * normali, spigoli unici, statistiche.
 */
export interface GeometryRecord {
  id: string;
  mesh: IndexedMesh;
  normals: Float32Array;
  edges: Uint32Array;
  bvhRoots: ArrayBuffer[];
  stats: GeometryStats;
  label: string;
  createdAt: number;
}

let counter = 0;
const sessionTag = Math.random().toString(36).slice(2, 8);
/** id univoco senza crypto.randomUUID (non disponibile in contesti http non sicuri) */
export function newGeometryId(): string {
  return `g-${sessionTag}-${(++counter).toString(36)}`;
}

/** Prepara una mesh come versione di geometria (BVH riordina l'indice in place). */
export function prepareGeometry(mesh: IndexedMesh, label: string, id = newGeometryId()): GeometryRecord {
  const positions = mesh.positions instanceof Float32Array ? mesh.positions : new Float32Array(mesh.positions);
  const indices = mesh.indices;
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(positions, 3));
  geo.setIndex(new BufferAttribute(indices, 1));
  const bvh = new MeshBVH(geo, { verbose: false });
  const working: IndexedMesh = { positions, indices: geo.getIndex()!.array as Uint32Array };
  const ser = MeshBVH.serialize(bvh, { cloneBuffers: true });
  return {
    id,
    mesh: working,
    normals: computeVertexNormals(working),
    edges: computeEdgeIndex(working),
    bvhRoots: ser.roots as ArrayBuffer[],
    stats: computeStats(working),
    label,
    createdAt: Date.now(),
  };
}

/**
 * Ripristina una geometria salvata SENZA ricostruire il BVH (si usano le radici
 * salvate): l'indice resta identico, quindi restano validi gli indici di faccia.
 */
export function restoreGeometry(id: string, mesh: IndexedMesh, bvhRoots: ArrayBuffer[], label: string): GeometryRecord {
  return {
    id,
    mesh,
    normals: computeVertexNormals(mesh),
    edges: computeEdgeIndex(mesh),
    bvhRoots,
    stats: computeStats(mesh),
    label,
    createdAt: Date.now(),
  };
}

export class GeometryStore {
  private records = new Map<string, GeometryRecord>();

  add(rec: GeometryRecord): GeometryRecord {
    this.records.set(rec.id, rec);
    return rec;
  }

  create(mesh: IndexedMesh, label: string): GeometryRecord {
    return this.add(prepareGeometry(mesh, label));
  }

  get(id: string): GeometryRecord {
    const r = this.records.get(id);
    if (!r) throw new Error(`Geometria ${id} non presente (rilasciata o mai creata).`);
    return r;
  }

  has(id: string): boolean {
    return this.records.has(id);
  }

  release(ids: string[]): number {
    let n = 0;
    for (const id of ids) if (this.records.delete(id)) n++;
    return n;
  }

  /** Mantiene solo le versioni indicate; restituisce gli id rilasciati. */
  retainOnly(keep: Set<string>): string[] {
    const removed: string[] = [];
    for (const id of [...this.records.keys()]) {
      if (!keep.has(id)) {
        this.records.delete(id);
        removed.push(id);
      }
    }
    return removed;
  }

  ids(): string[] {
    return [...this.records.keys()];
  }

  /** Memoria occupata (stima dei buffer principali). */
  bytes(): number {
    let b = 0;
    for (const r of this.records.values()) {
      b += r.mesh.positions.byteLength + r.mesh.indices.byteLength + r.normals.byteLength + r.edges.byteLength;
      for (const x of r.bvhRoots) b += x.byteLength;
    }
    return b;
  }

  get size(): number {
    return this.records.size;
  }
}
