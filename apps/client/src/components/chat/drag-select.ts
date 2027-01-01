import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';

/** How close to the list's top or bottom edge a dragging pointer scrolls it, and how fast at most. */
const EDGE = 56;
const MAX_SPEED = 18;
/** A finger held this long on a message starts a drag: just past the bubble's own long press (350 ms and the
 *  50 react-native-web waits before any press). Any sooner, and that press dropped the message again. */
const HOLD_MS = 440;
const SLOP = 8;

const INTERACTIVE = 'button, a, input, textarea, video, [role="button"], [role="slider"], [data-no-drag-select]';

/**
 * Selecting messages by dragging over them, as in Telegram (Flock Issues), on the web:
 *
 * - Mouse: press on a message and move onto another one; every message between them is picked
 *   (or, starting on a picked one while selecting, dropped). Moving within one message still selects
 *   its text.
 * - Touch: hold a message (the long press picks it) and, without lifting, slide over the others.
 *
 * Near the list's top or bottom edge it scrolls on its own, so a range can run past the screen.
 * `order` lists the selectable messages, in the list's order; `get`/`set` read and write the picked ids.
 */
export function useDragSelect({
  node,
  order,
  get,
  set,
  enabled,
  scope,
}: {
  node: () => HTMLElement | null | undefined;
  order: () => string[];
  get: () => string[];
  set: (ids: string[]) => void;
  enabled: boolean;
  /** What the list shows (the conversation): a new one starts over on its list. */
  scope: string;
}) {
  const latest = useRef({ node, order, get, set });
  useEffect(() => {
    latest.current = { node, order, get, set };
  });

  useEffect(() => {
    if (Platform.OS !== 'web' || !enabled || typeof document === 'undefined') return;
    const scroller = latest.current.node();
    if (!scroller) return;

    type Drag = { anchor: string; base: string[]; add: boolean; x: number; y: number; started: boolean; touch: boolean };
    let drag: Drag | null = null;
    let press: { anchor: string; x: number; y: number; touch: boolean; timer?: ReturnType<typeof setTimeout> } | null = null;
    let frame = 0;
    let swallowClick = false;

    const rowAt = (x: number, y: number) => {
      const el = document.elementFromPoint(x, y) as HTMLElement | null;
      const id = (el?.closest('[data-message-id]') as HTMLElement | null)?.dataset.messageId;
      return id && latest.current.order().includes(id) ? id : null;
    };
    const apply = (to: string) => {
      if (!drag) return;
      const ids = latest.current.order();
      const a = ids.indexOf(drag.anchor);
      const b = ids.indexOf(to);
      if (a < 0 || b < 0) return;
      const range = ids.slice(Math.min(a, b), Math.max(a, b) + 1);
      const next = drag.add ? [...drag.base.filter((id) => !range.includes(id)), ...range] : drag.base.filter((id) => !range.includes(id));
      const now = latest.current.get();
      if (next.length !== now.length || next.some((id) => !now.includes(id))) latest.current.set(next);
    };
    const begin = (anchor: string, touch: boolean, x: number, y: number) => {
      const base = latest.current.get();
      // A long press has just picked the message under the finger: carry on picking. With a mouse,
      // starting on a picked message while selecting drops the range instead.
      const add = touch ? base.includes(anchor) || base.length === 0 : !(base.length > 0 && base.includes(anchor));
      drag = { anchor, base: touch ? base.filter((id) => id !== anchor) : base, add, x, y, started: true, touch };
      window.getSelection?.()?.removeAllRanges();
      scroller.style.userSelect = 'none';
      (scroller.style as unknown as Record<string, string>).webkitUserSelect = 'none';
      apply(anchor);
      tick();
    };
    // Scrolls while the pointer rests near an edge, picking whatever comes under it.
    const tick = () => {
      cancelAnimationFrame(frame);
      if (!drag) return;
      const box = scroller.getBoundingClientRect();
      const top = drag.y - box.top;
      const bottom = box.bottom - drag.y;
      const speed = top < EDGE ? -MAX_SPEED * (1 - Math.max(0, top) / EDGE) : bottom < EDGE ? MAX_SPEED * (1 - Math.max(0, bottom) / EDGE) : 0;
      if (speed) {
        // The list is drawn upside down (newest at the bottom): its scroll runs the other way.
        const flipped = getComputedStyle(scroller).transform.includes('-1');
        scroller.scrollTop += flipped ? -speed : speed;
        const id = rowAt(drag.x, drag.y);
        if (id) apply(id);
      }
      frame = requestAnimationFrame(tick);
    };
    const end = () => {
      if (press?.timer) clearTimeout(press.timer);
      press = null;
      if (!drag) return;
      swallowClick = !drag.touch;
      drag = null;
      cancelAnimationFrame(frame);
      scroller.style.userSelect = '';
      (scroller.style as unknown as Record<string, string>).webkitUserSelect = '';
      if (swallowClick) setTimeout(() => (swallowClick = false), 0);
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest(INTERACTIVE)) return;
      const anchor = rowAt(e.clientX, e.clientY);
      if (anchor) press = { anchor, x: e.clientX, y: e.clientY, touch: false };
    };
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      if (drag) {
        drag.x = e.clientX;
        drag.y = e.clientY;
        const id = rowAt(e.clientX, e.clientY);
        if (id) apply(id);
        return;
      }
      if (!press || !(e.buttons & 1)) return;
      const over = rowAt(e.clientX, e.clientY);
      if (over && over !== press.anchor) {
        begin(press.anchor, false, e.clientX, e.clientY);
        apply(over);
      }
    };
    const onClick = (e: MouseEvent) => {
      if (!swallowClick) return;
      swallowClick = false;
      e.stopPropagation();
      e.preventDefault();
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return end();
      const t = e.touches[0]!;
      if ((e.target as HTMLElement | null)?.closest(INTERACTIVE)) return;
      const anchor = rowAt(t.clientX, t.clientY);
      if (!anchor) return;
      press = { anchor, x: t.clientX, y: t.clientY, touch: true };
      press.timer = setTimeout(() => {
        if (press?.touch) begin(press.anchor, true, press.x, press.y);
      }, HOLD_MS);
    };
    const onTouchMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      if (drag?.touch) {
        // The finger picks instead of scrolling.
        if (e.cancelable) e.preventDefault();
        drag.x = t.clientX;
        drag.y = t.clientY;
        const id = rowAt(t.clientX, t.clientY);
        if (id) apply(id);
        return;
      }
      if (press && Math.hypot(t.clientX - press.x, t.clientY - press.y) > SLOP) {
        clearTimeout(press.timer);
        press = null;
      }
    };

    scroller.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    scroller.addEventListener('click', onClick, true);
    scroller.addEventListener('touchstart', onTouchStart, { passive: true });
    document.addEventListener('touchmove', onTouchMove, { passive: false });
    document.addEventListener('touchend', end);
    document.addEventListener('touchcancel', end);
    return () => {
      end();
      scroller.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      scroller.removeEventListener('click', onClick, true);
      scroller.removeEventListener('touchstart', onTouchStart);
      document.removeEventListener('touchmove', onTouchMove);
      document.removeEventListener('touchend', end);
      document.removeEventListener('touchcancel', end);
    };
  }, [enabled, scope]);
}
