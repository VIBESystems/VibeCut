import { useEffect, useRef, useState } from 'react';
import { BufferAttribute, BufferGeometry, Matrix4, Mesh, MeshBasicMaterial, Sphere, Vector3 } from 'three';
import type { ExtendedTriangle } from 'three-mesh-bvh';
import { MAX_FILAMENTS } from '../../engine/paint/faceColors';
import type { FillOptions } from '../../engine/paint/faceColors';
import { IconPaint } from '../components/icons';
import { NumberField } from '../components/NumberField';
import { sceneStore, useScene } from '../store/sceneStore';
import { registerTool, type ToolContext } from './registry';

type Mode = 'fill' | 'brush' | 'triangle';

/** Opzioni dello strumento conservate tra un'attivazione e l'altra. */
const prefs = { color: 2, mode: 'fill' as Mode, angle: 30, fillMode: 'edges' as FillOptions['mode'], whole: false, radius: 2 };

/**
 * Strumento "Colora" (1.2.0): colori per triangolo letti dagli slicer.
 *  - Riempimento: colora la zona collegata fino agli spigoli più acuti dell'angolo scelto
 *    (o fino a un altro colore); "Intero guscio" colora tutta la parte collegata.
 *  - Pennello: colora i triangoli entro il raggio mentre si trascina.
 *  - Triangolo: un triangolo alla volta.
 * Filamento 0 = gomma (torna al filamento base del componente).
 * Tasto sinistro = colora, destro = ruota la vista, Shift+destro = sposta.
 */
function PaintPanel({ ctx }: { ctx: ToolContext }) {
  const filaments = useScene((s) => s.doc.filaments);
  const selection = useScene((s) => s.selection);
  const components = useScene((s) => s.doc.components);
  const geometryInfo = useScene((s) => s.geometryInfo);
  const busy = useScene((s) => s.operations.length > 0);
  const [color, setColor] = useState(prefs.color);
  const [mode, setMode] = useState<Mode>(prefs.mode);
  const [angle, setAngle] = useState(prefs.angle);
  const [fillMode, setFillMode] = useState(prefs.fillMode);
  const [whole, setWhole] = useState(prefs.whole);
  const [radius, setRadius] = useState(prefs.radius);
  const [msg, setMsg] = useState<string | null>(null);
  const list = filaments ?? [];
  const opts = useRef({ color, mode, angle, fillMode, whole, radius });
  opts.current = { color, mode, angle, fillMode, whole, radius };
  Object.assign(prefs, opts.current);

  // filamenti predefiniti al primo uso
  useEffect(() => {
    ctx.models.ensureFilaments();
  }, [ctx]);
  useEffect(() => {
    if (list.length && color > list.length) setColor(1);
  }, [list.length, color]);

  // puntatore: il tasto sinistro colora
  useEffect(() => {
    const v = ctx.viewer;
    let stroke: { id: string; faces: Set<number>; overlay: Mesh | null } | null = null;
    const brushFaces = (id: string, e: PointerEvent, out: Set<number>) => {
      const h = v.pick(e.clientX, e.clientY, id);
      const objs = v.getComponentObjects(id);
      if (!h || !objs) return false;
      objs.group.updateMatrixWorld(true);
      const m = objs.group.matrixWorld;
      const scale = Math.max(new Vector3().setFromMatrixScale(m).x, new Vector3().setFromMatrixScale(m).y, new Vector3().setFromMatrixScale(m).z) || 1;
      const sphere = new Sphere(h.localPoint, opts.current.radius / scale);
      // solo i triangoli rivolti verso l'osservatore (niente pareti posteriori nelle parti sottili)
      const inv = new Matrix4().copy(m).invert();
      const eye = v.camera.position.clone().applyMatrix4(inv);
      const n = new Vector3(), c = new Vector3();
      objs.bvh.shapecast({
        intersectsBounds: (box) => sphere.intersectsBox(box),
        intersectsTriangle: (tri: ExtendedTriangle, idx: number) => {
          if (!tri.intersectsSphere(sphere)) return false;
          tri.getNormal(n);
          tri.getMidpoint(c);
          if (n.dot(eye.clone().sub(c)) > 0) out.add(idx);
          return false;
        },
      });
      return true;
    };
    const showStroke = () => {
      if (!stroke) return;
      const objs = v.getComponentObjects(stroke.id);
      if (!objs) return;
      const src = objs.mesh.geometry;
      const I = src.getIndex()!.array;
      const idx = new Uint32Array(stroke.faces.size * 3);
      let k = 0;
      for (const t of stroke.faces) {
        idx[k++] = I[3 * t];
        idx[k++] = I[3 * t + 1];
        idx[k++] = I[3 * t + 2];
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(src.getAttribute('position').array as Float32Array, 3));
      g.setIndex(new BufferAttribute(idx, 1));
      const col = opts.current.color ? list[opts.current.color - 1]?.color ?? '#888888' : '#ffffff';
      const mesh = new Mesh(g, new MeshBasicMaterial({ color: col, transparent: !opts.current.color, opacity: opts.current.color ? 1 : 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
      v.setComponentOverlay(stroke.id, 'paint-stroke', mesh);
    };
    v.setToolMouse(true);
    v.pointerHandler = {
      down: (e) => {
        if (e.button !== 0) return false;
        if (sceneStore.getState().operations.length) return true;
        const h = v.pick(e.clientX, e.clientY);
        if (!h) return true;
        const o = opts.current;
        if (!sceneStore.getState().selection.includes(h.id)) ctx.models.select([h.id]);
        if (o.mode === 'fill') {
          const fill: FillOptions = { maxAngle: o.whole ? 180 : o.angle, mode: o.fillMode };
          void ctx.models.paint(h.id, { kind: 'fill', seed: h.faceIndex, color: o.color, fill }, o.color ? `Riempimento filamento ${o.color}` : 'Riempimento gomma').then((r) => setMsg(r ? `${(r.data.changed as number).toLocaleString('it-IT')} triangoli colorati.` : ctx.models.lastError));
        } else if (o.mode === 'triangle') {
          void ctx.models.paint(h.id, { kind: 'faces', faces: [h.faceIndex], color: o.color }, o.color ? `Triangolo filamento ${o.color}` : 'Triangolo gomma');
        } else {
          stroke = { id: h.id, faces: new Set(), overlay: null };
          brushFaces(h.id, e, stroke.faces);
          showStroke();
        }
        return true;
      },
      move: (e) => {
        if (!stroke) return;
        const n = stroke.faces.size;
        brushFaces(stroke.id, e, stroke.faces);
        if (stroke.faces.size !== n) showStroke();
      },
      up: () => {
        if (!stroke) return;
        const s = stroke;
        stroke = null;
        const o = opts.current;
        if (!s.faces.size) {
          v.setComponentOverlay(s.id, 'paint-stroke', null);
          return;
        }
        void ctx.models.paint(s.id, { kind: 'faces', faces: [...s.faces], color: o.color }, o.color ? `Pennello filamento ${o.color}` : 'Pennello gomma').finally(() => v.setComponentOverlay(s.id, 'paint-stroke', null));
      },
    };
    return () => {
      if (stroke) v.setComponentOverlay(stroke.id, 'paint-stroke', null);
      v.pointerHandler = null;
      v.setToolMouse(false);
    };
  }, [ctx, list]);

  const c = selection.length === 1 ? components.find((x) => x.id === selection[0]) : undefined;
  const counts = c ? geometryInfo[c.geometryId]?.paint : undefined;
  const nT = c ? geometryInfo[c.geometryId]?.stats.triangles ?? 0 : 0;
  const used = ctx.models.usedFilaments();

  return (
    <div className="tool-options paint-tool">
      <h3>Filamenti</h3>
      <div className="filament-list" role="radiogroup" aria-label="Filamento con cui colorare">
        {list.map((f, i) => (
          <div key={i} className={`filament-row ${color === i + 1 ? 'on' : ''}`} onClick={() => setColor(i + 1)} role="radio" aria-checked={color === i + 1}>
            <span className="fil-num">{i + 1}</span>
            <label className="swatch-pick" title="Colore del filamento">
              <span className="swatch big" style={{ background: f.color }} />
              <input type="color" value={f.color} onChange={(e) => ctx.models.updateFilament(i + 1, { color: e.target.value })} />
            </label>
            <input className="fil-name" value={f.name ?? ''} placeholder={`Filamento ${i + 1}`} onChange={(e) => ctx.models.updateFilament(i + 1, { name: e.target.value })} aria-label={`Nome del filamento ${i + 1}`} />
          </div>
        ))}
        <div className={`filament-row eraser ${color === 0 ? 'on' : ''}`} onClick={() => setColor(0)} role="radio" aria-checked={color === 0}>
          <span className="fil-num">⌫</span>
          <span>Gomma (filamento base)</span>
        </div>
      </div>
      <div className="btn-row">
        <button disabled={list.length >= MAX_FILAMENTS} onClick={() => ctx.models.addFilament()}>
          + Filamento
        </button>
        <button disabled={!list.length || used.has(list.length)} title={used.has(list.length) ? 'Il filamento è in uso' : ''} onClick={() => ctx.models.removeLastFilament()}>
          − Ultimo
        </button>
      </div>

      <h3>Modalità</h3>
      <div className="segmented small">
        {(
          [
            ['fill', 'Riempimento'],
            ['brush', 'Pennello'],
            ['triangle', 'Triangolo'],
          ] as const
        ).map(([k, l]) => (
          <button key={k} className={mode === k ? 'on' : ''} onClick={() => setMode(k)}>
            {l}
          </button>
        ))}
      </div>
      {mode === 'fill' && (
        <>
          <label className="check small">
            <input type="checkbox" checked={whole} onChange={(e) => setWhole(e.target.checked)} /> Intero guscio (ignora gli spigoli)
          </label>
          {!whole && (
            <>
              <label className="field">
                Si ferma agli spigoli oltre {angle}°
                <input type="range" min={1} max={89} value={angle} onChange={(e) => setAngle(Number(e.target.value))} />
              </label>
              <div className="segmented small">
                <button className={fillMode === 'edges' ? 'on' : ''} onClick={() => setFillMode('edges')} title="Confronta ogni triangolo con quello adiacente: segue le superfici curve fino a uno spigolo">
                  Segui la superficie
                </button>
                <button className={fillMode === 'seed' ? 'on' : ''} onClick={() => setFillMode('seed')} title="Confronta con il triangolo cliccato: colora solo le facce con orientamento simile">
                  Solo facce simili
                </button>
              </div>
            </>
          )}
          <p className="hint">Si ferma anche dove inizia un altro colore.</p>
        </>
      )}
      {mode === 'brush' && (
        <label className="field inline">
          Raggio (mm)
          <NumberField value={radius} step={0.5} min={0.05} max={500} decimals={2} onCommit={setRadius} />
        </label>
      )}

      {c && (
        <>
          <h3>{c.name}</h3>
          <label className="field inline">
            Filamento base
            <select value={c.filament ?? 0} onChange={(e) => ctx.models.setComponentFilament([c.id], Number(e.target.value) || null)}>
              <option value={0}>nessuno (colore libero)</option>
              {list.map((f, i) => (
                <option key={i} value={i + 1}>
                  {i + 1} · {f.name || `Filamento ${i + 1}`}
                </option>
              ))}
            </select>
          </label>
          {counts ? (
            <ul className="paint-counts">
              {Object.entries(counts).map(([k, n]) => (
                <li key={k}>
                  <span className="swatch" style={{ background: list[Number(k) - 1]?.color ?? '#888' }} /> Filamento {k}: {n.toLocaleString('it-IT')} triangoli ({((n / Math.max(1, nT)) * 100).toFixed(1)}%)
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint">Nessun triangolo dipinto: tutto il componente usa il filamento base.</p>
          )}
          <div className="btn-row">
            <button disabled={busy || !counts} onClick={() => void ctx.models.paint(c.id, { kind: 'clear' }, 'Cancella colori')}>
              Cancella colori
            </button>
            <button disabled={busy || !color} onClick={() => void ctx.models.paint(c.id, { kind: 'replace', from: 0, to: color }, `Colora il resto con il filamento ${color}`)} title="I triangoli non dipinti prendono il filamento attivo">
              Colora il resto
            </button>
          </div>
        </>
      )}
      {msg && <p className="hint">{msg}</p>}
      <p className="hint">
        I colori vengono esportati in 3MF per Bambu Studio, OrcaSlicer e PrusaSlicer (e in OBJ come materiali). Sinistro = colora · destro = ruota · Shift+destro = sposta.
      </p>
    </div>
  );
}

registerTool({
  id: 'paint',
  label: 'Colora',
  hint: 'Colora facce e parti del modello con i filamenti dello slicer (stampa multicolore): riempimento fino agli spigoli, pennello o singolo triangolo.',
  icon: IconPaint,
  Panel: PaintPanel,
});
