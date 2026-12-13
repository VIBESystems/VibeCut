/**
 * Test Fase 3 – analisi e riparazione delle mesh.
 * I difetti vengono introdotti di proposito; ogni riparazione è giudicata dalla
 * diagnostica RIFATTA sul risultato (non dal resoconto dell'algoritmo).
 *   npm run test:repair
 */
import { initManifold } from '../src/engine/manifoldAdapter';
import { diagnoseMesh } from '../src/engine/repair/meshDiagnostics';
import { mergeCloseVertices } from '../src/engine/repair/meshRepair';
import type { IndexedMesh } from '../src/engine/types';
import { GeometryStore } from '../src/model/geometryStore';
import { runOperation } from '../src/model/operations';
import '../src/model/registerAllOperations';
import type { RepairKind, RepairResultData } from '../src/model/repairOps';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { writeBinarySTL } from '../src/engine/stl';
import { assert, cube, hashMesh, loadModel, merge, near, ROOT, Suite } from './lib/harness';

const T = new Suite('Fase 3 – analisi e riparazione');
const wasm = await initManifold();
const store = new GeometryStore();
const ctx = { store, manifold: async () => wasm, progress: () => {} };
const hum = loadModel('humanoid-standard.stl');
const refVol = diagnoseMesh(hum, wasm, { selfIntersections: false }).topology.signedVolume;

let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

async function repair(mesh: IndexedMesh, kind: RepairKind, params: Record<string, unknown> = {}) {
  const rec = store.create(mesh, 'difettosa');
  const h = hashMesh(store.get(rec.id).mesh);
  const out = await runOperation({ type: 'repair', geometryId: rec.id, repair: kind, params }, ctx);
  assert(hashMesh(store.get(rec.id).mesh) === h, 'la geometria di partenza è stata modificata');
  return { out, data: out.data as unknown as RepairResultData };
}
const solid = (d: ReturnType<typeof diagnoseMesh>) =>
  d.topology.closed && d.topology.nonManifoldVertices === 0 && d.topology.inconsistentOrientationEdges === 0 && d.invertedShells === 0 && d.manifold.ok;
const issue = (d: ReturnType<typeof diagnoseMesh>, id: string) => d.issues.find((i) => i.id === id)?.count ?? 0;

await T.step('modello integro: nessun problema rilevato', () => {
  const d = diagnoseMesh(hum, wasm, { selfIntersections: true });
  assert(d.issues.length === 0 && d.booleanReady === true, d.issues.map((i) => i.label).join(', '));
  return 'booleanReady, 0 problemi';
});

// 1. buchi
const holed = (() => {
  const P = hum.positions, I = hum.indices;
  const centers: [number, number, number, number][] = [[16, 0, 84, 3.5], [0, 1, 112, 3], [9, 2, 12, 2.5]];
  const tris: number[] = [];
  for (let f = 0; f < I.length / 3; f++) {
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < 3; k++) { cx += P[3 * I[3 * f + k]] / 3; cy += P[3 * I[3 * f + k] + 1] / 3; cz += P[3 * I[3 * f + k] + 2] / 3; }
    if (centers.some(([x, y, z, r]) => Math.hypot(cx - x, cy - y, cz - z) < r)) continue;
    tris.push(I[3 * f], I[3 * f + 1], I[3 * f + 2]);
  }
  return { positions: P, indices: new Uint32Array(tris) };
})();
await T.step('buchi: rilevati (critico) e chiusi', async () => {
  const d0 = diagnoseMesh(holed, wasm, { selfIntersections: false });
  assert(issue(d0, 'holes') >= 2 && d0.issues.find((i) => i.id === 'holes')!.severity === 'critico', 'buchi rilevati ' + issue(d0, 'holes'));
  const { data } = await repair(holed, 'fillHoles');
  const d = data.after[0];
  assert(solid(d), 'non chiuso dopo: ' + d.issues.map((i) => `${i.label} ${i.count}`).join(', '));
  assert(near(d.topology.signedVolume, refVol, 0.01), `volume ${d.topology.signedVolume}`);
  return `${issue(d0, 'holes')} buchi → 0; volume ${d.topology.signedVolume.toFixed(1)} (orig. ${refVol.toFixed(1)})`;
});

await T.step('buchi oltre il limite: il risultato dichiara ciò che resta aperto', async () => {
  const { data } = await repair(holed, 'fillHoles', { maxHoleEdges: 8 });
  const d = data.after[0];
  assert(!d.topology.closed && issue(d, 'holes') > 0 && /oltre il limite/.test(data.steps[0].detail), 'dovrebbe restare aperto');
  return `${issue(d, 'holes')} buchi ancora aperti, segnalati`;
});

await T.step('conteggio buchi corretto anche con normali incoerenti', () => {
  const I = new Uint32Array(holed.indices);
  for (let f = 0; f < I.length / 3; f++) if (f % 5 === 0) [I[3 * f + 1], I[3 * f + 2]] = [I[3 * f + 2], I[3 * f + 1]];
  const a = diagnoseMesh(holed, wasm, { selfIntersections: false });
  const b = diagnoseMesh({ positions: holed.positions, indices: I }, wasm, { selfIntersections: false });
  assert(issue(a, 'holes') === issue(b, 'holes') && issue(b, 'orient') > 0, `${issue(a, 'holes')} vs ${issue(b, 'holes')}`);
  return `${issue(b, 'holes')} buchi in entrambi i casi`;
});

// 2. normali
const flipped = (() => {
  const I = new Uint32Array(hum.indices);
  let n = 0;
  for (let f = 0; f < I.length / 3; f++) if (rnd() < 0.3) { [I[3 * f + 1], I[3 * f + 2]] = [I[3 * f + 2], I[3 * f + 1]]; n++; }
  return { positions: hum.positions, indices: I, n };
})();
await T.step('normali incoerenti (30% capovolte): corrette', async () => {
  const d0 = diagnoseMesh(flipped, wasm, { selfIntersections: false });
  assert(issue(d0, 'orient') > 0, 'non rilevate');
  const { data } = await repair(flipped, 'fixNormals');
  const d = data.after[0];
  assert(solid(d) && near(d.topology.signedVolume, refVol, 1e-9), d.issues.map((i) => i.label).join());
  return `${issue(d0, 'orient')} spigoli incoerenti → 0`;
});
await T.step('normali invertite (guscio intero): corrette', async () => {
  const I = new Uint32Array(hum.indices);
  for (let f = 0; f < I.length / 3; f++) [I[3 * f + 1], I[3 * f + 2]] = [I[3 * f + 2], I[3 * f + 1]];
  const inv = { positions: hum.positions, indices: I };
  const d0 = diagnoseMesh(inv, wasm, { selfIntersections: false });
  assert(issue(d0, 'inverted') === 1, 'non rilevate');
  const { data } = await repair(inv, 'fixNormals');
  assert(solid(data.after[0]) && data.after[0].topology.signedVolume > 0, 'volume');
  return 'volume negativo → positivo';
});

// 3. duplicati
await T.step('facce e vertici duplicati: rimossi', async () => {
  const P = new Float32Array(hum.positions.length * 2);
  P.set(hum.positions);
  const nV = hum.positions.length / 3;
  for (let i = 0; i < hum.positions.length; i++) P[hum.positions.length + i] = hum.positions[i] + (rnd() - 0.5) * 1e-5;
  const I = new Uint32Array(hum.indices.length + 600);
  I.set(hum.indices);
  for (let f = 0; f < I.length / 3; f++) if (f < hum.indices.length / 3 && rnd() < 0.15) for (let k = 0; k < 3; k++) I[3 * f + k] += nV; // usa le copie dei vertici
  for (let j = 0; j < 200; j++) I.set(hum.indices.subarray(3 * j * 10, 3 * j * 10 + 3), hum.indices.length + 3 * j); // 200 facce duplicate
  const dup = { positions: P, indices: I };
  const d0 = diagnoseMesh(dup, wasm, { selfIntersections: false });
  assert(issue(d0, 'dupFaces') >= 150 && issue(d0, 'dupVerts') > 0, `rilevati ${issue(d0, 'dupFaces')} / ${issue(d0, 'dupVerts')}`);
  const { data } = await repair(dup, 'removeDuplicates', { tolerance: 1e-4 });
  const d = data.after[0];
  assert(solid(d) && issue(d, 'dupFaces') === 0 && issue(d, 'dupVerts') === 0 && near(d.topology.signedVolume, refVol, 1e-4), d.issues.map((i) => `${i.label} ${i.count}`).join());
  return `${issue(d0, 'dupFaces')} facce + ${issue(d0, 'dupVerts')} vertici duplicati → 0`;
});

// 4. degeneri (cappucci a T su spigoli dell'umanoide)
await T.step('triangoli degeneri (cappucci): rimossi mantenendo il solido', async () => {
  const P = Array.from(hum.positions);
  const I = Array.from(hum.indices);
  const nF = I.length / 3;
  const touched = new Set<number>();
  let made = 0;
  for (let f = 0; f < nF && made < 40; f += 997) {
    const a = I[3 * f], b = I[3 * f + 1], c = I[3 * f + 2];
    // triangolo vicino che contiene b→a
    let g = -1;
    for (let q = 0; q < nF; q++) {
      if (q === f || touched.has(q)) continue;
      for (let k = 0; k < 3; k++) if (I[3 * q + k] === b && I[3 * q + (k + 1) % 3] === a) g = q;
      if (g >= 0) break;
    }
    if (g < 0 || touched.has(f)) continue;
    touched.add(f).add(g);
    const m = P.length / 3;
    P.push((P[3 * a] + P[3 * b]) / 2, (P[3 * a + 1] + P[3 * b + 1]) / 2, (P[3 * a + 2] + P[3 * b + 2]) / 2);
    I[3 * f] = a; I[3 * f + 1] = m; I[3 * f + 2] = c; // (a,m,c)
    I.push(m, b, c); // (m,b,c)
    I.push(a, b, m); // cappuccio degenere: a→b chiude b→a del vicino
    made++;
  }
  const deg = { positions: new Float32Array(P), indices: new Uint32Array(I) };
  const d0 = diagnoseMesh(deg, wasm, { selfIntersections: false });
  assert(issue(d0, 'degenerate') === made && d0.topology.closed, `degeneri ${issue(d0, 'degenerate')} / ${made}`);
  const { data } = await repair(deg, 'removeDegenerate');
  const d = data.after[0];
  assert(issue(d, 'degenerate') === 0 && solid(d) && near(d.topology.signedVolume, refVol, 1e-6), d.issues.map((i) => `${i.label} ${i.count}`).join());
  return `${made} degeneri → 0 (${data.steps[0].detail})`;
});

// 5. non-manifold
await T.step('spigolo non-manifold (due cubi su uno spigolo): separati in due solidi', async () => {
  const m = mergeCloseVertices(merge(cube(10), cube(10, [10, 10, 0])), 1e-6).mesh;
  const d0 = diagnoseMesh(m, wasm, { selfIntersections: false });
  assert(issue(d0, 'nmEdges') === 1, 'nm ' + issue(d0, 'nmEdges')); // nota: Manifold-3D accetta solidi che si toccano su uno spigolo
  const { data } = await repair(m, 'fixNonManifold');
  const d = data.after[0];
  assert(solid(d) && d.shells === 2 && near(d.topology.signedVolume, 2000, 1e-6), d.issues.map((i) => `${i.label} ${i.count}`).join() + ' gusci ' + d.shells);
  return '1 spigolo NM → 2 solidi chiusi, Manifold valido';
});
await T.step('vertice non-manifold (due cubi su un vertice): separato', async () => {
  const m = mergeCloseVertices(merge(cube(10), cube(10, [10, 10, 10])), 1e-6).mesh;
  const d0 = diagnoseMesh(m, wasm, { selfIntersections: false });
  assert(issue(d0, 'nmVerts') === 1, 'nmv ' + issue(d0, 'nmVerts'));
  const { data } = await repair(m, 'fixNonManifold');
  assert(solid(data.after[0]) && data.after[0].shells === 2, 'dopo');
  return '1 vertice NM → 0';
});

// 6. gusci compenetrati
await T.step('gusci compenetrati: intersezioni rilevate e risolte con unione booleana', async () => {
  const shifted = { positions: hum.positions.map((v, i) => (i % 3 === 0 ? v + 12 : v)) as Float32Array, indices: hum.indices };
  const m = merge(hum, shifted);
  const d0 = diagnoseMesh(m, wasm, { selfIntersections: true });
  assert((d0.intersections?.betweenShells ?? 0) > 0 && d0.booleanReady === false, 'intersezioni ' + d0.intersections?.betweenShells);
  const { data } = await repair(m, 'unionShells', { selfIntersections: true });
  const d = data.after[0];
  assert(solid(d) && d.intersections?.pairs === 0 && d.shells - d.cavities === 1 && d.topology.signedVolume < 2 * refVol && d.topology.signedVolume > refVol, `V ${d.topology.signedVolume} ${JSON.stringify(d.intersections)} ${d.issues.map((i) => i.label + ' ' + i.count)}`);
  return `${d0.intersections!.betweenShells} coppie → 0; 1 solido${d.cavities ? ` con ${d.cavities} cavità interne` : ''}; V ${d.topology.signedVolume.toFixed(0)} (< 2×${refVol.toFixed(0)})`;
});

// 7. frammenti
await T.step('frammenti scollegati: rimossi i gusci piccoli', async () => {
  const m = merge(hum, cube(0.5, [60, 0, 0]), cube(0.3, [65, 0, 0]), cube(0.4, [70, 0, 0]));
  const { data } = await repair(m, 'removeSmallShells', { minShellFraction: 0.001 });
  assert(data.after[0].shells === 1 && solid(data.after[0]), 'gusci ' + data.after[0].shells);
  return '4 gusci → 1';
});
await T.step('separazione dei componenti scollegati', async () => {
  const { out } = await repair(merge(cube(10), cube(5, [20, 0, 0]), cube(2, [40, 0, 0])), 'splitShells');
  const vols = out.geometries.map((g) => g.stats.volume).sort((a, b) => b - a);
  assert(out.geometries.length === 3 && near(vols[0], 1000) && near(vols[2], 8), vols.join());
  return '3 geometrie indipendenti';
});

// 8. riparazione automatica di difetti combinati
await T.step('riparazione automatica di difetti combinati (buchi + normali + duplicati + NM)', async () => {
  const I = new Uint32Array(holed.indices);
  for (let f = 0; f < I.length / 3; f++) if (rnd() < 0.2) [I[3 * f + 1], I[3 * f + 2]] = [I[3 * f + 2], I[3 * f + 1]];
  const combo = mergeCloseVertices(merge({ positions: holed.positions, indices: I }, cube(10, [50, 0, 0]), cube(10, [60, 10, 0])), 1e-6).mesh;
  const d0 = diagnoseMesh(combo, wasm, { selfIntersections: false });
  const { data } = await repair(combo, 'auto');
  const d = data.after[0];
  assert(solid(d), 'dopo: ' + d.issues.map((i) => `${i.label} ${i.count}`).join());
  return `${d0.issues.length} tipi di problema → ${d.issues.filter((i) => i.severity !== 'info').length}; ${data.steps.length} passi`;
});

// 9. ricostruzione volumetrica
await T.step('ricostruzione volumetrica (ultima risorsa) di una mesh bucata', async () => {
  const { data } = await repair(holed, 'remesh', { remeshEdge: 1.2 });
  const d = data.after[0];
  assert(solid(d) && near(d.topology.signedVolume, refVol, 0.05), `V ${d.topology.signedVolume}`);
  return `chiuso e manifold, volume ${d.topology.signedVolume.toFixed(0)} (orig. ${refVol.toFixed(0)}, scarto ${((d.topology.signedVolume / refVol - 1) * 100).toFixed(1)}%)`;
});

// file difettosi per le prove nell'interfaccia
{
  const dir = resolve(ROOT, 'test-output/defects');
  mkdirSync(dir, { recursive: true });
  const I = new Uint32Array(holed.indices);
  for (let f = 0; f < I.length / 3; f++) if (f % 5 === 0) [I[3 * f + 1], I[3 * f + 2]] = [I[3 * f + 2], I[3 * f + 1]];
  writeFileSync(resolve(dir, 'humanoid-holes-flipped.stl'), Buffer.from(writeBinarySTL({ positions: holed.positions, indices: I })));
  writeFileSync(resolve(dir, 'cubes-nonmanifold.stl'), Buffer.from(writeBinarySTL(merge(cube(10), cube(10, [10, 10, 0]), cube(10, [30, 0, 0]), cube(10, [40, 10, 10])))));
  const shifted = { positions: hum.positions.map((v, i) => (i % 3 === 0 ? v + 12 : v)) as Float32Array, indices: hum.indices };
  writeFileSync(resolve(dir, 'humanoids-overlapping.stl'), Buffer.from(writeBinarySTL(merge(hum, shifted, cube(0.5, [80, 0, 0])))));
}

await T.step('1.9.0 – semplificazione: un quarto dei triangoli, solido chiuso, volume e forma conservati', async () => {
  const tri0 = hum.indices.length / 3;
  const { out, data } = await repair(hum, 'simplify', { targetTriangles: Math.round(tri0 / 4) });
  const g = out.geometries[0];
  const tri1 = g.mesh.indices.length / 3;
  assert(tri1 <= tri0 * 0.3 && tri1 >= tri0 * 0.15, `triangoli ${tri1} da ${tri0}`);
  assert(solid(data.after[0]), 'non è un solido valido');
  const dv = Math.abs(data.after[0].topology.signedVolume - refVol) / refVol;
  assert(dv < 0.01, `volume cambiato del ${(dv * 100).toFixed(2)}%`);
  return `${tri0} → ${tri1} triangoli, volume ${(dv * 100).toFixed(3)}% · ${data.steps[0].detail}`;
});

T.finish('repair-results.json');
