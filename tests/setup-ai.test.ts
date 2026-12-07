import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { parseSetupArgs, readRuntimeArchive } from '../scripts/setup-ai.mjs';

const bytes = strToU8('fixture');
const archive = (names: string[]) =>
  zipSync(Object.fromEntries(names.map((name) => [name, bytes])));

describe('offline runtime installer contracts', () => {
  it('reads a flat Windows runtime bundle and preserves each entry', () => {
    const entries = readRuntimeArchive(
      archive(['llama-server.exe', 'ggml.dll', 'LICENSE-LLVM-OpenMP']),
    );
    expect(entries.map(({ name }) => name)).toEqual([
      'llama-server.exe',
      'ggml.dll',
      'LICENSE-LLVM-OpenMP',
    ]);
    expect(entries[0].data).toEqual(bytes);
  });
  it.each([
    '../outside.dll',
    'subdir/inside.dll',
    'subdir\\inside.dll',
    'C:outside.dll',
    'NUL.dll',
  ])('rejects unsafe or nested archive entry %s', (name) =>
    expect(() => readRuntimeArchive(archive(['llama-server.exe', name]))).toThrow(),
  );
  it('rejects aliases and archives without a server', () => {
    expect(() => readRuntimeArchive(archive(['llama-server.exe', 'LLAMA-SERVER.exe']))).toThrow();
    expect(() => readRuntimeArchive(archive(['ggml.dll']))).toThrow();
  });
  it('chooses quality by default and accepts the explicit offline fallback', () => {
    expect(parseSetupArgs([])).toBe('quality');
    expect(parseSetupArgs(['--model', 'fast'])).toBe('fast');
    expect(() => parseSetupArgs(['--model', 'unknown'])).toThrow();
  });
});
