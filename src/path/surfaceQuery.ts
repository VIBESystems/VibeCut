import { BufferGeometry, DoubleSide, Ray, Vector3 } from 'three';
import type { MeshBVH } from 'three-mesh-bvh';
import type { Vec3 } from '../engine/types';

export interface SurfaceHit {
  position: Vec3;
  faceIndex: number;
  normal: Vec3;
}

/**
 * Interrogazioni geometriche sulla superficie del modello, accelerate da BVH.
 * Usata sia dall'interfaccia (thread principale) sia dai test in Node.
 */
export interface SurfaceQuery {
  closestPoint(p: Vec3): SurfaceHit | null;
  raycast(origin: Vec3, dir: Vec3, maxDist?: number): SurfaceHit | null;
  /** lunghezza media degli spigoli: scala naturale della mesh */
  meanEdgeLength: number;
}

export function createSurfaceQuery(geometry: BufferGeometry, bvh: MeshBVH): SurfaceQuery {
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex()!;
  const tmp = new Vector3();
  const faceNormal = (f: number): Vec3 => {
    const a = index.getX(3 * f), b = index.getX(3 * f + 1), c = index.getX(3 * f + 2);
    const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
    const ux = pos.getX(b) - ax, uy = pos.getY(b) - ay, uz = pos.getZ(b) - az;
    const vx = pos.getX(c) - ax, vy = pos.getY(c) - ay, vz = pos.getZ(c) - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    return [nx / l, ny / l, nz / l];
  };
  let sum = 0;
  const nF = index.count / 3;
  const step = Math.max(1, Math.floor(nF / 20000));
  let cnt = 0;
  for (let f = 0; f < nF; f += step) {
    for (let k = 0; k < 3; k++) {
      const a = index.getX(3 * f + k), b = index.getX(3 * f + ((k + 1) % 3));
      sum += Math.hypot(pos.getX(a) - pos.getX(b), pos.getY(a) - pos.getY(b), pos.getZ(a) - pos.getZ(b));
      cnt++;
    }
  }
  const ray = new Ray();
  return {
    meanEdgeLength: sum / Math.max(1, cnt),
    closestPoint(p) {
      tmp.set(p[0], p[1], p[2]);
      const hit = bvh.closestPointToPoint(tmp);
      if (!hit) return null;
      return { position: [hit.point.x, hit.point.y, hit.point.z], faceIndex: hit.faceIndex, normal: faceNormal(hit.faceIndex) };
    },
    raycast(origin, dir, maxDist = Infinity) {
      ray.origin.set(origin[0], origin[1], origin[2]);
      ray.direction.set(dir[0], dir[1], dir[2]).normalize();
      const hit = bvh.raycastFirst(ray, DoubleSide, 0, maxDist);
      if (!hit || hit.faceIndex == null) return null;
      return { position: [hit.point.x, hit.point.y, hit.point.z], faceIndex: hit.faceIndex, normal: faceNormal(hit.faceIndex) };
    },
  };
}
