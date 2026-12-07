import { beforeAll, describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import type { Part, Vec3 } from '../src/types';
import {
  addPinSocket,
  analyzePart,
  booleanParts,
  exportStl,
  getMesh,
  hollowPart,
  importStl,
  initializeEngine,
  repairPart,
  separateShells,
  simplifyPart,
  splitPart,
  suggestOrientation,
  toWorldMesh,
  createThreadedPair,
  mirrorPart,
} from '../src/engine';

function box(position: Vec3 = [0, 0, 10], size: Vec3 = [20, 20, 20]): Part {
  return {
    id: crypto.randomUUID(),
    name: 'Test block',
    group: 'Tests',
    color: '#ffffff',
    visible: true,
    locked: false,
    position,
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    primitive: { kind: 'box', size },
  };
}

beforeAll(async () => {
  const binary = await readFile(
    new URL('../node_modules/manifold-3d/manifold.wasm', import.meta.url),
  );
  await initializeEngine(binary);
});

describe('component geometry and print checks', () => {
  it('measures a 20 mm cube with welded manifold topology', () => {
    const analysis = analyzePart(box());
    expect(analysis.volume).toBeCloseTo(8000, 5);
    expect(analysis.surfaceArea).toBeCloseTo(2400, 5);
    expect(analysis.dimensions).toEqual([20, 20, 20]);
    expect(analysis.watertight).toBe(true);
    expect(analysis.boundaryEdges).toBe(0);
    expect(analysis.warnings).toEqual([]);
  });

  it.each(['sphere', 'cylinder', 'cone', 'torus'] as const)(
    'builds closed %s primitives',
    (kind) => {
      const part = box();
      part.primitive!.kind = kind;
      const analysis = analyzePart(part);
      expect(analysis.watertight).toBe(true);
      expect(analysis.volume).toBeGreaterThan(0);
      expect(analysis.dimensions[0]).toBeCloseTo(20, 4);
      expect(analysis.dimensions[1]).toBeCloseTo(20, 4);
      expect(analysis.dimensions[2]).toBeCloseTo(20, 4);
    },
  );

  it('applies translation, rotation and reflected scaling without inverting faces', () => {
    const part = box([50, -30, 10], [10, 20, 30]);
    part.rotation = [0, 0, 90];
    part.scale = [-2, 1, 1];
    const analysis = analyzePart(part);
    expect(analysis.dimensions[0]).toBeCloseTo(20);
    expect(analysis.dimensions[1]).toBeCloseTo(20);
    expect(analysis.volume).toBeCloseTo(12000);
    expect(analysis.watertight).toBe(true);
    expect(analysis.bounds.min[0]).toBeCloseTo(40);
  });

  it('reports an open surface rather than declaring it printable', () => {
    const part = box();
    const mesh = getMesh(part);
    part.mesh = { positions: mesh.positions, indices: mesh.indices.slice(3) };
    const analysis = analyzePart(part);
    expect(analysis.watertight).toBe(false);
    expect(analysis.boundaryEdges).toBe(3);
  });

  it('rejects invalid indices and non-finite transforms', () => {
    const part = box();
    part.position[0] = Number.NaN;
    expect(() => toWorldMesh(part)).toThrow(/finite/);
    const invalid = box();
    invalid.mesh = { positions: [0, 0, 0], indices: [0, 1, 2] };
    expect(() => getMesh(invalid)).toThrow(/index/);
  });
});

describe('solid edits', () => {
  it('splits in world coordinates, caps both surfaces, and conserves volume', async () => {
    const part = box([12, 17, 30]);
    const snapshot = structuredClone(part);
    const halves = await splitPart(part, 'z', 30);
    expect(halves).toHaveLength(2);
    expect(halves[0].id).not.toBe(halves[1].id);
    const analyses = halves.map(analyzePart);
    expect(analyses.every((a) => a.watertight)).toBe(true);
    expect(analyses.reduce((sum, a) => sum + a.volume, 0)).toBeCloseTo(8000, 3);
    expect(analyses[0].bounds.min[2]).toBe(30);
    expect(analyses[1].bounds.max[2]).toBe(30);
    expect(part).toEqual(snapshot);
    await expect(splitPart(part, 'z', 400)).rejects.toThrow(/does not pass/);
  });

  it('performs distinct union, difference and intersection operations', async () => {
    const a = box(),
      b = box([10, 0, 10]);
    for (const [operation, volume] of [
      ['union', 12000],
      ['subtract', 4000],
      ['intersect', 4000],
    ] as const) {
      const result = await booleanParts([a, b], operation);
      expect(analyzePart(result).volume).toBeCloseTo(volume, 3);
      expect(analyzePart(result).watertight).toBe(true);
    }
  });

  it('creates a closed internal cavity and reduces material volume', async () => {
    const result = await hollowPart(box(), 2);
    const analysis = analyzePart(result);
    expect(analysis.watertight).toBe(true);
    expect(analysis.dimensions).toEqual([20, 20, 20]);
    expect(analysis.volume).toBeGreaterThan(3900);
    expect(analysis.volume).toBeLessThan(4400);
    await expect(hollowPart(box(), 15)).rejects.toThrow(/too thick/);
  });

  it('adds a real pin and clearanced socket to opposing parts', async () => {
    const a = box([0, 0, 10]),
      b = box([0, 0, 30]);
    const result = await addPinSocket(a, b, 'z', 2, 8, 0.2);
    expect(result.connector.clearance).toBe(0.2);
    expect(result.connector.fromPartId).toBe(a.id);
    expect(result.parts.map((p) => p.id)).toEqual([a.id, b.id]);
    expect(analyzePart(result.parts[0]).volume).toBeGreaterThan(8040);
    expect(analyzePart(result.parts[1]).volume).toBeLessThan(7950);
    expect(result.parts.every((p) => analyzePart(p).watertight)).toBe(true);
    // In assembly coordinates, the pin must fit into the hole without overlap.
    await expect(booleanParts(result.parts, 'intersect')).rejects.toThrow(/no solid/);
    await expect(addPinSocket(a, box([80, 0, 30]), 'z', 2, 8, 0.2)).rejects.toThrow(/narrow/);
  });

  it('separates disconnected shells without losing world placement', async () => {
    const combined = await booleanParts([box(), box([50, 0, 10])], 'union');
    const shells = separateShells(combined);
    expect(shells).toHaveLength(2);
    for (const shell of shells) expect(analyzePart(shell).volume).toBeCloseTo(8000, 4);
    expect(shells.every((p) => analyzePart(p).watertight)).toBe(true);
    expect(shells.map((p) => p.position[0]).sort((a, b) => a - b)).toEqual([0, 50]);
  });

  it('repairs duplicated triangles, rejects holes, and simplifies without opening a solid', async () => {
    const part = box();
    const mesh = getMesh(part);
    part.mesh = {
      positions: mesh.positions,
      indices: [...mesh.indices, ...mesh.indices.slice(0, 3)],
    };
    expect(analyzePart(await repairPart(part)).watertight).toBe(true);
    part.mesh.indices = mesh.indices.slice(3);
    await expect(repairPart(part)).rejects.toThrow(/closed|solid/);
    const sphere = box();
    sphere.primitive!.kind = 'sphere';
    const simple = await simplifyPart(sphere, 0.25);
    expect(analyzePart(simple).watertight).toBe(true);
    expect(analyzePart(simple).triangles).toBeLessThan(analyzePart(sphere).triangles);
  });

  it('mirrors asymmetrical geometry without changing volume or winding', async () => {
    const cone = box([24, 12, 10]);
    cone.primitive!.kind = 'cone';
    const mirrored = mirrorPart(cone, 'z');
    expect(analyzePart(mirrored).watertight).toBe(true);
    expect(analyzePart(mirrored).volume).toBeCloseTo(analyzePart(cone).volume, 3);
    expect(analyzePart(mirrored).bounds).toEqual(analyzePart(cone).bounds);
  });

  it('generates a real, watertight threaded screw and clearanced nut', async () => {
    const parts = await createThreadedPair({ diameter: 12, pitch: 2, length: 16, clearance: 0.2 });
    expect(parts).toHaveLength(2);
    expect(parts.every((p) => analyzePart(p).watertight)).toBe(true);
    expect(parts.every((p) => analyzePart(p).volume > 0)).toBe(true);
    expect(parts.every((p) => analyzePart(p).bounds.min[2] >= -1e-5)).toBe(true);
    const larger = await createThreadedPair({ diameter: 12, pitch: 2, length: 16, clearance: 0.4 });
    expect(analyzePart(larger[1]).volume).toBeLessThan(analyzePart(parts[1]).volume);
    const assembledNut = { ...parts[1], position: [...parts[1].position] as Vec3 };
    assembledNut.position[0] = parts[0].position[0];
    assembledNut.position[2] += 3; // Align the helices above the screw head.
    await expect(booleanParts([parts[0], assembledNut], 'intersect')).rejects.toThrow(/no solid/);
  });
});

describe('print file roundtrip', () => {
  it('roundtrips binary STL dimensions and volume with assembly placement', () => {
    const part = box([41, -28, 15], [20, 30, 10]);
    const stl = exportStl([part]);
    expect(new DataView(stl).getUint32(80, true)).toBe(12);
    expect(stl.byteLength).toBe(84 + 12 * 50);
    const restored = importStl(stl, 'Component.stl');
    expect(restored.name).toBe('Component');
    expect(analyzePart(restored).volume).toBeCloseTo(6000, 2);
    expect(analyzePart(restored).bounds).toEqual(analyzePart(part).bounds);
    expect(analyzePart(restored).watertight).toBe(true);
  });

  it('keeps all parts in a combined STL and rejects empty exports', () => {
    const imported = importStl(exportStl([box(), box([50, 0, 10])]), 'Assembly.stl');
    expect(separateShells(imported)).toHaveLength(2);
    expect(() => exportStl([])).toThrow(/at least/);
  });

  it('suggests a lower orthogonal orientation for a tall thin block', () => {
    const part = box([0, 0, 40], [8, 15, 80]);
    const suggestion = suggestOrientation(part);
    expect(analyzePart({ ...part, rotation: suggestion.rotation }).dimensions[2]).toBeCloseTo(8);
  });
});
