import { beforeAll, describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';
import { initializeEngine, importStl, analyzePart } from '../src/engine';
import { createPart } from '../src/project';
import { export3MF, exportSTLBundle } from '../src/export';
beforeAll(async () =>
  initializeEngine(new Uint8Array(await readFile('node_modules/manifold-3d/manifold.wasm'))),
);
describe('print exports', () => {
  it('writes independent millimeter objects and world-space placement in a valid 3MF package', () => {
    const a = createPart('box', 'A & B <part>', [10, 20, 30], [40, 0, 15]);
    const b = createPart('cylinder', 'Pin', [4, 4, 8], [0, 0, 4]);
    const files = unzipSync(new Uint8Array(export3MF([a, b])));
    expect(Object.keys(files).sort()).toEqual(
      ['3D/3dmodel.model', '[Content_Types].xml', '_rels/.rels'].sort(),
    );
    const model = strFromU8(files['3D/3dmodel.model']);
    expect(model).toContain('unit="millimeter"');
    expect(model).toContain('name="A &amp; B &lt;part&gt;"');
    expect(model.match(/<object /g)).toHaveLength(2);
    expect(model.match(/<item /g)).toHaveLength(2);
    expect(model).toContain('x="45"');
    expect(strFromU8(files['_rels/.rels'])).toContain('Target="/3D/3dmodel.model"');
  });
  it('exports distinct safe filenames that round-trip as watertight meshes', () => {
    const parts = [
      createPart('box', 'Part/name', [10, 20, 30], [30, 0, 15]),
      createPart('box', 'Part/name', [5, 5, 5], [0, 0, 2.5]),
    ];
    const files = unzipSync(new Uint8Array(exportSTLBundle(parts)));
    expect(Object.keys(files)).toEqual(['01_Part_name.stl', '02_Part_name.stl']);
    const decoded = importStl(files['01_Part_name.stl'].slice().buffer, 'roundtrip');
    const a = analyzePart(decoded);
    expect(a.watertight).toBe(true);
    expect(a.volume).toBeCloseTo(6000, 1);
    expect(a.bounds.min[0]).toBeCloseTo(25);
  });
});
