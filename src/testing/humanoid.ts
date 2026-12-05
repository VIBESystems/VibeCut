import type { Vec3 } from '../engine/types';

/**
 * Figura umanoide procedurale (Z in alto, millimetri, ~120 mm).
 *
 * Definita come SDF (signed distance field) con unioni "smooth": le giunzioni
 * spalla/torso, collo, anche sono raccordi organici continui come in una
 * miniatura scolpita, non primitive accostate. La cintura ha pieghe e una
 * tasca (zona a geometria complessa: concavità strette, creste ravvicinate).
 *
 * Convenzione Manifold.levelSet: valore POSITIVO = interno.
 */

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

function sdCapsule(p: Vec3, a: Vec3, b: Vec3, r: number): number {
  const pa = sub(p, a);
  const ba = sub(b, a);
  const h = Math.min(1, Math.max(0, dot(pa, ba) / dot(ba, ba)));
  return len([pa[0] - ba[0] * h, pa[1] - ba[1] * h, pa[2] - ba[2] * h]) - r;
}

function sdEllipsoid(p: Vec3, c: Vec3, r: Vec3): number {
  const q = sub(p, c);
  const k0 = len([q[0] / r[0], q[1] / r[1], q[2] / r[2]]);
  const k1 = len([q[0] / (r[0] * r[0]), q[1] / (r[1] * r[1]), q[2] / (r[2] * r[2])]);
  return k1 === 0 ? -Math.min(...r) : (k0 * (k0 - 1)) / k1;
}

function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/** Punti anatomici di riferimento (usati anche dai casi di test). */
export const ANATOMY = {
  leftShoulder: [16, 0, 80] as Vec3,
  leftElbow: [27, 1, 60] as Vec3,
  leftWrist: [31, 8, 42] as Vec3,
  rightShoulder: [-16, 0, 80] as Vec3,
  rightElbow: [-30, 2, 92] as Vec3,
  rightWrist: [-36, 6, 110] as Vec3,
  leftHip: [7, 0, 46] as Vec3,
  leftKnee: [9, 1, 26] as Vec3,
  leftAnkle: [9, 2, 7] as Vec3,
  waistCenter: [0, 0, 57] as Vec3,
  neckCenter: [0, 0.5, 89] as Vec3,
};

export const HUMANOID_BOUNDS = { min: [-48, -18, -2] as Vec3, max: [42, 22, 124] as Vec3 };

export function humanoidSdf(p: Vec3): number {
  const A = ANATOMY;
  // torso + bacino
  let torso = sdEllipsoid(p, [0, 0, 70], [17, 10, 16]);
  torso = smin(torso, sdEllipsoid(p, [0, 0, 51], [13, 9, 9]), 6);
  // cintura con pieghe (zona complessa): creste radiali modulate in quota
  const theta = Math.atan2(p[1], p[0]);
  const band = Math.exp(-(((p[2] - A.waistCenter[2]) / 3.2) ** 2));
  torso -= band * (0.9 + 0.9 * Math.sin(12 * theta) * Math.cos(1.7 * (p[2] - A.waistCenter[2])));
  // tasca sulla cintura: raccordo stretto → piega concava
  torso = smin(torso, sdEllipsoid(p, [10, 7.5, 56], [4, 3, 4.5]), 1.2);

  let d = torso;
  // collo e testa
  d = smin(d, sdCapsule(p, [0, 0, 82], [0, 0.5, 92], 5), 3);
  d = smin(d, sdEllipsoid(p, [0, 1, 101], [9, 10, 11]), 3);
  // braccio sinistro (abbassato)
  let armL = sdCapsule(p, A.leftShoulder, A.leftElbow, 5.5);
  armL = smin(armL, sdCapsule(p, A.leftElbow, A.leftWrist, 4.5), 2);
  armL = smin(armL, sdEllipsoid(p, [32, 10, 36], [3, 4.5, 5.5]), 1.5);
  d = smin(d, armL, 5);
  // braccio destro (alzato)
  let armR = sdCapsule(p, A.rightShoulder, A.rightElbow, 5.5);
  armR = smin(armR, sdCapsule(p, A.rightElbow, A.rightWrist, 4.5), 2);
  armR = smin(armR, sdEllipsoid(p, [-37, 7, 116], [3.5, 3, 5]), 1.5);
  d = smin(d, armR, 5);
  // gambe
  for (const s of [1, -1]) {
    let leg = sdCapsule(p, [7 * s, 0, 46], [9 * s, 1, 26], 7);
    leg = smin(leg, sdCapsule(p, [9 * s, 1, 26], [9 * s, 2, 7], 5), 2.5);
    leg = smin(leg, sdCapsule(p, [9 * s, 0, 4], [9 * s, 10, 3], 3.5), 2);
    d = smin(d, leg, 4);
  }
  return -d;
}
