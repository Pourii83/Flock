// Windows: back, play/pause and forward under the window's picture in the taskbar while a voice message or
// a song plays (Flock Issues). The page says what to show and hears which one was pressed.
const { nativeImage, nativeTheme } = require('electron');

const ACTIONS = ['back', 'toggle', 'forward'];

/** Is (x, y), from 0 to 1, inside the drawing? */
const triangle = (x, y, from, to) => x >= from && x <= to && Math.abs(y - 0.5) <= 0.34 * ((to - x) / (to - from));
const SHAPES = {
  play: (x, y) => triangle(x, y, 0.26, 0.84),
  pause: (x, y) => y >= 0.2 && y <= 0.8 && ((x >= 0.24 && x <= 0.42) || (x >= 0.58 && x <= 0.76)),
  forward: (x, y) => triangle(x, y, 0.14, 0.5) || triangle(x, y, 0.5, 0.86),
  back: (x, y) => SHAPES.forward(1 - x, y),
};

/** Draws one at 16 px and its larger sizes; four points a side in every pixel keep the edges smooth. */
function icon(shape, light) {
  const draw = (size) => {
    const pixels = Buffer.alloc(size * size * 4);
    for (let i = 0; i < size * size; i++) {
      let hits = 0;
      for (let k = 0; k < 16; k++) {
        const x = ((i % size) + ((k % 4) + 0.5) / 4) / size;
        const y = (Math.floor(i / size) + (Math.floor(k / 4) + 0.5) / 4) / size;
        if (SHAPES[shape](x, y)) hits++;
      }
      // Colour times alpha, as the system wants it.
      const alpha = Math.round((hits / 16) * 255);
      pixels.fill(light ? alpha : 0, i * 4, i * 4 + 3);
      pixels[i * 4 + 3] = alpha;
    }
    return pixels;
  };
  const image = nativeImage.createFromBitmap(draw(16), { width: 16, height: 16, scaleFactor: 1 });
  for (const scaleFactor of [1.25, 1.5, 2]) {
    const size = 16 * scaleFactor;
    image.addRepresentation({ scaleFactor, width: size, height: size, buffer: nativeImage.createFromBitmap(draw(size), { width: size, height: size }).toPNG() });
  }
  return image;
}

/** What each window shows, to draw it again when Windows turns light or dark. */
const showing = new Map();

/** `state`: { playing, labels: { back, toggle, forward } }, or null for no buttons. */
function setTaskbarPlayer(win, state) {
  if (process.platform !== 'win32' || win.isDestroyed()) return false;
  if (!showing.has(win)) win.once('closed', () => showing.delete(win));
  showing.set(win, state);
  if (!state) return win.setThumbarButtons([]);
  const light = nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ?? nativeTheme.shouldUseDarkColors;
  const shape = { back: 'back', toggle: state.playing ? 'pause' : 'play', forward: 'forward' };
  return win.setThumbarButtons(
    ACTIONS.map((action) => ({
      icon: icon(shape[action], light),
      tooltip: String(state.labels?.[action] ?? '').slice(0, 100),
      click: () => !win.isDestroyed() && win.webContents.send('taskbar-player', action),
    })),
  );
}

nativeTheme.on('updated', () => showing.forEach((state, win) => state && setTaskbarPlayer(win, state)));

module.exports = { setTaskbarPlayer };
