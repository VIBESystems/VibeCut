import { colorCounts, fillRegion, MAX_FILAMENTS, type FillOptions } from '../engine/paint/faceColors';
import { registerOperation } from './operations';

/**
 * Pittura per gli slicer (1.2.0): colori per triangolo (numero di filamento).
 * Ogni operazione crea una nuova versione della geometria che condivide la mesh
 * con quella di partenza (solo i colori cambiano): annulla/ripeti funzionano come
 * per le altre operazioni.
 */
export type PaintAction =
  /** triangoli indicati (pennello, singolo triangolo) */
  | { kind: 'faces'; faces: number[]; color: number }
  /** riempimento dal triangolo `seed` fino agli spigoli / ai cambi di colore */
  | { kind: 'fill'; seed: number; color: number; fill: FillOptions }
  /** tutti i triangoli di un colore → un altro colore */
  | { kind: 'replace'; from: number; to: number }
  /** rimuove tutta la pittura */
  | { kind: 'clear' };

declare module './operations' {
  interface OperationRegistry {
    paint: { type: 'paint'; geometryId: string; action: PaintAction };
  }
}

export interface PaintData {
  [k: string]: unknown;
  /** triangoli modificati */
  changed: number;
  /** triangoli per colore dopo l'operazione (0 = non dipinti) */
  counts: Record<number, number>;
}

const checkColor = (c: number) => {
  if (!Number.isInteger(c) || c < 0 || c > MAX_FILAMENTS) throw new Error(`Filamento non valido: ${c}.`);
};

registerOperation('paint', (req, { store }) => {
  const src = store.get(req.geometryId);
  const nT = src.mesh.indices.length / 3;
  const colors = src.faceColors ? src.faceColors.slice() : new Uint8Array(nT);
  const a = req.action;
  let changed = 0;
  const set = (t: number, c: number) => {
    if (t >= 0 && t < nT && colors[t] !== c) {
      colors[t] = c;
      changed++;
    }
  };
  switch (a.kind) {
    case 'faces':
      checkColor(a.color);
      for (const t of a.faces) set(t, a.color);
      break;
    case 'fill': {
      checkColor(a.color);
      for (const t of fillRegion(src.mesh, src.faceColors, a.seed, a.fill)) set(t, a.color);
      break;
    }
    case 'replace':
      checkColor(a.from);
      checkColor(a.to);
      for (let t = 0; t < nT; t++) if (colors[t] === a.from) set(t, a.to);
      break;
    case 'clear':
      for (let t = 0; t < nT; t++) set(t, 0);
      break;
  }
  if (!changed) return { geometries: [], data: { changed: 0, counts: colorCounts(src.faceColors, nT) } satisfies PaintData };
  const rec = store.derivePaint(src, colors, `Colori: ${src.label.replace(/^Colori: /, '')}`);
  return { geometries: [rec], data: { changed, counts: colorCounts(rec.faceColors, nT) } satisfies PaintData };
});
