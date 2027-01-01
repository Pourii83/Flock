// Exposes the configured server URL and native desktop helpers to the web app.
const { contextBridge, ipcRenderer } = require('electron');

const arg = process.argv.find((a) => a.startsWith('--flock-server='));

contextBridge.exposeInMainWorld('flockDesktop', {
  apiUrl: arg ? arg.slice('--flock-server='.length) : undefined,
  platform: process.platform,
  setContentProtection: (enabled) => ipcRenderer.invoke('set-content-protection', !!enabled),
  /** Windows: the buttons under the taskbar picture. `{ playing, labels }`, or null for none. */
  setTaskbarPlayer: (state) => ipcRenderer.invoke('taskbar-player', state),
  /** Calls `fn` with 'back', 'toggle' or 'forward' when one is pressed. */
  onTaskbarPlayer: (fn) => ipcRenderer.on('taskbar-player', (_event, action) => fn(action)),
});
