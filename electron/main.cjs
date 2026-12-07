const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomBytes } = require('node:crypto');
const { validateProject } = require('./contracts.cjs');
const { LocalRuntime } = require('./runtime.cjs');
const { ImageMeshRuntime } = require('./image-mesh.cjs');

app.setName('DABHAND Studio');
const profileArgument = process.argv.find((arg) => arg.startsWith('--profile-dir='));
if (profileArgument) {
  const profilePath = profileArgument.slice('--profile-dir='.length);
  if (!path.isAbsolute(profilePath)) throw Error('The profile directory must be absolute.');
  app.setPath('userData', profilePath);
}
const smokeTest = process.argv.includes('--smoke-test') || process.env.DABHAND_SMOKE === '1';
let window,
  runtime,
  imageMeshRuntime,
  recoveryQueue = Promise.resolve(),
  quitting = false;
let allowClose = false,
  closePending = false,
  closeTimer;
if (!app.isPackaged && process.env.DABHAND_TEST_DATA)
  app.setPath('userData', path.resolve(process.env.DABHAND_TEST_DATA));
const allowedProjectPaths = new Set();
const indexPath = path.join(__dirname, '..', 'dist', 'index.html');
const devUrl =
  !app.isPackaged &&
  /^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(process.env.DABHAND_DEV_URL || '')
    ? process.env.DABHAND_DEV_URL
    : null;
const maxFile = 200 * 1024 * 1024;
async function atomicWrite(filename, data) {
  const temp = `${filename}.${randomBytes(6).toString('hex')}.tmp`;
  await fs.mkdir(path.dirname(filename), { recursive: true });
  try {
    await fs.writeFile(temp, data);
    await fs.rename(temp, filename);
  } catch (error) {
    await fs.unlink(temp).catch(() => {});
    throw error;
  }
}
function trustedSender(event) {
  if (event.sender !== window?.webContents || event.senderFrame !== window?.webContents.mainFrame)
    throw new Error('Untrusted desktop request.');
  const url = event.senderFrame.url;
  if (
    !(devUrl
      ? new URL(url).origin === new URL(devUrl).origin
      : url === pathToFileURL(indexPath).href)
  )
    throw new Error('Untrusted desktop origin.');
}
function handle(name, fn) {
  ipcMain.handle(`dabhand:${name}`, async (event, ...args) => {
    trustedSender(event);
    return fn(...args);
  });
}
async function readBounded(filename, maximum = maxFile) {
  const stats = await fs.stat(filename);
  if (!stats.isFile() || stats.size > maximum)
    throw new Error(`File exceeds the ${(maximum / 1048576).toFixed(0)} MB limit.`);
  return fs.readFile(filename);
}
function safeName(value, fallback) {
  return typeof value === 'string'
    ? path
        .basename(value)
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
        .slice(0, 140) || fallback
    : fallback;
}
let imageRequest = null;
function registerHandlers() {
  const recoveryFile = path.join(app.getPath('userData'), 'recovery.dabhand');
  handle('open-project', async () => {
    const result = await dialog.showOpenDialog(window, {
      title: 'Open DABHAND project',
      properties: ['openFile'],
      filters: [{ name: 'DABHAND project', extensions: ['dabhand', 'json'] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const filename = result.filePaths[0];
    let input;
    try {
      input = JSON.parse((await readBounded(filename)).toString('utf8'));
    } catch (error) {
      throw new Error(`Could not read project: ${error.message}`);
    }
    const project = validateProject(input);
    allowedProjectPaths.add(filename);
    return { path: filename, project };
  });
  handle('save-project', async (input, requestedPath) => {
    const project = validateProject(input);
    let filename =
      typeof requestedPath === 'string' && allowedProjectPaths.has(requestedPath)
        ? requestedPath
        : null;
    if (!filename) {
      const result = await dialog.showSaveDialog(window, {
        title: 'Save DABHAND project',
        defaultPath: `${safeName(project.name, 'Untitled')}.dabhand`,
        filters: [{ name: 'DABHAND project', extensions: ['dabhand'] }],
      });
      if (result.canceled || !result.filePath) return null;
      filename = result.filePath;
    }
    const json = JSON.stringify(project);
    if (Buffer.byteLength(json) > maxFile)
      throw new Error('Project exceeds the 200 MB save limit.');
    await atomicWrite(filename, json);
    allowedProjectPaths.add(filename);
    return filename;
  });
  handle('export-file', async (input) => {
    if (
      !input ||
      !(
        typeof input.data === 'string' ||
        input.data instanceof ArrayBuffer ||
        ArrayBuffer.isView(input.data)
      )
    )
      throw new Error('Invalid export data.');
    const data =
      typeof input.data === 'string'
        ? input.data
        : input.data instanceof ArrayBuffer
          ? Buffer.from(input.data)
          : Buffer.from(input.data.buffer, input.data.byteOffset, input.data.byteLength);
    if (Buffer.byteLength(data) > maxFile) throw new Error('Export exceeds the 200 MB limit.');
    const name = safeName(input.name, 'model.stl');
    const extension = path.extname(name).slice(1).toLowerCase();
    if (!['stl', 'obj', '3mf', 'zip', 'json'].includes(extension))
      throw new Error('Unsupported export format.');
    const result = await dialog.showSaveDialog(window, {
      title: 'Export model',
      defaultPath: name,
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    });
    if (result.canceled || !result.filePath) return null;
    await atomicWrite(result.filePath, data);
    return result.filePath;
  });
  handle('open-mesh', async () => {
    const result = await dialog.showOpenDialog(window, {
      title: 'Import STL mesh (millimetres)',
      properties: ['openFile'],
      filters: [{ name: 'STL mesh', extensions: ['stl'] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const filename = result.filePaths[0],
      data = await readBounded(filename, 100 * 1024 * 1024);
    return {
      name: path.basename(filename),
      data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
    };
  });
  handle('choose-image', async () => {
    const result = await dialog.showOpenDialog(window, {
      title: 'Choose visual reference',
      properties: ['openFile'],
      filters: [{ name: 'Image', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const filename = result.filePaths[0],
      data = await readBounded(filename, 24 * 1024 * 1024);
    let image = nativeImage.createFromBuffer(data);
    if (image.isEmpty()) throw new Error('The selected file could not be read as an image.');
    const size = image.getSize();
    if (Math.max(size.width, size.height) > 1024)
      image = image.resize(size.width > size.height ? { width: 1024 } : { height: 1024 });
    return { name: path.basename(filename), dataUrl: image.toDataURL() };
  });
  handle('save-recovery', async (input) => {
    const project = validateProject(input);
    const json = JSON.stringify(project);
    if (Buffer.byteLength(json) > maxFile) throw new Error('Recovery exceeds the 200 MB limit.');
    recoveryQueue = recoveryQueue.catch(() => {}).then(() => atomicWrite(recoveryFile, json));
    return recoveryQueue;
  });
  handle('load-recovery', async () => {
    try {
      return validateProject(JSON.parse((await readBounded(recoveryFile)).toString('utf8')));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new Error(`Recovery file could not be loaded: ${error.message}`);
    }
  });
  handle('runtime-status', () => runtime.getStatus());
  handle('runtime-start', () => {
    if (imageRequest)
      throw Error('Wait for the image model to finish before starting the text model.');
    return runtime.start();
  });
  handle('runtime-stop', () => runtime.stop());
  handle('runtime-configure', async () => {
    const executable = await dialog.showOpenDialog(window, {
      title: 'Select your llama-server executable',
      properties: ['openFile'],
      filters: [
        { name: 'llama-server', extensions: process.platform === 'win32' ? ['exe'] : ['*'] },
      ],
    });
    if (executable.canceled) return runtime.getStatus();
    const model = await dialog.showOpenDialog(window, {
      title: 'Select a compatible GGUF language model',
      properties: ['openFile'],
      filters: [{ name: 'GGUF model', extensions: ['gguf'] }],
    });
    if (model.canceled) return runtime.getStatus();
    const vision = await dialog.showMessageBox(window, {
      type: 'question',
      title: 'Vision model',
      message: 'Does this model have a matching multimodal projector?',
      detail: 'Choose it to enable image references. Text models work without one.',
      buttons: ['Text only', 'Choose projector', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    });
    if (vision.response === 2) return runtime.getStatus();
    let projector;
    if (vision.response === 1) {
      const result = await dialog.showOpenDialog(window, {
        title: 'Select the matching mmproj GGUF',
        properties: ['openFile'],
        filters: [{ name: 'Multimodal projector', extensions: ['gguf'] }],
      });
      if (result.canceled) return runtime.getStatus();
      projector = result.filePaths[0];
    }
    return runtime.configure({
      executable: executable.filePaths[0],
      model: model.filePaths[0],
      projector,
      modelName: path.basename(model.filePaths[0]),
    });
  });
  handle('image-mesh-ready', () => imageMeshRuntime.ready());
  function validateMeshImage(data) {
    if (!(data instanceof ArrayBuffer) || data.byteLength > 24 * 1024 * 1024)
      throw Error('Choose a transparent PNG under 24 MB.');
    const input = Buffer.from(data);
    imageMeshRuntime.validateInput(input);
    return input;
  }
  handle('image-mesh-validate', (data) => {
    validateMeshImage(data);
  });
  handle('image-mesh-generate', async ({ name, data } = {}) => {
    if (imageRequest) throw Error('An image mesh is already running.');
    if (runtime.startPromise || runtime.busy)
      throw Error('Wait for the active text or vision job to finish before switching models.');
    const request = new AbortController();
    imageRequest = request;
    try {
      if (!(await imageMeshRuntime.ready()))
        throw Error('The optional TRELLIS.2 model is not installed.');
      request.signal.throwIfAborted();
      const input = validateMeshImage(data);
      const textProcess = runtime.child;
      if (textProcess) {
        await runtime.stop();
        if (textProcess.pid && textProcess.exitCode === null && textProcess.signalCode === null)
          throw Error(
            'The text model has not stopped. Wait for it to close before retrying TRELLIS.2.',
          );
      }
      request.signal.throwIfAborted();
      return {
        ...(await imageMeshRuntime.generate(input)),
        name: path.parse(safeName(name, 'Image mesh')).name || 'Image mesh',
      };
    } finally {
      if (imageRequest === request) imageRequest = null;
    }
  });
  handle('image-mesh-cancel', async () => {
    imageRequest?.abort();
    await imageMeshRuntime.cancel();
  });
  handle('generate', (input) => {
    if (imageRequest)
      throw Error('Wait for the image model to finish before starting text generation.');
    return runtime.generate(input);
  });
  handle('cancel-generation', () => runtime.cancelGeneration());
  handle('suggest-separation', (input) => {
    if (imageRequest)
      throw Error('Wait for the image model to finish before running vision separation.');
    return runtime.suggestSeparation(input);
  });
  handle('cancel-separation', () => runtime.cancelSeparation());
}
async function createWindow() {
  window = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1120,
    minHeight: 740,
    backgroundColor: '#11131b',
    title: 'DABHAND Studio',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    show: false,
    webPreferences: {
      backgroundThrottling: !smokeTest,
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  const closeFailed = async (message) => {
    clearTimeout(closeTimer);
    closePending = false;
    if (!window || window.isDestroyed()) return;
    await dialog.showMessageBox(window, {
      type: 'error',
      title: 'Workspace recovery was not saved',
      message: 'DABHAND has kept your workspace open.',
      detail: message + '\nSave the project manually before trying to close again.',
      buttons: ['Keep working'],
    });
  };
  ipcMain.on('dabhand:close-ready', (event, result) => {
    try {
      trustedSender(event);
    } catch {
      return;
    }
    if (!closePending) return;
    clearTimeout(closeTimer);
    if (result?.ok) {
      allowClose = true;
      closePending = false;
      window.close();
    } else
      void closeFailed(String(result?.error || 'The renderer could not save the current project.'));
  });
  window.on('close', (event) => {
    if (allowClose) return;
    event.preventDefault();
    if (closePending) return;
    closePending = true;
    window.webContents.send('dabhand:before-close');
    closeTimer = setTimeout(
      () => void closeFailed('The workspace did not respond within ten seconds.'),
      10000,
    );
  });
  const session = window.webContents.session;
  session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  session.webRequest.onHeadersReceived((details, callback) => {
    const connect = devUrl
      ? `'self' ${new URL(devUrl).origin} ws://${new URL(devUrl).host}`
      : "'self'";
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'${devUrl ? " 'unsafe-inline'" : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src ${connect}; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-src 'none'`,
        ],
      },
    });
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== (devUrl || pathToFileURL(indexPath).href)) event.preventDefault();
  });
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.once('ready-to-show', () => {
    if (!smokeTest) window.show();
  });
  if (devUrl) await window.loadURL(devUrl);
  else await window.loadFile(indexPath);
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (window) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    }
  });
  app
    .whenReady()
    .then(async () => {
      runtime = new LocalRuntime({
        runtimeDir: app.isPackaged
          ? path.join(process.resourcesPath, 'runtime')
          : path.join(__dirname, '..', 'runtime'),
        settingsFile: path.join(app.getPath('userData'), 'runtime-settings.json'),
        logFile: path.join(app.getPath('userData'), 'runtime.log'),
      });
      imageMeshRuntime = new ImageMeshRuntime({
        directory: path.join(
          app.getPath('appData'),
          'DABHAND Studio',
          'optional-models',
          'trellis2',
        ),
        nativeImage,
      });
      Menu.setApplicationMenu(null);
      registerHandlers();
      await createWindow();
      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
      });
    })
    .catch((error) => {
      dialog.showErrorBox('DABHAND could not start', error.stack || error.message);
      app.exit(1);
    });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (quitting) return;
    if (window && !window.isDestroyed() && !allowClose) {
      event.preventDefault();
      window.close();
      return;
    }
    quitting = true;
    imageRequest?.abort();
    event.preventDefault();
    Promise.allSettled([runtime?.stop(), imageMeshRuntime?.cancel(), recoveryQueue]).finally(() =>
      app.exit(0),
    );
  });
}
module.exports = { atomicWrite };
