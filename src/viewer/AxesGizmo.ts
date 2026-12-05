import {
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  Quaternion,
  Scene,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  Vector3,
  Vector4,
  type Camera,
  type WebGLRenderer,
} from 'three';

const AXES: { label: string; dir: Vector3; color: number }[] = [
  { label: 'X', dir: new Vector3(1, 0, 0), color: 0xe5484d },
  { label: 'Y', dir: new Vector3(0, 1, 0), color: 0x46a758 },
  { label: 'Z', dir: new Vector3(0, 0, 1), color: 0x3e83f8 },
];

/**
 * Indicatore degli assi XYZ disegnato nell'angolo in basso a sinistra del viewport.
 * Ruota con la camera principale (stessa orientazione), non con il modello.
 */
export class AxesGizmo {
  private scene = new Scene();
  private camera = new OrthographicCamera(-1.6, 1.6, 1.6, -1.6, 0.1, 10);
  private root = new Group();
  private disposables: { dispose(): void }[] = [];
  readonly size = 116;
  private saveViewport = new Vector4();
  private saveScissor = new Vector4();
  private q = new Quaternion();

  constructor() {
    this.scene.add(this.root);
    for (const a of AXES) {
      const mat = new MeshBasicMaterial({ color: a.color });
      const shaftGeo = new CylinderGeometry(0.035, 0.035, 0.8, 10);
      const headGeo = new ConeGeometry(0.1, 0.25, 14);
      const shaft = new Mesh(shaftGeo, mat);
      const head = new Mesh(headGeo, mat);
      // i cilindri three sono lungo Y: ruota verso l'asse
      const up = new Vector3(0, 1, 0);
      const rot = new Quaternion().setFromUnitVectors(up, a.dir);
      shaft.quaternion.copy(rot);
      head.quaternion.copy(rot);
      shaft.position.copy(a.dir).multiplyScalar(0.4);
      head.position.copy(a.dir).multiplyScalar(0.92);
      this.root.add(shaft, head);
      const label = this.makeLabel(a.label, a.color);
      label.position.copy(a.dir).multiplyScalar(1.3);
      this.root.add(label);
      this.disposables.push(mat, shaftGeo, headGeo);
    }
    const centerGeo = new SphereGeometry(0.07, 12, 8);
    const centerMat = new MeshBasicMaterial({ color: 0xcfd4dc });
    this.root.add(new Mesh(centerGeo, centerMat));
    this.disposables.push(centerGeo, centerMat);
  }

  private makeLabel(text: string, color: number): Sprite {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    g.fillStyle = '#' + new Color(color).getHexString();
    g.beginPath();
    g.arc(32, 32, 26, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#fff';
    g.font = 'bold 34px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, 32, 34);
    const tex = new CanvasTexture(c);
    const mat = new SpriteMaterial({ map: tex, depthTest: false });
    const s = new Sprite(mat);
    s.scale.setScalar(0.5);
    this.disposables.push(tex, mat);
    return s;
  }

  /** Da chiamare dopo il render principale. */
  render(renderer: WebGLRenderer, mainCamera: Camera) {
    // la camera del gizmo guarda l'origine dalla stessa direzione della camera principale
    mainCamera.getWorldQuaternion(this.q);
    this.camera.position.set(0, 0, 4).applyQuaternion(this.q);
    this.camera.quaternion.copy(this.q);
    this.camera.updateMatrixWorld();
    renderer.getViewport(this.saveViewport);
    renderer.getScissor(this.saveScissor);
    const scissorTest = renderer.getScissorTest();
    const autoClear = renderer.autoClear;
    const s = this.size;
    const x = 10;
    const y = 10;
    renderer.setViewport(x, y, s, s);
    renderer.setScissor(x, y, s, s);
    renderer.setScissorTest(true);
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.setViewport(this.saveViewport); // unità logiche (CSS px)
    renderer.setScissor(this.saveScissor);
    renderer.setScissorTest(scissorTest);
    renderer.autoClear = autoClear;
  }

  dispose() {
    for (const d of this.disposables) d.dispose();
    this.root.traverse((o) => (o as Mesh).geometry instanceof BufferGeometry && (o as Mesh).geometry.dispose());
  }
}
