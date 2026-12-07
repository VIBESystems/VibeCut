import { parseSTL } from '../stl';
import { parseOBJ } from './obj';
import { parse3MFWithColors } from './threeMF';
import type { ImportedObject, ModelFormat } from './types';

/** Riconosce il formato dall'estensione, con verifica del contenuto. */
export function detectFormat(buffer: ArrayBuffer, fileName: string): ModelFormat {
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  const head = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 512));
  const isZip = head[0] === 0x50 && head[1] === 0x4b; // "PK"
  if (ext === '3mf' || isZip) {
    if (!isZip) throw new Error('Il file .3mf non è un archivio ZIP valido.');
    return '3mf';
  }
  if (ext === 'stl') return 'stl';
  if (ext === 'obj') return 'obj';
  // estensione sconosciuta: prova a riconoscere il contenuto
  const view = new DataView(buffer);
  if (buffer.byteLength >= 84 && 84 + view.getUint32(80, true) * 50 === buffer.byteLength) return 'stl';
  const text = new TextDecoder().decode(head);
  if (/^\s*solid\b/i.test(text)) return 'stl';
  if (/^\s*(#.*\n\s*)*(v|o|g|mtllib)\s/m.test(text)) return 'obj';
  throw new Error(`Formato non supportato: "${fileName}". Formati ammessi: STL, OBJ, 3MF.`);
}

/**
 * Importa un file in uno o più oggetti (triangle soup in mm). `filaments`: colori dei
 * filamenti a cui si riferiscono `faceColors`/`filament` degli oggetti (solo 3MF con colori).
 */
export function importModelFile(buffer: ArrayBuffer, fileName: string, opts: { splitPartialPaint?: boolean } = {}): { format: ModelFormat; objects: ImportedObject[]; filaments?: string[] | null } {
  const format = detectFormat(buffer, fileName);
  const baseName = fileName.replace(/\.[^.]+$/, '');
  switch (format) {
    case 'stl':
      return { format, objects: [{ name: baseName, soup: parseSTL(buffer), warnings: [] }] };
    case 'obj':
      return { format, objects: parseOBJ(buffer, fileName) };
    case '3mf':
      return { format, ...parse3MFWithColors(buffer, fileName, opts) };
  }
}
