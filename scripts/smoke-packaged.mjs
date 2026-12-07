import { _electron as electron } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const root = process.cwd();
const output = process.env.DABHAND_TEST_RESULTS || path.join(root, 'test-results');
const profile = path.join(output, 'packaged-profile-' + Date.now());
const executable = path.resolve(
  process.argv[2] ||
    process.env.DABHAND_EXECUTABLE ||
    path.join(root, 'release', 'win-unpacked', 'DABHAND Studio.exe'),
);
const env = { ...process.env, DABHAND_SMOKE: '1' };
delete env.ELECTRON_RUN_AS_NODE;
await mkdir(profile, { recursive: true });
const app = await electron.launch({
  executablePath: executable,
  args: [`--profile-dir=${profile}`, '--smoke-test'],
  env,
  timeout: 60000,
});
const page = await app.firstWindow();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
try {
  await page.waitForSelector('canvas', { timeout: 30000 });
  assert(await app.evaluate(({ app }) => app.isPackaged));
  const locations = await app.evaluate(({ app }) => ({
    app: app.getAppPath(),
    userData: app.getPath('userData'),
  }));
  assert.equal(
    path.resolve(locations.userData),
    path.resolve(profile),
    'Packaged smoke must use an isolated profile, never the user recovery directory.',
  );
  const initial = await page.evaluate(() => window.dabhand.getRuntime());
  assert.notEqual(initial.state, 'missing');
  const ready = await page.evaluate(() => window.dabhand.startRuntime());
  assert.equal(ready.state, 'ready');
  assert.equal(ready.vision, true);
  await page.waitForTimeout(5500);
  await page.screenshot({ path: path.join(output, 'packaged-studio.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 800));
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(output, 'packaged-1280.png') });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(errors, []);
  await writeFile(
    path.join(output, 'packaged-verification.json'),
    JSON.stringify({ executable, locations, runtime: ready, rendererErrors: errors }, null, 2),
  );
  console.log(
    'PASS: packaged executable, bundled WASM, bundled text+vision model startup, responsive 1280px desktop, no renderer errors.',
  );
  console.log(locations);
} finally {
  const closed = app.waitForEvent('close');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await closed;
}
