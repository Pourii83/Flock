import Feather from '@expo/vector-icons/Feather';
import { forwardRef, isValidElement, useState, type ComponentProps, type ComponentRef, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  View,
  type PressableProps,
  type StyleProp,
  type TextInputInstance,
  type TextInputProps,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { Pressable } from '@/components/pressable';
import Svg, { Path } from 'react-native-svg';
import { ICON_PATHS } from './icon-paths';

import { isRTL, num, t } from '@/lib/i18n';
import { chosenChip, controlRadius, colors, floatsPanes, fonts, glassControl, material, pressScale, radius, type, type TypeVariant } from '@/theme';
import { buttonPalette, type ButtonVariant } from '@/skins/button';

// App-styled hover tooltip (web/desktop); platform files: tooltip.web.tsx / tooltip.tsx.
import { Tooltip } from './tooltip';

export { Tooltip };

// Web-only: hide the browser focus ring on inputs (we draw our own).
export const noOutline = { outlineStyle: 'none' } as unknown as TextStyle;

// ---------- text ----------

export function T({
  variant = 'body',
  color = colors.text,
  style,
  ...rest
}: TextProps & { variant?: TypeVariant; color?: string }) {
  return <Text {...rest} style={[type[variant], { color }, style, persianFont(plainText(rest.children), [type[variant], style])]} />;
}

// Arabic, Arabic Supplement, Arabic Extended-A, Presentation Forms A and B (covers Persian letters).
const PERSIAN = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;
export const hasPersian = (text: string | null | undefined): boolean => !!text && PERSIAN.test(text);

// The first letter that has a direction decides a paragraph's direction (what dir="auto" does).
const STRONG = /[A-Za-zÀ-ɏͰ-ϿЀ-ӿ]|[֐-ࣿיִ-﷿ﹰ-﻿]/;
const RTL_LETTER = /[֐-ࣿיִ-﷿ﹰ-﻿]/;

/** true for right-to-left text, false for left-to-right, null when it has no letters (emoji, numbers). */
export function textIsRTL(text: string | null | undefined): boolean | null {
  const m = text ? STRONG.exec(text) : null;
  return m ? RTL_LETTER.test(m[0]) : null;
}

/**
 * Props that align user-written text by its own language, not the app's: Persian wraps flush right
 * and English flush left whatever the UI language is. Web marks the element for the
 * `[data-bidi='plain']` rule in public/index.html (`unicode-bidi: plaintext` + `text-align: start`),
 * so mixed messages line up paragraph by paragraph; react-native-web would turn a `start` style into
 * `right` in a right-to-left UI. Android treats textAlign as relative to the layout direction (in a
 * right-to-left UI 'left' is the start, the right edge), so the value is picked against the UI direction.
 */
export function contentDirection(text: string | null | undefined): { style?: TextStyle; dataSet?: Record<string, string> } {
  if (Platform.OS === 'web') return { dataSet: { bidi: 'plain' } };
  const rtl = textIsRTL(text);
  if (rtl === null) return {};
  const sameAsUi = rtl === isRTL();
  return {
    style: {
      writingDirection: rtl ? 'rtl' : 'ltr',
      textAlign: Platform.OS === 'android' ? (sameAsUi ? 'left' : 'right') : rtl ? 'right' : 'left',
    },
  };
}

const plainText = (node: ReactNode): string => {
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(plainText).join('');
  // Nested <Text> children.
  if (isValidElement(node)) return plainText((node.props as { children?: ReactNode }).children);
  return '';
};

/**
 * Style patch for text that contains Persian. Negative or positive letter-spacing breaks the joined
 * Arabic-script letters on every platform. Web already falls back to Vazirmatn per glyph (theme.ts);
 * native has no fallback, so Inter_* is swapped for the matching Vazirmatn_* weight. When the UI
 * language is Persian, i18n.ts has already pointed `fonts` and `type` at Vazirmatn.
 */
export function persianFont(text: string | null | undefined, style: StyleProp<TextStyle>): TextStyle | null {
  if (!hasPersian(text)) return null;
  const family = StyleSheet.flatten(style)?.fontFamily;
  if (Platform.OS !== 'web' && family?.startsWith('Inter_')) return { letterSpacing: 0, fontFamily: family.replace('Inter_', 'Vazirmatn_') };
  return { letterSpacing: 0 };
}

// ---------- icons ----------

/** Feather's names, and our own drawings in icon-paths.ts. */
type FeatherName = ComponentProps<typeof Feather>['name'];
export type IconName = FeatherName | 'gif';

// Icons that point "forward/backward" and must mirror in right-to-left layouts.
const DIRECTIONAL = new Set<IconName>(['arrow-left', 'arrow-right', 'chevron-left', 'chevron-right', 'send', 'corner-up-left', 'log-out', 'arrow-up-right', 'arrow-down-left']);

export function Icon({ name, size = 20, color = colors.text }: { name: IconName; size?: number; color?: string }) {
  const mirror = isRTL() && DIRECTIONAL.has(name);
  const style = mirror ? { transform: [{ scaleX: -1 }] } : undefined;
  const d = ICON_PATHS[name];
  if (!d) return <Feather name={name as FeatherName} size={size} color={color} style={style} />;
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" style={style}>
      <Path d={d} />
    </Svg>
  );
}

/** A real pushpin (📌 shape), for pinned chats and pinned messages. */
export function PushPin({ size = 18, color = colors.text }: { size?: number; color?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z"
        fill={color}
      />
    </Svg>
  );
}

/**
 * A monochrome raised hand in the same line style as the Feather icons, so call controls look like
 * the rest of the dock (not an emoji). Drawn as SVG: no icon font to wait for.
 */
export function HandIcon({ size = 20, color = colors.text }: { size?: number; color?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2" />
      <Path d="M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2" />
      <Path d="M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8" />
      <Path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
    </Svg>
  );
}

/** Circular / rounded icon button with press + hover feedback. */
type IconButtonProps = {
  name: IconName;
  onPress?: (event?: any) => void;
  size?: number;
  iconSize?: number;
  color?: string;
  bg?: string;
  activeBg?: string;
  label: string;
  style?: StyleProp<ViewStyle>;
  disabled?: boolean;
  /** 'pill', 'lg' (16), or an exact radius, e.g. nestedRadius() inside a rounded box. */
  rounded?: 'pill' | 'lg' | number;
  hitSlop?: number;
};

/**
 * A round (or rounded-square) button with one icon. An accent `bg` makes it the main action of its
 * area (tinted glass in Liquid Glass); a press gives a little. The ref reaches its view, e.g. to open
 * a menu from where it sits.
 */
export const IconButton = forwardRef<ComponentRef<typeof View>, IconButtonProps>(function IconButton(
  { name, onPress, size = 40, iconSize = 20, color = colors.text, bg = 'transparent', activeBg = colors.surfaceHigh, label, style, disabled, rounded = 'pill', hitSlop },
  ref,
) {
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      disabled={disabled}
      hitSlop={hitSlop}
      style={({ pressed, hovered }: any) => [
        {
          width: size,
          height: size,
          borderRadius: typeof rounded === 'number' ? rounded : rounded === 'pill' ? radius.pill : radius.lg,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: pressed || hovered ? activeBg : bg,
          opacity: disabled ? 0.4 : 1,
          // Liquid Glass: an accent fill is tinted glass, any other fill (or the hover) a clear lens.
          ...glassControl(pressed || hovered ? activeBg : bg),
          // Liquid Glass on the web squishes it on a spring instead (src/lib/liquid-glass.ts).
          ...pressScale(pressed),
        },
        style,
      ]}>
      <Icon name={name} size={iconSize} color={color} />
    </Pressable>
  );
});

// ---------- buttons ----------


export function Button({
  title,
  onPress,
  variant = 'primary',
  icon,
  iconRight,
  loading,
  disabled,
  style,
  size = 'md',
  trailing,
}: {
  title: string;
  onPress?: PressableProps['onPress'];
  variant?: ButtonVariant;
  icon?: IconName;
  iconRight?: IconName;
  loading?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  size?: 'sm' | 'md' | 'lg';
  trailing?: ReactNode;
}) {
  const palette = buttonPalette(variant, !!disabled);
  const glassOff = palette.off;
  const height = { sm: 36, md: 48, lg: 56 }[size];
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed, hovered }: any) => [
        {
          height,
          paddingHorizontal: size === 'sm' ? 16 : 24,
          borderRadius: radius.pill,
          backgroundColor: palette.bg,
          borderWidth: 1,
          borderColor: palette.border,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          opacity: disabled && !glassOff ? 0.5 : pressed ? 0.85 : 1,
          transform: [{ scale: pressed ? 0.98 : 1 }],
        },
        variant === 'primary' && !glassOff && {
          shadowColor: colors.amber,
          shadowOpacity: hovered ? 0.45 : 0.3,
          shadowRadius: 16,
          shadowOffset: { width: 0, height: 4 },
          elevation: 6,
        },
        // Liquid Glass: the accent button gets a specular top edge; the ghost one is a pane of glass.
        variant === 'primary' && material(glassOff ? 'lens' : 'tint'),
        variant === 'ghost' && material('card'),
        variant === 'danger' && material('lens'),
        style,
      ]}>
      {loading ? (
        <ActivityIndicator color={palette.fg} />
      ) : (
        <>
          {icon && <Icon name={icon} size={size === 'sm' ? 16 : 18} color={palette.fg} />}
          <T variant={size === 'sm' ? 'label' : 'labelLg'} color={palette.fg} style={size === 'lg' && { fontSize: 17 }}>
            {title}
          </T>
          {iconRight && <Icon name={iconRight} size={18} color={palette.fg} />}
          {trailing}
        </>
      )}
    </Pressable>
  );
}

// ---------- inputs ----------

export const Field = forwardRef<
  TextInputInstance,
  TextInputProps & {
    label?: string;
    /** A Feather icon name, or a function that draws a custom icon in the given color. */
    icon?: IconName | ((color: string) => ReactNode);
    error?: string | null;
    right?: ReactNode;
  }
>(function Field({ label, icon, error, right, style, onFocus, onBlur, multiline, ...rest }, ref) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 8 }}>
      {label && (
        <T variant="labelLg" color={colors.text}>
          {label}
        </T>
      )}
      <View
        style={{
          flexDirection: 'row',
          alignItems: multiline ? 'flex-start' : 'center',
          backgroundColor: colors.well,
          borderRadius: radius.lg,
          borderWidth: 1.5,
          borderColor: error ? colors.danger : focused ? colors.amber : 'transparent',
          paddingHorizontal: 16,
          ...(multiline ? { minHeight: 88, paddingVertical: 12 } : { height: 56 }),
          gap: 12,
        }}>
        <View style={multiline ? { paddingTop: 2 } : undefined}>
          {typeof icon === 'function' ? icon(focused ? colors.amberText : colors.textMuted) : icon && <Icon name={icon} size={18} color={focused ? colors.amberText : colors.textMuted} />}
        </View>
        <TextInput
          ref={ref}
          multiline={multiline}
          placeholderTextColor={colors.textDim}
          onFocus={(e) => {
            setFocused(true);
            onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            onBlur?.(e);
          }}
          style={[
            {
              flex: 1,
              minWidth: 0,
              color: colors.text,
              fontFamily: fonts.medium,
              fontSize: 16,
              ...(multiline ? { minHeight: 64, maxHeight: 160, textAlignVertical: 'top', lineHeight: 22 } : { height: '100%' }),
            },
            noOutline,
            style,
            persianFont(rest.value || rest.defaultValue || rest.placeholder, [{ fontFamily: fonts.medium }, style]),
          ]}
          {...rest}
        />
        {right}
      </View>
      {!!error && (
        <T variant="bodySm" color={colors.danger}>
          {error}
        </T>
      )}
    </View>
  );
});

export function SearchBar({
  value,
  onChangeText,
  placeholder,
  shortcut,
  right,
  style,
  autoFocus,
  onEscape,
  onClose,
  closeLabel,
}: {
  value: string;
  onChangeText: (t: string) => void;
  placeholder: string;
  shortcut?: string;
  right?: ReactNode;
  style?: StyleProp<ViewStyle>;
  autoFocus?: boolean;
  onEscape?: () => void;
  /** A field that closes its panel: the X sits inside the field, always shown, and closes it. */
  onClose?: () => void;
  closeLabel?: string;
}) {
  return (
    <View
      style={[
        {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          backgroundColor: colors.surface,
          borderRadius: controlRadius(radius.lg),
          borderWidth: 1,
          borderColor: colors.surfaceHigh,
          paddingHorizontal: 14,
          height: 44,
        },
        style,
      ]}>
      {/* First in the row, the X last: Persian is the exact mirror of English (Flock Issues). */}
      <Icon name="search" size={17} color={colors.textMuted} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        autoFocus={autoFocus}
        autoCapitalize="none"
        // Esc closes the panel that owns the field (react-native-web doesn't bubble this reliably).
        onKeyPress={(e: any) => {
          if (e?.nativeEvent?.key === 'Escape') onEscape?.();
        }}
        style={[
          { flex: 1, minWidth: 0, color: colors.text, fontFamily: fonts.regular, fontSize: 14, height: '100%' },
          noOutline,
          persianFont(value || placeholder, [{ fontFamily: fonts.regular }]),
        ]}
      />
      {!!value && !onClose && (
        <Pressable onPress={() => onChangeText('')} accessibilityLabel={t('Clear search')} hitSlop={8}>
          <Icon name="x" size={16} color={colors.textMuted} />
        </Pressable>
      )}
      {!value && shortcut && (
        <View style={{ backgroundColor: colors.surfaceHigh, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 }}>
          <T variant="labelSm" color={colors.textMuted}>
            {shortcut}
          </T>
        </View>
      )}
      {right}
      {onClose && (
        <Tooltip label={closeLabel ?? t('Close search')} style={{ alignSelf: 'center' }}>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={closeLabel ?? t('Close search')}
            hitSlop={8}
            style={({ hovered }: any) => ({ width: 28, height: 28, marginEnd: -6, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', backgroundColor: hovered ? colors.surfaceHigh : 'transparent' })}>
            <Icon name="x" size={16} color={colors.textMuted} />
          </Pressable>
        </Tooltip>
      )}
    </View>
  );
}

// ---------- small pieces ----------

export function Pill({
  children,
  color = colors.textMuted,
  bg = colors.surface,
  style,
}: {
  children: ReactNode;
  color?: string;
  bg?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[{ backgroundColor: bg, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, alignSelf: 'flex-start' }, style]}>
      <T variant="label" color={color}>
        {children}
      </T>
    </View>
  );
}

export function UnreadBadge({ count, style }: { count: number; style?: StyleProp<ViewStyle> }) {
  if (!count) return null;
  return (
    <View
      style={[
        {
          minWidth: 20,
          height: 20,
          paddingHorizontal: 6,
          borderRadius: radius.pill,
          backgroundColor: colors.amber,
          alignItems: 'center',
          justifyContent: 'center',
        },
        style,
      ]}>
      <T variant="label" color={colors.onAmber} style={{ fontSize: 11, fontVariant: ['tabular-nums'] }}>
        {count > 99 ? '99+' : count}
      </T>
    </View>
  );
}

/** Height of a filter chip (its pill). */
export const CHIP_HEIGHT = 32;

/**
 * The handlers that open an item's menu: a long press on touch screens, a right click with a mouse. A
 * phone's browser reports its long press as a right click as well, so that one only stops the
 * browser's own menu.
 */
export function menuPress(onMenu?: (event: unknown) => void): object {
  if (!onMenu) return {};
  return {
    onLongPress: onMenu,
    delayLongPress: 400,
    ...(Platform.OS === 'web'
      ? {
          onContextMenu: (event: any) => {
            event.preventDefault();
            const touch = event.nativeEvent?.pointerType ? event.nativeEvent.pointerType !== 'mouse' : window.matchMedia('(pointer: coarse)').matches;
            if (!touch) onMenu(event);
          },
        }
      : {}),
  };
}

export function Chip({
  label,
  active,
  onPress,
  count,
  dot,
  slid,
  onPressIn,
  onPressOut,
  onMenu,
}: {
  label: string;
  /** Opens the chip's menu: a right click, or a long press on phones. */
  onMenu?: (event: unknown) => void;
  active?: boolean;
  onPress?: () => void;
  count?: number;
  dot?: boolean;
  /** The row slides one highlight under the chosen chip (ChipRow in Liquid Glass): the chip paints none. */
  slid?: boolean;
  onPressIn?: () => void;
  onPressOut?: () => void;
}) {
  const capsule = floatsPanes();
  const onFill = active && !capsule;
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: !!active }}
      onPress={onPress}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      {...menuPress(onMenu)}
      {...({ dataSet: active && slid ? { lqChosen: 'true' } : {} } as object)}
      style={({ hovered }: any) => ({
        // What the chosen chip's colours turn to while clear glass travels over it.
        ...(slid ? ({ '--lq-rest': colors.textMuted } as object) : {}),
        height: CHIP_HEIGHT,
        paddingHorizontal: 14,
        borderRadius: radius.pill,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        backgroundColor: capsule
          ? active
            ? slid
              ? 'transparent'
              : undefined
            : hovered
              ? colors.surfaceHigh
              : 'transparent'
          : active
            ? colors.amber
            : hovered
              ? colors.surfaceHigh
              : colors.surface,
        ...(capsule && active && !slid ? chosenChip() : {}),
      })}>
      <T variant="label" color={onFill ? colors.onAmber : active ? colors.amberText : colors.textMuted}>
        {label}
      </T>
      {/* The count is a quieter number beside the label, not in brackets (user request), as on the desktop tabs. */}
      {count !== undefined && (
        <T variant="labelSm" color={onFill ? colors.onAmber : active ? colors.amberText : colors.textDim} style={{ fontVariant: ['tabular-nums'], opacity: active ? 0.75 : 1 }}>
          {num(count)}
        </T>
      )}
      {dot && <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.amber }} />}
    </Pressable>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View
      style={[
        {
          backgroundColor: colors.surface,
          borderRadius: radius.lg,
          borderWidth: 1,
          borderColor: colors.surfaceHigh,
          padding: 16,
        },
        material('card'),
        style,
      ]}>
      {children}
    </View>
  );
}

export function SectionLabel({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4 }}>
      <T variant="overline" color={colors.textMuted} style={{ textTransform: 'uppercase' }}>
        {children}
      </T>
      {right}
    </View>
  );
}

