/**
 * Test Fase 2 – gestione e preparazione delle geometrie.
 *   npm run test:model
 */
import { BufferAttribute, BufferGeometry, FrontSide, Matrix4, Ray, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { analyzeTopology } from '../src/engine/meshValidation';
import { computeStats } from '../src/engine/meshStats';
import { initManifold } from '../src/engine/manifoldAdapter';
import { GeometryStore, prepareGeometry } from '../src/model/geometryStore';
import { ingestObject } from '../src/model/ingest';
import { runOperation } from '../src/model/operations';
import '../src/model/registerAllOperations';
import { SceneStore, IDENTITY_TRANSFORM, MAX_HISTORY, type ComponentDoc } from '../src/app/store/sceneStore';
import { assert, cube, hashMesh, loadModel, merge, near, Suite } from './lib/harness';

const T = new Suite('Fase 2 – geometrie');
const wasm = await initManifold();
const store = new GeometryStore();
const ctx = { store, manifold: async () => wasm, progress: () => {} };

await T.step('statistiche cubo 10 mm (volume, area, bbox, gusci)', () => {
  const s = computeStats(cube(10));
  assert(near(s.volume, 1000) && near(s.area, 600) && s.shellCount === 1 && s.size.every((x) => near(x, 10)), JSON.stringify(s));
  return `V ${s.volume} A ${s.area}`;
});

await T.step('gusci scollegati: 3 cubi separati', () => {
  const s = computeStats(merge(cube(10), cube(5, [20, 0, 0]), cube(2, [40, 0, 0])));
  assert(s.shellCount === 3, 'gusci ' + s.shellCount);
  assert(near(s.shells[0].volume, 1000) && near(s.shells[1].volume, 125) && near(s.shells[2].volume, 8), 'volumi gusci');
  return s.shells.map((x) => x.volume).join(' / ');
});

const hum = loadModel('humanoid-standard.stl');
const rec = store.add(prepareGeometry(hum, 'umanoide'));
await T.step('statistiche coerenti con l\'analisi topologica (umanoide)', () => {
  const t = analyzeTopology(rec.mesh);
  assert(near(rec.stats.volume, t.signedVolume, 1e-9) && near(rec.stats.area, t.area, 1e-9) && rec.stats.shellCount === t.components, 'diverso');
  return `${rec.stats.triangles} tri, V ${rec.stats.volume.toFixed(2)} mm³, A ${rec.stats.area.toFixed(2)} mm²`;
});

await T.step('invariante indice riordinato: il faceIndex del BVH corrisponde al triangolo colpito', () => {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(rec.mesh.positions as Float32Array, 3));
  g.setIndex(new BufferAttribute(rec.mesh.indices, 1));
  const bvh = MeshBVH.deserialize({ version: 1, roots: rec.bvhRoots, index: rec.mesh.indices, indirectBuffer: null } as never, g, { setIndex: false });
  let ok = 0;
  for (let i = 0; i < 50; i++) {
    const dir = new Vector3(Math.cos(i), Math.sin(i), 0.3 * Math.sin(3 * i)).normalize();
    const target = new Vector3(0, 0, 40 + (i % 7) * 8);
    const hit = bvh.raycastFirst(new Ray(target.clone().addScaledVector(dir, 300), dir.clone().negate()), FrontSide);
    if (!hit || hit.faceIndex == null) continue;
    const P = rec.mesh.positions, I = rec.mesh.indices, f = hit.faceIndex;
    const A = new Vector3(P[3 * I[3 * f]], P[3 * I[3 * f] + 1], P[3 * I[3 * f] + 2]);
    const B = new Vector3(P[3 * I[3 * f + 1]], P[3 * I[3 * f + 1] + 1], P[3 * I[3 * f + 1] + 2]);
    const C = new Vector3(P[3 * I[3 * f + 2]], P[3 * I[3 * f + 2] + 1], P[3 * I[3 * f + 2] + 2]);
    const n = B.clone().sub(A).cross(C.clone().sub(A)).normalize();
    assert(Math.abs(n.dot(hit.point.clone().sub(A))) < 1e-3, `punto non sul triangolo ${f}`);
    ok++;
  }
  assert(ok > 40, 'pochi hit ' + ok);
  return `${ok} raggi verificati`;
});

await T.step('operazione scala ×10: nuova versione, originale immutato', async () => {
  const before = hashMesh(rec.mesh);
  const out = await runOperation({ type: 'scale', geometryId: rec.id, factor: 10 }, ctx);
  const g = out.geometries[0];
  assert(g.id !== rec.id, 'stesso id');
  assert(hashMesh(store.get(rec.id).mesh) === before, 'originale modificato');
  assert(near(g.stats.volume, rec.stats.volume * 1000, 1e-6), 'volume ' + g.stats.volume);
  assert(near(g.stats.size[2], rec.stats.size[2] * 10, 1e-6), 'altezza');
  return `V ${g.stats.volume.toFixed(0)} = 1000 × ${rec.stats.volume.toFixed(2)}`;
});

await T.step('bakeTransform rotazione + traslazione: volume invariato, chiusa', async () => {
  const m = new Matrix4().makeRotationFromEuler(new (await import('three')).Euler(0.3, 1.1, -0.7)).setPosition(10, -5, 3);
  const out = await runOperation({ type: 'bakeTransform', geometryId: rec.id, matrix: m.elements }, ctx);
  const t = analyzeTopology(out.geometries[0].mesh);
  assert(near(t.signedVolume, rec.stats.volume, 1e-5) && t.closed && t.outwardNormals, `V ${t.signedVolume}`);
  return `V ${t.signedVolume.toFixed(3)}`;
});

await T.step('bakeTransform speculare (det < 0): normali corrette verso l\'esterno', async () => {
  const m = new Matrix4().makeScale(-1, 1, 1);
  const out = await runOperation({ type: 'bakeTransform', geometryId: rec.id, matrix: m.elements }, ctx);
  const t = analyzeTopology(out.geometries[0].mesh);
  assert(t.outwardNormals && t.inconsistentOrientationEdges === 0 && near(t.signedVolume, rec.stats.volume, 1e-5), `V ${t.signedVolume}`);
  return `V ${t.signedVolume.toFixed(3)} > 0`;
});

await T.step('import con unità (STL in cm → mm, ×10)', () => {
  const soup = new Float32Array(hum.indices.length * 3);
  for (let i = 0; i < hum.indices.length; i++) soup.set(hum.positions.subarray(3 * hum.indices[i], 3 * hum.indices[i] + 3), 3 * i);
  const m = ingestObject({ name: 'cm', soup, warnings: [] }, 10);
  assert(near(m.record.stats.size[2], rec.stats.size[2] * 10, 1e-6) && m.warnings.some((w) => w.includes('millimetri')), 'scala');
  return `altezza ${m.record.stats.size[2].toFixed(2)} mm`;
});

await T.step('rilascio delle versioni non referenziate (retainOnly)', () => {
  const before = store.size;
  const bytesBefore = store.bytes();
  const removed = store.retainOnly(new Set([rec.id]));
  assert(store.size === 1 && removed.length === before - 1 && store.bytes() < bytesBefore, 'retain');
  let threw = false;
  try {
    store.get(removed[0]);
  } catch {
    threw = true;
  }
  assert(threw, 'geometria rilasciata ancora accessibile');
  return `${removed.length} versioni rilasciate, ${(bytesBefore / 1048576).toFixed(1)} → ${(store.bytes() / 1048576).toFixed(1)} MB`;
});

// --- documento e cronologia
await T.step('cronologia: commit, undo, redo, troncamento, geometrie referenziate', () => {
  const s = new SceneStore();
  const comp = (id: string, g: string): ComponentDoc => ({
    id, name: id, color: '#fff', visible: true, geometryId: g, originalGeometryId: g, transform: IDENTITY_TRANSFORM, originalTransform: IDENTITY_TRANSFORM, groupId: null, source: { fileName: 'x', format: 'stl' },
  });
  s.commit('a', (d) => ({ ...d, components: [comp('c1', 'g1')] }));
  s.commit('b', (d) => ({ ...d, components: d.components.map((c) => ({ ...c, geometryId: 'g2' })) }));
  assert(s.getState().doc.components[0].geometryId === 'g2', 'commit');
  s.undo();
  assert(s.getState().doc.components[0].geometryId === 'g1', 'undo');
  s.redo();
  assert(s.getState().doc.components[0].geometryId === 'g2', 'redo');
  s.undo();
  assert([...s.referencedGeometries()].sort().join() === 'g1,g2', 'referenziate con redo disponibile');
  s.commit('c', (d) => ({ ...d, components: [] })); // tronca il "futuro" (g2)
  assert(!s.referencedGeometries().has('g2') && s.referencedGeometries().has('g1'), 'troncamento');
  for (let i = 0; i < MAX_HISTORY + 20; i++) s.commit('x' + i, (d) => ({ ...d, extras: { i } }));
  assert(s.getState().timeline.length === MAX_HISTORY, 'limite cronologia');
  return `limite ${MAX_HISTORY} stati`;
});

T.finish('model-results.json');
