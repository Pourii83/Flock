import { router } from 'expo-router';
import { useState } from 'react';
import { Platform, View, useWindowDimensions } from 'react-native';

import { confirm } from '@/lib/confirm';
import { num, t } from '@/lib/i18n';
import { markRemount } from '@/lib/settings-scroll';
import { colors, getAccent, getGlassOpacity, getGlassQuality, getReduceTransparency, overridesSystemTransparency, overrideSystemTransparency, setGlassQuality, type GlassQuality, getThemeMode, getThemeStyle, radius, setGlassOpacity, setReduceTransparency, setThemeStyle, systemReducesTransparency, type ThemeStyle, wallpaper, wallpaperImage } from '@/theme';
import { ChoiceCard, RadioList, Slider, SwitchRow } from './controls';
import { Icon, T, type IconName } from './ui';

const OPTIONS: { value: ThemeStyle; label: string; hint: string; icon: IconName; tag: string }[] = [
  { value: 'classic', label: 'Flock', hint: 'Solid slate surfaces, calm and sharp', icon: 'square', tag: 'Solid' },
  { value: 'telegram', label: 'Telegram', hint: 'Telegram colors, bubble shape and doodled wallpaper.', icon: 'send', tag: 'Flat' },
  { value: 'glass', label: 'Liquid Glass', hint: 'Frosted glass over a soft wallpaper from your accent', icon: 'layers', tag: 'Glass' },
];

// Telegram's preview (Alireza Noorizadeh, PR #5): its chrome, doodled conversation and two bubbles.
const TELEGRAM_SWATCH = {
  dark: { bg: '#0F0F0F', chrome: '#212121', line: '#2B2B2B', card: '#212121', out: '#2F6EA5', accent: '#3390EC' },
  light: { bg: '#B9CDA5', chrome: '#FFFFFF', line: '#DADCE0', card: '#FFFFFF', out: '#EEFFDE', accent: '#3390EC' },
};

function TelegramMini() {
  const mode = getThemeMode();
  const s = TELEGRAM_SWATCH[mode];
  return (
    <View style={{ flex: 1, flexDirection: 'row', backgroundColor: s.bg }}>
      <View style={{ width: '30%', backgroundColor: s.chrome, borderEndWidth: 1, borderEndColor: s.line, padding: 5, gap: 4 }}>
        <View style={{ height: 6, borderRadius: 3, backgroundColor: s.accent, opacity: 0.9 }} />
        <View style={{ height: 6, width: '70%', borderRadius: 3, backgroundColor: s.line }} />
        <View style={{ height: 6, width: '80%', borderRadius: 3, backgroundColor: s.line }} />
      </View>
      <View style={{ flex: 1 }}>
        {[
          { left: '12%', top: '30%' },
          { left: '40%', top: '18%' },
          { left: '70%', top: '36%' },
          { left: '24%', top: '56%' },
          { left: '78%', top: '60%' },
        ].map((at) => (
          <View key={at.left} style={{ position: 'absolute', left: at.left as `${number}%`, top: at.top as `${number}%`, width: 3, height: 3, borderRadius: 2, borderWidth: 0.6, borderColor: mode === 'dark' ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.18)' }} />
        ))}
        <View style={{ height: 12, backgroundColor: s.chrome, borderBottomWidth: 1, borderBottomColor: s.line }} />
        <View style={{ flex: 1, justifyContent: 'flex-end', gap: 3, padding: 6 }}>
          <View style={{ height: 8, width: '55%', borderRadius: 4, borderBottomStartRadius: 0, backgroundColor: s.card }} />
          <View style={{ height: 8, width: '62%', borderRadius: 4, borderBottomEndRadius: 0, backgroundColor: s.out, alignSelf: 'flex-end' }} />
          <View style={{ height: 10, borderRadius: 5, backgroundColor: s.chrome, marginTop: 2 }} />
        </View>
      </View>
    </View>
  );
}

// Fixed colors: each card previews its own style in the current light/dark mode, whatever style is showing now.
const CLASSIC = {
  dark: { canvas: '#0A0D14', rail: '#0E121B', card: '#141A26', line: '#20293D' },
  light: { canvas: '#F8FAFC', rail: '#FFFFFF', card: '#FFFFFF', line: '#E2E8F0' },
};

/** A tiny desktop window (rail, list, thread) drawn in one style. */
function Mini({ style }: { style: ThemeStyle }) {
  if (style === 'telegram') return <TelegramMini />;
  const mode = getThemeMode();
  const accent = getAccent();
  const glass = style === 'glass';
  const isDark = mode === 'dark';
  const c = CLASSIC[mode];
  const pane = glass ? (isDark ? 'rgba(22, 27, 42, 0.5)' : 'rgba(255, 255, 255, 0.55)') : c.rail;
  const card = glass ? (isDark ? 'rgba(22, 27, 42, 0.62)' : 'rgba(255, 255, 255, 0.78)') : c.card;
  const line = glass ? (isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.9)') : c.line;
  const rim = glass && Platform.OS === 'web' ? ({ boxShadow: `inset 0 1px 0 ${isDark ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,1)'}` } as object) : {};
  const bar = (width: `${number}%`, color: string, end = false) => (
    <View style={{ height: 6, width, borderRadius: 3, backgroundColor: color, alignSelf: end ? 'flex-end' : 'flex-start' }} />
  );
  return (
    <View
      style={[
        { flex: 1, flexDirection: 'row', padding: 6, gap: 5 },
        glass ? ({ backgroundColor: wallpaper(mode, accent).base, backgroundImage: wallpaperImage(mode, accent) } as object) : { backgroundColor: c.canvas },
      ]}>
      <View style={[{ width: 14, borderRadius: 5, backgroundColor: pane, borderWidth: 1, borderColor: line, alignItems: 'center', paddingTop: 5, gap: 4 }, rim]}>
        <View style={{ width: 6, height: 6, borderRadius: 2, backgroundColor: accent }} />
        <View style={{ width: 6, height: 6, borderRadius: 2, backgroundColor: line }} />
      </View>
      <View style={[{ width: '30%', borderRadius: 5, backgroundColor: pane, borderWidth: 1, borderColor: line, padding: 5, gap: 4 }, rim]}>
        {bar('80%', line)}
        {bar('60%', line)}
        {bar('70%', line)}
      </View>
      <View style={{ flex: 1, justifyContent: 'flex-end', gap: 4, paddingBottom: 2 }}>
        <View style={[{ padding: 4, borderRadius: 5, backgroundColor: card, borderWidth: 1, borderColor: line, width: '70%' }, rim]}>{bar('90%', line)}</View>
        <View style={{ padding: 4, borderRadius: 5, backgroundColor: accent, width: '55%', alignSelf: 'flex-end' }}>{bar('80%', 'rgba(0,0,0,0.18)', true)}</View>
        <View style={[{ height: 10, borderRadius: 5, backgroundColor: pane, borderWidth: 1, borderColor: line }, rim]} />
      </View>
    </View>
  );
}

/** A switch row like the notification settings. */
const QUALITIES: { value: GlassQuality; label: string; description: string }[] = [
  {
    value: 'lite',
    label: 'Lite',
    description: 'Frosted glass with a shiny rim, without heavy effects or animations. Smooth on phones and older computers.',
  },
  {
    value: 'full',
    label: 'Full',
    description:
      'The edges of the glass bend what is behind them like real glass, a light follows your mouse, and buttons squish and bounce when pressed. Needs a stronger graphics card; the bending shows in Chrome, Edge and the desktop app.',
  },
];

/** On phones the two qualities differ only in how see-through the floating tab bar is (no blur there). */
const PHONE_QUALITIES: { value: GlassQuality; label: string; description: string }[] = [
  { value: 'lite', label: 'Lite', description: 'The tab bar stays nearly solid, so the page under it never shows through its labels.' },
  { value: 'full', label: 'Full', description: 'The tab bar is see-through like the rest of the glass; Glass opacity sets how much.' },
];

/** Liquid Glass's two qualities as radio rows. */
function QualityPicker() {
  const [value, setValue] = useState(getGlassQuality());
  return (
    <View style={{ gap: 2, padding: 12, paddingBottom: 6, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.well }}>
      <T variant="labelLg">{t('Liquid effect')}</T>
      <View style={{ marginTop: 4 }}>
        <RadioList
          label={t('Liquid effect')}
          options={(Platform.OS === 'web' ? QUALITIES : PHONE_QUALITIES).map((o) => ({ value: o.value, label: t(o.label), description: t(o.description) }))}
          value={value}
          onChange={(next) => {
            setValue(next);
            // The mark springs in first; then the app repaints with the new glass.
            setTimeout(() => repaint(() => setGlassQuality(next)), 200);
          }}
        />
      </View>
    </View>
  );
}

/** Repaint the app and come back to Settings at the same spot (like the light/dark picker). */
function repaint(change: () => Promise<void>) {
  void markRemount().then(() => {
    void change();
    setTimeout(() => router.navigate('/settings'), 0);
  });
}

/** Flock / Liquid Glass as preview cards, and Liquid Glass's transparency switch. */
export function StylePicker() {
  const [value, setValue] = useState(getThemeStyle());
  const [solid, setSolid] = useState(getReduceTransparency());
  const [opacity, setOpacity] = useState(getGlassOpacity());
  const compact = useWindowDimensions().width < 520;
  // The system asks for less transparency and the user hasn't chosen glass anyway.
  const [overridden, setOverridden] = useState(overridesSystemTransparency());
  const forced = systemReducesTransparency() && !overridden;
  const MIN_OPACITY = 0.25;
  const MAX_OPACITY = 0.9;
  const sliderVal = Math.max(0, Math.min(1, (opacity - MIN_OPACITY) / (MAX_OPACITY - MIN_OPACITY)));
  return (
    <View style={{ gap: 12 }}>
      {/* Phones: the cards stack, each a full-width row with its preview beside the name and the
          hint, so nothing is cut off (user request). Wider screens keep them side by side. */}
      <View accessibilityRole="radiogroup" style={{ flexDirection: compact ? 'column' : 'row', gap: 10 }}>
        {OPTIONS.map((o) => {
          const active = o.value === value;
          const label = (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 2 }}>
              {!compact && <Icon name={o.icon} size={14} color={active ? colors.amberText : colors.textMuted} />}
              <T variant="labelLg" color={active ? colors.amberText : colors.text} numberOfLines={1} style={{ flexShrink: 1 }}>
                {t(o.label)}
              </T>
              <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: radius.sm, backgroundColor: colors.surfaceHigh }}>
                <T variant="labelSm" color={colors.textMuted}>
                  {t(o.tag)}
                </T>
              </View>
              <View style={{ flex: 1 }} />
              {active && <Icon name="check-circle" size={15} color={colors.amberText} />}
            </View>
          );
          const hint = (
            <T variant="bodySm" color={colors.textMuted} numberOfLines={compact ? 3 : 2} style={{ paddingHorizontal: 2 }}>
              {t(o.hint)}
            </T>
          );
          return (
            <ChoiceCard
              key={o.value}
              label={t(o.label)}
              hint={t(o.hint)}
              selected={active}
              onPress={() => {
                if (active) return;
                setValue(o.value);
                repaint(() => setThemeStyle(o.value));
              }}
              style={compact ? { flexDirection: 'row', alignItems: 'center', gap: 12 } : { flex: 1, flexBasis: 0, minWidth: 0 }}>
              <View
                style={{
                  ...(compact ? { width: 96, height: 72 } : { height: 96 }),
                  borderRadius: radius.md,
                  overflow: 'hidden',
                  borderWidth: 1,
                  borderColor: colors.border,
                }}>
                <Mini style={o.value} />
              </View>
              {compact ? (
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                  {label}
                  {hint}
                </View>
              ) : (
                <>
                  {label}
                  <View style={{ marginTop: -4 }}>{hint}</View>
                </>
              )}
            </ChoiceCard>
          );
        })}
      </View>
      {value === 'glass' && (
        <>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start', paddingHorizontal: 4 }}>
            <View style={{ marginTop: 2 }}>
              <Icon name="info" size={14} color={colors.textMuted} />
            </View>
            <T variant="bodySm" color={colors.textMuted} style={{ flex: 1 }}>
              {t('Liquid Glass draws a lot on the graphics chip: on devices with a weak GPU it can feel slow. Lite glass or another theme is lighter.')}
            </T>
          </View>
          <SwitchRow
            framed
            label={t('Reduce transparency')}
            description={
              forced
                ? t('Your device asks for less transparency, so glass is solid.')
                : overridden && !solid
                  ? t('Your device asks for less transparency; Flock shows see-through glass anyway.')
                  : t('Solid glass instead of see-through, for easier reading.')
            }
            value={solid || forced}
            onChange={async (next) => {
              if (forced && !next) {
                // The system's setting wins unless the user says otherwise (Flock Issues): ask, instead
                // of a red notice that only pointed at the OS settings.
                const ok = await confirm(
                  t('Transparency is off in your system'),
                  t('Your system has transparency effects turned off (Windows: Transparency effects; macOS and iOS: Reduce transparency), so Flock shows solid glass. You can turn see-through glass on for Flock only; your system setting stays as it is.'),
                  t('Use transparency in Flock'),
                  t('Cancel'),
                  'primary',
                );
                if (!ok) return;
                setOverridden(true);
                setSolid(false);
                setTimeout(() => repaint(() => overrideSystemTransparency()), 230);
                return;
              }
              if (next) setOverridden(false);
              // The knob slides first; then the app repaints and cross-fades into the new glass.
              setSolid(next);
              setTimeout(() => repaint(() => setReduceTransparency(next)), 230);
            }}
          />
          {!solid && !forced && (
            <View style={{ gap: 6, padding: 12, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.well }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <T variant="labelLg">{t('Glass opacity')}</T>
                <T variant="label" color={colors.amberText} style={{ fontVariant: ['tabular-nums'] }}>
                  {num(Math.round(opacity * 100))}%
                </T>
              </View>
              <Slider
                label={t('Glass opacity')}
                value={sliderVal}
                step={0.01}
                onChange={(f) => setOpacity(Math.round((MIN_OPACITY + f * (MAX_OPACITY - MIN_OPACITY)) * 100) / 100)}
                onCommit={(f) => {
                  const next = Math.round((MIN_OPACITY + f * (MAX_OPACITY - MIN_OPACITY)) * 100) / 100;
                  setOpacity(next);
                  // The app repaints once the thumb has sprung back into its pill, not under it.
                  setTimeout(() => repaint(() => setGlassOpacity(next)), 450);
                }}
              />
              <T variant="bodySm" color={colors.textMuted}>
                {t('Adjust how frosted or see-through glass surfaces appear.')}
              </T>
            </View>
          )}
          {!solid && !forced && <QualityPicker />}
        </>
      )}
    </View>
  );
}
