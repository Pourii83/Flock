import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, View, useWindowDimensions } from 'react-native';

import { t } from '@/lib/i18n';
import { markRemount } from '@/lib/settings-scroll';
import { colors, getAccent, getThemeMode, getThemeStyle, radius, setThemeStyle, type ThemeMode, type ThemeStyle } from '@/theme';
import { Icon, T, type IconName } from './ui';

const OPTIONS: { value: ThemeStyle; label: string; hint: string; icon: IconName }[] = [
  { value: 'flock', label: 'Flock', hint: 'The look Flock has today.', icon: 'layers' },
  { value: 'telegram', label: 'Telegram', hint: 'Telegram colors, bubble shape and doodled wallpaper.', icon: 'send' },
];

// Fixed colors: each card previews its own theme in the current light/dark mode, whatever is on now.
const SWATCH: Record<ThemeStyle, Record<ThemeMode, { bg: string; chrome: string; line: string; card: string; out: string }>> = {
  flock: {
    dark: { bg: '#0A0D14', chrome: '#0E121B', line: '#20293D', card: '#141A26', out: '#FFDCB0' },
    light: { bg: '#F8FAFC', chrome: '#FFFFFF', line: '#E2E8F0', card: '#FFFFFF', out: '#FFE3BC' },
  },
  telegram: {
    dark: { bg: '#0E1621', chrome: '#17212B', line: '#101921', card: '#182533', out: '#2B5278' },
    light: { bg: '#E6EBEE', chrome: '#FFFFFF', line: '#E4E4E5', card: '#FFFFFF', out: '#EFFDDE' },
  },
};

/** A tiny conversation drawn in one theme's colors: its chrome, its wallpaper and its two bubbles. */
function Mini({ kind, mode }: { kind: ThemeStyle; mode: ThemeMode }) {
  const s = SWATCH[kind][mode];
  const accent = kind === 'telegram' ? (mode === 'dark' ? '#5288C1' : '#3390EC') : getAccent();
  // Telegram's own bubbles are a little rounder than Flock's, and its conversation is doodled.
  const bubble = kind === 'telegram' ? 6 : 4;
  return (
    <View style={{ flex: 1, backgroundColor: s.bg }}>
      {kind === 'telegram' &&
        [
          { left: '12%', top: '34%' },
          { left: '36%', top: '20%' },
          { left: '64%', top: '38%' },
          { left: '84%', top: '18%' },
          { left: '22%', top: '58%' },
          { left: '72%', top: '56%' },
        ].map((at) => (
          <View key={at.left} style={{ position: 'absolute', left: at.left, top: at.top, width: 2, height: 2, borderRadius: 1, backgroundColor: s.line, opacity: 0.8 }} />
        ))}
      <View
        style={{
          height: 12,
          backgroundColor: s.chrome,
          borderBottomWidth: 1,
          borderBottomColor: s.line,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 3,
          paddingHorizontal: 5,
        }}>
        <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: accent }} />
        <View style={{ height: 3, width: 26, borderRadius: 2, backgroundColor: s.line }} />
      </View>
      <View style={{ flex: 1, justifyContent: 'flex-end', gap: 3, padding: 6 }}>
        <View style={{ height: 8, width: '48%', borderRadius: bubble, backgroundColor: s.card, borderWidth: kind === 'telegram' && mode === 'light' ? 1 : 0, borderColor: s.line }} />
        <View style={{ height: 8, width: '62%', borderRadius: bubble, borderBottomEndRadius: kind === 'telegram' ? 2 : bubble, backgroundColor: s.out, alignSelf: 'flex-end' }} />
        <View style={{ height: 8, width: '36%', borderRadius: bubble, borderBottomStartRadius: kind === 'telegram' ? 2 : bubble, backgroundColor: s.card, borderWidth: kind === 'telegram' && mode === 'light' ? 1 : 0, borderColor: s.line }} />
      </View>
    </View>
  );
}

/** Flock or Telegram as preview cards. The app repaints right away, like the light/dark picker. */
export function StylePicker() {
  const [value, setValue] = useState(getThemeStyle());
  const mode = getThemeMode();
  const compact = useWindowDimensions().width < 520;
  return (
    <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: 10 }}>
      {OPTIONS.map((o) => {
        const active = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityLabel={t(o.label)}
            accessibilityHint={t(o.hint)}
            accessibilityState={{ selected: active }}
            onPress={() => {
              if (active) return;
              setValue(o.value);
              markRemount();
              void setThemeStyle(o.value);
              // The app root remounts to repaint; come back to Settings afterwards.
              setTimeout(() => router.navigate('/settings'), 0);
            }}
            style={({ hovered }: any) => ({
              flex: 1,
              flexBasis: 0,
              minWidth: 0,
              padding: 8,
              gap: 8,
              borderRadius: radius.lg,
              borderWidth: 1.5,
              borderColor: active ? colors.amber : hovered ? colors.surfaceHighest : colors.border,
              backgroundColor: active ? colors.amberTint : colors.canvas,
            })}>
            <View style={{ height: compact ? 64 : 84, borderRadius: radius.md, overflow: 'hidden', borderWidth: 1, borderColor: colors.border }}>
              <Mini kind={o.value} mode={mode} />
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 2 }}>
              {!compact && <Icon name={o.icon} size={14} color={active ? colors.amberText : colors.textMuted} />}
              <T variant="labelLg" color={active ? colors.amberText : colors.text} numberOfLines={1} style={{ flex: 1 }}>
                {t(o.label)}
              </T>
              {active && !compact && <Icon name="check-circle" size={15} color={colors.amberText} />}
            </View>
            {!compact && (
              <T variant="bodySm" color={colors.textMuted} numberOfLines={2} style={{ paddingHorizontal: 2, marginTop: -4 }}>
                {t(o.hint)}
              </T>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}
