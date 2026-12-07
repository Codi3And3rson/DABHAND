import { beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { Part, Vec3 } from '../src/types';
import type { SeparationCut } from '../src/separation-types';
import {
  analyzePart,
  booleanParts,
  exportStl,
  getMesh,
  importStl,
  initializeEngine,
  toWorldMesh,
  separateShells,
} from '../src/engine';
import { analyzeSeparation, applySeparation } from '../src/engine/separation';
import { analyzeSeparationInWorker } from '../src/engine/separation-client';

function box(position: Vec3, size: Vec3, name = 'Test block'): Part {
  return {
    id: crypto.randomUUID(),
    name,
    group: 'Separation tests',
    color: '#a4b4ce',
    visible: true,
    locked: false,
    position,
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    primitive: { kind: 'box', size },
  };
}
function cut(axis: 'x' | 'y' | 'z', offset: number, id = 'test-cut'): SeparationCut {
  return { id, axis, offset, negativeName: 'Lower', positiveName: 'Upper', enabled: true };
}
let necked: Part;
let robot: Part;

beforeAll(async () => {
  await initializeEngine(
    await readFile(new URL('../node_modules/manifold-3d/manifold.wasm', import.meta.url)),
  );
  necked = await booleanParts(
    [box([0, 0, 10], [24, 20, 20]), box([0, 0, 30], [8, 8, 24]), box([0, 0, 50], [24, 20, 20])],
    'union',
  );
  necked.name = 'Necked assembly';
  const neck = box([0, 0, 64], [8, 8, 10], 'Neck');
  neck.primitive!.kind = 'cylinder';
  robot = await booleanParts(
    [
      box([0, 0, 77], [20, 18, 18], 'Head'),
      neck,
      box([0, 0, 44], [32, 20, 32], 'Torso'),
      box([-22, 0, 50], [16, 8, 8], 'Left shoulder'),
      box([22, 0, 50], [16, 8, 8], 'Right shoulder'),
      box([-36, 0, 50], [16, 14, 24], 'Left arm'),
      box([36, 0, 50], [16, 14, 24], 'Right arm'),
      box([0, 0, 24], [24, 16, 12], 'Hips'),
      box([-8, 0, 10], [10, 12, 20], 'Left leg'),
      box([8, 0, 10], [10, 12, 20], 'Right leg'),
      box([-8, -3, 3], [14, 22, 6], 'Left foot'),
      box([8, -3, 3], [14, 22, 6], 'Right foot'),
    ],
    'union',
  );
  robot.name = 'Necked robot';
  // Explicit fixture regeneration only; ordinary unit tests do not mutate files.
  if (process.env.DABHAND_WRITE_FIXTURE === '1') {
    const folder = new URL('./fixtures/', import.meta.url);
    await mkdir(folder, { recursive: true });
    await writeFile(new URL('necked-robot.stl', folder), new Uint8Array(exportStl([robot])));
  }
});

describe('cross-section based proposals', () => {
  it('finds a true narrow neck using actual slice areas', async () => {
    const report = await analyzeSeparation(necked);
    expect(report.componentCount).toBe(1);
    expect(report.profiles).toHaveLength(3);
    const candidate = report.candidates.find((c) => c.axis === 'z');
    expect(candidate).toBeDefined();
    expect(candidate!.offset).toBeGreaterThan(22);
    expect(candidate!.offset).toBeLessThan(38);
    const profile = report.profiles.find((p) => p.axis === 'z')!;
    expect(Math.min(...profile.samples.map((s) => s.area))).toBeCloseTo(64, 4);
    expect(Math.max(...profile.samples.map((s) => s.area))).toBeCloseTo(480, 4);
    expect(candidate!.score).toBeGreaterThan(0.7);
  });

  it('finds shoulder and neck bands on a fused imported robot', async () => {
    const imported = importStl(exportStl([robot]), 'Necked robot.stl');
    const report = await analyzeSeparation(imported);
    expect(report.candidates.some((c) => c.axis === 'z' && c.offset > 60 && c.offset < 68)).toBe(
      true,
    );
    expect(report.candidates.some((c) => c.axis === 'x' && c.offset < -16 && c.offset > -28)).toBe(
      true,
    );
    expect(report.candidates.some((c) => c.axis === 'x' && c.offset > 16 && c.offset < 28)).toBe(
      true,
    );
    expect(report.componentCount).toBe(1);
  });

  it('does not invent confident seams on a uniform cube', async () => {
    const report = await analyzeSeparation(box([0, 0, 10], [20, 20, 20]));
    expect(report.candidates).toEqual([]);
    expect(report.warnings.some((w) => /No confident/.test(w))).toBe(true);
  });

  it('reports disconnected volumes and extracts them without adding cuts', async () => {
    const combined = await booleanParts(
      [box([0, 0, 10], [20, 20, 20]), box([40, 0, 10], [20, 20, 20])],
      'union',
    );
    const report = await analyzeSeparation(combined);
    const preview = await applySeparation(combined, []);
    expect(report.componentCount).toBe(2);
    expect(report.candidates).toEqual([]);
    expect(preview.parts).toHaveLength(2);
    expect(preview.parts.every((p) => analyzePart(p).watertight)).toBe(true);
    expect(preview.resultVolume).toBeCloseTo(16000, 3);
  });
});

describe('transactional capped cuts', () => {
  it('cuts closed parts with exact names and conserved volume, without mutating source', async () => {
    const original = structuredClone(necked);
    const preview = await applySeparation(necked, [cut('z', 30)]);
    expect(preview.parts).toHaveLength(2);
    expect(preview.parts.map((p) => p.name)).toEqual(['Lower', 'Upper']);
    expect(preview.parts.every((p) => analyzePart(p).watertight)).toBe(true);
    expect(preview.relativeVolumeError).toBeLessThan(1e-6);
    expect(preview.appliedCuts).toHaveLength(1);
    expect(necked).toEqual(original);
    expect(analyzePart(preview.parts[0]).bounds.max[2]).toBe(30);
    expect(analyzePart(preview.parts[1]).bounds.min[2]).toBe(30);
  });

  it('applies later cuts to the largest crossing remainder and preserves earlier pieces', async () => {
    const preview = await applySeparation(robot, [
      { ...cut('z', 64, 'neck'), negativeName: 'Body', positiveName: 'Head' },
      { ...cut('x', -22, 'left'), negativeName: 'Left arm', positiveName: 'Body' },
      { ...cut('x', 22, 'right'), negativeName: 'Body', positiveName: 'Right arm' },
    ]);
    expect(preview.parts.map((p) => p.name).sort()).toEqual([
      'Body',
      'Head',
      'Left arm',
      'Right arm',
    ]);
    expect(preview.parts.every((p) => analyzePart(p).watertight)).toBe(true);
    expect(preview.relativeVolumeError).toBeLessThan(1e-5);
  });

  it('releases multiple closed components when one side contains separate legs', async () => {
    const preview = await applySeparation(robot, [cut('z', 15)]);
    expect(preview.parts).toHaveLength(3);
    expect(preview.parts.filter((p) => p.name.startsWith('Lower'))).toHaveLength(2);
    expect(preview.parts.every((p) => analyzePart(p).watertight)).toBe(true);
    expect(preview.relativeVolumeError).toBeLessThan(1e-5);
  });

  it('honours world-space planes for translated, rotated and scaled imports', async () => {
    const transformed: Part = {
      ...necked,
      position: [100, 20, 40],
      rotation: [0, 90, 0],
      scale: [1.5, 1, 1],
    };
    const report = await analyzeSeparation(transformed);
    expect(report.candidates.some((c) => c.axis === 'x' && Math.abs(c.offset - 100) < 4)).toBe(
      true,
    );
    const preview = await applySeparation(transformed, [cut('x', 100)]);
    expect(preview.parts).toHaveLength(2);
    expect(preview.relativeVolumeError).toBeLessThan(1e-5);
    expect(preview.parts.every((p) => analyzePart(p).watertight)).toBe(true);
  });

  it('rejects failed, repeated and minuscule cuts without changing the source', async () => {
    const source = box([0, 0, 10], [20, 20, 20]),
      original = structuredClone(source);
    await expect(applySeparation(source, [cut('z', 200)])).rejects.toThrow(/does not pass/);
    await expect(applySeparation(source, [cut('z', 0.01)])).rejects.toThrow(/sliver/);
    await expect(
      applySeparation(source, [cut('z', 10, 'one'), cut('z', 10, 'two')]),
    ).rejects.toThrow(/Cut two/);
    await expect(
      applySeparation(source, [cut('z', 10, 'one'), cut('z', 200, 'two')]),
    ).rejects.toThrow(/Cut two/);
    expect(source).toEqual(original);
    const noop = await applySeparation(source, [{ ...cut('z', 200), enabled: false }]);
    expect(noop.parts).toHaveLength(1);
    expect(noop.warnings.some((w) => /No separation/.test(w))).toBe(true);
  });
});

describe('cavity and invalid-source protection', () => {
  it('keeps an enclosed cavity with its outer shell instead of making an insert', async () => {
    const hollow = await booleanParts(
      [box([0, 0, 10], [20, 20, 20]), box([0, 0, 10], [16, 16, 16])],
      'subtract',
    );
    const report = await analyzeSeparation(hollow);
    const uncut = await applySeparation(hollow, []);
    expect(report.componentCount).toBe(1);
    expect(uncut.parts).toHaveLength(1);
    expect(uncut.resultVolume).toBeCloseTo(3904, 3);
    expect(() => separateShells(hollow)).toThrow(/cavity/);
    const preview = await applySeparation(hollow, [cut('z', 10)]);
    expect(preview.parts).toHaveLength(2);
    expect(preview.parts.every((p) => analyzePart(p).watertight)).toBe(true);
    expect(preview.resultVolume).toBeCloseTo(3904, 3);
  });

  it('preserves a separate island inside a cavity and an unrelated external component', async () => {
    const hollow = await booleanParts(
      [box([0, 0, 10], [20, 20, 20]), box([0, 0, 10], [16, 16, 16])],
      'subtract',
    );
    const compound = await booleanParts(
      [hollow, box([0, 0, 10], [4, 4, 4]), box([40, 0, 10], [20, 20, 20])],
      'union',
    );
    const preview = await applySeparation(compound, []);
    expect(preview.parts).toHaveLength(3);
    expect(
      preview.parts.map((p) => Math.round(analyzePart(p).volume)).sort((a, b) => a - b),
    ).toEqual([64, 3904, 8000]);
    expect(preview.resultVolume).toBeCloseTo(11968, 3);
  });

  it('rejects open meshes for both analysis and preview', async () => {
    const source = box([0, 0, 10], [20, 20, 20]),
      mesh = getMesh(source);
    source.mesh = { positions: [...mesh.positions], indices: mesh.indices.slice(3) };
    await expect(analyzeSeparation(source)).rejects.toThrow(/closed/);
    await expect(applySeparation(source, [cut('z', 10)])).rejects.toThrow(/closed/);
  });

  it('rejects overlapping disconnected shells instead of silently filling or losing material', async () => {
    const a = box([0, 0, 10], [20, 20, 20]),
      b = box([10, 0, 10], [20, 20, 20]);
    const am = toWorldMesh(a),
      bm = toWorldMesh(b);
    const source: Part = {
      ...a,
      primitive: undefined,
      position: [0, 0, 0],
      mesh: {
        positions: [...am.positions, ...bm.positions],
        indices: [...am.indices, ...bm.indices.map((i) => i + am.positions.length / 3)],
      },
    };
    await expect(analyzeSeparation(source)).rejects.toThrow(/Overlapping/);
    await expect(applySeparation(source, [])).rejects.toThrow(/Overlapping/);
  });
});

describe('worker lifetime and cancellation', () => {
  it('terminates cancelled work and removes its AbortSignal listener immediately', async () => {
    const workers: {
      terminate: ReturnType<typeof vi.fn>;
      postMessage: ReturnType<typeof vi.fn>;
    }[] = [];
    vi.stubGlobal(
      'Worker',
      class {
        terminate = vi.fn();
        postMessage = vi.fn();
        constructor() {
          workers.push(this);
        }
      },
    );
    try {
      const controller = new AbortController();
      const add = vi.spyOn(controller.signal, 'addEventListener');
      const remove = vi.spyOn(controller.signal, 'removeEventListener');
      const pending = analyzeSeparationInWorker(necked, controller.signal);
      expect(workers).toHaveLength(1);
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(workers[0].terminate).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0][1]);
      await expect(analyzeSeparationInWorker(necked, controller.signal)).rejects.toMatchObject({
        name: 'AbortError',
      });
      expect(workers).toHaveLength(1); // Already-cancelled jobs never allocate a worker.
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it.each(['success', 'error', 'messageerror'] as const)(
    'releases worker and listener after %s',
    async (outcome) => {
      const workers: {
        terminate: ReturnType<typeof vi.fn>;
        postMessage: ReturnType<typeof vi.fn>;
        onmessage?: (event: unknown) => void;
        onerror?: (event: unknown) => void;
        onmessageerror?: () => void;
      }[] = [];
      vi.stubGlobal(
        'Worker',
        class {
          terminate = vi.fn();
          postMessage = vi.fn();
          constructor() {
            workers.push(this);
          }
        },
      );
      try {
        const controller = new AbortController();
        const remove = vi.spyOn(controller.signal, 'removeEventListener');
        const pending = analyzeSeparationInWorker(necked, controller.signal);
        if (outcome === 'success') {
          workers[0].onmessage!({ data: { ok: true, result: { sourceId: necked.id } } });
          await expect(pending).resolves.toMatchObject({ sourceId: necked.id });
        } else {
          if (outcome === 'error') workers[0].onerror!({ message: 'WASM unavailable' });
          else workers[0].onmessageerror!();
          await expect(pending).rejects.toThrow(outcome === 'error' ? /WASM/ : /unreadable/);
        }
        expect(workers[0].terminate).toHaveBeenCalledTimes(1);
        expect(remove).toHaveBeenCalledTimes(1);
        controller.abort();
        expect(workers[0].terminate).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
      }
    },
  );
});
