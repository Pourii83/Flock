import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { clear, colors, getThemeMode } from '@/theme';

/** How far it reaches from the edge of the page, whatever the bars there hold (a reply, several lines). */
const REACH = 96;
/** An eased fall-off: a straight one ends in a visible line. */
const STEPS = [1, 0.97, 0.9, 0.78, 0.63, 0.46, 0.3, 0.17, 0.07, 0.02, 0];

/**
 * Telegram: the messages passing behind the floating header and composer sink into a soft shade, so
 * the bars stand out from them (Flock Issues). By night it is the page's own colour, not black: black
 * over a page that is nearly black has only a handful of tones, and showed as steps.
 */
export function EdgeShade({ edge }: { edge: 'top' | 'bottom' }) {
  const insets = useSafeAreaInsets();
  const [tone, depth] = getThemeMode() === 'dark' ? [clear(colors.base), 0.85] : ['rgba(0, 0, 0, 0)', 0.16];
  const stops = STEPS.map((k) => tone.replace(/[^,]+\)$/, ` ${(depth * k).toFixed(3)})`)) as [string, string, ...string[]];
  return (
    <LinearGradient
      pointerEvents="none"
      colors={stops}
      start={{ x: 0, y: edge === 'top' ? 0 : 1 }}
      end={{ x: 0, y: edge === 'top' ? 1 : 0 }}
      style={{ position: 'absolute', start: 0, end: 0, [edge]: 0, height: REACH + insets[edge], zIndex: 3 }}
    />
  );
}
