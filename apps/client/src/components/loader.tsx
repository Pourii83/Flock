import { useEffect, useState } from 'react';
import { Animated, Easing, Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { t } from '@/lib/i18n';
import { prefersReducedMotion } from '@/lib/spring';
import { colors } from '@/theme';

/** One full glide around the loop, in ms. */
const ORBIT = 2100;
/**
 * Three gulls in a staggered flock gliding smoothly along an elliptical path while beating their
 * wings out of step. Each bird carries a phase offset so they trail one another like a small
 * flock flying across and circling back.
 */
const BIRDS = [
  { phase: 0, scale: 1, yBias: -0.06 },
  { phase: 0.16, scale: 0.82, yBias: 0.08 },
  { phase: 0.32, scale: 0.72, yBias: -0.02 },
];
const STEPS = 24;

/** Samples a periodic curve so a single looping value drives every bird, each at its own phase. */
function cycle(phase: number, f: (u: number) => number) {
  const inputRange = Array.from({ length: STEPS + 1 }, (_, i) => i / STEPS);
  return { inputRange, outputRange: inputRange.map((u) => f((u + phase) % 1)) };
}

/**
 * Flock's loading mark: a small flock of three gulls circling and gliding together while beating
 * their wings. Only transforms and opacity animate (one looping value, on the native driver where
 * available), so it runs smoothly at low cost. With reduced motion, the birds hold a calm V and
 * breathe instead.
 */
export function FlockLoader({ size = 48, color = colors.amberText, style }: { size?: number; color?: string; style?: StyleProp<ViewStyle> }) {
  const [time] = useState(() => new Animated.Value(0));
  const [still] = useState(prefersReducedMotion);
  useEffect(() => {
    // isInteraction false: a loop that never ends would otherwise hold every list's next batch of rows
    // back for as long as it spins (a page loading behind the chats left the list at its first ten).
    const loop = Animated.loop(Animated.timing(time, { toValue: 1, duration: ORBIT, easing: Easing.linear, useNativeDriver: Platform.OS !== 'web', isInteraction: false }));
    loop.start();
    return () => loop.stop();
  }, [time, still]);

  const height = size * 0.88;
  const rx = size * 0.3;
  const ry = height * 0.24;
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={t('Loading…')}
      style={[{ width: size, height, alignSelf: 'center' }, style]}>
      {BIRDS.map((bird, i) => {
        const w = size * 0.42 * bird.scale;
        const h = w * 0.42;
        const baseLeft = size * 0.5 - w / 2;
        const baseTop = height * (0.5 + bird.yBias) - h / 2;
        // Elliptical orbit: the birds sweep forward across the front and loop gently behind.
        const tx = time.interpolate(cycle(bird.phase, (u) => Math.cos(2 * Math.PI * u) * rx));
        const ty = time.interpolate(cycle(bird.phase, (u) => Math.sin(2 * Math.PI * u) * ry - Math.sin(6 * Math.PI * u) * size * 0.025));
        // Wings beat three times per orbit, slightly out of step across the flock.
        const flap = time.interpolate(cycle(bird.phase, (u) => 0.22 + 0.78 * Math.cos(6 * Math.PI * u)));
        const depth = time.interpolate(cycle(bird.phase, (u) => 0.82 + 0.22 * Math.sin(2 * Math.PI * u)));
        const fade = time.interpolate(cycle(bird.phase, (u) => 0.58 + 0.42 * Math.sin(2 * Math.PI * u)));
        const breathe = time.interpolate(cycle(bird.phase, (u) => 0.55 + 0.45 * (0.5 + 0.5 * Math.cos(2 * Math.PI * u))));
        const staticX = i === 0 ? 0 : i === 1 ? -size * 0.24 : size * 0.24;
        const staticY = i === 0 ? -height * 0.14 : height * 0.12;
        return (
          <Animated.View
            key={i}
            style={{
              position: 'absolute',
              left: baseLeft,
              top: baseTop,
              width: w,
              height: h,
              opacity: still ? breathe : fade,
              transform: still
                ? [{ translateX: staticX }, { translateY: staticY }]
                : [{ translateX: tx }, { translateY: ty }, { scale: depth }, { scaleY: flap }],
            }}>
            <Svg width={w} height={h} viewBox="0 0 24 10">
              <Path d="M1.5 7.5 C5 2, 9 2.5, 12 7 C15 2.5, 19 2, 22.5 7.5" stroke={color} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" fill="none" />
            </Svg>
          </Animated.View>
        );
      })}
    </View>
  );
}
