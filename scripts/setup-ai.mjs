import { createReadStream, createWriteStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { unzipSync } from 'fflate';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import catalog from '../electron/model-catalog.cjs';

const { MODEL_PROFILES, RUNTIME_ASSET, DEFAULT_MODEL_PROFILE } = catalog;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export function parseSetupArgs(args) {
  if (!args.length) return DEFAULT_MODEL_PROFILE;
  if (args.length === 2 && args[0] === '--model' && Object.hasOwn(MODEL_PROFILES, args[1]))
    return args[1];
  throw new Error('Usage: npm run setup:ai -- [--model quality|fast]');
}
export async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
// Replace the directory entry, never bytes shared with a hardlinked old build.
export async function atomicWrite(filename, contents) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, contents, { flag: 'wx' });
    await fs.rename(temporary, filename);
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
}
async function verifiedAsset(runtime, asset) {
  const filename = path.join(runtime, asset.name);
  const info = await fs.lstat(filename).catch(() => null);
  return Boolean(
    info?.isFile() &&
    !info.isSymbolicLink() &&
    info.size === asset.size &&
    (await hashFile(filename)) === asset.sha256,
  );
}
async function download(runtime, asset) {
  const file = path.join(runtime, asset.name);
  if (await verifiedAsset(runtime, asset)) {
    console.log(`Verified existing ${asset.name}`);
    return;
  }
  console.log(`Downloading ${asset.name} (${(asset.size / 1e9).toFixed(2)} GB)…`);
  const response = await fetch(asset.url, { signal: AbortSignal.timeout(60 * 60 * 1000) });
  if (!response.ok || !response.body) throw new Error(`${asset.name}: HTTP ${response.status}`);
  let bytes = 0,
    nextLog = 0;
  const hash = createHash('sha256');
  const temporary = `${file}.${randomUUID()}.partial`;
  const meter = new Transform({
    transform(chunk, _enc, done) {
      bytes += chunk.length;
      hash.update(chunk);
      const percent = Math.floor((bytes / asset.size) * 100);
      if (percent >= nextLog) {
        console.log(`${asset.name}: ${percent}%`);
        nextLog = percent + 10;
      }
      done(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(response.body),
    meter,
    createWriteStream(temporary, { flags: 'wx' }),
  );
  if (bytes !== asset.size || hash.digest('hex') !== asset.sha256)
    throw new Error(
      `Checksum mismatch: ${asset.name}. Partial file retained; configuration unchanged.`,
    );
  await fs.rename(temporary, file);
  console.log(`Verified ${asset.name}`);
}
export function readRuntimeArchive(bytes) {
  // The pinned Windows bundle is flat. Reject paths and Windows device names
  // before writing any entries, including aliases of a previous entry.
  const entries = new Map();
  for (const [name, data] of Object.entries(unzipSync(bytes))) {
    if (
      !/^(?:[a-z0-9][a-z0-9_-]*\.(?:dll|exe)|LICENSE-[a-z0-9_-]+)$/i.test(name) ||
      /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])\./i.test(name)
    )
      throw new Error('Unexpected runtime archive entry: ' + name);
    const key = name.toLowerCase();
    if (entries.has(key)) throw new Error('Duplicate runtime archive entry: ' + name);
    entries.set(key, { name, data });
  }
  if (!entries.has('llama-server.exe'))
    throw new Error('Verified archive contained no llama-server.exe.');
  return [...entries.values()];
}
async function installRuntime(runtime) {
  const entries = readRuntimeArchive(await fs.readFile(path.join(runtime, RUNTIME_ASSET.name)));
  for (const { name, data } of entries) {
    const target = path.join(runtime, 'llama', name);
    const expected = createHash('sha256').update(data).digest('hex');
    if ((await hashFile(target).catch(() => null)) !== expected) await atomicWrite(target, data);
  }
  return path.join('llama', 'llama-server.exe');
}
export async function setupAi(
  profileId = DEFAULT_MODEL_PROFILE,
  runtime = path.join(root, 'runtime'),
) {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error(
      'This installer targets Windows x64. Configure compatible local llama-server and GGUF files on other platforms.',
    );
  const profile = MODEL_PROFILES[profileId];
  if (!profile) throw new Error('Unknown local model profile.');
  await fs.mkdir(runtime, { recursive: true });
  console.log(
    `Installing ${profile.name}. Inference remains local; setup downloads verified files.`,
  );
  await Promise.all([RUNTIME_ASSET, ...profile.assets].map((asset) => download(runtime, asset)));
  const executable = await installRuntime(runtime);
  for (const [name, url, sha256] of [
    [
      'llama.cpp-MIT.txt',
      'https://raw.githubusercontent.com/ggml-org/llama.cpp/b12977/LICENSE',
      '94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d',
    ],
    [
      'Qwen-Apache-2.0.txt',
      'https://www.apache.org/licenses/LICENSE-2.0.txt',
      'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30',
    ],
  ]) {
    const filename = path.join(runtime, 'licenses', name);
    if ((await hashFile(filename).catch(() => null)) === sha256) continue;
    const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
    if (!response.ok)
      throw new Error('Unable to download license ' + name + ': HTTP ' + response.status);
    const contents = Buffer.from(await response.arrayBuffer());
    if (createHash('sha256').update(contents).digest('hex') !== sha256)
      throw new Error('Checksum mismatch: ' + name);
    await atomicWrite(filename, contents);
  }
  await atomicWrite(
    path.join(runtime, 'licenses', 'NOTICE.txt'),
    'DABHAND uses llama.cpp (MIT), Qwen3.5-9B and Qwen3-VL-4B-Instruct by the Qwen team, Alibaba Cloud (Apache-2.0). The quality profile uses Unsloth-distributed Q4_K_M and F16 vision projector files; the fast profile uses Qwen-distributed Q4_K_M and Q8_0 projector files. These are pretrained third-party models, not a DABHAND-trained foundation model. Installed profiles, source revisions, URLs and SHA-256 digests are in provenance.json. Additional runtime licenses are in the llama directory.\n',
  );
  const installedProfiles = [];
  for (const candidate of Object.values(MODEL_PROFILES)) {
    const checks =
      candidate.id === profile.id
        ? candidate.assets.map(() => true)
        : await Promise.all(candidate.assets.map((asset) => verifiedAsset(runtime, asset)));
    if (checks.every(Boolean)) installedProfiles.push(candidate);
  }
  await atomicWrite(
    path.join(runtime, 'provenance.json'),
    JSON.stringify(
      {
        installedAt: new Date().toISOString(),
        llamaRelease: 'b12977',
        modelRevision: profile.revision,
        activeProfile: profile.id,
        profiles: installedProfiles.map(
          ({ id, name, repository, upstream, revision, license }) => ({
            id,
            name,
            repository,
            upstream,
            revision,
            license,
          }),
        ),
        assets: [RUNTIME_ASSET, ...installedProfiles.flatMap((candidate) => candidate.assets)],
        licenses: { runtime: 'MIT', model: 'Apache-2.0' },
        sources: [
          'https://github.com/ggml-org/llama.cpp',
          ...installedProfiles.flatMap((candidate) => [
            `https://huggingface.co/${candidate.repository}`,
            candidate.upstream,
          ]),
        ],
      },
      null,
      2,
    ),
  );
  // Commit selection last: any earlier failure preserves the previous working config.
  await atomicWrite(
    path.join(runtime, 'config.json'),
    JSON.stringify(
      {
        executable,
        model: profile.assets[0].name,
        projector: profile.assets[1].name,
        modelName: profile.name,
        modelProfile: profile.id,
        contextSize: profile.contextSize,
        gpuLayers: 0,
      },
      null,
      2,
    ),
  );
  console.log(
    `Installed ${profile.name}. Open DABHAND → Local AI → Start runtime. Existing model files retained.`,
  );
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.slice(2).includes('--help'))
    console.log(
      'Usage: npm run setup:ai -- [--model quality|fast]\nquality: Qwen3.5 9B (default); fast: Qwen3-VL 4B.',
    );
  else await setupAi(parseSetupArgs(process.argv.slice(2)));
}
