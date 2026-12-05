import { BufferAttribute, BufferGeometry } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { computeEdgeIndex, computeVertexNormals } from '../engine/meshBuffers';
import { computeStats, type GeometryStats } from '../engine/meshStats';
import { hasPaint, matchTriangleOrder, permuteColors } from '../engine/paint/faceColors';
import type { IndexedMesh } from '../engine/types';
import { meshDiagonal, transferFaceColors } from './paintTransfer';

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
 *
 * Colori per triangolo (pittura per gli slicer, dalla 1.2.0): `faceColors` (un byte per
 * triangolo, ordine dell'indice di lavoro; 0 = non dipinto). Dipingere crea una nuova
 * versione che CONDIVIDE la mesh (stessi buffer, stesso `meshId`) e cambia solo i colori.
 */
export interface GeometryRecord {
  id: string;
  /** id della versione che possiede i buffer della mesh (= id se non è una versione dipinta) */
  meshId: string;
  mesh: IndexedMesh;
  faceColors: Uint8Array | null;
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

/** Origine dei colori di una geometria nuova. */
export interface ColorSource {
  /** colori nell'ordine dei triangoli di `mesh` (prima del riordino del BVH) */
  faceColors?: Uint8Array | null;
  /** geometrie da cui trasferire i colori per vicinanza (stesso sistema di coordinate) */
  from?: GeometryRecord[];
  /** tolleranza relativa alla diagonale per il trasferimento (default 1e-4) */
  relTol?: number;
}

/** Prepara una mesh come versione di geometria (BVH riordina l'indice in place). */
export function prepareGeometry(mesh: IndexedMesh, label: string, id = newGeometryId(), colors?: ColorSource): GeometryRecord {
  const positions = mesh.positions instanceof Float32Array ? mesh.positions : new Float32Array(mesh.positions);
  const indices = mesh.indices;
  const before = colors?.faceColors && hasPaint(colors.faceColors) ? indices.slice() : null;
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(positions, 3));
  geo.setIndex(new BufferAttribute(indices, 1));
  const bvh = new MeshBVH(geo, { verbose: false });
  const working: IndexedMesh = { positions, indices: geo.getIndex()!.array as Uint32Array };
  const ser = MeshBVH.serialize(bvh, { cloneBuffers: true });
  let faceColors: Uint8Array | null = null;
  if (before) faceColors = permuteColors(colors!.faceColors!, matchTriangleOrder(before, working.indices, positions.length / 3));
  else if (colors?.from?.some((r) => hasPaint(r.faceColors))) {
    const tol = meshDiagonal(working) * (colors.relTol ?? 1e-4) + 1e-6;
    for (const r of colors.from) {
      if (!hasPaint(r.faceColors)) continue;
      const t = transferFaceColors(working, { mesh: r.mesh, bvhRoots: r.bvhRoots, faceColors: r.faceColors }, tol);
      if (!t) continue;
      if (!faceColors) faceColors = t;
      else for (let i = 0; i < t.length; i++) if (!faceColors[i]) faceColors[i] = t[i];
    }
  }
  return {
    id,
    meshId: id,
    faceColors,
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
export function restoreGeometry(id: string, mesh: IndexedMesh, bvhRoots: ArrayBuffer[], label: string, meshId = id, faceColors: Uint8Array | null = null, shared?: GeometryRecord): GeometryRecord {
  if (shared) return { ...shared, id, meshId, faceColors, label, createdAt: Date.now() };
  return {
    id,
    meshId,
    faceColors,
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

  create(mesh: IndexedMesh, label: string, colors?: ColorSource): GeometryRecord {
    return this.add(prepareGeometry(mesh, label, undefined, colors));
  }

  /** Nuova versione con gli stessi buffer di `src` e colori diversi (pittura). */
  derivePaint(src: GeometryRecord, faceColors: Uint8Array | null, label: string): GeometryRecord {
    return this.add({ ...src, id: newGeometryId(), meshId: src.meshId, faceColors: hasPaint(faceColors) ? faceColors : null, label, createdAt: Date.now() });
  }

  /** Una versione qualsiasi che usa la mesh `meshId` (per condividerne i buffer). */
  findByMesh(meshId: string): GeometryRecord | undefined {
    for (const r of this.records.values()) if (r.meshId === meshId) return r;
    return undefined;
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
    const seen = new Set<IndexedMesh>();
    for (const r of this.records.values()) {
      b += r.faceColors?.byteLength ?? 0;
      if (seen.has(r.mesh)) continue; // mesh condivisa dalle versioni dipinte
      seen.add(r.mesh);
      b += r.mesh.positions.byteLength + r.mesh.indices.byteLength + r.normals.byteLength + r.edges.byteLength;
      for (const x of r.bvhRoots) b += x.byteLength;
    }
    return b;
  }

  get size(): number {
    return this.records.size;
  }
}
