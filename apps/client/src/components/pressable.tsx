// Pressable for the whole app. On the web and in most themes it is React Native's own. In Liquid
// Glass Full on a phone, a glass control (one whose style carries material()'s lens, tint, gem or
// inset mark, like the web's CSS picks them) squishes when pressed and springs back with a small
// bounce on a native spring, the motion the web's Liquid Glass has (user request).
import { forwardRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, Animated, Pressable as RNPressable, StyleSheet, type GestureResponderEvent, type PressableProps, type PressableStateCallbackType, type StyleProp, type ViewStyle } from 'react-native';

import { liquidPhone } from '@/theme';

const SQUISHY = new Set(['lens', 'tint', 'gem', 'inset']);
const Animate = Animated.createAnimatedComponent(RNPressable);

let still = false;
void AccessibilityInfo.isReduceMotionEnabled().then((v) => {
  still = v;
});
AccessibilityInfo.addEventListener('reduceMotionChanged', (v) => {
  still = v;
});

type Props = PressableProps & { style?: StyleProp<ViewStyle> | ((state: PressableStateCallbackType) => StyleProp<ViewStyle>) };

export const Pressable = forwardRef<ComponentRef<typeof RNPressable>, Props>(function Pressable(props, ref) {
  const [scale] = useState(() => new Animated.Value(1));
  const [pressed, setPressed] = useState(false);
  if (!liquidPhone()) return <RNPressable ref={ref} {...props} />;

  const { style, onPressIn, onPressOut, ...rest } = props;
  const resolved = typeof style === 'function' ? style({ pressed, hovered: false } as PressableStateCallbackType) : style;
  const flat = (StyleSheet.flatten(resolved) ?? {}) as ViewStyle & { '--lq'?: string };
  if (!flat['--lq'] || !SQUISHY.has(flat['--lq']) || props.disabled) return <RNPressable ref={ref} {...props} />;

  const to = (value: number, bouncy: boolean) =>
    still
      ? scale.setValue(1)
      : Animated.spring(scale, { toValue: value, useNativeDriver: true, ...(bouncy ? { stiffness: 260, damping: 9, mass: 0.8 } : { stiffness: 520, damping: 30 }) }).start();
  const { transform, ...base } = flat;
  return (
    <Animate
      ref={ref as never}
      {...rest}
      onPressIn={(e: GestureResponderEvent) => {
        setPressed(true);
        to(0.93, false);
        onPressIn?.(e);
      }}
      onPressOut={(e: GestureResponderEvent) => {
        setPressed(false);
        to(1, true);
        onPressOut?.(e);
      }}
      style={[base, { transform: [...((transform as object[] | undefined) ?? []), { scale }] }] as never}
    />
  );
});
