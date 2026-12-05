import { useState } from 'react';
import type { ExportFormat } from '../../model/exportOps';
import { useServices } from '../AppContext';
import { useScene } from '../store/sceneStore';
import { NumberField } from './NumberField';

/** Finestra di esportazione (Fase 8). */
export function ExportDialog({ onClose }: { onClose: () => void }) {
  const svc = useServices();
  const selection = useScene((s) => s.selection);
  const busy = useScene((s) => s.operations.length > 0);
  // componenti con filamento o triangoli colorati (stampa multicolore)
  const painted = useScene((s) => s.doc.components.some((c) => c.filament || s.geometryInfo[c.geometryId]?.paint));
  const [format, setFormat] = useState<ExportFormat>('3mf');
  const [scope, setScope] = useState<'visible' | 'selection'>(selection.length ? 'selection' : 'visible');
  const [separate, setSeparate] = useState(false);
  const [placement, setPlacement] = useState<'relative' | 'bed'>('relative');
  const [center, setCenter] = useState(true);
  const [bed, setBed] = useState<[number, number]>([128, 128]);
  const [verify, setVerify] = useState<'block' | 'warn'>('block');
  const [colors, setColors] = useState(true);
  const [name, setName] = useState('vibecut-modello');
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    if (!svc) return;
    setError(null);
    const r = await svc.models.exportFiles({ format, scope, separate, placement, bedCenter: placement === 'bed' && center ? bed : null, verify, colors, baseName: name || 'vibecut-modello' });
    if (r) onClose();
    else setError(svc.models.lastError);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal wide" role="dialog" aria-modal="true" aria-labelledby="exp-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="exp-title">Esporta</h2>
        <div className="form-grid">
          <span>Formato</span>
          <div className="segmented small">
            {(['3mf', 'stl', 'obj'] as ExportFormat[]).map((f) => (
              <button key={f} className={format === f ? 'on' : ''} onClick={() => setFormat(f)}>
                {f.toUpperCase()}
              </button>
            ))}
          </div>
          <span>Contenuto</span>
          <select value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
            <option value="visible">modello completo (componenti visibili)</option>
            <option value="selection" disabled={!selection.length}>
              componenti selezionati ({selection.length})
            </option>
          </select>
          <span>File</span>
          <select value={separate ? 'sep' : 'one'} onChange={(e) => setSeparate(e.target.value === 'sep')}>
            <option value="one">un unico file</option>
            <option value="sep">un file per componente (archivio ZIP)</option>
          </select>
          <span>Posizione</span>
          <select value={placement} onChange={(e) => setPlacement(e.target.value as typeof placement)}>
            <option value="relative">mantieni le posizioni della scena</option>
            <option value="bed">appoggia sul piano (Z = 0), posizioni relative mantenute</option>
          </select>
          {placement === 'bed' && (
            <>
              <span>Centra sul piatto</span>
              <div className="inline-fields">
                <input type="checkbox" checked={center} onChange={(e) => setCenter(e.target.checked)} />
                <NumberField value={bed[0]} step={1} onCommit={(v) => setBed([v, bed[1]])} ariaLabel="Centro X" />
                <NumberField value={bed[1]} step={1} onCommit={(v) => setBed([bed[0], v])} ariaLabel="Centro Y" />
              </div>
            </>
          )}
          <span>Verifica</span>
          <select value={verify} onChange={(e) => setVerify(e.target.value as typeof verify)}>
            <option value="block">solo geometrie chiuse e verificate (blocca se non valide)</option>
            <option value="warn">esporta comunque, con avviso</option>
          </select>
          <span>Colori e materiali</span>
          <label className="check small">
            <input type="checkbox" checked={colors} onChange={(e) => setColors(e.target.checked)} disabled={format === 'stl'} />
            {format === 'stl'
              ? 'non supportati dal formato STL'
              : format === 'obj'
                ? painted
                  ? 'file MTL (archivio ZIP), un materiale per filamento'
                  : 'file MTL (archivio ZIP)'
                : painted
                  ? 'materiali 3MF + colori per lo slicer (Bambu Studio, OrcaSlicer, PrusaSlicer)'
                  : 'materiali 3MF (colore e nome per oggetto)'}
          </label>
          <span>Nome</span>
          <input className="text" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <p className="hint">
          {format === '3mf' && 'Un oggetto per componente; i gruppi diventano oggetti multiparte (parti dello stesso oggetto in Bambu Studio). Unità: mm. '}
          {painted && format === '3mf' && colors && 'Ogni triangolo porta il numero del filamento: nello slicer configura almeno tanti filamenti quanti ne usa il modello. '}
          {painted && format === 'stl' && 'L\'STL non conserva i colori: per la stampa multicolore usa 3MF. '}
          {placement === 'bed' && 'Centro predefinito 128 × 128 mm: piatto da 256 mm (Bambu Lab X1/P1/A1). '}
          Il file viene creato nel browser e scaricato: il modello non viene inviato al server.
        </p>
        {error && <div className="verdict-box bad">{error}</div>}
        <div className="modal-actions">
          <button onClick={onClose}>Annulla</button>
          <button className="primary" disabled={busy} onClick={run}>
            Esporta
          </button>
        </div>
      </div>
    </div>
  );
}
