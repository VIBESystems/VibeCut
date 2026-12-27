/**
 * Test Fase 5 – taglio aderente alla superficie integrato nell'applicazione.
 * Usa la stessa operazione del worker (`surfaceCut`) e verifica la robustezza:
 * ogni taglio deve produrre solidi validi OPPURE un errore comprensibile.
 *   npm run test:surfacecut
 */
import { BufferAttribute, BufferGeometry } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { initManifold } from '../src/engine/manifoldAdapter';
import type { SurfacePoint, Vec3 } from '../src/engine/types';
import { GeometryStore, type GeometryRecord } from '../src/model/geometryStore';
import { runOperation } from '../src/model/operations';
import '../src/model/registerAllOperations';
import type { SurfaceCutData } from '../src/model/surfaceCutOps';
import { densifyPath, smoothPath } from '../src/path/pathOps';
import { circleAt, CONTOUR_LEVELS, fitShape, shapePath, smoothContour, type PathShape } from '../src/path/pathShapes';
import { limbRingAt, shiftRing } from '../src/path/limbRing';
import { SurfacePathEditor } from '../src/app/tools/surfacePathEditor';
import { createSurfaceQuery, type SurfaceQuery } from '../src/path/surfaceQuery';
import { ringByRays, TEST_CASES } from '../src/testing/testCases';
import { assert, loadModel, Suite } from './lib/harness';

const T = new Suite('Fase 5 – taglio lungo la superficie');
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
const solid = (d: SurfaceCutData['analyses'][number]) => d.topology.closed && d.manifold.ok && d.invertedShells === 0 && d.topology.inconsistentOrientationEdges === 0;

async function cut(rec: GeometryRecord, path: SurfacePoint[], flatBottom = false) {
  try {
    const out = await runOperation({ type: 'surfaceCut', geometryId: rec.id, path, checkSelfIntersections: true, flatBottom }, ctx);
    const data = out.data as unknown as SurfaceCutData;
    return { ok: true as const, out, data };
  } catch (e) {
    return { ok: false as const, message: (e as Error).message, type: (e as Error).constructor.name };
  }
}

const std = store.create(loadModel('humanoid-standard.stl'), 'standard');
const qStd = queryOf(std);
const V0 = std.stats.volume;

// --- 1.5.0: percorsi a cerchio/ellisse proiettati lungo la normale del piano (contorno liscio)
const planarDev = (s: PathShape, pts: SurfacePoint[]) => {
  // distanza "ellittica" normalizzata nel piano: 1 = esattamente sulla forma
  let worst = 0;
  for (const p of pts) {
    const d: Vec3 = [p.position[0] - s.center[0], p.position[1] - s.center[1], p.position[2] - s.center[2]];
    const x = (d[0] * s.u[0] + d[1] * s.u[1] + d[2] * s.u[2]) / s.ra, y = (d[0] * s.v[0] + d[1] * s.v[1] + d[2] * s.v[2]) / s.rb;
    worst = Math.max(worst, Math.abs(Math.hypot(x, y) - 1));
  }
  return worst;
};
const headHit = qStd.raycast([0, -200, 105], [0, 1, 0])!;
await T.step('cerchio sulla testa: punti sulla superficie, cerchio perfetto visto lungo la normale, taglio valido', async () => {
  assert(!!headHit, 'testa non trovata');
  const s = circleAt(headHit.position, 4, qStd, [0, -1, 0])!;
  assert(!!s && s.normal[1] < -0.5, 'normale del piano');
  const ctrl = shapePath(s, qStd)!;
  assert(!!ctrl && ctrl.length >= 24, 'percorso');
  const onSurf = Math.max(...ctrl.map((p) => { const h = qStd.closestPoint(p.position)!; return Math.hypot(h.position[0] - p.position[0], h.position[1] - p.position[1], h.position[2] - p.position[2]); }));
  const dev = planarDev(s, ctrl);
  assert(onSurf < 1e-3 && dev < 1e-3, `sulla superficie ${onSurf}, scostamento dal cerchio ${dev}`);
  const r = await cut(std, densifyPath(ctrl, true, qStd));
  assert(r.ok, r.ok ? '' : r.message);
  assert(r.data.analyses.every(solid), 'parti non valide');
  return `${ctrl.length} punti, scostamento dal cerchio ${(dev * 100).toFixed(3)}% · parte staccata ${r.out.geometries[0].stats.volume.toFixed(1)} mm³`;
});
await T.step('adatta a cerchio / ellisse un percorso frastagliato disegnato a mano', () => {
  // percorso "a mano": ellisse 6×3.5 mm con rumore radiale ±12%, riproiettato sulla superficie
  const base = circleAt(headHit.position, 5, qStd, [0, -1, 0])!;
  const truth: PathShape = { ...base, ra: 6, rb: 3.5 };
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const noisy = shapePath({ ...truth }, qStd, 80)!.map((p) => {
    const d: Vec3 = [p.position[0] - truth.center[0], p.position[1] - truth.center[1], p.position[2] - truth.center[2]];
    const k = 1 + 0.12 * rnd();
    return qStd.closestPoint([truth.center[0] + d[0] * k, truth.center[1] + d[1] * k, truth.center[2] + d[2] * k])!.position;
  });
  const e = fitShape(noisy, 'ellipse', [0, -1, 0])!;
  const c = fitShape(noisy, 'circle', [0, -1, 0])!;
  const cd = Math.hypot(e.center[0] - truth.center[0], e.center[1] - truth.center[1], e.center[2] - truth.center[2]);
  assert(Math.abs(e.ra - 6) / 6 < 0.08 && Math.abs(e.rb - 3.5) / 3.5 < 0.08 && cd < 0.5, `ellisse ${e.ra} × ${e.rb}, centro a ${cd}`);
  assert(Math.abs(Math.abs(e.u[0] * truth.u[0] + e.u[1] * truth.u[1] + e.u[2] * truth.u[2]) - 1) < 0.02, 'asse maggiore');
  assert(c.ra > 3.5 && c.ra < 6 && e.normal[1] < -0.5, `cerchio r ${c.ra}`);
  const smooth = shapePath(e, qStd)!;
  assert(planarDev(e, smooth) < 1e-3, 'ellisse adattata non liscia');
  return `ellisse ${e.ra.toFixed(2)} × ${e.rb.toFixed(2)} mm (vera 6 × 3,5), centro a ${cd.toFixed(2)} mm · cerchio r ${c.ra.toFixed(2)} mm`;
});
await T.step('cerchio che esce dal modello: nessun percorso', () => {
  const s = circleAt(headHit.position, 400, qStd, [0, -1, 0]);
  const p = s ? shapePath(s, qStd) : null;
  assert(p === null, 'percorso creato fuori dal modello');
  return 'rifiutato';
});

await T.step('1.5.0 – occhio con solco attorno (zona incavata): membrana affondata, taglio valido con tutte le verifiche', async () => {
  // sfera r 20 con un solco circolare (toro r 3,2 / 0,6) attorno al polo −Y: come un occhio in
  // rilievo circondato da un solco. Il contorno passa dentro il solco: la membrana tesa esce nel vuoto.
  const sph = wasm.Manifold.sphere(20, 384);
  const ring = wasm.CrossSection.circle(0.6, 48).translate([3.2, 0]);
  const tor0 = wasm.Manifold.revolve(ring, 192);
  const tor = tor0.rotate([90, 0, 0]).translate([0, -Math.sqrt(400 - 3.2 * 3.2), 0]);
  const head = sph.subtract(tor);
  const hm = head.getMesh();
  [sph, ring, tor0, tor, head].forEach((x: { delete(): void }) => x.delete());
  const rec = store.create({ positions: new Float32Array(hm.vertProperties), indices: new Uint32Array(hm.triVerts) }, 'testa con solco');
  const q = queryOf(rec);
  const s = circleAt([0, -20, 0], 4.0, q, [0, -1, 0])!;
  const r = await cut(rec, densifyPath(shapePath(s, q)!, true, q));
  assert(r.ok, r.ok ? '' : r.message);
  assert(r.data.analyses.every(solid), 'parti non valide');
  const sag = r.data.report.warnings.find((w) => /membrana affondata/.test(w));
  assert(!!sag && /interno al solido/.test(sag), 'la membrana affondata non è stata usata');
  const vol = r.out.geometries.reduce((a, g) => a + g.stats.volume, 0);
  assert(Math.abs(vol - rec.stats.volume) / rec.stats.volume < 1e-6, 'volume');
  return `occhio ${r.out.geometries[0].stats.volume.toFixed(1)} mm³ · ${sag!.split(';').pop()!.trim()}`;
});

/** Frazione dell'area della faccia di taglio che giace su un piano (normale = normale media). */
const flatShare = (f: SurfaceCutData['cutFace']) => {
  const P = f.positions, I = f.indices;
  // piano: quello del triangolo più "profondo" lungo la normale (il fondo)
  let deep = -Infinity;
  for (let i = 0; i < P.length; i += 3) deep = Math.max(deep, -(P[i] * f.normal[0] + P[i + 1] * f.normal[1] + P[i + 2] * f.normal[2]));
  let onPlane = 0, total = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const ar = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    total += ar;
    const h = [a, b, c].map((k) => Math.abs(-(P[k] * f.normal[0] + P[k + 1] * f.normal[1] + P[k + 2] * f.normal[2]) - deep));
    if (Math.max(...h) < 1e-3) onPlane += ar;
  }
  return onPlane / total;
};

await T.step('1.7.0 – fondo piatto: cerchio sulla testa, la parte staccata ha il retro piano', async () => {
  const s = circleAt(headHit.position, 4, qStd, [0, -1, 0])!;
  const path = densifyPath(shapePath(s, qStd)!, true, qStd);
  const r = await cut(std, path, true);
  assert(r.ok, r.ok ? '' : r.message);
  assert(r.data.analyses.every(solid), 'parti non valide');
  assert(!!r.data.report.flatCap?.applied, 'fondo piatto non applicato: ' + r.data.report.warnings.join(' '));
  const share = flatShare(r.data.cutFace);
  assert(share > 0.6, `solo ${(share * 100).toFixed(0)}% della faccia è piana`);
  const vol = r.out.geometries.reduce((a, g) => a + g.stats.volume, 0);
  assert(Math.abs(vol - V0) / V0 < 1e-6, 'volume');
  const membrane = await cut(std, path, false);
  assert(membrane.ok && flatShare(membrane.data.cutFace) < share, 'la membrana è già piana?');
  return `fondo a ${r.data.report.flatCap!.offset!.toFixed(2)} mm, ${(share * 100).toFixed(0)}% dell'area piana (membrana ${(flatShare(membrane.data.cutFace) * 100).toFixed(0)}%) · staccata ${r.out.geometries[0].stats.volume.toFixed(1)} mm³`;
});

await T.step('1.7.0 – fondo piatto: occhio con solco attorno (zona incavata)', async () => {
  const sph = wasm.Manifold.sphere(20, 384);
  const ring = wasm.CrossSection.circle(0.6, 48).translate([3.2, 0]);
  const tor0 = wasm.Manifold.revolve(ring, 192);
  const tor = tor0.rotate([90, 0, 0]).translate([0, -Math.sqrt(400 - 3.2 * 3.2), 0]);
  const head = sph.subtract(tor);
  const hm = head.getMesh();
  [sph, ring, tor0, tor, head].forEach((x: { delete(): void }) => x.delete());
  const rec = store.create({ positions: new Float32Array(hm.vertProperties), indices: new Uint32Array(hm.triVerts) }, 'testa con solco (piatto)');
  const q = queryOf(rec);
  const s = circleAt([0, -20, 0], 4.0, q, [0, -1, 0])!;
  const r = await cut(rec, densifyPath(shapePath(s, q)!, true, q), true);
  assert(r.ok, r.ok ? '' : r.message);
  assert(r.data.analyses.every(solid), 'parti non valide');
  assert(!!r.data.report.flatCap?.applied, 'fondo piatto non applicato: ' + r.data.report.warnings.join(' '));
  const share = flatShare(r.data.cutFace);
  assert(share > 0.5, `solo ${(share * 100).toFixed(0)}% piana`);
  return `fondo a ${r.data.report.flatCap!.offset!.toFixed(2)} mm, ${(share * 100).toFixed(0)}% dell'area piana`;
});

await T.step('1.7.0 – fondo piatto su un anello attorno a un arto: ripiego sulla membrana con avviso', async () => {
  const t1 = TEST_CASES.find((t) => t.id === 'T1-spalla')!;
  const r = await cut(std, densifyPath(t1.buildControlPoints(qStd), true, qStd), true);
  assert(r.ok, r.ok ? '' : r.message);
  assert(r.data.analyses.every(solid), 'parti non valide');
  const applied = !!r.data.report.flatCap?.applied;
  const warn = r.data.report.warnings.find((w) => /Fondo piatto/.test(w));
  assert(applied || !!warn, 'né applicato né avviso');
  return applied ? `applicato (fondo a ${r.data.report.flatCap!.offset!.toFixed(2)} mm)` : warn!;
});

await T.step('1.7.0 – 30 cerchi casuali: il fondo piatto non fa mai fallire un taglio che riesce con la membrana', async () => {
  let seed = 99;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  let tried = 0, memOk = 0, flatOk = 0, flatApplied = 0;
  for (let i = 0; i < 60 && tried < 30; i++) {
    const th = rnd() * 2 * Math.PI, z = 10 + rnd() * 100;
    const from: Vec3 = [Math.cos(th) * 200, Math.sin(th) * 200, z];
    const hit = qStd.raycast(from, [-Math.cos(th), -Math.sin(th), 0]);
    if (!hit) continue;
    const sh = circleAt(hit.position, 1.5 + rnd() * 4, qStd, [Math.cos(th), Math.sin(th), 0]);
    const ctrl = sh && shapePath(sh, qStd);
    if (!ctrl) continue;
    tried++;
    const path = densifyPath(ctrl, true, qStd);
    const m = await cut(std, path, false);
    const f = await cut(std, path, true);
    if (m.ok) memOk++;
    if (f.ok) {
      flatOk++;
      assert(f.data.analyses.every(solid), `cerchio ${i}: fondo piatto accettato ma non valido`);
      const vol = f.out.geometries.reduce((a, g) => a + g.stats.volume, 0);
      assert(Math.abs(vol - V0) / V0 < 1e-5, `cerchio ${i}: volume`);
      if (f.data.report.flatCap?.applied) flatApplied++;
    } else assert(f.message.length > 30, `cerchio ${i}: errore non gestito`);
    assert(!m.ok || f.ok, `cerchio ${i}: riesce con la membrana ma non con il fondo piatto: ${f.ok ? '' : f.message}`);
  }
  assert(tried >= 20 && flatApplied >= tried / 2, `provati ${tried}, fondo piatto applicato ${flatApplied}`);
  return `${tried} cerchi: membrana ${memOk} validi, fondo piatto ${flatOk} validi (${flatApplied} con fondo piatto, ${flatOk - flatApplied} ripiego)`;
});

/** Somma degli angoli di svolta (rad) del percorso proiettato sul piano di normale n: 2π = liscio e convesso. */
const turning = (pts: SurfacePoint[], n: Vec3) => {
  const [u, v] = (() => {
    const h: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const d = h[0] * n[0] + h[1] * n[1] + h[2] * n[2];
    let a: Vec3 = [h[0] - n[0] * d, h[1] - n[1] * d, h[2] - n[2] * d];
    const l = Math.hypot(...a); a = [a[0] / l, a[1] / l, a[2] / l];
    return [a, [n[1] * a[2] - n[2] * a[1], n[2] * a[0] - n[0] * a[2], n[0] * a[1] - n[1] * a[0]] as Vec3];
  })();
  const xy = pts.map((p) => [p.position[0] * u[0] + p.position[1] * u[1] + p.position[2] * u[2], p.position[0] * v[0] + p.position[1] * v[1] + p.position[2] * v[2]]);
  let t = 0;
  for (let i = 0; i < xy.length; i++) {
    const a = xy[(i - 1 + xy.length) % xy.length], b = xy[i], c = xy[(i + 1) % xy.length];
    const a1 = Math.atan2(b[1] - a[1], b[0] - a[0]), a2 = Math.atan2(c[1] - b[1], c[0] - b[0]);
    let d = a2 - a1;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    t += Math.abs(d);
  }
  return t;
};

await T.step('1.8.0 – contorno liscio: percorso a mano su una testa "a punti d\'uncinetto"', async () => {
  // sfera r 20 con bozzetti regolari (come i punti di un amigurumi): spostamento radiale fino a 0,5 mm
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
  // percorso "a mano" attorno a una zona tipo bocca: ellisse 7×4 mm con tremolio ±10%, punti agganciati al più vicino
  const base = circleAt([0, -20, 0], 5, q, [0, -1, 0])!;
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const hand = shapePath({ ...base, ra: 7, rb: 4 }, q, 90)!.map((p) => {
    const d: Vec3 = [p.position[0] - base.center[0], p.position[1] - base.center[1], p.position[2] - base.center[2]];
    const k = 1 + 0.1 * rnd();
    const h = q.closestPoint([base.center[0] + d[0] * k, base.center[1] + d[1] * k, base.center[2] + d[2] * k])!;
    return { position: h.position, faceIndex: h.faceIndex };
  });
  const rawDense = densifyPath(hand, true, q);
  const raw = await cut(rec, rawDense, true);
  const sm = smoothContour(rawDense.map((p) => p.position), q, [0, -1, 0], CONTOUR_LEVELS.medium)!;
  assert(!!sm, 'contorno liscio non applicabile');
  const smDense = densifyPath(sm.points, true, q, undefined, sm.normal);
  const tRaw = turning(rawDense, sm.normal), tSm = turning(smDense, sm.normal);
  assert(tSm < tRaw * 0.25 && tSm < 2 * Math.PI * 2.5, `svolta liscio ${tSm.toFixed(1)} vs a mano ${tRaw.toFixed(1)}`);
  const r = await cut(rec, smDense, true);
  assert(r.ok, r.ok ? '' : r.message);
  assert(r.data.analyses.every(solid), 'parti non valide');
  return `a mano: svolta ${tRaw.toFixed(1)} rad, taglio ${raw.ok ? 'riuscito' : 'rifiutato'} · liscio: svolta ${tSm.toFixed(1)} rad (2π = ${(2 * Math.PI).toFixed(1)}), taglio riuscito${r.data.report.flatCap?.applied ? ' con fondo piatto' : ''}`;
});

await T.step('1.8.0 – contorno liscio: non applicabile a un anello attorno a un arto', () => {
  const t1 = TEST_CASES.find((t) => t.id === 'T1-spalla')!;
  const d = densifyPath(t1.buildControlPoints(qStd), true, qStd);
  const sm = smoothContour(d.map((p) => p.position), qStd, [0, -1, 0]);
  assert(sm === null, 'applicato a un anello attorno al braccio');
  return 'rifiutato (resta il percorso originale)';
});

await T.step('spalla (T1) tramite l\'operazione dell\'applicazione: 2 solidi validi + superficie di taglio', async () => {
  const t1 = TEST_CASES.find((t) => t.id === 'T1-spalla')!;
  const r = await cut(std, densifyPath(t1.buildControlPoints(qStd), true, qStd));
  assert(r.ok, r.ok ? '' : r.message);
  assert(r.data.analyses.every(solid) && r.out.geometries.length === 2, 'parti non valide');
  const vol = r.out.geometries.reduce((s, g) => s + g.stats.volume, 0);
  assert(Math.abs(vol - V0) / V0 < 1e-6, 'volume');
  assert(r.data.cutFace.area > 10 && r.data.cutFace.indices.length > 0, 'cutFace');
  return `staccata ${r.out.geometries[0].stats.volume.toFixed(1)} mm³; superficie di taglio ${r.data.cutFace.area.toFixed(1)} mm²`;
});

await T.step('zona concava: anello che passa nel fondo dell\'ascella', async () => {
  // piano più inclinato verso il torso: il contorno scende nella piega concava
  const ctrl = ringByRays(qStd, [15.5, 0, 74.5], [0.995, 0, 0.1], 48);
  const r = await cut(std, densifyPath(ctrl, true, qStd));
  if (r.ok) {
    assert(r.data.analyses.every(solid), 'parti non valide');
    const alt = r.data.report.warnings.find((w) => w.startsWith('Superficie di taglio'));
    return `valido${alt ? ' (' + alt + ')' : ''}`;
  }
  assert(/non supera|Il percorso|superficie/.test(r.message), r.message);
  return 'rifiutato con messaggio: ' + r.message.slice(0, 120);
});

await T.step('superficie irregolare (T2) e zona complessa (T3)', async () => {
  const res: string[] = [];
  for (const id of ['T2-coscia-irregolare', 'T3-cintura-complessa']) {
    const tc = TEST_CASES.find((t) => t.id === id)!;
    const r = await cut(std, densifyPath(tc.buildControlPoints(qStd), true, qStd));
    assert(r.ok && r.data.analyses.every(solid), r.ok ? 'non valido' : r.message);
    res.push(`${id}: ${r.out.geometries.map((g) => g.stats.volume.toFixed(0)).join('+')}`);
  }
  return res.join('; ');
});

await T.step('percorso complesso: anello a zig-zag ad alta frequenza attorno alla coscia', async () => {
  const ctrl = ringByRays(qStd, [8.2, 0.6, 34], [-2, -1, 20], 120, (t) => 0.35 * Math.sin(15 * t));
  const r = await cut(std, densifyPath(ctrl, true, qStd));
  if (r.ok) {
    assert(r.data.analyses.every(solid), 'parti non valide');
    return `valido, contorno ${r.data.report.path.loopVertices} vertici`;
  }
  return 'rifiutato con messaggio: ' + r.message.slice(0, 140);
});

await T.step('contorni ravvicinati: anello "a clessidra" quasi chiuso su sé stesso', async () => {
  const ctrl = ringByRays(qStd, [0, 0, 57], [0, 0, 1], 64, (t) => 0.9 * Math.exp(-((t - Math.PI) ** 2) * 8));
  const r = await cut(std, densifyPath(ctrl, true, qStd));
  if (r.ok) {
    assert(r.data.analyses.every(solid), 'parti non valide');
    return 'valido';
  }
  assert(r.message.length > 20, r.message);
  return 'rifiutato: ' + r.message.slice(0, 140);
});

await T.step('zona sottile: anello attorno a un\'aletta di 0,8 mm', async () => {
  const block = wasm.Manifold.cube([30, 30, 10], false);
  const fin = wasm.Manifold.cube([0.8, 20, 25], false).translate([14.6, 5, 9.5]);
  const u = block.add(fin);
  const mm = u.getMesh();
  const rec = store.create({ positions: new Float32Array(mm.vertProperties), indices: new Uint32Array(mm.triVerts) }, 'aletta');
  [block, fin, u].forEach((m: { delete(): void }) => m.delete());
  const q = queryOf(rec);
  const ctrl = ringByRays(q, [15, 15, 22], [0, 0, 1], 40, () => 0, 30);
  const r = await cut(rec, densifyPath(ctrl, true, q));
  if (r.ok) {
    assert(r.data.analyses.every(solid), 'parti non valide');
    return `valido: aletta staccata ${r.out.geometries[0].stats.volume.toFixed(2)} mm³`;
  }
  return 'rifiutato: ' + r.message.slice(0, 140);
});

await T.step('percorso che non separa (toro): errore comprensibile con indicazione', async () => {
  const tor = store.create(loadModel('torus.stl'), 'toro');
  const q = queryOf(tor);
  const r = await cut(tor, densifyPath(ringByRays(q, [20, 0, 0], [0, 1, 0], 32), true, q));
  assert(!r.ok && /circondare completamente/.test(r.message), r.ok ? 'accettato!' : r.message);
  return r.message.slice(0, 120);
});

await T.step('mesh non chiusa: taglio rifiutato, nessuna geometria prodotta', async () => {
  const I = std.mesh.indices;
  const tris: number[] = [];
  // buchi lontani dalla spalla (piedi): la mesh non è chiusa ma il percorso è costruibile
  const P = std.mesh.positions;
  for (let f = 0; f < I.length / 3; f++) if (!(P[3 * I[3 * f] + 2] < 3 && f % 3 === 0)) tris.push(I[3 * f], I[3 * f + 1], I[3 * f + 2]);
  const open = store.create({ positions: std.mesh.positions, indices: new Uint32Array(tris) }, 'aperta');
  const q = queryOf(open);
  const before = store.size;
  const t1 = TEST_CASES.find((t) => t.id === 'T1-spalla')!;
  const r = await cut(open, densifyPath(t1.buildControlPoints(q), true, q));
  assert(!r.ok && store.size === before, r.ok ? 'accettato!' : 'geometrie create');
  return r.message.slice(0, 120);
});

await T.step('alta densità (590k triangoli): spalla e collo', async () => {
  const hi = store.create(loadModel('humanoid-high.stl'), 'alta');
  const q = queryOf(hi);
  const t0 = performance.now();
  const res: string[] = [];
  for (const id of ['T4-spalla-alta-densita', 'T5-collo-alta-densita']) {
    const tc = TEST_CASES.find((t) => t.id === id)!;
    const r = await cut(hi, densifyPath(tc.buildControlPoints(q), true, q));
    assert(r.ok && r.data.analyses.every(solid), r.ok ? 'non valido' : r.message);
    res.push(r.out.geometries[0].stats.volume.toFixed(0));
  }
  return `staccate ${res.join(' / ')} mm³ in ${((performance.now() - t0) / 1000).toFixed(1)} s`;
});

await T.step('campione di 40 anelli casuali: solo solidi validi o errori comprensibili', async () => {
  let seed = 4242;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  // centri nelle zone anatomiche con asse plausibile (direzione dell'arto) perturbato fino a ~30°
  const zones: [Vec3, Vec3][] = [
    [[14.9, 0, 76], [0.97, 0, 0.25]], [[-17, 0, 82], [-0.75, 0.05, 0.65]], [[8.2, 0.6, 34], [-0.1, -0.05, 1]], [[-8.2, 0.6, 34], [0.1, -0.05, 1]],
    [[0, 0, 57], [0, 0, 1]], [[0, 0.5, 89], [0, 0, 1]], [[28.5, 2, 52], [0.2, 0.35, -0.9]], [[-33, 4, 100], [-0.3, 0.2, 0.93]], [[9, 1.5, 15], [0, -0.05, 1]], [[22, 0.5, 66], [0.48, 0.04, -0.87]],
  ];
  let ok = 0, rejected = 0, skipped = 0, alt = 0;
  const reasons = new Map<string, number>();
  for (let i = 0; i < 40; i++) {
    const [c, ax] = zones[i % zones.length];
    const center: Vec3 = [c[0] + (rnd() - 0.5) * 2, c[1] + (rnd() - 0.5) * 1.5, c[2] + (rnd() - 0.5) * 3];
    const axis: Vec3 = [ax[0] + (rnd() - 0.5) * 0.6, ax[1] + (rnd() - 0.5) * 0.6, ax[2] + (rnd() - 0.5) * 0.6];
    const amp = rnd() * 0.4;
    const freq = 1 + Math.floor(rnd() * 5);
    let ctrl: SurfacePoint[];
    try {
      ctrl = ringByRays(qStd, center, axis, 36, (t) => amp * Math.sin(freq * t), 20);
    } catch {
      skipped++;
      continue;
    }
    if (rnd() < 0.5) ctrl = smoothPath(ctrl, true, qStd, 3);
    const r = await cut(std, densifyPath(ctrl, true, qStd));
    if (r.ok) {
      assert(r.data.analyses.every(solid), `anello ${i}: accettato ma non valido`);
      const vol = r.out.geometries.reduce((s, g) => s + g.stats.volume, 0);
      assert(Math.abs(vol - V0) / V0 < 1e-5, `anello ${i}: volume`);
      if (r.data.report.warnings.some((w) => w.startsWith('Superficie di taglio'))) alt++;
      ok++;
    } else {
      assert(r.type === 'Error' && r.message.length > 30, `anello ${i}: errore non gestito ${r.type}: ${r.message}`);
      const key = r.message.split('.')[0].slice(0, 60);
      reasons.set(key, (reasons.get(key) ?? 0) + 1);
      rejected++;
    }
  }
  return `${ok} validi (${alt} con superficie alternativa), ${rejected} rifiutati, ${skipped} anelli non costruibili. Motivi: ${[...reasons].map(([k, n]) => `${n}× ${k}`).join(' | ')}`;
});

await T.step('anello attorno al braccio disegnato da due viste (davanti e dietro): tratti senza ritorni, taglio valido', async () => {
  // come in Disegna: punti con la vista e la posizione dell'occhio del momento del clic; quelli
  // dietro al braccio messi dopo aver girato il modello. Prima i tratti tra una vista e l'altra
  // venivano proiettati dall'occhio del secondo punto e tornavano indietro (taglio rifiutato)
  const nrm = (v: Vec3): Vec3 => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; };
  const d3 = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const out: string[] = [];
  for (const [Z, N] of [[95, 6], [100, 5], [105, 4]] as const) {
    const xs: number[] = [];
    for (let x = -45; x < -5; x += 0.25) {
      const h = qStd.raycast([x, -100, Z], [0, 1, 0], 300);
      if (h && h.position[1] < 5) xs.push(x);
      else if (xs.length) break;
    }
    const cx = (xs[0] + xs[xs.length - 1]) / 2;
    const yf = qStd.raycast([cx, -100, Z], [0, 1, 0])!.position[1], yb = qStd.raycast([cx, 100, Z], [0, -1, 0])!.position[1];
    const center: Vec3 = [cx, (yf + yb) / 2, Z];
    const camF: Vec3 = [cx + 40, -250, Z + 60], camB: Vec3 = [cx - 40, 250, Z + 40];
    const seen = (e: Vec3, p: Vec3) => { const h = qStd.raycast(e, nrm([p[0] - e[0], p[1] - e[1], p[2] - e[2]]), 1e6); return !!h && d3(h.position, p) < 0.05; };
    const ctrl: SurfacePoint[] = [];
    for (let i = 0; i < N; i++) {
      const t = (i / N) * 2 * Math.PI;
      const h = qStd.raycast(center, [Math.cos(t), Math.sin(t), 0.15 * Math.sin(2 * t)], 30)!;
      let e = h.position[1] < center[1] ? camF : camB;
      if (!seen(e, h.position)) e = e === camF ? camB : camF;
      ctrl.push({ position: h.position, faceIndex: h.faceIndex, view: nrm([e[0] - h.position[0], e[1] - h.position[1], e[2] - h.position[2]]), eye: e } as SurfacePoint);
    }
    // ogni tratto lungo poco più della sua corda (nessun ritorno indietro)
    for (let i = 0; i < N; i++) {
      const a = ctrl[i], b = ctrl[(i + 1) % N];
      const seg = densifyPath([a, b], false, qStd, undefined, 'segment');
      let L = 0;
      for (let k = 1; k < seg.length; k++) L += d3(seg[k].position, seg[k - 1].position);
      assert(L < d3(a.position, b.position) * 1.4 + 0.5, `z=${Z}: tratto ${i} lungo ${L.toFixed(1)} per una corda di ${d3(a.position, b.position).toFixed(1)}`);
    }
    const r = await cut(std, densifyPath(ctrl, true, qStd, undefined, 'segment'), true);
    assert(r.ok, r.ok ? '' : `z=${Z}: ${r.message}`);
    assert(r.data.analyses.every(solid), `z=${Z}: parti non valide`);
    out.push(`z=${Z} ${N} punti: braccio ${r.out.geometries[0].stats.volume.toFixed(0)} mm³`);
  }
  return out.join(' · ');
});

await T.step('anelli attorno al braccio vicino alla spalla: la superficie di taglio non attraversa il modello nell\'angolo concavo', async () => {
  // prima la scelta della superficie di taglio guardava solo i triangoli interni: all'attaccatura
  // un triangolo sul contorno passava appena sotto la pelle e il taglio veniva rifiutato
  const nrm = (v: Vec3): Vec3 => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; };
  const d3 = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  /** anello disegnato da due viste (davanti e dietro), come in Disegna */
  const twoViewRing = (center: Vec3, axis: Vec3, N: number): SurfacePoint[] => {
    const a = nrm(axis);
    const u = nrm(cross(Math.abs(a[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], a)), v = cross(a, u);
    const camF: Vec3 = [center[0] + 40, -250, center[2] + 60], camB: Vec3 = [center[0] - 40, 250, center[2] + 40];
    const seen = (e: Vec3, p: Vec3) => { const h = qStd.raycast(e, nrm([p[0] - e[0], p[1] - e[1], p[2] - e[2]]), 1e6); return !!h && d3(h.position, p) < 0.05; };
    const pts: SurfacePoint[] = [];
    for (let i = 0; i < N; i++) {
      const t = (i / N) * 2 * Math.PI, w = 0.1 * Math.sin(2 * t);
      const h = qStd.raycast(center, nrm([u[0] * Math.cos(t) + v[0] * Math.sin(t) + a[0] * w, u[1] * Math.cos(t) + v[1] * Math.sin(t) + a[1] * w, u[2] * Math.cos(t) + v[2] * Math.sin(t) + a[2] * w]), 60)!;
      let e = h.position[1] < center[1] ? camF : camB;
      if (!seen(e, h.position)) e = e === camF ? camB : camF;
      pts.push({ position: h.position, faceIndex: h.faceIndex, view: nrm([e[0] - h.position[0], e[1] - h.position[1], e[2] - h.position[2]]), eye: e } as SurfacePoint);
    }
    return pts;
  };
  const sh: Vec3 = [-16, 0, 80], el: Vec3 = [-30, 2, 92];
  const ax: Vec3 = [el[0] - sh[0], el[1] - sh[1], el[2] - sh[2]];
  const out: string[] = [];
  for (const [t, n] of [[0.15, 12], [0.25, 12], [0.45, 8]] as const) {
    const c: Vec3 = [sh[0] + ax[0] * t, sh[1] + ax[1] * t, sh[2] + ax[2] * t];
    const r = await cut(std, densifyPath(twoViewRing(c, ax, n), true, qStd, undefined, 'segment'), true);
    assert(r.ok, r.ok ? '' : `t=${t}, ${n} punti: ${r.message}`);
    assert(r.data.analyses.every(solid), `t=${t}: parti non valide`);
    out.push(`t=${t} ${n} punti: braccio ${r.out.geometries[0].stats.volume.toFixed(0)} mm³`);
  }
  return out.join(' · ');
});

await T.step('anello automatico attorno all\'arto (1.12.0): dal clic sul braccio che pende o su quello alzato, Incisione stacca tutto il braccio', async () => {
  const out: string[] = [];
  // [clic da davanti (o dal lato) e direzione del raggio, volume minimo della parte staccata]
  const cases: [string, Vec3, Vec3, number][] = [
    ['pende z55 davanti', [27, -100, 55], [0, 1, 0], 1200],
    ['pende z62 dietro', [27, 100, 62], [0, -1, 0], 1400],
    ['pende z70 davanti (spalla)', [27, -100, 70], [0, 1, 0], 2300],
    ['pende z60 dal lato', [100, 0.5, 60], [-1, 0, 0], 1300],
    ['alzato z88', [-27, -100, 88], [0, 1, 0], 2000],
  ];
  for (const [name, o, d, vMin] of cases) {
    const h = qStd.raycast(o, d, 500)!;
    assert(!!h, `${name}: clic fuori dal modello`);
    const ring = limbRingAt(h, [-d[0], -d[1], -d[2]], qStd);
    assert(!!ring, `${name}: nessun anello`);
    const p0 = ring.points[0].position;
    assert(Math.hypot(p0[0] - h.position[0], p0[1] - h.position[1], p0[2] - h.position[2]) < 0.5, `${name}: l'anello non passa per il punto cliccato`);
    const r = await cut(std, densifyPath(ring.points, true, qStd, undefined, 'segment'));
    assert(r.ok, `${name}: ${r.ok ? '' : r.message}`);
    assert(r.data.analyses.every(solid), `${name}: parti non valide`);
    const v = r.out.geometries[0].stats.volume;
    // tutto il braccio sotto l'anello, non una "buccia" della superficie esterna
    assert(v > vMin, `${name}: parte staccata ${v.toFixed(0)} mm³ (attesi > ${vMin}: braccio intero)`);
    out.push(`${name}: ${ring.points.length} punti, ${v.toFixed(0)} mm³`);
    // anello spostato di poco lungo l'asse (nuovo tentativo automatico se il taglio non passa)
    const sh = shiftRing(ring, 0.5, qStd);
    assert(!!sh && Math.abs(sh.length - ring.length) < ring.length * 0.2, `${name}: anello spostato non valido`);
    const dd = (sh.origin[0] - ring.origin[0]) * ring.axis[0] + (sh.origin[1] - ring.origin[1]) * ring.axis[1] + (sh.origin[2] - ring.origin[2]) * ring.axis[2];
    assert(Math.abs(dd - 0.5) < 1e-6, `${name}: spostamento ${dd}`);
  }
  return out.join(' · ');
});

await T.step('anello con le opzioni dell\'interfaccia (fondo piatto): stacca il braccio e non arriva al busto né all\'altro braccio', async () => {
  const out: string[] = [];
  // lato = segno di x del braccio cliccato; il pezzo deve restare tutto da quel lato
  for (const [name, o, side] of [['pende', [27, -100, 70], 1], ['alzato', [-27, -100, 88], -1]] as [string, Vec3, number][]) {
    const ring = limbRingAt(qStd.raycast(o, [0, 1, 0], 500)!, [0, -1, 0], qStd)!;
    const r = await cut(std, densifyPath(ring.points, true, qStd, undefined, 'segment'), true);
    assert(r.ok, `${name}: ${r.ok ? '' : r.message}`);
    assert(r.data.analyses.every(solid), `${name}: parti non valide`);
    const extent = (P: ArrayLike<number>) => {
      let min = Infinity, max = -Infinity;
      for (let i = 0; i < P.length; i += 3) (min = Math.min(min, P[i] * side)), (max = Math.max(max, P[i] * side));
      return { min, max };
    };
    const piece = extent(r.out.geometries[0].mesh.positions), whole = extent(std.mesh.positions);
    assert(piece.min > 10, `${name}: il pezzo arriva a ${piece.min.toFixed(1)} mm dal centro del busto`);
    assert(Math.abs(piece.max - whole.max) < 1e-3, `${name}: manca l'estremità del braccio`);
    out.push(`${name}: da ${piece.min.toFixed(1)} a ${piece.max.toFixed(1)} mm`);
  }
  return out.join(' · ');
});

await T.step('SurfacePathEditor.fromRing: resta con ritocchi, annulla/ripeti e percorsi salvati; si azzera con un altro contorno', async () => {
  // senza componente collegato update() non disegna: basta un viewer minimo
  const ed = new SurfacePathEditor({} as never);
  const ring = limbRingAt(qStd.raycast([27, -100, 70], [0, 1, 0], 500)!, [0, -1, 0], qStd)!;
  ed.query = qStd;
  (ed as unknown as { ringOptions: unknown[] }).ringOptions = [ring];
  (ed as unknown as { applyRing(i: number): void }).applyRing(0);
  const state = () => (ed.fromRing ? `anello ${ed.ringCount}` : 'libero');
  assert(state() === 'anello 1', 'anello non riconosciuto');
  ed.smooth();
  assert(state() === 'anello 0', 'perso dopo un ritocco');
  const pts = ed.points;
  ed.clear();
  assert(state() === 'libero', 'non azzerato con Cancella');
  ed.undo();
  assert(state().startsWith('anello'), 'perso con Annulla');
  ed.redo();
  assert(state() === 'libero', 'non azzerato con Ripeti');
  ed.setPoints(pts, true, true);
  assert(state().startsWith('anello'), 'perso dal percorso salvato');
  ed.setPoints(pts, true);
  assert(state() === 'libero', 'contorno normale segnato come anello');
  return 'ok';
});

T.finish('surfacecut-results.json');
