import type { BottomTabBarProps } from 'expo-router/tabs';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, I18nManager, Platform, View, type LayoutChangeEvent } from 'react-native';
import { Pressable } from '@/components/pressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '@/state/auth';
import { useChat } from '@/state/chat-store';
import { barLift, chosenChip, colors, controlRadius, floatingPane, floatsPanes, isTelegram, liquidFull, liquidPhone, liquidWeb, material, radius, slidesHighlight, tabBarSize } from '@/theme';
import { AppInfoDialog } from './app-info-dialog';
import { Avatar } from './avatar';
import { FlockMark } from './logo';
import { ServerUpdateButton } from './server-update';
import { Icon, noOutline, T, Tooltip, UnreadBadge, type IconName } from './ui';
import { t } from '@/lib/i18n';
import { EdgeShade } from './chat/edge-shade';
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
  const glide = slidesHighlight();
  const chosenAt = state.routes.filter((r) => TABS[r.name]).findIndex((r) => r.key === state.routes[state.index]?.key);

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
            style={({ hovered }: any) => ({ width: 52, height: 52, alignItems: 'center', justifyContent: 'center', borderRadius: controlRadius(), opacity: hovered ? 0.8 : 1 })}>
            {/* Just the birds, no tile behind them, in the text color so they show on either theme. */}
            <FlockMark size={40} tint={colors.text} />
          </Pressable>
        </Tooltip>
        <View style={{ gap: 14, alignItems: 'center' }}>
          {glide && (
            // Liquid Glass & Telegram on the web: the chosen tab's tile slides to the next one instead of
            // jumping (Flock Issues), like the folders' highlight.
            <View
              pointerEvents="none"
              style={{
                position: 'absolute',
                top: 0,
                width: 52,
                height: 52,
                borderRadius: controlRadius(),
                backgroundColor: colors.amber,
                boxShadow: `0 0 18px ${colors.amberGlow}`,
                ...material('tint'),
                opacity: chosenAt < 0 ? 0 : 1,
                transform: [{ translateY: Math.max(0, chosenAt) * (52 + 14) }],
                ...({ transition: 'transform 380ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease' } as object),
              }}
            />
          )}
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
                    borderRadius: controlRadius(),
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: focused ? (glide ? 'transparent' : colors.amber) : hovered ? colors.surface : 'transparent',
                    ...(focused && !glide && Platform.OS === 'web' ? { boxShadow: `0 0 18px ${colors.amberGlow}` } : {}),
                    // Liquid Glass: the chosen tab is tinted glass, a hovered one a clear lens.
                    ...(focused ? (glide ? {} : material('tint')) : hovered ? material('lens') : {}),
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
          {/* One box with or without the ring (which adds 8): the picture stayed still only while the
              profile was closed, and jumped up when the ring came (Flock Issues). */}
          <View style={{ width: 52, height: 52, alignItems: 'center', justifyContent: 'center' }}>
            <Avatar user={user} size={44} ringBg={colors.canvas} ring={state.routes[state.index]?.name === 'profile' ? colors.amber : undefined} />
          </View>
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
  const floating = floatsPanes();
  const size = tabBarSize();
  // Liquid Glass on the web: one pill slides under the chosen tab instead of each tab having its own.
  // In Full a clear lens rides with it: it shows while the pill moves (drawn out by its speed),
  // bends the icons it passes, and melts back into the pill as it lands. Holding a tab moves the
  // pill there and opens the lens over it (useSlidingHighlight, shared with Segmented).
  const liquid = slidesHighlight();
  const full = liquidWeb() && liquidFull();
  const shown = state.routes.filter((r) => TABS[r.name]);
  const chosen = Math.max(0, shown.findIndex((r) => r.key === state.routes[state.index]?.key));
  const { pill, drop, itemLayout, pressIn, pressOut } = useSlidingHighlight(chosen, { lens: full });
  const highlight = { position: 'absolute', left: 0, top: 0, borderRadius: radius.pill, willChange: 'transform, width, opacity' } as const;
  // Phones: the same one pill sliding under the chosen tab, on a native-driven spring (the tabs used
  // to each switch their own highlight in one frame, which the web does not).
  const glide = floating && Platform.OS !== 'web';
  const slots = usePhonePill(glide, chosen);

  const lift = Math.max(insets.bottom, 10);

  return (
    <>
    {isTelegram() && <EdgeShade edge="bottom" reach={lift + 28} />}
    <View
      style={
        floating
          ? // Liquid Glass & Telegram: a capsule floating above the bottom edge, the chosen tab lifted inside a pill.
            {
              // Floating: out of the layout, so the page runs on under it (user request).
              position: 'absolute',
              start: size.side,
              end: size.side,
              bottom: lift,
              zIndex: 20,
              flexDirection: 'row',
              padding: size.pad,
              borderRadius: radius.pill,
              borderWidth: 1,
              borderColor: colors.border,
              ...barLift('dock'),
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
      <View style={{ flex: 1, flexDirection: 'row' }} onLayout={glide ? slots.rowLayout : undefined}>
      {glide && slots.width > 0 && (
        <Animated.View
          pointerEvents="none"
          style={[
            { position: 'absolute', left: 0, top: 0, bottom: 0, width: slots.width, borderRadius: radius.pill },
            chosenChip(),
            // The profile page (opened from the avatar) is not a tab: no pill then.
            {
              opacity: shown.some((r) => r.key === state.routes[state.index]?.key) ? 1 : 0,
              transform: [{ translateX: slots.x }, { scaleX: slots.swell.interpolate({ inputRange: [0, 1], outputRange: [1, 1.16] }) }, { scaleY: slots.swell.interpolate({ inputRange: [0, 1], outputRange: [1, 1.12] }) }],
            },
          ]}
        />
      )}
      {liquid && (
        <View ref={pill} pointerEvents="none" style={[highlight as object, chosenChip()]} />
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
              gap: floating ? size.gap : 4,
              ...(floating
                ? {
                    paddingVertical: size.itemPad,
                    borderRadius: radius.pill,
                    backgroundColor: 'transparent',
                    ...(focused && !liquid && !glide ? chosenChip() : {}),
                  }
                : {}),
            }}>
            <View>
              <Icon name={tab.icon} size={floating ? size.icon : 24} color={tint} />
              {route.name === 'index' && <UnreadBadge count={unread} style={{ position: 'absolute', top: -8, end: -14 }} />}
            </View>
            <T variant="label" color={focused ? colors.amberText : colors.textMuted} style={floating ? { fontSize: size.label, lineHeight: size.labelLine } : undefined}>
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
    </>
  );
}

/**
 * Phones: where the sliding pill sits. The tabs share the row evenly, so one width fits them all and
 * the pill only moves sideways (a native-driven spring; with reduced motion it jumps). Right to left,
 * the first tab is on the right.
 */
function usePhonePill(on: boolean, chosen: number) {
  const [row, setRow] = useState({ width: 0, count: 0 });
  const [x] = useState(() => new Animated.Value(0));
  // Liquid Glass Full: the pill swells like a drop while it travels and settles with a wobble.
  const [swell] = useState(() => new Animated.Value(0));
  const placed = useRef(false);
  const rtl = Platform.OS !== 'web' && I18nManager.isRTL;
  const count = row.count;
  const width = count > 0 ? row.width / count : 0;
  useEffect(() => {
    if (!on || width <= 0) return;
    const to = (rtl ? count - 1 - chosen : chosen) * width;
    if (!placed.current) {
      placed.current = true;
      x.setValue(to);
      return;
    }
    let cancelled = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((still) => {
      if (cancelled) return;
      if (still) x.setValue(to);
      else {
        Animated.spring(x, { toValue: to, useNativeDriver: true, stiffness: 420, damping: 34, mass: 1 }).start();
        if (liquidPhone())
          Animated.sequence([
            Animated.timing(swell, { toValue: 1, duration: 110, useNativeDriver: true }),
            Animated.spring(swell, { toValue: 0, useNativeDriver: true, stiffness: 240, damping: 9, mass: 0.8 }),
          ]).start();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [on, chosen, width, count, rtl, x, swell]);
  return {
    x,
    swell,
    width,
    rowLayout: (e: LayoutChangeEvent) => setRow({ width: e.nativeEvent.layout.width, count: Object.keys(TABS).length }),
  };
}

