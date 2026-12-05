import type { GeometryRecord, GeometryStore } from './geometryStore';
import { restoreGeometry } from './geometryStore';

/**
 * Archivio locale dei progetti (Fase 9) su IndexedDB, usato dal worker.
 * Nessun dato viene inviato al server.
 *
 *  - `geometries`: una voce per versione di geometria (id immutabile): posizioni,
 *    indice e radici del BVH. Ogni geometria è scritta UNA sola volta e condivisa
 *    da progetti, salvataggi automatici e stati della cronologia.
 *    Le radici del BVH vengono conservate: ricostruirlo cambierebbe l'ordine dei
 *    triangoli (gli indici di faccia memorizzati nei percorsi diventerebbero errati).
 *  - `projects`: documento, cronologia completa, impostazioni e id delle geometrie.
 *    La cronologia è salvata come un unico valore: la serializzazione strutturata
 *    conserva i riferimenti condivisi tra gli stati (niente duplicazioni).
 */
export const AUTOSAVE_ID = '__autosave__';
const DB_NAME = 'vibecut';
const DB_VERSION = 1;

export interface StoredGeometry {
  id: string;
  label: string;
  positions: Float32Array;
  indices: Uint32Array;
  bvhRoots: ArrayBuffer[];
  bytes: number;
}

export interface ProjectRecord {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** stato dell'applicazione: cronologia, cursore, impostazioni (strutture semplici) */
  state: unknown;
  geometryIds: string[];
  components: number;
  bytes: number;
  appVersion: string;
}

export type ProjectSummary = Omit<ProjectRecord, 'state' | 'geometryIds'>;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('geometries')) db.createObjectStore('geometries', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(new Error('IndexedDB non disponibile: ' + (req.error?.message ?? 'errore sconosciuto')));
    });
  }
  return dbPromise;
}

const reqP = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
const txDone = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('transazione fallita'));
    tx.onabort = () => reject(tx.error ?? new Error('transazione annullata (spazio esaurito?)'));
  });

/**
 * Salva un progetto. Scrive solo le geometrie non ancora presenti.
 * Restituisce quante geometrie sono state scritte e i byte totali del progetto.
 */
export async function saveProject(store: GeometryStore, p: { id: string; name: string; state: unknown; geometryIds: string[]; components: number; appVersion: string }) {
  const db = await openDb();
  const existing = new Set<string>(await reqP(db.transaction('geometries').objectStore('geometries').getAllKeys() as IDBRequest<string[]>));
  const tx = db.transaction(['geometries', 'projects'], 'readwrite');
  const gs = tx.objectStore('geometries');
  let written = 0;
  let bytes = 0;
  for (const id of p.geometryIds) {
    const r: GeometryRecord = store.get(id);
    const b = r.mesh.positions.byteLength + r.mesh.indices.byteLength + r.bvhRoots.reduce((s, x) => s + x.byteLength, 0);
    bytes += b;
    if (existing.has(id)) continue;
    const rec: StoredGeometry = { id, label: r.label, positions: r.mesh.positions as Float32Array, indices: r.mesh.indices, bvhRoots: r.bvhRoots, bytes: b };
    gs.put(rec);
    written++;
  }
  const ps = tx.objectStore('projects');
  const prev = (await reqP(ps.get(p.id) as IDBRequest<ProjectRecord | undefined>)) ?? null;
  const now = Date.now();
  const rec: ProjectRecord = { id: p.id, name: p.name, createdAt: prev?.createdAt ?? now, updatedAt: now, state: p.state, geometryIds: p.geometryIds, components: p.components, bytes, appVersion: p.appVersion };
  ps.put(rec);
  await txDone(tx);
  return { written, bytes, updatedAt: now };
}

/** Carica un progetto: le geometrie vengono ripristinate nell'archivio del worker. */
export async function loadProject(store: GeometryStore, id: string) {
  const db = await openDb();
  const tx = db.transaction(['projects', 'geometries']);
  const rec = await reqP(tx.objectStore('projects').get(id) as IDBRequest<ProjectRecord | undefined>);
  if (!rec) throw new Error('Progetto non trovato.');
  const gs = tx.objectStore('geometries');
  const missing: string[] = [];
  const info: Record<string, { label: string; stats: GeometryRecord['stats'] }> = {};
  for (const gid of rec.geometryIds) {
    if (store.has(gid)) {
      const r = store.get(gid);
      info[gid] = { label: r.label, stats: r.stats };
      continue;
    }
    const g = await reqP(gs.get(gid) as IDBRequest<StoredGeometry | undefined>);
    if (!g) {
      missing.push(gid);
      continue;
    }
    const r = store.add(restoreGeometry(g.id, { positions: g.positions, indices: g.indices }, g.bvhRoots, g.label));
    info[gid] = { label: r.label, stats: r.stats };
  }
  if (missing.length) throw new Error(`Progetto danneggiato: ${missing.length} geometrie mancanti nell'archivio locale.`);
  return { record: rec, geometryInfo: info };
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const db = await openDb();
  const all = await reqP(db.transaction('projects').objectStore('projects').getAll() as IDBRequest<ProjectRecord[]>);
  return all.map(({ state: _s, geometryIds: _g, ...rest }) => rest).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function renameProject(id: string, name: string) {
  const db = await openDb();
  const tx = db.transaction('projects', 'readwrite');
  const ps = tx.objectStore('projects');
  const rec = await reqP(ps.get(id) as IDBRequest<ProjectRecord | undefined>);
  if (!rec) throw new Error('Progetto non trovato.');
  ps.put({ ...rec, name });
  await txDone(tx);
}

/** Elimina un progetto e le geometrie non più usate da nessun altro progetto. */
export async function deleteProject(id: string) {
  const db = await openDb();
  const tx = db.transaction(['projects', 'geometries'], 'readwrite');
  const ps = tx.objectStore('projects');
  ps.delete(id);
  await txDone(tx);
  return collectGarbage();
}

/** Rimuove dall'archivio le geometrie non referenziate da alcun progetto (salvataggio automatico incluso). */
export async function collectGarbage() {
  const db = await openDb();
  const projects = await reqP(db.transaction('projects').objectStore('projects').getAll() as IDBRequest<ProjectRecord[]>);
  const used = new Set(projects.flatMap((p) => p.geometryIds));
  const tx = db.transaction('geometries', 'readwrite');
  const gs = tx.objectStore('geometries');
  const keys = await reqP(gs.getAllKeys() as IDBRequest<string[]>);
  let removed = 0;
  for (const k of keys) {
    if (!used.has(k)) {
      gs.delete(k);
      removed++;
    }
  }
  await txDone(tx);
  return { removed };
}

export async function storageInfo() {
  const db = await openDb();
  const geoms = await reqP(db.transaction('geometries').objectStore('geometries').getAll() as IDBRequest<StoredGeometry[]>);
  const est = typeof navigator !== 'undefined' && navigator.storage?.estimate ? await navigator.storage.estimate() : null;
  return { geometries: geoms.length, bytes: geoms.reduce((s, g) => s + g.bytes, 0), quota: est?.quota ?? null, usage: est?.usage ?? null };
}
