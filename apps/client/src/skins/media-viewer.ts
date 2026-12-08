// The media viewer's pills (file name, "2 / 5") as each theme draws them over a dark photo backdrop.
import { colors, isGlass } from '@/theme';

/** Liquid Glass: clear white glass with white text and no rim; other themes: their raised surface. */
export function viewerPill() {
  return isGlass()
    ? { backgroundColor: 'rgba(255,255,255,0.12)', borderColor: 'rgba(255,255,255,0.18)', borderWidth: 0, textColor: '#fff' }
    : { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, textColor: colors.text };
}
