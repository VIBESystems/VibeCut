import { Plane, Vector3 } from 'three';
import type { MeshBVH } from 'three-mesh-bvh';

/**
 * Contorno della sezione di una mesh con un piano (spazio locale della mesh),
 * come coppie di punti (segmenti). Usa il BVH: visita solo i nodi attraversati
 * dal piano, quindi è abbastanza veloce da essere ricalcolato durante il
 * trascinamento del piano (anteprima in tempo reale).
 */
export function sectionSegments(bvh: MeshBVH, plane: Plane, maxSegments = 400000): Float32Array {
  const out: number[] = [];
  const pts = [new Vector3(), new Vector3(), new Vector3()];
  const d = [0, 0, 0];
  bvh.shapecast({
    intersectsBounds: (box) => plane.intersectsBox(box),
    intersectsTriangle: (tri) => {
      pts[0].copy(tri.a);
      pts[1].copy(tri.b);
      pts[2].copy(tri.c);
      for (let k = 0; k < 3; k++) d[k] = plane.distanceToPoint(pts[k]);
      let found = 0;
      for (let k = 0; k < 3; k++) {
        const a = k, b = (k + 1) % 3;
        if ((d[a] > 0 && d[b] < 0) || (d[a] < 0 && d[b] > 0)) {
          const t = d[a] / (d[a] - d[b]);
          out.push(pts[a].x + (pts[b].x - pts[a].x) * t, pts[a].y + (pts[b].y - pts[a].y) * t, pts[a].z + (pts[b].z - pts[a].z) * t);
          found++;
        }
      }
      if (found === 1) out.length -= 3; // vertice esattamente sul piano: segmento incompleto
      return out.length / 6 >= maxSegments;
    },
  });
  return new Float32Array(out);
}
