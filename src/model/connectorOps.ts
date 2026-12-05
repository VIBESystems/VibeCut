import { buildConnectors, ConnectorError, type ConnectorCheck, type ConnectorParams, type ConnectorPlacement } from '../engine/connectors';
import { diagnoseMesh, type MeshDiagnostics } from '../engine/repair/meshDiagnostics';
import { registerOperation } from './operations';

/**
 * Incastri (Fase 6). Riceve le geometrie di PARTENZA delle due parti (prima di
 * eventuali incastri precedenti: modificare un incastro = ricalcolare da quelle) e
 * restituisce A', B' e gli eventuali perni separati. Se una verifica fallisce
 * (sede che sfonda, radice fuori dalla parte, interferenza, incastri troppo vicini)
 * l'operazione viene rifiutata: nessuna geometria difettosa entra nel documento.
 */
declare module './operations' {
  interface OperationRegistry {
    connectors: { type: 'connectors'; geometryA: string; geometryB: string; placements: ConnectorPlacement[]; params: ConnectorParams };
  }
}

export interface ConnectorData {
  [k: string]: unknown;
  checks: ConnectorCheck[];
  spacing: { minDistance: number; required: number; ok: boolean };
  volumes: { aBefore: number; aAfter: number; bBefore: number; bAfter: number; dowels: number };
  analyses: MeshDiagnostics[];
  dowelCount: number;
}

registerOperation('connectors', async (req, { store, manifold, progress }) => {
  const a = store.get(req.geometryA);
  const b = store.get(req.geometryB);
  const wasm = await manifold();
  progress(`Generazione di ${req.placements.length} incastri (booleane Manifold)`);
  let res;
  try {
    res = buildConnectors(wasm, a.mesh, b.mesh, req.placements, req.params);
  } catch (e) {
    if (e instanceof ConnectorError) throw new Error(e.message);
    throw e;
  }
  if (!res.ok) {
    const lines = res.checks.filter((c) => !c.ok).map((c) => `Incastro ${c.index + 1}: ${c.problems.join('; ')}.`);
    if (!res.spacing.ok) lines.push(`Incastri troppo vicini: ${res.spacing.minDistance.toFixed(2)} mm tra i centri, servono almeno ${res.spacing.required.toFixed(2)} mm.`);
    throw new Error(`Incastri non creati: ${lines.join(' ')}`);
  }
  progress('Verifica delle parti');
  const geoms = [store.create(res.a, 'Incastri: parte A', { from: [a] }), store.create(res.b, 'Incastri: parte B', { from: [b] }), ...res.dowels.map((d, i) => store.create(d, `Perno ${i + 1}`))];
  const analyses = geoms.map((g) => diagnoseMesh(g.mesh, wasm, { selfIntersections: false }));
  const bad = analyses.findIndex((d) => !(d.topology.closed && d.manifold.ok));
  if (bad >= 0) throw new Error(`Incastri non creati: la parte ${bad + 1} risultante non è un solido valido.`);
  const data: ConnectorData = { checks: res.checks, spacing: res.spacing, volumes: res.volumes, analyses, dowelCount: res.dowels.length };
  return { geometries: geoms, data };
});
