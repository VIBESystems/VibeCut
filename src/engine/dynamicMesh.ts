import type { IndexedMesh, Vec3 } from './types';
import { cross, dist, dot, normalize, sub } from './vec';

/**
 * Mesh triangolare modificabile in place, con adiacenza vertice→facce.
 *
 * Serve a "incidere" il percorso di taglio nella mesh: punti interni alle facce
 * e attraversamenti di spigoli diventano vertici reali, e i tratti del percorso
 * diventano spigoli reali. Le operazioni sono solo split (mai collapse), quindi
 * la geometria della superficie originale resta invariata: cambia solo la
 * triangolazione (i nuovi vertici giacciono esattamente sulle facce originali).
 */
export class DynamicMesh {
  pos: Float64Array;
  nV: number;
  tri: Int32Array;
  nF: number;
  vf: number[][];
  /** faccia corrente → faccia della mesh originale da cui deriva */
  faceOrigin: Int32Array;
  private originChildren = new Map<number, number[]>();
  readonly originalVertexCount: number;
  readonly originalFaceCount: number;

  constructor(mesh: IndexedMesh) {
    const nV = mesh.positions.length / 3;
    const nF = mesh.indices.length / 3;
    this.pos = new Float64Array(nV * 3 + 3 * 4096);
    this.pos.set(mesh.positions);
    this.nV = nV;
    this.tri = new Int32Array(nF * 3 + 3 * 8192);
    this.tri.set(mesh.indices);
    this.nF = nF;
    this.faceOrigin = new Int32Array(this.tri.length / 3);
    for (let f = 0; f < nF; f++) this.faceOrigin[f] = f;
    this.vf = new Array(nV);
    for (let v = 0; v < nV; v++) this.vf[v] = [];
    for (let f = 0; f < nF; f++) {
      this.vf[this.tri[3 * f]].push(f);
      this.vf[this.tri[3 * f + 1]].push(f);
      this.vf[this.tri[3 * f + 2]].push(f);
    }
    this.originalVertexCount = nV;
    this.originalFaceCount = nF;
  }

  p(v: number): Vec3 {
    return [this.pos[3 * v], this.pos[3 * v + 1], this.pos[3 * v + 2]];
  }

  face(f: number): [number, number, number] {
    return [this.tri[3 * f], this.tri[3 * f + 1], this.tri[3 * f + 2]];
  }

  private ensureV(n: number) {
    if (n * 3 <= this.pos.length) return;
    const np = new Float64Array(Math.max(n * 3, this.pos.length * 2));
    np.set(this.pos);
    this.pos = np;
  }

  private ensureF(n: number) {
    if (n * 3 <= this.tri.length) return;
    const nt = new Int32Array(Math.max(n * 3, this.tri.length * 2));
    nt.set(this.tri);
    this.tri = nt;
    const no = new Int32Array(nt.length / 3);
    no.set(this.faceOrigin);
    this.faceOrigin = no;
  }

  addVertex(p: Vec3): number {
    this.ensureV(this.nV + 1);
    const v = this.nV++;
    this.pos[3 * v] = p[0];
    this.pos[3 * v + 1] = p[1];
    this.pos[3 * v + 2] = p[2];
    this.vf.push([]);
    return v;
  }

  private addFace(a: number, b: number, c: number, origin: number): number {
    this.ensureF(this.nF + 1);
    const f = this.nF++;
    this.tri[3 * f] = a;
    this.tri[3 * f + 1] = b;
    this.tri[3 * f + 2] = c;
    this.faceOrigin[f] = origin;
    this.vf[a].push(f);
    this.vf[b].push(f);
    this.vf[c].push(f);
    let list = this.originChildren.get(origin);
    if (!list) {
      list = [origin];
      this.originChildren.set(origin, list);
    }
    list.push(f);
    return f;
  }

  private removeVF(v: number, f: number) {
    const l = this.vf[v];
    const i = l.indexOf(f);
    if (i >= 0) {
      l[i] = l[l.length - 1];
      l.pop();
    }
  }

  faceHas(f: number, v: number): boolean {
    return this.tri[3 * f] === v || this.tri[3 * f + 1] === v || this.tri[3 * f + 2] === v;
  }

  facesOfEdge(a: number, b: number): number[] {
    const out: number[] = [];
    for (const f of this.vf[a]) if (this.faceHas(f, b)) out.push(f);
    return out;
  }

  hasEdge(a: number, b: number): boolean {
    for (const f of this.vf[a]) if (this.faceHas(f, b)) return true;
    return false;
  }

  /** Vertici adiacenti a v (1-ring). */
  neighbors(v: number): number[] {
    const s = new Set<number>();
    for (const f of this.vf[v]) {
      for (let k = 0; k < 3; k++) {
        const w = this.tri[3 * f + k];
        if (w !== v) s.add(w);
      }
    }
    return [...s];
  }

  faceNormalRaw(f: number): Vec3 {
    const [a, b, c] = this.face(f);
    const pa = this.p(a);
    return cross(sub(this.p(b), pa), sub(this.p(c), pa));
  }

  /** Normale al vertice pesata per area (unitaria). */
  vertexNormal(v: number): Vec3 {
    const n: Vec3 = [0, 0, 0];
    for (const f of this.vf[v]) {
      const fn = this.faceNormalRaw(f);
      n[0] += fn[0];
      n[1] += fn[1];
      n[2] += fn[2];
    }
    return normalize(n);
  }

  /**
   * Divide lo spigolo (a,b) nel punto p (che deve giacere sullo spigolo).
   * Ogni faccia incidente (x,y,z) con spigolo orientato x→y diventa (x,v,z)+(v,y,z):
   * l'orientamento è preservato.
   */
  splitEdge(a: number, b: number, p: Vec3): number {
    const faces = this.facesOfEdge(a, b);
    const v = this.addVertex(p);
    for (const f of faces) {
      const t = this.face(f);
      let k = 0;
      for (; k < 3; k++) {
        const x = t[k];
        const y = t[(k + 1) % 3];
        if ((x === a && y === b) || (x === b && y === a)) break;
      }
      const x = t[k];
      const y = t[(k + 1) % 3];
      const z = t[(k + 2) % 3];
      this.tri[3 * f] = x;
      this.tri[3 * f + 1] = v;
      this.tri[3 * f + 2] = z;
      this.removeVF(y, f);
      this.vf[v].push(f);
      this.addFace(v, y, z, this.faceOrigin[f]);
    }
    return v;
  }

  /** Inserisce un vertice interno alla faccia f (split 1→3). */
  splitFace(f: number, p: Vec3): number {
    const [a, b, c] = this.face(f);
    const v = this.addVertex(p);
    const o = this.faceOrigin[f];
    this.tri[3 * f + 2] = v; // (a,b,v)
    this.removeVF(c, f);
    this.vf[v].push(f);
    this.addFace(b, c, v, o);
    this.addFace(c, a, v, o);
    return v;
  }

  facesWithOrigin(origFace: number): number[] {
    return this.originChildren.get(origFace) ?? [origFace];
  }

  /**
   * Inserisce come vertice un punto che giace sulla faccia originale `origFace`
   * (anche se nel frattempo è stata suddivisa). Fa "snap" a vertici/spigoli
   * esistenti se molto vicini, per evitare triangoli degeneri.
   */
  insertSurfacePoint(origFace: number, p: Vec3, snapRel = 0.02): number {
    let best = -1;
    let bestMin = -Infinity;
    let bestBary: Vec3 = [1, 0, 0];
    for (const f of this.facesWithOrigin(origFace)) {
      const [a, b, c] = this.face(f);
      const bary = barycentric(p, this.p(a), this.p(b), this.p(c));
      const m = Math.min(bary[0], bary[1], bary[2]);
      if (m > bestMin) {
        bestMin = m;
        best = f;
        bestBary = bary;
      }
    }
    if (best < 0) throw new Error('Faccia di origine non trovata: ' + origFace);
    // proiezione/clamp sul triangolo
    let [u, v, w] = bestBary.map((x) => Math.max(0, x)) as Vec3;
    const s = u + v + w;
    u /= s; v /= s; w /= s;
    const [ia, ib, ic] = this.face(best);
    const A = this.p(ia), B = this.p(ib), C = this.p(ic);
    const q: Vec3 = [
      u * A[0] + v * B[0] + w * C[0],
      u * A[1] + v * B[1] + w * C[1],
      u * A[2] + v * B[2] + w * C[2],
    ];
    const verts = [ia, ib, ic];
    const P = [A, B, C];
    const maxE = Math.max(dist(A, B), dist(B, C), dist(C, A));
    const tol = snapRel * maxE;
    for (let k = 0; k < 3; k++) if (dist(q, P[k]) < tol) return verts[k];
    const bar = [u, v, w];
    const area2 = Math.hypot(...cross(sub(B, A), sub(C, A)));
    for (let k = 0; k < 3; k++) {
      // spigolo opposto al vertice k
      const e0 = (k + 1) % 3;
      const e1 = (k + 2) % 3;
      const el = dist(P[e0], P[e1]);
      const h = (bar[k] * area2) / el;
      if (h < tol) {
        const d = sub(P[e1], P[e0]);
        const t = Math.min(1, Math.max(0, dot(sub(q, P[e0]), d) / dot(d, d)));
        return this.splitEdge(verts[e0], verts[e1], [
          P[e0][0] + d[0] * t,
          P[e0][1] + d[1] * t,
          P[e0][2] + d[2] * t,
        ]);
      }
    }
    return this.splitFace(best, q);
  }

  toIndexed(): IndexedMesh {
    return {
      positions: this.pos.slice(0, this.nV * 3),
      indices: new Uint32Array(this.tri.subarray(0, this.nF * 3)),
    };
  }
}

/** Coordinate baricentriche di p (proiettato sul piano del triangolo). */
export function barycentric(p: Vec3, a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const v0 = sub(b, a);
  const v1 = sub(c, a);
  const v2 = sub(p, a);
  const d00 = dot(v0, v0);
  const d01 = dot(v0, v1);
  const d11 = dot(v1, v1);
  const d20 = dot(v2, v0);
  const d21 = dot(v2, v1);
  const den = d00 * d11 - d01 * d01;
  if (den <= 0) return [1 / 3, 1 / 3, 1 / 3];
  const v = (d11 * d20 - d01 * d21) / den;
  const w = (d00 * d21 - d01 * d20) / den;
  return [1 - v - w, v, w];
}
