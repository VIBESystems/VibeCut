import { unzipSync } from 'fflate';
import { decodeTree, type PaintNode } from '../paint/paintCodec';
import { dominantState, refinePaintedMesh } from '../paint/refine';
import { DEFAULT_FILAMENT_COLORS, type ImportedObject } from './types';

/**
 * Importatore 3MF (core specification 1.x), eseguibile in un Web Worker
 * (non usa DOMParser, che nei worker non esiste).
 *
 * Supporta:
 *  - pacchetto ZIP con individuazione del modello radice da `_rels/.rels`;
 *  - oggetti mesh (`<vertices>`, `<triangles>`), oggetti composti (`<components>`)
 *    anche annidati, attributo `p:path` dell'estensione Production (modelli in
 *    altri file del pacchetto);
 *  - trasformazioni di `<item>` e `<component>` (matrice 4x3, convenzione a vettore
 *    riga della specifica), con inversione dell'orientamento dei triangoli se la
 *    trasformazione è speculare (determinante negativo);
 *  - unità del modello (micron, millimeter, centimeter, inch, foot, meter) → mm.
 * Ogni `<item>` della build diventa un oggetto importato.
 *
 * Colori (dalla 1.2.0) — diventano colori per triangolo (numero di filamento):
 *  - pittura multicolore degli slicer: `paint_color` (Bambu Studio, OrcaSlicer) e
 *    `slic3rpe:mmu_segmentation` (PrusaSlicer), anche con triangoli dipinti solo in parte
 *    (suddivisi in triangoli veri, vedi engine/paint/refine.ts);
 *  - estrusore per oggetto e per parte: Metadata/model_settings.config (Bambu/Orca),
 *    Metadata/Slic3r_PE_model.config (PrusaSlicer, anche per intervalli di triangoli);
 *  - colori dei filamenti: Metadata/project_settings.config (Bambu/Orca),
 *    Metadata/Slic3r_PE.config (PrusaSlicer);
 *  - colori/materiali per triangolo della specifica 3MF (basematerials/colorgroup).
 * Ignora texture, beam lattice, slice.
 *
 * Scelta documentata in docs/PHASE-1-REPORT.md: lib3mf (BSD-2) è usato nei test
 * come scrittore di riferimento indipendente; per l'import nel worker si usa questo
 * parser leggero (+ fflate, MIT) per evitare 2,4 MB di WASM aggiuntivi.
 */

const UNIT_MM: Record<string, number> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

type M43 = number[]; // 12 valori: m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32
const IDENTITY: M43 = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

interface MeshData {
  verts: number[];
  tris: number[];
  /** proprietà (materiale) per triangolo: chiave "pid:indice" o "" */
  props: string[];
  /** pittura degli slicer per triangolo (stringa esadecimale) */
  paint: Map<number, string>;
}
interface MaterialEntry {
  name?: string;
  color?: string;
}
interface ComponentRef {
  key: string;
  transform: M43;
}
interface ObjectDef {
  key: string;
  id: string;
  name?: string;
  type: string;
  pid?: string;
  pindex?: string;
  mesh?: MeshData;
  components?: ComponentRef[];
}
interface BuildItem {
  key: string;
  transform: M43;
}

export function parse3MF(buffer: ArrayBuffer, fileName = 'model.3mf'): ImportedObject[] {
  return parse3MFWithColors(buffer, fileName).objects;
}

/**
 * Come parse3MF, con l'elenco dei colori dei filamenti del file (null se il file non ha colori).
 * `splitPartialPaint`: i triangoli dipinti solo in parte nello slicer vengono suddivisi in
 * triangoli veri (confini dei colori fedeli, ma molti triangoli in più e minuscoli, che possono
 * far fallire il taglio lungo la superficie). Predefinito: colore prevalente, geometria invariata.
 */
export function parse3MFWithColors(buffer: ArrayBuffer, fileName = 'model.3mf', opts: { splitPartialPaint?: boolean } = {}): { objects: ImportedObject[]; filaments: string[] | null } {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(buffer));
  } catch (e) {
    throw new Error('File 3MF non valido: archivio ZIP illeggibile (' + (e instanceof Error ? e.message : String(e)) + ').');
  }
  const norm = (p: string) => p.replace(/^\/+/, '');
  const lookup = new Map<string, Uint8Array>();
  for (const [k, v] of Object.entries(files)) lookup.set(norm(k).toLowerCase(), v);
  const get = (p: string) => lookup.get(norm(p).toLowerCase());

  let rootPath = '3D/3dmodel.model';
  const rels = get('_rels/.rels');
  if (rels) {
    const xml = new TextDecoder().decode(rels);
    const re = /<Relationship\b([^>]*)>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(xml))) {
      const a = attrs(m[1]);
      if ((a.Type ?? '').endsWith('/3dmodel') && a.Target) rootPath = norm(a.Target);
    }
  }
  const rootData = get(rootPath);
  if (!rootData) throw new Error(`File 3MF non valido: modello radice "${rootPath}" assente.`);

  const objects = new Map<string, ObjectDef>();
  /** gruppi di proprietà: chiave "file#id" → voci (basematerials / colorgroup) */
  const propGroups = new Map<string, MaterialEntry[]>();
  const parsedFiles = new Set<string>();
  const warnings: string[] = [];
  let unitScale = 1;

  const parseModelFile = (path: string, isRoot: boolean): BuildItem[] => {
    const p = norm(path);
    if (parsedFiles.has(p.toLowerCase()) && !isRoot) return [];
    parsedFiles.add(p.toLowerCase());
    const data = get(p);
    if (!data) throw new Error(`File 3MF non valido: parte "${p}" referenziata ma assente.`);
    const xml = new TextDecoder().decode(data);
    const items: BuildItem[] = [];
    const externalPaths = new Set<string>();
    let cur: ObjectDef | null = null;
    let section: 'none' | 'vertices' | 'triangles' | 'components' | 'build' = 'none';
    let group: MaterialEntry[] | null = null;
    const tagRe = /<(\/?)([A-Za-z_][\w.:-]*)([^>]*?)(\/?)>/g;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(xml))) {
      const closing = m[1] === '/';
      const qname = m[2];
      const local = qname.includes(':') ? qname.slice(qname.indexOf(':') + 1) : qname;
      if (closing) {
        if (local === 'object') cur = null;
        else if (local === 'basematerials' || local === 'colorgroup') group = null;
        else if (local === 'vertices' || local === 'triangles' || local === 'components' || local === 'build') section = 'none';
        continue;
      }
      const body = m[3];
      switch (local) {
        case 'model': {
          if (isRoot) {
            const u = attrs(body).unit ?? 'millimeter';
            if (!(u in UNIT_MM)) warnings.push(`Unità 3MF sconosciuta "${u}": assunto millimetro.`);
            unitScale = UNIT_MM[u] ?? 1;
          }
          break;
        }
        case 'basematerials':
        case 'colorgroup': {
          const a = attrs(body);
          group = [];
          propGroups.set(p + '#' + a.id, group);
          if (m[4] === '/') group = null;
          break;
        }
        case 'base':
          if (group) {
            const a = attrs(body);
            group.push({ name: a.name, color: normColor(a.displaycolor) });
          }
          break;
        case 'color':
          if (group) group.push({ color: normColor(attrs(body).color) });
          break;
        case 'object': {
          const a = attrs(body);
          const key = p + '#' + a.id;
          cur = { key, id: a.id, name: a.name, type: a.type ?? 'model', pid: a.pid, pindex: a.pindex };
          objects.set(key, cur);
          break;
        }
        case 'mesh':
          if (cur) cur.mesh = { verts: [], tris: [], props: [], paint: new Map() };
          break;
        case 'vertices':
          section = 'vertices';
          break;
        case 'triangles':
          section = 'triangles';
          break;
        case 'components':
          section = 'components';
          if (cur) cur.components = [];
          break;
        case 'build':
          section = 'build';
          break;
        case 'vertex':
          if (section === 'vertices' && cur?.mesh) {
            const a = attrs(body);
            cur.mesh.verts.push(+a.x, +a.y, +a.z);
          }
          break;
        case 'triangle':
          if (section === 'triangles' && cur?.mesh) {
            const a = attrs(body);
            cur.mesh.tris.push(+a.v1, +a.v2, +a.v3);
            const pid = a.pid ?? cur.pid;
            const pi = a.p1 ?? (a.pid ? '0' : cur.pindex) ?? '0';
            cur.mesh.props.push(pid ? `${p}#${pid}:${pi}` : '');
            const paint = a.paint_color || a.mmu_segmentation;
            if (paint) cur.mesh.paint.set(cur.mesh.tris.length / 3 - 1, paint);
          }
          break;
        case 'component':
          if (section === 'components' && cur?.components) {
            const a = attrs(body);
            const target = a.path ? norm(a.path) : p;
            if (a.path) externalPaths.add(target);
            cur.components.push({ key: target + '#' + a.objectid, transform: parseTransform(a.transform) });
          }
          break;
        case 'item':
          if (section === 'build') {
            const a = attrs(body);
            const target = a.path ? norm(a.path) : p;
            if (a.path) externalPaths.add(target);
            items.push({ key: target + '#' + a.objectid, transform: parseTransform(a.transform) });
          }
          break;
      }
    }
    for (const ext of externalPaths) if (ext.toLowerCase() !== p.toLowerCase()) parseModelFile(ext, false);
    return items;
  };

  const items = parseModelFile(rootPath, true);
  if (items.length === 0) throw new Error('Il file 3MF non contiene elementi nella build.');

  const out: ImportedObject[] = [];
  const baseName = fileName.replace(/\.[^.]+$/, '');
  // Bambu Studio / OrcaSlicer: estrusore per oggetto e per parte, colori dei filamenti
  const bambu = readBambuColors(get, norm(rootPath));
  // PrusaSlicer: estrusore per oggetto e per volume (intervalli di triangoli), colori degli estrusori
  const prusa = readPrusaConfig(get);
  const filePalette = bambu.palette.length ? bambu.palette : prusa.palette;
  // colori per triangolo della specifica 3MF → filamenti (solo se un oggetto ne usa più di uno)
  const propFilaments: string[] = [];
  /** colore dichiarato (proprietà 3MF) dei triangoli dipinti con ciascun filamento, se il file non ha la tavolozza dello slicer */
  const stateColor = new Map<number, string>();
  let maxState = 0;
  let splitTris = 0, collapsedTris = 0, partialTris = 0;
  items.forEach((item, idx) => {
    const tris: number[] = [];
    const states: number[] = [];
    const propCount = new Map<string, number>();
    const typesSeen = new Set<string>();
    const itemObjId = item.key.split('#')[1];
    const rootPathOfItem = item.key.split('#')[0];
    let anyState = false;
    const meshStates: { o: ObjectDef; tr: M43; partId: string | null }[] = [];
    const collect = (key: string, tr: M43, depth: number, partId: string | null) => {
      if (depth > 32) throw new Error('File 3MF non valido: componenti annidati ciclici o troppo profondi.');
      const o = objects.get(key);
      if (!o) throw new Error(`File 3MF non valido: oggetto "${key}" referenziato ma non definito.`);
      typesSeen.add(o.type);
      if (o.mesh) {
        meshStates.push({ o, tr, partId });
        for (const pr of o.mesh.props) if (pr) propCount.set(pr, (propCount.get(pr) ?? 0) + 1);
      }
      if (o.components) for (const c of o.components) collect(c.key, mul(c.transform, tr), depth + 1, depth === 0 ? c.key.split('#')[1] : partId);
    };
    collect(item.key, item.transform, 0, null);
    const objExtruder = bambu.extruders.get(itemObjId) ?? (rootPathOfItem.toLowerCase() === norm(rootPath).toLowerCase() ? prusa.objects.get(itemObjId)?.extruder : undefined);
    const useProps = propCount.size > 1;
    for (const { o, tr, partId } of meshStates) {
      const m = o.mesh!;
      const nT = m.tris.length / 3;
      const partEx = partId ? bambu.parts.get(itemObjId)?.get(partId) : undefined;
      const prusaObj = o.key === item.key ? prusa.objects.get(o.id) : undefined;
      const paint: (number | PaintNode)[] = new Array(nT);
      let anySplit = false;
      for (let t = 0; t < nT; t++) {
        // estrusore della parte/volume: vale per i triangoli (o le zone) non dipinti
        let base = 0;
        const vol = prusaObj?.volumes.find((v) => t >= v.first && t <= v.last && v.extruder > 0);
        if (vol && vol.extruder !== objExtruder) base = vol.extruder;
        else if (partEx && partEx !== objExtruder) base = partEx;
        let st: number | PaintNode = base;
        const code = m.paint.get(t);
        const tree = code ? decodeTree(code) : null;
        if (tree) {
          if ('state' in tree) st = tree.state || base;
          else if (opts.splitPartialPaint) {
            st = base ? withBase(tree, base) : tree;
            anySplit = true;
          } else {
            st = dominantState(base ? withBase(tree, base) : tree);
            partialTris++;
          }
          if (typeof st === 'number' && st > 0 && m.props[t] && !stateColor.has(st)) {
            const [gk, gi] = m.props[t].split(':');
            const color = propGroups.get(gk)?.[Number(gi)]?.color;
            if (color) stateColor.set(st, color);
          }
        } else if (st === 0 && useProps && m.props[t]) st = propFilament(m.props[t]);
        paint[t] = st;
      }
      let V: ArrayLike<number> = m.verts, Tr: ArrayLike<number> = m.tris, St: number[];
      if (anySplit) {
        const r = refinePaintedMesh({ verts: m.verts, tris: m.tris, paint });
        V = r.verts;
        Tr = r.tris;
        St = r.states;
        splitTris += r.splitTriangles;
        collapsedTris += r.collapsed;
      } else St = paint as number[];
      for (const x of St) if (x) {
        anyState = true;
        if (x > maxState) maxState = x;
      }
      appendMesh(V, Tr, tr, tris, o.key, St, states);
    }
    if (tris.length === 0) return;
    const soup = new Float32Array(tris.length);
    for (let i = 0; i < tris.length; i++) soup[i] = tris[i] * unitScale;
    const def = objects.get(item.key);
    const w: string[] = [];
    if ([...typesSeen].some((t) => t !== 'model')) w.push(`Oggetto di tipo ${[...typesSeen].join('/')} (non "model").`);
    // materiale: la proprietà prevalente sui triangoli; in mancanza, il colore dell'estrusore dell'oggetto
    let material: ImportedObject['material'];
    if (propCount.size) {
      const [best] = [...propCount].sort((a, b) => b[1] - a[1])[0];
      const [gk, gi] = best.split(':');
      const entry = propGroups.get(gk)?.[Number(gi)];
      if (entry) material = { ...entry };
      if (propCount.size > 1) w.push(`${propCount.size} colori/materiali diversi sui triangoli: importati come colori per triangolo (filamenti).`);
    }
    if (!material && objExtruder && filePalette[objExtruder - 1]) material = { name: `Filamento ${objExtruder}`, color: filePalette[objExtruder - 1] };
    if (objExtruder && objExtruder > maxState) maxState = objExtruder;
    const name = def?.name || bambu.names.get(itemObjId) || (items.length > 1 ? `${baseName}_${idx + 1}` : baseName);
    out.push({
      name,
      soup,
      warnings: w,
      material,
      ...(anyState ? { faceColors: Uint8Array.from(states) } : {}),
      ...(objExtruder ? { filament: objExtruder } : {}),
    });
  });
  if (out.length === 0) throw new Error('Il file 3MF non contiene triangoli.');
  out[0].warnings.unshift(...warnings);
  if (unitScale !== 1) out[0].warnings.push(`Unità del file: convertite in millimetri (×${unitScale}).`);
  if (splitTris) out[0].warnings.push(`${splitTris} triangoli dipinti solo in parte nello slicer: suddivisi in triangoli più piccoli per conservare i confini dei colori.`);
  if (partialTris) out[0].warnings.push(`${partialTris} triangoli dipinti solo in parte nello slicer: assegnato a ciascuno il colore prevalente (geometria invariata). Per confini più fedeli attiva "Suddividi i triangoli dipinti in parte" in Importazione e reimporta.`);
  if (collapsedTris) out[0].warnings.push(`${collapsedTris} triangoli con pittura troppo fine: assegnato il colore prevalente.`);
  // filamenti del file: tavolozza dello slicer, oppure i colori per triangolo della specifica 3MF
  let filaments: string[] | null = null;
  if (propFilaments.length) filaments = propFilaments;
  else if (filePalette.length || maxState > 0) {
    filaments = filePalette.slice();
    for (let k = filaments.length; k < maxState; k++) filaments.push(stateColor.get(k + 1) ?? DEFAULT_FILAMENT_COLORS[k % DEFAULT_FILAMENT_COLORS.length]);
  }
  return { objects: out, filaments };

  function propFilament(prop: string): number {
    const [gk, gi] = prop.split(':');
    const color = propGroups.get(gk)?.[Number(gi)]?.color ?? '#cccccc';
    let k = propFilaments.indexOf(color);
    if (k < 0) {
      if (propFilaments.length >= 32) return 0;
      propFilaments.push(color);
      k = propFilaments.length - 1;
    }
    return k + 1;
  }
}

/** Le zone non dipinte (stato 0) di un triangolo diviso prendono l'estrusore della parte. */
function withBase(n: PaintNode, base: number): PaintNode {
  if ('state' in n) return n.state ? n : { state: base };
  return { ...n, children: n.children.map((c) => withBase(c, base)) };
}

function appendMesh(V: ArrayLike<number>, T: ArrayLike<number>, tr: M43, out: number[], key: string, states: number[], statesOut: number[]) {
  const nv = V.length / 3;
  const flip = det3(tr) < 0;
  for (let t = 0; t < T.length; t += 3) {
    statesOut.push(states[t / 3] ?? 0);
    const a = T[t], b = T[t + 1], c = T[t + 2];
    if (!(a >= 0 && a < nv && b >= 0 && b < nv && c >= 0 && c < nv)) {
      throw new Error(`File 3MF non valido: indice di vertice fuori intervallo nell'oggetto ${key}.`);
    }
    const order = flip ? [a, c, b] : [a, b, c];
    for (const v of order) {
      const x = V[3 * v], y = V[3 * v + 1], z = V[3 * v + 2];
      out.push(
        x * tr[0] + y * tr[3] + z * tr[6] + tr[9],
        x * tr[1] + y * tr[4] + z * tr[7] + tr[10],
        x * tr[2] + y * tr[5] + z * tr[8] + tr[11],
      );
    }
  }
}

function parseTransform(s?: string): M43 {
  if (!s) return IDENTITY;
  const v = s.trim().split(/\s+/).map(Number);
  if (v.length !== 12 || v.some((x) => !Number.isFinite(x))) throw new Error(`File 3MF non valido: trasformazione "${s}".`);
  return v;
}

/** a poi b (vettori riga): p·A·B */
function mul(a: M43, b: M43): M43 {
  const r = new Array(12).fill(0);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  }
  for (let j = 0; j < 3; j++) r[9 + j] = a[9] * b[j] + a[10] * b[3 + j] + a[11] * b[6 + j] + b[9 + j];
  return r;
}

function det3(m: M43): number {
  return m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
}

function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const k = m[1];
    const v = m[2] ?? m[3] ?? '';
    out[k] = v;
    const local = k.includes(':') ? k.slice(k.indexOf(':') + 1) : k;
    if (!(local in out)) out[local] = v;
  }
  return out;
}

function normColor(c?: string): string | undefined {
  if (!c) return undefined;
  const m = /^#?([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/.exec(c.trim());
  return m ? '#' + m[1].toLowerCase() : undefined;
}

/**
 * Metadati dei progetti Bambu Studio (best-effort): estrusore e nome per oggetto
 * da Metadata/model_settings.config, colori dei filamenti da
 * Metadata/project_settings.config (JSON, chiave "filament_colour").
 */
function readBambuColors(get: (p: string) => Uint8Array | undefined, _root: string) {
  const colors = new Map<string, string>();
  const extruders = new Map<string, number>();
  const names = new Map<string, string>();
  /** oggetto → (id della parte → estrusore) */
  const parts = new Map<string, Map<string, number>>();
  let palette: string[] = [];
  const ps = get('Metadata/project_settings.config');
  const ms = get('Metadata/model_settings.config');
  if (ps) {
    try {
      const j = JSON.parse(new TextDecoder().decode(ps));
      if (Array.isArray(j.filament_colour)) palette = j.filament_colour.map((x: string) => normColor(x) ?? '#cccccc');
    } catch {
      /* configurazione non leggibile: si ignorano i colori */
    }
  }
  if (!ms) return { colors, extruders, names, parts, palette };
  const xml = new TextDecoder().decode(ms);
  const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g;
  let m: RegExpExecArray | null;
  while ((m = objRe.exec(xml))) {
    const id = attrs(m[1]).id;
    // estrusore delle parti (0 o assente = quello dell'oggetto)
    const pr = /<part\b([^>]*)>([\s\S]*?)<\/part>/g;
    let pm: RegExpExecArray | null;
    while ((pm = pr.exec(m[2]))) {
      const pa = attrs(pm[1]);
      const ex = /<metadata\b[^>]*key="extruder"[^>]*value="(\d+)"/.exec(pm[2]) ?? /<metadata\b[^>]*value="(\d+)"[^>]*key="extruder"/.exec(pm[2]);
      if (pa.id && ex && Number(ex[1]) >= 1) {
        let mp = parts.get(id);
        if (!mp) parts.set(id, (mp = new Map()));
        mp.set(pa.id, Number(ex[1]));
      }
    }
    // metadati dell'oggetto (non delle parti interne)
    const own = m[2].replace(/<part\b[\s\S]*?<\/part>/g, '');
    const meta = new Map<string, string>();
    const mr = /<metadata\b([^>]*)\/?>/g;
    let q: RegExpExecArray | null;
    while ((q = mr.exec(own))) {
      const a = attrs(q[1]);
      if (a.key) meta.set(a.key, a.value ?? '');
    }
    if (meta.get('name')) names.set(id, meta.get('name')!);
    const ex = Number(meta.get('extruder'));
    if (ex >= 1) {
      extruders.set(id, ex);
      if (palette[ex - 1]) colors.set(id, palette[ex - 1]);
    }
  }
  return { colors, extruders, names, parts, palette };
}

/**
 * PrusaSlicer (best-effort): Metadata/Slic3r_PE_model.config (estrusore per oggetto e per
 * volume = intervallo di triangoli della mesh dell'oggetto) e Metadata/Slic3r_PE.config
 * (colori degli estrusori o dei filamenti).
 */
function readPrusaConfig(get: (p: string) => Uint8Array | undefined) {
  const objects = new Map<string, { extruder?: number; volumes: { first: number; last: number; extruder: number }[] }>();
  let palette: string[] = [];
  const cfg = get('Metadata/Slic3r_PE.config');
  if (cfg) {
    const txt = new TextDecoder().decode(cfg);
    const list = (k: string) => {
      const m = new RegExp(`^;\\s*${k}\\s*=\\s*(.*)$`, 'm').exec(txt);
      return m ? m[1].split(';').map((x) => normColor(x.replace(/"/g, '').trim()) ?? '') : [];
    };
    const ex = list('extruder_colour'), fil = list('filament_colour');
    const n = Math.max(ex.length, fil.length);
    for (let i = 0; i < n; i++) palette.push(ex[i] || fil[i] || DEFAULT_FILAMENT_COLORS[i % DEFAULT_FILAMENT_COLORS.length]);
    if (!ex.some(Boolean) && !fil.some(Boolean)) palette = [];
  }
  const mc = get('Metadata/Slic3r_PE_model.config');
  if (mc) {
    const xml = new TextDecoder().decode(mc);
    const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g;
    let m: RegExpExecArray | null;
    while ((m = objRe.exec(xml))) {
      const id = attrs(m[1]).id;
      const own = m[2].replace(/<volume\b[\s\S]*?<\/volume>/g, '');
      const ex = metaValue(own, 'extruder');
      const entry = { extruder: ex && ex >= 1 ? ex : undefined, volumes: [] as { first: number; last: number; extruder: number }[] };
      const vr = /<volume\b([^>]*)>([\s\S]*?)<\/volume>/g;
      let v: RegExpExecArray | null;
      while ((v = vr.exec(m[2]))) {
        const a = attrs(v[1]);
        const vex = metaValue(v[2], 'extruder');
        if (vex && vex >= 1) entry.volumes.push({ first: Number(a.firstid), last: Number(a.lastid), extruder: vex });
      }
      objects.set(id, entry);
    }
  }
  return { objects, palette };
}

function metaValue(xml: string, key: string): number | undefined {
  const re = /<metadata\b([^>]*)\/?>/g;
  let q: RegExpExecArray | null;
  while ((q = re.exec(xml))) {
    const a = attrs(q[1]);
    if (a.key === key) return Number(a.value);
  }
  return undefined;
}
