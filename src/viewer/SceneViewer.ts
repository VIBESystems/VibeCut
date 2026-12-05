import {
  AmbientLight,
  Box3,
  Box3Helper,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  Euler,
  FrontSide,
  GridHelper,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  MathUtils,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  MOUSE,
  PerspectiveCamera,
  Ray,
  Raycaster,
  Scene,
  Sphere,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Object3D,
  type Plane,
  type Side,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { MeshBVH } from 'three-mesh-bvh';
import { AxesGizmo } from './AxesGizmo';

export type ViewerDisplayMode = 'solid' | 'wireframe' | 'solid+wire';
export type TransformMode = 'translate' | 'rotate' | 'scale';

/** Buffer di una versione di geometria (calcolati nel worker). */
export interface GeometryBuffers {
  geometryId: string;
  /** versioni dipinte della stessa mesh condividono i buffer (stesso meshId) */
  meshId: string;
  /** null se la mesh `meshId` è già nel viewer */
  mesh: { positions: Float32Array; indices: Uint32Array; normals: Float32Array; edges: Uint32Array; bvhRoots: ArrayBuffer[] } | null;
  /** triangoli dipinti ordinati per colore + gruppi (colore = numero di filamento) */
  paint: { index: Uint32Array; groups: { color: number; start: number; count: number }[] } | null;
}

export interface ComponentView {
  id: string;
  geometryId: string;
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
  color: string;
  visible: boolean;
  opacity?: number;
}

interface GpuMesh {
  geo: BufferGeometry;
  wgeo: BufferGeometry;
  bvh: MeshBVH;
  localBox: Box3;
}

interface GpuGeometry extends GpuMesh {
  meshId: string;
  /** solo i triangoli dipinti (attributi condivisi con `geo`), un gruppo per filamento */
  paintGeo: BufferGeometry | null;
}

interface ComponentObject {
  id: string;
  geometryId: string;
  group: Group;
  solid: Mesh;
  wire: LineSegments;
  /** triangoli dipinti (sopra la mesh di base) */
  paint: Mesh | null;
  /** materiali per filamento (indice = numero del filamento) */
  paintMats: MeshStandardMaterial[];
  baseColor: Color;
  worldBox: Box3 | null;
}

/**
 * Visualizzatore 3D dell'applicazione.
 *
 * - Le GEOMETRIE (per `geometryId`) sono separate dai COMPONENTI: più componenti
 *   possono condividere la stessa geometria in GPU (duplicati, cronologia).
 *   Le geometrie non usate da nessun componente vengono rilasciate (`dispose`).
 * - Nessun calcolo proporzionale al modello sul thread UI: normali, spigoli e
 *   BVH arrivano dal worker; il BVH viene solo deserializzato.
 * - Z in alto, mm. Sinistro = rotazione, destro / Shift+sinistro = panoramica, rotella = zoom.
 * - Selezione per click (raycast sui BVH nello spazio locale di ogni componente).
 * - Gizmo di trasformazione (TransformControls) sul componente selezionato.
 */
export class SceneViewer {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera: PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly transformControls: TransformControls;
  /** gruppo per sovrapposizioni degli strumenti (piani di taglio, percorsi, incastri...) */
  readonly overlay = new Group();
  onPick: ((id: string | null, additive: boolean) => void) | null = null;
  onFps: ((fps: number) => void) | null = null;
  onTransformLive: ((id: string, t: Pick<ComponentView, 'position' | 'rotation' | 'scale'>) => void) | null = null;
  onTransformCommit: ((id: string, t: Pick<ComponentView, 'position' | 'rotation' | 'scale'>) => void) | null = null;
  /** se impostato, il click sinistro viene inoltrato allo strumento attivo invece che alla selezione */
  pointerHandler: { down?(e: PointerEvent): boolean; move?(e: PointerEvent): void; up?(e: PointerEvent): void } | null = null;

  private meshes = new Map<string, GpuMesh>();
  private geometries = new Map<string, GpuGeometry>();
  private filamentColors: string[] = [];
  private components = new Map<string, ComponentObject>();
  private content = new Group();
  private gizmo = new AxesGizmo();
  private grid: GridHelper | null = null;
  private boundsHelpers: Box3Helper[] = [];
  private display: ViewerDisplayMode = 'solid';
  private selection = new Set<string>();
  private showAxes = true;
  private showGrid = true;
  private showBounds = true;
  private xray = false;
  private raf = 0;
  private frames = 0;
  private fpsT = performance.now();
  private raycaster = new Raycaster();
  private down: { x: number; y: number; t: number; tool: boolean } | null = null;
  private resizeObs: ResizeObserver;
  private transformTarget: string | null = null;

  constructor(private container: HTMLElement) {
    this.renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.setClearColor(new Color(0x1b1e24));
    this.renderer.localClippingEnabled = true;
    this.renderer.domElement.className = 'viewer-canvas';
    container.appendChild(this.renderer.domElement);

    this.camera = new PerspectiveCamera(35, 1, 0.1, 10000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(200, -260, 180);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;
    this.controls.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN };

    this.transformControls = new TransformControls(this.camera, this.renderer.domElement);
    this.transformControls.setSize(0.9);
    this.transformControls.addEventListener('dragging-changed', (e) => {
      this.controls.enabled = !(e as unknown as { value: boolean }).value;
    });
    this.transformControls.addEventListener('objectChange', () => {
      const c = this.transformTarget ? this.components.get(this.transformTarget) : null;
      if (c) {
        c.worldBox = null;
        this.updateBoundsHelpers();
        this.onTransformLive?.(c.id, this.readTransform(c.group));
      }
    });
    this.transformControls.addEventListener('mouseUp', () => {
      const c = this.transformTarget ? this.components.get(this.transformTarget) : null;
      if (c) this.onTransformCommit?.(c.id, this.readTransform(c.group));
    });

    this.scene.add(new HemisphereLight(0xffffff, 0x3a3f4a, 1.25));
    this.scene.add(new AmbientLight(0xffffff, 0.2));
    const key = new DirectionalLight(0xffffff, 1.5);
    key.position.set(1, -1.2, 2);
    const fill = new DirectionalLight(0xffffff, 0.35);
    fill.position.set(-1.5, 1, -0.5);
    this.camera.add(key, fill);
    this.scene.add(this.camera, this.content, this.overlay, this.transformControls.getHelper());

    const el = this.renderer.domElement;
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerdown', this.onPointerDown);
    el.addEventListener('pointermove', this.onPointerMove);
    el.addEventListener('pointerup', this.onPointerUp);
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);
    this.resize();
    this.loop();
  }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    if (this.showAxes) this.gizmo.render(this.renderer, this.camera);
    this.frames++;
    const now = performance.now();
    if (now - this.fpsT >= 500) {
      this.onFps?.(Math.round((this.frames * 1000) / (now - this.fpsT)));
      this.frames = 0;
      this.fpsT = now;
    }
  };

  private resize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // ---------------------------------------------------------------- geometrie

  hasGeometry(id: string) {
    return this.geometries.has(id);
  }

  /** Mesh già presenti (il worker non le ritrasmette). */
  knownMeshes(): string[] {
    return [...this.meshes.keys()];
  }

  /**
   * Aggiunge una versione di geometria. false se il payload non contiene la mesh e il
   * viewer non la possiede più (va richiesta di nuovo al worker con i buffer).
   */
  addGeometry(b: GeometryBuffers): boolean {
    if (this.geometries.has(b.geometryId)) return true;
    let m = this.meshes.get(b.meshId);
    if (!m) {
      if (!b.mesh) return false;
      const geo = new BufferGeometry();
      const position = new BufferAttribute(b.mesh.positions, 3);
      geo.setAttribute('position', position);
      geo.setAttribute('normal', new BufferAttribute(b.mesh.normals, 3));
      geo.setIndex(new BufferAttribute(b.mesh.indices, 1));
      const bvh = MeshBVH.deserialize({ version: 1, roots: b.mesh.bvhRoots, index: b.mesh.indices, indirectBuffer: null } as never, geo, { setIndex: false });
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
      const wgeo = new BufferGeometry();
      wgeo.setAttribute('position', position);
      wgeo.setIndex(new BufferAttribute(b.mesh.edges, 1));
      wgeo.boundingSphere = geo.boundingSphere;
      wgeo.boundingBox = geo.boundingBox;
      m = { geo, wgeo, bvh, localBox: geo.boundingBox!.clone() };
      this.meshes.set(b.meshId, m);
    }
    let paintGeo: BufferGeometry | null = null;
    if (b.paint && b.paint.index.length) {
      paintGeo = new BufferGeometry();
      paintGeo.setAttribute('position', m.geo.getAttribute('position'));
      paintGeo.setAttribute('normal', m.geo.getAttribute('normal'));
      paintGeo.setIndex(new BufferAttribute(b.paint.index, 1));
      for (const g of b.paint.groups) paintGeo.addGroup(g.start, g.count, g.color);
      paintGeo.boundingBox = m.geo.boundingBox;
      paintGeo.boundingSphere = m.geo.boundingSphere;
    }
    this.geometries.set(b.geometryId, { ...m, meshId: b.meshId, paintGeo });
    return true;
  }

  private releaseUnusedGeometries() {
    const used = new Set([...this.components.values()].map((c) => c.geometryId));
    for (const [id, g] of this.geometries) {
      if (used.has(id)) continue;
      g.paintGeo?.dispose();
      this.geometries.delete(id);
    }
    const usedMeshes = new Set([...this.geometries.values()].map((g) => g.meshId));
    for (const [id, m] of this.meshes) {
      if (usedMeshes.has(id)) continue;
      m.geo.dispose();
      m.wgeo.dispose();
      this.meshes.delete(id);
    }
  }

  /** Colori dei filamenti (indice 0 = filamento 1) per i triangoli dipinti. */
  setFilamentColors(colors: string[]) {
    this.filamentColors = colors.slice();
    for (const c of this.components.values()) c.paintMats.forEach((m, k) => m && m.color.set(this.filamentColor(k)));
  }

  private filamentColor(k: number) {
    return this.filamentColors[k - 1] ?? '#888888';
  }

  /** Mesh dei triangoli dipinti del componente (creata, aggiornata o rimossa). */
  private updatePaint(c: ComponentObject, g: GpuGeometry) {
    if (!g.paintGeo) {
      if (c.paint) {
        c.group.remove(c.paint);
        c.paint = null;
      }
      return;
    }
    for (const gr of g.paintGeo.groups) {
      const k = gr.materialIndex ?? 0;
      if (!c.paintMats[k]) {
        const base = c.solid.material as MeshStandardMaterial;
        const m = new MeshStandardMaterial({ roughness: 0.72, metalness: 0.04, color: this.filamentColor(k) });
        m.transparent = base.transparent;
        m.opacity = base.opacity;
        m.depthWrite = base.depthWrite;
        m.side = base.side;
        m.clippingPlanes = base.clippingPlanes;
        m.emissive.copy(base.emissive);
        c.paintMats[k] = m;
      }
    }
    if (!c.paint) {
      c.paint = new Mesh(g.paintGeo, c.paintMats);
      c.paint.raycast = () => {}; // la selezione usa il BVH della mesh di base
      c.group.add(c.paint);
    } else c.paint.geometry = g.paintGeo;
    c.paint.material = c.paintMats;
    c.paint.visible = c.solid.visible;
  }

  /** Materiali "solidi" del componente: base + triangoli dipinti. */
  private solidMaterials(c: ComponentObject): MeshStandardMaterial[] {
    const out = [c.solid.material as MeshStandardMaterial];
    for (const m of c.paintMats) if (m) out.push(m);
    return out;
  }

  // ---------------------------------------------------------------- componenti

  /**
   * Allinea la scena all'elenco dei componenti (creazione, aggiornamento, rimozione).
   * Le geometrie richieste devono essere già presenti (`addGeometry`).
   */
  syncComponents(list: ComponentView[]) {
    const keep = new Set(list.map((c) => c.id));
    for (const id of [...this.components.keys()]) if (!keep.has(id)) this.removeComponentObject(id);
    for (const v of list) {
      const g = this.geometries.get(v.geometryId);
      if (!g) throw new Error(`Geometria ${v.geometryId} non caricata nel viewer.`);
      let c = this.components.get(v.id);
      if (!c) {
        const solid = new Mesh(g.geo, new MeshStandardMaterial({ roughness: 0.72, metalness: 0.04, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
        const wire = new LineSegments(g.wgeo, new LineBasicMaterial({ transparent: true }));
        const group = new Group();
        group.name = v.id;
        group.add(solid, wire);
        this.content.add(group);
        c = { id: v.id, geometryId: v.geometryId, group, solid, wire, paint: null, paintMats: [], baseColor: new Color(v.color), worldBox: null };
        this.components.set(v.id, c);
      } else if (c.geometryId !== v.geometryId) {
        c.solid.geometry = g.geo;
        c.wire.geometry = g.wgeo;
        c.geometryId = v.geometryId;
        c.worldBox = null;
      }
      c.baseColor.set(v.color);
      c.group.visible = v.visible;
      const opacity = v.opacity ?? 1;
      this.updatePaint(c, g);
      for (const mat of this.solidMaterials(c)) {
        mat.transparent = opacity < 1 || this.xray;
        mat.opacity = this.xray ? Math.min(opacity, 0.35) : opacity;
        mat.depthWrite = !mat.transparent;
        mat.side = mat.clippingPlanes?.length ? DoubleSide : mat.transparent ? DoubleSide : FrontSide;
      }
      if (this.setTransform(c, v)) c.worldBox = null;
    }
    this.releaseUnusedGeometries();
    if (this.transformTarget && !this.components.has(this.transformTarget)) this.attachTransform(null);
    this.applyDisplay();
    this.updateBoundsHelpers();
    this.updateGrid();
  }

  private setTransform(c: ComponentObject, v: Pick<ComponentView, 'position' | 'rotation' | 'scale'>): boolean {
    const g = c.group;
    const r = v.rotation.map((d) => MathUtils.degToRad(d));
    const same =
      g.position.x === v.position[0] && g.position.y === v.position[1] && g.position.z === v.position[2] &&
      Math.abs(g.rotation.x - r[0]) < 1e-12 && Math.abs(g.rotation.y - r[1]) < 1e-12 && Math.abs(g.rotation.z - r[2]) < 1e-12 &&
      g.scale.x === v.scale[0] && g.scale.y === v.scale[1] && g.scale.z === v.scale[2];
    if (same) return false;
    g.position.set(...v.position);
    g.rotation.set(r[0], r[1], r[2], 'XYZ');
    g.scale.set(...v.scale);
    g.updateMatrixWorld(true);
    return true;
  }

  private readTransform(g: Group): Pick<ComponentView, 'position' | 'rotation' | 'scale'> {
    const e = new Euler().setFromQuaternion(g.quaternion, 'XYZ');
    const round = (x: number, d = 1e6) => Math.round(x * d) / d;
    return {
      position: [round(g.position.x), round(g.position.y), round(g.position.z)],
      rotation: [round(MathUtils.radToDeg(e.x), 1e4), round(MathUtils.radToDeg(e.y), 1e4), round(MathUtils.radToDeg(e.z), 1e4)],
      scale: [round(g.scale.x), round(g.scale.y), round(g.scale.z)],
    };
  }

  private removeComponentObject(id: string) {
    const c = this.components.get(id);
    if (!c) return;
    this.content.remove(c.group);
    for (const ch of [...c.group.children]) if (ch.name.startsWith('overlay:')) disposeObject(ch);
    for (const m of this.solidMaterials(c)) m.dispose();
    (c.wire.material as LineBasicMaterial).dispose();
    this.components.delete(id);
    this.selection.delete(id);
  }

  clear() {
    this.syncComponents([]);
  }

  /**
   * Sovrapposizione legata a un componente (segue la sua trasformazione): problemi
   * della mesh, percorsi, anteprime... `key` identifica la sovrapposizione; `null` la rimuove.
   */
  setComponentOverlay(id: string, key: string, obj: Object3D | null) {
    const c = this.components.get(id);
    if (!c) return;
    const old = c.group.getObjectByName('overlay:' + key);
    if (old) {
      c.group.remove(old);
      disposeObject(old);
    }
    if (obj) {
      obj.name = 'overlay:' + key;
      c.group.add(obj);
    }
  }

  /** Piani di sezione (spazio mondo) sul materiale di un componente: anteprima dei tagli. */
  setComponentClipping(id: string, planes: Plane[] | null) {
    const c = this.components.get(id);
    if (!c) return;
    for (const m of this.solidMaterials(c)) {
      m.clippingPlanes = planes && planes.length ? planes : null;
      m.side = planes && planes.length ? DoubleSide : m.transparent ? DoubleSide : FrontSide;
      m.needsUpdate = true;
    }
    const wm = c.wire.material as LineBasicMaterial;
    wm.clippingPlanes = planes && planes.length ? planes : null;
    wm.needsUpdate = true;
  }

  /** Mesh, BVH e matrice mondo di un componente (per gli strumenti). */
  getComponentObjects(id: string): { mesh: Mesh; bvh: MeshBVH; group: Group } | null {
    const c = this.components.get(id);
    const g = c && this.geometries.get(c.geometryId);
    return c && g ? { mesh: c.solid, bvh: g.bvh, group: c.group } : null;
  }

  /** Bounding box esatta nello spazio mondo (tiene conto di rotazioni e scale). */
  worldBounds(id: string): Box3 | null {
    const c = this.components.get(id);
    if (!c) return null;
    if (!c.worldBox) {
      c.group.updateMatrixWorld(true);
      c.worldBox = new Box3().setFromObject(c.solid, true);
    }
    return c.worldBox;
  }

  // ---------------------------------------------------------------- visualizzazione

  setDisplayMode(m: ViewerDisplayMode) {
    this.display = m;
    this.applyDisplay();
  }

  /** Trasparenza di tutti i componenti (per vedere percorsi e incastri nascosti). */
  setXray(on: boolean) {
    this.xray = on;
    for (const c of this.components.values()) {
      for (const mat of this.solidMaterials(c)) {
        mat.transparent = on;
        mat.opacity = on ? 0.35 : 1;
        mat.depthWrite = !on;
        mat.side = on ? DoubleSide : FrontSide;
        mat.needsUpdate = true;
      }
    }
  }

  private applyDisplay() {
    for (const c of this.components.values()) {
      c.solid.visible = this.display !== 'wireframe';
      if (c.paint) c.paint.visible = c.solid.visible;
      c.wire.visible = this.display !== 'solid';
    }
    this.applySelectionLook();
  }

  setOptions(o: { axes?: boolean; grid?: boolean; bounds?: boolean }) {
    if (o.axes !== undefined) this.showAxes = o.axes;
    if (o.grid !== undefined) {
      this.showGrid = o.grid;
      if (this.grid) this.grid.visible = o.grid;
    }
    if (o.bounds !== undefined) {
      this.showBounds = o.bounds;
      this.updateBoundsHelpers();
    }
  }

  setSelection(ids: string[]) {
    this.selection = new Set(ids.filter((id) => this.components.has(id)));
    this.applySelectionLook();
    this.updateBoundsHelpers();
  }

  /** Colore personalizzato di uno o più triangoli di evidenziazione non serve: si usa emissive. */
  private applySelectionLook() {
    for (const c of this.components.values()) {
      const m = c.solid.material as MeshStandardMaterial;
      const sel = this.selection.has(c.id);
      m.color.copy(c.baseColor);
      for (const pm of this.solidMaterials(c)) pm.emissive.set(sel ? 0x2b4a7a : 0x000000);
      const wm = c.wire.material as LineBasicMaterial;
      if (this.display === 'wireframe') {
        wm.color.copy(sel ? new Color(0x9cc4ff) : c.baseColor);
        wm.opacity = 0.9;
      } else {
        wm.color.set(0x14171c);
        wm.opacity = 0.45;
      }
    }
  }

  private updateBoundsHelpers() {
    for (const h of this.boundsHelpers) {
      this.overlay.remove(h);
      h.geometry.dispose();
      (h.material as LineBasicMaterial).dispose();
    }
    this.boundsHelpers = [];
    if (!this.showBounds) return;
    for (const id of this.selection) {
      const c = this.components.get(id);
      if (!c || !c.group.visible) continue;
      const box = this.worldBounds(id);
      if (!box) continue;
      const h = new Box3Helper(box.clone(), 0x6fa8ff);
      this.boundsHelpers.push(h);
      this.overlay.add(h);
    }
  }

  /** Box mondo dei componenti visibili (veloce: box locale trasformato). */
  sceneBox(onlyVisible = true): Box3 | null {
    const box = new Box3();
    let any = false;
    for (const c of this.components.values()) {
      if (onlyVisible && !c.group.visible) continue;
      const g = this.geometries.get(c.geometryId);
      if (!g) continue;
      c.group.updateMatrixWorld(true);
      box.union(g.localBox.clone().applyMatrix4(c.group.matrixWorld));
      any = true;
    }
    return any ? box : null;
  }

  private updateGrid() {
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.geometry.dispose();
      (this.grid.material as LineBasicMaterial).dispose();
      this.grid = null;
    }
    const box = this.sceneBox(false);
    if (!box) return;
    const size = box.getSize(new Vector3());
    const extent = Math.max(size.x, size.y, 10) * 1.6;
    const raw = extent / 30;
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 5, 10].map((k) => k * p).find((s) => s >= raw) ?? 10 * p;
    const divisions = Math.ceil(extent / step);
    const center = box.getCenter(new Vector3());
    this.grid = new GridHelper(divisions * step, divisions, 0x4a5060, 0x2c3038);
    this.grid.rotation.x = Math.PI / 2;
    this.grid.position.set(Math.round(center.x / step) * step, Math.round(center.y / step) * step, Math.min(0, box.min.z));
    this.grid.visible = this.showGrid;
    this.scene.add(this.grid);
  }

  /**
   * Strumenti di disegno: il tasto sinistro è riservato allo strumento, il destro
   * ruota (Shift+destro sposta), la rotella fa zoom.
   */
  setToolMouse(toolActive: boolean) {
    this.controls.mouseButtons = toolActive
      ? { LEFT: null, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.ROTATE }
      : { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN };
  }

  // ---------------------------------------------------------------- trasformazioni

  attachTransform(id: string | null, mode?: TransformMode) {
    const c = id ? this.components.get(id) : null;
    this.transformTarget = c ? c.id : null;
    if (c) {
      this.transformControls.attach(c.group);
      if (mode) this.transformControls.setMode(mode);
    } else this.transformControls.detach();
  }

  // ---------------------------------------------------------------- camera

  private fitBox(box: Box3, dir?: Vector3) {
    const sphere = box.getBoundingSphere(new Sphere());
    const r = Math.max(sphere.radius, 1e-3);
    const fov = (this.camera.fov * Math.PI) / 180;
    const fovMin = Math.min(fov, 2 * Math.atan(Math.tan(fov / 2) * this.camera.aspect));
    const dist = (r / Math.sin(fovMin / 2)) * 1.08;
    const d = (dir ?? this.camera.position.clone().sub(this.controls.target)).normalize();
    this.controls.target.copy(sphere.center);
    this.camera.position.copy(sphere.center).addScaledVector(d, dist);
    this.camera.near = Math.max(dist / 1000, r / 1000);
    this.camera.far = dist + r * 20;
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  frameAll(iso = false) {
    const box = this.sceneBox();
    if (box) this.fitBox(box, iso ? new Vector3(0.75, -1, 0.62) : undefined);
  }

  frameSelection() {
    const box = new Box3();
    for (const id of this.selection) {
      const b = this.worldBounds(id);
      if (b) box.union(b);
    }
    if (!box.isEmpty()) this.fitBox(box);
    else this.frameAll();
  }

  resetView() {
    this.frameAll(true);
  }

  // ---------------------------------------------------------------- puntatore e selezione

  private onPointerDown = (e: PointerEvent) => {
    const tcActive = this.transformControls.dragging || (this.transformControls as unknown as { axis: string | null }).axis !== null;
    if (e.button === 0 && !tcActive && this.pointerHandler?.down?.(e)) {
      this.down = { x: e.clientX, y: e.clientY, t: performance.now(), tool: true };
      return;
    }
    this.down = e.button === 0 && !tcActive ? { x: e.clientX, y: e.clientY, t: performance.now(), tool: false } : null;
  };

  private onPointerMove = (e: PointerEvent) => {
    if (this.down?.tool || !this.down) this.pointerHandler?.move?.(e);
  };

  private onPointerUp = (e: PointerEvent) => {
    const d = this.down;
    this.down = null;
    if (d?.tool) {
      this.pointerHandler?.up?.(e);
      return;
    }
    if (!d || e.button !== 0) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4 || performance.now() - d.t > 600) return;
    this.onPick?.(this.pick(e.clientX, e.clientY)?.id ?? null, e.shiftKey || e.metaKey || e.ctrlKey);
  };

  /** Raggio dal cursore in coordinate mondo. */
  rayFromClient(clientX: number, clientY: number): Ray {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster.ray.clone();
  }

  /**
   * Componente visibile sotto il cursore (il più vicino) con punto e triangolo
   * nello spazio LOCALE della sua geometria.
   */
  pick(clientX: number, clientY: number, only?: string, side: Side = FrontSide): { id: string; faceIndex: number; localPoint: Vector3; worldPoint: Vector3 } | null {
    const worldRay = this.rayFromClient(clientX, clientY);
    let best: { id: string; faceIndex: number; localPoint: Vector3; worldPoint: Vector3 } | null = null;
    let bestD = Infinity;
    const inv = new Matrix4();
    for (const c of this.components.values()) {
      if (!c.group.visible || (only && c.id !== only)) continue;
      const g = this.geometries.get(c.geometryId);
      if (!g) continue;
      c.group.updateMatrixWorld(true);
      inv.copy(c.group.matrixWorld).invert();
      const localRay = worldRay.clone().applyMatrix4(inv);
      const hit = g.bvh.raycastFirst(localRay, side);
      if (!hit || hit.faceIndex == null) continue;
      const wp = hit.point.clone().applyMatrix4(c.group.matrixWorld);
      const dist = wp.distanceTo(worldRay.origin);
      if (dist < bestD) {
        bestD = dist;
        best = { id: c.id, faceIndex: hit.faceIndex, localPoint: hit.point.clone(), worldPoint: wp };
      }
    }
    return best;
  }

  /** Coordinate schermo (px, relative al canvas) di un punto mondo. */
  toScreen(p: Vector3): Vector2 {
    const v = p.clone().project(this.camera);
    const r = this.renderer.domElement.getBoundingClientRect();
    return new Vector2(((v.x + 1) / 2) * r.width, ((1 - v.y) / 2) * r.height);
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.resizeObs.disconnect();
    this.transformControls.detach();
    this.transformControls.dispose();
    this.clear();
    this.gizmo.dispose();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

/** Rilascia geometrie e materiali di un oggetto (e dei figli). */
export function disposeObject(o: Object3D) {
  o.traverse((x) => {
    const m = x as Mesh;
    m.geometry?.dispose();
    const mat = m.material as unknown;
    if (Array.isArray(mat)) mat.forEach((q) => q.dispose());
    else (mat as { dispose?: () => void } | undefined)?.dispose?.();
  });
}
