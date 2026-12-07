import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
const require = createRequire(import.meta.url);
const { parsePlan, validateProject } = require('../electron/contracts.cjs');

const component = {
  id: 'head',
  name: 'Head',
  group: 'Body',
  color: '#ffffff',
  visible: true,
  locked: false,
  position: [0, 0, 50],
  rotation: [0, 0, 0],
  scale: [1, 1, 1],
  primitive: { kind: 'box', size: [20, 20, 20] },
};
const project = () => ({
  schemaVersion: 1,
  id: 'project',
  name: 'Test',
  parts: [structuredClone(component)],
  connectors: [],
  bed: [220, 220, 250],
  updatedAt: '2026-12-04T00:00:00Z',
});
const plan = (part = {}) =>
  JSON.stringify({
    name: 'Assembly',
    summary: 'Editable approximation.',
    parts: [
      { id: 'new', name: 'Torso', kind: 'box', size: [30, 20, 40], position: [0, 0, 20], ...part },
    ],
  });

describe('local AI assembly boundary', () => {
  it('converts explicit bottom placements into correctly stacked component centers', () => {
    const raw = JSON.stringify({
      name: 'Stack',
      summary: 'Two mating faces.',
      parts: [
        { id: 'new', name: 'Base', kind: 'cylinder', size: [40, 40, 8], basePosition: [0, 0, 0] },
        { id: 'new', name: 'Cube', kind: 'box', size: [20, 20, 20], basePosition: [0, 0, 8] },
      ],
    });
    const result = parsePlan(raw);
    expect(result.parts[0].position).toEqual([0, 0, 4]);
    expect(result.parts[1].position).toEqual([0, 0, 18]);
  });
  it('normalizes primitive plans and assigns unique ids without executing model text', () => {
    const result = parsePlan(plan(), []);
    expect(result.parts[0].primitive).toEqual({ kind: 'box', size: [30, 20, 40] });
    expect(result.parts[0].id).not.toBe('new');
    expect(result.parts[0].rotation).toEqual([0, 0, 0]);
    expect(result.parts[0].scale).toEqual([1, 1, 1]);
  });
  it('preserves only known component ids for deliberate edits', () => {
    expect(parsePlan(plan({ id: 'head' }), [component]).parts[0].id).toBe('head');
    expect(parsePlan(plan({ id: 'foreign-id' }), [component]).parts[0].id).not.toBe('foreign-id');
  });
  it('rejects invalid geometry, oversized arrays and non-JSON responses', () => {
    expect(() => parsePlan(plan({ size: [-1, 20, 30] }))).toThrow();
    expect(() => parsePlan(plan({ position: [0, null, 20] }))).toThrow();
    expect(() => parsePlan(plan({ kind: 'execute' }))).toThrow();
    expect(() => parsePlan('process.exit()')).toThrow();
    expect(() => parsePlan(JSON.stringify({ parts: Array(33).fill({}) }))).toThrow();
  });
  it('rejects duplicate replacements in one plan', () => {
    const value = JSON.parse(plan({ id: 'head' }));
    value.parts.push(value.parts[0]);
    expect(() => parsePlan(JSON.stringify(value), [component])).toThrow(/more than once/);
  });
  it('preserves hidden state, scale, color and group when editing an existing primitive', () => {
    const existing = {
      ...component,
      visible: false,
      scale: [2, 2, 2],
      group: 'Kept',
      color: '#abcdef',
    };
    const result = parsePlan(plan({ id: 'head', basePosition: [0, 0, 0] }), [existing]).parts[0];
    expect(result).toMatchObject({
      id: 'head',
      visible: false,
      scale: [2, 2, 2],
      group: 'Kept',
      color: '#abcdef',
    });
    expect(result.position[2]).toBe(40);
  });
  it('rejects locked or imported-mesh replacements at the parser boundary', () => {
    expect(() => parsePlan(plan({ id: 'head' }), [{ ...component, locked: true }])).toThrow(
      /locked/,
    );
    expect(() =>
      parsePlan(plan({ id: 'head' }), [{ ...component, mesh: { positions: [], indices: [] } }]),
    ).toThrow(/existing mesh/);
    expect(() => parsePlan(plan({ mesh: { positions: [], indices: [] } }))).toThrow(/mesh data/);
  });
  it('normalizes bounded CSG features against their actual generated component id', () => {
    const result = parsePlan(
      plan({
        features: [
          {
            operation: 'subtract',
            kind: 'cylinder',
            size: [10, 10, 30],
            basePosition: [0, 0, 4],
            rotation: [0, 0, 0],
          },
        ],
      }),
    );
    expect(result.features).toHaveLength(1);
    expect(result.features[0]).toMatchObject({
      partId: result.parts[0].id,
      operation: 'subtract',
      tool: { position: [0, 0, 19], primitive: { kind: 'cylinder', size: [10, 10, 30] } },
    });
  });
  it('rejects invalid, executable, referenced or oversized generated features', () => {
    const valid = { operation: 'subtract', kind: 'box', size: [1, 1, 1], basePosition: [0, 0, 0] };
    for (const invalid of [
      { ...valid, operation: 'execute' },
      { ...valid, size: [NaN, 1, 1] },
      { ...valid, id: 'head' },
      { ...valid, mesh: {} },
    ])
      expect(() => parsePlan(plan({ features: [invalid] }))).toThrow();
    expect(() => parsePlan(plan({ features: Array(9).fill(valid) }))).toThrow(/8 features/);
    const many = JSON.parse(plan({ features: Array(8).fill(valid) }));
    many.parts = Array(9).fill(many.parts[0]);
    expect(() => parsePlan(JSON.stringify(many))).toThrow(/64 total/);
  });
});

describe('project file validation', () => {
  it('round-trips primitive assemblies and strips unrecognized fields', () => {
    const value = { ...project(), executable: 'malicious.exe' };
    expect(validateProject(value)).toEqual(project());
    expect(validateProject(value).executable).toBeUndefined();
  });
  it('rejects duplicate ids and connector references to absent parts', () => {
    const duplicate = project();
    duplicate.parts.push(structuredClone(component));
    expect(() => validateProject(duplicate)).toThrow(/unique/);
    const missing: any = project();
    missing.connectors.push({
      id: 'pin',
      name: 'Pin',
      type: 'pin',
      axis: 'z',
      radius: 2,
      depth: 4,
      clearance: 0.2,
      fromPartId: 'head',
      toPartId: 'absent',
    });
    expect(() => validateProject(missing)).toThrow(/connector/);
  });
  it('rejects invalid mesh indices instead of loading corrupt geometry', () => {
    const value: any = project();
    delete value.parts[0].primitive;
    value.parts[0].mesh = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 9] };
    expect(() => validateProject(value)).toThrow(/indices/);
  });
  it('validates supported schema and finite build dimensions', () => {
    expect(() => validateProject({ ...project(), schemaVersion: 9 })).toThrow(/version/);
    expect(() => validateProject({ ...project(), bed: [220, Infinity, 250] })).toThrow();
  });
});
