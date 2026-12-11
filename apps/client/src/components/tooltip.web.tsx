// Hover tooltip for web/desktop. Native renders the child unchanged (see tooltip.tsx).
// The bubble is plain RN views so it inherits the app's tokens. It is drawn in a portal on the
// page itself (fixed to the control's position), so neighbouring content such as the next message
// bubble can never cover it; it hides on press, scroll or unmount.
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
// @ts-expect-error react-dom ships without type declarations in this app (it is only used on the web).
import { createPortal as portal } from 'react-dom';
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { isRTL } from '@/lib/i18n';
import { colors, floatSurface, fonts, radius } from '@/theme';

export function Tooltip({
  label,
  children,
  side = 'top',
  delay = 350,
  style,
  lines = 2,
  width = WIDTH,
}: {
  label: string;
  children: ReactNode;
  /**
   * Where the label appears relative to the control: above, below, or beside it on its end side
   * (right in English, left in Persian), for the side rail.
   */
  side?: 'top' | 'bottom' | 'end';
  delay?: number;
  style?: StyleProp<ViewStyle>;
  /** How many lines the label may take (a chat's message preview: more than a control's name). */
  lines?: number;
  /** The widest the label gets. */
  width?: number;
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [open, setOpen] = useState(false);
  const anchor = useRef<ComponentRef<typeof View>>(null);
  const createPortal = portal as (node: ReactNode, container: Element) => ReactNode;
  const [rect, setRect] = useState<{ left: number; right: number; top: number; bottom: number; side: 'top' | 'bottom' | 'end'; width: number } | null>(null);

  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const show = () => {
    if (!label || !canHover()) return;
    clear();
    timer.current = setTimeout(() => {
      const node = anchor.current as unknown as HTMLElement | null;
      const box = node?.getBoundingClientRect?.();
      if (!box) return;
      // Flip to the other side when the preferred one has no room (the window's top or bottom edge),
      // so the label is never cut off.
      const above = box.top >= ROOM;
      const below = window.innerHeight - box.bottom >= ROOM;
      const placed = side === 'end' ? 'end' : side === 'top' ? (above || !below ? 'top' : 'bottom') : below || !above ? 'bottom' : 'top';
      setRect({ left: box.left, right: box.right, top: box.top, bottom: box.bottom, side: placed, width });
      setOpen(true);
    }, delay);
  };
  const hide = () => {
    clear();
    setOpen(false);
  };
  useEffect(() => () => clear(), []);
  // A pressed control opens its panel/menu; the label must not stay on top of it.
  useEffect(() => {
    if (!open) return;
    const onScroll = () => setOpen(false);
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [open]);

  return (
    <View
      ref={anchor}
      style={[{ alignSelf: 'flex-start' }, style]}
      {...({ onMouseEnter: show, onMouseLeave: hide, onPointerDown: hide } as object)}>
      {children}
      {open && !!label && !!rect && typeof document !== 'undefined' && createPortal(
        // Placed by a plain element in window coordinates: react-native-web swaps left and right in
        // Persian, which sent the label to the far side of the window (Flock Issues).
        <div ref={fit} style={place(rect)}>
          <View
            style={{
              maxWidth: rect.width,
              ...floatSurface({ corner: radius.md }),
              paddingHorizontal: 10,
              paddingVertical: 5,
              ...(styles.shadow as object),
            }}>
            <Text numberOfLines={lines} style={{ color: colors.text, fontFamily: fonts.medium, fontSize: 12, lineHeight: 16, writingDirection: 'auto' } as object}>
              {label}
            </Text>
          </View>
        </div>,
        document.body,
      )}
    </View>
  );
}

/**
 * A label on hover only makes sense where there is a pointer that can hover. Phones (the PWA
 * included) have none: tapping used to show a tooltip a moment later, over the thing just tapped
 * (user report).
 */
function canHover() {
  if (typeof window === 'undefined') return false;
  return !window.matchMedia || window.matchMedia('(hover: hover)').matches;
}

/** Space a two-line label needs beside its control (bubble height + gap). */
const ROOM = 52;
/** The widest a label gets. */
const WIDTH = 260;
const GAP = 6;

/**
 * The label's box in window coordinates. Above or below: centred on the control (see `fit`).
 * Beside: a row starting just past the control's end edge,
 * vertically centred on it.
 */
function place(r: { left: number; right: number; top: number; bottom: number; side: 'top' | 'bottom' | 'end'; width: number }): Record<string, string | number> {
  const base = { position: 'fixed', zIndex: 100000, pointerEvents: 'none', display: 'flex', width: r.width, direction: 'ltr' };
  if (r.side === 'end') {
    const toLeft = isRTL();
    return {
      ...base,
      top: (r.top + r.bottom) / 2,
      transform: 'translateY(-50%)',
      left: toLeft ? Math.max(4, r.left - GAP - r.width) : Math.min(r.right + GAP, window.innerWidth - r.width - 4),
      justifyContent: toLeft ? 'flex-end' : 'flex-start',
    };
  }
  // Centred on the control, as wide as its own text. A row as wide as the widest label was pinned to
  // the window's edge when the control sat near it, which left a short label far from its control
  // (the third tile in a chat's shared media, in Persian). `fit` pulls it back inside once measured.
  return {
    ...base,
    width: 'max-content',
    maxWidth: r.width,
    left: (r.left + r.right) / 2,
    transform: 'translateX(-50%)',
    ...(r.side === 'top' ? { bottom: window.innerHeight - r.top + GAP } : { top: r.bottom + GAP }),
  };
}

/** Shifts a placed label sideways so it stays 4px inside the window. */
function fit(node: HTMLDivElement | null) {
  if (!node || node.style.transform.startsWith('translateY')) return;
  const box = node.getBoundingClientRect();
  const shift = box.left < 4 ? 4 - box.left : box.right > window.innerWidth - 4 ? window.innerWidth - 4 - box.right : 0;
  if (shift) node.style.transform = `translateX(calc(-50% + ${shift}px))`;
}

const styles = {
  shadow: { shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 8 },
};
