import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  EdgesGeometry,
  Group,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Plane,
  PlaneGeometry,
  Vector3,
} from 'three';
import type { Vec3 } from '../../engine/types';
import type { PlaneCutData } from '../../model/cutOps';
import { anglesFromNormal, normalFromAngles } from '../../model/planeMath';
import { disposeObject } from '../../viewer/SceneViewer';
import { sectionSegments } from '../../viewer/sectionContour';
import { fmt } from '../components/ComponentsPanel';
import { IconPlaneCut } from '../components/icons';
import { NumberField } from '../components/NumberField';
import { sceneStore, useScene } from '../store/sceneStore';
import { registerTool, type ToolContext } from './registry';

interface PlaneDef {
  point: Vec3;
  normal: Vec3;
}

const Z: Vec3 = [0, 0, 1];
const norm = (v: Vec3): Vec3 => {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** Strumento "Taglio planare" (Fase 4). */
function PlaneCutPanel({ ctx }: { ctx: ToolContext }) {
  const selection = useScene((s) => s.selection);
  const components = useScene((s) => s.doc.components);
  const busy = useScene((s) => s.operations.length > 0);
  const viewRev = useScene((s) => s.viewRev);
  const c = selection.length === 1 ? components.find((x) => x.id === selection[0]) : undefined;
  const [planes, setPlanes] = useState<PlaneDef[]>([]);
  const [active, setActive] = useState(0);
  const [keep, setKeep] = useState<'both' | 'positive' | 'negative'>('both');
  const [splitDisc, setSplitDisc] = useState(true);
  const [preview, setPreview] = useState<'none' | 'positive' | 'negative'>('none');
  const [gizmoMode, setGizmoMode] = useState<'translate' | 'rotate'>('translate');
  const [series, setSeries] = useState({ count: 3, step: 10 });
  const [result, setResult] = useState<{ data: PlaneCutData; created: string[] } | null>(null);
  const [keepSet, setKeepSet] = useState<Set<string>>(new Set());
  const [sectionInfo, setSectionInfo] = useState('');
  const planeObjs = useRef<Group[]>([]);

  // bounding box mondo del componente da tagliare
  const box = useMemo(() => (c ? ctx.viewer.worldBounds(c.id)?.clone() ?? null : null), [ctx, c?.id, c?.geometryId, c?.transform, viewRev]); // eslint-disable-line react-hooks/exhaustive-deps
  const center: Vec3 = box ? [(box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2] : [0, 0, 0];
  const size = box ? Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z) : 50;

  // piano iniziale al centro del componente selezionato (anche quando la selezione cambia)
  const lastTarget = useRef<string | null>(null);
  useEffect(() => {
    if (!c || !box) return;
    if (lastTarget.current !== c.id || planes.length === 0) {
      lastTarget.current = c.id;
      setPlanes([{ point: center, normal: Z }]);
      setActive(0);
    }
  }, [c?.id, box]); // eslint-disable-line react-hooks/exhaustive-deps

  // oggetti dei piani nel viewer + gizmo sul piano attivo
  useEffect(() => {
    const v = ctx.viewer;
    for (const o of planeObjs.current) {
      v.overlay.remove(o);
      disposeObject(o);
    }
    planeObjs.current = planes.map((p, i) => {
      const g = new Group();
      const geo = new PlaneGeometry(size * 1.4, size * 1.4);
      const fill = new Mesh(geo, new MeshBasicMaterial({ color: i === active ? 0x4f8ff7 : 0x8a93a6, transparent: true, opacity: i === active ? 0.18 : 0.1, side: DoubleSide, depthWrite: false }));
      const edge = new LineSegments(new EdgesGeometry(geo), new LineBasicMaterial({ color: i === active ? 0x8fb8ff : 0x8a93a6 }));
      const arrowGeo = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 0, 0, size * 0.25]), 3));
      const arrow = new LineSegments(arrowGeo, new LineBasicMaterial({ color: 0xffd24d }));
      g.add(fill, edge, arrow);
      g.position.set(...p.point);
      g.quaternion.setFromUnitVectors(new Vector3(...Z), new Vector3(...p.normal));
      g.renderOrder = 5;
      v.overlay.add(g);
      return g;
    });
    const target = planeObjs.current[active];
    if (target) {
      v.transformControls.attach(target);
      v.transformControls.setMode(gizmoMode);
    } else v.transformControls.detach();
    const onChange = () => {
      const g = planeObjs.current[active];
      if (!g) return;
      const n = new Vector3(0, 0, 1).applyQuaternion(g.quaternion).normalize();
      livePlane.current = { point: [g.position.x, g.position.y, g.position.z], normal: [n.x, n.y, n.z] };
      updateSection();
    };
    const onUp = () => {
      if (!livePlane.current) return;
      const lp = livePlane.current;
      setPlanes((ps) => ps.map((p, i) => (i === active ? lp : p)));
    };
    v.transformControls.addEventListener('objectChange', onChange);
    v.transformControls.addEventListener('mouseUp', onUp);
    return () => {
      v.transformControls.removeEventListener('objectChange', onChange);
      v.transformControls.removeEventListener('mouseUp', onUp);
    };
  }, [ctx, planes, active, size, gizmoMode]); // eslint-disable-line react-hooks/exhaustive-deps

  const livePlane = useRef<PlaneDef | null>(null);

  // contorno della sezione (rosso) + anteprima del lato mantenuto (clipping)
  const updateSection = () => {
    if (!c) return;
    const objs = ctx.viewer.getComponentObjects(c.id);
    if (!objs) return;
    objs.group.updateMatrixWorld(true);
    const inv = new Matrix4().copy(objs.group.matrixWorld).invert();
    const group = new Group();
    let segs = 0;
    const ps = planes.map((p, i) => (i === active && livePlane.current ? livePlane.current : p));
    for (const p of ps) {
      const wp = new Plane().setFromNormalAndCoplanarPoint(new Vector3(...p.normal), new Vector3(...p.point));
      const lp = wp.clone().applyMatrix4(inv);
      const arr = sectionSegments(objs.bvh, lp);
      segs += arr.length / 6;
      if (!arr.length) continue;
      const geo = new BufferGeometry().setAttribute('position', new BufferAttribute(arr, 3));
      const l = new LineSegments(geo, new LineBasicMaterial({ color: 0xff3b3b, depthTest: false, transparent: true }));
      l.renderOrder = 30;
      group.add(l);
    }
    ctx.viewer.setComponentOverlay(c.id, 'section', group);
    setSectionInfo(segs ? `${segs.toLocaleString('it-IT')} segmenti di sezione` : 'Il piano non attraversa il modello');
    const clip =
      preview === 'none'
        ? null
        : ps.map((p) => {
            const n = new Vector3(...p.normal);
            const pt = new Vector3(...p.point);
            return preview === 'positive' ? new Plane(n.clone(), -n.dot(pt)) : new Plane(n.clone().negate(), n.dot(pt));
          });
    ctx.viewer.setComponentClipping(c.id, clip);
  };

  useEffect(() => {
    livePlane.current = null;
    updateSection();
  }, [planes, active, preview, c?.id, c?.geometryId, viewRev]); // eslint-disable-line react-hooks/exhaustive-deps

  // pulizia all'uscita dallo strumento
  useEffect(
    () => () => {
      const v = ctx.viewer;
      v.transformControls.detach();
      for (const o of planeObjs.current) {
        v.overlay.remove(o);
        disposeObject(o);
      }
      planeObjs.current = [];
      for (const comp of sceneStore.getState().doc.components) {
        v.setComponentOverlay(comp.id, 'section', null);
        v.setComponentClipping(comp.id, null);
      }
    },
    [ctx],
  );

  if (!c && !result) return <p className="hint">Seleziona un solo componente da tagliare.</p>;

  const cur = planes[active];
  const setCur = (p: Partial<PlaneDef>) => setPlanes((ps) => ps.map((x, i) => (i === active ? { ...x, ...p } : x)));
  const angles = cur ? anglesFromNormal(cur.normal) : { tilt: 0, azimuth: 0 };
  const offset = cur ? (cur.point[0] - center[0]) * cur.normal[0] + (cur.point[1] - center[1]) * cur.normal[1] + (cur.point[2] - center[2]) * cur.normal[2] : 0;
  const setOffset = (o: number) => cur && setCur({ point: [center[0] + cur.normal[0] * o, center[1] + cur.normal[1] * o, center[2] + cur.normal[2] * o] });

  const apply = async () => {
    if (!c) return;
    const r = await ctx.models.planeCut(c.id, planes, keep, splitDisc);
    if (r) {
      setResult({ data: r.data as unknown as PlaneCutData, created: r.created });
      setKeepSet(new Set(r.created));
      setPlanes([]);
      setPreview('none');
    }
  };

  return (
    <div className="tool-options">
      {c && cur && (
        <>
          <div className="plane-tabs">
            {planes.map((_, i) => (
              <button key={i} className={`btn ${i === active ? 'primary' : ''}`} onClick={() => setActive(i)}>
                Piano {i + 1}
              </button>
            ))}
            <button className="btn" title="Aggiungi un piano" onClick={() => (setPlanes((ps) => [...ps, { ...cur }]), setActive(planes.length))}>
              +
            </button>
            {planes.length > 1 && (
              <button className="btn" title="Rimuovi il piano attivo" onClick={() => (setPlanes((ps) => ps.filter((_, i) => i !== active)), setActive(0))}>
                −
              </button>
            )}
          </div>
          <div className="segmented small">
            <button className={gizmoMode === 'translate' ? 'on' : ''} onClick={() => setGizmoMode('translate')}>
              Sposta piano
            </button>
            <button className={gizmoMode === 'rotate' ? 'on' : ''} onClick={() => setGizmoMode('rotate')}>
              Ruota piano
            </button>
          </div>
          <div className="btn-row">
            {(
              [
                ['X', [1, 0, 0]],
                ['Y', [0, 1, 0]],
                ['Z', [0, 0, 1]],
              ] as [string, Vec3][]
            ).map(([l, n]) => (
              <button key={l} onClick={() => setCur({ normal: n, point: center })} title={`Piano perpendicolare all'asse ${l}, al centro del modello`}>
                ⟂ {l}
              </button>
            ))}
            <button onClick={() => setCur({ normal: [-cur.normal[0], -cur.normal[1], -cur.normal[2]] })} title="Inverte la normale (scambia lato positivo e negativo)">
              Inverti
            </button>
          </div>
          <label className="field">
            Posizione lungo la normale: {fmt(offset)} mm
            <input type="range" min={-size / 2} max={size / 2} step={size / 1000} value={offset} onChange={(e) => setOffset(Number(e.target.value))} />
          </label>
          <div className="xform-grid">
            <span />
            <b className="x">X</b>
            <b className="y">Y</b>
            <b className="z">Z</b>
            <span>Punto (mm)</span>
            {[0, 1, 2].map((a) => (
              <NumberField key={a} value={cur.point[a]} step={1} onCommit={(v) => setCur({ point: cur.point.map((x, i) => (i === a ? v : x)) as Vec3 })} />
            ))}
          </div>
          <div className="xform-grid two">
            <span>Inclinazione (°)</span>
            <NumberField value={angles.tilt} step={5} min={0} max={180} decimals={2} onCommit={(t) => setCur({ normal: norm(normalFromAngles(t, angles.azimuth)) })} />
            <span>Direzione (°)</span>
            <NumberField value={angles.azimuth} step={15} decimals={2} onCommit={(a) => setCur({ normal: norm(normalFromAngles(angles.tilt, a)) })} />
          </div>
          <h3>Serie di piani paralleli</h3>
          <div className="xform-grid two">
            <span>Numero</span>
            <NumberField value={series.count} step={1} min={2} max={50} decimals={0} onCommit={(v) => setSeries({ ...series, count: v })} />
            <span>Passo (mm)</span>
            <NumberField value={series.step} step={1} min={0.1} onCommit={(v) => setSeries({ ...series, step: v })} />
          </div>
          <div className="btn-row">
            <button
              onClick={() => {
                const n = cur.normal;
                const list: PlaneDef[] = [];
                for (let i = 0; i < series.count; i++) {
                  const o = (i - (series.count - 1) / 2) * series.step;
                  list.push({ normal: n, point: [cur.point[0] + n[0] * o, cur.point[1] + n[1] * o, cur.point[2] + n[2] * o] });
                }
                setPlanes(list);
                setActive(0);
              }}
              title="Sostituisce i piani con una serie parallela al piano attivo, centrata su di esso"
            >
              Crea serie
            </button>
          </div>
          <h3>Anteprima</h3>
          <div className="segmented small">
            {(
              [
                ['none', 'Intero'],
                ['positive', 'Lato +'],
                ['negative', 'Lato −'],
              ] as const
            ).map(([k, l]) => (
              <button key={k} className={preview === k ? 'on' : ''} onClick={() => setPreview(k)}>
                {l}
              </button>
            ))}
          </div>
          <p className="hint">{sectionInfo}. Il lato + è quello indicato dalla freccia gialla.</p>
          <h3>Taglio</h3>
          <label className="field inline">
            Mantieni
            <select value={keep} onChange={(e) => setKeep(e.target.value as typeof keep)}>
              <option value="both">entrambi i lati</option>
              <option value="positive">solo lato + (rispetto al piano 1)</option>
              <option value="negative">solo lato − (rispetto al piano 1)</option>
            </select>
          </label>
          <label className="check small">
            <input type="checkbox" checked={splitDisc} onChange={(e) => setSplitDisc(e.target.checked)} /> separa le parti non connesse
          </label>
          <div className="btn-row">
            <button className="btn primary" disabled={busy} onClick={apply}>
              Esegui taglio ({planes.length} {planes.length === 1 ? 'piano' : 'piani'})
            </button>
          </div>
        </>
      )}
      {result && (
        <div className="repair-result">
          <h3>Risultato verificato</h3>
          <div className={`verdict-box ${result.data.ok ? 'ok' : 'bad'}`}>
            {result.data.ok ? `${result.created.length} solidi chiusi e indipendenti.` : 'Il taglio ha prodotto parti non valide: vedere il dettaglio.'}
          </div>
          <ul className="steps">
            {result.data.verdict.map((v, i) => (
              <li key={i}>{v}</li>
            ))}
          </ul>
          <h3>Parti da conservare</h3>
          {result.created.map((id, i) => {
            const comp = sceneStore.getState().doc.components.find((x) => x.id === id);
            if (!comp) return null;
            return (
              <label key={id} className="check small">
                <input
                  type="checkbox"
                  checked={keepSet.has(id)}
                  onChange={(e) => {
                    const n = new Set(keepSet);
                    if (e.target.checked) n.add(id);
                    else n.delete(id);
                    setKeepSet(n);
                  }}
                />
                <span className="swatch" style={{ background: comp.color }} /> {comp.name} · {fmt(result.data.analyses[i]?.topology.signedVolume ?? 0)} mm³
              </label>
            );
          })}
          <div className="btn-row">
            <button
              disabled={busy || keepSet.size === result.created.length}
              onClick={() => {
                const drop = result.created.filter((id) => !keepSet.has(id));
                ctx.models.remove(drop);
                setResult({ ...result, created: result.created.filter((id) => keepSet.has(id)) });
              }}
            >
              Elimina le parti non selezionate
            </button>
            <button onClick={() => setResult(null)}>Nuovo taglio</button>
            {result.created.length >= 2 && (
              <button
                onClick={() => {
                  ctx.models.select(result.created.slice(0, 2));
                  sceneStore.setActiveTool('connectors');
                }}
                title="Apre lo strumento Incastri con perni già proposti, perpendicolari alla faccia di taglio"
              >
                Crea incastri →
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

registerTool({
  id: 'planeCut',
  label: 'Taglio planare',
  hint: 'Posiziona uno o più piani (gizmo o valori) e taglia il componente selezionato in solidi chiusi.',
  icon: IconPlaneCut,
  Panel: PlaneCutPanel,
});

