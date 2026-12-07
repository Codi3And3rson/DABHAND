import { compileGenerationPlan } from './generation';
import type { Vec3 } from '../types';
import type { CompiledGenerationPlan, GenerationPlan } from '../generation-types';

export interface GenerationRequest {
  plan: GenerationPlan;
  bed: Vec3;
}
export type GenerationResponse =
  { ok: true; result: CompiledGenerationPlan } | { ok: false; error: string };
const scope = globalThis as unknown as {
  onmessage: (event: MessageEvent<GenerationRequest>) => void;
  postMessage: (response: GenerationResponse) => void;
};
scope.onmessage = async ({ data }) => {
  try {
    scope.postMessage({ ok: true, result: await compileGenerationPlan(data.plan, data.bed) });
  } catch (error) {
    scope.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
