import { BufferAttribute, BufferGeometry, Matrix4 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { IndexedMesh } from './types';

export interface SelfIntersectionReport {
  /** coppie di triangoli che si intersecano (escluse le coppie che condividono un vertice) */
  intersectingPairs: number;
  /** coppie che coinvolgono almeno un triangolo marcato (es. il cap di taglio) */
  pairsInvolvingMarked: number;
  /** coppie tra triangoli di gruppi diversi (se `groups` è fornito, es. gusci diversi) */
  pairsBetweenGroups?: number;
  /** coppie marcate classificate come contatto (predicato `contact`): escluse da pairsInvolvingMarked */
  contactPairs?: number;
  /** primi punti di esempio per la visualizzazione */
  samples: [number, number, number][];
  ms: number;
}

/**
 * Auto-intersezioni triangolo-triangolo con BVH (three-mesh-bvh, bvhcast su se stessa).
 * Limite noto: coppie che condividono un vertice non vengono testate (sarebbero
 * sempre "in contatto"); una piega su triangoli adiacenti non è quindi rilevata.
 */
export function findSelfIntersections(mesh: IndexedMesh, marked?: Uint8Array, maxSamples = 50, groups?: Int32Array, contact?: (a: number, b: number) => boolean): SelfIntersectionReport {
  const t0 = performance.now();
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(mesh.positions), 3));
  geo.setIndex(new BufferAttribute(new Uint32Array(mesh.indices), 1));
  // indirect: l'indice originale resta invariato → l'indice triangolo è quello della mesh
  const bvh = new MeshBVH(geo, { indirect: true, verbose: false });
  const I = mesh.indices;
  const Pm = mesh.positions;
  // condividono un vertice: stesso indice o stessa posizione (vertici coincidenti non saldati)
  const shares = (a: number, b: number) => {
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      const va = I[3 * a + i], vb = I[3 * b + j];
      if (va === vb) return true;
      if (Pm[3 * va] === Pm[3 * vb] && Pm[3 * va + 1] === Pm[3 * vb + 1] && Pm[3 * va + 2] === Pm[3 * vb + 2]) return true;
    }
    return false;
  };
  let pairs = 0;
  let pairsMarked = 0;
  let pairsBetween = 0;
  let contacts = 0;
  const samples: [number, number, number][] = [];
  bvh.bvhcast(bvh, new Matrix4(), {
    intersectsTriangles(t1, t2, i1, i2) {
      // con `indirect: true` gli indici passati da bvhcast sono GIÀ quelli della mesh
      // (verificato empiricamente: risolverli di nuovo produce coppie errate)
      const a = i1;
      const b = i2;
      if (a >= b) return false;
      if (shares(a, b)) return false;
      if (t1.intersectsTriangle(t2, undefined, true)) {
        // contatto numerico (es. al bordo del taglio, entro una tolleranza): non è un'intersezione
        if (contact && marked && (marked[a] || marked[b]) && contact(a, b)) {
          contacts++;
          return false;
        }
        pairs++;
        if (marked && (marked[a] || marked[b])) pairsMarked++;
        if (groups && groups[a] !== groups[b]) pairsBetween++;
        if (samples.length < maxSamples) {
          // punto rappresentativo: baricentro del primo triangolo
          samples.push([(t1.a.x + t1.b.x + t1.c.x) / 3, (t1.a.y + t1.b.y + t1.c.y) / 3, (t1.a.z + t1.b.z + t1.c.z) / 3]);
        }
      }
      return false;
    },
  });
  geo.dispose();
  return { intersectingPairs: pairs, pairsInvolvingMarked: pairsMarked, pairsBetweenGroups: groups ? pairsBetween : undefined, contactPairs: contact ? contacts : undefined, samples, ms: performance.now() - t0 };
}
