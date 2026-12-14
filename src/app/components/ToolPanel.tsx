import { useMemo, useState } from 'react';
import { useServices } from '../AppContext';
import { sceneStore, useScene } from '../store/sceneStore';
import { getTool, getTools } from '../tools/registry';
import { ErrorBoundary } from './ErrorBoundary';

export function ToolPanel() {
  const svc = useServices();
  const active = useScene((s) => s.activeTool);
  const showAxes = useScene((s) => s.showAxes);
  const showGrid = useScene((s) => s.showGrid);
  const showBounds = useScene((s) => s.showBounds);
  const importUnit = useScene((s) => s.importUnit);
  const splitPaint = useScene((s) => s.importSplitPaint);
  const tool = getTool(active);
  // contesto stabile: gli strumenti lo usano come dipendenza degli effetti (pulizia allo smontaggio)
  const ctx = useMemo(() => (svc ? { viewer: svc.viewer, models: svc.models } : null), [svc]);

  const activate = (id: string) => {
    if (!ctx || id === active) return;
    tool?.deactivate?.(ctx);
    getTool(id)?.activate?.(ctx);
    sceneStore.setActiveTool(id);
  };

  return (
    <aside className="panel panel-left" aria-label="Strumenti">
      <section className="panel-section">
        <h2>Strumenti</h2>
        <div className="tool-list">
          {getTools().map((t) => (
            <button key={t.id} className={`tool-btn ${t.id === active ? 'on' : ''}`} onClick={() => activate(t.id)} aria-pressed={t.id === active}>
              <t.icon size={18} />
              <span>{t.label}</span>
            </button>
          ))}
        </div>
        {tool && <p className="hint">{tool.hint}</p>}
        {tool?.Panel && ctx && (
          <ErrorBoundary resetKey={tool.id}>
            <tool.Panel key={tool.id} ctx={ctx} />
          </ErrorBoundary>
        )}
      </section>

      <section className="panel-section">
        <h2>Visualizzazione</h2>
        <label className="check">
          <input type="checkbox" checked={showAxes} onChange={() => sceneStore.toggle('showAxes')} /> Indicatore assi XYZ
        </label>
        <label className="check">
          <input type="checkbox" checked={showGrid} onChange={() => sceneStore.toggle('showGrid')} /> Griglia
        </label>
        <label className="check">
          <input type="checkbox" checked={showBounds} onChange={() => sceneStore.toggle('showBounds')} /> Bounding box della selezione
        </label>
      </section>

      <HistoryPanel />

      <section className="panel-section">
        <h2>Importazione</h2>
        <label className="field">
          Unità dei file STL/OBJ
          <select value={importUnit} onChange={(e) => sceneStore.setImportUnit(Number(e.target.value))}>
            <option value={1}>millimetri</option>
            <option value={10}>centimetri</option>
            <option value={1000}>metri</option>
            <option value={25.4}>pollici</option>
          </select>
        </label>
        <p className="hint">Le coordinate vengono convertite in mm all'importazione. I file 3MF dichiarano la propria unità.</p>
        <label className="check small" title="Confini dei colori fedeli, ma molti triangoli in più e minuscoli: il taglio lungo la superficie può fallire">
          <input type="checkbox" checked={splitPaint} onChange={(e) => sceneStore.setImportSplitPaint(e.target.checked)} /> 3MF degli slicer: suddividi i triangoli dipinti in parte
        </label>
        <p className="hint">Disattivato (consigliato): ogni triangolo dipinto solo in parte prende il colore prevalente e la geometria resta quella del file.</p>
      </section>

      <section className="panel-section">
        <h2>Navigazione</h2>
        <dl className="shortcuts">
          <dt>Ruota</dt><dd>tasto sinistro</dd>
          <dt>Sposta</dt><dd>tasto destro · Shift+sinistro</dd>
          <dt>Zoom</dt><dd>rotella</dd>
          <dt>Vista iniziale</dt><dd>H</dd>
          <dt>Inquadra</dt><dd>F</dd>
          <dt>Modalità</dt><dd>1 · 2 · 3</dd>
          <dt>Deseleziona</dt><dd>Esc</dd>
          <dt>Selezione multipla</dt><dd>Shift/⌘+click</dd>
          <dt>Annulla / Ripeti</dt><dd>⌘Z · ⇧⌘Z</dd>
          <dt>Elimina</dt><dd>Canc</dd>
          <dt>Importa</dt><dd>Ctrl/⌘+O · trascina file</dd>
        </dl>
      </section>
    </aside>
  );
}

/** Cronologia (Fase 9): elenco degli stati; un clic ripristina lo stato scelto. */
function HistoryPanel() {
  const timeline = useScene((s) => s.timeline);
  const cursor = useScene((s) => s.cursor);
  const busy = useScene((s) => s.operations.length > 0);
  const [open, setOpen] = useState(true);
  return (
    <section className="panel-section">
      <h2 className="clickable" onClick={() => setOpen(!open)}>
        {open ? '▾' : '▸'} Cronologia <span className="count">{timeline.length}</span>
      </h2>
      {open && (
        <ol className="history" aria-label="Cronologia delle operazioni">
          {timeline.map((e, i) => (
            <li key={i} className={i === cursor ? 'cur' : i > cursor ? 'future' : ''}>
              <button disabled={busy || i === cursor} onClick={() => sceneStore.goTo(i)} title={new Date(e.time).toLocaleTimeString('it-IT')}>
                {e.label}
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
