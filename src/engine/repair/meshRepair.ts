import { buildCap } from '../capSurface';
import type { ManifoldWasm } from '../manifoldAdapter';
import { createInsideTester } from '../containment';
import { extractTriangles, shellIdPerTriangle } from '../meshStats';
import type { IndexedMesh, Vec3 } from '../types';
import { cross, dot, normalize, sub } from '../vec';
import { boundaryLoops, buildEdgeTable, buildTwins, halfTo } from './halfEdges';

/**
 * Riparazioni delle mesh. Ogni funzione è pura: riceve una mesh e ne restituisce
 * una nuova con un resoconto numerico. Il chiamante verifica SEMPRE il risultato
 * con una nuova analisi (vedi model/repairOps.ts): una riparazione non viene mai
 * dichiarata riuscita sulla base del solo resoconto.
 */

const diagOf = (m: IndexedMesh) => {
  const P = m.positions;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) {
    if (P[i + k] < mn[k]) mn[k] = P[i + k];
    if (P[i + k] > mx[k]) mx[k] = P[i + k];
  }
  return Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1;
};
const vtx = (P: ArrayLike<number>, v: number): Vec3 => [P[3 * v], P[3 * v + 1], P[3 * v + 2]];

/** Compatta: rimuove vertici non usati e triangoli con vertici ripetuti. */
export function compact(positions: ArrayLike<number>, tris: ArrayLike<number>): IndexedMesh {
  const nV = positions.length / 3;
  const remap = new Int32Array(nV).fill(-1);
  const pos: number[] = [];
  const idx: number[] = [];
  for (let f = 0; f < tris.length; f += 3) {
    const a = tris[f], b = tris[f + 1], c = tris[f + 2];
    if (a === b || b === c || a === c) continue;
    for (const v of [a, b, c]) {
      if (remap[v] < 0) {
        remap[v] = pos.length / 3;
        pos.push(positions[3 * v], positions[3 * v + 1], positions[3 * v + 2]);
      }
      idx.push(remap[v]);
    }
  }
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}

// ------------------------------------------------------------------ duplicati

/** Rimuove facce duplicate: copie con lo stesso orientamento (ne resta una) e coppie opposte (pareti a spessore zero). */
export function removeDuplicateFaces(mesh: IndexedMesh) {
  const I = mesh.indices;
  const groups = new Map<string, { pos: number[]; neg: number[] }>();
  for (let f = 0; f < I.length / 3; f++) {
    const a = I[3 * f], b = I[3 * f + 1], c = I[3 * f + 2];
    const s = [a, b, c].sort((x, y) => x - y);
    const key = s.join(',');
    // parità della permutazione ciclica rispetto all'ordine crescente
    const rot = a === s[0] ? [a, b, c] : b === s[0] ? [b, c, a] : [c, a, b];
    const positive = rot[1] === s[1];
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { pos: [], neg: [] }));
    (positive ? g.pos : g.neg).push(f);
  }
  const drop = new Uint8Array(I.length / 3);
  let same = 0, opposite = 0;
  for (const g of groups.values()) {
    if (g.pos.length + g.neg.length < 2) continue;
    const pairs = Math.min(g.pos.length, g.neg.length);
    for (let i = 0; i < pairs; i++) {
      drop[g.pos[i]] = drop[g.neg[i]] = 1;
      opposite += 2;
    }
    const rest = g.pos.length > g.neg.length ? g.pos.slice(pairs) : g.neg.slice(pairs);
    for (let i = 1; i < rest.length; i++) {
      drop[rest[i]] = 1;
      same++;
    }
  }
  if (!same && !opposite) return { mesh, sameRemoved: 0, oppositeRemoved: 0 };
  const tris: number[] = [];
  for (let f = 0; f < I.length / 3; f++) if (!drop[f]) tris.push(I[3 * f], I[3 * f + 1], I[3 * f + 2]);
  return { mesh: compact(mesh.positions, tris), sameRemoved: same, oppositeRemoved: opposite };
}

/** Unisce vertici più vicini di `tol` (griglia spaziale). Rimuove i triangoli collassati. */
export function mergeCloseVertices(mesh: IndexedMesh, tol: number) {
  const P = mesh.positions;
  const nV = P.length / 3;
  const cell = Math.max(tol, 1e-12);
  const grid = new Map<string, number[]>();
  const rep = new Int32Array(nV);
  let merged = 0;
  for (let v = 0; v < nV; v++) {
    const x = P[3 * v], y = P[3 * v + 1], z = P[3 * v + 2];
    const gx = Math.floor(x / cell), gy = Math.floor(y / cell), gz = Math.floor(z / cell);
    let found = -1;
    search: for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const l = grid.get(`${gx + dx},${gy + dy},${gz + dz}`);
      if (!l) continue;
      for (const r of l) {
        if (Math.hypot(P[3 * r] - x, P[3 * r + 1] - y, P[3 * r + 2] - z) <= tol) {
          found = r;
          break search;
        }
      }
    }
    if (found >= 0) {
      rep[v] = found;
      merged++;
    } else {
      rep[v] = v;
      const k = `${gx},${gy},${gz}`;
      const l = grid.get(k);
      if (l) l.push(v);
      else grid.set(k, [v]);
    }
  }
  if (!merged) return { mesh, merged: 0, collapsedFaces: 0 };
  const I = mesh.indices;
  const tris = new Uint32Array(I.length);
  let collapsed = 0;
  for (let i = 0; i < I.length; i++) tris[i] = rep[I[i]];
  for (let f = 0; f < I.length; f += 3) if (tris[f] === tris[f + 1] || tris[f + 1] === tris[f + 2] || tris[f] === tris[f + 2]) collapsed++;
  return { mesh: compact(P, tris), merged, collapsedFaces: collapsed };
}

// ------------------------------------------------------------------ orientamento

/**
 * Orienta i triangoli in modo coerente (visita in ampiezza attraverso gli spigoli
 * con esattamente due facce), poi capovolge i gusci con volume negativo
 * (normali verso l'interno).
 */
export function orientFaces(mesh: IndexedMesh) {
  const I = new Uint32Array(mesh.indices);
  const nF = I.length / 3;
  const et = buildEdgeTable(mesh);
  const flip = new Int8Array(nF).fill(-1); // -1 = non visitato, 0/1 = capovolgi
  let conflicts = 0;
  const queue: number[] = [];
  // adiacenza: per ogni semi-spigolo, l'altro semi-spigolo dello spigolo se lo spigolo ha 2 facce
  const other = new Int32Array(I.length).fill(-1);
  for (let e = 0; e < et.edgeCount; e++) {
    const s = et.edgeStart[e];
    if (et.edgeStart[e + 1] - s !== 2) continue;
    const h1 = et.edgeHalf[s], h2 = et.edgeHalf[s + 1];
    if (Math.floor(h1 / 3) === Math.floor(h2 / 3)) continue;
    other[h1] = h2;
    other[h2] = h1;
  }
  for (let f0 = 0; f0 < nF; f0++) {
    if (flip[f0] >= 0) continue;
    flip[f0] = 0;
    queue.push(f0);
    while (queue.length) {
      const f = queue.pop()!;
      for (let k = 0; k < 3; k++) {
        const h = 3 * f + k;
        const o = other[h];
        if (o < 0) continue;
        const g = Math.floor(o / 3);
        // stessi versi (a→b in entrambe) ⇒ devono avere flip diversi
        const sameDir = I[h] === I[o];
        const want = (sameDir ? 1 - flip[f] : flip[f]) as 0 | 1;
        if (flip[g] < 0) {
          flip[g] = want;
          queue.push(g);
        } else if (flip[g] !== want) conflicts++;
      }
    }
  }
  let flipped = 0;
  for (let f = 0; f < nF; f++) {
    if (flip[f] === 1) {
      [I[3 * f + 1], I[3 * f + 2]] = [I[3 * f + 2], I[3 * f + 1]];
      flipped++;
    }
  }
  // gusci con volume negativo → capovolti
  const out: IndexedMesh = { positions: mesh.positions, indices: I };
  const { ids, count } = shellIdPerTriangle(out);
  const vol = new Float64Array(count);
  const P = mesh.positions;
  for (let f = 0; f < nF; f++) {
    const a = vtx(P, I[3 * f]), b = vtx(P, I[3 * f + 1]), c = vtx(P, I[3 * f + 2]);
    vol[ids[f]] += dot(a, cross(b, c)) / 6;
  }
  // i gusci con volume negativo contenuti in un altro guscio sono cavità: restano così
  const { inverted } = classifyNegativeShells(out, ids, count, vol);
  const shellsInverted = inverted.size;
  if (shellsInverted) {
    for (let f = 0; f < nF; f++) {
      if (inverted.has(ids[f])) {
        [I[3 * f + 1], I[3 * f + 2]] = [I[3 * f + 2], I[3 * f + 1]];
        flipped++;
      }
    }
  }
  return { mesh: out, flipped, conflicts: Math.round(conflicts / 2), shellsInverted };
}

// ------------------------------------------------------------------ non-manifold

/**
 * Separa spigoli e vertici non-manifold ("unglue").
 * Attorno a ogni spigolo le facce vengono accoppiate a due a due racchiudendo il
 * materiale (ordinamento angolare + lato interno dato dalla normale). Due facce
 * restano "incollate" solo se accoppiate. I vertici vengono poi ricostruiti come
 * componenti connesse degli angoli (faccia, vertice) collegati da spigoli
 * incollati: ogni vertice risultante ha un solo ventaglio di facce.
 * La geometria non cambia: cambiano solo le connessioni (vertici coincidenti).
 */
export function unglueNonManifold(mesh: IndexedMesh) {
  const I = mesh.indices;
  const P = mesh.positions;
  const nF = I.length / 3;
  const et = buildEdgeTable(mesh);
  const pair = new Int32Array(I.length).fill(-1);
  let nmEdges = 0;
  for (let e = 0; e < et.edgeCount; e++) {
    const s = et.edgeStart[e], n = et.edgeStart[e + 1] - s;
    const hs = Array.from(et.edgeHalf.subarray(s, s + n));
    if (n === 2) {
      const [h1, h2] = hs;
      if (I[h1] === halfTo(I, h2) && I[h2] === halfTo(I, h1)) {
        pair[h1] = h2;
        pair[h2] = h1;
      }
      continue;
    }
    if (n < 2) continue;
    nmEdges++;
    const a = et.edgeA[e], b = et.edgeB[e];
    const A = vtx(P, a), B = vtx(P, b);
    const ax = normalize(sub(B, A));
    const u = Math.abs(ax[0]) < 0.9 ? normalize(cross(ax, [1, 0, 0])) : normalize(cross(ax, [0, 1, 0]));
    const v = cross(ax, u);
    const items = hs.map((h) => {
      const f = Math.floor(h / 3);
      const c = I[3 * f] !== I[h] && I[3 * f] !== halfTo(I, h) ? I[3 * f] : I[3 * f + 1] !== I[h] && I[3 * f + 1] !== halfTo(I, h) ? I[3 * f + 1] : I[3 * f + 2];
      const w = sub(vtx(P, c), A);
      const theta = Math.atan2(dot(w, v), dot(w, u));
      // normale uscente della faccia; il materiale è dalla parte opposta
      const n3 = cross(sub(vtx(P, I[3 * f + 1]), vtx(P, I[3 * f])), sub(vtx(P, I[3 * f + 2]), vtx(P, I[3 * f])));
      const wdir = normalize(sub(w, [ax[0] * dot(w, ax), ax[1] * dot(w, ax), ax[2] * dot(w, ax)] as Vec3));
      const tangent = cross(ax, wdir); // direzione di θ crescente sul piano della faccia
      const materialPlus = -dot(n3, tangent) > 0;
      return { h, theta, materialPlus, fwd: I[h] === a };
    });
    items.sort((x, y) => x.theta - y.theta);
    const m = items.length;
    const used = new Uint8Array(m);
    for (let i = 0; i < m; i++) {
      if (used[i] || !items[i].materialPlus) continue;
      const j = (i + 1) % m;
      if (!used[j] && !items[j].materialPlus && items[j].fwd !== items[i].fwd) {
        used[i] = used[j] = 1;
        pair[items[i].h] = items[j].h;
        pair[items[j].h] = items[i].h;
      }
    }
  }
  // angoli: corner c = 3·f + k (vertice I[c]); union-find tra angoli incollati
  const parent = new Int32Array(I.length);
  for (let i = 0; i < I.length; i++) parent[i] = i;
  const find = (x: number) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (x: number, y: number) => {
    const rx = find(x), ry = find(y);
    if (rx !== ry) parent[rx] = ry;
  };
  const cornerOf = (f: number, vtxId: number) => (I[3 * f] === vtxId ? 3 * f : I[3 * f + 1] === vtxId ? 3 * f + 1 : 3 * f + 2);
  for (let h = 0; h < I.length; h++) {
    const o = pair[h];
    if (o < 0 || o < h) continue;
    const f = Math.floor(h / 3), g = Math.floor(o / 3);
    const a = I[h], b = halfTo(I, h);
    union(cornerOf(f, a), cornerOf(g, a));
    union(cornerOf(f, b), cornerOf(g, b));
  }
  const newId = new Map<number, number>();
  const pos: number[] = [];
  const tris = new Uint32Array(I.length);
  const copies = new Map<number, number>(); // vertice originale → numero di copie
  for (let c = 0; c < I.length; c++) {
    const r = find(c);
    let id = newId.get(r);
    if (id === undefined) {
      id = pos.length / 3;
      newId.set(r, id);
      const ov = I[c];
      pos.push(P[3 * ov], P[3 * ov + 1], P[3 * ov + 2]);
      copies.set(ov, (copies.get(ov) ?? 0) + 1);
    }
    tris[c] = id;
  }
  let splitVertices = 0;
  for (const n of copies.values()) if (n > 1) splitVertices++;
  void nF;
  return { mesh: { positions: new Float32Array(pos), indices: tris } as IndexedMesh, nonManifoldEdges: nmEdges, splitVertices };
}

// ------------------------------------------------------------------ degeneri

/**
 * Rimuove i triangoli degeneri (area ~0):
 *  - "aghi" (un lato cortissimo): collasso del lato più corto;
 *  - "cappucci" (un vertice sul lato opposto): flip del lato più lungo con il triangolo adiacente.
 */
export function removeDegenerateFaces(mesh: IndexedMesh, relTol = 1e-6) {
  const diag = diagOf(mesh);
  const hTol = relTol * diag;
  let cur = mesh;
  let collapsed = 0, flips = 0;
  for (let pass = 0; pass < 6; pass++) {
    const P = cur.positions;
    const I = new Uint32Array(cur.indices);
    const nF = I.length / 3;
    const parent = new Int32Array(P.length / 3);
    for (let i = 0; i < parent.length; i++) parent[i] = i;
    const find = (x: number) => {
      while (parent[x] !== x) x = parent[x] = parent[parent[x]];
      return x;
    };
    const caps: number[] = [];
    let changed = 0;
    for (let f = 0; f < nF; f++) {
      const vs = [I[3 * f], I[3 * f + 1], I[3 * f + 2]];
      const p = vs.map((v) => vtx(P, v));
      const L = [0, 1, 2].map((k) => Math.hypot(...sub(p[(k + 1) % 3], p[k])));
      const area2 = Math.hypot(...cross(sub(p[1], p[0]), sub(p[2], p[0])));
      const maxL = Math.max(...L);
      if (maxL === 0 || area2 / maxL > hTol) continue;
      const k = L.indexOf(Math.min(...L));
      if (L[k] <= hTol * 10) {
        const ra = find(vs[k]), rb = find(vs[(k + 1) % 3]);
        if (ra !== rb) {
          parent[rb] = ra;
          collapsed++;
          changed++;
        }
      } else caps.push(f);
    }
    if (changed) {
      for (let i = 0; i < I.length; i++) I[i] = find(I[i]);
      cur = compact(P, I);
      continue;
    }
    if (!caps.length) break;
    // flip del lato più lungo dei cappucci
    const twin = buildTwins({ positions: P, indices: I }, buildEdgeTable({ positions: P, indices: I }));
    const done = new Uint8Array(nF);
    for (const f of caps) {
      if (done[f]) continue;
      const p = [0, 1, 2].map((k) => vtx(P, I[3 * f + k]));
      const L = [0, 1, 2].map((k) => Math.hypot(...sub(p[(k + 1) % 3], p[k])));
      const k = L.indexOf(Math.max(...L));
      const h = 3 * f + k;
      const o = twin[h];
      if (o < 0) continue;
      const g = Math.floor(o / 3);
      if (done[g]) continue;
      const a = I[h], b = I[3 * f + ((k + 1) % 3)], c = I[3 * f + ((k + 2) % 3)];
      const ko = o % 3;
      const d = I[3 * g + ((ko + 2) % 3)];
      // (a,b,c) + (b,a,d) → (a,d,c) + (d,b,c)
      I[3 * f] = a; I[3 * f + 1] = d; I[3 * f + 2] = c;
      I[3 * g] = d; I[3 * g + 1] = b; I[3 * g + 2] = c;
      done[f] = done[g] = 1;
      flips++;
      changed++;
    }
    cur = { positions: P, indices: I };
    if (!changed) break;
  }
  // conteggio residuo
  const P = cur.positions, I = cur.indices;
  let remaining = 0;
  for (let f = 0; f < I.length / 3; f++) {
    const p = [0, 1, 2].map((k) => vtx(P, I[3 * f + k]));
    const maxL = Math.max(...[0, 1, 2].map((k) => Math.hypot(...sub(p[(k + 1) % 3], p[k]))));
    if (maxL === 0 || Math.hypot(...cross(sub(p[1], p[0]), sub(p[2], p[0]))) / maxL <= hTol) remaining++;
  }
  return { mesh: cur, collapsed, flips, remaining };
}

// ------------------------------------------------------------------ buchi

/**
 * Chiude i buchi (anelli di bordo). Ogni anello viene chiuso con la membrana
 * armonica del motore (stessa tecnica della superficie di taglio); se il contorno
 * non è proiettabile si usa un ventaglio attorno al baricentro.
 * Richiede orientamento coerente (eseguire prima orientFaces).
 */
export function fillHoles(mesh: IndexedMesh, opts: { maxEdges?: number } = {}) {
  const I = mesh.indices;
  const P = mesh.positions;
  const twin = buildTwins(mesh, buildEdgeTable(mesh));
  const loops = boundaryLoops(mesh, twin);
  const pos: number[] = Array.from(P);
  const tris: number[] = Array.from(I);
  let filled = 0, skipped = 0, added = 0, fanFallback = 0;
  for (const loop of loops) {
    if (opts.maxEdges && loop.length > opts.maxEdges) {
      skipped++;
      continue;
    }
    // la chiusura deve contenere i semi-spigoli opposti a quelli di bordo (v[i+1] → v[i])
    const n = loop.length;
    if (n === 3) {
      tris.push(loop[2], loop[1], loop[0]);
      filled++;
      added++;
      continue;
    }
    const loopPos = loop.map((v) => vtx(P, v));
    let perim = 0;
    for (let i = 0; i < n; i++) perim += Math.hypot(...sub(loopPos[(i + 1) % n], loopPos[i]));
    try {
      const cap = buildCap(loopPos, { targetEdge: perim / n, maxTriangles: 200000 });
      let has01 = false;
      for (const t of cap.triangles) for (let k = 0; k < 3; k++) if (t[k] === 0 && t[(k + 1) % 3] === 1) has01 = true;
      const base = pos.length / 3;
      for (let i = n; i < cap.positions.length; i++) pos.push(...cap.positions[i]);
      const map = (i: number) => (i < n ? loop[i] : base + i - n);
      for (const t of cap.triangles) {
        // il bordo della mesh ha loop[0]→loop[1]: la chiusura deve avere loop[1]→loop[0]
        if (has01) tris.push(map(t[0]), map(t[2]), map(t[1]));
        else tris.push(map(t[0]), map(t[1]), map(t[2]));
        added++;
      }
    } catch {
      const c: Vec3 = [0, 0, 0];
      for (const p of loopPos) for (let k = 0; k < 3; k++) c[k] += p[k] / n;
      const ci = pos.length / 3;
      pos.push(...c);
      for (let i = 0; i < n; i++) {
        tris.push(loop[(i + 1) % n], loop[i], ci);
        added++;
      }
      fanFallback++;
    }
    filled++;
  }
  return { mesh: { positions: new Float32Array(pos), indices: new Uint32Array(tris) } as IndexedMesh, holes: loops.length, filled, skipped, addedTriangles: added, fanFallback };
}

// ------------------------------------------------------------------ gusci

export function splitShells(mesh: IndexedMesh): IndexedMesh[] {
  const { ids, count } = shellIdPerTriangle(mesh);
  if (count <= 1) return [mesh];
  const out: IndexedMesh[] = [];
  for (let s = 0; s < count; s++) out.push(extractTriangles(mesh, (f) => ids[f] === s));
  return out;
}

/** Rimuove i gusci il cui volume (assoluto) è inferiore a `minFraction` del guscio maggiore. */
export function removeSmallShells(mesh: IndexedMesh, minFraction: number) {
  const { ids, count } = shellIdPerTriangle(mesh);
  const P = mesh.positions, I = mesh.indices;
  const vol = new Float64Array(count);
  for (let f = 0; f < I.length / 3; f++) vol[ids[f]] += dot(vtx(P, I[3 * f]), cross(vtx(P, I[3 * f + 1]), vtx(P, I[3 * f + 2]))) / 6;
  const maxV = Math.max(...Array.from(vol, Math.abs));
  const keep = new Uint8Array(count);
  let removed = 0;
  for (let s = 0; s < count; s++) {
    keep[s] = Math.abs(vol[s]) >= minFraction * maxV ? 1 : 0;
    if (!keep[s]) removed++;
  }
  return { mesh: removed ? extractTriangles(mesh, (f) => keep[ids[f]] === 1) : mesh, removed, kept: count - removed };
}

// ------------------------------------------------------------------ booleane

function toManifold(wasm: ManifoldWasm, m: IndexedMesh) {
  const mesh = new wasm.Mesh({ numProp: 3, vertProperties: new Float32Array(m.positions), triVerts: new Uint32Array(m.indices) });
  mesh.merge();
  return new wasm.Manifold(mesh);
}

/**
 * Mesh di Manifold → IndexedMesh. Manifold può restituire vertici sdoppiati lungo
 * le cuciture e indica in mergeFromVert/mergeToVert come riunirli: le fusioni
 * vengono applicate, così il risultato ha vertici condivisi (2-manifold).
 */
export function fromManifold(man: { getMesh(): { vertProperties: Float32Array; triVerts: Uint32Array; numProp: number; mergeFromVert?: Uint32Array; mergeToVert?: Uint32Array } }): IndexedMesh {
  const mm = man.getMesh();
  const np = mm.numProp;
  const nv = mm.vertProperties.length / np;
  const pos = new Float32Array(nv * 3);
  for (let i = 0; i < nv; i++) for (let k = 0; k < 3; k++) pos[3 * i + k] = mm.vertProperties[np * i + k];
  const tri = new Uint32Array(mm.triVerts);
  const from = mm.mergeFromVert, to = mm.mergeToVert;
  if (from && to && from.length) {
    const map = new Uint32Array(nv);
    for (let i = 0; i < nv; i++) map[i] = i;
    for (let i = 0; i < from.length; i++) map[from[i]] = to[i];
    for (let i = 0; i < tri.length; i++) tri[i] = map[tri[i]];
    return compact(pos, tri);
  }
  return { positions: pos, indices: tri };
}

/**
 * Per ogni guscio con volume negativo stabilisce se è una CAVITÀ (contenuto in un
 * altro guscio: vuoto interno legittimo) o un guscio con normali invertite.
 */
export function classifyNegativeShells(mesh: IndexedMesh, ids: Int32Array, count: number, vol: Float64Array): { inverted: Set<number>; cavities: Set<number> } {
  const inverted = new Set<number>();
  const cavities = new Set<number>();
  const neg = [];
  for (let s = 0; s < count; s++) if (vol[s] < 0) neg.push(s);
  if (!neg.length) return { inverted, cavities };
  if (count === 1) {
    inverted.add(neg[0]);
    return { inverted, cavities };
  }
  const I = mesh.indices, P = mesh.positions;
  for (const s of neg) {
    // il resto della mesh (senza questo guscio) contiene un punto del guscio?
    const rest = extractTriangles(mesh, (f) => ids[f] !== s);
    let f0 = 0;
    while (ids[f0] !== s) f0++;
    const c: Vec3 = [0, 0, 0];
    for (let k = 0; k < 3; k++) for (let j = 0; j < 3; j++) c[j] += P[3 * I[3 * f0 + k] + j] / 3;
    const tester = createInsideTester(rest);
    const inside = tester.votes(c) >= 2;
    tester.dispose();
    (inside ? cavities : inverted).add(s);
  }
  return { inverted, cavities };
}

/**
 * Unisce i gusci (anche compenetrati) con un'unione booleana Manifold:
 * elimina le intersezioni tra gusci e le pareti interne. Ogni guscio deve essere
 * un solido chiuso e manifold (eseguire prima le altre riparazioni).
 */
export function unionShells(mesh: IndexedMesh, wasm: ManifoldWasm) {
  const shells = splitShells(mesh);
  const mans: { delete(): void }[] = [];
  try {
    const failed: number[] = [];
    shells.forEach((s, i) => {
      try {
        mans.push(toManifold(wasm, s));
      } catch {
        failed.push(i + 1);
      }
    });
    if (failed.length) throw new Error(`${failed.length} gusci non sono solidi chiusi validi (es. guscio ${failed[0]}): riparare prima buchi e geometrie non-manifold.`);
    const u = wasm.Manifold.union(mans);
    try {
      const status = u.status();
      if (status !== 'NoError') throw new Error('Unione booleana non riuscita: ' + status);
      const raw = fromManifold(u);
      const shellsOut = u.decompose().map((x: { delete(): void }) => (x.delete(), 1)).length;
      // L'output di Manifold (coordinate float32) contiene vertici quasi coincidenti e
      // schegge lungo le curve d'intersezione: l'arrotondamento può creare micro-
      // intersezioni. Pulizia mirata, mantenuta solo se il solido resta valido.
      const cleaned = removeDuplicateFaces(removeDegenerateFaces(mergeCloseVertices(raw, diagOf(raw) * 1e-6).mesh).mesh).mesh;
      let mesh = raw;
      try {
        const check = toManifold(wasm, cleaned);
        if (check.status() === 'NoError') mesh = cleaned;
        check.delete();
      } catch {
        /* pulizia non valida: si mantiene il risultato grezzo */
      }
      return { mesh, shellsIn: shells.length, shellsOut };
    } finally {
      u.delete();
    }
  } finally {
    for (const m of mans) m.delete();
  }
}

/**
 * Ricostruzione volumetrica (ultima risorsa): il solido viene ricampionato come
 * insieme di livello di una funzione distanza con segno (Manifold.levelSet).
 * Produce sempre un solido chiuso e manifold, ma RICAMPIONA la superficie:
 * dettagli più piccoli della risoluzione vengono persi.
 */
export function voxelRemesh(mesh: IndexedMesh, wasm: ManifoldWasm, edgeLength: number, closest: (p: Vec3) => number) {
  const P = mesh.positions;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) {
    mn[k] = Math.min(mn[k], P[i + k]);
    mx[k] = Math.max(mx[k], P[i + k]);
  }
  const pad = edgeLength * 2;
  const tester = createInsideTester(mesh);
  // segno: parità degli attraversamenti su 3 direzioni, a maggioranza (robusto anche con piccoli buchi)
  const sdf = (p: number[]) => {
    const d = closest(p as Vec3);
    return tester.votes(p as Vec3) >= 2 ? d : -d;
  };
  try {
    const m = wasm.Manifold.levelSet(sdf, { min: mn.map((x) => x - pad), max: mx.map((x) => x + pad) }, edgeLength, 0, edgeLength / 10);
    try {
      return fromManifold(m);
    } finally {
      m.delete();
    }
  } finally {
    tester.dispose();
  }
}
