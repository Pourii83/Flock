import type { BottomTabBarProps } from 'expo-router/tabs';
import { useState } from 'react';
import { Platform, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '@/state/auth';
import { useChat } from '@/state/chat-store';
import { colors, floatingPane, floatsPanes, isGlass, isTelegram, liquidFull, material, radius } from '@/theme';
import { AppInfoDialog } from './app-info-dialog';
import { Avatar } from './avatar';
import { FlockMark } from './logo';
import { ServerUpdateButton } from './server-update';
import { Icon, noOutline, T, Tooltip, UnreadBadge, type IconName } from './ui';
import { t } from '@/lib/i18n';
import { useSlidingHighlight } from './controls/sliding';

export const TABS: Record<string, { icon: IconName; label: string }> = {
  index: { icon: 'message-square', label: 'Chats' },
  calls: { icon: 'phone', label: 'Calls' },
  contacts: { icon: 'users', label: 'Contacts' },
  settings: { icon: 'settings', label: 'Settings' },
};

const useUnreadTotal = () =>
  useChat((s) => s.conversations.reduce((n, c) => n + (c.muted ? 0 : c.unreadCount), 0));

function usePress({ state, emitter, navigateToTab }: BottomTabBarProps) {
  return (routeKey: string, focused: boolean) => {
    const event = emitter.emit({ type: 'tabPress', target: routeKey, canPreventDefault: true });
    if (!focused && !event.defaultPrevented) navigateToTab(routeKey);
  };
}

/** Desktop: 72px persistent left rail. */
export function RailTabBar(props: BottomTabBarProps) {
  const { state } = props;
  const press = usePress(props);
  const unread = useUnreadTotal();
  const { user } = useAuth();
  const [about, setAbout] = useState(false);
  // "profile" is a hidden tab (not in TABS): reached from the avatar, not from the icon list.
  const profileRoute = state.routes.find((r) => r.name === 'profile');

  const telegram = isTelegram();
  return (
    <View
      style={{
        width: 80,
        backgroundColor: colors.canvas,
        borderEndWidth: 1,
        borderEndColor: colors.surfaceHigh,
        // Liquid Glass: a slimmer column of glass floating beside the panes.
        ...(floatsPanes() ? { width: 68, backgroundColor: colors.rail, borderEndWidth: undefined, ...floatingPane({ start: true, top: true, end: true, bottom: true }) } : {}),
        alignItems: 'center',
        paddingVertical: 16,
        justifyContent: 'space-between',
      }}>
      <View style={{ alignItems: 'center', gap: 28 }}>
        <Tooltip label={t('About {name}', { name: t('Flock') })} side="end" style={{ alignSelf: 'center' }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('About {name}', { name: t('Flock') })}
            onPress={() => setAbout(true)}
            style={({ hovered }: any) => ({ width: 52, height: 52, alignItems: 'center', justifyContent: 'center', borderRadius: telegram ? radius.pill : radius.lg, opacity: hovered ? 0.8 : 1 })}>
            {/* Just the birds, no tile behind them, in the text color so they show on either theme. */}
            <FlockMark size={40} tint={colors.text} />
          </Pressable>
        </Tooltip>
        <View style={{ gap: 14, alignItems: 'center' }}>
          {state.routes.map((route, index) => {
            const tab = TABS[route.name];
            if (!tab) return null;
            const focused = index === state.index;
            return (
              <Tooltip key={route.key} label={t(tab.label)} side="end" style={{ alignSelf: 'center' }}>
                <Pressable
                  accessibilityRole="tab"
                  accessibilityLabel={t(tab.label)}
                  accessibilityState={{ selected: focused }}
                  onPress={() => press(route.key, focused)}
                  style={({ hovered }: any) => ({
                    width: 52,
                    height: 52,
                    borderRadius: telegram ? radius.pill : radius.lg,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: focused ? colors.amber : hovered ? colors.surface : 'transparent',
                    ...(focused && Platform.OS === 'web' ? { boxShadow: `0 0 18px ${colors.amberGlow}` } : {}),
                    // Liquid Glass: the chosen tab is tinted glass, a hovered one a clear lens.
                    ...(focused ? material('tint') : hovered ? material('lens') : {}),
                  })}>
                  <Icon name={tab.icon} size={22} color={focused ? colors.onAmber : colors.textMuted} />
                  {route.name === 'index' && !focused && (
                    <UnreadBadge count={unread} style={{ position: 'absolute', top: 2, end: 0 }} />
                  )}
                </Pressable>
              </Tooltip>
            );
          })}
          {/* Admin-only, hidden when the server is up to date. */}
          <ServerUpdateButton variant="rail" />
        </View>
      </View>
      <Tooltip label={t('Your profile')} side="end" style={{ alignSelf: 'center' }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('Your profile')}
          onPress={() => profileRoute && press(profileRoute.key, state.routes[state.index]?.name === 'profile')}
          style={[
            { borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
            Platform.OS === 'web' ? noOutline : undefined,
          ]}>
          <Avatar user={user} size={44} ringBg={colors.canvas} ring={state.routes[state.index]?.name === 'profile' ? colors.amber : undefined} />
        </Pressable>
      </Tooltip>
      <AppInfoDialog visible={about} onClose={() => setAbout(false)} />
    </View>
  );
}

/** Phone: bottom navigation from the Stitch mobile screens. */
export function BottomTabBar(props: BottomTabBarProps) {
  const { state } = props;
  const press = usePress(props);
  const insets = useSafeAreaInsets();
  const unread = useUnreadTotal();
  const glass = isGlass();
  const telegram = isTelegram();
  const floating = glass || telegram;
  // Liquid Glass on the web: one pill slides under the chosen tab instead of each tab having its own.
  // In Full a clear lens rides with it: it shows while the pill moves (drawn out by its speed),
  // bends the icons it passes, and melts back into the pill as it lands. Holding a tab moves the
  // pill there and opens the lens over it (useSlidingHighlight, shared with Segmented).
  const liquid = glass && Platform.OS === 'web';
  const full = liquid && liquidFull();
  const shown = state.routes.filter((r) => TABS[r.name]);
  const chosen = Math.max(0, shown.findIndex((r) => r.key === state.routes[state.index]?.key));
  const { pill, drop, itemLayout, pressIn, pressOut } = useSlidingHighlight(chosen, { lens: full });
  const highlight = { position: 'absolute', left: 0, top: 0, borderRadius: radius.pill, willChange: 'transform, width, opacity' } as const;

  return (
    <View
      style={
        floating
          ? // Liquid Glass & Telegram: a capsule floating above the bottom edge, the chosen tab lifted inside a pill.
            {
              // Floating: out of the layout, so the page runs on under it (user request).
              position: 'absolute',
              start: 14,
              end: 14,
              bottom: Math.max(insets.bottom, 10),
              zIndex: 20,
              flexDirection: 'row',
              padding: 5,
              borderRadius: radius.pill,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.barDeep,
              ...(glass
                ? material('float')
                : Platform.OS === 'web'
                  ? ({ boxShadow: '0 4px 18px rgba(0, 0, 0, 0.22)' } as object)
                  : { elevation: 6 }),
            }
          : {
              flexDirection: 'row',
              backgroundColor: colors.barDeep,
              borderTopWidth: 1,
              borderTopColor: colors.surfaceHigh,
              paddingTop: 10,
              paddingBottom: Math.max(insets.bottom, 12),
            }
      }>
      <View style={{ flex: 1, flexDirection: 'row' }}>
      {liquid && (
        <View ref={pill} pointerEvents="none" style={[highlight as object, { backgroundColor: colors.surfaceHighest, ...material('inset') }]} />
      )}
      {state.routes.map((route, index) => {
        const tab = TABS[route.name];
        if (!tab) return null;
        const focused = index === state.index;
        const at = shown.indexOf(route);
        const tint = focused ? colors.amber : colors.textMuted;
        return (
          <Pressable
            key={route.key}
            accessibilityRole="tab"
            accessibilityLabel={t(tab.label)}
            accessibilityState={{ selected: focused }}
            onPress={() => press(route.key, focused)}
            onLayout={liquid ? itemLayout(at) : undefined}
            onPressIn={full ? () => pressIn(at) : undefined}
            onPressOut={full ? pressOut : undefined}
            {...({ dataSet: focused ? { lqChosen: 'true' } : {} } as object)}
            style={{
              // What the chosen tab's colours turn to while clear glass travels over it.
              ...({ '--lq-rest': colors.textMuted } as object),
              flex: 1,
              alignItems: 'center',
              gap: 4,
              ...(floating
                ? {
                    paddingVertical: 6,
                    borderRadius: radius.pill,
                    backgroundColor: focused && !liquid ? (glass ? colors.surfaceHighest : colors.amberTint) : 'transparent',
                  }
                : {}),
              ...(glass && focused && !liquid ? material('inset') : {}),
            }}>
            <View>
              <Icon name={tab.icon} size={24} color={tint} />
              {route.name === 'index' && <UnreadBadge count={unread} style={{ position: 'absolute', top: -8, end: -14 }} />}
            </View>
            <T variant="label" color={focused ? colors.amberText : colors.textMuted}>
              {t(tab.label)}
            </T>
          </Pressable>
        );
      })}
      {full && (
        // Above the tabs, so its rim bends their icons and labels.
        <View
          ref={drop}
          pointerEvents="none"
          style={[highlight as object, { opacity: 0 }, { backgroundColor: 'rgba(255, 255, 255, 0.04)', ...material('drop') }]}
        />
      )}
      </View>
    </View>
  );
}
