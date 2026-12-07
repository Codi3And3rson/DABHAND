import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'pngjs';
import { _electron as electron } from 'playwright';

const root = process.cwd();
const output = path.resolve(process.env.DABHAND_TEST_RESULTS || 'test-results');
const profile = path.join(output, 'image-mesh-profile-' + Date.now());
const executablePath = path.resolve(process.argv[2]);
const env = { ...process.env, DABHAND_SMOKE: '1' };
delete env.ELECTRON_RUN_AS_NODE;
await mkdir(profile, { recursive: true });
const png = new PNG({ width: 128, height: 128 });
for (let y = 24; y < 104; y++) {
  for (let x = 24; x < 104; x++) {
    const pixel = (y * png.width + x) * 4;
    png.data[pixel] = 150;
    png.data[pixel + 1] = 180;
    png.data[pixel + 2] = 225;
    png.data[pixel + 3] = 255;
  }
}
const input = path.join(profile, 'sample.png');
const pngBytes = PNG.sync.write(png);
await writeFile(input, pngBytes);
const app = await electron.launch({
  executablePath,
  args: ['--profile-dir=' + profile, '--smoke-test'],
  env,
  timeout: 60000,
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const button = page.getByRole('button', { name: 'Generate preview', exact: true });
  const openMode = () =>
    page.getByRole('button', { name: 'Turn image into mesh', exact: true }).click();
  const sourceInput = page.getByLabel('Choose a transparent PNG', { exact: true });
  const thumb = page.getByRole('img', { name: 'Source image preview' });
  const cancel = page.getByRole('button', { name: 'Cancel generation', exact: true });
  const review = page.getByRole('dialog', { name: 'Review AI proposal', exact: true });
  const parts = page.locator('.tree-part');
  await page.waitForSelector('canvas');
  assert(await app.evaluate(({ app }) => app.isPackaged));
  assert.equal(
    await app.evaluate(({ app }) => app.getPath('userData')),
    profile,
    'Must not use the daily profile during smoke tests.',
  );
  const initial = await parts.count();
  assert(initial > 0);
  const modelInstalled = await page.evaluate(() => window.dabhand.imageMeshReady());
  await openMode();
  assert.equal(await page.getByRole('textbox', { name: 'AI prompt' }).count(), 0);
  if (modelInstalled) {
    const ready = await page.evaluate(() => window.dabhand.startRuntime());
    assert.equal(ready.state, 'ready');
    assert(await button.isDisabled());
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: /Drop a transparent PNG or browse/ }).click();
    await (await chooser).setFiles(input);
    await thumb.waitFor();
    const panel = page.getByRole('region', { name: 'Create a model', exact: true });
    const movePanel = page.getByRole('button', { name: 'Move Create a model panel', exact: true });
    const original = await panel.boundingBox();
    await movePanel.focus();
    await movePanel.press('ArrowLeft');
    const nudged = await panel.boundingBox();
    assert(nudged.x < original.x - 8);
    const grip = await movePanel.boundingBox();
    const body = await page.locator('.studio-body').boundingBox();
    await page.mouse.move(grip.x + 20, grip.y + 18);
    await page.mouse.down();
    await page.mouse.move(1, 1, { steps: 12 });
    await page.mouse.up();
    const corner = await panel.boundingBox();
    assert(Math.abs(corner.x - body.x - 10) < 2 && Math.abs(corner.y - body.y - 10) < 2);
    assert.equal(await thumb.isVisible(), true);
    await page.getByRole('button', { name: 'Reset panel position', exact: true }).click();
    assert.equal(await thumb.isVisible(), true);
    assert.equal(await thumb.evaluate((img) => img.complete && img.naturalWidth > 0), true);
    assert.equal(
      (await page.evaluate(() => window.dabhand.getRuntime())).state,
      'ready',
      'Attaching should not stop Qwen.',
    );
    await sourceInput.setInputFiles({
      name: 'bad.png',
      mimeType: 'image/png',
      buffer: Buffer.from('not an image'),
    });
    await page.getByRole('alert').filter({ hasText: 'transparent PNG' }).waitFor();
    assert.equal(
      await thumb.isVisible(),
      true,
      'Failed replacement must retain the previous attachment.',
    );
    await page.getByRole('button', { name: 'Remove image', exact: true }).click();
    assert(await button.isDisabled());
    const payload = await page.evaluateHandle((bytes) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array(bytes)], 'dropped.png', { type: 'image/png' }));
      return dt;
    }, Array.from(pngBytes));
    await page.locator('.composer-drop').dispatchEvent('drop', { dataTransfer: payload });
    await payload.dispose();
    await page.getByText('dropped.png', { exact: true }).waitFor();
    const replacement = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Replace image', exact: true }).click();
    await (await replacement).setFiles(input);
    await page.getByText('sample.png', { exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.dabhand.getRuntime())).state, 'ready');
    const children = async () =>
      app.evaluate(async () => {
        const cp = process.getBuiltinModule('child_process');
        const cmd =
          'Get-CimInstance Win32_Process -Filter "ParentProcessId = ' +
          process.pid +
          " AND Name = 'lux3d-cli.exe'\" | Select-Object -ExpandProperty ProcessId";
        return new Promise((resolve, reject) =>
          cp.execFile(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', cmd],
            { windowsHide: true },
            (error, stdout) =>
              error
                ? reject(error)
                : resolve(stdout.trim().split(/\s+/).filter(Boolean).map(Number)),
          ),
        );
      });
    await page
      .locator('.ai-composer')
      .screenshot({ path: path.join(output, 'composer-image.png') });
    assert.deepEqual(await children(), []);
    await button.click();
    const until = Date.now() + 45000;
    let pid;
    while (!pid && Date.now() < until) {
      [pid] = await children();
      if (!pid && (await cancel.isVisible()) === false)
        throw Error(
          'TRELLIS.2 exited before native startup: ' +
            (await page.getByRole('alert').allTextContents()).join(' '),
        );
      if (!pid) await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert(pid > 0, 'Expected a real Lux3D child process.');
    assert.equal((await page.evaluate(() => window.dabhand.getRuntime())).state, 'stopped');
    await assert.rejects(
      page.evaluate(() => window.dabhand.startRuntime()),
      /Wait for the image model/,
    );
    await cancel.click();
    await cancel.waitFor({ state: 'hidden' });
    assert.deepEqual(await children(), []);
    assert.equal(await parts.count(), initial);
    assert.equal(await review.count(), 0);
    assert.equal(await page.getByText('sample.png', { exact: true }).isVisible(), true);
    assert.equal(await thumb.isVisible(), true);
  } else {
    assert.equal(
      await button.isDisabled(),
      true,
      'The application must work without optional model files.',
    );
    console.log('SKIP native inference startup: optional assets are not installed.');
  }
  const fixture = await readFile(path.join(root, 'tests', 'fixtures', 'necked-robot.stl'));
  // Exercise the real renderer/worker and review flow without a long inference in every build.
  await app.evaluate(({ ipcMain }, encoded) => {
    ipcMain.removeHandler('dabhand:image-mesh-ready');
    ipcMain.handle('dabhand:image-mesh-ready', () => true);
    ipcMain.removeHandler('dabhand:image-mesh-generate');
    ipcMain.handle('dabhand:image-mesh-generate', () => {
      const bytes = Buffer.from(encoded, 'base64');
      return {
        name: 'Reference mesh',
        data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        triangles: 380,
        gpuFallback: false,
      };
    });
  }, fixture.toString('base64'));
  const panel = page.getByRole('region', { name: 'Create a model', exact: true });
  const movePanel = page.getByRole('button', { name: 'Move Create a model panel', exact: true });
  await movePanel.focus();
  await movePanel.press('Shift+ArrowUp');
  const saved = await page.evaluate(() => localStorage.getItem('dabhand-composer-position-v1'));
  assert(saved, 'A moved panel should store its position.');
  await page.reload({ waitUntil: 'commit' });
  await movePanel.waitFor();
  assert.equal(
    await page.evaluate(() => localStorage.getItem('dabhand-composer-position-v1')),
    saved,
  );
  assert.equal(
    await page
      .getByRole('button', { name: 'Describe a model', exact: true })
      .getAttribute('aria-pressed'),
    'true',
  );
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 660));
  await page.waitForFunction(() => {
    const p = document.querySelector('.floating-composer').getBoundingClientRect();
    const w = document.querySelector('.studio-body').getBoundingClientRect();
    return p.left >= w.left && p.top >= w.top && p.right <= w.right && p.bottom <= w.bottom;
  });
  const shrunk = await panel.boundingBox();
  const workspace = await page.locator('.studio-body').boundingBox();
  assert(shrunk.x >= workspace.x && shrunk.y >= workspace.y);
  await page.getByRole('button', { name: 'Reset panel position', exact: true }).click();
  assert.equal(
    await page.evaluate(() => localStorage.getItem('dabhand-composer-position-v1')),
    null,
  );
  await openMode();
  await sourceInput.setInputFiles(input);
  await thumb.waitFor();
  const height = page.getByRole('spinbutton', { name: 'Target height (mm)' });
  await height.fill('241');
  assert(await button.isDisabled());
  await height.fill('85');
  await button.click();
  await review.waitFor();
  assert.match(await review.innerText(), /Closed mesh/);
  assert.match(await review.innerText(), /85 mm/);
  assert.match(
    await review.getByRole('button', { name: /Reference mesh.*Image mesh/ }).innerText(),
    /[x×] 85 mm/,
  );
  assert.equal(await parts.count(), initial);
  await page.getByRole('button', { name: 'Apply to project', exact: true }).click();
  await review.waitFor({ state: 'hidden' });
  assert.equal(await parts.count(), initial + 1);
  await page.getByRole('button', { name: 'Undo (Ctrl+Z)', exact: true }).click();
  assert.equal(await parts.count(), initial);
  const count = fixture.readUInt32LE(80);
  assert.equal(fixture.length, 84 + 50 * count);
  const open = Buffer.from(fixture.subarray(0, fixture.length - 50));
  open.writeUInt32LE(count - 1, 80);
  await app.evaluate(({ ipcMain }, encoded) => {
    ipcMain.removeHandler('dabhand:image-mesh-generate');
    ipcMain.handle('dabhand:image-mesh-generate', () => {
      const bytes = Buffer.from(encoded, 'base64');
      return {
        name: 'Open reference',
        data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        triangles: bytes.readUInt32LE(80),
        gpuFallback: false,
      };
    });
  }, open.toString('base64'));
  await button.click();
  await review.waitFor();
  assert.match(await review.innerText(), /Open mesh; repair required/);
  await page.getByRole('button', { name: 'Apply to project', exact: true }).click();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const exportDialog = page.getByRole('dialog', { name: 'Export for printing', exact: true });
  const warning = exportDialog.getByRole('alert');
  assert.match(await warning.innerText(), /Open reference.*open edges/s);
  assert(
    await exportDialog.getByRole('button', { name: 'Export geometry', exact: true }).isDisabled(),
  );
  await exportDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Undo (Ctrl+Z)', exact: true }).click();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  assert(
    await exportDialog.getByRole('button', { name: 'Export geometry', exact: true }).isEnabled(),
  );
  assert.deepEqual(errors, []);
  console.log(
    'PASS: height guard, scaled preview, apply/undo, named open-mesh export blocker and recovery after undo.',
  );
  if (modelInstalled)
    console.log(
      'PASS: browser picker, thumbnail, drag and drop, replace/remove, invalid replacement, real model switch and input preservation after cancellation.',
    );
} finally {
  await app.close();
}
