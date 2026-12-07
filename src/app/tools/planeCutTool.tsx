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
import { regionCoords, sectionInRegion } from '../../engine/planeCut';
import { anglesFromNormal, normalFromAngles, planeBasis } from '../../model/planeMath';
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
  /** direzione della larghezza della zona (nel piano); assente = predefinita */
  uAxis?: Vec3;
  /** taglio limitato (1.3.0): zona larghezza × altezza centrata sul punto del piano */
  region?: { width: number; height: number } | null;
}

const v3 = (v: Vector3): Vec3 => [v.x, v.y, v.z];

/**
 * Contorni della sezione (segmenti in coordinate mondo, 6 valori per segmento) divisi tra
 * tagliati e lasciati interi dalla zona. Stesso criterio del motore: centro del rettangolo
 * d'ingombro della regione in coordinate della zona; un contorno contenuto (come ingombro)
 * in un altro segue quello esterno (fori, contorni spezzati dall'arrotondamento).
 */
function classifySections(seg: Float32Array, p: PlaneDef, eps: number): { inside: Float32Array; outside: Float32Array; cut: number; kept: number } {
  const { u, v } = planeBasis(p.normal, p.uAxis);
  const w = p.region!;
  const reg = { center: p.point, u: v3(u.multiplyScalar(w.width / 2)), v: v3(v.multiplyScalar(w.height / 2)) };
  const nSeg = seg.length / 6;
  // unione dei segmenti per estremi coincidenti (quantizzati)
  const keyIdx = new Map<string, number>();
  const parent: number[] = [];
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  const node = (o: number) => {
    const k = `${Math.round(seg[o] / eps)},${Math.round(seg[o + 1] / eps)},${Math.round(seg[o + 2] / eps)}`;
    let i = keyIdx.get(k);
    if (i === undefined) keyIdx.set(k, (i = parent.push(parent.length) - 1));
    return i;
  };
  const segNode = new Int32Array(nSeg);
  for (let s = 0; s < nSeg; s++) {
    const a = find(node(6 * s)), b = find(node(6 * s + 3));
    if (a !== b) parent[b] = a;
    segNode[s] = a;
  }
  const loops = new Map<number, { box: [number, number, number, number]; segs: number[] }>();
  for (let s = 0; s < nSeg; s++) {
    const r = find(segNode[s]);
    let l = loops.get(r);
    if (!l) loops.set(r, (l = { box: [Infinity, -Infinity, Infinity, -Infinity], segs: [] }));
    l.segs.push(s);
    for (const o of [6 * s, 6 * s + 3]) {
      const [a, b] = regionCoords(reg, [seg[o], seg[o + 1], seg[o + 2]]);
      l.box[0] = Math.min(l.box[0], a), l.box[1] = Math.max(l.box[1], a), l.box[2] = Math.min(l.box[2], b), l.box[3] = Math.max(l.box[3], b);
    }
  }
  const list = [...loops.values()];
  const contains = (A: number[], B: number[]) => A !== B && A[0] <= B[0] && A[1] >= B[1] && A[2] <= B[2] && A[3] >= B[3];
  const inside: number[] = [], outside: number[] = [];
  let cut = 0, kept = 0;
  for (const l of list) {
    // contorno più esterno che contiene questo
    let top = l;
    for (const o of list) if (contains(o.box, top.box)) top = o;
    const isIn = sectionInRegion(top.box[0], top.box[1], top.box[2], top.box[3]);
    if (top === l) isIn ? cut++ : kept++;
    const out = isIn ? inside : outside;
    for (const s of l.segs) for (let k = 0; k < 6; k++) out.push(seg[6 * s + k]);
  }
  return { inside: new Float32Array(inside), outside: new Float32Array(outside), cut, kept };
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
      const geo = p.region ? new PlaneGeometry(p.region.width, p.region.height) : new PlaneGeometry(size * 1.4, size * 1.4);
      const fill = new Mesh(geo, new MeshBasicMaterial({ color: i === active ? 0x4f8ff7 : 0x8a93a6, transparent: true, opacity: i === active ? 0.18 : 0.1, side: DoubleSide, depthWrite: false }));
      const edge = new LineSegments(new EdgesGeometry(geo), new LineBasicMaterial({ color: i === active ? 0x8fb8ff : 0x8a93a6 }));
      const arrowGeo = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 0, 0, size * 0.25]), 3));
      const arrow = new LineSegments(arrowGeo, new LineBasicMaterial({ color: 0xffd24d }));
      g.add(fill, edge, arrow);
      g.position.set(...p.point);
      const b = planeBasis(p.normal, p.uAxis);
      g.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(b.u, b.v, b.n));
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
      const u = new Vector3(1, 0, 0).applyQuaternion(g.quaternion).normalize();
      livePlane.current = { ...planes[active], point: [g.position.x, g.position.y, g.position.z], normal: [n.x, n.y, n.z], uAxis: [u.x, u.y, u.z] };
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
    let cut = 0, kept = 0;
    const ps = planes.map((p, i) => (i === active && livePlane.current ? livePlane.current : p));
    const addLines = (arr: Float32Array, color: number) => {
      if (!arr.length) return;
      const geo = new BufferGeometry().setAttribute('position', new BufferAttribute(arr, 3));
      const l = new LineSegments(geo, new LineBasicMaterial({ color, depthTest: false, transparent: true }));
      l.renderOrder = 30;
      group.add(l);
    };
    for (const p of ps) {
      const wp = new Plane().setFromNormalAndCoplanarPoint(new Vector3(...p.normal), new Vector3(...p.point));
      const lp = wp.clone().applyMatrix4(inv);
      const arr = sectionSegments(objs.bvh, lp);
      segs += arr.length / 6;
      if (!arr.length) continue;
      if (!p.region) {
        addLines(arr, 0xff3b3b);
        continue;
      }
      // taglio limitato: contorni tagliati in rosso, lasciati interi in grigio (calcolo in coordinate mondo)
      const world = arr.slice();
      const m = objs.group.matrixWorld.elements;
      for (let o = 0; o < world.length; o += 3) {
        const x = world[o], y = world[o + 1], z = world[o + 2];
        world[o] = m[0] * x + m[4] * y + m[8] * z + m[12];
        world[o + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
        world[o + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
      }
      const cls = classifySections(world, p, Math.max(size * 1e-5, 1e-6));
      cut += cls.cut;
      kept += cls.kept;
      const toLocal = (a: Float32Array) => {
        const g = new BufferGeometry().setAttribute('position', new BufferAttribute(a, 3));
        g.applyMatrix4(inv);
        return g.getAttribute('position').array as Float32Array;
      };
      addLines(toLocal(cls.inside), 0xff3b3b);
      addLines(toLocal(cls.outside), 0x8a93a6);
    }
    ctx.viewer.setComponentOverlay(c.id, 'section', group);
    const limitedInfo = ps.some((p) => p.region) ? ` · zona: ${cut} ${cut === 1 ? 'contorno tagliato' : 'contorni tagliati'} (rosso), ${kept} ${kept === 1 ? 'lasciato intero' : 'lasciati interi'} (grigio)` : '';
    setSectionInfo(segs ? `${segs.toLocaleString('it-IT')} segmenti di sezione${limitedInfo}` : 'Il piano non attraversa il modello');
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
              <button key={l} onClick={() => setCur({ normal: n, point: center, uAxis: undefined })} title={`Piano perpendicolare all'asse ${l}, al centro del modello`}>
                ⟂ {l}
              </button>
            ))}
            <button onClick={() => setCur({ normal: [-cur.normal[0], -cur.normal[1], -cur.normal[2]], uAxis: undefined })} title="Inverte la normale (scambia lato positivo e negativo)">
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
            <NumberField value={angles.tilt} step={5} min={0} max={180} decimals={2} onCommit={(t) => setCur({ normal: norm(normalFromAngles(t, angles.azimuth)), uAxis: undefined })} />
            <span>Direzione (°)</span>
            <NumberField value={angles.azimuth} step={15} decimals={2} onCommit={(a) => setCur({ normal: norm(normalFromAngles(angles.tilt, a)), uAxis: undefined })} />
          </div>
          <h3>Larghezza del taglio</h3>
          <label className="check small" title="Taglia solo i contorni della sezione dentro la zona; quelli fuori (es. una spada alla stessa altezza del collo) restano interi">
            <input
              type="checkbox"
              checked={!!cur.region}
              onChange={(e) => setCur({ region: e.target.checked ? { width: Math.round(size * 0.3) || 10, height: Math.round(size * 0.3) || 10 } : null })}
            />{' '}
            limita il taglio a una zona del piano
          </label>
          {cur.region && (
            <>
              <label className="field">
                Larghezza: {fmt(cur.region.width)} mm
                <input type="range" min={size / 100} max={size * 1.4} step={size / 500} value={cur.region.width} onChange={(e) => setCur({ region: { ...cur.region!, width: Number(e.target.value) } })} />
              </label>
              <label className="field">
                Altezza: {fmt(cur.region.height)} mm
                <input type="range" min={size / 100} max={size * 1.4} step={size / 500} value={cur.region.height} onChange={(e) => setCur({ region: { ...cur.region!, height: Number(e.target.value) } })} />
              </label>
              <div className="xform-grid two">
                <span>Larghezza (mm)</span>
                <NumberField value={cur.region.width} step={1} min={0.1} onCommit={(w) => setCur({ region: { ...cur.region!, width: w } })} />
                <span>Altezza (mm)</span>
                <NumberField value={cur.region.height} step={1} min={0.1} onCommit={(h) => setCur({ region: { ...cur.region!, height: h } })} />
              </div>
              <p className="hint">
                Sposta il piano con il gizmo per portare la zona sul contorno da tagliare; in "Ruota piano" la rotazione attorno alla freccia gialla gira la zona. Vengono tagliati i contorni rossi
                (il centro del loro ingombro è dentro la zona); quelli grigi restano interi.
              </p>
            </>
          )}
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
                  list.push({ ...cur, point: [cur.point[0] + n[0] * o, cur.point[1] + n[1] * o, cur.point[2] + n[2] * o] });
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
          <label className="check small" title={planes.some((p) => p.region) ? 'Con il taglio limitato le parti non connesse sono sempre separate' : undefined}>
            <input type="checkbox" checked={splitDisc || planes.some((p) => p.region)} disabled={planes.some((p) => p.region)} onChange={(e) => setSplitDisc(e.target.checked)} /> separa le parti non connesse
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

