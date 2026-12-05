import { weldSoup, type WeldStats } from '../engine/stl';
import type { ImportedObject } from '../engine/io/types';
import { prepareGeometry, type GeometryRecord } from './geometryStore';

/**
 * Oggetto importato → versione di geometria preparata.
 * Saldatura esatta dei vertici, scala d'unità facoltativa, poi `prepareGeometry`
 * (BVH con indice riordinato, normali, spigoli, statistiche).
 */
export interface IngestedModel {
  name: string;
  record: GeometryRecord;
  weld: WeldStats;
  warnings: string[];
  /** proprietà di materiale/colore lette dal file (3MF), se presenti */
  material?: ImportedObject['material'];
}

export function ingestObject(obj: ImportedObject, unitScale = 1): IngestedModel {
  if (!(unitScale > 0) || !Number.isFinite(unitScale)) throw new Error(`Scala di unità non valida: ${unitScale}`);
  let soup = obj.soup;
  if (unitScale !== 1) {
    soup = new Float32Array(soup.length);
    for (let i = 0; i < soup.length; i++) soup[i] = obj.soup[i] * unitScale;
  }
  const { mesh, stats } = weldSoup(soup);
  if (mesh.indices.length === 0) throw new Error(`"${obj.name}": nessun triangolo valido dopo la saldatura.`);
  const warnings = [...obj.warnings];
  if (stats.removedDegenerate > 0) warnings.push(`${stats.removedDegenerate} triangoli degeneri (vertici coincidenti) rimossi.`);
  if (unitScale !== 1) warnings.push(`Coordinate convertite in millimetri (×${unitScale}).`);
  return { name: obj.name, record: prepareGeometry(mesh, `Importato: ${obj.name}`), weld: stats, warnings, material: obj.material };
}
