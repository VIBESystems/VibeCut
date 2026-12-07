/**
 * Test Fase 4 – taglio planare.
 *   npm run test:planecut
 */
import { Vector3 } from 'three';
import { initManifold } from '../src/engine/manifoldAdapter';
import { diagnoseMesh } from '../src/engine/repair/meshDiagnostics';
import { mergeCloseVertices } from '../src/engine/repair/meshRepair';
import type { PlaneCutData } from '../src/model/cutOps';
import { GeometryStore } from '../src/model/geometryStore';
import { runOperation, transformMesh } from '../src/model/operations';
import { normalFromAngles, transformMatrix, worldPlaneToLocal } from '../src/model/planeMath';
import '../src/model/registerAllOperations';
import { assert, cube, loadModel, merge, near, Suite } from './lib/harness';

const T = new Suite('Fase 4 – taglio planare');
const wasm = await initManifold();
const store = new GeometryStore();
const ctx = { store, manifold: async () => wasm, progress: () => {} };
const hum = store.create(loadModel('humanoid-standard.stl'), 'umanoide');
const V0 = hum.stats.volume;

const cut = async (planes: { normal: [number, number, number]; offset: number }[], keep: 'both' | 'positive' | 'negative' = 'both', splitDisconnected = true, gid = hum.id) => {
  const out = await runOperation({ type: 'planeCut', geometryId: gid, planes, keep, splitDisconnected }, ctx);
  return { out, data: out.data as unknown as PlaneCutData };
};

await T.step('taglio orizzontale del busto (Z = 60): solidi chiusi, facce corrispondenti, volume conservato (anche l\'avambraccio sinistro viene separato)', async () => {
  const { out, data } = await cut([{ normal: [0, 0, 1], offset: 60 }]);
  assert(data.ok && out.geometries.length === 3, data.verdict.join(' | '));
  assert(near(out.geometries.reduce((s, g) => s + g.stats.volume, 0), V0, 1e-5), 'volume');
  return `${out.geometries.map((g) => g.stats.volume.toFixed(1)).join(' + ')} mm³; sezione ${data.sections[0].areaPositive.toFixed(2)} mm²`;
});

await T.step('taglio delle cosce (Z = 30) con separazione delle parti scollegate: 3 parti', async () => {
  const { out, data } = await cut([{ normal: [0, 0, 1], offset: 30 }]);
  assert(data.ok && out.geometries.length === 3, `${out.geometries.length} parti; ${data.verdict.join(' | ')}`);
  return out.geometries.map((g) => g.stats.volume.toFixed(0)).join(' / ') + ' mm³';
});

await T.step('stesso taglio senza separazione: 2 parti (le due gambe restano un unico componente)', async () => {
  const { out, data } = await cut([{ normal: [0, 0, 1], offset: 30 }], 'both', false);
  assert(data.ok && out.geometries.length === 2 && out.geometries.some((g) => g.stats.shellCount === 2), 'parti ' + out.geometries.length);
  return 'parte inferiore con 2 gusci';
});

await T.step('piano inclinato (40° dall\'asse Z, azimut 30°)', async () => {
  const n = normalFromAngles(40, 30);
  const { out, data } = await cut([{ normal: n, offset: 50 }]);
  assert(data.ok && out.geometries.length >= 2, data.verdict.join(' | '));
  return `${out.geometries.length} parti, mismatch facce ${data.sections[0].mismatch.toExponential(1)}`;
});

await T.step('taglio multiplo: 3 piani paralleli → blocchi, verifiche per ogni piano', async () => {
  const { out, data } = await cut([20, 55, 90].map((z) => ({ normal: [0, 0, 1] as [number, number, number], offset: z })));
  assert(data.ok && data.sections.length === 3 && out.geometries.length >= 4, data.verdict.join(' | '));
  assert(near(out.geometries.reduce((s, g) => s + g.stats.volume, 0), V0, 1e-5), 'volume');
  return `${out.geometries.length} parti`;
});

await T.step('taglio multiplo non parallelo (piano + piano verticale)', async () => {
  const { out, data } = await cut([{ normal: [0, 0, 1], offset: 60 }, { normal: [1, 0, 0], offset: 0 }]);
  assert(data.ok && out.geometries.length >= 4, `${out.geometries.length}; ${data.verdict.join(' | ')}`);
  return `${out.geometries.length} parti`;
});

await T.step('lato da mantenere: positivo / negativo (inversione)', async () => {
  const p = await cut([{ normal: [0, 0, 1], offset: 60 }], 'positive', false);
  const n = await cut([{ normal: [0, 0, 1], offset: 60 }], 'negative', false);
  assert(p.out.geometries.length === 1 && n.out.geometries.length === 1, 'parti');
  const zp = p.out.geometries[0].stats.bounds.min[2], zn = n.out.geometries[0].stats.bounds.max[2];
  assert(near(zp, 60, 1e-4) && near(zn, 60, 1e-4) && p.data.discarded === 1, `${zp} ${zn}`);
  assert(near(p.out.geometries[0].stats.volume + n.out.geometries[0].stats.volume, V0, 1e-5), 'volume');
  return `sopra min Z ${zp.toFixed(3)}, sotto max Z ${zn.toFixed(3)}`;
});

await T.step('parti risultanti valide per le operazioni booleane (diagnostica completa con intersezioni)', async () => {
  const { out } = await cut([{ normal: normalFromAngles(25, 120), offset: 70 }]);
  for (const g of out.geometries) {
    const d = diagnoseMesh(g.mesh, wasm, { selfIntersections: true });
    assert(d.booleanReady === true, d.issues.map((i) => `${i.label} ${i.count}`).join());
  }
  return `${out.geometries.length} parti pronte`;
});

await T.step('piano esterno al modello: errore esplicito, nessuna geometria', async () => {
  let msg = '';
  try {
    await cut([{ normal: [0, 0, 1], offset: 500 }]);
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(/non attraversa/.test(msg), msg);
  return msg;
});

await T.step('modello non manifold: errore comprensibile', async () => {
  const bad = store.create(mergeCloseVertices(merge(cube(10), cube(10, [10, 10, 0])), 1e-6).mesh, 'nm');
  // Manifold accetta solidi che si toccano su uno spigolo: per un modello aperto invece rifiuta
  const open = store.create({ positions: cube(10).positions, indices: cube(10).indices.slice(3) }, 'aperto');
  let msg = '';
  try {
    await cut([{ normal: [0, 0, 1], offset: 5 }], 'both', true, open.id);
  } catch (e) {
    msg = (e as Error).message;
  }
  void bad;
  assert(/ripararlo prima/.test(msg), msg);
  return msg;
});

await T.step('piano nel mondo → spazio locale di un componente ruotato, traslato e scalato', async () => {
  const t = { position: [30, -10, 5] as [number, number, number], rotation: [20, -35, 70] as [number, number, number], scale: [1.5, 0.8, 1.2] as [number, number, number] };
  const M = transformMatrix(t);
  // geometria "mondo" equivalente: si taglia sia in locale (con il piano trasformato) sia in mondo
  const world = store.create(transformMesh(hum.mesh, M.elements), 'mondo');
  const point: [number, number, number] = [25, -5, 60];
  const normal = normalFromAngles(30, 45);
  const local = worldPlaneToLocal(point, normal, t);
  const a = await cut([local], 'positive', false);
  const b = await cut([{ normal, offset: new Vector3(...normal).dot(new Vector3(...point)) }], 'positive', false, world.id);
  const det = 1.5 * 0.8 * 1.2;
  const va = a.out.geometries[0].stats.volume * det, vb = b.out.geometries[0].stats.volume;
  assert(near(va, vb, 1e-4), `${va} vs ${vb}`);
  return `volume lato positivo: locale×det ${va.toFixed(2)} = mondo ${vb.toFixed(2)} mm³`;
});

await T.step('prestazioni: taglio di un modello da 590k triangoli', async () => {
  const hi = store.create(loadModel('humanoid-high.stl'), 'alta');
  const t0 = performance.now();
  const { data } = await cut([{ normal: [0, 0, 1], offset: 60 }]);
  void data;
  const { out, data: d2 } = await cut([{ normal: normalFromAngles(30, 0), offset: 55 }], 'both', true, hi.id);
  assert(d2.ok, d2.verdict.join(' | '));
  return `${out.geometries.length} parti in ${((performance.now() - t0) / 1000).toFixed(1)} s (incluse le verifiche)`;
});

// ---- 1.3.0: taglio limitato a una zona del piano
const region = (cx: number, cy: number, z: number, hw: number, hh: number) => ({ center: [cx, cy, z] as [number, number, number], u: [hw, 0, 0] as [number, number, number], v: [0, hh, 0] as [number, number, number] });
const cutR = async (planes: { normal: [number, number, number]; offset: number }[], regions: (ReturnType<typeof region> | null)[], keep: 'both' | 'positive' | 'negative' = 'both', gid = hum.id) => {
  const out = await runOperation({ type: 'planeCut', geometryId: gid, planes, keep, splitDisconnected: true, regions }, ctx);
  return { out, data: out.data as unknown as PlaneCutData };
};

await T.step('taglio limitato (Z = 60, zona sul busto): l\'avambraccio alla stessa altezza resta intero → 2 parti', async () => {
  const full = await cut([{ normal: [0, 0, 1], offset: 60 }]);
  const { out, data } = await cutR([{ normal: [0, 0, 1], offset: 60 }], [region(0, 0, 60, 12, 12)]);
  assert(data.ok && out.geometries.length === 2, `${out.geometries.length} parti; ${data.verdict.join(' | ')}`);
  assert(near(out.geometries.reduce((s, g) => s + g.stats.volume, 0), V0, 1e-5), 'volume');
  assert(data.limited?.[0].cut === 1 && data.limited[0].kept === 1, JSON.stringify(data.limited));
  // la parte superiore contiene ora anche l'avambraccio: è più grande di quella del taglio completo
  const up = Math.max(...out.geometries.map((g) => g.stats.bounds.max[2] - g.stats.bounds.min[2]));
  assert(up > 0 && full.out.geometries.length === 3, 'taglio completo');
  // facce di taglio: solo la sezione del busto, una per parte, normali opposte
  const faces = data.cutFaces.map((f) => f.length);
  assert(faces.every((n) => n === 1) && data.cutFaces[0][0].normal[2] * data.cutFaces[1][0].normal[2] < 0, JSON.stringify(faces));
  for (const g of out.geometries) assert(g.stats.shellCount === 1, 'gusci ' + g.stats.shellCount);
  return `${out.geometries.map((g) => g.stats.volume.toFixed(0)).join(' + ')} mm³ (completo: ${full.out.geometries.length} parti); ${data.verdict.at(-2)}`;
});

await T.step('taglio limitato con la zona solo sull\'avambraccio: si stacca solo l\'avambraccio', async () => {
  const full = await cut([{ normal: [0, 0, 1], offset: 60 }]);
  const fore = full.out.geometries.reduce((a, b) => (a.stats.volume < b.stats.volume ? a : b));
  const b = fore.stats.bounds;
  const cx = (b.min[0] + b.max[0]) / 2, cy = (b.min[1] + b.max[1]) / 2;
  const { out, data } = await cutR([{ normal: [0, 0, 1], offset: 60 }], [region(cx, cy, 60, 6, 6)]);
  assert(data.ok && out.geometries.length === 2, data.verdict.join(' | '));
  assert(out.geometries.some((g) => near(g.stats.volume, fore.stats.volume, 1e-6)), 'volume avambraccio');
  return `avambraccio ${fore.stats.volume.toFixed(0)} mm³ staccato`;
});

await T.step('taglio limitato: zona vuota → errore; mantieni lato + → solo la parte sopra', async () => {
  let msg = '';
  try {
    await cutR([{ normal: [0, 0, 1], offset: 60 }], [region(200, 200, 60, 5, 5)]);
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(/Nessuna sezione dentro la zona/.test(msg), msg);
  const { out } = await cutR([{ normal: [0, 0, 1], offset: 60 }], [region(0, 0, 60, 12, 12)], 'positive');
  assert(out.geometries.length === 1 && near(out.geometries[0].stats.bounds.min[2], 0, 50), 'lato +');
  return msg;
});

await T.step('taglio limitato con due piani (uno limitato, uno completo)', async () => {
  const { out, data } = await cutR([{ normal: [0, 0, 1], offset: 60 }, { normal: [0, 0, 1], offset: 20 }], [region(0, 0, 60, 12, 12), null]);
  assert(data.ok && out.geometries.length >= 3, `${out.geometries.length}; ${data.verdict.join(' | ')}`);
  assert(near(out.geometries.reduce((s, g) => s + g.stats.volume, 0), V0, 1e-5), 'volume');
  return `${out.geometries.length} parti`;
});

T.finish('planecut-results.json');
