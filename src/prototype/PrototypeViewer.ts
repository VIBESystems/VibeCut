import {
  AmbientLight,
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  GridHelper,
  Group,
  HemisphereLight,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  MOUSE,
  PerspectiveCamera,
  Scene,
  Sphere,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { MeshBVH } from 'three-mesh-bvh';
import type { PathHost } from '../path/PathTool';

export type DisplayMode = 'solid' | 'wireframe' | 'solid+wire';

export interface PartView {
  name: string;
  positions: Float32Array;
  indices: Uint32Array;
  capMask: Uint8Array;
}

const PART_COLORS = [0xe8a33d, 0x6aa8d8];

/**
 * [Prototipo Fase 0] Visualizzatore Three.js: scena, camera (Z in alto, convenzione stampa 3D),
 * controlli orbitali (rotazione / zoom / panoramica), modello e parti tagliate.
 * Non contiene logica geometrica: riceve buffer già pronti dal worker.
 */
export class PrototypeViewer implements PathHost {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera: PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly overlay = new Group();
  model: Mesh | null = null;
  bvh: MeshBVH | null = null;
  private wire: Mesh | null = null;
  private parts = new Group();
  private partMeshes: { mesh: Mesh; centroid: Vector3 }[] = [];
  private loopLine: Line | null = null;
  private grid: GridHelper | null = null;
  private displayMode: DisplayMode = 'solid';
  private explode = 0;
  private raf = 0;
  private frames = 0;
  private lastFpsT = performance.now();
  fps = 0;
  radius = 1;
  onFrame: (() => void) | null = null;

  constructor(private container: HTMLElement) {
    this.renderer = new WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.setClearColor(new Color(0x1d2026));
    container.appendChild(this.renderer.domElement);
    this.camera = new PerspectiveCamera(40, 1, 0.1, 10000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(150, -200, 120);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.screenSpacePanning = true;
    this.scene.add(new HemisphereLight(0xffffff, 0x404050, 1.4));
    this.scene.add(new AmbientLight(0xffffff, 0.25));
    const key = new DirectionalLight(0xffffff, 1.6);
    key.position.set(1, -1.5, 2);
    this.camera.add(key);
    this.scene.add(this.camera);
    this.scene.add(this.parts);
    this.scene.add(this.overlay);
    this.renderer.domElement.addEventListener('contextmenu', (e) => e.preventDefault());
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    const loop = () => {
      this.raf = requestAnimationFrame(loop);
      this.controls.update();
      this.onFrame?.();
      this.renderer.render(this.scene, this.camera);
      this.frames++;
      const now = performance.now();
      if (now - this.lastFpsT > 500) {
        this.fps = (this.frames * 1000) / (now - this.lastFpsT);
        this.frames = 0;
        this.lastFpsT = now;
      }
    };
    loop();
  }

  private resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }

  /** Modalità mouse: in navigazione il tasto sinistro ruota; negli strumenti il sinistro disegna e il destro ruota. */
  setToolMouse(toolActive: boolean) {
    this.controls.mouseButtons = toolActive
      ? { LEFT: null, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.ROTATE }
      : { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN };
  }

  setModel(positions: Float32Array, indices: Uint32Array, bvhRoots: ArrayBuffer[]) {
    this.clearModel();
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(positions, 3));
    geo.setIndex(new BufferAttribute(indices, 1));
    geo.computeVertexNormals();
    // BVH costruito nel worker e deserializzato qui (nessun ricalcolo sul thread UI)
    this.bvh = MeshBVH.deserialize({ version: 1, roots: bvhRoots, index: indices, indirectBuffer: null } as any, geo, { setIndex: false });
    const mat = new MeshStandardMaterial({ color: 0xb9bcc4, roughness: 0.75, metalness: 0.05, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    this.model = new Mesh(geo, mat);
    this.scene.add(this.model);
    this.wire = new Mesh(geo, new MeshBasicMaterial({ color: 0x20242c, wireframe: true, transparent: true, opacity: 0.35 }));
    this.scene.add(this.wire);
    this.applyDisplayMode();
    this.frame(geo);
  }

  private frame(geo: BufferGeometry) {
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    const s: Sphere = geo.boundingSphere!;
    const box: Box3 = geo.boundingBox!;
    this.radius = s.radius;
    this.controls.target.copy(s.center);
    const dir = new Vector3(0.6, -1, 0.45).normalize();
    this.camera.position.copy(s.center).addScaledVector(dir, s.radius * 3.2);
    this.camera.near = s.radius / 100;
    this.camera.far = s.radius * 100;
    this.camera.updateProjectionMatrix();
    if (this.grid) this.scene.remove(this.grid);
    this.grid = new GridHelper(s.radius * 4, 40, 0x3a3f4a, 0x2a2e36);
    this.grid.rotation.x = Math.PI / 2;
    this.grid.position.set(s.center.x, s.center.y, box.min.z);
    this.scene.add(this.grid);
  }

  clearModel() {
    this.clearParts();
    if (this.model) {
      this.scene.remove(this.model);
      this.model.geometry.dispose();
      (this.model.material as MeshStandardMaterial).dispose();
    }
    if (this.wire) {
      this.scene.remove(this.wire);
      (this.wire.material as MeshBasicMaterial).dispose();
    }
    this.model = null;
    this.wire = null;
    this.bvh = null;
  }

  setDisplayMode(m: DisplayMode) {
    this.displayMode = m;
    this.applyDisplayMode();
  }

  private applyDisplayMode() {
    const m = this.displayMode;
    if (this.model) {
      const mat = this.model.material as MeshStandardMaterial;
      mat.visible = m !== 'wireframe';
    }
    if (this.wire) {
      const wm = this.wire.material as MeshBasicMaterial;
      this.wire.visible = this.model?.visible ?? false;
      wm.visible = m !== 'solid';
      wm.opacity = m === 'wireframe' ? 0.9 : 0.35;
      wm.color.set(m === 'wireframe' ? 0x9aa3b5 : 0x20242c);
    }
    for (const { mesh } of this.partMeshes) {
      const mats = mesh.material as (MeshStandardMaterial)[];
      for (const mt of mats) mt.wireframe = m === 'wireframe';
    }
  }

  setModelVisible(v: boolean) {
    if (this.model) this.model.visible = v;
    if (this.wire) this.wire.visible = v;
  }

  showParts(parts: PartView[], loop: Float32Array) {
    this.clearParts();
    parts.forEach((p, i) => {
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(p.positions, 3));
      geo.setIndex(new BufferAttribute(p.indices, 1));
      geo.computeVertexNormals();
      // i triangoli del cap sono contigui in coda: due gruppi di materiali
      let firstCap = p.capMask.length;
      for (let t = 0; t < p.capMask.length; t++) if (p.capMask[t]) { firstCap = t; break; }
      geo.addGroup(0, firstCap * 3, 0);
      geo.addGroup(firstCap * 3, (p.capMask.length - firstCap) * 3, 1);
      const surf = new MeshStandardMaterial({ color: PART_COLORS[i % 2], roughness: 0.7, metalness: 0.05 });
      const cap = new MeshStandardMaterial({ color: 0xd04a6a, roughness: 0.6, side: DoubleSide });
      const mesh = new Mesh(geo, [surf, cap]);
      geo.computeBoundingBox();
      const centroid = new Vector3();
      geo.boundingBox!.getCenter(centroid);
      this.parts.add(mesh);
      this.partMeshes.push({ mesh, centroid });
    });
    const lg = new BufferGeometry();
    const closed = new Float32Array(loop.length + 3);
    closed.set(loop);
    closed.set(loop.subarray(0, 3), loop.length);
    lg.setAttribute('position', new BufferAttribute(closed, 3));
    this.loopLine = new Line(lg, new LineBasicMaterial({ color: 0x4cff9a, depthTest: false, transparent: true, opacity: 0.9 }));
    this.loopLine.renderOrder = 10;
    this.parts.add(this.loopLine);
    this.applyDisplayMode();
    this.setExplode(this.explode);
  }

  clearParts() {
    for (const { mesh } of this.partMeshes) {
      mesh.geometry.dispose();
      for (const m of mesh.material as MeshStandardMaterial[]) m.dispose();
    }
    this.parts.clear();
    this.partMeshes = [];
    this.loopLine = null;
  }

  setPartVisible(i: number, v: boolean) {
    const p = this.partMeshes[i];
    if (p) p.mesh.visible = v;
  }

  /** Esplosione: allontana le parti lungo la direzione che unisce i loro centri. */
  setExplode(t: number) {
    this.explode = t;
    if (this.partMeshes.length !== 2) return;
    const [a, b] = this.partMeshes;
    const dir = a.centroid.clone().sub(b.centroid);
    const len = dir.length() || 1;
    dir.divideScalar(len);
    const d = t * this.radius * 0.6;
    a.mesh.position.copy(dir).multiplyScalar(d);
    b.mesh.position.set(0, 0, 0);
    if (this.loopLine) this.loopLine.visible = t === 0;
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
