import { useEffect, useState } from 'react';
import { Animated, Easing, Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { t } from '@/lib/i18n';
import { prefersReducedMotion } from '@/lib/spring';
import { colors } from '@/theme';

/** One wingbeat, in ms. */
const BEAT = 1100;
/** The flock in a small V: the leader ahead and higher, two behind it, each a beat-third apart. */
const BIRDS = [
  { x: 0.5, y: 0.16, scale: 1, phase: 0 },
  { x: 0.18, y: 0.56, scale: 0.78, phase: 0.36 },
  { x: 0.82, y: 0.56, scale: 0.78, phase: 0.7 },
];
const STEPS = 12;

/** Samples a periodic curve so a single looping value drives every bird, each at its own phase. */
function cycle(phase: number, f: (u: number) => number) {
  const inputRange = Array.from({ length: STEPS + 1 }, (_, i) => i / STEPS);
  return { inputRange, outputRange: inputRange.map((u) => f((u + phase) % 1)) };
}

/**
 * Flock's loading mark: three gulls flying in a small V, beating their wings out of step and rising a
 * little with each downstroke. Only transforms move (one looping value, on the native driver where
 * there is one), so it costs nothing to keep running. With reduced motion the birds hold still and
 * breathe instead. For a page or a section that is loading; a button or a row keeps its small spinner.
 */
export function FlockLoader({ size = 48, color = colors.amberText, style }: { size?: number; color?: string; style?: StyleProp<ViewStyle> }) {
  const [time] = useState(() => new Animated.Value(0));
  const [still] = useState(prefersReducedMotion);
  useEffect(() => {
    const loop = Animated.loop(Animated.timing(time, { toValue: 1, duration: still ? BEAT * 2 : BEAT, easing: Easing.linear, useNativeDriver: Platform.OS !== 'web' }));
    loop.start();
    return () => loop.stop();
  }, [time, still]);

  const height = size * 0.72;
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={t('Loading…')}
      style={[{ width: size, height, alignSelf: 'center' }, style]}>
      {BIRDS.map((bird, i) => {
        const w = size * 0.44 * bird.scale;
        const h = w * 0.42;
        // Wings up (1) through level to down (−0.55) and back: the gull shape flipped is its downstroke.
        const flap = time.interpolate(cycle(bird.phase, (u) => 0.225 + 0.775 * Math.cos(2 * Math.PI * u)));
        // It rises as the wings come down.
        const bob = time.interpolate(cycle(bird.phase, (u) => -Math.sin(2 * Math.PI * u) * size * 0.035));
        const breathe = time.interpolate(cycle(bird.phase, (u) => 0.55 + 0.45 * (0.5 + 0.5 * Math.cos(2 * Math.PI * u))));
        return (
          <Animated.View
            key={i}
            style={{
              position: 'absolute',
              left: bird.x * size - w / 2,
              top: bird.y * height,
              width: w,
              height: h,
              ...(still ? { opacity: breathe } : { transform: [{ translateY: bob }, { scaleY: flap }] }),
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
