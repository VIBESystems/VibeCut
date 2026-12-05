/** Oggetto importato da un file: triangle soup in millimetri (9 float per triangolo). */
export interface ImportedObject {
  name: string;
  soup: Float32Array;
  warnings: string[];
  /** materiale/colore dell'oggetto letto dal file (3MF basematerials/colorgroup, OBJ usemtl+mtl) */
  material?: { name?: string; color?: string };
}

export type ModelFormat = 'stl' | 'obj' | '3mf';
