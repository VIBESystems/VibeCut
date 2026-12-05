/**
 * Test Fase 7 – materiali e colori importati dai 3MF.
 * Riferimenti indipendenti: 3MF scritti da lib3mf (materiali standard) e un vero
 * progetto di Bambu Studio generato dalla sua riga di comando.
 *   npm run test:components
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import lib3mf from '@3mfconsortium/lib3mf';
import { importModelFile } from '../src/engine/io/importModel';
import { assert, cube, loadModel, near, ROOT, Suite } from './lib/harness';
import type { IndexedMesh } from '../src/engine/types';

const T = new Suite('Fase 7 – materiali e colori');
const L = await lib3mf();
const W = new L.CWrapper();
const toAB = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

const pos = (x: number, y: number, z: number) => {
  const p = new L.sPosition();
  p.set_Coordinates0(x); p.set_Coordinates1(y); p.set_Coordinates2(z);
  return p;
};
const col = (r: number, g: number, b: number) => {
  const c = new L.sColor();
  c.set_Red(r); c.set_Green(g); c.set_Blue(b); c.set_Alpha(255);
  return c;
};
const addMesh = (model: any, name: string, m: IndexedMesh, dx = 0) => {
  const o = model.AddMeshObject();
  o.SetName(name);
  for (let i = 0; i < m.positions.length; i += 3) o.AddVertex(pos(m.positions[i] + dx, m.positions[i + 1], m.positions[i + 2]));
  for (let i = 0; i < m.indices.length; i += 3) {
    const t = new L.sTriangle();
    t.set_Indices0(m.indices[i]); t.set_Indices1(m.indices[i + 1]); t.set_Indices2(m.indices[i + 2]);
    o.AddTriangle(t);
  }
  return o;
};

await T.step('3MF con materiali di base per oggetto (lib3mf): nome e colore di ogni componente', () => {
  const model = W.CreateModel();
  const bm = model.AddBaseMaterialGroup();
  const red = bm.AddMaterial('Resina rossa', col(200, 30, 40));
  const blue = bm.AddMaterial('PLA blu', col(20, 60, 220));
  const a = addMesh(model, 'Busto', cube(10));
  a.SetObjectLevelProperty(bm.GetResourceID(), red);
  const b = addMesh(model, 'Braccio', cube(5), 20);
  b.SetObjectLevelProperty(bm.GetResourceID(), blue);
  model.AddBuildItem(a, W.GetIdentityTransform());
  model.AddBuildItem(b, W.GetIdentityTransform());
  model.QueryWriter('3mf').WriteToFile('/mat.3mf');
  const data: Uint8Array = L.FS.readFile('/mat.3mf');
  writeFileSync(resolve(ROOT, 'test-output/io/materials-lib3mf.3mf'), data);
  const r = importModelFile(toAB(data), 'mat.3mf');
  const m = r.objects.map((o) => `${o.name}=${o.material?.name}/${o.material?.color}`);
  assert(r.objects[0].material?.name === 'Resina rossa' && r.objects[0].material?.color === '#c81e28', m.join());
  assert(r.objects[1].material?.name === 'PLA blu' && r.objects[1].material?.color === '#143cdc', m.join());
  return m.join(' · ');
});

await T.step('3MF con colori per triangolo (gruppo colori, lib3mf): colore prevalente + avviso', () => {
  const model = W.CreateModel();
  const cg = model.AddColorGroup();
  const green = cg.AddColor(col(0, 200, 0));
  const yellow = cg.AddColor(col(230, 220, 0));
  const c = cube(10);
  const o = addMesh(model, 'Dipinto', c);
  o.SetObjectLevelProperty(cg.GetResourceID(), green); // richiesto dalla specifica con proprietà per triangolo
  for (let t = 0; t < c.indices.length / 3; t++) {
    const tp = new L.sTriangleProperties();
    const id = t < 8 ? green : yellow;
    tp.set_ResourceID(cg.GetResourceID());
    tp.set_PropertyIDs0(id); tp.set_PropertyIDs1(id); tp.set_PropertyIDs2(id);
    o.SetTriangleProperties(t, tp);
  }
  model.AddBuildItem(o, W.GetIdentityTransform());
  model.QueryWriter('3mf').WriteToFile('/col.3mf');
  const r = importModelFile(toAB(L.FS.readFile('/col.3mf')), 'col.3mf');
  const ob = r.objects[0];
  assert(ob.material?.color === '#00c800' && ob.warnings.some((w) => w.includes('materiali diversi')), `${ob.material?.color} ${ob.warnings}`);
  return `prevalente ${ob.material?.color} (8 triangoli su 12); avviso: ${ob.warnings[0]}`;
});

await T.step('progetto reale di Bambu Studio (CLI): oggetti, nomi, colore del filamento, posizioni', () => {
  const f = resolve(ROOT, 'test-output/bambu/proj.3mf');
  if (!existsSync(f)) throw new Error('manca test-output/bambu/proj.3mf: generarlo con la CLI di Bambu Studio (vedi docs/PHASE-7-REPORT.md)');
  const r = importModelFile(toAB(readFileSync(f)), 'proj.3mf');
  const names = r.objects.map((o) => o.name).sort();
  assert(r.objects.length === 2 && names.join() === 'humanoid-standard.stl,toro.stl', names.join());
  assert(r.objects.every((o) => o.material?.color === '#00ae42'), r.objects.map((o) => o.material?.color).join());
  // volume dell'umanoide invariato rispetto all'STL di partenza (la disposizione sul piatto è solo una trasformazione)
  const hum = r.objects.find((o) => o.name.startsWith('humanoid'))!;
  let v = 0;
  for (let i = 0; i < hum.soup.length; i += 9) {
    const s = hum.soup;
    v += (s[i] * (s[i + 4] * s[i + 8] - s[i + 5] * s[i + 7]) - s[i + 1] * (s[i + 3] * s[i + 8] - s[i + 5] * s[i + 6]) + s[i + 2] * (s[i + 3] * s[i + 7] - s[i + 4] * s[i + 6])) / 6;
  }
  const ref = loadModel('humanoid-standard.stl');
  let vr = 0;
  for (let t = 0; t < ref.indices.length; t += 3) {
    const P = ref.positions, a = 3 * ref.indices[t], b = 3 * ref.indices[t + 1], c = 3 * ref.indices[t + 2];
    vr += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
  }
  assert(near(v, vr, 1e-4), `${v} vs ${vr}`);
  return `${names.join(', ')} · colore ${r.objects[0].material?.color} (${r.objects[0].material?.name}) · volume umanoide ${v.toFixed(1)} mm³`;
});

T.finish('components-results.json');
