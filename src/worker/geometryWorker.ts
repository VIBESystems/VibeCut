/// <reference lib="webworker" />
/**
 * Worker geometrico: possiede l'archivio delle geometrie e esegue tutte le
 * elaborazioni pesanti (import, preparazione, analisi, operazioni, taglio).
 * Il thread principale invia solo identificativi e parametri.
 */
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { cutMeshAlongPath } from '../engine/cutEngine';
import { importModelFile } from '../engine/io/importModel';
import { initManifold } from '../engine/manifoldAdapter';
import { CutError } from '../engine/types';
import { analyzeMesh } from '../model/analysis';
import { GeometryStore, type GeometryRecord } from '../model/geometryStore';
import { ingestObject } from '../model/ingest';
import { runOperation } from '../model/operations';
import '../model/registerAllOperations';
import type { GeometryPayload, ImportedObjectPayload, PartPayload, WorkerRequest, WorkerResponse } from './protocol';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const store = new GeometryStore();
const manifold = () => initManifold(() => wasmUrl);

const post = (msg: WorkerResponse, transfer: Transferable[] = []) => ctx.postMessage(msg, transfer);
const memory = () => ({ geometries: store.size, bytes: store.bytes() });

/** Copie trasferibili dei buffer (il worker conserva gli originali). */
function payload(r: GeometryRecord, transfer: Transferable[]): GeometryPayload {
  const positions = (r.mesh.positions as Float32Array).slice();
  const indices = r.mesh.indices.slice();
  const normals = r.normals.slice();
  const edges = r.edges.slice();
  const bvhRoots = r.bvhRoots.map((b) => b.slice(0));
  transfer.push(positions.buffer, indices.buffer, normals.buffer, edges.buffer, ...bvhRoots);
  return { geometryId: r.id, label: r.label, positions, indices, normals, edges, bvhRoots, stats: r.stats };
}

ctx.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  const t0 = performance.now();
  const progress = (stage: string) => post({ type: 'progress', id: req.id, stage });
  try {
    switch (req.type) {
      case 'import': {
        progress(`Lettura di ${req.fileName}`);
        const { format, objects } = importModelFile(req.buffer, req.fileName);
        const transfer: Transferable[] = [];
        const out: ImportedObjectPayload[] = [];
        objects.forEach((obj, i) => {
          progress(`Preparazione ${obj.name} (${i + 1}/${objects.length})`);
          const scale = format === '3mf' ? 1 : req.unitScale; // il 3MF dichiara la propria unità
          const m = ingestObject(obj, scale);
          store.add(m.record);
          out.push({ name: m.name, warnings: m.warnings, weld: m.weld, material: m.material, geometry: payload(m.record, transfer) });
        });
        post({ type: 'imported', id: req.id, format, objects: out, ms: performance.now() - t0, memory: memory() }, transfer);
        manifold().catch(() => {}); // pre-carica il WASM
        return;
      }
      case 'fetch': {
        const transfer: Transferable[] = [];
        post({ type: 'fetched', id: req.id, geometry: payload(store.get(req.geometryId), transfer) }, transfer);
        return;
      }
      case 'analyze': {
        progress('Analisi della mesh');
        const r = store.get(req.geometryId);
        const analysis = analyzeMesh(r.mesh, await manifold(), { selfIntersections: req.selfIntersections });
        post({ type: 'analyzed', id: req.id, geometryId: req.geometryId, analysis });
        return;
      }
      case 'op': {
        const res = await runOperation(req.op, { store, manifold, progress });
        const transfer: Transferable[] = [];
        const geometries = res.geometries.map((g) => payload(g, transfer));
        // file prodotti (esportazione): trasferiti, non copiati
        const f = (res.data as { file?: { data: Uint8Array } }).file;
        if (f?.data) transfer.push(f.data.buffer as ArrayBuffer);
        post({ type: 'opDone', id: req.id, geometries, data: res.data, ms: performance.now() - t0, memory: memory() }, transfer);
        return;
      }
      case 'retain': {
        const released = store.retainOnly(new Set(req.keep));
        post({ type: 'retained', id: req.id, released, memory: memory() });
        return;
      }
      case 'cut': {
        // percorso del prototipo Fase 0 (immutato)
        const r = store.get(req.geometryId);
        progress('Inizializzazione Manifold (WASM)');
        const res = cutMeshAlongPath(r.mesh, req.path, { manifold: await manifold(), checkSelfIntersections: req.checkSelfIntersections, onProgress: progress });
        const transfer: Transferable[] = [];
        const parts: PartPayload[] = res.parts.map((p) => {
          const positions = p.mesh.positions as Float32Array;
          transfer.push(positions.buffer, p.mesh.indices.buffer, p.capMask.buffer);
          return { name: p.name, positions, indices: p.mesh.indices, capMask: p.capMask, topology: p.topology, manifold: p.manifold, selfIntersections: p.selfIntersections };
        });
        transfer.push(res.loop.buffer);
        post({ type: 'cutDone', id: req.id, parts, loop: res.loop, report: res.report, ms: performance.now() - t0 }, transfer);
        return;
      }
    }
  } catch (e) {
    if (e instanceof CutError) post({ type: 'error', id: req.id, code: e.code, message: e.message, where: e.where });
    else post({ type: 'error', id: req.id, message: e instanceof Error ? e.message : String(e) });
  }
};
