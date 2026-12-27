import { useEffect, useReducer, useRef, useState } from 'react';
import { DoubleSide, EdgesGeometry, Group, Line, Vector2, LineBasicMaterial, LineSegments, Mesh, Shape, ExtrudeGeometry, MeshBasicMaterial, MeshStandardMaterial, BufferGeometry, BufferAttribute, Box3, Vector3 } from 'three';
import type { GeometryPayload } from '../../worker/protocol';
import { buildEdgeGroove, buildMoldMesh, buildMoldPreview, effectiveBevels, type MoldCutParams } from '../../engine/moldCut';
import { connectorFrame, DKEY_CUT, LKEY_ARM, lkeyRing, type ConnectorParams, type ConnectorPlacement } from '../../engine/connectors';
import { pinParams, pinPlacements, type PinChoice } from './moldPins';
import type { SurfacePoint, Vec3 } from '../../engine/types';
import type { MoldCutData } from '../../model/moldCutOps';
import type { SurfaceCutData } from '../../model/surfaceCutOps';
import { fmt } from '../components/ComponentsPanel';
import { IconSurfaceCut } from '../components/icons';
import { NumberField } from '../components/NumberField';
import { newId, sceneStore, useScene } from '../store/sceneStore';
import { registerTool, type ToolContext } from './registry';
import type { ContourLevel, PathShape } from '../../path/pathShapes';
import { SurfacePathEditor, type EditMode } from './surfacePathEditor';

/** Percorso salvato nel documento (doc.extras.surfacePaths). */
export interface SavedPath {
  id: string;
  name: string;
  componentId: string;
  points: SurfacePoint[];
  closed: boolean;
  /** percorso nato da un Anello (assente nei progetti precedenti) */
  ring?: boolean;
}

let editor: SurfacePathEditor | null = null;

/** Zona pronta da tagliare insieme alle altre (contorno chiuso + parametri dello stampo). */
interface Zone {
  id: string;
  componentId: string;
  /** il contorno vale solo per questa versione della geometria */
  geometryId: string;
  params: MoldCutParams;
  /** stato dell'editor e direzione fissata, per poterla modificare di nuovo */
  points: SurfacePoint[];
  shape: PathShape | null;
  projDir: Vec3 | null;
  customDir: Vec3 | null;
}
/** le zone restano anche cambiando strumento */
let keptZones: Zone[] = [];
/** anche le impostazioni dello stampo restano cambiando strumento (es. un salto in Incastri) */
const kept = {
  method: 'mold' as 'mold' | 'incise',
  mold: { depth: 2, taper: 0, bevel: 0, gap: 0.15, edgeBevel: 0 },
  autoSmooth: false,
  smoothLevel: 'medium' as ContourLevel,
  customDir: null as { componentId: string; dir: Vec3 } | null,
  /** anteprima arancione dello stampo sempre visibile (di serie solo durante la regolazione B / N) */
  showMold: false,
  pin: { kind: 'none', diameter: 3, height: 3, tolerance: 0.15 } as PinChoice,
};

/** Strumento "Taglio lungo la superficie" (Fase 5). */
function SurfaceCutPanel({ ctx }: { ctx: ToolContext }) {
  const selection = useScene((s) => s.selection);
  const components = useScene((s) => s.doc.components);
  const saved = useScene((s) => (s.doc.extras.surfacePaths as SavedPath[] | undefined) ?? EMPTY);
  const busy = useScene((s) => s.operations.length > 0);
  const viewRev = useScene((s) => s.viewRev);
  const [rev, force] = useReducer((x: number) => x + 1, 0);
  const [xray, setXray] = useState(false);
  const [checkSI, setCheckSI] = useState(true);
  const [flatBottom, setFlatBottom] = useState(true);
  const [smoothLevel, setSmoothLevel] = useState<ContourLevel>(kept.smoothLevel);
  const [autoSmooth, setAutoSmooth] = useState(kept.autoSmooth);
  const [result, setResult] = useState<{ data: SurfaceCutData; created: string[] } | null>(null);
  const [moldResult, setMoldResult] = useState<{ data: MoldCutData; created: string[] } | null>(null);
  /** metodo scelto dall'utente; quello usato davvero è `method` (un anello si taglia solo a incisione) */
  const [chosenMethod, setMethod] = useState<'mold' | 'incise'>(kept.method);
  const [mold, setMold] = useState(kept.mold);
  /** direzione di taglio fissata dalla vista (spazio locale); null = automatica */
  const [customDir, setCustomDir] = useState<Vec3 | null>(() => (kept.customDir && kept.customDir.componentId === selection[0] ? kept.customDir.dir : null));
  const [previewErr, setPreviewErr] = useState<string | null>(null);
  const [rimInfo, setRimInfo] = useState<string | null>(null);
  /** direzione usata dall'anteprima: il taglio usa esattamente quella */
  const moldDirRef = useRef<Vec3 | null>(null);
  const [hasMoldDir, setHasMoldDir] = useState(false);
  /** bozza: taglio calcolato ma non applicato (Approva / Torna a modificare) */
  const [draft, setDraft] = useState<{ componentId: string; sig: string; data: MoldCutData; geoms: GeometryPayload[]; list: MoldCutParams[] } | null>(null);
  const [showMold, setShowMold] = useState(kept.showMold);
  const [pinNotes, setPinNotes] = useState<string[]>([]);
  const [pin, setPin] = useState<PinChoice>(kept.pin);
  const [building, setBuilding] = useState(false);
  /** zone già pronte da tagliare insieme a quella corrente (stesso componente) */
  const [queued, setQueued] = useState<Zone[]>(keptZones);
  useEffect(() => {
    keptZones = queued;
  }, [queued]);
  const [error, setError] = useState<string | null>(null);
  const c = selection.length === 1 ? components.find((x) => x.id === selection[0]) : undefined;
  useEffect(() => {
    Object.assign(kept, { method: chosenMethod, mold, autoSmooth, smoothLevel, showMold, pin });
    if (c) kept.customDir = customDir ? { componentId: c.id, dir: customDir } : null;
  }, [chosenMethod, mold, autoSmooth, smoothLevel, showMold, pin, customDir, c?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!editor || editor.viewer !== ctx.viewer) editor = new SurfacePathEditor(ctx.viewer);
  const ed = editor;
  // lo stampo estrude il contorno lungo la direzione di taglio: con un anello attorno a un braccio
  // attraversava il busto fino all'altro braccio, senza staccare l'arto
  const method = ed.fromRing ? 'incise' : chosenMethod;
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

  const minStep = () => (ed.query ? ed.query.meanEdgeLength * 0.25 : 0);

  // smussi col mouse: tieni premuto B (bordo visibile) o N (fondo) e muovi il mouse;
  // destra/su = più largo, sinistra/giù = più stretto, Shift = regolazione fine
  const moldRef = useRef(mold);
  moldRef.current = mold;
  const canAdjust = method === 'mold' && !!c && ed.closed && ed.points.length >= 3;
  const [adjusting, setAdjusting] = useState<'edgeBevel' | 'bevel' | null>(null);
  const [rebuild, setRebuild] = useState(0);
  useEffect(() => {
    if (!canAdjust) return;
    const host = ctx.viewer.renderer.domElement.parentElement;
    const tip = document.createElement('div');
    tip.className = 'adjust-tip';
    let mouse = { x: 0, y: 0 };
    let active: { key: 'edgeBevel' | 'bevel'; x: number; y: number; start: number; hadDraft: boolean } | null = null;
    const label = (k: 'edgeBevel' | 'bevel', v: number) => {
      let eff = v;
      try {
        eff = effectiveBevels({ outline: ed.getDense().map((p) => p.position), direction: moldDirRef.current ?? [0, 0, 1], ...moldRef.current, [k]: v }, minStep())[k];
      } catch {
        /* contorno non valido: si mostra il valore richiesto */
      }
      const name = k === 'edgeBevel' ? 'Smusso del bordo' : 'Smusso del fondo';
      return `${name}: ${fmt(v, 2)} mm${eff < v - 1e-3 ? ` (massimo qui ${fmt(eff, 2)})` : ''}`;
    };
    const place = () => {
      const r = host?.getBoundingClientRect();
      if (r) tip.style.transform = `translate(${mouse.x - r.left + 16}px, ${mouse.y - r.top + 16}px)`;
    };
    const end = () => {
      if (!active) return;
      const redo = active.hadDraft;
      active = null;
      tip.remove();
      setAdjusting(null);
      if (redo) setRebuild((x) => x + 1); // la bozza va ricalcolata con il nuovo smusso
    };
    const onDown = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase() === 'b' ? 'edgeBevel' : e.key.toLowerCase() === 'n' ? 'bevel' : null;
      const t = e.target as HTMLElement | null;
      if (!k || e.repeat || active || e.ctrlKey || e.metaKey || e.altKey || (t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName))) return;
      e.preventDefault();
      active = { key: k, x: mouse.x, y: mouse.y, start: moldRef.current[k], hadDraft: !!draftRef.current };
      tip.textContent = label(k, active.start);
      host?.appendChild(tip);
      place();
      setAdjusting(k);
    };
    const onMove = (e: PointerEvent) => {
      mouse = { x: e.clientX, y: e.clientY };
      if (!active) return;
      const px = e.clientX - active.x - (e.clientY - active.y);
      const v = Math.max(0, Math.round((active.start + px * (e.shiftKey ? 0.002 : 0.01)) * 100) / 100);
      if (v !== moldRef.current[active.key]) setMold((m) => ({ ...m, [active!.key]: v }));
      tip.textContent = label(active.key, v);
      place();
    };
    const onUp = (e: KeyboardEvent) => {
      if (active && e.key.toLowerCase() === (active.key === 'edgeBevel' ? 'b' : 'n')) end();
    };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('blur', end);
    return () => {
      end();
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('blur', end);
    };
  }, [ctx, ed, canAdjust]); // eslint-disable-line react-hooks/exhaustive-deps

  // anteprima dello stampo: solido arancione trasparente nello spazio locale del componente
  useEffect(() => {
    const id = c?.id;
    if (!id) return;
    const clear = () => ctx.viewer.setComponentOverlay(id, 'moldPreview', null);
    const dense = ed.getDense();
    // con la bozza visibile l'anteprima arancione si nasconde ma la direzione resta quella della bozza
    if (draft) return clear(), clear;
    // lo stampo arancione si mostra solo se richiesto o mentre si regolano gli smussi (B / N);
    // la direzione viene comunque calcolata (serve alla bozza e al taglio)
    const visible = showMold || !!adjusting;
    // mentre si segnano i punti l'anteprima non si mostra: coprirebbe il contorno che si sta disegnando
    if (method !== 'mold' || dense.length < 2 || (!ed.closed && ed.mode === 'draw')) {
      moldDirRef.current = null;
      setHasMoldDir(false);
      setPreviewErr(null);
      clear();
      return clear;
    }
    const objs = ctx.viewer.getComponentObjects(id);
    if (!objs) return clear;
    const pts = dense.map((p) => p.position);
    const cen = pts.reduce((a, p) => [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length, a[2] + p[2] / pts.length] as Vec3, [0, 0, 0] as Vec3);
    let dir: Vec3 | null = customDir;
    if (!dir && ed.closed) {
      const n = ed.contourNormal();
      dir = n && [-n[0], -n[1], -n[2]];
    }
    if (!dir) {
      // linea aperta senza direzione fissata: quella della vista mentre la si disegna
      const v = ed.viewDir(cen);
      dir = [-v[0], -v[1], -v[2]];
    }
    moldDirRef.current = dir;
    setHasMoldDir(true);
    try {
      const params: MoldCutParams = { outline: pts, open: !ed.closed, direction: dir, ...mold };
      const grp = ed.closed ? moldPreviewObject(params, minStep(), false) : openLinePreview(objs.mesh.geometry, params, minStep());
      if (visible) ctx.viewer.setComponentOverlay(id, 'moldPreview', grp);
      else clear();
      setPreviewErr(null);
    } catch (e) {
      setPreviewErr((e as Error).message);
      clear();
    }
    return clear;
  }, [ctx, ed, c?.id, c?.geometryId, method, mold, customDir, rev, viewRev, !!draft, showMold, adjusting]); // eslint-disable-line react-hooks/exhaustive-deps

  // anteprima dei contorni messi da parte (stesso stampo, più chiaro)
  const myQueue = queued.filter((q) => q.componentId === c?.id && q.geometryId === c?.geometryId);
  useEffect(() => {
    const id = c?.id;
    if (!id) return;
    const clear = () => ctx.viewer.setComponentOverlay(id, 'moldQueue', null);
    const objs = ctx.viewer.getComponentObjects(id);
    if (method !== 'mold' || !myQueue.length || !objs || draft) return clear(), clear;
    const grp = new Group();
    for (const q of myQueue) {
      try {
        // senza anteprima dello stampo resta solo il contorno della zona
        grp.add(showMold ? moldPreviewObject(q.params, minStep(), true) : outlineLine(q.params.outline));
      } catch {
        /* contorno già verificato quando è stato aggiunto */
      }
    }
    ctx.viewer.setComponentOverlay(id, 'moldQueue', grp);
    return clear;
  }, [ctx, c?.id, c?.geometryId, method, queued, !!draft, showMold]); // eslint-disable-line react-hooks/exhaustive-deps

  // la bozza vale solo per i parametri con cui è stata costruita
  useEffect(() => {
    if (draft && (draft.componentId !== c?.id || method !== 'mold' || draftSig() !== draft.sig)) discardDraft();
  }); // eslint-disable-line react-hooks/exhaustive-deps
  // perno scelto nella bozza: si ridisegna sopra i pezzi senza ricalcolare il taglio
  useEffect(() => {
    if (draft) showDraft(draft.componentId, draft.geoms, draft.data, draft.list);
  }, [pin]); // eslint-disable-line react-hooks/exhaustive-deps
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(() => () => hideDraft(draftRef.current?.componentId), []); // eslint-disable-line react-hooks/exhaustive-deps
  // finita la regolazione col mouse, la bozza che c'era viene ricostruita con i nuovi smussi
  useEffect(() => {
    if (rebuild) void buildDraft();
  }, [rebuild]); // eslint-disable-line react-hooks/exhaustive-deps

  // uscita dallo strumento
  useEffect(
    () => () => {
      ed.detach();
      ctx.viewer.setXray(false);
    },
    [ctx, ed],
  );

  const savePath = () => {
    if (!c || ed.points.length < 2) return;
    const name = `Percorso ${saved.filter((p) => p.componentId === c.id).length + 1}`;
    const entry: SavedPath = { id: newId('p'), name, componentId: c.id, points: ed.points, closed: ed.closed, ...(ed.fromRing ? { ring: true } : {}) };
    sceneStore.commit(`Salva percorso: ${name}`, (doc) => ({ ...doc, extras: { ...doc.extras, surfacePaths: [...saved, entry] } }));
  };
  const deletePath = (id: string) =>
    sceneStore.commit('Elimina percorso', (doc) => ({ ...doc, extras: { ...doc.extras, surfacePaths: saved.filter((p) => p.id !== id) } }));

  /** parametri del contorno corrente (null se non è pronto per il taglio) */
  const currentParams = (): MoldCutParams | null => {
    const dir = moldDirRef.current;
    if (!dir || previewErr || ed.points.length < 2) return null;
    return { outline: ed.getDense().map((p) => p.position), open: !ed.closed, direction: dir, ...mold };
  };
  /** la zona corrente, se è un contorno chiuso pronto per il taglio */
  const currentZone = (): Zone | null => {
    const p = currentParams();
    if (!c || !p || p.open) return null;
    return { id: newId('z'), componentId: c.id, geometryId: c.geometryId, params: p, points: ed.points, shape: ed.shape, projDir: ed.projDir, customDir };
  };
  /** riporta una zona nell'editor; quella in corso, se pronta, prende il suo posto nell'elenco */
  const editZone = (z: Zone) => {
    const cur = currentZone();
    setQueued((q) => q.flatMap((x) => (x.id !== z.id ? [x] : cur ? [cur] : [])));
    ed.load(z);
    const { depth, taper, bevel, gap, edgeBevel = 0 } = z.params;
    setMold({ depth, taper, bevel, gap, edgeBevel });
    setCustomDir(z.customDir);
    setRimInfo(null);
    if (ed.mode !== 'edit') ed.setMode(z.shape ? 'navigate' : 'edit');
  };
  const queueCurrent = () => {
    const z = currentZone();
    if (!z) return;
    setQueued((q) => [...q, z]);
    ed.clear();
    if (ed.mode === 'navigate' || ed.mode === 'edit') ed.setMode('draw');
    setCustomDir(null);
    setRimInfo(null);
  };
  /** contorni da tagliare (in coda + corrente) oppure un messaggio d'errore */
  const moldList = (): MoldCutParams[] | string => {
    const cur = currentParams();
    if (myQueue.length && cur?.open) return 'Con più zone servono solo contorni chiusi: chiudi il percorso in corso o cancellalo.';
    return [...myQueue.map((q) => q.params), ...(cur && (!cur.open || !myQueue.length) ? [cur] : [])];
  };
  /** firma dei parametri: se cambia, la bozza non è più valida */
  const draftSig = () => {
    const l = moldList();
    return typeof l === 'string' ? l : JSON.stringify(l.map((p) => [p.outline.length, p.outline[0], p.outline[p.outline.length - 1], p.direction, p.depth, p.taper, p.bevel, p.gap, p.edgeBevel ?? 0, p.open]));
  };
  const showDraft = (id: string, geoms: GeometryPayload[], d: MoldCutData, list: MoldCutParams[]) => {
    const objs = ctx.viewer.getComponentObjects(id);
    if (!objs) return;
    for (const ch of objs.group.children) if (!ch.name.startsWith('overlay:')) ch.visible = false;
    const grp = new Group();
    const COLORS = [0xf2994a, 0x56ccf2, 0x6fcf97, 0xbb6bd9, 0xf2c94c, 0xeb5757];
    const boxes = geoms.map((g) => {
      const b = new Box3();
      const P = g.mesh!.positions;
      for (let i = 0; i < P.length; i += 3) b.expandByPoint(new Vector3(P[i], P[i + 1], P[i + 2]));
      return b;
    });
    const mainIdx = d.open ? -1 : geoms.length - 1;
    // spostamento di ogni parte: i pezzi escono dalla sede lungo la direzione di taglio (verso chi guarda),
    // con la linea aperta i due lati si allontanano tra loro
    const offsets = geoms.map(() => new Vector3());
    if (!d.open) {
      geoms.forEach((_, i) => {
        if (i === mainIdx) return;
        const dir = list[i]?.direction ?? list[0].direction;
        const size = boxes[i].getSize(new Vector3()).length();
        offsets[i] = new Vector3(...dir).normalize().multiplyScalar(-Math.max(3, size * 0.8));
      });
    } else {
      const cen = (from: number, to: number) => {
        const v = new Vector3();
        for (let i = from; i < to; i++) v.add(boxes[i].getCenter(new Vector3()).multiplyScalar(1 / (to - from)));
        return v;
      };
      const sep = cen(d.leftCount, geoms.length).sub(cen(0, d.leftCount));
      const dist = Math.max(3, boxes.reduce((m, b) => Math.max(m, b.getSize(new Vector3()).length()), 0) * 0.08);
      sep.normalize().multiplyScalar(dist / 2);
      geoms.forEach((_, i) => offsets[i].copy(sep).multiplyScalar(i < d.leftCount ? -1 : 1));
    }
    geoms.forEach((g, i) => {
      const bg = new BufferGeometry();
      bg.setAttribute('position', new BufferAttribute(g.mesh!.positions, 3));
      bg.setAttribute('normal', new BufferAttribute(g.mesh!.normals, 3));
      bg.setIndex(new BufferAttribute(g.mesh!.indices, 1));
      const m = new Mesh(bg, new MeshStandardMaterial({ color: i === mainIdx ? 0xb9bcc4 : COLORS[i % COLORS.length], roughness: 0.7 }));
      m.raycast = () => {};
      m.position.copy(offsets[i]);
      grp.add(m);
      // perno scelto: si vede sul pezzo (giallo), già nella posizione in cui verrà creato
      const cf = !d.open && i !== mainIdx ? d.cutFaces?.[i] : undefined;
      if (cf && pin.kind !== 'none') {
        const lay = pinPlacements(cf, pin);
        const pins = pinGhost(lay.points, lay.axis, pinParams(pin));
        pins.position.copy(offsets[i]);
        grp.add(pins);
      }
    });
    ctx.viewer.setComponentOverlay(id, 'moldDraft', grp);
  };
  const hideDraft = (id: string | undefined) => {
    if (!id) return;
    ctx.viewer.setComponentOverlay(id, 'moldDraft', null);
    const objs = ctx.viewer.getComponentObjects(id);
    if (objs) for (const ch of objs.group.children) if (!ch.name.startsWith('overlay:')) ch.visible = true;
  };
  const discardDraft = () => {
    hideDraft(draft?.componentId);
    setDraft(null);
  };
  const buildDraft = async () => {
    if (!c) return;
    setError(null);
    const list = moldList();
    if (typeof list === 'string') return setError(list);
    if (!list.length) return;
    setBuilding(true);
    try {
      const res = await ctx.models.previewOperation('Bozza del taglio a stampo', { type: 'moldCut', geometryId: c.geometryId, params: list[0], more: list.length > 1 ? list.slice(1) : undefined });
      const d = res.data as unknown as MoldCutData;
      hideDraft(draft?.componentId);
      showDraft(c.id, res.geometries, d, list);
      setDraft({ componentId: c.id, sig: draftSig(), data: d, geoms: res.geometries, list });
    } catch (e) {
      setError((e as Error).message);
      sceneStore.notify('error', `Bozza del taglio: ${(e as Error).message}`);
    } finally {
      setBuilding(false);
    }
  };
  const runMold = async () => {
    if (!c) return;
    discardDraft();
    setError(null);
    // i contorni in coda vengono tagliati insieme al corrente (che deve essere chiuso)
    const list = moldList();
    if (typeof list === 'string') return setError(list);
    if (!list.length) return;
    const r = await ctx.models.moldCut(c.id, list[0], ed.points, list.slice(1));
    if (r) {
      const d = r.data as unknown as MoldCutData;
      setMoldResult({ data: d, created: r.created });
      setQueued((q) => q.filter((x) => x.componentId !== c.id));
      ed.setMode('navigate');
      // perno scelto nella bozza: sul fondo di ogni pezzo, dentro la sede della parte principale
      if (pin.kind !== 'none' && !d.open) {
        const main = r.created[r.created.length - 1];
        const notes: string[] = [];
        for (let i = 0; i < d.pieceCount; i++) {
          const cf = d.cutFaces[i];
          const lay = cf ? pinPlacements(cf, pin) : null;
          if (!lay || !lay.points.length) {
            notes.push(`${d.names[i]}: nessun perno, il fondo è troppo piccolo per un perno di ${fmt(pin.diameter, 1)} mm (usa Incastri con un perno più piccolo).`);
            continue;
          }
          const ok = await ctx.models.applyConnectors(r.created[i], main, lay.points.map((p) => ({ point: p, axis: lay.axis })), pinParams(pin));
          if (!ok) notes.push(`${d.names[i]}: perno non creato (${ctx.models.lastError ?? 'errore'}).`);
        }
        setPinNotes(notes);
      } else setPinNotes([]);
    } else setError(ctx.models.lastError);
  };
  const useViewDir = () => {
    const pts = ed.getDense().map((p) => p.position);
    if (!pts.length) return;
    const cen = pts.reduce((a, p) => [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length, a[2] + p[2] / pts.length] as Vec3, [0, 0, 0] as Vec3);
    const v = ed.viewDir(cen);
    setCustomDir([-v[0], -v[1], -v[2]]);
  };

  const run = async () => {
    if (!c || !ed.closed) return;
    setError(null);
    const fromRing = ed.ringCount > 0;
    let r = await ctx.models.surfaceCut(c.id, ed.getDense(), ed.points, checkSI, flatBottom, fromRing);
    if (!r && fromRing && ed.query) {
      // anello automatico: sulle superfici lavorate (maglia) la superficie di taglio può non
      // superare le verifiche in quel punto preciso; lo stesso anello pochi decimi più in là sì
      const firstError = ctx.models.lastError;
      const e = ed.query.meanEdgeLength;
      for (const k of [1, -1, 2, -2, 3, -3]) {
        if (!ed.shiftRingBy(k * e)) continue;
        r = await ctx.models.surfaceCut(c.id, ed.getDense(), ed.points, checkSI, flatBottom, true);
        if (r) break;
      }
      if (!r) {
        ed.shiftRingBy(0);
        ctx.models.lastError = firstError;
        if (firstError) ctx.models.notifyError(`Taglio lungo la superficie: ${firstError}`);
      }
    }
    if (r) {
      setResult({ data: r.data as unknown as SurfaceCutData, created: r.created });
      ed.setMode('navigate');
    } else setError(ctx.models.lastError);
  };

  // dopo tutte le dichiarazioni: gli effetti (anche allo smontaggio) usano hideDraft, discardDraft e
  // draftSig, che con un return anticipato resterebbero non inizializzate (crash dell'app nella 1.9.0)
  if (!c && !result && !moldResult) return <p className="hint">Seleziona un solo componente su cui disegnare il percorso.</p>;

  const canCut = !busy && !building && ((ed.points.length >= 2 && !previewErr && hasMoldDir) || myQueue.length > 0);
  const mine = c ? saved.filter((p) => p.componentId === c.id) : [];
  const modes: [EditMode, string][] = [
    ['navigate', 'Naviga'],
    ['draw', 'Disegna'],
    ['edit', 'Modifica'],
    ['circle', 'Cerchio'],
    ['ring', 'Anello'],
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
            {ed.mode === 'ring' && 'Click su un braccio, una gamba, un dito o il collo: il percorso gira da solo attorno all\'arto passando per il punto cliccato, anche sul lato nascosto verso il corpo. Per staccarlo all\'attaccatura (es. dalla spalla) clicca proprio dove l\'arto si unisce al corpo e, se l\'anello non è di traverso, usa Altro orientamento. Click in un altro punto per spostarlo; poi Esegui taglio: si stacca tutto l\'arto. '}
            {ed.mode !== 'navigate' ? 'Tasto destro = ruota (Shift+destro = sposta) per raggiungere le zone nascoste.' : 'Sinistro = ruota, destro = sposta.'}
          </p>
          {ed.mode === 'ring' && ed.ringError && <p className="hint warn">{ed.ringError}</p>}
          {ed.ringCount > 1 && (
            <div className="btn-row">
              <button className="btn" onClick={() => ed.nextRing()} title="Altro anello possibile attorno allo stesso punto, con un orientamento diverso (es. di traverso, all'attaccatura col corpo)">
                Altro orientamento ({ed.ringNumber}/{ed.ringCount})
              </button>
            </div>
          )}
          {method === 'mold' && (
            <div className="zones">
              <h3>Zone da tagliare</h3>
              {myQueue.length === 0 && !ed.points.length && (
                <p className="hint">Puoi segnare più zone (es. i due occhi e la bocca) e tagliarle insieme: disegna un contorno chiuso, premi <b>Aggiungi zona</b>, disegna il successivo. Con <b>Costruisci bozza</b> vedi i pezzi prima di tagliare.</p>
              )}
              {myQueue.map((z, i) => (
                <div key={z.id} className="saved-path">
                  <span>
                    Zona {i + 1} · profondità {fmt(z.params.depth, 2)} mm
                  </span>
                  <button className="btn" onClick={() => editZone(z)} title="Riporta questa zona nell'editor (una zona in corso già pronta viene messa nell'elenco)">
                    Modifica
                  </button>
                  <button className="btn" onClick={() => setQueued((q) => q.filter((x) => x.id !== z.id))}>
                    Elimina
                  </button>
                </div>
              ))}
              {ed.points.length > 0 && (
                <div className="info-line">
                  Zona {myQueue.length + 1} (in corso):{' '}
                  {!ed.closed ? <b className="warn">aperta, chiudi il contorno per aggiungerla</b> : previewErr ? <b className="warn">{previewErr}</b> : <b className="ok">pronta</b>}
                </div>
              )}
              <div className="btn-row">
                <button disabled={busy || building || !ed.closed || !!previewErr || !hasMoldDir} onClick={queueCurrent} title="Mette questa zona nell'elenco e ne inizi un'altra: un solo taglio stacca tutti i pezzi">
                  + Aggiungi zona
                </button>
                <button disabled={!canCut || !!draft} onClick={buildDraft} title="Calcola il taglio di tutte le zone senza applicarlo: vedi i pezzi separati, poi Approva o torna a modificare">
                  {building ? 'Calcolo…' : 'Costruisci bozza'}
                </button>
              </div>
              {draft && draft.componentId === c.id && (
                <div className="repair-result">
                  <h3>Bozza (non ancora applicata)</h3>
                  <div className="verdict-box unk">
                    {draft.data.open
                      ? `${draft.data.names.length} parti: ${draft.data.leftCount} da un lato della linea, ${draft.data.names.length - draft.data.leftCount} dall'altro, allontanate per vederle.`
                      : `${draft.data.pieceCount} ${draft.data.pieceCount === 1 ? 'pezzo' : 'pezzi'} (a colori, sfilati dalla sede) e la parte principale (grigia). Gira la vista per controllare.`}
                  </div>
                  <ul className="steps">
                    {draft.data.names.map((n, i) => (
                      <li key={i}>
                        {n}: {fmt(draft.data.volumes.parts[i] ?? 0, 1)} mm³
                      </li>
                    ))}
                    {draft.data.warnings.map((w, i) => (
                      <li key={'w' + i} className="warn">
                        {w}
                      </li>
                    ))}
                  </ul>
                  {!draft.data.open && <PinPicker pin={pin} setPin={setPin} />}
                  <div className="btn-row">
                    <button className="btn primary" disabled={busy} onClick={runMold}>
                      Approva
                    </button>
                    <button onClick={discardDraft}>Torna a modificare</button>
                  </div>
                </div>
              )}
            </div>
          )}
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
              <span>Ruota</span>
              <div className="btn-row">
                <button onClick={() => ed.rotateShape(-15)} title="Ruota la forma di 15° in senso antiorario">↺ 15°</button>
                <button onClick={() => ed.rotateShape(15)} title="Ruota la forma di 15° in senso orario">↻ 15°</button>
              </div>
              <span>Punti</span>
              <NumberField value={ed.shapePointCount()} step={2} min={6} decimals={0} onCommit={(v) => setError(ed.setShapeCount(v) ? null : 'Con questo numero di punti la forma esce dal modello.')} />
            </div>
          )}
          <div className="btn-row">
            <button
              onClick={() => {
                const k = ed.snapToRim();
                if (k < 0) setRimInfo('Adatta al bordo: serve un contorno chiuso attorno a una zona visibile di fronte (es. un cerchio attorno all\'occhio).');
                else if (k === 0) setRimInfo('Nessun solco o attaccatura trovato vicino al contorno: i punti sono rimasti dov\'erano.');
                else setRimInfo(`${k} punti su ${ed.points.length} agganciati al bordo. Rifinisci a mano in Modifica (trascina i punti); Annulla punto torna indietro.`);
              }}
              disabled={!ed.closed || ed.points.length < 5}
              title="Sposta ogni punto sul solco o sull'attaccatura più vicina attorno alla zona (il bordo dell'occhio, del naso…). Poi puoi sistemare i punti a mano in Modifica."
            >
              Adatta al bordo
            </button>
          </div>
          {rimInfo && <p className="hint">{rimInfo}</p>}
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
              <button className="btn" onClick={() => ed.setPoints(p.points, p.closed, !!p.ring)}>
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
          <div className="segmented small" role="radiogroup">
            <button role="radio" aria-checked={method === 'mold'} className={method === 'mold' ? 'on' : ''} disabled={ed.fromRing} onClick={() => setMethod('mold')} title={ed.fromRing ? 'Non disponibile per un anello: lo stampo attraverserebbe il corpo invece di staccare l\'arto' : "Il contorno viene estruso come uno stampino: bordo netto, profondità, svasatura, smusso e gioco regolabili"}>
              Stampo (consigliato)
            </button>
            <button role="radio" aria-checked={method === 'incise'} className={method === 'incise' ? 'on' : ''} onClick={() => setMethod('incise')} title="Il percorso viene inciso sulla superficie e chiuso da una faccia di taglio (metodo precedente)">
              Incisione
            </button>
          </div>
          {ed.fromRing && <p className="hint">Anello: si taglia con l'Incisione, che stacca tutto l'arto oltre l'anello. Lo Stampo torna disponibile con un altro contorno.</p>}
          {method === 'mold' && (
            <>
              <p className="hint">
                {ed.points.length < 2
                  ? 'Disegna un contorno chiuso (es. un cerchio attorno a un occhio) per staccare un pezzo, oppure una linea aperta che attraversa tutto il modello per dividerlo in due.'
                  : ed.closed
                  ? 'Lo stampo scende dal contorno lungo la direzione di taglio: il pezzo è quello dentro lo stampo. Con Costruisci bozza vedi i pezzi e scegli se staccarli liberi o con un perno.'
                  : 'Linea aperta: lo stampo divide tutto il modello lungo la linea, vista dalla direzione di taglio (es. staccare la base sotto i piedi). La linea viene prolungata oltre il modello.'}
              </p>
              <div className="xform-grid two">
                <span>Direzione</span>
                <div className="btn-row">
                  <button onClick={useViewDir} disabled={ed.points.length < 2} title="Il taglio entra nel modello come lo stai guardando adesso">
                    Usa la vista attuale
                  </button>
                  <button onClick={() => setCustomDir(null)} disabled={!customDir} title={ed.closed ? 'Di fronte al contorno' : 'La vista con cui hai disegnato la linea'}>
                    Automatica
                  </button>
                </div>
                {ed.closed && (
                  <>
                    <span>Profondità (mm)</span>
                    <NumberField value={mold.depth} step={0.5} min={0} decimals={2} onCommit={(v) => setMold({ ...mold, depth: Math.max(0, v) })} />
                    <span>Svasatura (%)</span>
                    <NumberField value={mold.taper} step={5} min={0} decimals={0} onCommit={(v) => setMold({ ...mold, taper: Math.max(0, Math.min(80, v)) })} />
                    <span>Smusso del fondo (mm)</span>
                    <NumberField value={mold.bevel} step={0.25} min={0} decimals={2} onCommit={(v) => setMold({ ...mold, bevel: Math.max(0, v) })} />
                    <span>Smusso del bordo (mm)</span>
                    <NumberField value={mold.edgeBevel} step={0.1} min={0} decimals={2} onCommit={(v) => setMold({ ...mold, edgeBevel: Math.max(0, v) })} />
                    <span>Gioco (mm)</span>
                    <NumberField value={mold.gap} step={0.05} min={0} decimals={2} onCommit={(v) => setMold({ ...mold, gap: Math.max(0, Math.min(2, v)) })} />
                  </>
                )}
              </div>
              <p className="hint">
                {customDir ? 'Direzione: fissata dalla vista. ' : ed.closed ? 'Direzione: di fronte al contorno. ' : 'Direzione: la vista con cui hai disegnato la linea. '}
                {ed.closed && 'Profondità: oltre il punto più profondo del contorno. Svasatura: il pezzo si restringe verso il fondo (entra più facilmente). Smusso del bordo: scanalatura a 45° sul bordo visibile, larga tanto per lato su pezzo e sede (nasconde la giunzione). Gioco: spazio sulle pareti tra pezzo e sede (FDM 0,15–0,3; resina 0,05–0,15). Le impostazioni restano per il taglio successivo (es. il secondo occhio).'}
              </p>
              <label className="check small" title="Di serie lo stampo arancione si vede solo mentre tieni premuto B o N; la bozza mostra il risultato">
                <input type="checkbox" checked={showMold} onChange={(e) => setShowMold(e.target.checked)} /> mostra lo stampo (arancione)
              </label>
              {ed.closed && (
                <p className={`hint${adjusting ? ' on-hint' : ''}`}>
                  {adjusting
                    ? 'Muovi il mouse: destra o su = più largo, sinistra o giù = più stretto (Shift = fine). Rilascia il tasto per confermare.'
                    : <>Smussi col mouse: tieni premuto <kbd>B</kbd> (bordo visibile, anello rosso) o <kbd>N</kbd> (fondo) e muovi il mouse: l'anteprima cambia in tempo reale.</>}
                </p>
              )}
              {previewErr && <div className="verdict-box bad">{previewErr}</div>}
              {draft && draft.componentId === c?.id ? (
                <div className="btn-row">
                  <button className="btn primary" disabled={busy} onClick={runMold}>
                    Approva la bozza
                  </button>
                  <button onClick={discardDraft}>Torna a modificare</button>
                </div>
              ) : (
                <div className="btn-row">
                  <button
                    disabled={busy || building || ((ed.points.length < 2 || !!previewErr || !hasMoldDir) && !myQueue.length)}
                    onClick={buildDraft}
                    title="Calcola il taglio senza applicarlo: vedi i pezzi separati, poi Approva o torna a modificare"
                  >
                    {building ? 'Calcolo…' : 'Costruisci bozza'}
                  </button>
                  <button className="btn primary" disabled={busy || ((ed.points.length < 2 || !!previewErr || !hasMoldDir) && !myQueue.length)} onClick={runMold}>
                    {myQueue.length ? `Taglia ${myQueue.length + (ed.closed && !previewErr ? 1 : 0)} zone` : 'Esegui taglio a stampo'}
                  </button>
                </div>
              )}
            </>
          )}
          {method === 'incise' && (
          <>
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
          </>
          )}
          {error && <div className="verdict-box bad">{error}</div>}
        </>
      )}
      {moldResult && (
        <div className="repair-result">
          <h3>Risultato verificato</h3>
          <div className="verdict-box ok">
            {moldResult.data.open
              ? `${moldResult.created.length} solidi chiusi (${moldResult.data.leftCount} da un lato della linea, ${moldResult.created.length - moldResult.data.leftCount} dall'altro).`
              : moldResult.data.pieceCount > 1
              ? `${moldResult.data.pieceCount} pezzi e parte principale: solidi chiusi e indipendenti. È selezionato il primo pezzo (gli incastri si fanno un pezzo alla volta).`
              : 'Pezzo e parte principale: solidi chiusi e indipendenti. Il pezzo è selezionato.'}
          </div>
          <ul className="steps">
            {moldResult.data.volumes.parts.map((v, i) => (
              <li key={i}>
                {moldResult.data.names[i]}: {fmt(v, 1)} mm³
              </li>
            ))}
            {!moldResult.data.open && moldResult.data.volumes.removedByGap > 1e-6 && <li>Gioco sulle pareti: {fmt(moldResult.data.volumes.removedByGap, 2)} mm³ tolti dal pezzo</li>}
            {!moldResult.data.open && (moldResult.data.volumes.removedByEdge ?? 0) > 1e-6 && <li>Smusso del bordo: {fmt(moldResult.data.volumes.removedByEdge, 2)} mm³ tolti da pezzo e sede</li>}
            {pinNotes.map((w, i) => (
              <li key={'p' + i} className="warn">
                {w}
              </li>
            ))}
            {moldResult.data.warnings.map((w, i) => (
              <li key={'w' + i} className="warn">
                {w}
              </li>
            ))}
          </ul>
          <div className="btn-row">
            {!moldResult.data.open && (
              <button
                onClick={() => {
                  // pezzo (il primo, se sono più di uno) + parte principale (l'ultima)
                  const cr = moldResult.created;
                  ctx.models.select(moldResult.data.open ? cr.slice(0, 2) : [cr[0], cr[cr.length - 1]]);
                  sceneStore.setActiveTool('connectors');
                }}
                title="Apre lo strumento Incastri: i perni vanno sul fondo piatto della sede"
              >
                Crea incastri →
              </button>
            )}
            <button onClick={() => setMoldResult(null)}>Chiudi rapporto</button>
          </div>
        </div>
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

/** Mesh trasparente (non selezionabile) da una mesh indicizzata. */
function previewMesh(mesh: { positions: ArrayLike<number>; indices: Uint32Array }, color: number, opacity: number, edgeColor: number | null, edgeOpacity = 0.8) {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(Float32Array.from(mesh.positions), 3));
  g.setIndex(new BufferAttribute(mesh.indices, 1));
  const grp = new Group();
  // si vede attraverso il modello: l'anteprima è tutta DENTRO (non sporge più dalla superficie)
  const m = new Mesh(g, new MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, depthTest: false, side: DoubleSide }));
  m.raycast = () => {};
  m.renderOrder = 30;
  grp.add(m);
  if (edgeColor !== null) {
    const edges = new LineSegments(new EdgesGeometry(g, 25), new LineBasicMaterial({ color: edgeColor, transparent: true, opacity: edgeOpacity, depthTest: false }));
    edges.raycast = () => {};
    edges.renderOrder = 31;
    grp.add(edges);
  }
  return grp;
}

/** Anteprima di uno stampo chiuso: solo la parte che entra nel modello + l'anello dello smusso del bordo. */
function moldPreviewObject(p: MoldCutParams, minStep: number, queued: boolean) {
  const grp = previewMesh(buildMoldPreview(p, minStep), queued ? 0xffb347 : 0xff8a00, queued ? 0.12 : 0.18, queued ? 0xff9a2e : 0xff6a00, queued ? 0.6 : 0.85);
  const groove = buildEdgeGroove(p, minStep);
  if (groove) grp.add(previewMesh(groove, 0xff3b6b, queued ? 0.3 : 0.5, null));
  return grp;
}

/** Linea aperta: lo stampo attraversa tutto il modello (dagli angoli della bounding box). */
function openLinePreview(geo: BufferGeometry, p: MoldCutParams, minStep: number) {
  if (!geo.boundingBox) geo.computeBoundingBox();
  const bb = geo.boundingBox!;
  const dir = p.direction;
  const dd = Math.hypot(...dir);
  const hs: number[] = [];
  for (const x of [bb.min.x, bb.max.x]) for (const y of [bb.min.y, bb.max.y]) for (const z of [bb.min.z, bb.max.z]) hs.push((x * dir[0] + y * dir[1] + z * dir[2]) / dd);
  return previewMesh(buildMoldMesh(p, [Math.min(...hs), Math.max(...hs)], minStep).mesh, 0xff8a00, 0.12, 0xff6a00);
}

/** Perni "fantasma" nella bozza (gialli), con la sezione vera. */
function pinGhost(points: Vec3[], axis: Vec3, p: ConnectorParams) {
  const grp = new Group();
  const h = p.diameter / 2;
  let ring: [number, number][];
  if (p.shape === 'lkey') ring = lkeyRing(h, LKEY_ARM * p.diameter, 0);
  else {
    const flat = p.shape === 'dkey' ? h - DKEY_CUT * h : Infinity;
    ring = Array.from({ length: 32 }, (_, i) => [Math.min(flat, h * Math.cos((2 * Math.PI * i) / 32)), h * Math.sin((2 * Math.PI * i) / 32)] as [number, number]);
  }
  const shape = new Shape(ring.map(([x, y]) => new Vector2(x, y)));
  const geo = new ExtrudeGeometry(shape, { depth: p.height + p.baseDepth, bevelEnabled: false }).translate(0, 0, -p.baseDepth);
  const mat = new MeshStandardMaterial({ color: 0xe6c86e, roughness: 0.6 });
  for (const point of points) {
    const m = new Mesh(geo, mat);
    m.raycast = () => {};
    // stesso sistema dell'incastro del motore (Z = asse di inserimento)
    m.matrix.copy(connectorFrame({ point, axis } satisfies ConnectorPlacement, p.rotation));
    m.matrixAutoUpdate = false;
    grp.add(m);
  }
  return grp;
}

/** Contorno di una zona (senza stampo): linea arancione chiara visibile attraverso il modello. */
function outlineLine(outline: Vec3[]) {
  const g = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array([...outline, outline[0]].flat()), 3));
  const l = new Line(g, new LineBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0.9, depthTest: false }));
  l.raycast = () => {};
  l.renderOrder = 30;
  return l;
}

/** Scelta del perno nella bozza: pezzo libero oppure perno cilindrico, a D o a L. */
function PinPicker({ pin, setPin }: { pin: PinChoice; setPin: (p: PinChoice) => void }) {
  return (
    <div className="pin-picker">
      <h3>Dopo il taglio</h3>
      <div className="segmented small" role="radiogroup">
        {(
          [
            ['none', 'Pezzo libero'],
            ['cylinder', 'Perno tondo'],
            ['dkey', 'Perno a D'],
            ['lkey', 'Perno a L'],
          ] as const
        ).map(([k, l]) => (
          <button key={k} role="radio" aria-checked={pin.kind === k} className={pin.kind === k ? 'on' : ''} onClick={() => setPin({ ...pin, kind: k })}>
            {l}
          </button>
        ))}
      </div>
      {pin.kind === 'none' ? (
        <p className="hint">Il pezzo viene staccato intero, senza incastri: lo rimonti a pressione o con la colla (puoi sempre aggiungere i perni dopo con Incastri).</p>
      ) : (
        <>
          <p className="hint">
            Il perno (giallo nella bozza) esce dal fondo del pezzo ed entra nella sede della parte principale.{' '}
            {pin.kind === 'cylinder' ? 'Se c\'è spazio ne vengono messi più di uno, così il pezzo non gira.' : 'La forma impedisce al pezzo di girare: ne basta uno.'} Per rifinirlo dopo usa Incastri.
          </p>
          <div className="xform-grid two">
            <span>{pin.kind === 'lkey' ? 'Lato della L (mm)' : 'Diametro (mm)'}</span>
            <NumberField value={pin.diameter} step={0.5} min={1} decimals={2} onCommit={(v) => setPin({ ...pin, diameter: Math.max(1, v) })} />
            <span>Lunghezza nella sede (mm)</span>
            <NumberField value={pin.height} step={0.5} min={0.5} decimals={2} onCommit={(v) => setPin({ ...pin, height: Math.max(0.5, v) })} />
            <span>Gioco (mm)</span>
            <NumberField value={pin.tolerance} step={0.05} min={0} decimals={2} onCommit={(v) => setPin({ ...pin, tolerance: Math.max(0, v) })} />
          </div>
        </>
      )}
    </div>
  );
}

registerTool({
  id: 'surfaceCut',
  label: 'Taglio lungo la superficie',
  hint: 'Disegna un percorso chiuso sulla superficie (es. attorno a una spalla) e separa la parte racchiusa.',
  icon: IconSurfaceCut,
  Panel: SurfaceCutPanel,
  undo: () => (editor?.componentId && editor.mode !== 'navigate' ? editor.undo() : false),
  redo: () => (editor?.componentId && editor.mode !== 'navigate' ? editor.redo() : false),
});
