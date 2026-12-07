import * as fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hashFile, isWithin, validateGoodManifest, workspaceRoot } from './daily-build.mjs';

export async function selectLaunchTarget(root = workspaceRoot) {
  const releaseRoot = path.join(root, 'release'),
    manifestPath = path.join(releaseRoot, 'last-good.json');
  let manifest;
  try {
    manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT')
      throw new Error(`Could not read the verified build manifest: ${error.message}`);
    const fallback = path.join(releaseRoot, 'win-unpacked', 'DABHAND Studio.exe');
    if (!(await fs.stat(fallback).catch(() => null))?.isFile())
      throw new Error('No desktop build is available. Run npm run build:daily first.');
    return { executable: fallback, kind: 'baseline', manifest: null };
  }
  const executable = validateGoodManifest(manifest, releaseRoot);
  const actual = await fs.realpath(executable),
    buildRoot = await fs.realpath(path.join(releaseRoot, 'builds'));
  if (!isWithin(buildRoot, actual))
    throw new Error('The verified executable resolves outside the builds directory.');
  if (!(await fs.stat(actual)).isFile()) throw new Error('The verified executable is not a file.');
  const asar = path.join(path.dirname(actual), 'resources', 'app.asar');
  if ((await hashFile(asar)) !== manifest.asarSha256)
    throw new Error(
      'The verified build was modified after testing. Run npm run build:daily to produce a fresh verified build.',
    );
  return { executable: actual, kind: 'verified', manifest };
}
export async function spawnDesktop(executable, args = []) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.DABHAND_SMOKE;
  delete env.DABHAND_TEST_DATA;
  const child = spawn(executable, args, {
    cwd: path.dirname(executable),
    env,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    shell: false,
  });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  return child;
}
export async function launchLatest(root = workspaceRoot) {
  const selected = await selectLaunchTarget(root);
  const child = await spawnDesktop(selected.executable);
  child.unref();
  console.log(
    `Opened ${selected.kind === 'verified' ? 'last verified' : 'existing baseline'} DABHAND build: ${selected.executable}`,
  );
  return selected;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  launchLatest().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
