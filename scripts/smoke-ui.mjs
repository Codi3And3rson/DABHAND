import { _electron as electron } from 'playwright';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';
import path from 'node:path';
import assert from 'node:assert/strict';
const root = process.cwd();
const output = process.env.DABHAND_TEST_RESULTS || path.join(root, 'test-results');
const data = path.join(output, 'ui-' + Date.now());
await mkdir(data, { recursive: true });
const env = { ...process.env, DABHAND_TEST_DATA: data, DABHAND_SMOKE: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ args: [root], env, timeout: 60000 });
const page = await app.firstWindow();
await app.evaluate(({ dialog }, destination) => {
  dialog.showSaveDialog = async (_window, options) => ({
    canceled: false,
    filePath: destination + '/' + options.defaultPath,
  });
  dialog.showOpenDialog = async () => ({
    canceled: false,
    filePaths: [destination + '/CyberGuardian.dabhand'],
  });
}, data);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') console.log('RENDERER', m.text());
});
try {
  await page.waitForSelector('canvas', { timeout: 30000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(output, 'studio.png') });
  assert.equal(await page.locator('.tree-part').count(), 28);
  await page.locator('.tree-part').filter({ hasText: 'Torso shell' }).click();
  await page.getByRole('button', { name: 'Cut', exact: true }).click();
  await page.getByRole('button', { name: 'Split component', exact: true }).click();
  await page.waitForSelector('[role="dialog"]', { state: 'hidden' });
  assert.equal(await page.locator('.tree-part').count(), 29);
  await page.getByRole('button', { name: 'Undo (Ctrl+Z)', exact: true }).click();
  assert.equal(await page.locator('.tree-part').count(), 28);
  await page.getByRole('button', { name: 'Redo (Ctrl+Y)', exact: true }).click();
  assert.equal(await page.locator('.tree-part').count(), 29);
  await page.getByRole('button', { name: 'Connector', exact: true }).click();
  await page.getByRole('button', { name: 'Create connection', exact: true }).click();
  await page.waitForSelector('[role="dialog"]', { state: 'hidden' });
  assert.match(await page.locator('.connector-tree').innerText(), /Connections/);
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  assert.equal(await page.locator('.analysis-table tbody tr').count(), 29);
  assert.equal(
    await page.locator('.analysis-table').getByText('Closed', { exact: true }).count(),
    29,
  );
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Toggle exploded view', exact: true }).click();
  await page.screenshot({ path: path.join(output, 'assembly.png') });
  await page.getByRole('button', { name: 'Add part', exact: true }).click();
  await page.getByRole('button', { name: 'Create a threaded screw & nut', exact: true }).click();
  await page.getByRole('button', { name: 'Create threaded pair', exact: true }).click();
  await page.waitForSelector('[role="dialog"]', { state: 'hidden' });
  assert.equal(await page.locator('.tree-part').count(), 31);
  await page.getByRole('button', { name: 'Undo (Ctrl+Z)', exact: true }).click();
  assert.equal(await page.locator('.tree-part').count(), 29);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Project saved locally.' }).waitFor();
  const saved = JSON.parse(await readFile(path.join(data, 'CyberGuardian.dabhand'), 'utf8'));
  assert.equal(saved.parts.length, 29);
  assert.equal(saved.connectors.length, 1);
  for (const format of ['3mf', 'stl', 'zip']) {
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await page.getByLabel('File format', { exact: true }).selectOption(format);
    await page.getByRole('button', { name: 'Export geometry', exact: true }).click();
    await page.waitForSelector('[role="dialog"]', { state: 'hidden' });
    const filename = path.join(data, 'CyberGuardian.' + format);
    assert((await stat(filename)).size > 500);
    if (format === '3mf') {
      const xml = strFromU8(
        unzipSync(new Uint8Array(await readFile(filename)))['3D/3dmodel.model'],
      );
      assert.equal((xml.match(/<object /g) || []).length, 29);
    }
  }
  await page.locator('.tree-part').filter({ hasText: 'Chest armor' }).click();
  await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  assert.equal(await page.locator('.tree-part').count(), 30);
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.tree-part').length === 29);
  await page.getByRole('button', { name: 'Undo (Ctrl+Z)', exact: true }).click();
  assert.equal(await page.locator('.tree-part').count(), 30);
  await page.getByRole('button', { name: 'Redo (Ctrl+Y)', exact: true }).click();
  assert.equal(await page.locator('.tree-part').count(), 29);
  await page.getByLabel('Project name', { exact: true }).fill('Close recovery smoke');
  const exited = app.waitForEvent('close');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await exited;
  const recovered = JSON.parse(await readFile(path.join(data, 'recovery.dabhand'), 'utf8'));
  assert.equal(recovered.name, 'Close recovery smoke');
  assert.equal(recovered.parts.length, 29);
  assert.equal(recovered.connectors.length, 1);
  assert.deepEqual(errors, []);
  console.log(
    'PASS: desktop launch, live geometry viewport, split, undo/redo, connector, per-part inspection, explode, threads, native save/open, 3MF/STL/ZIP exports, immediate-close recovery.',
  );
} catch (error) {
  await page.screenshot({ path: path.join(output, 'ui-failure.png') }).catch(() => {});
  console.log(await page.locator('[role=dialog]').allTextContents());
  throw error;
} finally {
  await app.close().catch(() => {});
}
