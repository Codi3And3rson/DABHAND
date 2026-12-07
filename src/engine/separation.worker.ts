import { analyzeSeparation, applySeparation } from './separation';
import type { Part } from '../types';
import type { SeparationCut, SeparationPreview, SeparationReport } from '../separation-types';

export type SeparationRequest =
  { kind: 'analyze'; part: Part } | { kind: 'preview'; part: Part; cuts: SeparationCut[] };
export type SeparationResponse =
  { ok: true; result: SeparationReport | SeparationPreview } | { ok: false; error: string };

const scope = globalThis as unknown as {
  onmessage: (event: MessageEvent<SeparationRequest>) => void;
  postMessage: (response: SeparationResponse) => void;
};
scope.onmessage = async ({ data }) => {
  try {
    const result =
      data.kind === 'analyze'
        ? await analyzeSeparation(data.part)
        : await applySeparation(data.part, data.cuts);
    scope.postMessage({ ok: true, result });
  } catch (error) {
    scope.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
