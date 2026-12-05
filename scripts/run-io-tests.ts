/**
 * Test di importazione (Fase 1): STL, OBJ, 3MF.
 *
 * I file OBJ e 3MF di riferimento NON sono scritti dal nostro codice:
 *  - OBJ: OBJExporter di three.js;
 *  - 3MF: lib3mf, libreria ufficiale del 3MF Consortium (WASM, BSD-2).
 * Il modello di confronto è humanoid-standard.stl (Fase 0).
 * Verifica anche che il motore di taglio della Fase 0 accetti i modelli importati
 * (taglio T1 su modello da OBJ e da 3MF → stessi risultati dell'STL).
 *
 *   npm run test:io
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import lib3mf from '@3mfconsortium/lib3mf';
import { BufferAttribute, BufferGeometry, Mesh, MeshBasicMaterial } from 'three';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { MeshBVH } from 'three-mesh-bvh';
import { cutMeshAlongPath } from '../src/engine/cutEngine';
import { importModelFile } from '../src/engine/io/importModel';
import { initManifold, manifoldCheck } from '../src/engine/manifoldAdapter';
import { analyzeTopology } from '../src/engine/meshValidation';
import type { IndexedMesh } from '../src/engine/types';
import { ingestObject, type IngestedModel } from '../src/model/ingest';
import { densifyPath } from '../src/path/pathOps';
import { createSurfaceQuery } from '../src/path/surfaceQuery';
import { TEST_CASES } from '../src/testing/testCases';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'test-output/io');
mkdirSync(outDir, { recursive: true });
const wasm = await initManifold();
const L = await lib3mf();
const W = new L.CWrapper();

const toAB = (b: Uint8Array | Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const results: { id: string; ok: boolean; info: string }[] = [];
const check = (id: string, ok: boolean, info: string) => {
  results.push({ id, ok, info });
  console.log(`${ok ? '✔' : '✘'} ${id}: ${info}`);
};
const near = (a: number, b: number, rel = 1e-5) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(b));
const importAll = (buf: ArrayBuffer, name: string) => {
  const t0 = performance.now();
  const r = importModelFile(buf, name);
  const models = r.objects.map((o) => ingestObject(o));
  return { format: r.format, models, ms: performance.now() - t0 };
};
const summary = (m: IngestedModel) => {
  const t = analyzeTopology(m.record.mesh);
  return { tri: m.record.mesh.indices.length / 3, vol: t.signedVolume, closed: t.closed, genus: t.genus, bounds: m.record.stats.bounds };
};

// --- riferimento STL
const stlBuf = toAB(readFileSync(resolve(root, 'public/models/humanoid-standard.stl')));
const ref = importAll(stlBuf, 'humanoid-standard.stl');
const R = summary(ref.models[0]);
console.log(`riferimento STL: ${R.tri} triangoli, volume ${R.vol.toFixed(3)} mm³, import ${ref.ms.toFixed(0)} ms`);
const refMesh = ref.models[0].record.mesh;

// --- OBJ scritto da three.js OBJExporter
{
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(refMesh.positions), 3));
  g.setIndex(new BufferAttribute(new Uint32Array(refMesh.indices), 1));
  const text = new OBJExporter().parse(new Mesh(g, new MeshBasicMaterial()));
  writeFileSync(resolve(outDir, 'humanoid-three-exporter.obj'), text);
  const r = importAll(toAB(Buffer.from(text)), 'humanoid-three-exporter.obj');
  const S = summary(r.models[0]);
  check('OBJ (three.js OBJExporter)', r.format === 'obj' && r.models.length === 1 && S.tri === R.tri && near(S.vol, R.vol) && S.closed, `${S.tri} tri, vol ${S.vol.toFixed(3)}, chiuso ${S.closed}, ${r.ms.toFixed(0)} ms`);
}

// --- OBJ con casi limite scritto a mano
{
  const obj = [
    '# cubo 10 mm con quad, indici negativi, v/vt/vn, CRLF, continuazione di riga, due oggetti',
    'mtllib x.mtl',
    'o Cubo',
    'v 0 0 0', 'v 10 0 0', 'v 10 10 0', 'v 0 10 0', 'v 0 0 10', 'v 10 0 10', 'v 10 10 10', 'v 0 10 10',
    'vt 0 0', 'vn 0 0 1',
    'f 1/1/1 4/1/1 3/1/1 2/1/1',
    'f 5//1 6//1 7//1 8//1',
    'f 1 2 6 5', 'f 2 3 7 6', 'f 3 4 8 7',
    'f -8 \\',
    '-4 -1 -5',
    'o Tetra',
    'v 20 0 0', 'v 21 0 0', 'v 20 1 0', 'v 20 0 1',
    'f -4 -2 -3', 'f -4 -3 -1', 'f -3 -2 -1', 'f -4 -1 -2',
    'f 1 2 999',
  ].join('\r\n');
  const r = importAll(toAB(Buffer.from(obj)), 'edge-cases.obj');
  const [cube, tet] = r.models.map(summary);
  check(
    'OBJ casi limite (quad, negativi, v/vt/vn, CRLF, \\, 2 oggetti, indice errato)',
    r.models.length === 2 && r.models[0].name === 'Cubo' && r.models[1].name === 'Tetra' && cube.tri === 12 && near(cube.vol, 1000) && cube.closed && tet.tri === 4 && near(tet.vol, 1 / 6) && tet.closed &&
      r.models[0].warnings.some((w) => w.includes('ventaglio')) && r.models[0].warnings.some((w) => w.includes('ignorate')),
    `cubo ${cube.tri} tri vol ${cube.vol.toFixed(3)}; tetra ${tet.tri} tri vol ${tet.vol.toFixed(4)}; avvisi: ${r.models[0].warnings.length}`,
  );
}

// --- 3MF scritti con lib3mf (riferimento indipendente)
const pos = (x: number, y: number, z: number) => {
  const p = new L.sPosition();
  p.set_Coordinates0(x); p.set_Coordinates1(y); p.set_Coordinates2(z);
  return p;
};
const tri = (a: number, b: number, c: number) => {
  const t = new L.sTriangle();
  t.set_Indices0(a); t.set_Indices1(b); t.set_Indices2(c);
  return t;
};
const transform = (m: number[]) => {
  const t = W.GetIdentityTransform();
  const f = ['0_0', '0_1', '0_2', '1_0', '1_1', '1_2', '2_0', '2_1', '2_2', '3_0', '3_1', '3_2'];
  f.forEach((k, i) => (t as any)['set_Fields_' + k](m[i]));
  return t;
};
const addMesh = (model: any, name: string, mesh: IndexedMesh, scale = 1) => {
  const o = model.AddMeshObject();
  o.SetName(name);
  for (let i = 0; i < mesh.positions.length; i += 3) o.AddVertex(pos(mesh.positions[i] * scale, mesh.positions[i + 1] * scale, mesh.positions[i + 2] * scale));
  for (let i = 0; i < mesh.indices.length; i += 3) o.AddTriangle(tri(mesh.indices[i], mesh.indices[i + 1], mesh.indices[i + 2]));
  return o;
};
const write3mf = (model: any, file: string): ArrayBuffer => {
  model.QueryWriter('3mf').WriteToFile('/' + file);
  const data: Uint8Array = L.FS.readFile('/' + file);
  writeFileSync(resolve(outDir, file), data);
  return toAB(data);
};

let mesh3mf: IndexedMesh | null = null;
let meshObj: IndexedMesh | null = null;
{
  const model = W.CreateModel();
  const o = addMesh(model, 'Umanoide', refMesh);
  model.AddBuildItem(o, W.GetIdentityTransform());
  const r = importAll(write3mf(model, 'humanoid-lib3mf.3mf'), 'humanoid-lib3mf.3mf');
  const S = summary(r.models[0]);
  mesh3mf = r.models[0].record.mesh;
  check('3MF singolo oggetto (lib3mf)', r.format === '3mf' && r.models.length === 1 && r.models[0].name === 'Umanoide' && S.tri === R.tri && near(S.vol, R.vol) && S.closed, `${S.tri} tri, vol ${S.vol.toFixed(3)}, ${r.ms.toFixed(0)} ms`);
}
{
  // scena: unità centimetri, 3 elementi build: traslato, speculare (det<0), composto annidato
  const model = W.CreateModel();
  model.SetUnit(L.eModelUnit.CentiMeter);
  const hum = addMesh(model, 'Umanoide', refMesh, 0.1); // coordinate in cm
  model.AddBuildItem(hum, transform([1, 0, 0, 0, 1, 0, 0, 0, 1, 10, 0, 0])); // +10 cm su X
  model.AddBuildItem(hum, transform([-1, 0, 0, 0, 1, 0, 0, 0, 1, -10, 0, 0])); // specchiato su X
  const comp = model.AddComponentsObject();
  comp.SetName('Gruppo');
  comp.AddComponent(hum, transform([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 0])); // +5 cm su Y
  comp.AddComponent(hum, transform([0, 1, 0, -1, 0, 0, 0, 0, 1, 0, -5, 0])); // ruotato 90° attorno a Z, -5 cm su Y
  model.AddBuildItem(comp, transform([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 2])); // +2 cm su Z
  const r = importAll(write3mf(model, 'scene-lib3mf-cm.3mf'), 'scene-lib3mf-cm.3mf');
  const S = r.models.map(summary);
  const refCx = (R.bounds.min[0] + R.bounds.max[0]) / 2;
  const cx = (b: typeof R.bounds) => (b.min[0] + b.max[0]) / 2;
  const ok =
    r.models.length === 3 &&
    near(S[0].vol, R.vol, 1e-4) && near(S[1].vol, R.vol, 1e-4) && near(S[2].vol, 2 * R.vol, 1e-4) &&
    S.every((s) => s.vol > 0) &&
    near(cx(S[0].bounds), refCx + 100, 1e-4) &&
    near(cx(S[1].bounds), -refCx - 100, 1e-4) &&
    near(S[2].bounds.min[2], R.bounds.min[2] + 20, 1e-4) &&
    r.models[0].warnings.some((w) => w.includes('millimetri'));
  check(
    '3MF scena (cm→mm, traslazione, specchio, componenti annidati) (lib3mf)',
    ok,
    `volumi ${S.map((s) => s.vol.toFixed(1)).join(' / ')} (atteso ${R.vol.toFixed(1)} / ${R.vol.toFixed(1)} / ${(2 * R.vol).toFixed(1)}); centri X ${S.slice(0, 2).map((s) => cx(s.bounds).toFixed(2)).join(', ')}`,
  );
}

// --- errori gestiti
for (const [label, buf, name] of [
  ['3MF corrotto', toAB(Buffer.from('PK\u0003\u0004 non è uno zip')), 'bad.3mf'],
  ['formato sconosciuto', toAB(Buffer.from('ciao mondo')), 'x.dat'],
  ['OBJ senza facce', toAB(Buffer.from('v 0 0 0\nv 1 0 0\n')), 'empty.obj'],
] as [string, ArrayBuffer, string][]) {
  let msg = '';
  try {
    importAll(buf, name);
  } catch (e) {
    msg = e instanceof Error ? e.message : String(e);
  }
  check(`errore gestito: ${label}`, msg.length > 0, msg || 'nessun errore sollevato');
}

// --- compatibilità con il motore di taglio della Fase 0 (T1 su modelli importati)
const t1 = TEST_CASES.find((t) => t.id === 'T1-spalla')!;
const runT1 = (label: string, mesh: IndexedMesh) => {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(mesh.positions as Float32Array, 3));
  g.setIndex(new BufferAttribute(mesh.indices, 1));
  // l'indice è già riordinato da ingest: un nuovo BVH lo riordinerebbe di nuovo → indirect
  const bvh = new MeshBVH(g, { verbose: false, indirect: true });
  const q = createSurfaceQuery(g, bvh);
  const dense = densifyPath(t1.buildControlPoints(q), true, q);
  const res = cutMeshAlongPath(mesh, dense, { manifold: wasm, checkSelfIntersections: true });
  const v = res.parts.map((p) => p.topology.signedVolume);
  check(`taglio T1 su modello ${label}`, res.report.ok, `parti ${v.map((x) => x.toFixed(1)).join(' + ')} mm³, ${res.report.verdict.filter((x) => x.startsWith('✘')).length} condizioni fallite`);
  return v;
};
const vStl = runT1('STL', refMesh);
meshObj = importAll(toAB(readFileSync(resolve(outDir, 'humanoid-three-exporter.obj'))), 'h.obj').models[0].record.mesh;
const vObj = runT1('OBJ', meshObj);
const v3mf = runT1('3MF', mesh3mf!);
check('stessi volumi tagliati con STL / OBJ / 3MF', near(vStl[0], vObj[0], 1e-6) && near(vStl[0], v3mf[0], 1e-6), `${vStl[0].toFixed(3)} / ${vObj[0].toFixed(3)} / ${v3mf[0].toFixed(3)}`);
check('modello 3MF importato accettato da Manifold', manifoldCheck(wasm, mesh3mf!).ok, 'Manifold-3D');

console.log(`\n${results.filter((r) => r.ok).length}/${results.length} superati`);
writeFileSync(resolve(root, 'test-output/io-results.json'), JSON.stringify(results, null, 2));
process.exit(results.every((r) => r.ok) ? 0 : 1);
