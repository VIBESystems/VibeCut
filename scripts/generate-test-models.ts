/**
 * Genera i modelli di test organici (STL binari) in public/models/.
 * Usa Manifold.levelSet (marching tetrahedra su griglia BCC): l'output è per
 * costruzione un 2-manifold chiuso, quindi un riferimento affidabile per i test.
 *
 *   npm run gen-models
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initManifold } from '../src/engine/manifoldAdapter';
import { writeBinarySTL } from '../src/engine/stl';
import { HUMANOID_BOUNDS, humanoidSdf } from '../src/testing/humanoid';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'public/models');
mkdirSync(outDir, { recursive: true });

const wasm = await initManifold();
// --xl: genera SOLO il modello da ~2M triangoli per i test di carico (≈100 MB, non versionato)
const xl = process.argv.includes('--xl');
const variants = xl
  ? [{ file: 'humanoid-xl.stl', edge: 0.18 }]
  : [
      { file: 'humanoid-standard.stl', edge: 0.9 },
      { file: 'humanoid-high.stl', edge: 0.32 },
    ];
for (const v of variants) {
  const t0 = performance.now();
  const m = wasm.Manifold.levelSet((p: number[]) => humanoidSdf([p[0], p[1], p[2]]), HUMANOID_BOUNDS, v.edge, 0, v.edge / 20);
  const mesh = m.getMesh();
  const stl = writeBinarySTL({ positions: mesh.vertProperties, indices: mesh.triVerts });
  writeFileSync(resolve(outDir, v.file), Buffer.from(stl));
  console.log(
    `${v.file}: ${m.numTri()} triangoli, ${m.numVert()} vertici, genere ${m.genus()}, volume ${m.volume().toFixed(1)} mm³, ${((performance.now() - t0) / 1000).toFixed(1)} s`,
  );
  m.delete();
}

if (xl) process.exit(0);

// Toro (genere 1): serve al test negativo N2 (anello non separante attorno al tubo)
{
  const R = 20, r = 7;
  const t = wasm.Manifold.levelSet(
    (p: number[]) => r - Math.hypot(Math.hypot(p[0], p[1]) - R, p[2]),
    { min: [-30, -30, -10], max: [30, 30, 10] },
    0.8,
  );
  const mesh = t.getMesh();
  writeFileSync(resolve(outDir, 'torus.stl'), Buffer.from(writeBinarySTL({ positions: mesh.vertProperties, indices: mesh.triVerts })));
  console.log(`torus.stl: ${t.numTri()} triangoli, genere ${t.genus()}`);
  t.delete();
}
