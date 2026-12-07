import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { spawnDesktop } from './launch.mjs';

// Exercise the interactive launcher itself: a hidden smoke-test BrowserWindow
// cannot catch Windows startup flags suppressing the real application window.
assert.equal(process.platform, 'win32');
const run = promisify(execFile);
const executable = path.resolve(process.argv[2]);
const output = path.resolve(process.env.DABHAND_TEST_RESULTS || 'test-results');
const profile = path.join(output, 'launcher-profile-' + Date.now());
await mkdir(profile, { recursive: true });
const child = await spawnDesktop(executable, [`--profile-dir=${profile}`]);
assert(Number.isInteger(child.pid) && child.pid > 0);
const closed = new Promise((resolve) => child.once('exit', resolve));
const powershell = (script) =>
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    timeout: 30000,
  });
let verified = false;
try {
  const { stdout } = await powershell(`
    $ErrorActionPreference = 'Stop'
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    do {
      $desktop = Get-Process -Id ${child.pid}
      $desktop.Refresh()
      if ($desktop.MainWindowHandle -ne 0) {
        [PSCustomObject]@{ pid = $desktop.Id; title = $desktop.MainWindowTitle; path = $desktop.Path; visible = $true } | ConvertTo-Json -Compress
        exit 0
      }
      Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'The interactive launcher started a process but no visible main window appeared.'
  `);
  const window = JSON.parse(stdout.trim());
  assert.equal(window.pid, child.pid);
  assert.equal(window.title, 'DABHAND Studio');
  assert.equal(path.resolve(window.path).toLowerCase(), executable.toLowerCase());
  await writeFile(
    path.join(output, 'launcher-verification.json'),
    JSON.stringify({ executable, profile, window }, null, 2),
  );
  // Let the renderer finish mounting its normal close/recovery handshake.
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await powershell(`
    $ErrorActionPreference = 'Stop'
    $desktop = Get-Process -Id ${child.pid}
    if (-not $desktop.CloseMainWindow()) { throw 'The verified window did not accept a normal close request.' }
  `);
  let timer;
  try {
    const code = await Promise.race([
      closed,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('The launcher test did not close normally.')), 15000);
      }),
    ]);
    assert.equal(code, 0);
  } finally {
    clearTimeout(timer);
  }
  verified = true;
  console.log('PASS: actual desktop launcher opened a visible DABHAND window and closed normally in isolated test storage.');
} finally {
  // Only this newly spawned isolated test instance is eligible for cleanup.
  if (!verified && child.exitCode === null)
    await run('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).catch(() => {});
}
