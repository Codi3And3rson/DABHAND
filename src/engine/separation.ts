import type { Manifold } from 'manifold-3d';
import type { Axis, MeshData, Part, Vec3 } from '../types';
import type {
  SeparationCandidate,
  SeparationCut,
  SeparationPreview,
  SeparationProfile,
  SeparationReport,
} from '../separation-types';
import {
  analyzePart,
  getMesh,
  initializeEngine,
  meshFromSolid,
  meshPart,
  solidFromMesh,
  splitPart,
  toWorldMesh,
} from './index';

export const SEPARATION_LIMITS = {
  triangles: 100_000,
  cuts: 12,
  components: 32,
  surfaces: 64,
  minimumDimension: 0.4,
  minimumVolume: 1,
  relativeVolumeTolerance: 0.0001,
} as const;
const axes: Axis[] = ['x', 'y', 'z'];
const axisIndex = (axis: Axis) => axes.indexOf(axis);
const volumeTolerance = (volume: number) =>
  Math.max(0.002, volume * SEPARATION_LIMITS.relativeVolumeTolerance);

function rawMesh(solid: Manifold): MeshData {
  const mesh = solid.getMesh(),
    positions: number[] = [];
  for (let i = 0; i < mesh.vertProperties.length; i += mesh.numProp)
    positions.push(mesh.vertProperties[i], mesh.vertProperties[i + 1], mesh.vertProperties[i + 2]);
  return { positions, indices: Array.from(mesh.triVerts) };
}

/** Generalized winding number, independent of ray direction and edge coincidences. */
function containsPoint(mesh: MeshData, p: Vec3): boolean {
  let angle = 0;
  const v = mesh.positions,
    indices = mesh.indices;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3,
      b = indices[i + 1] * 3,
      c = indices[i + 2] * 3;
    const ax = v[a] - p[0],
      ay = v[a + 1] - p[1],
      az = v[a + 2] - p[2];
    const bx = v[b] - p[0],
      by = v[b + 1] - p[1],
      bz = v[b + 2] - p[2];
    const cx = v[c] - p[0],
      cy = v[c + 1] - p[1],
      cz = v[c + 2] - p[2];
    const la = Math.hypot(ax, ay, az),
      lb = Math.hypot(bx, by, bz),
      lc = Math.hypot(cx, cy, cz);
    if (Math.min(la, lb, lc) < 1e-7) return false;
    const numerator =
      ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    const denominator =
      la * lb * lc +
      (ax * bx + ay * by + az * bz) * lc +
      (bx * cx + by * cy + bz * cz) * la +
      (cx * ax + cy * ay + cz * az) * lb;
    angle += 2 * Math.atan2(numerator, denominator);
  }
  return Math.abs(angle) > 2 * Math.PI;
}

/**
 * Manifold.decompose separates boundary surfaces, including negative cavity
 * surfaces. Recompose each cavity with the smallest enclosing positive surface.
 * Never reverse a cavity into a printable insert or union away the void.
 * Caller owns each returned Manifold and must delete it.
 */
export function decomposeVolumes(source: Manifold): Manifold[] {
  const shells = source.decompose(),
    composed: Manifold[] = [];
  try {
    if (shells.length > SEPARATION_LIMITS.surfaces)
      throw new Error(
        `This object has more than ${SEPARATION_LIMITS.surfaces} disconnected surfaces. Clean up small debris before separating it.`,
      );
    const positive = shells.filter((s) => s.volume() > 1e-7);
    const negative = shells.filter((s) => s.volume() < -1e-7);
    if (positive.length + negative.length !== shells.length)
      throw new Error(
        'A zero-volume surface cannot become a printable component. Repair the source first.',
      );
    if (positive.length > SEPARATION_LIMITS.components)
      throw new Error(
        `More than ${SEPARATION_LIMITS.components} components were found. Separate a smaller selection.`,
      );
    const groups = positive.map((outer) => ({
      outer,
      holes: [] as Manifold[],
      mesh: rawMesh(outer),
    }));
    for (const cavity of negative) {
      const cb = cavity.boundingBox(),
        cm = rawMesh(cavity);
      const possible = groups
        .filter(({ outer }) => {
          const bounds = outer.boundingBox();
          return (
            outer.volume() > -cavity.volume() &&
            axes.every(
              (_, i) => cb.min[i] >= bounds.min[i] - 1e-5 && cb.max[i] <= bounds.max[i] + 1e-5,
            )
          );
        })
        .sort((a, b) => a.outer.volume() - b.outer.volume());
      const count = cm.positions.length / 3;
      const samples = [0, Math.floor(count / 3), Math.floor((count * 2) / 3)].map(
        (i) => cm.positions.slice(i * 3, i * 3 + 3) as Vec3,
      );
      const owner = possible.find((group) =>
        samples.every((point) => containsPoint(group.mesh, point)),
      );
      if (!owner)
        throw new Error(
          'An internal surface is not enclosed by a valid outer shell. Repair its orientation or self-intersections before separation.',
        );
      owner.holes.push(cavity);
    }
    for (const group of groups) {
      // Rebuild one indexed mesh with the original signed shell windings.
      // Manifold.compose is currently a union alias and can fill a negative shell.
      const assembled: MeshData = { positions: [], indices: [] };
      for (const shell of [group.outer, ...group.holes]) {
        const mesh = rawMesh(shell),
          offset = assembled.positions.length / 3;
        // Avoid spreading potentially large imported vertex arrays onto the stack.
        for (const value of mesh.positions) assembled.positions.push(value);
        for (const index of mesh.indices) assembled.indices.push(index + offset);
      }
      const component = solidFromMesh(assembled);
      composed.push(component);
      if (component.status() !== 'NoError' || component.volume() <= 1e-7)
        throw new Error('A cavity could not be grouped into a valid positive-volume component.');
    }
    const total = composed.reduce((sum, s) => sum + s.volume(), 0);
    if (Math.abs(total - source.volume()) > volumeTolerance(source.volume()))
      throw new Error(
        'Component extraction changed the volume; the source has ambiguous nested surfaces.',
      );
    return composed;
  } catch (error) {
    composed.forEach((s) => s.delete());
    throw error;
  } finally {
    shells.forEach((s) => s.delete());
  }
}

async function validateSource(part: Part) {
  await initializeEngine();
  if (getMesh(part).indices.length / 3 > SEPARATION_LIMITS.triangles)
    throw new Error(
      `Intelligent separation supports up to ${SEPARATION_LIMITS.triangles.toLocaleString()} triangles. Simplify a copy before analysing this mesh.`,
    );
  const analysis = analyzePart(part);
  if (!analysis.watertight)
    throw new Error(
      `Separation requires a closed, consistently oriented solid. Source has ${analysis.boundaryEdges} open edges, ${analysis.nonManifoldEdges} invalid edges and ${analysis.degenerateTriangles} degenerate triangles. Repair the mesh first.`,
    );
  const solid = solidFromMesh(toWorldMesh(part));
  if (solid.volume() <= 0) {
    solid.delete();
    throw new Error('Source has no positive solid volume.');
  }
  return { analysis, solid };
}

function compareParts(a: Part, b: Part) {
  const ab = analyzePart(a).bounds,
    bb = analyzePart(b).bounds;
  for (const i of [2, 0, 1])
    if (Math.abs(ab.min[i] - bb.min[i]) > 1e-5) return ab.min[i] - bb.min[i];
  return a.name.localeCompare(b.name);
}

function assertNoOverlap(solids: Manifold[], sourceVolume: number) {
  const tolerance = Math.max(0.0001, sourceVolume * 0.000001);
  for (let i = 0; i < solids.length; i++)
    for (let j = i + 1; j < solids.length; j++) {
      const a = solids[i].boundingBox(),
        b = solids[j].boundingBox();
      if (axes.some((_, k) => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]) <= 1e-5))
        continue;
      const overlap = solids[i].intersect(solids[j]);
      try {
        if (overlap.status() !== 'NoError' || Math.abs(overlap.volume()) > tolerance)
          throw new Error(
            'Overlapping solid components were found. Resolve the source overlap before separating.',
          );
      } finally {
        overlap.delete();
      }
    }
}

/** Extract printable volumes while retaining all enclosed cavity surfaces. */
export function extractVolumetricParts(part: Part, solid: Manifold, name = part.name): Part[] {
  const components = decomposeVolumes(solid);
  try {
    const result = components.map((component) =>
      meshPart(part, meshFromSolid(component), name, false),
    );
    result.sort(compareParts);
    if (result.length > 1)
      result.forEach((component, i) => {
        component.name = `${name} · ${i + 1}`;
      });
    return result;
  } finally {
    components.forEach((s) => s.delete());
  }
}

function candidatesFromProfile(profile: SeparationProfile): SeparationCandidate[] {
  const { samples, axis } = profile,
    eligible: { index: number; ratio: number }[] = [];
  const totalArea = samples.reduce((sum, p) => sum + p.area, 0);
  if (!totalArea) return [];
  let before = 0;
  for (let i = 0; i < samples.length; i++) {
    before += samples[i].area;
    if (i < 5 || i > samples.length - 6 || before / totalArea < 0.035 || before / totalArea > 0.965)
      continue;
    const area = samples[i].area;
    if (area < 1e-5) continue; // a void is not a bridge to cut
    const left = Math.max(...samples.slice(Math.max(0, i - 22), i - 1).map((p) => p.area));
    const right = Math.max(
      ...samples.slice(i + 2, Math.min(samples.length, i + 23)).map((p) => p.area),
    );
    const shoulder = Math.min(left, right);
    if (shoulder <= 0 || area / shoulder > 0.67) continue;
    if (area > Math.min(samples[i - 2].area, samples[i + 2].area) * 1.08) continue;
    eligible.push({ index: i, ratio: area / shoulder });
  }
  const bands: (typeof eligible)[] = [];
  for (const entry of eligible) {
    const last = bands.at(-1);
    if (last && entry.index <= last.at(-1)!.index + 2) last.push(entry);
    else bands.push([entry]);
  }
  return bands.map((band) => {
    const bestRatio = Math.min(...band.map((b) => b.ratio));
    const low = band.filter((b) => b.ratio <= bestRatio + 0.08);
    const index = low[Math.floor(low.length / 2)].index;
    const offset = samples[index].offset;
    const reduction = Math.round((1 - band.find((b) => b.index === index)!.ratio) * 100);
    return {
      id: `neck-${axis}-${offset.toFixed(4)}`,
      axis,
      offset,
      score: Math.min(0.96, 0.45 + (1 - bestRatio) * 0.42 + Math.min(band.length, 5) * 0.015),
      reason: `${reduction}% smaller cross-section than the broader regions on both sides; ${band.length > 1 ? 'stable neck band' : 'local neck minimum'} along ${axis.toUpperCase()}.`,
    };
  });
}

export async function analyzeSeparation(part: Part): Promise<SeparationReport> {
  const { analysis, solid } = await validateSource(part);
  const components: Manifold[] = [];
  try {
    components.push(...decomposeVolumes(solid));
    assertNoOverlap(components, solid.volume());
    const profiles: SeparationProfile[] = [];
    for (let a = 0; a < axes.length; a++) {
      const axis = axes[a],
        rotation: Vec3 = axis === 'x' ? [0, -90, 0] : axis === 'y' ? [90, 0, 0] : [0, 0, 0];
      const rotated = solid.rotate(rotation);
      try {
        const samples: SeparationProfile['samples'] = [];
        const min = analysis.bounds.min[a],
          range = analysis.bounds.max[a] - min;
        for (let i = 0; i < 65; i++) {
          // Interior sampling avoids top/bottom cap ambiguity at exact vertices.
          const offset = min + range * (0.01 + (0.98 * i) / 64);
          const section = rotated.slice(offset);
          try {
            samples.push({ offset, area: Math.max(0, section.area()) });
          } finally {
            section.delete();
          }
        }
        profiles.push({ axis, samples });
      } finally {
        rotated.delete();
      }
    }
    const candidates =
      components.length === 1
        ? profiles
            .flatMap(candidatesFromProfile)
            .sort(
              (a, b) => b.score - a.score || a.axis.localeCompare(b.axis) || a.offset - b.offset,
            )
            .slice(0, 8)
        : [];
    const warnings = [
      'These are shape-based cut proposals, not semantic recognition of body parts. Inspect every plane before applying.',
    ];
    if (components.length > 1)
      warnings.push(
        `${components.length} separate solid components already exist. Preview with no cuts to extract them without changing their surfaces.`,
      );
    else if (!candidates.length)
      warnings.push(
        'No confident narrow necks were found. Add a manual cut or use local AI to propose logical boundaries for review.',
      );
    if (solid.decompose) {
      const shells = solid.decompose();
      try {
        if (shells.some((s) => s.volume() < 0))
          warnings.push(
            'Enclosed cavities were detected and will be preserved inside their enclosing components.',
          );
      } finally {
        shells.forEach((s) => s.delete());
      }
    }
    return {
      sourceId: part.id,
      triangleCount: analysis.triangles,
      componentCount: components.length,
      bounds: analysis.bounds,
      originalVolume: solid.volume(),
      candidates,
      profiles,
      warnings,
    };
  } finally {
    components.forEach((s) => s.delete());
    solid.delete();
  }
}

function validateCut(cut: SeparationCut) {
  if (!cut.id || cut.id.length > 100 || !axes.includes(cut.axis) || !Number.isFinite(cut.offset))
    throw new Error('Each cut must have an ID, a valid world axis and a finite position.');
  if (
    ![cut.negativeName, cut.positiveName].every(
      (name) => typeof name === 'string' && name.trim().length > 0 && name.length <= 100,
    )
  )
    throw new Error(`Cut ${cut.id}: both resulting parts need a name of 1–100 characters.`);
}

function checkOutput(part: Part, minVolume?: number) {
  const a = analyzePart(part);
  if (!a.watertight)
    throw new Error(
      `“${part.name}” did not produce a closed manifold surface. No change has been applied.`,
    );
  if (
    minVolume !== undefined &&
    (a.volume < minVolume || Math.min(...a.dimensions) < SEPARATION_LIMITS.minimumDimension)
  )
    throw new Error(
      `“${part.name}” would be a tiny sliver. Each new part needs at least ${SEPARATION_LIMITS.minimumDimension} mm in every dimension and ${minVolume.toFixed(2)} mm³ of volume.`,
    );
  return a;
}

/** All changes are made to a detached preview; the caller commits it transactionally. */
export async function applySeparation(
  part: Part,
  cuts: SeparationCut[],
): Promise<SeparationPreview> {
  const enabled = cuts.filter((c) => c.enabled);
  if (enabled.length > SEPARATION_LIMITS.cuts)
    throw new Error(`Use no more than ${SEPARATION_LIMITS.cuts} cuts in one preview.`);
  enabled.forEach(validateCut);
  if (new Set(enabled.map((c) => c.id)).size !== enabled.length)
    throw new Error('Each enabled cut must have a unique ID.');
  const { solid: source } = await validateSource(part);
  const originals: Manifold[] = [];
  try {
    const originalVolume = source.volume(),
      tolerance = volumeTolerance(originalVolume);
    const minVolume = Math.max(SEPARATION_LIMITS.minimumVolume, originalVolume * 0.0001);
    let parts = extractVolumetricParts(part, source);
    const warnings: string[] = [],
      appliedCuts: SeparationPreview['appliedCuts'] = [];
    for (const cut of enabled) {
      const a = axisIndex(cut.axis);
      const targets = parts
        .map((p, i) => ({ part: p, index: i, analysis: checkOutput(p) }))
        .filter(
          (p) =>
            cut.offset > p.analysis.bounds.min[a] + 1e-5 &&
            cut.offset < p.analysis.bounds.max[a] - 1e-5,
        )
        .sort((a, b) => b.analysis.volume - a.analysis.volume || a.index - b.index);
      if (!targets.length)
        throw new Error(
          `Cut ${cut.id}: ${cut.axis.toUpperCase()} = ${cut.offset.toFixed(3)} mm does not pass through any remaining component.`,
        );
      const target = targets[0];
      let pair: Part[];
      try {
        pair = await splitPart(target.part, cut.axis, cut.offset);
      } catch (error) {
        throw new Error(`Cut ${cut.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
      // splitPart returns the positive side first, negative side second.
      const sideSolids: Manifold[] = [];
      try {
        sideSolids.push(solidFromMesh(toWorldMesh(pair[0])), solidFromMesh(toWorldMesh(pair[1])));
        const positive = extractVolumetricParts(pair[0], sideSolids[0], cut.positiveName.trim());
        const negative = extractVolumetricParts(pair[1], sideSolids[1], cut.negativeName.trim());
        for (const p of [...positive, ...negative]) {
          try {
            checkOutput(p, minVolume);
          } catch (error) {
            throw new Error(
              `Cut ${cut.id}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        if (positive.length + negative.length > 2)
          warnings.push(
            `Cut ${cut.id} also released disconnected pieces; the supplied side names have numbered suffixes.`,
          );
        parts = [
          ...parts.slice(0, target.index),
          ...negative,
          ...positive,
          ...parts.slice(target.index + 1),
        ];
        appliedCuts.push({
          id: cut.id,
          negativePartId: negative[0].id,
          positivePartId: positive[0].id,
        });
      } finally {
        sideSolids.forEach((s) => s.delete());
      }
      if (parts.length > SEPARATION_LIMITS.components)
        throw new Error(
          `This preview would create more than ${SEPARATION_LIMITS.components} pieces. Use fewer cuts.`,
        );
    }
    parts.sort(compareParts);
    for (const p of parts) {
      checkOutput(p, enabled.length || parts.length > 1 ? minVolume : undefined);
      originals.push(solidFromMesh(toWorldMesh(p)));
    }
    const resultVolume = originals.reduce((sum, s) => sum + s.volume(), 0);
    if (Math.abs(resultVolume - originalVolume) > tolerance)
      throw new Error('Preview failed volume conservation. The source has not been changed.');
    assertNoOverlap(originals, originalVolume);
    if (!enabled.length && parts.length === 1)
      warnings.push('No separation was made: this is one connected solid and no cuts are enabled.');
    warnings.push(
      'Closed surfaces and conserved volume are verified. Wall thickness, supports, fit and orientation still need review before printing.',
    );
    return {
      parts,
      originalVolume,
      resultVolume,
      relativeVolumeError: Math.abs(resultVolume - originalVolume) / originalVolume,
      appliedCuts,
      warnings,
    };
  } finally {
    originals.forEach((s) => s.delete());
    source.delete();
  }
}
