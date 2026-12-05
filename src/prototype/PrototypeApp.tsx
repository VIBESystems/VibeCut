import { useCallback, useEffect, useRef, useState } from 'react';
import type { CutReport } from '../engine/cutEngine';
import type { TopologyReport } from '../engine/meshValidation';
import { PathTool, type PathMode } from '../path/PathTool';
import { createSurfaceQuery, type SurfaceQuery } from '../path/surfaceQuery';
import { TEST_CASES } from '../testing/testCases';
import { PrototypeViewer as Viewer, type DisplayMode } from './PrototypeViewer';
import { GeometryWorkerClient, WorkerFailure } from '../worker/client';
import type { PartPayload } from '../worker/protocol';

const TEST_MODELS = ['humanoid-standard.stl', 'humanoid-high.stl', 'torus.stl'];

interface ModelInfo {
  name: string;
  triangles: number;
  vertices: number;
  topology: TopologyReport;
  loadMs: number;
}

/**
 * Prototipo della Fase 0 (taglio lungo un percorso), conservato come banco di prova
 * del motore fino all'integrazione dello strumento di taglio nell'applicazione.
 * Raggiungibile da /prototype.html.
 */
export function PrototypeApp() {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const workerRef = useRef<GeometryWorkerClient | null>(null);
  const toolRef = useRef<PathTool | null>(null);
  const queryRef = useRef<SurfaceQuery | null>(null);
  const modelIdRef = useRef<string | null>(null);
  const [model, setModel] = useState<ModelInfo | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [display, setDisplay] = useState<DisplayMode>('solid');
  const [mode, setMode] = useState<PathMode>('navigate');
  const [, setTick] = useState(0);
  const [parts, setParts] = useState<PartPayload[] | null>(null);
  const [report, setReport] = useState<CutReport | null>(null);
  const [cutMs, setCutMs] = useState(0);
  const [explode, setExplode] = useState(0.35);
  const [showOriginal, setShowOriginal] = useState(false);
  const [partVisible, setPartVisible] = useState([true, true]);
  const [checkSI, setCheckSI] = useState(true);
  const [fps, setFps] = useState(0);

  useEffect(() => {
    const v = new Viewer(hostRef.current!);
    viewerRef.current = v;
    workerRef.current = new GeometryWorkerClient();
    const id = setInterval(() => setFps(Math.round(v.fps)), 500);
    return () => {
      clearInterval(id);
      toolRef.current?.dispose();
      v.dispose();
    };
  }, []);

  const resetCut = useCallback(() => {
    viewerRef.current?.clearParts();
    viewerRef.current?.setModelVisible(true);
    toolRef.current?.setVisible(true);
    setParts(null);
    setReport(null);
  }, []);

  const loadBuffer = useCallback(
    async (buffer: ArrayBuffer, name: string) => {
      const v = viewerRef.current!;
      setError(null);
      resetCut();
      setBusy('Caricamento…');
      try {
        const worker = workerRef.current!;
        const imp = await worker.import(buffer, name, 1, (s) => setBusy(s));
        const res0 = imp.objects[0].geometry;
        const res = { geometryId: res0.geometryId, ...res0.mesh! }; // importazione: la mesh è sempre presente
        modelIdRef.current = res.geometryId;
        await worker.retain([res.geometryId]); // un solo modello alla volta nel prototipo
        const an = await worker.analyze(res.geometryId, false, (s) => setBusy(s));
        v.setModel(res.positions, res.indices, res.bvhRoots);
        toolRef.current?.dispose();
        const q = createSurfaceQuery(v.model!.geometry, v.bvh!);
        queryRef.current = q;
        const tool = new PathTool(v, q);
        tool.onChange = () => setTick((t) => t + 1);
        toolRef.current = tool;
        tool.setMode('draw');
        setMode('draw');
        setModel({ name, triangles: res.indices.length / 3, vertices: res.positions.length / 3, topology: an.analysis.topology, loadMs: imp.ms });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(null);
      }
    },
    [resetCut],
  );

  const loadTestModel = async (file: string) => {
    setBusy('Download ' + file);
    const r = await fetch(`${import.meta.env.BASE_URL}models/${file}`);
    if (!r.ok) {
      setBusy(null);
      setError(`Modello ${file} non trovato: eseguire "npm run gen-models".`);
      return;
    }
    await loadBuffer(await r.arrayBuffer(), file);
  };

  const loadTestCase = async (id: string) => {
    const tc = TEST_CASES.find((t) => t.id === id)!;
    if (model?.name !== tc.model) await loadTestModel(tc.model);
    const q = queryRef.current;
    const tool = toolRef.current;
    if (!q || !tool) return;
    try {
      tool.setPoints(tc.buildControlPoints(q), true);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    await loadBuffer(await f.arrayBuffer(), f.name);
  };

  const changeMode = (m: PathMode) => {
    toolRef.current?.setMode(m);
    setMode(m);
  };

  const runCut = async () => {
    const tool = toolRef.current;
    if (!tool || !tool.closed) return;
    setError(null);
    setBusy('Invio del percorso al worker');
    const t0 = performance.now();
    try {
      const res = await workerRef.current!.cut(modelIdRef.current!, tool.getDensePath(), checkSI, (s) => setBusy(s));
      setCutMs(performance.now() - t0);
      setParts(res.parts);
      setReport(res.report);
      const v = viewerRef.current!;
      v.showParts(res.parts, res.loop);
      v.setExplode(explode);
      v.setModelVisible(showOriginal);
      tool.setVisible(false);
      setPartVisible([true, true]);
      changeMode('navigate');
    } catch (e) {
      if (e instanceof WorkerFailure) setError(`${e.info.code ?? 'ERRORE'}: ${e.message}`);
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const tool = toolRef.current;
  const nPts = tool?.points.length ?? 0;

  return (
    <div className="app">
      <aside className="side">
        <h1>
          VibeCut <span>Fase 0 · prototipo motore geometrico</span>
        </h1>

        <section>
          <h2>1 · Modello</h2>
          <label className="file">
            Carica STL…
            <input type="file" accept=".stl" onChange={(e) => onFile(e.target.files?.[0])} />
          </label>
          <div className="row wrap">
            {TEST_MODELS.map((m) => (
              <button key={m} onClick={() => loadTestModel(m)} disabled={!!busy}>
                {m.replace('.stl', '')}
              </button>
            ))}
          </div>
          {model && (
            <div className="info">
              <b>{model.name}</b>
              <br />
              {model.triangles.toLocaleString('it')} triangoli · {model.vertices.toLocaleString('it')} vertici · {model.loadMs.toFixed(0)} ms
              <br />
              {model.topology.closed ? 'chiuso' : `APERTO (${model.topology.openEdges} bordi)`} · genere {model.topology.genus ?? 'n/d'} · {model.topology.components} componenti
              {model.topology.nonManifoldEdges > 0 && <> · {model.topology.nonManifoldEdges} spigoli non-manifold</>}
            </div>
          )}
          <div className="row">
            {(['solid', 'wireframe', 'solid+wire'] as DisplayMode[]).map((d) => (
              <button
                key={d}
                className={display === d ? 'on' : ''}
                onClick={() => {
                  setDisplay(d);
                  viewerRef.current?.setDisplayMode(d);
                }}
              >
                {d === 'solid' ? 'Solido' : d === 'wireframe' ? 'Wireframe' : 'Solido + wire'}
              </button>
            ))}
          </div>
        </section>

        <section className={!model ? 'disabled' : ''}>
          <h2>2 · Percorso sulla superficie</h2>
          <div className="row">
            {(['navigate', 'draw', 'edit'] as PathMode[]).map((m) => (
              <button key={m} className={mode === m ? 'on' : ''} onClick={() => changeMode(m)} disabled={!model || !!parts}>
                {m === 'navigate' ? 'Naviga' : m === 'draw' ? 'Disegna' : 'Modifica'}
              </button>
            ))}
          </div>
          <p className="hint">
            {mode === 'draw' && 'Click = punto · click+trascina = mano libera · click sul primo punto (verde) = chiudi.'}
            {mode === 'edit' && 'Trascina un punto per spostarlo · Alt+click lo elimina · click sulla superficie inserisce un punto.'}
            {mode === 'navigate' && 'Sinistro = ruota · destro = panoramica · rotella = zoom.'}
            {mode !== 'navigate' && ' Destro = ruota (Shift+destro = panoramica), rotella = zoom.'}
          </p>
          <div className="row wrap">
            <button onClick={() => tool?.undo()} disabled={!tool?.canUndo || !!parts}>Annulla</button>
            <button onClick={() => tool?.redo()} disabled={!tool?.canRedo || !!parts}>Ripeti</button>
            <button onClick={() => tool?.removeLast()} disabled={!nPts || !!parts}>Rimuovi ultimo</button>
            <button onClick={() => tool?.clear()} disabled={!nPts || !!parts}>Cancella</button>
            {tool?.closed ? (
              <button onClick={() => tool?.reopen()} disabled={!!parts}>Riapri</button>
            ) : (
              <button onClick={() => tool?.close()} disabled={nPts < 3 || !!parts}>Chiudi percorso</button>
            )}
            <button onClick={() => tool?.smooth()} disabled={nPts < 3 || !!parts}>Leviga</button>
            <button onClick={() => tool?.resample()} disabled={nPts < 2 || !!parts}>Ricampiona</button>
          </div>
          <div className="info">
            {nPts} punti di controllo · {tool?.getDensePath().length ?? 0} punti proiettati · {(tool?.length ?? 0).toFixed(1)} mm ·{' '}
            {tool?.closed ? <b className="ok">chiuso</b> : <b className="warn">aperto</b>}
          </div>
          <label className="small">
            Caso di test:{' '}
            <select onChange={(e) => e.target.value && loadTestCase(e.target.value)} value="" disabled={!!busy || !!parts}>
              <option value="">— seleziona —</option>
              {TEST_CASES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </label>
        </section>

        <section className={!model ? 'disabled' : ''}>
          <h2>3 · Taglio</h2>
          <label className="small">
            <input type="checkbox" checked={checkSI} onChange={(e) => setCheckSI(e.target.checked)} /> verifica auto-intersezioni (BVH)
          </label>
          <div className="row">
            <button className="primary" onClick={runCut} disabled={!tool?.closed || !!busy || !!parts}>
              Esegui taglio
            </button>
            <button onClick={resetCut} disabled={!parts}>
              Nuovo taglio
            </button>
          </div>
          {parts && (
            <>
              <label className="small">
                Esplosione
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={explode}
                  onChange={(e) => {
                    const t = +e.target.value;
                    setExplode(t);
                    viewerRef.current?.setExplode(t);
                  }}
                />
              </label>
              <div className="row wrap">
                {parts.map((p, i) => (
                  <label key={i} className="small">
                    <input
                      type="checkbox"
                      checked={partVisible[i]}
                      onChange={(e) => {
                        const nv = partVisible.slice();
                        nv[i] = e.target.checked;
                        setPartVisible(nv);
                        viewerRef.current?.setPartVisible(i, e.target.checked);
                      }}
                    />{' '}
                    <span className={`swatch s${i}`} /> {p.name}
                  </label>
                ))}
                <label className="small">
                  <input
                    type="checkbox"
                    checked={showOriginal}
                    onChange={(e) => {
                      setShowOriginal(e.target.checked);
                      viewerRef.current?.setModelVisible(e.target.checked);
                    }}
                  />{' '}
                  originale
                </label>
              </div>
            </>
          )}
        </section>

        {report && parts && <Report report={report} parts={parts} ms={cutMs} />}
      </aside>

      <main className="stage">
        <div ref={hostRef} className="canvas" />
        <div className="hud">
          {fps} fps{busy && <span className="busy"> · {busy}</span>}
        </div>
        {error && (
          <div className="error" onClick={() => setError(null)}>
            {error}
          </div>
        )}
        {!model && !busy && <div className="empty">Carica un file STL o un modello di test</div>}
      </main>
    </div>
  );
}

function Report({ report, parts, ms }: { report: CutReport; parts: PartPayload[]; ms: number }) {
  return (
    <section className="report">
      <h2>
        Rapporto tecnico · <span className={report.ok ? 'ok' : 'bad'}>{report.ok ? 'VALIDO' : 'PROBLEMI RILEVATI'}</span>
      </h2>
      <ul className="verdict">
        {report.verdict.map((v, i) => (
          <li key={i}>{v}</li>
        ))}
      </ul>
      {report.warnings.map((w, i) => (
        <p key={i} className="warn">
          ⚠ {w}
        </p>
      ))}
      <table>
        <thead>
          <tr>
            <th />
            {parts.map((p, i) => (
              <th key={i}>
                <span className={`swatch s${i}`} /> {p.name.split(' (')[0]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(
            [
              ['Triangoli', (p) => p.topology.triangles.toLocaleString('it')],
              ['di cui cap', (p) => p.capMask.reduce((s, x) => s + x, 0).toLocaleString('it')],
              ['Componenti', (p) => p.topology.components],
              ['Bordi aperti', (p) => p.topology.openEdges],
              ['Spigoli non-manifold', (p) => p.topology.nonManifoldEdges],
              ['Vertici non-manifold', (p) => p.topology.nonManifoldVertices],
              ['Orientamento incoerente', (p) => p.topology.inconsistentOrientationEdges],
              ['Normali verso l\'esterno', (p) => (p.topology.outwardNormals ? 'sì' : 'NO')],
              ['Genere', (p) => p.topology.genus ?? 'n/d'],
              ['Volume (mm³)', (p) => p.topology.signedVolume.toFixed(2)],
              ['Triangoli degeneri', (p) => p.topology.degenerateTriangles],
              ['Manifold-3D', (p) => (p.manifold ? (p.manifold.ok ? `OK · vol ${p.manifold.volume?.toFixed(2)}` : p.manifold.error) : '—')],
              ['Auto-intersezioni (tot / dal taglio)', (p) => (p.selfIntersections ? `${p.selfIntersections.intersectingPairs} / ${p.selfIntersections.pairsInvolvingMarked}` : 'non verificate')],
            ] as [string, (p: PartPayload) => string | number][]
          ).map(([label, fn]) => (
            <tr key={label}>
              <td>{label}</td>
              {parts.map((p, i) => (
                <td key={i}>{fn(p)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small">
        Contorno: {report.path.loopVertices} vertici, {report.path.loopLength.toFixed(2)} mm · fallback {report.path.fallbackSegments} · non planarità{' '}
        {report.cap.maxDeviationFromPlane.toFixed(2)} mm
        <br />
        Cap: {report.cap.triangles} triangoli, {report.cap.interiorVertices} vertici interni (normale {report.cap.normalMethod})
        <br />
        {report.volumeConservation && (
          <>
            Volume: originale {report.volumeConservation.original.toFixed(2)} · somma {report.volumeConservation.sum.toFixed(2)} · errore{' '}
            {report.volumeConservation.relativeError.toExponential(2)}
            <br />
          </>
        )}
        Tempi (ms): {Object.entries(report.timingsMs).map(([k, v]) => `${k} ${v}`).join(' · ')} · totale {ms.toFixed(0)}
      </p>
    </section>
  );
}
