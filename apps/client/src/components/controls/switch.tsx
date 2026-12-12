import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Animated, Easing, Platform, View, type ViewInstance } from 'react-native';
import { Pressable } from '@/components/pressable';

import { isRTL } from '@/lib/i18n';
import { clamp, prefersReducedMotion, Spring, SPRINGS, useFrameJob } from '@/lib/spring';
import { colors, glassControl, liquidFull, liquidWeb, material, radius } from '@/theme';
import { T } from '../ui';

const TOGGLE_MS = 220;

/**
 * The on/off switch drawn inside a switch row: the knob slides across and the track's colour fades.
 * The row around it owns the press and the accessibility state (see SwitchRow); `pressed` is the
 * row being held, and `onDrag` is told where a knob dragged across the track was let go.
 */
export function Switch({ value, pressed = false, onDrag }: { value: boolean; pressed?: boolean; onDrag?: (next: boolean) => void }) {
  return liquidWeb() ? <LiquidToggle value={value} pressed={pressed} onDrag={onDrag} /> : <PlainToggle value={value} />;
}

function PlainToggle({ value }: { value: boolean }) {
  const web = Platform.OS === 'web';
  const [x] = useState(() => new Animated.Value(value ? 1 : 0));
  useEffect(() => {
    // Phones: Animated on the native thread. The web slides with a CSS transition instead, which the
    // browser runs on its compositor, smooth even while a repaint keeps the page busy.
    if (web) return;
    Animated.timing(x, {
      toValue: value ? 1 : 0,
      duration: TOGGLE_MS,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [value, x, web]);
  // The knob travels 18px toward the end: rightward in English, leftward in Persian.
  const travel = isRTL() ? -18 : 18;
  const ease = 'cubic-bezier(0.2, 0.7, 0.3, 1)';
  const knobStyle = {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: value ? colors.onAmber : colors.textMuted,
  };
  return (
    <View
      style={[
        {
          width: 42,
          height: 24,
          borderRadius: 12,
          padding: 3,
          backgroundColor: value ? colors.amber : colors.surfaceHighest,
        },
        glassControl(value ? colors.amber : colors.surfaceHighest),
        web
          ? ({
              transition: `background-color ${TOGGLE_MS}ms ease, box-shadow ${TOGGLE_MS}ms ease`,
            } as object)
          : null,
      ]}>
      {web ? (
        <View
          style={[
            knobStyle,
            { transform: [{ translateX: value ? travel : 0 }] },
            {
              transition: `transform ${TOGGLE_MS}ms ${ease}, background-color ${TOGGLE_MS}ms ease`,
            } as object,
          ]}
        />
      ) : (
        <Animated.View
          style={[
            knobStyle,
            {
              transform: [
                {
                  translateX: x.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0, travel],
                  }),
                },
              ],
            },
          ]}
        />
      )}
    </View>
  );
}

// Liquid Glass proportions, after the kit's switch (iOS 26): a 137 × 60 track with an 81 × 51 knob,
// drawn 24px tall like the plain switch (28 read too big beside the rows, Flock Issues). Pressed or travelling, the knob opens 1.55× into a clear lens.
const TRACK_H = 24;
const UNIT = TRACK_H / 60;
const TRACK_W = 137 * UNIT;
const KNOB = { w: 81 * UNIT, h: 51 * UNIT };
const PAD = (TRACK_H - KNOB.h) / 2;
const TRAVEL = TRACK_W - KNOB.w - PAD * 2;
const LENS_SCALE = 1.55;
/** The knob is laid out at its open size and scaled down to rest, so its glass is built once. */
const LENS = { w: KNOB.w * LENS_SCALE, h: KNOB.h * LENS_SCALE };
/** Let go while the knob still moves this fast (px per ms, over the last 80 ms) and it goes the way it was flicked. */
const FLICK = { speed: 0.11, window: 80 };
const node = (ref: { current: ViewInstance | null }) => ref.current as unknown as HTMLElement | null;

/**
 * The knob's glass. A drop's shadow falls below it, but here only a 2px gap of track shows round the
 * knob: a shadow that falls darkens just the gap under it and the knob looks as if it sits low. So
 * the knob's shadow lies evenly all round it.
 */
function knobGlass(): object {
  const glass = material('drop') as { boxShadow?: string };
  if (!glass.boxShadow) return glass;
  return { ...glass, boxShadow: glass.boxShadow.replace(/, 0 \d+px \d+px (rgba\([^)]*\))$/, ', 0 0 10px $1') };
}

type Drag = {
  id: number;
  startX: number;
  startPos: number;
  moved: boolean;
  trail: { x: number; t: number }[];
};

/**
 * Liquid Glass (web), moving like the kit's switch: a white pill knob that opens into a clear lens
 * the moment it is pressed (Full; Lite grows a little and stays white), stays open while it crosses
 * the track and closes with a small give as it lands. The track's colour follows the knob's place.
 * The knob can be dragged or flicked across. Its springs write straight onto the nodes, frame by
 * frame, without a React render.
 */
function LiquidToggle({ value, pressed, onDrag }: { value: boolean; pressed: boolean; onDrag?: (next: boolean) => void }) {
  const full = liquidFull();
  const rtl = isRTL();
  const track = useRef<ViewInstance>(null);
  const knob = useRef<ViewInstance>(null);
  const fill = useRef<ViewInstance>(null);
  const springs = useRef<{ pos: Spring; press: Spring } | null>(null);
  const drag = useRef<Drag | null>(null);
  const dragPos = useRef<number | null>(null);
  const held = useRef(false);
  const live = useRef({ value, pressed, onDrag });
  useLayoutEffect(() => {
    live.current = { value, pressed, onDrag };
  });

  const paint = () => {
    const s = springs.current;
    const k = node(knob);
    if (!s || !k) return;
    const p = clamp(s.press.value, -0.12, 1.15);
    const grow = 1 + ((full ? LENS_SCALE : 1.2) - 1) * p;
    const center = PAD + KNOB.w / 2 + s.pos.value * TRAVEL;
    const x = (rtl ? TRACK_W - center : center) - LENS.w / 2;
    k.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0) scale(${(grow / LENS_SCALE).toFixed(4)})`;
    // White at rest; clear glass while open (Full).
    k.style.backgroundColor = `rgba(255, 255, 255, ${full ? (1 - clamp(s.press.value)).toFixed(3) : 1})`;
    const f = node(fill);
    if (f) f.style.opacity = clamp(s.pos.value).toFixed(3);
  };
  const kick = useFrameJob((dt) => {
    const s = springs.current;
    if (!s || !node(knob)?.isConnected) return false;
    const target = dragPos.current ?? (live.current.value ? 1 : 0);
    s.pos.config = dragPos.current !== null ? SPRINGS.drag : SPRINGS.knob;
    s.pos.target = target;
    s.pos.step(dt);
    const travelling = dragPos.current === null && Math.abs(s.pos.value - target) > 0.08;
    s.press.target = live.current.pressed || held.current || travelling ? 1 : 0;
    s.press.step(dt);
    const done = s.pos.settled() && s.press.settled();
    if (done) {
      s.pos.finish();
      s.press.finish();
    }
    paint();
    return !done;
  });
  const update = () => {
    const s = springs.current;
    if (s && prefersReducedMotion()) {
      s.pos.set(dragPos.current ?? (live.current.value ? 1 : 0));
      s.press.set(0);
      paint();
      return;
    }
    kick();
  };

  useLayoutEffect(() => {
    springs.current = {
      pos: new Spring(value ? 1 : 0, SPRINGS.knob),
      press: new Spring(0, SPRINGS.press),
    };
    paint();
    // Built once; changes arrive through the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    update();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, pressed]);

  // Dragging the knob (the row around it toggles on a plain press).
  useEffect(() => {
    const el = node(track);
    if (!el) return;
    const dir = rtl ? -1 : 1;
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || drag.current) return;
      el.setPointerCapture?.(e.pointerId);
      held.current = true;
      drag.current = {
        id: e.pointerId,
        startX: e.clientX,
        startPos: live.current.value ? 1 : 0,
        moved: false,
        trail: [{ x: e.clientX, t: e.timeStamp }],
      };
      update();
    };
    const move = (e: PointerEvent) => {
      const d = drag.current;
      if (!d || e.pointerId !== d.id) return;
      d.trail.push({ x: e.clientX, t: e.timeStamp });
      while (d.trail.length > 2 && e.timeStamp - d.trail[0].t > FLICK.window) d.trail.shift();
      const dx = (e.clientX - d.startX) * dir;
      if (!d.moved && Math.abs(dx) < 3) return;
      d.moved = true;
      dragPos.current = clamp(d.startPos + dx / TRAVEL);
      update();
    };
    const up = (e: PointerEvent) => {
      const d = drag.current;
      if (!d || e.pointerId !== d.id) return;
      drag.current = null;
      held.current = false;
      const at = dragPos.current;
      dragPos.current = null;
      if (d.moved && at !== null && e.type !== 'pointercancel') {
        const first = d.trail[0];
        const span = e.timeStamp - first.t;
        const speed = span > 0 && span <= FLICK.window * 2 ? ((e.clientX - first.x) * dir) / span : 0;
        live.current.onDrag?.(Math.abs(speed) >= FLICK.speed ? speed > 0 : at > 0.5);
      }
      update();
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rtl]);

  return (
    <View
      ref={track}
      style={[
        {
          width: TRACK_W,
          height: TRACK_H,
          borderRadius: TRACK_H / 2,
          backgroundColor: colors.surfaceHighest,
        },
        glassControl(colors.surfaceHighest),
        { touchAction: 'none', cursor: 'pointer' } as object,
      ]}>
      <View
        ref={fill}
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          right: 0,
          bottom: 0,
          borderRadius: TRACK_H / 2,
          backgroundColor: colors.amber,
          opacity: value ? 1 : 0,
        }}
      />
      <View
        ref={knob}
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: 0,
          top: (TRACK_H - LENS.h) / 2,
          width: LENS.w,
          height: LENS.h,
          borderRadius: LENS.h / 2,
          ...knobGlass(),
          ...({ willChange: 'transform' } as object),
        }}
      />
    </View>
  );
}

/**
 * A setting that is on or off: its name, a line saying what it does, and the switch. The whole row
 * is the press target. `framed` sits it in its own box (a setting on its own); without, it is a row
 * of a list that only lights up under the mouse.
 */
export function SwitchRow({
  label,
  description,
  value,
  onChange,
  disabled,
  framed,
}: {
  label: string;
  description?: string;
  value: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  framed?: boolean;
}) {
  // A knob dragged across the track toggles by itself; the click its release makes is not a press.
  const dragged = useRef(0);
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => {
        if (Date.now() - dragged.current < 400) return;
        onChange(!value);
      }}
      style={({ hovered }: any) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        opacity: disabled ? 0.5 : 1,
        ...(framed
          ? {
              padding: 12,
              borderRadius: radius.lg,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: hovered ? colors.surfaceHigh : colors.well,
            }
          : {
              paddingHorizontal: 10,
              marginHorizontal: -10,
              paddingVertical: 12,
              borderRadius: radius.md,
              backgroundColor: hovered ? colors.surfaceHigh : 'transparent',
            }),
      })}>
      {({ pressed }: { pressed: boolean }) => (
        <>
          <View style={{ flex: 1, gap: 2 }}>
            <T variant="labelLg">{label}</T>
            {!!description && (
              <T variant="bodySm" color={colors.textMuted}>
                {description}
              </T>
            )}
          </View>
          <Switch
            value={value}
            pressed={pressed}
            onDrag={(next) => {
              dragged.current = Date.now();
              if (next !== value) onChange(next);
            }}
          />
        </>
      )}
    </Pressable>
  );
}
