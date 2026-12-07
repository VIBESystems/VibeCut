import { DoubleSide, Ray, Vector3 } from 'three';
import type { MeshBVH } from 'three-mesh-bvh';
import { footprintRadius, type ConnectorParams } from '../../engine/connectors';
import type { Vec3 } from '../../engine/types';

/**
 * Verifica rapida (prima della verifica esatta con le booleane) che un incastro stia
 * dentro il pezzo: il volume occupato da sede e radice (cilindro di raggio d'ingombro,
 * da −radice a altezza + gioco, allargato di `margin`) deve essere tutto dentro A ∪ B
 * (il modello prima del taglio). Campiona punti sull'asse e su due anelli e usa la
 * parità delle intersezioni di un raggio per sapere se un punto è dentro una mesh.
 * Le mesh di A e B sono nello stesso spazio (parti dello stesso taglio).
 */
export function makeFitTest(bvhA: MeshBVH, bvhB: MeshBVH, params: ConnectorParams, margin = 0.3): (p: Vec3, axis: Vec3) => boolean {
  const R = footprintRadius(params) + margin;
  const t0 = -(params.baseDepth + (params.mode === 'dowel' ? params.depthTolerance : 0)) - margin;
  const t1 = params.height + params.depthTolerance + margin;
  // direzione del raggio "irregolare" per evitare raggi tangenti a spigoli e facce allineate agli assi
  const rayDir = new Vector3(0.5773, 0.5774, 0.5775).normalize();
  const ray = new Ray();
  const inside = (bvh: MeshBVH, q: Vector3) => {
    ray.set(q, rayDir);
    return (bvh.raycast(ray, DoubleSide) as unknown[]).length % 2 === 1;
  };
  const steps = 6, ring = 10;
  return (p: Vec3, axis: Vec3) => {
    const a = new Vector3(...axis).normalize();
    const u = Math.abs(a.z) < 0.9 ? new Vector3(0, 0, 1).cross(a).normalize() : new Vector3(1, 0, 0).cross(a).normalize();
    const v = new Vector3().crossVectors(a, u);
    const c = new Vector3(...p);
    const q = new Vector3();
    for (let i = 0; i <= steps; i++) {
      const t = t0 + ((t1 - t0) * i) / steps;
      const base = c.clone().addScaledVector(a, t);
      const pts = [base.clone()];
      for (let k = 0; k < ring; k++) {
        const ang = (2 * Math.PI * k) / ring;
        pts.push(q.copy(base).addScaledVector(u, Math.cos(ang) * R).addScaledVector(v, Math.sin(ang) * R).clone());
      }
      for (const s of pts) if (!inside(bvhA, s) && !inside(bvhB, s)) return false;
    }
    return true;
  };
}
