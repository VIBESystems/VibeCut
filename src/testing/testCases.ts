import type { SurfacePoint, Vec3 } from '../engine/types';
import { add, anyPerpendicular, cross, normalize, scale } from '../engine/vec';
import type { SurfaceQuery } from '../path/surfaceQuery';
import { smoothPath } from '../path/pathOps';
import { ANATOMY } from './humanoid';

/**
 * Casi di test riproducibili. Ogni caso costruisce i PUNTI DI CONTROLLO come li
 * cliccherebbe un utente (punti realmente sulla superficie, con faccia), lanciando
 * raggi dall'interno della zona anatomica verso l'esterno lungo un anello.
 * Da qui in poi la pipeline è identica a quella dell'interfaccia
 * (densificazione → worker → motore).
 */
export interface TestCase {
  id: string;
  title: string;
  model: string;
  description: string;
  /** il motore deve rifiutare il percorso (test negativo) */
  expectError?: string;
  buildControlPoints(q: SurfaceQuery): SurfacePoint[];
}

/** Anello di raggi attorno a `center` nel piano normale a `axis`; `wobble(θ)` inclina il raggio lungo l'asse. */
export function ringByRays(q: SurfaceQuery, center: Vec3, axis: Vec3, count: number, wobble: (t: number) => number = () => 0, maxDist = 25): SurfacePoint[] {
  const n = normalize(axis);
  const u = anyPerpendicular(n);
  const v = cross(n, u);
  const out: SurfacePoint[] = [];
  for (let i = 0; i < count; i++) {
    const t = (i / count) * Math.PI * 2;
    const dir = normalize(add(add(scale(u, Math.cos(t)), scale(v, Math.sin(t))), scale(n, wobble(t))));
    const hit = q.raycast(center, dir, maxDist);
    if (!hit) throw new Error(`Caso di test: raggio ${i} non ha colpito la superficie`);
    out.push({ position: hit.position, faceIndex: hit.faceIndex });
  }
  return out;
}

const shoulderRing = (q: SurfaceQuery) =>
  // anello "deltoide": alto sul lato interno della spalla, passa sotto l'ascella
  ringByRays(q, [14.9, 0, 76], [0.967, 0, 0.253], 40, (t) => 0.06 * Math.sin(2 * t));

export const TEST_CASES: TestCase[] = [
  {
    id: 'T1-spalla',
    title: 'T1 – Taglio circolare attorno alla spalla',
    model: 'humanoid-standard.stl',
    description: 'Anello inclinato attorno alla spalla sinistra, passa nella piega dell\'ascella (raccordo organico braccio/torso).',
    buildControlPoints: shoulderRing,
  },
  {
    id: 'T2-coscia-irregolare',
    title: 'T2 – Taglio irregolare su superficie curva (coscia)',
    model: 'humanoid-standard.stl',
    description: 'Contorno ondulato e asimmetrico attorno alla coscia sinistra (ampiezza ±5 mm lungo l\'asse).',
    buildControlPoints: (q) =>
      ringByRays(q, [8.2, 0.6, 34], [ANATOMY.leftHip[0] - ANATOMY.leftKnee[0], ANATOMY.leftHip[1] - ANATOMY.leftKnee[1], ANATOMY.leftHip[2] - ANATOMY.leftKnee[2]], 36, (t) => 0.55 * Math.sin(3 * t) + 0.25 * Math.cos(5 * t + 0.7)),
  },
  {
    id: 'T3-cintura-complessa',
    title: 'T3 – Taglio in zona complessa (cintura con pieghe e tasca)',
    model: 'humanoid-standard.stl',
    description: 'Contorno attorno alla vita attraverso 12 creste e la piega concava della tasca: separa busto e gambe.',
    buildControlPoints: (q) => ringByRays(q, ANATOMY.waistCenter, [0, 0, 1], 48, (t) => 0.12 * Math.sin(2 * t + 0.3)),
  },
  {
    id: 'T4-spalla-alta-densita',
    title: 'T4 – Taglio spalla su mesh ad alta densità',
    model: 'humanoid-high.stl',
    description: 'Stesso anello di T1 sulla versione ad alta densità del modello.',
    buildControlPoints: shoulderRing,
  },
  {
    id: 'T5-collo-alta-densita',
    title: 'T5 – Taglio irregolare collo/testa su alta densità',
    model: 'humanoid-high.stl',
    description: 'Contorno ondulato attorno al collo: separa la testa.',
    buildControlPoints: (q) => ringByRays(q, ANATOMY.neckCenter, [0, 0.05, 1], 40, (t) => 0.3 * Math.sin(3 * t) + 0.1 * Math.cos(7 * t)),
  },
  {
    id: 'T6-mano-libera-levigato',
    title: 'T6 – Tracciato a mano libera tremolante + levigatura (spalla)',
    model: 'humanoid-standard.stl',
    description:
      '240 punti con rumore pseudo-casuale riproducibile (simula il tremolio della mano durante il trascinamento), poi levigatura di Taubin e riproiezione sulla superficie.',
    buildControlPoints: (q) => {
      let seed = 12345;
      const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) - 0.5;
      const raw = ringByRays(q, [14.9, 0, 76], [0.967, 0, 0.253], 240, (t) => 0.06 * Math.sin(2 * t) + 0.12 * rnd());
      return smoothPath(raw, true, q, 6);
    },
  },
  {
    id: 'N1-percorso-a-otto',
    title: 'N1 – (negativo) Percorso auto-intersecante a "8"',
    model: 'humanoid-standard.stl',
    description: 'Il percorso ripassa su se stesso: il motore deve rifiutarlo con errore esplicito, senza produrre geometrie.',
    expectError: 'PATH_SELF_INTERSECTION|PATH_EMBED_FAILED|CAP_PROJECTION_NOT_SIMPLE|LOOP_NOT_SEPARATING',
    buildControlPoints: (q) => {
      const ring = ringByRays(q, ANATOMY.waistCenter, [0, 0, 1], 32);
      // ordine a "8": prima metà percorsa avanti, seconda metà al contrario → incrocio
      const h = ring.length / 2;
      return [...ring.slice(0, h), ...ring.slice(h).reverse()];
    },
  },
  {
    id: 'N2-toro-non-separante',
    title: 'N2 – (negativo) Anello attorno al tubo di un toro (non separa)',
    model: 'torus.stl',
    description: 'Su un solido di genere 1 un anello attorno al tubo non divide la superficie: il motore deve rilevarlo.',
    expectError: 'LOOP_NOT_SEPARATING',
    buildControlPoints: (q) => ringByRays(q, [20, 0, 0], [0, 1, 0], 32),
  },
];
