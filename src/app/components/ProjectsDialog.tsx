import { useEffect, useState } from 'react';
import type { ProjectSummary } from '../../model/projectDb';
import { AUTOSAVE_ID } from '../../model/projectDb';
import { useServices } from '../AppContext';
import { useScene } from '../store/sceneStore';

const date = (t: number) => new Date(t).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });
const mb = (b: number) => `${(b / 1048576).toLocaleString('it-IT', { maximumFractionDigits: 1 })} MB`;

/** Finestra Progetti (Fase 9): salvati nel browser con IndexedDB. */
export function ProjectsDialog({ onClose }: { onClose: () => void }) {
  const svc = useServices();
  const project = useScene((s) => s.project);
  const busy = useScene((s) => s.operations.length > 0);
  const [list, setList] = useState<ProjectSummary[] | null>(null);
  const [name, setName] = useState(project.name);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<ProjectSummary | null>(null);
  const [storage, setStorage] = useState<{ geometries: number; bytes: number; quota: number | null; usage: number | null } | null>(null);

  const refresh = async () => {
    if (!svc) return;
    setList((await svc.projects.list()).filter((p) => p.id !== AUTOSAVE_ID));
    setStorage(await svc.projects.storage());
  };
  useEffect(() => {
    void refresh();
  }, [svc]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!svc) return null;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal wide" role="dialog" aria-modal="true" aria-labelledby="prj-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="prj-title">Progetti</h2>
        <p className="hint">I progetti sono salvati solo in questo browser (IndexedDB): modello originale, geometrie di lavoro, componenti, colori, tagli, percorsi, incastri, riparazioni, impostazioni e cronologia completa.</p>
        <div className="form-grid">
          <span>Nome</span>
          <input className="text" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="btn-row">
          <button className="btn primary" disabled={busy} onClick={async () => (await svc.projects.save(name)) && refresh()}>
            {project.id ? 'Salva' : 'Salva progetto'}
          </button>
          {project.id && (
            <button className="btn" disabled={busy} onClick={async () => (await svc.projects.save(name, true)) && refresh()}>
              Salva come nuovo
            </button>
          )}
        </div>
        <h3>Progetti salvati</h3>
        {list === null ? (
          <p className="hint">Caricamento…</p>
        ) : list.length === 0 ? (
          <p className="hint">Nessun progetto salvato.</p>
        ) : (
          <table className="mini projects">
            <thead>
              <tr>
                <th>Nome</th>
                <th>Modificato</th>
                <th>Comp.</th>
                <th>Dimensione</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.id} className={p.id === project.id ? 'current' : ''}>
                  <td>
                    {renaming === p.id ? (
                      <input
                        className="text"
                        autoFocus
                        defaultValue={p.name}
                        onBlur={async (e) => {
                          await svc.projects.rename(p.id, e.target.value.trim() || p.name);
                          setRenaming(null);
                          void refresh();
                        }}
                        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                      />
                    ) : (
                      <span onDoubleClick={() => setRenaming(p.id)} title="Doppio clic per rinominare">
                        {p.name}
                      </span>
                    )}
                  </td>
                  <td>{date(p.updatedAt)}</td>
                  <td>{p.components}</td>
                  <td>{mb(p.bytes)}</td>
                  <td className="actions">
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={async () => {
                        if (await svc.projects.open(p.id)) onClose();
                      }}
                    >
                      Apri
                    </button>
                    <button className="btn" onClick={() => setRenaming(p.id)}>
                      Rinomina
                    </button>
                    <button className="btn" onClick={() => setConfirmDel(p)}>
                      Elimina
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {confirmDel && (
          <div className="verdict-box bad confirm">
            Eliminare definitivamente "{confirmDel.name}" da questo browser? L'operazione non è annullabile.
            <div className="btn-row">
              <button onClick={() => setConfirmDel(null)}>Annulla</button>
              <button
                className="danger"
                onClick={async () => {
                  await svc.projects.remove(confirmDel.id);
                  setConfirmDel(null);
                  void refresh();
                }}
              >
                Elimina
              </button>
            </div>
          </div>
        )}
        {storage && (
          <p className="hint">
            Archivio locale: {storage.geometries} geometrie, {mb(storage.bytes)}
            {storage.quota ? ` · spazio disponibile per il sito ${mb(storage.quota)}` : ''}.
          </p>
        )}
        <div className="modal-actions">
          <button onClick={onClose}>Chiudi</button>
        </div>
      </div>
    </div>
  );
}
