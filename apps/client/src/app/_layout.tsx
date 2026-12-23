import Feather from '@expo/vector-icons/Feather';
// One module per weight: the package index would also bundle every other weight and a list of
// Google-hosted font URLs. Everything here is a local file served by Flock itself.
import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold';
import { Vazirmatn_400Regular } from '@expo-google-fonts/vazirmatn/400Regular';
import { Vazirmatn_500Medium } from '@expo-google-fonts/vazirmatn/500Medium';
import { Vazirmatn_600SemiBold } from '@expo-google-fonts/vazirmatn/600SemiBold';
import { Vazirmatn_700Bold } from '@expo-google-fonts/vazirmatn/700Bold';
import { useFonts } from 'expo-font';
import { DarkTheme, DefaultTheme, router, Stack, ThemeProvider, usePathname } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform, StyleSheet, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { CallOverlay } from '@/components/call-overlay';
import { ConfirmDialogHost } from '@/components/confirm-dialog';
import { VoiceSession } from '@/components/voice-bar';
import { api } from '@/lib/api';
import { setBranding, useBranding } from '@/lib/brand';
import { loadServerUrl } from '@/lib/config';
import { loadLang, useLang } from '@/lib/i18n';
import { installMiddleScroll } from '@/lib/middle-scroll';
import { loadNoisePreference } from '@/lib/noise';
import { appRevealed, coverGone, coverShown, FADE_MS, setSnapshotTarget, useRemountCover } from '@/lib/settings-scroll';
import { CallProvider } from '@/state/calls';
import { AuthProvider, useAuth } from '@/state/auth';
import { loadChatPrefs } from '@/lib/chat-prefs';
import { colors, loadTheme, pageStyle, useAccent, useThemeMode, useThemeStyleKey } from '@/theme';

SplashScreen.preventAutoHideAsync().catch(() => {});

function navigationTheme(mode: 'dark' | 'light') {
  const base = mode === 'light' ? DefaultTheme : DarkTheme;
  return {
    ...base,
    colors: { ...base.colors, background: colors.canvas, card: colors.rail, primary: colors.amber, text: colors.text, border: colors.surfaceHigh },
  };
}

/**
 * The app root is re-keyed when the theme, accent, language or app name changes (see LocalizedApp),
 * which remounts the navigator. This keeps the current route outside React so the fresh navigator
 * can put the user back on the same screen instead of dropping them on Chats.
 */
let currentPath = '/';

function PathTracker() {
  const pathname = usePathname();
  useEffect(() => {
    currentPath = pathname;
  }, [pathname]);
  return null;
}

function RootStack() {
  const { ready, user } = useAuth();
  // Captured once on mount: the fresh navigator lands on the root immediately after mounting, so
  // reading the module value again on later renders would lose the screen the user came from.
  const restoreTo = useRef(currentPath);
  // A font that fails to load (a browser rejecting the file) must not leave the app blank: go on
  // with the system font instead.
  const [fontsReady, fontError] = useFonts({
    // The icon font loads with the text fonts, so no icon pops in late the first time it appears.
    ...Feather.font,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    Vazirmatn_400Regular,
    Vazirmatn_500Medium,
    Vazirmatn_600SemiBold,
    Vazirmatn_700Bold,
  });
  const fontsLoaded = fontsReady || !!fontError;

  useEffect(() => {
    if (ready && fontsLoaded) SplashScreen.hideAsync().catch(() => {});
  }, [ready, fontsLoaded]);

  // A re-keyed navigator starts on its initial route; return to the screen the user was on.
  // Runs once per mount only: later navigations must not be hijacked by the captured route.
  const restored = useRef(false);
  // While the fresh navigator is still on its initial route it stays invisible, so changing the
  // accent/theme never flashes Chats before returning to the screen the user was on.
  const [shown, setShown] = useState(() => !currentPath || currentPath === '/');
  useEffect(() => {
    if (!ready || !fontsLoaded || restored.current) return;
    restored.current = true;
    if (!restoreTo.current || restoreTo.current === '/') {
      appRevealed(false);
      return;
    }
    let reveal: ReturnType<typeof setTimeout> | undefined;
    // Give the fresh navigator a tick to finish mounting, then go back to the captured route.
    const timer = setTimeout(() => {
      try {
        // A settings page goes back on top of the list, so Back still leads there after a repaint.
        const section = restoreTo.current.startsWith('/settings/');
        router.replace((section ? '/settings' : restoreTo.current) as never);
        if (section) router.push(restoreTo.current as never);
      } catch {
        // The navigator can briefly be unavailable while it mounts; the user stays on the root.
      }
      reveal = setTimeout(() => {
        setShown(true);
        appRevealed(restoreTo.current === '/settings' || restoreTo.current.startsWith('/settings/'));
      }, 40);
    }, 60);
    return () => {
      clearTimeout(timer);
      clearTimeout(reveal);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount/reset only
  }, [ready, fontsLoaded]);

  if (!ready || !fontsLoaded) return null;

  return (
    <View style={{ flex: 1, opacity: shown ? 1 : 0 }}>
      <Stack screenOptions={{ headerShown: false, contentStyle: pageStyle() }}>
        <Stack.Protected guard={!!user && !user.mustChangePassword}>
          <Stack.Screen name="(app)" />
        </Stack.Protected>
        <Stack.Protected guard={!!user?.mustChangePassword}>
          <Stack.Screen name="change-password" />
        </Stack.Protected>
        <Stack.Protected guard={!user}>
          <Stack.Screen name="login" />
          <Stack.Screen name="register" />
        </Stack.Protected>
        {/* Meeting links open with or without an account. */}
        <Stack.Screen name="meet/[code]" />
      {/* Invite links need an account; the page asks signed-out people to sign in first. */}
      <Stack.Screen name="join/[code]" />
      </Stack>
    </View>
  );
}

/**
 * Phones: the picture of the screen taken just before a theme, accent or language change, held over
 * the app while it repaints underneath and then faded into the new look (the web fades a copy of the
 * page the same way).
 */
function RemountCover() {
  const { uri, fading } = useRemountCover();
  const [opacity] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (!uri) return;
    if (!fading) {
      opacity.setValue(1);
      return;
    }
    let cancelled = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((still) => {
      if (cancelled) return;
      if (still) return coverGone();
      Animated.timing(opacity, { toValue: 0, duration: FADE_MS, easing: Easing.bezier(0.4, 0, 0.2, 1), useNativeDriver: true }).start(() => coverGone());
    });
    return () => {
      cancelled = true;
    };
  }, [uri, fading, opacity]);
  if (Platform.OS === 'web' || !uri) return null;
  return (
    <Animated.Image
      source={{ uri }}
      onLoad={coverShown}
      fadeDuration={0}
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { opacity }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}

/**
 * Language-dependent UI. Keyed by language so a switch re-renders every screen
 * (and flips layout direction) without touching the session or an ongoing call.
 */
function LocalizedApp() {
  const lang = useLang();
  const mode = useThemeMode();
  const accent = useAccent();
  const look = useThemeStyleKey();
  const brand = useBranding();
  // Derived from `lang` (not isRTL()) so the React Compiler sees the dependency.
  const dir = lang === 'fa' ? 'rtl' : 'ltr';
  useEffect(() => {
    if (typeof document !== 'undefined') document.title = brand.appName;
  }, [brand.appName]);
  const snapshotRef = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => setSnapshotTarget(snapshotRef), []);
  return (
    // Native layout flips via Yoga's `direction`; react-native-web needs the HTML `dir` attribute.
    // Keyed by theme, language, accent and app name too: colors and copy are read at render, so a
    // change repaints (and re-translates) every screen.
    <ThemeProvider value={navigationTheme(mode)}>
      <StatusBar style={mode === 'light' ? 'dark' : 'light'} />
      {/* Not keyed: the box a phone takes its picture of before a theme change (see RemountCover). */}
      <View ref={snapshotRef} collapsable={false} style={{ flex: 1 }}>
        <View key={`${lang}-${mode}-${accent}-${look}-${brand.appName}`} {...({ dir } as object)} style={[{ flex: 1, direction: dir }, pageStyle()]}>
          <PathTracker />
          <RootStack />
          <CallOverlay />
          <VoiceSession />
          <ConfirmDialogHost />
        </View>
      </View>
      <RemountCover />
    </ThemeProvider>
  );
}

export default function RootLayout() {
  const [langReady, setLangReady] = useState(false);
  useEffect(() => {
    Promise.all([loadLang(), loadNoisePreference(), loadTheme(), loadChatPrefs()]).finally(() => setLangReady(true));
  }, []);
  // Middle-click scrolling like the browser's own, also in a chat's upside-down list (Flock Issues).
  useEffect(() => (Platform.OS === 'web' ? installMiddleScroll() : undefined), []);
  // Prevent browser ghost-dragging of <img> elements (avatars, chat photos, shared media).
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const onDragStart = (event: DragEvent) => {
      if ((event.target as HTMLElement | null)?.tagName === 'IMG') event.preventDefault();
    };
    document.addEventListener('dragstart', onDragStart);
    return () => document.removeEventListener('dragstart', onDragStart);
  }, []);
  // Public brand settings (app name, repository link, server version). The saved server URL is
  // resolved first so installed apps ask the right server; web uses its own origin.
  useEffect(() => {
    (async () => {
      await loadServerUrl();
      type BrandingResponse = { appName?: string; repoUrl?: string; showRepoLinks?: boolean; version?: string | null };
      const load = (api as unknown as { branding?: () => Promise<BrandingResponse> }).branding;
      try {
        const info = await load?.();
        if (info) setBranding(info);
      } catch {
        // The login screen still works with the default brand when the server is unreachable.
      }
    })();
  }, []);
  if (!langReady) return null;

  return (
    <SafeAreaProvider>
      <AuthProvider>
        <CallProvider>
          <LocalizedApp />
        </CallProvider>
      </AuthProvider>
    </SafeAreaProvider>
  );
}
