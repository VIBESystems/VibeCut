/** Oggetto importato da un file: triangle soup in millimetri (9 float per triangolo). */
export interface ImportedObject {
  name: string;
  soup: Float32Array;
  warnings: string[];
  /** materiale/colore dell'oggetto letto dal file (3MF basematerials/colorgroup, OBJ usemtl+mtl) */
  material?: { name?: string; color?: string };
  /** colore per triangolo della soup: numero di filamento del file (1 = primo), 0 = non dipinto */
  faceColors?: Uint8Array;
  /** filamento/estrusore dell'oggetto nel file (1 = primo) */
  filament?: number;
}

export type ModelFormat = 'stl' | 'obj' | '3mf';

/** Colori proposti per i filamenti senza colore dichiarato. */
export const DEFAULT_FILAMENT_COLORS = [
  '#f2f2f2', '#2b2b2b', '#d64541', '#2f7ed8', '#3fae4a', '#f2c12e', '#8e44ad', '#e67e22',
  '#16a085', '#7f8c8d', '#c0392b', '#1f5fa8', '#27ae60', '#f39c12', '#d35400', '#bdc3c7',
];
