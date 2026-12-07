import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const production = process.argv.includes('--production');
let server;
if (!production) {
  const { createServer } = await import('vite');
  server = await createServer({ root, server: { host: '127.0.0.1', port: 5173 } });
  await server.listen();
}
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
if (server) env.DABHAND_DEV_URL = server.resolvedUrls.local[0];
const child = spawn(electron, ['.'], { cwd: root, env, stdio: 'inherit', windowsHide: false });
let closing = false;
async function close(code = 0) {
  if (closing) return;
  closing = true;
  child.kill();
  await server?.close();
  process.exit(code);
}
child.once('error', (error) => {
  console.error(error);
  close(1);
});
child.once('exit', (code) => close(code || 0));
process.once('SIGINT', () => close());
process.once('SIGTERM', () => close());
