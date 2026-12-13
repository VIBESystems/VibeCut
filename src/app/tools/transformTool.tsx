import { useEffect, useState } from 'react';
import type { TransformMode } from '../../viewer/SceneViewer';
import { IconMove } from '../components/icons';
import { NumberField } from '../components/NumberField';
import { useScene, type Transform, type Vec3 } from '../store/sceneStore';
import { registerTool, type ToolContext } from './registry';

let mode: TransformMode = 'translate';

/** Strumento di trasformazione: gizmo nel viewport + valori numerici + normalizzazione. */
function TransformPanel({ ctx }: { ctx: ToolContext }) {
  const selection = useScene((s) => s.selection);
  const components = useScene((s) => s.doc.components);
  const [m, setM] = useState<TransformMode>(mode);
  const [live, setLive] = useState<Transform | null>(null);
  const [delta, setDelta] = useState<Vec3>([0, 0, 0]);
  const sel = selection.length === 1 ? components.find((c) => c.id === selection[0]) : undefined;

  // il gizmo segue la selezione singola
  useEffect(() => {
    ctx.viewer.attachTransform(sel?.id ?? null, m);
    ctx.viewer.onTransformLive = (_id, t) => setLive(t);
    ctx.viewer.onTransformCommit = (id, t) => {
      setLive(null);
      ctx.models.setTransform(id, t);
    };
    return () => {
      ctx.viewer.onTransformLive = null;
      ctx.viewer.onTransformCommit = null;
    };
  }, [ctx, sel?.id, m]);

  const t = live ?? sel?.transform;
  const busy = useScene((s) => s.operations.length > 0);
  const viewRev = useScene((s) => s.viewRev);
  const [targetH, setTargetH] = useState(100);
  const [explodeDist, setExplodeDist] = useState(20);
  // altezza attuale dell'insieme selezionato (bounding box mondo esatta, lungo Z)
  const curH = (() => {
    void viewRev;
    let lo = Infinity, hi = -Infinity;
    for (const id of selection) {
      const b = ctx.viewer.worldBounds(id);
      if (b) (lo = Math.min(lo, b.min.z)), (hi = Math.max(hi, b.max.z));
    }
    return hi > lo ? hi - lo : 0;
  })();
  const setField = (key: keyof Transform, axis: number, value: number) => {
    if (!sel) return;
    const v = [...sel.transform[key]] as Vec3;
    v[axis] = value;
    if (key === 'scale' && !(value > 0)) return;
    ctx.models.setTransform(sel.id, { ...sel.transform, [key]: v });
  };
  const setUniformScale = (value: number) => {
    if (!sel || !(value > 0)) return;
    ctx.models.setTransform(sel.id, { ...sel.transform, scale: [value, value, value] });
  };
  const ids = selection;

  return (
    <div className="tool-options">
      <div className="segmented small" role="radiogroup" aria-label="Modalità di trasformazione">
        {(
          [
            ['translate', 'Sposta', 'G'],
            ['rotate', 'Ruota', 'R'],
            ['scale', 'Scala', 'S'],
          ] as [TransformMode, string, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            role="radio"
            aria-checked={m === id}
            className={m === id ? 'on' : ''}
            onClick={() => {
              mode = id;
              setM(id);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {!sel ? (
        selection.length > 1 ? (
          <>
            <p className="hint">{selection.length} componenti selezionati: sposta tutta la selezione di un vettore (mm).</p>
            <div className="xform-grid">
              <span>Δ (mm)</span>
              {[0, 1, 2].map((a) => (
                <NumberField key={a} value={delta[a]} step={1} onCommit={(v) => setDelta(delta.map((x, i) => (i === a ? v : x)) as Vec3)} />
              ))}
            </div>
            <div className="btn-row">
              <button onClick={() => ctx.models.moveBy(selection, delta)} disabled={delta.every((d) => d === 0)}>
                Sposta selezione
              </button>
            </div>
          </>
        ) : (
          <p className="hint">Seleziona un componente.</p>
        )
      ) : (
        t && (
          <div className="xform-grid">
            <span />
            <b className="x">X</b>
            <b className="y">Y</b>
            <b className="z">Z</b>
            <span>Posizione (mm)</span>
            {[0, 1, 2].map((a) => (
              <NumberField key={'p' + a} value={t.position[a]} step={1} onCommit={(v) => setField('position', a, v)} />
            ))}
            <span>Rotazione (°)</span>
            {[0, 1, 2].map((a) => (
              <NumberField key={'r' + a} value={t.rotation[a]} step={5} onCommit={(v) => setField('rotation', a, v)} />
            ))}
            <span>Scala</span>
            {[0, 1, 2].map((a) => (
              <NumberField key={'s' + a} value={t.scale[a]} step={0.1} min={1e-6} onCommit={(v) => setField('scale', a, v)} />
            ))}
            <span>Scala uniforme</span>
            <NumberField value={t.scale[0] === t.scale[1] && t.scale[1] === t.scale[2] ? t.scale[0] : NaN} step={0.1} min={1e-6} onCommit={setUniformScale} />
          </div>
        )
      )}
      <h3>Altezza di stampa</h3>
      <p className="hint">Scala tutto il modello selezionato (in proporzione) perché sia alto quanto vuoi stamparlo. Fallo <b>prima</b> di tagliare: tolleranze e misure dei tagli restano in mm veri.</p>
      <div className="xform-grid two">
        <span>Altezza attuale</span>
        <span className="info-line">{curH > 0 ? `${curH.toLocaleString('it-IT', { maximumFractionDigits: 2 })} mm` : '—'}</span>
        <span>Nuova altezza (mm)</span>
        <NumberField value={targetH} step={1} min={0.1} decimals={2} onCommit={(v) => setTargetH(v)} />
      </div>
      <div className="btn-row">
        <button
          className="btn primary"
          disabled={!ids.length || !(targetH > 0) || busy}
          onClick={() => void ctx.models.setPrintHeight(ids, targetH)}
          title="Scala la geometria in modo uniforme, appoggia il modello sul piano e lo inquadra"
        >
          Imposta altezza
        </button>
      </div>
      <h3>Vista esplosa</h3>
      <p className="hint">Allontana le parti selezionate (almeno due) per controllare tagli e incastri; <b>Ricomponi</b> le rimette al loro posto.</p>
      <div className="xform-grid two">
        <span>Distanza (mm)</span>
        <NumberField value={explodeDist} step={5} min={1} decimals={1} onCommit={setExplodeDist} />
      </div>
      <div className="btn-row">
        <button disabled={ids.length < 2} onClick={() => ctx.models.explode(ids, explodeDist)}>
          Esplodi
        </button>
        <button disabled={!ids.some((id) => components.find((c) => c.id === id)?.meta?.explodeOffset)} onClick={() => ctx.models.collapse(ids)}>
          Ricomponi
        </button>
      </div>
      <h3>Normalizzazione</h3>
      <div className="btn-row">
        <button disabled={!ids.length} onClick={() => ctx.models.dropToPlate(ids)} title="Porta il punto più basso a Z = 0">
          Appoggia sul piano
        </button>
        <button disabled={!ids.length} onClick={() => ctx.models.centerXY(ids)} title="Centra la bounding box sull'origine in X e Y">
          Centra su origine
        </button>
      </div>
      <h3>Converti unità della geometria in mm</h3>
      <div className="btn-row">
        {(
          [
            ['cm', 10],
            ['pollici', 25.4],
            ['m', 1000],
            ['µm', 0.001],
          ] as [string, number][]
        ).map(([label, f]) => (
          <button key={label} disabled={!ids.length} onClick={() => ctx.models.convertUnits(ids, f, label)} title={`Il modello era in ${label}: moltiplica le coordinate per ${f}`}>
            da {label}
          </button>
        ))}
      </div>
    </div>
  );
}

registerTool({
  id: 'transform',
  label: 'Trasforma',
  hint: 'Trascina le maniglie del gizmo o inserisci i valori. Ogni modifica è annullabile (Ctrl/⌘+Z).',
  icon: IconMove,
  Panel: TransformPanel,
  deactivate(ctx) {
    ctx.viewer.attachTransform(null);
  },
});

