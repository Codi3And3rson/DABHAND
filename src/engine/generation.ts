import type { Analysis, Part, Vec3 } from '../types';
import type {
  CompiledGenerationPlan,
  GenerationDiagnostic,
  GenerationPlan,
} from '../generation-types';
import {
  analyzePart,
  initializeEngine,
  meshFromSolid,
  meshPart,
  solidFromMesh,
  toWorldMesh,
} from './index';

const kinds = new Set(['box', 'cylinder', 'sphere', 'cone', 'torus']);
function validatePrimitive(part: Part) {
  if (!part || part.mesh || !part.primitive || !kinds.has(part.primitive.kind))
    throw Error('Generation accepts bounded primitive components and tools only.');
  for (const [name, value] of Object.entries({
    size: part.primitive.size,
    position: part.position,
    rotation: part.rotation,
    scale: part.scale,
  })) {
    if (
      !Array.isArray(value) ||
      value.length !== 3 ||
      value.some((v) => typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 10000)
    )
      throw Error(`Generated ${name} must contain three finite values within the supported range.`);
    if ((name === 'size' || name === 'scale') && value.some((v) => v < 0.001))
      throw Error(`Generated ${name} must be positive.`);
  }
}

function placementDiagnostics(
  parts: Part[],
  analyses: Analysis[],
  bed: Vec3,
): GenerationDiagnostic[] {
  const diagnostics: GenerationDiagnostic[] = [];
  const warn = (code: GenerationDiagnostic['code'], part: Part, message: string) =>
    diagnostics.push({ severity: 'warning', code, partIds: [part.id], message });
  const tolerance = 0.1;
  const supported = new Set<number>();
  for (let i = 0; i < parts.length; i++) {
    const { min, max } = analyses[i].bounds;
    if (min[2] < -tolerance)
      warn('below-bed', parts[i], `${parts[i].name} extends below the print bed.`);
    if (
      min[0] < -bed[0] / 2 - tolerance ||
      max[0] > bed[0] / 2 + tolerance ||
      min[1] < -bed[1] / 2 - tolerance ||
      max[1] > bed[1] / 2 + tolerance ||
      max[2] > bed[2] + tolerance
    )
      warn('outside-bed', parts[i], `${parts[i].name} extends outside the current build volume.`);
    if (min[2] <= tolerance && max[2] >= -tolerance) supported.add(i);
  }
  // Bounding boxes can establish a missing connection, but cannot prove a physical contact.
  // Propagate possible support through the entire assembly so stacked parts are not mislabelled.
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < parts.length; i++) {
      if (supported.has(i)) continue;
      const a = analyses[i].bounds;
      if (
        [...supported].some((j) => {
          const b = analyses[j].bounds;
          return [0, 1, 2].every(
            (k) => a.min[k] <= b.max[k] + tolerance && a.max[k] >= b.min[k] - tolerance,
          );
        })
      ) {
        supported.add(i);
        changed = true;
      }
    }
  }
  parts.forEach((part, i) => {
    if (!supported.has(i) && analyses[i].bounds.min[2] > tolerance)
      warn(
        'floating',
        part,
        `${part.name} has no bounding-box connection to the bed or a supported component. Inspect its placement; this is an approximate check.`,
      );
  });
  return diagnostics;
}

/** Compile a validated declarative plan. Generated text is never executable code. */
export async function compileGenerationPlan(
  plan: GenerationPlan,
  bed: Vec3,
): Promise<CompiledGenerationPlan> {
  if (!plan || !Array.isArray(plan.parts) || plan.parts.length < 1 || plan.parts.length > 32)
    throw Error('Generated plans must contain 1–32 components.');
  if (
    !Array.isArray(bed) ||
    bed.length !== 3 ||
    bed.some((n) => !Number.isFinite(n) || n <= 0 || n > 10000)
  )
    throw Error('Invalid build volume for generated geometry.');
  const features = plan.features ?? [];
  if (!Array.isArray(features) || features.length > 64)
    throw Error('Generated plans support at most 64 features.');
  const ids = new Set<string>();
  for (const part of plan.parts) {
    validatePrimitive(part);
    if (typeof part.id !== 'string' || !part.id || ids.has(part.id))
      throw Error('Generated component ids must be unique.');
    if (part.locked) throw Error('Generated plans cannot modify locked components.');
    ids.add(part.id);
  }
  const counts = new Map<string, number>();
  for (const feature of features) {
    if (!feature || !ids.has(feature.partId) || !['subtract', 'union'].includes(feature.operation))
      throw Error('Invalid generated feature target or operation.');
    validatePrimitive(feature.tool);
    const count = (counts.get(feature.partId) || 0) + 1;
    if (count > 8) throw Error('Each generated component supports at most 8 features.');
    counts.set(feature.partId, count);
  }
  await initializeEngine();
  const parts: Part[] = [],
    analyses: Analysis[] = [];
  let totalTriangles = 0;
  for (const part of plan.parts) {
    let compiled = structuredClone(part);
    const operations = features.filter((f) => f.partId === part.id);
    if (operations.length) {
      let solid = solidFromMesh(toWorldMesh(part));
      try {
        for (let i = 0; i < operations.length; i++) {
          const feature = operations[i];
          const tool = solidFromMesh(toWorldMesh(feature.tool));
          let next: ReturnType<typeof solidFromMesh> | undefined;
          try {
            const before = solid.volume();
            next = feature.operation === 'subtract' ? solid.subtract(tool) : solid.add(tool);
            if (next.status() !== 'NoError' || next.isEmpty() || next.volume() <= 1e-6)
              throw Error(
                `${part.name}, feature ${i + 1}: the operation removes the entire component or produces invalid geometry.`,
              );
            const change =
              feature.operation === 'subtract' ? before - next.volume() : next.volume() - before;
            if (change <= Math.max(1e-6, before * 1e-7))
              throw Error(
                `${part.name}, feature ${i + 1}: the ${feature.operation} has no measurable effect. Check the tool position and dimensions.`,
              );
            const shells = next.decompose();
            try {
              if (shells.filter((s) => s.volume() > 1e-7).length !== 1)
                throw Error(
                  `${part.name}, feature ${i + 1}: the operation creates disconnected solids. Overlap a union tool with its component or use separate components.`,
                );
            } finally {
              shells.forEach((s) => s.delete());
            }
            if (next.numTri() > 100000)
              throw Error(`${part.name} exceeds the generated geometry complexity limit.`);
            solid.delete();
            solid = next;
            next = undefined;
          } finally {
            tool.delete();
            next?.delete();
          }
        }
        compiled = meshPart(part, meshFromSolid(solid));
      } finally {
        solid.delete();
      }
    }
    const analysis = analyzePart(compiled);
    if (!analysis.watertight || !Number.isFinite(analysis.volume) || analysis.volume <= 1e-6)
      throw Error(`${part.name} did not produce a closed component with positive volume.`);
    totalTriangles += analysis.triangles;
    if (totalTriangles > 500000)
      throw Error('Generated geometry exceeds the assembly complexity limit.');
    parts.push(compiled);
    analyses.push(analysis);
  }
  return {
    name: plan.name,
    summary: plan.summary,
    parts,
    diagnostics: placementDiagnostics(parts, analyses, bed),
  };
}
