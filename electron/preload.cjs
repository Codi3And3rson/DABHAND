const { contextBridge, ipcRenderer } = require('electron');
let getCurrentProject;
ipcRenderer.on('dabhand:before-close', async () => {
  try {
    const project = getCurrentProject?.();
    if (project) await ipcRenderer.invoke('dabhand:save-recovery', project);
    ipcRenderer.send('dabhand:close-ready', { ok: true });
  } catch (error) {
    ipcRenderer.send('dabhand:close-ready', { ok: false, error: String(error.message || error) });
  }
});
contextBridge.exposeInMainWorld(
  'dabhand',
  Object.freeze({
    onBeforeClose: (getter) => {
      getCurrentProject = getter;
      return () => {
        if (getCurrentProject === getter) getCurrentProject = undefined;
      };
    },
    openProject: () => ipcRenderer.invoke('dabhand:open-project'),
    saveProject: (project, path) => ipcRenderer.invoke('dabhand:save-project', project, path),
    exportFile: (input) => ipcRenderer.invoke('dabhand:export-file', input),
    openMesh: () => ipcRenderer.invoke('dabhand:open-mesh'),
    chooseImage: () => ipcRenderer.invoke('dabhand:choose-image'),
    saveRecovery: (project) => ipcRenderer.invoke('dabhand:save-recovery', project),
    loadRecovery: () => ipcRenderer.invoke('dabhand:load-recovery'),
    getRuntime: () => ipcRenderer.invoke('dabhand:runtime-status'),
    configureRuntime: () => ipcRenderer.invoke('dabhand:runtime-configure'),
    startRuntime: () => ipcRenderer.invoke('dabhand:runtime-start'),
    stopRuntime: () => ipcRenderer.invoke('dabhand:runtime-stop'),
    imageMeshReady: () => ipcRenderer.invoke('dabhand:image-mesh-ready'),
    validateImageMesh: (data) => ipcRenderer.invoke('dabhand:image-mesh-validate', data),
    generateImageMesh: (source) => ipcRenderer.invoke('dabhand:image-mesh-generate', source),
    cancelImageMesh: () => ipcRenderer.invoke('dabhand:image-mesh-cancel'),
    generate: (input) => ipcRenderer.invoke('dabhand:generate', input),
    cancelGeneration: () => ipcRenderer.invoke('dabhand:cancel-generation'),
    suggestSeparation: (input) => ipcRenderer.invoke('dabhand:suggest-separation', input),
    cancelSeparation: () => ipcRenderer.invoke('dabhand:cancel-separation'),
  }),
);
