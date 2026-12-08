/**
 * Middle-button scrolling on the web, held only. Browsers on Windows start a sticky autoscroll on a
 * middle click: its icon stays on the page until another click (Flock Issues). Here the middle
 * button scrolls only while it is held: the list under the pointer moves faster the further the
 * pointer goes from where it was pressed, and letting go stops it and takes the icon away.
 */

/** Pointer travel (px) that does nothing, so a still hand doesn't creep. */
const DEAD = 12;

function scrollable(el: Element | null): HTMLElement | null {
  for (let node = el as HTMLElement | null; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    const y = /(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1;
    const x = /(auto|scroll)/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 1;
    if (x || y) return node;
  }
  return (document.scrollingElement as HTMLElement | null) ?? null;
}

/** −1 where a list is drawn flipped (an inverted chat list), so the page moves the way the pointer points. */
function flip(el: HTMLElement) {
  const m = /matrix\(([^)]+)\)/.exec(getComputedStyle(el).transform);
  if (!m) return { x: 1, y: 1 };
  const [a, , , d] = m[1].split(',').map(Number);
  return { x: a < 0 ? -1 : 1, y: d < 0 ? -1 : 1 };
}

function speed(d: number) {
  const past = Math.abs(d) - DEAD;
  return past <= 0 ? 0 : Math.sign(d) * Math.pow(past / 10, 1.2) * 0.1; // px per ms
}

function marker(x: number, y: number) {
  const el = document.createElement('div');
  el.setAttribute('aria-hidden', 'true');
  Object.assign(el.style, {
    position: 'fixed',
    left: `${x - 14}px`,
    top: `${y - 14}px`,
    width: '28px',
    height: '28px',
    borderRadius: '14px',
    background: 'rgba(255,255,255,0.92)',
    boxShadow: '0 1px 4px rgba(0,0,0,0.35)',
    pointerEvents: 'none',
    zIndex: '2147483647',
  });
  el.innerHTML =
    '<svg width="28" height="28" viewBox="0 0 28 28"><path d="M14 6l-4 5h8zM14 22l-4-5h8z" fill="#222"/><circle cx="14" cy="14" r="1.6" fill="#222"/></svg>';
  document.body.appendChild(el);
  return el;
}

export function installMiddleScroll() {
  if (typeof document === 'undefined') return () => {};
  let stop: (() => void) | null = null;

  const onDown = (e: MouseEvent) => {
    if (e.button !== 1) return;
    stop?.();
    const target = e.target as Element | null;
    // A link keeps its own middle click (open in a new tab).
    if (target?.closest('a[href]')) return;
    const box = scrollable(target);
    // No sticky autoscroll from the browser, either way.
    e.preventDefault();
    if (!box) return;
    const sign = flip(box);
    const origin = { x: e.clientX, y: e.clientY };
    const at = { ...origin };
    const icon = marker(origin.x, origin.y);
    let last = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const dt = Math.min(50, now - last);
      last = now;
      box.scrollBy(speed(at.x - origin.x) * dt * sign.x, speed(at.y - origin.y) * dt * sign.y);
      frame = requestAnimationFrame(step);
    });
    const onMove = (m: MouseEvent) => {
      at.x = m.clientX;
      at.y = m.clientY;
    };
    const onUp = (u: MouseEvent) => {
      if (u.button === 1) stop?.();
    };
    const end = () => stop?.();
    stop = () => {
      cancelAnimationFrame(frame);
      icon.remove();
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mouseup', onUp, true);
      window.removeEventListener('blur', end);
      stop = null;
    };
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseup', onUp, true);
    window.addEventListener('blur', end);
  };

  window.addEventListener('mousedown', onDown, true);
  return () => {
    stop?.();
    window.removeEventListener('mousedown', onDown, true);
  };
}
