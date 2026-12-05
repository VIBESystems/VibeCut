#!/usr/bin/env node
/**
 * VibeCut – backend di servizio (Fase 10).
 *
 * Responsabilità (NESSUNA elaborazione di modelli 3D: i modelli restano nel browser):
 *  - stato e versione installata;
 *  - pacchetti di aggiornamento: elenco, caricamento (amministratore), richiesta di
 *    applicazione / ripristino all'agente di aggiornamento (root, systemd), stato;
 *  - accesso amministratore con password (hash scrypt), sessioni in memoria,
 *    limitazione dei tentativi.
 *
 * Solo moduli standard di Node ≥ 18. Ascolta su 127.0.0.1 (dietro Nginx).
 * Configurazione: variabili d'ambiente (vedi deploy/vibecut.env.example).
 */
import { createServer } from 'node:http';
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, createWriteStream } from 'node:fs';
import { join, basename } from 'node:path';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { createGithubUpdates } from './github.mjs';

const scrypt = promisify(scryptCb);
const ENV = process.env;
const PORT = Number(ENV.VIBECUT_PORT ?? 8787);
const HOST = ENV.VIBECUT_HOST ?? '127.0.0.1';
const APP_DIR = ENV.VIBECUT_APP_DIR ?? '/opt/vibecut/current';
const STATE_DIR = ENV.VIBECUT_STATE_DIR ?? '/var/lib/vibecut';
const ADMIN_FILE = ENV.VIBECUT_ADMIN_FILE ?? '/etc/vibecut/admin.json';
const TRUST_PROXY = (ENV.VIBECUT_TRUST_PROXY ?? '1') === '1';
const MAX_UPLOAD = Number(ENV.VIBECUT_MAX_UPLOAD_MB ?? 300) * 1048576;
const INCOMING = join(STATE_DIR, 'updates', 'incoming');
const UPDATER = join(STATE_DIR, 'updater');
const SESSION_TTL = 2 * 3600 * 1000;

const log = (level, msg, extra) => console.log(JSON.stringify({ t: new Date().toISOString(), level, msg, ...extra }));

// ------------------------------------------------------------------ utilità

const readJson = (p, fallback = null) => {
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
};

export function installedManifest() {
  return readJson(join(APP_DIR, 'manifest.json'), { name: 'vibecut', version: '0.0.0-dev', releasedAt: null, changelog: '' });
}

/** Confronto Semantic Versioning (solo MAJOR.MINOR.PATCH[-pre]). */
export function semverCmp(a, b) {
  const pa = String(a).split('-')[0].split('.').map(Number);
  const pb = String(b).split('-')[0].split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  const ra = String(a).split('-')[1], rb = String(b).split('-')[1];
  if (ra === rb) return 0;
  if (!ra) return 1;
  if (!rb) return -1;
  return ra < rb ? -1 : 1;
}
export const isSemver = (v) => /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(String(v));

/** Legge manifest.json da un pacchetto .tar.gz (lettore tar minimale, file regolari). */
export function readPackageManifest(file) {
  const tar = gunzipSync(readFileSync(file));
  let o = 0;
  while (o + 512 <= tar.length) {
    const name = tar.subarray(o, o + 100).toString('utf8').replace(/\0.*$/s, '');
    if (!name) break;
    const prefix = tar.subarray(o + 345, o + 500).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(tar.subarray(o + 124, o + 136).toString('utf8').replace(/\0.*$/s, '').trim() || '0', 8);
    const full = (prefix ? prefix + '/' : '') + name;
    o += 512;
    if (full.replace(/^\.\//, '') === 'manifest.json') return JSON.parse(tar.subarray(o, o + size).toString('utf8'));
    o += Math.ceil(size / 512) * 512;
  }
  throw new Error('manifest.json assente nel pacchetto');
}

function listPackages() {
  if (!existsSync(INCOMING)) return [];
  const installed = installedManifest().version;
  return readdirSync(INCOMING)
    .filter((f) => /^vibecut-.*\.tar\.gz$/.test(f))
    .map((f) => {
      try {
        const m = readPackageManifest(join(INCOMING, f));
        return { file: f, version: m.version, requires: m.requires ?? null, releasedAt: m.releasedAt ?? null, changelog: m.changelog ?? '', newer: semverCmp(m.version, installed) > 0, size: statSync(join(INCOMING, f)).size };
      } catch (e) {
        return { file: f, error: String(e.message ?? e) };
      }
    })
    .sort((a, b) => (a.version && b.version ? semverCmp(a.version, b.version) : 0));
}

/** Catena di aggiornamenti sequenziali dalla versione installata alla `target`. */
export function updateChain(packages, installed, target) {
  const chain = [];
  let cur = installed;
  const byReq = new Map(packages.filter((p) => p.version).map((p) => [p.requires, p]));
  while (semverCmp(cur, target) < 0) {
    const next = byReq.get(cur);
    if (!next) throw new Error(`Manca il pacchetto che aggiorna dalla versione ${cur} (aggiornamenti sequenziali).`);
    if (semverCmp(next.version, target) > 0) break;
    chain.push(next);
    cur = next.version;
  }
  if (cur !== target) throw new Error(`Impossibile arrivare alla versione ${target} partendo da ${installed}.`);
  return chain;
}

// ------------------------------------------------------------------ autenticazione

// sessioni: hash SHA-256 del token → scadenza; salvate su disco per sopravvivere ai riavvii (aggiornamenti)
const SESSIONS_FILE = join(STATE_DIR, 'auth', 'sessions.json');
const sessions = new Map(Object.entries(readJson(SESSIONS_FILE, {})).filter(([, exp]) => exp > Date.now()));
const tokenHash = (t) => createHash('sha256').update(t).digest('hex');
function saveSessions() {
  try {
    mkdirSync(join(STATE_DIR, 'auth'), { recursive: true, mode: 0o700 });
    const tmp = SESSIONS_FILE + '.tmp';
    writeFileSync(tmp, JSON.stringify(Object.fromEntries([...sessions].filter(([, exp]) => exp > Date.now()))), { mode: 0o600 });
    renameSync(tmp, SESSIONS_FILE);
  } catch (e) {
    log('warn', 'sessioni non salvate', { err: String(e.message ?? e) });
  }
}
const attempts = new Map(); // ip → [timestamp]

async function verifyPassword(pw) {
  const a = readJson(ADMIN_FILE);
  if (!a?.hash || !a?.salt) return false;
  const h = await scrypt(String(pw), Buffer.from(a.salt, 'hex'), 64, { N: a.N ?? 16384, r: 8, p: 1 });
  const ref = Buffer.from(a.hash, 'hex');
  return ref.length === h.length && timingSafeEqual(ref, h);
}

const clientIp = (req) => (TRUST_PROXY && req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0].trim() : req.socket.remoteAddress ?? '?');
const cookie = (req, name) => (req.headers.cookie ?? '').split(';').map((s) => s.trim().split('=')).find(([k]) => k === name)?.[1];

function authed(req) {
  const t = cookie(req, 'vc_session');
  const exp = t && sessions.get(tokenHash(t));
  if (!exp || exp < Date.now()) {
    if (t && sessions.delete(tokenHash(t))) saveSessions();
    return false;
  }
  return true;
}

// ------------------------------------------------------------------ HTTP

const send = (res, code, body, headers = {}) => {
  const data = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, { 'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(data);
};

const readBody = (req, limit = 65536) =>
  new Promise((resolve, reject) => {
    let n = 0;
    const chunks = [];
    req.on('data', (c) => {
      n += c.length;
      if (n > limit) {
        reject(Object.assign(new Error('Richiesta troppo grande'), { code: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

function writeRequest(kind, payload) {
  mkdirSync(join(UPDATER, 'requests'), { recursive: true });
  const id = Date.now().toString(36) + randomBytes(3).toString('hex');
  const tmp = join(UPDATER, 'requests', `.${id}.tmp`);
  writeFileSync(tmp, JSON.stringify({ id, kind, ...payload, at: new Date().toISOString() }));
  // nome fisso osservato da vibecut-updater.path: l'agente esegue solo comandi predefiniti
  renameSync(tmp, join(UPDATER, 'requests', 'request.json'));
  return id;
}

// aggiornamenti da GitHub Releases
const gh = createGithubUpdates({
  stateDir: STATE_DIR,
  incoming: INCOMING,
  installedVersion: () => installedManifest().version,
  semverCmp,
  readPackageManifest,
  maxBytes: MAX_UPLOAD,
  log,
});

/** Verifica la catena e passa la richiesta all'agente. Errori con `code` HTTP. */
function requestApply(target) {
  const installed = installedManifest().version;
  if (!isSemver(target) || semverCmp(target, installed) <= 0) throw Object.assign(new Error('Versione di destinazione non valida.'), { code: 400 });
  const st = readJson(join(UPDATER, 'status.json'), { state: 'idle' });
  if (st.state === 'running') throw Object.assign(new Error('Un aggiornamento è già in corso.'), { code: 409 });
  let chain;
  try {
    chain = updateChain(listPackages(), installed, target); // verifica preliminare: l'agente ricontrolla
  } catch (e) {
    throw Object.assign(new Error(e.message), { code: 400 });
  }
  const id = writeRequest('apply', { target });
  gh.setDownload({ state: 'queued', at: Date.now(), id, target });
  log('info', 'richiesta di aggiornamento', { target, chain: chain.map((c) => c.version) });
  return { id, chain: chain.map((c) => c.version) };
}

/** Stato per l'interfaccia: download da GitHub, richiesta in attesa dell'agente, poi stato dell'agente. */
function currentStatus() {
  const st = readJson(join(UPDATER, 'status.json'), { state: 'idle' });
  const d = gh.getDownload();
  if (d.state === 'downloading') return { state: 'running', step: d.step };
  if (d.state === 'failed') return { state: 'failed', message: d.message };
  if (d.state === 'queued') {
    const agentStarted = st.request === d.id;
    if (!agentStarted && Date.now() - d.at < 120000) return { state: 'running', step: "avvio dell'installazione" };
    gh.setDownload({ state: 'idle' });
  }
  return st;
}

export const handler = async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const p = url.pathname;
  try {
    if (p === '/api/health') return send(res, 200, { ok: true, version: installedManifest().version, uptime: Math.round(process.uptime()) });
    if (p === '/api/version' && req.method === 'GET') {
      const m = installedManifest();
      return send(res, 200, { name: 'VibeCut', version: m.version, releasedAt: m.releasedAt, changelog: m.changelog, node: process.version, processing: 'local-browser' });
    }
    if (p === '/api/auth/login' && req.method === 'POST') {
      const ip = clientIp(req);
      const now = Date.now();
      const list = (attempts.get(ip) ?? []).filter((t) => now - t < 60000);
      if (list.length >= 5) return send(res, 429, { error: 'Troppi tentativi: riprovare tra un minuto.' });
      list.push(now);
      attempts.set(ip, list);
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      if (!(await verifyPassword(body.password ?? ''))) {
        log('warn', 'accesso amministratore fallito', { ip });
        return send(res, 401, { error: 'Password non corretta.' });
      }
      const token = randomBytes(32).toString('hex');
      sessions.set(tokenHash(token), now + SESSION_TTL);
      saveSessions();
      attempts.delete(ip);
      log('info', 'accesso amministratore', { ip });
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      return send(res, 200, { ok: true }, { 'set-cookie': `vc_session=${token}; HttpOnly; SameSite=Strict; Path=/api; Max-Age=${SESSION_TTL / 1000}${secure}` });
    }
    if (p === '/api/auth/logout' && req.method === 'POST') {
      const t = cookie(req, 'vc_session');
      if (t && sessions.delete(tokenHash(t))) saveSessions();
      return send(res, 200, { ok: true }, { 'set-cookie': 'vc_session=; Path=/api; Max-Age=0' });
    }
    if (p === '/api/auth/session') return send(res, 200, { admin: authed(req) });

    if (p.startsWith('/api/updates')) {
      if (p === '/api/updates' && req.method === 'GET') {
        const installed = installedManifest().version;
        return send(res, 200, { installed, packages: listPackages(), admin: authed(req) });
      }
      if (p === '/api/updates/remote' && req.method === 'GET') return send(res, 200, gh.summary(authed(req)));
      if (p === '/api/updates/status' && req.method === 'GET') {
        const st = currentStatus();
        let logTail = '';
        try {
          logTail = readFileSync(join(UPDATER, 'update.log'), 'utf8').split('\n').slice(-40).join('\n');
        } catch {
          /* nessun log */
        }
        return send(res, 200, { ...st, log: logTail, installed: installedManifest().version });
      }
      if (!authed(req)) return send(res, 401, { error: 'Accesso amministratore richiesto.' });
      if (p === '/api/updates/upload' && req.method === 'POST') {
        const name = basename(String(url.searchParams.get('name') ?? ''));
        if (!/^vibecut-\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?\.tar\.gz$/.test(name)) return send(res, 400, { error: 'Nome del pacchetto non valido (atteso vibecut-X.Y.Z.tar.gz).' });
        mkdirSync(INCOMING, { recursive: true });
        const tmp = join(INCOMING, `.${name}.part`);
        await new Promise((resolve, reject) => {
          let n = 0;
          const ws = createWriteStream(tmp);
          req.on('data', (c) => {
            n += c.length;
            if (n > MAX_UPLOAD) {
              ws.destroy();
              req.destroy();
              reject(Object.assign(new Error('Pacchetto troppo grande'), { code: 413 }));
            }
          });
          req.pipe(ws);
          ws.on('finish', resolve);
          ws.on('error', reject);
        });
        let m;
        try {
          m = readPackageManifest(tmp);
        } catch (e) {
          unlinkSync(tmp);
          return send(res, 400, { error: 'Pacchetto non valido: ' + e.message });
        }
        if (m.name !== 'vibecut' || !isSemver(m.version) || name !== `vibecut-${m.version}.tar.gz`) {
          unlinkSync(tmp);
          return send(res, 400, { error: 'Il manifest non corrisponde al nome del pacchetto.' });
        }
        renameSync(tmp, join(INCOMING, name));
        const sha = createHash('sha256').update(readFileSync(join(INCOMING, name))).digest('hex');
        log('info', 'pacchetto caricato', { name, sha256: sha });
        return send(res, 200, { ok: true, version: m.version, sha256: sha });
      }
      if (p === '/api/updates/apply' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const r = requestApply(String(body.version ?? ''));
        return send(res, 202, { ok: true, ...r });
      }
      if (p === '/api/updates/remote/check' && req.method === 'POST') {
        await gh.check();
        return send(res, 200, gh.summary(true));
      }
      if (p === '/api/updates/remote/install' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const target = String(body.version ?? '');
        if (!isSemver(target) || semverCmp(target, installedManifest().version) <= 0) return send(res, 400, { error: 'Versione di destinazione non valida.' });
        if (currentStatus().state === 'running') return send(res, 409, { error: 'Un aggiornamento è già in corso.' });
        gh.setDownload({ state: 'downloading', step: 'preparazione del download', target });
        // download e installazione in background: l'interfaccia segue /api/updates/status
        void (async () => {
          try {
            await gh.downloadUpTo(target);
            requestApply(target);
          } catch (e) {
            gh.setDownload({ state: 'failed', message: String(e.message ?? e), target });
            log('warn', 'aggiornamento da GitHub non riuscito', { target, err: String(e.message ?? e) });
          }
        })();
        log('info', 'aggiornamento da GitHub avviato', { target });
        return send(res, 202, { ok: true, target });
      }
      if (p === '/api/updates/rollback' && req.method === 'POST') {
        if (currentStatus().state === 'running') return send(res, 409, { error: 'Un aggiornamento è già in corso.' });
        const id = writeRequest('rollback', {});
        gh.setDownload({ state: 'queued', at: Date.now(), id });
        log('info', 'richiesta di ripristino della versione precedente');
        return send(res, 202, { ok: true, id });
      }
    }
    return send(res, 404, { error: 'Non trovato' });
  } catch (e) {
    const code = [400, 409, 413].includes(e.code) ? e.code : e instanceof SyntaxError ? 400 : 500;
    if (code === 500) log('error', 'errore interno', { path: p, err: String(e.stack ?? e) });
    return send(res, code, { error: code === 500 ? 'Errore interno del server.' : e.message });
  }
};

if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) {
  createServer(handler).listen(PORT, HOST, () => log('info', 'VibeCut backend avviato', { host: HOST, port: PORT, version: installedManifest().version }));
  gh.start();
  process.on('SIGTERM', () => process.exit(0));
}
