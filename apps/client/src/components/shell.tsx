import { router } from 'expo-router';
import { useEffect, useState, type ReactNode } from 'react';
import { Platform, View } from 'react-native';
import { Pressable } from '@/components/pressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '@/state/auth';
import { useChat } from '@/state/chat-store';
import { colors, headerFill, material, radius } from '@/theme';
import { AppInfoDialog } from './app-info-dialog';
import { Avatar } from './avatar';
import { FlockMark } from './logo';
import { ServerUpdateButton } from './server-update';
import { TypingDots } from './typing-dots';
import { IconButton, T, Tooltip } from './ui';
import { t } from '@/lib/i18n';

/** A short status pill next to a page title ("Synced", "Offline"). */
function TitlePill({ label, color }: { label: string; color?: string }) {
  return (
    <View style={{ backgroundColor: colors.surface, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3 }}>
      <T variant="label" color={color ?? colors.textMuted} numberOfLines={1}>
        {label}
      </T>
    </View>
  );
}

export type NetworkStatus = 'online' | 'connecting' | 'offline';

/**
 * Where the app stands, like Telegram's title: online (socket up), connecting (the device has a network
 * but the server isn't reached yet) or offline (the browser says there is no network at all). Native has
 * no network signal without another dependency, so it only tells online from connecting.
 */
export function useNetworkStatus(): NetworkStatus {
  const connected = useChat((s) => s.connected);
  const [online, setOnline] = useState(() => Platform.OS !== 'web' || typeof navigator === 'undefined' || navigator.onLine !== false);
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return connected ? 'online' : online ? 'connecting' : 'offline';
}

const STATUS_LABEL: Record<Exclude<NetworkStatus, 'online'>, string> = {
  connecting: 'Connecting',
  offline: 'Waiting for network',
};
/** The phone header's shorter words: the long one did not fit beside the buttons and was cut off with
 * "…", which read as a second set of dots next to the moving ones. */
const SHORT_STATUS_LABEL: Record<Exclude<NetworkStatus, 'online'>, string> = {
  connecting: 'Connecting',
  offline: 'No network',
};

function StatusDot({ status }: { status: NetworkStatus }) {
  const color = status === 'online' ? colors.online : status === 'connecting' ? colors.warning : colors.danger;
  const label = status === 'online' ? t('Connected · Live sync') : `${t(STATUS_LABEL[status])}…`;
  return (
    <Tooltip label={label} side="bottom" style={{ alignSelf: 'center' }}>
      <View accessibilityElementsHidden importantForAccessibility="no" style={{ padding: 4 }}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
      </View>
    </Tooltip>
  );
}

/**
 * Desktop: the app name with a status dot, at the top of a page's first column (the chat list, the calls
 * list, the settings menu). While the app is not live, the name gives way to what it is waiting for.
 * Replaces the old full-width top bar, so the other panes reach the top of the window.
 */
export function PaneBrand({ style }: { style?: object }) {
  const status = useNetworkStatus();
  const label = status === 'online' ? t('Flock') : t(STATUS_LABEL[status]);
  return (
    <View
      accessibilityRole="header"
      accessibilityLabel={status === 'online' ? `${t('Flock')} · ${t('Connected')}` : label}
      style={[{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 18, paddingTop: 18, paddingBottom: 2, minHeight: 44 }, style]}>
      <T variant="headlineSm" numberOfLines={1} style={{ fontSize: status === 'online' ? 22 : 18, letterSpacing: 0, flexShrink: 1 }}>
        {label}
      </T>
      {status !== 'online' && <TypingDots size={4} color={status === 'connecting' ? colors.warning : colors.danger} />}
      <StatusDot status={status} />
    </View>
  );
}

/**
 * Phone header: the Flock mark (opens app info) with the page's title beside it, the page's own buttons,
 * and the profile avatar. One row, so the page content starts right under it.
 */
export function MobileHeader({ title: pageTitle, pill, pillColor, actions, onBack }: { title?: string; pill?: string; pillColor?: string; actions?: ReactNode; /** A page opened from another one: a back arrow takes the logo's place. */ onBack?: () => void }) {
  const { user } = useAuth();
  const [about, setAbout] = useState(false);
  const insets = useSafeAreaInsets();
  const aboutLabel = t('About {name}', { name: t('Flock') });
  // Like Telegram: while the app is not live, the page title says what it is waiting for.
  const status = useNetworkStatus();
  const title = status !== 'online' ? t(SHORT_STATUS_LABEL[status]) : pageTitle;
  // The header runs up under the status bar (its screen pads the top for it), so the strip above it
  // has the header's colour instead of the page's (user request, Liquid Glass on Android).
  const top = Platform.OS === 'web' ? 0 : insets.top;
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 16,
        paddingVertical: 8,
        marginTop: -top,
        paddingTop: 8 + top,
        gap: 8,
        minHeight: 56 + top,
        backgroundColor: headerFill(),
        ...material('chrome'),
        borderBottomWidth: 1,
        borderBottomColor: colors.hairline,
        zIndex: 12,
      }}>
      <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 0 }}>
        {onBack ? (
          <IconButton name="arrow-left" label={t('Back')} onPress={onBack} size={40} iconSize={22} />
        ) : (
          <Tooltip label={aboutLabel} side="bottom" style={{ alignSelf: 'center' }}>
            <Pressable
              onPress={() => setAbout(true)}
              accessibilityRole="button"
              accessibilityLabel={aboutLabel}
              hitSlop={6}
              style={({ hovered }: any) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                borderRadius: radius.lg,
                backgroundColor: hovered ? colors.surface : 'transparent',
              })}>
              <FlockMark size={30} tint={colors.text} />
              {!title && (
                <T variant="headlineSm" style={{ fontSize: 24 }}>
                  {t('Flock')}
                </T>
              )}
            </Pressable>
          </Tooltip>
        )}
        {title ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
            <T variant="headlineSm" numberOfLines={1} style={{ fontSize: status === 'online' ? 24 : 19, letterSpacing: 0, flexShrink: 1 }}>
              {title}
            </T>
            {status !== 'online' && <TypingDots size={4} color={status === 'connecting' ? colors.warning : colors.danger} />}
          </View>
        ) : null}
        {status !== 'online' && <StatusDot status={status} />}
        {pill && <TitlePill label={pill} color={pillColor} />}
      </View>
      {actions}
      {/* Admin-only: a new server release is available on GitHub (hidden when up to date). */}
      <ServerUpdateButton variant="header" />
      <Tooltip label={t('Your profile')} side="bottom" style={{ alignSelf: 'center' }}>
        <Pressable onPress={() => router.navigate('/settings/profile')} accessibilityRole="button" accessibilityLabel={t('Your profile')}>
          <Avatar user={user} size={38} />
        </Pressable>
      </Tooltip>
      <AppInfoDialog visible={about} onClose={() => setAbout(false)} />
    </View>
  );
}
