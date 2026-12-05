/**
 * Test Fase 9 – progetti locali (IndexedDB) e cronologia.
 * IndexedDB è simulato con fake-indexeddb (stessa API del browser).
 *   npm run test:project
 */
import 'fake-indexeddb/auto';
import { initManifold } from '../src/engine/manifoldAdapter';
import { barycentric } from '../src/engine/dynamicMesh';
import type { Vec3 } from '../src/engine/types';
import { GeometryStore } from '../src/model/geometryStore';
import { runOperation } from '../src/model/operations';
import '../src/model/registerAllOperations';
import { AUTOSAVE_ID, type ProjectRecord } from '../src/model/projectDb';
import { SceneStore, IDENTITY_TRANSFORM, type ComponentDoc } from '../src/app/store/sceneStore';
import { assert, cube, hashMesh, loadModel, Suite } from './lib/harness';

const T = new Suite('Fase 9 – progetti e cronologia');
const wasm = await initManifold();
const s1 = new GeometryStore();
const ctx1 = { store: s1, manifold: async () => wasm, progress: () => {} };

// --- sessione 1: modello, taglio planare, una riparazione, cronologia
const hum = s1.create(loadModel('humanoid-standard.stl'), 'umanoide');
const cut = await runOperation({ type: 'planeCut', geometryId: hum.id, planes: [{ normal: [0, 0, 1], offset: 60 }], keep: 'both', splitDisconnected: false }, ctx1);
const box = s1.create(cube(10), 'cubo');
const scene = new SceneStore();
const comp = (id: string, g: string, extra: Partial<ComponentDoc> = {}): ComponentDoc => ({
  id, name: id, color: '#cccccc', visible: true, geometryId: g, originalGeometryId: g, transform: IDENTITY_TRANSFORM, originalTransform: IDENTITY_TRANSFORM, groupId: null, source: { fileName: 'x.stl', format: 'stl' }, ...extra,
});
const sharedMeta = { cutFaces: [{ key: 'k1', positions: [1, 2, 3], indices: [0, 0, 0], area: 1, normal: [0, 0, 1] }] };
scene.commit('Importa', (d) => ({ ...d, components: [comp('c1', hum.id), comp('cubo', box.id)] }));
scene.commit('Taglio', (d) => ({ ...d, components: [comp('p1', cut.geometries[0].id, { meta: sharedMeta }), comp('p2', cut.geometries[1].id, { meta: sharedMeta }), comp('cubo', box.id)] }));
scene.commit('Colore', (d) => ({ ...d, components: d.components.map((c) => (c.id === 'p1' ? { ...c, color: '#ff0000' } : c)) }));
// un punto di percorso salvato (posizione + faccia) per verificare gli indici di faccia dopo il ripristino
const P = hum.mesh.positions, I = hum.mesh.indices, f0 = 1234;
const pathPoint = { faceIndex: f0, position: [0, 1, 2].map((k) => (P[3 * I[3 * f0] + k] + P[3 * I[3 * f0 + 1] + k] + P[3 * I[3 * f0 + 2] + k]) / 3) as Vec3 };
scene.commit('Salva percorso', (d) => ({ ...d, extras: { surfacePaths: [{ id: 'p', componentId: 'c1', points: [pathPoint], closed: false }] } }));

const state = () => ({ timeline: scene.getState().timeline, cursor: scene.getState().cursor, settings: scene.getSettings() });
const save = (store: GeometryStore, id: string) =>
  runOperation({ type: 'projectSave', id, name: 'Prova', state: state(), geometryIds: [...scene.referencedGeometries()], components: scene.getState().doc.components.length, appVersion: 'test' }, { store, manifold: async () => wasm, progress: () => {} });

let firstWritten = 0;
await T.step('salvataggio: tutte le geometrie della cronologia scritte una volta', async () => {
  const r = await save(s1, 'prj-1');
  firstWritten = r.data.written as number;
  assert(firstWritten === scene.referencedGeometries().size && firstWritten === 4, `scritte ${firstWritten}`);
  return `${firstWritten} geometrie, ${((r.data.bytes as number) / 1048576).toFixed(2)} MB`;
});

await T.step('nuovo salvataggio senza modifiche geometriche: 0 geometrie riscritte (nessuna duplicazione)', async () => {
  scene.commit('Rinomina', (d) => ({ ...d, components: d.components.map((c) => (c.id === 'cubo' ? { ...c, name: 'Base' } : c)) }));
  const r = await save(s1, 'prj-1');
  assert(r.data.written === 0, `scritte ${r.data.written}`);
  const r2 = await save(s1, AUTOSAVE_ID);
  assert(r2.data.written === 0, 'salvataggio automatico');
  return 'progetto e salvataggio automatico condividono le stesse geometrie';
});

// --- sessione 2: archivio geometrie vuoto (come dopo il ricaricamento della pagina)
const s2 = new GeometryStore();
const ctx2 = { store: s2, manifold: async () => wasm, progress: () => {} };
let loaded: { record: ProjectRecord; geometryInfo: Record<string, unknown> };
await T.step('apertura in una nuova sessione: geometrie identiche (hash) e BVH identico', async () => {
  loaded = (await runOperation({ type: 'projectLoad', id: 'prj-1' }, ctx2)).data as never;
  for (const id of scene.referencedGeometries()) {
    const a = s1.get(id), b = s2.get(id);
    assert(hashMesh(a.mesh) === hashMesh(b.mesh), `geometria ${id} diversa`);
    assert(a.bvhRoots.length === b.bvhRoots.length && a.bvhRoots.every((r, i) => r.byteLength === b.bvhRoots[i].byteLength && new Uint8Array(r).every((v, k) => v === new Uint8Array(b.bvhRoots[i])[k])), 'BVH diverso');
    assert(Math.abs(a.stats.volume - b.stats.volume) < 1e-9, 'statistiche');
  }
  return `${Object.keys(loaded.geometryInfo).length} geometrie ripristinate`;
});

await T.step('indice di faccia di un percorso salvato ancora valido dopo il ripristino', () => {
  const st = loaded.record.state as { timeline: { doc: { extras: { surfacePaths: { points: { faceIndex: number; position: Vec3 }[] }[] } } }[]; cursor: number };
  const pt = st.timeline[st.cursor].doc.extras.surfacePaths[0].points[0];
  const g = s2.get(hum.id).mesh;
  const v = (k: number): Vec3 => [g.positions[3 * g.indices[3 * pt.faceIndex + k]], g.positions[3 * g.indices[3 * pt.faceIndex + k] + 1], g.positions[3 * g.indices[3 * pt.faceIndex + k] + 2]];
  const b = barycentric(pt.position, v(0), v(1), v(2));
  assert(b.every((x) => x > -1e-4), `baricentriche ${b}`);
  return `baricentriche ${b.map((x) => x.toFixed(3)).join(', ')}`;
});

await T.step('cronologia ripristinata (stati, cursore) e riferimenti condivisi tra gli stati conservati', () => {
  const st = loaded.record.state as { timeline: { label: string; doc: { components: ComponentDoc[] } }[]; cursor: number; settings: unknown };
  const labels = st.timeline.map((e) => e.label);
  assert(labels.join('>') === 'Inizio>Importa>Taglio>Colore>Salva percorso>Rinomina' && st.cursor === 5, labels.join('>'));
  const a = st.timeline[2].doc.components[0].meta, b = st.timeline[3].doc.components[1].meta;
  assert(a && b && (a as { cutFaces: unknown }).cutFaces === (b as { cutFaces: unknown }).cutFaces, 'riferimento non condiviso');
  // undo/redo su uno store ripristinato
  const s = new SceneStore();
  s.resetTimeline(st.timeline as never, st.cursor);
  s.undo();
  s.undo();
  assert(s.getState().doc.components.find((c) => c.id === 'p1')?.color === '#ff0000', 'undo');
  s.undo();
  assert(s.getState().doc.components.find((c) => c.id === 'p1')?.color === '#cccccc', 'undo colore');
  s.redo();
  assert(s.getState().doc.components.find((c) => c.id === 'p1')?.color === '#ff0000', 'redo');
  for (const id of s.referencedGeometries()) assert(s2.has(id), 'geometria della cronologia mancante');
  return `${labels.length} stati, annulla/ripeti funzionanti, tutte le geometrie della cronologia disponibili`;
});

await T.step('elenco progetti ed eliminazione con pulizia delle sole geometrie non più usate', async () => {
  // un secondo progetto che usa solo il cubo
  const solo = new SceneStore();
  solo.commit('x', (d) => ({ ...d, components: [comp('cubo', box.id)] }));
  await runOperation({ type: 'projectSave', id: 'prj-2', name: 'Solo cubo', state: { timeline: solo.getState().timeline, cursor: 1, settings: {} }, geometryIds: [box.id], components: 1, appVersion: 'test' }, ctx1);
  const list = (await runOperation({ type: 'projectList' }, ctx1)).data.projects as { id: string }[];
  assert(list.length === 3, `progetti ${list.map((p) => p.id)}`);
  await runOperation({ type: 'projectDelete', id: 'prj-1' }, ctx1);
  let info = (await runOperation({ type: 'projectStorage' }, ctx1)).data as { geometries: number };
  assert(info.geometries === 4, `il salvataggio automatico usa ancora 4 geometrie: ${info.geometries}`);
  await runOperation({ type: 'projectDelete', id: AUTOSAVE_ID }, ctx1);
  info = (await runOperation({ type: 'projectStorage' }, ctx1)).data as { geometries: number };
  assert(info.geometries === 1, `resta solo il cubo: ${info.geometries}`);
  return '3 progetti → eliminazioni → resta 1 geometria (usata da "Solo cubo")';
});

await T.step('progetto inesistente o danneggiato: errore esplicito', async () => {
  let msg = '';
  try {
    await runOperation({ type: 'projectLoad', id: 'non-esiste' }, ctx2);
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(/non trovato/.test(msg), msg);
  return msg;
});

T.finish('project-results.json');
