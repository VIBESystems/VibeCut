/**
 * Test 1.9.0 – taglio a stampo (contorno estruso + booleane).
 *   npm run test:moldcut
 */
import { BufferAttribute, BufferGeometry } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { ConnectorParams } from '../src/engine/connectors';
import { initManifold } from '../src/engine/manifoldAdapter';
import type { IndexedMesh, SurfacePoint, Vec3 } from '../src/engine/types';
import type { ConnectorData } from '../src/model/connectorOps';
import { GeometryStore, type GeometryRecord } from '../src/model/geometryStore';
import type { MoldCutData } from '../src/model/moldCutOps';
import { runOperation } from '../src/model/operations';
import '../src/model/registerAllOperations';
import { densifyPath } from '../src/path/pathOps';
import { circleAt, rotateShape, shapePath, snapToRim } from '../src/path/pathShapes';
import { createSurfaceQuery, type SurfaceQuery } from '../src/path/surfaceQuery';
import { assert, cube, loadModel, merge, Suite } from './lib/harness';
import type { MoldCutParams } from '../src/engine/moldCut';
import { pinParams, pinPlacements } from '../src/app/tools/moldPins';

const T = new Suite('1.9.0 – taglio a stampo');
const wasm = await initManifold();
const store = new GeometryStore();
const ctx = { store, manifold: async () => wasm, progress: () => {} };

const queryOf = (rec: GeometryRecord): SurfaceQuery => {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(rec.mesh.positions as Float32Array, 3));
  g.setIndex(new BufferAttribute(rec.mesh.indices, 1));
  const bvh = MeshBVH.deserialize({ version: 1, roots: rec.bvhRoots, index: rec.mesh.indices, indirectBuffer: null } as never, g, { setIndex: false });
  return createSurfaceQuery(g, bvh);
};
const toMan = (m: IndexedMesh) => {
  const mesh = new wasm.Mesh({ numProp: 3, vertProperties: new Float32Array(m.positions), triVerts: new Uint32Array(m.indices) });
  mesh.merge();
  return new wasm.Manifold(mesh);
};
const overlap = (a: IndexedMesh, b: IndexedMesh) => {
  const A = toMan(a), B = toMan(b), I = A.intersect(B);
  const v = I.volume();
  [A, B, I].forEach((x: { delete(): void }) => x.delete());
  return v;
};
async function mold(rec: GeometryRecord, params: MoldCutParams) {
  try {
    const out = await runOperation({ type: 'moldCut', geometryId: rec.id, params }, ctx);
    return { ok: true as const, out, data: out.data as unknown as MoldCutData };
  } catch (e) {
    return { ok: false as const, message: (e as Error).message };
  }
}
const pos = (pts: SurfacePoint[]) => pts.map((p) => p.position);
const solid = (d: MoldCutData['analyses'][number]) => d.topology.closed && d.manifold.ok;

const std = store.create(loadModel('humanoid-standard.stl'), 'standard');
const qStd = queryOf(std);
const headHit = qStd.raycast([0, -200, 105], [0, 1, 0])!;

await T.step('occhio (cerchio) con gioco, svasatura e smusso: pezzo + sede, solidi, senza compenetrazione', async () => {
  const s = circleAt(headHit.position, 4, qStd, [0, -1, 0])!;
  const outline = pos(shapePath(s, qStd)!);
  const dir: Vec3 = [-s.normal[0], -s.normal[1], -s.normal[2]];
  const r = await mold(std, { outline, direction: dir, depth: 1.5, taper: 10, bevel: 0.5, gap: 0.15 });
  assert(r.ok, r.ok ? '' : r.message);
  assert(r.data.analyses.every(solid) && r.out.geometries.length === 2, 'parti non valide');
  const [piece, rest] = r.out.geometries;
  const ov = overlap(piece.mesh, rest.mesh);
  assert(ov < 1e-4, `compenetrazione ${ov}`);
  const v = r.data.volumes;
  assert(v.removedByGap > 0 && v.parts[0] > 5, `volumi ${JSON.stringify(v)}`);
  assert(!!r.data.cutFace && r.data.cutFace.area > 5, 'fondo');
  // la faccia di taglio sta sulla superficie di ENTRAMBE le parti (riconoscimento della coppia negli Incastri)
  const cf = r.data.cutFace!;
  const tol = Math.sqrt(cf.area) * 0.01 + 1e-3;
  for (const g of [piece, rest]) {
    const q = queryOf(g);
    for (let i = 0; i < cf.positions.length; i += 3) {
      const h = q.closestPoint([cf.positions[i], cf.positions[i + 1], cf.positions[i + 2]]);
      assert(!!h && Math.hypot(h.position[0] - cf.positions[i], h.position[1] - cf.positions[i + 1], h.position[2] - cf.positions[i + 2]) <= tol, `vertice ${i / 3} della faccia fuori dalla superficie di ${g === piece ? 'pezzo' : 'sede'}`);
    }
  }
  // senza gioco: pezzo + resto = modello
  const r0 = await mold(std, { outline, direction: dir, depth: 1.5, taper: 0, bevel: 0, gap: 0 });
  assert(r0.ok && Math.abs(r0.data.volumes.removedByGap) / r0.data.volumes.model < 1e-6, 'volume senza gioco');
  return `pezzo ${v.parts[0].toFixed(1)} mm³, gioco toglie ${v.removedByGap.toFixed(2)} mm³, fondo ${r.data.cutFace!.area.toFixed(1)} mm² · senza gioco errore volume ${(Math.abs(r0.ok ? r0.data.volumes.removedByGap : 0) / std.stats.volume).toExponential(1)}`;
});

await T.step('smusso del bordo visibile (1.10.0): scanalatura a V su pezzo e sede, solidi, volumi conservati', async () => {
  const s = circleAt(headHit.position, 4, qStd, [0, -1, 0])!;
  const outline = pos(shapePath(s, qStd)!);
  const dir: Vec3 = [-s.normal[0], -s.normal[1], -s.normal[2]];
  const base = { outline, direction: dir, depth: 1.5, taper: 0, bevel: 0.3, gap: 0.15 };
  const r0 = await mold(std, base);
  const r = await mold(std, { ...base, edgeBevel: 0.5 });
  assert(r0.ok && r.ok, r.ok ? (r0.ok ? '' : r0.message) : r.message);
  assert(r.data.analyses.every(solid) && r.out.geometries.length === 2, 'parti non valide');
  const [piece, rest] = r.out.geometries;
  assert(overlap(piece.mesh, rest.mesh) < 1e-4, 'compenetrazione');
  const v = r.data.volumes, w0 = r0.data.volumes;
  const dPiece = w0.parts[0] - v.parts[0], dRest = w0.parts[1] - v.parts[1];
  // tolto da ENTRAMBE le parti, e il conto torna: modello = pezzo + resto + gioco + smusso
  assert(dPiece > 0.05 && dRest > 0.05, `tolto dal pezzo ${dPiece}, dalla sede ${dRest}`);
  assert(Math.abs(v.removedByEdge - dPiece - dRest) < 1e-3 * v.model, `smusso ${v.removedByEdge} vs ${dPiece + dRest}`);
  assert(Math.abs(v.model - v.parts[0] - v.parts[1] - v.removedByGap - v.removedByEdge) < 1e-6 * v.model, 'bilancio dei volumi');
  assert(Math.abs(v.removedByGap - w0.removedByGap) < 1e-3 * v.model, 'il gioco non cambia');
  // scanalatura a 45° di lato c lungo un contorno di 2πr: circa c² · 2πr
  const expect = 0.5 * 0.5 * 2 * Math.PI * 4;
  assert(v.removedByEdge > expect * 0.5 && v.removedByEdge < expect * 1.6, `volume smusso ${v.removedByEdge.toFixed(2)}, atteso ~${expect.toFixed(2)}`);
  // smusso enorme: limitato (mai oltre ¼ del raggio equivalente), il taglio riesce lo stesso
  const rBig = await mold(std, { ...base, edgeBevel: 50 });
  assert(rBig.ok && rBig.data.analyses.every(solid), rBig.ok ? 'parti non valide' : rBig.message);
  return `tolti ${dPiece.toFixed(2)} mm³ dal pezzo e ${dRest.toFixed(2)} dalla sede (atteso ~${expect.toFixed(2)} in tutto) · smusso 50 mm limitato: ok`;
});

await T.step('contorno a mano seghettato su una testa a punti d\'uncinetto: lo stampo taglia lo stesso', async () => {
  const sph = wasm.Manifold.sphere(20, 320);
  const m = sph.getMesh();
  sph.delete();
  const P = new Float32Array(m.vertProperties);
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2], r = Math.hypot(x, y, z);
    const th = Math.atan2(z, x), ph = Math.acos(Math.max(-1, Math.min(1, y / r)));
    const k = 1 + (0.5 * Math.abs(Math.sin(18 * th) * Math.sin(18 * ph))) / r;
    P[i] *= k; P[i + 1] *= k; P[i + 2] *= k;
  }
  const rec = store.create({ positions: P, indices: new Uint32Array(m.triVerts) }, 'testa a punti');
  const q = queryOf(rec);
  const base = circleAt([0, -20, 0], 5, q, [0, -1, 0])!;
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const hand = shapePath({ ...base, ra: 7, rb: 4 }, q, 90)!.map((p) => {
    const d: Vec3 = [p.position[0] - base.center[0], p.position[1] - base.center[1], p.position[2] - base.center[2]];
    const k = 1 + 0.1 * rnd();
    const h = q.closestPoint([base.center[0] + d[0] * k, base.center[1] + d[1] * k, base.center[2] + d[2] * k])!;
    return { position: h.position, faceIndex: h.faceIndex };
  });
  const dense = densifyPath(hand, true, q);
  const r = await mold(rec, { outline: pos(dense), direction: [0, 1, 0], depth: 1, taper: 0, bevel: 0, gap: 0.1 });
  assert(r.ok, r.ok ? '' : r.message);
  assert(r.data.analyses.every(solid), 'parti non valide');
  return `contorno di ${dense.length} punti: pezzo ${r.data.volumes.parts[0].toFixed(1)} mm³`;
});

await T.step('linea aperta attraverso tutto il modello: due lati, volumi conservati', async () => {
  // vista frontale (direzione +Y), linea orizzontale a z = 50 che attraversa il corpo da sinistra a destra
  const line: Vec3[] = [[-60, -30, 50], [-20, -30, 50.5], [20, -30, 49.5], [60, -30, 50]];
  const r = await mold(std, { outline: line, open: true, direction: [0, 1, 0], depth: 0, taper: 0, bevel: 0, gap: 0 });
  assert(r.ok, r.ok ? '' : r.message);
  assert(r.data.analyses.every(solid), 'parti non valide');
  assert(r.data.leftCount >= 1 && r.out.geometries.length - r.data.leftCount >= 1, 'lati');
  const sum = r.data.volumes.parts.reduce((a, b) => a + b, 0);
  assert(Math.abs(sum - r.data.volumes.model) / r.data.volumes.model < 1e-5, 'volume');
  // una linea che non attraversa il modello
  const r2 = await mold(std, { outline: [[-60, -30, 300], [60, -30, 300]], open: true, direction: [0, 1, 0], depth: 0, taper: 0, bevel: 0, gap: 0 });
  assert(!r2.ok && /non attraversa/.test(r2.message), r2.ok ? 'accettata' : r2.message);
  return `${r.data.leftCount} parti sopra, ${r.out.geometries.length - r.data.leftCount} sotto · linea fuori: "${r2.message.slice(0, 50)}…"`;
});

await T.step('contorno che si sovrappone visto dalla direzione di taglio: errore chiaro', async () => {
  const c = headHit.position;
  const eight: Vec3[] = [];
  for (let i = 0; i < 40; i++) {
    const t = (2 * Math.PI * i) / 40;
    eight.push([c[0] + 6 * Math.sin(t), c[1], c[2] + 3 * Math.sin(2 * t)]);
  }
  const r = await mold(std, { outline: eight, direction: [0, 1, 0], depth: 1, taper: 0, bevel: 0, gap: 0 });
  assert(!r.ok && /sovrappone/.test(r.message), r.ok ? 'accettato' : r.message);
  return r.message.slice(0, 90);
});

await T.step('incastro sul fondo piano della sede (cerchio grande sul petto)', async () => {
  const hit = qStd.raycast([0, -200, 70], [0, 1, 0])!;
  const s = circleAt(hit.position, 9, qStd, [0, -1, 0])!;
  const r = await mold(std, { outline: pos(shapePath(s, qStd)!), direction: [-s.normal[0], -s.normal[1], -s.normal[2]], depth: 7, taper: 0, bevel: 0, gap: 0.1 });
  assert(r.ok, r.ok ? '' : r.message);
  const [piece, rest] = r.out.geometries;
  const cf = r.data.cutFace!;
  const p: ConnectorParams = { shape: 'cylinder', mode: 'malefemale', diameter: 3, tipDiameter: 2, width: 3, depth: 2, sides: 6, height: 4, baseDepth: 3, tolerance: 0.15, depthTolerance: 0.3, chamfer: 0.3, rotation: 0 };
  const c = await runOperation({ type: 'connectors', geometryA: rest.id, geometryB: piece.id, placements: [{ point: cf.centroid, axis: cf.normal }], params: p }, ctx).then(
    (o) => ({ ok: true as const, d: o.data as unknown as ConnectorData }),
    (e) => ({ ok: false as const, m: (e as Error).message }),
  );
  assert(c.ok, c.ok ? '' : c.m);
  return `perno nella parte principale, sede nel pezzo: +${(c.d.volumes.aAfter - c.d.volumes.aBefore).toFixed(1)} mm³`;
});

await T.step('Adatta al bordo: i punti si agganciano al solco attorno all\'occhio (da dentro e da fuori)', async () => {
  const sph = wasm.Manifold.sphere(20, 384);
  const ring = wasm.CrossSection.circle(0.6, 48).translate([3.2, 0]);
  const tor0 = wasm.Manifold.revolve(ring, 192);
  const tor = tor0.rotate([90, 0, 0]).translate([0, -Math.sqrt(400 - 3.2 * 3.2), 0]);
  const head = sph.subtract(tor);
  const hm = head.getMesh();
  [sph, ring, tor0, tor, head].forEach((x: { delete(): void }) => x.delete());
  const rec = store.create({ positions: new Float32Array(hm.vertProperties), indices: new Uint32Array(hm.triVerts) }, 'testa con solco');
  const q = queryOf(rec);
  const out: string[] = [];
  for (const r0 of [2.4, 4.3]) {
    const s = circleAt([0, -20, 0], r0, q, [0, -1, 0])!;
    const pts = shapePath(s, q)!;
    const res = snapToRim(pts.map((p) => p.position), s.normal, q)!;
    assert(!!res && res.moved > pts.length * 0.8, `agganciati ${res?.moved}/${pts.length}`);
    const radii = res.points.map((p) => Math.hypot(p.position[0], p.position[2]));
    const mean = radii.reduce((a, b) => a + b, 0) / radii.length;
    const dev = Math.max(...radii.map((r) => Math.abs(r - 3.2)));
    assert(dev < 0.45, `raggio medio ${mean.toFixed(2)}, scarto massimo dal solco ${dev.toFixed(2)}`);
    out.push(`da r ${r0} → ${mean.toFixed(2)} mm (solco 3,2; scarto max ${dev.toFixed(2)})`);
    // e il taglio a stampo dal contorno agganciato riesce
    const r = await mold(rec, { outline: pos(densifyPath(res.points, true, q, undefined, s.normal)), direction: [0, 1, 0], depth: 1, taper: 0, bevel: 0, gap: 0.1 });
    assert(r.ok, r.ok ? '' : r.message);
  }
  // sfera liscia: nessun bordo, i punti restano
  const plain = wasm.Manifold.sphere(20, 256);
  const pm = plain.getMesh();
  plain.delete();
  const rp = store.create({ positions: new Float32Array(pm.vertProperties), indices: new Uint32Array(pm.triVerts) }, 'sfera');
  const qp = queryOf(rp);
  const sp = circleAt([0, -20, 0], 4, qp, [0, -1, 0])!;
  const resP = snapToRim(pos(shapePath(sp, qp)!), sp.normal, qp)!;
  assert(resP.moved === 0, `sfera liscia: ${resP.moved} punti spostati`);
  // rotazione di un'ellisse: assi ruotati, normale invariata
  const e = rotateShape({ ...sp, ra: 5, rb: 2 }, 90);
  assert(Math.abs(e.u[0] * sp.v[0] + e.u[1] * sp.v[1] + e.u[2] * sp.v[2]) > 0.999, 'rotazione');
  return out.join(' · ') + ' · sfera liscia: 0 punti spostati';
});

await T.step('più contorni in un solo taglio (due occhi): 2 pezzi + parte principale, volumi conservati, una faccia per pezzo', async () => {
  const eyes = [-4, 4].map((x) => qStd.raycast([x, -200, 106], [0, 1, 0])!);
  const params = eyes.map((h) => {
    const s = circleAt(h.position, 2.2, qStd, [0, -1, 0])!;
    return { outline: pos(shapePath(s, qStd)!), direction: [-s.normal[0], -s.normal[1], -s.normal[2]] as Vec3, depth: 1.5, taper: 0, bevel: 0, gap: 0 };
  });
  const out = await runOperation({ type: 'moldCut', geometryId: std.id, params: params[0], more: [params[1]] }, ctx);
  const d = out.data as unknown as MoldCutData;
  assert(out.geometries.length === 3 && d.pieceCount === 2 && d.cutFaces.length === 2, `parti ${out.geometries.length}, facce ${d.cutFaces.length}`);
  assert(d.analyses.every(solid), 'parti non valide');
  const sum = d.volumes.parts.reduce((a, b) => a + b, 0);
  assert(Math.abs(sum - d.volumes.model) / d.volumes.model < 1e-6, `volumi ${sum} vs ${d.volumes.model}`);
  const [p1, p2, main] = out.geometries;
  assert(overlap(p1.mesh, main.mesh) < 1e-4 && overlap(p2.mesh, main.mesh) < 1e-4 && overlap(p1.mesh, p2.mesh) < 1e-4, 'compenetrazione');
  // errore su un contorno: indica quale
  let msg = '';
  try {
    await runOperation({ type: 'moldCut', geometryId: std.id, params: params[0], more: [{ ...params[1], outline: params[1].outline.map((q) => [q[0], q[1] - 300, q[2]] as Vec3) }] }, ctx);
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(msg.startsWith('Contorno 2:'), msg || 'nessun errore');
  return `pezzi ${d.volumes.parts[0].toFixed(1)} + ${d.volumes.parts[1].toFixed(1)} mm³ · errore: "${msg.slice(0, 60)}…"`;
});

await T.step('1.11.0 – perno scelto nella bozza (tondo, a D, a L): sul fondo dell\'occhio, dentro pezzo e sede', async () => {
  // occhio con i valori di serie dello strumento (profondità 2, gioco 0,15): il pezzo è sottile
  const s = circleAt(headHit.position, 4, qStd, [0, -1, 0])!;
  const r = await mold(std, { outline: pos(shapePath(s, qStd)!), direction: [-s.normal[0], -s.normal[1], -s.normal[2]], depth: 2, taper: 0, bevel: 0, gap: 0.15 });
  assert(r.ok, r.ok ? '' : r.message);
  const [piece, rest] = r.out.geometries;
  const out: string[] = [];
  for (const kind of ['cylinder', 'dkey', 'lkey'] as const) {
    const pin = { kind, diameter: 2.5, height: 3, tolerance: 0.15 };
    const lay = pinPlacements(r.data.cutFaces[0], pin);
    assert(lay.points.length >= 1, `${kind}: nessuna posizione`);
    const c = await runOperation({ type: 'connectors', geometryA: piece.id, geometryB: rest.id, placements: lay.points.map((p) => ({ point: p, axis: lay.axis })), params: pinParams(pin) }, ctx).then(
      (o) => ({ ok: true as const, d: o.data as unknown as ConnectorData, g: o.geometries }),
      (e) => ({ ok: false as const, m: (e as Error).message }),
    );
    assert(c.ok, c.ok ? '' : `${kind}: ${c.m}`);
    // il perno cresce il pezzo, la sede scava la parte principale, senza compenetrazione
    const ov = overlap(c.g[0].mesh, c.g[1].mesh);
    assert(c.d.volumes.aAfter > c.d.volumes.aBefore && c.d.volumes.bAfter < c.d.volumes.bBefore && ov < 1e-3, `${kind}: volumi ${JSON.stringify(c.d.volumes)} compenetrazione ${ov}`);
    out.push(`${kind}: ${lay.points.length} perno/i, +${(c.d.volumes.aAfter - c.d.volumes.aBefore).toFixed(1)} mm³`);
  }
  return out.join(' · ');
});

await T.step('zone attraversate dallo stampo che non toccano il contorno: restano nella parte principale', async () => {
  // cubo separato davanti alla zona: prima finiva nel pezzo staccato
  const two = store.create(merge(cube(40, [-20, -20, 0]), cube(10, [-5, -40, 15])), 'due cubi');
  const sq: Vec3[] = [[-8, -20, 12], [8, -20, 12], [8, -20, 28], [-8, -20, 28]];
  const r = await mold(two, { outline: sq, direction: [0, 1, 0], depth: 2, taper: 0, bevel: 0, gap: 0 });
  assert(r.ok, r.ok ? '' : r.message);
  assert(r.data.analyses.every(solid), 'parti non valide');
  const vp = r.data.volumes.parts[0];
  assert(Math.abs(vp - 16 * 16 * 2) < 1, `pezzo ${vp} (atteso 512: senza il cubo davanti)`);
  assert(r.data.warnings.some((w) => /attraversava/.test(w)), 'avviso mancante');
  // il tuo caso: cerchio sul fianco del busto, stampo lungo −X attraverso il braccio che pende davanti
  const side = qStd.raycast([0, 0, 55], [1, 0, 0])!;
  assert(!!side, 'fianco non trovato');
  const s = circleAt(side.position, 3, qStd, [1, 0, 0])!;
  const ctrl = pos(shapePath(s, qStd)!);
  const r2 = await mold(std, { outline: ctrl, direction: [-1, 0, 0], depth: 2, taper: 0, bevel: 0, gap: 0.1 });
  assert(r2.ok, r2.ok ? '' : r2.message);
  assert(r2.data.analyses.every(solid), 'parti non valide (busto)');
  const g = r2.out.geometries[0].stats;
  const box = r2.out.geometries[0].mesh.positions;
  let maxX = -Infinity;
  for (let i = 0; i < box.length; i += 3) maxX = Math.max(maxX, box[i]);
  // il braccio che pende davanti al fianco (lungo +X): il pezzo non deve arrivarci
  const arm = qStd.raycast([side.position[0] + 0.5, side.position[1], side.position[2]], [1, 0, 0])!;
  assert(!!arm, 'braccio non trovato davanti al fianco');
  assert(maxX < arm.position[0] - 0.5, `il pezzo arriva a x=${maxX.toFixed(1)} (braccio da x=${arm.position[0].toFixed(1)})`);
  assert(r2.data.warnings.some((w) => /attraversava/.test(w)), 'avviso mancante (busto)');
  const sum = r2.data.volumes.parts.reduce((a, b) => a + b, 0) + r2.data.volumes.removedByGap;
  assert(Math.abs(sum - r2.data.volumes.model) / r2.data.volumes.model < 1e-4, 'volumi');
  return `due cubi: pezzo ${vp.toFixed(1)} mm³ · busto: pezzo ${g.volume.toFixed(1)} mm³ fino a x=${maxX.toFixed(1)}, ${r2.data.warnings.join(' ')}`;
});

T.finish('moldcut-results.json');
