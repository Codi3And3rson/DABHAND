# Third-party components

DABHAND uses independent open-source libraries and pretrained model weights. It does not depend on another user project. Preserve upstream licenses when redistributing the packaged application.

- Electron and Three.js: MIT; Electron also distributes Chromium and other components with their own licenses. The package includes `LICENSE.electron.txt` and `LICENSES.chromium.html`.
- React and React DOM: MIT.
- Manifold: Apache-2.0. Its geometry engine runs locally as WebAssembly.
- Lucide: ISC.
- fflate: MIT.
- llama.cpp: MIT. The pinned CPU runtime and its licenses are included under `resources/runtime/llama` and `resources/runtime/licenses`.
- Qwen3-VL-4B-Instruct: Apache-2.0, by the Qwen team, Alibaba Cloud. The installed Q4_K_M model and Q8_0 projector come from the official Qwen GGUF repository. Source revision, download URLs, and SHA-256 digests are recorded in `resources/runtime/provenance.json`.
- Qwen3.5-9B: Apache-2.0, by the Qwen team, Alibaba Cloud. The quality profile uses a Q4_K_M quantization and matching F16 vision projector distributed by [Unsloth](https://huggingface.co/unsloth/Qwen3.5-9B-GGUF), derived from [Qwen's official model](https://huggingface.co/Qwen/Qwen3.5-9B). The installer pins revisions and verifies SHA-256 digests. Both models perform local language/vision planning rather than direct neural mesh generation.

Development tools have additional licenses in their installed package directories. The sample CyberGuardian assembly is procedurally defined by this project's source; it does not contain a downloaded third-party 3D mesh.
