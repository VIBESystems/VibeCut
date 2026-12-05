#!/usr/bin/env node
/**
 * Crea un pacchetto di rilascio/aggiornamento: release/vibecut-X.Y.Z.tar.gz
 *
 *   npm run release                       # versione attuale di package.json
 *   npm run release -- patch|minor|major  # incrementa la versione e chiude "## [Non rilasciato]"
 *   opzioni: --requires X.Y.Z (versione da cui aggiorna; predefinita: l'ultima rilasciata,
 *            letta da release/LATEST), --first (pacchetto senza prerequisiti),
 *            --skip-tests, --no-build,
 *            --publish (commit di package.json/CHANGELOG, tag vX.Y.Z, push e Release su GitHub con `gh`:
 *                       le installazioni la vedono come aggiornamento disponibile)
 *
 * Il pacchetto contiene: manifest.json, app/ (build statica), server/, deploy/, install.sh, CHANGELOG.md.
 * Ogni pacchetto è completo (serve anche per una nuova installazione) ma come aggiornamento
 * si applica solo alla versione `requires`: gli aggiornamenti sono sequenziali.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);
const sh = (cmd, a, o = {}) => execFileSync(cmd, a, { cwd: ROOT, stdio: 'inherit', ...o });
const semver = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

const pkgPath = join(ROOT, 'package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
const today = new Date().toISOString().slice(0, 10);
const clPath = join(ROOT, 'CHANGELOG.md');
let changelog = readFileSync(clPath, 'utf8');

const bump = args.find((a) => ['patch', 'minor', 'major'].includes(a));
if (bump) {
  const [M, m, p] = pkg.version.split('-')[0].split('.').map(Number);
  const next = bump === 'major' ? `${M + 1}.0.0` : bump === 'minor' ? `${M}.${m + 1}.0` : `${M}.${m}.${p + 1}`;
  const unreleased = changelog.match(/## \[Non rilasciato\]\n([\s\S]*?)(?=\n## \[)/);
  if (!unreleased || !unreleased[1].trim()) {
    console.error('La sezione "## [Non rilasciato]" del CHANGELOG è vuota: descrivere le modifiche prima del rilascio.');
    process.exit(1);
  }
  changelog = changelog.replace('## [Non rilasciato]\n', `## [Non rilasciato]\n\n## [${next}] – ${today}\n`);
  writeFileSync(clPath, changelog);
  pkg.version = next;
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  console.log(`Versione: ${next}`);
}
const version = pkg.version;
if (!semver.test(version)) throw new Error(`versione non valida: ${version}`);

const latestPath = join(ROOT, 'release', 'LATEST');
const requires = flag('--first') ? null : (opt('--requires') ?? (existsSync(latestPath) ? readFileSync(latestPath, 'utf8').trim() : null));
if (requires && !semver.test(requires)) throw new Error(`--requires non valido: ${requires}`);
if (requires === version) throw new Error(`la versione ${version} è già stata rilasciata: incrementarla (patch|minor|major)`);

const section = changelog.match(new RegExp(`## \\[${version.replace(/\./g, '\\.')}\\][^\\n]*\\n([\\s\\S]*?)(?=\\n## \\[|$)`));
if (!section) throw new Error(`CHANGELOG.md non contiene la sezione ## [${version}]`);

if (!flag('--skip-tests')) sh('npm', ['test']);
if (!flag('--no-build')) sh('npm', ['run', 'build']);

const stage = join(ROOT, 'release', '.stage');
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
const exclude = new Set(['__test__', 'humanoid-high.stl', 'humanoid-xl.stl']);
cpSync(join(ROOT, 'dist'), join(stage, 'app'), { recursive: true, filter: (src) => !exclude.has(src.split('/').pop()) });
cpSync(join(ROOT, 'server'), join(stage, 'server'), { recursive: true });
cpSync(join(ROOT, 'deploy'), join(stage, 'deploy'), { recursive: true });
cpSync(join(ROOT, 'deploy', 'install.sh'), join(stage, 'install.sh'));
cpSync(clPath, join(stage, 'CHANGELOG.md'));
cpSync(join(ROOT, 'docs', 'INSTALL.md'), join(stage, 'INSTALL.md'));
const manifest = { name: 'vibecut', version, requires, releasedAt: today, changelog: section[1].trim(), node: '>=18' };
writeFileSync(join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

const out = join(ROOT, 'release', `vibecut-${version}.tar.gz`);
// manifest.json per primo (lettura veloce); formato ustar; niente file AppleDouble su macOS
sh('tar', ['--format', 'ustar', '-czf', out, '-C', stage, 'manifest.json', 'install.sh', 'INSTALL.md', 'CHANGELOG.md', 'app', 'server', 'deploy'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
rmSync(stage, { recursive: true, force: true });
const sha = createHash('sha256').update(readFileSync(out)).digest('hex');
writeFileSync(`${out}.sha256`, `${sha}  vibecut-${version}.tar.gz\n`);
writeFileSync(latestPath, version + '\n');
if (flag('--publish')) {
  const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter((l) => l.trim() && !/ (package\.json|CHANGELOG\.md)$/.test(l));
  if (dirty.length) throw new Error(`modifiche non registrate oltre a package.json/CHANGELOG.md: fare prima il commit.\n${dirty.join('\n')}`);
  const tag = `v${version}`;
  sh('git', ['add', 'package.json', 'CHANGELOG.md']);
  if (execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: ROOT, encoding: 'utf8' }).trim()) sh('git', ['commit', '-q', '-m', `Release ${version}`]);
  sh('git', ['tag', '-a', tag, '-m', `VibeCut ${version}`]);
  sh('git', ['push', '-q']);
  sh('git', ['push', '-q', 'origin', tag]);
  const notes = join(ROOT, 'release', `.notes-${version}.md`);
  writeFileSync(
    notes,
    `${manifest.changelog}\n\n## Installazione\n${requires ? `Aggiornamento sequenziale: **richiede la versione ${requires}**. Dall'applicazione: notifica di aggiornamento → finestra ⓘ → accesso amministratore → *Scarica e installa*. Da riga di comando: \`sudo vibecut update vibecut-${version}.tar.gz\`.` : 'Prima installazione: vedere INSTALL.md nel pacchetto.'}\nPrima di ogni aggiornamento viene fatto un backup; in caso di errore si torna automaticamente alla versione precedente.\n\nIntegrità: \`shasum -a 256 -c vibecut-${version}.tar.gz.sha256\`\n`,
  );
  sh('gh', ['release', 'create', tag, out, `${out}.sha256`, '--title', `VibeCut ${version}`, '--notes-file', notes, '--verify-tag']);
  rmSync(notes, { force: true });
}
console.log(`\nPacchetto: release/vibecut-${version}.tar.gz\nrequires: ${requires ?? '(nessuno: prima versione)'}\nSHA-256:  ${sha}`);
