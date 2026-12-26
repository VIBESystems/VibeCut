import { buildCap, type CapResult } from './capSurface';
import { createInsideTester, type ContainmentReport } from './containment';
import { DynamicMesh } from './dynamicMesh';
import { embedClosedPath } from './embedPath';
import { manifoldCheck, type ManifoldCheck, type ManifoldWasm } from './manifoldAdapter';
import { analyzeTopology, type TopologyReport } from './meshValidation';
import { findSelfIntersections, type SelfIntersectionReport } from './selfIntersection';
import { CutError, type IndexedMesh, type SurfacePoint, type Vec3 } from './types';
import { dist, symmetricEigen3 } from './vec';
import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import { ExtendedTriangle, MeshBVH } from 'three-mesh-bvh';

/**
 * Orchestratore del taglio lungo un percorso chiuso disegnato sulla superficie.
 *
 * Pipeline (docs/GEOMETRY-ENGINE.md):
 *  1. embed    – il percorso diventa un ciclo di spigoli reali della mesh
 *  2. split    – la superficie viene divisa in due regioni dal ciclo (flood fill)
 *  3. cap      – superficie di separazione (membrana armonica) col ciclo come bordo
 *  4. assemble – parte A = regione A + cap ; parte B = regione B + cap invertito
 *  5. verify   – topologia, Manifold-3D, auto-intersezioni, conservazione del volume
 *
 * Le due parti condividono ESATTAMENTE gli stessi vertici del cap: le facce di
 * taglio combaciano perfettamente (nessun gap, nessuna sovrapposizione).
 */
export interface PartResult {
  name: string;
  mesh: IndexedMesh;
  /** 1 se il triangolo appartiene alla superficie di taglio */
  capMask: Uint8Array;
  /** gusci del modello originale non toccati dal percorso, assegnati a questa parte */
  extraShells: number;
  topology: TopologyReport;
  manifold?: ManifoldCheck;
  selfIntersections?: SelfIntersectionReport;
}

export interface CutReport {
  ok: boolean;
  input: TopologyReport;
  inputManifold?: ManifoldCheck;
  path: {
    inputPoints: number;
    loopVertices: number;
    loopLength: number;
    fallbackSegments: number;
    newVerticesOnEdges: number;
    controlVerticesInserted: number;
  };
  cap: CapResult['stats'] & { maxDeviationFromPlane: number };
  /** centroidi dei triangoli interni del cap testati contro il solido originale */
  capContainment?: ContainmentReport;
  /** fondo piatto richiesto (`CutOptions.flatCap`) e ottenuto */
  flatCap?: { requested: boolean; applied: boolean; offset?: number };
  extraShells: number;
  volumeConservation: { original: number; sum: number; relativeError: number } | null;
  timingsMs: Record<string, number>;
  warnings: string[];
  verdict: string[];
}

export interface CutResult {
  parts: PartResult[];
  loop: Float32Array;
  report: CutReport;
}

export interface CutOptions {
  manifold?: ManifoldWasm;
  checkSelfIntersections?: boolean;
  /** verifica che la superficie di taglio sia interna al modello originale (default: true) */
  checkCapContainment?: boolean;
  /**
   * Fondo piatto (1.7.0, docs/GEOMETRY-ENGINE.md): la superficie di taglio è un tappo con una
   * faccia piana (per appoggiare un perno) invece della membrana che segue il contorno. Se nessun
   * piano resta dentro il solido si torna ai candidati normali, con un avviso.
   */
  flatCap?: boolean;
  onProgress?: (stage: string) => void;
}

export function cutMeshAlongPath(input: IndexedMesh, path: SurfacePoint[], opts: CutOptions = {}): CutResult {
  const timings: Record<string, number> = {};
  const warnings: string[] = [];
  let t = performance.now();
  const lap = (k: string) => {
    const n = performance.now();
    timings[k] = Math.round(n - t);
    t = n;
  };
  const progress = opts.onProgress ?? (() => {});

  progress('Analisi del modello originale');
  const inputTopo = analyzeTopology(input);
  const inputManifold = opts.manifold ? manifoldCheck(opts.manifold, input) : undefined;
  if (!inputTopo.closed) warnings.push(`Il modello originale non è chiuso (${inputTopo.openEdges} bordi aperti): le parti non potranno essere chiuse.`);
  if (inputTopo.nonManifoldEdges > 0) warnings.push(`Il modello originale ha ${inputTopo.nonManifoldEdges} spigoli non-manifold.`);
  lap('analisiInput');

  // 1. incisione del percorso
  progress('Incisione del percorso nella mesh');
  const dm = new DynamicMesh(input);
  const embed = embedClosedPath(dm, path);
  const loop = embed.loop;
  if (embed.fallbackSegments > 0) warnings.push(`${embed.fallbackSegments} tratti collegati con il fallback sugli spigoli (Dijkstra) invece della sezione piana.`);
  lap('incisione');

  // 2. divisione della superficie in regioni
  progress('Separazione topologica della superficie');
  const nF = dm.nF;
  const loopKeys = new Set<number>();
  const key = (a: number, b: number) => (a < b ? a * dm.nV + b : b * dm.nV + a);
  for (let i = 0; i < loop.length; i++) loopKeys.add(key(loop[i], loop[(i + 1) % loop.length]));
  const region = new Int32Array(nF).fill(-1);
  let regions = 0;
  const stack: number[] = [];
  for (let f0 = 0; f0 < nF; f0++) {
    if (region[f0] >= 0) continue;
    region[f0] = regions;
    stack.push(f0);
    while (stack.length) {
      const f = stack.pop()!;
      for (let k = 0; k < 3; k++) {
        const a = dm.tri[3 * f + k];
        const b = dm.tri[3 * f + ((k + 1) % 3)];
        if (loopKeys.has(key(a, b))) continue;
        for (const g of dm.vf[a]) {
          if (g !== f && region[g] < 0 && dm.faceHas(g, b)) {
            region[g] = regions;
            stack.push(g);
          }
        }
      }
    }
    regions++;
  }
  let rA = -1;
  let rB = -1;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % loop.length];
    const faces = dm.facesOfEdge(a, b);
    if (faces.length !== 2) {
      throw new CutError('INPUT_INVALID', `Il percorso attraversa uno spigolo con ${faces.length} facce (mesh non-manifold o con bordi aperti in quel punto).`, dm.p(a));
    }
    let fa = -1;
    let fb = -1;
    for (const f of faces) {
      const tr = dm.face(f);
      const k = tr.indexOf(a);
      if (tr[(k + 1) % 3] === b) fa = f;
      else fb = f;
    }
    if (fa < 0 || fb < 0) {
      throw new CutError('INPUT_INVALID', 'Orientamento delle facce incoerente lungo il percorso (normali invertite).', dm.p(a));
    }
    if (region[fa] === region[fb]) {
      throw new CutError(
        'LOOP_NOT_SEPARATING',
        'Il percorso chiuso non separa il modello in due parti (es. gira attorno a un foro/maniglia, oppure non circonda completamente la zona).',
        dm.p(a),
      );
    }
    if (rA < 0) {
      rA = region[fa];
      rB = region[fb];
    } else if (region[fa] !== rA || region[fb] !== rB) {
      throw new CutError('LOOP_INCONSISTENT_SIDES', 'Il percorso separa regioni diverse in punti diversi (attraversa più gusci).', dm.p(a));
    }
  }
  const extraShells = regions - 2;
  if (extraShells > 0) warnings.push(`${extraShells} gusci non toccati dal percorso: assegnati alla parte più grande.`);
  lap('separazione');

  // 3. superficie di separazione
  progress('Generazione della superficie di taglio');
  const loopPos: Vec3[] = loop.map((v) => dm.p(v));
  let loopLength = 0;
  for (let i = 0; i < loopPos.length; i++) loopLength += dist(loopPos[i], loopPos[(i + 1) % loopPos.length]);
  // densità del cap = densità media della mesh originale (non quella del contorno,
  // che contiene molti vertici ravvicinati generati dagli attraversamenti)
  const targetEdge = meanEdgeLength(input);
  // Candidati per la direzione di proiezione del cap (Fase 5, robustezza nelle zone
  // concave). Il primo è il metodo della Fase 0 (Newell → PCA): se è valido il
  // risultato è identico a quello già validato; gli altri vengono provati solo se
  // la membrana esce dal solido o la proiezione non è un poligono semplice.
  const surfN: Vec3 = [0, 0, 0];
  for (const v of loop) {
    const n = dm.vertexNormal(v);
    surfN[0] += n[0]; surfN[1] += n[1]; surfN[2] += n[2];
  }
  // la normale media della superficie lungo un anello attorno a un arto tende a
  // annullarsi; se è significativa indica la direzione "fuori" dalla zona racchiusa
  const candidates: { label: string; normal?: Vec3; sag?: { direction: Vec3; depth: number }; flat?: { direction: Vec3; offset: number } }[] = [{ label: 'Newell/PCA' }];
  if (Math.hypot(...surfN) > 1e-6 * loop.length) candidates.push({ label: 'normale della superficie', normal: surfN });
  candidates.push({ label: 'PCA', normal: pcaNormal(loopPos) });
  {
    const nw = newellNormal(loopPos);
    const ln = Math.hypot(...surfN);
    if (ln > 1e-6 * loop.length) {
      const a = Math.sign(nw[0] * surfN[0] + nw[1] * surfN[1] + nw[2] * surfN[2]) || 1;
      candidates.push({ label: 'Newell + superficie', normal: [nw[0] + (a * surfN[0]) / ln, nw[1] + (a * surfN[1]) / ln, nw[2] + (a * surfN[2]) / ln] });
    }
  }
  // Ultima risorsa (dopo la Fase 0, docs/GEOMETRY-ENGINE.md "1.5.0"): membrana affondata verso
  // l'interno (opposto alla normale media della superficie attorno al percorso), a profondità
  // crescenti rispetto al raggio equivalente del contorno. Serve per contorni attorno a zone
  // incavate (solco attorno a un occhio in rilievo), dove la membrana tesa passa nel vuoto.
  // Provata solo se tutti i candidati precedenti falliscono il contenimento: i tagli che già
  // riuscivano non cambiano.
  if (Math.hypot(...surfN) > 1e-6 * loop.length) {
    let perimL = 0;
    for (let i = 0; i < loopPos.length; i++) {
      const a = loopPos[i], b = loopPos[(i + 1) % loopPos.length];
      perimL += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    }
    const rEq = perimL / (2 * Math.PI);
    const inward: Vec3 = [-surfN[0], -surfN[1], -surfN[2]];
    for (const k of [0.1, 0.2, 0.35, 0.5, 0.75, 1]) candidates.push({ label: `membrana affondata di ${(k * rEq).toFixed(2)} mm`, sag: { direction: inward, depth: k * rEq } });
  }
  // Fondo piatto (richiesto dall'utente): provato PRIMA dei candidati normali, con il piano
  // sempre più in profondità oltre il punto più interno del contorno. I candidati normali
  // restano come ripiego (stesso risultato di prima se nessun piano è valido).
  const flatRequested = !!opts.flatCap;
  if (flatRequested) {
    // coerenza delle normali lungo il contorno: ~1 per una zona "a disco" (occhio, bocca),
    // bassa per un anello attorno a un arto, dove un tappo piatto non ha senso
    let nSum = 0;
    for (const v of loop) nSum += Math.hypot(...dm.vertexNormal(v));
    const coherence = Math.hypot(...surfN) / Math.max(nSum, 1e-12);
    if (coherence > 0.5) {
      let perimL = 0;
      for (let i = 0; i < loopPos.length; i++) {
        const a = loopPos[i], b = loopPos[(i + 1) % loopPos.length];
        perimL += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      }
      const rEq = perimL / (2 * Math.PI);
      const inward: Vec3 = [-surfN[0], -surfN[1], -surfN[2]];
      const flats: typeof candidates = [];
      for (const k of [0.04, 0.1, 0.2, 0.35, 0.5, 0.75, 1]) {
        const offset = Math.max(k * rEq, 0.25 * targetEdge);
        flats.push({ label: `fondo piatto a ${offset.toFixed(2)} mm`, flat: { direction: inward, offset } });
        flats.push({ label: `fondo piatto a ${offset.toFixed(2)} mm (normale della superficie)`, normal: surfN, flat: { direction: inward, offset } });
      }
      candidates.unshift(...flats);
    } else warnings.push('Fondo piatto non applicabile: il percorso gira attorno a un arto o a una parte sporgente (serve un contorno "a disco", es. occhio o bocca). Usata la superficie di taglio normale.');
  }
  const tester = opts.checkCapContainment !== false && inputTopo.closed ? createInsideTester(input) : null;
  // attraversamenti della superficie di taglio con il modello (dopo la Fase 0, docs/GEOMETRY-ENGINE.md
  // "1.11.6"): il contenimento prova solo i triangoli interni del cap; in una zona concava (attaccatura
  // braccio/spalla) un triangolo che parte dal contorno può passare appena sotto la superficie e il
  // taglio veniva rifiutato dalla verifica finale anche se un altro candidato era valido
  const contactTolSel = Math.min(0.05, 0.25 * targetEdge);
  const crossings = tester && opts.checkSelfIntersections ? createCrossingTester(dm, contactTolSel) : null;
  /** primo candidato con contenimento valido: la scelta della versione precedente, se nessuno è privo di attraversamenti */
  // corde tra vertici non consecutivi del contorno già collegati sulla superficie
  const baseForbidden = (i: number, j: number) => Math.abs(i - j) !== 1 && Math.abs(i - j) !== loop.length - 1 && dm.hasEdge(loop[i], loop[j]);
  const capOpts = (cand: (typeof candidates)[number]) => ({ targetEdge, normal: cand.normal, sag: cand.sag, flat: cand.flat });
  /** contenimento (stesso campionamento del ciclo dei candidati) di una superficie rigenerata */
  const containedCap = (c: ReturnType<typeof buildCap>): boolean => {
    if (!tester) return true;
    for (const tr of c.triangles) {
      if (tr[0] < c.boundaryCount || tr[1] < c.boundaryCount || tr[2] < c.boundaryCount) continue;
      const a = c.positions[tr[0]], b = c.positions[tr[1]], d = c.positions[tr[2]];
      if (tester.votes([(a[0] + b[0] + d[0]) / 3, (a[1] + b[1] + d[1]) / 3, (a[2] + b[2] + d[2]) / 3]) !== 3) return false;
    }
    return true;
  };
  let foundOk = false;
  let containOnly: { c: ReturnType<typeof buildCap>; cand: (typeof candidates)[number]; rep: ContainmentReport } | null = null;
  let cap: ReturnType<typeof buildCap> | null = null;
  let capCand: (typeof candidates)[number] | null = null;
  let capContainment: ContainmentReport | undefined;
  let firstError: unknown = null;
  const capAttempts: string[] = [];
  try {
    for (const cand of candidates) {
      let c: ReturnType<typeof buildCap>;
      try {
        c = buildCap(loopPos, { ...capOpts(cand), forbiddenChord: baseForbidden });
      } catch (e) {
        firstError ??= e;
        capAttempts.push(`${cand.label}: proiezione non valida`);
        continue;
      }
      if (!tester) {
        if (cand.sag) break; // senza verifica di contenimento non serve affondare
        cap = c;
        capCand = cand;
        capAttempts.push(`${cand.label}: scelto (contenimento non verificabile)`);
        break;
      }
      progress('Verifica contenimento della superficie di taglio');
      const t0c = performance.now();
      let inside = 0, outside = 0, ambiguous = 0;
      const samplesOutside: Vec3[] = [];
      let tested = 0;
      for (const tr of c.triangles) {
        const nb = (tr[0] < c.boundaryCount ? 1 : 0) + (tr[1] < c.boundaryCount ? 1 : 0) + (tr[2] < c.boundaryCount ? 1 : 0);
        let p: Vec3;
        if (nb === 0) {
          const a = c.positions[tr[0]], b = c.positions[tr[1]], d = c.positions[tr[2]];
          p = [(a[0] + b[0] + d[0]) / 3, (a[1] + b[1] + d[1]) / 3, (a[2] + b[2] + d[2]) / 3];
        } else if (cand.flat && nb < 3) {
          // fondo piatto: la parete (triangoli tra contorno e piano) può uscire dal solido;
          // si prova un punto a 3/4 della parete verso il piano
          const inner = tr.filter((k) => k >= c.boundaryCount), outer = tr.filter((k) => k < c.boundaryCount);
          const avg = (ks: number[]) => ks.reduce((s2, k) => [s2[0] + c.positions[k][0] / ks.length, s2[1] + c.positions[k][1] / ks.length, s2[2] + c.positions[k][2] / ks.length] as Vec3, [0, 0, 0] as Vec3);
          const pi = avg(inner), po = avg(outer);
          p = [po[0] + 0.75 * (pi[0] - po[0]), po[1] + 0.75 * (pi[1] - po[1]), po[2] + 0.75 * (pi[2] - po[2])];
        } else continue; // triangoli sul contorno (giacciono sulla superficie: caso limite)
        const votes = tester.votes(p);
        tested++;
        if (votes === 3) inside++;
        else if (votes === 0) {
          outside++;
          if (samplesOutside.length < 50) samplesOutside.push(p);
        } else ambiguous++;
      }
      const rep: ContainmentReport = { tested, inside, outside, ambiguous, samplesOutside, ms: performance.now() - t0c };
      const contained = outside === 0 && ambiguous === 0;
      let nx = 0;
      if (contained && crossings) {
        let r = crossings(c);
        // triangolo che attraversa con una corda tra due vertici del contorno ("orecchia" in un angolo
        // concavo): si rigenera la superficie vietando quelle corde (vengono suddivise con un vertice
        // interno); il contorno e il resto della superficie non cambiano
        const extra = new Set<number>();
        for (let retry = 0; retry < 3 && r.count > 0 && r.chords.length; retry++) {
          for (const [i, j] of r.chords) extra.add(i < j ? i * loop.length + j : j * loop.length + i);
          try {
            const c2 = buildCap(loopPos, { ...capOpts(cand), forbiddenChord: (i, j) => baseForbidden(i, j) || extra.has(i < j ? i * loop.length + j : j * loop.length + i) });
            const r2 = crossings(c2);
            if (r2.count < r.count && containedCap(c2)) {
              c = c2;
              r = r2;
            } else break;
          } catch {
            break;
          }
        }
        nx = r.count;
      }
      const ok = contained && nx === 0;
      if (contained && !ok && !containOnly) containOnly = { c, cand, rep };
      capAttempts.push(`${cand.label}: ${ok ? 'interno al solido' : contained ? `interno ma attraversa la superficie (${nx} triangoli)` : `${outside + ambiguous}/${tested} punti fuori o ambigui`}`);
      // ripiego se nessun candidato è valido: il primo candidato NON piatto (comportamento validato)
      if (!cap || (capCand?.flat && !cand.flat)) {
        cap = c;
        capCand = cand;
        capContainment = rep;
      }
      if (ok) {
        cap = c;
        capCand = cand;
        capContainment = rep;
        foundOk = true;
        break;
      }
    }
    // nessun candidato privo di attraversamenti: come prima, il primo con contenimento valido
    if (!foundOk && containOnly) {
      cap = containOnly.c;
      capCand = containOnly.cand;
      capContainment = containOnly.rep;
    }
  } finally {
    tester?.dispose();
    crossings?.dispose();
  }
  if (!cap) throw firstError ?? new CutError('CAP_FAILED', 'Impossibile generare la superficie di taglio.');
  const flatApplied = !!capCand?.flat;
  if (flatRequested && !flatApplied && candidates.some((c) => c.flat))
    warnings.push('Fondo piatto non possibile: nessun piano resta dentro il modello in quella zona. Usata la superficie di taglio normale.');
  // con il fondo piatto riuscito i tentativi più superficiali scartati non sono un problema
  if (capAttempts.length > 1 && !(flatApplied && capAttempts.length <= candidates.filter((c) => c.flat).length))
    warnings.push(`Superficie di taglio: ${capAttempts.join('; ')}.`);
  // deviazione del contorno dal piano medio: misura di "non planarità" del taglio
  let maxDev = 0;
  {
    const c = loopPos.reduce((s, p) => [s[0] + p[0] / loopPos.length, s[1] + p[1] / loopPos.length, s[2] + p[2] / loopPos.length] as Vec3, [0, 0, 0] as Vec3);
    for (const p of loopPos) {
      const d = Math.abs((p[0] - c[0]) * cap.planeNormal[0] + (p[1] - c[1]) * cap.planeNormal[1] + (p[2] - c[2]) * cap.planeNormal[2]);
      maxDev = Math.max(maxDev, d);
    }
  }
  // orientamento: la parte A contiene lo spigolo orientato loop[0]→loop[1];
  // il cap della parte A deve contenere loop[1]→loop[0].
  let capHas01 = false;
  let found = false;
  for (const tr of cap.triangles) {
    for (let k = 0; k < 3; k++) {
      const x = tr[k];
      const y = tr[(k + 1) % 3];
      if (x === 0 && y === 1) { capHas01 = true; found = true; }
      if (x === 1 && y === 0) { found = true; }
    }
    if (found) break;
  }
  if (!found) throw new CutError('CAP_FAILED', 'Errore interno: il bordo della superficie di taglio non coincide con il contorno.');
  lap('superficieTaglio');

  // 4. assemblaggio
  progress('Assemblaggio dei componenti');
  const capGlobal = (i: number) => (i < cap.boundaryCount ? loop[i] : dm.nV + (i - cap.boundaryCount));
  const capPos = (gi: number): Vec3 => (gi < dm.nV ? dm.p(gi) : cap.positions[gi - dm.nV + cap.boundaryCount]);
  const facesA: number[] = [];
  const facesB: number[] = [];
  let countA = 0;
  let countB = 0;
  for (let f = 0; f < nF; f++) {
    if (region[f] === rA) countA++;
    else if (region[f] === rB) countB++;
  }
  const extraToA = countA >= countB;
  for (let f = 0; f < nF; f++) {
    const r = region[f];
    if (r === rA || (r !== rB && extraToA)) facesA.push(f);
    else facesB.push(f);
  }
  const capTrisA: [number, number, number][] = cap.triangles.map((tr) => {
    const g: [number, number, number] = [capGlobal(tr[0]), capGlobal(tr[1]), capGlobal(tr[2])];
    return capHas01 ? [g[0], g[2], g[1]] : g;
  });
  const capTrisB: [number, number, number][] = capTrisA.map((tr) => [tr[0], tr[2], tr[1]]);

  const build = (faces: number[], capTris: [number, number, number][]) => {
    const remap = new Map<number, number>();
    const pos: number[] = [];
    const idx = new Uint32Array((faces.length + capTris.length) * 3);
    const capMask = new Uint8Array(faces.length + capTris.length);
    const map = (gi: number) => {
      let li = remap.get(gi);
      if (li === undefined) {
        li = remap.size;
        remap.set(gi, li);
        const p = capPos(gi);
        pos.push(p[0], p[1], p[2]);
      }
      return li;
    };
    let w = 0;
    for (const f of faces) {
      idx[w++] = map(dm.tri[3 * f]);
      idx[w++] = map(dm.tri[3 * f + 1]);
      idx[w++] = map(dm.tri[3 * f + 2]);
    }
    capTris.forEach((tr, i) => {
      capMask[faces.length + i] = 1;
      idx[w++] = map(tr[0]);
      idx[w++] = map(tr[1]);
      idx[w++] = map(tr[2]);
    });
    // Float32: si valida esattamente ciò che verrà esportato/visualizzato
    return { mesh: { positions: new Float32Array(pos), indices: idx } as IndexedMesh, capMask };
  };
  const A = build(facesA, capTrisA);
  const B = build(facesB, capTrisB);
  lap('assemblaggio');

  // 5. verifica
  // tolleranza dei contatti sul contorno (dopo la Fase 0, docs/GEOMETRY-ENGINE.md "1.5.0"): su mesh
  // molto dense l'incisione crea vertici del contorno a pochi micron l'uno dall'altro e i triangoli
  // della superficie di taglio che partono da lì "toccano" triangoli vicini senza condividerne i
  // vertici. Sono contatti, non attraversamenti: vengono segnalati ma non bloccano il taglio.
  const contactTol = Math.min(0.05, 0.25 * targetEdge);
  const parts: PartResult[] = [];
  for (const [label, P] of [['A', A], ['B', B]] as const) {
    progress(`Verifica del componente ${label}`);
    const topology = analyzeTopology(P.mesh);
    const manifold = opts.manifold ? manifoldCheck(opts.manifold, P.mesh) : undefined;
    const selfIntersections = opts.checkSelfIntersections ? findSelfIntersections(P.mesh, P.capMask, 50, undefined, contactAtContour(P.mesh, P.capMask, contactTol)) : undefined;
    const extra = (label === 'A') === extraToA ? extraShells : 0;
    parts.push({ name: label, mesh: P.mesh, capMask: P.capMask, extraShells: extra, topology, manifold, selfIntersections });
  }
  parts.sort((p, q) => p.topology.signedVolume - q.topology.signedVolume);
  parts[0].name = 'Parte staccata (volume minore)';
  parts[1].name = 'Parte principale (volume maggiore)';
  lap('verifica');

  const sum = parts[0].topology.signedVolume + parts[1].topology.signedVolume;
  const orig = inputTopo.signedVolume;
  const volumeConservation = orig !== 0 ? { original: orig, sum, relativeError: Math.abs(sum - orig) / Math.abs(orig) } : null;

  // verdetto: elenco esplicito delle condizioni verificate
  const verdict: string[] = [];
  let ok = true;
  for (const p of parts) {
    const tp = p.topology;
    const conds: [boolean, string][] = [
      [tp.closed, 'chiusa (0 bordi aperti, 0 spigoli non-manifold)'],
      [tp.inconsistentOrientationEdges === 0, 'orientamento coerente'],
      [tp.outwardNormals, 'normali verso l\'esterno'],
      [tp.nonManifoldVertices === 0, 'nessun vertice non-manifold'],
      [tp.components === 1 + p.extraShells, p.extraShells ? `${1 + p.extraShells} componenti (1 + gusci extra del modello)` : 'un solo componente connesso'],
    ];
    if (p.manifold) conds.push([p.manifold.ok, `accettata da Manifold-3D${p.manifold.ok ? '' : ' (' + p.manifold.error + ')'}`]);
    if (p.selfIntersections) conds.push([p.selfIntersections.pairsInvolvingMarked === 0, 'nessuna auto-intersezione introdotta dal taglio']);
    if (p.selfIntersections?.contactPairs) warnings.push(`${p.name}: ${p.selfIntersections.contactPairs} contatti tra superficie di taglio e modello sul contorno (entro ${contactTol.toFixed(3)} mm), non bloccanti.`);
    for (const [c, label] of conds) {
      verdict.push(`${c ? '✔' : '✘'} ${p.name}: ${label}`);
      if (!c) ok = false;
    }
  }
  if (capContainment) {
    const cOk = capContainment.outside === 0 && capContainment.ambiguous === 0;
    verdict.push(
      `${cOk ? '✔' : '✘'} Superficie di taglio interna al modello: ${capContainment.inside}/${capContainment.tested} punti interni` +
        (cOk ? '' : `, ${capContainment.outside} esterni, ${capContainment.ambiguous} ambigui`),
    );
    if (!cOk) ok = false;
  }
  if (volumeConservation) {
    const vOk = volumeConservation.relativeError < 1e-4;
    verdict.push(`${vOk ? '✔' : '✘'} Coerenza dei volumi (A + B = originale; controllo algebrico di assemblaggio/orientamento): errore relativo ${volumeConservation.relativeError.toExponential(2)}`);
    if (!vOk) ok = false;
  }
  if (!inputTopo.closed || (inputManifold && !inputManifold.ok)) {
    verdict.push('⚠ Il modello di partenza non è un solido valido: la validità delle parti non può essere garantita.');
  }

  const loopArr = new Float32Array(loopPos.length * 3);
  loopPos.forEach((p, i) => loopArr.set(p, i * 3));
  return {
    parts,
    loop: loopArr,
    report: {
      ok,
      input: inputTopo,
      inputManifold,
      path: {
        inputPoints: path.length,
        loopVertices: loop.length,
        loopLength,
        fallbackSegments: embed.fallbackSegments,
        newVerticesOnEdges: embed.splitEdges,
        controlVerticesInserted: embed.insertedControlVertices,
      },
      cap: { ...cap.stats, maxDeviationFromPlane: maxDev },
      flatCap: flatRequested ? { requested: true, applied: flatApplied, offset: capCand?.flat?.offset } : undefined,
      capContainment: capContainment && { ...capContainment, samplesOutside: capContainment.samplesOutside.slice(0, 10) },
      extraShells,
      volumeConservation,
      timingsMs: timings,
      warnings,
      verdict,
    },
  };
}

function meanEdgeLength(m: IndexedMesh): number {
  const P = m.positions;
  const I = m.indices;
  const nF = I.length / 3;
  const step = Math.max(1, Math.floor(nF / 20000));
  let s = 0;
  let c = 0;
  for (let f = 0; f < nF; f += step) {
    for (let k = 0; k < 3; k++) {
      const a = 3 * I[3 * f + k];
      const b = 3 * I[3 * f + ((k + 1) % 3)];
      s += Math.hypot(P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]);
      c++;
    }
  }
  return s / Math.max(1, c);
}

/**
 * Predicato "contatto sul contorno" per la verifica delle auto-intersezioni: una coppia
 * (triangolo del cap, triangolo del modello) in cui un vertice del cap che sta sul contorno
 * (usato sia dal cap sia dal modello) dista meno di `tol` da un vertice dell'altro triangolo.
 */
function contactAtContour(mesh: { positions: ArrayLike<number>; indices: ArrayLike<number> }, capMask: Uint8Array, tol: number): (a: number, b: number) => boolean {
  const I = mesh.indices, P = mesh.positions;
  const nV = P.length / 3;
  const onCap = new Uint8Array(nV), onSurf = new Uint8Array(nV);
  for (let t = 0; t < I.length / 3; t++) for (let k = 0; k < 3; k++) (capMask[t] ? onCap : onSurf)[I[3 * t + k]] = 1;
  return (a, b) => {
    const cap = capMask[a] ? a : b, other = cap === a ? b : a;
    if (capMask[other]) return false;
    for (let i = 0; i < 3; i++) {
      const v = I[3 * cap + i];
      if (!(onCap[v] && onSurf[v])) continue;
      for (let j = 0; j < 3; j++) {
        const w = I[3 * other + j];
        if (Math.hypot(P[3 * v] - P[3 * w], P[3 * v + 1] - P[3 * w + 1], P[3 * v + 2] - P[3 * w + 2]) < tol) return true;
      }
    }
    return false;
  };
}

/**
 * Conta i triangoli della superficie di taglio che attraversano la superficie del modello (stesso
 * criterio della verifica finale: niente coppie con un vertice in comune, contatti sul contorno entro
 * `tol` ignorati). Posizioni in Float32 come nelle parti assemblate.
 */
function createCrossingTester(dm: DynamicMesh, tol: number): ((c: CapResult) => { count: number; chords: [number, number][] }) & { dispose(): void } {
  const pos = new Float32Array(dm.nV * 3);
  for (let i = 0; i < dm.nV * 3; i++) pos[i] = dm.pos[i];
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setIndex(new BufferAttribute(new Uint32Array(dm.tri.subarray(0, 3 * dm.nF)), 1));
  const bvh = new MeshBVH(geo, { indirect: true, verbose: false });
  const capTri = new ExtendedTriangle();
  const f = Math.fround;
  const fn = ((c: CapResult) => {
    let n = 0;
    const chords: [number, number][] = [];
    const nb = c.boundaryCount;
    const P = c.positions.map((p) => [f(p[0]), f(p[1]), f(p[2])] as Vec3);
    for (const tr of c.triangles) {
      const a = P[tr[0]], b = P[tr[1]], d = P[tr[2]];
      capTri.set(new Vector3(...a), new Vector3(...b), new Vector3(...d));
      capTri.needsUpdate = true;
      const bnd = tr.filter((k) => k < c.boundaryCount).map((k) => P[k]);
      let hit = false;
      bvh.shapecast({
        intersectsBounds: (box) => box.intersectsTriangle(capTri),
        intersectsTriangle: (t) => {
          const sv = [t.a, t.b, t.c];
          for (const q of [a, b, d]) for (const v of sv) if (q[0] === v.x && q[1] === v.y && q[2] === v.z) return false;
          for (const q of bnd) for (const v of sv) if (Math.hypot(q[0] - v.x, q[1] - v.y, q[2] - v.z) < tol) return false;
          if (capTri.intersectsTriangle(t, undefined, true)) {
            hit = true;
            return true;
          }
          return false;
        },
      });
      if (hit) {
        n++;
        for (let k = 0; k < 3; k++) {
          const i = tr[k], j = tr[(k + 1) % 3];
          if (i < nb && j < nb && Math.abs(i - j) !== 1 && Math.abs(i - j) !== nb - 1) chords.push([i, j]);
        }
      }
    }
    return { count: n, chords };
  }) as ((c: CapResult) => { count: number; chords: [number, number][] }) & { dispose(): void };
  fn.dispose = () => geo.dispose();
  return fn;
}

function newellNormal(loop: Vec3[]): Vec3 {
  const nw: Vec3 = [0, 0, 0];
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % loop.length];
    nw[0] += (a[1] - b[1]) * (a[2] + b[2]);
    nw[1] += (a[2] - b[2]) * (a[0] + b[0]);
    nw[2] += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const l = Math.hypot(...nw) || 1;
  return [nw[0] / l, nw[1] / l, nw[2] / l];
}

function pcaNormal(loop: Vec3[]): Vec3 {
  const n = loop.length;
  const c = [0, 0, 0];
  for (const p of loop) for (let k = 0; k < 3; k++) c[k] += p[k] / n;
  const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of loop) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cov[i][j] += (p[i] - c[i]) * (p[j] - c[j]);
  return symmetricEigen3(cov).vectors[0];
}
