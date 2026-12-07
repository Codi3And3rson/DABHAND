const path = require('node:path');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const { LocalRuntime } = require('../electron/runtime.cjs');
const root = path.resolve(__dirname, '..');
const output = process.env.DABHAND_TEST_RESULTS
  ? path.resolve(process.env.DABHAND_TEST_RESULTS)
  : path.join(root, 'test-results');
const runtime = new LocalRuntime({
  runtimeDir: path.join(root, 'runtime'),
  settingsFile: path.join(output, 'ai-smoke-settings.json'),
  logFile: path.join(output, 'ai-smoke.log'),
});
(async () => {
  await fs.mkdir(output, { recursive: true });
  const started = Date.now();
  try {
    console.log(await runtime.start());
    const plan = await runtime.generate({
      prompt:
        'Create exactly two separate components: a 40 mm diameter 8 mm tall cylinder base resting at z=0, and a centered 20 mm cube resting on the base. Name them Base and Cube. Keep the summary one sentence.',
      parts: [],
    });
    assert.equal(plan.parts.length, 2);
    const base = plan.parts.find((p) => p.primitive.kind === 'cylinder');
    const cube = plan.parts.find((p) => p.primitive.kind === 'box');
    assert.deepEqual(base.primitive.size, [40, 40, 8]);
    assert.deepEqual(cube.primitive.size, [20, 20, 20]);
    assert.deepEqual(base.position, [0, 0, 4]);
    assert.deepEqual(cube.position, [0, 0, 18]);
    const result = { text: plan, vision: null, elapsedSeconds: 0 };
    if (process.argv[2]) {
      const filename = path.resolve(process.argv[2]);
      const ext = path.extname(filename).toLowerCase();
      const mime = ext === '.jpg' || ext === '.jpeg' ? 'jpeg' : ext === '.webp' ? 'webp' : 'png';
      const image = `data:image/${mime};base64,` + (await fs.readFile(filename)).toString('base64');
      result.vision = await runtime.generate({
        prompt:
          'Using the robot in this reference, create exactly two separate simplified primitive parts: its torso and head only, with one box torso and one sphere head sitting on top. Keep the summary one sentence and say this is an approximation.',
        parts: [],
        image,
      });
      assert.equal(result.vision.parts.length, 2);
      assert(result.vision.parts.some((p) => p.primitive.kind === 'box'));
      assert(result.vision.parts.some((p) => p.primitive.kind === 'sphere'));
    }
    result.elapsedSeconds = Math.round((Date.now() - started) / 1000);
    await fs.writeFile(path.join(output, 'local-ai.json'), JSON.stringify(result, null, 2));
    console.log(
      `PASS: real local inference, validated geometry and exact stacked text placements${result.vision ? ', image reference plan' : ''} (${result.elapsedSeconds}s).`,
    );
  } finally {
    await runtime.stop();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
