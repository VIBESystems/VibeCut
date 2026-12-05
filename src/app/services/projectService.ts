import type { ProjectSummary } from '../../model/projectDb';
import { AUTOSAVE_ID } from '../../model/projectDb';
import type { SceneViewer } from '../../viewer/SceneViewer';
import { isDirty, newId, type HistoryEntry, type SceneStore } from '../store/sceneStore';
import { errorText, type ModelService } from './modelService';

export const APP_VERSION: string = __APP_VERSION__;

interface SavedState {
  timeline: HistoryEntry[];
  cursor: number;
  settings: ReturnType<SceneStore['getSettings']>;
  /** per il salvataggio automatico: progetto a cui si riferisce e se aveva modifiche non salvate */
  projectRef?: { id: string | null; name: string; dirty: boolean };
}

/**
 * Progetti locali (Fase 9). Tutto avviene nel browser: le geometrie restano nel
 * worker e vengono scritte in IndexedDB; il server non riceve nulla.
 */
export class ProjectService {
  private autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTimeline: unknown = null;
  private unsub: () => void;
  private saving = false;

  constructor(
    private store: SceneStore,
    private models: ModelService,
    private viewer: SceneViewer,
  ) {
    this.unsub = store.subscribe(() => {
      const s = store.getState();
      if (s.timeline !== this.lastTimeline) {
        this.lastTimeline = s.timeline;
        this.scheduleAutosave();
      }
    });
  }

  private state(projectRef?: SavedState['projectRef']): SavedState {
    const s = this.store.getState();
    return { timeline: s.timeline, cursor: s.cursor, settings: this.store.getSettings(), projectRef };
  }

  private async op<T>(label: string | null, req: Parameters<ModelService['worker']['op']>[0]): Promise<T> {
    const id = label ? this.store.beginOperation(label) : null;
    try {
      const r = await this.models.worker.op(req, (st) => id && this.store.updateOperation(id, st));
      return r.data as T;
    } finally {
      if (id) this.store.endOperation(id);
    }
  }

  /** Salva il progetto corrente (con `asNew` crea un nuovo progetto). */
  async save(name?: string, asNew = false): Promise<boolean> {
    const s = this.store.getState();
    const id = !asNew && s.project.id ? s.project.id : newId('prj');
    const nm = (name ?? s.project.name).trim() || 'Progetto senza nome';
    try {
      const geometryIds = [...this.store.referencedGeometries()];
      const r = await this.op<{ written: number; bytes: number; updatedAt: number }>(`Salvataggio di "${nm}"`, {
        type: 'projectSave',
        id,
        name: nm,
        state: this.state(),
        geometryIds,
        components: s.doc.components.length,
        appVersion: APP_VERSION,
      });
      this.store.setProject({ id, name: nm, savedDoc: this.store.getState().doc, savedAt: r.updatedAt });
      this.store.notify('success', `Progetto "${nm}" salvato nel browser (${(r.bytes / 1048576).toFixed(1)} MB, ${r.written} nuove geometrie scritte).`);
      void this.requestPersistence();
      void this.autosaveNow(); // il salvataggio automatico ora risulta "pulito"
      return true;
    } catch (e) {
      this.store.notify('error', `Salvataggio non riuscito: ${errorText(e)}`);
      return false;
    }
  }

  async open(id: string): Promise<boolean> {
    try {
      const data = await this.op<{ record: { id: string; name: string; state: SavedState; updatedAt: number }; geometryInfo: Record<string, { label: string; stats: never }> }>('Apertura del progetto', { type: 'projectLoad', id });
      const st = data.record.state;
      for (const [gid, info] of Object.entries(data.geometryInfo)) this.store.setGeometryInfo(gid, { label: info.label, stats: info.stats });
      this.store.applySettings(st.settings);
      this.store.resetTimeline(st.timeline, st.cursor);
      const isAuto = id === AUTOSAVE_ID;
      const ref = st.projectRef;
      this.store.setProject(
        isAuto
          ? { id: ref?.id ?? null, name: ref?.name ?? 'Progetto recuperato', savedDoc: ref?.dirty ? null : this.store.getState().doc, savedAt: null }
          : { id: data.record.id, name: data.record.name, savedDoc: this.store.getState().doc, savedAt: data.record.updatedAt },
      );
      this.models.refreshViewer();
      setTimeout(() => this.viewer.frameAll(true), 300);
      void this.models.analyzeMissing();
      return true;
    } catch (e) {
      this.store.notify('error', `Apertura non riuscita: ${errorText(e)}`);
      return false;
    }
  }

  async list(): Promise<ProjectSummary[]> {
    const d = await this.op<{ projects: ProjectSummary[] }>(null, { type: 'projectList' });
    return d.projects;
  }

  async rename(id: string, name: string) {
    await this.op(null, { type: 'projectRename', id, name });
    if (this.store.getState().project.id === id) this.store.setProject({ name });
  }

  async remove(id: string) {
    await this.op('Eliminazione del progetto', { type: 'projectDelete', id });
    if (this.store.getState().project.id === id) this.store.setProject({ id: null, savedDoc: null });
  }

  async storage() {
    return this.op<{ geometries: number; bytes: number; quota: number | null; usage: number | null }>(null, { type: 'projectStorage' });
  }

  /** Nuovo progetto vuoto. */
  newProject() {
    this.store.setProject({ id: null, name: 'Progetto senza nome', savedDoc: { components: [], groups: [], extras: {} }, savedAt: null });
  }

  // ---------------------------------------------------------------- salvataggio automatico e recupero

  private scheduleAutosave() {
    if (this.autosaveTimer) clearTimeout(this.autosaveTimer);
    this.autosaveTimer = setTimeout(() => void this.autosaveNow(), 2500);
  }

  async autosaveNow() {
    if (this.saving) return this.scheduleAutosave();
    const s = this.store.getState();
    if (s.timeline.length <= 1 && s.doc.components.length === 0) return;
    this.saving = true;
    try {
      await this.op(null, {
        type: 'projectSave',
        id: AUTOSAVE_ID,
        name: 'Salvataggio automatico',
        state: this.state({ id: s.project.id, name: s.project.name, dirty: isDirty(s) }),
        geometryIds: [...this.store.referencedGeometries()],
        components: s.doc.components.length,
        appVersion: APP_VERSION,
      });
      this.store.setProject({ autosavedAt: Date.now() });
    } catch (e) {
      this.store.notify('warning', `Salvataggio automatico non riuscito: ${errorText(e)}`);
    } finally {
      this.saving = false;
    }
  }

  /** Sessione recuperabile: salvataggio automatico con modifiche non salvate. */
  async findRecoverable(): Promise<ProjectSummary | null> {
    try {
      const list = await this.list();
      const auto = list.find((p) => p.id === AUTOSAVE_ID);
      if (!auto || auto.components === 0) return null;
      const d = await this.op<{ record: { state: SavedState } }>(null, { type: 'projectLoad', id: AUTOSAVE_ID });
      // projectLoad ha caricato le geometrie nel worker: verranno rilasciate se la sessione viene scartata
      return d.record.state.projectRef?.dirty ? auto : null;
    } catch {
      return null;
    }
  }

  async discardAutosave() {
    await this.op(null, { type: 'projectDelete', id: AUTOSAVE_ID });
  }

  private async requestPersistence() {
    try {
      if (navigator.storage?.persisted && !(await navigator.storage.persisted())) await navigator.storage.persist?.();
    } catch {
      /* non supportato */
    }
  }

  dispose() {
    this.unsub();
    if (this.autosaveTimer) clearTimeout(this.autosaveTimer);
  }
}
