/**
 * VibeCut – aggiornamenti da GitHub Releases (dalla 1.1.0).
 *
 * Il backend controlla periodicamente le Release del repository configurato e
 * segnala all'applicazione la presenza di una versione più recente. Su richiesta
 * dell'amministratore scarica i pacchetti della catena sequenziale (verificando
 * SHA-256 e manifest) nella cartella dei pacchetti; l'installazione resta
 * compito dell'agente di aggiornamento (root), come per i pacchetti caricati a mano.
 *
 * Configurazione (/etc/vibecut/vibecut.env):
 *   VIBECUT_UPDATE_REPO          proprietario/repository (predefinito VIBESystems/VibeCut; vuoto = disattivato)
 *   VIBECUT_UPDATE_CHECK_HOURS   intervallo dei controlli automatici (predefinito 6)
 *   VIBECUT_UPDATE_PRERELEASE    1 = considera anche le pre-release
 *   VIBECUT_GITHUB_TOKEN         solo per repository privati (facoltativo)
 *   VIBECUT_UPDATE_API           base dell'API (predefinito https://api.github.com; usato nei test)
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ENV = process.env;
export const UPDATE_REPO = ENV.VIBECUT_UPDATE_REPO ?? 'VIBESystems/VibeCut';
const API = (ENV.VIBECUT_UPDATE_API ?? 'https://api.github.com').replace(/\/$/, '');
const CHECK_HOURS = Number(ENV.VIBECUT_UPDATE_CHECK_HOURS ?? 6);
const PRERELEASE = ENV.VIBECUT_UPDATE_PRERELEASE === '1';
const TOKEN = ENV.VIBECUT_GITHUB_TOKEN ?? '';
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export function createGithubUpdates({ stateDir, incoming, installedVersion, semverCmp, readPackageManifest, maxBytes, log }) {
  const cacheFile = join(stateDir, 'updates', 'remote.json');
  let cache = (() => {
    try {
      return JSON.parse(readFileSync(cacheFile, 'utf8'));
    } catch {
      return { checkedAt: null, releases: [], error: null };
    }
  })();
  let checking = null;
  /** stato dello scaricamento in corso (in memoria; l'installazione ha il proprio stato) */
  let download = { state: 'idle' };

  const headers = () => ({
    'user-agent': 'VibeCut-updater',
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}),
  });
  const allowedUrl = (u) => {
    try {
      const x = new URL(u);
      return x.protocol === 'https:' || API.startsWith('http://'); // http solo con API di prova locale
    } catch {
      return false;
    }
  };

  /** Interroga GitHub e conserva le Release valide (tag vX.Y.Z con pacchetto e checksum). */
  async function check() {
    if (!UPDATE_REPO) return cache;
    if (checking) return checking;
    checking = (async () => {
      try {
        const r = await fetch(`${API}/repos/${UPDATE_REPO}/releases?per_page=50`, { headers: headers(), signal: AbortSignal.timeout(20000) });
        if (!r.ok) throw new Error(`GitHub ha risposto ${r.status}${r.status === 403 ? ' (limite di richieste raggiunto?)' : ''}`);
        const list = await r.json();
        const releases = list
          .filter((x) => !x.draft && (PRERELEASE || !x.prerelease))
          .map((x) => {
            const version = String(x.tag_name ?? '').replace(/^v/, '');
            if (!SEMVER.test(version)) return null;
            const pkg = x.assets?.find((a) => a.name === `vibecut-${version}.tar.gz`);
            const sha = x.assets?.find((a) => a.name === `vibecut-${version}.tar.gz.sha256`);
            if (!pkg || !sha) return null;
            return {
              version,
              name: x.name || `VibeCut ${version}`,
              publishedAt: x.published_at,
              notes: String(x.body ?? '').slice(0, 20000),
              url: x.html_url,
              asset: { url: pkg.browser_download_url, size: pkg.size },
              shaUrl: sha.browser_download_url,
            };
          })
          .filter(Boolean)
          .sort((a, b) => semverCmp(a.version, b.version));
        cache = { checkedAt: new Date().toISOString(), releases, error: null };
        log('info', 'controllo aggiornamenti GitHub', { repo: UPDATE_REPO, latest: releases.at(-1)?.version ?? null });
      } catch (e) {
        cache = { ...cache, checkedAt: new Date().toISOString(), error: String(e.message ?? e) };
        log('warn', 'controllo aggiornamenti GitHub non riuscito', { err: cache.error });
      }
      try {
        mkdirSync(join(stateDir, 'updates'), { recursive: true });
        writeFileSync(cacheFile, JSON.stringify(cache));
      } catch {
        /* cache solo in memoria */
      }
      checking = null;
      return cache;
    })();
    return checking;
  }

  /** Riepilogo per l'interfaccia: chiunque vede se c'è un aggiornamento, l'amministratore anche le note. */
  function summary(admin) {
    const installed = installedVersion();
    const newer = cache.releases.filter((r) => semverCmp(r.version, installed) > 0);
    const base = { enabled: !!UPDATE_REPO, repo: UPDATE_REPO || null, installed, checkedAt: cache.checkedAt, available: newer.length > 0, latest: newer.at(-1)?.version ?? null, error: admin ? cache.error : cache.error ? 'controllo non riuscito' : null };
    return admin ? { ...base, releases: newer.map(({ asset, shaUrl, ...r }) => ({ ...r, size: asset.size })), download } : base;
  }

  async function fetchLimited(url, limit) {
    if (!allowedUrl(url)) throw new Error('indirizzo di download non consentito');
    const r = await fetch(url, { headers: { 'user-agent': 'VibeCut-updater', ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}), accept: 'application/octet-stream' }, redirect: 'follow', signal: AbortSignal.timeout(10 * 60000) });
    if (!r.ok) throw new Error(`download non riuscito (${r.status})`);
    const len = Number(r.headers.get('content-length') ?? 0);
    if (len > limit) throw new Error('file troppo grande');
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > limit) throw new Error('file troppo grande');
    return buf;
  }

  /** Scarica (se mancanti) i pacchetti dalla versione installata fino a `target`. */
  async function downloadUpTo(target) {
    const installed = installedVersion();
    const todo = cache.releases.filter((r) => semverCmp(r.version, installed) > 0 && semverCmp(r.version, target) <= 0);
    if (!todo.length || todo.at(-1).version !== target) throw new Error(`versione ${target} non trovata tra le Release di GitHub`);
    mkdirSync(incoming, { recursive: true });
    for (const [i, rel] of todo.entries()) {
      const dest = join(incoming, `vibecut-${rel.version}.tar.gz`);
      download = { state: 'downloading', step: `Download ${i + 1}/${todo.length}: ${rel.version}`, target };
      if (existsSync(dest)) {
        try {
          if (readPackageManifest(dest).version === rel.version) continue;
        } catch {
          /* pacchetto locale non valido: si riscarica */
        }
      }
      const shaTxt = (await fetchLimited(rel.shaUrl, 4096)).toString('utf8');
      const expected = shaTxt.trim().split(/\s+/)[0]?.toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(expected ?? '')) throw new Error(`checksum non valido per ${rel.version}`);
      const buf = await fetchLimited(rel.asset.url, maxBytes);
      const got = createHash('sha256').update(buf).digest('hex');
      if (got !== expected) throw new Error(`SHA-256 diverso per ${rel.version}: pacchetto scartato`);
      const tmp = join(incoming, `.vibecut-${rel.version}.download`);
      writeFileSync(tmp, buf);
      let m;
      try {
        m = readPackageManifest(tmp);
      } catch (e) {
        rmSync(tmp, { force: true });
        throw new Error(`pacchetto ${rel.version} non valido: ${e.message}`);
      }
      if (m.name !== 'vibecut' || m.version !== rel.version) {
        rmSync(tmp, { force: true });
        throw new Error(`il manifest del pacchetto non corrisponde alla Release ${rel.version}`);
      }
      renameSync(tmp, dest);
      log('info', 'pacchetto scaricato da GitHub', { version: rel.version, sha256: got });
    }
    download = { state: 'downloaded', target };
    return todo.map((r) => r.version);
  }

  function setDownload(st) {
    download = st;
  }
  const getDownload = () => download;

  /** Controlli periodici (primo dopo 30 s dall'avvio). */
  function start() {
    if (!UPDATE_REPO || !(CHECK_HOURS > 0)) return;
    const t1 = setTimeout(() => void check(), 30000);
    const t2 = setInterval(() => void check(), CHECK_HOURS * 3600000);
    t1.unref?.();
    t2.unref?.();
  }

  return { check, summary, downloadUpTo, setDownload, getDownload, start };
}
