import { useEffect, useRef, useState } from 'react';
import { SceneViewer } from '../viewer/SceneViewer';
import { AppContext, type AppServices } from './AppContext';
import { ComponentsPanel } from './components/ComponentsPanel';
import { ExportDialog } from './components/ExportDialog';
import { ProjectsDialog } from './components/ProjectsDialog';
import { AboutDialog } from './components/AboutDialog';
import { GuideDialog } from './components/GuideDialog';
import { ProjectService } from './services/projectService';
import { AUTOSAVE_ID, type ProjectSummary } from '../model/projectDb';
import { IconClose } from './components/icons';
import { StatusBar } from './components/StatusBar';
import { ToolPanel } from './components/ToolPanel';
import { TopBar } from './components/TopBar';
import { ModelService, SUPPORTED_EXTENSIONS } from './services/modelService';
import { isDirty, sceneStore, useScene } from './store/sceneStore';
import './tools/builtin';
import { getTool } from './tools/registry';

export function App() {
  const viewportRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [services, setServices] = useState<AppServices | null>(null);
  const [confirmNew, setConfirmNew] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [recover, setRecover] = useState<ProjectSummary | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const panels = useScene((s) => s.panels);
  const notices = useScene((s) => s.notices);
  const hasModels = useScene((s) => s.doc.components.length > 0);

  // montaggio: viewer + servizi, sincronizzazione store → viewer
  useEffect(() => {
    const viewer = new SceneViewer(viewportRef.current!);
    const models = new ModelService(sceneStore, viewer);
    const projects = new ProjectService(sceneStore, models, viewer);
    viewer.onPick = (id, additive) => models.pick(id, additive);
    viewer.onFps = (fps) => sceneStore.setFps(fps);
    let prev = sceneStore.getState();
    viewer.setDisplayMode(prev.display);
    viewer.setOptions({ axes: prev.showAxes, grid: prev.showGrid, bounds: prev.showBounds });
    const unsub = sceneStore.subscribe(() => {
      const s = sceneStore.getState();
      if (s.display !== prev.display) viewer.setDisplayMode(s.display);
      if (s.showAxes !== prev.showAxes || s.showGrid !== prev.showGrid || s.showBounds !== prev.showBounds) {
        viewer.setOptions({ axes: s.showAxes, grid: s.showGrid, bounds: s.showBounds });
      }
      prev = s;
    });
    // schermi stretti: i pannelli diventano cassetti, chiusi all'avvio e quando la finestra si restringe
    const narrow = window.matchMedia('(max-width: 900px)');
    const onNarrow = () => {
      if (!narrow.matches) return;
      sceneStore.togglePanel('tools', false);
      sceneStore.togglePanel('components', false);
    };
    onNarrow();
    narrow.addEventListener('change', onNarrow);
    setServices({
      viewer,
      models,
      openImportDialog: () => fileRef.current?.click(),
      requestNew: () => setConfirmNew(true),
      openExport: () => setExportOpen(true),
      projects,
      openProjects: () => setProjectsOpen(true),
      openAbout: () => setAboutOpen(true),
      openGuide: () => setGuideOpen(true),
    });
    // recupero della sessione dopo una chiusura accidentale
    void projects.findRecoverable().then((r) => r && setRecover(r));
    // avviso prima di chiudere la pagina con modifiche non salvate
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!isDirty(sceneStore.getState())) return;
      void projects.autosaveNow();
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onUnload);
    return () => {
      unsub();
      window.removeEventListener('beforeunload', onUnload);
      projects.dispose();
      narrow.removeEventListener('change', onNarrow);
      models.dispose();
      viewer.dispose();
    };
  }, []);

  // scorciatoie da tastiera
  useEffect(() => {
    if (!services) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        fileRef.current?.click();
        return;
      }
      if (e.key === 'F1') {
        e.preventDefault();
        setGuideOpen(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        const st = sceneStore.getState();
        if (st.project.id) void services.projects.save();
        else setProjectsOpen(true);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        if (sceneStore.getState().doc.components.length) setExportOpen(true);
        return;
      }
      const busy = sceneStore.getState().operations.length > 0;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        const tool = getTool(sceneStore.getState().activeTool);
        if (e.shiftKey ? tool?.redo?.() : tool?.undo?.()) return; // gestito dallo strumento attivo
        if (!busy) e.shiftKey ? sceneStore.redo() : sceneStore.undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        if (!busy) sceneStore.redo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      switch (e.key) {
        case '1': sceneStore.setDisplay('solid'); break;
        case '2': sceneStore.setDisplay('wireframe'); break;
        case '3': sceneStore.setDisplay('solid+wire'); break;
        case 'f': case 'F': services.viewer.frameSelection(); break;
        case 'h': case 'H': case 'Home': services.viewer.resetView(); break;
        case 'Escape': services.models.select([]); break;
        case 'Delete': case 'Backspace': services.models.remove(sceneStore.getState().selection); break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [services]);

  const importFiles = (list: FileList | null) => {
    if (!services || !list || list.length === 0) return;
    services.models.importFiles([...list]);
  };

  return (
    <AppContext.Provider value={services}>
      <div className={`app ${panels.tools ? '' : 'no-left'} ${panels.components ? '' : 'no-right'}`}>
        <TopBar />
        {panels.tools && <ToolPanel />}
        <main
          className={`viewport ${dragOver ? 'drag' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            importFiles(e.dataTransfer.files);
          }}
        >
          <div ref={viewportRef} className="viewport-canvas" />
          {!hasModels && (
            <div className="empty">
              <p>Trascina qui un modello oppure</p>
              <button className="primary" onClick={() => fileRef.current?.click()} disabled={!services}>
                Importa STL · OBJ · 3MF
              </button>
            </div>
          )}
          {dragOver && <div className="drop-hint">Rilascia per importare</div>}
          <div className="notices">
            {notices.map((n) => (
              <div key={n.id} className={`notice ${n.kind}`} role={n.kind === 'error' ? 'alert' : 'status'}>
                <span>{n.text}</span>
                <button className="icon-btn" onClick={() => sceneStore.dismiss(n.id)} aria-label="Chiudi">
                  <IconClose size={14} />
                </button>
              </div>
            ))}
          </div>
        </main>
        {panels.components && <ComponentsPanel />}
        <StatusBar />
        <input
          ref={fileRef}
          type="file"
          accept={SUPPORTED_EXTENSIONS.join(',')}
          multiple
          hidden
          onChange={(e) => {
            importFiles(e.target.files);
            e.target.value = '';
          }}
        />
        {exportOpen && <ExportDialog onClose={() => setExportOpen(false)} />}
        {projectsOpen && <ProjectsDialog onClose={() => setProjectsOpen(false)} />}
        {aboutOpen && <AboutDialog onClose={() => setAboutOpen(false)} />}
        {guideOpen && <GuideDialog onClose={() => setGuideOpen(false)} />}
        {recover && (
          <div className="modal-backdrop">
            <div className="modal" role="dialog" aria-modal="true" aria-labelledby="rec-title">
              <h2 id="rec-title">Sessione non salvata</h2>
              <p>
                È stato trovato un salvataggio automatico del {new Date(recover.updatedAt).toLocaleString('it-IT')} con {recover.components} componenti e modifiche non salvate. Vuoi ripristinarlo?
              </p>
              <div className="modal-actions">
                <button
                  onClick={async () => {
                    setRecover(null);
                    await services?.projects.discardAutosave();
                  }}
                >
                  Scarta
                </button>
                <button
                  className="primary"
                  onClick={async () => {
                    setRecover(null);
                    await services?.projects.open(AUTOSAVE_ID);
                  }}
                >
                  Ripristina
                </button>
              </div>
            </div>
          </div>
        )}
        {confirmNew && (
          <div className="modal-backdrop" onClick={() => setConfirmNew(false)}>
            <div className="modal" role="dialog" aria-modal="true" aria-labelledby="new-title" onClick={(e) => e.stopPropagation()}>
              <h2 id="new-title">Nuova scena</h2>
              <p>Tutti i componenti verranno rimossi dalla scena. I file originali sul disco non vengono toccati.</p>
              <div className="modal-actions">
                <button onClick={() => setConfirmNew(false)} autoFocus>
                  Annulla
                </button>
                <button
                  className="danger"
                  onClick={() => {
                    setConfirmNew(false);
                    services?.models.clearAll();
                    services?.projects.newProject();
                  }}
                >
                  Rimuovi tutto
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AppContext.Provider>
  );
}
