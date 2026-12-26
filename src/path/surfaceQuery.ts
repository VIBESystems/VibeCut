import { BufferGeometry, DoubleSide, Plane, Ray, Sphere, Vector3 } from 'three';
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
  /**
   * Sezione della superficie con il piano (origin, normal) entro la sfera (center, radius):
   * anelli chiusi (polilinee, primo punto non ripetuto). Gli anelli che escono dalla sfera
   * restano aperti e vengono scartati.
   */
  planeSection?(origin: Vec3, normal: Vec3, center: Vec3, radius: number): Vec3[][];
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
  const sphere = new Sphere();
  const plane = new Plane();
  return {
    planeSection(origin, normal, center, radius) {
      plane.setFromNormalAndCoplanarPoint(new Vector3(...normal).normalize(), new Vector3(...origin));
      sphere.center.set(center[0], center[1], center[2]);
      sphere.radius = radius;
      const nv = plane.normal, k = plane.constant;
      const sd = (v: number) => {
        const d = nv.x * pos.getX(v) + nv.y * pos.getY(v) + nv.z * pos.getZ(v) + k;
        return d === 0 ? 1e-12 : d; // vertice sul piano: lato positivo (nessun caso degenere)
      };
      const nV = pos.count;
      const pts = new Map<number, Vec3>();
      const adj = new Map<number, number[]>();
      const r2 = (radius + 1e-9) ** 2;
      const link = (a: number, b: number) => {
        (adj.get(a) ?? adj.set(a, []).get(a)!).push(b);
        (adj.get(b) ?? adj.set(b, []).get(b)!).push(a);
      };
      const edgePoint = (a: number, b: number, da: number, db: number): number => {
        const key = a < b ? a * nV + b : b * nV + a;
        if (!pts.has(key)) {
          const t = da / (da - db);
          pts.set(key, [pos.getX(a) + (pos.getX(b) - pos.getX(a)) * t, pos.getY(a) + (pos.getY(b) - pos.getY(a)) * t, pos.getZ(a) + (pos.getZ(b) - pos.getZ(a)) * t]);
        }
        return key;
      };
      bvh.shapecast({
        intersectsBounds: (box) => box.intersectsSphere(sphere) && box.intersectsPlane(plane),
        intersectsTriangle: (tri, f) => {
          const c = tri.a.clone().add(tri.b).add(tri.c).multiplyScalar(1 / 3);
          if (c.distanceToSquared(sphere.center) > r2) return false;
          const v = [index.getX(3 * f), index.getX(3 * f + 1), index.getX(3 * f + 2)];
          const d = v.map(sd);
          const keys: number[] = [];
          for (let e = 0; e < 3; e++) {
            const i = e, j = (e + 1) % 3;
            if (d[i] > 0 !== d[j] > 0) keys.push(edgePoint(v[i], v[j], d[i], d[j]));
          }
          if (keys.length === 2 && keys[0] !== keys[1]) link(keys[0], keys[1]);
          return false;
        },
      });
      // concatenazione: ogni punto di spigolo ha 2 vicini se l'anello è chiuso
      const used = new Set<number>();
      const loops: Vec3[][] = [];
      for (const start of adj.keys()) {
        if (used.has(start)) continue;
        const loop: number[] = [start];
        used.add(start);
        let prev = -1, cur = start, closed = false;
        for (;;) {
          const nb = adj.get(cur)!;
          if (nb.length !== 2) break;
          const nx = nb[0] === prev ? nb[1] : nb[0];
          if (nx === start) { closed = true; break; }
          if (used.has(nx)) break;
          used.add(nx);
          loop.push(nx);
          prev = cur;
          cur = nx;
        }
        if (closed && loop.length >= 3) loops.push(loop.map((key) => pts.get(key)!));
        else {
          // segna come usata tutta la componente (anche nell'altro verso)
          const st = [start];
          while (st.length) for (const x of adj.get(st.pop()!)!) if (!used.has(x)) { used.add(x); st.push(x); }
        }
      }
      return loops;
    },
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
