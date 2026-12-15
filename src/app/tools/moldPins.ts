import { footprintRadius, type ConnectorParams } from '../../engine/connectors';
import { autoLayout } from '../../engine/connectorPlacement';
import type { Vec3 } from '../../engine/types';

/** Perno scelto nella bozza del taglio a stampo. */
export interface PinChoice {
  kind: 'none' | 'cylinder' | 'dkey' | 'lkey';
  diameter: number;
  /** lunghezza dentro la sede della parte principale */
  height: number;
  /** gioco radiale */
  tolerance: number;
}

/** Parametri dell'incastro: maschio sul pezzo (radice corta: il pezzo è sottile), sede nella parte principale. */
export function pinParams(p: PinChoice): ConnectorParams {
  const shape = p.kind === 'none' ? 'cylinder' : p.kind;
  return { shape, mode: 'malefemale', diameter: p.diameter, tipDiameter: p.diameter * 0.7, width: p.diameter, depth: p.diameter, sides: 6, height: p.height, baseDepth: 1, tolerance: p.tolerance, depthTolerance: 0.3, chamfer: Math.min(0.3, p.diameter * 0.08), rotation: 0, taper: 15, taperStart: 50 };
}

/**
 * Posizione dei perni sul fondo del pezzo: asse dal pezzo verso la parte principale (la normale
 * della faccia va dalla sede al pezzo). Un perno a D o a L basta (non ruota); i cilindrici
 * vengono distribuiti in automatico (1–3) come nello strumento Incastri.
 */
export function pinPlacements(cf: { positions: number[]; indices: number[]; normal: Vec3 }, p: PinChoice) {
  const axis: Vec3 = [-cf.normal[0], -cf.normal[1], -cf.normal[2]];
  const fr = footprintRadius(pinParams(p));
  const face = { positions: cf.positions, indices: cf.indices };
  const r = autoLayout(face, axis, { count: p.kind === 'cylinder' ? 'auto' : 1, minClearance: 0.8 + fr, minSpacing: 2 * fr + 0.4, partnerFace: face });
  return { points: r.points, axis };
}
