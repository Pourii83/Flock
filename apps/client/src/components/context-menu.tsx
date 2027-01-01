// App-styled context menu used for message long-press/right-click and sidebar chat menus.
// Positions itself at the press point, clamped to the window, and closes on a scrim press.
import { useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import Svg, { Path } from 'react-native-svg';
import { Modal, Platform, View, useWindowDimensions } from 'react-native';
import { Pressable } from '@/components/pressable';

import { colors, floatSurface, hoverFill, isTelegram, LIQUID_EASE, liquidFull, liquidWeb, material, nestedRadius, noRing, radius } from '@/theme';
import { Icon, PushPin, T, type IconName } from './ui';
import { t } from '@/lib/i18n';

export type ContextMenuItem = {
  icon?: IconName;
  /** Use the pushpin glyph instead of a Feather icon. */
  pin?: boolean;
  /** Draws a custom icon in the given color instead of a Feather icon. */
  glyph?: (color: string) => ReactNode;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onPress: () => void;
};

// The menu shrinks to its content: the emoji row (6 emoji + the "+" picker) is the widest part.
// 7 × 28 px + 6 × 2 px gaps + padding = 224 px; the estimate is only used to clamp the position.
const MENU_ESTIMATE = 236;
const ROW_H = 44;

export function ContextMenu({
  point,
  items,
  emoji,
  onEmoji,
  onEmojiMore,
  onClose,
  title,
}: {
  /** Press point in window coordinates; null keeps the menu closed. With `bottom` (distance from the
   *  window's bottom edge) the menu hangs from there instead, so it stays put when the window's height
   *  changes under it (a phone keyboard closing). With `right` (distance from the window's right edge)
   *  its right edge sits there, however wide its words make it. */
  point: { x: number; y: number; bottom?: number; right?: number } | null;
  items: ContextMenuItem[];
  /** Quick-reaction row shown under the items (message menu). */
  emoji?: readonly string[];
  onEmoji?: (emoji: string) => void;
  onEmojiMore?: () => void;
  onClose: () => void;
  title?: string;
}) {
  const { width, height } = useWindowDimensions();
  // Liquid Glass on the web: the menu pours out of the point it was opened from (Full) or fades in
  // growing a touch (Lite); in Full one lens of glass slides between the rows under the mouse.
  const liquid = liquidWeb();
  const full = liquid && liquidFull();
  // Telegram on the web: it grows softly out of that point and fades away on closing (Flock Issues).
  const soft = Platform.OS === 'web' && isTelegram();
  /** A finger came down on the space around the menu since it opened. */
  const touched = useRef(false);
  const rowY = useRef<number[]>([]);
  const [hover, setHover] = useState(false);
  const [lensY, setLensY] = useState(0);
  const leave = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Web: a right click elsewhere while the menu is open closes it and acts on what lies underneath
  // (another chat, a message), instead of the browser's own menu opening over the scrim (Flock Issues).
  const panel = useRef<ComponentRef<typeof View>>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  const open = !!point;
  useEffect(() => {
    if (!open || Platform.OS !== 'web') return;
    const onContextMenu = (event: MouseEvent) => {
      if (!event.isTrusted) return; // the one passed on below
      event.preventDefault();
      event.stopPropagation();
      const box = panel.current as unknown as HTMLElement | null;
      // A phone reports the long press that opened this menu as a right click too: that one is over.
      if (!box || box.contains(event.target as Node) || (event as PointerEvent).pointerType === 'touch') return;
      const { clientX, clientY } = event;
      close.current();
      let tries = 0;
      const passOn = () => {
        // The scrim is gone a moment after the state change; until then it would only hit itself.
        if (box.isConnected && ++tries < 20) return void setTimeout(passOn, 16);
        document
          .elementFromPoint(clientX, clientY)
          ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, button: 2, clientX, clientY }));
      };
      setTimeout(passOn, 0);
    };
    document.addEventListener('contextmenu', onContextMenu, true);
    return () => document.removeEventListener('contextmenu', onContextMenu, true);
  }, [open]);
  // The menu is taken away at once wherever it is used, so what fades is a copy of it.
  const drawn = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!open || !soft) return;
    return () => {
      const box = drawn.current;
      drawn.current = null;
      if (!box) return;
      const layer = document.createElement('div');
      layer.setAttribute('aria-hidden', 'true');
      layer.style.cssText = 'position:fixed;inset:0;z-index:9999;pointer-events:none';
      const copy = box.cloneNode(true) as HTMLElement;
      copy.dataset.menuPop = 'out';
      layer.appendChild(copy);
      document.body.appendChild(layer);
      setTimeout(() => layer.remove(), 150);
    };
  }, [open, soft]);
  if (!point) return null;

  const menuH = 10 + (title ? 28 : 0) + items.length * ROW_H + (emoji?.length ? 50 : 0);
  const x = Math.min(Math.max(8, point.x), Math.max(8, width - MENU_ESTIMATE - 8));
  const y = point.y + menuH + 8 > height ? Math.max(8, height - menuH - 8) : Math.max(8, point.y);

  return (
    <Modal transparent animationType={liquid || soft ? 'none' : 'fade'} visible onRequestClose={onClose}>
      <View style={{ flex: 1 }}>
        <Pressable
          style={{ flex: 1, ...noRing }}
          onTouchStart={() => {
            touched.current = true;
          }}
          onPress={(e: any) => {
            // Opened by holding something: the finger that lets go clicks what is under it by now, which is this.
            const own = touched.current || e?.nativeEvent?.pointerType !== 'touch';
            touched.current = false;
            if (own) onClose();
          }}
          accessibilityLabel={t('Close')}
        />
        <View
          ref={(node) => {
            panel.current = node;
            if (node) drawn.current = node as unknown as HTMLElement;
          }}
          style={{
            position: 'absolute',
            ...(point.right != null ? { right: Math.max(8, point.right) } : { left: x }),
            ...(point.bottom != null ? { bottom: Math.max(8, point.bottom) } : { top: y }),
            minWidth: 190,
            ...floatSurface({ corner: liquid ? 22 : radius.lg }),
            paddingVertical: 4,
            ...(shadow as object),
            ...(liquid || soft
              ? ({
                  transformOrigin:
                    point.bottom != null ? `${point.right != null ? '100%' : `${Math.round(point.x - x)}px`} 100%` : `${Math.round(point.x - x)}px ${Math.round(point.y - y)}px`,
                } as object)
              : {}),
          }}
          {...(liquid ? ({ dataSet: { lqPour: full ? 'full' : 'lite' } } as object) : soft ? ({ dataSet: { menuPop: 'in' } } as object) : {})}>
          {full && (
            <View
              pointerEvents="none"
              style={{
                position: 'absolute',
                top: 0,
                start: 4,
                end: 4,
                height: ROW_H - 4,
                borderRadius: nestedRadius(22, 5),
                backgroundColor: colors.surfaceHigh,
                ...material('inset'),
                opacity: hover ? 1 : 0,
                transform: [{ translateY: lensY }],
                ...({ transition: `transform 280ms ${LIQUID_EASE}, opacity 160ms ease` } as object),
              }}
              {...({ dataSet: { lqMotion: '1' } } as object)}
            />
          )}
          {!!title && (
            <T variant="labelSm" color={colors.textMuted} style={{ paddingHorizontal: 16, paddingVertical: 6 }} numberOfLines={1}>
              {title}
            </T>
          )}
          {items.map((item, index) => (
            <Pressable
              key={`${item.label}-${index}`}
              accessibilityRole="button"
              accessibilityLabel={item.label}
              disabled={item.disabled}
              onPress={() => {
                onClose();
                item.onPress();
              }}
              onLayout={(e) => {
                rowY.current[index] = e.nativeEvent.layout.y;
              }}
              onHoverIn={
                full
                  ? () => {
                      if (leave.current) clearTimeout(leave.current);
                      setLensY(rowY.current[index] ?? 0);
                      setHover(true);
                    }
                  : undefined
              }
              onHoverOut={
                full
                  ? () => {
                      // Moving to the next row hovers it at once; only leaving the menu hides the lens.
                      leave.current = setTimeout(() => setHover(false), 60);
                    }
                  : undefined
              }
              {...(full ? ({ dataSet: { lqRow: '1' } } as object) : {})}
              style={({ hovered, pressed }: any) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                paddingHorizontal: 14,
                marginHorizontal: 4,
                height: ROW_H - 4,
                borderRadius: nestedRadius(radius.lg, 5),
                backgroundColor: pressed ? colors.surfaceHighest : hovered && !full ? colors.surfaceHigh : 'transparent',
                opacity: item.disabled ? 0.4 : 1,
                ...(full ? ({ animationDelay: `${60 + index * 28}ms` } as object) : {}),
              })}>
              {item.glyph ? (
                item.glyph(item.danger ? colors.danger : colors.textMuted)
              ) : item.pin ? (
                <PushPin size={16} color={item.danger ? colors.danger : colors.textMuted} />
              ) : item.icon && ['copy', 'trash-2', 'check-square'].includes(item.icon) ? (
                <Svg width={18} height={18} viewBox="0 0 24 24">
                  <Path stroke={item.danger ? colors.danger : colors.textMuted} strokeWidth={1.8} fill="none" strokeLinecap="round" strokeLinejoin="round"
                    d={item.icon === 'copy' ? 'M6 15H5Q2 15 2 12V5Q2 2 5 2H12Q15 2 15 5V6 M11 9H19Q22 9 22 12V19Q22 22 19 22H11Q8 22 8 19V12Q8 9 11 9Z' : item.icon === 'trash-2' ? 'M3 6H21 M9 6V4Q9 2 11 2H13Q15 2 15 4V6 M5 6L6 19Q6 22 9 22H15Q18 22 18 19L19 6 M10 10V17 M14 10V17' : 'M20 12V17Q20 21 16 21H7Q3 21 3 17V7Q3 3 7 3H15 M8 11L12 15L22 4'} />
                </Svg>
              ) : item.icon ? (
                <Icon name={item.icon} size={16} color={item.danger ? colors.danger : colors.textMuted} />
              ) : (
                <View style={{ width: 16 }} />
              )}
              <T variant="body" color={item.danger ? colors.danger : colors.text} style={{ fontSize: 14 }}>
                {item.label}
              </T>
            </Pressable>
          ))}
          {!!emoji?.length && (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 2,
                marginTop: 4,
                paddingTop: 8,
                paddingHorizontal: 8,
                borderTopWidth: 1,
                borderTopColor: colors.hairline,
              }}>
              {emoji.map((e) => (
                <Pressable
                  key={e}
                  accessibilityRole="button"
                  accessibilityLabel={e}
                  onPress={() => {
                    onClose();
                    onEmoji?.(e);
                  }}
                  style={({ hovered, pressed }: any) => ({
                    width: 28,
                    height: 28,
                    borderRadius: 14,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: hoverFill({ pressed, hovered }),
                  })}>
                  <T style={{ fontSize: 18 }}>{e}</T>
                </Pressable>
              ))}
              {!!onEmojiMore && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('More emojis')}
                  onPress={onEmojiMore}
                  style={({ hovered }: any) => ({
                    width: 28,
                    height: 28,
                    borderRadius: 14,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: hovered ? colors.surfaceHigh : colors.surface,
                    borderWidth: 1,
                    borderColor: colors.surfaceHigh,
                  })}>
                  <Icon name="plus" size={16} color={colors.textMuted} />
                </Pressable>
              )}
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const shadow = { shadowColor: '#000', shadowOpacity: 0.45, shadowRadius: 24, shadowOffset: { width: 0, height: 12 }, elevation: 16 };
