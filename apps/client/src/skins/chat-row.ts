// A chat row in the list, as each theme draws it. Classic keeps the row's own style (an amber line at
// its leading edge for the open chat); Telegram and Liquid Glass lay theirs over it from here, so the
// list itself never asks which theme is on (ADR-0008).
import { colors, isGlass, isTelegram, material, radius } from '@/theme';

type RowState = { selected: boolean; pressed: boolean; hovered: boolean };

/** Telegram Web's chat row: a rounded row inset in the list, the open chat filled with the accent. */
function telegram({ selected, pressed, hovered }: RowState): object {
  return {
    paddingStart: 10,
    paddingEnd: 12,
    paddingVertical: 9,
    minHeight: 72,
    borderRadius: radius.lg,
    borderWidth: 0,
    borderStartWidth: 0,
    marginHorizontal: -8,
    backgroundColor: selected ? colors.amber : pressed ? colors.surfaceHigh : hovered ? colors.hover : 'transparent',
  };
}

/**
 * Liquid Glass: a row is glass too. The open chat is a lens tinted with the accent (no thick accent
 * edge, which read as the classic theme), a hovered or pressed one a clear lens; the rest lie flat on
 * the pane, on phones as on the desktop (Flock Issues).
 */
function glass({ selected, pressed, hovered }: RowState): object {
  const edge = { borderWidth: 1, borderStartWidth: 1, paddingStart: 14, borderColor: colors.border, borderStartColor: colors.border };
  if (selected) return { ...edge, backgroundColor: colors.amberTint, borderColor: colors.amberLine, borderStartColor: colors.amberLine, ...material('inset') };
  if (pressed || hovered) return { ...edge, backgroundColor: colors.surfaceHigh, ...material('lens') };
  return { borderStartWidth: 1, paddingStart: 14, borderColor: 'transparent', borderStartColor: 'transparent' };
}

/** What the theme lays over a chat row's own style (nothing in Classic). */
export function chatRowSkin(state: RowState): object | null {
  if (isTelegram()) return telegram(state);
  if (isGlass()) return glass(state);
  return null;
}

/** The text colour on a row whose fill is the accent (Telegram's open chat); undefined keeps the row's own. */
export function chatRowInk(selected: boolean): string | undefined {
  return isTelegram() && selected ? '#FFFFFF' : undefined;
}
