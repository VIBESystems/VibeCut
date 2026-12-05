import { BufferAttribute, BufferGeometry, DoubleSide, Ray, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { IndexedMesh, Vec3 } from './types';

export interface ContainmentReport {
  tested: number;
  inside: number;
  outside: number;
  /** punti per cui le direzioni di prova non concordano (vicini alla superficie / casi limite) */
  ambiguous: number;
  samplesOutside: Vec3[];
  ms: number;
}

/**
 * Verifica che i punti (centroidi dei triangoli del cap) siano INTERNI al solido
 * originale. Parità del numero di intersezioni di un raggio con la mesh chiusa,
 * su 3 direzioni non allineate agli assi; si usa la maggioranza.
 *
 * Perché serve: la conservazione del volume è garantita algebricamente dalla
 * costruzione (il cap compare con segni opposti nelle due parti) e quindi non
 * prova che la superficie di taglio stia dentro il modello. Questo test sì.
 */
export function checkPointsInside(mesh: IndexedMesh, points: Vec3[], maxSamples = 50): ContainmentReport {
  const t0 = performance.now();
  const tester = createInsideTester(mesh);
  let inside = 0;
  let outside = 0;
  let ambiguous = 0;
  const samplesOutside: Vec3[] = [];
  for (const p of points) {
    const votes = tester.votes(p);
    if (votes === 3) inside++;
    else if (votes === 0) {
      outside++;
      if (samplesOutside.length < maxSamples) samplesOutside.push(p);
    } else ambiguous++;
  }
  tester.dispose();
  return { tested: points.length, inside, outside, ambiguous, samplesOutside, ms: performance.now() - t0 };
}

/**
 * Tester riutilizzabile (BVH costruito una sola volta): `votes(p)` = numero di
 * direzioni (su 3) per cui la parità degli attraversamenti indica "interno".
 */
export function createInsideTester(mesh: IndexedMesh) {
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(mesh.positions), 3));
  geo.setIndex(new BufferAttribute(new Uint32Array(mesh.indices), 1));
  const bvh = new MeshBVH(geo, { verbose: false });
  const dirs = [new Vector3(0.5773, 0.6123, 0.5401), new Vector3(-0.7071, 0.3162, 0.6325), new Vector3(0.2357, -0.9428, 0.2357)].map((d) => d.normalize());
  const ray = new Ray();
  geo.computeBoundingSphere();
  const eps = geo.boundingSphere!.radius * 1e-7;
  return {
    bvh,
    votes(p: Vec3): number {
      let votes = 0;
      for (const d of dirs) {
        ray.origin.set(p[0], p[1], p[2]);
        ray.direction.copy(d);
        // un raggio che passa su uno spigolo/vertice condiviso restituisce più hit
        // alla stessa distanza: vanno contati una volta sola
        const ds = bvh.raycast(ray, DoubleSide).map((h) => h.distance).sort((a, b) => a - b);
        let count = 0;
        for (let i = 0; i < ds.length; i++) if (i === 0 || ds[i] - ds[i - 1] > eps) count++;
        if (count % 2 === 1) votes++;
      }
      return votes;
    },
    dispose() {
      geo.dispose();
    },
  };
}
