import { useRef, useState } from 'react';
import { Platform, View, type GestureResponderEvent, type ViewInstance } from 'react-native';

import { colors, isGlass, material } from '@/theme';

/**
 * A plain 0…1 slider (no native module needed). Drag or tap anywhere on the track; arrow keys
 * nudge it on web. Always runs left-to-right, also in right-to-left layouts.
 */
export function Slider({
  value,
  onChange,
  onCommit,
  label,
  step = 0.01,
}: {
  value: number;
  onChange: (value: number) => void;
  /** Fires when a drag/tap finishes or an arrow key nudges the value. */
  onCommit?: (value: number) => void;
  label: string;
  step?: number;
}) {
  const track = useRef<ViewInstance>(null);
  const bounds = useRef({ x: 0, width: 1 });
  const latest = useRef(value);
  const [dragging, setDragging] = useState(false);
  const v = Math.max(0, Math.min(1, value));
  const glass = isGlass();

  const update = (pageX: number, snap: boolean) => {
    const raw = Math.max(0, Math.min(1, (pageX - bounds.current.x) / bounds.current.width));
    const next = snap
      ? Math.round((Math.round(raw / step) * step) * 1000) / 1000
      : Math.round(raw * 1000) / 1000;
    latest.current = next;
    onChange(next);
  };
  const start = (e: GestureResponderEvent) => {
    const pageX = e.nativeEvent.pageX;
    setDragging(true);
    // Measure on every grab: the panel may have scrolled or moved since the last layout.
    track.current?.measureInWindow((x: number, _y: number, width: number) => {
      bounds.current = { x, width: width || 1 };
      update(pageX, false);
    });
  };
  const finish = () => {
    setDragging(false);
    const snapped = Math.round((Math.round(latest.current / step) * step) * 1000) / 1000;
    latest.current = snapped;
    onChange(snapped);
    onCommit?.(snapped);
  };

  const thumb = dragging ? 22 : 18;
  const thumbW = glass ? thumb + 6 : thumb;
  const trackH = glass ? 8 : 6;
  const smoothCss = Platform.OS === 'web' && !dragging ? ({ transition: 'left 90ms ease-out, width 90ms ease-out' } as object) : null;
  return (
    <View
      ref={track}
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(v * 100) }}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'increment') {
          const next = Math.min(1, v + 0.05);
          onChange(next);
          onCommit?.(next);
        }
        if (e.nativeEvent.actionName === 'decrement') {
          const next = Math.max(0, v - 0.05);
          onChange(next);
          onCommit?.(next);
        }
      }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={start}
      onResponderMove={(e) => update(e.nativeEvent.pageX, false)}
      onResponderRelease={finish}
      onResponderTerminate={finish}
      {...(Platform.OS === 'web'
        ? {
            tabIndex: 0,
            onKeyDown: (e: { key: string }) => {
              if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
                const next = Math.min(1, Math.round((v + 0.05) * 100) / 100);
                onChange(next);
                onCommit?.(next);
              }
              if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                const next = Math.max(0, Math.round((v - 0.05) * 100) / 100);
                onChange(next);
                onCommit?.(next);
              }
            },
          }
        : {}) as object}
      style={[{ height: 34, justifyContent: 'center', direction: 'ltr' }, Platform.OS === 'web' ? ({ cursor: dragging ? 'grabbing' : 'pointer', touchAction: 'none', userSelect: 'none' } as object) : null]}>
      <View
        pointerEvents="none"
        style={[
          {
            height: trackH,
            borderRadius: trackH / 2,
            backgroundColor: glass ? colors.well : colors.surfaceHighest,
            overflow: 'hidden',
            ...(glass ? { borderWidth: 1, borderColor: colors.border } : {}),
          },
          glass ? material('lens') : null,
        ]}>
        <View style={[{ width: `${v * 100}%`, height: '100%', backgroundColor: colors.amber, borderRadius: trackH / 2 }, glass ? material('tint') : null, smoothCss]} />
      </View>
      <View
        pointerEvents="none"
        style={[
          {
            position: 'absolute',
            left: `${v * 100}%`,
            marginLeft: -thumbW / 2,
            width: thumbW,
            height: thumb,
            borderRadius: thumb / 2,
            backgroundColor: glass ? colors.panel : colors.amber,
            borderWidth: glass ? 1.5 : 3,
            borderColor: glass ? colors.border : colors.canvas,
            ...(glass ? material('lens') : material('gem')),
          },
          smoothCss,
        ]}
      />
    </View>
  );
}
