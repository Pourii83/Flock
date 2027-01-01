import { useSyncExternalStore } from 'react';
import { Appearance, Dimensions, Platform } from 'react-native';

import { startLiquid, stopLiquid } from './lib/liquid-glass';
import { getItem, setItem } from './lib/storage';

// Design tokens from the Stitch "Synchronous Flight" design system: the original dark palette and
// a light counterpart with the same roles. `colors` is swapped in place when the theme changes and
// the app root remounts (see ThemedApp in app/_layout.tsx), so components just read `colors.x`.
// 2026-11-19: tones refreshed from Stitch's "Obsidian Kinetic" pass (same roles, deeper indigo slates).
const dark = {
  canvas: '#0A0D14', // L0 canvas
  /** Always opaque: what the page itself is painted with (the canvas is see-through in Liquid Glass). */
  base: '#0A0D14',
  /** Inset wells inside a card: text fields, pickers, list boxes. */
  well: '#0A0D14',
  /** The conversation area behind the messages (a theme may paint it its own wallpaper). */
  chat: '#0A0D14',
  /** The doodles on the conversation wallpaper; only a theme with a wallpaper draws them. */
  chatInk: 'transparent',
  rail: '#0E121B', // L1 recessed: rail, sidebars
  surface: '#141A26', // L2 cards, panels, threads
  surfaceHigh: '#1A2232', // hover / inset fields
  surfaceHighest: '#20293D', // L3 popovers, pressed
  border: '#1E2638', // hairline between panes and around cards
  hairline: 'rgba(255, 255, 255, 0.06)',
  hover: 'rgba(32, 41, 61, 0.6)',
  /** Translucent bars over content: mobile headers, composer, tab bar. */
  bar: 'rgba(14, 18, 27, 0.92)',
  barDeep: 'rgba(10, 13, 20, 0.96)',
  /** Floating glass chips and panels (call screen). */
  glass: 'rgba(20, 26, 38, 0.72)',
  panel: 'rgba(20, 26, 38, 0.97)',
  scrim: 'rgba(0, 0, 0, 0.55)',
  /** Their messages: a card with a hairline border. */
  bubble: '#141A26',

  text: '#F8FAFC',
  textMuted: '#94A3B8',
  textDim: '#64748B',

  amber: '#FFB84D',
  amberSoft: '#FFDCB0',
  amberGlow: 'rgba(255, 184, 77, 0.25)',
  /** The accent, fully transparent: the far end of an accent fade (scroll edges). */
  amberClear: 'rgba(255, 184, 77, 0)',
  /** A soft accent line (the edge of a row that scrolls on). */
  amberLine: 'rgba(255, 184, 77, 0.45)',
  amberTint: 'rgba(255, 184, 77, 0.12)',
  /** Accent used as text or icon color on a plain surface. */
  amberText: '#FFB84D',
  /** Soft accent used for secondary text. */
  amberSoftText: '#FFDCB0',
  onAmber: '#3D2600',
  onAmberMuted: '#72521B',
  /** Your own message bubbles sit on amberSoft, which is always light: these stay dark whatever the accent. */
  onAmberSoft: '#3D2600',
  /** Names, reply quotes and icons on your own bubbles. */
  amberSoftInk: '#8A5A00',
  /** Times and secondary lines on your own bubbles. */
  amberSoftMuted: '#72521B',
  amberSoftLink: '#0847B0',
  /** Fills and tracks drawn on your own bubbles (quote box, play button, waveform rest). */
  amberSoftFill: 'rgba(61, 38, 0, 0.10)',
  amberSoftFillStrong: 'rgba(61, 38, 0, 0.14)',
  amberSoftTrack: 'rgba(61, 38, 0, 0.32)',

  online: '#10B981',
  /** Waiting states (connecting): an orange that is not the accent. */
  warning: '#F59E0B',
  accept: '#22C55E',
  teal: '#4EDEA3',
  tealTint: 'rgba(78, 222, 163, 0.12)',
  danger: '#EF4444',
  dangerDeep: '#93000A',
  dangerTint: 'rgba(239, 68, 68, 0.14)',
  /** Hover/pressed of a dangerTint control (Hang up, Leave). */
  dangerTintStrong: 'rgba(239, 68, 68, 0.24)',
  dangerText: '#FF8A80',
};

export type Palette = typeof dark;
export type ThemeMode = 'dark' | 'light';

const light: Palette = {
  canvas: '#F8FAFC',
  base: '#F8FAFC',
  well: '#F8FAFC',
  chat: '#F8FAFC',
  chatInk: 'transparent',
  rail: '#FFFFFF',
  surface: '#FFFFFF',
  surfaceHigh: '#EDF0F5',
  surfaceHighest: '#E1E6EE',
  border: '#E2E8F0',
  hairline: 'rgba(15, 23, 42, 0.10)',
  hover: 'rgba(15, 23, 42, 0.04)',
  bar: 'rgba(255, 255, 255, 0.94)',
  barDeep: 'rgba(245, 246, 250, 0.96)',
  glass: 'rgba(255, 255, 255, 0.82)',
  panel: 'rgba(255, 255, 255, 0.98)',
  scrim: 'rgba(15, 23, 42, 0.35)',
  bubble: '#FFFFFF',

  text: '#0F172A',
  textMuted: '#556173',
  textDim: '#6C798C',

  amber: '#FFB84D',
  amberSoft: '#FFE3BC',
  amberGlow: 'rgba(245, 158, 11, 0.22)',
  amberClear: 'rgba(245, 158, 11, 0)',
  amberLine: 'rgba(245, 158, 11, 0.45)',
  amberTint: 'rgba(245, 158, 11, 0.14)',
  amberText: '#B26A00',
  amberSoftText: '#7A5418',
  onAmber: '#3D2600',
  onAmberMuted: '#7A5418',
  onAmberSoft: '#3D2600',
  amberSoftInk: '#8A5A00',
  amberSoftMuted: '#72521B',
  amberSoftLink: '#0847B0',
  amberSoftFill: 'rgba(61, 38, 0, 0.10)',
  amberSoftFillStrong: 'rgba(61, 38, 0, 0.14)',
  amberSoftTrack: 'rgba(61, 38, 0, 0.32)',

  online: '#059669',
  warning: '#D97706',
  accept: '#16A34A',
  teal: '#0F9F76',
  tealTint: 'rgba(15, 159, 118, 0.12)',
  danger: '#DC2626',
  dangerDeep: '#B91C1C',
  dangerTint: 'rgba(220, 38, 38, 0.10)',
  dangerTintStrong: 'rgba(220, 38, 38, 0.18)',
  dangerText: '#FFFFFF',
};

const PALETTES: Record<ThemeMode, Palette> = { dark, light };
export const colors: Palette = { ...dark };

// ---------- theme style: Flock (classic) or Liquid Glass ----------
// Separate from light/dark: the style decides what the surfaces are made of. Liquid Glass puts the
// whole app on a soft wallpaper drawn from the accent; the navigation layer (rail, bars, composer)
// and everything that floats (menus, dialogs, tooltips) is frosted glass, and content sits on
// lighter, see-through cards. Blur exists only on the web build (Chromium/Electron/Safari/Firefox):
// native Android gets the same colors with more opaque chrome instead, so text never sits on an
// unblurred busy background. "Reduce transparency" (the user's switch, or the system's
// prefers-reduced-transparency) makes every surface solid again.

export type ThemeStyle = 'classic' | 'glass' | 'telegram';
const STYLE_KEY = 'flock.style';
const SOLID_KEY = 'flock.glass.solid';
/** The user chose see-through glass although the system asks for less transparency. */
const IGNORE_SYSTEM_KEY = 'flock.glass.ignoreSystem';
const GLASS_OPACITY_KEY = 'flock.glass.opacity';
const GLASS_QUALITY_KEY = 'flock.glass.quality';
export const DEFAULT_GLASS_OPACITY = 0.62;
/**
 * How much Liquid Glass does (web only). `lite`: frost, rim and highlights in plain CSS and a short
 * press — no extra GPU work and smooth on phones. `full`: the rims bend what is behind them, light
 * follows the mouse, and controls squish and stretch on springs (src/lib/liquid-glass.ts).
 */
export type GlassQuality = 'lite' | 'full';
let look: ThemeStyle = 'classic';
let userSolid = false;
let systemSolid = false;
let ignoreSystem = false;
let glassOpacity = DEFAULT_GLASS_OPACITY;
let glassQuality: GlassQuality = 'lite';
const lookListeners = new Set<() => void>();
export const getThemeStyle = () => look;
export const isGlass = () => look === 'glass';
export const isTelegram = () => look === 'telegram';
export const isLight = () => mode === 'light';
/** Themes whose desktop panes float as rounded sheets (Liquid Glass, Telegram Web). */
export const floatsPanes = () => look === 'glass' || look === 'telegram';
/** Liquid Glass with transparency turned down (by the user or the system). */
export const glassIsSolid = () => userSolid || (systemSolid && !ignoreSystem);
export const getReduceTransparency = () => userSolid;
/** The system asks for less transparency (whether or not the user overrode it in Flock). */
export const systemReducesTransparency = () => systemSolid;
/** Flock shows see-through glass anyway, by the user's choice. */
export const overridesSystemTransparency = () => ignoreSystem;
export const getGlassOpacity = () => glassOpacity;
export const getGlassQuality = () => glassQuality;
/** Full glass only on the web, and not when it is solid anyway. */
export const liquidFull = () => look === 'glass' && Platform.OS === 'web' && !glassIsSolid() && glassQuality === 'full';

/**
 * The quality a device gets until the user picks one: Full on a computer with a mouse and a few cores,
 * Lite on phones, tablets, small machines and when the system asks for less motion.
 */
function defaultGlassQuality(): GlassQuality {
  // Phones: Full is only a see-through tab bar (no extra work), so it is the default there.
  if (Platform.OS !== 'web') return 'full';
  if (typeof window === 'undefined' || !window.matchMedia) return 'lite';
  const fine = window.matchMedia('(pointer: fine)').matches;
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const nav = typeof navigator === 'undefined' ? null : (navigator as Navigator & { deviceMemory?: number });
  const cores = nav?.hardwareConcurrency ?? 4;
  const memory = nav?.deviceMemory ?? 8;
  return fine && !calm && cores >= 4 && memory >= 4 ? 'full' : 'lite';
}
const lookKey = () =>
  `${look}${look === 'glass' ? (glassIsSolid() ? '-solid' : `-${Math.round(glassOpacity * 100)}-${glassQuality}`) : ''}`;
const onLookChange = (fn: () => void) => {
  lookListeners.add(fn);
  return () => void lookListeners.delete(fn);
};
/** The style plus its transparency setting, as one key: the app root remounts when it changes. */
export function useThemeStyleKey() {
  return useSyncExternalStore(onLookChange, lookKey, lookKey);
}
export function useGlassOpacity() {
  return useSyncExternalStore(onLookChange, getGlassOpacity, getGlassOpacity);
}

/** The accent's hue family, for the wallpaper glows. */
function toHsl({ r, g, b }: Rgb) {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return { h: h * 60, s, l };
}
function hslRgb(h: number, s: number, l: number): Rgb {
  const hue = (((h % 360) + 360) % 360) / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const ch = (tt: number) => {
    const x = tt < 0 ? tt + 1 : tt > 1 ? tt - 1 : tt;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return { r: ch(hue + 1 / 3) * 255, g: ch(hue) * 255, b: ch(hue - 1 / 3) * 255 };
}

export type Glow = { x: number; y: number; reach: number; color: string };
/**
 * The Liquid Glass wallpaper: a quiet base with four soft glows, the strongest in the accent and
 * the others its close neighbours on the color wheel (analogous, so they never clash), so glass
 * has something to bend and every accent gets its own mood. Dark keeps the glows deep (white text stays readable over any of them);
 * light keeps them pastel (dark text stays readable).
 */
export function wallpaper(m: ThemeMode = mode, hex: string = accent): { base: string; glows: Glow[] } {
  const c = parseHex(hex) ?? parseHex(DEFAULT_ACCENT)!;
  const { h, s } = toHsl(c);
  const sat = Math.max(0.55, Math.min(0.9, s || 0.6));
  const isDark = m === 'dark';
  const glow = (dh: number, x: number, y: number, reach: number, a: number): Glow => {
    const rgb = hslRgb(h + dh, sat, isDark ? 0.5 : 0.74);
    return { x, y, reach, color: `rgba(${Math.round(rgb.r)}, ${Math.round(rgb.g)}, ${Math.round(rgb.b)}, ${a})` };
  };
  return isDark
    ? {
        base: '#0A0E1A',
        glows: [glow(0, 8, 4, 55, 0.55), glow(38, 96, 14, 48, 0.4), glow(-34, 84, 100, 52, 0.42), glow(72, 0, 96, 44, 0.26)],
      }
    : {
        base: '#EEF2FA',
        glows: [glow(0, 8, 4, 56, 0.75), glow(38, 96, 14, 50, 0.6), glow(-34, 84, 100, 54, 0.6), glow(72, 0, 96, 46, 0.45)],
      };
}

/** The wallpaper as a CSS background-image (web and React Native's backgroundImage both read it). */
export function wallpaperImage(m: ThemeMode = mode, hex: string = accent): string {
  return wallpaper(m, hex)
    .glows.map((g) => `radial-gradient(circle at ${g.x}% ${g.y}%, ${g.color} 0%, ${clear(g.color)} ${g.reach}%)`)
    .join(', ');
}

/** A fully transparent version of a color token (hex, rgb/rgba or a name), for the far end of a fade. */
export function clear(color: string): string {
  const rgb = parseHex(color);
  if (rgb) return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0)`;
  const m = /^rgba?\(([^,]+),([^,]+),([^,)]+)/i.exec(color);
  return m ? `rgba(${m[1]!.trim()}, ${m[2]!.trim()}, ${m[3]!.trim()}, 0)` : 'transparent';
}

// ---------- Telegram ----------
// Contributed by Alireza Noorizadeh (PR #5), retuned to Telegram Web K and the phone apps (user
// request: the web and mobile look, not the desktop client's): values read from web.telegram.org.
// The theme owns the accent: Telegram's classic blue, by day and by night.
const TELEGRAM: Record<ThemeMode, Partial<Palette>> = {
  // Day: Telegram Web's white surfaces over its green pattern wallpaper, blue accent, green bubbles.
  light: {
    canvas: '#C9D3B1',
    base: '#C9D3B1',
    well: '#F4F4F5',
    chat: '#C9D3B1',
    chatInk: 'rgba(40, 70, 40, 0.13)',
    rail: '#FFFFFF',
    surface: '#FFFFFF',
    surfaceHigh: '#F4F4F5',
    surfaceHighest: '#E7E8EA',
    border: '#DADCE0',
    hairline: 'rgba(0, 0, 0, 0.08)',
    hover: 'rgba(0, 0, 0, 0.045)',
    bar: '#FFFFFF',
    barDeep: '#FFFFFF',
    glass: 'rgba(255, 255, 255, 0.92)',
    panel: '#FFFFFF',
    scrim: 'rgba(0, 0, 0, 0.3)',
    bubble: '#FFFFFF',

    text: '#000000',
    textMuted: '#5B6268',
    textDim: '#7A848C',

    amber: '#3390EC',
    amberText: '#1F78D1',
    amberGlow: 'rgba(51, 144, 236, 0.22)',
    amberClear: 'rgba(51, 144, 236, 0)',
    amberLine: 'rgba(51, 144, 236, 0.45)',
    amberTint: 'rgba(51, 144, 236, 0.08)',
    amberSoft: '#EEFFDE',
    amberSoftText: '#3390EC',
    onAmber: '#FFFFFF',
    onAmberMuted: 'rgba(255, 255, 255, 0.85)',
    onAmberSoft: '#000000',
    amberSoftInk: '#4FAE4E',
    amberSoftMuted: '#4FAE4E',
    amberSoftLink: '#3A8E39',
    amberSoftFill: 'rgba(79, 174, 78, 0.12)',
    amberSoftFillStrong: 'rgba(79, 174, 78, 0.2)',
    amberSoftTrack: 'rgba(79, 174, 78, 0.4)',
    online: '#4FAE4E',
    accept: '#4FAE4E',
    danger: '#DF3F40',
  },
  // Night: Telegram Web's neutral greys over a black doodled wallpaper, in Telegram's classic blue
  // (user request: blue, not the web client's purple).
  dark: {
    canvas: '#0F0F0F',
    base: '#0F0F0F',
    well: '#181818',
    chat: '#0F0F0F',
    chatInk: 'rgba(255, 255, 255, 0.05)',
    rail: '#212121',
    surface: '#212121',
    surfaceHigh: '#2C2C2C',
    surfaceHighest: '#363636',
    border: '#2B2B2B',
    hairline: 'rgba(255, 255, 255, 0.06)',
    hover: 'rgba(255, 255, 255, 0.05)',
    bar: '#212121',
    barDeep: '#212121',
    glass: 'rgba(33, 33, 33, 0.92)',
    panel: '#212121',
    scrim: 'rgba(0, 0, 0, 0.6)',
    bubble: '#212121',

    text: '#FFFFFF',
    textMuted: '#AAAAAA',
    textDim: '#707579',

    amber: '#3390EC',
    amberText: '#5CA8F0',
    amberGlow: 'rgba(51, 144, 236, 0.25)',
    amberClear: 'rgba(51, 144, 236, 0)',
    amberLine: 'rgba(51, 144, 236, 0.45)',
    amberTint: 'rgba(51, 144, 236, 0.12)',
    amberSoft: '#2F6EA5',
    amberSoftText: '#8CC2F5',
    onAmber: '#FFFFFF',
    onAmberMuted: 'rgba(255, 255, 255, 0.8)',
    onAmberSoft: '#FFFFFF',
    amberSoftInk: '#FFFFFF',
    amberSoftMuted: 'rgba(255, 255, 255, 0.7)',
    amberSoftLink: '#B5E0FF',
    amberSoftFill: 'rgba(255, 255, 255, 0.14)',
    amberSoftFillStrong: 'rgba(255, 255, 255, 0.2)',
    amberSoftTrack: 'rgba(255, 255, 255, 0.35)',
    online: '#5CC85E',
    accept: '#5CC85E',
    danger: '#FF595A',
  },
};

/**
 * What a theme decides about the conversation besides its colors: its bubble shape, whether its
 * wallpaper is drawn, and whether the chrome is a flat bar (Telegram) or cards (Flock, Liquid
 * Glass). Components read this at render; the app root remounts on a switch, so it is current.
 */
export type ChatSkin = {
  /** Corner of a message bubble. */
  bubble: number;
  /** The speaker-side bottom corner of the last bubble of a run (Telegram's tail sits there). */
  bubbleCorner: number;
  /** The corners facing another bubble of the same run. */
  bubbleGrouped: number;
  /** The theme's doodle wallpaper (see components/chat-wallpaper.tsx). */
  wallpaper: 'plain' | 'doodles';
  /** Flat bars and pills with a round send button, instead of cards and rounded squares. */
  chrome: 'cards' | 'flat';
  /** Time, pin and ticks live inside the bubble, at its bottom end, like Telegram's. */
  metaInBubble: boolean;
  /** The last bubble of a run has Telegram's curved tail toward its sender. */
  tail: boolean;
};
const SKINS: Record<ThemeStyle, ChatSkin> = {
  classic: { bubble: 16, bubbleCorner: 4, bubbleGrouped: 4, wallpaper: 'plain', chrome: 'cards', metaInBubble: false, tail: false },
  glass: { bubble: 16, bubbleCorner: 4, bubbleGrouped: 4, wallpaper: 'plain', chrome: 'cards', metaInBubble: false, tail: false },
  telegram: { bubble: 15, bubbleCorner: 0, bubbleGrouped: 5, wallpaper: 'doodles', chrome: 'flat', metaInBubble: true, tail: true },
};
/** The conversation shape and chrome of the theme in use. */
export const chatSkin = (): ChatSkin => SKINS[look];

/** What a theme paints for a mode, without switching to it: the Settings previews. */
export function paletteFor(theme: ThemeStyle, m: ThemeMode = mode): Palette {
  if (theme === 'telegram') return { ...PALETTES[m], ...TELEGRAM[m] };
  if (theme === 'glass') return { ...PALETTES[m], ...glassTokens(m), canvas: wallpaper(m).base, chat: wallpaper(m).base };
  return PALETTES[m];
}

/** Surface tokens of Liquid Glass, laid over the light or dark palette (accent tokens stay). */
function glassTokens(m: ThemeMode): Partial<Palette> {
  const isDark = m === 'dark';
  const solid = glassIsSolid();
  const blurs = Platform.OS === 'web' && !solid;
  // Dark glass is smoked slate; light glass is clear white. `web` scales with the user's glass
  // opacity preference (default 0.62 — slightly denser frost); `native` stays more opaque.
  const tint = isDark ? '22, 27, 42' : '255, 255, 255';
  const scale = glassOpacity / 0.5;
  const clampA = (v: number) => Math.max(0.16, Math.min(0.94, Math.round(v * 100) / 100));
  // Phones follow the glass opacity slider too (it did nothing there): their own values are what the
  // default opacity gives, and they scale from there.
  const phone = (native: number) => Math.max(0.2, Math.min(0.97, Math.round(native * (glassOpacity / DEFAULT_GLASS_OPACITY) * 100) / 100));
  const a = (web: number, native: number) => `rgba(${tint}, ${solid ? 0.95 : blurs ? clampA(web * scale) : phone(native)})`;
  // The bars on phones (no blur there): Full is see-through like the rest of the glass and follows
  // the opacity slider; Lite stays nearly solid, so the page under the floating tab bar never shows
  // through its labels (Flock Issues). Even Full keeps 78 %: lower, the page's text read between the
  // tab labels.
  const bars = (web: number, native: number) =>
    Platform.OS === 'web' || solid ? a(web, native) : `rgba(${tint}, ${glassQuality !== 'full' ? native : Math.max(0.78, phone(native * 0.84))})`;
  const ink = isDark ? '255, 255, 255' : '15, 23, 42';
  return {
    canvas: 'transparent',
    chat: 'transparent',
    base: wallpaper(m).base,
    // A recess in the glass: darker smoke in dark, milkier white in light.
    well: isDark ? `rgba(6, 9, 18, ${solid ? 0.92 : clampA(0.36 * scale)})` : `rgba(255, 255, 255, ${solid ? 0.96 : clampA(0.62 * scale)})`,
    rail: isDark ? a(0.34, 0.82) : a(0.42, 0.84),
    surface: isDark ? a(0.4, 0.56) : a(0.48, 0.64),
    bubble: isDark ? a(0.46, 0.64) : a(0.62, 0.8),
    bar: isDark ? bars(0.46, 0.97) : bars(0.54, 0.97),
    barDeep: isDark ? bars(0.52, 1) : bars(0.6, 1),
    glass: isDark ? a(0.42, 0.82) : a(0.48, 0.86),
    panel: isDark ? a(0.62, 0.96) : a(0.68, 0.97),
    // When transparency is reduced, secondary controls keep solid opaque surfaces so badges/chevrons read clearly.
    surfaceHigh: solid ? (isDark ? '#1D2538' : '#E7ECF4') : `rgba(${ink}, ${isDark ? 0.09 : 0.06})`,
    surfaceHighest: solid ? (isDark ? '#28334C' : '#D9E1EC') : `rgba(${ink}, ${isDark ? 0.15 : 0.11})`,
    border: solid ? (isDark ? '#2E3A54' : '#D0D9E6') : `rgba(${ink}, ${isDark ? 0.12 : 0.1})`,
    hairline: solid ? (isDark ? '#253048' : '#DCE3EE') : `rgba(${ink}, ${isDark ? 0.1 : 0.08})`,
    hover: solid ? (isDark ? '#232D42' : '#E3E9F2') : `rgba(${ink}, ${isDark ? 0.08 : 0.05})`,
    scrim: isDark ? 'rgba(3, 5, 12, 0.42)' : 'rgba(30, 40, 70, 0.2)',
    // A touch more contrast for secondary text: it sits on glass, not on a flat slate.
    textMuted: isDark ? '#A7B2C5' : '#4A5669',
    textDim: isDark ? '#7D899E' : '#677386',
  };
}

/**
 * What a surface is made of in Liquid Glass. Spread it into the style of the View whose background
 * is the matching token; in the classic style it adds nothing.
 * - `chrome`: the navigation layer content scrolls under (bars, rail, side panes, composer).
 * - `float`: anything above the page (menus, popovers, dialogs, tooltips): stronger blur, a rim
 *   of light along the top edge, and a soft drop shadow that lifts it off the page.
 * - `card`: content cards on the wallpaper: no blur (nothing busy is behind them), just the rim.
 * - `tint`: an accent-filled control (send, new chat, the chosen tab): tinted glass with a specular highlight.
 * - `lens`: a neutral control with a fill (icon buttons, chips): a small pane of clear glass.
 * - `drop`: a clear drop of glass over other controls (a slider thumb or switch knob while it moves,
 *   the lens that travels between tabs): almost no frost, so what is under it stays sharp and, in
 *   Full, bends at its rim.
 */
export type Material = 'chrome' | 'float' | 'card' | 'bubble' | 'tint' | 'lens' | 'gem' | 'pearl' | 'inset' | 'drop';
export function material(kind: Material): object {
  if (look !== 'glass') return {};
  // Phones get the same glass as Lite on the web, rim, sheen and glow (React Native draws gradients
  // and inset shadows), without the blur. Before, they got nothing and Liquid Glass on Android was
  // just see-through panes (Flock Issues).
  // The '--lq' mark tells components/pressable.tsx which controls squish (the web's CSS reads it too).
  if (Platform.OS !== 'web') return { ...surface(kind), '--lq': kind };
  return { ...surface(kind), '--lq': kind };
}

function surface(kind: Material): { backgroundImage?: string; [key: string]: unknown } {
  const isDark = mode === 'dark';
  const solid = glassIsSolid();
  const full = liquidFull();
  // Lite frosts a little less: a smaller blur is cheaper, and on a phone it reads just as well.
  const lite = !full;
  // Light falls from the top left: the near edges catch it (a bright 1px line), the far edges
  // only glint, and a faint inner glow gives the glass its thickness.
  // A soft bevel inside that line (upper left lit, lower right echoing it) gives the edge its rounded,
  // liquid thickness instead of a flat pane.
  const rim = isDark
    ? 'inset 1px 1px 0 rgba(255, 255, 255, 0.22), inset -1px -1px 0 rgba(255, 255, 255, 0.07), inset 4px 5px 9px -7px rgba(255, 255, 255, 0.32), inset -4px -5px 10px -7px rgba(255, 255, 255, 0.12), inset 0 0 22px rgba(255, 255, 255, 0.04)'
    : 'inset 1px 1px 0 rgba(255, 255, 255, 0.95), inset -1px -1px 0 rgba(255, 255, 255, 0.5), inset 4px 5px 9px -7px rgba(255, 255, 255, 0.9), inset -4px -5px 10px -7px rgba(255, 255, 255, 0.55), inset 0 0 22px rgba(255, 255, 255, 0.35)';
  // The sheen: a specular wash across the top of the glass that fades out before the middle.
  const sheen = isDark
    ? 'linear-gradient(165deg, rgba(255, 255, 255, 0.11) 0%, rgba(255, 255, 255, 0.03) 32%, rgba(255, 255, 255, 0) 55%, rgba(255, 255, 255, 0.035) 100%)'
    : 'linear-gradient(165deg, rgba(255, 255, 255, 0.6) 0%, rgba(255, 255, 255, 0.18) 34%, rgba(255, 255, 255, 0.04) 60%, rgba(255, 255, 255, 0.22) 100%)';
  const frost = (amount: number, sat: number) => {
    if (solid || Platform.OS !== 'web') return {};
    // Lite frosts only the bars and floating sheets. Every card, switch, chip and button blurring the
    // page behind it too made switching tabs stutter on mid-range phones (Flock Issues, Galaxy A26);
    // over the wallpaper's soft gradient an unblurred pane looks the same.
    if (lite && kind !== 'chrome' && kind !== 'float') return {};
    // Full glass on Chromium also bends what is behind the rim: src/lib/liquid-glass.ts puts an SVG
    // filter drawn for each element's size in front of this blur.
    const px = Math.round(lite ? amount * 0.75 : amount);
    const value = `blur(${px}px) saturate(${sat}%) brightness(${isDark ? 1 : 1.04})`;
    return { backdropFilter: value, WebkitBackdropFilter: `blur(${px}px) saturate(${sat}%)` };
  };
  const style = base(kind, isDark, rim, sheen, frost);
  if (!full || solid) return style;
  // Full: two more light layers on top, both driven by custom properties the engine sets — a glow
  // that follows the mouse across the glass, and a light that rises where a control is pressed.
  const layers: string[] = [];
  if (kind === 'lens' || kind === 'tint' || kind === 'gem' || kind === 'inset')
    layers.push(
      `radial-gradient(circle at var(--lq-x, 50%) var(--lq-y, 50%), rgba(255, 255, 255, calc(var(--lq-p, 0) * ${isDark ? 0.22 : 0.4})) 0%, rgba(255, 255, 255, 0) 65%)`,
    );
  if (kind === 'chrome' || kind === 'float' || kind === 'card' || kind === 'bubble' || kind === 'lens')
    layers.push(
      `radial-gradient(${kind === 'lens' ? 90 : 260}px circle at var(--lq-cx, -999px) var(--lq-cy, -999px), rgba(255, 255, 255, calc(var(--lq-c, 0) * ${isDark ? 0.09 : 0.32})) 0%, rgba(255, 255, 255, 0) 100%)`,
    );
  if (!layers.length) return style;
  return { ...style, backgroundImage: [...layers, style.backgroundImage].filter(Boolean).join(', ') };
}

function base(
  kind: Material,
  isDark: boolean,
  rim: string,
  sheen: string,
  frost: (amount: number, sat: number) => object,
): { backgroundImage?: string; [key: string]: unknown } {
  switch (kind) {
    case 'drop': {
      // Lite has no refraction and, to stay light on phones, no blur either: a clear drop.
      const blur = 0.4;
      return {
        ...(glassIsSolid() || !liquidFull()
          ? {}
          : {
              backdropFilter: `blur(${blur}px) saturate(165%) brightness(${isDark ? 1.1 : 1.05})`,
              WebkitBackdropFilter: `blur(${Math.max(1, blur)}px) saturate(165%)`,
            }),
        backgroundImage: isDark
          ? 'radial-gradient(120% 90% at 30% 0%, rgba(255, 255, 255, 0.2) 0%, rgba(255, 255, 255, 0.04) 50%, rgba(255, 255, 255, 0) 72%)'
          : 'radial-gradient(120% 90% at 30% 0%, rgba(255, 255, 255, 0.55) 0%, rgba(255, 255, 255, 0.1) 50%, rgba(255, 255, 255, 0.03) 75%)',
        boxShadow: isDark
          ? 'inset 1px 1px 0 rgba(255, 255, 255, 0.4), inset -1px -1px 0 rgba(255, 255, 255, 0.14), inset 3px 4px 7px -5px rgba(255, 255, 255, 0.45), 0 6px 18px rgba(0, 0, 0, 0.3)'
          : 'inset 1px 1px 0 rgba(255, 255, 255, 1), inset -1px -1px 0 rgba(255, 255, 255, 0.6), inset 3px 4px 7px -5px rgba(255, 255, 255, 0.9), 0 6px 18px rgba(30, 40, 80, 0.16)',
      };
    }
    case 'chrome':
      return { ...frost(22, 180), backgroundImage: sheen, boxShadow: rim };
    case 'float':
      return {
        ...frost(30, 190),
        backgroundImage: sheen,
        boxShadow: `${rim}, 0 24px 60px rgba(${isDark ? '0, 0, 0, 0.5' : '30, 40, 80, 0.18'}), 0 2px 8px rgba(0, 0, 0, ${isDark ? 0.25 : 0.06})`,
      };
    case 'card':
      // A box of glass on the page (a settings section, the info panel's boxes): frosted, so in Full
      // its rim bends what is behind it like every other pane (Flock Issues).
      return { ...frost(16, 175), backgroundImage: sheen, boxShadow: `${rim}, 0 10px 34px rgba(${isDark ? '0, 0, 0, 0.22' : '30, 40, 80, 0.08'})` };
    case 'bubble':
      // A message bubble: rim and sheen only, no blur (a chat holds hundreds of them).
      return { backgroundImage: sheen, boxShadow: `${rim}, 0 10px 34px rgba(${isDark ? '0, 0, 0, 0.22' : '30, 40, 80, 0.08'})` };
    case 'tint':
      // Tinted glass: the accent is the glass's colour; a curved specular highlight sits on its upper
      // left, the near rim catches light, the lower edge is a touch darker (thickness), and it glows.
      return {
        backgroundImage:
          'radial-gradient(130% 95% at 28% 0%, rgba(255, 255, 255, 0.55) 0%, rgba(255, 255, 255, 0.14) 42%, rgba(255, 255, 255, 0) 62%), linear-gradient(180deg, rgba(255, 255, 255, 0) 55%, rgba(0, 0, 0, 0.12) 100%)',
        boxShadow: `inset 1px 1px 0 rgba(255, 255, 255, 0.7), inset -1px -1px 0 rgba(255, 255, 255, 0.22), inset 0 -3px 8px rgba(0, 0, 0, 0.14), 0 6px 20px ${colors.amberGlow}, 0 1px 2px rgba(0, 0, 0, 0.18)`,
      };
    case 'gem':
      // A small coloured bead (a colour swatch): the tint's highlight and rim, without the accent glow.
      return {
        backgroundImage:
          'radial-gradient(120% 90% at 30% 0%, rgba(255, 255, 255, 0.6) 0%, rgba(255, 255, 255, 0.14) 45%, rgba(255, 255, 255, 0) 65%), linear-gradient(180deg, rgba(255, 255, 255, 0) 55%, rgba(0, 0, 0, 0.14) 100%)',
        boxShadow: 'inset 1px 1px 0 rgba(255, 255, 255, 0.7), inset -1px -1px 0 rgba(255, 255, 255, 0.2), inset 0 -2px 6px rgba(0, 0, 0, 0.16), 0 3px 10px rgba(0, 0, 0, 0.22)',
      };
    case 'pearl':
      // Your own message bubble: pale accent glass you can see the wallpaper through, a curved
      // highlight across its top, a bright rim and a soft accent glow under it.
      return {
        backgroundImage:
          'radial-gradient(140% 100% at 22% 0%, rgba(255, 255, 255, 0.5) 0%, rgba(255, 255, 255, 0.12) 38%, rgba(255, 255, 255, 0) 62%), linear-gradient(180deg, rgba(255, 255, 255, 0) 60%, rgba(255, 255, 255, 0.14) 100%)',
        boxShadow: `inset 1px 1px 0 rgba(255, 255, 255, 0.85), inset -1px -1px 0 rgba(255, 255, 255, 0.3), inset 0 -4px 12px rgba(0, 0, 0, ${isDark ? 0.08 : 0.04}), 0 6px 20px ${colors.amberGlow}`,
      };
    case 'inset':
      // The chosen item inside a glass capsule (tab bar, filter pills): a lighter lens set into the glass,
      // with a curved highlight and a bright rim, and no shadow (it is part of the capsule, not above it).
      return {
        backgroundImage: isDark
          ? 'radial-gradient(130% 100% at 30% 0%, rgba(255, 255, 255, 0.2) 0%, rgba(255, 255, 255, 0.05) 48%, rgba(255, 255, 255, 0) 70%)'
          : 'radial-gradient(130% 100% at 30% 0%, rgba(255, 255, 255, 0.95) 0%, rgba(255, 255, 255, 0.45) 48%, rgba(255, 255, 255, 0.15) 75%)',
        boxShadow: isDark
          ? 'inset 1px 1px 0 rgba(255, 255, 255, 0.28), inset -1px -1px 0 rgba(255, 255, 255, 0.08), inset 0 -3px 8px rgba(0, 0, 0, 0.12)'
          : 'inset 1px 1px 0 rgba(255, 255, 255, 1), inset -1px -1px 0 rgba(255, 255, 255, 0.6), inset 0 -3px 8px rgba(30, 40, 80, 0.06)',
      };
    case 'lens':
      // Clear glass for a neutral control (icon buttons, chips): a small frosted lens with a rim.
      return {
        ...frost(12, 170),
        backgroundImage: isDark
          ? 'radial-gradient(120% 90% at 30% 0%, rgba(255, 255, 255, 0.16) 0%, rgba(255, 255, 255, 0.03) 50%, rgba(255, 255, 255, 0) 70%)'
          : 'radial-gradient(120% 90% at 30% 0%, rgba(255, 255, 255, 0.85) 0%, rgba(255, 255, 255, 0.3) 50%, rgba(255, 255, 255, 0.1) 75%)',
        boxShadow: isDark
          ? 'inset 1px 1px 0 rgba(255, 255, 255, 0.22), inset -1px -1px 0 rgba(255, 255, 255, 0.06), 0 4px 14px rgba(0, 0, 0, 0.25)'
          : 'inset 1px 1px 0 rgba(255, 255, 255, 1), inset -1px -1px 0 rgba(255, 255, 255, 0.5), 0 4px 14px rgba(30, 40, 80, 0.1)',
      };
  }
}

/**
 * The Liquid Glass finish for a pressable control, chosen by its current fill: the accent is tinted
 * glass, any other fill a clear lens, no fill nothing. Nothing in the classic theme.
 */
export function glassControl(fill: string): object {
  if (look !== 'glass' || fill === 'transparent') return {};
  return material(fill === colors.amber ? 'tint' : 'lens');
}

// ---------- theme-level choices components read (ADR-0008) ----------
// Components never ask which theme is on; they ask what the theme wants: these helpers answer, so a
// new theme is a palette, a skin and the branches here, not edits all over the screens.

/** Liquid Glass in the browser, where springs, lenses and refraction exist. */
export const liquidWeb = () => look === 'glass' && Platform.OS === 'web';
/**
 * Liquid Glass Full on a phone: the motion of the web's Liquid Glass, done with native springs
 * (components/pressable.tsx squishes glass controls, the sliding highlights swell as they travel).
 */
export const liquidPhone = () => look === 'glass' && Platform.OS !== 'web' && !glassIsSolid() && glassQuality === 'full';

/**
 * Rows of choices (filter pills, tab bars, the desktop rail) where one highlight slides to the chosen
 * item instead of jumping: Liquid Glass and Telegram in the browser (Flock Issues).
 */
export const slidesHighlight = () => (look === 'glass' || look === 'telegram') && Platform.OS === 'web';

/** A control's corner: Telegram's pills, the other themes' rounded squares (`square`, 16 by default). */
export const controlRadius = (square: number = radius.lg) => (look === 'telegram' ? radius.pill : square);

/** A press's give: a small scale, except in Liquid Glass on the web, where a spring squishes it instead. */
export const pressScale = (pressed: boolean, scale = 0.94): object => (pressed && !liquidWeb() && !liquidPhone() ? { transform: [{ scale }] } : {});

/**
 * The fill of a plain pressable surface: `base` at rest, one step up on hover, two when pressed (a
 * raised base goes straight to the top step, so hovering it still shows).
 */
export function hoverFill({ pressed, hovered }: { pressed?: boolean; hovered?: boolean }, base: string = 'transparent'): string {
  const raised = base === colors.surfaceHigh;
  if (pressed) return colors.surfaceHighest;
  if (hovered) return raised ? colors.surfaceHighest : colors.surfaceHigh;
  return base;
}

/** A panel floating over the page (dialogs, menus, popovers, floating bars): frosted in Liquid Glass. */
export function floatSurface({ corner = radius.xl, border = colors.surfaceHigh, fill = colors.panel }: { corner?: number; border?: string; fill?: string } = {}): object {
  return { backgroundColor: fill, ...material('float'), borderRadius: corner, borderWidth: 1, borderColor: border };
}

/**
 * For the dark area around a menu or dialog. The browser focuses it on opening, and after typing it
 * drew its focus ring around the whole window (Flock Issues: a white frame in the web app).
 */
export const noRing: object = Platform.OS === 'web' ? { outlineStyle: 'none' } : {};

/**
 * A floating card washed with a colour (the join-call card's green): see-through frosted glass in
 * Liquid Glass; elsewhere the wash lies over the solid panel, so the messages don't show through
 * (Telegram, Flock Issues).
 */
export function tintedFloat(tint: string): object {
  // Liquid Glass: the tint lies over the panel's fill, not on bare glass, so the messages passing
  // behind don't show through the words (Flock Issues: the secret chat note).
  if (look === 'glass') {
    const glass = material('float') as { backgroundImage?: string };
    return {
      backgroundColor: colors.panel,
      ...glass,
      ...(Platform.OS === 'web' ? { backgroundImage: [glass.backgroundImage, `linear-gradient(${tint}, ${tint})`].filter(Boolean).join(', ') } : null),
    };
  }
  return Platform.OS === 'web'
    ? { backgroundColor: colors.panel, backgroundImage: `linear-gradient(${tint}, ${tint})` }
    : { backgroundColor: colors.panel };
}

/** The conversation's column on desktop: Telegram's narrow centred one (plus `extra`), or 900. */
export const chatColumn = (extra = 0) => (look === 'telegram' ? TG_COLUMN + extra : 900);
const TG_COLUMN = 744;

/** A chosen chip in a capsule row (chat filters): a pressed-in well in Liquid Glass, the accent tint elsewhere. */
export const chosenChip = (): object => (look === 'glass' ? { backgroundColor: colors.surfaceHighest, ...material('inset') } : { backgroundColor: colors.amberTint });

/**
 * A bar floating over the page, as a theme lifts it: frosted glass in Liquid Glass, a soft shadow
 * elsewhere. `bar` is a row inside a pane (the chat filters), `dock` the phone's tab bar.
 */
export function barLift(kind: 'bar' | 'dock'): object {
  const fill = kind === 'bar' && look !== 'glass' ? colors.bar : colors.barDeep;
  if (look === 'glass') return { backgroundColor: fill, ...material(kind === 'bar' ? 'chrome' : 'float') };
  const [y, blur, a, elevation] = kind === 'bar' ? [2, 10, 0.14, 3] : [4, 18, 0.22, 6];
  return { backgroundColor: fill, ...(Platform.OS === 'web' ? { boxShadow: `0 ${y}px ${blur}px rgba(0, 0, 0, ${a})` } : { elevation }) };
}

/** A drop shadow for something floating; Liquid Glass lifts with its material instead, so it gets none. */
export const softShadow = (css: string): object => (look === 'glass' ? {} : { boxShadow: css });

/** Liquid Glass: a surface over the messages is frosted panel you can read on; other themes keep their own fill. */
export const frostedOnGlass = (): object => (look === 'glass' ? { backgroundColor: colors.panel, ...material('float') } : {});

/** Desktop: pages and chat folders glide in a short way when switched (Telegram and Liquid Glass). */
export const desktopGlide = () => look === 'telegram' || look === 'glass';

/** The fill of a phone screen's top bar. */
export const headerFill = () => (look === 'telegram' ? colors.surface : look === 'glass' ? colors.barDeep : colors.canvas);

/**
 * The fill of your own message bubbles. In Liquid Glass it tracks the user's glass opacity so
 * scrolled-up bubbles still show the wallpaper through; solid when transparency is reduced.
 */
export function ownBubbleFill(): string {
  if (look !== 'glass' || glassIsSolid()) return colors.amberSoft;
  const a = Math.max(0.45, Math.min(0.9, Math.round((glassOpacity + 0.06) * 100) / 100));
  return alpha(colors.amberSoft, a);
}

/** Chromium only (Chrome, Edge, Electron): an SVG filter inside backdrop-filter; Safari and Firefox ignore or reject it. */
const refracts =
  Platform.OS === 'web' &&
  typeof navigator !== 'undefined' &&
  /Chrome\//.test(navigator.userAgent) &&
  !/Firefox|FxiOS|CriOS/.test(navigator.userAgent);

/** Liquid Glass on desktop: the gap around the panes, which float over the wallpaper as islands. */
export const GLASS_GAP = 10;

/**
 * A desktop pane (the rail, the chat list, the thread, the info panel) as a floating sheet of glass:
 * rounded, rimmed, inset from its neighbours by GLASS_GAP. `edges` says which sides keep a gap
 * (the side the previous pane already spaced stays flush). Nothing in the classic style.
 */
export function floatingPane(
  edges: { start?: boolean; top?: boolean; end?: boolean; bottom?: boolean } = { top: true, end: true, bottom: true },
  /** The conversation itself: a pane in Liquid Glass, but open wallpaper in Telegram (Web K). */
  stage = false,
): object {
  if (look === 'telegram') {
    // Telegram Web K: the side columns are solid rounded sheets floating over the wallpaper. The
    // conversation is open wallpaper, but keeps the same gap on its far side as the list column keeps
    // on its own, so the header and composer sit evenly between the panes (user report).
    if (stage) return edges.end ? { marginEnd: GLASS_GAP } : {};
    return {
      borderRadius: radius.xl,
      overflow: 'hidden',
      // Over the conversation, whose soft edge (EdgeShade) runs on underneath.
      zIndex: 1,
      ...(edges.start ? { marginStart: GLASS_GAP } : {}),
      ...(edges.top ? { marginTop: GLASS_GAP } : {}),
      ...(edges.end ? { marginEnd: GLASS_GAP } : {}),
      ...(edges.bottom ? { marginBottom: GLASS_GAP } : {}),
    };
  }
  if (look !== 'glass') return {};
  return {
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
    ...(edges.start ? { marginStart: GLASS_GAP } : {}),
    ...(edges.top ? { marginTop: GLASS_GAP } : {}),
    ...(edges.end ? { marginEnd: GLASS_GAP } : {}),
    ...(edges.bottom ? { marginBottom: GLASS_GAP } : {}),
    ...material('chrome'),
  };
}

/** One tile of Telegram's doodle wallpaper as an SVG data URL (the same doodles as chat-wallpaper.tsx). */
function doodleTile(ink: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="168" height="168"><g fill="none" stroke="${ink}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><g transform="translate(22 26) rotate(-10)"><path d="M0 7 L24 0 L17 21 L11 13 Z"/><path d="M24 0 L11 13"/></g><path transform="translate(112 24) rotate(8) scale(0.9)" d="M10 17 C10 17 0 11 0 5 C0 2 2.2 0 4.6 0 C6.6 0 8.4 1.2 10 3.4 C11.6 1.2 13.4 0 15.4 0 C17.8 0 20 2 20 5 C20 11 10 17 10 17 Z"/><path transform="translate(62 76) rotate(-8)" d="M9 0 L11.4 5.6 L17.5 6.2 L12.8 10.3 L14.2 16.2 L9 13.1 L3.8 16.2 L5.2 10.3 L0.5 6.2 L6.6 5.6 Z"/><g transform="translate(30 118)"><circle r="8"/><circle cx="-3" cy="-2" r="0.9" fill="${ink}" stroke="none"/><circle cx="3" cy="-2" r="0.9" fill="${ink}" stroke="none"/><path d="M-4 2 C-2 5 2 5 4 2"/></g><g transform="translate(128 100)"><path d="M6 0 L6 13"/><path d="M6 0 C10 1 12 3 12 7"/><circle cx="3" cy="14" r="3"/></g><g transform="translate(88 144)"><path d="M0 -7 L0 7 M-6 -3.5 L6 3.5 M-6 3.5 L6 -3.5"/></g><circle cx="150" cy="64" r="3"/><circle cx="52" cy="152" r="2"/></g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/**
 * Telegram on the web: the wallpaper (doodles, and Telegram's four colour corners by day) is drawn
 * once behind the whole page and fixed to the window, so the floating columns, the gaps between them
 * and the conversation all sit on one continuous picture (user report: it read as patches).
 */
function telegramPage(): object {
  const day = mode === 'light';
  const corners = day
    ? [
        ['0% 0%', '219, 221, 187'],
        ['100% 0%', '107, 165, 135'],
        ['0% 100%', '213, 216, 141'],
        ['100% 100%', '136, 184, 132'],
      ].map(([at, rgb]) => `radial-gradient(circle at ${at}, rgba(${rgb}, 0.95) 0%, rgba(${rgb}, 0) 85%)`)
    : [];
  const layers = [doodleTile(TELEGRAM[mode].chatInk ?? 'transparent'), ...corners];
  return {
    backgroundColor: colors.base,
    backgroundImage: layers.join(', '),
    backgroundSize: ['168px 168px', ...corners.map(() => '100% 100%')].join(', '),
    backgroundRepeat: ['repeat', ...corners.map(() => 'no-repeat')].join(', '),
    backgroundAttachment: 'fixed',
  };
}

/**
 * The page itself: the base color, plus the wallpaper in Liquid Glass. Used by the app root and by
 * every screen container and full-screen modal, so a screen pushed on top of another one never lets
 * the one under it show through its see-through canvas. On the web the wallpaper is fixed to the
 * window, so all of those layers line up into one picture.
 */
export function pageStyle(): object {
  if (look === 'telegram' && Platform.OS === 'web') return telegramPage();
  if (look !== 'glass') return { backgroundColor: colors.canvas };
  return {
    backgroundColor: colors.base,
    backgroundImage: wallpaperImage(),
    ...(Platform.OS === 'web' ? { backgroundAttachment: 'fixed' } : {}),
  };
}

/** Switches between Flock and Liquid Glass; the app root remounts to repaint. */
export async function setThemeStyle(next: ThemeStyle) {
  look = next;
  applyTheme(mode);
  lookListeners.forEach((fn) => fn());
  await setItem(STYLE_KEY, next);
}

/** Liquid Glass: make every surface solid (for legibility), whatever the system says. */
export async function setReduceTransparency(next: boolean) {
  userSolid = next;
  // Asking for solid glass again also goes back to following the system.
  if (next) ignoreSystem = false;
  applyTheme(mode);
  lookListeners.forEach((fn) => fn());
  await setItem(SOLID_KEY, next ? '1' : '0');
  if (next) await setItem(IGNORE_SYSTEM_KEY, '0');
}

/** See-through glass although the system asks for less transparency (the user confirmed it). */
export async function overrideSystemTransparency() {
  ignoreSystem = true;
  userSolid = false;
  applyTheme(mode);
  lookListeners.forEach((fn) => fn());
  await setItem(IGNORE_SYSTEM_KEY, '1');
  await setItem(SOLID_KEY, '0');
}

/** Liquid Glass: Lite (plain CSS, light on the GPU) or Full (refraction, moving light, springs). */
export async function setGlassQuality(next: GlassQuality) {
  glassQuality = next;
  applyTheme(mode);
  lookListeners.forEach((fn) => fn());
  await setItem(GLASS_QUALITY_KEY, next);
}

/** Liquid Glass: adjust frost opacity (0.25..0.90). */
export async function setGlassOpacity(next: number) {
  glassOpacity = Math.max(0.25, Math.min(0.9, Math.round(next * 100) / 100));
  applyTheme(mode);
  lookListeners.forEach((fn) => fn());
  await setItem(GLASS_OPACITY_KEY, String(glassOpacity));
}

// ---------- accent color ----------
// The user picks an accent in Settings; every amber token is derived from it so the whole UI
// (buttons, badges, call glow, selected states) follows the same color. Defaults match the design.

export const DEFAULT_ACCENT = '#FFB84D';
export const TELEGRAM_DEFAULT_ACCENT = '#3390EC';
const ACCENT_KEY = 'flock.accent';
const TELEGRAM_ACCENT_KEY = 'flock.telegram.accent';
let accent = DEFAULT_ACCENT;
let tgAccent = TELEGRAM_DEFAULT_ACCENT;
const accentListeners = new Set<() => void>();
export const getAccent = () => (look === 'telegram' ? tgAccent : accent);
export const onAccentChange = (fn: () => void) => {
  accentListeners.add(fn);
  return () => void accentListeners.delete(fn);
};

type Rgb = { r: number; g: number; b: number };
function parseHex(hex: string): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
const toHex = ({ r, g, b }: Rgb) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
export const mix = (hex: string, other: string, amount: number): string => {
  const a = parseHex(hex);
  const b = parseHex(other);
  if (!a || !b) return hex;
  return toHex({ r: a.r + (b.r - a.r) * amount, g: a.g + (b.g - a.g) * amount, b: a.b + (b.b - a.b) * amount });
};
const alpha = (hex: string, a: number): string => {
  const c = parseHex(hex);
  return c ? `rgba(${c.r}, ${c.g}, ${c.b}, ${a})` : hex;
};
const luminance = (hex: string): number => {
  const c = parseHex(hex);
  return c ? (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255 : 0.5;
};
/** Dark text on a light accent, light text on a dark one. */
const onColor = (hex: string): string => (luminance(hex) > 0.55 ? '#1A1205' : '#FFFFFF');
/** The accent as text/icons on the page: lightened (dark theme) or darkened (light theme) just enough to read. */
const readableOn = (hex: string, dark: boolean): string => {
  const lum = luminance(hex);
  if (dark) return lum >= 0.5 ? hex : mix(hex, '#FFFFFF', Math.min(0.75, (0.6 - lum) / (1 - lum)));
  return mix(hex, '#000000', lum > 0.35 ? 0.42 : 0.15);
};

function applyAccentTokens() {
  if (!parseHex(accent)) return;
  const p = mode === 'dark' ? dark : light;
  p.amber = accent;
  p.amberGlow = alpha(accent, mode === 'dark' ? 0.25 : 0.22);
  p.amberClear = alpha(accent, 0);
  p.amberLine = alpha(accent, 0.45);
  p.amberTint = alpha(accent, mode === 'dark' ? 0.12 : 0.14);
  p.onAmber = onColor(accent);
  if (mode === 'dark') {
    p.amberSoft = mix(accent, '#FFFFFF', 0.62);
    p.amberText = readableOn(accent, true);
    p.amberSoftText = mix(accent, '#FFFFFF', 0.7);
    p.onAmberMuted = mix(accent, onColor(accent), 0.55);
  } else {
    p.amberSoft = mix(accent, '#FFFFFF', 0.76);
    p.amberText = readableOn(accent, false);
    p.amberSoftText = mix(accent, '#000000', 0.52);
    p.onAmberMuted = mix(accent, onColor(accent), 0.6);
  }
  // amberSoft is a pale accent in both themes, so its text is a dark shade of the accent, never
  // onAmber (which turns white on a dark accent and would vanish on the pale bubble).
  const ink = mix(accent, '#000000', 0.8);
  p.onAmberSoft = ink;
  p.amberSoftInk = mix(accent, '#000000', 0.5);
  p.amberSoftMuted = mix(accent, '#000000', 0.58);
  p.amberSoftLink = OWN_LINK.onPale;
  p.amberSoftFill = alpha(ink, 0.1);
  p.amberSoftFillStrong = alpha(ink, 0.14);
  p.amberSoftTrack = alpha(ink, 0.32);
}

/**
 * Links inside my own bubbles, on a pale or a deep fill. A shade of the accent was too close to the
 * text around it to be told apart (Flock Issues), so it is a blue of its own.
 */
const OWN_LINK = { onPale: '#0847B0', onDeep: '#B5E0FF' };

function paintColors() {
  Object.assign(colors, PALETTES[mode]);
  if (look === 'telegram') {
    Object.assign(colors, TELEGRAM[mode]);
    // Custom accent in Telegram theme: keep Telegram's signature surfaces & wallpaper while tinting
    // buttons, links, active pills, and outgoing bubbles with the user's chosen accent.
    if (tgAccent !== TELEGRAM_DEFAULT_ACCENT && parseHex(tgAccent)) {
      const darkMode = mode === 'dark';
      colors.amber = tgAccent;
      colors.amberText = readableOn(tgAccent, darkMode);
      colors.amberGlow = alpha(tgAccent, darkMode ? 0.25 : 0.22);
      colors.amberClear = alpha(tgAccent, 0);
      colors.amberLine = alpha(tgAccent, 0.45);
      colors.amberTint = alpha(tgAccent, darkMode ? 0.14 : 0.1);
      colors.onAmber = onColor(tgAccent);
      colors.onAmberMuted = mix(tgAccent, onColor(tgAccent), 0.6);
      if (darkMode) {
        const bubble = mix(tgAccent, '#000000', 0.32);
        const ink = onColor(bubble);
        colors.amberSoft = bubble;
        colors.amberSoftText = mix(tgAccent, '#FFFFFF', 0.55);
        colors.onAmberSoft = ink;
        colors.amberSoftInk = ink;
        colors.amberSoftMuted = alpha(ink === '#FFFFFF' ? '#FFFFFF' : '#1A1205', 0.72);
        colors.amberSoftLink = ink === '#FFFFFF' ? OWN_LINK.onDeep : OWN_LINK.onPale;
        colors.amberSoftFill = alpha(ink === '#FFFFFF' ? '#FFFFFF' : '#1A1205', 0.14);
        colors.amberSoftFillStrong = alpha(ink === '#FFFFFF' ? '#FFFFFF' : '#1A1205', 0.2);
        colors.amberSoftTrack = alpha(ink === '#FFFFFF' ? '#FFFFFF' : '#1A1205', 0.35);
      } else {
        colors.amberSoft = mix(tgAccent, '#FFFFFF', 0.8);
        colors.amberSoftText = readableOn(tgAccent, false);
        const ink = mix(tgAccent, '#000000', 0.78);
        colors.onAmberSoft = ink;
        colors.amberSoftInk = mix(tgAccent, '#000000', 0.48);
        colors.amberSoftMuted = mix(tgAccent, '#000000', 0.52);
        colors.amberSoftLink = OWN_LINK.onPale;
        colors.amberSoftFill = alpha(ink, 0.1);
        colors.amberSoftFillStrong = alpha(ink, 0.16);
        colors.amberSoftTrack = alpha(ink, 0.34);
      }
    }
    // Web: the page itself carries the wallpaper (telegramPage), so screens and the conversation are
    // see-through over it. Native draws the wallpaper inside the conversation instead.
    if (Platform.OS === 'web') {
      colors.canvas = 'transparent';
      colors.chat = 'transparent';
    }
  }
  if (look === 'glass') {
    Object.assign(colors, glassTokens(mode));
    // Light glass: a pale accent bubble would melt into the pastel wallpaper, so it is a shade deeper.
    if (mode === 'light' && parseHex(accent)) colors.amberSoft = mix(accent, '#FFFFFF', 0.6);
  }
}

/**
 * Changes the accent everywhere; the app root is keyed by it, like the theme mode.
 * `sync` saves it to the account, so the user's other devices follow (the local copy is only the
 * offline fallback). Pass false when applying a colour that came from the account already.
 */
export async function setAccent(next: string, sync = true) {
  if (!parseHex(next)) return;
  const normalized = next.startsWith('#') ? next.toUpperCase() : `#${next}`.toUpperCase();
  if (look === 'telegram' && sync) {
    tgAccent = normalized;
    paintColors();
    accentListeners.forEach((fn) => fn());
    await setItem(TELEGRAM_ACCENT_KEY, normalized);
    return;
  }
  accent = normalized;
  if (mode === 'dark' || mode === 'light') applyAccentTokens();
  paintColors();
  accentListeners.forEach((fn) => fn());
  await setItem(ACCENT_KEY, accent);
  // Loaded lazily: a static import here would close the theme -> api -> config -> i18n -> theme
  // cycle at module-init time and break the `fonts` export.
  if (sync) void import('./lib/api').then(({ api }) => api.updateMe({ accent }).catch(() => {}));
}

export function useAccent() {
  return useSyncExternalStore(onAccentChange, getAccent, getAccent);
}

let mode: ThemeMode = 'dark';
const listeners = new Set<() => void>();
export const getThemeMode = () => mode;

/**
 * The circle behind a picture-less person's or group's initials. By day the pale see-through tint
 * vanished on a light page and on Telegram's wallpaper (Flock Issues), so there it is a solid pastel
 * with dark letters of the same colour.
 */
export function initialsSkin(color: string): { fill: string; edge: string; ink: string } {
  if (mode === 'dark' || !parseHex(color)) return { fill: `${color}26`, edge: `${color}55`, ink: color };
  return { fill: mix(color, '#FFFFFF', 0.62), edge: mix(color, '#FFFFFF', 0.25), ink: mix(color, '#000000', 0.6) };
}

/**
 * Phones, Telegram by day: the lists lie right on the green wallpaper, where grey text was hard to
 * read (Flock Issues). A milky sheet between them keeps the wallpaper visible and the text clear.
 */
export const listVeil = (): string => (isTelegram() && mode === 'light' ? 'rgba(255, 255, 255, 0.6)' : 'transparent');
export const onThemeChange = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** Swaps every color token; the app root is keyed by the mode so everything re-renders. */
/**
 * Liquid Glass in CSS. The engine's light layers read registered, non-inherited properties, so a
 * change on one element never restyles its children, and the lights fade in and out by transition.
 * Lite presses with a short transform only (compositor work, nothing to paint); Full leaves the
 * transform to the engine's springs.
 */
const PRESSABLE = ['lens', 'tint', 'gem', 'inset'].map((k) => `[style*="--lq: ${k}"]`);
/** The springy curve the CSS-only motion uses: a quick rise and a small overshoot. */
export const LIQUID_EASE = 'cubic-bezier(0.34, 1.56, 0.64, 1)';
const LIQUID_CSS = `
  /* A menu pours out of the point it was opened from: a drop that grows and overshoots a little;
     its rows fade up one after another. Lite only fades and grows a touch. */
  [data-lq-pour='full'] { animation: flock-lq-pour 520ms cubic-bezier(0.22, 1.25, 0.36, 1) both; }
  [data-lq-pour='lite'] { animation: flock-lq-pour-lite 160ms ease-out both; }
  [data-lq-row] { animation: flock-lq-row 300ms cubic-bezier(0.2, 0.7, 0.3, 1) both; }
  @keyframes flock-lq-pour { 0% { opacity: 0; scale: 0.18 0.1; border-radius: 40px; } 30% { opacity: 1; } 100% { opacity: 1; scale: 1; } }
  @keyframes flock-lq-pour-lite { from { opacity: 0; scale: 0.96; } to { opacity: 1; scale: 1; } }
  @keyframes flock-lq-row { from { opacity: 0; translate: 0 6px; } to { opacity: 1; translate: 0 0; } }
  /* A sliding highlight that has turned to clear glass while it travels (useSlidingHighlight): the
     chosen item's label and icon read in their resting colour under it, and snap no colour while it moves. */
  [data-lq-travel] [data-lq-chosen], [data-lq-travel] [data-lq-chosen] * { color: var(--lq-rest) !important; transition: none !important; }
  @media (prefers-reduced-motion: reduce) {
    [data-lq-pour], [data-lq-row] { animation: none; }
    [data-lq-motion] { animation: none !important; transition: none !important; }
  }
  @property --lq-p { syntax: '<number>'; inherits: false; initial-value: 0; }
  @property --lq-c { syntax: '<number>'; inherits: false; initial-value: 0; }
  @property --lq-x { syntax: '<length-percentage>'; inherits: false; initial-value: 50%; }
  @property --lq-y { syntax: '<length-percentage>'; inherits: false; initial-value: 50%; }
  @property --lq-cx { syntax: '<length-percentage>'; inherits: false; initial-value: -999px; }
  @property --lq-cy { syntax: '<length-percentage>'; inherits: false; initial-value: -999px; }
  html[data-lq='full'] [style*="--lq:"] { transition: --lq-p 420ms ease-out, --lq-c 320ms ease-out; }
  html[data-lq='full'] [style*="--lq-p: 1"] { transition: --lq-p 240ms ease-out, --lq-c 320ms ease-out; }
  /* Lite, while the pages slide between tabs: the bars keep their fill but not their blur. Two pages
     moving and fading under blurred bars made the blur redraw on every frame, and mid-range phones
     stuttered on each tab switch (Flock Issues, Galaxy A26). At rest the blur is back. */
  html[data-lq='lite'][data-paging] [style*="--lq:"] { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }
  @media (prefers-reduced-motion: no-preference) {
    html[data-lq='lite'] :is(${PRESSABLE.join(', ')}) { transition: scale 360ms cubic-bezier(0.34, 1.56, 0.64, 1); }
    html[data-lq='lite'] :is(${PRESSABLE.join(', ')}):active { scale: 0.96; transition-duration: 110ms; transition-timing-function: ease-out; }
  }`;

export function applyTheme(next: ThemeMode) {
  mode = next;
  applyAccentTokens();
  paintColors();
  if (Platform.OS === 'web' && typeof document !== 'undefined') {
    document.documentElement.style.colorScheme = next;
    document.body.style.backgroundColor = colors.base;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', colors.base);
    // Scrollbars are styled in public/index.html for the dark theme.
    let sheet = document.getElementById('flock-theme') as HTMLStyleElement | null;
    if (!sheet) {
      sheet = document.createElement('style');
      sheet.id = 'flock-theme';
      document.head.appendChild(sheet);
    }
    // The sideways filter row's bar (public/index.html) reads its colors from these variables.
    const glass = look === 'glass';
    const full = liquidFull();
    if (glass) document.documentElement.dataset.lq = full ? 'full' : 'lite';
    else delete document.documentElement.dataset.lq;
    if (full) startLiquid({ refract: refracts });
    else stopLiquid();
    sheet.textContent = `html, body { background-color: ${colors.base}; }
      ${
        glass
          ? // The wallpaper sits on its own fixed layer: background-attachment: fixed repaints the whole page
            // on every scroll and page change, which phones felt (Flock Issues).
            `body::before { content: ''; position: fixed; inset: 0; z-index: -1; pointer-events: none; background-image: ${wallpaperImage()}; }
            body { background-color: transparent !important; }`
          : ''
      }
      ${look === 'telegram' ? `body { background-image: ${(telegramPage() as { backgroundImage: string }).backgroundImage}; background-size: ${(telegramPage() as { backgroundSize: string }).backgroundSize}; background-repeat: ${(telegramPage() as { backgroundRepeat: string }).backgroundRepeat}; background-attachment: fixed; }` : ''}
      :root { --flock-hscroll: ${colors.textDim}; --flock-hscroll-hover: ${colors.amber}; }
      ::-webkit-scrollbar-thumb { background: ${colors.surfaceHighest}; border-color: ${colors.base}; }
      ${glass ? '::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; } ::-webkit-scrollbar-thumb { border-color: transparent; background-clip: padding-box; }' : ''}
      ${glass ? LIQUID_CSS : ''}
      /* Phone sizes: no page keeps room for a scrollbar, as the chat already doesn't (Flock Issues),
         so every page lines up the same. The chat list's thin bar below still shows while it moves. */
      @media (max-width: 899px) { /* below WIDE_BREAKPOINT */
        * { scrollbar-width: none; }
        *::-webkit-scrollbar { width: 0; height: 0; }
      }
      /* Mobile scrolling lists: ultra-thin overlay scrollbar that disappears when idle and reserves no width. */
      [data-mobile-scroll] { scrollbar-width: none; }
      [data-mobile-scroll]::-webkit-scrollbar { width: 3px; height: 3px; }
      [data-mobile-scroll]::-webkit-scrollbar-thumb { background: transparent; border: 0; border-radius: 3px; }
      [data-mobile-scroll='active']::-webkit-scrollbar-thumb { background: ${colors.textDim}; }
      /* Never drag images as browser ghost previews (avatars, chat photos, shared media). */
      img { -webkit-user-drag: none; user-drag: none; }
      /* Chat thread: the bar is not drawn, and while older messages sit above the viewport the top
         edge fades out, so it reads as "there is more" instead of a hard cut. Not on glass: a mask
         makes Chromium paint the whole scrolled thread as one masked layer, and there the glass
         bubbles above the newest ones lost their see-through look once the chat was scrolled up
         (Flock Issues, Chrome and Brave). Glass floats its header over the thread anyway. */
      [data-chat-scroll] { scrollbar-width: none; -ms-overflow-style: none; }
      [data-chat-scroll]::-webkit-scrollbar { width: 0; height: 0; display: none; }
      /* Avoid rasterizing the inverted thread into a single masked layer on Chromium. */
      /* While a voice message records, nothing scrolls: not the page (the halo reaching past the edge used
         to let it slide sideways) and not the chat under the finger (user report). */
      html[data-recording], html[data-recording] body { overflow: hidden !important; overscroll-behavior: none; }
      html[data-recording] [data-chat-scroll] { overflow: hidden !important; touch-action: none; }
      /* ||Spoilers||, like Telegram: three layers of tiny dots drift over the hidden words (each moves a
         whole number of its own tiles per loop, so it never jumps). A tap scatters the dots outward from the
         middle and fades them while the words fade in. Nothing about the text's size changes on the way: the
         old letter-spacing step pulled Persian letters apart and reflowed the line (user report, RTL). */
      @property --spoiler-a { syntax: '<number>'; inherits: false; initial-value: 1; }
      [data-spoiler] {
        border-radius: 4px; -webkit-box-decoration-break: clone; box-decoration-break: clone;
        --spoiler-dot: 255,255,255; --spoiler-k: 1;
      }
      [data-spoiler$='dark'] { --spoiler-dot: 0,0,0; --spoiler-k: 0.85; }
      [data-spoiler='light'], [data-spoiler='dark'], [data-spoiler^='open'] {
        background-image: radial-gradient(circle, rgba(var(--spoiler-dot), calc(0.8 * var(--spoiler-k) * var(--spoiler-a))) 0 0.6px, transparent 0.95px),
          radial-gradient(circle, rgba(var(--spoiler-dot), calc(0.55 * var(--spoiler-k) * var(--spoiler-a))) 0 0.55px, transparent 0.9px),
          radial-gradient(circle, rgba(var(--spoiler-dot), calc(0.4 * var(--spoiler-k) * var(--spoiler-a))) 0 0.75px, transparent 1.1px);
        background-size: 4px 4px, 6px 6px, 9px 9px;
      }
      [data-spoiler='light'], [data-spoiler='dark'] {
        color: transparent !important; cursor: pointer; user-select: none; -webkit-user-select: none;
        animation: flock-spoiler 3.2s linear infinite;
      }
      [data-spoiler='light'] *, [data-spoiler='dark'] * {
        color: transparent !important; text-decoration-color: transparent !important; background: transparent !important;
      }
      [data-spoiler^='open'] {
        --spoiler-a: 0; background-position: center;
        animation: flock-spoiler-open 520ms cubic-bezier(0.2, 0.7, 0.3, 1) both;
      }
      /* Panels and bars that open in place (reply bar, attachment card, formatting bar, emoji panels) come in
         with a short fade and a 6px rise instead of snapping into view (user request: no stiff movement).
         data-appear='down' is for panels that open downward. */
      [data-appear] { animation: flock-appear 180ms cubic-bezier(0.2, 0.7, 0.3, 1) both; }
      [data-appear='down'] { animation-name: flock-appear-down; }
      /* Inside a scrolling box a rise overflows it for a moment (a scrollbar flashed and the box narrowed). */
      [data-appear='fade'] { animation-name: flock-fade; }
      /* A dialog that opens over a scrim (the chat preview): it grows a touch from the middle as it fades in. */
      [data-appear='pop'] { animation: flock-pop 220ms cubic-bezier(0.2, 0.9, 0.3, 1.1) both; }
      /* A sideways row held with the mouse (the chat filters): open hand, then closed while dragging. */
      [data-hdrag='grab'], [data-hdrag='grab'] * { cursor: grab !important; }
      [data-hdrag='grabbing'], [data-hdrag='grabbing'] * { cursor: grabbing !important; }
      /* A link is tinted like other messengers and only underlines while the pointer is on it. */
      [data-flock-link] { text-decoration: none !important; }
      /* A label hides that it is a link, so it keeps a faint line, full under the pointer (Flock Issues). */
      [data-flock-link='label'] { text-decoration: underline !important; text-decoration-color: color-mix(in srgb, currentColor 45%, transparent) !important; text-underline-offset: 3px; }
      [data-flock-link]:hover { text-decoration: underline !important; text-decoration-color: currentColor !important; }
      @keyframes flock-fade { from { opacity: 0; } to { opacity: 1; } }
      @keyframes flock-pop { from { opacity: 0; transform: scale(0.92); } to { opacity: 1; transform: none; } }
      @keyframes flock-appear { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
      @keyframes flock-appear-down { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
      [data-menu-pop='in'] { animation: flock-menu-in 260ms cubic-bezier(0.2, 0.9, 0.25, 1) both; }
      [data-menu-pop='out'] { animation: flock-menu-out 150ms ease-out both; }
      @keyframes flock-menu-in { from { opacity: 0; scale: 0.82; } 55% { opacity: 1; } to { opacity: 1; scale: 1; } }
      @keyframes flock-menu-out { from { opacity: 1; scale: 1; } to { opacity: 0; scale: 0.94; } }
      /* Persian: an empty field waits for Persian, so its hint starts on the right (Flock Issues); what is
         typed keeps the side of its own language. Not where the hint is an address or a colour code. */
      html[dir='rtl'] :is(input, textarea):placeholder-shown:not([placeholder^='http'], [placeholder^='#']) { direction: rtl; text-align: right; }
      @media (prefers-reduced-motion: reduce) { [data-appear], [data-menu-pop] { animation: none; } }
      @keyframes flock-spoiler {
        from { background-position: 0 0, 2px 3px, 5px 1px; }
        to { background-position: 8px -12px, -10px 9px, 14px 19px; }
      }
      @keyframes flock-spoiler-open {
        from { --spoiler-a: 1; color: transparent; background-size: 4px 4px, 6px 6px, 9px 9px; }
        35% { --spoiler-a: 0.8; }
        to { --spoiler-a: 0; background-size: 15px 15px, 23px 23px, 34px 34px; }
      }
      @media (prefers-reduced-motion: reduce) {
        [data-spoiler='light'], [data-spoiler='dark'], [data-spoiler^='open'] { animation: none; }
      }
      /* The message box: no bar either, and whichever edge has more text beyond it fades out. */
      [data-composer-input] { scrollbar-width: none; -ms-overflow-style: none; }
      [data-composer-input]::-webkit-scrollbar { width: 0; height: 0; display: none; }
      [data-composer-input][data-more='top'] {
        -webkit-mask-image: linear-gradient(to bottom, transparent 4px, #000 22px);
        mask-image: linear-gradient(to bottom, transparent 4px, #000 22px);
      }
      [data-composer-input][data-more='bottom'] {
        -webkit-mask-image: linear-gradient(to top, transparent 4px, #000 22px);
        mask-image: linear-gradient(to top, transparent 4px, #000 22px);
      }
      [data-composer-input][data-more='both'] {
        -webkit-mask-image: linear-gradient(to bottom, transparent 4px, #000 22px, #000 calc(100% - 22px), transparent calc(100% - 4px));
        mask-image: linear-gradient(to bottom, transparent 4px, #000 22px, #000 calc(100% - 22px), transparent calc(100% - 4px));
      }`;
  }
  listeners.forEach((fn) => fn());
}

/** What the user picked in Settings; 'system' follows the device. */
export type ThemePreference = ThemeMode | 'system';
const THEME_KEY = 'flock.theme';
let preference: ThemePreference = 'dark';
const resolve = (p: ThemePreference): ThemeMode => (p === 'system' ? (Appearance.getColorScheme() === 'light' ? 'light' : 'dark') : p);
export const getThemePreference = () => preference;

export async function loadTheme() {
  const saved = (await getItem(THEME_KEY)) as ThemePreference | null;
  if (saved === 'dark' || saved === 'light' || saved === 'system') preference = saved;
  const savedAccent = await getItem(ACCENT_KEY);
  if (savedAccent && /^#?[0-9a-f]{6}$/i.test(savedAccent.trim())) {
    accent = savedAccent.trim().startsWith('#') ? savedAccent.trim().toUpperCase() : `#${savedAccent.trim()}`.toUpperCase();
  }
  const savedTgAccent = await getItem(TELEGRAM_ACCENT_KEY);
  if (savedTgAccent && /^#?[0-9a-f]{6}$/i.test(savedTgAccent.trim())) {
    tgAccent = savedTgAccent.trim().startsWith('#') ? savedTgAccent.trim().toUpperCase() : `#${savedTgAccent.trim()}`.toUpperCase();
  }
  const savedStyle = await getItem(STYLE_KEY);
  if (savedStyle === 'classic' || savedStyle === 'glass' || savedStyle === 'telegram') look = savedStyle;
  // PR #5 stored Flock as 'flock'.
  else if (savedStyle === 'flock') look = 'classic';
  userSolid = (await getItem(SOLID_KEY)) === '1';
  ignoreSystem = (await getItem(IGNORE_SYSTEM_KEY)) === '1';
  const savedQuality = await getItem(GLASS_QUALITY_KEY);
  glassQuality = savedQuality === 'lite' || savedQuality === 'full' ? savedQuality : defaultGlassQuality();
  const savedOpacity = Number(await getItem(GLASS_OPACITY_KEY));
  if (Number.isFinite(savedOpacity) && savedOpacity >= 0.25 && savedOpacity <= 0.9) glassOpacity = savedOpacity;
  // The system's own "reduce transparency" (macOS, iOS, Windows' transparency effects off) wins too.
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.matchMedia) {
    const query = window.matchMedia('(prefers-reduced-transparency: reduce)');
    systemSolid = query.matches;
    query.addEventListener?.('change', (e) => {
      systemSolid = e.matches;
      if (look !== 'glass') return;
      applyTheme(mode);
      lookListeners.forEach((fn) => fn());
    });
  }
  applyTheme(resolve(preference));
  Appearance.addChangeListener(() => {
    if (preference === 'system') applyTheme(resolve('system'));
  });
}

export async function setThemePreference(next: ThemePreference) {
  preference = next;
  applyTheme(resolve(next));
  listeners.forEach((fn) => fn());
  await setItem(THEME_KEY, next);
}

/** Re-renders on theme changes; the app root is keyed by the mode. */
export function useThemeMode() {
  return useSyncExternalStore(onThemeChange, getThemeMode, getThemeMode);
}

export const radius = { sm: 4, md: 8, lg: 16, xl: 24, pill: 9999 } as const;
/** Radius of a shape inset `gap` px inside a rounded container, so both curves share one center. */
export const nestedRadius = (outer: number, gap: number) => Math.max(0, outer - gap);
/** Spread on a View that opens in place: a short fade-and-rise on the web (styled above). */
export const appear = { dataSet: { appear: 'up' } } as object;
/** The same without the rise, for content that opens inside a scrolling box. */
export const fadeIn = { dataSet: { appear: 'fade' } } as object;
export const space = { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 } as const;

// On web the browser falls back per glyph, so Persian inside English UI (messages, names, the
// composer) is drawn in Vazirmatn instead of the system's Arabic font. The value is a CSS
// font-family list: comma-separated, family names are plain identifiers (no spaces, so no quotes
// needed), and a generic family ends it. Native takes a single family name, so it stays as is.
const withFa = (latin: string, fa: string) => (Platform.OS === 'web' ? `${latin}, ${fa}, sans-serif` : latin);

export const fonts = {
  regular: withFa('Inter_400Regular', 'Vazirmatn_400Regular'),
  medium: withFa('Inter_500Medium', 'Vazirmatn_500Medium'),
  semibold: withFa('Inter_600SemiBold', 'Vazirmatn_600SemiBold'),
  bold: withFa('Inter_700Bold', 'Vazirmatn_700Bold'),
};

export const type = {
  display: { fontFamily: fonts.bold, fontSize: 44, lineHeight: 52, letterSpacing: -0.9 },
  headline: { fontFamily: fonts.semibold, fontSize: 28, lineHeight: 34, letterSpacing: -0.4 },
  headlineSm: { fontFamily: fonts.semibold, fontSize: 20, lineHeight: 28 },
  bodyLg: { fontFamily: fonts.regular, fontSize: 16, lineHeight: 24 },
  body: { fontFamily: fonts.regular, fontSize: 14, lineHeight: 20 },
  bodySm: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 16 },
  labelLg: { fontFamily: fonts.semibold, fontSize: 14, lineHeight: 20 },
  label: { fontFamily: fonts.semibold, fontSize: 12, lineHeight: 16, letterSpacing: 0.24 },
  labelSm: { fontFamily: fonts.medium, fontSize: 11, lineHeight: 14, letterSpacing: 0.33 },
  overline: { fontFamily: fonts.semibold, fontSize: 12, lineHeight: 16, letterSpacing: 1.2 },
} as const;

export type TypeVariant = keyof typeof type;

/**
 * Liquid Glass on phones: the tab bar floats over the page (the page runs on under it), so a tab's
 * scrolling list ends with this much room to clear it. Zero everywhere else.
 */
export function tabBarRoom(): number {
  if (Dimensions.get('window').width >= WIDE_BREAKPOINT) return 0;
  return look === 'glass' ? 96 : look === 'telegram' ? 80 : 0;
}

/** The phone tab bar's size: Telegram's slimmer dock (smaller icons and labels, as wide as the folders' row), or the regular one. */
export const tabBarSize = () =>
  look === 'telegram' ? { icon: 22, label: 11, labelLine: 13, pad: 4, itemPad: 4, gap: 2, side: 16 } : { icon: 24, label: 12, labelLine: 16, pad: 5, itemPad: 6, gap: 4, side: 14 };

/** Width at which the app switches to the desktop 3-column layout. */
export const WIDE_BREAKPOINT = 900;
