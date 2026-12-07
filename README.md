# DABHAND Studio

A standalone Windows desktop modelling workspace built around **editable components**, with a dedicated local AI model and runtime. Projects, geometry operations, image references, and inference stay on the computer. The interface follows the supplied CyberGuardian workspace reference.

**[Download the Windows x64 preview](https://github.com/Codi3And3rson/DABHAND/releases/download/v0.2.0-preview.1/DABHAND-Studio-0.2.0-Windows-x64.zip)** · [Release notes and SHA-256](https://github.com/Codi3And3rson/DABHAND/releases/tag/v0.2.0-preview.1)

Extract the entire ZIP and open `DABHAND Studio.exe`. This unsigned portable preview needs no installer or Node.js. Manual modeling and STL/3MF export work without AI. To use local AI, follow the [source setup instructions](#first-time-setup-on-windows) below.

## Screenshots

![DABHAND Studio running on Windows with the CyberGuardian sample and the model creation panel open](docs/screenshots/studio.png)

*The Windows desktop app with the CyberGuardian sample loaded.*

![DABHAND previewing a mesh split into four parts with the cut planes and volume check displayed](docs/screenshots/part-separation.png)

*Previewing the separated parts of an imported sample before applying the cuts.*

## First-time setup on Windows

**The Git repo does not include an installer, model weights, or the AI runtime.** To run the desktop app from source, use Windows x64, Git, and Node.js 24 or later.

```powershell
git clone https://github.com/Codi3And3rson/DABHAND.git
cd DABHAND
npm ci
npm run setup:ai
npm run dev
```

- **Default (about 6.6 GB):** `npm run setup:ai` downloads and verifies Qwen3.5 9B, its matching vision projector, and the llama.cpp runtime.
- **Smaller option (about 3 GB):** Run `npm run setup:ai -- --model fast` **instead** to install Qwen3-VL 4B.
- **No AI:** Skip `npm run setup:ai` to use manual editing and STL import/export. Optional TRELLIS.2 image-to-mesh assets are separate and are not installed by either setup command.

The setup script stores the assets in the local `runtime/` folder and reuses verified files. You need internet access for initial setup; inference runs locally. Once DABHAND opens, choose **Local AI → Start runtime**, or select **Generate** to load the configured model on demand. See [Develop and reproduce](#develop-and-reproduce) for builds and packaging.

## Open an existing local build

After building locally, double-click **`Launch DABHAND.cmd`** to open the latest verified build. The launcher reads `release/last-good.json` and verifies the packaged application before starting it; until the first verified build, it falls back to `release/win-unpacked/DABHAND Studio.exe`. The launcher uses the installed Node.js development runtime. You can also directly open the `.exe` in the dated `release/builds/<build-id>/win-unpacked` folder; that packaged application needs neither Node.js nor a cloud account. Keep the entire `win-unpacked` folder together, including `resources/runtime`.

Open **Local AI → Start runtime**, or enter a prompt and choose **Generate**. The first prompt loads the model. Review the proposed components, then apply them to the current project or use them as a new assembly. The default quality profile uses Qwen3.5 9B with a matching vision projector; the faster fallback uses Qwen3-VL 4B. Both accept text and reference images and run locally on the CPU. Use Draft for quicker simple plans, or Detailed for features such as holes and cavities. Review the 3D preview and inspect the geometry before applying or printing.

The included CyberGuardian is a 28-part geometric sample. Select parts in the tree or viewport; Ctrl/Shift-click selects multiple parts. The first selected part is the primary operand for subtraction and pin creation.

## Turn a reference image into a mesh

Drag the **Create a model** title bar to place the floating panel anywhere inside the work area. Focus the title bar and use the arrow keys to move it by keyboard (hold Shift for larger moves). DABHAND remembers the position, and the title bar has a **Reset panel position** button. Moving it does not change your prompt or attached image.

In **Create a model**, choose an outcome:

- **Describe a model**: Type a prompt and optionally add a reference image. Choose whether to create a new object or edit selected components. **Advanced** contains the detail setting and local AI configuration. Enter adds a new line; Ctrl+Enter generates a preview.
- **Turn image into mesh**: Drop one transparent PNG or browse for it. Check the thumbnail, replace or remove it, and set **Target height (mm)** (10–240 mm, default 60). Attaching does not stop the text model. Clicking **Generate preview** switches from idle Qwen to TRELLIS.2 if needed. The optional Vulkan model is reused from the Lab install and runs locally.

The two modes keep their own inputs while DABHAND is open, including after a failed or cancelled run. Review the proposal before applying it. Print export identifies open or invalid components that block export.
Use the regular launcher for daily work. The Lab launcher remains available with separate recovery storage; do not run generation in both apps at the same time.

## Implemented in v0.2

| Workflow | Behavior |
| --- | --- |
| Local AI | Text and image references produce validated component plans that can subtract or join bounded primitive shapes in Detailed mode. The 3D preview shows the resulting solid geometry before any edits are applied. Existing component ids support requested replacements. Model text is never executed as code. |
| Component editing | Boxes, cylinders, spheres, cones, and tori; dimensions, position, rotation, scale, groups, colors, visibility, locking, duplicate/delete, and undo/redo. |
| Inspection | Interactive 3D viewport, perspective and orthographic cameras, transform gizmos, wireframe, visual section plane, exploded assembly, and printable bed. |
| Intelligent separation | Measured cross-section neck detection, local vision-guided cut/name proposals, editable plane preview, closed components, preserved cavities, volume conservation and pairwise overlap checks, transactional apply and undo. |
| Solid modification | Union, subtraction, intersection, actual inward-offset hollowing, topology welding/limited repair, tolerance-based simplification, and mirroring. |
| Connections | Mating pins and sockets with radial clearance; custom triangular-profile helical screws and hex nuts. |
| Printing | Per-component topology, bounding dimensions, volume and overhang estimates; six-orientation suggestion; place on bed; shelf-layout arrangement. |
| Files | STL import; binary STL export; individual STL files in ZIP; 3MF with separate objects; versioned `.dabhand` project files; atomic saves and automatic recovery. |

For a pin connection, split a solid, leave the two resulting parts selected, then choose **Connector** and the same axis. Faces must oppose one another and have sufficient shared material. `Pin length` is the total length across both parts; clearance is radial.

Hollowing creates a **closed internal cavity**, without drainage holes. For resin, create a cylinder through the wall and use **Boolean → Subtract** to open a drain. Hollowing uses a faceted spherical inward offset and currently accepts at most 5,000 triangles. Large solid operations can temporarily block the interface. The mesh engine accepts up to two million triangles; project limits also restrict file size and component count.

## Boundaries

This is a working first version, not the complete advanced studio described in the product objective. The AI is a bundled, pretrained third-party model, not a newly trained DABHAND foundation model. The bundled Qwen model produces approximate component assemblies and solid Boolean features. The optional TRELLIS.2 tool proposes freeform geometry from a transparent image, without textures in this build. Proposals can still contain incorrect dimensions, overlaps, omissions, or unsuitable parts; inspect them before applying and printing.

The new separation workflow combines geometric neck detection with local AI interpretation of three orthographic views. It supports planar splits and disconnected solid extraction. Semantic proposals are approximate and need review; arbitrary curved-surface segmentation and reliable recognition of all fused organic parts remain unimplemented. Automatic mating constraints, assembly simulation, comprehensive collision and minimum-wall analysis, automatic supports, and toolpath slicing are not implemented. The section plane is visual only. Custom screw threads are not ISO/ANSI standard fasteners. Mesh repair welds redundant topology; it cannot close arbitrary holes. A closed mesh alone does not establish printability. Validate fits, supports, thin walls, drainage, and process settings in a dedicated slicer.

## Separate an imported model

1. Choose **Import STL**, then select the imported component and click **Separate**.
2. Review the detected solids and cross-section profiles. **Use detected cuts** adds up to three high-strength neck planes. The strength score measures shape, not semantic confidence.
3. Optionally describe the parts you want and click **Suggest logical parts**. The bundled vision model receives three rendered views and measured geometry metadata. Its response proposes cuts and names for the existing mesh; it does not replace the mesh with a generated approximation.
4. Adjust plane axes/positions and negative/positive side names. The planes are visible in the viewport. Cuts run in order, each on the largest remaining component it crosses. Click the area profile to add a plane, or enter its position in millimeters.
5. Click **Preview components**. Actual geometry is cut and capped in a cancellable worker. The preview checks closed surfaces, total volume and overlap. Rename components and inspect the exploded view. Editing a cut invalidates the preview.
6. Choose **Apply components**. Only then is the original component replaced; Undo restores it. Export individual STLs in a ZIP or a 3MF containing separate objects. Use the existing Connector tool when two resulting faces need pins/sockets.

Already disconnected solids can be extracted with no cuts. Internal cavity surfaces remain part of their enclosing solid instead of becoming false solid inserts. The intelligent-separation limit is 100,000 input triangles, 12 cuts and 32 output components. Open meshes, ambiguous overlapping solids, invalid cuts and tiny slivers are rejected without applying changes. Closed components still need wall-thickness, orientation, support and fit review before printing. The supplied `tests/fixtures/necked-robot.stl` is a small fused model for trying this workflow.

## Daily build and launch

Run **`npm run build:daily`** to test and produce a dated Windows build. The pipeline runs unit tests, the production build, native desktop/file workflows, generation preview/apply/cancel tests with a deterministic fixture, imported-mesh separation with actual local vision inference, text AI inference, packaging, and an isolated packaged launch. A packaged TRELLIS.2 check tests preview/apply/undo with a fixture and starts and cancels the real runtime when its optional assets are installed. The pipeline also exercises the real desktop launcher and checks that a visible window opens and closes normally, using a separate test profile. Reports and screenshots are written under `reports/daily-build/<run-id>/`. A source fingerprint ensures that the tested source did not change during the run.

Only a fully passing build updates `release/last-good.json`. Failed or interrupted builds leave the previous launcher target untouched. Dated builds do not overwrite a running application. Model/runtime assets are stored in a verified content-addressed cache and hardlinked into builds where supported; copy fallback handles other filesystems. Build names use Calgary time. No old builds are automatically deleted.

## Project storage

Use **Save** to choose a named `.dabhand` file. This JSON format stores millimeter geometry, transforms, groups, colors, connector metadata, and bed dimensions. Automatic recovery saves the latest working session under the app's Windows roaming application-data directory, `DABHAND Studio`, and flushes the current project before normal window closure. Recovery is independent of named project files. Keep named files for durable versions and backups.

The model loads from the packaged `resources/runtime` directory, or `runtime` in development. Settings can select a different local `llama-server.exe`, GGUF model, and matching projector. The private server binds only to `127.0.0.1` on an ephemeral port and requires a random per-session key. Closing the app stops it. Prompts are not sent to a cloud inference service.

## Develop and reproduce

Use Windows x64 and Node.js 24 or later:

```powershell
npm ci
npm run setup:ai   # quality profile, about 6.6 GB on first install
npm run setup:ai -- --model fast # 4B fallback, about 3 GB on first install
npm run dev        # Vite + Electron
npm run build
npm start          # compiled desktop application
npm run package    # direct package in release/win-unpacked
npm run build:daily # verified dated package, safe launcher promotion
npm run launch     # launch the latest passing build
```

`setup:ai` pins llama.cpp release b12977 and an exact Qwen repository revision, verifies SHA-256 hashes, reuses verified existing assets, and records sources and licenses in `runtime/provenance.json`. Internet is needed for initial dependencies/model installation; normal operation uses local files. `npm run dev:web` provides a browser preview with file download/import; local AI requires the desktop application.

## Verification

```powershell
npm test
npm run test:desktop
npm run test:generation # deterministic UI + real geometry worker
npm run test:separation # includes actual local vision inference
npm run test:ai
npm run test:ai -- "C:\path\to\reference.png"
```

The unit suite covers geometric volume/topology, capped cuts, booleans, hollowing, pin/socket and thread mating, imported/exported STL, 3MF package structure, project validation, and constrained AI parsing. Desktop smoke tests exercise actual WebGL rendering, cut/undo/redo, connector creation, inspection, exploded view, threaded parts, native file persistence/exports, and immediate-close recovery in isolated test storage. AI tests run real CPU inference; they are separate from the fast unit tests.

## Implementation

`src/App.tsx` implements the workspace; `src/components/Viewport.tsx` manages Three.js; `src/engine/index.ts` implements solid operations with Manifold WASM. `src/engine/separation.ts` and its worker implement cross-section analysis, cavity-safe extraction and checked splitting; `SeparationDialog.tsx` handles the editable plan and actual geometry preview. `electron/main.cjs` provides the isolated native file boundary, `electron/runtime.cjs` manages local inference, and `electron/contracts.cjs` validates projects and plans. AI bottom-of-part placements are converted to the same center-based coordinates used by the geometry engine.

Primary references: [Manifold geometry API](https://manifoldcad.org/docs/jsapi/classes/manifold.Manifold.html), [llama.cpp multimodal runtime](https://github.com/ggml-org/llama.cpp/blob/master/docs/multimodal.md), and [Qwen3-VL 4B model distribution](https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF).

## License

The original DABHAND source code is available under the [MIT License](LICENSE). Third-party dependencies and model weights remain under their own licenses; see [Third-party notices](THIRD_PARTY_NOTICES.md).
