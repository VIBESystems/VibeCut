#!/usr/bin/env node
/**
 * Test Fase 10 – backend di servizio (API, autenticazione, pacchetti, richieste all'agente)
 * e logica degli aggiornamenti sequenziali. Nessun privilegio richiesto: usa cartelle temporanee.
 * L'installazione reale (systemd, Nginx, aggiornamento, ripristino) è verificata in
 * scripts/test-ubuntu-docker.sh.
 *   npm run test:server
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'vibecut-srv-'));
const app = join(tmp, 'app');
const state = join(tmp, 'state');
mkdirSync(app, { recursive: true });
writeFileSync(join(app, 'manifest.json'), JSON.stringify({ name: 'vibecut', version: '1.0.0', releasedAt: '2026-12-05', changelog: 'prima' }));
const salt = randomBytes(16);
writeFileSync(join(tmp, 'admin.json'), JSON.stringify({ salt: salt.toString('hex'), hash: scryptSync('password-di-prova', salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex'), N: 16384 }));
// finto GitHub (API Releases + file allegati) per i test degli aggiornamenti remoti
const ghFiles = new Map();
let ghReleases = [];
let ghCalls = 0;
const ghSrv = createServer((req, res) => {
  if (req.url.startsWith('/repos/test/vibecut/releases')) {
    ghCalls++;
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(ghReleases));
  }
  const f = ghFiles.get(req.url);
  if (!f) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': 'application/octet-stream' });
  res.end(f);
});
await new Promise((r) => ghSrv.listen(0, '127.0.0.1', r));
const ghBase = `http://127.0.0.1:${ghSrv.address().port}`;
Object.assign(process.env, { VIBECUT_UPDATE_API: ghBase, VIBECUT_UPDATE_REPO: 'test/vibecut', VIBECUT_UPDATE_CHECK_HOURS: '0' });
Object.assign(process.env, { VIBECUT_APP_DIR: app, VIBECUT_STATE_DIR: state, VIBECUT_ADMIN_FILE: join(tmp, 'admin.json'), VIBECUT_TRUST_PROXY: '1' });
const { handler, semverCmp, updateChain, readPackageManifest, isSemver } = await import('../server/index.mjs');

let passed = 0, failed = 0;
async function step(name, fn) {
  try {
    const r = await fn();
    passed++;
    console.log(`✔ ${name}${r ? ': ' + r : ''}`);
  } catch (e) {
    failed++;
    console.log(`✘ ${name}: ${e.message}`);
  }
}
const assert = (c, m) => {
  if (!c) throw new Error(m);
};

/** pacchetto di prova con tar di sistema */
function makePackage(version, requires, dir = join(tmp, 'pkgsrc')) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'app'), { recursive: true });
  mkdirSync(join(dir, 'server'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ name: 'vibecut', version, requires, changelog: `note ${version}` }));
  writeFileSync(join(dir, 'app', 'index.html'), '<title>VibeCut</title>');
  writeFileSync(join(dir, 'server', 'index.mjs'), '');
  const out = join(tmp, `vibecut-${version}.tar.gz`);
  execFileSync('tar', ['--format', 'ustar', '-czf', out, '-C', dir, 'app', 'manifest.json', 'server'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  return out;
}

console.log('### Fase 10 – backend e aggiornamenti');

await step('Semantic Versioning: confronto e validazione', () => {
  assert(semverCmp('1.0.10', '1.0.9') > 0 && semverCmp('1.2.0', '1.10.0') < 0 && semverCmp('2.0.0-rc.1', '2.0.0') < 0 && semverCmp('1.0.0', '1.0.0') === 0, 'confronto');
  assert(isSemver('1.2.3') && isSemver('1.2.3-beta.1') && !isSemver('1.2') && !isSemver('1.2.3; rm -rf /'), 'validazione');
});

await step('catena di aggiornamenti sequenziali e versioni mancanti', () => {
  const pk = [
    { version: '1.0.1', requires: '1.0.0' },
    { version: '1.1.0', requires: '1.0.1' },
    { version: '1.1.1', requires: '1.1.0' },
  ];
  assert(updateChain(pk, '1.0.0', '1.1.1').map((p) => p.version).join() === '1.0.1,1.1.0,1.1.1', 'catena completa');
  assert(updateChain(pk, '1.0.1', '1.1.0').map((p) => p.version).join() === '1.1.0', 'catena parziale');
  let err = '';
  try {
    updateChain([pk[0], pk[2]], '1.0.0', '1.1.1');
  } catch (e) {
    err = e.message;
  }
  assert(/Manca il pacchetto che aggiorna dalla versione 1.0.1/.test(err), err);
  return '1.0.0 → 1.0.1 → 1.1.0 → 1.1.1; salto rifiutato';
});

await step('lettura del manifest da un pacchetto .tar.gz', () => {
  const f = makePackage('1.0.1', '1.0.0');
  const m = readPackageManifest(f);
  assert(m.version === '1.0.1' && m.requires === '1.0.0', JSON.stringify(m));
});

const srv = createServer(handler);
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
let cookie = '';
const api = (p, o = {}) => fetch(base + p, { ...o, headers: { ...(o.headers ?? {}), ...(cookie ? { cookie } : {}) } });

await step('salute e versione installata', async () => {
  const h = await (await api('/api/health')).json();
  const v = await (await api('/api/version')).json();
  assert(h.ok && h.version === '1.0.0' && v.version === '1.0.0' && v.processing === 'local-browser', JSON.stringify(v));
});

await step('operazioni di amministrazione senza accesso: rifiutate', async () => {
  for (const [p, m] of [['/api/updates/apply', 'POST'], ['/api/updates/rollback', 'POST'], ['/api/updates/upload?name=vibecut-1.0.1.tar.gz', 'POST']]) {
    const r = await api(p, { method: m, body: '{}' });
    assert(r.status === 401, `${p}: ${r.status}`);
  }
  assert(!existsSync(join(state, 'updater', 'requests', 'request.json')), 'richiesta scritta senza accesso');
});

await step('password errata e limitazione dei tentativi', async () => {
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ password: 'sbagliata' }), headers: { 'x-forwarded-for': '10.0.0.9' } })).status);
  assert(codes.slice(0, 5).every((c) => c === 401) && codes[5] === 429, codes.join());
  return codes.join(' ');
});

await step('accesso amministratore (cookie HttpOnly, Secure dietro HTTPS)', async () => {
  const r = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ password: 'password-di-prova' }), headers: { 'x-forwarded-proto': 'https' } });
  assert(r.status === 200, String(r.status));
  const sc = r.headers.get('set-cookie');
  assert(/HttpOnly/.test(sc) && /SameSite=Strict/.test(sc) && /Secure/.test(sc), sc);
  cookie = sc.split(';')[0];
  assert((await (await api('/api/auth/session')).json()).admin === true, 'sessione');
});

await step('caricamento pacchetti: nome/manifest non validi rifiutati, validi elencati', async () => {
  const bad1 = await api('/api/updates/upload?name=../../etc/passwd', { method: 'POST', body: 'x' });
  const f = makePackage('1.0.2', '1.0.1');
  const bad2 = await api('/api/updates/upload?name=vibecut-1.0.5.tar.gz', { method: 'POST', body: readFileSync(f) }); // nome ≠ manifest
  const bad3 = await api('/api/updates/upload?name=vibecut-1.0.6.tar.gz', { method: 'POST', body: 'non è un tar' });
  assert(bad1.status === 400 && bad2.status === 400 && bad3.status === 400, `${bad1.status} ${bad2.status} ${bad3.status}`);
  for (const [v, req] of [['1.0.1', '1.0.0'], ['1.0.2', '1.0.1']]) {
    const r = await api(`/api/updates/upload?name=vibecut-${v}.tar.gz`, { method: 'POST', body: readFileSync(makePackage(v, req)) });
    assert(r.status === 200, `${v}: ${r.status} ${await r.text()}`);
  }
  const list = await (await api('/api/updates')).json();
  assert(list.installed === '1.0.0' && list.packages.map((p) => `${p.version}${p.newer ? '+' : ''}`).join() === '1.0.1+,1.0.2+', JSON.stringify(list.packages));
  return '3 rifiutati, 2 accettati';
});

await step("richiesta di aggiornamento all'agente (solo JSON, nessun comando)", async () => {
  const skip = await api('/api/updates/apply', { method: 'POST', body: JSON.stringify({ version: '1.0.3' }) });
  assert(skip.status === 400 && /Manca il pacchetto/.test((await skip.json()).error), `versione inesistente: ${skip.status}`);
  const bad = await api('/api/updates/apply', { method: 'POST', body: JSON.stringify({ version: '1.0.2; reboot' }) });
  assert(bad.status === 400, `iniezione: ${bad.status}`);
  const r = await api('/api/updates/apply', { method: 'POST', body: JSON.stringify({ version: '1.0.2' }) });
  const j = await r.json();
  assert(r.status === 202 && j.chain.join() === '1.0.1,1.0.2', JSON.stringify(j));
  const req = JSON.parse(readFileSync(join(state, 'updater', 'requests', 'request.json'), 'utf8'));
  assert(req.kind === 'apply' && req.target === '1.0.2' && Object.keys(req).sort().join() === 'at,id,kind,target', JSON.stringify(req));
  return `sequenza ${j.chain.join(' → ')}`;
});

await step('la sessione sopravvive al riavvio del backend (aggiornamento); token salvato solo come hash', async () => {
  const fresh = await import('../server/index.mjs?riavvio');
  const s2 = createServer(fresh.handler);
  await new Promise((r) => s2.listen(0, '127.0.0.1', r));
  const r = await (await fetch(`http://127.0.0.1:${s2.address().port}/api/auth/session`, { headers: { cookie } })).json();
  s2.close();
  const raw = readFileSync(join(state, 'auth', 'sessions.json'), 'utf8');
  assert(r.admin === true, 'sessione persa');
  assert(!raw.includes(cookie.split('=')[1]), 'token in chiaro su disco');
});

// ---------------------------------------------------------------- aggiornamenti da GitHub
const release = (v, opts = {}) => {
  const buf = readFileSync(makePackage(v, opts.requires ?? null, join(tmp, 'gh-' + v)));
  const sha = opts.badSha ? 'f'.repeat(64) : createHash('sha256').update(buf).digest('hex');
  ghFiles.set(`/dl/vibecut-${v}.tar.gz`, buf);
  ghFiles.set(`/dl/vibecut-${v}.tar.gz.sha256`, `${sha}  vibecut-${v}.tar.gz\n`);
  return {
    tag_name: 'v' + v, name: 'VibeCut ' + v, draft: !!opts.draft, prerelease: !!opts.pre, published_at: '2026-12-05T10:00:00Z', body: `### Aggiunto\n- novità ${v}`, html_url: `https://example.test/${v}`,
    assets: opts.noAssets ? [] : [
      { name: `vibecut-${v}.tar.gz`, size: buf.length, browser_download_url: `${ghBase}/dl/vibecut-${v}.tar.gz` },
      { name: `vibecut-${v}.tar.gz.sha256`, size: 90, browser_download_url: `${ghBase}/dl/vibecut-${v}.tar.gz.sha256` },
    ],
  };
};
const resetUpdates = () => {
  // simula l'agente che prende in carico l'ultima richiesta (qui non c'è systemd)
  const reqF = join(state, 'updater', 'requests', 'request.json');
  const lastId = existsSync(reqF) ? JSON.parse(readFileSync(reqF, 'utf8')).id : 'nessuna';
  writeFileSync(join(state, 'updater', 'status.json'), JSON.stringify({ state: 'idle', request: lastId }));
  for (const f of existsSync(join(state, 'updates', 'incoming')) ? readdirSync(join(state, 'updates', 'incoming')) : []) rmSync(join(state, 'updates', 'incoming', f), { force: true });
  rmSync(reqF, { force: true });
};
const waitStatus = async (re) => {
  for (let i = 0; i < 50; i++) {
    const st = await (await api('/api/updates/status')).json();
    if (re.test(st.state)) return st;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('stato non raggiunto');
};

await step('GitHub: controllo delle Release (bozze, pre-release e Release senza pacchetto ignorate)', async () => {
  resetUpdates();
  ghReleases = [release('1.0.1', { requires: '1.0.0' }), release('1.0.2', { requires: '1.0.1', badSha: true }), release('1.0.3-beta.1', { requires: '1.0.2', pre: true }), release('9.9.9', { draft: true }), release('1.0.4', { noAssets: true })];
  const chk = await (await api('/api/updates/remote/check', { method: 'POST' })).json();
  assert(chk.releases.map((r) => r.version).join() === '1.0.1,1.0.2' && chk.latest === '1.0.2' && chk.available, JSON.stringify(chk));
  assert(/novità 1.0.2/.test(chk.releases[1].notes), 'note di rilascio');
  return `chiamate API ${ghCalls}, disponibili ${chk.releases.map((r) => r.version).join(', ')}`;
});

await step('GitHub: notifica per tutti, dettagli solo per l\'amministratore', async () => {
  const pub = await (await fetch(base + '/api/updates/remote')).json();
  assert(pub.available === true && pub.latest === '1.0.2' && pub.releases === undefined && pub.installed === '1.0.0', JSON.stringify(pub));
  const unauth = await fetch(base + '/api/updates/remote/install', { method: 'POST', body: '{"version":"1.0.1"}' });
  const unchk = await fetch(base + '/api/updates/remote/check', { method: 'POST' });
  assert(unauth.status === 401 && unchk.status === 401, `${unauth.status} ${unchk.status}`);
});

await step('GitHub: checksum diverso → pacchetto scartato, nessuna installazione richiesta', async () => {
  const r = await api('/api/updates/remote/install', { method: 'POST', body: JSON.stringify({ version: '1.0.2' }) });
  assert(r.status === 202, String(r.status));
  const st = await waitStatus(/failed/);
  assert(/SHA-256 diverso per 1.0.2/.test(st.message), st.message);
  assert(!existsSync(join(state, 'updates', 'incoming', 'vibecut-1.0.2.tar.gz')), 'pacchetto difettoso conservato');
  assert(!existsSync(join(state, 'updater', 'requests', 'request.json')), 'richiesta scritta');
  return st.message;
});

await step('GitHub: download verificato e richiesta all\'agente (installazione in sequenza)', async () => {
  const r = await api('/api/updates/remote/install', { method: 'POST', body: JSON.stringify({ version: '1.0.1' }) });
  assert(r.status === 202, String(r.status));
  const st = await waitStatus(/running/);
  for (let i = 0; i < 50 && !existsSync(join(state, 'updater', 'requests', 'request.json')); i++) await new Promise((x) => setTimeout(x, 100));
  const req = JSON.parse(readFileSync(join(state, 'updater', 'requests', 'request.json'), 'utf8'));
  assert(req.kind === 'apply' && req.target === '1.0.1', JSON.stringify(req));
  assert(readPackageManifest(join(state, 'updates', 'incoming', 'vibecut-1.0.1.tar.gz')).version === '1.0.1', 'pacchetto');
  const st2 = await (await api('/api/updates/status')).json();
  assert(st2.state === 'running', `in attesa dell'agente: ${st2.state}`);
  return `stato "${st2.step ?? st.step}", richiesta apply 1.0.1`;
});

await step('stato e uscita', async () => {
  writeFileSync(join(state, 'updater', 'status.json'), JSON.stringify({ state: 'running', step: '1/2' }));
  const busy = await api('/api/updates/apply', { method: 'POST', body: JSON.stringify({ version: '1.0.2' }) });
  assert(busy.status === 409, `operazione in corso: ${busy.status}`);
  const st = await (await api('/api/updates/status')).json();
  assert(st.state === 'running' && st.installed === '1.0.0', JSON.stringify(st));
  await api('/api/auth/logout', { method: 'POST' });
  assert((await (await api('/api/auth/session')).json()).admin === false, 'logout');
});

srv.close();
ghSrv.close();
rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed}/${passed + failed} superati — Fase 10 – backend e aggiornamenti`);
process.exit(failed ? 1 : 0);
