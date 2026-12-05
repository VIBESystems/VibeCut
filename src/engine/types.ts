/**
 * Tipi condivisi del motore geometrico VibeCut.
 * Il motore è indipendente da Three.js: lavora su array tipizzati,
 * così può girare identico nel Web Worker, in Node (test) e in futuro in WASM.
 */

export type Vec3 = [number, number, number];

/** Mesh triangolare indicizzata (vertici saldati). */
export interface IndexedMesh {
  positions: Float32Array | Float64Array;
  indices: Uint32Array;
}

/** Punto appartenente alla superficie: posizione 3D + triangolo che la contiene. */
export interface SurfacePoint {
  position: Vec3;
  faceIndex: number;
}

/** Errore "atteso" del motore (input non valido, percorso non utilizzabile, ...). */
export class CutError extends Error {
  constructor(
    public readonly code: CutErrorCode,
    message: string,
    public readonly where?: Vec3,
  ) {
    super(message);
    this.name = 'CutError';
  }
}

export type CutErrorCode =
  | 'PATH_TOO_SHORT'
  | 'PATH_SELF_INTERSECTION'
  | 'PATH_EMBED_FAILED'
  | 'LOOP_NOT_SEPARATING'
  | 'LOOP_INCONSISTENT_SIDES'
  | 'CAP_PROJECTION_NOT_SIMPLE'
  | 'CAP_FAILED'
  | 'INPUT_INVALID';
