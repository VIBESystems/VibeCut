import { useEffect, useState } from 'react';
import { useServices } from '../AppContext';
import { isDirty, sceneStore, useScene, type DisplayMode } from '../store/sceneStore';
import { IconFrame, IconHome, IconExport, IconFolder, IconHelp, IconInfo, IconImport, IconNew, IconPanelLeft, IconPanelRight, IconRedo, IconSolid, IconSolidWire, IconUndo, IconWire } from './icons';

const MODES: { id: DisplayMode; label: string; key: string; Icon: typeof IconSolid }[] = [
  { id: 'solid', label: 'Solido', key: '1', Icon: IconSolid },
  { id: 'wireframe', label: 'Wireframe', key: '2', Icon: IconWire },
  { id: 'solid+wire', label: 'Solido + wireframe', key: '3', Icon: IconSolidWire },
];

/** Notifica di aggiornamento: il backend controlla le Release su GitHub; qui solo il riepilogo pubblico. */
function useUpdateNotice() {
  const [latest, setLatest] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const r = await fetch('api/updates/remote', { credentials: 'same-origin' });
        if (!r.ok) return; // nessun backend (sviluppo) o versione senza GitHub
        const j = (await r.json()) as { available?: boolean; latest?: string | null };
        if (!stop) setLatest(j.available && j.latest ? j.latest : null);
      } catch {
        /* rete o backend non disponibili */
      }
    };
    void load();
    const t = setInterval(load, 30 * 60000);
    const onFocus = () => void load();
    window.addEventListener('vibecut:updates-changed', onFocus);
    return () => {
      stop = true;
      clearInterval(t);
      window.removeEventListener('vibecut:updates-changed', onFocus);
    };
  }, []);
  return latest;
}

export function TopBar() {
  const svc = useServices();
  const updateAvailable = useUpdateNotice();
  const display = useScene((s) => s.display);
  const panels = useScene((s) => s.panels);
  const hasModels = useScene((s) => s.doc.components.length > 0);
  const cursor = useScene((s) => s.cursor);
  const timeline = useScene((s) => s.timeline);
  const busy = useScene((s) => s.operations.length > 0);
  const project = useScene((s) => s.project);
  const dirty = useScene(isDirty);

  return (
    <header className="topbar">
      <div className="brand">
        <span className="logo" aria-hidden="true">◆</span>
        <span className="brand-name">VibeCut</span>
        <span className="project-name" title={dirty ? 'Modifiche non salvate' : 'Salvato'}>
          {project.name}
          {dirty && <span className="dirty"> •</span>}
        </span>
      </div>
      <div className="tb-group">
        <button className="tb-btn" onClick={() => svc?.requestNew()} disabled={!hasModels} title="Nuova scena (rimuove tutti i componenti)">
          <IconNew /> <span>Nuovo</span>
        </button>
        <button className="tb-btn" onClick={() => svc?.openProjects()} disabled={!svc} title="Progetti salvati nel browser (Ctrl/⌘+S per salvare)">
          <IconFolder /> <span>Progetti</span>
        </button>
        <button className="tb-btn" onClick={() => svc?.openImportDialog()} disabled={!svc} title="Importa STL, OBJ o 3MF (Ctrl+O)">
          <IconImport /> <span>Importa</span>
        </button>
        <button className="tb-btn" onClick={() => svc?.openExport()} disabled={!hasModels} title="Esporta STL, OBJ o 3MF (Ctrl+E)">
          <IconExport /> <span>Esporta</span>
        </button>
      </div>
      <div className="tb-sep" />
      <div className="tb-group">
        <button className="tb-btn icon" onClick={() => sceneStore.undo()} disabled={cursor === 0 || busy} title={cursor > 0 ? `Annulla: ${timeline[cursor].label} (Ctrl/⌘+Z)` : 'Annulla'}>
          <IconUndo />
        </button>
        <button
          className="tb-btn icon"
          onClick={() => sceneStore.redo()}
          disabled={cursor >= timeline.length - 1 || busy}
          title={cursor < timeline.length - 1 ? `Ripeti: ${timeline[cursor + 1].label} (Ctrl/⌘+Shift+Z)` : 'Ripeti'}
        >
          <IconRedo />
        </button>
      </div>
      <div className="tb-sep" />
      <div className="tb-group">
        <button className="tb-btn" onClick={() => svc?.viewer.resetView()} disabled={!hasModels} title="Ripristina la vista iniziale (H)">
          <IconHome /> <span>Vista iniziale</span>
        </button>
        <button className="tb-btn" onClick={() => svc?.viewer.frameSelection()} disabled={!hasModels} title="Inquadra la selezione o l'intera scena (F)">
          <IconFrame /> <span>Inquadra</span>
        </button>
      </div>
      <div className="tb-sep" />
      <div className="segmented" role="radiogroup" aria-label="Modalità di visualizzazione">
        {MODES.map((m) => (
          <button
            key={m.id}
            role="radio"
            aria-checked={display === m.id}
            className={display === m.id ? 'on' : ''}
            onClick={() => sceneStore.setDisplay(m.id)}
            title={`${m.label} (${m.key})`}
          >
            <m.Icon /> <span>{m.label}</span>
          </button>
        ))}
      </div>
      <div className="tb-spacer" />
      <div className="tb-group">
        <button className={`tb-btn icon ${panels.tools ? 'on' : ''}`} onClick={() => sceneStore.togglePanel('tools')} title="Mostra/nascondi pannello strumenti" aria-pressed={panels.tools}>
          <IconPanelLeft />
        </button>
        <button className={`tb-btn icon ${panels.components ? 'on' : ''}`} onClick={() => sceneStore.togglePanel('components')} title="Mostra/nascondi pannello componenti" aria-pressed={panels.components}>
          <IconPanelRight />
        </button>
        {updateAvailable && (
          <button className="tb-btn update-badge" onClick={() => svc?.openAbout()} title="È disponibile una nuova versione di VibeCut: apri per i dettagli (accesso amministratore per installarla)">
            Aggiornamento {updateAvailable} disponibile
          </button>
        )}
        <button className="tb-btn icon" onClick={() => svc?.openGuide()} title="Guida (F1)" aria-label="Guida">
          <IconHelp />
        </button>
        <button className="tb-btn icon" onClick={() => svc?.openAbout()} title="Informazioni e aggiornamenti" aria-label="Informazioni e aggiornamenti">
          <IconInfo />
        </button>
      </div>
    </header>
  );
}
