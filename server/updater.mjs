#!/usr/bin/env node
/**
 * VibeCut – agente di aggiornamento (Fase 10). Eseguito come root da systemd
 * (vibecut-updater.service, attivato da vibecut-updater.path) oppure da riga di
 * comando (`vibecut update|rollback|status|set-password|backup`).
 *
 * Il backend web NON esegue comandi: scrive solo una richiesta JSON in
 * /var/lib/vibecut/updater/requests/request.json. L'agente la valida e svolge
 * esclusivamente operazioni predefinite:
 *   apply <versione>  → aggiornamenti SEQUENZIALI dalla versione installata;
 *                       per ognuno: verifica pacchetto → estrazione in releases/<v>
 *                       → backup configurazione → cambio atomico del link `current`
 *                       → riavvio → controllo di salute → in caso di errore
 *                       RIPRISTINO automatico della versione precedente;
 *   rollback          → torna alla versione precedente.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes, scryptSync } from 'node:crypto';
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isSemver, readPackageManifest, semverCmp, updateChain } from './index.mjs';

const ROOT = process.env.VIBECUT_ROOT ?? '/opt/vibecut';
const RELEASES = join(ROOT, 'releases');
const CURRENT = join(ROOT, 'current');
const ETC = process.env.VIBECUT_ETC ?? '/etc/vibecut';
const STATE = process.env.VIBECUT_STATE_DIR ?? '/var/lib/vibecut';
const UPD = join(STATE, 'updater');
const INCOMING = join(STATE, 'updates', 'incoming');
const BACKUPS = process.env.VIBECUT_BACKUPS ?? '/var/backups/vibecut';
const KEEP_RELEASES = 3;
const DRY = process.env.VIBECUT_UPDATER_DRY_SYSTEMD === '1'; // solo per i test senza systemd

// ------------------------------------------------------------------ utilità

const now = () => new Date().toISOString();
function log(msg) {
  mkdirSync(UPD, { recursive: true });
  const line = `[${now()}] ${msg}`;
  appendFileSync(join(UPD, 'update.log'), line + '\n');
  console.log(line);
}
/** id della richiesta in elaborazione: il backend lo usa per sapere che l'agente l'ha presa in carico */
let currentRequest = null;
function status(st) {
  mkdirSync(UPD, { recursive: true });
  const tmp = join(UPD, '.status.tmp');
  writeFileSync(tmp, JSON.stringify({ ...st, request: currentRequest, at: now() }, null, 1));
  chmodSync(tmp, 0o644);
  renameSync(tmp, join(UPD, 'status.json'));
}
const readJson = (p, d = null) => {
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return d;
  }
};
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', ...opts });

function envFile() {
  const env = {};
  try {
    for (const l of readFileSync(join(ETC, 'vibecut.env'), 'utf8').split('\n')) {
      const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/);
      if (m) env[m[1]] = m[2];
    }
  } catch {
    /* configurazione assente */
  }
  return env;
}
const installedVersion = () => readJson(join(CURRENT, 'manifest.json'), { version: '0.0.0' }).version;
const currentTarget = () => (existsSync(CURRENT) ? readlinkSync(CURRENT) : null);

/** Cambio atomico del link simbolico `current`. */
function switchCurrent(target) {
  const tmp = join(ROOT, `.current-${process.pid}`);
  if (existsSync(tmp)) unlinkSync(tmp);
  symlinkSync(target, tmp);
  renameSync(tmp, CURRENT);
}

function systemctl(...args) {
  if (DRY) return log(`(test) systemctl ${args.join(' ')}`);
  // azzera il contatore dei riavvii: una sequenza di aggiornamenti non deve far scattare il limite di systemd
  if (args[0] === 'restart') {
    try {
      run('systemctl', ['reset-failed', ...args.slice(1)]);
    } catch {
      /* nessuno stato di errore da azzerare */
    }
  }
  run('systemctl', args);
}

async function healthCheck(expected, timeoutMs = 30000) {
  const port = envFile().VIBECUT_PORT ?? '8787';
  const t0 = Date.now();
  let last = '';
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(3000) });
      const j = await r.json();
      if (j.ok && j.version === expected) return true;
      last = `versione ${j.version}`;
    } catch (e) {
      last = String(e.message ?? e);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`controllo di salute fallito (${last})`);
}

/** Backup della configurazione (e del riferimento alla versione) prima di ogni modifica. */
export function backupConfig(reason) {
  mkdirSync(BACKUPS, { recursive: true, mode: 0o700 });
  const name = `${now().replace(/[:.]/g, '-')}-v${installedVersion()}-${reason}.tar.gz`;
  const items = [ETC, '/etc/nginx/sites-available/vibecut'].filter((p) => existsSync(p));
  if (items.length) run('tar', ['-czf', join(BACKUPS, name), '--absolute-names', ...items]);
  writeFileSync(join(BACKUPS, name.replace(/\.tar\.gz$/, '.release')), String(currentTarget() ?? '') + '\n');
  // conserva gli ultimi 20 backup
  const all = readdirSync(BACKUPS).filter((f) => f.endsWith('.tar.gz')).sort();
  for (const f of all.slice(0, Math.max(0, all.length - 20))) {
    rmSync(join(BACKUPS, f), { force: true });
    rmSync(join(BACKUPS, f.replace(/\.tar\.gz$/, '.release')), { force: true });
  }
  log(`backup della configurazione: ${join(BACKUPS, name)}`);
  return join(BACKUPS, name);
}

/** Estrae e verifica un pacchetto; restituisce la cartella della release. */
function stagePackage(file, expectedVersion, expectedRequires) {
  const m = readPackageManifest(file);
  if (m.name !== 'vibecut' || m.version !== expectedVersion) throw new Error(`manifest inatteso in ${basename(file)}`);
  if (expectedRequires !== undefined && m.requires !== expectedRequires) throw new Error(`il pacchetto ${m.version} richiede la versione ${m.requires}, installata ${expectedRequires}`);
  const dir = join(RELEASES, m.version);
  const tmp = `${dir}.tmp`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  // GNU tar rifiuta percorsi assoluti e "..": l'estrazione resta nella cartella
  run('tar', ['-xzf', file, '-C', tmp, '--no-same-owner', '--no-same-permissions']);
  for (const f of ['manifest.json', 'app/index.html', 'server/index.mjs', 'server/updater.mjs']) if (!existsSync(join(tmp, f))) throw new Error(`pacchetto incompleto: manca ${f}`);
  run('chmod', ['-R', 'u=rwX,go=rX', tmp]);
  if (existsSync(dir)) {
    if (dir === currentTarget()) throw new Error(`la versione ${m.version} è già quella in uso`);
    rmSync(dir, { recursive: true, force: true });
  }
  renameSync(tmp, dir);
  return { dir, manifest: m };
}

/** Aggiorna i file di systemd se la nuova versione li ha modificati. */
function syncSystemdUnits(releaseDir) {
  const src = join(releaseDir, 'deploy', 'systemd');
  if (!existsSync(src) || DRY) return;
  let changed = false;
  for (const f of readdirSync(src)) {
    const dst = join('/etc/systemd/system', f);
    const a = readFileSync(join(src, f), 'utf8');
    if (!existsSync(dst) || readFileSync(dst, 'utf8') !== a) {
      copyFileSync(join(src, f), dst);
      changed = true;
    }
  }
  if (changed) {
    run('systemctl', ['daemon-reload']);
    log('unità systemd aggiornate');
  }
}

function pruneReleases() {
  const keep = new Set([currentTarget(), readJson(join(UPD, 'previous.json'), {})?.release].filter(Boolean));
  const dirs = readdirSync(RELEASES)
    .filter((d) => isSemver(d))
    .sort(semverCmp);
  const extra = dirs.filter((d) => !keep.has(join(RELEASES, d)));
  for (const d of extra.slice(0, Math.max(0, dirs.length - KEEP_RELEASES))) {
    rmSync(join(RELEASES, d), { recursive: true, force: true });
    log(`rimossa la release non più necessaria ${d}`);
  }
}

// ------------------------------------------------------------------ operazioni

function listIncoming() {
  if (!existsSync(INCOMING)) return [];
  return readdirSync(INCOMING)
    .filter((f) => /^vibecut-.*\.tar\.gz$/.test(f))
    .flatMap((f) => {
      try {
        const m = readPackageManifest(join(INCOMING, f));
        return [{ file: join(INCOMING, f), version: m.version, requires: m.requires ?? null }];
      } catch {
        return [];
      }
    });
}

export async function apply(target) {
  if (!isSemver(target)) throw new Error('versione non valida');
  const from = installedVersion();
  const chain = updateChain(listIncoming(), from, target);
  log(`aggiornamento ${from} → ${target}: sequenza ${chain.map((c) => c.version).join(' → ')}`);
  for (const [i, pkg] of chain.entries()) {
    const cur = installedVersion();
    const step = `${i + 1}/${chain.length}`;
    status({ state: 'running', from, to: target, step: `${step}: ${cur} → ${pkg.version}` });
    const { dir, manifest } = stagePackage(pkg.file, pkg.version, cur);
    backupConfig(`pre-${manifest.version}`);
    const prev = currentTarget();
    switchCurrent(dir);
    try {
      syncSystemdUnits(dir);
      systemctl('restart', 'vibecut.service');
      await healthCheck(manifest.version);
      // la "versione precedente" cambia solo se il passo è riuscito
      writeFileSync(join(UPD, 'previous.json'), JSON.stringify({ release: prev, version: cur, at: now() }));
      log(`installata la versione ${manifest.version}`);
    } catch (e) {
      log(`ERRORE durante l'aggiornamento a ${manifest.version}: ${e.message} → ripristino di ${cur}`);
      switchCurrent(prev);
      systemctl('restart', 'vibecut.service');
      try {
        await healthCheck(cur);
        log(`ripristinata la versione ${cur}`);
      } catch (e2) {
        log(`ATTENZIONE: anche il ripristino non risponde: ${e2.message}`);
      }
      rmSync(dir, { recursive: true, force: true });
      throw new Error(`aggiornamento a ${manifest.version} non riuscito (${e.message}); ripristinata la versione ${cur}`);
    }
  }
  pruneReleases();
  return { from, to: installedVersion() };
}

export async function rollback() {
  const prev = readJson(join(UPD, 'previous.json'));
  if (!prev?.release || !existsSync(join(prev.release, 'manifest.json')) || prev.release === currentTarget()) throw new Error('nessuna versione precedente disponibile');
  const cur = installedVersion();
  const curTarget = currentTarget();
  backupConfig(`rollback-from-${cur}`);
  status({ state: 'running', from: cur, to: prev.version, step: 'ripristino della versione precedente' });
  switchCurrent(prev.release);
  try {
    systemctl('restart', 'vibecut.service');
    await healthCheck(prev.version);
  } catch (e) {
    switchCurrent(curTarget);
    systemctl('restart', 'vibecut.service');
    throw new Error(`ripristino non riuscito (${e.message}); mantenuta la versione ${cur}`);
  }
  // dopo il ripristino la "precedente" diventa la versione da cui si è tornati indietro
  writeFileSync(join(UPD, 'previous.json'), JSON.stringify({ release: curTarget, version: cur, at: now() }));
  log(`ripristinata la versione ${prev.version} (era ${cur})`);
  return { from: cur, to: prev.version };
}

/** Elabora la richiesta scritta dal backend (attivazione da vibecut-updater.path). */
async function processRequest() {
  const reqFile = join(UPD, 'requests', 'request.json');
  if (!existsSync(reqFile)) return;
  const work = join(UPD, 'requests', `processing-${Date.now()}.json`);
  renameSync(reqFile, work);
  let req;
  try {
    req = JSON.parse(readFileSync(work, 'utf8'));
  } catch {
    req = {};
  } finally {
    rmSync(work, { force: true });
  }
  if (readJson(join(UPD, 'status.json'), {}).state === 'running' && !process.env.VIBECUT_FORCE) return log('richiesta ignorata: operazione già in corso');
  currentRequest = typeof req.id === 'string' ? req.id.slice(0, 40) : null;
  try {
    let r;
    if (req.kind === 'apply' && isSemver(req.target)) r = await apply(req.target);
    else if (req.kind === 'rollback') r = await rollback();
    else throw new Error('richiesta non valida');
    status({ state: 'success', ...r, message: req.kind === 'rollback' ? `Ripristinata la versione ${r.to}.` : `Aggiornato alla versione ${r.to}.` });
  } catch (e) {
    log(`operazione fallita: ${e.message}`);
    status({ state: 'failed', message: e.message, installed: installedVersion() });
  }
}

/** Password amministratore (hash scrypt) letta da stdin. */
function setPassword() {
  const pw = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
  if (pw.length < 8) throw new Error('la password deve avere almeno 8 caratteri');
  const salt = randomBytes(16);
  const hash = scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  mkdirSync(ETC, { recursive: true });
  const f = join(ETC, 'admin.json');
  writeFileSync(f, JSON.stringify({ salt: salt.toString('hex'), hash: hash.toString('hex'), N: 16384, updatedAt: now() }));
  chmodSync(f, 0o640);
  try {
    run('chown', ['root:vibecut', f]);
  } catch {
    /* utente vibecut assente (test) */
  }
  console.log('Password amministratore impostata.');
}

// ------------------------------------------------------------------ CLI

const [cmd, arg] = process.argv.slice(2);
if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) {
  const fail = (e) => {
    console.error('Errore: ' + (e.message ?? e));
    process.exit(1);
  };
  try {
    if (!cmd || cmd === 'process-request') await processRequest();
    else if (cmd === 'apply') {
      // `apply <file.tar.gz>` copia il pacchetto tra quelli disponibili; `apply <versione>`
      let target = arg;
      if (arg && arg.endsWith('.tar.gz')) {
        const m = readPackageManifest(arg);
        mkdirSync(INCOMING, { recursive: true });
        copyFileSync(arg, join(INCOMING, `vibecut-${m.version}.tar.gz`));
        target = m.version;
      }
      status({ state: 'running', to: target, step: 'avvio' });
      try {
        const r = await apply(target);
        status({ state: 'success', ...r, message: `Aggiornato alla versione ${r.to}.` });
        console.log(`Aggiornato: ${r.from} → ${r.to}`);
      } catch (e) {
        status({ state: 'failed', message: e.message, installed: installedVersion() });
        throw e;
      }
    } else if (cmd === 'rollback') {
      const r = await rollback();
      status({ state: 'success', ...r, message: `Ripristinata la versione ${r.to}.` });
      console.log(`Ripristinata la versione ${r.to} (era ${r.from})`);
    } else if (cmd === 'status') {
      console.log(JSON.stringify({ installed: installedVersion(), release: currentTarget(), previous: readJson(join(UPD, 'previous.json')), status: readJson(join(UPD, 'status.json')), packages: listIncoming().map((p) => p.version) }, null, 1));
    } else if (cmd === 'set-password') setPassword();
    else if (cmd === 'backup') console.log(backupConfig('manual'));
    else fail(new Error(`comando sconosciuto: ${cmd}`));
  } catch (e) {
    fail(e);
  }
}
