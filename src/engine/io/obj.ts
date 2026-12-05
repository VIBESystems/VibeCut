import type { ImportedObject } from './types';

/**
 * Parser Wavefront OBJ (solo geometria).
 *
 * Supporta: `v` (eventuali colori/peso ignorati), `f` con indici `v`, `v/vt`,
 * `v//vn`, `v/vt/vn`, indici negativi (relativi), poligoni con più di 3 vertici
 * (triangolati a ventaglio: corretti per poligoni convessi, come prodotti dagli
 * esportatori comuni), continuazione di riga con `\`, oggetti `o`.
 * Ogni `o` diventa un oggetto separato; senza `o` il file è un unico oggetto.
 * Ignora normali, UV, materiali, linee e punti: il motore ricalcola la topologia.
 * Unità: l'OBJ non ne definisce; si assume il millimetro.
 */
export function parseOBJ(buffer: ArrayBuffer, fileName = 'model.obj'): ImportedObject[] {
  const text = new TextDecoder().decode(new Uint8Array(buffer));
  const verts: number[] = [];
  const objects: { name: string; tris: number[] }[] = [];
  let current: { name: string; tris: number[] } | null = null;
  let skippedFaces = 0;
  let polygonFaces = 0;
  const baseName = fileName.replace(/\.[^.]+$/, '');

  const ensure = () => {
    if (!current) {
      current = { name: baseName, tris: [] };
      objects.push(current);
    }
    return current;
  };

  let start = 0;
  let pending = '';
  const n = text.length;
  while (start <= n) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = n;
    let line = text.slice(start, end);
    start = end + 1;
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (line.endsWith('\\')) {
      pending += line.slice(0, -1) + ' ';
      continue;
    }
    if (pending) {
      line = pending + line;
      pending = '';
    }
    const c0 = line.charCodeAt(0);
    if (c0 === 118 /* v */ && (line.charCodeAt(1) === 32 || line.charCodeAt(1) === 9)) {
      const parts = line.trim().split(/\s+/);
      verts.push(+parts[1], +parts[2], +parts[3]);
    } else if (c0 === 102 /* f */ && (line.charCodeAt(1) === 32 || line.charCodeAt(1) === 9)) {
      const parts = line.trim().split(/\s+/);
      const nv = verts.length / 3;
      const idx: number[] = [];
      let bad = false;
      for (let i = 1; i < parts.length; i++) {
        const s = parts[i];
        const slash = s.indexOf('/');
        const raw = parseInt(slash < 0 ? s : s.slice(0, slash), 10);
        if (!Number.isFinite(raw) || raw === 0) {
          bad = true;
          break;
        }
        const v = raw > 0 ? raw - 1 : nv + raw;
        if (v < 0 || v >= nv) {
          bad = true;
          break;
        }
        idx.push(v);
      }
      if (bad || idx.length < 3) {
        skippedFaces++;
        continue;
      }
      if (idx.length > 3) polygonFaces++;
      const o = ensure();
      for (let i = 1; i + 1 < idx.length; i++) o.tris.push(idx[0], idx[i], idx[i + 1]);
    } else if (c0 === 111 /* o */ && (line.charCodeAt(1) === 32 || line.charCodeAt(1) === 9)) {
      // `o` senza nome (es. OBJExporter di three.js): nome del file, numerato se ci sono più oggetti
      const name = line.slice(2).trim() || (objects.length === 0 ? baseName : `${baseName}_${objects.length + 1}`);
      current = { name, tris: [] };
      objects.push(current);
    }
  }

  const out: ImportedObject[] = [];
  for (const o of objects) {
    if (o.tris.length === 0) continue;
    const soup = new Float32Array(o.tris.length * 3);
    for (let i = 0; i < o.tris.length; i++) {
      const v = o.tris[i] * 3;
      soup[i * 3] = verts[v];
      soup[i * 3 + 1] = verts[v + 1];
      soup[i * 3 + 2] = verts[v + 2];
    }
    out.push({ name: o.name, soup, warnings: [] });
  }
  if (out.length === 0) throw new Error('Il file OBJ non contiene facce valide.');
  if (skippedFaces > 0) out[0].warnings.push(`${skippedFaces} facce OBJ ignorate (indici non validi o meno di 3 vertici).`);
  if (polygonFaces > 0) out[0].warnings.push(`${polygonFaces} poligoni con più di 3 lati triangolati a ventaglio (corretto solo per poligoni convessi).`);
  return out;
}
