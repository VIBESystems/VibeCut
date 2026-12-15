import { useEffect, useMemo, useRef, useState } from 'react';
import { ShapeUtils, BufferGeometry, CanvasTexture, Euler, Float32BufferAttribute, Group, Line, LineBasicMaterial, Matrix4, Mesh, MeshStandardMaterial, PerspectiveCamera, Quaternion, Sprite, SpriteMaterial, Vector2, Vector3 } from 'three';
import { connectorFrame, DKEY_CUT, extensionProfile, LKEY_ARM, lkeyRing, footprintRadius, taperScale, validateParams, type ConnectorParams, type ConnectorPlacement } from '../../engine/connectors';
import { autoLayout, clearanceAt } from '../../engine/connectorPlacement';
import { makeFitTest } from './connectorFit';
import type { Vec3 } from '../../engine/types';
import type { ConnectorData } from '../../model/connectorOps';
import { normalFromAngles } from '../../model/planeMath';
import { fmt } from '../components/ComponentsPanel';
import { IconPin } from '../components/icons';
import { NumberField } from '../components/NumberField';
import type { ConnectorMeta, CutFaceMeta } from '../services/modelService';
import { useScene, type ComponentDoc } from '../store/sceneStore';
import { registerTool, type ToolContext } from './registry';

const DEFAULTS: ConnectorParams = { shape: 'cylinder', mode: 'malefemale', diameter: 3, tipDiameter: 2, width: 3, depth: 2, sides: 6, height: 4, baseDepth: 3, tolerance: 0.15, depthTolerance: 0.3, chamfer: 0.3, rotation: 0, taper: 15, taperStart: 50 };

/** Facce di taglio condivise dalle due parti e realmente presenti su entrambe le superfici. */
function sharedFaces(ctx: ToolContext, a: ComponentDoc, b: ComponentDoc): CutFaceMeta[] {
  const fa = (a.meta?.cutFaces as CutFaceMeta[] | undefined) ?? [];
  const fb = (b.meta?.cutFaces as CutFaceMeta[] | undefined) ?? [];
  const keys = new Set(fb.map((f) => f.key));
  const oa = ctx.viewer.getComponentObjects(a.id), ob = ctx.viewer.getComponentObjects(b.id);
  if (!oa || !ob) return [];
  const onSurface = (bvh: typeof oa.bvh, f: CutFaceMeta) => {
    const n = f.positions.length / 3;
    const step = Math.max(1, Math.floor(n / 12));
    let near = 0, tot = 0;
    const tol = Math.sqrt(f.area) * 0.01 + 1e-3;
    for (let i = 0; i < n; i += step) {
      const hit = bvh.closestPointToPoint(new Vector3(f.positions[3 * i], f.positions[3 * i + 1], f.positions[3 * i + 2]));
      tot++;
      if (hit && hit.distance <= tol) near++;
    }
    return near >= tot * 0.8;
  };
  // parti già collegate da incastri: la faccia può essere coperta del tutto (es. prolungamento),
  // la coppia resta valida senza il controllo "sulla superficie"
  const linked = (a.meta?.connectors as ConnectorMeta | undefined)?.partner === b.id || (b.meta?.connectors as ConnectorMeta | undefined)?.partner === a.id;
  return fa.filter((f) => keys.has(f.key) && (linked || (onSurface(oa.bvh, f) && onSurface(ob.bvh, fb.find((x) => x.key === f.key)!))));
}

/**
 * Parte compagna di un componente tagliato: un altro componente con una faccia di
 * taglio in comune (stessa chiave) presente su entrambe le superfici.
 */
function findPartner(ctx: ToolContext, a: ComponentDoc, all: ComponentDoc[]): ComponentDoc | undefined {
  const keys = new Set(((a.meta?.cutFaces as CutFaceMeta[] | undefined) ?? []).map((f) => f.key));
  if (!keys.size) return undefined;
  // preferisce la faccia di taglio più recente (ultima dell'elenco)
  const order = ((a.meta?.cutFaces as CutFaceMeta[]) ?? []).map((f) => f.key).reverse();
  for (const k of order) {
    for (const b of all) {
      if (b.id === a.id || !((b.meta?.cutFaces as CutFaceMeta[] | undefined) ?? []).some((f) => f.key === k)) continue;
      if (sharedFaces(ctx, a, b).some((f) => f.key === k)) return b;
    }
  }
  return undefined;
}

/**
 * Direzione (spazio locale della parte) lungo cui allineare gli incastri:
 * 'horizontal' / 'vertical' sono riferite al mondo (Z in alto) e proiettate sulla
 * faccia; con una faccia orizzontale "verticale" diventa la direzione Y del mondo.
 */
function layoutDirection(kind: 'auto' | 'horizontal' | 'vertical', normal: Vec3, rotationDeg: Vec3): Vec3 | null {
  if (kind === 'auto') return null;
  const q = new Quaternion().setFromEuler(new Euler(...(rotationDeg.map((d) => (d * Math.PI) / 180) as [number, number, number]), 'XYZ')).invert();
  const n = new Vector3(...normal).normalize();
  let up = new Vector3(0, 0, 1).applyQuaternion(q);
  if (Math.abs(up.dot(n)) > 0.9) up = new Vector3(0, 1, 0).applyQuaternion(q);
  const v = up.sub(n.clone().multiplyScalar(up.dot(n))).normalize();
  const d = kind === 'vertical' ? v : new Vector3().crossVectors(n, v).normalize();
  return [d.x, d.y, d.z];
}

/**
 * Solido di anteprima (sistema dell'incastro) con lo stesso profilo del motore:
 * sezione nominale scalata dalla rastremazione (o conicità del cono) + `grow`, da z0 a z1.
 */
function profileGeometry(p: ConnectorParams, grow: number, z0: number, z1: number): BufferGeometry {
  const zs = [z0, z1];
  if ((p.taper ?? 0) > 0 && p.shape !== 'cone') zs.push((p.height * (p.taperStart ?? 50)) / 100, p.height);
  const levels = [...new Set(zs.filter((z) => z >= z0 && z <= z1).sort((x, y) => x - y))];
  const n = p.shape === 'rect' ? 4 : p.shape === 'lkey' ? 6 : p.shape === 'polygon' ? Math.round(p.sides) : 32;
  const ring = (z: number): [number, number][] => {
    const k = taperScale(p, z);
    if (p.shape === 'rect') {
      const hx = (p.width * k) / 2 + grow, hy = (p.depth * k) / 2 + grow;
      return [[hx, hy], [-hx, hy], [-hx, -hy], [hx, -hy]];
    }
    if (p.shape === 'lkey') return lkeyRing((p.diameter / 2) * k, LKEY_ARM * p.diameter * k, grow);
    const r = p.shape === 'cone' ? p.diameter / 2 + ((p.tipDiameter - p.diameter) / 2) * ((z + p.baseDepth) / (p.baseDepth + p.height)) + grow : (p.diameter / 2) * k + grow;
    // perno a D: i punti oltre il lato piatto vengono riportati sul piatto
    const flat = p.shape === 'dkey' ? r - DKEY_CUT * (p.diameter / 2) * k : Infinity;
    return Array.from({ length: n }, (_, i) => [Math.min(flat, r * Math.cos((2 * Math.PI * i) / n)), r * Math.sin((2 * Math.PI * i) / n)] as [number, number]);
  };
  const pos: number[] = [];
  const tri = (a: number[], b: number[], c: number[]) => pos.push(...a, ...b, ...c);
  const rings = levels.map((z) => ring(z).map(([x, y]) => [x, y, z]));
  for (let l = 0; l + 1 < rings.length; l++)
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      tri(rings[l][i], rings[l][j], rings[l + 1][j]);
      tri(rings[l][i], rings[l + 1][j], rings[l + 1][i]);
    }
  const bottom = rings[0], top = rings[rings.length - 1];
  for (let i = 1; i + 1 < n; i++) {
    tri(bottom[0], bottom[i + 1], bottom[i]);
    tri(top[0], top[i], top[i + 1]);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Anteprima del prolungamento: prisma con il contorno della faccia (rientro e gioco
 * approssimati scalando sul raggio equivalente), dalla quota del contorno alla punta.
 */
function extensionGeometry(p: ConnectorParams, grow: number, extra: number): BufferGeometry | null {
  const poly = (p.profile ?? []).reduce<[number, number][]>((a, b) => (b.length > a.length ? b : a), []);
  if (poly.length < 3 || !p.profileZ) return null;
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % poly.length];
    area += (x1 * y2 - x2 * y1) / 2;
  }
  const R = Math.sqrt(Math.abs(area) / Math.PI);
  if (!(R > 0)) return null;
  const r0 = Math.max(0.05, R - (p.inset ?? 0));
  const t = (p.taper ?? 0) / 100;
  const [zMin, zDeep] = p.profileZ;
  const tip = zDeep + p.height, zs = zDeep + (p.height * (p.taperStart ?? 50)) / 100;
  const k = (r: number) => (r + grow) / R;
  const levels: [number, number][] = [[zMin - 0.3, k(r0)], [zs, k(r0)], [tip, k(r0 * (1 - t))]];
  if (extra > 0) levels.push([tip + extra, k(r0 * (1 - t))]);
  const n = poly.length;
  const pos: number[] = [];
  const at = (l: number, i: number) => [poly[i][0] * levels[l][1], poly[i][1] * levels[l][1], levels[l][0]];
  for (let l = 0; l + 1 < levels.length; l++)
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      pos.push(...at(l, i), ...at(l, j), ...at(l + 1, j), ...at(l, i), ...at(l + 1, j), ...at(l + 1, i));
    }
  const tris = ShapeUtils.triangulateShape(poly.map(([x, y]) => new Vector2(x, y)), []);
  for (const [a, b, c] of tris) {
    pos.push(...at(0, a), ...at(0, c), ...at(0, b));
    const L = levels.length - 1;
    pos.push(...at(L, a), ...at(L, b), ...at(L, c));
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

function pinPreview(p: ConnectorParams, placements: ConnectorPlacement[]): Group {
  const g = new Group();
  if (p.shape === 'extension') {
    const pinMat = new MeshStandardMaterial({ color: 0xe6c86e, transparent: true, opacity: 0.85, depthTest: false, side: 2 });
    const holeMat = new MeshStandardMaterial({ color: 0x4f8ff7, transparent: true, opacity: 0.25, depthTest: false, wireframe: true });
    const pg = extensionGeometry(p, 0, 0), hg = extensionGeometry(p, p.tolerance, p.depthTolerance);
    for (const pl of placements) {
      const f = connectorFrame(pl, 0);
      for (const [geo, mat] of [[pg, pinMat], [hg, holeMat]] as const) {
        if (!geo) continue;
        const m = new Mesh(geo.clone(), mat);
        m.applyMatrix4(f);
        m.renderOrder = 25;
        g.add(m);
      }
    }
    return g;
  }
  const pinMat = new MeshStandardMaterial({ color: 0xe6c86e, transparent: true, opacity: 0.9, depthTest: false });
  const holeMat = new MeshStandardMaterial({ color: 0x4f8ff7, transparent: true, opacity: 0.25, depthTest: false, wireframe: true });
  for (const pl of placements) {
    const f = connectorFrame(pl, p.rotation);
    const pin = new Mesh(profileGeometry(p, 0, -p.baseDepth, p.height), pinMat);
    const hole = new Mesh(profileGeometry(p, p.tolerance, -p.baseDepth, p.height + p.depthTolerance), holeMat);
    pin.applyMatrix4(f);
    hole.applyMatrix4(f);
    pin.renderOrder = hole.renderOrder = 25;
    g.add(pin, hole);
  }
  return g;
}

/** Sprite di testo a dimensione costante sullo schermo (sempre visibile). */
function textSprite(text: string, bg: string, height = 0.032, round = false): Sprite {
  const c = document.createElement('canvas');
  const H = 64;
  const ctx2 = c.getContext('2d')!;
  ctx2.font = 'bold 38px system-ui, sans-serif';
  const W = round ? H : Math.max(H, Math.ceil(ctx2.measureText(text).width) + 32);
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  g.fillStyle = bg;
  g.strokeStyle = 'rgba(255,255,255,0.9)';
  g.lineWidth = 4;
  g.beginPath();
  if (round) g.arc(H / 2, H / 2, H / 2 - 4, 0, Math.PI * 2);
  else g.roundRect(2, 2, W - 4, H - 4, 14);
  g.fill();
  g.stroke();
  if (text) {
    g.fillStyle = '#fff';
    g.font = 'bold 38px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, W / 2, H / 2 + 2);
  }
  const tex = new CanvasTexture(c);
  const mat = new SpriteMaterial({ map: tex, depthTest: false, sizeAttenuation: false, transparent: true });
  mat.addEventListener('dispose', () => tex.dispose());
  const sp = new Sprite(mat);
  sp.scale.set((height * W) / H, height, 1);
  sp.renderOrder = 40;
  return sp;
}

/**
 * Etichetta "A · perno" / "B · sede" FUORI dalla parte (spazio locale): sta oltre il bordo
 * della bounding box, dal lato opposto al partner, collegata al pezzo da una linea guida.
 * Così non copre mai la parte (nemmeno un pezzo piccolo) né la zona dell'incastro.
 */
function partLabel(ctx: ToolContext, id: string, partnerId: string, text: string, color: string): Group | null {
  const o = ctx.viewer.getComponentObjects(id);
  if (!o) return null;
  const geo = o.mesh.geometry;
  if (!geo.boundingBox) geo.computeBoundingBox();
  const box = geo.boundingBox!;
  const center = box.getCenter(new Vector3());
  const half = box.getSize(new Vector3()).multiplyScalar(0.5);
  // direzione (spazio locale): dal centro del partner verso questa parte, con una spinta verso l'alto
  o.group.updateMatrixWorld(true);
  const inv = new Matrix4().copy(o.group.matrixWorld).invert();
  const dir = new Vector3();
  const other = ctx.viewer.getComponentObjects(partnerId);
  if (other && other !== o) {
    const og = other.mesh.geometry;
    if (!og.boundingBox) og.computeBoundingBox();
    other.group.updateMatrixWorld(true);
    const oc = og.boundingBox!.getCenter(new Vector3()).applyMatrix4(other.group.matrixWorld).applyMatrix4(inv);
    dir.subVectors(center, oc);
    if (dir.lengthSq() > 1e-12) dir.normalize();
  }
  const upLocal = new Vector3(0, 0, 1).transformDirection(inv);
  dir.addScaledVector(upLocal, 0.6);
  if (dir.lengthSq() < 1e-9) dir.copy(upLocal);
  dir.normalize();
  // punto d'aggancio: dove la direzione esce dalla bounding box
  let t = Infinity;
  for (const k of ['x', 'y', 'z'] as const) if (Math.abs(dir[k]) > 1e-9) t = Math.min(t, half[k] / Math.abs(dir[k]));
  if (!isFinite(t)) t = 0;
  const anchor = center.clone().addScaledVector(dir, t);

  const g = new Group();
  const sp = textSprite(text, color, 0.036);
  // linea guida dal centro del pezzo all'etichetta: con depthTest si vede solo fuori dal pezzo.
  // Geometria unitaria lungo `dir`, allungata con la scala (nessun ricaricamento di buffer).
  const line = new Line(new BufferGeometry().setFromPoints([new Vector3(), dir.clone()]), new LineBasicMaterial({ color, transparent: true, opacity: 0.9 }));
  line.position.copy(center);
  line.scale.setScalar(t);
  line.renderOrder = 39; // disegnata prima dello sprite (40): qui si aggiornano entrambi
  line.frustumCulled = false;
  sp.frustumCulled = false;
  sp.position.copy(anchor);
  g.add(line, sp);

  // a ogni frame: l'etichetta resta a GAP pixel oltre il bordo, dal lato giusto sullo schermo
  const GAP = 28;
  const w = new Vector3(), s0 = new Vector3(), s1 = new Vector3(), tmp = new Vector3();
  line.onBeforeRender = (renderer, _scene, camera) => {
    const cam = camera as PerspectiveCamera;
    const parent = g.parent;
    if (!parent) return;
    const h = renderer.domElement.clientHeight || 1;
    w.copy(anchor).applyMatrix4(parent.matrixWorld);
    // unità mondo per pixel alla distanza dell'aggancio
    const dist = tmp.copy(w).applyMatrix4(cam.matrixWorldInverse).z;
    const wpp = (2 * Math.abs(dist) * Math.tan(((cam.fov ?? 35) * Math.PI) / 360)) / h;
    const scale = parent.matrixWorld.getMaxScaleOnAxis() || 1;
    const L = t + (GAP * wpp) / scale;
    sp.position.copy(center).addScaledVector(dir, L);
    line.scale.setScalar(L);
    // direzione della linea guida sullo schermo (fallback: verso l'alto)
    s0.copy(center).applyMatrix4(parent.matrixWorld).project(cam);
    s1.copy(w).project(cam);
    let sx = s1.x - s0.x, sy = s1.y - s0.y;
    const len = Math.hypot(sx, sy);
    if (len < 1e-4) { sx = 0; sy = 1; } else { sx /= len; sy /= len; }
    // lo sprite è agganciato per il bordo rivolto al pezzo: si estende sempre verso l'esterno
    const m = Math.max(Math.abs(sx), Math.abs(sy));
    sp.center.set(0.5 - (0.5 * sx) / m, 0.5 - (0.5 * sy) / m);
    line.updateMatrixWorld(true);
    sp.updateMatrixWorld(true);
  };
  return g;
}

/**
 * Maniglie di larghezza: una per perno sul lato X del sistema dell'incastro (e una sul
 * lato Y per il rettangolo), a un quarto dell'altezza (zona a sezione piena).
 */
interface WidthHandle {
  index: number;
  /** 'x' = diametro o larghezza, 'y' = profondità della sezione rettangolare */
  axis: 'x' | 'y';
  local: Vector3;
}
const HANDLE_Z = (p: ConnectorParams) => Math.min(p.height * 0.25, (p.height * (p.taperStart ?? 50)) / 100);
function widthHandles(p: ConnectorParams, placements: ConnectorPlacement[]): WidthHandle[] {
  const out: WidthHandle[] = [];
  const z = HANDLE_Z(p);
  placements.forEach((pl, index) => {
    const f = connectorFrame(pl, p.rotation);
    const hx = p.shape === 'rect' ? p.width / 2 : p.diameter / 2;
    out.push({ index, axis: 'x', local: new Vector3(hx, 0, z).applyMatrix4(f) });
    if (p.shape === 'rect') out.push({ index, axis: 'y', local: new Vector3(0, p.depth / 2, z).applyMatrix4(f) });
  });
  return out;
}
function handlesOverlay(p: ConnectorParams, placements: ConnectorPlacement[], active: WidthHandle | null): Group {
  const g = new Group();
  const z = HANDLE_Z(p);
  const lineMat = new LineBasicMaterial({ color: 0xff7a1a, depthTest: false, transparent: true });
  for (const h of widthHandles(p, placements)) {
    const f = connectorFrame(placements[h.index], p.rotation);
    const isActive = !!active && active.index === h.index && active.axis === h.axis;
    const sp = textSprite('', isActive ? '#ff3d00' : '#ff7a1a', isActive ? 0.026 : 0.02, true);
    sp.position.copy(h.local);
    g.add(sp);
    // segmento dal centro del perno alla maniglia: indica la direzione di trascinamento
    const line = new Line(new BufferGeometry().setFromPoints([new Vector3(0, 0, z).applyMatrix4(f), h.local]), lineMat);
    line.renderOrder = 39;
    g.add(line);
    if (isActive) {
      const v = h.axis === 'y' ? p.depth : p.shape === 'rect' ? p.width : p.diameter;
      const lab = textSprite(`${h.axis === 'y' ? 'prof.' : p.shape === 'rect' ? 'largh.' : 'Ø'} ${fmt(v, 2)} mm`, '#222a', 0.028);
      lab.center.set(-0.15, -0.3);
      lab.position.copy(h.local);
      g.add(lab);
    }
  }
  return g;
}

/** Strumento "Incastri" (Fase 6). */
function ConnectorPanel({ ctx }: { ctx: ToolContext }) {
  const selection = useScene((s) => s.selection);
  const components = useScene((s) => s.doc.components);
  const busy = useScene((s) => s.operations.length > 0);
  const viewRev = useScene((s) => s.viewRev);
  const geomInfo = useScene((s) => s.geometryInfo);
  const [swap, setSwap] = useState(false);
  const [reverse, setReverse] = useState(false);
  // dopo l'eliminazione automatica degli incastri: nuova disposizione appena il viewer ha le geometrie di partenza
  const relayoutAfterSync = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [params, setParams] = useState<ConnectorParams>(DEFAULTS);
  const [count, setCount] = useState(2);
  const [autoCount, setAutoCount] = useState(true);
  const [layout, setLayout] = useState<'auto' | 'horizontal' | 'vertical'>('auto');
  const skipLayout = useRef(false);
  const [edge, setEdge] = useState(1);
  const [faceIdx, setFaceIdx] = useState(0);
  const [placements, setPlacements] = useState<ConnectorPlacement[]>([]);
  /** incastro da spostare con un clic sulla faccia (indice), null = nessuno */
  const [moveIdx, setMoveIdx] = useState<number | null>(null);
  const moveRef = useRef<number | null>(null);
  moveRef.current = moveIdx;
  const [axisMode, setAxisMode] = useState<'face' | 'custom'>('face');
  const [tilt, setTilt] = useState({ tilt: 0, az: 0 });
  const [clickMode, setClickMode] = useState(false);
  const [ghostB, setGhostB] = useState(true);
  const [explode, setExplode] = useState(0);
  const [msg, setMsg] = useState<string | null>(null);
  const [result, setResult] = useState<ConnectorData | null>(null);
  // maniglia di larghezza sotto il cursore o trascinata
  const [activeHandle, setActiveHandle] = useState<WidthHandle | null>(null);
  const dragging = useRef<WidthHandle | null>(null);
  const live = useRef({ params, placements });
  live.current = { params, placements };

  // due parti selezionate, oppure una sola parte tagliata: la compagna viene trovata automaticamente
  const single = selection.length === 1 ? components.find((c) => c.id === selection[0]) : undefined;
  const partner = useMemo(() => (single ? findPartner(ctx, single, components) : undefined), [ctx, single?.id, single?.geometryId, components, viewRev]); // eslint-disable-line react-hooks/exhaustive-deps
  const pair = selection.length === 2 ? (selection.map((id) => components.find((c) => c.id === id)).filter(Boolean) as ComponentDoc[]) : single && partner ? [single, partner] : [];
  const [A, B] = pair.length === 2 ? (swap ? [pair[1], pair[0]] : pair) : [undefined, undefined];
  // ruoli: P = parte che riceve il perno (A del motore), S = parte con la sede.
  // "maschio su B / femmina su A" scambia solo i ruoli: A e B restano le stesse parti
  const [P, S] = reverse && params.mode !== 'dowel' ? [B, A] : [A, B];
  const pinL = P && P === B ? 'B' : 'A', sockL = pinL === 'A' ? 'B' : 'A';
  const faces = useMemo(() => (P && S ? sharedFaces(ctx, P, S) : []), [ctx, P?.id, S?.id, P?.geometryId, S?.geometryId, viewRev]); // eslint-disable-line react-hooks/exhaustive-deps
  const face = faces[Math.min(faceIdx, faces.length - 1)];
  const partnerFace = face && S ? ((S.meta?.cutFaces as CutFaceMeta[]).find((f) => f.key === face.key) ?? null) : null;
  const axis: Vec3 | null = face ? (axisMode === 'face' ? face.normal : normalFromAngles(tilt.tilt, tilt.az)) : null;
  const existing = P?.meta?.connectors as ConnectorMeta | undefined;
  // incastri già creati su questa coppia con gli stessi ruoli (perno sulla parte P)
  const editing = existing && existing.partner === S?.id && existing.role === 'A';
  const errors = validateParams(params);
  const isExt = params.shape === 'extension';
  // prolungamento: profilo dalla faccia di taglio della parte col perno, asse = normale della faccia
  const extData = useMemo(() => (isExt && face ? extensionProfile(face.positions, face.indices, face.normal) : null), [isExt, face?.key, P?.id, P?.geometryId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!isExt || !extData || !face) return;
    setParams((p) => ({ ...p, profile: extData.profile, profileZ: extData.profileZ, rotation: 0, mode: 'malefemale' }));
    setPlacements([{ point: extData.point, axis: face.normal }]);
  }, [isExt, extData]); // eslint-disable-line react-hooks/exhaustive-deps

  /** verifica d'ingombro con i BVH delle due parti (null se non disponibili) */
  const fitTestFor = () => {
    if (params.shape === 'extension') return null; // un solo prolungamento: verifica esatta alla creazione
    const oa = P ? ctx.viewer.getComponentObjects(P.id) : null, ob = S ? ctx.viewer.getComponentObjects(S.id) : null;
    return oa && ob && !errors.length ? makeFitTest(oa.bvh, ob.bvh, params) : null;
  };
  // incastri che (secondo la verifica rapida) escono dal pezzo
  const outside = useMemo(() => {
    const f = fitTestFor();
    return f ? placements.map((pl) => !f(pl.point, pl.axis)) : placements.map(() => false);
  }, [placements, params, P?.geometryId, S?.geometryId]); // eslint-disable-line react-hooks/exhaustive-deps
  // posizionamento automatico quando cambiano faccia o parametri d'ingombro
  const place = () => {
    if (!face || !axis || params.shape === 'extension') return;
    const fr = footprintRadius(params);
    const fitTest = fitTestFor();
    const r = autoLayout(face, axis, {
      fits: fitTest ? (p) => fitTest(p, axis) : undefined,
      count: autoCount ? 'auto' : count,
      direction: layoutDirection(layout, face.normal, P!.transform.rotation),
      minClearance: edge + fr,
      minSpacing: 2 * fr + 0.4,
      partnerFace: partnerFace ?? undefined,
    });
    setPlacements(r.points.map((p) => ({ point: p, axis })));
    if (autoCount) setCount(Math.max(1, r.count));
    setMsg(r.warnings.join(' ') || null);
  };
  // incastri esistenti: ruoli dal documento (perno su B → "maschio su B / femmina su A")
  useEffect(() => {
    const m = A?.meta?.connectors as ConnectorMeta | undefined;
    if (!A || !B || !m || m.partner !== B.id) return;
    if (m.params.mode === 'dowel') {
      if (m.role === 'B') setSwap((v) => !v);
    } else setReverse(m.role === 'B');
  }, [A?.id, B?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (editing && existing) {
      // incastri salvati prima della rastremazione: perni dritti (taper assente = 0)
      setParams({ ...existing.params, taper: existing.params.taper ?? 0, taperStart: existing.params.taperStart ?? 50 });
      setPlacements(existing.placements);
      setCount(existing.placements.length);
      setAutoCount(false);
      skipLayout.current = true; // i valori caricati non devono ricalcolare la disposizione salvata
    } else place();
  }, [face?.key, P?.id, S?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!relayoutAfterSync.current) return;
    relayoutAfterSync.current = false;
    place();
  }, [viewRev]); // eslint-disable-line react-hooks/exhaustive-deps
  // nuova disposizione quando cambiano numero, allineamento o ingombro (non per incastri già creati)
  const lastLayout = useRef('');
  useEffect(() => {
    const key = `${autoCount}|${autoCount ? '' : count}|${layout}|${edge}|${footprintRadius(params)}|${axisMode}|${tilt.tilt}|${tilt.az}`;
    // durante il trascinamento di una maniglia i perni restano dove sono
    if (dragging.current) lastLayout.current = key;
    else if (skipLayout.current) skipLayout.current = false;
    else if (lastLayout.current && lastLayout.current !== key) place();
    lastLayout.current = key;
  }, [autoCount, count, layout, edge, params, axisMode, tilt]); // eslint-disable-line react-hooks/exhaustive-deps

  // anteprima: perni (oro) e sedi (blu) sulla parte col perno; parte con la sede trasparente; vista esplosa
  useEffect(() => {
    if (!P || !S) return;
    // l'anteprima sta solo sulla parte col perno: dopo un cambio di ruolo va tolta dall'altra
    for (const k of ['connectors', 'connectorHandles']) ctx.viewer.setComponentOverlay(S.id, k, null);
    ctx.viewer.setComponentOverlay(P.id, 'connectors', placements.length && !errors.length ? pinPreview(params, placements) : null);
    ctx.viewer.setComponentOverlay(P.id, 'connectorHandles', placements.length && !errors.length && params.shape !== 'extension' ? handlesOverlay(params, placements, activeHandle) : null);
    const ob = ctx.viewer.getComponentObjects(S.id);
    // parte col perno sempre opaca (dopo "Inverti A / B" o il cambio di ruolo poteva restare trasparente)
    const oa0 = ctx.viewer.getComponentObjects(P.id);
    if (oa0) {
      const ma = oa0.mesh.material as MeshStandardMaterial;
      if (ma.transparent) {
        ma.transparent = false;
        ma.opacity = 1;
        ma.depthWrite = true;
        ma.needsUpdate = true;
      }
      oa0.group.position.set(...P.transform.position);
    }
    if (ob) {
      const m = ob.mesh.material as MeshStandardMaterial;
      m.transparent = ghostB;
      m.opacity = ghostB ? 0.35 : 1;
      m.depthWrite = !ghostB;
      m.needsUpdate = true;
      const oa = ctx.viewer.getComponentObjects(P.id);
      if (oa && axis && face) {
        // spostamento lungo l'asse (spazio mondo) senza modificare il documento
        const base = new Vector3(...S.transform.position);
        const dir = new Vector3(...axis).transformDirection(oa.group.matrixWorld);
        ob.group.position.copy(base).addScaledVector(dir, explode);
        ob.group.updateMatrixWorld(true);
      }
    }
  }, [ctx, P?.id, S?.id, placements, params, ghostB, explode, viewRev, activeHandle]); // eslint-disable-line react-hooks/exhaustive-deps

  // etichette "A · perno" / "B · sede" (o viceversa) nella scena: seguono ruoli, "Inverti A / B" e vista esplosa
  useEffect(() => {
    if (!P || !S) return;
    for (const c of components) if (c.id !== P.id && c.id !== S.id) ctx.viewer.setComponentOverlay(c.id, 'connectorLabel', null);
    const dowel = params.mode === 'dowel';
    ctx.viewer.setComponentOverlay(P.id, 'connectorLabel', partLabel(ctx, P.id, S.id, `${pinL} · ${dowel ? 'sede' : 'perno'}`, dowel ? '#2f6fd6' : '#b8901e'));
    ctx.viewer.setComponentOverlay(S.id, 'connectorLabel', partLabel(ctx, S.id, P.id, `${sockL} · sede`, '#2f6fd6'));
  }, [ctx, P?.id, S?.id, P?.geometryId, S?.geometryId, viewRev, params.mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // maniglie: trascinandole si allarga o restringe la sezione dei perni in tempo reale
  useEffect(() => {
    if (clickMode || moveIdx !== null || !P) return;
    const el = () => ctx.viewer.renderer.domElement;
    const frameWorld = (i: number) => {
      const oa = ctx.viewer.getComponentObjects(P.id);
      const { params: p, placements: pls } = live.current;
      if (!oa || !pls[i]) return null;
      oa.group.updateMatrixWorld(true);
      return new Matrix4().multiplyMatrices(oa.group.matrixWorld, connectorFrame(pls[i], p.rotation));
    };
    const hovered = (e: PointerEvent): WidthHandle | null => {
      const oa = ctx.viewer.getComponentObjects(P.id);
      const { params: p, placements: pls } = live.current;
      if (!oa || !pls.length || validateParams(p).length || p.shape === 'extension') return null;
      const r = el().getBoundingClientRect();
      const m = new Vector2(e.clientX - r.left, e.clientY - r.top);
      let best: WidthHandle | null = null, bestD = 12; // px
      for (const h of widthHandles(p, pls)) {
        const d = ctx.viewer.toScreen(h.local.clone().applyMatrix4(oa.group.matrixWorld)).distanceTo(m);
        if (d < bestD) (bestD = d), (best = h);
      }
      return best;
    };
    let hover: WidthHandle | null = null;
    const same = (a: WidthHandle | null, b: WidthHandle | null) => a === b || (!!a && !!b && a.index === b.index && a.axis === b.axis);
    const setHover = (h: WidthHandle | null, force = false) => {
      if (!force && same(h, hover)) return;
      hover = h;
      ctx.viewer.setToolMouse(!!h); // sopra una maniglia il tasto sinistro non ruota la vista
      el().style.cursor = h ? 'ew-resize' : '';
      setActiveHandle(h);
    };
    ctx.viewer.pointerHandler = {
      down: (e) => {
        if (e.button !== 0) return false;
        const h = hovered(e);
        if (!h) return false;
        dragging.current = h;
        setActiveHandle(h);
        return true;
      },
      move: (e) => {
        const h = dragging.current;
        if (!h) return setHover(hovered(e));
        const M = frameWorld(h.index);
        if (!M) return;
        const { params: p } = live.current;
        // punto della retta radiale (sistema dell'incastro) più vicino al raggio del cursore
        const ray = ctx.viewer.rayFromClient(e.clientX, e.clientY).applyMatrix4(M.clone().invert());
        const u = h.axis === 'x' ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
        const w0 = ray.origin.clone().sub(new Vector3(0, 0, HANDLE_Z(p)));
        const b = ray.direction.dot(u), dd = ray.direction.dot(w0), ee = u.dot(w0);
        const den = 1 - b * b;
        if (den < 1e-4) return; // raggio parallelo alla retta: nessuna misura affidabile
        const t = Math.abs((ee - b * dd) / den);
        const size = Math.max(0.5, Math.round((2 * t) / 0.05) * 0.05);
        setParams((q) => {
          if (h.axis === 'y') return q.depth === size ? q : { ...q, depth: size };
          if (q.shape === 'rect') return q.width === size ? q : { ...q, width: size };
          if (q.diameter === size) return q;
          // cono: la punta segue in proporzione
          return { ...q, diameter: size, tipDiameter: q.shape === 'cone' ? Math.round(((q.tipDiameter * size) / q.diameter) * 100) / 100 : q.tipDiameter };
        });
      },
      up: (e) => {
        dragging.current = null;
        setHover(hovered(e), true);
      },
    };
    return () => {
      dragging.current = null;
      ctx.viewer.pointerHandler = null;
      ctx.viewer.setToolMouse(false);
      el().style.cursor = '';
      setActiveHandle(null);
    };
  }, [clickMode, moveIdx, ctx, P?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // click sulla faccia di taglio della parte col perno (con l'altra nascosta) per aggiungere un incastro
  const picking = clickMode || moveIdx !== null;
  useEffect(() => {
    if (!picking || !P || !face || !axis) return;
    const ob = S ? ctx.viewer.getComponentObjects(S.id) : null;
    if (ob) ob.group.visible = false;
    ctx.viewer.setToolMouse(true);
    ctx.viewer.pointerHandler = {
      down: (e) => {
        if (e.button !== 0) return false;
        const h = ctx.viewer.pick(e.clientX, e.clientY, P.id);
        if (!h) return true;
        const p: Vec3 = [h.localPoint.x, h.localPoint.y, h.localPoint.z];
        const clr = clearanceAt(face, axis, p);
        if (clr <= 0) setMsg(`Il punto non è sulla faccia di taglio: fai clic sulla superficie tagliata della parte ${pinL}.`);
        else {
          if (clr < edge + footprintRadius(params)) setMsg(`Attenzione: incastro a ${fmt(clr)} mm dal bordo (richiesti ${fmt(edge + footprintRadius(params))}). La verifica lo rifiuterà se la sede esce dalla parte.`);
          else setMsg(null);
          const f = fitTestFor();
          if (f && !f(p, axis)) setMsg('In questo punto la sede o la radice del perno escono dal pezzo (parete sottile o superficie curva): scegli un punto più interno o riduci altezza/diametro.');
          const mi = moveRef.current;
          if (mi !== null) {
            setPlacements((ps) => ps.map((x, j) => (j === mi ? { ...x, point: p } : x)));
            setMoveIdx(null);
          } else setPlacements((ps) => [...ps, { point: p, axis }]);
        }
        return true;
      },
    };
    return () => {
      ctx.viewer.pointerHandler = null;
      ctx.viewer.setToolMouse(false);
      if (ob) ob.group.visible = true;
    };
  }, [picking, ctx, P?.id, S?.id, face?.key, axis?.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  // coppia cambiata o persa (selezione diversa): via le anteprime e ripristino del viewer
  useEffect(() => {
    if (!P || !S) return;
    const ids = [P.id, S.id];
    return () => {
      for (const id of ids) for (const k of ['connectors', 'connectorHandles', 'connectorLabel']) ctx.viewer.setComponentOverlay(id, k, null);
      ctx.models.refreshViewer();
    };
  }, [ctx, P?.id, S?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // uscita: ripristina il viewer dal documento
  useEffect(
    () => () => {
      for (const c of components) for (const k of ['connectors', 'connectorHandles', 'connectorLabel']) ctx.viewer.setComponentOverlay(c.id, k, null);
      ctx.models.refreshViewer();
    },
    [ctx], // eslint-disable-line react-hooks/exhaustive-deps
  );

  if (pair.length !== 2) return <p className="hint">Seleziona una parte tagliata (la parte compagna viene trovata da sola) oppure le due parti da collegare con Shift/⌘+click.</p>;
  if (!faces.length) return <p className="hint">Le due parti selezionate non condividono una faccia di taglio. Seleziona due parti ottenute dallo stesso taglio (planare o lungo la superficie).</p>;

  const set = <K extends keyof ConnectorParams>(k: K, v: ConnectorParams[K]) => setParams((p) => ({ ...p, [k]: v }));
  /** copia dell'incastro i accanto all'originale (a 2 ingombri + 1 mm), nella prima direzione libera sulla faccia */
  const duplicate = (i: number) => {
    const pl = placements[i];
    if (!pl || !face) return;
    const a = new Vector3(...pl.axis).normalize();
    const u = new Vector3().crossVectors(a, Math.abs(a.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0)).normalize();
    const v = new Vector3().crossVectors(a, u);
    const step = 2 * footprintRadius(params) + 1;
    const need = edge + footprintRadius(params);
    const fit = fitTestFor();
    let best: { p: Vec3; score: number } | null = null;
    for (let k = 0; k < 8; k++) {
      const t = (k * Math.PI) / 4;
      const q = new Vector3(...pl.point).addScaledVector(u, step * Math.cos(t)).addScaledVector(v, step * Math.sin(t));
      const p: Vec3 = [q.x, q.y, q.z];
      const clr = clearanceAt(face, pl.axis, p);
      if (clr <= 0) continue;
      // preferenza: dentro il bordo richiesto, sede che non esce, lontano dagli altri incastri
      const far = Math.min(...placements.map((o) => Math.hypot(o.point[0] - p[0], o.point[1] - p[1], o.point[2] - p[2])));
      const score = (clr >= need ? 2 : 0) + (!fit || fit(p, pl.axis) ? 4 : 0) + Math.min(1, far / step);
      if (!best || score > best.score) best = { p, score };
    }
    if (!best) return setMsg('Non c\'è spazio sulla faccia accanto a questo incastro: usa "Sposta" o riduci le dimensioni.');
    setMsg(best.score < 6 ? 'Copia aggiunta, ma vicino al bordo o in un punto dove la sede esce: controllala e usa "Sposta" se serve.' : null);
    const p = best.p;
    setPlacements((ps) => [...ps.slice(0, i + 1), { ...pl, point: p }, ...ps.slice(i + 1)]);
  };
  const apply = async () => {
    if (!P || !S) return;
    setResult(null);
    const r = await ctx.models.applyConnectors(P.id, S.id, placements, params);
    if (r) {
      setNotice(null);
      setResult(r.data as unknown as ConnectorData);
      setExplode(0);
      setMsg(null);
    } else setMsg(ctx.models.lastError);
  };
  const num = (label: string, k: keyof ConnectorParams, step = 0.1, min = 0) => (
    <>
      <span>{label}</span>
      <NumberField value={params[k] as number} step={step} min={min} onCommit={(v) => set(k, v as never)} />
    </>
  );

  return (
    <div className="tool-options">
      <div className="info-line">
        <b>A</b> ({params.mode !== 'dowel' && pinL === 'A' ? 'perno' : 'sede'}): {A!.name}
        <br />
        <b>B</b> ({params.mode !== 'dowel' && pinL === 'B' ? 'perno' : 'sede'}): {B!.name}
      </div>
      <div className="btn-row">
        <button onClick={() => setSwap(!swap)}>Inverti A / B</button>
        {faces.length > 1 && (
          <select value={faceIdx} onChange={(e) => setFaceIdx(Number(e.target.value))}>
            {faces.map((f, i) => (
              <option key={f.key} value={i}>
                Faccia {i + 1} · {fmt(f.area, 0)} mm²
              </option>
            ))}
          </select>
        )}
      </div>
      {single && partner && <p className="hint">Parte compagna trovata automaticamente dalla faccia di taglio.</p>}
      <p className="hint">
        Faccia di taglio comune: {fmt(face!.area, 1)} mm² · perni perpendicolari alla faccia
        {face && axisMode === 'face' ? ` (${axisLabel(face.normal, P!.transform.rotation)})` : ''}.
      </p>
      <h3>Tipo</h3>
      <div className="xform-grid two">
        <span>Forma</span>
        <select
          value={params.shape}
          onChange={(e) => {
            const v = e.target.value as ConnectorParams['shape'];
            if (v === 'extension' && A && B) {
              // il perno va sul pezzo tagliato più piccolo (es. l'occhio), che si prolunga nell'altro
              const vol = (c: ComponentDoc) => geomInfo[c.geometryId]?.stats.volume ?? 0;
              const rev = vol(A) > vol(B);
              // incastri già creati con il perno sull'altra parte: si eliminano (annullabile)
              const m = A.meta?.connectors as ConnectorMeta | undefined;
              if (m && m.partner === B.id && rev !== reverse) {
                ctx.models.removeConnectors(A.id);
                setResult(null);
                setNotice('Gli incastri creati prima sono stati eliminati: controlla il prolungamento e premi "Crea incastri" (Annulla li ripristina).');
              }
              setReverse(rev);
              setParams((p) => ({ ...p, shape: v, mode: 'malefemale', height: p.shape === 'extension' ? p.height : 3, inset: p.inset ?? 0.4 }));
            } else {
              // uscendo dal prolungamento la nuova disposizione parte dall'effetto sull'ingombro
              setParams((p) => ({ ...p, shape: v, profile: undefined, profileZ: undefined }));
            }
          }}
        >
          <option value="cylinder">perno cilindrico</option>
          <option value="cone">perno conico</option>
          <option value="rect">perno rettangolare</option>
          <option value="dkey">perno a D (non ruota)</option>
          <option value="lkey">perno a L (non ruota)</option>
          <option value="polygon">personalizzato (poligono)</option>
          <option value="extension">prolungamento del pezzo tagliato</option>
        </select>
        <span>Incastro</span>
        <select
          value={params.mode === 'dowel' ? 'dowel' : reverse ? 'malefemaleB' : 'malefemale'}
          onChange={(e) => {
            const v = e.target.value;
            // incastri già creati su questa coppia: si eliminano (annullabile) e si ripropongono i
            // perni con il nuovo tipo, mantenendo le dimensioni impostate
            const m = A?.meta?.connectors as ConnectorMeta | undefined;
            if (A && B && m && m.partner === B.id) {
              ctx.models.removeConnectors(A.id);
              relayoutAfterSync.current = true;
              setResult(null);
              setNotice('Gli incastri creati prima sono stati eliminati: controlla i nuovi perni e premi "Crea incastri" (Annulla li ripristina).');
            } else setNotice(null);
            setReverse(v === 'malefemaleB');
            set('mode', v === 'dowel' ? 'dowel' : 'malefemale');
          }}
        >
          <option value="malefemale">maschio su A / femmina su B</option>
          <option value="malefemaleB">maschio su B / femmina su A</option>
          {!isExt && <option value="dowel">perno separato (sedi su A e B)</option>}
        </select>
      </div>
      <h3>Dimensioni (mm)</h3>
      {isExt && (
        <p className="hint">
          Il pezzo {pinL} si prolunga dentro {sockL} con la forma del suo contorno sulla faccia di taglio{extData ? '' : ' (contorno non disponibile)'}; la sede in {sockL} ha la stessa forma con il gioco.
        </p>
      )}
      <div className="xform-grid two">
        {isExt ? (
          <>
            <span title="Lunghezza del prolungamento oltre il punto più profondo della faccia di taglio">Lunghezza oltre il taglio</span>
            <NumberField value={params.height} step={0.5} min={0.1} onCommit={(v) => set('height', v)} />
            <span title="Il prolungamento è più stretto del contorno di questa misura: resta un bordo d'appoggio">Rientro dal bordo</span>
            <NumberField value={params.inset ?? 0} step={0.1} min={0} onCommit={(v) => set('inset', v)} />
          </>
        ) : params.shape === 'rect' ? (
          <>
            {num('Larghezza', 'width')}
            {num('Profondità sezione', 'depth')}
          </>
        ) : (
          num(params.shape === 'cone' ? 'Diametro base' : params.shape === 'lkey' ? 'Lato della L' : 'Diametro', 'diameter')
        )}
        {params.shape === 'cone' && num('Diametro punta', 'tipDiameter')}
        {params.shape === 'polygon' && num('Lati', 'sides', 1, 3)}
        {!isExt && num(`Altezza (in ${sockL})`, 'height')}
        {!isExt && num(params.mode === 'dowel' ? `Profondità in ${pinL}` : `Radice in ${pinL}`, 'baseDepth')}
        {!isExt && num('Smusso', 'chamfer', 0.05)}
        {params.shape !== 'cone' && (
          <>
            <span title="Riduzione della sezione in punta: il perno è pieno alla base e si restringe verso la fine dell'altezza">Restringimento in punta (%)</span>
            <NumberField value={params.taper ?? 0} step={5} min={0} max={60} decimals={0} onCommit={(v) => set('taper', v)} />
            {(params.taper ?? 0) > 0 && (
              <>
                <span title="Quota da cui il perno inizia a restringersi, in % dell'altezza nella sede">Inizio restringimento (% altezza)</span>
                <NumberField value={params.taperStart ?? 50} step={10} min={0} max={95} decimals={0} onCommit={(v) => set('taperStart', v)} />
              </>
            )}
          </>
        )}
        {(params.shape === 'rect' || params.shape === 'polygon' || params.shape === 'dkey' || params.shape === 'lkey') && num('Rotazione (°)', 'rotation', 15, -360)}
      </div>
      {!isExt && <p className="hint">Trascina le maniglie arancioni sui perni per allargarli o restringerli.</p>}
      <h3>Tolleranze (mm)</h3>
      <div className="xform-grid two">
        {num('Gioco radiale', 'tolerance', 0.05)}
        {num('Gioco in profondità', 'depthTolerance', 0.05)}
      </div>
      <div className="btn-row">
        <button onClick={() => setParams((p) => ({ ...p, tolerance: 0.1, depthTolerance: 0.2 }))} title="Valori iniziali indicativi: verificali con la tua resina e stampante">
          Suggerimento resina
        </button>
        <button onClick={() => setParams((p) => ({ ...p, tolerance: 0.2, depthTolerance: 0.4 }))} title="Valori iniziali indicativi: verificali con il tuo materiale e ugello">
          Suggerimento FDM
        </button>
      </div>
      <p className="hint">La sede nella femmina è più larga del perno del gioco radiale (e più profonda del gioco in profondità), anche nel tratto che si restringe. Nessun valore è imposto: i suggerimenti impostano solo valori di partenza modificabili.</p>
      {!isExt && (<>
      <h3>Posizione e orientamento</h3>
      <div className="xform-grid two">
        <span>Numero</span>
        <div className="inline-fields">
          <label className="check small" title="In base alla lunghezza utile della faccia (1–3)">
            <input type="checkbox" checked={autoCount} onChange={(e) => setAutoCount(e.target.checked)} /> auto
          </label>
          {!autoCount && <NumberField value={count} step={1} min={1} max={20} decimals={0} onCommit={setCount} />}
          {autoCount && <span>{placements.length}</span>}
        </div>
        <span>Allineamento</span>
        <select value={layout} onChange={(e) => setLayout(e.target.value as typeof layout)}>
          <option value="auto">lungo il lato più lungo della faccia</option>
          <option value="horizontal">orizzontale (affiancati)</option>
          <option value="vertical">verticale (uno sopra l'altro)</option>
        </select>
        <span>Distanza dai bordi</span>
        <NumberField value={edge} step={0.5} min={0} onCommit={setEdge} />
        <span>Asse</span>
        <select value={axisMode} onChange={(e) => setAxisMode(e.target.value as 'face' | 'custom')}>
          <option value="face">normale della faccia di taglio</option>
          <option value="custom">personalizzato</option>
        </select>
        {axisMode === 'custom' && (
          <>
            <span>Inclinazione (°)</span>
            <NumberField value={tilt.tilt} step={5} min={0} max={180} onCommit={(v) => setTilt({ ...tilt, tilt: v })} />
            <span>Direzione (°)</span>
            <NumberField value={tilt.az} step={15} onCommit={(v) => setTilt({ ...tilt, az: v })} />
          </>
        )}
      </div>
      <div className="btn-row">
        <button onClick={place} disabled={!!errors.length}>
          Posiziona automaticamente
        </button>
        <button className={clickMode ? 'on-btn' : ''} onClick={() => setClickMode(!clickMode)} title={`Nasconde ${sockL}: fai clic sulla faccia tagliata di ${pinL}`}>
          {clickMode ? 'Fine aggiunta' : 'Aggiungi con clic'}
        </button>
        <button onClick={() => setPlacements([])} disabled={!placements.length}>
          Svuota
        </button>
      </div>
      </>)}
      {!isExt && placements.map((pl, i) => (
        <div key={i} className="saved-path">
          <span>
            #{i + 1} · {pl.point.map((v) => fmt(v, 1)).join(', ')} · bordo {fmt(face ? clearanceAt(face, pl.axis, pl.point) : 0)} mm
            {outside[i] && <span className="warn"> · la sede esce dal pezzo: spostalo o riduci le dimensioni</span>}
          </span>
          <button className="btn" onClick={() => duplicate(i)} title="Aggiunge una copia accanto, sulla faccia di taglio">
            Duplica
          </button>
          <button className={moveIdx === i ? 'btn on-btn' : 'btn'} onClick={() => setMoveIdx(moveIdx === i ? null : i)} title={`Fai clic sulla faccia tagliata di ${pinL} dove vuoi spostarlo`}>
            {moveIdx === i ? 'Clic sulla faccia…' : 'Sposta'}
          </button>
          <button className="btn" onClick={() => { setMoveIdx(null); setPlacements((ps) => ps.filter((_, j) => j !== i)); }}>
            Rimuovi
          </button>
        </div>
      ))}
      <h3>Anteprima</h3>
      <label className="check small">
        <input type="checkbox" checked={ghostB} onChange={(e) => setGhostB(e.target.checked)} /> parte {sockL} trasparente
      </label>
      <label className="field">
        Vista esplosa: {fmt(explode, 1)} mm
        <input type="range" min={0} max={Math.max(10, params.height * 4)} step={0.1} value={explode} onChange={(e) => setExplode(Number(e.target.value))} />
      </label>
      {errors.length > 0 && <div className="verdict-box bad">{errors.join(' ')}</div>}
      {notice && <div className="verdict-box unk">{notice}</div>}
      {msg && <div className="verdict-box unk">{msg}</div>}
      <div className="btn-row">
        <button className="btn primary" disabled={busy || !placements.length || !!errors.length} onClick={apply}>
          {editing ? 'Aggiorna incastri' : 'Crea incastri'} ({placements.length})
        </button>
        {existing && (
          <button disabled={busy} onClick={() => ctx.models.removeConnectors(P!.id)}>
            Elimina incastri
          </button>
        )}
      </div>
      {result && (
        <div className="repair-result">
          <h3>Risultato verificato</h3>
          <div className="verdict-box ok">
            {result.checks.length} incastri creati{result.dowelCount ? ` e ${result.dowelCount} perni separati` : ''}: sedi interne alle parti, nessuna interferenza nell'assemblaggio.
          </div>
          <ul className="steps">
            <li>{pinL}: {fmt(result.volumes.aBefore)} → {fmt(result.volumes.aAfter)} mm³</li>
            <li>{sockL}: {fmt(result.volumes.bBefore)} → {fmt(result.volumes.bAfter)} mm³</li>
            {result.checks.map((c) => (
              <li key={c.index}>
                Incastro {c.index + 1}: interferenza {c.interference.toExponential(1)} mm³, sede nel vuoto {fmt(Math.max(c.holeOutsideA, c.holeOutsideB), 3)} mm³
              </li>
            ))}
            {result.checks.length > 1 && <li>Distanza minima tra i centri {fmt(result.spacing.minDistance)} mm (richiesta {fmt(result.spacing.required)})</li>}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Direzione dell'asse in parole (spazio mondo): orizzontale X/Y, verticale, inclinato. */
function axisLabel(normal: Vec3, rotationDeg: Vec3): string {
  const q = new Quaternion().setFromEuler(new Euler(...(rotationDeg.map((d) => (d * Math.PI) / 180) as [number, number, number]), 'XYZ'));
  const w = new Vector3(...normal).applyQuaternion(q).normalize();
  const ax = [Math.abs(w.x), Math.abs(w.y), Math.abs(w.z)];
  const m = Math.max(...ax);
  if (m < 0.95) return 'asse inclinato';
  return ax[2] === m ? 'asse verticale, Z' : `asse orizzontale, ${ax[0] === m ? 'X' : 'Y'}`;
}

registerTool({
  id: 'connectors',
  label: 'Incastri',
  hint: 'Seleziona una parte tagliata: la parte compagna, la faccia di taglio e una disposizione di perni vengono proposte automaticamente. Tolleranze a scelta.',
  icon: IconPin,
  Panel: ConnectorPanel,
});
