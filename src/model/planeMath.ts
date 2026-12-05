import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import type { CutPlane } from '../engine/planeCut';
import type { Vec3 } from '../engine/types';

/** Trasformazione di componente (posizione, rotazione XYZ in gradi, scala). */
export interface TransformLike {
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
}

export function transformMatrix(t: TransformLike): Matrix4 {
  const r = new Euler(...(t.rotation.map((d) => MathUtils.degToRad(d)) as Vec3), 'XYZ');
  return new Matrix4().compose(new Vector3(...t.position), new Quaternion().setFromEuler(r), new Vector3(...t.scale));
}

/**
 * Piano in coordinate MONDO (punto + normale) → piano nello spazio LOCALE della
 * geometria di un componente con trasformazione `t` (anche con scala non uniforme).
 * Mondo: x_w = A·x_l + c. Piano n·x_w = d ⇒ (Aᵀn)·x_l = d − n·c.
 */
export function worldPlaneToLocal(point: Vec3, normal: Vec3, t: TransformLike): CutPlane {
  const M = transformMatrix(t);
  const e = M.elements;
  const n = new Vector3(...normal).normalize();
  const d = n.dot(new Vector3(...point));
  // Aᵀ·n (A = parte lineare, column-major)
  const nl = new Vector3(e[0] * n.x + e[1] * n.y + e[2] * n.z, e[4] * n.x + e[5] * n.y + e[6] * n.z, e[8] * n.x + e[9] * n.y + e[10] * n.z);
  const c = new Vector3(e[12], e[13], e[14]);
  const len = nl.length();
  return { normal: [nl.x / len, nl.y / len, nl.z / len], offset: (d - n.dot(c)) / len };
}

/** Normale da due angoli: inclinazione (dall'asse Z) e direzione (azimut nel piano XY), in gradi. */
export function normalFromAngles(tiltDeg: number, azimuthDeg: number): Vec3 {
  const t = MathUtils.degToRad(tiltDeg), a = MathUtils.degToRad(azimuthDeg);
  return [Math.sin(t) * Math.cos(a), Math.sin(t) * Math.sin(a), Math.cos(t)];
}

export function anglesFromNormal(n: Vec3): { tilt: number; azimuth: number } {
  const v = new Vector3(...n).normalize();
  return { tilt: MathUtils.radToDeg(Math.acos(Math.max(-1, Math.min(1, v.z)))), azimuth: MathUtils.radToDeg(Math.atan2(v.y, v.x)) };
}
