import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
const require = createRequire(import.meta.url);
const { LocalRuntime } = require('../electron/runtime.cjs');

const rawPlan = () =>
  JSON.stringify({
    name: 'Cup',
    summary: 'Open cup with a 3 mm floor.',
    parts: [
      {
        id: 'new',
        name: 'Cup',
        group: 'Organizer',
        kind: 'cylinder',
        size: [40, 40, 50],
        basePosition: [0, 0, 0],
        rotation: [0, 0, 0],
        color: '#778899',
        features: [
          {
            operation: 'subtract',
            kind: 'cylinder',
            size: [34, 34, 50],
            basePosition: [0, 0, 3],
            rotation: [0, 0, 0],
          },
        ],
      },
    ],
  });
function runtime() {
  const instance = new LocalRuntime({ runtimeDir: '.', settingsFile: 'unused', logFile: 'unused' });
  instance.config = { contextSize: 16384, projector: 'local-projector.gguf' };
  instance.port = 12345;
  instance.start = vi.fn(async () => ({ state: 'ready' }));
  return instance;
}
const response = (content = rawPlan(), finish_reason = 'stop') =>
  new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason }] }));
afterEach(() => vi.unstubAllGlobals());

describe('local generation lifecycle and bounded requests', () => {
  it('uses loopback only, constrained features, a detailed budget and disabled thinking', async () => {
    const fetch = vi.fn(async () => response());
    vi.stubGlobal('fetch', fetch);
    const plan = await runtime().generate({ prompt: 'An open cup', quality: 'detailed' });
    expect(plan.parts).toHaveLength(1);
    expect(plan.features).toHaveLength(1);
    const [url, options] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:12345/v1/chat/completions');
    const body = JSON.parse(String(options.body));
    expect(body.chat_template_kwargs.enable_thinking).toBe(false);
    expect(body.max_tokens).toBe(7600);
    expect(body.response_format.json_schema.schema.properties.parts.maxItems).toBe(32);
  });
  it('matches the draft schema and output budget without mutating the detailed schema', async () => {
    const fetch = vi.fn(async () => response());
    vi.stubGlobal('fetch', fetch);
    const instance = runtime();
    await instance.generate({ prompt: 'Cup', quality: 'draft' });
    await instance.generate({ prompt: 'Cup', quality: 'detailed' });
    const bodies = fetch.mock.calls.map((call: any) => JSON.parse(call[1].body));
    expect(bodies[0].response_format.json_schema.schema.properties.parts.maxItems).toBe(16);
    expect(bodies[0].max_tokens).toBe(3600);
    expect(bodies[1].response_format.json_schema.schema.properties.parts.maxItems).toBe(32);
  });
  it('cancels during startup before issuing any generation request', async () => {
    const instance = runtime();
    let finish!: () => void;
    instance.start = () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const pending = instance.generate({ prompt: 'Cup' });
    const rejected = expect(pending).rejects.toThrow(/cancelled/);
    await instance.cancelGeneration();
    finish();
    await rejected;
    expect(fetch).not.toHaveBeenCalled();
    expect(instance.busy).toBe(false);
  });
  it('aborts in-flight inference and permits a subsequent generation', async () => {
    const instance = runtime();
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url, options) =>
          new Promise((_resolve, reject) => {
            options.signal.addEventListener('abort', () => reject(options.signal.reason), {
              once: true,
            });
            started();
          }),
      ),
    );
    const pending = instance.generate({ prompt: 'Cup' });
    const rejected = expect(pending).rejects.toThrow(/cancelled/);
    await ready;
    await expect(instance.generate({ prompt: 'Another cup' })).rejects.toThrow(/already running/);
    await instance.cancelGeneration();
    await rejected;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response()),
    );
    expect((await instance.generate({ prompt: 'Cup' })).parts).toHaveLength(1);
  });
  it('attempts one validation correction, but never loops indefinitely', async () => {
    const fetch = vi.fn(async () => response('not JSON'));
    vi.stubGlobal('fetch', fetch);
    await expect(runtime().generate({ prompt: 'Cup' })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(2);
    const body = JSON.parse(String((fetch.mock.calls[1] as any)[1].body));
    expect(body.messages.at(-1).content).toMatch(/failed validation/);
  });
  it('rejects truncated plans instead of offering partial geometry', async () => {
    const fetch = vi.fn(async () => response(rawPlan(), 'length'));
    vi.stubGlobal('fetch', fetch);
    await expect(runtime().generate({ prompt: 'Cup' })).rejects.toThrow(/too long/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('rejects oversized edit context and invalid quality before loading the model', async () => {
    const instance = runtime();
    await expect(instance.generate({ prompt: 'Edit', parts: Array(41).fill({}) })).rejects.toThrow(
      /40/,
    );
    await expect(instance.generate({ prompt: 'Cup', quality: 'unlimited' })).rejects.toThrow(
      /quality/,
    );
    expect(instance.start).not.toHaveBeenCalled();
  });
});
