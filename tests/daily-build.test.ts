import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  acquireBuildLock,
  atomicJson,
  buildTimestamp,
  hashFile,
  isWithin,
  linkRuntime,
  promoteBuild,
  validateGoodManifest,
} from '../scripts/daily-build.mjs';
import { selectLaunchTarget } from '../scripts/launch.mjs';

const tempDirectories: string[] = [];
async function tempRoot() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dabhand-build-test-'));
  tempDirectories.push(root);
  return root;
}
afterEach(async () => {
  for (const root of tempDirectories.splice(0)) {
    // Each fixture was created by mkdtemp in the OS temp directory; never remove a computed workspace path.
    if (
      path.dirname(root) !== os.tmpdir() ||
      !path.basename(root).startsWith('dabhand-build-test-')
    )
      throw new Error('Unsafe fixture cleanup path');
    await fs.rm(root, { recursive: true, force: true });
  }
});
const fingerprint = 'a'.repeat(64);
function manifest(executable = 'builds/2026-12-04_07-00-00/win-unpacked/DABHAND Studio.exe') {
  return {
    schemaVersion: 1,
    status: 'passed',
    sourceFingerprint: fingerprint,
    asarSha256: 'b'.repeat(64),
    executable,
  };
}

describe('verified build promotion', () => {
  it('uses Calgary local dates across midnight and daylight saving time', () => {
    expect(buildTimestamp(new Date('2026-12-04T06:30:00Z'))).toBe('2026-12-03_23-30-00');
    expect(buildTimestamp(new Date('2026-07-04T13:00:00Z'))).toBe('2026-07-04_07-00-00');
  });
  it('rejects traversal and sibling directories in the last-good manifest', async () => {
    const root = await tempRoot(),
      release = path.join(root, 'release');
    expect(
      isWithin(path.join(release, 'builds'), path.join(release, 'builds-old', 'app.exe')),
    ).toBe(false);
    expect(() => validateGoodManifest(manifest('../outside/DABHAND Studio.exe'), release)).toThrow(
      /outside/,
    );
    expect(() =>
      validateGoodManifest(manifest(path.join(release, 'builds', 'DABHAND Studio.exe')), release),
    ).toThrow(/invalid/);
    expect(() => validateGoodManifest({ ...manifest(), status: 'failed' }, release)).toThrow(
      /invalid/,
    );
  });
  it('preserves the last-good manifest when any required stage fails', async () => {
    const root = await tempRoot(),
      releaseRoot = path.join(root, 'release');
    const previous = { previousGoodBuild: true };
    await atomicJson(path.join(releaseRoot, 'last-good.json'), previous);
    const report = {
      status: 'passed',
      stages: [
        { name: 'tests', status: 'passed' },
        { name: 'smoke', status: 'failed' },
      ],
    };
    await expect(
      promoteBuild({
        report,
        releaseRoot,
        executable: path.join(releaseRoot, 'builds', 'new', 'DABHAND Studio.exe'),
        asarSha256: fingerprint,
      }),
    ).rejects.toThrow(/every required/);
    expect(JSON.parse(await fs.readFile(path.join(releaseRoot, 'last-good.json'), 'utf8'))).toEqual(
      previous,
    );
  });
  it('promotes only fully passed runs and verifies packaged source before launch', async () => {
    const root = await tempRoot(),
      releaseRoot = path.join(root, 'release');
    const executable = path.join(
      releaseRoot,
      'builds',
      'new',
      'win-unpacked',
      'DABHAND Studio.exe',
    );
    const asar = path.join(path.dirname(executable), 'resources', 'app.asar');
    await fs.mkdir(path.dirname(asar), { recursive: true });
    await fs.writeFile(executable, 'test executable');
    await fs.writeFile(asar, 'verified app source');
    const report = {
      status: 'passed',
      buildId: 'new',
      version: '0.1.0',
      finishedAt: new Date().toISOString(),
      reportPath: 'report.json',
      sourceFingerprint: { sha256: fingerprint },
      stages: [{ name: 'all checks', status: 'passed' }],
    };
    await promoteBuild({ report, releaseRoot, executable, asarSha256: await hashFile(asar) });
    expect((await selectLaunchTarget(root)).executable).toBe(await fs.realpath(executable));
    await fs.writeFile(asar, 'modified after checks');
    await expect(selectLaunchTarget(root)).rejects.toThrow(/modified/);
  });
});

describe('build coordination and runtime storage', () => {
  it('blocks a live concurrent build and recovers a dead-process lock', async () => {
    const root = await tempRoot(),
      lock = path.join(root, 'daily-build.lock');
    const release = await acquireBuildLock(lock);
    await expect(acquireBuildLock(lock, () => true)).rejects.toThrow(/already running/);
    await release();
    await atomicJson(lock, { pid: 123456, host: os.hostname(), startedAt: '2020-01-01T00:00:00Z' });
    const releaseStale = await acquireBuildLock(lock, () => false);
    expect((await fs.readdir(root)).some((name) => name.includes('.stale-'))).toBe(true);
    await releaseStale();
  });
  it('shares verified model bytes without making old builds depend on mutable source files', async () => {
    const root = await tempRoot(),
      source = path.join(root, 'runtime'),
      cache = path.join(root, 'runtime-cache');
    await fs.mkdir(path.join(source, 'llama'), { recursive: true });
    await fs.mkdir(path.join(source, 'licenses'));
    await fs.writeFile(path.join(source, 'llama', 'llama-server.exe'), 'runtime');
    await fs.writeFile(path.join(source, 'licenses', 'LICENSE'), 'license');
    await fs.writeFile(path.join(source, 'model.gguf'), 'model bytes');
    await atomicJson(path.join(source, 'config.json'), {
      executable: 'llama/llama-server.exe',
      model: 'model.gguf',
    });
    await atomicJson(path.join(source, 'provenance.json'), { source: 'test fixture' });
    const first = path.join(root, 'build-one', 'runtime'),
      second = path.join(root, 'build-two', 'runtime');
    const initial = await linkRuntime({ source, destination: first, cache });
    const reused = await linkRuntime({ source, destination: second, cache });
    expect(initial.cacheBytesAdded).toBeGreaterThan(0);
    expect(reused.cacheBytesAdded).toBe(0);
    expect(reused.files).toBe(initial.files);
    await fs.writeFile(path.join(source, 'model.gguf'), 'replacement model');
    expect(await fs.readFile(path.join(first, 'model.gguf'), 'utf8')).toBe('model bytes');
    expect(await fs.readFile(path.join(second, 'model.gguf'), 'utf8')).toBe('model bytes');
  });
});
