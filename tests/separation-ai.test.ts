import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';
const require = createRequire(import.meta.url);
const {
  validateSeparationInput,
  parseSeparationPlan,
} = require('../electron/separation-contracts.cjs');
const source = {
  sourceId: 'source',
  name: 'Robot',
  bounds: { min: [-40, -20, 0], max: [40, 20, 100] },
  triangleCount: 500,
  componentCount: 1,
  candidates: [{ id: 'neck', axis: 'z', offset: 75, score: 0.8, reason: 'Narrow neck' }],
};
const input = () => ({
  prompt: 'Separate head and body',
  image: 'data:image/png;base64,AAAA',
  source: structuredClone(source),
});
const proposal = (cut = {}) =>
  JSON.stringify({
    summary: 'Proposed neck plane; inspect fit.',
    cuts: [
      {
        axis: 'z',
        fraction: 0.75,
        negativeName: 'Body',
        positiveName: 'Head',
        reason: 'At the visible neck',
        ...cut,
      },
    ],
  });
describe('local semantic separation boundary', () => {
  it('passes only bounded measured metadata to local vision inference', () => {
    const normalized = validateSeparationInput(input());
    expect(normalized.source.candidates[0].fraction).toBe(0.75);
    expect(normalized.source.candidates[0].id).toBeUndefined();
  });
  it('converts semantic plans into world millimeter cut planes without changing source', () => {
    const before = structuredClone(source);
    const result = parseSeparationPlan(proposal(), source);
    expect(result.cuts[0]).toMatchObject({
      axis: 'z',
      offset: 75,
      negativeName: 'Body',
      positiveName: 'Head',
      enabled: true,
    });
    expect(result.cuts[0].id).toBeTruthy();
    expect(source).toEqual(before);
    expect(
      parseSeparationPlan(proposal({ axis: 'x', fraction: 0.25 }), source).cuts[0].offset,
    ).toBe(-20);
  });
  it('rejects invented axes, out-of-bounds planes, duplicate planes, and code', () => {
    expect(() => parseSeparationPlan(proposal({ axis: 'diagonal' }), source)).toThrow();
    expect(() => parseSeparationPlan(proposal({ fraction: 1.01 }), source)).toThrow();
    expect(() => parseSeparationPlan('process.exit()', source)).toThrow();
    const repeated = JSON.parse(proposal());
    repeated.cuts.push({ ...repeated.cuts[0] });
    expect(() => parseSeparationPlan(JSON.stringify(repeated), source)).toThrow(/duplicate/);
  });
  it('allows honest no-cut suggestions and rejects invalid source metadata', () => {
    expect(
      parseSeparationPlan(JSON.stringify({ summary: 'Already separated.', cuts: [] }), source).cuts,
    ).toEqual([]);
    const invalid = input();
    invalid.source.bounds.max[2] = 0;
    expect(() => validateSeparationInput(invalid)).toThrow(/bounds/);
    expect(() =>
      validateSeparationInput({ ...input(), image: 'https://example.com/remote.png' }),
    ).toThrow();
  });
});
