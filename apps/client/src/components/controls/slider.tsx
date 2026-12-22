import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Animated, Platform, View, type GestureResponderEvent, type ViewInstance } from 'react-native';

import { clamp, lerp, prefersReducedMotion, Spring, SPRINGS, useFrameJob } from '@/lib/spring';
import { colors, glassControl, liquidFull, liquidPhone, liquidWeb, material } from '@/theme';
import { sliderSkin } from '@/skins/slider';

type SliderProps = {
  value: number;
  onChange: (value: number) => void;
  /** Fires when a drag/tap finishes or an arrow key nudges the value. */
  onCommit?: (value: number) => void;
  label: string;
  step?: number;
};

/**
 * A plain 0…1 slider (no native module needed). Drag or tap anywhere on the track; arrow keys
 * nudge it on web. Always runs left-to-right, also in right-to-left layouts.
 */
export function Slider(props: SliderProps) {
  return liquidWeb() ? <LiquidSlider {...props} /> : <PlainSlider {...props} />;
}

function PlainSlider({ value, onChange, onCommit, label, step = 0.01 }: SliderProps) {
  const track = useRef<ViewInstance>(null);
  const bounds = useRef({ x: 0, width: 1 });
  const latest = useRef(value);
  /** A quick tap can end before the track is measured: it then finishes right after. */
  const measuring = useRef(false);
  const released = useRef(false);
  const [dragging, setDragging] = useState(false);
  const v = Math.max(0, Math.min(1, value));
  // Liquid Glass Full on a phone: the knob is the web's white glass pill, which swells while held and
  // wobbles back when let go.
  const liquid = liquidPhone();
  const [grow] = useState(() => new Animated.Value(0));
  const hold = (on: boolean) => {
    if (!liquid || prefersReducedMotion()) return;
    Animated.spring(grow, { toValue: on ? 1 : 0, useNativeDriver: true, ...(on ? { stiffness: 420, damping: 26 } : { stiffness: 240, damping: 9, mass: 0.8 }) }).start();
  };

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
    hold(true);
    measuring.current = true;
    released.current = false;
    // Measure on every grab: the panel may have scrolled or moved since the last layout.
    track.current?.measureInWindow((x: number, _y: number, width: number) => {
      bounds.current = { x, width: width || 1 };
      update(pageX, false);
      measuring.current = false;
      if (released.current) finish();
    });
  };
  const finish = () => {
    if (measuring.current) {
      released.current = true;
      return;
    }
    setDragging(false);
    hold(false);
    const snapped = Math.round((Math.round(latest.current / step) * step) * 1000) / 1000;
    latest.current = snapped;
    onChange(snapped);
    onCommit?.(snapped);
  };

  const thumb = liquid ? 18 : dragging ? 22 : 18;
  const skin = sliderSkin(thumb);
  const { trackH } = skin;
  const thumbW = liquid ? 34 : skin.thumbW;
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
            overflow: 'hidden',
            ...skin.track,
          },
        ]}>
        <View style={[{ width: `${v * 100}%`, height: '100%', backgroundColor: colors.amber, borderRadius: trackH / 2 }, skin.fill, smoothCss]} />
      </View>
      <Animated.View
        pointerEvents="none"
        style={[
          {
            position: 'absolute',
            left: `${v * 100}%`,
            marginLeft: -thumbW / 2,
            width: thumbW,
            height: thumb,
            borderRadius: thumb / 2,
            ...skin.knob,
          },
          liquid
            ? {
                backgroundColor: '#FFFFFF',
                borderColor: 'rgba(255, 255, 255, 0.9)',
                transform: [
                  { scaleX: grow.interpolate({ inputRange: [0, 1], outputRange: [1, 1.45] }) },
                  { scaleY: grow.interpolate({ inputRange: [0, 1], outputRange: [1, 1.6] }) },
                ],
              }
            : null,
          smoothCss,
        ]}
      />
    </View>
  );
}

// Liquid Glass proportions, after the kit's range slider (its 32-unit track drawn 8px thick): the
// thumb rests as a 132 × 68 white pill and opens into a 245 × 120 clear lens while held, which sits
// a little behind the finger (LEAD) so the value under it shows through.
const TRACK = 8;
const UNIT = TRACK / 32;
const REST = { w: 132 * UNIT, h: 68 * UNIT };
const LENS = { w: 245 * UNIT, h: 120 * UNIT };
const LEAD = 22 * UNIT;
const HEIGHT = 34;

const snapTo = (raw: number, step: number) => Math.round(Math.round(raw / step) * step * 1000) / 1000;
const node = (ref: { current: ViewInstance | null }) => ref.current as unknown as HTMLElement | null;

/**
 * Liquid Glass (web), moving like the kit's slider. The thumb follows the value on a quick spring
 * without overshoot, squashes a little (4 % at most) with its speed, and opens into clear glass that
 * bends the track while it is held (Full; Lite grows and stays white). Grab the thumb to drag it
 * from where it is; press the track elsewhere and it jumps there first. Every part of its motion is
 * written straight onto the DOM each frame, so it never waits on a React render.
 */
function LiquidSlider({ value, onChange, onCommit, label, step = 0.01 }: SliderProps) {
  const full = liquidFull();
  const track = useRef<ViewInstance>(null);
  const thumb = useRef<ViewInstance>(null);
  const fill = useRef<ViewInstance>(null);
  const width = useRef(0);
  const latest = useRef(value);
  const grip = useRef<{ startX: number; start: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const springs = useRef<{ at: Spring; press: Spring; stretch: number } | null>(null);
  const v = clamp(value);

  /** The glass's half width and centre (px) as it is now. */
  const shape = () => {
    const s = springs.current!;
    const p = clamp(s.press.value, -0.12, 1.15);
    const pc = clamp(s.press.value);
    const hx = lerp(REST.w / 2, LENS.w / 2, p);
    const hy = lerp(REST.h / 2, LENS.h / 2, p);
    const inset = hx * (1 - 0.44 * pc);
    const length = width.current;
    const x = Math.min(length - inset, Math.max(inset, s.at.value * length - LEAD * pc));
    return { hx, hy, pc, x };
  };
  const paint = () => {
    const s = springs.current;
    const t = node(thumb);
    if (!s || !t) return;
    const { hx, hy, pc, x } = shape();
    const st = s.stretch;
    const sx = ((hx * 2) / LENS.w) * (1 + Math.abs(st));
    const sy = ((hy * 2) / LENS.h) * (1 - Math.abs(st) * 0.45);
    const left = x - LENS.w / 2 - st * 60 * UNIT;
    t.style.transform = `translate3d(${left.toFixed(2)}px, 0, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
    t.style.backgroundColor = `rgba(255, 255, 255, ${(full ? 1 - pc : 1 - 0.12 * pc).toFixed(3)})`;
    const f = node(fill);
    const end = s.at.value * width.current;
    if (f) f.style.width = `${(end <= 0 ? 0 : Math.max(TRACK, end)).toFixed(2)}px`;
  };
  const kick = useFrameJob((dt) => {
    const s = springs.current;
    if (!s || !node(thumb)?.isConnected) return false;
    s.at.target = latest.current;
    s.at.step(dt);
    // Squash and stretch with the speed, smoothed.
    const speed = s.at.velocity * width.current;
    const goal = clamp((speed / UNIT) * 9e-5, -0.04, 0.04);
    s.stretch += (goal - s.stretch) * Math.min(1, dt * 18);
    s.press.target = grip.current ? 1 : 0;
    s.press.step(dt);
    const done = !grip.current && s.at.settled() && s.press.settled() && Math.abs(s.stretch) < 1e-4;
    if (done) {
      s.at.finish();
      s.press.finish();
      s.stretch = 0;
    }
    paint();
    return !done;
  });
  const update = () => {
    const s = springs.current;
    if (s && prefersReducedMotion()) {
      s.at.set(latest.current);
      s.press.set(grip.current ? 1 : 0);
      s.stretch = 0;
      paint();
      return;
    }
    kick();
  };

  useLayoutEffect(() => {
    const el = node(track);
    width.current = el?.offsetWidth ?? 0;
    springs.current = { at: new Spring(latest.current, SPRINGS.value), press: new Spring(0, SPRINGS.press), stretch: 0 };
    paint();
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      width.current = el.offsetWidth;
      paint();
    });
    ro.observe(el);
    return () => ro.disconnect();
    // Built once; later values arrive through the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A value set from outside (keys, another control, the first load) glides there.
  useEffect(() => {
    if (grip.current) return;
    latest.current = v;
    update();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v]);

  const setFraction = (f: number) => {
    latest.current = Math.round(clamp(f) * 1000) / 1000;
    update();
    onChange(latest.current);
  };
  const localX = (pageX: number) => {
    const box = node(track)?.getBoundingClientRect();
    if (box?.width) width.current = box.width;
    return pageX - (box?.left ?? 0);
  };
  const grab = (e: GestureResponderEvent) => {
    const x = localX(e.nativeEvent.pageX);
    let start = latest.current;
    // Pressed the track rather than the glass: it jumps there, then drags from there.
    if (springs.current) {
      const g = shape();
      if (Math.abs(x - g.x) > g.hx + 8 * UNIT) start = x / (width.current || 1);
    }
    grip.current = { startX: x, start };
    setDragging(true);
    setFraction(start);
  };
  const move = (e: GestureResponderEvent) => {
    const g = grip.current;
    if (!g) return;
    setFraction(g.start + (localX(e.nativeEvent.pageX) - g.startX) / (width.current || 1));
  };
  const letGo = () => {
    grip.current = null;
    setDragging(false);
    const snapped = snapTo(latest.current, step);
    latest.current = snapped;
    update();
    onChange(snapped);
    onCommit?.(snapped);
  };
  const nudge = (delta: number) => {
    const next = clamp(Math.round((v + delta) * 100) / 100);
    onChange(next);
    onCommit?.(next);
  };

  return (
    <View
      ref={track}
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(v * 100) }}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'increment') nudge(0.05);
        if (e.nativeEvent.actionName === 'decrement') nudge(-0.05);
      }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={grab}
      onResponderMove={move}
      onResponderRelease={letGo}
      onResponderTerminate={letGo}
      {...({
        tabIndex: 0,
        onKeyDown: (e: { key: string }) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') nudge(0.05);
          if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') nudge(-0.05);
        },
      } as object)}
      style={[
        { height: HEIGHT, justifyContent: 'center', direction: 'ltr' },
        { cursor: dragging ? 'grabbing' : 'pointer', touchAction: 'none', userSelect: 'none' } as object,
      ]}>
      <View
        pointerEvents="none"
        style={{ height: TRACK, borderRadius: TRACK / 2, backgroundColor: colors.surfaceHighest, overflow: 'hidden', ...glassControl(colors.surfaceHighest) }}>
        <View ref={fill} style={{ height: '100%', width: 0, backgroundColor: colors.amber, borderRadius: TRACK / 2 }} />
      </View>
      <View
        ref={thumb}
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: 0,
          top: (HEIGHT - LENS.h) / 2,
          width: LENS.w,
          height: LENS.h,
          borderRadius: LENS.h / 2,
          ...material('drop'),
          ...({ willChange: 'transform' } as object),
        }}
      />
    </View>
  );
}
