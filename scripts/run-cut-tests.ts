/**
 * Test di accettazione del motore geometrico (headless, Node).
 *
 * Esegue ESATTAMENTE la pipeline dell'interfaccia, sostituendo solo il click del
 * mouse con raggi lanciati verso la superficie:
 *   STL → saldatura → BVH → punti di controllo sulla superficie → densificazione
 *   → cutMeshAlongPath (incisione, separazione, cap, assemblaggio, verifiche)
 * e salva le parti in test-output/<caso>/ come STL per verifiche esterne
 * (es. apertura in uno slicer o in MeshLab).
 *
 *   npm run test:engine            # tutti i casi
 *   npm run test:engine -- T1      # solo i casi il cui id inizia con T1
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BufferAttribute, BufferGeometry } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { cutMeshAlongPath, type CutResult } from '../src/engine/cutEngine';
import { checkPointsInside } from '../src/engine/containment';
import { initManifold, manifoldCheck } from '../src/engine/manifoldAdapter';
import { analyzeTopology } from '../src/engine/meshValidation';
import { findSelfIntersections } from '../src/engine/selfIntersection';
import { parseSTL, weldSoup, writeBinarySTL } from '../src/engine/stl';
import { CutError, type IndexedMesh } from '../src/engine/types';
import { densifyPath } from '../src/path/pathOps';
import { createSurfaceQuery } from '../src/path/surfaceQuery';
import { TEST_CASES } from '../src/testing/testCases';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const filter = process.argv[2];
const wasm = await initManifold();

const cache = new Map<string, { mesh: IndexedMesh; geo: BufferGeometry; bvh: MeshBVH }>();
function load(file: string) {
  let c = cache.get(file);
  if (!c) {
    const buf = readFileSync(resolve(root, 'public/models', file));
    const { mesh } = weldSoup(parseSTL(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(mesh.positions as Float32Array, 3));
    geo.setIndex(new BufferAttribute(mesh.indices, 1));
    const bvh = new MeshBVH(geo, { verbose: false }); // riordina l'indice in place: il motore usa l'indice riordinato
    c = { mesh: { positions: mesh.positions, indices: geo.getIndex()!.array as Uint32Array }, geo, bvh };
    cache.set(file, c);
  }
  return c;
}

interface Row { id: string; passed: boolean; summary: string; details?: unknown }
const rows: Row[] = [];

// --- V0: i validatori rilevano davvero i difetti? (controllo dei controlli)
if (!filter || 'V0'.startsWith(filter)) {
  console.log('\n=== V0 – Verifica dei validatori su difetti introdotti di proposito [torus.stl]');
  const { mesh } = load('torus.stl');
  const checks: [string, boolean][] = [];
  const base = analyzeTopology(mesh);
  checks.push(['toro integro: chiuso, genere 1, 0 auto-intersezioni', base.closed && base.genus === 1 && findSelfIntersections(mesh).intersectingPairs === 0]);
  const open: IndexedMesh = { positions: mesh.positions, indices: mesh.indices.slice(3) };
  const to = analyzeTopology(open);
  checks.push([`triangolo rimosso → bordi aperti rilevati (${to.openEdges})`, to.openEdges === 3 && !to.closed]);
  checks.push([`triangolo rimosso → rifiutato da Manifold`, !manifoldCheck(wasm, open).ok]);
  const flipped = mesh.indices.slice();
  [flipped[1], flipped[2]] = [flipped[2], flipped[1]];
  const tf = analyzeTopology({ positions: mesh.positions, indices: flipped });
  checks.push([`triangolo invertito → orientamento incoerente rilevato (${tf.inconsistentOrientationEdges})`, tf.inconsistentOrientationEdges === 3]);
  const nV = mesh.positions.length / 3;
  const pos2 = new Float32Array(mesh.positions.length * 2);
  pos2.set(mesh.positions);
  for (let i = 0; i < mesh.positions.length; i += 3) {
    pos2[mesh.positions.length + i] = mesh.positions[i] + 4;
    pos2[mesh.positions.length + i + 1] = mesh.positions[i + 1];
    pos2[mesh.positions.length + i + 2] = mesh.positions[i + 2];
  }
  const idx2 = new Uint32Array(mesh.indices.length * 2);
  idx2.set(mesh.indices);
  for (let i = 0; i < mesh.indices.length; i++) idx2[mesh.indices.length + i] = mesh.indices[i] + nV;
  const overl: IndexedMesh = { positions: pos2, indices: idx2 };
  const si = findSelfIntersections(overl);
  const to2 = analyzeTopology(overl);
  checks.push([`due tori compenetrati → auto-intersezioni rilevate (${si.intersectingPairs} coppie), 2 componenti`, si.intersectingPairs > 0 && to2.components === 2]);
  const cont = checkPointsInside(mesh, [[20, 0, 0], [0, 0, 0], [0, 0, 15]]);
  checks.push([`contenimento: punto nel tubo interno, centro del foro e punto sopra esterni (${cont.inside} int / ${cont.outside} est)`, cont.inside === 1 && cont.outside === 2]);
  const mo = manifoldCheck(wasm, overl);
  console.log(`  nota: Manifold sulla mesh compenetrata → ${mo.ok ? 'ACCETTATA (Manifold non verifica le auto-intersezioni: serve il nostro controllo BVH)' : 'rifiutata: ' + mo.error}`);
  for (const [l, ok] of checks) console.log(`  ${ok ? '✔' : '✘'} ${l}`);
  rows.push({ id: 'V0-validatori', passed: checks.every((c) => c[1]), summary: checks.map((c) => (c[1] ? '✔ ' : '✘ ') + c[0]).join('; ') });
}

for (const tc of TEST_CASES) {
  if (filter && !tc.id.startsWith(filter)) continue;
  console.log(`\n=== ${tc.title} [${tc.model}]`);
  const { mesh, geo, bvh } = load(tc.model);
  const q = createSurfaceQuery(geo, bvh);
  const ctrl = tc.buildControlPoints(q);
  const dense = densifyPath(ctrl, true, q);
  console.log(`punti di controllo: ${ctrl.length}, punti densificati: ${dense.length}, triangoli modello: ${mesh.indices.length / 3}`);
  const t0 = performance.now();
  let res: CutResult;
  try {
    res = cutMeshAlongPath(mesh, dense, { manifold: wasm, checkSelfIntersections: true });
  } catch (e) {
    const ms = performance.now() - t0;
    if (e instanceof CutError) {
      const expected = tc.expectError && new RegExp(tc.expectError).test(e.code);
      console.log(`${expected ? 'OK (errore atteso)' : 'FALLITO'}: ${e.code} – ${e.message} (${ms.toFixed(0)} ms)`);
      rows.push({ id: tc.id, passed: !!expected, summary: `${e.code}: ${e.message}` });
    } else {
      console.log('ECCEZIONE', e);
      rows.push({ id: tc.id, passed: false, summary: String(e) });
    }
    continue;
  }
  const ms = performance.now() - t0;
  const r = res.report;
  if (tc.expectError) {
    console.log('FALLITO: era atteso un errore ma il taglio è stato eseguito');
    rows.push({ id: tc.id, passed: false, summary: 'errore atteso non sollevato' });
    continue;
  }
  console.log(`tempo totale ${ms.toFixed(0)} ms`, r.timingsMs);
  console.log(`contorno: ${r.path.loopVertices} vertici, lunghezza ${r.path.loopLength.toFixed(2)} mm, fallback ${r.path.fallbackSegments}, vertici su spigoli ${r.path.newVerticesOnEdges}`);
  console.log(`cap: ${r.cap.triangles} triangoli, ${r.cap.interiorVertices} vertici interni, normale ${r.cap.normalMethod}, non planarità contorno ${r.cap.maxDeviationFromPlane.toFixed(2)} mm, iter. armoniche ${r.cap.harmonicIterations}`);
  for (const p of res.parts) {
    const t = p.topology;
    console.log(
      `  ${p.name}: tri ${t.triangles}, V ${t.vertices}, comp ${t.components}, bordi aperti ${t.openEdges}, non-manifold E/V ${t.nonManifoldEdges}/${t.nonManifoldVertices}, orient. incoerente ${t.inconsistentOrientationEdges}, genere ${t.genus}, vol ${t.signedVolume.toFixed(2)}, degeneri ${t.degenerateTriangles}`,
    );
    console.log(
      `     Manifold: ${p.manifold?.ok ? `OK vol ${p.manifold.volume?.toFixed(2)} genere ${p.manifold.genus} comp ${p.manifold.components}` : 'ERRORE ' + p.manifold?.error}; auto-intersezioni: ${p.selfIntersections?.intersectingPairs} (dal taglio: ${p.selfIntersections?.pairsInvolvingMarked}) in ${p.selfIntersections?.ms.toFixed(0)} ms`,
    );
  }
  if (r.capContainment) console.log(`contenimento cap: ${r.capContainment.inside}/${r.capContainment.tested} interni, ${r.capContainment.outside} esterni, ${r.capContainment.ambiguous} ambigui (${r.capContainment.ms.toFixed(0)} ms)`);
  if (r.volumeConservation) console.log(`volume: originale ${r.volumeConservation.original.toFixed(3)}, somma parti ${r.volumeConservation.sum.toFixed(3)}, errore rel. ${r.volumeConservation.relativeError.toExponential(2)}`);
  for (const w of r.warnings) console.log('  ⚠', w);
  for (const v of r.verdict) console.log('  ', v);
  console.log(r.ok ? 'SUPERATO' : 'NON SUPERATO');

  const dir = resolve(root, 'test-output', tc.id);
  mkdirSync(dir, { recursive: true });
  res.parts.forEach((p, i) => writeFileSync(resolve(dir, `part-${i + 1}.stl`), Buffer.from(writeBinarySTL(p.mesh))));
  rows.push({
    id: tc.id,
    passed: r.ok,
    summary: `vol parti ${res.parts.map((p) => p.topology.signedVolume.toFixed(1)).join(' + ')} mm³; contorno ${r.path.loopVertices} vertici / ${r.path.loopLength.toFixed(1)} mm; ${ms.toFixed(0)} ms`,
    details: {
      timingsMs: r.timingsMs,
      totalMs: Math.round(ms),
      path: r.path,
      cap: r.cap,
      capContainment: r.capContainment && { ...r.capContainment, samplesOutside: undefined },
      volume: r.volumeConservation,
      parts: res.parts.map((p) => ({ name: p.name, topology: p.topology, manifold: p.manifold, selfIntersections: p.selfIntersections && { ...p.selfIntersections, samples: undefined } })),
      warnings: r.warnings,
      verdict: r.verdict,
    },
  });
}

console.log('\n=== RIEPILOGO');
for (const r of rows) console.log(`${r.passed ? 'PASS' : 'FAIL'}  ${r.id}  ${r.summary}`);
mkdirSync(resolve(root, 'test-output'), { recursive: true });
writeFileSync(resolve(root, 'test-output/results.json'), JSON.stringify(rows, null, 2));
process.exit(rows.every((r) => r.passed) ? 0 : 1);
