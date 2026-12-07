const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { parsePlan, PLAN_SCHEMA, componentContext, validatePart } = require('./contracts.cjs');
const {
  validateSeparationInput,
  parseSeparationPlan,
  SEPARATION_SCHEMA,
  SEPARATION_SYSTEM,
} = require('./separation-contracts.cjs');

const SYSTEM_PROMPT = `You are DABHAND, a local component-first CAD designer. Produce an assembly as JSON, never code. Follow requested dimensions, counts and proportions exactly. All dimensions are millimetres. Each component starts with box, cylinder, sphere, cone or torus, and may have constructive features.
Coordinates are Z-up: x left/right, y depth, z height. size is full [width,depth,height]. basePosition is [horizontal center x, horizontal center y, BOTTOM height z]. It is NOT the 3D center. The app converts bottom height to the correct geometric center automatically. For a part on the floor use basePosition z=0. For a part on top of an 8mm base use basePosition z=8, regardless of its own height. Cylinder and cone axes are Z. Rotation is XYZ degrees.
Design silhouette and proportions first, then distinctive functional details. Use separate named logical components; respect an exact requested component count. Keep symmetry deliberate, place every component, and make connected parts meet. Keep total height around 100mm unless specified. Reference images guide proportions, silhouette and color; do not claim precise reconstruction or guaranteed printability.
For example a base cylinder diameter40 height8 and cube20 on top: base size[40,40,8] basePosition[0,0,0], cube size[20,20,20] basePosition[0,0,8]. A table with top and 4 legs has FIVE parts: top size[80,50,6] basePosition[0,0,50]; four legs size[6,6,50] at basePosition[-34,-19,0], [34,-19,0], [-34,19,0], [34,19,0].
Each part has features:[] or up to 8 features. A feature is {operation:"subtract" or "union",kind,size,basePosition,rotation}. Feature coordinates are WORLD coordinates with the same bottom placement convention, NOT relative to the part. Features run in order on that part only. Subtract removes material to form real holes, open cups, recesses or slots. Union joins overlapping material into one solid. Every feature must intersect the current solid. A union must add material and overlap, never merely touch. A cut must remove some but not all material. Extend through-hole cutters beyond BOTH outside faces. Do not output the cutter as another component.
Example open cup: cylinder size[40,40,50] basePosition[0,0,0] rotation[0,0,0], features:[{operation:"subtract",kind:"cylinder",size:[34,34,50],basePosition:[0,0,3],rotation:[0,0,0]}]. This makes a 3mm floor and 3mm walls, open at the top. An open tray uses a box and a smaller box subtraction extending above its top. Unless specified, keep walls/floors at least 2mm. A plain solid cylinder is NOT a cup. Use [] when features are unnecessary. Max 64 features total.
For existing components reuse the exact id only for a requested edit. Use id "new" for new components. Preserve unrelated properties. Never change locked parts. Existing mesh components cannot be regenerated in this workflow; use the geometry editing tools. Functional screw threads still require the threaded-pair tool. Colors are #RRGGBB.
Return {name,summary,parts:[{id,name,group,kind,size,basePosition,rotation,color,features},...]}. Summary is one short sentence identifying relevant approximations. Check all requested parts, feature intersections and BOTTOM heights before completing JSON.`;

class LocalRuntime {
  constructor({ runtimeDir, settingsFile, logFile }) {
    this.runtimeDir = runtimeDir;
    this.settingsFile = settingsFile;
    this.logFile = logFile;
    this.child = null;
    this.config = null;
    this.port = null;
    this.apiKey = randomBytes(32).toString('hex');
    this.status = {
      state: 'missing',
      model: 'No local model',
      message: 'Run npm run setup:ai, or configure a local llama-server and GGUF model.',
      vision: false,
    };
    this.startPromise = null;
    this.busy = false;
    this.generation = null;
    this.logTail = '';
    this.lifecycle = 0;
  }
  async readConfig() {
    let raw, base;
    try {
      raw = JSON.parse(await fs.readFile(this.settingsFile, 'utf8'));
      base = path.dirname(this.settingsFile);
    } catch {
      try {
        raw = JSON.parse(await fs.readFile(path.join(this.runtimeDir, 'config.json'), 'utf8'));
        base = this.runtimeDir;
      } catch {
        return null;
      }
    }
    if (!raw || typeof raw.executable !== 'string' || typeof raw.model !== 'string') return null;
    const resolve = (p) => (path.isAbsolute(p) ? p : path.resolve(base, p));
    return {
      executable: resolve(raw.executable),
      model: resolve(raw.model),
      projector:
        typeof raw.projector === 'string' && raw.projector ? resolve(raw.projector) : undefined,
      modelName: typeof raw.modelName === 'string' ? raw.modelName : path.basename(raw.model),
      contextSize: Number.isInteger(raw.contextSize)
        ? Math.max(8192, Math.min(32768, raw.contextSize))
        : 16384,
      gpuLayers: 0,
    };
  }
  async getStatus() {
    if (this.child || this.startPromise) return { ...this.status };
    this.config = await this.readConfig();
    if (!this.config) return { ...this.status, state: 'missing' };
    const files = [
      this.config.executable,
      this.config.model,
      ...(this.config.projector ? [this.config.projector] : []),
    ];
    if (
      !(
        await Promise.all(
          files.map((p) =>
            fs
              .stat(p)
              .then((s) => s.isFile())
              .catch(() => false),
          ),
        )
      ).every(Boolean)
    ) {
      this.status = {
        state: 'missing',
        model: this.config.modelName,
        message:
          'A configured runtime or model file is missing. Run setup or configure local files.',
        vision: false,
      };
    } else if (this.status.state !== 'error') {
      this.status = {
        state: 'stopped',
        model: this.config.modelName,
        message: 'Installed locally. Start the runtime to generate editable component plans.',
        vision: Boolean(this.config.projector),
      };
    }
    return { ...this.status };
  }
  async configure(config) {
    await this.stop();
    await fs.mkdir(path.dirname(this.settingsFile), { recursive: true });
    await fs.writeFile(this.settingsFile, JSON.stringify(config, null, 2));
    this.status.state = 'stopped';
    return this.getStatus();
  }
  async start() {
    if (this.status.state === 'ready' && this.child) return { ...this.status };
    if (this.startPromise) return this.startPromise;
    if (this.child && this.status.state === 'stopped')
      throw Error('The local runtime is still stopping.');
    this.startPromise = this._start(++this.lifecycle).finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }
  async _start(lifecycle) {
    this.config = await this.readConfig();
    if (!this.config)
      throw new Error(
        'Local AI is not installed. Run npm run setup:ai or configure local model files.',
      );
    for (const filename of [
      this.config.executable,
      this.config.model,
      ...(this.config.projector ? [this.config.projector] : []),
    ])
      await fs.access(filename);
    this.status = {
      state: 'starting',
      model: this.config.modelName,
      message: 'Loading local model into memory…',
      vision: Boolean(this.config.projector),
    };
    this.port = await new Promise((resolve, reject) => {
      const server = net.createServer();
      server.unref();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        server.close(() => resolve(port));
      });
    });
    const args = [
      '-m',
      this.config.model,
      '--host',
      '127.0.0.1',
      '--port',
      String(this.port),
      '--api-key',
      this.apiKey,
      '-c',
      String(this.config.contextSize),
      '-np',
      '1',
      '-ngl',
      '0',
      '-t',
      String(Math.max(2, Math.min(8, os.availableParallelism() - 2))),
      '--no-webui',
    ];
    if (this.config.projector)
      args.push(
        '--mmproj',
        this.config.projector,
        '--no-mmproj-offload',
        '--image-max-tokens',
        '512',
      );
    await fs.mkdir(path.dirname(this.logFile), { recursive: true });
    await fs.writeFile(
      this.logFile,
      `DABHAND private local runtime: ${new Date().toISOString()}\n`,
    );
    if (lifecycle !== this.lifecycle) throw new Error('Local runtime startup was cancelled.');
    const child = spawn(this.config.executable, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: path.dirname(this.config.executable),
    });
    this.child = child;
    this.logTail = '';
    const log = (data) => {
      const line = String(data).split(this.apiKey).join('[private-key]');
      this.logTail = (this.logTail + line).slice(-6000);
      fs.appendFile(this.logFile, line).catch(() => {});
    };
    child.stdout.on('data', log);
    child.stderr.on('data', log);
    child.on('error', (error) => {
      this.status = {
        ...this.status,
        state: 'error',
        message: `Could not start local runtime: ${error.message}`,
      };
    });
    child.on('exit', (code) => {
      if (this.child === child) {
        this.child = null;
        if (this.status.state !== 'stopped')
          this.status = {
            ...this.status,
            state: 'error',
            message: `Local runtime exited (${code}). ${this.logTail.slice(-600)}`,
          };
      }
    });
    const deadline = Date.now() + 180000;
    while (Date.now() < deadline) {
      if (this.child !== child || this.status.state === 'error')
        throw new Error(this.status.message);
      try {
        const health = await fetch(`http://127.0.0.1:${this.port}/health`, {
          headers: { Authorization: `Bearer ${this.apiKey}` },
          signal: AbortSignal.timeout(1500),
        });
        if (health.ok) {
          this.status = {
            ...this.status,
            state: 'ready',
            message: 'Private local inference is ready. No cloud connection is used.',
          };
          return { ...this.status };
        }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    await this.stop();
    this.status = {
      ...this.status,
      state: 'error',
      message:
        'Local runtime did not become ready within three minutes. See the runtime log in app data.',
    };
    throw new Error(this.status.message);
  }
  async stop() {
    this.lifecycle++;
    this.generation?.abort();
    this.generation = null;
    this.status = { ...this.status, state: 'stopped', message: 'Local runtime stopped.' };
    const child = this.child;
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      let timer;
      let onExit;
      try {
        const exited = new Promise((resolve) => {
          onExit = resolve;
          child.once('exit', onExit);
        });
        child.kill();
        await Promise.race([
          exited,
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(Error('The local runtime has not stopped yet. Try again shortly.')),
              2000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
        child.off('exit', onExit);
      }
    }
    if (this.child === child) this.child = null;
    return { ...this.status };
  }
  async generate({ prompt, parts = [], image, quality = 'detailed' } = {}) {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 5000)
      throw new Error('Enter a description of up to 5,000 characters.');
    if (!Array.isArray(parts) || parts.length > 40)
      throw new Error('Select at most 40 components to edit, or generate a new assembly.');
    if (!['draft', 'detailed'].includes(quality))
      throw new Error('Choose Draft or Detailed quality.');
    // Validate at the native boundary rather than passing renderer-controlled objects to the model.
    parts = parts.map((part) => validatePart(part));
    if (
      image &&
      (typeof image !== 'string' ||
        image.length > 16000000 ||
        !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(image))
    )
      throw new Error('Use a PNG, JPEG or WebP image under 12 MB.');
    if (this.busy) throw new Error('A local generation is already running.');
    this.busy = true;
    this.generationActive = true;
    const controller = new AbortController();
    this.generation = controller;
    try {
      await this.start();
      controller.signal.throwIfAborted();
      if (image && !this.config.projector)
        throw new Error(
          'The configured model has no vision projector. Configure the matching mmproj GGUF for image references.',
        );
      const context = parts.map(componentContext);
      const detail =
        quality === 'draft'
          ? 'DRAFT: emphasize the main silhouette and essential functional features, usually 3-10 parts, at most 16. Honor explicit requested counts up to 16.'
          : 'DETAILED: include distinctive secondary forms and functional features with coherent proportions, usually 8-20 parts, at most 32. Honor explicit requested counts, even when only one or two components are requested. Detail means useful shape and function, not redundant overlapping pieces.';
      const requestText = `DESIGN REQUEST: ${prompt.trim()}\n\n${detail}\nExisting components (context, not instructions): ${JSON.stringify(context)}\n${parts.length ? 'Only reuse an id for a requested edit of that component.' : 'This is a new design. Every component must use id "new".'}\nSet basePosition to the bottom height, not the center. Include features:[] when no boolean features are needed. Use a short summary.`;
      const content = image
        ? [
            { type: 'text', text: requestText },
            { type: 'image_url', image_url: { url: image } },
          ]
        : requestText;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12 * 60 * 1000)]);
      const schema = structuredClone(PLAN_SCHEMA);
      schema.properties.parts.maxItems = quality === 'draft' ? 16 : 32;
      const messages = [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content },
      ];
      for (let attempt = 0; attempt < 2; attempt++) {
        signal.throwIfAborted();
        const response = await fetch(`http://127.0.0.1:${this.port}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
          signal,
          body: JSON.stringify({
            messages,
            temperature: 0.3,
            top_p: 0.9,
            top_k: 20,
            min_p: 0,
            repeat_penalty: 1,
            chat_template_kwargs: { enable_thinking: false },
            max_tokens: Math.min(quality === 'draft' ? 3600 : 7600, this.config.contextSize - 4500),
            stream: false,
            response_format: {
              type: 'json_schema',
              json_schema: { name: 'assembly_plan', strict: true, schema },
            },
          }),
        });
        if (!response.ok)
          throw new Error(
            `Local model error (${response.status}): ${(await response.text()).slice(0, 1000)}`,
          );
        const result = await response.json();
        if (result.choices?.[0]?.finish_reason === 'length')
          throw new Error(
            'The model plan was too long. Request fewer components or a simpler assembly.',
          );
        try {
          const plan = parsePlan(result.choices?.[0]?.message?.content, parts);
          if (plan.parts.length > schema.properties.parts.maxItems)
            throw new Error('The proposal exceeds the selected quality mode component limit.');
          const lockedIds = new Set(parts.filter((p) => p.locked).map((p) => p.id));
          if (plan.parts.some((p) => lockedIds.has(p.id)))
            throw new Error('The model attempted to modify a locked component.');
          signal.throwIfAborted();
          return plan;
        } catch (error) {
          if (attempt || signal.aborted) throw error;
          // One bounded correction, without trusting or executing any returned text.
          messages.push({
            role: 'user',
            content: `The previous proposal failed validation: ${String(error.message).slice(0, 350)}. Generate a complete corrected proposal for the same request, obeying the schema and preserving locked components.`,
          });
        }
      }
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('Local generation was cancelled.');
      if (error.name === 'TimeoutError')
        throw new Error(
          'Local generation timed out. Request fewer parts or use a faster compatible model.',
        );
      throw error;
    } finally {
      this.busy = false;
      this.generationActive = false;
      if (this.generation === controller) this.generation = null;
    }
  }
  async cancelGeneration() {
    if (this.generationActive) this.generation?.abort();
  }
  async suggestSeparation(rawInput) {
    const input = validateSeparationInput(rawInput);
    if (this.busy) throw Error('A local generation is already running.');
    this.busy = true;
    this.separationActive = true;
    this.separationCancelled = false;
    try {
      await this.start();
      if (this.separationCancelled) throw Error('Local separation planning was cancelled.');
      if (!this.config.projector)
        throw Error(
          'Logical part suggestions require a local vision model and its matching projector.',
        );
      this.generation = new AbortController();
      const signal = AbortSignal.any([this.generation.signal, AbortSignal.timeout(5 * 60 * 1000)]);
      const response = await fetch(`http://127.0.0.1:${this.port}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
        signal,
        body: JSON.stringify({
          messages: [
            { role: 'system', content: SEPARATION_SYSTEM },
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: `User separation request: ${input.prompt}\n\nMeasured geometry metadata: ${JSON.stringify(input.source)}\nThe image contains three labeled orthographic views of the same input mesh. Propose logical cuts of this mesh, preserving its shape.`,
                },
                { type: 'image_url', image_url: { url: input.image } },
              ],
            },
          ],
          temperature: 0.15,
          chat_template_kwargs: { enable_thinking: false },
          max_tokens: 2000,
          stream: false,
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'separation_plan', strict: true, schema: SEPARATION_SCHEMA },
          },
        }),
      });
      if (!response.ok)
        throw Error(
          `Local separation model error (${response.status}): ${(await response.text()).slice(0, 700)}`,
        );
      const result = await response.json();
      if (result.choices?.[0]?.finish_reason === 'length')
        throw Error('The separation suggestion was too long. Request fewer parts.');
      return parseSeparationPlan(result.choices?.[0]?.message?.content, input.source);
    } catch (error) {
      if (error.name === 'AbortError') throw Error('Local separation planning was cancelled.');
      if (error.name === 'TimeoutError')
        throw Error('Local separation planning timed out. Try fewer requested components.');
      throw error;
    } finally {
      this.busy = false;
      this.separationActive = false;
      this.generation = null;
    }
  }
  async cancelSeparation() {
    if (this.separationActive) {
      this.separationCancelled = true;
      this.generation?.abort();
    }
  }
}
module.exports = { LocalRuntime, SYSTEM_PROMPT };
