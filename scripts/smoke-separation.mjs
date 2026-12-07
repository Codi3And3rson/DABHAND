import { _electron as electron } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { PNG } from 'pngjs';
const root = process.cwd();
const output = path.resolve(process.env.DABHAND_TEST_RESULTS || path.join(root, 'test-results'));
const profile = path.join(output, 'separation-profile-' + Date.now());
await mkdir(profile, { recursive: true });
const env = { ...process.env, DABHAND_TEST_DATA: profile, DABHAND_SMOKE: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ args: [root], env, timeout: 60000 });
const page = await app.firstWindow();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') console.log('RENDERER:', m.text());
});
try {
  await app.evaluate(
    ({ dialog }, inputs) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [inputs.fixture] });
      dialog.showSaveDialog = async (_window, options) => ({
        canceled: false,
        filePath: inputs.output + '/' + options.defaultPath,
      });
    },
    { fixture: path.join(root, 'tests', 'fixtures', 'necked-robot.stl'), output: profile },
  );
  await page.waitForSelector('canvas', { timeout: 30000 });
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'Import STL', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.tree-part').length === 1);
  await page.getByRole('button', { name: 'Separate', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Intelligent part separation', exact: true });
  await dialog
    .getByRole('button', { name: 'Use detected cuts', exact: true })
    .waitFor({ timeout: 90000 });
  assert(
    (await dialog.locator('.sep-candidate').count()) >= 3,
    'Fused robot should have measured neck and shoulder proposals.',
  );
  await page.screenshot({ path: path.join(output, 'separation-analysis.png') });
  await dialog.getByRole('button', { name: 'Use detected cuts', exact: true }).click();
  await dialog.getByRole('button', { name: 'Preview components', exact: true }).click();
  await dialog
    .getByRole('button', { name: 'Apply 4 components', exact: true })
    .waitFor({ timeout: 90000 });
  while (await dialog.locator('.sep-cut').count())
    await dialog.getByRole('button', { name: 'Remove cut 1', exact: true }).click();
  // A genuine local-vision proposal based on three rendered views of the imported mesh.
  await dialog
    .getByLabel('Separation instructions', { exact: true })
    .fill(
      'This is a robot. Separate only its head from its body. Propose exactly one Z-axis cut at the measured narrow neck near Z=64 mm. Name the lower part Body and the upper part Head. Do not cut the arms or legs.',
    );
  await dialog.getByRole('button', { name: 'Suggest logical parts', exact: true }).click();
  await dialog.locator('.sep-ai-summary,.sep-error').first().waitFor({ timeout: 240000 });
  if (await dialog.locator('.sep-error').count())
    throw Error(await dialog.locator('.sep-error').innerText());
  assert(
    (await dialog.locator('.sep-cut').count()) >= 1,
    'AI must propose at least one bounded cut for this known neck.',
  );
  const semantic = await dialog.locator('.sep-ai-summary').innerText();
  await dialog.getByRole('button', { name: 'Preview components', exact: true }).click();
  await dialog.getByLabel('Preview component 1 name', { exact: true }).waitFor({ timeout: 90000 });
  assert(
    (await dialog.locator('.sep-result').count()) >= 2,
    'AI proposal must actually separate closed components.',
  );
  await page.screenshot({ path: path.join(output, 'separation-ai-preview.png') });
  // Editing invalidates the computed preview. A deterministic three-plane plan proves the geometry transaction.
  while (await dialog.locator('.sep-cut').count())
    await dialog.getByRole('button', { name: 'Remove cut 1', exact: true }).click();
  const cuts = [
    ['z', 64, 'Body', 'Head'],
    ['x', -22, 'Left arm', 'Body'],
    ['x', 22, 'Body', 'Right arm'],
  ];
  for (let i = 0; i < cuts.length; i++) {
    const [axis, offset, negative, positive] = cuts[i];
    await dialog.getByLabel('Manual separation axis', { exact: true }).selectOption(axis);
    await dialog.getByLabel('Manual separation position', { exact: true }).fill(String(offset));
    await dialog.getByRole('button', { name: 'Add plane', exact: true }).click();
    await dialog.getByLabel(`Cut ${i + 1} negative part name`, { exact: true }).fill(negative);
    await dialog.getByLabel(`Cut ${i + 1} positive part name`, { exact: true }).fill(positive);
  }
  assert.equal(
    await dialog.getByRole('button', { name: 'Apply separation', exact: true }).isDisabled(),
    true,
  );
  await dialog.getByRole('button', { name: 'Preview components', exact: true }).click();
  await dialog
    .getByRole('button', { name: 'Apply 4 components', exact: true })
    .waitFor({ timeout: 90000 });
  await dialog.getByLabel('Preview component 1 name', { exact: true }).fill('Robot body');
  await page.waitForTimeout(500);
  const rendered = PNG.sync.read(await dialog.locator('.sep-viewport canvas').screenshot());
  let facePixels = 0;
  for (let i = 0; i < rendered.data.length; i += 4)
    if (rendered.data[i] + rendered.data[i + 1] + rendered.data[i + 2] > 350) facePixels++;
  assert(
    facePixels > 2500,
    `Separated parts must be visibly rendered; found only ${facePixels} bright mesh pixels.`,
  );
  await page.screenshot({ path: path.join(output, 'separation-preview.png') });
  await dialog.getByRole('button', { name: 'Apply 4 components', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.tree-part').count(), 4);
  await page.getByRole('button', { name: 'Undo (Ctrl+Z)', exact: true }).click();
  assert.equal(await page.locator('.tree-part').count(), 1);
  await page.getByRole('button', { name: 'Redo (Ctrl+Y)', exact: true }).click();
  assert.equal(await page.locator('.tree-part').count(), 4);
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  assert.equal(
    await page.locator('.analysis-table').getByText('Closed', { exact: true }).count(),
    4,
  );
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Project saved locally.' }).waitFor();
  const saved = JSON.parse(await readFile(path.join(profile, 'Untitled assembly.dabhand'), 'utf8'));
  assert.equal(saved.parts.length, 4);
  assert(saved.parts.every((p) => p.mesh));
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByLabel('File format', { exact: true }).selectOption('3mf');
  await page.getByRole('button', { name: 'Export geometry', exact: true }).click();
  await page.waitForSelector('[role="dialog"]', { state: 'hidden' });
  const archive = unzipSync(
    new Uint8Array(await readFile(path.join(profile, 'Untitled assembly.3mf'))),
  );
  assert.equal((strFromU8(archive['3D/3dmodel.model']).match(/<object /g) || []).length, 4);
  assert.deepEqual(errors, []);
  await writeFile(
    path.join(output, 'separation-verification.json'),
    JSON.stringify(
      {
        fixture: 'necked-robot.stl',
        aiSummary: semantic,
        components: 4,
        closedSurfaces: 4,
        exportObjects: 4,
        undoRestoredSource: true,
        rendererErrors: errors,
      },
      null,
      2,
    ),
  );
  console.log(
    'PASS: imported STL, worker neck detection, real local vision cut proposal, closed preview, named four-part separation, undo/redo, project save, individual 3MF objects.',
  );
} catch (error) {
  await page.screenshot({ path: path.join(output, 'separation-failure.png') }).catch(() => {});
  console.log(await page.locator('.sep-error').allTextContents());
  throw error;
} finally {
  const closed = app.waitForEvent('close');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await closed;
}
