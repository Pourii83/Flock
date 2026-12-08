// A button's colours per variant, as each theme paints them.
import { colors, isGlass } from '@/theme';

export type ButtonVariant = 'primary' | 'ghost' | 'danger' | 'subtle';

export function buttonPalette(variant: ButtonVariant, disabled: boolean) {
  // Liquid Glass: an unavailable accent button is plain clear glass with quiet text, not a faded,
  // glowing accent (it read as a muddy brown on the wallpaper).
  const glassOff = isGlass() && disabled && variant === 'primary';
  const palette = {
    primary: glassOff ? { bg: colors.surface, fg: colors.textMuted, border: colors.border } : { bg: colors.amber, fg: colors.onAmber, border: colors.amber },
    ghost: { bg: colors.surface, fg: colors.text, border: colors.surfaceHigh },
    // Destructive actions read as a warning, not an alarm: tinted surface, red text and icon.
    danger: { bg: colors.dangerTint, fg: colors.danger, border: colors.dangerTint },
    subtle: { bg: 'transparent', fg: colors.amber, border: 'transparent' },
  }[variant];
  /** `off`: the Liquid Glass unavailable look, which replaces the usual fade. */
  return { ...palette, off: glassOff };
}
