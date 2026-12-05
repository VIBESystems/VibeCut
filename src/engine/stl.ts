import type { IndexedMesh } from './types';

/**
 * Parser STL (binario e ASCII) → triangle soup (9 float per triangolo).
 */
export function parseSTL(buffer: ArrayBuffer): Float32Array {
  const view = new DataView(buffer);
  if (buffer.byteLength >= 84) {
    const n = view.getUint32(80, true);
    if (84 + n * 50 === buffer.byteLength) return parseBinary(view, n);
  }
  const text = new TextDecoder().decode(new Uint8Array(buffer));
  if (/^\s*solid/i.test(text) && /vertex/i.test(text)) return parseAscii(text);
  // Alcuni STL binari hanno header che inizia con "solid" e dimensione incoerente.
  if (buffer.byteLength >= 84) {
    const n = view.getUint32(80, true);
    if (84 + n * 50 <= buffer.byteLength) return parseBinary(view, n);
  }
  throw new Error('File STL non riconosciuto (né binario né ASCII valido).');
}

function parseBinary(view: DataView, n: number): Float32Array {
  const out = new Float32Array(n * 9);
  let o = 84;
  for (let i = 0; i < n; i++) {
    o += 12; // normale ignorata: viene ricalcolata dalla geometria
    for (let k = 0; k < 9; k++) {
      out[i * 9 + k] = view.getFloat32(o, true);
      o += 4;
    }
    o += 2;
  }
  return out;
}

function parseAscii(text: string): Float32Array {
  const re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g;
  const vals: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) vals.push(+m[1], +m[2], +m[3]);
  if (vals.length % 9 !== 0) throw new Error('STL ASCII malformato: numero di vertici non multiplo di 3.');
  return new Float32Array(vals);
}

export interface WeldStats {
  inputTriangles: number;
  weldedVertices: number;
  removedDegenerate: number;
}

/**
 * Saldatura esatta dei vertici (coordinate float32 identiche).
 * Lo STL non ha topologia: senza saldatura ogni triangolo sarebbe isolato.
 * Rimuove i triangoli con vertici ripetuti (degeneri topologici).
 */
export function weldSoup(soup: Float32Array, faceAttr?: Uint8Array | null): { mesh: IndexedMesh; stats: WeldStats; faceAttr?: Uint8Array } {
  const nT = soup.length / 9;
  const attrOut = faceAttr ? new Uint8Array(nT) : null;
  const map = new Map<string, number>();
  const pos: number[] = [];
  const idx = new Uint32Array(nT * 3);
  const f32 = new Float32Array(3);
  const u32 = new Uint32Array(f32.buffer);
  let removed = 0;
  let w = 0;
  for (let t = 0; t < nT; t++) {
    const tri = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const o = t * 9 + k * 3;
      f32[0] = soup[o] + 0; // +0 normalizza -0 → 0
      f32[1] = soup[o + 1] + 0;
      f32[2] = soup[o + 2] + 0;
      const key = u32[0] + ',' + u32[1] + ',' + u32[2];
      let id = map.get(key);
      if (id === undefined) {
        id = pos.length / 3;
        pos.push(f32[0], f32[1], f32[2]);
        map.set(key, id);
      }
      tri[k] = id;
    }
    if (tri[0] === tri[1] || tri[1] === tri[2] || tri[0] === tri[2]) {
      removed++;
      continue;
    }
    if (attrOut) attrOut[w / 3] = faceAttr![t];
    idx[w++] = tri[0];
    idx[w++] = tri[1];
    idx[w++] = tri[2];
  }
  return {
    mesh: { positions: new Float32Array(pos), indices: idx.slice(0, w) },
    stats: { inputTriangles: nT, weldedVertices: pos.length / 3, removedDegenerate: removed },
    ...(attrOut ? { faceAttr: attrOut.slice(0, w / 3) } : {}),
  };
}

/** STL binario da mesh indicizzata (usato dai test per verifiche esterne). */
export function writeBinarySTL(mesh: IndexedMesh): ArrayBuffer {
  const nT = mesh.indices.length / 3;
  const buf = new ArrayBuffer(84 + nT * 50);
  const view = new DataView(buf);
  view.setUint32(80, nT, true);
  const p = mesh.positions;
  let o = 84;
  for (let t = 0; t < nT; t++) {
    const a = mesh.indices[t * 3] * 3;
    const b = mesh.indices[t * 3 + 1] * 3;
    const c = mesh.indices[t * 3 + 2] * 3;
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
  return buf;
}
