// Exposes the configured server URL and native desktop helpers to the web app.
const { contextBridge, ipcRenderer } = require('electron');

const arg = process.argv.find((a) => a.startsWith('--flock-server='));

contextBridge.exposeInMainWorld('flockDesktop', {
  apiUrl: arg ? arg.slice('--flock-server='.length) : undefined,
  platform: process.platform,
  setContentProtection: (enabled) => ipcRenderer.invoke('set-content-protection', !!enabled),
});
