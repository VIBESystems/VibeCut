/**
 * Test 1.2.0 – colori per triangolo (pittura per gli slicer):
 *  - codifica della pittura di PrusaSlicer/Bambu Studio/OrcaSlicer (foglie e suddivisioni);
 *  - triangoli dipinti in parte → triangoli veri, mesh chiusa (nessun vertice a "T");
 *  - importazione 3MF: paint_color (Bambu/Orca), mmu_segmentation (Prusa), estrusori per
 *    oggetto/parte/volume, colori dei filamenti, colori per triangolo della specifica 3MF;
 *  - riempimento fino agli spigoli; propagazione dei colori in tagli, scala, riparazioni;
 *  - esportazione 3MF/OBJ e reimportazione; progetti (IndexedDB) con mesh condivisa;
 *  - Bambu Studio (CLI): riesportazione del 3MF con i colori e slicing a più filamenti.
 *   npm run test:paint
 */
import 'fake-indexeddb/auto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { importModelFile } from '../src/engine/io/importModel';
import { initManifold } from '../src/engine/manifoldAdapter';
import { analyzeTopology } from '../src/engine/meshValidation';
import { colorCounts, fillRegion, mergeFilaments } from '../src/engine/paint/faceColors';
import { decodeTree, encodeState, encodeTree, type PaintNode } from '../src/engine/paint/paintCodec';
import { refinePaintedMesh } from '../src/engine/paint/refine';
import { weldSoup } from '../src/engine/stl';
import type { IndexedMesh } from '../src/engine/types';
import type { ExportData, ExportRequestItem } from '../src/model/exportOps';
import { GeometryStore, type GeometryRecord } from '../src/model/geometryStore';
import { ingestObject } from '../src/model/ingest';
import { runOperation } from '../src/model/operations';
import '../src/model/registerAllOperations';
import { BufferAttribute, BufferGeometry } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { densifyPath } from '../src/path/pathOps';
import { createSurfaceQuery } from '../src/path/surfaceQuery';
import { TEST_CASES } from '../src/testing/testCases';
import { assert, cube, loadModel, ROOT, Suite } from './lib/harness';

const T = new Suite('1.2.0 – colori per triangolo (pittura per gli slicer)');
const OUT = resolve(ROOT, 'test-output/paint');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const BAMBU = '/Applications/BambuStudio.app/Contents/MacOS/BambuStudio';
const wasm = await initManifold();
const store = new GeometryStore();
const ctx = { store, manifold: async () => wasm, progress: () => {} };
const toAB = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const run = (cmd: string, args: string[], timeout = 240000) => execFileSync(cmd, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });

/** normale (arrotondata) di un triangolo → chiave, per confrontare colori indipendentemente dall'ordine */
function normalKey(m: IndexedMesh, t: number): string {
  const P = m.positions, I = m.indices;
  const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
  const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const l = Math.hypot(...n) || 1;
  return n.map((x) => Math.round(x / l)).join(',');
}
/** colori per faccia del cubo (per normale): {'0,0,1': [2], ...} */
function colorsByNormal(r: { mesh: IndexedMesh; faceColors: Uint8Array | null }) {
  const out: Record<string, Set<number>> = {};
  for (let t = 0; t < r.mesh.indices.length / 3; t++) (out[normalKey(r.mesh, t)] ??= new Set()).add(r.faceColors?.[t] ?? 0);
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v].sort().join('/')]));
}
function areaByColor(m: IndexedMesh, colors: ArrayLike<number>) {
  const P = m.positions, I = m.indices;
  const out: Record<number, number> = {};
  for (let t = 0; t < I.length / 3; t++) {
    const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
    const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const ar = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    out[colors[t]] = (out[colors[t]] ?? 0) + ar;
  }
  return out;
}

// ------------------------------------------------------------------ codifica

await T.step('codifica: stati interi come negli slicer ("4", "8", "0C", "1C"...) e andata/ritorno 0–32', () => {
  const exp: Record<number, string> = { 1: '4', 2: '8', 3: '0C', 4: '1C', 16: 'DC', 18: '0FC' };
  for (const [s, str] of Object.entries(exp)) assert(encodeState(Number(s)) === str, `stato ${s}: ${encodeState(Number(s))} ≠ ${str}`);
  for (let s = 0; s <= 32; s++) {
    const d = decodeTree(encodeState(s));
    assert(d && 'state' in d && d.state === s, `andata/ritorno ${s}`);
  }
  assert(decodeTree('') === null && decodeTree('XZ') === null, 'stringhe non valide');
  return Object.entries(exp).map(([s, x]) => `${s}→${x}`).join(' · ');
});

await T.step('codifica: triangoli suddivisi (figli in ordine inverso, lato speciale) e alberi casuali', () => {
  const tree: PaintNode = { split: 3, special: 0, children: [{ state: 1 }, { state: 2 }, { state: 3 }, { state: 0 }] };
  // nibble: 3 (3 lati divisi, lato 0), poi figli dal 4° al 1°: 0 | C,0 | 8 | 4 → stringa invertita
  assert(encodeTree(tree) === '480C03', encodeTree(tree));
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const gen = (d: number): PaintNode => {
    if (d > 4 || rnd() < 0.4) return { state: Math.floor(rnd() * 20) };
    const split = (1 + Math.floor(rnd() * 3)) as 1 | 2 | 3;
    return { split, special: split === 3 ? 0 : Math.floor(rnd() * 3), children: Array.from({ length: split + 1 }, () => gen(d + 1)) };
  };
  for (let i = 0; i < 200; i++) {
    const t = gen(0);
    const s = encodeTree(t);
    assert(JSON.stringify(decodeTree(s)) === JSON.stringify(t), `albero ${i}: ${s}`);
  }
  return '480C03 · 200 alberi casuali codificati e decodificati identici';
});

// ------------------------------------------------------------------ suddivisione

await T.step('pittura parziale → triangoli veri: mesh chiusa e manifold, aree per colore esatte', () => {
  const c = cube(10);
  const nT = c.indices.length / 3;
  // triangolo 0 (faccia z=0): 4 figli 1/2/1/2, il quarto ulteriormente diviso su un lato → "T" interne e sui lati
  const paint: (number | PaintNode)[] = new Array(nT).fill(0);
  paint[0] = { split: 3, special: 0, children: [{ state: 1 }, { state: 2 }, { state: 1 }, { split: 1, special: 1, children: [{ state: 2 }, { state: 1 }] }] };
  paint[5] = { split: 2, special: 2, children: [{ state: 3 }, { state: 0 }, { state: 3 }] };
  const r = refinePaintedMesh({ verts: c.positions, tris: c.indices, paint });
  const soup = new Float32Array(r.tris.length * 3);
  r.tris.forEach((v, i) => soup.set([r.verts[3 * v], r.verts[3 * v + 1], r.verts[3 * v + 2]], 3 * i));
  const w = weldSoup(soup, Uint8Array.from(r.states));
  const topo = analyzeTopology(w.mesh);
  assert(topo.closed && topo.nonManifoldEdges === 0 && w.stats.removedDegenerate === 0, JSON.stringify(topo));
  const area = areaByColor(w.mesh, w.faceAttr!);
  const A = 50; // area di un triangolo del cubo (10×10/2)
  // triangolo 0: stato 1 = 1/4+1/4+1/8, stato 2 = 1/4+1/8 · triangolo 5: stato 3 = 1/4+1/2
  assert(Math.abs(area[1] - A * 0.625) < 1e-6 && Math.abs(area[2] - A * 0.375) < 1e-6 && Math.abs(area[3] - A * 0.75) < 1e-6, JSON.stringify(area));
  return `${nT} → ${w.mesh.indices.length / 3} triangoli, chiusa e manifold · aree: 1=${area[1]} 2=${area[2]} 3=${area[3]} mm²`;
});

// ------------------------------------------------------------------ importazione 3MF

function cubeModelXml(paintAttr: (t: number) => string, extra = '') {
  const c = cube(10);
  let v = '', t = '';
  for (let i = 0; i < c.positions.length; i += 3) v += `<vertex x="${c.positions[i]}" y="${c.positions[i + 1]}" z="${c.positions[i + 2]}"/>`;
  for (let i = 0; i < c.indices.length; i += 3) t += `<triangle v1="${c.indices[i]}" v2="${c.indices[i + 1]}" v3="${c.indices[i + 2]}"${paintAttr(i / 3)}/>`;
  return `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06">${extra}<resources><object id="1" type="model"><mesh><vertices>${v}</vertices><triangles>${t}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
}
const pkg = (model: string, extra: Record<string, string> = {}) =>
  toAB(zipSync({ '3D/3dmodel.model': strToU8(model), ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, strToU8(v)])) }));

await T.step('3MF Bambu Studio/OrcaSlicer: paint_color + colori dei filamenti (project_settings.config)', () => {
  // cubo: faccia superiore (triangoli 2,3: normale +z) filamento 2, faccia z=0 (0,1) filamento 3
  const xml = cubeModelXml((t) => (t === 2 || t === 3 ? ' paint_color="8"' : t <= 1 ? ' paint_color="0C"' : ''));
  const r = importModelFile(pkg(xml, { 'Metadata/project_settings.config': JSON.stringify({ filament_colour: ['#FFFFFF', '#FF0000', '#0000FF'] }) }), 'bambu.3mf');
  assert(JSON.stringify(r.filaments) === JSON.stringify(['#ffffff', '#ff0000', '#0000ff']), `filamenti ${r.filaments}`);
  const ing = ingestObject(r.objects[0]);
  const by = colorsByNormal(ing.record);
  assert(by['0,0,1'] === '2' && by['0,0,-1'] === '3' && by['1,0,0'] === '0', JSON.stringify(by));
  return `filamenti ${r.filaments!.join(' ')} · colori per faccia ${JSON.stringify(by)}`;
});

await T.step('3MF PrusaSlicer: slic3rpe:mmu_segmentation, colori degli estrusori, estrusore per volume', () => {
  const xml = cubeModelXml((t) => (t === 2 || t === 3 ? ' slic3rpe:mmu_segmentation="1C"' : ''));
  const cfg = '; generated by PrusaSlicer\n; extruder_colour = "#FF8000";"#DB5182";"";"#3EC0FF"\n; filament_colour = "#29B2B2";"#29B2B2";"#00FF00";"#29B2B2"\n';
  const model = `<?xml version="1.0" encoding="UTF-8"?><config><object id="1" instances_count="1"><metadata type="object" key="name" value="Cubo"/><metadata type="object" key="extruder" value="1"/><volume firstid="4" lastid="5"><metadata type="volume" key="extruder" value="2"/></volume></object></config>`;
  const r = importModelFile(pkg(xml, { 'Metadata/Slic3r_PE.config': cfg, 'Metadata/Slic3r_PE_model.config': model }), 'prusa.3mf');
  assert(JSON.stringify(r.filaments) === JSON.stringify(['#ff8000', '#db5182', '#00ff00', '#3ec0ff']), `filamenti ${r.filaments}`);
  const o = r.objects[0];
  assert(o.filament === 1, `estrusore dell'oggetto ${o.filament}`);
  const ing = ingestObject(o);
  const by = colorsByNormal(ing.record);
  // triangoli 4,5 = faccia y=0 (normale -y) → volume con estrusore 2; faccia +z dipinta con 4
  assert(by['0,0,1'] === '4' && by['0,-1,0'] === '2' && by['1,0,0'] === '0', JSON.stringify(by));
  return `filamenti ${r.filaments!.join(' ')} · oggetto filamento ${o.filament} · ${JSON.stringify(by)}`;
});

await T.step('3MF Bambu: estrusore per parte (model_settings.config) e triangolo dipinto in parte, con suddivisione attiva', () => {
  const c = cube(10);
  let v = '', t = '';
  for (let i = 0; i < c.positions.length; i += 3) v += `<vertex x="${c.positions[i]}" y="${c.positions[i + 1]}" z="${c.positions[i + 2]}"/>`;
  for (let i = 0; i < c.indices.length; i += 3) t += `<triangle v1="${c.indices[i]}" v2="${c.indices[i + 1]}" v3="${c.indices[i + 2]}"${i === 0 ? ` paint_color="${encodeTree({ split: 1, special: 0, children: [{ state: 2 }, { state: 0 }] })}"` : ''}/>`;
  const mesh = (id: number) => `<object id="${id}" type="model"><mesh><vertices>${v}</vertices><triangles>${t}</triangles></mesh></object>`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${mesh(1)}${mesh(2)}<object id="3" type="model"><components><component objectid="1"/><component objectid="2" transform="1 0 0 0 1 0 0 0 1 20 0 0"/></components></object></resources><build><item objectid="3"/></build></model>`;
  const ms = `<?xml version="1.0" encoding="UTF-8"?><config><object id="3"><metadata key="name" value="Due parti"/><metadata key="extruder" value="1"/><part id="1" subtype="normal_part"><metadata key="extruder" value="0"/></part><part id="2" subtype="normal_part"><metadata key="extruder" value="3"/></part></object></config>`;
  const r = importModelFile(pkg(xml, { 'Metadata/model_settings.config': ms, 'Metadata/project_settings.config': JSON.stringify({ filament_colour: ['#111111', '#222222', '#333333'] }) }), 'parti.3mf', { splitPartialPaint: true });
  const o = r.objects[0];
  assert(o.name === 'Due parti' && o.filament === 1, `${o.name} ${o.filament}`);
  const ing = ingestObject(o);
  const cnt = colorCounts(ing.record.faceColors, ing.record.mesh.indices.length / 3);
  const topo = analyzeTopology(ing.record.mesh);
  // ogni parte: triangolo 0 diviso in 2 (metà col filamento 2) + vicino diviso per il punto a "T" → 14 triangoli;
  // parte 2: tutto il resto (anche la metà non dipinta) col filamento 3 della parte
  assert(cnt[3] === 13 && cnt[2] === 2 && cnt[0] === 13 && topo.closed && topo.nonManifoldEdges === 0, `${JSON.stringify(cnt)} ${JSON.stringify(topo)}`);
  return `${JSON.stringify(cnt)} · parte con triangolo diviso chiusa e manifold · avvisi: ${o.warnings.join(' ')}`;
});

await T.step('3MF Bambu dipinto in modo fitto (predefinito): colore prevalente, geometria invariata, taglio lungo la superficie riuscito', async () => {
  const m = loadModel('humanoid-standard.stl');
  const nT = m.indices.length / 3;
  let seed = 3;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const gen = (d: number): PaintNode => (d >= 4 || rnd() < 0.3 ? { state: rnd() < 0.5 ? 1 : 2 } : { split: 3, special: 0, children: [0, 1, 2, 3].map(() => gen(d + 1)) });
  const v: string[] = [], t: string[] = [];
  for (let i = 0; i < m.positions.length; i += 3) v.push(`<vertex x="${m.positions[i]}" y="${m.positions[i + 1]}" z="${m.positions[i + 2]}"/>`);
  for (let i = 0; i < nT; i++) t.push(`<triangle v1="${m.indices[3 * i]}" v2="${m.indices[3 * i + 1]}" v3="${m.indices[3 * i + 2]}" paint_color="${encodeTree(rnd() < 0.3 ? gen(0) : { state: 1 })}"/>`);
  const xml = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model"><mesh><vertices>${v.join('')}</vertices><triangles>${t.join('')}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
  const r = importModelFile(pkg(xml), 'fitto.3mf');
  const ing = ingestObject(r.objects[0]);
  store.add(ing.record);
  const cnt = colorCounts(ing.record.faceColors, nT);
  assert(ing.record.mesh.indices.length / 3 === nT && cnt[1] + cnt[2] === nT && r.objects[0].warnings.some((w) => /colore prevalente/.test(w)), `${ing.record.mesh.indices.length / 3} triangoli ${JSON.stringify(cnt)}`);
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(ing.record.mesh.positions as Float32Array, 3));
  g.setIndex(new BufferAttribute(ing.record.mesh.indices, 1));
  const qq = createSurfaceQuery(g, MeshBVH.deserialize({ version: 1, roots: ing.record.bvhRoots, index: ing.record.mesh.indices, indirectBuffer: null } as never, g, { setIndex: false }));
  const t1 = TEST_CASES.find((x) => x.id === 'T1-spalla')!;
  const cut = await runOperation({ type: 'surfaceCut', geometryId: ing.record.id, path: densifyPath(t1.buildControlPoints(qq), true, qq), checkSelfIntersections: true }, ctx);
  assert(cut.geometries.length === 2 && cut.geometries.every((x) => x.faceColors), 'taglio');
  return `${nT} triangoli (invariati), filamenti ${JSON.stringify(cnt)} · taglio alla spalla riuscito, colori conservati nelle 2 parti`;
});

await T.step('3MF standard: colori per triangolo (colorgroup) → filamenti', () => {
  const c = cube(10);
  let v = '', t = '';
  for (let i = 0; i < c.positions.length; i += 3) v += `<vertex x="${c.positions[i]}" y="${c.positions[i + 1]}" z="${c.positions[i + 2]}"/>`;
  for (let i = 0; i < c.indices.length; i += 3) t += `<triangle v1="${c.indices[i]}" v2="${c.indices[i + 1]}" v3="${c.indices[i + 2]}" pid="5" p1="${i / 3 < 4 ? 1 : 0}"/>`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02"><resources><m:colorgroup id="5"><m:color color="#00C800"/><m:color color="#E6DC00FF"/></m:colorgroup><object id="1" type="model" pid="5" pindex="0"><mesh><vertices>${v}</vertices><triangles>${t}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
  const r = importModelFile(pkg(xml), 'cg.3mf');
  const o = r.objects[0];
  const cnt = colorCounts(o.faceColors, 12);
  assert(r.filaments && r.filaments.length === 2 && cnt[1] + cnt[2] === 12 && (cnt[1] === 4 || cnt[2] === 4), `${r.filaments} ${JSON.stringify(cnt)}`);
  return `filamenti ${r.filaments!.join(' ')} · ${JSON.stringify(cnt)} · ${o.warnings.join(' ')}`;
});

await T.step('unione dei filamenti nel progetto: stesso colore → stesso filamento, nuovi in coda', () => {
  const m = mergeFilaments(['#ffffff', '#ff0000'], ['#FF0000', '#00ff00']);
  assert(JSON.stringify(m.list) === JSON.stringify(['#ffffff', '#ff0000', '#00ff00']) && JSON.stringify(m.map) === '[0,2,3]', JSON.stringify(m));
  return `${m.list.join(' ')} · mappa ${m.map.slice(1).join(',')}`;
});

// ------------------------------------------------------------------ riempimento e operazioni

const box = store.create(cube(10), 'cubo');
const seedTop = [...Array(12).keys()].find((t) => normalKey(box.mesh, t) === '0,0,1')!;
let painted!: GeometryRecord;
await T.step('riempimento: si ferma agli spigoli (faccia del cubo), 180° = tutto il guscio, "seed" = facce parallele', async () => {
  const face = fillRegion(box.mesh, null, seedTop, { maxAngle: 30, mode: 'edges' });
  const all = fillRegion(box.mesh, null, seedTop, { maxAngle: 180, mode: 'edges' });
  assert(face.length === 2 && all.length === 12, `${face.length} ${all.length}`);
  const r = await runOperation({ type: 'paint', geometryId: box.id, action: { kind: 'fill', seed: seedTop, color: 2, fill: { maxAngle: 30, mode: 'edges' } } }, ctx);
  painted = r.geometries[0];
  assert(painted.meshId === box.id && painted.mesh === box.mesh && colorsByNormal(painted)['0,0,1'] === '2', 'versione dipinta');
  // un secondo riempimento con un altro colore si ferma al confine di colore
  const nb = fillRegion(painted.mesh, painted.faceColors, [...Array(12).keys()].find((t) => normalKey(box.mesh, t) === '1,0,0')!, { maxAngle: 180, mode: 'edges' });
  assert(nb.length === 10, `confine di colore: ${nb.length}`);
  // umanoide: riempimento con 180° = tutto il modello (un solo guscio)
  const hum = store.create(loadModel('humanoid-standard.stl'), 'umanoide');
  const n = fillRegion(hum.mesh, null, 0, { maxAngle: 180, mode: 'edges' }).length;
  const nT = hum.mesh.indices.length / 3;
  const t0 = performance.now();
  const part = fillRegion(hum.mesh, null, 0, { maxAngle: 20, mode: 'edges' }).length;
  assert(n === nT && part < nT, `${n}/${nT} ${part}`);
  return `cubo: faccia 2 triangoli, guscio 12, confine di colore rispettato (10) · umanoide: 180° → ${n}/${nT}, 20° → ${part} (${(performance.now() - t0).toFixed(0)} ms) · la versione dipinta condivide la mesh`;
});

await T.step('pennello/cancella/sostituisci: nuove versioni, conteggi, nessuna versione se nulla cambia', async () => {
  const r1 = await runOperation({ type: 'paint', geometryId: painted.id, action: { kind: 'faces', faces: [0, 1], color: 3 } }, ctx);
  const r2 = await runOperation({ type: 'paint', geometryId: r1.geometries[0].id, action: { kind: 'replace', from: 2, to: 4 } }, ctx);
  const c2 = colorCounts(r2.geometries[0].faceColors, 12);
  const r3 = await runOperation({ type: 'paint', geometryId: r2.geometries[0].id, action: { kind: 'clear' } }, ctx);
  const r4 = await runOperation({ type: 'paint', geometryId: box.id, action: { kind: 'clear' } }, ctx);
  assert(c2[3] === 2 && c2[4] === 2 && r3.geometries[0].faceColors === null && r4.geometries.length === 0, `${JSON.stringify(c2)}`);
  return `dopo pennello+sostituzione ${JSON.stringify(c2)} · "cancella" → nessun colore · nessuna modifica → nessuna versione`;
});

await T.step('operazioni: scala e taglio planare conservano i colori; la faccia di taglio resta non dipinta', async () => {
  const sc = await runOperation({ type: 'scale', geometryId: painted.id, factor: 2 }, ctx);
  assert(colorsByNormal(sc.geometries[0])['0,0,1'] === '2' && colorsByNormal(sc.geometries[0])['1,0,0'] === '0', 'scala');
  const cut = await runOperation({ type: 'planeCut', geometryId: painted.id, planes: [{ normal: [0, 0, 1], offset: 5 }], keep: 'both', splitDisconnected: false }, ctx);
  const top = cut.geometries.find((g) => g.stats.bounds.min[2] > 4)!;
  const bottom = cut.geometries.find((g) => g.stats.bounds.max[2] < 6)!;
  const bt = colorsByNormal(top), bb = colorsByNormal(bottom);
  assert(bt['0,0,1'] === '2' && bt['0,0,-1'] === '0' && bb['0,0,1'] === '0' && bt['1,0,0'] === '0', `${JSON.stringify(bt)} ${JSON.stringify(bb)}`);
  return `scala ×2: ${JSON.stringify(colorsByNormal(sc.geometries[0]))} · parte superiore ${JSON.stringify(bt)} · inferiore ${JSON.stringify(bb)}`;
});

await T.step('taglio lungo un modello reale dipinto: i colori seguono la superficie', async () => {
  const hum = store.create(loadModel('humanoid-standard.stl'), 'umanoide');
  const nT = hum.mesh.indices.length / 3;
  const half = [...Array(nT).keys()].filter((t) => hum.mesh.positions[3 * hum.mesh.indices[3 * t] + 2] > 100);
  const p = await runOperation({ type: 'paint', geometryId: hum.id, action: { kind: 'faces', faces: half, color: 5 } }, ctx);
  const src = p.geometries[0];
  const t0 = performance.now();
  const cut = await runOperation({ type: 'planeCut', geometryId: src.id, planes: [{ normal: [0, 0, 1], offset: 60 }], keep: 'both', splitDisconnected: false }, ctx);
  const ms = performance.now() - t0;
  const up = cut.geometries.find((g) => g.stats.bounds.max[2] > 100)!;
  const area = areaByColor(up.mesh, up.faceColors!);
  const srcArea = areaByColor(src.mesh, src.faceColors!);
  assert(Math.abs(area[5] - srcArea[5]) / srcArea[5] < 0.01, `area dipinta ${area[5]} vs ${srcArea[5]}`);
  return `area col filamento 5: ${srcArea[5].toFixed(1)} → ${area[5].toFixed(1)} mm² · taglio + trasferimento ${ms.toFixed(0)} ms`;
});

// ------------------------------------------------------------------ esportazione

const filaments = ['#ffffff', '#e01010', '#1040e0', '#20b020'];
const items: ExportRequestItem[] = [{ name: 'Cubo dipinto', geometryId: painted.id, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 90, 90, 0, 1], color: filaments[0], filament: 1 }];
let d3mf: ExportData;
await T.step('esportazione 3MF: paint_color + mmu_segmentation + colori per triangolo; reimportazione identica', async () => {
  const out = await runOperation({ type: 'export', format: '3mf', items, separate: false, verify: 'block', colors: true, baseName: 'cubo', filaments }, ctx);
  d3mf = out.data as unknown as ExportData;
  writeFileSync(resolve(OUT, 'cubo-dipinto.3mf'), d3mf.file.data);
  const xml = new TextDecoder().decode(unzipSync(d3mf.file.data)['3D/3dmodel.model']);
  assert(/paint_color="8" slic3rpe:mmu_segmentation="8"/.test(xml) && /paint_color="4"/.test(xml) && /xmlns:slic3rpe=/.test(xml), 'attributi');
  const r = importModelFile(toAB(d3mf.file.data), 'cubo.3mf');
  const ing = ingestObject(r.objects[0]);
  const by = colorsByNormal(ing.record);
  // filamenti usati (1 e 2) con i loro colori, letti dalle proprietà dei triangoli
  assert(by['0,0,1'] === '2' && by['1,0,0'] === '1' && JSON.stringify(r.filaments) === JSON.stringify(filaments.slice(0, 2)), `${JSON.stringify(by)} ${r.filaments}`);
  return `reimportato: ${JSON.stringify(by)} · filamenti ${r.filaments!.join(' ')}`;
});

await T.step('esportazione OBJ: un materiale per filamento (usemtl/Kd)', async () => {
  const out = await runOperation({ type: 'export', format: 'obj', items, separate: false, verify: 'block', colors: true, baseName: 'cubo', filaments }, ctx);
  const d = out.data as unknown as ExportData;
  const files = unzipSync(d.file.data);
  const obj = new TextDecoder().decode(files['cubo.obj']), mtl = new TextDecoder().decode(files['cubo.mtl']);
  assert(/usemtl filamento_2/.test(obj) && /usemtl filamento_1/.test(obj) && /newmtl filamento_2\nKd 0\.878/.test(mtl), mtl);
  return `${(obj.match(/usemtl/g) ?? []).length} cambi di materiale · ${(mtl.match(/newmtl/g) ?? []).length} materiali`;
});

// ------------------------------------------------------------------ progetti

await T.step('progetti (IndexedDB): versioni dipinte salvate senza duplicare la mesh e ripristinate', async () => {
  const s1 = new GeometryStore();
  const g0 = s1.create(cube(10), 'cubo');
  const g1 = (await runOperation({ type: 'paint', geometryId: g0.id, action: { kind: 'faces', faces: [0, 1, 2], color: 2 } }, { ...ctx, store: s1 })).geometries[0];
  const g2 = (await runOperation({ type: 'paint', geometryId: g1.id, action: { kind: 'faces', faces: [5], color: 3 } }, { ...ctx, store: s1 })).geometries[0];
  const sv = await runOperation({ type: 'projectSave', id: 'p1', name: 'pittura', state: {}, geometryIds: [g0.id, g1.id, g2.id], components: 1, appVersion: 'test' }, { ...ctx, store: s1 });
  const s2 = new GeometryStore();
  const ld = await runOperation({ type: 'projectLoad', id: 'p1' }, { ...ctx, store: s2 });
  void ld;
  const r1 = s2.get(g1.id), r2 = s2.get(g2.id), r0 = s2.get(g0.id);
  assert(r1.mesh === r0.mesh && r2.mesh === r0.mesh && r0.faceColors === null, 'mesh condivisa dopo il ripristino');
  assert(JSON.stringify([...r2.faceColors!]) === JSON.stringify([...g2.faceColors!]), 'colori');
  const bytesMesh = g0.mesh.positions.byteLength + g0.mesh.indices.byteLength;
  assert((sv.data.bytes as number) < bytesMesh * 2 + 2000, `byte ${sv.data.bytes}`);
  return `3 versioni, 1 mesh salvata (${sv.data.bytes} byte) · colori e condivisione ripristinati`;
});

// ------------------------------------------------------------------ Bambu Studio

const has = (p: string) => existsSync(p);
await T.step('Bambu Studio CLI: riesporta il 3MF dipinto e i colori tornano identici', () => {
  if (!has(BAMBU)) throw new Error('NON VERIFICATO: Bambu Studio non installato');
  const dst = resolve(OUT, 'cubo-bambu.3mf');
  run(BAMBU, ['--export-3mf', dst, resolve(OUT, 'cubo-dipinto.3mf')]);
  const r = importModelFile(toAB(readFileSync(dst)), 'cubo-bambu.3mf');
  const ing = ingestObject(r.objects[0]);
  const by = colorsByNormal(ing.record);
  assert(by['0,0,1'] === '2', `colori dopo Bambu: ${JSON.stringify(by)} · filamenti ${r.filaments}`);
  const xml = Object.entries(unzipSync(readFileSync(dst))).filter(([k]) => k.endsWith('.model')).map(([, v]) => new TextDecoder().decode(v)).join('');
  const n = (xml.match(/paint_color="/g) ?? []).length;
  return `progetto Bambu: ${n} triangoli con paint_color · colori per faccia ${JSON.stringify(by)}`;
});

/** Profili Bambu "completi" (ereditarietà risolta) per la CLI: X1 Carbon 0.4, 0.20 mm Standard, 2 × PLA Basic. */
function bambuProfiles(dir: string, colors: string[]) {
  const B = resolve(BAMBU, '../../Resources/profiles/BBL');
  const idx = new Map<string, Record<string, unknown>>();
  const walk = (sub: string, d: string) => {
    for (const f of readdirSync(d, { withFileTypes: true })) {
      const p = resolve(d, f.name);
      if (f.isDirectory()) walk(sub, p);
      else if (f.name.endsWith('.json')) {
        try {
          const j = JSON.parse(readFileSync(p, 'utf8'));
          if (j.name) idx.set(`${sub}:${j.name}`, j);
        } catch {
          /* file non di profilo */
        }
      }
    }
  };
  for (const sub of ['machine', 'process', 'filament']) walk(sub, resolve(B, sub));
  const flat = (sub: string, name: string): Record<string, unknown> => {
    const j = idx.get(`${sub}:${name}`);
    if (!j) throw new Error(`profilo Bambu mancante: ${name}`);
    const o: Record<string, unknown> = { ...(j.inherits ? flat(sub, j.inherits as string) : {}), ...j, from: 'system' };
    delete o.inherits;
    return o;
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'machine.json'), JSON.stringify(flat('machine', 'Bambu Lab X1 Carbon 0.4 nozzle')));
  writeFileSync(resolve(dir, 'process.json'), JSON.stringify(flat('process', '0.20mm Standard @BBL X1C')));
  const f = flat('filament', 'Bambu PLA Basic @BBL X1C');
  colors.forEach((c, i) => writeFileSync(resolve(dir, `f${i + 1}.json`), JSON.stringify({ ...f, filament_colour: [c.toUpperCase()] })));
  return { settings: `${resolve(dir, 'machine.json')};${resolve(dir, 'process.json')}`, filaments: colors.map((_, i) => resolve(dir, `f${i + 1}.json`)).join(';') };
}

await T.step('Bambu Studio CLI: slicing con 2 filamenti (X1 Carbon) → cambi di filamento, secondo filamento usato', () => {
  if (!has(BAMBU)) throw new Error('NON VERIFICATO: Bambu Studio non installato');
  const dir = resolve(OUT, 'slice');
  mkdirSync(dir, { recursive: true });
  const prof = bambuProfiles(resolve(OUT, 'profiles'), filaments.slice(0, 2));
  let log = '';
  try {
    log = run(BAMBU, ['--slice', '0', '--outputdir', dir, '--load-settings', prof.settings, '--load-filaments', prof.filaments, resolve(OUT, 'cubo-dipinto.3mf')], 480000);
  } catch (e) {
    log = String((e as { stdout?: string }).stdout ?? '') + String((e as { stderr?: string }).stderr ?? e);
  }
  const produced = readdirSync(dir);
  const gcode = produced.find((f) => /\.gcode$/.test(f));
  const result = produced.includes('result.json') ? JSON.parse(readFileSync(resolve(dir, 'result.json'), 'utf8')) : null;
  assert(gcode && result?.return_code === 0, `nessun G-code: ${produced.join(', ')} · ${JSON.stringify(result)?.slice(0, 300)} · ${log.split('\n').filter((l) => /error|fail/i.test(l)).slice(-3).join(' | ')}`);
  const plate = result.sliced_plates[0];
  const fil = plate.filaments as { id: number; main_used_g: number }[];
  const g = readFileSync(resolve(dir, gcode), 'utf8');
  const cols = /; filament_colour = (.*)/.exec(g)?.[1] ?? '';
  assert(plate.filament_change_times > 0 && fil.length === 2 && fil[1].main_used_g > 0, JSON.stringify(plate).slice(0, 400));
  return `${gcode} · filament_colour ${cols} · ${plate.filament_change_times} cambi di filamento · usati ${fil.map((f) => `F${f.id} ${f.main_used_g.toFixed(2)} g`).join(', ')}`;
});

T.finish('paint-tests.json');
