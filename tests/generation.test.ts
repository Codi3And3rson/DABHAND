import { beforeAll, describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { compileGenerationPlan } from '../src/engine/generation';
import { analyzePart, initializeEngine, solidFromMesh, toWorldMesh } from '../src/engine';
import type { GenerationPlan } from '../src/generation-types';
import type { Part } from '../src/types';

const { parsePlan } = createRequire(import.meta.url)('../electron/contracts.cjs');
const bed: [number, number, number] = [220, 220, 250];
const rawPart = (extra = {}) => ({
  id: 'new',
  name: 'Body',
  kind: 'box',
  size: [40, 40, 10],
  basePosition: [0, 0, 0],
  ...extra,
});
const feature = (extra = {}) => ({
  operation: 'subtract',
  kind: 'cylinder',
  size: [8, 8, 12],
  basePosition: [0, 0, -1],
  rotation: [0, 0, 0],
  ...extra,
});
function plan(parts: object[]): GenerationPlan {
  return parsePlan(JSON.stringify({ name: 'Example', summary: 'Test geometry.', parts }));
}
function overlapVolume(a: Part, b: Part) {
  const left = solidFromMesh(toWorldMesh(a)),
    right = solidFromMesh(toWorldMesh(b));
  const overlap = left.intersect(right);
  try {
    return overlap.isEmpty() ? 0 : overlap.volume();
  } finally {
    overlap.delete();
    right.delete();
    left.delete();
  }
}
beforeAll(async () => {
  await initializeEngine(
    await readFile(new URL('../node_modules/manifold-3d/manifold.wasm', import.meta.url)),
  );
});

describe('bounded local generation geometry', () => {
  it('preserves primitive-only plans without changing ids or transforms', async () => {
    const input = plan([rawPart({ rotation: [0, 0, 35] })]);
    const output = await compileGenerationPlan(input, bed);
    expect(output.parts).toEqual(input.parts);
    expect(output).not.toHaveProperty('features');
    expect(output.diagnostics).toEqual([]);
  });

  it('builds a cup with an open cavity and a retained floor', async () => {
    const input = plan([
      rawPart({
        kind: 'cylinder',
        size: [40, 40, 40],
        features: [feature({ size: [34, 34, 40], basePosition: [0, 0, 3] })],
      }),
    ]);
    const output = await compileGenerationPlan(input, bed);
    const cup = output.parts[0],
      a = analyzePart(cup);
    const solidVolume = analyzePart(input.parts[0]).volume;
    expect(a.watertight).toBe(true);
    expect(a.volume).toBeCloseTo(solidVolume * (1 - (17 / 20) ** 2 * (37 / 40)), 1);
    expect(cup.mesh).toBeDefined();
    expect(cup.primitive).toBeUndefined();
    const emptyCavity = plan([rawPart({ size: [4, 4, 38], basePosition: [0, 0, 3] })]).parts[0];
    const floor = plan([rawPart({ size: [4, 4, 2], basePosition: [0, 0, 0] })]).parts[0];
    expect(overlapVolume(cup, emptyCavity)).toBeCloseTo(0, 5);
    expect(overlapVolume(cup, floor)).toBeCloseTo(32, 5);
    expect(input.parts[0].primitive).toBeDefined();
  });

  it('cuts a through hole with a rotated tool in world coordinates', async () => {
    const input = plan([
      rawPart({
        size: [40, 20, 20],
        features: [feature({ size: [8, 8, 42], rotation: [0, 90, 0], basePosition: [0, 0, 6] })],
      }),
    ]);
    const output = await compileGenerationPlan(input, bed);
    const analysis = analyzePart(output.parts[0]);
    expect(analysis.watertight).toBe(true);
    expect(analysis.volume).toBeLessThan(16000);
    const probe = plan([rawPart({ size: [42, 2, 2], basePosition: [0, 0, 9] })]).parts[0];
    expect(overlapVolume(output.parts[0], probe)).toBeCloseTo(0, 5);
  });

  it('unites overlapping detail into one closed component while preserving metadata', async () => {
    const input = plan([
      rawPart({
        group: 'Shell',
        color: '#123456',
        features: [
          feature({
            operation: 'union',
            kind: 'box',
            size: [10, 10, 10],
            basePosition: [20, 0, 0],
          }),
        ],
      }),
    ]);
    const output = await compileGenerationPlan(input, bed);
    expect(analyzePart(output.parts[0]).volume).toBeCloseTo(16500, 4);
    expect(output.parts[0]).toMatchObject({
      id: input.parts[0].id,
      name: 'Body',
      group: 'Shell',
      color: '#123456',
    });
    expect(output.diagnostics).toEqual([]);
  });

  it.each([
    ['a missed cut', feature({ basePosition: [100, 0, 0] }), /no measurable effect/],
    [
      'a repeated internal union',
      feature({ operation: 'union', kind: 'box', size: [2, 2, 2], basePosition: [0, 0, 2] }),
      /no measurable effect/,
    ],
    [
      'a detached union',
      feature({ operation: 'union', basePosition: [100, 0, 0] }),
      /disconnected/,
    ],
    [
      'an empty output',
      feature({ kind: 'box', size: [100, 100, 100], basePosition: [0, 0, -10] }),
      /entire component/,
    ],
    [
      'a cut splitting one component',
      feature({ kind: 'box', size: [2, 60, 20], basePosition: [0, 0, -1] }),
      /disconnected/,
    ],
  ])('rejects %s without mutating the source', async (_label, tool, error) => {
    const input = plan([rawPart({ features: [tool] })]);
    const before = structuredClone(input);
    await expect(compileGenerationPlan(input, bed)).rejects.toThrow(error as RegExp);
    expect(input).toEqual(before);
  });

  it('checks floating and build-volume problems while accepting stacked assemblies', async () => {
    const input = plan([
      rawPart({ name: 'Base', size: [40, 40, 8] }),
      rawPart({ name: 'Top', size: [20, 20, 20], basePosition: [0, 0, 8] }),
      rawPart({ name: 'Floating', basePosition: [80, 0, 30] }),
      rawPart({ name: 'Low', basePosition: [-80, 0, -5] }),
      rawPart({ name: 'Outside', basePosition: [140, 0, 0] }),
    ]);
    const result = await compileGenerationPlan(input, bed);
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'floating', partIds: [input.parts[2].id] }),
        expect.objectContaining({ code: 'below-bed', partIds: [input.parts[3].id] }),
        expect.objectContaining({ code: 'outside-bed', partIds: [input.parts[4].id] }),
      ]),
    );
    expect(result.diagnostics).toHaveLength(3);
  });

  it('rejects invalid features and geometry even if the compiler is called directly', async () => {
    const input = plan([rawPart()]);
    await expect(
      compileGenerationPlan(
        {
          ...input,
          features: [{ partId: 'unknown', operation: 'subtract', tool: input.parts[0] }],
        },
        bed,
      ),
    ).rejects.toThrow(/target/);
    const invalid = structuredClone(input);
    invalid.parts[0].primitive!.size[0] = Infinity;
    await expect(compileGenerationPlan(invalid, bed)).rejects.toThrow(/finite/);
    await expect(compileGenerationPlan(input, [0, 220, 250])).rejects.toThrow(/build volume/);
  });
});
