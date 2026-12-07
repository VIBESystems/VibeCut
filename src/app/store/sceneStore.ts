import { useSyncExternalStore } from 'react';
import type { ModelFormat } from '../../engine/io/types';
import type { GeometryStats } from '../../engine/meshStats';
import type { MeshAnalysis } from '../../model/analysis';
import type { MemoryInfo } from '../../worker/protocol';

/**
 * Stato dell'applicazione.
 *
 * DOCUMENTO (`doc`): componenti, gruppi, trasformazioni, colori... È immutabile:
 * ogni modifica produce un nuovo documento, registrato nella CRONOLOGIA
 * (`timeline` + `cursor`). I documenti si riferiscono alle geometrie del worker
 * per `geometryId` (versioni immutabili): undo/redo non copiano mai geometrie.
 *
 * Stato NON storicizzato: selezione, impostazioni di vista, informazioni
 * derivate sulle geometrie (statistiche, analisi), operazioni in corso, notifiche.
 */

export type Vec3 = [number, number, number];
export type DisplayMode = 'solid' | 'wireframe' | 'solid+wire';

export interface Transform {
  position: Vec3;
  /** gradi, ordine XYZ */
  rotation: Vec3;
  scale: Vec3;
}

export const IDENTITY_TRANSFORM: Transform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };

export interface ComponentDoc {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  /** versione di lavoro corrente */
  geometryId: string;
  /** geometria come importata/creata (mai modificata) */
  originalGeometryId: string;
  transform: Transform;
  /** posizione al momento dell'importazione/creazione ("ripristina posizione") */
  originalTransform: Transform;
  groupId: string | null;
  source: { fileName: string; format: ModelFormat | 'derived' };
  material?: { name?: string; color?: string };
  /**
   * filamento base per lo slicer (1 = primo, dalla 1.2.0): con un filamento assegnato,
   * `color` è il colore del filamento; i triangoli dipinti hanno i propri colori (geometria)
   */
  filament?: number;
  /** dati specifici delle fasi successive (es. incastri, percorsi) */
  meta?: Record<string, unknown>;
}

/** Filamento del progetto (posizione nell'elenco = numero dell'estrusore/AMS). */
export interface Filament {
  color: string;
  name?: string;
}

export interface GroupDoc {
  id: string;
  name: string;
  visible: boolean;
}

export interface SceneDoc {
  components: ComponentDoc[];
  groups: GroupDoc[];
  /** filamenti per la stampa multicolore (1.2.0) */
  filaments?: Filament[];
  /** dati di progetto delle fasi successive (percorsi di taglio, incastri, ...) */
  extras: Record<string, unknown>;
}

export interface HistoryEntry {
  label: string;
  time: number;
  doc: SceneDoc;
}

export interface GeometryInfo {
  label: string;
  stats: GeometryStats;
  /** triangoli dipinti per filamento (assente = nessuna pittura) */
  paint?: Record<number, number>;
  analysis?: MeshAnalysis | 'pending' | { error: string };
}

export interface Operation {
  id: number;
  label: string;
  stage: string;
}

export interface Notice {
  id: number;
  kind: 'error' | 'warning' | 'info' | 'success';
  text: string;
}

export interface SceneState {
  doc: SceneDoc;
  timeline: HistoryEntry[];
  cursor: number;
  geometryInfo: Record<string, GeometryInfo>;
  selection: string[];
  activeTool: string;
  display: DisplayMode;
  showAxes: boolean;
  showGrid: boolean;
  showBounds: boolean;
  importUnit: number;
  /** 3MF degli slicer: suddividere i triangoli dipinti solo in parte (predefinito no) */
  importSplitPaint: boolean;
  panels: { tools: boolean; components: boolean };
  operations: Operation[];
  notices: Notice[];
  fps: number;
  memory: MemoryInfo;
  /** incrementato dopo ogni sincronizzazione del viewer (dati derivati dalla GPU, es. bounding box) */
  viewRev: number;
  /** progetto corrente (Fase 9) */
  project: { id: string | null; name: string; savedDoc: SceneDoc | null; savedAt: number | null; autosavedAt: number | null };
}

const EMPTY_DOC: SceneDoc = { components: [], groups: [], extras: {} };
export const MAX_HISTORY = 100;

const initial: SceneState = {
  doc: EMPTY_DOC,
  timeline: [{ label: 'Inizio', time: Date.now(), doc: EMPTY_DOC }],
  cursor: 0,
  geometryInfo: {},
  selection: [],
  activeTool: 'select',
  display: 'solid',
  showAxes: true,
  showGrid: true,
  showBounds: true,
  importUnit: 1,
  importSplitPaint: false,
  panels: { tools: true, components: true },
  operations: [],
  notices: [],
  fps: 0,
  memory: { geometries: 0, bytes: 0 },
  viewRev: 0,
  project: { id: null, name: 'Progetto senza nome', savedDoc: EMPTY_DOC, savedAt: null, autosavedAt: null },
};

type Listener = () => void;
let idCounter = 0;
export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(++idCounter).toString(36)}`;

export class SceneStore {
  private state: SceneState = initial;
  private listeners = new Set<Listener>();
  private seq = 0;

  getState = () => this.state;
  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  private set(patch: Partial<SceneState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  // ---------------------------------------------------------------- documento + cronologia

  /** Registra un nuovo stato del documento nella cronologia. */
  commit(label: string, mutate: (doc: SceneDoc) => SceneDoc) {
    const doc = mutate(this.state.doc);
    if (doc === this.state.doc) return;
    let timeline = [...this.state.timeline.slice(0, this.state.cursor + 1), { label, time: Date.now(), doc }];
    if (timeline.length > MAX_HISTORY) timeline = timeline.slice(timeline.length - MAX_HISTORY);
    this.set({ doc, timeline, cursor: timeline.length - 1, selection: this.validSelection(doc, this.state.selection) });
  }

  /** Sposta il cursore della cronologia (undo/redo/ripristino di uno stato precedente). */
  goTo(index: number) {
    if (index < 0 || index >= this.state.timeline.length || index === this.state.cursor) return;
    const doc = this.state.timeline[index].doc;
    this.set({ doc, cursor: index, selection: this.validSelection(doc, this.state.selection) });
  }
  undo() {
    this.goTo(this.state.cursor - 1);
  }
  redo() {
    this.goTo(this.state.cursor + 1);
  }

  /** Sostituisce l'intera cronologia (apertura di un progetto / nuova scena). */
  resetTimeline(timeline: HistoryEntry[], cursor: number) {
    const doc = timeline[cursor].doc;
    this.set({ timeline, cursor, doc, selection: [] });
  }

  /** Tutte le geometrie referenziate da qualunque stato della cronologia. */
  referencedGeometries(): Set<string> {
    const s = new Set<string>();
    for (const e of this.state.timeline) for (const c of e.doc.components) {
      s.add(c.geometryId);
      s.add(c.originalGeometryId);
      // geometrie di partenza degli incastri (necessarie per modificarli o eliminarli)
      const conn = c.meta?.connectors as { baseA?: string; baseB?: string } | undefined;
      if (conn?.baseA) s.add(conn.baseA);
      if (conn?.baseB) s.add(conn.baseB);
    }
    return s;
  }

  private validSelection(doc: SceneDoc, sel: string[]) {
    const ids = new Set(doc.components.map((c) => c.id));
    const next = sel.filter((id) => ids.has(id));
    return next.length === sel.length ? sel : next;
  }

  // ---------------------------------------------------------------- informazioni derivate

  setGeometryInfo(id: string, info: GeometryInfo) {
    this.set({ geometryInfo: { ...this.state.geometryInfo, [id]: info } });
  }
  setAnalysis(id: string, analysis: GeometryInfo['analysis']) {
    const cur = this.state.geometryInfo[id];
    if (cur) this.set({ geometryInfo: { ...this.state.geometryInfo, [id]: { ...cur, analysis } } });
  }
  pruneGeometryInfo(keep: Set<string>) {
    const gi: Record<string, GeometryInfo> = {};
    for (const [k, v] of Object.entries(this.state.geometryInfo)) if (keep.has(k)) gi[k] = v;
    this.set({ geometryInfo: gi });
  }
  setProject(patch: Partial<SceneState['project']>) {
    this.set({ project: { ...this.state.project, ...patch } });
  }
  /** Impostazioni dell'interfaccia salvate nel progetto. */
  getSettings() {
    const s = this.state;
    return { display: s.display, showAxes: s.showAxes, showGrid: s.showGrid, showBounds: s.showBounds, importUnit: s.importUnit };
  }
  applySettings(x: Partial<ReturnType<SceneStore['getSettings']>>) {
    this.set({ ...x });
  }
  bumpViewRev() {
    this.set({ viewRev: this.state.viewRev + 1 });
  }
  setMemory(memory: MemoryInfo) {
    this.set({ memory });
  }

  // ---------------------------------------------------------------- selezione e interfaccia

  select(ids: string[]) {
    this.set({ selection: ids });
  }
  setDisplay(display: DisplayMode) {
    this.set({ display });
  }
  setActiveTool(activeTool: string) {
    this.set({ activeTool });
  }
  setImportUnit(importUnit: number) {
    this.set({ importUnit });
  }
  setImportSplitPaint(importSplitPaint: boolean) {
    this.set({ importSplitPaint });
  }
  toggle(key: 'showAxes' | 'showGrid' | 'showBounds') {
    this.set({ [key]: !this.state[key] } as Partial<SceneState>);
  }
  togglePanel(key: 'tools' | 'components', value?: boolean) {
    this.set({ panels: { ...this.state.panels, [key]: value ?? !this.state.panels[key] } });
  }
  setFps(fps: number) {
    if (fps !== this.state.fps) this.set({ fps });
  }

  // ---------------------------------------------------------------- operazioni in corso (barra di stato)
  beginOperation(label: string): number {
    const id = ++this.seq;
    this.set({ operations: [...this.state.operations, { id, label, stage: '' }] });
    return id;
  }
  updateOperation(id: number, stage: string) {
    this.set({ operations: this.state.operations.map((o) => (o.id === id ? { ...o, stage } : o)) });
  }
  endOperation(id: number) {
    this.set({ operations: this.state.operations.filter((o) => o.id !== id) });
  }

  // ---------------------------------------------------------------- notifiche
  notify(kind: Notice['kind'], text: string) {
    const id = ++this.seq;
    this.set({ notices: [...this.state.notices.slice(-4), { id, kind, text }] });
    if (kind !== 'error') setTimeout(() => this.dismiss(id), 7000);
  }
  dismiss(id: number) {
    this.set({ notices: this.state.notices.filter((n) => n.id !== id) });
  }
}

export const sceneStore = new SceneStore();

/** Modifiche non salvate: il documento corrente differisce da quello dell'ultimo salvataggio. */
export const isDirty = (s: SceneState) => s.doc !== s.project.savedDoc && !(s.doc.components.length === 0 && (s.project.savedDoc?.components.length ?? 0) === 0);

/** Il selettore deve restituire valori primitivi o riferimenti già presenti nello stato. */
export function useScene<T>(selector: (s: SceneState) => T): T {
  return useSyncExternalStore(sceneStore.subscribe, () => selector(sceneStore.getState()));
}

/** Componente con helper per aggiornarlo dentro un commit. */
export function updateComponents(doc: SceneDoc, ids: string[], patch: (c: ComponentDoc) => Partial<ComponentDoc>): SceneDoc {
  const set = new Set(ids);
  let changed = false;
  const components = doc.components.map((c) => {
    if (!set.has(c.id)) return c;
    changed = true;
    return { ...c, ...patch(c) };
  });
  return changed ? { ...doc, components } : doc;
}
