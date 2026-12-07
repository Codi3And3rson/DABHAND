import type { Vec3 } from '../types';
import type { CompiledGenerationPlan, GenerationPlan } from '../generation-types';
import type { GenerationResponse } from './generation.worker';

export function compileGenerationInWorker(
  plan: GenerationPlan,
  bed: Vec3,
  signal?: AbortSignal,
): Promise<CompiledGenerationPlan> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Generation cancelled.', 'AbortError'));
      return;
    }
    const worker = new Worker(new URL('./generation.worker.ts', import.meta.url), {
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
        reject(new DOMException('Generation cancelled.', 'AbortError'));
      }
    };
    const timer = setTimeout(() => {
      if (!finished) {
        dispose();
        reject(Error('Generated geometry took too long. Request fewer features.'));
      }
    }, 120000);
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<GenerationResponse>) => {
      if (finished) return;
      dispose();
      if (data.ok) resolve(data.result);
      else reject(Error(data.error));
    };
    worker.onerror = (event) => {
      if (!finished) {
        dispose();
        reject(Error(event.message || 'The generation worker failed.'));
      }
    };
    worker.onmessageerror = () => {
      if (!finished) {
        dispose();
        reject(Error('The generation worker returned unreadable geometry.'));
      }
    };
    try {
      worker.postMessage({ plan, bed });
    } catch (error) {
      dispose();
      reject(error);
    }
  });
}
