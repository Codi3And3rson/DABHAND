import type { SeparationAIInput, SeparationSuggestion } from './separation-types';
import type { GenerationDiagnostic, GenerationPlan } from './generation-types';
export type Vec3 = [number, number, number];
export type Axis = 'x' | 'y' | 'z';
export type PrimitiveKind = 'box' | 'cylinder' | 'sphere' | 'cone' | 'torus';
export interface MeshData {
  positions: number[];
  indices: number[];
}
export interface Part {
  id: string;
  name: string;
  group: string;
  color: string;
  visible: boolean;
  locked: boolean;
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  primitive?: { kind: PrimitiveKind; size: Vec3 };
  mesh?: MeshData;
}
export interface Connector {
  id: string;
  name: string;
  type: 'pin';
  axis: Axis;
  clearance: number;
  radius: number;
  depth: number;
  fromPartId: string;
  toPartId: string;
}
export interface Analysis {
  triangles: number;
  volume: number;
  surfaceArea: number;
  dimensions: Vec3;
  bounds: { min: Vec3; max: Vec3 };
  watertight: boolean;
  boundaryEdges: number;
  nonManifoldEdges: number;
  degenerateTriangles: number;
  overhangPercent: number;
  warnings: string[];
}
export interface Project {
  schemaVersion: 1;
  id: string;
  name: string;
  parts: Part[];
  connectors: Connector[];
  bed: Vec3;
  updatedAt: string;
}
export interface RuntimeStatus {
  state: 'missing' | 'stopped' | 'starting' | 'ready' | 'error';
  model: string;
  message: string;
  vision: boolean;
}
export interface AIPlan extends GenerationPlan {
  diagnostics?: GenerationDiagnostic[];
}
export interface DesktopAPI {
  onBeforeClose?(getProject: () => Project | null): () => void;
  openProject(): Promise<{ path: string; project: Project } | null>;
  saveProject(project: Project, path?: string): Promise<string | null>;
  exportFile(input: { name: string; data: ArrayBuffer | string }): Promise<string | null>;
  openMesh(): Promise<{ name: string; data: ArrayBuffer } | null>;
  chooseImage(): Promise<{ name: string; dataUrl: string } | null>;
  saveRecovery(project: Project): Promise<void>;
  loadRecovery(): Promise<Project | null>;
  getRuntime(): Promise<RuntimeStatus>;
  configureRuntime(): Promise<RuntimeStatus>;
  startRuntime(): Promise<RuntimeStatus>;
  stopRuntime(): Promise<RuntimeStatus>;
  imageMeshReady?(): Promise<boolean>;
  validateImageMesh?(data: ArrayBuffer): Promise<void>;
  generateImageMesh?(source: { name: string; data: ArrayBuffer }): Promise<{
    name: string;
    data: ArrayBuffer;
    triangles: number;
    gpuFallback: boolean;
  } | null>;
  cancelImageMesh?(): Promise<void>;
  generate(input: {
    prompt: string;
    parts: Part[];
    image?: string;
    quality?: 'draft' | 'detailed';
  }): Promise<AIPlan>;
  cancelGeneration(): Promise<void>;
  suggestSeparation(input: SeparationAIInput): Promise<SeparationSuggestion>;
  cancelSeparation(): Promise<void>;
}
declare global {
  interface Window {
    dabhand?: DesktopAPI;
  }
}
