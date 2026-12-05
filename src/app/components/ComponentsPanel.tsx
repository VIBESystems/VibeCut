import { useMemo, useState, type ReactNode } from 'react';
import { useServices } from '../AppContext';
import { useScene, type ComponentDoc, type GeometryInfo } from '../store/sceneStore';
import { IconEye, IconEyeOff, IconTrash } from './icons';

export const fmt = (n: number, d = 2) => (Math.abs(n) < 0.5 * 10 ** -d ? 0 : n).toLocaleString('it-IT', { minimumFractionDigits: d, maximumFractionDigits: d });
export const int = (n: number) => n.toLocaleString('it-IT');

export function ComponentsPanel() {
  const svc = useServices();
  const components = useScene((s) => s.doc.components);
  const groups = useScene((s) => s.doc.groups);
  const selection = useScene((s) => s.selection);
  const geometryInfo = useScene((s) => s.geometryInfo);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const selected = selection.length === 1 ? components.find((c) => c.id === selection[0]) ?? null : null;

  const onRowClick = (c: ComponentDoc, e: React.MouseEvent) => {
    if (!svc) return;
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    if (additive) svc.models.pick(c.id, true);
    else svc.models.select(selection.length === 1 && selection[0] === c.id ? [] : [c.id]);
  };

  const row = (c: ComponentDoc, nested: boolean) => {
    const tri = geometryInfo[c.geometryId]?.stats.triangles;
    const sel = selection.includes(c.id);
    return (
      <li
        key={c.id}
        role="option"
        aria-selected={sel}
        className={`comp-row ${sel ? 'sel' : ''} ${c.visible ? '' : 'hidden'} ${nested ? 'nested' : ''}`}
        onClick={(e) => onRowClick(c, e)}
        onDoubleClick={() => setRenaming(c.id)}
        title="Click: seleziona · Shift/⌘+click: selezione multipla · doppio click: rinomina"
      >
        <label className="swatch-pick" onClick={(e) => e.stopPropagation()} title="Colore">
          <span className="swatch" style={{ background: c.color }} />
          <input type="color" value={c.color} onChange={(e) => svc?.models.setColor(sel ? selection : [c.id], e.target.value)} />
        </label>
        {renaming === c.id ? (
          <input
            className="text rename"
            autoFocus
            defaultValue={c.name}
            onClick={(e) => e.stopPropagation()}
            onBlur={(e) => {
              svc?.models.rename(c.id, e.target.value);
              setRenaming(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              if (e.key === 'Escape') setRenaming(null);
              e.stopPropagation();
            }}
          />
        ) : (
          <span className="comp-name">
            {c.name}
            {(c.filament || geometryInfo[c.geometryId]?.paint) && (
              <span className="fil-badge" title={`${c.filament ? `Filamento base ${c.filament}` : 'Nessun filamento base'}${geometryInfo[c.geometryId]?.paint ? ' · triangoli colorati' : ''}`}>
                {c.filament ?? '–'}
                {geometryInfo[c.geometryId]?.paint ? '◆' : ''}
              </span>
            )}
          </span>
        )}
        <span className="comp-tris">{tri !== undefined ? `${int(tri)} △` : '…'}</span>
        <button
          className="icon-btn"
          onClick={(e) => {
            e.stopPropagation();
            svc?.models.setVisible([c.id], !c.visible);
          }}
          title={c.visible ? 'Nascondi' : 'Mostra'}
          aria-label={c.visible ? `Nascondi ${c.name}` : `Mostra ${c.name}`}
        >
          {c.visible ? <IconEye /> : <IconEyeOff />}
        </button>
        <button
          className="icon-btn"
          onClick={(e) => {
            e.stopPropagation();
            svc?.models.remove([c.id]);
          }}
          title="Elimina (annullabile)"
          aria-label={`Elimina ${c.name}`}
        >
          <IconTrash />
        </button>
      </li>
    );
  };

  const ungrouped = components.filter((c) => !c.groupId || !groups.some((g) => g.id === c.groupId));
  const sel = selection;
  const selGroup = sel.length ? components.find((c) => c.id === sel[0])?.groupId ?? null : null;

  return (
    <aside className="panel panel-right" aria-label="Componenti">
      <section className="panel-section grow-0">
        <h2>
          Componenti <span className="count">{components.length}</span>
        </h2>
        {components.length > 0 && (
          <div className="btn-row comp-actions">
            <button disabled={!sel.length} onClick={() => svc?.models.duplicate(sel)} title="Duplica la selezione (la geometria è condivisa)">
              Duplica
            </button>
            <button disabled={sel.length < 1} onClick={() => svc?.models.createGroup(sel)} title="Crea un gruppo con la selezione">
              Raggruppa
            </button>
            {selGroup && sel.every((id) => components.find((c) => c.id === id)?.groupId === selGroup) && (
              <button onClick={() => svc?.models.setGroup(sel, null)} title="Togli la selezione dal gruppo">
                Togli dal gruppo
              </button>
            )}
            <button disabled={!sel.length} onClick={() => svc?.models.resetTransform(sel)} title="Ripristina la posizione originale">
              Posizione originale
            </button>
          </div>
        )}
        {components.length === 0 ? (
          <p className="hint">Nessun componente. Importa un file STL, OBJ o 3MF.</p>
        ) : (
          <ul className="comp-list" role="listbox" aria-multiselectable="true" aria-label="Componenti della scena">
            {groups.map((g) => {
              const members = components.filter((c) => c.groupId === g.id);
              const open = !collapsed.has(g.id);
              return (
                <li key={g.id} className="group-block">
                  <div className={`group-row ${g.visible ? '' : 'hidden'}`} onClick={() => svc?.models.selectGroup(g.id)} onDoubleClick={() => setRenaming(g.id)} title="Click: seleziona i membri · doppio click: rinomina">
                    <button
                      className="icon-btn caret"
                      onClick={(e) => {
                        e.stopPropagation();
                        const n = new Set(collapsed);
                        if (open) n.add(g.id);
                        else n.delete(g.id);
                        setCollapsed(n);
                      }}
                      aria-label={open ? 'Comprimi' : 'Espandi'}
                    >
                      {open ? '▾' : '▸'}
                    </button>
                    {renaming === g.id ? (
                      <input
                        className="text rename"
                        autoFocus
                        defaultValue={g.name}
                        onClick={(e) => e.stopPropagation()}
                        onBlur={(e) => {
                          svc?.models.renameGroup(g.id, e.target.value);
                          setRenaming(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                          if (e.key === 'Escape') setRenaming(null);
                          e.stopPropagation();
                        }}
                      />
                    ) : (
                      <span className="comp-name">
                        <b>{g.name}</b>
                      </span>
                    )}
                    <span className="comp-tris">{members.length}</span>
                    <button
                      className="icon-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        svc?.models.setGroupVisible(g.id, !g.visible);
                      }}
                      title={g.visible ? 'Nascondi gruppo' : 'Mostra gruppo'}
                    >
                      {g.visible ? <IconEye /> : <IconEyeOff />}
                    </button>
                    <button
                      className="icon-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        svc?.models.ungroup(g.id);
                      }}
                      title="Separa il gruppo (i componenti restano)"
                    >
                      ✕
                    </button>
                  </div>
                  {open && <ul className="comp-list">{members.map((c) => row(c, true))}</ul>}
                </li>
              );
            })}
            {ungrouped.map((c) => row(c, false))}
          </ul>
        )}
      </section>
      <section className="panel-section scroll">
        <h2>Proprietà</h2>
        {selected ? (
          <Properties c={selected} info={geometryInfo[selected.geometryId]} />
        ) : (
          <Summary components={components} selection={selection} geometryInfo={geometryInfo} />
        )}
      </section>
    </aside>
  );
}

export function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>{children}</dd>
    </>
  );
}

function Dims({ size }: { size: [number, number, number] }) {
  return (
    <span className="xyz">
      <b className="x">X</b> {fmt(size[0])} <b className="y">Y</b> {fmt(size[1])} <b className="z">Z</b> {fmt(size[2])} mm
    </span>
  );
}

function useWorldBounds(ids: string[], key: string) {
  const svc = useServices();
  const viewRev = useScene((s) => s.viewRev);
  return useMemo(() => {
    const b = svc?.models.worldBounds(ids);
    return b ? { min: [b.min.x, b.min.y, b.min.z], max: [b.max.x, b.max.y, b.max.z] } : null;
  }, [svc, key, viewRev]); // eslint-disable-line react-hooks/exhaustive-deps
}

function Properties({ c, info }: { c: ComponentDoc; info?: GeometryInfo }) {
  const svc = useServices();
  const wb = useWorldBounds([c.id], c.id + c.geometryId + JSON.stringify(c.transform) + (info ? 1 : 0));
  if (!info) return <p className="hint">Caricamento…</p>;
  const st = info.stats;
  const a = info.analysis;
  const modified = c.geometryId !== c.originalGeometryId;
  return (
    <>
      <dl className="props">
        <Row k="Nome">
          <input key={c.id + c.name} className="text" defaultValue={c.name} onBlur={(e) => svc?.models.rename(c.id, e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
        </Row>
        <Row k="Colore">
          <span className="color-row">
            <input type="color" value={c.color} onChange={(e) => svc?.models.setColor([c.id], e.target.value)} />
            <code>{c.color}</code>
            {c.material?.color && c.material.color !== c.color && (
              <button className="link-btn" onClick={() => svc?.models.setColor([c.id], c.material!.color!)}>
                usa colore del materiale
              </button>
            )}
          </span>
        </Row>
        {(c.filament || info.paint) && (
          <Row k="Filamenti">
            {c.filament ? `base ${c.filament}` : 'nessun filamento base'}
            {info.paint ? ` · dipinti: ${Object.entries(info.paint).map(([k, n]) => `${k} (${int(n)})`).join(', ')}` : ''}
          </Row>
        )}
        <Row k="Origine">
          {c.source.fileName} <span className="tag">{c.source.format.toUpperCase()}</span>
        </Row>
        <Row k="Geometria">{modified ? <span className="warn">modificata ({info.label})</span> : 'originale'}</Row>
        <Row k="Triangoli">{int(st.triangles)}</Row>
        <Row k="Vertici">{int(st.vertices)}</Row>
        <Row k="Dimensioni">{wb ? <Dims size={[wb.max[0] - wb.min[0], wb.max[1] - wb.min[1], wb.max[2] - wb.min[2]]} /> : '—'}</Row>
        <Row k="Bounding box min">{wb ? wb.min.map((v) => fmt(v)).join(' · ') : '—'}</Row>
        <Row k="Bounding box max">{wb ? wb.max.map((v) => fmt(v)).join(' · ') : '—'}</Row>
        <Row k="Volume">{fmt(Math.abs(st.volume) * Math.abs(c.transform.scale[0] * c.transform.scale[1] * c.transform.scale[2]))} mm³</Row>
        <Row k="Superficie">{c.transform.scale.every((s) => s === 1) ? `${fmt(st.area)} mm²` : `${fmt(st.area)} mm² (geometria non scalata)`}</Row>
        <Row k="Gusci scollegati">{st.shellCount}</Row>
      </dl>
      {st.shellCount > 1 && (
        <>
          <h3>Gusci (per volume)</h3>
          <table className="mini">
            <thead>
              <tr>
                <th>#</th>
                <th>Triangoli</th>
                <th>Volume mm³</th>
                <th>Dimensioni mm</th>
              </tr>
            </thead>
            <tbody>
              {st.shells.slice(0, 12).map((s, i) => (
                <tr key={s.index}>
                  <td>{i + 1}</td>
                  <td>{int(s.triangles)}</td>
                  <td>{fmt(s.volume)}</td>
                  <td>
                    {fmt(s.bounds.max[0] - s.bounds.min[0], 1)}×{fmt(s.bounds.max[1] - s.bounds.min[1], 1)}×{fmt(s.bounds.max[2] - s.bounds.min[2], 1)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {st.shellCount > 12 && <p className="hint">… altri {st.shellCount - 12} gusci</p>}
        </>
      )}
      <h3>Analisi rapida</h3>
      {a === undefined || a === 'pending' ? (
        <p className="hint">Analisi in corso nel worker…</p>
      ) : 'error' in a ? (
        <p className="bad">Analisi non riuscita: {a.error}</p>
      ) : (
        <dl className="props">
          <Row k="Chiuso">{a.topology.closed ? <span className="ok">sì</span> : <span className="bad">no · {int(a.topology.openEdges)} bordi aperti</span>}</Row>
          <Row k="Manifold-3D">{a.manifold.ok ? <span className="ok">valido</span> : <span className="bad">{a.manifold.error}</span>}</Row>
          <Row k="Genere">{a.topology.genus ?? 'n/d'}</Row>
        </dl>
      )}
      {c.material && (c.material.name || c.material.color) && (
        <>
          <h3>Materiale importato</h3>
          <dl className="props">
            {c.material.name && <Row k="Nome">{c.material.name}</Row>}
            {c.material.color && (
              <Row k="Colore">
                <span className="swatch" style={{ background: c.material.color, display: 'inline-block' }} /> {c.material.color}
              </Row>
            )}
          </dl>
        </>
      )}
      {modified && (
        <button className="link-btn" onClick={() => svc?.models.analyze(c.geometryId)}>
          Rianalizza
        </button>
      )}
    </>
  );
}

function Summary({ components, selection, geometryInfo }: { components: ComponentDoc[]; selection: string[]; geometryInfo: Record<string, GeometryInfo> }) {
  const ids = selection.length ? selection : components.map((c) => c.id);
  const wb = useWorldBounds(ids, ids.join() + components.map((c) => c.geometryId + JSON.stringify(c.transform)).join());
  if (components.length === 0) return <p className="hint">Seleziona un componente per vederne le proprietà.</p>;
  const list = components.filter((c) => ids.includes(c.id));
  const tris = list.reduce((s, c) => s + (geometryInfo[c.geometryId]?.stats.triangles ?? 0), 0);
  return (
    <>
      <p className="hint">{selection.length ? `${selection.length} componenti selezionati.` : 'Nessuna selezione: riepilogo della scena.'}</p>
      <dl className="props">
        <Row k="Componenti">{list.length}</Row>
        <Row k="Triangoli">{int(tris)}</Row>
        <Row k="Dimensioni">{wb ? <Dims size={[wb.max[0] - wb.min[0], wb.max[1] - wb.min[1], wb.max[2] - wb.min[2]]} /> : '—'}</Row>
      </dl>
    </>
  );
}
