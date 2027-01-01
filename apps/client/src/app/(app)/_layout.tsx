import { router, Stack } from 'expo-router';
import { useEffect, type ReactNode } from 'react';
import { Platform, View } from 'react-native';

import { useIsWide } from '@/hooks/use-layout';
import { startTaskbarPlayer } from '@/lib/taskbar-player';
import { takePendingInvite } from '@/lib/pending-invite';
import { pageStyle } from '@/theme';

export default function AppLayout() {
  const wide = useIsWide();
  // An invite link opened before signing in: continue to it now that there is an account.
  useEffect(() => {
    void takePendingInvite().then((code) => code && router.replace(`/join/${code}` as never));
  }, []);
  useEffect(() => startTaskbarPlayer(), []);
  // Dialog-style screens: centered card on wide screens, sliding sheet on phones.
  const sheet = wide
    ? ({ presentation: 'transparentModal', animation: 'fade', contentStyle: { backgroundColor: 'transparent' } } as const)
    : ({ presentation: 'modal', animation: 'slide_from_bottom' } as const);
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: pageStyle() }} screenLayout={Platform.OS === 'web' ? undefined : PhonePage}>
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="chat/[id]" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="settings/[section]" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="settings/profile" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="info/[id]" options={{ animation: 'slide_from_right' }} />
      <Stack.Screen name="new-chat" options={sheet} />
      <Stack.Screen name="new-group" options={sheet} />
      <Stack.Screen name="add-members" options={sheet} />
      <Stack.Screen name="admin" options={sheet} />
    </Stack>
  );
}

/**
 * Phones: every screen of this stack sits on the page, wallpaper included. contentStyle alone goes to
 * the native screen view, which keeps only the colour, so in Liquid Glass a conversation opened on a
 * phone had a flat background instead of the wallpaper (Flock Issues).
 */
function PhonePage({ children }: { children: ReactNode }) {
  return <View style={[{ flex: 1 }, pageStyle()]}>{children}</View>;
}
