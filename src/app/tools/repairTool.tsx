import { useEffect, useState } from 'react';
import { BufferAttribute, BufferGeometry, Group, LineBasicMaterial, LineSegments, Points, PointsMaterial } from 'three';
import type { Issue, MeshDiagnostics, RepairId } from '../../engine/repair/meshDiagnostics';
import type { RepairKind, RepairResultData } from '../../model/repairOps';
import { int } from '../components/ComponentsPanel';
import { IconRepair } from '../components/icons';
import { NumberField } from '../components/NumberField';
import { REPAIR_LABELS } from '../services/modelService';
import { useScene } from '../store/sceneStore';
import { registerTool, type ToolContext } from './registry';

const SEV_ORDER = { critico: 0, grave: 1, avviso: 2, info: 3 } as const;

function problemOverlay(a: MeshDiagnostics): Group {
  const g = new Group();
  const lines = (arr: Float32Array, color: number) => {
    if (!arr.length) return;
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(arr, 3));
    const l = new LineSegments(geo, new LineBasicMaterial({ color, depthTest: false, transparent: true }));
    l.renderOrder = 20;
    g.add(l);
  };
  lines(a.overlay.boundary, 0xff4d4d);
  lines(a.overlay.nonManifold, 0xff4dff);
  if (a.overlay.intersections.length) {
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(a.overlay.intersections, 3));
    const p = new Points(geo, new PointsMaterial({ color: 0xffd24d, size: 6, sizeAttenuation: false, depthTest: false, transparent: true }));
    p.renderOrder = 21;
    g.add(p);
  }
  return g;
}

/** Strumento "Analisi e riparazione" (Fase 3). */
function RepairPanel({ ctx }: { ctx: ToolContext }) {
  const selection = useScene((s) => s.selection);
  const components = useScene((s) => s.doc.components);
  const info = useScene((s) => s.geometryInfo);
  const busy = useScene((s) => s.operations.length > 0);
  const [asCopy, setAsCopy] = useState(false);
  const [withSI, setWithSI] = useState(true);
  const [highlight, setHighlight] = useState(true);
  const [minShell, setMinShell] = useState(0.1);
  const [remeshEdge, setRemeshEdge] = useState(0);
  const [maxHole, setMaxHole] = useState(0);
  const [simplifyTarget, setSimplifyTarget] = useState(0);
  const [result, setResult] = useState<{ name: string; data: RepairResultData } | null>(null);
  const c = selection.length === 1 ? components.find((x) => x.id === selection[0]) : undefined;
  const gi = c ? info[c.geometryId] : undefined;
  const a = gi?.analysis && gi.analysis !== 'pending' && !('error' in gi.analysis) ? (gi.analysis as MeshDiagnostics) : null;

  // evidenziazione dei problemi sul componente selezionato
  useEffect(() => {
    if (!c) return;
    ctx.viewer.setComponentOverlay(c.id, 'problems', highlight && a ? problemOverlay(a) : null);
    return () => ctx.viewer.setComponentOverlay(c.id, 'problems', null);
  }, [ctx, c?.id, a, highlight]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!c) return <p className="hint">Seleziona un solo componente da analizzare.</p>;
  const diag = gi ? Math.hypot(...gi.stats.size) : 100;
  const triCount = gi ? gi.stats.triangles : 0;

  const run = async (kind: RepairKind, params: Record<string, unknown> = {}) => {
    const r = await ctx.models.repair(c.id, kind, { selfIntersections: withSI, ...params }, asCopy);
    if (r) setResult({ name: c.name, data: r.data as unknown as RepairResultData });
  };
  const analyze = () => ctx.models.analyze(c.geometryId, withSI);
  const issues = a ? [...a.issues].sort((x, y) => SEV_ORDER[x.severity] - SEV_ORDER[y.severity]) : [];
  const repairParams = (r: RepairId): Record<string, unknown> =>
    r === 'removeSmallShells' ? { minShellFraction: minShell / 100 } : r === 'remesh' ? { remeshEdge: remeshEdge || diag / 200 } : r === 'fillHoles' && maxHole ? { maxHoleEdges: maxHole } : {};

  return (
    <div className="tool-options">
      <div className="btn-row">
        <button className="btn primary" disabled={busy} onClick={analyze}>
          Analizza
        </button>
        <label className="check small">
          <input type="checkbox" checked={withSI} onChange={(e) => setWithSI(e.target.checked)} /> intersezioni
        </label>
        <label className="check small">
          <input type="checkbox" checked={highlight} onChange={(e) => setHighlight(e.target.checked)} /> evidenzia
        </label>
      </div>
      {!a ? (
        <p className="hint">{gi?.analysis === 'pending' ? 'Analisi in corso…' : 'Nessuna analisi disponibile.'}</p>
      ) : (
        <>
          <div className={`verdict-box ${a.booleanReady ? 'ok' : a.booleanReady === false ? 'bad' : 'unk'}`}>
            {a.booleanReady
              ? 'Solido valido: chiuso, manifold, senza intersezioni. Pronto per stampa, tagli e incastri.'
              : a.booleanReady === false
                ? 'La mesh presenta problemi che impediscono le operazioni booleane.'
                : 'Solido chiuso e manifold; intersezioni non verificate (attiva "intersezioni" e rianalizza).'}
          </div>
          {issues.length === 0 ? (
            <p className="ok small">Nessun problema rilevato.</p>
          ) : (
            <div className="issues">
              {issues.map((i) => (
                <IssueRow key={i.id} issue={i} busy={busy} onRepair={(r) => run(r, repairParams(r))} />
              ))}
            </div>
          )}
          <p className="hint">
            Analisi in {int(Math.round(a.ms))} ms · {a.shells} gusci{a.cavities ? ` (${a.cavities} cavità)` : ''}
            {highlight && (a.overlay.boundary.length || a.overlay.nonManifold.length || a.overlay.intersections.length) ? ' · rosso: bordi aperti, magenta: non-manifold, giallo: intersezioni' : ''}
          </p>
        </>
      )}

      <h3>Riparazione</h3>
      <label className="check small">
        <input type="checkbox" checked={asCopy} onChange={(e) => setAsCopy(e.target.checked)} /> crea una copia riparata (il componente resta invariato)
      </label>
      <p className="hint">Ogni riparazione crea una nuova versione della geometria: l'originale importato non viene mai modificato ed è recuperabile con Annulla.</p>
      <div className="btn-row">
        <button className="btn primary" disabled={busy} onClick={() => run('auto', maxHole ? { maxHoleEdges: maxHole } : {})} title="Duplicati, degeneri, normali, non-manifold, buchi">
          Riparazione automatica
        </button>
      </div>
      <div className="btn-row">
        {(['removeDuplicates', 'removeDegenerate', 'fixNormals', 'fixNonManifold', 'fillHoles'] as RepairKind[]).map((k) => (
          <button key={k} disabled={busy} onClick={() => run(k, repairParams(k as RepairId))}>
            {REPAIR_LABELS[k]}
          </button>
        ))}
      </div>
      <label className="field inline">
        Buchi: max spigoli (0 = tutti)
        <NumberField value={maxHole} step={10} min={0} decimals={0} onCommit={setMaxHole} />
      </label>
      <h3>Gusci e booleane</h3>
      <div className="btn-row">
        <button disabled={busy} onClick={() => run('splitShells')}>
          Separa componenti
        </button>
        <button disabled={busy} onClick={() => run('unionShells')} title="Unione booleana dei gusci compenetrati (richiede gusci chiusi)">
          Unisci gusci
        </button>
        <button disabled={busy} onClick={() => run('removeSmallShells', { minShellFraction: minShell / 100 })}>
          Rimuovi gusci piccoli
        </button>
      </div>
      <label className="field inline">
        Gusci piccoli: soglia % volume
        <NumberField value={minShell} step={0.1} min={0} max={100} onCommit={setMinShell} />
      </label>
      <h3>Semplificazione (meno triangoli)</h3>
      <p className="hint">
        Ora: <b>{int(triCount)}</b> triangoli. I modelli generati con l'IA ne hanno spesso milioni: per la FDM ne bastano 200–300 mila, per la resina circa 1 milione.
        Meglio semplificare <b>prima</b> di tagliare e colorare.
      </p>
      <div className="btn-row">
        {[50, 25, 10].map((pct) => (
          <button key={pct} disabled={busy || triCount < 200} onClick={() => setSimplifyTarget(Math.round((triCount * pct) / 100))}>
            {pct}%
          </button>
        ))}
        {[1000000, 300000].map((n) => (
          <button key={n} disabled={busy || triCount <= n} onClick={() => setSimplifyTarget(n)}>
            {n >= 1e6 ? '1 milione' : `${n / 1000} mila`}
          </button>
        ))}
      </div>
      <label className="field inline">
        Triangoli obiettivo
        <NumberField value={simplifyTarget || Math.round(triCount / 2)} step={10000} min={100} decimals={0} onCommit={setSimplifyTarget} />
      </label>
      <div className="btn-row">
        <button disabled={busy || triCount < 200} onClick={() => run('simplify', { targetTriangles: simplifyTarget || Math.round(triCount / 2) })} title="Riduce i triangoli mantenendo la forma (collasso degli spigoli con errore minimo), poi verifica che il solido resti chiuso. Con «crea una copia riparata» puoi confrontare il risultato con l'originale.">
          Semplifica
        </button>
      </div>
      <h3>Ultima risorsa</h3>
      <label className="field inline">
        Risoluzione (mm)
        <NumberField value={remeshEdge || Math.round((diag / 200) * 1000) / 1000} step={0.05} min={0.01} onCommit={setRemeshEdge} />
      </label>
      <div className="btn-row">
        <button disabled={busy} onClick={() => run('remesh', { remeshEdge: remeshEdge || diag / 200 })} title="Ricampiona la superficie: chiude tutto ma perde i dettagli più piccoli della risoluzione">
          Ricostruzione volumetrica
        </button>
      </div>

      {result && <RepairResult r={result} />}
    </div>
  );
}

function IssueRow({ issue, busy, onRepair }: { issue: Issue; busy: boolean; onRepair: (r: RepairId) => void }) {
  return (
    <div className="issue">
      <span className={`sev ${issue.severity}`}>{issue.severity}</span>
      <b className="issue-label">{issue.label}</b>
      <span className="num-cell">
        {int(issue.count)} {issue.unit}
      </span>
      <span className="issue-desc">{issue.description}</span>
      {issue.repair ? (
        <button className="btn" disabled={busy} onClick={() => onRepair(issue.repair!)} title={REPAIR_LABELS[issue.repair]}>
          Ripara
        </button>
      ) : (
        <span />
      )}
    </div>
  );
}

function RepairResult({ r }: { r: { name: string; data: RepairResultData } }) {
  const { before, after, steps } = r.data;
  const ids = [...new Set([...before.issues.map((i) => i.id), ...after.flatMap((x) => x.issues.map((i) => i.id))])];
  const label = (id: string) => before.issues.find((i) => i.id === id)?.label ?? after.flatMap((x) => x.issues).find((i) => i.id === id)?.label ?? id;
  const cnt = (d: MeshDiagnostics, id: string) => d.issues.find((i) => i.id === id)?.count ?? 0;
  const ok = after.every((d) => d.topology.closed && d.manifold.ok && d.invertedShells === 0 && d.topology.inconsistentOrientationEdges === 0);
  return (
    <div className="repair-result">
      <h3>Risultato verificato · {REPAIR_LABELS[r.data.repair]}</h3>
      <div className={`verdict-box ${ok ? 'ok' : 'bad'}`}>
        {ok ? `${after.length > 1 ? after.length + ' solidi chiusi' : 'Solido chiuso'} e accettat${after.length > 1 ? 'i' : 'o'} da Manifold-3D.` : 'Dopo la riparazione restano problemi: vedere la tabella.'}
      </div>
      <table className="mini">
        <thead>
          <tr>
            <th>Problema</th>
            <th>Prima</th>
            <th>Dopo</th>
          </tr>
        </thead>
        <tbody>
          {ids.map((id) => (
            <tr key={id}>
              <td>{label(id)}</td>
              <td>{int(cnt(before, id))}</td>
              <td className={after.some((d) => cnt(d, id) > 0) ? '' : 'ok'}>{after.map((d) => int(cnt(d, id))).join(' / ')}</td>
            </tr>
          ))}
          <tr>
            <td>Volume (mm³)</td>
            <td>{before.topology.signedVolume.toFixed(1)}</td>
            <td>{after.map((d) => d.topology.signedVolume.toFixed(1)).join(' / ')}</td>
          </tr>
        </tbody>
      </table>
      <ul className="steps">
        {steps.map((s, i) => (
          <li key={i}>
            <b>{s.step}</b>: {s.detail}
          </li>
        ))}
      </ul>
    </div>
  );
}

registerTool({
  id: 'repair',
  label: 'Analisi e riparazione',
  hint: 'Analizza la mesh selezionata, individua i problemi e applica riparazioni verificate.',
  icon: IconRepair,
  Panel: RepairPanel,
});
