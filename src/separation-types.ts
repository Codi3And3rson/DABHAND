import type { Axis, Part, Vec3 } from './types';
export interface SeparationCandidate {
  id: string;
  axis: Axis;
  offset: number;
  score: number;
  reason: string;
}
export interface SeparationProfile {
  axis: Axis;
  samples: { offset: number; area: number }[];
}
export interface SeparationReport {
  sourceId: string;
  triangleCount: number;
  componentCount: number;
  bounds: { min: Vec3; max: Vec3 };
  originalVolume: number;
  candidates: SeparationCandidate[];
  profiles: SeparationProfile[];
  warnings: string[];
}
export interface SeparationCut {
  id: string;
  axis: Axis;
  offset: number;
  negativeName: string;
  positiveName: string;
  enabled: boolean;
  reason?: string;
}
export interface SeparationPreview {
  parts: Part[];
  originalVolume: number;
  resultVolume: number;
  relativeVolumeError: number;
  appliedCuts: { id: string; negativePartId: string; positivePartId: string }[];
  warnings: string[];
}
export interface SeparationSuggestion {
  summary: string;
  cuts: SeparationCut[];
}
export interface SeparationAIInput {
  prompt: string;
  image: string;
  source: Pick<
    SeparationReport,
    'sourceId' | 'bounds' | 'triangleCount' | 'componentCount' | 'candidates'
  > & { name: string };
}
