// Runs before the app loads (see index.html).
// iOS Safari zooms on a pinch whatever the viewport tag says.
document.addEventListener('gesturestart', function (e) { e.preventDefault(); }, { passive: false });
// Keep the browser's "install this app" offer for the app's own Install button (Flock Issues); it
// can fire before the app has loaded.
window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); window.__flockInstallPrompt = e; });
window.addEventListener('appinstalled', function () { window.__flockInstallPrompt = null; window.__flockInstalled = true; });
// Register the PWA service worker for built apps (skipped on the Metro dev server).
if ('serviceWorker' in navigator && !/^(8081|8090)$/.test(location.port)) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/sw.js').catch(function () {});
  });
}
