/**
 * Middle-click scrolling on the web is the browser's own everywhere but in a chat: that list is drawn
 * upside down (the newest message first), so the browser would scroll it the wrong way. There the same
 * thing is done here, as Chrome does it: nothing is drawn on the page, only the pointer changes
 * (Flock Issues; it used to leave a round mark where the click was).
 */

/** Chrome's numbers: no movement this close to the press, then faster the further the pointer goes. */
const REST = 15;
const speed = (distance: number) => (Math.abs(distance) <= REST ? 0 : Math.sign(distance) * Math.abs(distance) ** 2.2 * 0.000008);

const UP = '<path d="M16 3l5 6H11z"/>';
const DOWN = '<path d="M16 29l5-6H11z"/>';
const pointer = (arrows: string, fallback: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><g fill="#000" stroke="#fff" stroke-width="1.5" stroke-linejoin="round" paint-order="stroke"><circle cx="16" cy="16" r="3"/>${arrows}</g></svg>`,
  )}") 16 16, ${fallback}`;
const POINTERS = { rest: pointer(UP + DOWN, 'ns-resize'), up: pointer(UP, 'n-resize'), down: pointer(DOWN, 's-resize') };

/** The list that would scroll up and down under `el`, if it is one drawn upside down. */
function flippedList(el: HTMLElement | null) {
  for (let node = el; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (!/auto|scroll/.test(style.overflowY) || node.scrollHeight <= node.clientHeight + 1) continue;
    return new DOMMatrix(style.transform).d < 0 ? node : null;
  }
  return null;
}

/** Listens on the whole window; returns what removes it. */
export function installMiddleScroll(): () => void {
  if (typeof document === 'undefined') return () => {};
  let active: { scroller: HTMLElement; from: number; at: number; top: number; last: number; held: boolean; frame: number; layer: HTMLElement } | null = null;
  const stop = () => {
    if (!active) return;
    cancelAnimationFrame(active.frame);
    active.layer.remove();
    active = null;
  };
  const step = (now: number) => {
    if (!active) return;
    const way = active.at - active.from;
    const v = speed(way);
    // The exact place is kept here: the browser rounds it, and a slow scroll would never move.
    if (Math.abs(active.scroller.scrollTop - active.top) > 2) active.top = active.scroller.scrollTop;
    if (v) {
      const room = active.scroller.scrollHeight - active.scroller.clientHeight;
      // Upside down: toward the bottom of the screen is toward the start of the list.
      active.top = Math.max(0, Math.min(room, active.top - v * Math.min(50, now - active.last)));
      active.scroller.scrollTop = active.top;
    }
    active.last = now;
    const look = v > 0 ? 'down' : v < 0 ? 'up' : 'rest';
    if (active.layer.dataset.look !== look) {
      active.layer.dataset.look = look;
      active.layer.style.cursor = POINTERS[look];
    }
    active.frame = requestAnimationFrame(step);
  };
  const onDown = (e: MouseEvent) => {
    // Any press ends it, and does nothing else.
    if (active) {
      e.preventDefault();
      e.stopPropagation();
      stop();
      return;
    }
    if (e.button !== 1) return;
    const target = e.target as HTMLElement | null;
    // A link opens in a new tab instead.
    const scroller = target?.closest?.('a[href]') ? null : flippedList(target);
    if (!scroller) return;
    e.preventDefault();
    // Over everything, so the messages' and links' own pointers don't show through.
    const layer = document.createElement('div');
    layer.setAttribute('aria-hidden', 'true');
    layer.dataset.middleScroll = '1';
    layer.style.cssText = 'position:fixed;inset:0;z-index:2147483647';
    layer.style.cursor = POINTERS.rest;
    document.body.appendChild(layer);
    active = { scroller, from: e.clientY, at: e.clientY, top: scroller.scrollTop, last: performance.now(), held: false, frame: 0, layer };
    active.frame = requestAnimationFrame(step);
  };
  const onMove = (e: MouseEvent) => {
    if (!active) return;
    active.at = e.clientY;
    if (e.buttons & 4 && Math.abs(active.at - active.from) > REST) active.held = true;
  };
  // Dragged with the button down: letting go ends it. Just clicked: it goes on until the next press.
  const onUp = (e: MouseEvent) => {
    if (e.button === 1 && active?.held) stop();
  };
  window.addEventListener('mousedown', onDown, true);
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  window.addEventListener('wheel', stop, { passive: true, capture: true });
  window.addEventListener('keydown', stop);
  window.addEventListener('blur', stop);
  return () => {
    stop();
    window.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    window.removeEventListener('wheel', stop, true);
    window.removeEventListener('keydown', stop);
    window.removeEventListener('blur', stop);
  };
}
