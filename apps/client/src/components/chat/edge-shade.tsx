import { LinearGradient } from 'expo-linear-gradient';
import { Platform, View } from 'react-native';

import { clear, colors, getThemeMode } from '@/theme';

/** An eased fall-off: a straight one ends in a visible line. */
const STEPS = [1, 0.97, 0.9, 0.78, 0.63, 0.46, 0.3, 0.17, 0.07, 0.02, 0];

/** On the web the messages also blur, more toward the edge: [blur px, full until, gone at] as shares of the reach. */
const BLURS = [
  [1, 0.45, 1],
  [3, 0.25, 0.75],
  [6, 0.05, 0.5],
] as const;
/** On computers it goes on under the panes beside the chat, and fades out there, so no corner cuts it off. */
const SIDE = 96;

/**
 * Telegram: what passes behind a floating bar (the chat's header and composer, the folders' row, the
 * phone's tab bar) sinks into a soft shade, so the bar stands out from it (Flock Issues). `reach` is how
 * far that goes from the edge: to the middle of the bar at its usual height, so nothing shows past it
 * and a reply or several lines don't stretch it. By night it is the page's own colour, not black: black
 * over a page that is nearly black has only a handful of tones, and showed as steps. Kept light: what
 * passes behind stays recognisable (Flock Issues).
 */
export function EdgeShade({ edge, reach: height, sides = false }: { edge: 'top' | 'bottom'; reach: number; sides?: boolean }) {
  const [tone, depth] = getThemeMode() === 'dark' ? [clear(colors.base), Platform.OS === 'web' ? 0.42 : 0.55] : ['rgba(0, 0, 0, 0)', 0.09];
  const stops = STEPS.map((k) => tone.replace(/[^,]+\)$/, ` ${(depth * k).toFixed(3)})`)) as [string, string, ...string[]];
  if (Platform.OS === 'web') {
    const away = edge === 'top' ? 'to bottom' : 'to top';
    const across = `linear-gradient(to right, transparent, #000 ${SIDE * 0.6}px, #000 calc(100% - ${SIDE * 0.6}px), transparent)`;
    const mask = (down: string) =>
      sides
        ? { maskImage: `${down}, ${across}`, maskComposite: 'intersect', WebkitMaskImage: `${down}, ${across}`, WebkitMaskComposite: 'source-in' }
        : { maskImage: down, WebkitMaskImage: down };
    const layer = { position: 'absolute', top: 0, bottom: 0, start: 0, end: 0 } as const;
    return (
      <View
        pointerEvents="none"
        {...({ dataSet: { edgeShade: edge } } as object)}
        style={{ position: 'absolute', start: sides ? -SIDE : 0, end: sides ? -SIDE : 0, [edge]: 0, height, zIndex: 3 }}>
        {BLURS.map(([px, full, gone]) => (
          <View
            key={px}
            style={[
              layer,
              { backdropFilter: `blur(${px}px)`, WebkitBackdropFilter: `blur(${px}px)`, ...mask(`linear-gradient(${away}, #000 ${full * 100}%, transparent ${gone * 100}%)`) } as object,
            ]}
          />
        ))}
        <View style={[layer, { backgroundImage: `linear-gradient(${away}, ${stops.join(', ')})`, ...(sides ? { maskImage: across, WebkitMaskImage: across } : {}) } as object]} />
      </View>
    );
  }
  return (
    <LinearGradient
      pointerEvents="none"
      colors={stops}
      start={{ x: 0, y: edge === 'top' ? 0 : 1 }}
      end={{ x: 0, y: edge === 'top' ? 1 : 0 }}
      style={{ position: 'absolute', start: 0, end: 0, [edge]: 0, height, zIndex: 3 }}
    />
  );
}
