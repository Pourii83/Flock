import type { ReactNode } from 'react';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { Pressable } from '@/components/pressable';

import { num } from '@/lib/i18n';
import { colors, glassControl, LIQUID_EASE, material, nestedRadius, radius } from '@/theme';
import { Icon, menuPress, T, UnreadBadge, type IconName } from '../ui';

const web = Platform.OS === 'web';
/** Colour and fill changes ease instead of snapping (web; the phone app has no CSS transitions). */
const ease = web ? ({ transition: 'background-color 160ms ease, border-color 160ms ease' } as object) : {};

// ---------- radio ----------

/** The round mark of a radio choice; its dot springs in when chosen. */
export function RadioMark({ selected }: { selected: boolean }) {
  return (
    <View
      style={{
        width: 22,
        height: 22,
        borderRadius: 11,
        borderWidth: 2,
        borderColor: selected ? colors.amber : colors.textDim,
        alignItems: 'center',
        justifyContent: 'center',
        ...ease,
      }}>
      <View
        style={[
          { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.amber, ...material('gem') },
          web
            ? ({ transform: `scale(${selected ? 1 : 0})`, transition: `transform 280ms ${selected ? LIQUID_EASE : 'ease-in'}` } as object)
            : { opacity: selected ? 1 : 0 },
        ]}
      />
    </View>
  );
}

export type RadioOption<V extends string> = {
  value: V;
  label: string;
  description?: string;
  /** A short warning under the description (e.g. "not set up on this server"). */
  note?: string;
  disabled?: boolean;
};

/** One choice out of a few, each a row with its name, what it means, and a radio mark. */
export function RadioList<V extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: RadioOption<V>[];
  value: V;
  onChange: (value: V) => void;
  label?: string;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ gap: 2 }}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityState={{ selected: active, disabled: o.disabled }}
            accessibilityLabel={o.label}
            disabled={o.disabled}
            onPress={() => {
              if (!active) onChange(o.value);
            }}
            style={({ hovered }: any) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              paddingHorizontal: 10,
              marginHorizontal: -10,
              paddingVertical: 12,
              borderRadius: radius.md,
              opacity: o.disabled ? 0.5 : 1,
              backgroundColor: hovered ? colors.surfaceHigh : 'transparent',
              ...ease,
            })}>
            <View style={{ flex: 1, gap: 2 }}>
              <T variant="labelLg">{o.label}</T>
              {!!o.description && (
                <T variant="bodySm" color={colors.textMuted}>
                  {o.description}
                </T>
              )}
              {!!o.note && (
                <T variant="bodySm" color={colors.amberText}>
                  {o.note}
                </T>
              )}
            </View>
            <RadioMark selected={active} />
          </Pressable>
        );
      })}
    </View>
  );
}

// ---------- chips ----------

/**
 * A pill you pick: one of several (`kind="radio"`, e.g. how long a link lasts) or any number of them
 * (`kind="checkbox"`, e.g. which caches to clear; a check mark shows on the chosen ones).
 */
export function ChoiceChip({
  label,
  selected,
  onPress,
  icon,
  kind = 'radio',
  style,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  icon?: IconName;
  kind?: 'radio' | 'checkbox';
  style?: StyleProp<ViewStyle>;
}) {
  const mark = kind === 'checkbox' && selected ? 'check' : icon;
  return (
    <Pressable
      accessibilityRole={kind}
      accessibilityState={kind === 'radio' ? { selected } : { checked: selected }}
      accessibilityLabel={label}
      onPress={onPress}
      style={({ hovered }: any) => [
        {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 6,
          paddingHorizontal: 12,
          paddingVertical: 7,
          borderRadius: radius.pill,
          borderWidth: 1,
          borderColor: selected ? colors.amber : colors.border,
          backgroundColor: selected ? colors.amberTint : hovered ? colors.surfaceHigh : colors.surface,
          ...glassControl(selected || hovered ? colors.surface : 'transparent'),
          ...ease,
        },
        style,
      ]}>
      {mark && <Icon name={mark} size={15} color={selected ? colors.amberText : colors.textMuted} />}
      <T variant="label" color={selected ? colors.amberText : colors.text} style={{ textAlign: 'center' }}>
        {label}
      </T>
    </Pressable>
  );
}

// ---------- option list ----------

export type ListOption<V extends string> = { value: V; label: string; icon: IconName; trailing?: ReactNode };

/** A boxed list to pick one from (a microphone, a speaker): the chosen one is tinted with a check. */
export function OptionList<V extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: ListOption<V>[];
  value: V | undefined;
  onChange: (value: V) => void;
  label?: string;
}) {
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{ padding: 4, borderRadius: radius.lg, backgroundColor: colors.well, borderWidth: 1, borderColor: colors.surfaceHigh }}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            accessibilityLabel={o.label}
            onPress={() => onChange(o.value)}
            style={({ hovered }: any) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              paddingHorizontal: 10,
              paddingVertical: 9,
              borderRadius: nestedRadius(radius.lg, 5),
              backgroundColor: on ? colors.amberTint : hovered ? colors.surfaceHigh : 'transparent',
              ...(on ? material('inset') : {}),
              ...ease,
            })}>
            <Icon name={on ? 'check' : o.icon} size={16} color={on ? colors.amberText : colors.textMuted} />
            <T variant="body" numberOfLines={1} color={on ? colors.amberText : colors.text} style={{ flex: 1, minWidth: 0 }}>
              {o.label}
            </T>
            {o.trailing}
          </Pressable>
        );
      })}
    </View>
  );
}

// ---------- check list ----------

/** The round mark of a row that can be picked along with others (people, calls, caches). */
export function CheckMark({ checked, size = 24 }: { checked: boolean; size?: number }) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        borderWidth: 2,
        borderColor: checked ? colors.amber : colors.surfaceHighest,
        backgroundColor: checked ? colors.amber : 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
        ...ease,
      }}>
      {checked && <Icon name="check" size={14} color={colors.onAmber} />}
    </View>
  );
}

export type CheckOption<V extends string> = { value: V; label: string; icon: IconName; detail?: string; checked: boolean };

/** A boxed list to pick any number from: each row with its icon, a quiet detail and a round mark. */
export function CheckList<V extends string>({ options, onToggle, label }: { options: CheckOption<V>[]; onToggle: (value: V) => void; label?: string }) {
  return (
    <View accessibilityLabel={label} style={{ borderRadius: radius.lg, overflow: 'hidden', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.surfaceHigh }}>
      {options.map((o, i) => (
        <Pressable
          key={o.value}
          accessibilityRole="checkbox"
          aria-checked={o.checked}
          accessibilityLabel={o.detail ? `${o.label}, ${o.detail}` : o.label}
          onPress={() => onToggle(o.value)}
          style={({ hovered }: any) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            paddingHorizontal: 14,
            paddingVertical: 12,
            borderTopWidth: i ? 1 : 0,
            borderTopColor: colors.surfaceHigh,
            backgroundColor: hovered ? colors.surfaceHigh : 'transparent',
            ...ease,
          })}>
          <Icon name={o.icon} size={18} color={colors.textMuted} />
          <T variant="labelLg" numberOfLines={1} style={{ flex: 1, minWidth: 0 }}>
            {o.label}
          </T>
          {!!o.detail && (
            <T variant="bodySm" color={colors.textMuted} style={{ fontVariant: ['tabular-nums'] }}>
              {o.detail}
            </T>
          )}
          <CheckMark checked={o.checked} />
        </Pressable>
      ))}
    </View>
  );
}

// ---------- cards ----------

/**
 * A card you pick (a theme, the kind of chat to start): what it holds is up to the caller; the
 * card gives it the chosen ring and tint, the hover and the glass.
 */
export function ChoiceCard({
  selected,
  onPress,
  label,
  hint,
  children,
  style,
}: {
  selected: boolean;
  onPress: () => void;
  label: string;
  hint?: string;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ hovered }: any) => [
        {
          padding: 8,
          gap: 8,
          borderRadius: radius.lg,
          borderWidth: 1.5,
          borderColor: selected ? colors.amber : hovered ? colors.surfaceHighest : colors.border,
          backgroundColor: selected ? colors.amberTint : hovered ? colors.surfaceHigh : colors.well,
          // Liquid Glass: each card is a pane of clear glass; the chosen one keeps its accent ring.
          ...glassControl(selected || hovered ? colors.surface : 'transparent'),
          ...ease,
        },
        style,
      ]}>
      {children}
    </Pressable>
  );
}

// ---------- tabs ----------

/**
 * A text tab with its accent underline (the desktop chat filters, the shared media kinds), with an
 * optional quiet count or an unread badge beside the label.
 */
export function TabItem({
  label,
  selected,
  onPress,
  count,
  badge,
  grow,
  onMenu,
}: {
  label: string;
  /** Opens the tab's menu: a right click, or a long press on touch screens. */
  onMenu?: (event: unknown) => void;
  selected: boolean;
  onPress: () => void;
  count?: number;
  badge?: number;
  grow?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      accessibilityLabel={label}
      onPress={onPress}
      {...menuPress(onMenu)}
      style={({ hovered }: any) => ({
        ...(grow ? { flexGrow: 1 } : {}),
        height: 38,
        paddingHorizontal: 10,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        borderTopLeftRadius: radius.md,
        borderTopRightRadius: radius.md,
        backgroundColor: hovered && !selected ? colors.surface : 'transparent',
        ...ease,
      })}>
      <T variant="label" color={selected ? colors.amberText : colors.textMuted} numberOfLines={1}>
        {label}
      </T>
      {!!badge && <UnreadBadge count={badge} style={{ minWidth: 18, height: 18, paddingHorizontal: 5 }} />}
      {!badge && !!count && (
        <T variant="labelSm" color={selected ? colors.amberText : colors.textDim} style={{ fontVariant: ['tabular-nums'] }}>
          {num(count)}
        </T>
      )}
      {/* The underline sits on the row's hairline, so the chosen tab reads as part of it. */}
      <View
        style={[
          { position: 'absolute', start: 8, end: 8, bottom: 0, height: 2, borderRadius: 1, backgroundColor: colors.amber },
          web ? ({ transform: `scaleX(${selected ? 1 : 0})`, transition: `transform 260ms ${LIQUID_EASE}` } as object) : { opacity: selected ? 1 : 0 },
        ]}
      />
    </Pressable>
  );
}
