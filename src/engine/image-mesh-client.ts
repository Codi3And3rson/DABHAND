import type { ImageMeshResult } from './image-mesh.worker';

export function inspectImageMeshInWorker(
  data: ArrayBuffer,
  name: string,
  height: number,
  signal: AbortSignal,
): Promise<ImageMeshResult> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('Cancelled', 'AbortError'));
    const worker = new Worker(new URL('./image-mesh.worker.ts', import.meta.url), {
      type: 'module',
    });
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      worker.terminate();
    };
    const abort = () => {
      end();
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    const timer = setTimeout(() => {
      end();
      reject(Error('The generated mesh took too long to inspect.'));
    }, 120000);
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }) => {
      end();
      if (data?.ok) resolve(data.result);
      else reject(Error(data?.message || 'Mesh inspection failed.'));
    };
    worker.onerror = (event) => {
      end();
      reject(Error(event.message || 'The mesh worker failed.'));
    };
    worker.onmessageerror = () => {
      end();
      reject(Error('The mesh worker returned unreadable geometry.'));
    };
    try {
      worker.postMessage({ data, name, height }, [data]);
    } catch (error) {
      end();
      reject(error);
    }
  });
}
