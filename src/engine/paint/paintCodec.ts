/**
 * Codifica della pittura multicolore usata dagli slicer (stesso formato in
 * PrusaSlicer `slic3rpe:mmu_segmentation`, Bambu Studio / OrcaSlicer `paint_color`).
 *
 * Ogni triangolo del 3MF porta una stringa esadecimale che descrive un albero:
 * il triangolo può essere suddiviso (1, 2 o 3 lati divisi a metà → 2, 3 o 4 figli)
 * e ogni foglia ha uno stato = numero dell'estrusore/filamento (1 = primo; 0 = non dipinto).
 *
 * Flusso di bit (riferimento: TriangleSelector::serialize/deserialize e
 * FacetsAnnotation::get_triangle_as_string di PrusaSlicer/Bambu Studio):
 *  - nodo: 2 bit = numero di lati divisi (0 = foglia);
 *  - nodo diviso: 2 bit = lato speciale, poi i figli in ordine INVERSO (ultimo per primo);
 *  - foglia con stato < 3: 2 bit di stato; con stato ≥ 3: bit 11, eventuali nibble 1111
 *    (+15 ciascuno) e infine 4 bit con (stato − 3) residuo;
 *  - i bit si raggruppano in nibble (bit 0 = meno significativo) e la stringa contiene
 *    i nibble in ordine inverso (l'ultimo carattere è il primo nibble), cifre MAIUSCOLE.
 */
export type PaintNode = { state: number } | { split: 1 | 2 | 3; special: number; children: PaintNode[] };

export const MAX_PAINT_STATE = 32;

/** Stringa per un triangolo intero di un solo colore (stato > 0). */
export function encodeState(state: number): string {
  return encodeTree({ state });
}

export function encodeTree(node: PaintNode): string {
  const bits: number[] = [];
  const push2 = (v: number) => bits.push(v & 1, (v >> 1) & 1);
  const rec = (n: PaintNode) => {
    if ('state' in n) {
      push2(0);
      let s = n.state;
      if (s >= 3) {
        bits.push(1, 1);
        s -= 3;
        while (s >= 15) {
          bits.push(1, 1, 1, 1);
          s -= 15;
        }
        for (let i = 0; i < 4; i++) bits.push((s >> i) & 1);
      } else push2(s);
    } else {
      push2(n.split);
      push2(n.special);
      for (let i = n.split; i >= 0; i--) rec(n.children[i]);
    }
  };
  rec(node);
  let out = '';
  for (let i = 0; i < bits.length; i += 4) {
    const v = bits[i] | (bits[i + 1] << 1) | (bits[i + 2] << 2) | (bits[i + 3] << 3);
    out = v.toString(16).toUpperCase() + out;
  }
  return out;
}

/** Decodifica una stringa (null se vuota o non valida). */
export function decodeTree(str: string): PaintNode | null {
  const s = str.trim();
  if (!s || !/^[0-9A-Fa-f]+$/.test(s)) return null;
  const nibbles: number[] = [];
  for (let i = s.length - 1; i >= 0; i--) nibbles.push(parseInt(s[i], 16));
  let p = 0;
  const next = () => {
    if (p >= nibbles.length) throw new Error('flusso troncato');
    return nibbles[p++];
  };
  const rec = (depth: number): PaintNode => {
    if (depth > 64) throw new Error('suddivisione troppo profonda');
    const code = next();
    const split = code & 3;
    if (split === 0) {
      let state = code >> 2;
      if (state === 3) {
        let n = next();
        let extra = 0;
        while (n === 15) {
          extra += 15;
          n = next();
        }
        state = 3 + n + extra;
      }
      return { state };
    }
    const special = code >> 2;
    if (special > 2 || (split === 3 && special !== 0)) throw new Error('divisione non valida');
    const children: PaintNode[] = new Array(split + 1);
    for (let i = split; i >= 0; i--) children[i] = rec(depth + 1);
    return { split: split as 1 | 2 | 3, special, children };
  };
  try {
    return rec(0);
  } catch {
    return null;
  }
}

/** Stato unico se l'albero è una foglia, altrimenti null. */
export const leafState = (n: PaintNode): number | null => ('state' in n ? n.state : null);
