import { useEffect, useRef, useState } from 'react';

/** Versione, pacchetti di aggiornamento e ripristino (Fase 10). Le API sono relative: funziona anche sotto un sottopercorso. */
interface Pkg {
  file: string;
  version?: string;
  requires?: string | null;
  releasedAt?: string | null;
  changelog?: string;
  newer?: boolean;
  size?: number;
  error?: string;
}
interface UpdStatus {
  state: 'idle' | 'running' | 'success' | 'failed';
  step?: string;
  message?: string;
  log?: string;
  installed?: string;
}

interface RemoteRelease {
  version: string;
  name: string;
  publishedAt: string;
  notes: string;
  url: string;
  size: number;
}
interface Remote {
  enabled: boolean;
  repo: string | null;
  installed: string;
  checkedAt: string | null;
  available: boolean;
  latest: string | null;
  error: string | null;
  releases?: RemoteRelease[];
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`api/${path}`, { credentials: 'same-origin', ...init });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? `HTTP ${r.status}`);
  return j as T;
}

export function AboutDialog({ onClose }: { onClose: () => void }) {
  const [server, setServer] = useState<{ version: string; releasedAt: string | null; changelog: string } | null | 'none'>(null);
  const [admin, setAdmin] = useState(false);
  const [pw, setPw] = useState('');
  const [pkgs, setPkgs] = useState<Pkg[]>([]);
  const [status, setStatus] = useState<UpdStatus | null>(null);
  const [remote, setRemote] = useState<Remote | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = async () => {
    try {
      setServer(await api('version'));
      const u = await api<{ installed: string; packages: Pkg[]; admin: boolean }>('updates');
      setPkgs(u.packages);
      setAdmin(u.admin);
      setStatus(await api('updates/status'));
      setRemote(await api<Remote>('updates/remote').catch(() => null));
      window.dispatchEvent(new Event('vibecut:updates-changed'));
    } catch {
      setServer('none');
    }
  };
  useEffect(() => {
    void refresh();
    return () => {
      if (poll.current) clearInterval(poll.current);
    };
  }, []);

  /** Segue l'aggiornamento: il backend si riavvia, quindi gli errori di rete temporanei sono normali. */
  const follow = () => {
    if (poll.current) clearInterval(poll.current);
    const t0 = Date.now();
    poll.current = setInterval(async () => {
      try {
        const st = await api<UpdStatus>('updates/status');
        setStatus(st);
        if ((st.state === 'success' || st.state === 'failed') && Date.now() - t0 > 2500) {
          clearInterval(poll.current!);
          setBusy(false);
          setMsg({ kind: st.state === 'success' ? 'ok' : 'bad', text: st.message ?? st.state });
          void refresh();
        }
      } catch {
        /* backend in riavvio */
      }
      if (Date.now() - t0 > 15 * 60000) clearInterval(poll.current!);
    }, 1500);
  };

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setMsg(null);
    setBusy(true);
    try {
      await fn();
      if (ok) setMsg({ kind: 'ok', text: ok });
      await refresh();
    } catch (e) {
      setMsg({ kind: 'bad', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const latestNewer = pkgs.filter((p) => p.newer && p.version).at(-1);
  const running = status?.state === 'running';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal wide" role="dialog" aria-modal="true" aria-labelledby="about-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="about-title">VibeCut</h2>
        <div className="form-grid">
          <span>Versione dell'interfaccia</span>
          <span>{__APP_VERSION__}</span>
          <span>Versione installata sul server</span>
          <span>{server === null ? '…' : server === 'none' ? 'nessun server VibeCut (sviluppo o file statici)' : `${server.version}${server.releasedAt ? ` del ${server.releasedAt}` : ''}`}</span>
          <span>Elaborazione dei modelli</span>
          <span>solo nel browser: i modelli 3D non vengono inviati al server</span>
        </div>
        {server !== 'none' && server !== null && server.version !== __APP_VERSION__ && (
          <div className="verdict-box warn">
            La pagina è di una versione diversa da quella installata: ricaricala per usare la {server.version}. Salva prima il progetto se hai modifiche in corso.{' '}
            <button className="btn" onClick={() => window.location.reload()}>
              Ricarica
            </button>
          </div>
        )}

        {server !== 'none' && server !== null && (
          <>
            <h3>Aggiornamenti</h3>
            {!admin && remote?.available && (
              <div className="verdict-box warn">È disponibile la versione {remote.latest}. Per installarla accedi con la password amministratore.</div>
            )}
            {!admin ? (
              <form
                className="inline-fields"
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(async () => {
                    await api('auth/login', { method: 'POST', body: JSON.stringify({ password: pw }) });
                    setPw('');
                  });
                }}
              >
                <input className="text" type="password" placeholder="password amministratore" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} />
                <button className="btn" disabled={busy || !pw}>
                  Accedi
                </button>
              </form>
            ) : (
              <>
                {remote?.enabled && (
                  <div className="remote-box">
                    <h4>Aggiornamenti da GitHub</h4>
                    <p className="hint">
                      Repository {remote.repo} · ultimo controllo {remote.checkedAt ? new Date(remote.checkedAt).toLocaleString('it-IT') : 'mai'}
                      {remote.error ? ` · errore: ${remote.error}` : ''}
                    </p>
                    {remote.releases && remote.releases.length > 0 ? (
                      <>
                        {remote.releases.map((r) => (
                          <details key={r.version} open={r.version === remote.latest}>
                            <summary>
                              <b>{r.name}</b> · {new Date(r.publishedAt).toLocaleDateString('it-IT')} · {(r.size / 1048576).toFixed(1)} MB ·{' '}
                              <a href={r.url} target="_blank" rel="noreferrer">
                                apri su GitHub
                              </a>
                            </summary>
                            <pre className="log">{r.notes || '(nessuna nota)'}</pre>
                          </details>
                        ))}
                        <div className="btn-row">
                          <button
                            className="btn primary"
                            disabled={busy || running}
                            onClick={() =>
                              void act(async () => {
                                await api('updates/remote/install', { method: 'POST', body: JSON.stringify({ version: remote.latest }) });
                                setMsg({ kind: 'ok', text: `Download e installazione della ${remote.latest} avviati${remote.releases!.length > 1 ? ` (in sequenza: ${remote.releases!.map((r) => r.version).join(' → ')})` : ''}. Prima di ogni passo viene fatto un backup; in caso di errore si torna alla versione precedente.` });
                                setBusy(true);
                                follow();
                              })
                            }
                          >
                            Scarica e installa la {remote.latest}
                          </button>
                        </div>
                      </>
                    ) : (
                      <p className="hint">Nessun aggiornamento disponibile: è installata l'ultima versione pubblicata.</p>
                    )}
                    <button className="btn" disabled={busy || running} onClick={() => void act(async () => setRemote(await api<Remote>('updates/remote/check', { method: 'POST' })))}>
                      Controlla ora
                    </button>
                  </div>
                )}
                <h4>Installazione manuale</h4>
                <table className="mini projects">
                  <thead>
                    <tr>
                      <th>Pacchetto</th>
                      <th>Aggiorna da</th>
                      <th>Data</th>
                      <th>Stato</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pkgs.length === 0 && (
                      <tr>
                        <td colSpan={4}>Nessun pacchetto caricato.</td>
                      </tr>
                    )}
                    {pkgs.map((p) => (
                      <tr key={p.file} title={p.changelog}>
                        <td>{p.version ?? p.file}</td>
                        <td>{p.error ? '—' : (p.requires ?? 'prima versione')}</td>
                        <td>{p.releasedAt ?? ''}</td>
                        <td>{p.error ? `non valido: ${p.error}` : p.newer ? 'disponibile' : 'già installato o precedente'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="btn-row">
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".gz"
                    hidden
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) void act(() => api(`updates/upload?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f }), `Pacchetto ${f.name} caricato.`);
                    }}
                  />
                  <button className="btn" disabled={busy || running} onClick={() => fileRef.current?.click()}>
                    Carica pacchetto…
                  </button>
                  <button
                    className="btn primary"
                    disabled={busy || running || !latestNewer}
                    onClick={() =>
                      void act(async () => {
                        const r = await api<{ chain: string[] }>('updates/apply', { method: 'POST', body: JSON.stringify({ version: latestNewer!.version }) });
                        setMsg({ kind: 'ok', text: `Aggiornamento avviato: ${r.chain.join(' → ')}. Prima di ogni passo viene fatto un backup; in caso di errore si torna alla versione precedente.` });
                        setBusy(true);
                        follow();
                      })
                    }
                  >
                    {latestNewer ? `Aggiorna alla ${latestNewer.version}` : 'Nessun aggiornamento'}
                  </button>
                  <button
                    className="btn"
                    disabled={busy || running}
                    onClick={() =>
                      void act(async () => {
                        await api('updates/rollback', { method: 'POST' });
                        setBusy(true);
                        follow();
                      })
                    }
                  >
                    Torna alla versione precedente
                  </button>
                  <button className="btn" onClick={() => void act(() => api('auth/logout', { method: 'POST' }))}>
                    Esci
                  </button>
                </div>
                <p className="hint">I progetti salvati nel browser non sono toccati dagli aggiornamenti. Durante l'aggiornamento il server si riavvia per pochi secondi.</p>
              </>
            )}
            {status && status.state !== 'idle' && (
              <div className={`verdict-box ${status.state === 'failed' ? 'bad' : status.state === 'success' ? 'ok' : 'warn'}`}>
                {status.state === 'running' ? `Aggiornamento in corso — ${status.step ?? ''}` : (status.message ?? status.state)}
                {admin && status.log && (
                  <details>
                    <summary>Registro</summary>
                    <pre className="log">{status.log}</pre>
                  </details>
                )}
              </div>
            )}
          </>
        )}
        {msg && msg.text !== status?.message && <div className={`verdict-box ${msg.kind === 'ok' ? 'ok' : 'bad'}`}>{msg.text}</div>}
        {server !== 'none' && server !== null && server.changelog && (
          <details>
            <summary>Novità della versione {server.version}</summary>
            <pre className="log">{server.changelog}</pre>
          </details>
        )}
        <div className="modal-actions">
          <button onClick={onClose}>Chiudi</button>
        </div>
      </div>
    </div>
  );
}
