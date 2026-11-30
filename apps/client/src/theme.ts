import { useSyncExternalStore } from 'react';
import { Appearance, Platform } from 'react-native';

import { getItem, setItem } from './lib/storage';

// Design tokens from the Stitch "Synchronous Flight" design system: the original dark palette and
// a light counterpart with the same roles. `colors` is swapped in place when the theme changes and
// the app root remounts (see ThemedApp in app/_layout.tsx), so components just read `colors.x`.
// 2026-11-19: tones refreshed from Stitch's "Obsidian Kinetic" pass (same roles, deeper indigo slates).
const dark = {
  canvas: '#0A0D14', // L0 canvas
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
  amberSoftLink: '#5A3A00',
  /** Fills and tracks drawn on your own bubbles (quote box, play button, waveform rest). */
  amberSoftFill: 'rgba(61, 38, 0, 0.10)',
  amberSoftFillStrong: 'rgba(61, 38, 0, 0.14)',
  amberSoftTrack: 'rgba(61, 38, 0, 0.32)',

  online: '#10B981',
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
  textDim: '#8390A3',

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
  amberSoftLink: '#5A3A00',
  amberSoftFill: 'rgba(61, 38, 0, 0.10)',
  amberSoftFillStrong: 'rgba(61, 38, 0, 0.14)',
  amberSoftTrack: 'rgba(61, 38, 0, 0.32)',

  online: '#059669',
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

// ---------- theme style: Flock or Telegram ----------
// A theme is a palette, not a second design system: it repaints the same tokens every screen
// already reads, so no component has to know which look is on. Flock is the app's own palette.
// Telegram is the palette of Telegram's open-source desktop client (colors.tdesktop-palette and
// its day counterpart, at their published values): white chrome and green outgoing bubbles, or
// #17212B chrome and navy bubbles over the #0E1621 conversation. The light/dark mode stays the
// user's choice; the theme only decides what the tokens are made of.

export type ThemeStyle = 'flock' | 'telegram';
const STYLE_KEY = 'flock.style';
let style: ThemeStyle = 'flock';
const styleListeners = new Set<() => void>();
export const getThemeStyle = () => style;
const onStyleChange = (fn: () => void) => {
  styleListeners.add(fn);
  return () => void styleListeners.delete(fn);
};

/**
 * Telegram's day and night palettes. The accent family is Telegram's blue; your own bubbles take
 * its green (day) or navy (night) fill, with the green timestamps Telegram draws on them.
 */
const TELEGRAM: Record<ThemeMode, Partial<Palette>> = {
  light: {
    canvas: '#FFFFFF',
    chat: '#E6EBEE',
    chatInk: 'rgba(0, 0, 0, 0.055)',
    rail: '#FFFFFF',
    surface: '#FFFFFF',
    surfaceHigh: '#F1F2F4',
    surfaceHighest: '#E3E7EA',
    border: '#E4E4E5',
    hairline: 'rgba(0, 0, 0, 0.07)',
    hover: 'rgba(0, 0, 0, 0.045)',
    bar: '#FFFFFF',
    barDeep: '#FFFFFF',
    glass: 'rgba(255, 255, 255, 0.9)',
    panel: '#FFFFFF',
    scrim: 'rgba(0, 0, 0, 0.3)',
    bubble: '#FFFFFF',

    text: '#000000',
    textMuted: '#707579',
    textDim: '#A2ACB4',

    amber: '#3390EC',
    amberText: '#168ACD',
    amberGlow: 'rgba(51, 144, 236, 0.22)',
    amberClear: 'rgba(51, 144, 236, 0)',
    amberLine: 'rgba(51, 144, 236, 0.45)',
    amberTint: 'rgba(51, 144, 236, 0.1)',
    amberSoft: '#EFFDDE',
    amberSoftText: '#168ACD',
    onAmber: '#FFFFFF',
    onAmberMuted: 'rgba(255, 255, 255, 0.85)',
    onAmberSoft: '#000000',
    amberSoftInk: '#3E8E41',
    amberSoftMuted: '#4FAE4E',
    amberSoftLink: '#3E8E41',
    amberSoftFill: 'rgba(0, 0, 0, 0.06)',
    amberSoftFillStrong: 'rgba(0, 0, 0, 0.1)',
    amberSoftTrack: 'rgba(0, 0, 0, 0.24)',
  },
  dark: {
    canvas: '#17212B',
    chat: '#0E1621',
    chatInk: 'rgba(255, 255, 255, 0.05)',
    rail: '#17212B',
    surface: '#1B2733',
    surfaceHigh: '#232E3C',
    surfaceHighest: '#2B3A4A',
    border: '#101921',
    hairline: 'rgba(255, 255, 255, 0.06)',
    hover: 'rgba(35, 46, 60, 0.7)',
    bar: '#17212B',
    barDeep: '#17212B',
    glass: 'rgba(23, 33, 43, 0.85)',
    panel: '#17212B',
    scrim: 'rgba(0, 0, 0, 0.6)',
    bubble: '#182533',

    text: '#F5F5F5',
    textMuted: '#708499',
    textDim: '#5C6C7B',

    amber: '#5288C1',
    amberText: '#6AB3F3',
    amberGlow: 'rgba(82, 136, 193, 0.25)',
    amberClear: 'rgba(82, 136, 193, 0)',
    amberLine: 'rgba(82, 136, 193, 0.45)',
    amberTint: 'rgba(82, 136, 193, 0.16)',
    amberSoft: '#2B5278',
    amberSoftText: '#7FB8E8',
    onAmber: '#FFFFFF',
    onAmberMuted: 'rgba(255, 255, 255, 0.8)',
    onAmberSoft: '#FFFFFF',
    amberSoftInk: '#A9C9E8',
    amberSoftMuted: '#7FA8CE',
    amberSoftLink: '#C7DDF2',
    amberSoftFill: 'rgba(255, 255, 255, 0.08)',
    amberSoftFillStrong: 'rgba(255, 255, 255, 0.14)',
    amberSoftTrack: 'rgba(255, 255, 255, 0.26)',
  },
};

/**
 * What a theme decides about the conversation besides its colors: its bubble shape, whether its
 * wallpaper is drawn, and whether the chrome is a flat bar (Telegram) or cards (Flock). Components
 * read this at render; the app root is remounted on a switch, so it is always current.
 */
export type ChatSkin = {
  /** Corner of a message bubble. */
  bubble: number;
  /** The speaker-side bottom corner of the last bubble of a run (Telegram's pinched corner). */
  bubbleCorner: number;
  /** The corners facing another bubble of the same run. */
  bubbleGrouped: number;
  /** The theme's doodle wallpaper (see components/chat-wallpaper.tsx). */
  wallpaper: 'plain' | 'doodles';
  /** Flat bars and pills with a round send button, instead of Flock's cards and rounded squares. */
  chrome: 'cards' | 'flat';
  /** Time, pin and ticks live inside the bubble, at its bottom end, like Telegram's. */
  metaInBubble: boolean;
};

const SKINS: Record<ThemeStyle, ChatSkin> = {
  flock: { bubble: 16, bubbleCorner: 4, bubbleGrouped: 4, wallpaper: 'plain', chrome: 'cards', metaInBubble: false },
  telegram: { bubble: 12, bubbleCorner: 2, bubbleGrouped: 6, wallpaper: 'doodles', chrome: 'flat', metaInBubble: true },
};

/** The conversation shape and chrome of the theme in use. */
export const chatSkin = (): ChatSkin => SKINS[style];

/** What a theme paints for a mode, without switching to it: the Settings previews. */
export function paletteFor(theme: ThemeStyle, m: ThemeMode = mode): Palette {
  return theme === 'telegram' ? { ...PALETTES[m], ...TELEGRAM[m] } : PALETTES[m];
}

/** Re-renders when the theme style changes (the app root is keyed by it). */
export function useThemeStyle() {
  return useSyncExternalStore(onStyleChange, getThemeStyle, getThemeStyle);
}

/** Switches the theme; the app root remounts, like the light/dark switch. Per device. */
export async function setThemeStyle(next: ThemeStyle) {
  if (next === style) return;
  style = next;
  applyTheme(mode);
  styleListeners.forEach((fn) => fn());
  await setItem(STYLE_KEY, next);
}

// ---------- accent color ----------
// The user picks an accent in Settings; every amber token is derived from it so the whole UI
// (buttons, badges, call glow, selected states) follows the same color. Defaults match the design.

export const DEFAULT_ACCENT = '#FFB84D';
const ACCENT_KEY = 'flock.accent';
let accent = DEFAULT_ACCENT;
const accentListeners = new Set<() => void>();
export const getAccent = () => accent;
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
const mix = (hex: string, other: string, amount: number): string => {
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
  p.amberSoftLink = mix(accent, '#000000', 0.68);
  p.amberSoftFill = alpha(ink, 0.1);
  p.amberSoftFillStrong = alpha(ink, 0.14);
  p.amberSoftTrack = alpha(ink, 0.32);
}

function paintColors() {
  Object.assign(colors, PALETTES[mode]);
  if (style === 'telegram') Object.assign(colors, TELEGRAM[mode]);
}

/**
 * Changes the accent everywhere; the app root is keyed by it, like the theme mode.
 * `sync` saves it to the account, so the user's other devices follow (the local copy is only the
 * offline fallback). Pass false when applying a colour that came from the account already.
 */
export async function setAccent(next: string, sync = true) {
  if (!parseHex(next)) return;
  accent = next.startsWith('#') ? next.toUpperCase() : `#${next}`.toUpperCase();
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
export const onThemeChange = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** Swaps every color token; the app root is keyed by the mode so everything re-renders. */
export function applyTheme(next: ThemeMode) {
  mode = next;
  applyAccentTokens();
  paintColors();
  if (Platform.OS === 'web' && typeof document !== 'undefined') {
    document.documentElement.style.colorScheme = next;
    document.body.style.backgroundColor = colors.canvas;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', colors.canvas);
    // Scrollbars are styled in public/index.html for the dark theme.
    let sheet = document.getElementById('flock-theme') as HTMLStyleElement | null;
    if (!sheet) {
      sheet = document.createElement('style');
      sheet.id = 'flock-theme';
      document.head.appendChild(sheet);
    }
    // The sideways filter row's bar (public/index.html) reads its colors from these variables.
    sheet.textContent = `html, body { background-color: ${colors.canvas}; }
      :root { --flock-hscroll: ${colors.textDim}; --flock-hscroll-hover: ${colors.amber}; }
      ::-webkit-scrollbar-thumb { background: ${colors.surfaceHighest}; border-color: ${colors.canvas}; }
      /* Chat thread: the bar is not drawn, and while older messages sit above the viewport the top
         edge fades out, so it reads as "there is more" instead of a hard cut. */
      [data-chat-scroll] { scrollbar-width: none; -ms-overflow-style: none; }
      [data-chat-scroll]::-webkit-scrollbar { width: 0; height: 0; display: none; }
      [data-chat-scroll][data-scrolled='1'] {
        -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 18px);
        mask-image: linear-gradient(to bottom, transparent 0, #000 18px);
      }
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
      /* A sideways row held with the mouse (the chat filters): open hand, then closed while dragging. */
      [data-hdrag='grab'], [data-hdrag='grab'] * { cursor: grab !important; }
      [data-hdrag='grabbing'], [data-hdrag='grabbing'] * { cursor: grabbing !important; }
      @keyframes flock-fade { from { opacity: 0; } to { opacity: 1; } }
      @keyframes flock-appear { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
      @keyframes flock-appear-down { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
      @media (prefers-reduced-motion: reduce) { [data-appear] { animation: none; } }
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
  const savedStyle = await getItem(STYLE_KEY);
  if (savedStyle === 'flock' || savedStyle === 'telegram') style = savedStyle;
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

/** Width at which the app switches to the desktop 3-column layout. */
export const WIDE_BREAKPOINT = 900;
