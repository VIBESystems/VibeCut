/**
 * Test Fase 6 – incastri.
 *   npm run test:connectors
 */
import { BufferAttribute, BufferGeometry } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { ConnectorParams } from '../src/engine/connectors';
import { extensionProfile, footprintRadius } from '../src/engine/connectors';
import { autoLayout, autoPlace, clearanceAt } from '../src/engine/connectorPlacement';
import { makeFitTest } from '../src/app/tools/connectorFit';
import { initManifold } from '../src/engine/manifoldAdapter';
import type { IndexedMesh, Vec3 } from '../src/engine/types';
import type { ConnectorData } from '../src/model/connectorOps';
import type { PlaneCutData } from '../src/model/cutOps';
import { GeometryStore, type GeometryRecord } from '../src/model/geometryStore';
import { runOperation } from '../src/model/operations';
import '../src/model/registerAllOperations';
import type { SurfaceCutData } from '../src/model/surfaceCutOps';
import { densifyPath } from '../src/path/pathOps';
import { circleAt, shapePath } from '../src/path/pathShapes';
import { createSurfaceQuery } from '../src/path/surfaceQuery';
import { TEST_CASES } from '../src/testing/testCases';
import { assert, loadModel, near, Suite } from './lib/harness';

const T = new Suite('Fase 6 – incastri');
const wasm = await initManifold();
const store = new GeometryStore();
const ctx = { store, manifold: async () => wasm, progress: () => {} };

const base: ConnectorParams = { shape: 'cylinder', mode: 'malefemale', diameter: 2.5, tipDiameter: 1.5, width: 3, depth: 2, sides: 6, height: 4, baseDepth: 3, tolerance: 0.15, depthTolerance: 0.3, chamfer: 0.3, rotation: 0 };
const toMan = (m: IndexedMesh) => {
  const mesh = new wasm.Mesh({ numProp: 3, vertProperties: new Float32Array(m.positions), triVerts: new Uint32Array(m.indices) });
  mesh.merge();
  return new wasm.Manifold(mesh);
};
/** Volume di compenetrazione tra due solidi (verifica indipendente dell'assemblaggio). */
const overlap = (a: IndexedMesh, b: IndexedMesh) => {
  const A = toMan(a), B = toMan(b);
  const I = A.intersect(B);
  const v = I.volume();
  [A, B, I].forEach((x: { delete(): void }) => x.delete());
  return v;
};
const conn = async (ga: GeometryRecord, gb: GeometryRecord, placements: { point: Vec3; axis: Vec3 }[], params: ConnectorParams) => {
  try {
    const out = await runOperation({ type: 'connectors', geometryA: ga.id, geometryB: gb.id, placements, params }, ctx);
    return { ok: true as const, out, data: out.data as unknown as ConnectorData };
  } catch (e) {
    return { ok: false as const, message: (e as Error).message };
  }
};

// --- parti da un taglio lungo la superficie (spalla): faccia di taglio NON planare
const hum = store.create(loadModel('humanoid-standard.stl'), 'umanoide');
const g = new BufferGeometry();
g.setAttribute('position', new BufferAttribute(hum.mesh.positions as Float32Array, 3));
g.setIndex(new BufferAttribute(hum.mesh.indices, 1));
const bvh = MeshBVH.deserialize({ version: 1, roots: hum.bvhRoots, index: hum.mesh.indices, indirectBuffer: null } as never, g, { setIndex: false });
const q = createSurfaceQuery(g, bvh);
const sc = await runOperation({ type: 'surfaceCut', geometryId: hum.id, path: densifyPath(TEST_CASES[0].buildControlPoints(q), true, q), checkSelfIntersections: false }, ctx);
const scData = sc.data as unknown as SurfaceCutData;
// A = parte principale (busto), B = braccio staccato; asse da A verso B
const [arm, body] = sc.geometries;
const armFace = { positions: scData.cutFace.positions, indices: scData.cutFace.indices };
const axisAB = scData.cutFace.normal; // dalla principale alla staccata

await T.step('posizionamento automatico sulla faccia di taglio della spalla (non planare)', () => {
  const r = autoPlace(armFace, axisAB, 3, 1 + footprintRadius(base), 2 * footprintRadius(base) + 0.4);
  assert(r.points.length === 3 && r.clearance.every((c) => c >= 1 + footprintRadius(base)), JSON.stringify(r));
  return `3 punti, distanza dal bordo ${r.clearance.map((c) => c.toFixed(2)).join(' / ')} mm`;
});

await T.step('maschio/femmina cilindrici sulla spalla: A ∪ perni, B − sedi, assemblaggio senza compenetrazione', async () => {
  const pts = autoPlace(armFace, axisAB, 2, 1 + footprintRadius(base), 2 * footprintRadius(base) + 0.4).points;
  const r = await conn(body, arm, pts.map((p) => ({ point: p, axis: axisAB })), base);
  assert(r.ok, r.ok ? '' : r.message);
  const [a2, b2] = r.out.geometries;
  const ov = overlap(a2.mesh, b2.mesh);
  assert(ov < 1e-3, `compenetrazione ${ov}`);
  assert(r.data.volumes.aAfter > r.data.volumes.aBefore && r.data.volumes.bAfter < r.data.volumes.bBefore, 'volumi');
  assert(r.data.analyses.every((d) => d.topology.closed && d.manifold.ok), 'parti non valide');
  return `A +${(r.data.volumes.aAfter - r.data.volumes.aBefore).toFixed(2)} mm³, B −${(r.data.volumes.bBefore - r.data.volumes.bAfter).toFixed(2)} mm³, compenetrazione ${ov.toExponential(1)} mm³`;
});

await T.step('1.2.2 – posizionamento automatico con verifica d\'ingombro: sedi e radici dentro il pezzo (perni lunghi sulla spalla)', async () => {
  const rec = (r: GeometryRecord) => {
    const gg = new BufferGeometry();
    gg.setAttribute('position', new BufferAttribute(r.mesh.positions as Float32Array, 3));
    gg.setIndex(new BufferAttribute(r.mesh.indices, 1));
    return MeshBVH.deserialize({ version: 1, roots: r.bvhRoots, index: r.mesh.indices, indirectBuffer: null } as never, gg, { setIndex: false });
  };
  const out: string[] = [];
  for (const [d, h, b] of [[2.5, 8, 6], [3, 9, 6]]) {
    const pp: ConnectorParams = { ...base, diameter: d, height: h, baseDepth: b };
    const f = makeFitTest(rec(body), rec(arm), pp);
    const o = { count: 3 as const, minClearance: 1 + footprintRadius(pp), minSpacing: 2 * footprintRadius(pp) + 0.4 };
    let t = performance.now();
    const plain = autoLayout(armFace, axisAB, o);
    const msPlain = performance.now() - t;
    t = performance.now();
    const checked = autoLayout(armFace, axisAB, { ...o, fits: (p) => f(p, axisAB) });
    const msChecked = performance.now() - t;
    const r1 = await conn(body, arm, plain.points.map((p) => ({ point: p, axis: axisAB })), pp);
    assert(checked.points.length > 0, checked.warnings.join(' '));
    const r2 = await conn(body, arm, checked.points.map((p) => ({ point: p, axis: axisAB })), pp);
    assert(r2.ok, r2.ok ? '' : r2.message);
    out.push(`Ø${d}×${h + b} mm: senza verifica ${r1.ok ? 'accettati' : 'rifiutati'}, con verifica ${checked.points.length} accettati (${msPlain.toFixed(0)} → ${msChecked.toFixed(0)} ms)`);
  }
  return out.join(' · ');
});

await T.step('1.6.0 – prolungamento: il braccio staccato si prolunga nel busto con la forma della faccia di taglio', async () => {
  // A = braccio (parte staccata) col perno, B = busto; asse dal braccio verso il busto
  const axis = scData.cutFace.normal.map((v) => -v) as Vec3;
  const prof = extensionProfile(scData.cutFace.positions, scData.cutFace.indices, axis)!;
  assert(!!prof && prof.profile.length === 1 && prof.profile[0].length > 20, 'profilo');
  const p: ConnectorParams = { ...base, shape: 'extension', height: 3, inset: 1.5, taper: 20, taperStart: 40, profile: prof.profile, profileZ: prof.profileZ };
  const r = await conn(arm, body, [{ point: prof.point, axis }], p);
  assert(r.ok, r.ok ? '' : r.message);
  const [a2, b2] = r.out.geometries;
  const ov = overlap(a2.mesh, b2.mesh);
  assert(ov < 1e-3, `compenetrazione ${ov}`);
  const pin = r.data.volumes.aAfter - r.data.volumes.aBefore, hole = r.data.volumes.bBefore - r.data.volumes.bAfter;
  assert(pin > 0 && hole > pin, `perno ${pin} sede ${hole}`);
  assert(r.data.analyses.every((d) => d.topology.closed && d.manifold.ok), 'parti non valide');
  // senza rastremazione il perno è più grande; con rientro eccessivo errore esplicito
  const r0 = await conn(arm, body, [{ point: prof.point, axis }], { ...p, taper: 0 });
  assert(r0.ok && r0.data.volumes.aAfter - r0.data.volumes.aBefore > pin, 'rastremazione senza effetto');
  const rBad = await conn(arm, body, [{ point: prof.point, axis }], { ...p, inset: 50 });
  assert(!rBad.ok && /rientro/.test(rBad.message), rBad.ok ? 'accettato' : rBad.message);
  return `profilo ${prof.profile[0].length} punti, faccia profonda ${(prof.profileZ[1] - prof.profileZ[0]).toFixed(2)} mm · perno +${pin.toFixed(1)} mm³, sede −${hole.toFixed(1)} mm³, compenetrazione ${ov.toExponential(1)}`;
});

await T.step('1.7.0 – occhio tagliato con fondo piatto: prolungamento con la forma del contorno, faccia piana', async () => {
  const hit = q.raycast([0, -200, 105], [0, 1, 0])!;
  const sh = circleAt(hit.position, 4, q, [0, -1, 0])!;
  const path = densifyPath(shapePath(sh, q)!, true, q);
  const out: string[] = [];
  for (const flatBottom of [true, false]) {
    const cut = await runOperation({ type: 'surfaceCut', geometryId: hum.id, path, checkSelfIntersections: true, flatBottom }, ctx);
    const d = cut.data as unknown as SurfaceCutData;
    const [eye, head] = cut.geometries;
    if (flatBottom) assert(!!d.report.flatCap?.applied, 'fondo piatto non applicato');
    const axis = d.cutFace.normal.map((v) => -v) as Vec3; // dall'occhio verso la testa
    const prof = extensionProfile(d.cutFace.positions, d.cutFace.indices, axis)!;
    assert(!!prof && prof.profile.length === 1, 'profilo');
    const p: ConnectorParams = { ...base, shape: 'extension', height: 2, inset: 0.6, taper: 20, taperStart: 40, tolerance: 0.1, profile: prof.profile, profileZ: prof.profileZ };
    const r = await conn(eye, head, [{ point: prof.point, axis }], p);
    if (flatBottom) assert(r.ok, r.ok ? '' : r.message);
    if (r.ok) {
      assert(overlap(r.out.geometries[0].mesh, r.out.geometries[1].mesh) < 1e-3, 'compenetrazione');
      assert(r.data.analyses.every((a) => a.topology.closed && a.manifold.ok), 'parti non valide');
    }
    out.push(`${flatBottom ? 'fondo piatto' : 'membrana'}: faccia profonda ${(prof.profileZ[1] - prof.profileZ[0]).toFixed(2)} mm, ${r.ok ? `perno +${(r.data.volumes.aAfter - r.data.volumes.aBefore).toFixed(1)} mm³` : 'rifiutato: ' + r.message.slice(0, 80)}`);
  }
  return out.join(' · ');
});

// --- blocco tagliato con un piano: faccia planare ampia, per forme e parametri
const blockM = wasm.Manifold.cube([40, 30, 24], false);
const bm = blockM.getMesh();
const block = store.create({ positions: new Float32Array(bm.vertProperties), indices: new Uint32Array(bm.triVerts) }, 'blocco');
blockM.delete();
const pc = await runOperation({ type: 'planeCut', geometryId: block.id, planes: [{ normal: [0, 0, 1], offset: 12 }], keep: 'both', splitDisconnected: false }, ctx);
const pcData = pc.data as unknown as PlaneCutData;
const lowIdx = pcData.pieces[0].sides[0] < 0 ? 0 : 1;
const low = pc.geometries[lowIdx], high = pc.geometries[1 - lowIdx];
const lowFace = pcData.cutFaces[lowIdx][0];

await T.step('faccia di taglio planare registrata con normale verso la parte compagna', () => {
  assert(near(lowFace.area, 40 * 30, 1e-6) && near(lowFace.normal[2], 1), JSON.stringify(lowFace.normal));
  return `area ${lowFace.area} mm², normale ${lowFace.normal.join(',')}`;
});

const shapeCase = async (label: string, params: ConnectorParams, expectHoleVol?: number) => {
  const pts = autoPlace(lowFace, lowFace.normal, 4, 2 + footprintRadius(params), 2 * footprintRadius(params) + 1).points;
  const r = await conn(low, high, pts.map((p) => ({ point: p, axis: lowFace.normal })), params);
  assert(r.ok, r.ok ? '' : r.message);
  const ov = overlap(r.out.geometries[0].mesh, r.out.geometries[1].mesh);
  assert(ov < 1e-3, `compenetrazione ${ov}`);
  const holeVol = (r.data.volumes.bBefore - r.data.volumes.bAfter) / pts.length;
  if (expectHoleVol !== undefined) assert(near(holeVol, expectHoleVol, 0.03), `${label}: volume sede ${holeVol} atteso ${expectHoleVol}`);
  return `${label}: ${pts.length} incastri, sede ${holeVol.toFixed(2)} mm³ ciascuna, compenetrazione ${ov.toExponential(1)}`;
};
const cylHole = (d: number, tol: number, h: number) => Math.PI * (d / 2 + tol) ** 2 * h;

await T.step('cilindro senza smussi: volume della sede = π(r+tol)²·(h+tolP) (±3%)', () =>
  shapeCase('cilindro', { ...base, diameter: 4, chamfer: 0 }, cylHole(4, 0.15, 4 + 0.3)),
);
await T.step('cono', () => shapeCase('cono', { ...base, shape: 'cone', diameter: 4, tipDiameter: 2.4, chamfer: 0.2 }));
await T.step('rettangolare ruotato di 30°', () => shapeCase('rettangolo', { ...base, shape: 'rect', width: 5, depth: 3, rotation: 30, chamfer: 0.3 }));
await T.step('poligonale (esagono) — perno personalizzato', () => shapeCase('esagono', { ...base, shape: 'polygon', sides: 6, diameter: 4, chamfer: 0.2 }));
await T.step('1.9.0 – perno a D (non ruota): sede = segmento circolare + gioco (±3%), anche rastremato e separato', async () => {
  // senza smusso: sezione = cerchio di raggio R=r+tol tagliato dal piatto a x = R − r/2 (r nominale)
  const R = 2 + 0.15, cut = 0.5 * 2;
  const seg = R * R * Math.acos((R - cut) / R) - (R - cut) * Math.sqrt(2 * R * cut - cut * cut);
  const exp = (Math.PI * R * R - seg) * (4 + 0.3);
  const out = [await shapeCase('perno a D', { ...base, shape: 'dkey', diameter: 4, chamfer: 0, rotation: 30 }, exp)];
  out.push(await shapeCase('perno a D rastremato', { ...base, shape: 'dkey', diameter: 4, chamfer: 0.2, taper: 20 }));
  out.push(await shapeCase('perno a D separato', { ...base, shape: 'dkey', mode: 'dowel', diameter: 4, chamfer: 0.2 }));
  return out.join(' · ');
});

await T.step('1.11.0 – perno a L (non ruota): sede = L allargata del gioco (±3%), anche rastremato, smussato e separato', async () => {
  // L di lato 2h con braccia t, allargata di g: (2h+2g)² − (2h−t)²
  const h = 2, t = 0.4 * 4, g = 0.15;
  const exp = ((2 * h + 2 * g) ** 2 - (2 * h - t) ** 2) * (4 + 0.3);
  const out = [await shapeCase('perno a L', { ...base, shape: 'lkey', diameter: 4, chamfer: 0, rotation: 30 }, exp)];
  out.push(await shapeCase('perno a L rastremato e smussato', { ...base, shape: 'lkey', diameter: 4, chamfer: 0.2, taper: 20 }));
  out.push(await shapeCase('perno a L separato', { ...base, shape: 'lkey', mode: 'dowel', diameter: 4, chamfer: 0.2 }));
  return out.join(' · ');
});

// rastremazione: sezione piena fino a metà altezza, poi restringimento lineare fino all'80% in punta;
// la sede segue lo stesso profilo + gioco (oltre la punta resta la sezione della punta)
const frustum = (h: number, R: number, r: number) => (Math.PI * h * (R * R + R * r + r * r)) / 3;
await T.step('perno rastremato (−20% dalla metà): volume della sede = profilo + gioco (±3%)', () =>
  shapeCase('cilindro rastremato', { ...base, diameter: 4, chamfer: 0, taper: 20, taperStart: 50 }, Math.PI * 2.15 ** 2 * 2 + frustum(2, 2.15, 1.75) + Math.PI * 1.75 ** 2 * 0.3),
);
await T.step('rastremazione: perno e sede più piccoli di quelli dritti, gioco costante', async () => {
  const pts = [{ point: [20, 15, 12] as Vec3, axis: [0, 0, 1] as Vec3 }];
  const r0 = await conn(low, high, pts, { ...base, diameter: 4 });
  const r1 = await conn(low, high, pts, { ...base, diameter: 4, taper: 25, taperStart: 30 });
  assert(r0.ok && r1.ok, r1.ok ? 'errore' : r1.message);
  const pin0 = r0.data.volumes.aAfter - r0.data.volumes.aBefore, pin1 = r1.data.volumes.aAfter - r1.data.volumes.aBefore;
  const hole0 = r0.data.volumes.bBefore - r0.data.volumes.bAfter, hole1 = r1.data.volumes.bBefore - r1.data.volumes.bAfter;
  assert(pin1 < pin0 && hole1 < hole0 && hole1 > pin1, `${pin0} ${pin1} ${hole0} ${hole1}`);
  return `perno ${pin0.toFixed(2)} → ${pin1.toFixed(2)} mm³, sede ${hole0.toFixed(2)} → ${hole1.toFixed(2)} mm³`;
});
await T.step('rastremazione su rettangolo ed esagono, e con perno separato', async () => {
  const out = [
    await shapeCase('rettangolo rastremato', { ...base, shape: 'rect', width: 5, depth: 3, rotation: 30, taper: 20, taperStart: 40 }),
    await shapeCase('esagono rastremato', { ...base, shape: 'polygon', sides: 6, diameter: 4, taper: 15 }),
  ];
  const p = { ...base, mode: 'dowel' as const, diameter: 3, taper: 20 };
  const pts = autoPlace(lowFace, lowFace.normal, 2, 2 + footprintRadius(p), 2 * footprintRadius(p) + 1).points;
  const r = await conn(low, high, pts.map((x) => ({ point: x, axis: lowFace.normal })), p);
  assert(r.ok, r.ok ? '' : r.message);
  const [a2, b2, ...dw] = r.out.geometries;
  let ov = overlap(a2.mesh, b2.mesh);
  for (const d of dw) ov += overlap(d.mesh, a2.mesh) + overlap(d.mesh, b2.mesh);
  assert(ov < 3e-3, `compenetrazione ${ov}`);
  return `${out.join(' · ')} · perni separati rastremati: compenetrazione ${ov.toExponential(1)}`;
});
await T.step('rastremazione fuori intervallo rifiutata', async () => {
  const r = await conn(low, high, [{ point: [20, 15, 12], axis: [0, 0, 1] }], { ...base, taper: 80 });
  assert(!r.ok && /rastremazione/.test(r.message), r.ok ? 'accettata' : r.message);
  return r.message;
});

await T.step('tolleranze diverse (resina 0,05 mm / FDM 0,25 mm): sede più grande con gioco maggiore', async () => {
  const pts = [{ point: [20, 15, 12] as Vec3, axis: [0, 0, 1] as Vec3 }];
  const r1 = await conn(low, high, pts, { ...base, diameter: 4, chamfer: 0, tolerance: 0.05 });
  const r2 = await conn(low, high, pts, { ...base, diameter: 4, chamfer: 0, tolerance: 0.25 });
  assert(r1.ok && r2.ok, 'errore');
  const h1 = r1.data.volumes.bBefore - r1.data.volumes.bAfter, h2 = r2.data.volumes.bBefore - r2.data.volumes.bAfter;
  assert(near(h1, cylHole(4, 0.05, 4.3), 0.03) && near(h2, cylHole(4, 0.25, 4.3), 0.03), `${h1} ${h2}`);
  return `sede ${h1.toFixed(2)} vs ${h2.toFixed(2)} mm³`;
});

await T.step('smussi: punta del perno più piccola, imbocco della sede più largo', async () => {
  const pts = [{ point: [20, 15, 12] as Vec3, axis: [0, 0, 1] as Vec3 }];
  const r0 = await conn(low, high, pts, { ...base, diameter: 4, chamfer: 0 });
  const r1 = await conn(low, high, pts, { ...base, diameter: 4, chamfer: 0.5 });
  assert(r0.ok && r1.ok, 'errore');
  const pin0 = r0.data.volumes.aAfter - r0.data.volumes.aBefore, pin1 = r1.data.volumes.aAfter - r1.data.volumes.aBefore;
  const hole0 = r0.data.volumes.bBefore - r0.data.volumes.bAfter, hole1 = r1.data.volumes.bBefore - r1.data.volumes.bAfter;
  assert(pin1 < pin0 && hole1 > hole0, `${pin0} ${pin1} ${hole0} ${hole1}`);
  return `perno ${pin0.toFixed(2)} → ${pin1.toFixed(2)} mm³, sede ${hole0.toFixed(2)} → ${hole1.toFixed(2)} mm³`;
});

await T.step('perni separati (3): sedi in entrambe le parti, perni indipendenti senza compenetrazione', async () => {
  const p = { ...base, mode: 'dowel' as const, diameter: 3 };
  const pts = autoPlace(lowFace, lowFace.normal, 3, 2 + footprintRadius(p), 2 * footprintRadius(p) + 1).points;
  const r = await conn(low, high, pts.map((x) => ({ point: x, axis: lowFace.normal })), p);
  assert(r.ok && r.out.geometries.length === 5 && r.data.dowelCount === 3, r.ok ? `${r.out.geometries.length}` : r.message);
  const [a2, b2, ...dw] = r.out.geometries;
  let ov = overlap(a2.mesh, b2.mesh);
  for (const d of dw) ov += overlap(d.mesh, a2.mesh) + overlap(d.mesh, b2.mesh);
  assert(ov < 3e-3 && r.data.volumes.aAfter < r.data.volumes.aBefore, `compenetrazione ${ov}`);
  return `3 perni da ${(r.data.volumes.dowels / 3).toFixed(2)} mm³, compenetrazione totale ${ov.toExponential(1)}`;
});

await T.step('sede che sfonda una parete sottile: incastro rifiutato con motivo', async () => {
  const thin = await runOperation({ type: 'planeCut', geometryId: block.id, planes: [{ normal: [0, 0, 1], offset: 21 }], keep: 'both', splitDisconnected: false }, ctx);
  const d = thin.data as unknown as PlaneCutData;
  const lo = d.pieces[0].sides[0] < 0 ? 0 : 1;
  const r = await conn(thin.geometries[lo], thin.geometries[1 - lo], [{ point: [20, 15, 21], axis: [0, 0, 1] }], { ...base, diameter: 4, height: 5 });
  assert(!r.ok && /esce dalla parte B/.test(r.message), r.ok ? 'accettato!' : r.message);
  return r.message.slice(0, 140);
});

await T.step('incastro troppo vicino al bordo: rifiutato (sede che esce lateralmente)', async () => {
  const r = await conn(low, high, [{ point: [1, 15, 12], axis: [0, 0, 1] }], { ...base, diameter: 4 });
  assert(!r.ok && /esce/.test(r.message), r.ok ? 'accettato!' : r.message);
  return r.message.slice(0, 120);
});

await T.step('incastri troppo vicini tra loro: rifiutati', async () => {
  const r = await conn(low, high, [{ point: [20, 15, 12], axis: [0, 0, 1] }, { point: [22, 15, 12], axis: [0, 0, 1] }], { ...base, diameter: 4 });
  assert(!r.ok && /troppo vicini/.test(r.message), r.ok ? 'accettato!' : r.message);
  return r.message.slice(0, 120);
});

await T.step('faccia troppo piccola per la distanza dai bordi: nessun punto e avviso', () => {
  const r = autoPlace(lowFace, lowFace.normal, 2, 25, 5);
  assert(r.points.length === 0 && r.warnings.length === 1, JSON.stringify(r.warnings));
  return r.warnings[0].slice(0, 100);
});

await T.step('clic fuori dalla faccia di taglio: rifiutato anche se la proiezione cade dentro il contorno', () => {
  const on = clearanceAt(lowFace, lowFace.normal, [20, 15, 12]);
  const below = clearanceAt(lowFace, lowFace.normal, [20, 15, 3]);
  assert(on > 10 && below === 0, `${on} ${below}`);
  return `sulla faccia: bordo ${on.toFixed(1)} mm; 9 mm sotto: 0`;
});

await T.step('parametri non validi: errore esplicito', async () => {
  const r = await conn(low, high, [{ point: [20, 15, 12], axis: [0, 0, 1] }], { ...base, shape: 'cone', diameter: 3, tipDiameter: 4 });
  assert(!r.ok && /cono/.test(r.message), r.ok ? 'accettato!' : r.message);
  return r.message;
});

await T.step('1.2.0 – disposizione automatica su un taglio verticale: perni orizzontali, allineati e numero in base alla faccia', async () => {
  // barra 80 (X) × 20 (Y) × 30 (Z) tagliata da un piano verticale (normale X) → faccia 20 × 30 nel piano YZ
  const bM = wasm.Manifold.cube([80, 20, 30], false);
  const mm = bM.getMesh();
  const b = store.create({ positions: new Float32Array(mm.vertProperties), indices: new Uint32Array(mm.triVerts) }, 'barra');
  bM.delete();
  const cut = await runOperation({ type: 'planeCut', geometryId: b.id, planes: [{ normal: [1, 0, 0], offset: 40 }], keep: 'both', splitDisconnected: false }, ctx);
  const d = cut.data as unknown as PlaneCutData;
  const face = d.cutFaces[0][0];
  assert(Math.abs(Math.abs(face.normal[0]) - 1) < 1e-9, `normale ${face.normal}`);
  const fr = footprintRadius(base);
  const opt = { minClearance: 1 + fr, minSpacing: 2 * fr + 0.4 };
  const auto = autoLayout(face, face.normal, { count: 'auto', ...opt });
  const vert = autoLayout(face, face.normal, { count: 2, direction: [0, 0, 1], ...opt });
  const hor = autoLayout(face, face.normal, { count: 2, direction: [0, 1, 0], ...opt });
  const spread = (pts: Vec3[], k: number) => Math.max(...pts.map((p) => p[k])) - Math.min(...pts.map((p) => p[k]));
  // automatico: lungo il lato più lungo (Z, 30 mm) · verticale: in Z · orizzontale: in Y
  assert(auto.count >= 2 && spread(auto.points, 2) > 10 && spread(auto.points, 1) < 1.5, `auto ${JSON.stringify(auto.points)}`);
  assert(spread(vert.points, 2) > 10 && spread(vert.points, 1) < 1.5, `verticale ${JSON.stringify(vert.points)}`);
  assert(spread(hor.points, 1) > 6 && spread(hor.points, 2) < 1.5, `orizzontale ${JSON.stringify(hor.points)}`);
  assert([...auto.points, ...vert.points, ...hor.points].every((p) => Math.abs(p[0] - 40) < 1e-6), 'punti sulla faccia');
  // i perni si creano davvero lungo X (asse = normale della faccia)
  const [ga, gb] = cut.geometries;
  const r = await runOperation({ type: 'connectors', geometryA: ga.id, geometryB: gb.id, placements: hor.points.map((p) => ({ point: p, axis: face.normal })), params: base }, ctx);
  const cd = r.data as unknown as ConnectorData;
  assert(cd.checks.every((c) => c.ok), 'verifiche');
  return `auto: ${auto.count} perni (lunghezza utile ${auto.usableLength.toFixed(1)} mm) · verticale ΔZ ${spread(vert.points, 2).toFixed(1)} · orizzontale ΔY ${spread(hor.points, 1).toFixed(1)} · ${cd.checks.length} perni orizzontali (asse X) creati e verificati`;
});

T.finish('connector-results.json');
