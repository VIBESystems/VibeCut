import { strToU8, zipSync } from 'fflate';
import { encodeState } from '../paint/paintCodec';
import type { IndexedMesh } from '../types';

/**
 * Esportazione STL / OBJ (+MTL) / 3MF (Fase 8).
 * Ogni elemento esportato è una mesh nello spazio locale + matrice mondo
 * (column-major, convenzione three.js) + nome + colore/materiale.
 */
export interface ExportItem {
  name: string;
  mesh: IndexedMesh;
  /** matrice locale → mondo (16 valori column-major) */
  matrix: number[];
  color: string;
  materialName?: string;
  /** componenti con lo stesso gruppo diventano parti di un unico oggetto 3MF */
  group?: { id: string; name: string } | null;
  /** colori per triangolo (numero di filamento, 0 = filamento base) */
  faceColors?: Uint8Array | null;
  /** filamento base del componente (1 = primo) */
  filament?: number;
}

/** Opzioni dei colori per gli slicer. */
export interface PaintExport {
  /** colori dei filamenti (indice 0 = filamento 1) */
  filaments: string[];
}

/** Filamento di ogni triangolo (0 = nessuno: lo decide lo slicer). */
export function triangleStates(it: ExportItem): Uint8Array | null {
  const nT = it.mesh.indices.length / 3;
  if (!it.faceColors && !it.filament) return null;
  const out = new Uint8Array(nT);
  for (let t = 0; t < nT; t++) out[t] = it.faceColors?.[t] || it.filament || 0;
  return out;
}

export interface ExportFile {
  name: string;
  data: Uint8Array;
}

const det3 = (m: number[]) => m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);

/** Posizioni trasformate nel mondo (Float64 → Float32) e indici con orientamento corretto. */
export function bake(item: ExportItem): IndexedMesh {
  const P = item.mesh.positions, m = item.matrix;
  const out = new Float32Array(P.length);
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2];
    out[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
    out[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    out[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  }
  let I = item.mesh.indices;
  if (det3(m) < 0) {
    I = new Uint32Array(I);
    for (let f = 0; f < I.length; f += 3) [I[f + 1], I[f + 2]] = [I[f + 2], I[f + 1]];
  }
  return { positions: out, indices: I };
}

export function safeName(n: string): string {
  return n.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || 'componente';
}

// ------------------------------------------------------------------ STL

/** STL binario di più elementi (fusi in un unico file, coordinate mondo). */
export function writeSTL(items: ExportItem[]): Uint8Array {
  const baked = items.map(bake);
  const nT = baked.reduce((s, m) => s + m.indices.length / 3, 0);
  const buf = new ArrayBuffer(84 + nT * 50);
  const view = new DataView(buf);
  const header = strToU8(`VibeCut STL ${items.map((i) => i.name).join(', ')}`.slice(0, 79));
  new Uint8Array(buf, 0, header.length).set(header);
  view.setUint32(80, nT, true);
  let o = 84;
  for (const m of baked) {
    const p = m.positions;
    for (let t = 0; t < m.indices.length; t += 3) {
      const a = 3 * m.indices[t], b = 3 * m.indices[t + 1], c = 3 * m.indices[t + 2];
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      view.setFloat32(o, nx, true); view.setFloat32(o + 4, ny, true); view.setFloat32(o + 8, nz, true);
      o += 12;
      for (const v of [a, b, c]) {
        view.setFloat32(o, p[v], true); view.setFloat32(o + 4, p[v + 1], true); view.setFloat32(o + 8, p[v + 2], true);
        o += 12;
      }
      o += 2;
    }
  }
  return new Uint8Array(buf);
}

// ------------------------------------------------------------------ OBJ + MTL

const hexToRgb = (h: string) => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(h) ?? ['', 'cc', 'cc', 'cc'];
  return [1, 2, 3].map((i) => parseInt(m[i], 16) / 255);
};
const num = (v: number) => {
  const s = v.toPrecision(9);
  return s.includes('e') ? String(v) : s.replace(/\.?0+$/, '');
};

/**
 * OBJ (un `o` per elemento, coordinate mondo) e MTL con il colore di ciascun elemento.
 * Con `paint`, i triangoli dipinti usano un materiale per filamento (`usemtl filamento_N`):
 * Bambu Studio, OrcaSlicer e PrusaSlicer importano questi colori.
 */
export function writeOBJ(items: ExportItem[], mtlName: string | null, paint?: PaintExport | null): { obj: Uint8Array; mtl: Uint8Array | null } {
  const chunks: string[] = [`# VibeCut — ${items.length} oggetti, unità: mm\n`];
  if (mtlName) chunks.push(`mtllib ${mtlName}\n`);
  let base = 1;
  const mtl: string[] = ['# VibeCut\n'];
  const usedFil = new Set<number>();
  items.forEach((it, k) => {
    const m = bake(it);
    const states = mtlName && paint ? triangleStates(it) : null;
    const mat = `mat_${k + 1}_${safeName(it.materialName ?? it.name).replace(/\s/g, '_')}`;
    chunks.push(`o ${safeName(it.name)}\n`);
    if (mtlName) {
      chunks.push(`usemtl ${mat}\n`);
      const [r, g, b] = hexToRgb(it.color);
      mtl.push(`newmtl ${mat}\nKd ${num(r)} ${num(g)} ${num(b)}\nKa 0 0 0\nd 1\n\n`);
    }
    const P = m.positions;
    let s = '';
    for (let i = 0; i < P.length; i += 3) {
      s += `v ${num(P[i])} ${num(P[i + 1])} ${num(P[i + 2])}\n`;
      if (s.length > 1 << 20) {
        chunks.push(s);
        s = '';
      }
    }
    const I = m.indices;
    let curMat = -1;
    for (let t = 0; t < I.length; t += 3) {
      if (states) {
        const st = states[t / 3];
        if (st !== curMat) {
          curMat = st;
          if (st) usedFil.add(st);
          s += st ? `usemtl filamento_${st}\n` : `usemtl ${mat}\n`;
        }
      }
      s += `f ${I[t] + base} ${I[t + 1] + base} ${I[t + 2] + base}\n`;
      if (s.length > 1 << 20) {
        chunks.push(s);
        s = '';
      }
    }
    chunks.push(s);
    base += P.length / 3;
  });
  for (const k of [...usedFil].sort((a, b) => a - b)) {
    const [r, g, b] = hexToRgb(paint!.filaments[k - 1] ?? '#888888');
    mtl.push(`newmtl filamento_${k}\nKd ${num(r)} ${num(g)} ${num(b)}\nKa 0 0 0\nd 1\n\n`);
  }
  return { obj: concat(chunks.map((c) => strToU8(c))), mtl: mtlName ? strToU8(mtl.join('')) : null };
}

// ------------------------------------------------------------------ 3MF

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** matrice column-major three.js → 12 valori della specifica 3MF (vettori riga) */
export const to3mfTransform = (e: number[]) => [e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10], e[12], e[13], e[14]].map(num).join(' ');

/**
 * 3MF (core 1.x, unità mm). Un oggetto mesh per componente (coordinate locali)
 * con materiale/colore (`basematerials`), posizione nella trasformazione dell'elemento
 * della build. I componenti dello stesso gruppo diventano un oggetto composto
 * (`components`): Bambu Studio e PrusaSlicer li aprono come parti di un unico oggetto.
 *
 * Con `paint` (1.2.0) ogni triangolo con un filamento porta la pittura multicolore degli
 * slicer: `paint_color` (Bambu Studio, OrcaSlicer) e `slic3rpe:mmu_segmentation`
 * (PrusaSlicer), più il colore del filamento come proprietà del triangolo (specifica 3MF,
 * per gli altri programmi). I triangoli senza filamento restano allo slicer.
 */
export function write3MF(items: ExportItem[], opts: { title?: string; application?: string; paint?: PaintExport | null } = {}): Uint8Array {
  const parts: Uint8Array[] = [];
  const w = (s: string) => parts.push(strToU8(s));
  const states = items.map((it) => (opts.paint ? triangleStates(it) : null));
  const painted = states.some((x) => x?.some((v) => v > 0));
  const fil = opts.paint?.filaments ?? [];
  let nFil = 0;
  if (painted) {
    nFil = fil.length;
    for (const x of states) if (x) for (let i = 0; i < x.length; i++) if (x[i] > nFil) nFil = x[i];
  }
  const codes = new Map<number, string>();
  const code = (st: number) => {
    let c = codes.get(st);
    if (!c) codes.set(st, (c = encodeState(st)));
    return c;
  };
  w(`<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="it-IT" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"${painted ? ' xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06"' : ''}>\n`);
  if (painted) w(` <metadata name="slic3rpe:MmPaintingVersion">1</metadata>\n`);
  w(` <metadata name="Application">${esc(opts.application ?? 'VibeCut')}</metadata>\n`);
  if (opts.title) w(` <metadata name="Title">${esc(opts.title)}</metadata>\n`);
  w(` <resources>\n  <basematerials id="1">\n`);
  items.forEach((it) => w(`   <base name="${esc(it.materialName ?? it.name)}" displaycolor="${it.color.toUpperCase()}FF" />\n`));
  // filamenti (dopo i materiali dei componenti): proprietà dei triangoli dipinti
  for (let k = 1; k <= nFil; k++) w(`   <base name="Filamento ${k}" displaycolor="${(fil[k - 1] ?? '#888888').toUpperCase()}FF" />\n`);
  w(`  </basematerials>\n`);
  let nextId = 2;
  const objId: number[] = [];
  items.forEach((it, k) => {
    const id = nextId++;
    objId.push(id);
    w(`  <object id="${id}" type="model" name="${esc(it.name)}" pid="1" pindex="${k}">\n   <mesh>\n    <vertices>\n`);
    const P = it.mesh.positions;
    let s = '';
    for (let i = 0; i < P.length; i += 3) {
      s += `     <vertex x="${num(P[i])}" y="${num(P[i + 1])}" z="${num(P[i + 2])}" />\n`;
      if (s.length > 1 << 20) {
        w(s);
        s = '';
      }
    }
    w(s + `    </vertices>\n    <triangles>\n`);
    s = '';
    const I = it.mesh.indices;
    // una matrice speculare invertirebbe le normali: nel 3MF la trasformazione resta, si invertono i triangoli
    const flip = det3(it.matrix) < 0;
    const st = states[k];
    for (let t = 0; t < I.length; t += 3) {
      const tri = flip ? `     <triangle v1="${I[t]}" v2="${I[t + 2]}" v3="${I[t + 1]}"` : `     <triangle v1="${I[t]}" v2="${I[t + 1]}" v3="${I[t + 2]}"`;
      const f = st ? st[t / 3] : 0;
      s += f ? `${tri} pid="1" p1="${items.length + f - 1}" paint_color="${code(f)}" slic3rpe:mmu_segmentation="${code(f)}" />\n` : `${tri} />\n`;
      if (s.length > 1 << 20) {
        w(s);
        s = '';
      }
    }
    w(s + `    </triangles>\n   </mesh>\n  </object>\n`);
  });
  // gruppi → oggetti composti
  const build: string[] = [];
  const groups = new Map<string, number[]>();
  items.forEach((it, k) => {
    if (it.group) {
      const l = groups.get(it.group.id);
      if (l) l.push(k);
      else groups.set(it.group.id, [k]);
    } else build.push(`  <item objectid="${objId[k]}" transform="${to3mfTransform(it.matrix)}" />\n`);
  });
  for (const [, ks] of groups) {
    const id = nextId++;
    w(`  <object id="${id}" type="model" name="${esc(items[ks[0]].group!.name)}">\n   <components>\n`);
    for (const k of ks) w(`    <component objectid="${objId[k]}" transform="${to3mfTransform(items[k].matrix)}" />\n`);
    w(`   </components>\n  </object>\n`);
    build.push(`  <item objectid="${id}" />\n`);
  }
  w(` </resources>\n <build>\n${build.join('')} </build>\n</model>\n`);
  const model = concat(parts);
  return zipSync(
    {
      '[Content_Types].xml': strToU8(
        `<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>\n`,
      ),
      '_rels/.rels': strToU8(
        `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>\n`,
      ),
      '3D/3dmodel.model': model,
    },
    { level: 6 },
  );
}

export function concat(chunks: Uint8Array[]): Uint8Array {
  const n = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export function zipFiles(files: ExportFile[]): Uint8Array {
  const used = new Map<string, number>();
  const entries: Record<string, Uint8Array> = {};
  for (const f of files) {
    let n = f.name;
    const k = used.get(n) ?? 0;
    used.set(n, k + 1);
    if (k) n = n.replace(/(\.[^.]+)$/, ` (${k + 1})$1`);
    entries[n] = f.data;
  }
  return zipSync(entries, { level: 6 });
}
