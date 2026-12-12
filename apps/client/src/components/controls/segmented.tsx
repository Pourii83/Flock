import type { ReactNode } from 'react';
import { Animated, Platform, View, type TextStyle } from 'react-native';
import { Pressable } from '@/components/pressable';

import { colors, liquidFull, liquidWeb, material, radius } from '@/theme';
import { Icon, T, type IconName } from '../ui';
import { useSlidingHighlight } from './sliding';

export type SegmentOption<V extends string> = {
  value: V;
  label: string;
  icon?: IconName;
  labelStyle?: TextStyle;
  /** Beside the label: a count or a badge, in its own colours. */
  trailing?: ReactNode;
};

/**
 * A row of mutually exclusive choices in one capsule (language, noise cancellation, upload size):
 * one accent pill slides to the chosen segment. In Liquid Glass Full a clear lens rides with it and
 * opens over a held segment. `fit` sizes the capsule to its content instead of filling the row.
 * `tone="neutral"` lifts the chosen segment in a raised surface instead of the accent (a view
 * filter, like the chat filters and the tab bar, rather than a setting).
 */
export function Segmented<V extends string>({
  options,
  value,
  onChange,
  leading,
  fit,
  size = 'md',
  label,
  tone = 'accent',
}: {
  options: SegmentOption<V>[];
  value: V;
  onChange: (value: V) => void;
  /** Something before the first segment, e.g. an icon. */
  leading?: ReactNode;
  fit?: boolean;
  size?: 'sm' | 'md';
  label?: string;
  tone?: 'accent' | 'neutral';
}) {
  const accent = tone === 'accent';
  const chosenText = accent ? colors.onAmber : colors.text;
  const restText = accent ? colors.text : colors.textMuted;
  const lens = liquidWeb() && liquidFull();
  // A value none of the segments stands for (a custom size typed elsewhere) lights none of them.
  const chosen = options.findIndex((o) => o.value === value);
  const { pill, drop, still, glide, itemLayout, pressIn, pressOut } = useSlidingHighlight(Math.max(0, chosen), { lens });
  const web = Platform.OS === 'web';
  const highlight = {
    position: 'absolute',
    // Items measure from the capsule's outer edge, the highlight from inside its 1px border.
    left: -1,
    top: -1,
    borderRadius: radius.pill,
    ...(web ? { willChange: 'transform, width' } : still ? {} : { opacity: 0 }),
  } as const;
  // Phones: the highlight glides on springs (useSlidingHighlight's `glide`), from inside the border.
  const moving = !web && still ? { left: Animated.subtract(glide.x, 1), top: Animated.subtract(glide.y, 1), width: glide.w, height: glide.h, transform: [{ scaleX: glide.swell.interpolate({ inputRange: [0, 1], outputRange: [1, 1.14] }) }, { scaleY: glide.swell.interpolate({ inputRange: [0, 1], outputRange: [1, 1.1] }) }] } : null;
  const Pill = web ? View : Animated.View;
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        padding: 4,
        borderRadius: radius.pill,
        backgroundColor: colors.surface,
        borderWidth: 1,
        borderColor: colors.surfaceHigh,
        alignSelf: fit ? 'center' : 'stretch',
      }}>
      <Pill
        ref={pill as never}
        pointerEvents="none"
        style={[
          highlight as object,
          moving as object,
          accent ? { backgroundColor: colors.amber, ...material('tint') } : { backgroundColor: colors.surfaceHighest, ...material('inset') },
          chosen < 0 ? { display: 'none' } : null,
        ]}
      />
      {leading}
      {options.map((o, i) => {
        const active = i === chosen;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityState={{ selected: active }}
            accessibilityLabel={o.label}
            onLayout={itemLayout(i)}
            onPress={() => {
              if (!active) onChange(o.value);
            }}
            onPressIn={lens ? () => pressIn(i) : undefined}
            onPressOut={lens ? pressOut : undefined}
            {...({ dataSet: active ? { lqChosen: 'true' } : {} } as object)}
            style={({ hovered }: any) => ({
              // What the chosen label turns to while clear glass travels over it.
              ...({ '--lq-rest': restText } as object),
              // Equal parts whatever the label length: the chosen one must not grow.
              ...(fit ? {} : { flex: 1, flexBasis: 0, minWidth: 0 }),
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              paddingHorizontal: fit ? 16 : 8,
              paddingVertical: size === 'sm' ? 6 : 10,
              borderRadius: radius.pill,
              backgroundColor: hovered && !active ? colors.surfaceHigh : 'transparent',
              ...(web ? ({ transition: 'background-color 160ms ease' } as object) : {}),
            })}>
            {o.icon && <Icon name={o.icon} size={15} color={active ? chosenText : colors.textMuted} />}
            <T
              variant="labelLg"
              color={active ? chosenText : restText}
              numberOfLines={2}
              style={[{ textAlign: 'center', fontSize: 14, lineHeight: 19 }, web ? ({ transition: 'color 200ms ease' } as object) : null, o.labelStyle]}>
              {o.label}
            </T>
            {o.trailing}
          </Pressable>
        );
      })}
      {lens && (
        // Above the segments, so its rim bends their labels.
        <View ref={drop} pointerEvents="none" style={[highlight as object, { opacity: 0, backgroundColor: 'rgba(255, 255, 255, 0.04)', ...material('drop') }]} />
      )}
    </View>
  );
}
