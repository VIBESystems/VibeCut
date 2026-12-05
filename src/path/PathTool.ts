import {
  BufferAttribute,
  BufferGeometry,
  Color,
  FrontSide,
  InstancedMesh,
  Line,
  LineBasicMaterial,
  Matrix4,
  MeshBasicMaterial,
  Raycaster,
  SphereGeometry,
  Vector2,
  Vector3,
} from 'three';
import type { SurfacePoint } from '../engine/types';
import type { Group, Mesh, PerspectiveCamera, WebGLRenderer } from 'three';
import type { MeshBVH } from 'three-mesh-bvh';
import { densifyPath, resamplePath, smoothPath } from './pathOps';
import type { SurfaceQuery } from './surfaceQuery';

/** Ciò che lo strumento richiede al visualizzatore che lo ospita. */
export interface PathHost {
  readonly renderer: WebGLRenderer;
  readonly camera: PerspectiveCamera;
  readonly overlay: Group;
  readonly bvh: MeshBVH | null;
  readonly model: Mesh | null;
  readonly radius: number;
  setToolMouse(toolActive: boolean): void;
}

export type PathMode = 'navigate' | 'draw' | 'edit';

interface Snapshot {
  points: SurfacePoint[];
  closed: boolean;
}

/**
 * Strumento di disegno sulla superficie.
 *
 * - Disegno: click = punto singolo; click+trascina = tracciato a mano libera.
 *   Ogni punto è ottenuto con raycast sul BVH del modello → coordinate 3D +
 *   indice della faccia. Click vicino al primo punto (≥3 punti) chiude il percorso.
 * - Modifica: trascina un punto per spostarlo SULLA superficie; Alt+click lo
 *   elimina; click sulla superficie lontano dai punti inserisce un punto nel
 *   tratto più vicino.
 * - Annulla/Ripeti (Ctrl+Z / Ctrl+Shift+Z), levigatura, ricampionamento.
 *
 * L'anteprima mostra il percorso DENSIFICATO (proiettato sulla superficie), cioè
 * esattamente ciò che viene inviato al motore di taglio.
 */
export class PathTool {
  points: SurfacePoint[] = [];
  closed = false;
  mode: PathMode = 'navigate';
  onChange: (() => void) | null = null;
  private undoStack: Snapshot[] = [];
  private redoStack: Snapshot[] = [];
  private raycaster = new Raycaster();
  private drawing = false;
  private dragIndex = -1;
  private lastScreen = new Vector2();
  private dense: SurfacePoint[] = [];
  private lineVisible: Line;
  private lineHidden: Line;
  private markers: InstancedMesh;
  private maxMarkers = 4096;
  private disposers: (() => void)[] = [];

  constructor(private viewer: PathHost, private query: SurfaceQuery) {
    const mkLine = (opts: ConstructorParameters<typeof LineBasicMaterial>[0]) => {
      const l = new Line(new BufferGeometry(), new LineBasicMaterial(opts));
      l.frustumCulled = false;
      viewer.overlay.add(l);
      return l;
    };
    this.lineVisible = mkLine({ color: 0xffa31a });
    this.lineHidden = mkLine({ color: 0xffa31a, depthTest: false, transparent: true, opacity: 0.25 });
    this.lineHidden.renderOrder = 5;
    const r = viewer.radius * 0.012;
    this.markers = new InstancedMesh(new SphereGeometry(r, 10, 8), new MeshBasicMaterial({ color: 0xffffff }), this.maxMarkers);
    this.markers.count = 0;
    this.markers.frustumCulled = false;
    viewer.overlay.add(this.markers);
    const el = viewer.renderer.domElement;
    const on = <K extends keyof HTMLElementEventMap>(t: K, fn: (e: HTMLElementEventMap[K]) => void) => {
      el.addEventListener(t, fn);
      this.disposers.push(() => el.removeEventListener(t, fn));
    };
    on('pointerdown', (e) => this.pointerDown(e));
    on('pointermove', (e) => this.pointerMove(e));
    on('pointerup', () => this.pointerUp());
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.redo();
        else this.undo();
      }
    };
    window.addEventListener('keydown', key);
    this.disposers.push(() => window.removeEventListener('keydown', key));
  }

  setMode(m: PathMode) {
    this.mode = m;
    this.viewer.setToolMouse(m !== 'navigate');
    this.onChange?.();
  }

  // --- storia
  private snapshot() {
    this.undoStack.push({ points: this.points.slice(), closed: this.closed });
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
  }
  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }
  undo() {
    const s = this.undoStack.pop();
    if (!s) return;
    this.redoStack.push({ points: this.points, closed: this.closed });
    this.points = s.points;
    this.closed = s.closed;
    this.update();
  }
  redo() {
    const s = this.redoStack.pop();
    if (!s) return;
    this.undoStack.push({ points: this.points, closed: this.closed });
    this.points = s.points;
    this.closed = s.closed;
    this.update();
  }

  // --- comandi
  setPoints(points: SurfacePoint[], closed: boolean) {
    this.snapshot();
    this.points = points.slice();
    this.closed = closed;
    this.update();
  }
  clear() {
    if (!this.points.length) return;
    this.snapshot();
    this.points = [];
    this.closed = false;
    this.update();
  }
  removeLast() {
    if (!this.points.length) return;
    this.snapshot();
    if (this.closed) this.closed = false;
    else this.points = this.points.slice(0, -1);
    this.update();
  }
  close() {
    if (this.points.length < 3 || this.closed) return;
    this.snapshot();
    this.closed = true;
    this.update();
  }
  reopen() {
    if (!this.closed) return;
    this.snapshot();
    this.closed = false;
    this.update();
  }
  smooth(iterations = 4) {
    if (this.points.length < 3) return;
    this.snapshot();
    this.points = smoothPath(this.points, this.closed, this.query, iterations);
    this.update();
  }
  resample(spacing = this.query.meanEdgeLength * 4) {
    if (this.points.length < 2) return;
    this.snapshot();
    this.points = resamplePath(this.points, this.closed, this.query, spacing);
    this.update();
  }

  /** Percorso densificato da inviare al motore. */
  getDensePath(): SurfacePoint[] {
    return this.dense;
  }

  get length(): number {
    let L = 0;
    const d = this.dense;
    for (let i = 1; i < d.length; i++) L += dist(d[i - 1].position, d[i].position);
    if (this.closed && d.length > 2) L += dist(d[d.length - 1].position, d[0].position);
    return L;
  }

  setVisible(v: boolean) {
    this.lineVisible.visible = v;
    this.lineHidden.visible = v;
    this.markers.visible = v;
  }

  // --- interazione
  private ndc(e: PointerEvent): Vector2 {
    const r = this.viewer.renderer.domElement.getBoundingClientRect();
    return new Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  private pick(e: PointerEvent): SurfacePoint | null {
    const bvh = this.viewer.bvh;
    if (!bvh) return null;
    this.raycaster.setFromCamera(this.ndc(e), this.viewer.camera);
    const hit = bvh.raycastFirst(this.raycaster.ray, FrontSide);
    if (!hit || hit.faceIndex == null) return null;
    return { position: [hit.point.x, hit.point.y, hit.point.z], faceIndex: hit.faceIndex };
  }

  private toScreen(p: [number, number, number]): Vector2 {
    const v = new Vector3(p[0], p[1], p[2]).project(this.viewer.camera);
    const r = this.viewer.renderer.domElement.getBoundingClientRect();
    return new Vector2(((v.x + 1) / 2) * r.width, ((1 - v.y) / 2) * r.height);
  }

  private screenPos(e: PointerEvent): Vector2 {
    const r = this.viewer.renderer.domElement.getBoundingClientRect();
    return new Vector2(e.clientX - r.left, e.clientY - r.top);
  }

  private nearestPoint(e: PointerEvent, maxPx = 12): number {
    const s = this.screenPos(e);
    let best = -1;
    let bd = maxPx;
    this.points.forEach((p, i) => {
      const d = this.toScreen(p.position).distanceTo(s);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  }

  private pointerDown(e: PointerEvent) {
    if (e.button !== 0 || this.mode === 'navigate') return;
    if (this.mode === 'draw') {
      if (this.closed) return;
      if (this.points.length >= 3 && this.nearestPoint(e) === 0) {
        this.close();
        return;
      }
      const hit = this.pick(e);
      if (!hit) return;
      this.snapshot();
      this.points = [...this.points, hit];
      this.drawing = true;
      this.lastScreen = this.screenPos(e);
      this.update();
      return;
    }
    // modifica
    const idx = this.nearestPoint(e);
    if (idx >= 0) {
      this.snapshot();
      if (e.altKey) {
        this.points = this.points.filter((_, i) => i !== idx);
        if (this.points.length < 3) this.closed = false;
        this.update();
        return;
      }
      this.dragIndex = idx;
      return;
    }
    const hit = this.pick(e);
    if (!hit || this.points.length < 2) return;
    // inserisci nel tratto più vicino (in 3D)
    let bestSeg = 0;
    let bd = Infinity;
    const n = this.points.length;
    const segs = this.closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const d = distToSegment(hit.position, this.points[i].position, this.points[(i + 1) % n].position);
      if (d < bd) {
        bd = d;
        bestSeg = i;
      }
    }
    this.snapshot();
    const pts = this.points.slice();
    pts.splice(bestSeg + 1, 0, hit);
    this.points = pts;
    this.update();
  }

  private pointerMove(e: PointerEvent) {
    if (this.drawing) {
      const s = this.screenPos(e);
      if (s.distanceTo(this.lastScreen) < 8) return;
      const hit = this.pick(e);
      if (!hit) return;
      this.lastScreen = s;
      this.points = [...this.points, hit];
      this.update();
    } else if (this.dragIndex >= 0) {
      const hit = this.pick(e);
      if (!hit) return;
      const pts = this.points.slice();
      pts[this.dragIndex] = hit;
      this.points = pts;
      this.update();
    }
  }

  private pointerUp() {
    this.drawing = false;
    this.dragIndex = -1;
  }

  // --- rendering
  update() {
    this.dense = this.points.length >= 2 ? densifyPath(this.points, this.closed, this.query) : this.points.slice();
    const geo = this.viewer.model?.geometry;
    const off = this.viewer.radius * 0.003;
    const pts: number[] = [];
    const normalAt = (f: number) => {
      if (!geo) return [0, 0, 0];
      const pos = geo.getAttribute('position');
      const idx = geo.getIndex()!;
      const a = idx.getX(3 * f), b = idx.getX(3 * f + 1), c = idx.getX(3 * f + 2);
      const A = new Vector3().fromBufferAttribute(pos, a);
      const B = new Vector3().fromBufferAttribute(pos, b).sub(A);
      const C = new Vector3().fromBufferAttribute(pos, c).sub(A);
      const nrm = B.cross(C).normalize();
      return [nrm.x, nrm.y, nrm.z];
    };
    const seq = this.closed && this.dense.length > 2 ? [...this.dense, this.dense[0]] : this.dense;
    for (const p of seq) {
      const nn = normalAt(p.faceIndex);
      pts.push(p.position[0] + nn[0] * off, p.position[1] + nn[1] * off, p.position[2] + nn[2] * off);
    }
    for (const l of [this.lineVisible, this.lineHidden]) {
      l.geometry.dispose();
      l.geometry = new BufferGeometry();
      l.geometry.setAttribute('position', new BufferAttribute(new Float32Array(pts), 3));
    }
    const m = new Matrix4();
    const count = Math.min(this.points.length, this.maxMarkers);
    for (let i = 0; i < count; i++) {
      const p = this.points[i].position;
      m.makeTranslation(p[0], p[1], p[2]);
      this.markers.setMatrixAt(i, m);
      this.markers.setColorAt(i, new Color(i === 0 ? 0x4cff9a : this.closed ? 0xffa31a : 0xffffff));
    }
    this.markers.count = count;
    this.markers.instanceMatrix.needsUpdate = true;
    if (this.markers.instanceColor) this.markers.instanceColor.needsUpdate = true;
    this.onChange?.();
  }

  dispose() {
    for (const d of this.disposers) d();
    for (const o of [this.lineVisible, this.lineHidden, this.markers]) {
      this.viewer.overlay.remove(o);
      o.geometry.dispose();
    }
  }
}

function dist(a: [number, number, number], b: [number, number, number]) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function distToSegment(p: [number, number, number], a: [number, number, number], b: [number, number, number]) {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const L = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2] || 1;
  const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / L));
  return Math.hypot(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t);
}
