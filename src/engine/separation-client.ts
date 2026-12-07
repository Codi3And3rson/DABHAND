import type { Part } from '../types';
import type { SeparationCut, SeparationPreview, SeparationReport } from '../separation-types';
import type { SeparationRequest, SeparationResponse } from './separation.worker';

function run<T>(request: SeparationRequest, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Separation cancelled.', 'AbortError'));
      return;
    }
    const worker = new Worker(new URL('./separation.worker.ts', import.meta.url), {
      type: 'module',
    });
    let finished = false;
    const dispose = () => {
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      worker.terminate();
    };
    const abort = () => {
      if (!finished) {
        dispose();
        reject(new DOMException('Separation cancelled.', 'AbortError'));
      }
    };
    const timer = setTimeout(() => {
      if (!finished) {
        dispose();
        reject(new Error('Separation took too long. Simplify a copy of this mesh and try again.'));
      }
    }, 120_000);
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<SeparationResponse>) => {
      if (finished) return;
      dispose();
      if (data.ok) resolve(data.result as T);
      else reject(new Error(data.error));
    };
    worker.onerror = (event) => {
      if (finished) return;
      dispose();
      reject(new Error(event.message || 'The local separation worker failed to start.'));
    };
    worker.onmessageerror = () => {
      if (finished) return;
      dispose();
      reject(
        new Error('The geometry worker returned unreadable data. The source has not changed.'),
      );
    };
    try {
      worker.postMessage(request);
    } catch (error) {
      dispose();
      reject(error);
    }
  });
}

export function analyzeSeparationInWorker(part: Part, signal?: AbortSignal) {
  return run<SeparationReport>({ kind: 'analyze', part }, signal);
}
export function previewSeparationInWorker(part: Part, cuts: SeparationCut[], signal?: AbortSignal) {
  return run<SeparationPreview>({ kind: 'preview', part, cuts }, signal);
}
