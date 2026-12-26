import { getLocales } from 'expo-localization';
import { useSyncExternalStore } from 'react';

import { fonts, type } from '@/theme';
import { brandText } from './brand';
import { getItem, setItem } from './storage';

export type Lang = 'en' | 'fa';
export const LANGUAGES: { code: Lang; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'fa', label: 'فارسی' },
];

const LANG_KEY = 'flock.lang';

/**
 * English source text is the key, so untranslated strings fall back to English.
 * Placeholders use {name} and are filled from t()'s params.
 */
// Persian strings live in their own chunk (i18n.fa.ts) and load only when Persian is used.
const dictionaries: Record<Lang, Record<string, string>> = { en: {}, fa: {} };

let faLoading: Promise<void> | null = null;
function loadFa() {
  if (!faLoading) {
    faLoading = import('./i18n.fa').then(
      (m) => {
        Object.assign(dictionaries.fa, m.fa);
      },
      () => {
        faLoading = null;
      },
    );
  }
  return faLoading;
}

// ---------- current language ----------

function deviceLang(): Lang {
  try {
    return getLocales()[0]?.languageCode === 'fa' ? 'fa' : 'en';
  } catch {
    return 'en';
  }
}

let current: Lang = deviceLang();
const listeners = new Set<() => void>();

export const getLang = () => current;
export const isRTL = () => current === 'fa';
export const locale = () => (current === 'fa' ? 'fa-IR' : 'en-US');

export function t(key: string, params?: Record<string, string | number>) {
  let s = brandText(dictionaries[current][key] ?? key);
  if (params) for (const [k, v] of Object.entries(params)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}

/** Localized digits for counts and badges. */
export const num = (n: number) => n.toLocaleString(locale());

// Persian text uses Vazirmatn (which also covers Latin); English keeps Inter.
const LATIN_FONTS = { ...fonts };
const FA_FONTS = {
  regular: 'Vazirmatn_400Regular',
  medium: 'Vazirmatn_500Medium',
  semibold: 'Vazirmatn_600SemiBold',
  bold: 'Vazirmatn_700Bold',
} as const;
const LATIN_TYPE = Object.fromEntries(Object.entries(type).map(([k, v]) => [k, { fontFamily: v.fontFamily as string, letterSpacing: (v as { letterSpacing?: number }).letterSpacing }]));

function applyFonts(lang: Lang) {
  const map = lang === 'fa' ? FA_FONTS : LATIN_FONTS;
  Object.assign(fonts as Record<string, string>, map);
  for (const [k, v] of Object.entries(type)) {
    const latin = LATIN_TYPE[k]!;
    const weight = (Object.keys(LATIN_FONTS) as (keyof typeof LATIN_FONTS)[]).find((w) => LATIN_FONTS[w] === latin.fontFamily) ?? 'regular';
    const style = v as { fontFamily: string; letterSpacing?: number };
    style.fontFamily = map[weight];
    // Letter-spacing breaks Persian's joined letters.
    style.letterSpacing = lang === 'fa' ? 0 : latin.letterSpacing;
  }
}

function applyDocument(lang: Lang) {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'fa' ? 'rtl' : 'ltr';
}

applyFonts(current);
applyDocument(current);

/** Loads the saved language (call once before first render). */
export async function loadLang() {
  const saved = (await getItem(LANG_KEY)) as Lang | null;
  const lang = saved === 'en' || saved === 'fa' ? saved : current;
  if (lang === 'fa') await loadFa();
  setLangState(lang);
}

function setLangState(lang: Lang) {
  const same = lang === current;
  current = lang;
  if (!same) {
    applyFonts(lang);
    applyDocument(lang);
  }
  // Also tell listeners when only the Persian dictionary just arrived on a Persian device.
  if (!same || lang === 'fa') listeners.forEach((fn) => fn());
}

export async function setLang(lang: Lang) {
  if (lang === 'fa') await loadFa();
  setLangState(lang);
  await setItem(LANG_KEY, lang);
}

/** Re-renders when the language changes (the app root remounts on change). */
export function useLang() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getLang,
    getLang,
  );
}
