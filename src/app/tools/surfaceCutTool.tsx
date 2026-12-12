import { useEffect, useReducer, useState } from 'react';
import type { SurfacePoint } from '../../engine/types';
import type { SurfaceCutData } from '../../model/surfaceCutOps';
import { fmt } from '../components/ComponentsPanel';
import { IconSurfaceCut } from '../components/icons';
import { NumberField } from '../components/NumberField';
import { newId, sceneStore, useScene } from '../store/sceneStore';
import { registerTool, type ToolContext } from './registry';
import type { ContourLevel } from '../../path/pathShapes';
import { SurfacePathEditor, type EditMode } from './surfacePathEditor';

/** Percorso salvato nel documento (doc.extras.surfacePaths). */
export interface SavedPath {
  id: string;
  name: string;
  componentId: string;
  points: SurfacePoint[];
  closed: boolean;
}

let editor: SurfacePathEditor | null = null;

/** Strumento "Taglio lungo la superficie" (Fase 5). */
function SurfaceCutPanel({ ctx }: { ctx: ToolContext }) {
  const selection = useScene((s) => s.selection);
  const components = useScene((s) => s.doc.components);
  const saved = useScene((s) => (s.doc.extras.surfacePaths as SavedPath[] | undefined) ?? EMPTY);
  const busy = useScene((s) => s.operations.length > 0);
  const viewRev = useScene((s) => s.viewRev);
  const [, force] = useReducer((x: number) => x + 1, 0);
  const [xray, setXray] = useState(false);
  const [checkSI, setCheckSI] = useState(true);
  const [flatBottom, setFlatBottom] = useState(true);
  const [smoothLevel, setSmoothLevel] = useState<ContourLevel>('medium');
  const [autoSmooth, setAutoSmooth] = useState(true);
  const [result, setResult] = useState<{ data: SurfaceCutData; created: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const c = selection.length === 1 ? components.find((x) => x.id === selection[0]) : undefined;

  if (!editor || editor.viewer !== ctx.viewer) editor = new SurfacePathEditor(ctx.viewer);
  const ed = editor;
  ed.autoSmooth = autoSmooth ? smoothLevel : null;

  useEffect(() => {
    ed.onChange = force;
    return () => {
      ed.onChange = null;
    };
  }, [ed]);

  // l'editor segue il componente selezionato (e la sua geometria corrente)
  useEffect(() => {
    ed.attach(c?.id ?? null, c?.geometryId ?? null);
    if (c && ed.mode === 'navigate' && ed.points.length === 0) ed.setMode('draw');
  }, [ed, c?.id, c?.geometryId, viewRev]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    ctx.viewer.setXray(xray);
  }, [ctx, xray]);

  // uscita dallo strumento
  useEffect(
    () => () => {
      ed.detach();
      ctx.viewer.setXray(false);
    },
    [ctx, ed],
  );

  if (!c && !result) return <p className="hint">Seleziona un solo componente su cui disegnare il percorso.</p>;

  const savePath = () => {
    if (!c || ed.points.length < 2) return;
    const name = `Percorso ${saved.filter((p) => p.componentId === c.id).length + 1}`;
    const entry: SavedPath = { id: newId('p'), name, componentId: c.id, points: ed.points, closed: ed.closed };
    sceneStore.commit(`Salva percorso: ${name}`, (doc) => ({ ...doc, extras: { ...doc.extras, surfacePaths: [...saved, entry] } }));
  };
  const deletePath = (id: string) =>
    sceneStore.commit('Elimina percorso', (doc) => ({ ...doc, extras: { ...doc.extras, surfacePaths: saved.filter((p) => p.id !== id) } }));

  const run = async () => {
    if (!c || !ed.closed) return;
    setError(null);
    const r = await ctx.models.surfaceCut(c.id, ed.getDense(), ed.points, checkSI, flatBottom);
    if (r) {
      setResult({ data: r.data as unknown as SurfaceCutData, created: r.created });
      ed.setMode('navigate');
    } else setError(ctx.models.lastError);
  };

  const mine = c ? saved.filter((p) => p.componentId === c.id) : [];
  const modes: [EditMode, string][] = [
    ['navigate', 'Naviga'],
    ['draw', 'Disegna'],
    ['edit', 'Modifica'],
    ['circle', 'Cerchio'],
  ];

  return (
    <div className="tool-options">
      {c && (
        <>
          <div className="segmented small" role="radiogroup">
            {modes.map(([m, l]) => (
              <button key={m} role="radio" aria-checked={ed.mode === m} className={ed.mode === m ? 'on' : ''} onClick={() => ed.setMode(m)}>
                {l}
              </button>
            ))}
          </div>
          <p className="hint">
            {ed.mode === 'draw' && 'Click = punto · click+trascina = mano libera · click sul primo punto (verde) = chiudi. '}
            {ed.mode === 'edit' && 'Trascina un punto · Alt+click elimina · click sulla superficie inserisce un punto. '}
            {ed.mode === 'circle' && 'Click sul centro (es. un occhio) e trascina per il raggio: contorno liscio anche su superfici irregolari. Poi trascina la maniglia bianca al centro per spostarlo e quella arancione sul bordo per allargarlo o restringerlo. '}
            {ed.mode !== 'navigate' ? 'Tasto destro = ruota (Shift+destro = sposta) per raggiungere le zone nascoste.' : 'Sinistro = ruota, destro = sposta.'}
          </p>
          <label className="check small">
            <input type="checkbox" checked={xray} onChange={(e) => setXray(e.target.checked)} /> raggi X (vedi il percorso dietro il modello)
          </label>
          <div className="btn-row">
            <button onClick={() => ed.undo()} disabled={!ed.canUndo} title="Ctrl/⌘+Z">
              Annulla punto
            </button>
            <button onClick={() => ed.redo()} disabled={!ed.canRedo}>
              Ripeti
            </button>
            <button onClick={() => ed.removeLast()} disabled={!ed.points.length}>
              Rimuovi ultimo
            </button>
            <button onClick={() => ed.clear()} disabled={!ed.points.length}>
              Cancella
            </button>
            {ed.closed ? (
              <button onClick={() => ed.reopen()}>Riapri</button>
            ) : (
              <button onClick={() => ed.close()} disabled={ed.points.length < 3}>
                Chiudi percorso
              </button>
            )}
            <button onClick={() => ed.smooth()} disabled={ed.points.length < 3}>
              Leviga
            </button>
            <button onClick={() => ed.resample()} disabled={ed.points.length < 2}>
              Ricampiona
            </button>
          </div>
          <div className="btn-row">
            <button onClick={() => (ed.fitTo('circle') ? setError(null) : setError('Impossibile adattare un cerchio: chiudi un percorso di almeno 5 punti attorno alla zona (la forma deve restare sul modello).'))} disabled={!ed.closed || ed.points.length < 5} title="Sostituisce il percorso con il cerchio che meglio lo approssima">
              Adatta a cerchio
            </button>
            <button onClick={() => (ed.fitTo('ellipse') ? setError(null) : setError("Impossibile adattare un'ellisse: chiudi un percorso di almeno 5 punti attorno alla zona (la forma deve restare sul modello)."))} disabled={!ed.closed || ed.points.length < 5} title="Sostituisce il percorso con l'ellisse che meglio lo approssima">
              Adatta a ellisse
            </button>
          </div>
          <div className="btn-row">
            <button
              onClick={() => (ed.smoothContour(smoothLevel) ? setError(null) : setError('Contorno liscio non applicabile: serve un percorso chiuso attorno a una zona visibile di fronte (occhio, bocca, naso, macchia…). Per un anello attorno a un braccio o al collo usa "Leviga".'))}
              disabled={!ed.closed || ed.points.length < 5}
              title="Ricostruisce il contorno con la sua forma generale, proiettato sulla superficie visto di fronte (come il Cerchio): niente dentini sulle superfici bitorzolute"
            >
              Contorno liscio
            </button>
            <label className="field inline">
              <select value={smoothLevel} onChange={(e) => setSmoothLevel(e.target.value as ContourLevel)} title="Quanto ammorbidire: forte = forma molto tondeggiante, leggero = conserva più dettagli (angoli della bocca…)">
                <option value="light">leggero</option>
                <option value="medium">medio</option>
                <option value="strong">forte</option>
              </select>
            </label>
          </div>
          <label className="check small" title="Quando chiudi un percorso disegnato a mano diventa subito un contorno liscio. Annulla punto torna al percorso originale.">
            <input type="checkbox" checked={autoSmooth} onChange={(e) => setAutoSmooth(e.target.checked)} /> contorno liscio automatico alla chiusura
          </label>
          {ed.autoSmoothed && ed.closed && ed.projDir && <p className="hint">Contorno reso liscio in automatico (<i>Annulla punto</i> per tornare a quello disegnato).</p>}
          {ed.shape && (
            <div className="xform-grid two">
              <span>Larghezza (mm)</span>
              <NumberField value={2 * ed.shape.ra} step={0.1} min={0.1} decimals={2} onCommit={(v) => setError(ed.setShapeSize(v, ed.shape ? 2 * ed.shape.rb : v) ? null : 'Con queste dimensioni la forma esce dal modello.')} />
              <span>Altezza (mm)</span>
              <NumberField value={2 * ed.shape.rb} step={0.1} min={0.1} decimals={2} onCommit={(v) => setError(ed.setShapeSize(ed.shape ? 2 * ed.shape.ra : v, v) ? null : 'Con queste dimensioni la forma esce dal modello.')} />
            </div>
          )}
          <div className="info-line">
            {ed.points.length} punti · {ed.getDense().length} proiettati · {fmt(ed.length, 1)} mm ·{' '}
            {ed.closed ? <b className="ok">chiuso</b> : <b className="warn">aperto</b>}
          </div>
          <h3>Percorsi salvati</h3>
          {mine.length === 0 && <p className="hint">Nessun percorso salvato per questo componente.</p>}
          {mine.map((p) => (
            <div key={p.id} className="saved-path">
              <span>
                {p.name} · {p.points.length} punti · {p.closed ? 'chiuso' : 'aperto'}
              </span>
              <button className="btn" onClick={() => ed.setPoints(p.points, p.closed)}>
                Modifica
              </button>
              <button className="btn" onClick={() => deletePath(p.id)}>
                Elimina
              </button>
            </div>
          ))}
          <div className="btn-row">
            <button onClick={savePath} disabled={ed.points.length < 2}>
              Salva percorso
            </button>
          </div>
          <h3>Taglio</h3>
          <label className="check small" title="La parte staccata ha il retro piatto (come un tappo) invece di una superficie curva che segue il contorno: ideale per perni e prolungamenti">
            <input type="checkbox" checked={flatBottom} onChange={(e) => setFlatBottom(e.target.checked)} /> fondo piatto (per incastri)
          </label>
          <label className="check small">
            <input type="checkbox" checked={checkSI} onChange={(e) => setCheckSI(e.target.checked)} /> verifica auto-intersezioni (consigliata)
          </label>
          <div className="btn-row">
            <button className="btn primary" disabled={busy || !ed.closed} onClick={run} title={ed.closed ? '' : 'Chiudi il percorso per tagliare'}>
              Esegui taglio
            </button>
          </div>
          {error && <div className="verdict-box bad">{error}</div>}
        </>
      )}
      {result && (
        <div className="repair-result">
          <h3>Risultato verificato</h3>
          <div className="verdict-box ok">2 solidi chiusi e indipendenti: la parte staccata è selezionata.</div>
          <ul className="steps">
            {result.data.report.verdict.map((v, i) => (
              <li key={i}>{v}</li>
            ))}
            {result.data.report.warnings.map((w, i) => (
              <li key={'w' + i} className="warn">
                {w}
              </li>
            ))}
          </ul>
          <p className="hint">
            Contorno {result.data.report.path.loopVertices} vertici, {fmt(result.data.report.path.loopLength, 1)} mm · superficie di taglio {fmt(result.data.cutFace.area, 1)} mm² ·{' '}
            {Object.values(result.data.report.timingsMs).reduce((a, b) => a + b, 0)} ms
          </p>
          <div className="btn-row">
            <button
              onClick={() => {
                ctx.models.select(result.created.slice(0, 2));
                sceneStore.setActiveTool('connectors');
              }}
              title="Apre lo strumento Incastri con perni già proposti, perpendicolari alla faccia di taglio"
            >
              Crea incastri →
            </button>
            <button onClick={() => setResult(null)}>Chiudi rapporto</button>
          </div>
        </div>
      )}
    </div>
  );
}

const EMPTY: SavedPath[] = [];

registerTool({
  id: 'surfaceCut',
  label: 'Taglio lungo la superficie',
  hint: 'Disegna un percorso chiuso sulla superficie (es. attorno a una spalla) e separa la parte racchiusa.',
  icon: IconSurfaceCut,
  Panel: SurfaceCutPanel,
  undo: () => (editor?.componentId && editor.mode !== 'navigate' ? editor.undo() : false),
  redo: () => (editor?.componentId && editor.mode !== 'navigate' ? editor.redo() : false),
});
