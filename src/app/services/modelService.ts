import { Box3, Euler, Vector3 } from 'three';
import type { OperationRequest, OperationResultData } from '../../model/operations';
import type { RepairKind } from '../../model/repairOps';
import type { PlaneCutData } from '../../model/cutOps';
import type { SurfaceCutData } from '../../model/surfaceCutOps';
import type { MoldCutData } from '../../model/moldCutOps';
import type { MoldCutParams } from '../../engine/moldCut';
import type { ConnectorParams, ConnectorPlacement } from '../../engine/connectors';

/** Incastri di una coppia di parti, memorizzati in entrambe (per modificarli o eliminarli). */
export interface ConnectorMeta {
  partner: string;
  role: 'A' | 'B';
  /** geometrie delle due parti prima degli incastri */
  baseA: string;
  baseB: string;
  placements: ConnectorPlacement[];
  params: ConnectorParams;
  dowels: string[];
}

/** Faccia di taglio memorizzata in una parte: `key` la associa alla parte compagna. */
export interface CutFaceMeta {
  key: string;
  positions: number[];
  indices: number[];
  area: number;
  /** normale (spazio locale) rivolta verso la parte compagna */
  normal: [number, number, number];
}
import { planeBasis, transformMatrix, worldPlaneToLocal, worldRegionToLocal } from '../../model/planeMath';
import type { ExportData, ExportFormat, ExportRequestItem } from '../../model/exportOps';
import type { PaintAction } from '../../model/paintOps';
import { DEFAULT_FILAMENT_COLORS } from '../../engine/io/types';
import { MAX_FILAMENTS } from '../../engine/paint/faceColors';
import type { SurfacePoint, Vec3 } from '../../engine/types';
import type { SceneViewer } from '../../viewer/SceneViewer';
import { GeometryWorkerClient, WorkerFailure } from '../../worker/client';
import type { GeometryPayload } from '../../worker/protocol';
import { IDENTITY_TRANSFORM, newId, updateComponents, type ComponentDoc, type Filament, type GroupDoc, type SceneDoc, type SceneStore, type Transform } from '../store/sceneStore';

export const SUPPORTED_EXTENSIONS = ['.stl', '.obj', '.3mf'];
export const PALETTE = ['#b9bcc4', '#d9a05b', '#7fb0dd', '#8cc68a', '#c995d6', '#e08f8f', '#d6cf7a', '#7fd1c7', '#a3a8f0', '#f0a3c8'];

export const errorText = (e: unknown) => (e instanceof WorkerFailure || e instanceof Error ? e.message : String(e));

/**
 * Gestione centralizzata dei modelli: unico punto che coordina
 *  - worker (geometrie, operazioni),
 *  - documento + cronologia (store),
 *  - viewer (GPU).
 * L'interfaccia React chiama solo questo servizio.
 *
 * Il viewer viene RICONCILIATO automaticamente con il documento a ogni modifica
 * (anche undo/redo): le geometrie mancanti vengono richieste al worker.
 */
export class ModelService {
  readonly worker = new GeometryWorkerClient();
  private colorIdx = 0;
  private syncSeq = 0;
  private lastDoc: SceneDoc | null = null;
  private lastTimeline: unknown = null;
  private unsub: () => void;
  /** messaggio dell'ultima operazione fallita (per i pannelli degli strumenti) */
  lastError: string | null = null;

  constructor(
    private store: SceneStore,
    private viewer: SceneViewer,
  ) {
    this.unsub = store.subscribe(() => {
      const s = store.getState();
      if (s.doc !== this.lastDoc) {
        this.lastDoc = s.doc;
        void this.syncViewer();
      }
      viewer.setSelection(s.selection);
      // dopo una modifica della cronologia (nuovo stato o troncamento) si liberano le geometrie orfane
      if (s.timeline !== this.lastTimeline) {
        this.lastTimeline = s.timeline;
        void this.collectGarbage();
      }
    });
  }

  // ---------------------------------------------------------------- sincronizzazione viewer

  private async syncViewer() {
    const seq = ++this.syncSeq;
    const doc = this.store.getState().doc;
    const missing = [...new Set(doc.components.map((c) => c.geometryId))].filter((g) => !this.viewer.hasGeometry(g));
    if (missing.length) {
      const op = this.store.beginOperation('Caricamento geometrie');
      try {
        for (const g of missing) {
          // le versioni dipinte condividono la mesh: se il viewer l'ha già, arrivano solo i colori
          const r = await this.worker.fetch(g, this.viewer.knownMeshes());
          if (!this.registerGeometry(r.geometry)) this.registerGeometry((await this.worker.fetch(g)).geometry);
        }
      } catch (e) {
        this.store.notify('error', 'Impossibile caricare una geometria: ' + errorText(e));
      } finally {
        this.store.endOperation(op);
      }
    }
    if (seq !== this.syncSeq) return; // nel frattempo è arrivato un documento più recente
    const cur = this.store.getState().doc;
    this.viewer.setFilamentColors((cur.filaments ?? []).map((f) => f.color));
    const hidden = new Set(cur.groups.filter((g) => !g.visible).map((g) => g.id));
    this.viewer.syncComponents(
      cur.components
        .filter((c) => this.viewer.hasGeometry(c.geometryId))
        .map((c) => ({
          id: c.id,
          geometryId: c.geometryId,
          position: c.transform.position,
          rotation: c.transform.rotation,
          scale: c.transform.scale,
          color: c.color,
          visible: c.visible && !(c.groupId && hidden.has(c.groupId)),
        })),
    );
    this.viewer.setSelection(this.store.getState().selection);
    this.store.bumpViewRev();
  }

  /** false se il viewer non ha la mesh condivisa indicata (va richiesta con i buffer). */
  private registerGeometry(g: GeometryPayload): boolean {
    const ok = this.viewer.addGeometry(g);
    if (!this.store.getState().geometryInfo[g.geometryId]) {
      const paint = g.paint ? Object.fromEntries(g.paint.groups.map((x) => [x.color, x.count / 3])) : undefined;
      this.store.setGeometryInfo(g.geometryId, { label: g.label, stats: g.stats, paint });
    }
    return ok;
  }

  private async collectGarbage() {
    const keep = this.store.referencedGeometries();
    try {
      const r = await this.worker.retain([...keep]);
      this.store.setMemory(r.memory);
      this.store.pruneGeometryInfo(keep);
    } catch {
      /* il worker può essere terminato durante lo smontaggio */
    }
  }

  // ---------------------------------------------------------------- importazione

  async importFiles(files: File[]) {
    for (const file of files) await this.importFile(file);
  }

  private async importFile(file: File) {
    const ext = '.' + (file.name.toLowerCase().split('.').pop() ?? '');
    if (!SUPPORTED_EXTENSIONS.includes(ext)) {
      this.store.notify('error', `"${file.name}": formato non supportato. Formati ammessi: STL, OBJ, 3MF.`);
      return;
    }
    const op = this.store.beginOperation(`Importazione ${file.name}`);
    const wasEmpty = this.store.getState().doc.components.length === 0;
    try {
      this.store.updateOperation(op, 'Lettura del file');
      const buffer = await file.arrayBuffer();
      const before = this.store.getState().doc.filaments ?? [];
      const res = await this.worker.import(buffer, file.name, this.store.getState().importUnit, (s) => this.store.updateOperation(op, s), before.map((f) => f.color), this.store.getState().importSplitPaint);
      this.store.setMemory(res.memory);
      // filamenti del file uniti a quelli del progetto (nomi esistenti conservati)
      const filaments: Filament[] | null = res.filaments ? res.filaments.map((color, i) => (before[i] && before[i].color === color ? before[i] : { color, name: `Filamento ${i + 1}` })) : null;
      const created: ComponentDoc[] = res.objects.map((o) => {
        this.registerGeometry(o.geometry);
        for (const w of o.warnings) this.store.notify('warning', `${o.name}: ${w}`);
        const fil = o.filament && filaments?.[o.filament - 1] ? o.filament : undefined;
        return {
          id: newId('c'),
          name: o.name,
          ...(fil ? { filament: fil } : {}),
          color: fil ? filaments![fil - 1].color : o.material?.color ?? PALETTE[this.colorIdx++ % PALETTE.length],
          visible: true,
          geometryId: o.geometry.geometryId,
          originalGeometryId: o.geometry.geometryId,
          transform: IDENTITY_TRANSFORM,
          originalTransform: IDENTITY_TRANSFORM,
          groupId: null,
          source: { fileName: file.name, format: res.format },
          material: o.material,
        };
      });
      this.store.commit(`Importa ${file.name}`, (doc) => ({ ...doc, ...(filaments ? { filaments } : {}), components: [...doc.components, ...created] }));
      if (created.some((c) => this.store.getState().geometryInfo[c.geometryId]?.paint)) this.store.notify('info', `${file.name}: colori per triangolo importati (${filaments?.length ?? 0} filamenti). Strumento "Colora" per modificarli.`);
      await this.syncViewer();
      this.viewer.frameAll(wasEmpty);
      this.store.select(created.map((c) => c.id).slice(-1));
      this.store.endOperation(op);
      for (const c of created) await this.analyze(c.geometryId);
    } catch (e) {
      this.store.endOperation(op);
      this.store.notify('error', `Importazione di "${file.name}" non riuscita: ${errorText(e)}`);
    }
  }

  async analyze(geometryId: string, selfIntersections = false) {
    const info = this.store.getState().geometryInfo[geometryId];
    if (!info) return;
    this.store.setAnalysis(geometryId, 'pending');
    const op = this.store.beginOperation('Analisi della mesh');
    try {
      const r = await this.worker.analyze(geometryId, selfIntersections, (s) => this.store.updateOperation(op, s));
      this.store.setAnalysis(geometryId, r.analysis);
    } catch (e) {
      this.store.setAnalysis(geometryId, { error: errorText(e) });
    } finally {
      this.store.endOperation(op);
    }
  }

  /** Analizza le geometrie correnti senza analisi (dopo operazioni o undo). */
  async analyzeMissing() {
    const s = this.store.getState();
    for (const c of s.doc.components) {
      const info = s.geometryInfo[c.geometryId];
      if (info && info.analysis === undefined) await this.analyze(c.geometryId);
    }
  }

  // ---------------------------------------------------------------- operazioni generiche

  /** Notifica d'errore per chi ha eseguito un'operazione in modo silenzioso (`quiet`). */
  notifyError(text: string) {
    this.store.notify('error', text);
  }

  /**
   * Esegue un'operazione nel worker e, se riesce, applica il risultato al documento
   * con un nuovo stato in cronologia. Restituisce i dati dell'operazione o null.
   */
  async runOperation(
    label: string,
    op: OperationRequest,
    apply: (doc: SceneDoc, geometries: GeometryPayload[], data: OperationResultData) => SceneDoc,
    /** quiet: nessuna notifica d'errore (chi chiama riprova, es. anello spostato di poco) */
    opts: { quiet?: boolean } = {},
  ): Promise<{ geometries: GeometryPayload[]; data: OperationResultData } | null> {
    const opId = this.store.beginOperation(label);
    this.lastError = null;
    try {
      const res = await this.worker.op(op, (s) => this.store.updateOperation(opId, s), this.viewer.knownMeshes());
      for (const g of res.geometries) this.registerGeometry(g);
      // le operazioni che verificano il proprio risultato restituiscono già l'analisi
      const analyses = res.data.analyses as unknown[] | undefined;
      if (analyses) res.geometries.forEach((g, i) => analyses[i] && this.store.setAnalysis(g.geometryId, analyses[i] as never));
      this.store.setMemory(res.memory);
      this.store.commit(label, (doc) => apply(doc, res.geometries, res.data));
      for (const w of res.data.warnings ?? []) this.store.notify('warning', w);
      void this.analyzeMissing();
      return { geometries: res.geometries, data: res.data };
    } catch (e) {
      this.lastError = errorText(e);
      if (!opts.quiet) this.store.notify('error', `${label}: ${errorText(e)}`);
      return null;
    } finally {
      this.store.endOperation(opId);
    }
  }

  /** Esegue un'operazione senza modificare il documento (es. anteprime, verifiche). */
  async previewOperation(label: string, op: OperationRequest) {
    const opId = this.store.beginOperation(label);
    try {
      const res = await this.worker.op(op, (s) => this.store.updateOperation(opId, s));
      return res;
    } finally {
      this.store.endOperation(opId);
    }
  }

  // ---------------------------------------------------------------- componenti

  component(id: string): ComponentDoc | undefined {
    return this.store.getState().doc.components.find((c) => c.id === id);
  }

  select(ids: string[]) {
    this.store.select(ids);
  }

  /** Click nel viewport: selezione singola o (con Shift/Cmd/Ctrl) aggiunta/rimozione. */
  pick(id: string | null, additive: boolean) {
    const sel = this.store.getState().selection;
    if (!id) {
      if (!additive) this.store.select([]);
      return;
    }
    if (additive) this.store.select(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);
    else this.store.select([id]);
  }

  setVisible(ids: string[], visible: boolean) {
    this.store.commit(visible ? 'Mostra' : 'Nascondi', (doc) => updateComponents(doc, ids, () => ({ visible })));
  }

  remove(ids: string[]) {
    if (!ids.length) return;
    const names = ids.map((id) => this.component(id)?.name).filter(Boolean);
    this.store.commit(`Elimina ${names.length === 1 ? names[0] : names.length + ' componenti'}`, (doc) => ({
      ...doc,
      components: doc.components.filter((c) => !ids.includes(c.id)),
    }));
  }

  /** Nuova scena: svuota documento e cronologia, rilascia tutte le geometrie. */
  async clearAll() {
    this.store.resetTimeline([{ label: 'Inizio', time: Date.now(), doc: { components: [], groups: [], extras: {} } }], 0);
    this.colorIdx = 0;
  }

  setTransform(id: string, t: Transform, label = 'Trasforma') {
    const c = this.component(id);
    if (!c) return;
    this.store.commit(`${label} ${c.name}`, (doc) => updateComponents(doc, [id], () => ({ transform: t })));
  }

  // ---------------------------------------------------------------- gestione componenti (Fase 7)

  rename(id: string, name: string) {
    const n = name.trim();
    const c = this.component(id);
    if (!c || !n || n === c.name) return;
    this.store.commit(`Rinomina ${c.name} → ${n}`, (doc) => updateComponents(doc, [id], () => ({ name: n })));
  }

  /** Colore libero del componente: toglie l'eventuale filamento assegnato. */
  setColor(ids: string[], color: string) {
    if (!ids.length) return;
    this.store.commit('Colore', (doc) => updateComponents(doc, ids, (c) => (c.color === color && !c.filament ? {} : { color, filament: undefined })));
  }

  // ---------------------------------------------------------------- filamenti e pittura (1.2.0)

  filaments(): Filament[] {
    return this.store.getState().doc.filaments ?? [];
  }

  /** Crea i filamenti predefiniti se il progetto non ne ha (primo uso dello strumento Colora). */
  ensureFilaments(n = 4) {
    if (this.filaments().length) return;
    this.store.commit('Filamenti predefiniti', (doc) => ({ ...doc, filaments: DEFAULT_FILAMENT_COLORS.slice(0, n).map((color, i) => ({ color, name: `Filamento ${i + 1}` })) }));
  }

  addFilament(color?: string) {
    const list = this.filaments();
    if (list.length >= MAX_FILAMENTS) return;
    const c = color ?? DEFAULT_FILAMENT_COLORS[list.length % DEFAULT_FILAMENT_COLORS.length];
    this.store.commit(`Aggiungi filamento ${list.length + 1}`, (doc) => ({ ...doc, filaments: [...(doc.filaments ?? []), { color: c, name: `Filamento ${list.length + 1}` }] }));
  }

  /** Modifica un filamento (1-based); i componenti con quel filamento base cambiano colore. */
  updateFilament(k: number, patch: Partial<Filament>) {
    const list = this.filaments();
    const f = list[k - 1];
    if (!f || (patch.color === undefined || patch.color === f.color) && (patch.name === undefined || patch.name === f.name)) return;
    this.store.commit(patch.color !== undefined ? `Colore filamento ${k}` : `Nome filamento ${k}`, (doc) => {
      const filaments = (doc.filaments ?? []).map((x, i) => (i === k - 1 ? { ...x, ...patch } : x));
      const ids = doc.components.filter((c) => c.filament === k).map((c) => c.id);
      const d = patch.color ? updateComponents(doc, ids, () => ({ color: patch.color })) : doc;
      return { ...d, filaments };
    });
  }

  /** Filamenti in uso (base dei componenti o triangoli dipinti) nel documento corrente. */
  usedFilaments(): Set<number> {
    const s = this.store.getState();
    const used = new Set<number>();
    for (const c of s.doc.components) {
      if (c.filament) used.add(c.filament);
      for (const k of Object.keys(s.geometryInfo[c.geometryId]?.paint ?? {})) used.add(Number(k));
    }
    return used;
  }

  /** Rimuove l'ultimo filamento, se non è usato (la numerazione degli altri non cambia). */
  removeLastFilament(): boolean {
    const list = this.filaments();
    if (!list.length || this.usedFilaments().has(list.length)) return false;
    this.store.commit(`Rimuovi filamento ${list.length}`, (doc) => ({ ...doc, filaments: (doc.filaments ?? []).slice(0, -1) }));
    return true;
  }

  /** Filamento base dei componenti (null = nessuno: colore libero). */
  setComponentFilament(ids: string[], k: number | null) {
    const f = k ? this.filaments()[k - 1] : null;
    if (!ids.length || (k && !f)) return;
    this.store.commit(k ? `Filamento base ${k}` : 'Filamento base rimosso', (doc) => updateComponents(doc, ids, (c) => (k ? (c.filament === k && c.color === f!.color ? {} : { filament: k, color: f!.color }) : c.filament ? { filament: undefined } : {})));
  }

  /**
   * Pittura dei triangoli di un componente (nuova versione della geometria, stessa mesh).
   * Il primo colore assegna anche il filamento base (1) se il componente non ne ha:
   * così ciò che si vede corrisponde a ciò che stamperà lo slicer.
   */
  async paint(componentId: string, action: PaintAction, label: string) {
    const c = this.component(componentId);
    if (!c) return null;
    this.ensureFilaments();
    const base = c.filament ?? 1;
    const baseColor = this.filaments()[base - 1]?.color ?? c.color;
    return this.runOperation(`${label}: ${c.name}`, { type: 'paint', geometryId: c.geometryId, action }, (doc, geoms) => {
      if (!geoms.length) return doc;
      return updateComponents(doc, [componentId], (x) => ({ geometryId: geoms[0].geometryId, ...(x.filament ? {} : { filament: base, color: baseColor }) }));
    });
  }

  /**
   * Duplica i componenti: la copia condivide la geometria (versione immutabile,
   * nessun dato duplicato in memoria) ed è spostata accanto all'originale in X.
   */
  duplicate(ids: string[]) {
    const src = ids.map((id) => this.component(id)).filter(Boolean) as ComponentDoc[];
    if (!src.length) return;
    const box = this.worldBounds(src.map((c) => c.id));
    const dx = box ? Math.round((box.max.x - box.min.x + 5) * 100) / 100 : 10;
    const copies: ComponentDoc[] = src.map((c) => ({
      ...c,
      id: newId('c'),
      name: `${c.name} (copia)`,
      transform: { ...c.transform, position: [c.transform.position[0] + dx, c.transform.position[1], c.transform.position[2]] },
      originalTransform: { ...c.transform, position: [c.transform.position[0] + dx, c.transform.position[1], c.transform.position[2]] },
      meta: { ...c.meta, connectors: undefined, duplicateOf: c.id },
    }));
    this.store.commit(`Duplica ${src.length === 1 ? src[0].name : src.length + ' componenti'}`, (doc) => ({ ...doc, components: [...doc.components, ...copies] }));
    this.store.select(copies.map((c) => c.id));
  }

  /** Ripristina la posizione originale (al momento dell'importazione o della creazione). */
  resetTransform(ids: string[]) {
    this.store.commit('Ripristina posizione originale', (doc) => updateComponents(doc, ids, (c) => ({ transform: c.originalTransform })));
  }

  /** Sposta più componenti dello stesso vettore (mm). */
  moveBy(ids: string[], delta: Vec3) {
    if (!ids.length || delta.every((d) => d === 0)) return;
    this.store.commit('Sposta selezione', (doc) =>
      updateComponents(doc, ids, (c) => ({ transform: { ...c.transform, position: [c.transform.position[0] + delta[0], c.transform.position[1] + delta[1], c.transform.position[2] + delta[2]] } })),
    );
  }

  createGroup(ids: string[], name?: string) {
    if (!ids.length) return;
    const doc0 = this.store.getState().doc;
    const g: GroupDoc = { id: newId('g'), name: name ?? `Gruppo ${doc0.groups.length + 1}`, visible: true };
    this.store.commit(`Crea ${g.name}`, (doc) => ({ ...updateComponents(doc, ids, () => ({ groupId: g.id })), groups: [...doc.groups, g] }));
  }

  ungroup(groupId: string) {
    const doc0 = this.store.getState().doc;
    const g = doc0.groups.find((x) => x.id === groupId);
    if (!g) return;
    const members = doc0.components.filter((c) => c.groupId === groupId).map((c) => c.id);
    this.store.commit(`Separa ${g.name}`, (doc) => ({ ...updateComponents(doc, members, () => ({ groupId: null })), groups: doc.groups.filter((x) => x.id !== groupId) }));
  }

  renameGroup(groupId: string, name: string) {
    const n = name.trim();
    if (!n) return;
    this.store.commit(`Rinomina gruppo → ${n}`, (doc) => ({ ...doc, groups: doc.groups.map((g) => (g.id === groupId ? { ...g, name: n } : g)) }));
  }

  setGroupVisible(groupId: string, visible: boolean) {
    this.store.commit(visible ? 'Mostra gruppo' : 'Nascondi gruppo', (doc) => ({ ...doc, groups: doc.groups.map((g) => (g.id === groupId ? { ...g, visible } : g)) }));
  }

  /** Aggiunge componenti a un gruppo esistente (o li toglie con `null`). */
  setGroup(ids: string[], groupId: string | null) {
    this.store.commit(groupId ? 'Aggiungi al gruppo' : 'Togli dal gruppo', (doc) => updateComponents(doc, ids, () => ({ groupId })));
  }

  selectGroup(groupId: string) {
    this.store.select(this.store.getState().doc.components.filter((c) => c.groupId === groupId).map((c) => c.id));
  }

  // ---------------------------------------------------------------- normalizzazione

  /** Appoggia sul piano Z=0 (bounding box mondo esatta). */
  dropToPlate(ids: string[]) {
    this.store.commit('Appoggia sul piano', (doc) =>
      updateComponents(doc, ids, (c) => {
        const b = this.viewer.worldBounds(c.id);
        if (!b) return {};
        const p = c.transform.position;
        return { transform: { ...c.transform, position: [p[0], p[1], round(p[2] - b.min.z)] } };
      }),
    );
  }

  /** Centra sull'origine in XY (bounding box mondo esatta). */
  centerXY(ids: string[]) {
    this.store.commit("Centra sull'origine", (doc) =>
      updateComponents(doc, ids, (c) => {
        const b = this.viewer.worldBounds(c.id);
        if (!b) return {};
        const p = c.transform.position;
        return { transform: { ...c.transform, position: [round(p[0] - (b.min.x + b.max.x) / 2), round(p[1] - (b.min.y + b.max.y) / 2), p[2]] } };
      }),
    );
  }

  /** Conversione di unità: scala la geometria (non la trasformazione) e la porta in mm. */
  async convertUnits(ids: string[], factor: number, unitLabel: string) {
    for (const id of ids) {
      const c = this.component(id);
      if (!c) continue;
      await this.runOperation(`Converti ${c.name} da ${unitLabel} a mm`, { type: 'scale', geometryId: c.geometryId, factor }, (doc, g) =>
        updateComponents(doc, [id], () => ({ geometryId: g[0].geometryId })),
      );
    }
  }

  /**
   * Riparazione (Fase 3). `asCopy`: il risultato diventa un nuovo componente e
   * quello di partenza resta invariato; altrimenti la geometria del componente
   * viene sostituita (l'originale resta disponibile con Annulla e come
   * `originalGeometryId`). `splitShells` produce più componenti.
   */
  async repair(id: string, kind: RepairKind, params: Record<string, unknown>, asCopy: boolean) {
    const c = this.component(id);
    if (!c) return null;
    const label = `${REPAIR_LABELS[kind]}: ${c.name}`;
    return this.runOperation(label, { type: 'repair', geometryId: c.geometryId, repair: kind, params }, (doc, geoms) => {
      const repairs = [...(((c.meta?.repairs as string[]) ?? [])), REPAIR_LABELS[kind]];
      const made: ComponentDoc[] = geoms.map((g, i) => ({
        ...c,
        id: geoms.length === 1 && !asCopy ? c.id : newId('c'),
        name: geoms.length > 1 ? `${c.name} #${i + 1}` : asCopy ? `${c.name} (riparato)` : c.name,
        color: geoms.length > 1 && i > 0 && !c.filament ? PALETTE[(this.colorIdx++) % PALETTE.length] : c.color,
        geometryId: g.geometryId,
        originalGeometryId: geoms.length === 1 && !asCopy ? c.originalGeometryId : g.geometryId,
        source: geoms.length === 1 && !asCopy ? c.source : { fileName: c.source.fileName, format: 'derived' },
        meta: { ...c.meta, repairs },
      }));
      const idx = doc.components.findIndex((x) => x.id === id);
      const list = [...doc.components];
      if (asCopy) list.splice(idx + 1, 0, ...made);
      else list.splice(idx, 1, ...made);
      return { ...doc, components: list };
    });
  }

  /**
   * Taglio planare (Fase 4). I piani sono in coordinate mondo e vengono portati
   * nello spazio locale della geometria. Le parti sostituiscono il componente
   * (stessa trasformazione) e diventano nuovi componenti indipendenti.
   */
  async planeCut(
    id: string,
    planes: { point: Vec3; normal: Vec3; uAxis?: Vec3; region?: { width: number; height: number } | null }[],
    keep: 'both' | 'positive' | 'negative',
    splitDisconnected: boolean,
  ) {
    const c = this.component(id);
    if (!c) return null;
    const local = planes.map((p) => worldPlaneToLocal(p.point, p.normal, c.transform));
    // taglio limitato (1.3.0): zona rettangolare centrata sul punto del piano
    const regions = planes.map((p) => {
      if (!p.region) return null;
      const { u, v } = planeBasis(p.normal, p.uAxis);
      const hu = u.multiplyScalar(p.region.width / 2), hv = v.multiplyScalar(p.region.height / 2);
      return worldRegionToLocal({ center: p.point, u: [hu.x, hu.y, hu.z], v: [hv.x, hv.y, hv.z] }, c.transform);
    });
    const limited = regions.some((r) => r);
    let created: string[] = [];
    const r = await this.runOperation(
      `Taglio planare${limited ? ' limitato' : ''}: ${c.name}`,
      { type: 'planeCut', geometryId: c.geometryId, planes: local, keep, splitDisconnected, ...(limited ? { regions } : {}) },
      (doc, geoms, data) => {
        const cutId = newId('cut');
        const parts: ComponentDoc[] = geoms.map((g, i) => ({
          ...c,
          id: newId('c'),
          name: geoms.length > 1 ? `${c.name} · parte ${i + 1}` : `${c.name} · tagliato`,
          color: i === 0 || c.filament ? c.color : PALETTE[this.colorIdx++ % PALETTE.length],
          geometryId: g.geometryId,
          originalGeometryId: g.geometryId,
          source: { fileName: c.source.fileName, format: 'derived' },
          meta: {
            ...c.meta,
            cutFrom: c.id,
            cut: { kind: 'plane', planes, keep },
            cutFaces: [
              ...(((c.meta?.cutFaces as CutFaceMeta[]) ?? [])),
              ...((data.cutFaces as PlaneCutData['cutFaces'])[i] ?? []).map((f) => ({ key: `${cutId}:${f.plane}`, positions: f.positions, indices: f.indices, normal: f.normal, area: f.area })),
            ],
          },
        }));
        created = parts.map((p) => p.id);
        const idx = doc.components.findIndex((x) => x.id === id);
        const list = [...doc.components];
        list.splice(idx, 1, ...parts);
        return { ...doc, components: list };
      },
    );
    if (r) this.store.select(created);
    return r ? { ...r, created } : null;
  }

  /**
   * Taglio lungo un percorso sulla superficie (Fase 5). `path` = percorso
   * densificato nello spazio locale della geometria; `control` = punti di
   * controllo (salvati nelle parti per poter riprendere il percorso).
   */
  async surfaceCut(id: string, path: SurfacePoint[], control: SurfacePoint[], checkSelfIntersections: boolean, flatBottom = false, quiet = false) {
    const c = this.component(id);
    if (!c) return null;
    let created: string[] = [];
    const r = await this.runOperation(
      `Taglio lungo la superficie: ${c.name}`,
      { type: 'surfaceCut', geometryId: c.geometryId, path, checkSelfIntersections, flatBottom },
      (doc, geoms, data) => {
        const ids = geoms.map(() => newId('c'));
        const cutId = newId('cut');
        const cutFace = data.cutFace as SurfaceCutData['cutFace'];
        const labels = ['parte staccata', 'parte principale'];
        const parts: ComponentDoc[] = geoms.map((g, i) => ({
          ...c,
          id: ids[i],
          name: `${c.name} · ${labels[i] ?? 'parte ' + (i + 1)}`,
          color: i === 1 || c.filament ? c.color : PALETTE[this.colorIdx++ % PALETTE.length],
          geometryId: g.geometryId,
          originalGeometryId: g.geometryId,
          source: { fileName: c.source.fileName, format: 'derived' },
          meta: {
            ...c.meta,
            cutFrom: c.id,
            cutRole: i === 0 ? 'detached' : 'main',
            cut: { kind: 'surface', control, closed: true },
            // normale verso la parte compagna: cutFace.normal va dalla principale alla staccata
            cutFaces: [
              ...(((c.meta?.cutFaces as CutFaceMeta[]) ?? [])),
              { key: cutId, positions: cutFace.positions, indices: cutFace.indices, area: cutFace.area, normal: i === 0 ? (cutFace.normal.map((x) => -x) as [number, number, number]) : cutFace.normal },
            ],
          },
        }));
        created = ids;
        const idx = doc.components.findIndex((x) => x.id === id);
        const list = [...doc.components];
        list.splice(idx, 1, ...parts);
        return { ...doc, components: list };
      },
      { quiet },
    );
    if (r) this.store.select([created[0]]);
    return r ? { ...r, created } : null;
  }

  /**
   * Taglio a stampo (1.9.0). `params` nello spazio locale della geometria. Contorno chiuso:
   * [pezzo, parte principale] con il fondo della sede come faccia di taglio per gli incastri;
   * linea aperta: una parte per ogni guscio, prima quelle del lato A.
   */
  async moldCut(id: string, params: MoldCutParams, control: SurfacePoint[], more: MoldCutParams[] = []) {
    const c = this.component(id);
    if (!c) return null;
    let created: string[] = [];
    const r = await this.runOperation(`Taglio a stampo: ${c.name}${more.length ? ` (${more.length + 1} contorni)` : ''}`, { type: 'moldCut', geometryId: c.geometryId, params, more: more.length ? more : undefined }, (doc, geoms, data) => {
      const d = data as unknown as MoldCutData;
      const ids = geoms.map(() => newId('c'));
      // una chiave per ogni faccia: il pezzo i ha la sua, la parte principale le ha tutte
      const keys = d.cutFaces.map(() => newId('cut'));
      const prev = (c.meta?.cutFaces as CutFaceMeta[]) ?? [];
      const faceMeta = (k: number, flip: boolean): CutFaceMeta => {
        const cf = d.cutFaces[k];
        // cf.normal va dalla sede (parte principale) al pezzo: per il pezzo va invertita (verso la compagna)
        return { key: keys[k], positions: cf.positions, indices: cf.indices, area: cf.area, normal: flip ? (cf.normal.map((x) => -x) as [number, number, number]) : cf.normal };
      };
      const parts: ComponentDoc[] = geoms.map((g, i) => {
        const main = d.open ? i === 0 : i === geoms.length - 1;
        const faces = d.open ? prev : main ? [...prev, ...d.cutFaces.map((_, k) => faceMeta(k, false))] : i < d.cutFaces.length ? [...prev, faceMeta(i, true)] : prev;
        return {
          ...c,
          id: ids[i],
          name: `${c.name} · ${d.names[i] ?? 'parte ' + (i + 1)}`,
          color: main || c.filament ? c.color : PALETTE[this.colorIdx++ % PALETTE.length],
          geometryId: g.geometryId,
          originalGeometryId: g.geometryId,
          source: { fileName: c.source.fileName, format: 'derived' },
          meta: {
            ...c.meta,
            cutFrom: c.id,
            cutRole: main ? 'main' : 'detached',
            cut: { kind: 'mold', control, closed: !d.open },
            cutFaces: faces,
          },
        };
      });
      created = ids;
      const idx = doc.components.findIndex((x) => x.id === id);
      const list = [...doc.components];
      list.splice(idx, 1, ...parts);
      return { ...doc, components: list };
    });
    if (r) this.store.select([created[0]]);
    return r ? { ...r, created } : null;
  }

  /**
   * Altezza di stampa (1.9.0): scala la GEOMETRIA dei componenti (non la trasformazione, così
   * tolleranze e misure restano in mm veri) perché l'insieme selezionato sia alto `height` mm
   * lungo Z; le posizioni sono scalate attorno al punto più basso, poi tutto viene appoggiato
   * sul piano e inquadrato.
   */
  async setPrintHeight(ids: string[], height: number): Promise<boolean> {
    if (!(height > 0)) return false;
    let zmin = Infinity, zmax = -Infinity, xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
    for (const id of ids) {
      const b = this.viewer.worldBounds(id);
      if (!b) continue;
      zmin = Math.min(zmin, b.min.z); zmax = Math.max(zmax, b.max.z);
      xmin = Math.min(xmin, b.min.x); xmax = Math.max(xmax, b.max.x);
      ymin = Math.min(ymin, b.min.y); ymax = Math.max(ymax, b.max.y);
    }
    const H = zmax - zmin;
    if (!(H > 1e-9)) return false;
    const f = height / H;
    if (Math.abs(f - 1) < 1e-9) return true;
    // scala uniforme attorno al punto (centro XY, quota minima): l'insieme resta montato; poi
    // tutto scende insieme di zmin (appoggiato sul piano) → un solo passo nella cronologia
    const pivot = [(xmin + xmax) / 2, (ymin + ymax) / 2, zmin];
    const label = `Altezza di stampa ${round(height)} mm`;
    const opId = this.store.beginOperation(label);
    this.lastError = null;
    try {
      const scaled = new Map<string, string>();
      for (const id of ids) {
        const c = this.component(id);
        if (!c) continue;
        const res = await this.worker.op({ type: 'scale', geometryId: c.geometryId, factor: f }, (st) => this.store.updateOperation(opId, st), this.viewer.knownMeshes());
        for (const g of res.geometries) this.registerGeometry(g);
        this.store.setMemory(res.memory);
        scaled.set(id, res.geometries[0].geometryId);
      }
      this.store.commit(label, (doc) =>
        updateComponents(doc, [...scaled.keys()], (cc) => {
          const p = cc.transform.position;
          const faces = (cc.meta?.cutFaces as CutFaceMeta[] | undefined)?.map((x) => ({ ...x, positions: x.positions.map((v) => v * f), area: x.area * f * f }));
          const pos = [0, 1, 2].map((k) => round(pivot[k] + (p[k] - pivot[k]) * f - (k === 2 ? zmin : 0))) as [number, number, number];
          const meta: Record<string, unknown> = { ...cc.meta, ...(faces ? { cutFaces: faces } : {}) };
          // uno spostamento di vista esplosa scala con il resto
          if (Array.isArray(meta.explodeOffset)) meta.explodeOffset = (meta.explodeOffset as number[]).map((v) => v * f);
          return { geometryId: scaled.get(cc.id)!, originalGeometryId: scaled.get(cc.id)!, transform: { ...cc.transform, position: pos }, meta };
        }),
      );
      void this.analyzeMissing();
    } catch (e) {
      this.lastError = errorText(e);
      this.store.notify('error', `${label}: ${errorText(e)}`);
      return false;
    } finally {
      this.store.endOperation(opId);
    }
    await this.syncViewer();
    this.viewer.frameSelection();
    return true;
  }

  /**
   * Vista esplosa (1.9.0): la parte più grande resta ferma, le altre si allontanano di `distance`
   * mm lungo la normale della faccia di taglio in comune (o dal centro della parte più grande). Lo
   * spostamento è vero (annullabile) e resta in `meta.explodeOffset` per "Ricomponi".
   */
  explode(ids: string[], distance: number) {
    const boxes = ids.map((id) => [id, this.viewer.worldBounds(id)] as const).filter((x) => x[1]);
    if (boxes.length < 2 || !(distance > 0)) return;
    // la parte più grande resta ferma; le altre si allontanano lungo la normale della faccia di
    // taglio in comune con un'altra parte selezionata (dalla compagna verso fuori), altrimenti
    // lungo la direzione centro della parte più grande → centro della parte
    const vol = (b: Box3) => { const s = b.getSize(new Vector3()); return s.x * s.y * s.z; };
    const [anchorId, anchorBox] = boxes.reduce((m, x) => (vol(x[1]!) > vol(m[1]!) ? x : m));
    const C = anchorBox!.getCenter(new Vector3());
    const diag = anchorBox!.max.distanceTo(anchorBox!.min) || 1;
    const sel = new Set(ids);
    const moves = new Map<string, [number, number, number]>();
    for (const [id, b] of boxes) {
      if (id === anchorId) continue;
      const comp = this.component(id);
      let d: Vector3 | null = null;
      const faces = (comp?.meta?.cutFaces as CutFaceMeta[] | undefined) ?? [];
      for (let i = faces.length - 1; i >= 0 && !d; i--) {
        const shared = [...sel].some((o) => o !== id && ((this.component(o)?.meta?.cutFaces as CutFaceMeta[] | undefined) ?? []).some((f) => f.key === faces[i].key));
        if (!shared || !comp) continue;
        const r = comp.transform.rotation.map((x) => (x * Math.PI) / 180);
        d = new Vector3(...faces[i].normal).applyEuler(new Euler(r[0], r[1], r[2], 'XYZ')).negate();
      }
      if (!d) {
        d = b!.getCenter(new Vector3()).sub(C);
        if (d.length() < 1e-6 * diag) d.set(0, 0, 1);
      }
      d.normalize().multiplyScalar(distance);
      moves.set(id, [d.x, d.y, d.z]);
    }
    this.store.commit('Vista esplosa', (doc) =>
      updateComponents(doc, [...moves.keys()], (c) => {
        const m = moves.get(c.id)!;
        const prev = (c.meta?.explodeOffset as [number, number, number] | undefined) ?? [0, 0, 0];
        const p = c.transform.position;
        return {
          transform: { ...c.transform, position: [round(p[0] + m[0]), round(p[1] + m[1]), round(p[2] + m[2])] },
          meta: { ...c.meta, explodeOffset: [prev[0] + m[0], prev[1] + m[1], prev[2] + m[2]] },
        };
      }),
    );
  }

  /** Riporta i componenti esplosi nella posizione di montaggio. */
  collapse(ids: string[]) {
    const ex = ids.filter((id) => this.component(id)?.meta?.explodeOffset);
    if (!ex.length) return;
    this.store.commit('Ricomponi', (doc) =>
      updateComponents(doc, ex, (c) => {
        const m = c.meta!.explodeOffset as [number, number, number];
        const p = c.transform.position;
        const meta = { ...c.meta };
        delete meta.explodeOffset;
        return { transform: { ...c.transform, position: [round(p[0] - m[0]), round(p[1] - m[1]), round(p[2] - m[2])] }, meta };
      }),
    );
  }

  /** Riallinea il viewer al documento (es. dopo anteprime che spostano gli oggetti). */
  refreshViewer() {
    void this.syncViewer();
  }

  /**
   * Incastri tra le parti A e B (Fase 6). Se la coppia ha già incastri, si riparte
   * dalle geometrie precedenti agli incastri (modifica = ricalcolo), e i perni
   * separati precedenti vengono sostituiti. Tutto in un solo passo di cronologia.
   */
  async applyConnectors(aId: string, bId: string, placements: ConnectorPlacement[], params: ConnectorParams) {
    const A = this.component(aId), B = this.component(bId);
    if (!A || !B) return null;
    const prev = A.meta?.connectors as ConnectorMeta | undefined;
    const same = prev && prev.partner === bId;
    // prev.baseA/baseB sono le geometrie di partenza della parte col perno e di quella con la
    // sede: se i ruoli si sono scambiati ("maschio su B / femmina su A") vanno scambiate
    const baseA = same ? (prev.role === 'A' ? prev.baseA : prev.baseB) : A.geometryId;
    const baseB = same ? (prev.role === 'A' ? prev.baseB : prev.baseA) : B.geometryId;
    const oldDowels = same ? prev.dowels : [];
    return this.runOperation(`${same ? 'Modifica' : 'Crea'} incastri: ${A.name} ↔ ${B.name}`, { type: 'connectors', geometryA: baseA, geometryB: baseB, placements, params }, (doc, geoms) => {
      const [ga, gb, ...gd] = geoms;
      const dowels: ComponentDoc[] = gd.map((g, i) => ({
        ...A,
        id: newId('c'),
        name: `Perno ${i + 1} (${A.name} ↔ ${B.name})`,
        color: '#e6c86e',
        filament: undefined,
        geometryId: g.geometryId,
        originalGeometryId: g.geometryId,
        source: { fileName: A.source.fileName, format: 'derived' },
        meta: { dowelOf: [aId, bId] },
      }));
      const metaA: ConnectorMeta = { partner: bId, role: 'A', baseA, baseB, placements, params, dowels: dowels.map((d) => d.id) };
      const metaB: ConnectorMeta = { ...metaA, partner: aId, role: 'B' };
      let list = doc.components.filter((c) => !oldDowels.includes(c.id));
      list = list.map((c) =>
        c.id === aId ? { ...c, geometryId: ga.geometryId, meta: { ...c.meta, connectors: metaA } } : c.id === bId ? { ...c, geometryId: gb.geometryId, meta: { ...c.meta, connectors: metaB } } : c,
      );
      const idx = list.findIndex((c) => c.id === bId);
      list.splice(idx + 1, 0, ...dowels);
      return { ...doc, components: list };
    });
  }

  /** Elimina gli incastri della coppia: ripristina le geometrie precedenti e rimuove i perni separati. */
  removeConnectors(aId: string) {
    const A = this.component(aId);
    const m = A?.meta?.connectors as ConnectorMeta | undefined;
    if (!A || !m) return;
    const aIs = m.role === 'A' ? aId : m.partner;
    const bIs = m.role === 'A' ? m.partner : aId;
    this.store.commit(`Elimina incastri: ${A.name}`, (doc) => ({
      ...doc,
      components: doc.components
        .filter((c) => !m.dowels.includes(c.id))
        .map((c) => {
          if (c.id !== aIs && c.id !== bIs) return c;
          const { connectors: _, ...rest } = (c.meta ?? {}) as Record<string, unknown>;
          void _;
          return { ...c, geometryId: c.id === aIs ? m.baseA : m.baseB, meta: rest };
        }),
    }));
  }

  /**
   * Esportazione (Fase 8): i file vengono generati nel worker e scaricati dal
   * browser (nessun invio al server). Restituisce il rapporto o null.
   */
  async exportFiles(opts: {
    format: ExportFormat;
    scope: 'visible' | 'selection';
    separate: boolean;
    placement: 'relative' | 'bed';
    bedCenter: [number, number] | null;
    verify: 'block' | 'warn';
    colors: boolean;
    baseName: string;
  }) {
    const s = this.store.getState();
    const hiddenGroups = new Set(s.doc.groups.filter((g) => !g.visible).map((g) => g.id));
    const list = s.doc.components.filter((c) => (opts.scope === 'selection' ? s.selection.includes(c.id) : c.visible && !(c.groupId && hiddenGroups.has(c.groupId))));
    if (!list.length) {
      this.store.notify('error', opts.scope === 'selection' ? 'Nessun componente selezionato da esportare.' : 'Nessun componente visibile da esportare.');
      return null;
    }
    const items: ExportRequestItem[] = list.map((c) => {
      const g = c.groupId ? s.doc.groups.find((x) => x.id === c.groupId) : undefined;
      return { name: c.name, geometryId: c.geometryId, matrix: transformMatrix(c.transform).elements as number[], color: c.color, materialName: c.material?.name, group: g ? { id: g.id, name: g.name } : null, filament: c.filament };
    });
    const opId = this.store.beginOperation(`Esportazione ${opts.format.toUpperCase()}`);
    try {
      const res = await this.worker.op(
        { type: 'export', format: opts.format, items, separate: opts.separate, verify: opts.verify, colors: opts.colors, baseName: opts.baseName, placement: opts.placement, bedCenter: opts.bedCenter, filaments: this.filaments().map((f) => f.color) },
        (st) => this.store.updateOperation(opId, st),
      );
      const data = res.data as unknown as ExportData;
      const mime = data.file.name.endsWith('.zip') ? 'application/zip' : data.file.name.endsWith('.3mf') ? 'model/3mf' : data.file.name.endsWith('.stl') ? 'model/stl' : 'text/plain';
      const url = URL.createObjectURL(new Blob([data.file.data as BlobPart], { type: mime }));
      const a = document.createElement('a');
      a.href = url;
      a.download = data.file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      for (const w of data.warnings) this.store.notify('warning', w);
      this.store.notify('success', `Esportato ${data.file.name} (${(data.file.data.length / 1048576).toFixed(2)} MB, ${list.length} componenti).`);
      return data;
    } catch (e) {
      this.lastError = errorText(e);
      this.store.notify('error', `Esportazione: ${errorText(e)}`);
      return null;
    } finally {
      this.store.endOperation(opId);
    }
  }

  /** Bounding box mondo esatta della selezione o della scena. */
  worldBounds(ids: string[]): Box3 | null {
    const box = new Box3();
    for (const id of ids) {
      const b = this.viewer.worldBounds(id);
      if (b) box.union(b);
    }
    return box.isEmpty() ? null : box;
  }

  dispose() {
    this.unsub();
    this.worker.terminate();
  }
}

const round = (x: number) => Math.round(x * 1e6) / 1e6;

export const REPAIR_LABELS: Record<RepairKind, string> = {
  auto: 'Riparazione automatica',
  removeDuplicates: 'Rimozione duplicati',
  removeDegenerate: 'Rimozione triangoli degeneri',
  fixNormals: 'Correzione normali',
  fixNonManifold: 'Correzione non-manifold',
  fillHoles: 'Chiusura buchi',
  unionShells: 'Unione gusci',
  removeSmallShells: 'Rimozione gusci piccoli',
  splitShells: 'Separazione componenti',
  remesh: 'Ricostruzione volumetrica',
  simplify: 'Semplificazione',
};
