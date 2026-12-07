import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import modelCatalog from '../electron/model-catalog.cjs';

export const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const buildTimezone = 'America/Edmonton';
export function isWithin(directory, candidate) {
  const relative = path.relative(path.resolve(directory), path.resolve(candidate));
  return (
    relative !== '' &&
    !relative.startsWith(`..${path.sep}`) &&
    relative !== '..' &&
    !path.isAbsolute(relative)
  );
}
export function buildTimestamp(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: buildTimezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}_${parts.hour}-${parts.minute}-${parts.second}`;
}
export async function atomicJson(filename, value) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
    await fs.rename(temporary, filename);
  } catch (error) {
    await fs.unlink(temporary).catch(() => {});
    throw error;
  }
}
export async function hashFile(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}
async function listFiles(directory) {
  const files = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isSymbolicLink())
      throw new Error(`Symbolic links are not supported in build inputs: ${full}`);
    if (entry.isDirectory()) files.push(...(await listFiles(full)));
    else if (entry.isFile()) files.push(full);
  }
  return files.sort();
}
export async function sourceFingerprint(root = workspaceRoot) {
  const entries = [
    'src',
    'electron',
    'scripts',
    'tests',
    'assets',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'vite.config.ts',
    'index.html',
  ];
  const files = [];
  for (const entry of entries) {
    const full = path.join(root, entry),
      info = await fs.stat(full).catch(() => null);
    if (!info) continue;
    files.push(...(info.isDirectory() ? await listFiles(full) : [full]));
  }
  const hash = createHash('sha256');
  for (const filename of files.sort()) {
    hash.update(path.relative(root, filename).split(path.sep).join('/'));
    hash.update('\0');
    for await (const chunk of createReadStream(filename)) hash.update(chunk);
    hash.update('\0');
  }
  return { sha256: hash.digest('hex'), fileCount: files.length };
}
function processExists(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}
export async function acquireBuildLock(filename, alive = processExists) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const record = {
    schemaVersion: 1,
    pid: process.pid,
    host: os.hostname(),
    token: randomUUID(),
    startedAt: new Date().toISOString(),
  };
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const handle = await fs.open(filename, 'wx');
      try {
        await handle.writeFile(JSON.stringify(record));
      } finally {
        await handle.close();
      }
      return async () => {
        const current = await fs
          .readFile(filename, 'utf8')
          .then(JSON.parse)
          .catch(() => null);
        if (current?.token === record.token) await fs.unlink(filename);
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let current;
      try {
        current = JSON.parse(await fs.readFile(filename, 'utf8'));
      } catch {
        const info = await fs.stat(filename).catch(() => null);
        if (!info) continue;
        if (Date.now() - info.mtimeMs < 30000)
          throw new Error(`Another build is acquiring the lock: ${filename}`);
      }
      if (current?.host && current.host !== os.hostname())
        throw new Error(
          `Build lock belongs to another host (${current.host}). Inspect ${filename} before retrying.`,
        );
      if (current && alive(current.pid))
        throw new Error(
          `A build is already running (PID ${current.pid}, started ${current.startedAt}). No work was started.`,
        );
      // A dead PID (or an old, incomplete lock) is stale. Keep it as evidence.
      try {
        await fs.rename(filename, `${filename}.stale-${Date.now()}-${randomUUID()}`);
      } catch (renameError) {
        if (renameError.code !== 'ENOENT') throw renameError;
      }
    }
  }
  throw new Error('Could not acquire the daily build lock.');
}
export function validateGoodManifest(manifest, releaseRoot) {
  if (
    !manifest ||
    manifest.schemaVersion !== 1 ||
    manifest.status !== 'passed' ||
    typeof manifest.executable !== 'string' ||
    path.isAbsolute(manifest.executable)
  )
    throw new Error('The last-good build manifest is invalid.');
  const executable = path.resolve(releaseRoot, manifest.executable);
  if (
    !isWithin(path.join(releaseRoot, 'builds'), executable) ||
    path.basename(executable) !== 'DABHAND Studio.exe'
  )
    throw new Error('The last-good executable is outside the verified builds directory.');
  if (
    !/^[a-f0-9]{64}$/.test(manifest.sourceFingerprint || '') ||
    !/^[a-f0-9]{64}$/.test(manifest.asarSha256 || '')
  )
    throw new Error('The last-good build manifest has no valid source/package fingerprint.');
  return executable;
}
export async function promoteBuild({ report, releaseRoot, executable, asarSha256 }) {
  if (
    report.status !== 'passed' ||
    !Array.isArray(report.stages) ||
    !report.stages.length ||
    report.stages.some((stage) => stage.status !== 'passed')
  )
    throw new Error('A build can be promoted only after every required stage passes.');
  const manifest = {
    schemaVersion: 1,
    status: 'passed',
    buildId: report.buildId,
    version: report.version,
    createdAt: report.finishedAt,
    sourceFingerprint: report.sourceFingerprint.sha256,
    asarSha256,
    executable: path.relative(releaseRoot, executable),
    report: report.reportPath,
  };
  validateGoodManifest(manifest, releaseRoot);
  await atomicJson(path.join(releaseRoot, 'last-good.json'), manifest);
  return manifest;
}
async function collectRuntimeFiles(source) {
  const config = JSON.parse(await fs.readFile(path.join(source, 'config.json'), 'utf8'));
  const names = ['config.json', 'provenance.json', config.model, config.projector].filter(Boolean);
  // Keep complete installed fallback pairs; partial downloads are not usable profiles.
  for (const profile of Object.values(modelCatalog.MODEL_PROFILES)) {
    const pair = profile.assets.map((asset) => asset.name);
    const installed = await Promise.all(
      pair.map((name) => fs.lstat(path.join(source, name)).catch(() => null)),
    );
    if (installed.every((info) => info?.isFile() && !info.isSymbolicLink())) names.push(...pair);
  }
  const files = [];
  for (const name of names) {
    if (
      typeof name !== 'string' ||
      path.isAbsolute(name) ||
      !isWithin(source, path.resolve(source, name))
    )
      throw new Error('Runtime configuration points outside its installed directory.');
    const full = path.resolve(source, name),
      info = await fs.lstat(full);
    if (!info.isFile() || info.isSymbolicLink())
      throw new Error(`Runtime asset is not an ordinary file: ${name}`);
    files.push(full);
  }
  for (const directory of ['llama', 'licenses'])
    files.push(...(await listFiles(path.join(source, directory))));
  const executable = path.resolve(source, config.executable);
  if (!isWithin(source, executable) || !files.includes(executable))
    throw new Error('The runtime executable is missing from the runtime asset list.');
  return [...new Set(files)].sort();
}
export async function linkRuntime({ source, destination, cache }) {
  const summary = { files: 0, hardlinked: 0, copied: 0, logicalBytes: 0, cacheBytesAdded: 0 };
  for (const input of await collectRuntimeFiles(source)) {
    const relative = path.relative(source, input),
      target = path.join(destination, relative);
    if (!isWithin(destination, target))
      throw new Error('Runtime destination escaped its build directory.');
    const hash = await hashFile(input),
      info = await fs.stat(input),
      cached = path.join(cache, hash.slice(0, 2), hash);
    await fs.mkdir(path.dirname(cached), { recursive: true });
    const cachedInfo = await fs.stat(cached).catch(() => null);
    if (cachedInfo) {
      if (cachedInfo.size !== info.size || (await hashFile(cached)) !== hash)
        throw new Error(`Immutable runtime cache is corrupt: ${cached}`);
    } else {
      const temporary = `${cached}.${randomUUID()}.tmp`;
      try {
        await fs.copyFile(input, temporary, constants.COPYFILE_EXCL);
        if ((await hashFile(temporary)) !== hash)
          throw new Error(`Runtime asset changed while copying: ${relative}`);
        await fs.rename(temporary, cached);
        await fs.chmod(cached, 0o444);
        summary.cacheBytesAdded += info.size;
      } catch (error) {
        await fs.unlink(temporary).catch(() => {});
        throw error;
      }
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    try {
      await fs.link(cached, target);
      summary.hardlinked++;
    } catch (error) {
      if (!['EXDEV', 'EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) throw error;
      await fs.copyFile(cached, target, constants.COPYFILE_EXCL);
      summary.copied++;
    }
    summary.files++;
    summary.logicalBytes += info.size;
  }
  return summary;
}
function npmCli() {
  const candidate = process.env.npm_execpath;
  return candidate && /npm-cli\.js$/i.test(candidate)
    ? candidate
    : path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
}
async function runCommand(command, args, { cwd, env, logFile, timeoutMs = 300000, signal }) {
  signal?.throwIfAborted();
  const log = createWriteStream(logFile, { flags: 'wx' });
  let tail = '';
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let timedOut = false,
      interrupted = false,
      logError = null,
      settled = false;
    const collect = (chunk) => {
      log.write(chunk);
      tail = (tail + String(chunk)).slice(-12000);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const terminate = () => {
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
        killer.once('error', () => child.kill('SIGKILL'));
      } else child.kill('SIGKILL');
    };
    const interrupt = () => {
      interrupted = true;
      terminate();
    };
    signal?.addEventListener('abort', interrupt, { once: true });
    log.once('error', (error) => {
      logError = error;
      terminate();
    });
    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', interrupt);
      if (logError) reject(logError);
      else log.end(() => (error ? reject(error) : resolve()));
    };
    child.once('error', finish);
    child.once('close', (code) =>
      finish(
        code === 0 && !timedOut && !interrupted && !logError
          ? null
          : new Error(
              `${interrupted ? 'Build interrupted' : timedOut ? `Timed out after ${timeoutMs / 1000}s` : `Exited with code ${code}`}\n${tail}`,
            ),
      ),
    );
  });
  return { logFile };
}
export async function runDailyBuild(root = workspaceRoot) {
  if (process.platform !== 'win32')
    throw new Error('The desktop build pipeline currently targets Windows x64.');
  const started = new Date(),
    buildId = buildTimestamp(started),
    releaseRoot = path.join(root, 'release'),
    output = path.join(releaseRoot, 'builds', buildId);
  const reportDirectory = path.join(root, 'reports', 'daily-build', `${buildId}-${process.pid}`);
  await fs.mkdir(reportDirectory, { recursive: true });
  const reportPath = path.join(reportDirectory, 'report.json');
  const names = [
    'unit-tests',
    'production-build',
    'desktop-workflows',
    'generation-workflows',
    'intelligent-separation',
    'local-ai-inference',
    'package-desktop',
    'package-runtime',
    'packaged-smoke',
    'packaged-image-mesh',
    'launcher-smoke',
    'source-stability',
  ];
  const report = {
    schemaVersion: 1,
    status: 'running',
    buildId,
    timezone: buildTimezone,
    startedAt: started.toISOString(),
    finishedAt: null,
    durationSeconds: null,
    version: null,
    sourceFingerprint: null,
    reportPath,
    output,
    executable: null,
    stages: names.map((name) => ({ name, status: 'pending' })),
    retention: { policy: 'Preserve all builds; no automatic deletion.', candidates: [] },
    promoted: false,
  };
  let unlock;
  const abort = new AbortController();
  const interrupt = () => abort.abort(new Error('Daily build interrupted.'));
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  const env = {
    ...process.env,
    DABHAND_SMOKE: '1',
    DABHAND_TEST_RESULTS: path.join(reportDirectory, 'artifacts'),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const stage = async (name, action) => {
    abort.signal.throwIfAborted();
    const entry = report.stages.find((item) => item.name === name),
      time = Date.now();
    entry.status = 'running';
    entry.startedAt = new Date(time).toISOString();
    await atomicJson(reportPath, report);
    console.log(`[${name}] Starting`);
    try {
      entry.result = await action(path.join(reportDirectory, `${name}.log`));
      abort.signal.throwIfAborted();
      entry.status = 'passed';
    } catch (error) {
      entry.status = 'failed';
      entry.error = error.message;
      throw error;
    } finally {
      entry.durationSeconds = Math.round((Date.now() - time) / 100) / 10;
      await atomicJson(reportPath, report);
      console.log(`[${name}] ${entry.status} (${entry.durationSeconds}s)`);
    }
  };
  try {
    unlock = await acquireBuildLock(path.join(root, '.dabhand', 'daily-build.lock'));
    const packageJson = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
    report.version = packageJson.version;
    report.sourceFingerprint = await sourceFingerprint(root);
    await fs.mkdir(path.join(releaseRoot, 'builds'), { recursive: true });
    await fs.mkdir(output); // Refuse to overwrite any existing dated package.
    await fs.mkdir(env.DABHAND_TEST_RESULTS, { recursive: true });
    const command = (args, logFile, timeoutMs) =>
      runCommand(process.execPath, args, {
        cwd: root,
        env,
        logFile,
        timeoutMs,
        signal: abort.signal,
      });
    await stage('unit-tests', (log) =>
      command([npmCli(), 'test', '--', '--exclude', '**/.dabhand/**'], log, 180000),
    );
    await stage('production-build', (log) => command([npmCli(), 'run', 'build'], log, 240000));
    await stage('desktop-workflows', (log) =>
      command([path.join(root, 'scripts', 'smoke-ui.mjs')], log, 240000),
    );
    await stage('generation-workflows', (log) =>
      command([path.join(root, 'scripts', 'smoke-generation-ui.mjs')], log, 240000),
    );
    await stage('intelligent-separation', async (log) => {
      const script = path.join(root, 'scripts', 'smoke-separation.mjs');
      await fs.access(script);
      return command([script], log, 300000);
    });
    await stage('local-ai-inference', (log) =>
      command([path.join(root, 'scripts', 'smoke-ai.cjs')], log, 240000),
    );
    await stage('package-desktop', async (log) => {
      const config = {
        ...packageJson.build,
        directories: { ...packageJson.build.directories, output },
        extraResources: [],
      };
      const configFile = path.join(reportDirectory, 'electron-builder.json');
      await atomicJson(configFile, config);
      return command(
        [
          path.join(root, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js'),
          '--win',
          'dir',
          '--config',
          configFile,
        ],
        log,
        600000,
      );
    });
    await stage('package-runtime', () =>
      linkRuntime({
        source: path.join(root, 'runtime'),
        destination: path.join(output, 'win-unpacked', 'resources', 'runtime'),
        cache: path.join(releaseRoot, 'runtime-cache'),
      }),
    );
    const executable = path.join(output, 'win-unpacked', 'DABHAND Studio.exe');
    report.executable = executable;
    await stage('packaged-smoke', (log) =>
      runCommand(process.execPath, [path.join(root, 'scripts', 'smoke-packaged.mjs'), executable], {
        cwd: root,
        env,
        logFile: log,
        timeoutMs: 240000,
        signal: abort.signal,
      }),
    );
    await stage('packaged-image-mesh', (log) =>
      command([path.join(root, 'scripts', 'smoke-image-mesh.mjs'), executable], log, 240000),
    );
    await stage('launcher-smoke', (log) =>
      runCommand(process.execPath, [path.join(root, 'scripts', 'smoke-launcher.mjs'), executable], {
        cwd: root,
        env,
        logFile: log,
        timeoutMs: 60000,
        signal: abort.signal,
      }),
    );
    await stage('source-stability', async () => {
      const after = await sourceFingerprint(root);
      if (after.sha256 !== report.sourceFingerprint.sha256)
        throw new Error(
          'Source files changed during verification. The existing last-good build is preserved; run the pipeline again after edits finish.',
        );
      return after;
    });
    const asarSha256 = await hashFile(path.join(output, 'win-unpacked', 'resources', 'app.asar'));
    const builds = (await fs.readdir(path.join(releaseRoot, 'builds'), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .reverse();
    report.retention.candidates = builds.slice(3);
    report.status = 'passed';
    report.finishedAt = new Date().toISOString();
    report.durationSeconds = Math.round((Date.now() - started.getTime()) / 1000);
    report.promoted = true;
    await atomicJson(reportPath, report);
    await promoteBuild({ report, releaseRoot, executable, asarSha256 });
    console.log(
      `VERIFIED: ${executable}\nREPORT: ${reportPath}\nLast-good launcher updated. All previous builds are preserved.`,
    );
    return report;
  } catch (error) {
    report.status = 'failed';
    report.error = error.message;
    report.promoted = false;
    report.finishedAt = new Date().toISOString();
    report.durationSeconds = Math.round((Date.now() - started.getTime()) / 1000);
    for (const entry of report.stages)
      if (entry.status === 'pending') {
        entry.status = 'skipped';
        entry.reason = 'An earlier required stage did not pass.';
      }
    await atomicJson(reportPath, report);
    console.error(
      `BUILD FAILED: ${error.message}\nREPORT: ${reportPath}\nThe last-good manifest was not changed.`,
    );
    throw error;
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    await unlock?.().catch((error) =>
      console.error(`Could not release build lock: ${error.message}`),
    );
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  runDailyBuild().catch(() => {
    process.exitCode = 1;
  });
