import { LinearGradient } from 'expo-linear-gradient';

import { getThemeMode } from '@/theme';

/** How dark it is at the edge, by day and by night. */
const DEPTH = { dark: 0.55, light: 0.16 };
/** An eased fall-off: a straight one ends in a visible line. */
const STEPS = [1, 0.92, 0.72, 0.45, 0.2, 0.06, 0];

/**
 * Telegram: the messages passing behind the floating header and composer sink into a soft shade, so
 * the bars stand out from them (Flock Issues).
 */
export function EdgeShade({ edge, height }: { edge: 'top' | 'bottom'; height: number }) {
  if (height <= 0) return null;
  const depth = DEPTH[getThemeMode()];
  const colors = STEPS.map((k) => `rgba(0, 0, 0, ${(depth * k).toFixed(3)})`) as [string, string, ...string[]];
  return (
    <LinearGradient
      pointerEvents="none"
      colors={colors}
      start={{ x: 0, y: edge === 'top' ? 0 : 1 }}
      end={{ x: 0, y: edge === 'top' ? 1 : 0 }}
      style={{ position: 'absolute', start: 0, end: 0, [edge]: 0, height, zIndex: 3 }}
    />
  );
}
