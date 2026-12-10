// Preload: безопасный мост для renderer (на случай contextIsolation).
// В v1 главное окно работает с nodeIntegration, поэтому этот файл —
// страховка и точка, через которую позже можно перевести всё на contextBridge.
const { contextBridge, ipcRenderer } = (() => {
  try { return require('electron'); } catch (_) { return {}; }
})();

if (contextBridge && ipcRenderer) {
  contextBridge.exposeInMainWorld('aleievplay', {
    loadSettings: () => ipcRenderer.invoke('settings-load'),
    saveSettings: (s) => ipcRenderer.invoke('settings-save', s),
    overlayUrl: (o) => ipcRenderer.invoke('overlay-url', o),
    pushState: (patch) => ipcRenderer.send('overlay-state-push', patch),
    openReader: () => ipcRenderer.send('open-reader'),
    openExternal: (url) => ipcRenderer.send('open-external', url),
  });
}
