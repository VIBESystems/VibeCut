import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  Line,
  LineBasicMaterial,
  CanvasTexture,
  Points,
  PointsMaterial,
  Vector2,
  Vector3,
} from 'three';
import type { SurfacePoint, Vec3 } from '../../engine/types';
import { densifyPath, resamplePath, smoothPath, type ViewPoint } from '../../path/pathOps';
import { limbRingsAt, shiftRing, type LimbRing } from '../../path/limbRing';
import { autoPointCount, circleAt, CONTOUR_LEVELS, fitShape, moveShape, planarDistance, projectAlong, rotateShape, shapePath, smoothContour, snapToRim, type ContourLevel, type PathShape } from '../../path/pathShapes';
import { createSurfaceQuery, type SurfaceQuery } from '../../path/surfaceQuery';
import type { SceneViewer } from '../../viewer/SceneViewer';

export type EditMode = 'navigate' | 'draw' | 'edit' | 'circle' | 'ring';

interface Snap {
  points: SurfacePoint[];
  closed: boolean;
  shape: PathShape | null;
  projDir: Vec3 | null;
  ring: boolean;
}

/**
 * Editor di percorsi sulla superficie di un componente (Fase 5).
 * I punti sono nello SPAZIO LOCALE della geometria del componente (posizione +
 * triangolo): il percorso segue il componente anche se viene trasformato, e il
 * `faceIndex` è quello dell'indice riordinato usato dal motore.
 *
 *  - Disegna: click = punto, click+trascina = mano libera, click sul primo punto = chiudi.
 *  - Modifica: trascina un punto (resta sulla superficie), Alt+click elimina,
 *    click sulla superficie inserisce un punto nel tratto più vicino.
 *  - Cerchio: clic sul centro + trascina per il raggio → cerchio proiettato sulla superficie
 *    lungo la normale del piano (contorno liscio anche su superfici irregolari); la forma
 *    resta modificabile (larghezza/altezza) finché non si spostano i punti a mano.
 *  - Anello (1.12.0): clic su un braccio, una gamba, un dito… → anello chiuso attorno all'arto
 *    passando per il punto cliccato, anche sul lato nascosto (sezione piana più corta).
 *  - Il tasto destro ruota la vista anche durante il disegno (zone nascoste).
 */
export class SurfacePathEditor {
  points: SurfacePoint[] = [];
  closed = false;
  mode: EditMode = 'navigate';
  componentId: string | null = null;
  geometryId: string | null = null;
  query: SurfaceQuery | null = null;
  onChange: (() => void) | null = null;
  /** forma geometrica da cui derivano i punti (null = percorso libero) */
  shape: PathShape | null = null;
  /**
   * Direzione di proiezione del contorno (cerchio/ellisse o contorno liscio): i tratti tra i
   * punti vengono proiettati lungo questa direzione invece che "al punto più vicino".
   */
  projDir: Vec3 | null = null;
  /**
   * Il percorso nasce da un Anello (anche se poi ritoccato): gira attorno a un arto e si taglia
   * solo con l'Incisione. Lo stampo lo estruderebbe lungo l'asse, attraverso il corpo.
   */
  fromRing = false;
  /** contorno liscio automatico alla chiusura di un percorso disegnato (impostato dallo strumento) */
  autoSmooth: ContourLevel | null = 'medium';
  /** true se l'ultima chiusura ha reso liscio il contorno in automatico */
  autoSmoothed = false;
  /** ultimo componente su cui si lavorava (per riprendere il percorso al ritorno) */
  private lastComponentId: string | null = null;
  private lastGeometryId: string | null = null;
  private circleCenter: Vec3 | null = null;
  /** esito dell'ultimo clic in modalità Anello (null = riuscito o nessun clic) */
  ringError: string | null = null;
  /** anelli possibili attorno all'ultimo punto cliccato (Altro orientamento) e quello mostrato */
  private ringOptions: LimbRing[] = [];
  private ringIndex = 0;
  private ringPoints: SurfacePoint[] | null = null;
  /** maniglia della forma trascinata: centro (sposta) o bordo (allarga/restringe) */
  private shapeDrag: 'move' | 'size' | null = null;
  private shapeHover: 'move' | 'size' | null = null;
  private dense: SurfacePoint[] = [];
  private undoStack: Snap[] = [];
  private redoStack: Snap[] = [];
  private drawing = false;
  private dragIndex = -1;
  private lastScreen = new Vector2();
  private radius = 10;

  constructor(readonly viewer: SceneViewer) {}

  /** Collega l'editor a un componente (ricostruisce la query sulla sua geometria). */
  attach(componentId: string | null, geometryId: string | null) {
    if (componentId === this.componentId && geometryId === this.geometryId) return;
    if (this.componentId) this.viewer.setComponentOverlay(this.componentId, 'path', null);
    // dopo un cambio di strumento o una deselezione il percorso resta: si riprende se torna
    // lo stesso componente (prima veniva cancellato tornando da Incastri, Trasforma, …)
    const prevId = this.componentId ?? this.lastComponentId;
    const prevGeo = this.componentId ? this.geometryId : this.lastGeometryId;
    if (componentId === null && this.componentId) {
      this.lastComponentId = this.componentId;
      this.lastGeometryId = this.geometryId;
    }
    const sameComponent = componentId !== null && componentId === prevId;
    this.componentId = componentId;
    this.geometryId = geometryId;
    this.query = null;
    const objs = componentId ? this.viewer.getComponentObjects(componentId) : null;
    if (objs) {
      this.query = createSurfaceQuery(objs.mesh.geometry, objs.bvh);
      objs.mesh.geometry.computeBoundingSphere();
      this.radius = objs.mesh.geometry.boundingSphere!.radius;
    }
    if (sameComponent && geometryId !== prevGeo && this.query && this.points.length) {
      // stessa parte ma geometria cambiata (es. riparazione): i punti vengono riproiettati
      this.points = this.reproject(this.points);
    } else if (!sameComponent && componentId !== null) {
      this.points = [];
      this.closed = false;
      this.shape = null;
      this.projDir = null;
      this.undoStack = [];
      this.redoStack = [];
    }
    this.viewer.pointerHandler = componentId ? this.handler : null;
    if (componentId) this.viewer.setToolMouse(this.mode !== 'navigate');
    this.update();
  }

  detach() {
    if (this.componentId) {
      this.viewer.setComponentOverlay(this.componentId, 'path', null);
      this.lastComponentId = this.componentId;
      this.lastGeometryId = this.geometryId;
    }
    this.viewer.pointerHandler = null;
    this.viewer.setToolMouse(false);
    this.viewer.renderer.domElement.style.cursor = '';
    this.shapeHover = this.shapeDrag = null;
    this.componentId = null;
    this.geometryId = null;
  }

  reproject(points: SurfacePoint[]): SurfacePoint[] {
    if (!this.query) return points;
    return points.map((p) => {
      const h = this.query!.closestPoint(p.position);
      return h ? { ...p, position: h.position, faceIndex: h.faceIndex } : p;
    });
  }

  setMode(m: EditMode) {
    this.mode = m;
    this.viewer.setToolMouse(m !== 'navigate');
    this.update(); // la dimensione dei punti dipende dalla modalità (avvisa anche onChange)
  }

  // ---------------------------------------------------------------- cronologia locale
  private snapshot() {
    this.undoStack.push({ points: this.points.slice(), closed: this.closed, shape: this.shape, projDir: this.projDir, ring: this.fromRing });
    // ogni modifica rende il percorso "libero": applyShape reimposta la forma dopo lo snapshot
    this.shape = null;
    this.autoSmoothed = false;
    if (this.undoStack.length > 300) this.undoStack.shift();
    this.redoStack = [];
  }
  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }
  undo(): boolean {
    const s = this.undoStack.pop();
    if (!s) return false;
    this.redoStack.push({ points: this.points, closed: this.closed, shape: this.shape, projDir: this.projDir, ring: this.fromRing });
    this.points = s.points;
    this.closed = s.closed;
    this.shape = s.shape;
    this.projDir = s.projDir;
    this.fromRing = s.ring;
    this.update();
    return true;
  }
  redo(): boolean {
    const s = this.redoStack.pop();
    if (!s) return false;
    this.undoStack.push({ points: this.points, closed: this.closed, shape: this.shape, projDir: this.projDir, ring: this.fromRing });
    this.points = s.points;
    this.closed = s.closed;
    this.shape = s.shape;
    this.projDir = s.projDir;
    this.fromRing = s.ring;
    this.update();
    return true;
  }

  // ---------------------------------------------------------------- comandi
  setPoints(points: SurfacePoint[], closed: boolean, fromRing = false) {
    this.snapshot();
    this.fromRing = fromRing;
    this.points = this.reproject(points);
    this.closed = closed;
    this.update();
  }
  /** Riporta nell'editor un contorno chiuso già pronto, con la sua forma e direzione di proiezione. */
  load(s: { points: SurfacePoint[]; shape: PathShape | null; projDir: Vec3 | null }) {
    this.snapshot();
    this.points = s.points;
    this.closed = true;
    this.shape = s.shape;
    this.projDir = s.projDir;
    this.fromRing = false;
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
    // percorso disegnato a mano: contorno liscio automatico (annullabile con "Annulla punto");
    // se il percorso non è "a disco" (es. anello attorno a un braccio) resta com'è
    this.autoSmoothed = false;
    if (this.autoSmooth && !this.projDir) {
      this.autoSmoothed = this.smoothContour(this.autoSmooth);
      this.onChange?.();
    }
  }
  /**
   * Contorno liscio: forma generale del percorso chiuso, proiettata sulla superficie lungo la
   * normale del suo piano (come il Cerchio). false se non è applicabile.
   */
  smoothContour(level: ContourLevel = 'medium'): boolean {
    if (!this.closed || this.points.length < 5 || !this.query) return false;
    const pts = this.dense.map((p) => p.position);
    const c = pts.reduce((a, p) => [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length, a[2] + p[2] / pts.length] as Vec3, [0, 0, 0] as Vec3);
    const r = smoothContour(pts, this.query, this.viewDir(c), CONTOUR_LEVELS[level]);
    if (!r) return false;
    this.snapshot();
    this.points = r.points;
    this.projDir = r.normal;
    this.update();
    return true;
  }
  reopen() {
    if (!this.closed) return;
    this.snapshot();
    this.closed = false;
    this.update();
  }
  smooth(iterations = 4) {
    if (this.points.length < 3 || !this.query) return;
    this.snapshot();
    this.points = smoothPath(this.points, this.closed, this.query, iterations);
    this.update();
  }
  resample(spacing?: number) {
    if (this.points.length < 2 || !this.query) return;
    this.snapshot();
    this.points = resamplePath(this.points, this.closed, this.query, spacing ?? this.query.meanEdgeLength * 4);
    this.update();
  }
  /** Mostra l'anello i-esimo fra quelli trovati con l'ultimo clic in modalità Anello. */
  private applyRing(i: number) {
    const r = this.ringOptions[i];
    if (!r) return;
    this.snapshot();
    this.projDir = null;
    this.autoSmoothed = false;
    this.ringIndex = i;
    this.points = r.points;
    this.ringPoints = r.points;
    this.fromRing = true;
    this.closed = true;
    this.update();
  }
  /** Numero di anelli alternativi per il percorso attuale (0 se il percorso non viene da un anello). */
  get ringCount(): number {
    return this.ringPoints && this.points === this.ringPoints ? this.ringOptions.length : 0;
  }
  get ringNumber(): number {
    return this.ringIndex + 1;
  }
  /**
   * Anello attuale spostato di `delta` mm lungo il suo asse, già applicato al percorso (true) o
   * false se lì non c'è un anello. `delta` 0 ripristina l'anello originale.
   */
  shiftRingBy(delta: number): boolean {
    if (!this.ringCount || !this.query) return false;
    const base = this.ringOptions[this.ringIndex];
    const r = delta ? shiftRing(base, delta, this.query) : base;
    if (!r) return false;
    this.points = r.points;
    this.ringPoints = r.points;
    this.update();
    return true;
  }
  /** Passa all'anello con l'orientamento successivo (es. di traverso, all'attaccatura col busto). */
  nextRing(): boolean {
    if (this.ringCount < 2) return false;
    this.applyRing((this.ringIndex + 1) % this.ringOptions.length);
    return true;
  }
  /** Punti della forma proiettati sulla superficie; false se la forma esce dal modello. */
  private applyShape(s: PathShape | null, snapshot = true, fromRing = this.fromRing): boolean {
    if (!s || !this.query) return false;
    const pts = shapePath(s, this.query);
    if (!pts) return false;
    if (snapshot) this.snapshot();
    this.shape = s;
    this.projDir = s.normal;
    this.fromRing = fromRing;
    this.points = pts;
    this.closed = true;
    this.update();
    return true;
  }
  /** Sostituisce il percorso chiuso con il cerchio o l'ellisse che meglio lo approssima. */
  fitTo(kind: 'circle' | 'ellipse'): boolean {
    if (!this.closed || this.points.length < 5) return false;
    const pts = this.dense.map((p) => p.position);
    const c = pts.reduce((a, p) => [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length, a[2] + p[2] / pts.length] as Vec3, [0, 0, 0] as Vec3);
    return this.applyShape(fitShape(pts, kind, this.viewDir(c)));
  }
  /** Ruota la forma corrente (cerchio/ellisse) attorno alla sua normale. */
  rotateShape(deg: number): boolean {
    if (!this.shape) return false;
    return this.applyShape(rotateShape(this.shape, deg));
  }
  /** Numero di punti della forma corrente (null = automatico). */
  setShapeCount(count: number | null): boolean {
    if (!this.shape) return false;
    const n = count === null ? undefined : Math.max(6, Math.min(400, Math.round(count)));
    return this.applyShape({ ...this.shape, count: n });
  }
  shapePointCount(): number {
    return this.shape && this.query ? this.shape.count ?? autoPointCount(this.shape, this.query) : this.points.length;
  }
  /**
   * Direzione media della vista (verso l'osservatore) con cui sono stati messi i punti del
   * contorno chiuso; null se i punti non la conservano (levigati, ricampionati, …) o se sono stati
   * messi da viste troppo diverse (es. girando attorno al modello: lì vale il piano medio).
   */
  drawView(): Vec3 | null {
    if (!this.closed || this.points.length < 3) return null;
    const s: Vec3 = [0, 0, 0];
    for (const p of this.points as ViewPoint[]) {
      if (!p.view) return null;
      s[0] += p.view[0];
      s[1] += p.view[1];
      s[2] += p.view[2];
    }
    const l = Math.hypot(s[0], s[1], s[2]);
    // media di versori: lunghezza/n ≈ coseno medio dello scarto (0.85 ≈ entro ~30°)
    if (l < this.points.length * 0.85) return null;
    const v: Vec3 = [s[0] / l, s[1] / l, s[2] / l];
    // il contorno deve essere visto "di fronte": per un anello attorno a un braccio, visto di
    // taglio, la direzione giusta è il suo asse (normale del contorno), non la vista — lo stampo
    // lungo la vista passerebbe attraverso la spalla fino all'altro braccio
    const a = vectorArea(this.dense.length >= 3 ? this.dense.map((p) => p.position) : this.points.map((p) => p.position));
    const la = Math.hypot(a[0], a[1], a[2]);
    if (!(la > 0) || Math.abs(a[0] * v[0] + a[1] * v[1] + a[2] * v[2]) < la * 0.5) return null;
    return v;
  }
  /** Direzione "verso l'osservatore" del contorno chiuso: di proiezione, della vista del disegno o del piano medio. */
  contourNormal(): Vec3 | null {
    if (this.projDir) return this.projDir;
    // contorno disegnato a mano: la vista con cui sono stati messi i punti. Il piano medio dei
    // punti su una superficie curva (petto, testa, braccio) è inclinato rispetto a ciò che si
    // vedeva: lo stampo estruso lungo quella normale tagliava oltre la zona disegnata
    const v = this.drawView();
    if (v) return v;
    if (!this.closed || this.points.length < 5) return null;
    const pts = this.dense.map((p) => p.position);
    const c = pts.reduce((a, p) => [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length, a[2] + p[2] / pts.length] as Vec3, [0, 0, 0] as Vec3);
    return fitShape(pts, 'circle', this.viewDir(c))?.normal ?? null;
  }
  /**
   * Adatta al bordo: i punti si spostano sul solco / sull'attaccatura attorno alla zona
   * (es. il bordo di un occhio in rilievo). Restituisce quanti punti hanno trovato un bordo
   * (-1 se non applicabile). Poi si possono rifinire a mano in Modifica.
   */
  snapToRim(): number {
    if (!this.closed || this.points.length < 5 || !this.query) return -1;
    const n = this.contourNormal();
    if (!n) return -1;
    const r = snapToRim(this.points.map((p) => p.position), n, this.query);
    if (!r) return -1;
    this.snapshot();
    this.points = r.points;
    this.projDir = n;
    this.update();
    return r.moved;
  }
  /** Nuove dimensioni (diametri) della forma corrente. */
  setShapeSize(width: number, height: number): boolean {
    if (!this.shape || !(width > 0 && height > 0)) return false;
    return this.applyShape({ ...this.shape, ra: width / 2, rb: height / 2 });
  }
  /** Direzione verso l'osservatore nello spazio locale del componente (orienta le normali delle forme). */
  viewDir(p: Vec3): Vec3 {
    const objs = this.componentId ? this.viewer.getComponentObjects(this.componentId) : null;
    const cam = this.viewer.camera.position.clone();
    if (objs) {
      objs.group.updateMatrixWorld(true);
      cam.applyMatrix4(objs.group.matrixWorld.clone().invert());
    }
    const d = cam.sub(new Vector3(...p)).normalize();
    return [d.x, d.y, d.z];
  }
  /** Posizione della camera nello spazio locale del componente. */
  eyeLocal(): Vec3 {
    const objs = this.componentId ? this.viewer.getComponentObjects(this.componentId) : null;
    const cam = this.viewer.camera.position.clone();
    if (objs) {
      objs.group.updateMatrixWorld(true);
      cam.applyMatrix4(objs.group.matrixWorld.clone().invert());
    }
    return [cam.x, cam.y, cam.z];
  }
  getDense(): SurfacePoint[] {
    return this.dense;
  }
  get length(): number {
    const d = this.dense;
    let L = 0;
    for (let i = 1; i < d.length; i++) L += dist(d[i - 1].position, d[i].position);
    if (this.closed && d.length > 2) L += dist(d[d.length - 1].position, d[0].position);
    return L;
  }

  // ---------------------------------------------------------------- interazione
  private canvasPos(e: PointerEvent) {
    const r = this.viewer.renderer.domElement.getBoundingClientRect();
    return new Vector2(e.clientX - r.left, e.clientY - r.top);
  }
  private worldOf(p: Vec3): Vector3 {
    const objs = this.componentId ? this.viewer.getComponentObjects(this.componentId) : null;
    const v = new Vector3(...p);
    if (objs) {
      objs.group.updateMatrixWorld(true);
      v.applyMatrix4(objs.group.matrixWorld);
    }
    return v;
  }
  private nearestPoint(e: PointerEvent, maxPx = 12): number {
    const s = this.canvasPos(e);
    let best = -1;
    let bd = maxPx;
    this.points.forEach((p, i) => {
      const d = this.viewer.toScreen(this.worldOf(p.position)).distanceTo(s);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  }
  private pick(e: PointerEvent): SurfacePoint | null {
    if (!this.componentId) return null;
    const h = this.viewer.pick(e.clientX, e.clientY, this.componentId);
    if (!h) return null;
    const position: Vec3 = [h.localPoint.x, h.localPoint.y, h.localPoint.z];
    // la vista del momento: il tratto che arriva a questo punto resta dritto come lo vedi sullo schermo
    return { position, faceIndex: h.faceIndex, view: this.viewDir(position), eye: this.eyeLocal() } as SurfacePoint;
  }

  /** Posizioni delle maniglie della forma: centro sulla superficie e primo punto del bordo (asse u). */
  private shapeHandles(): { move: Vec3; size: Vec3 } | null {
    if (!this.shape || !this.points.length || !this.query) return null;
    // centro: dove l'asse della forma incontra la superficie (come i punti del contorno)
    const c = projectAlong(this.shape.center, this.shape.normal, this.query, Math.max(this.shape.ra, this.shape.rb) * 2) ?? this.query.closestPoint(this.shape.center);
    return { move: c ? c.position : this.shape.center, size: this.points[0].position };
  }
  private handleAt(e: PointerEvent): 'move' | 'size' | null {
    const h = this.shapeHandles();
    if (!h) return null;
    const s = this.canvasPos(e);
    const dm = this.viewer.toScreen(this.worldOf(h.move)).distanceTo(s);
    const ds = this.viewer.toScreen(this.worldOf(h.size)).distanceTo(s);
    if (Math.min(dm, ds) > 14) return null;
    return ds <= dm ? 'size' : 'move';
  }
  private setShapeHover(h: 'move' | 'size' | null) {
    if (h === this.shapeHover) return;
    this.shapeHover = h;
    // sopra una maniglia il tasto sinistro afferra la forma anche in "Naviga"
    if (this.mode === 'navigate') this.viewer.setToolMouse(!!h);
    this.viewer.renderer.domElement.style.cursor = h === 'move' ? 'move' : h === 'size' ? 'nwse-resize' : '';
    this.update();
  }

  private handler = {
    down: (e: PointerEvent): boolean => {
      if (e.button !== 0 || !this.componentId) return false;
      const sh = this.handleAt(e);
      if (sh && this.shape) {
        const shape = this.shape;
        this.snapshot(); // annullabile; lo snapshot rende il percorso libero: si ripristina la forma
        this.shape = shape;
        this.shapeDrag = sh;
        return true;
      }
      if (this.mode === 'navigate') return false;
      if (this.mode === 'circle') {
        const hit = this.pick(e);
        if (!hit) return true;
        this.snapshot();
        this.circleCenter = hit.position;
        return true;
      }
      if (this.mode === 'ring') {
        const hit = this.pick(e);
        if (!hit || !this.query) return true;
        const n = this.query.closestPoint(hit.position)?.normal;
        const rings = n ? limbRingsAt({ position: hit.position, faceIndex: hit.faceIndex, normal: n }, this.viewDir(hit.position), this.query) : [];
        if (!rings.length) {
          this.ringError = 'Nessun anello attorno a questo punto: clicca su una parte a forma di tubo (braccio, gamba, dito, collo), non su una zona piatta o una sporgenza.';
          this.onChange?.();
          return true;
        }
        this.ringError = null;
        this.ringOptions = rings;
        this.applyRing(0);
        return true;
      }
      if (this.mode === 'draw') {
        if (this.closed) return true;
        if (this.points.length >= 3 && this.nearestPoint(e) === 0) {
          this.close();
          return true;
        }
        const hit = this.pick(e);
        if (!hit) return true;
        this.snapshot();
        this.points = [...this.points, hit];
        this.drawing = true;
        this.lastScreen = this.canvasPos(e);
        this.update();
        return true;
      }
      const idx = this.nearestPoint(e);
      if (idx >= 0) {
        this.snapshot();
        if (e.altKey) {
          this.points = this.points.filter((_, i) => i !== idx);
          if (this.points.length < 3) this.closed = false;
          this.update();
          return true;
        }
        this.dragIndex = idx;
        return true;
      }
      const hit = this.pick(e);
      if (!hit || this.points.length < 2) return true;
      let bestSeg = 0;
      let bd = Infinity;
      const n = this.points.length;
      for (let i = 0; i < (this.closed ? n : n - 1); i++) {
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
      return true;
    },
    move: (e: PointerEvent) => {
      if (this.shapeDrag && this.shape && this.query) {
        const hit = this.pick(e);
        if (!hit) return;
        if (this.shapeDrag === 'move') this.applyShape(moveShape(this.shape, hit.position, this.query), false);
        else {
          // nuovo semiasse u = distanza nel piano; il rapporto larghezza/altezza resta invariato
          const ra = Math.max(planarDistance(this.shape, hit.position), this.query.meanEdgeLength * 3);
          this.applyShape({ ...this.shape, ra, rb: (this.shape.rb * ra) / this.shape.ra }, false);
        }
        return;
      }
      if (!this.circleCenter && !this.drawing && this.dragIndex < 0) this.setShapeHover(this.handleAt(e));
      if (this.circleCenter && this.query) {
        // raggio = distanza dal centro del punto di superficie sotto il cursore
        const hit = this.pick(e);
        if (!hit) return;
        const c = this.circleCenter;
        const r = Math.hypot(hit.position[0] - c[0], hit.position[1] - c[1], hit.position[2] - c[2]);
        if (r < this.query.meanEdgeLength * 3) return;
        this.applyShape(circleAt(c, r, this.query, this.viewDir(c)), false, false);
      } else if (this.drawing) {
        const s = this.canvasPos(e);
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
    },
    up: () => {
      this.shapeDrag = null;
      this.circleCenter = null;
      this.drawing = false;
      this.dragIndex = -1;
    },
  };

  // ---------------------------------------------------------------- disegno
  update() {
    if (!this.points.length) this.fromRing = false;
    if (!this.componentId || !this.query) {
      this.onChange?.();
      return;
    }
    if (!this.points.length) this.projDir = null;
    this.dense = this.points.length >= 2 ? densifyPath(this.points, this.closed, this.query, undefined, this.projDir ?? 'segment') : this.points.slice();
    const objs = this.viewer.getComponentObjects(this.componentId);
    const group = new Group();
    if (objs) {
      const geo = objs.mesh.geometry;
      const pos = geo.getAttribute('position');
      const idx = geo.getIndex()!;
      const off = this.radius * 0.003;
      const seq = this.closed && this.dense.length > 2 ? [...this.dense, this.dense[0]] : this.dense;
      const pts: number[] = [];
      const A = new Vector3(), B = new Vector3(), C = new Vector3();
      for (const p of seq) {
        const f = p.faceIndex;
        A.fromBufferAttribute(pos, idx.getX(3 * f));
        B.fromBufferAttribute(pos, idx.getX(3 * f + 1)).sub(A);
        C.fromBufferAttribute(pos, idx.getX(3 * f + 2)).sub(A);
        const n = B.cross(C).normalize();
        pts.push(p.position[0] + n.x * off, p.position[1] + n.y * off, p.position[2] + n.z * off);
      }
      if (pts.length >= 6) {
        const lg = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(pts), 3));
        const vis = new Line(lg, new LineBasicMaterial({ color: this.closed ? 0x4cff9a : 0xffa31a }));
        const hid = new Line(lg.clone(), new LineBasicMaterial({ color: this.closed ? 0x4cff9a : 0xffa31a, depthTest: false, transparent: true, opacity: 0.3 }));
        hid.renderOrder = 15;
        group.add(vis, hid);
      }
      // forma geometrica: niente marcatori dei punti (si regola con larghezza/altezza), solo la linea
      if (this.points.length && !this.shape) {
        // in Modifica i punti si afferrano: più grandi; altrimenti bastano puntini lungo la linea
        const first = this.points[0].position;
        const rest = this.points.slice(1).map((p) => p.position);
        if (rest.length) group.add(dots(rest, rest.map(() => 0xffffff), this.mode === 'edit' ? 8 : 4, 16));
        group.add(dots([first], [0x4cff9a], this.closed && this.mode !== 'edit' ? 4 : 10, 17));
      }
    }
    // maniglie della forma: centro (sposta) e bordo (allarga/restringe)
    const hs = this.shapeHandles();
    if (hs) {
      const active = this.shapeDrag ?? this.shapeHover;
      group.add(dots([hs.move, hs.size], [active === 'move' ? 0xffd27a : 0xffffff, active === 'size' ? 0xffd27a : 0xff9a1a], 12, 17));
    }
    this.viewer.setComponentOverlay(this.componentId, 'path', group);
    this.onChange?.();
  }
}

let dotTexture: CanvasTexture | null = null;
/** Dischetto con bordo scuro, condiviso da tutti i punti (mai rilasciato). */
function getDotTexture() {
  if (dotTexture) return dotTexture;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const g = cv.getContext('2d')!;
  g.arc(32, 32, 27, 0, 2 * Math.PI);
  g.fillStyle = '#fff';
  g.fill();
  g.lineWidth = 8;
  g.strokeStyle = '#14171c';
  g.stroke();
  return (dotTexture = new CanvasTexture(cv));
}

/** Punti con dimensione fissa sullo schermo (`px`): non coprono la zona quando ci si avvicina. */
function dots(positions: Vec3[], colors: number[], px: number, renderOrder: number) {
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(positions.flat()), 3));
  geo.setAttribute('color', new BufferAttribute(new Float32Array(colors.flatMap((c) => new Color(c).toArray())), 3));
  const p = new Points(geo, new PointsMaterial({ size: px, sizeAttenuation: false, map: getDotTexture(), vertexColors: true, transparent: true, alphaTest: 0.1, depthTest: false, depthWrite: false }));
  p.renderOrder = renderOrder;
  return p;
}

function dist(a: Vec3, b: Vec3) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function distToSegment(p: Vec3, a: Vec3, b: Vec3) {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const L = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2] || 1;
  const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / L));
  return Math.hypot(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t);
}

/** Area vettoriale (Newell) di un contorno chiuso: direzione = normale del "disco", modulo = area. */
function vectorArea(pts: Vec3[]): Vec3 {
  const a: Vec3 = [0, 0, 0];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a[0] += (p[1] - q[1]) * (p[2] + q[2]);
    a[1] += (p[2] - q[2]) * (p[0] + q[0]);
    a[2] += (p[0] - q[0]) * (p[1] + q[1]);
  }
  return [a[0] / 2, a[1] / 2, a[2] / 2];
}
