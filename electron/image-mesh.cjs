const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const MODEL = 'trellis2-q8_0.gguf',
  BINARY = 'lux3d-cli.exe';
const WEIGHT_BYTES = 9521714304,
  MAX_INPUT = 24 * 1024 * 1024,
  MAX_TRIANGLES = 1200000;
const BINARY_SHA = '01d96cdba0c85009aa805f088723edef00447c90645da0d4f232b637f2cafde7';

async function sha256(filename) {
  return createHash('sha256')
    .update(await fs.readFile(filename))
    .digest('hex');
}
async function optionalFile(filename, size) {
  const st = await fs.lstat(filename).catch(() => null);
  return Boolean(st?.isFile() && !st.isSymbolicLink() && (size === undefined || st.size === size));
}
function inspectPng(nativeImage, data) {
  if (
    data.length > MAX_INPUT ||
    data.length < 33 ||
    !data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    data.toString('ascii', 12, 16) !== 'IHDR'
  )
    throw Error('Choose a valid transparent PNG.');
  const w = data.readUInt32BE(16),
    h = data.readUInt32BE(20);
  if (!w || !h || w > 4096 || h > 4096 || w * h > 9000000)
    throw Error('Choose a PNG up to 4,096 pixels per side and 9 megapixels.');
  const image = nativeImage.createFromBuffer(data);
  if (image.isEmpty()) throw Error('Windows could not decode the PNG.');
  let opaque = 0,
    clear = 0;
  const rgba = image.toBitmap();
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] >= 128) opaque++;
    if (rgba[i] < 16) clear++;
  }
  if (clear < 16 || opaque < 16)
    throw Error(
      'Choose a PNG with a transparent background. TRELLIS.2 does not remove backgrounds in this build.',
    );
}
function validateStl(data) {
  if (data.length < 84 || data.length > 84 + 50 * MAX_TRIANGLES)
    throw Error('The image mesh is empty or too large to preview.');
  const count = data.readUInt32LE(80);
  if (count < 1 || data.length !== 84 + 50 * count)
    throw Error('Lux3D returned an invalid binary STL.');
  return count;
}
class ImageMeshRuntime {
  constructor({ directory, nativeImage }) {
    this.directory = directory;
    this.nativeImage = nativeImage;
    this.job = null;
  }
  async ready() {
    return (
      process.platform === 'win32' &&
      process.arch === 'x64' &&
      (await optionalFile(path.join(this.directory, BINARY), 70209024)) &&
      (await optionalFile(path.join(this.directory, MODEL), WEIGHT_BYTES))
    );
  }
  validateInput(data) {
    inspectPng(this.nativeImage, data);
  }
  async generate(data) {
    if (this.job) throw Error('An image mesh is already being generated.');
    const job = { controller: new AbortController(), done: null };
    this.job = job;
    job.done = this.run(data, job.controller.signal).finally(() => {
      if (this.job === job) this.job = null;
    });
    return job.done;
  }
  async cancel() {
    const job = this.job;
    if (job) {
      job.controller.abort();
      await job.done.catch(() => {});
    }
  }
  async run(data, signal) {
    if (!(await this.ready())) throw Error('The optional local TRELLIS.2 model is not installed.');
    const exe = path.join(this.directory, BINARY),
      model = path.join(this.directory, MODEL);
    if ((await sha256(exe)) !== BINARY_SHA)
      throw Error('The local Lux3D binary did not pass verification.');
    signal.throwIfAborted();
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'dabhand-imgmesh-'));
    const source = path.join(folder, 'image.png'),
      result = path.join(folder, 'mesh.stl');
    try {
      await fs.writeFile(source, data, { flag: 'wx' });
      signal.throwIfAborted();
      const log = await new Promise((resolve, reject) => {
        const args = [
          'run',
          'trellis2',
          '--device',
          'vulkan',
          '--model-path',
          model,
          '--source',
          source,
          '--output',
          result,
          '--pipeline-type',
          '512',
          '--steps',
          '12',
          '--texture',
          'false',
          '--seed',
          '42',
        ];
        const proc = spawn(exe, args, {
          cwd: folder,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          signal,
        });
        let tail = '',
          expired = false,
          spawnError;
        const timer = setTimeout(
          () => {
            expired = true;
            proc.kill();
          },
          20 * 60 * 1000,
        );
        const capture = (chunk) => {
          tail = (tail + chunk.toString()).slice(-12000);
        };
        proc.stderr.on('data', capture);
        proc.stdout.on('data', capture);
        proc.once('error', (error) => {
          spawnError = error;
        });
        proc.once('close', (code) => {
          clearTimeout(timer);
          if (signal.aborted)
            return reject(Error('Image-to-mesh cancelled. No project was changed.'));
          if (expired) return reject(Error('TRELLIS.2 exceeded the 20-minute local limit.'));
          if (spawnError) return reject(spawnError);
          if (code !== 0)
            return reject(
              Error(
                'Local TRELLIS.2 did not finish: ' + tail.trim().split('\n').at(-1)?.slice(0, 300),
              ),
            );
          resolve(tail);
        });
      });
      signal.throwIfAborted();
      const info = await fs.stat(result);
      if (!info.isFile() || info.size > 84 + 50 * MAX_TRIANGLES)
        throw Error('Generated STL exceeds the preview limit.');
      const dataOut = await fs.readFile(result);
      return {
        data: dataOut.buffer.slice(dataOut.byteOffset, dataOut.byteOffset + dataOut.byteLength),
        triangles: validateStl(dataOut),
        gpuFallback: !/\bvulkan cpu_fallback=0 host_compute=0\b/.test(log),
      };
    } finally {
      const parent = path.resolve(os.tmpdir()),
        resolved = path.resolve(folder);
      if (
        path.dirname(resolved) === parent &&
        path.basename(resolved).startsWith('dabhand-imgmesh-')
      )
        await fs.rm(resolved, { recursive: true, force: true }).catch(() => {});
    }
  }
}
module.exports = { ImageMeshRuntime, validateStl, inspectPng };
