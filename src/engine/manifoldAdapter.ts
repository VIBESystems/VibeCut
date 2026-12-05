import type { IndexedMesh } from './types';

/**
 * Adattatore verso Manifold-3D (WASM, Apache-2.0).
 * In Fase 0 Manifold è usato come VALIDATORE INDIPENDENTE: la sua costruzione
 * da mesh fallisce ("Not manifold") se la mesh non è un 2-manifold chiuso e
 * orientato. Fornisce inoltre volume, genere e numero di componenti calcolati
 * con un codice diverso dal nostro (verifica incrociata).
 */
// Tipo minimo del modulo WASM inizializzato (evita di dipendere dai .d.ts interni).
export interface ManifoldWasm {
  Manifold: any;
  Mesh: any;
  CrossSection: any;
  setup(): void;
}

export interface ManifoldCheck {
  ok: boolean;
  error?: string;
  volume?: number;
  surfaceArea?: number;
  genus?: number;
  components?: number;
  numTri?: number;
  ms: number;
}

let modulePromise: Promise<ManifoldWasm> | null = null;

/** Inizializza (una volta) il modulo WASM. `locateFile` serve nel browser (URL del .wasm). */
export function initManifold(locateWasm?: () => string): Promise<ManifoldWasm> {
  if (!modulePromise) {
    modulePromise = (async () => {
      const { default: Module } = await import('manifold-3d');
      const wasm = (await (Module as any)(locateWasm ? { locateFile: () => locateWasm() } : {})) as ManifoldWasm;
      wasm.setup();
      return wasm;
    })();
  }
  return modulePromise;
}

export function manifoldCheck(wasm: ManifoldWasm, mesh: IndexedMesh): ManifoldCheck {
  const t0 = performance.now();
  const { Manifold, Mesh } = wasm;
  let m: any = null;
  try {
    const mm = new Mesh({
      numProp: 3,
      vertProperties: new Float32Array(mesh.positions),
      triVerts: new Uint32Array(mesh.indices),
    });
    m = new Manifold(mm);
    const status = m.status();
    if (status !== 'NoError') return { ok: false, error: String(status), ms: performance.now() - t0 };
    const parts = m.decompose();
    const components = parts.length;
    for (const p of parts) p.delete();
    return {
      ok: true,
      volume: m.volume(),
      surfaceArea: m.surfaceArea(),
      genus: m.genus(),
      components,
      numTri: m.numTri(),
      ms: performance.now() - t0,
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), ms: performance.now() - t0 };
  } finally {
    if (m) m.delete();
  }
}
