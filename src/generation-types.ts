import type { Part } from './types';

export interface GenerationFeature {
  partId: string;
  operation: 'subtract' | 'union';
  tool: Part;
}
export interface GenerationPlan {
  name: string;
  summary: string;
  parts: Part[];
  features?: GenerationFeature[];
}
export interface GenerationDiagnostic {
  severity: 'warning';
  code: 'below-bed' | 'outside-bed' | 'floating';
  partIds: string[];
  message: string;
}
export interface CompiledGenerationPlan {
  name: string;
  summary: string;
  parts: Part[];
  diagnostics: GenerationDiagnostic[];
}
