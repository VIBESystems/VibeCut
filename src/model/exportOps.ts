import { safeName, write3MF, writeOBJ, writeSTL, zipFiles, type ExportFile, type ExportItem } from '../engine/io/exporters';
import { diagnoseMesh } from '../engine/repair/meshDiagnostics';
import { registerOperation } from './operations';

/**
 * Esportazione (Fase 8), eseguita nel worker: verifica delle geometrie, scrittura
 * dei file e, per l'esportazione separata, archivio ZIP. Nessun dato viene
 * inviato al server: i file vengono scaricati dal browser.
 */
export type ExportFormat = 'stl' | 'obj' | '3mf';

export interface ExportRequestItem {
  name: string;
  geometryId: string;
  matrix: number[];
  color: string;
  materialName?: string;
  group?: { id: string; name: string } | null;
  /** filamento base del componente (1 = primo) */
  filament?: number;
}

declare module './operations' {
  interface OperationRegistry {
    export: {
      type: 'export';
      format: ExportFormat;
      items: ExportRequestItem[];
      /** un file con tutti gli elementi, oppure un file per elemento (ZIP) */
      separate: boolean;
      /** 'block': rifiuta l'esportazione se una geometria non è un solido chiuso e manifold */
      verify: 'block' | 'warn' | 'skip';
      colors: boolean;
      baseName: string;
      /** 'relative': coordinate della scena; 'bed': tutta l'esportazione traslata con il punto più basso a Z = 0 (posizioni relative mantenute) */
      placement?: 'relative' | 'bed';
      /** con 'bed': centro della bounding box dell'esportazione portato in questo punto XY (es. centro del piatto) */
      bedCenter?: [number, number] | null;
      /** colori dei filamenti del progetto: con `colors`, 3MF e OBJ portano i colori per triangolo */
      filaments?: string[];
    };
  }
}

export interface ExportCheck {
  name: string;
  triangles: number;
  closed: boolean;
  manifold: boolean;
  problems: string[];
}

export interface ExportData {
  [k: string]: unknown;
  file: ExportFile;
  checks: ExportCheck[];
  warnings: string[];
}

registerOperation('export', async (req, { store, manifold, progress }) => {
  if (!req.items.length) throw new Error('Nessun componente da esportare.');
  const wasm = await manifold();
  const items: ExportItem[] = req.items.map((r) => {
    const g = store.get(r.geometryId);
    return { name: r.name, mesh: g.mesh, matrix: r.matrix, color: r.color, materialName: r.materialName, group: r.group, faceColors: g.faceColors, filament: r.filament };
  });
  const paint = req.colors && req.filaments ? { filaments: req.filaments } : null;
  const anyPaint = items.some((it) => it.faceColors || it.filament);
  if (req.placement === 'bed') {
    // quota minima dell'intera esportazione (coordinate mondo)
    let zmin = Infinity;
    for (const it of items) {
      const P = it.mesh.positions, m = it.matrix;
      for (let i = 0; i < P.length; i += 3) zmin = Math.min(zmin, m[2] * P[i] + m[6] * P[i + 1] + m[10] * P[i + 2] + m[14]);
    }
    let dx = 0, dy = 0;
    if (req.bedCenter) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const it of items) {
        const P = it.mesh.positions, m = it.matrix;
        for (let i = 0; i < P.length; i += 3) {
          const x = m[0] * P[i] + m[4] * P[i + 1] + m[8] * P[i + 2] + m[12];
          const y = m[1] * P[i] + m[5] * P[i + 1] + m[9] * P[i + 2] + m[13];
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
      dx = req.bedCenter[0] - (x0 + x1) / 2;
      dy = req.bedCenter[1] - (y0 + y1) / 2;
    }
    if (Number.isFinite(zmin)) for (const it of items) it.matrix = it.matrix.map((v, k) => (k === 14 ? v - zmin : k === 12 ? v + dx : k === 13 ? v + dy : v));
  }
  const checks: ExportCheck[] = [];
  const warnings: string[] = [];
  if (req.verify !== 'skip') {
    items.forEach((it, i) => {
      progress(`Verifica ${i + 1}/${items.length}: ${it.name}`);
      const d = diagnoseMesh(it.mesh, wasm, { selfIntersections: false });
      const problems = d.issues.filter((x) => x.severity === 'critico' || x.severity === 'grave').map((x) => `${x.label} (${x.count})`);
      checks.push({ name: it.name, triangles: it.mesh.indices.length / 3, closed: d.topology.closed, manifold: d.manifold.ok, problems });
    });
    const bad = checks.filter((c) => !c.closed || !c.manifold || c.problems.length);
    if (bad.length) {
      const msg = `${bad.length} componenti non sono solidi chiusi e validi: ${bad.map((b) => `${b.name} (${b.problems.join(', ') || 'non manifold'})`).join('; ')}.`;
      if (req.verify === 'block') throw new Error(`Esportazione annullata. ${msg} Ripararli con "Analisi e riparazione" o esportare senza blocco.`);
      warnings.push(msg);
    }
  }
  if (req.format === 'stl' && req.colors) warnings.push(anyPaint ? 'Il formato STL non supporta colori: i colori per lo slicer sono stati persi. Per la stampa multicolore esportare in 3MF.' : 'Il formato STL non supporta colori e materiali: esportata solo la geometria.');
  progress('Scrittura del file');
  const base = safeName(req.baseName);
  const one = (list: ExportItem[], name: string): ExportFile[] => {
    if (req.format === 'stl') return [{ name: `${name}.stl`, data: writeSTL(list) }];
    if (req.format === '3mf') return [{ name: `${name}.3mf`, data: write3MF(req.colors ? list : list.map((l) => ({ ...l, color: '#CCCCCC', materialName: undefined })), { title: name, application: 'VibeCut', paint }) }];
    const mtl = req.colors ? `${name}.mtl` : null;
    const r = writeOBJ(list, mtl, paint);
    return r.mtl ? [{ name: `${name}.obj`, data: r.obj }, { name: mtl!, data: r.mtl }] : [{ name: `${name}.obj`, data: r.obj }];
  };
  let files: ExportFile[];
  if (req.separate) files = items.flatMap((it) => one([{ ...it, group: null }], safeName(it.name)));
  else files = one(items, base);
  const file: ExportFile = files.length === 1 ? files[0] : { name: `${base}.zip`, data: zipFiles(files) };
  const data: ExportData = { file, checks, warnings };
  return { geometries: [], data };
});
