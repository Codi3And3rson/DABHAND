import { _electron as electron } from 'playwright';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = process.cwd();
const output = process.env.DABHAND_TEST_RESULTS || path.join(root, 'test-results');
const data = path.join(output, 'generation-ui-' + Date.now());
await mkdir(data, { recursive: true });
const env = { ...process.env, DABHAND_TEST_DATA: data, DABHAND_SMOKE: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ args: [root], env, timeout: 60000 });
const page = await app.firstWindow();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const part = (id, name, size, position) => ({
  id,
  name,
  group: 'Generated',
  color: '#a486dd',
  visible: true,
  locked: false,
  position,
  rotation: [0, 0, 0],
  scale: [1, 1, 1],
  primitive: { kind: 'cylinder', size },
});
const cup = {
  name: 'Hollow cup',
  summary: 'An open cup with a real 3 mm wall and floor.',
  parts: [part('generated-cup', 'Cup', [40, 40, 50], [0, 0, 25])],
  features: [
    {
      partId: 'generated-cup',
      operation: 'subtract',
      tool: part('cup-cavity', 'Cavity', [34, 34, 50], [0, 0, 28]),
    },
  ],
};

try {
  await page.waitForSelector('canvas', { timeout: 30000 });
  await app.evaluate(({ ipcMain }, fixture) => {
    globalThis.generationSmoke = { fixture, mode: 'cup', calls: [], cancelCount: 0 };
    ipcMain.removeHandler('dabhand:generate');
    ipcMain.handle('dabhand:generate', async (_event, input) => {
      const state = globalThis.generationSmoke;
      state.calls.push(input);
      if (state.mode === 'cancel') {
        return new Promise((_resolve, reject) => {
          state.reject = reject;
        });
      }
      if (state.mode === 'fail') throw Error('Test generation failed.');
      if (state.mode === 'edit') {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return {
          name: 'Edited torso',
          summary: 'A selected component edit.',
          parts: [{ ...input.parts[0], name: 'Proposed torso' }],
        };
      }
      return state.fixture;
    });
    ipcMain.removeHandler('dabhand:cancel-generation');
    ipcMain.handle('dabhand:cancel-generation', () => {
      const state = globalThis.generationSmoke;
      state.cancelCount++;
      state.reject?.(new Error('Local generation was cancelled.'));
    });
  }, cup);
  assert.equal(await page.getByLabel('Generation detail').isVisible(), false);
  await page.getByText('Advanced', { exact: true }).click();
  assert.equal(await page.getByLabel('Generation detail').inputValue(), 'detailed');
  await page.getByText('Advanced', { exact: true }).click();
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('dabhand:choose-image');
    globalThis.referencePick = {
      name: 'concept.png',
      dataUrl:
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==',
    };
    ipcMain.handle('dabhand:choose-image', () => globalThis.referencePick);
  });
  await page.getByRole('button', { name: 'Add reference image', exact: true }).click();
  await page.getByText('concept.png', { exact: true }).waitFor();
  await app.evaluate(() => {
    globalThis.referencePick = null;
  });
  await page.getByRole('button', { name: 'Replace reference', exact: true }).click();
  assert.equal(await page.getByText('concept.png', { exact: true }).isVisible(), true);
  await page.locator('.tree-part').filter({ hasText: 'Torso shell' }).click();
  const prompt = page.getByLabel('AI prompt', { exact: true });
  await prompt.fill('Create a hollow pen cup.');
  await prompt.press('End');
  await prompt.press('Enter');
  const panel = page.getByRole('region', { name: 'Create a model', exact: true });
  const movePanel = page.getByRole('button', { name: 'Move Create a model panel', exact: true });
  const original = await panel.boundingBox();
  const grip = await movePanel.boundingBox();
  await page.mouse.move(grip.x + 20, grip.y + 18);
  await page.mouse.down();
  await page.mouse.move(grip.x - 150, grip.y - 90, { steps: 12 });
  await page.mouse.up();
  const moved = await panel.boundingBox();
  assert(
    moved.x < original.x - 100 && moved.y < original.y - 60,
    'Title-bar drag must move the panel.',
  );
  assert.equal(await page.getByText('concept.png', { exact: true }).isVisible(), true);
  const reset = page.getByRole('button', { name: 'Reset panel position', exact: true });
  await reset.click();
  const restored = await panel.boundingBox();
  assert(Math.abs(restored.x - original.x) < 2 && Math.abs(restored.y - original.y) < 2);
  assert.equal(await prompt.inputValue(), 'Create a hollow pen cup.\n');
  await page.getByRole('button', { name: 'Turn image into mesh', exact: true }).click();
  assert.equal(await prompt.count(), 0);
  await page.getByRole('button', { name: 'Describe a model', exact: true }).click();
  assert.equal(await prompt.inputValue(), 'Create a hollow pen cup.\n');
  assert.equal(await page.getByText('concept.png', { exact: true }).isVisible(), true);
  await page
    .locator('.ai-composer')
    .screenshot({ path: path.join(output, 'composer-description.png') });
  await page.getByRole('button', { name: 'Generate preview', exact: true }).click();
  const review = page.getByRole('dialog', { name: 'Review AI proposal', exact: true });
  await review.waitFor({ timeout: 30000 });
  await review.locator('canvas').waitFor();
  assert.equal(await app.evaluate(() => globalThis.generationSmoke.calls[0].parts.length), 0);
  assert.equal(await app.evaluate(() => globalThis.generationSmoke.calls[0].quality), 'detailed');
  assert.match(await review.innerText(), /Detailed solid/);
  await page.getByLabel('Proposal view').selectOption('top');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(output, 'generation-preview.png') });
  await page.getByRole('button', { name: 'Use as new assembly', exact: true }).click();
  await review.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.tree-part').count(), 1);
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  assert.equal(
    await page.locator('.analysis-table').getByText('Closed', { exact: true }).count(),
    1,
  );
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Undo (Ctrl+Z)', exact: true }).click();
  assert.equal(await page.locator('.tree-part').count(), 28);

  await app.evaluate(() => {
    globalThis.generationSmoke.mode = 'cancel';
  });
  await page.getByRole('button', { name: 'Generate preview', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel generation', exact: true }).click();
  await page.getByRole('button', { name: 'Generate preview', exact: true }).waitFor();
  assert.equal(await app.evaluate(() => globalThis.generationSmoke.cancelCount), 1);
  assert.equal(await prompt.inputValue(), 'Create a hollow pen cup.\n');
  assert.equal(await page.getByText('concept.png', { exact: true }).isVisible(), true);
  assert.equal(await review.count(), 0);
  assert.equal(await page.locator('.tree-part').count(), 28);

  await app.evaluate(() => {
    globalThis.generationSmoke.mode = 'fail';
  });
  await page.getByRole('button', { name: 'Generate preview', exact: true }).click();
  await page
    .getByText(/Test generation failed/)
    .last()
    .waitFor();
  assert.equal(await prompt.inputValue(), 'Create a hollow pen cup.\n');
  assert.equal(await page.getByText('concept.png', { exact: true }).isVisible(), true);
  await page.getByRole('button', { name: 'Remove reference', exact: true }).click();
  assert.equal(await page.getByText('concept.png', { exact: true }).count(), 0);
  await app.evaluate(() => {
    globalThis.generationSmoke.mode = 'edit';
  });
  await page.locator('.tree-part').filter({ hasText: 'Torso shell' }).click();
  await page.getByLabel('Generation task').selectOption('edit');
  await page.getByRole('button', { name: 'Generate preview', exact: true }).click();
  await page.getByLabel('Width', { exact: true }).fill('47');
  await review.waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Apply to project', exact: true }).click();
  await page
    .getByRole('status')
    .filter({ hasText: 'A component in this proposal changed or was removed.' })
    .waitFor();
  assert.equal(await review.count(), 1);
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  assert.equal(await page.getByLabel('Width', { exact: true }).inputValue(), '47');
  assert.equal(await page.locator('.tree-part').count(), 28);
  assert.deepEqual(errors, []);
  console.log(
    'PASS: isolated generation UI, explicit context, detailed mode, real CSG worker, 3D preview, closed mesh inspection, apply/undo, cancellation, stale edit protection.',
  );
} catch (error) {
  await page.screenshot({ path: path.join(output, 'generation-ui-failure.png') }).catch(() => {});
  console.log(await page.locator('[role=dialog]').allTextContents());
  throw error;
} finally {
  await app.close().catch(() => {});
}
