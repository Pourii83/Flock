// The plain slider (phones, and every theme but Liquid Glass on the web) as each theme draws it.
// Liquid Glass keeps a wider, glassy thumb on a recessed well; the other themes an accent knob.
import { colors, isGlass, material } from '@/theme';

export function sliderSkin(thumb: number) {
  if (isGlass())
    return {
      thumbW: thumb + 6,
      trackH: 8,
      track: { backgroundColor: colors.well, borderWidth: 1, borderColor: colors.border, ...material('lens') },
      fill: material('tint'),
      knob: { backgroundColor: colors.panel, borderWidth: 1.5, borderColor: colors.border, ...material('lens') },
    };
  return {
    thumbW: thumb,
    trackH: 6,
    track: { backgroundColor: colors.surfaceHighest },
    fill: null,
    knob: { backgroundColor: colors.amber, borderWidth: 3, borderColor: colors.canvas, ...material('gem') },
  };
}
