import { useScene } from '../store/sceneStore';

const int = (n: number) => n.toLocaleString('it-IT');

export function StatusBar() {
  const ops = useScene((s) => s.operations);
  const components = useScene((s) => s.doc.components);
  const selection = useScene((s) => s.selection);
  const info = useScene((s) => s.geometryInfo);
  const fps = useScene((s) => s.fps);
  const memory = useScene((s) => s.memory);
  const op = ops[ops.length - 1];
  const triOf = (gid: string) => info[gid]?.stats.triangles ?? 0;
  const tris = components.reduce((s, c) => s + triOf(c.geometryId), 0);
  const sel = selection.length === 1 ? components.find((c) => c.id === selection[0]) : undefined;

  return (
    <footer className="statusbar" role="status" aria-live="polite">
      <div className="sb-left">
        {op ? (
          <>
            <span className="spinner" aria-hidden="true" />
            <span>
              {op.label}
              {op.stage && ` — ${op.stage}`}
            </span>
          </>
        ) : (
          <span className="ready">Pronto</span>
        )}
      </div>
      <div className="sb-mid">
        {components.length} componenti · {int(tris)} triangoli
      </div>
      <div className="sb-right">
        {sel && info[sel.geometryId] && (
          <span className="sb-sel">
            {sel.name}: {int(triOf(sel.geometryId))} △
          </span>
        )}
        {selection.length > 1 && <span className="sb-sel">{selection.length} selezionati</span>}
        <span className="sb-mem" title="Geometrie in memoria nel worker (originali, copie di lavoro e cronologia)">
          {memory.geometries} geom. · {(memory.bytes / 1048576).toLocaleString('it-IT', { maximumFractionDigits: 1 })} MB
        </span>
        <span className="sb-units">mm</span>
        <span className="sb-fps">{fps} fps</span>
      </div>
    </footer>
  );
}
