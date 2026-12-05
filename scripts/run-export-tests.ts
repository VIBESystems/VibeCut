/**
 * Test Fase 8 – esportazione STL / OBJ / 3MF con verifiche esterne:
 *  - reimportazione con l'importatore di VibeCut;
 *  - lettura con lib3mf (libreria ufficiale 3MF Consortium);
 *  - Bambu Studio (CLI): --info, riesportazione come progetto, slicing;
 *  - Blender (headless): importazione STL e OBJ.
 * Se un programma esterno non è disponibile il relativo test risulta NON VERIFICATO (fallito).
 *   npm run test:export
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import lib3mf from '@3mfconsortium/lib3mf';
import { unzipSync } from 'fflate';
import { BufferAttribute, BufferGeometry, Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { importModelFile } from '../src/engine/io/importModel';
import { initManifold } from '../src/engine/manifoldAdapter';
import { computeStats } from '../src/engine/meshStats';
import { weldSoup } from '../src/engine/stl';
import { bake } from '../src/engine/io/exporters';
import type { ExportData, ExportRequestItem } from '../src/model/exportOps';
import { GeometryStore } from '../src/model/geometryStore';
import { runOperation } from '../src/model/operations';
import '../src/model/registerAllOperations';
import { densifyPath } from '../src/path/pathOps';
import { createSurfaceQuery } from '../src/path/surfaceQuery';
import { TEST_CASES } from '../src/testing/testCases';
import { assert, cube, loadModel, near, ROOT, Suite } from './lib/harness';

const T = new Suite('Fase 8 – esportazione');
const OUT = resolve(ROOT, 'test-output/export');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const BAMBU = '/Applications/BambuStudio.app/Contents/MacOS/BambuStudio';
const BLENDER = '/Applications/Blender.app/Contents/MacOS/Blender';
const wasm = await initManifold();
const store = new GeometryStore();
const ctx = { store, manifold: async () => wasm, progress: () => {} };
const toAB = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

// --- scena: umanoide tagliato alla spalla (2 parti colorate, braccio ruotato e spostato) + gruppo di 2 cubi
const hum = store.create(loadModel('humanoid-standard.stl'), 'umanoide');
const g = new BufferGeometry();
g.setAttribute('position', new BufferAttribute(hum.mesh.positions as Float32Array, 3));
g.setIndex(new BufferAttribute(hum.mesh.indices, 1));
const bvh = MeshBVH.deserialize({ version: 1, roots: hum.bvhRoots, index: hum.mesh.indices, indirectBuffer: null } as never, g, { setIndex: false });
const q = createSurfaceQuery(g, bvh);
const sc = await runOperation({ type: 'surfaceCut', geometryId: hum.id, path: densifyPath(TEST_CASES[0].buildControlPoints(q), true, q), checkSelfIntersections: false }, ctx);
const [arm, body] = sc.geometries;
const c1 = store.create(cube(8), 'cubo1'), c2 = store.create(cube(6), 'cubo2');
const mat = (pos: [number, number, number], rotDeg: [number, number, number] = [0, 0, 0]) =>
  new Matrix4().compose(new Vector3(...pos), new Quaternion().setFromEuler(new Euler(...(rotDeg.map((d) => (d * Math.PI) / 180) as [number, number, number]))), new Vector3(1, 1, 1)).elements;
const items: ExportRequestItem[] = [
  { name: 'Busto', geometryId: body.id, matrix: mat([0, 0, 0]), color: '#c0c4cc', materialName: 'Resina grigia' },
  { name: 'Braccio sinistro', geometryId: arm.id, matrix: mat([30, 0, -20], [0, 25, 0]), color: '#d9a05b', materialName: 'Resina ocra' },
  { name: 'Cubo A', geometryId: c1.id, matrix: mat([-60, 0, 0]), color: '#3e83f8', group: { id: 'g1', name: 'Basetta' } },
  { name: 'Cubo B', geometryId: c2.id, matrix: mat([-60, 20, 0], [0, 0, 30]), color: '#46a758', group: { id: 'g1', name: 'Basetta' } },
];
const expectedWorld = items.map((it) => computeStats(bake({ ...it, mesh: store.get(it.geometryId).mesh })));

const exp = async (format: 'stl' | 'obj' | '3mf', separate = false, list = items, verify: 'block' | 'warn' | 'skip' = 'block', placement: 'relative' | 'bed' = 'relative') => {
  const out = await runOperation({ type: 'export', format, items: list, separate, verify, colors: true, baseName: 'scena', placement }, ctx);
  const d = out.data as unknown as ExportData;
  writeFileSync(resolve(OUT, d.file.name.replace('scena', `scena-${format}${separate ? '-separati' : ''}`)), d.file.data);
  return d;
};
const run = (cmd: string, args: string[], timeout = 240000) => execFileSync(cmd, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });

let d3mf: ExportData;
await T.step('3MF: reimportazione con VibeCut (oggetti, nomi, colori, posizioni, volumi; gruppo come oggetto multiparte)', async () => {
  d3mf = await exp('3mf');
  assert(d3mf.checks.every((c) => c.closed && c.manifold), 'verifica');
  const r = importModelFile(toAB(d3mf.file.data), 'scena.3mf');
  assert(r.objects.length === 3, `oggetti ${r.objects.length}`);
  const byName = new Map(r.objects.map((o) => [o.name, o]));
  for (const [i, it] of items.slice(0, 2).entries()) {
    const o = byName.get(it.name)!;
    assert(o && o.material?.color === it.color && o.material?.name === it.materialName, `${it.name}: ${o?.material?.color}`);
    const st = computeStats(weldSoup(o.soup).mesh);
    assert(near(st.volume, expectedWorld[i].volume, 1e-5) && st.bounds.min.every((v, k) => Math.abs(v - expectedWorld[i].bounds.min[k]) < 1e-3), `${it.name} posizione/volume`);
  }
  const base = byName.get('Basetta')!;
  assert(base && computeStats(weldSoup(base.soup).mesh).shellCount === 2, 'gruppo');
  return `${r.objects.map((o) => `${o.name} ${o.material?.color ?? ''}`).join(' · ')} · ${(d3mf.file.data.length / 1024).toFixed(0)} KB`;
});

await T.step('3MF: lettura con lib3mf (validità formale, oggetti, materiali, build)', async () => {
  const L = await lib3mf();
  const W = new L.CWrapper();
  L.FS.writeFile('/in.3mf', d3mf.file.data);
  const model = W.CreateModel();
  model.QueryReader('3mf').ReadFromFile('/in.3mf');
  const objs = model.GetMeshObjects();
  let nObj = 0;
  while (objs.MoveNext()) nObj++;
  const bi = model.GetBuildItems();
  let nItems = 0;
  while (bi.MoveNext()) nItems++;
  const mats = model.GetBaseMaterialGroups();
  let nMat = 0;
  while (mats.MoveNext()) nMat += mats.GetCurrentBaseMaterialGroup().GetCount();
  assert(nObj === 4 && nItems === 3 && nMat === 4, `${nObj} oggetti mesh, ${nItems} elementi, ${nMat} materiali`);
  return `${nObj} oggetti mesh, ${nItems} elementi di build, ${nMat} materiali`;
});

const has = (p: string) => existsSync(p);
await T.step('Bambu Studio CLI --info: ogni oggetto letto, manifold, triangoli e volume corretti', () => {
  if (!has(BAMBU)) throw new Error('NON VERIFICATO: Bambu Studio non installato');
  const out = run(BAMBU, ['--info', resolve(OUT, 'scena-3mf.3mf')]);
  const blocks = out.split(/\n(?=\[)/).filter((b) => b.includes('number_of_facets'));
  const facets = blocks.map((b) => Number(/number_of_facets = (\d+)/.exec(b)![1]));
  const manifold = blocks.map((b) => /manifold = (\w+)/.exec(b)![1]);
  const expectedFacets = [store.get(body.id).stats.triangles, store.get(arm.id).stats.triangles, 24].sort((a, b) => a - b);
  assert(blocks.length === 3 && manifold.every((m) => m === 'yes'), out.slice(-600));
  assert(JSON.stringify([...facets].sort((a, b) => a - b)) === JSON.stringify(expectedFacets), `facce ${facets} attese ${expectedFacets}`);
  return `3 oggetti, manifold = yes, facce ${facets.join(' / ')}`;
});

await T.step('Bambu Studio CLI: riesportazione come progetto Bambu e reimportazione (nomi e parti conservati)', () => {
  if (!has(BAMBU)) throw new Error('NON VERIFICATO: Bambu Studio non installato');
  const dst = resolve(OUT, 'scena-bambu-project.3mf');
  run(BAMBU, ['--export-3mf', dst, resolve(OUT, 'scena-3mf.3mf')]);
  assert(existsSync(dst), 'progetto non creato');
  const files = unzipSync(readFileSync(dst));
  const settings = new TextDecoder().decode(files['Metadata/model_settings.config']);
  const names = [...settings.matchAll(/<object id="\d+">\s*<metadata key="name" value="([^"]+)"/g)].map((m) => m[1]);
  const r = importModelFile(toAB(readFileSync(dst)), 'progetto.3mf');
  assert(r.objects.length === 3 && ['Busto', 'Braccio sinistro', 'Basetta'].every((n) => names.includes(n)), `oggetti Bambu: ${names.join(', ')}`);
  const parts = (settings.match(/<part /g) ?? []).length;
  assert(parts === 4, `parti ${parts}`);
  return `oggetti nel progetto Bambu: ${names.join(', ')} · ${parts} parti (la Basetta ha 2 parti)`;
});

await T.step('Bambu Studio CLI: slicing del 3MF esportato con "appoggia sul piano" (G-code generato)', async () => {
  if (!has(BAMBU)) throw new Error('NON VERIFICATO: Bambu Studio non installato');
  // la CLI senza profilo stampante usa un volume 200×200×100 mm: scena scalata al 75% (umanoide 91 mm)
  const S = new Matrix4().makeScale(0.75, 0.75, 0.75);
  const scaled = items.map((it) => ({ ...it, matrix: new Matrix4().multiplyMatrices(S, new Matrix4().fromArray(it.matrix)).elements }));
  const bed = await runOperation({ type: 'export', format: '3mf', items: scaled, separate: false, verify: 'block', colors: true, baseName: 'scena', placement: 'bed', bedCenter: [100, 100] }, ctx); // la CLI senza profilo stampante usa un piatto 200×200 mm
  const bedFile = resolve(OUT, 'scena-3mf-piano.3mf');
  writeFileSync(bedFile, (bed.data as unknown as ExportData).file.data);
  const dir = resolve(OUT, 'slice');
  mkdirSync(dir, { recursive: true });
  let log = '';
  try {
    log = run(BAMBU, ['--slice', '0', '--arrange', '1', '--ensure-on-bed', '--outputdir', dir, bedFile], 480000);
  } catch (e) {
    log = String((e as { stdout?: string }).stdout ?? '') + String((e as { stderr?: string }).stderr ?? e);
  }
  const produced = readdirSync(dir);
  const gcode = produced.find((f) => /\.gcode$/.test(f));
  const result = produced.includes('result.json') ? readFileSync(resolve(dir, 'result.json'), 'utf8') : '';
  assert(gcode, `nessun G-code: ${produced.join(', ')} · ${result.slice(0, 300)} · ${log.split('\n').filter((l) => /error|fail/i.test(l)).slice(-3).join(' | ')}`);
  const g = readFileSync(resolve(dir, gcode), 'utf8');
  const layers = Number(/; total layer number: (\d+)/.exec(g)?.[1] ?? 0);
  assert(layers > 50, `layer ${layers}`);
  const cols = /; filament_colour = (.*)/.exec(g)?.[1] ?? '';
  return `${gcode} · ${(g.length / 1048576).toFixed(1)} MB · ${layers} layer · filament_colour: ${cols}`;
});

await T.step('OBJ + MTL: reimportazione con VibeCut e lettura con Blender (oggetti e colori)', async () => {
  const d = await exp('obj');
  const files = unzipSync(d.file.data);
  const objName = Object.keys(files).find((f) => f.endsWith('.obj'))!;
  const r = importModelFile(toAB(files[objName]), objName);
  assert(r.objects.length === 4, `oggetti ${r.objects.length}`);
  r.objects.forEach((o, i) => assert(near(computeStats(weldSoup(o.soup).mesh).volume, expectedWorld[i].volume, 1e-4), `volume ${o.name}`));
  mkdirSync(resolve(OUT, 'obj'), { recursive: true });
  for (const [n, b] of Object.entries(files)) writeFileSync(resolve(OUT, 'obj', n), b);
  if (!has(BLENDER)) throw new Error('NON VERIFICATO (Blender non installato); reimportazione VibeCut riuscita');
  const py = `import bpy,json
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.obj_import(filepath=r"${resolve(OUT, 'obj', objName)}")
out=[]
for o in bpy.context.scene.objects:
  if o.type=='MESH':
    m=o.active_material
    out.append({'n':o.name,'f':len(o.data.polygons),'c':[round(x,3) for x in m.diffuse_color[:3]] if m else None})
print('VCJSON'+json.dumps(out))`;
  const res = run(BLENDER, ['-b', '--factory-startup', '--python-expr', py]);
  const data = JSON.parse(res.split('VCJSON')[1].split('\n')[0]) as { n: string; f: number; c: number[] | null }[];
  assert(data.length === 4 && data.every((o) => o.c), JSON.stringify(data));
  return `Blender: ${data.map((o) => `${o.n} (${o.f} facce)`).join(', ')}`;
});

await T.step('STL: reimportazione con VibeCut e lettura con Blender', async () => {
  const d = await exp('stl');
  const r = importModelFile(toAB(d.file.data), 'scena.stl');
  const st = computeStats(weldSoup(r.objects[0].soup).mesh);
  const totTri = expectedWorld.reduce((s, x) => s + x.triangles, 0);
  assert(st.triangles === totTri && near(st.volume, expectedWorld.reduce((s, x) => s + x.volume, 0), 1e-4), `${st.triangles} / ${totTri}`);
  assert(d.warnings.some((w) => w.includes('STL non supporta colori')), 'avviso colori');
  if (!has(BLENDER)) throw new Error('NON VERIFICATO (Blender non installato); reimportazione VibeCut riuscita');
  const py = `import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.stl_import(filepath=r"${resolve(OUT, 'scena-stl.stl')}")
print('VCTRI', sum(len(o.data.polygons) for o in bpy.context.scene.objects if o.type=='MESH'))`;
  const res = run(BLENDER, ['-b', '--factory-startup', '--python-expr', py]);
  const n = Number(/VCTRI (\d+)/.exec(res)![1]);
  assert(n === totTri, `Blender: ${n}`);
  return `${totTri} triangoli (VibeCut e Blender), avviso "nessun colore" presente`;
});

await T.step('esportazione separata: ZIP con un file per componente', async () => {
  const d = await exp('3mf', true);
  const files = unzipSync(d.file.data);
  const names = Object.keys(files).sort();
  assert(names.length === 4 && names.every((n) => n.endsWith('.3mf')), names.join());
  for (const n of names) assert(importModelFile(toAB(files[n]), n).objects.length === 1, n);
  return names.join(', ');
});

await T.step('esportazione della sola selezione', async () => {
  const d = await exp('3mf', false, items.slice(0, 1));
  const r = importModelFile(toAB(d.file.data), 's.3mf');
  assert(r.objects.length === 1 && r.objects[0].name === 'Busto', r.objects.map((o) => o.name).join());
  return '1 oggetto: Busto';
});

await T.step('geometria non chiusa: esportazione bloccata (o consentita con avviso)', async () => {
  const open = store.create({ positions: cube(5).positions, indices: cube(5).indices.slice(3) }, 'aperto');
  const list = [{ name: 'Aperto', geometryId: open.id, matrix: mat([0, 0, 0]), color: '#ffffff' }];
  let msg = '';
  try {
    await exp('3mf', false, list, 'block');
  } catch (e) {
    msg = (e as Error).message;
  }
  assert(/annullata/.test(msg), msg);
  const d = await exp('3mf', false, list, 'warn');
  assert(d.warnings.length > 0, 'avviso');
  return msg.slice(0, 110);
});

T.finish('export-results.json');
