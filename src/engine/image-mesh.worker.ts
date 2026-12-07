import type { Analysis, Part } from '../types';
import { analyzePart, importStl } from './index';

export type ImageMeshResult = { part: Part; analysis: Analysis };
type Request = { data: ArrayBuffer; name: string; height: number };
type Response = { ok: true; result: ImageMeshResult } | { ok: false; message: string };
const worker = self as unknown as {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage(message: Response): void;
};
worker.onmessage = ({ data: { data, name, height } }) => {
  try {
    if (!Number.isFinite(height) || height < 10 || height > 240)
      throw Error('Preview height must be between 10 and 240 mm.');
    const part = importStl(data, name);
    const points = part.mesh!.positions;
    let zMin = Infinity,
      zMax = -Infinity;
    for (let i = 2; i < points.length; i += 3) {
      zMin = Math.min(zMin, points[i]);
      zMax = Math.max(zMax, points[i]);
    }
    const size = zMax - zMin;
    if (!Number.isFinite(size) || size < 1e-5)
      throw Error('Generated mesh has no measurable height.');
    const scale = height / size;
    // Bake the unit conversion, leaving ordinary millimetre editing enabled.
    part.mesh!.positions = points.map((v) => v * scale);
    part.position = [0, 0, -zMin * scale];
    part.group = 'TRELLIS.2';
    worker.postMessage({ ok: true, result: { part, analysis: analyzePart(part) } });
  } catch (e) {
    worker.postMessage({ ok: false, message: e instanceof Error ? e.message : String(e) });
  }
};
