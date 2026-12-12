import earcut from 'earcut';
import { CutError, type Vec3 } from './types';
import { anyPerpendicular, cross, dist, dot, length, normalize, sub, symmetricEigen3 } from './vec';

/**
 * Superficie di separazione ("cap") che chiude il contorno di taglio.
 *
 * Il contorno inciso sulla superficie è una curva 3D chiusa e in generale NON
 * planare. Il cap è una membrana che ha esattamente quel contorno come bordo
 * (stessi vertici, stessi spigoli) e attraversa l'interno del modello.
 *
 * Metodo (docs/GEOMETRY-ENGINE.md §5):
 *  1. Piano di riferimento: normale di Newell (vettore area del contorno), con
 *     fallback alla normale PCA. Il contorno viene proiettato su questo piano.
 *  2. Verifica che la proiezione sia un poligono semplice (condizione necessaria
 *     perché il cap sia un grafico di altezza sul piano → non auto-intersecante).
 *  3. Triangolazione 2D (earcut) + raffinamento: split degli spigoli interni
 *     lunghi + flip di Delaunay vincolato (spigoli di bordo bloccati) + smoothing
 *     2D con controllo di orientamento.
 *  4. Sollevamento armonico: l'altezza sul piano dei vertici interni risolve
 *     l'equazione di Laplace con i valori al bordo dati dal contorno reale.
 *     Risultato: membrana liscia ("minimal-like") che segue il contorno irregolare.
 */
export interface CapResult {
  /** posizioni 3D: le prime `boundaryCount` coincidono con i vertici del contorno */
  positions: Vec3[];
  /** triangoli (indici in positions), tutti con la stessa orientazione */
  triangles: [number, number, number][];
  boundaryCount: number;
  planeNormal: Vec3;
  stats: { interiorVertices: number; triangles: number; flips: number; splits: number; harmonicIterations: number; normalMethod: 'newell' | 'pca' | 'imposta' };
}

export interface CapOptions {
  /** lunghezza obiettivo dei lati interni; default = lunghezza media degli spigoli del contorno */
  targetEdge?: number;
  maxTriangles?: number;
  /** normale del piano di proiezione imposta (altrimenti Newell, poi PCA) */
  normal?: Vec3;
  /**
   * Corde vietate tra vertici del contorno (indici 0..n-1): spigoli che esistono già
   * sulla superficie del modello. Il cap non deve contenerle, altrimenti lo spigolo
   * avrebbe tre facce (non-manifold): vengono sempre suddivise e mai ricreate dai flip.
   */
  forbiddenChord?: (i: number, j: number) => boolean;
  /**
   * Membrana "affondata": spostamento massimo (mm) dei vertici interni lungo `direction`,
   * con profilo √φ, dove φ risolve Δφ = −1 (φ = 0 sul contorno, max 1): una calotta liscia che
   * scende sotto zone incavate racchiuse dal contorno (es. solco attorno a un occhio in
   * rilievo). Il contorno non cambia. Assente/0 = membrana armonica (comportamento validato).
   */
  sag?: { direction: Vec3; depth: number };
  /**
   * Fondo piatto (1.7.0): tutti i vertici interni stanno su un unico piano perpendicolare alla
   * normale di proiezione, `offset` mm oltre il punto del contorno più interno lungo `direction`.
   * Il cap diventa un "tappo": una parete stretta (larga circa un lato) dal contorno fino al piano
   * e una faccia piana su cui appoggiare un perno. Resta un grafico d'altezza sul piano di
   * proiezione → nessuna auto-intersezione. Ha la precedenza su `sag`.
   */
  flat?: { direction: Vec3; offset: number };
}

export function buildCap(loop: Vec3[], opts: CapOptions = {}): CapResult {
  const n = loop.length;
  if (n < 3) throw new CutError('CAP_FAILED', 'Contorno troppo corto per generare una superficie di taglio.');
  const c: Vec3 = [0, 0, 0];
  for (const p of loop) {
    c[0] += p[0] / n;
    c[1] += p[1] / n;
    c[2] += p[2] / n;
  }
  let perim = 0;
  for (let i = 0; i < n; i++) perim += dist(loop[i], loop[(i + 1) % n]);
  const h = opts.targetEdge ?? perim / n;

  const tryNormal = (normal: Vec3) => {
    const e1 = anyPerpendicular(normal);
    const e2 = cross(normal, e1);
    const pts = loop.map((p) => {
      const d = sub(p, c);
      return [dot(d, e1), dot(d, e2)] as [number, number];
    });
    return { e1, e2, pts, simple: isSimplePolygon(pts) };
  };

  // Newell
  const nw: Vec3 = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % n];
    nw[0] += (a[1] - b[1]) * (a[2] + b[2]);
    nw[1] += (a[2] - b[2]) * (a[0] + b[0]);
    nw[2] += (a[0] - b[0]) * (a[1] + b[1]);
  }
  let normal = opts.normal ? normalize(opts.normal) : normalize(nw);
  let method: 'newell' | 'pca' | 'imposta' = opts.normal ? 'imposta' : 'newell';
  let proj = opts.normal || length(nw) > 1e-12 ? tryNormal(normal) : null;
  if (!opts.normal && (!proj || !proj.simple)) {
    const cov = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    for (const p of loop) {
      const d = sub(p, c);
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i][j] += d[i] * d[j];
    }
    normal = normalize(symmetricEigen3(cov).vectors[0]);
    method = 'pca';
    proj = tryNormal(normal);
  }
  if (!proj || !proj.simple) {
    throw new CutError(
      'CAP_PROJECTION_NOT_SIMPLE',
      'Il contorno è troppo contorto: la sua proiezione non è un poligono semplice, quindi la superficie di separazione non può essere generata come membrana senza auto-intersezioni. Semplificare/levigare il percorso.',
      c,
    );
  }
  const { e1, e2 } = proj;
  const xy: [number, number][] = proj.pts.map((p) => [p[0], p[1]]);
  const height: number[] = loop.map((p) => dot(sub(p, c), normal));

  // --- triangolazione 2D
  const flat: number[] = [];
  for (const p of xy) flat.push(p[0], p[1]);
  const idx = earcut(flat);
  if (idx.length === 0) throw new CutError('CAP_FAILED', 'Triangolazione del contorno fallita.');
  let tris: [number, number, number][] = [];
  for (let i = 0; i < idx.length; i += 3) {
    const t: [number, number, number] = [idx[i], idx[i + 1], idx[i + 2]];
    if (orient(xy[t[0]], xy[t[1]], xy[t[2]]) < 0) [t[1], t[2]] = [t[2], t[1]];
    tris.push(t);
  }

  const maxTris = opts.maxTriangles ?? 400000;
  let splits = 0;
  let flips = 0;
  const key = (a: number, b: number) => (a < b ? a * 0x200000 + b : b * 0x200000 + a);

  for (let round = 0; round < 40; round++) {
    // edge → triangoli
    const emap = new Map<number, number[]>();
    tris.forEach((t, ti) => {
      for (let k = 0; k < 3; k++) {
        const kk = key(t[k], t[(k + 1) % 3]);
        const l = emap.get(kk);
        if (l) l.push(ti);
        else emap.set(kk, [ti]);
      }
    });
    const cand: { a: number; b: number; l: number; t1: number; t2: number }[] = [];
    for (const [kk, l] of emap) {
      if (l.length !== 2) continue;
      const a = Math.floor(kk / 0x200000);
      const b = kk % 0x200000;
      const L = Math.hypot(xy[a][0] - xy[b][0], xy[a][1] - xy[b][1]);
      const forbidden = a < n && b < n && opts.forbiddenChord?.(a, b);
      if (L > 1.5 * h || forbidden) cand.push({ a, b, l: forbidden ? Infinity : L, t1: l[0], t2: l[1] });
    }
    if (cand.length === 0 || tris.length > maxTris) break;
    cand.sort((p, q) => q.l - p.l);
    const dirty = new Set<number>();
    const newTris: [number, number, number][] = [];
    for (const e of cand) {
      if (dirty.has(e.t1) || dirty.has(e.t2)) continue;
      dirty.add(e.t1);
      dirty.add(e.t2);
      const m = xy.length;
      xy.push([(xy[e.a][0] + xy[e.b][0]) / 2, (xy[e.a][1] + xy[e.b][1]) / 2]);
      height.push((height[e.a] + height[e.b]) / 2);
      for (const ti of [e.t1, e.t2]) {
        const t = tris[ti];
        let k = 0;
        for (; k < 3; k++) {
          const x = t[k];
          const y = t[(k + 1) % 3];
          if ((x === e.a && y === e.b) || (x === e.b && y === e.a)) break;
        }
        const x = t[k];
        const y = t[(k + 1) % 3];
        const z = t[(k + 2) % 3];
        tris[ti] = [x, m, z];
        newTris.push([m, y, z]);
      }
      splits++;
    }
    tris = tris.concat(newTris);
    flips += delaunayFlips(tris, xy, key, (i, j) => i < n && j < n && !!opts.forbiddenChord?.(i, j));
  }
  flips += delaunayFlips(tris, xy, key, (i, j) => i < n && j < n && !!opts.forbiddenChord?.(i, j));
  smooth2D(tris, xy, n, 8);

  // --- sollevamento armonico (Gauss-Seidel con sovra-rilassamento)
  const nv = xy.length;
  const nbr: Set<number>[] = Array.from({ length: nv }, () => new Set<number>());
  for (const t of tris) {
    for (let k = 0; k < 3; k++) {
      nbr[t[k]].add(t[(k + 1) % 3]);
      nbr[t[k]].add(t[(k + 2) % 3]);
    }
  }
  const nb = nbr.map((s) => [...s]);
  const scaleRef = Math.max(perim, 1e-9);
  let iters = 0;
  if (nv > n) {
    // inizializzazione: media dei valori al bordo pesata per inverso distanza (accelera la convergenza)
    for (let i = n; i < nv; i++) {
      let sw = 0;
      let sh = 0;
      for (let j = 0; j < n; j += Math.max(1, Math.floor(n / 64))) {
        const d = Math.hypot(xy[i][0] - xy[j][0], xy[i][1] - xy[j][1]) + 1e-12;
        const w = 1 / (d * d);
        sw += w;
        sh += w * height[j];
      }
      height[i] = sh / sw;
    }
    const omega = 1.8;
    for (; iters < 20000; iters++) {
      let maxDelta = 0;
      for (let i = n; i < nv; i++) {
        let s = 0;
        for (const j of nb[i]) s += height[j];
        const target = s / nb[i].length;
        const delta = omega * (target - height[i]);
        height[i] += delta;
        if (Math.abs(delta) > maxDelta) maxDelta = Math.abs(delta);
      }
      if (maxDelta < 1e-10 * scaleRef) break;
    }
  }

  // fondo piatto: piano oltre il punto più interno del contorno
  if (opts.flat && nv > n) {
    const sign = dot(normal, opts.flat.direction) >= 0 ? 1 : -1;
    let zb = -Infinity;
    for (let i = 0; i < n; i++) zb = Math.max(zb, sign * height[i]);
    const z0 = sign * (zb + Math.max(0, opts.flat.offset));
    for (let i = n; i < nv; i++) height[i] = z0;
  }

  // membrana affondata: profilo di Poisson normalizzato, sommato all'altezza armonica
  if (!opts.flat && opts.sag && opts.sag.depth > 0 && nv > n) {
    const phi = new Float64Array(nv);
    for (let it = 0; it < 20000; it++) {
      let maxDelta = 0;
      for (let i = n; i < nv; i++) {
        let s = 0;
        for (const j of nb[i]) s += phi[j];
        const delta = 1.8 * (s / nb[i].length + 1 - phi[i]);
        phi[i] += delta;
        if (Math.abs(delta) > maxDelta) maxDelta = Math.abs(delta);
      }
      if (maxDelta < 1e-9) break;
    }
    let pm = 0;
    for (let i = n; i < nv; i++) pm = Math.max(pm, phi[i]);
    const sign = dot(normal, opts.sag.direction) >= 0 ? 1 : -1;
    // √φ: tangente verticale sul contorno → la membrana entra subito nel solido anche se il
    // contorno corre sulla parete di un solco; al centro resta piatta (calotta)
    if (pm > 0) for (let i = n; i < nv; i++) height[i] += sign * opts.sag.depth * Math.sqrt(phi[i] / pm);
  }

  const positions: Vec3[] = [];
  for (let i = 0; i < nv; i++) {
    if (i < n) {
      positions.push(loop[i]);
      continue;
    }
    const [x, y] = xy[i];
    const z = height[i];
    positions.push([
      c[0] + e1[0] * x + e2[0] * y + normal[0] * z,
      c[1] + e1[1] * x + e2[1] * y + normal[1] * z,
      c[2] + e1[2] * x + e2[2] * y + normal[2] * z,
    ]);
  }
  return {
    positions,
    triangles: tris,
    boundaryCount: n,
    planeNormal: normal,
    stats: { interiorVertices: nv - n, triangles: tris.length, flips, splits, harmonicIterations: iters, normalMethod: method },
  };
}

function orient(a: [number, number], b: [number, number], c: [number, number]): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function inCircle(a: [number, number], b: [number, number], c: [number, number], d: [number, number]): number {
  const adx = a[0] - d[0], ady = a[1] - d[1];
  const bdx = b[0] - d[0], bdy = b[1] - d[1];
  const cdx = c[0] - d[0], cdy = c[1] - d[1];
  return (
    (adx * adx + ady * ady) * (bdx * cdy - cdx * bdy) -
    (bdx * bdx + bdy * bdy) * (adx * cdy - cdx * ady) +
    (cdx * cdx + cdy * cdy) * (adx * bdy - bdx * ady)
  );
}

/** Flip di Delaunay vincolato: gli spigoli con un solo triangolo (bordo) non vengono mai toccati. */
function delaunayFlips(tris: [number, number, number][], xy: [number, number][], key: (a: number, b: number) => number, forbidden: (a: number, b: number) => boolean = () => false): number {
  let total = 0;
  for (let pass = 0; pass < 100; pass++) {
    const emap = new Map<number, number[]>();
    tris.forEach((t, ti) => {
      for (let k = 0; k < 3; k++) {
        const kk = key(t[k], t[(k + 1) % 3]);
        const l = emap.get(kk);
        if (l) l.push(ti);
        else emap.set(kk, [ti]);
      }
    });
    const dirty = new Set<number>();
    let flips = 0;
    for (const [, l] of emap) {
      if (l.length !== 2) continue;
      const [i1, i2] = l;
      if (dirty.has(i1) || dirty.has(i2)) continue;
      const t1 = tris[i1];
      const t2 = tris[i2];
      // t1 = (a,b,c) con spigolo a→b ; t2 contiene b→a e il vertice d
      let k = 0;
      let found = false;
      for (; k < 3; k++) {
        const a = t1[k];
        const b = t1[(k + 1) % 3];
        if (t2.includes(a) && t2.includes(b)) {
          found = true;
          break;
        }
      }
      if (!found) continue;
      const a = t1[k];
      const b = t1[(k + 1) % 3];
      const cc = t1[(k + 2) % 3];
      const d = t2.find((v) => v !== a && v !== b)!;
      if (inCircle(xy[a], xy[b], xy[cc], xy[d]) <= 1e-18) continue;
      // nuovi triangoli (a,d,c) e (d,b,c): devono restare CCW (quadrilatero convesso)
      if (orient(xy[a], xy[d], xy[cc]) <= 0 || orient(xy[d], xy[b], xy[cc]) <= 0) continue;
      if (forbidden(cc, d)) continue; // il flip creerebbe una corda vietata
      tris[i1] = [a, d, cc];
      tris[i2] = [d, b, cc];
      dirty.add(i1);
      dirty.add(i2);
      flips++;
    }
    total += flips;
    if (flips === 0) break;
  }
  return total;
}

/** Smoothing laplaciano 2D dei vertici interni; una mossa è accettata solo se nessun triangolo si ribalta. */
function smooth2D(tris: [number, number, number][], xy: [number, number][], boundaryCount: number, iterations: number) {
  const vt: number[][] = Array.from({ length: xy.length }, () => []);
  tris.forEach((t, i) => t.forEach((v) => vt[v].push(i)));
  for (let it = 0; it < iterations; it++) {
    for (let v = boundaryCount; v < xy.length; v++) {
      const ns = new Set<number>();
      for (const ti of vt[v]) for (const w of tris[ti]) if (w !== v) ns.add(w);
      if (ns.size === 0) continue;
      let sx = 0;
      let sy = 0;
      for (const w of ns) {
        sx += xy[w][0];
        sy += xy[w][1];
      }
      const old = xy[v];
      xy[v] = [sx / ns.size, sy / ns.size];
      let ok = true;
      for (const ti of vt[v]) {
        const t = tris[ti];
        if (orient(xy[t[0]], xy[t[1]], xy[t[2]]) <= 0) {
          ok = false;
          break;
        }
      }
      if (!ok) xy[v] = old;
    }
  }
}

/** Test O(n²) con rigetto per bounding box: il contorno proiettato è un poligono semplice? */
export function isSimplePolygon(pts: [number, number][]): boolean {
  const n = pts.length;
  const seg = (i: number) => {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    return { a, b, minx: Math.min(a[0], b[0]), maxx: Math.max(a[0], b[0]), miny: Math.min(a[1], b[1]), maxy: Math.max(a[1], b[1]) };
  };
  const S = Array.from({ length: n }, (_, i) => seg(i));
  const order = S.map((_, i) => i).sort((i, j) => S[i].minx - S[j].minx);
  for (let oi = 0; oi < n; oi++) {
    const i = order[oi];
    const si = S[i];
    for (let oj = oi + 1; oj < n; oj++) {
      const j = order[oj];
      const sj = S[j];
      if (sj.minx > si.maxx) break;
      if (sj.miny > si.maxy || sj.maxy < si.miny) continue;
      if (Math.abs(i - j) === 1 || Math.abs(i - j) === n - 1) continue; // adiacenti
      if (segmentsIntersect(si.a, si.b, sj.a, sj.b)) return false;
    }
  }
  return true;
}

function segmentsIntersect(p1: [number, number], p2: [number, number], p3: [number, number], p4: [number, number]): boolean {
  const d1 = orient(p3, p4, p1);
  const d2 = orient(p3, p4, p2);
  const d3 = orient(p1, p2, p3);
  const d4 = orient(p1, p2, p4);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  const onSeg = (a: [number, number], b: [number, number], p: [number, number]) =>
    Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);
  if (d1 === 0 && onSeg(p3, p4, p1)) return true;
  if (d2 === 0 && onSeg(p3, p4, p2)) return true;
  if (d3 === 0 && onSeg(p1, p2, p3)) return true;
  if (d4 === 0 && onSeg(p1, p2, p4)) return true;
  return false;
}
