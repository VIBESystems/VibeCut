import type { SurfacePoint } from '../engine/types';
import type { OperationRequest } from '../model/operations';
import type { WorkerRequest, WorkerResponse } from './protocol';

type R<T extends WorkerResponse['type']> = Extract<WorkerResponse, { type: T }>;
type Failure = R<'error'>;
type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;

export class WorkerFailure extends Error {
  constructor(public readonly info: Failure) {
    super(info.message);
  }
}

/** Client a promesse per il worker geometrico (una richiesta = una risposta finale). */
export class GeometryWorkerClient {
  private worker = new Worker(new URL('./geometryWorker.ts', import.meta.url), { type: 'module' });
  private seq = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: unknown) => void; onProgress?: (s: string) => void }>();

  constructor() {
    this.worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      const p = this.pending.get(msg.id);
      if (!p) return;
      if (msg.type === 'progress') {
        p.onProgress?.(msg.stage);
        return;
      }
      this.pending.delete(msg.id);
      if (msg.type === 'error') p.reject(new WorkerFailure(msg));
      else p.resolve(msg);
    };
    this.worker.onerror = (ev) => {
      for (const [, p] of this.pending) p.reject(new Error('Errore nel worker: ' + ev.message));
      this.pending.clear();
    };
  }

  private call<T>(req: DistributiveOmit<WorkerRequest, 'id'>, transfer: Transferable[] = [], onProgress?: (s: string) => void): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      this.worker.postMessage({ ...req, id } as WorkerRequest, transfer);
    });
  }

  /** Importa un file (il buffer viene trasferito). `unitScale` vale per STL/OBJ (il 3MF dichiara la propria unità). */
  import(buffer: ArrayBuffer, fileName: string, unitScale = 1, onProgress?: (s: string) => void, filaments: string[] = [], splitPartialPaint = false) {
    return this.call<R<'imported'>>({ type: 'import', buffer, fileName, unitScale, filaments, splitPartialPaint }, [buffer], onProgress);
  }
  /** `known`: mesh già presenti nel thread principale (non vengono ritrasmesse) */
  fetch(geometryId: string, known?: string[]) {
    return this.call<R<'fetched'>>({ type: 'fetch', geometryId, known });
  }
  analyze(geometryId: string, selfIntersections: boolean, onProgress?: (s: string) => void) {
    return this.call<R<'analyzed'>>({ type: 'analyze', geometryId, selfIntersections }, [], onProgress);
  }
  op(op: OperationRequest, onProgress?: (s: string) => void, known?: string[]) {
    return this.call<R<'opDone'>>({ type: 'op', op, known }, [], onProgress);
  }
  /** Rilascia tutte le geometrie non elencate. */
  retain(keep: string[]) {
    return this.call<R<'retained'>>({ type: 'retain', keep });
  }
  cut(geometryId: string, path: SurfacePoint[], checkSelfIntersections: boolean, onProgress?: (s: string) => void) {
    return this.call<R<'cutDone'>>({ type: 'cut', geometryId, path, checkSelfIntersections }, [], onProgress);
  }
  terminate() {
    this.worker.terminate();
    for (const [, p] of this.pending) p.reject(new Error('Worker terminato'));
    this.pending.clear();
  }
}
