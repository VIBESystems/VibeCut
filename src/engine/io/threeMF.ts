import { unzipSync } from 'fflate';
import type { ImportedObject } from './types';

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
 * Ignora materiali, colori, texture, beam lattice, slice: non servono alla geometria.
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
          if (cur) cur.mesh = { verts: [], tris: [], props: [] };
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
  // Bambu Studio: estrusore per oggetto (Metadata/model_settings.config) → colore filamento
  const bambu = readBambuColors(get, norm(rootPath));
  items.forEach((item, idx) => {
    const tris: number[] = [];
    const propCount = new Map<string, number>();
    const typesSeen = new Set<string>();
    const collect = (key: string, tr: M43, depth: number) => {
      if (depth > 32) throw new Error('File 3MF non valido: componenti annidati ciclici o troppo profondi.');
      const o = objects.get(key);
      if (!o) throw new Error(`File 3MF non valido: oggetto "${key}" referenziato ma non definito.`);
      typesSeen.add(o.type);
      if (o.mesh) {
        appendMesh(o.mesh, tr, tris, key);
        for (const pr of o.mesh.props) if (pr) propCount.set(pr, (propCount.get(pr) ?? 0) + 1);
      }
      if (o.components) for (const c of o.components) collect(c.key, mul(c.transform, tr), depth + 1);
    };
    collect(item.key, item.transform, 0);
    if (tris.length === 0) return;
    const soup = new Float32Array(tris.length);
    for (let i = 0; i < tris.length; i++) soup[i] = tris[i] * unitScale;
    const def = objects.get(item.key);
    const w: string[] = [];
    if ([...typesSeen].some((t) => t !== 'model')) w.push(`Oggetto di tipo ${[...typesSeen].join('/')} (non "model").`);
    // materiale: la proprietà prevalente sui triangoli; in mancanza, il colore Bambu dell'estrusore
    let material: ImportedObject['material'];
    if (propCount.size) {
      const [best] = [...propCount].sort((a, b) => b[1] - a[1])[0];
      const [gk, gi] = best.split(':');
      const entry = propGroups.get(gk)?.[Number(gi)];
      if (entry) material = { ...entry };
      if (propCount.size > 1) w.push(`${propCount.size} materiali diversi sui triangoli: usato il prevalente (${material?.name ?? material?.color ?? '?'}).`);
    }
    const bid = item.key.split('#')[1];
    if (!material && bambu.colors.has(bid)) material = { name: `Filamento ${bambu.extruders.get(bid)}`, color: bambu.colors.get(bid) };
    const name = def?.name || bambu.names.get(bid) || (items.length > 1 ? `${baseName}_${idx + 1}` : baseName);
    out.push({ name, soup, warnings: w, material });
  });
  if (out.length === 0) throw new Error('Il file 3MF non contiene triangoli.');
  out[0].warnings.unshift(...warnings);
  if (unitScale !== 1) out[0].warnings.push(`Unità del file: convertite in millimetri (×${unitScale}).`);
  return out;
}

function appendMesh(mesh: MeshData, tr: M43, out: number[], key: string) {
  const V = mesh.verts;
  const nv = V.length / 3;
  const flip = det3(tr) < 0;
  for (let t = 0; t < mesh.tris.length; t += 3) {
    const a = mesh.tris[t], b = mesh.tris[t + 1], c = mesh.tris[t + 2];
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
  const ms = get('Metadata/model_settings.config');
  if (!ms) return { colors, extruders, names };
  const xml = new TextDecoder().decode(ms);
  let palette: string[] = [];
  const ps = get('Metadata/project_settings.config');
  if (ps) {
    try {
      const j = JSON.parse(new TextDecoder().decode(ps));
      if (Array.isArray(j.filament_colour)) palette = j.filament_colour.map((x: string) => normColor(x) ?? '#cccccc');
    } catch {
      /* configurazione non leggibile: si ignorano i colori */
    }
  }
  const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g;
  let m: RegExpExecArray | null;
  while ((m = objRe.exec(xml))) {
    const id = attrs(m[1]).id;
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
  return { colors, extruders, names };
}
