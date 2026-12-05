/** Mini harness di test condiviso dagli script (niente dipendenze). */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSTL, weldSoup } from '../../src/engine/stl';
import type { IndexedMesh } from '../../src/engine/types';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export interface Result {
  id: string;
  ok: boolean;
  info: string;
}

export class Suite {
  results: Result[] = [];
  constructor(public name: string) {
    console.log(`\n### ${name}`);
  }
  check(id: string, ok: boolean, info = '') {
    this.results.push({ id, ok, info });
    console.log(`${ok ? '✔' : '✘'} ${id}${info ? ': ' + info : ''}`);
    return ok;
  }
  async step(id: string, fn: () => Promise<string | void> | string | void) {
    try {
      const info = await fn();
      return this.check(id, true, info ?? '');
    } catch (e) {
      return this.check(id, false, e instanceof Error ? e.message + (process.env.DEBUG ? '\n' + e.stack : '') : String(e));
    }
  }
  finish(file: string) {
    const ok = this.results.filter((r) => r.ok).length;
    console.log(`\n${ok}/${this.results.length} superati — ${this.name}`);
    mkdirSync(resolve(ROOT, 'test-output'), { recursive: true });
    writeFileSync(resolve(ROOT, 'test-output', file), JSON.stringify(this.results, null, 2));
    process.exit(ok === this.results.length ? 0 : 1);
  }
}

export const near = (a: number, b: number, rel = 1e-6) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(b));
export function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

export function loadModel(file: string): IndexedMesh {
  const buf = readFileSync(resolve(ROOT, 'public/models', file));
  return weldSoup(parseSTL(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)).mesh;
}

/** Cubo chiuso (12 triangoli CCW verso l'esterno) di lato `s` con angolo minimo in `o`. */
export function cube(s = 10, o: [number, number, number] = [0, 0, 0]): IndexedMesh {
  const v: number[] = [];
  for (let i = 0; i < 8; i++) v.push(o[0] + (i & 1 ? s : 0), o[1] + (i & 2 ? s : 0), o[2] + (i & 4 ? s : 0));
  const f = [0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5];
  return { positions: new Float32Array(v), indices: new Uint32Array(f) };
}

/** Unisce più mesh in una sola (vertici non condivisi tra le parti). */
export function merge(...meshes: IndexedMesh[]): IndexedMesh {
  const nV = meshes.reduce((s, m) => s + m.positions.length, 0);
  const nI = meshes.reduce((s, m) => s + m.indices.length, 0);
  const P = new Float32Array(nV);
  const I = new Uint32Array(nI);
  let pv = 0;
  let pi = 0;
  for (const m of meshes) {
    P.set(m.positions, pv);
    for (let i = 0; i < m.indices.length; i++) I[pi + i] = m.indices[i] + pv / 3;
    pv += m.positions.length;
    pi += m.indices.length;
  }
  return { positions: P, indices: I };
}

export function hashMesh(m: IndexedMesh): string {
  let h = 2166136261;
  const u = new Uint32Array(new Float32Array(m.positions).buffer);
  for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i], 16777619);
  for (let i = 0; i < m.indices.length; i++) h = Math.imul(h ^ m.indices[i], 16777619);
  return (h >>> 0).toString(16);
}
