// Pinned local-only profiles shared by installation and packaging.
const RUNTIME_ASSET = {
  name: 'llama-b12977-bin-win-cpu-x64.zip',
  url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12977/llama-b12977-bin-win-cpu-x64.zip',
  sha256: '1c61e1b217253870cd32b1f8b066c8d9873776b30a3f26720f33468361dd78f8',
  size: 25598865,
};
const qualityRevision = '3885219b6810b007914f3a7950a8d1b469d598a5';
const fastRevision = '1cd86afb9a95c410a6038ab3b40d8b578c892266';
const MODEL_PROFILES = {
  quality: {
    id: 'quality', name: 'Qwen3.5 9B · Q4_K_M',
    repository: 'unsloth/Qwen3.5-9B-GGUF',
    upstream: 'https://huggingface.co/Qwen/Qwen3.5-9B',
    revision: qualityRevision, license: 'Apache-2.0', contextSize: 16384,
    assets: [
      { name: 'Qwen3.5-9B-Q4_K_M.gguf',
        url: `https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/${qualityRevision}/Qwen3.5-9B-Q4_K_M.gguf`,
        sha256: '03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8', size: 5680522464 },
      { name: 'mmproj-Qwen3.5-9B-F16.gguf',
        url: `https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/${qualityRevision}/mmproj-F16.gguf`,
        sha256: 'f70dc3509053962b0d0d3ee8a7eacebf5d60aa560cad78254ae8698516ae029f', size: 918166080 },
    ],
  },
  fast: {
    id: 'fast', name: 'Qwen3-VL 4B · Q4_K_M',
    repository: 'Qwen/Qwen3-VL-4B-Instruct-GGUF',
    upstream: 'https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct',
    revision: fastRevision, license: 'Apache-2.0', contextSize: 8192,
    assets: [
      { name: 'Qwen3VL-4B-Instruct-Q4_K_M.gguf',
        url: `https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF/resolve/${fastRevision}/Qwen3VL-4B-Instruct-Q4_K_M.gguf`,
        sha256: '66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a', size: 2497281664 },
      { name: 'mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf',
        url: `https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF/resolve/${fastRevision}/mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf`,
        sha256: '30ba2c7dd3127a4561b6cba9d13d0f711c91bdb38742e2f56d73c8cb596bd06d', size: 453974304 },
    ],
  },
};
module.exports = { MODEL_PROFILES, RUNTIME_ASSET, DEFAULT_MODEL_PROFILE: 'quality' };
