import type { DesktopAPI, Project } from './types';
import { validateProject } from './project';
async function pick(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] || null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}
export function download(name: string, data: ArrayBuffer | string): string {
  const url = URL.createObjectURL(new Blob([data]));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return name;
}
const previewAPI: DesktopAPI = {
  async openProject() {
    const f = await pick('.dabhand,.json');
    return f ? { path: f.name, project: validateProject(JSON.parse(await f.text())) } : null;
  },
  async saveProject(p) {
    return download(p.name + '.dabhand', JSON.stringify(p, null, 2));
  },
  async exportFile({ name, data }) {
    return download(name, data);
  },
  async openMesh() {
    const f = await pick('.stl');
    return f ? { name: f.name, data: await f.arrayBuffer() } : null;
  },
  async chooseImage() {
    const f = await pick('image/png,image/jpeg,image/webp');
    if (!f) return null;
    return {
      name: f.name,
      dataUrl: await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = reject;
        r.readAsDataURL(f);
      }),
    };
  },
  async saveRecovery(p) {
    try {
      localStorage.setItem('dabhand-recovery-v1', JSON.stringify(p));
    } catch {
      throw Error('Browser recovery storage is full. Save your project to a file.');
    }
  },
  async loadRecovery() {
    try {
      const p = localStorage.getItem('dabhand-recovery-v1');
      return p ? validateProject(JSON.parse(p)) : null;
    } catch {
      return null;
    }
  },
  async getRuntime() {
    return {
      state: 'missing',
      model: 'Desktop runtime',
      message: 'Open the desktop application to use the local AI runtime.',
      vision: false,
    };
  },
  async configureRuntime() {
    return this.getRuntime();
  },
  async startRuntime() {
    return this.getRuntime();
  },
  async stopRuntime() {
    return this.getRuntime();
  },
  async generate() {
    throw Error('Local AI runs in the DABHAND desktop application.');
  },
  async cancelGeneration() {},
  async suggestSeparation() {
    throw Error(
      'AI part suggestions require the local DABHAND desktop runtime. Geometric analysis and manual cuts work in this preview.',
    );
  },
  async cancelSeparation() {},
};
export const desktop = window.dabhand || previewAPI;
