import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { faceNormal } from '../engine/paint/faceColors';
import type { IndexedMesh } from '../engine/types';

/**
 * Trasferisce i colori per triangolo da una geometria sorgente a una derivata
 * (taglio, riparazione, incastri...): ogni triangolo nuovo prende il colore del
 * triangolo sorgente più vicino al suo baricentro, se giace sulla stessa superficie
 * (distanza entro `tol` e normale concorde). Le superfici nuove (facce di taglio,
 * sedi degli incastri, chiusure dei buchi) restano non dipinte (colore base).
 */
export function transferFaceColors(
  dst: IndexedMesh,
  src: { mesh: IndexedMesh; bvhRoots: ArrayBuffer[]; faceColors: Uint8Array },
  tol: number,
): Uint8Array | null {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(src.mesh.positions as Float32Array, 3));
  g.setIndex(new BufferAttribute(src.mesh.indices, 1));
  const bvh = MeshBVH.deserialize({ version: 1, roots: src.bvhRoots, index: src.mesh.indices, indirectBuffer: null } as never, g, { setIndex: false });
  const P = dst.positions, I = dst.indices;
  const nT = I.length / 3;
  const out = new Uint8Array(nT);
  const p = new Vector3();
  const hit = { point: new Vector3(), distance: 0, faceIndex: 0 } as { point: Vector3; distance: number; faceIndex: number };
  const nd = [0, 0, 0], ns = [0, 0, 0];
  let any = false;
  for (let t = 0; t < nT; t++) {
    const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
    p.set((P[a] + P[b] + P[c]) / 3, (P[a + 1] + P[b + 1] + P[c + 1]) / 3, (P[a + 2] + P[b + 2] + P[c + 2]) / 3);
    const r = bvh.closestPointToPoint(p, hit as never, 0, tol) as unknown as { faceIndex: number } | null;
    if (!r) continue;
    const col = src.faceColors[r.faceIndex];
    if (!col) continue;
    faceNormal(dst, t, nd);
    faceNormal(src.mesh, r.faceIndex, ns);
    if (nd[0] * ns[0] + nd[1] * ns[1] + nd[2] * ns[2] < 0.5) continue;
    out[t] = col;
    any = true;
  }
  return any ? out : null;
}

/** Diagonale della bounding box (per le tolleranze relative). */
export function meshDiagonal(m: IndexedMesh): number {
  const P = m.positions;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < P.length; i += 3) {
    if (P[i] < x0) x0 = P[i];
    if (P[i] > x1) x1 = P[i];
    if (P[i + 1] < y0) y0 = P[i + 1];
    if (P[i + 1] > y1) y1 = P[i + 1];
    if (P[i + 2] < z0) z0 = P[i + 2];
    if (P[i + 2] > z1) z1 = P[i + 2];
  }
  return Number.isFinite(x0) ? Math.hypot(x1 - x0, y1 - y0, z1 - z0) : 0;
}
