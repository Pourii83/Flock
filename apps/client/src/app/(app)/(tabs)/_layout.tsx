import { Tabs } from 'expo-router/tabs';

import { useWindowDimensions } from 'react-native';

import { BottomTabBar, RailTabBar } from '@/components/tab-bars';
import { useIsWide } from '@/hooks/use-layout';
import { DESK_SLIDE, markPaging, tabSlide } from '@/lib/page-slide';
import { desktopGlide, pageStyle } from '@/theme';
import { t } from '@/lib/i18n';

export default function TabsLayout() {
  const wide = useIsWide();
  const { width } = useWindowDimensions();
  return (
    <Tabs
      tabBar={(props) => (wide ? <RailTabBar {...props} /> : <BottomTabBar {...props} />)}
      screenListeners={{ transitionStart: () => markPaging(true), transitionEnd: () => markPaging(false) }}
      screenOptions={{
        headerShown: false,
        // Every page is built at the start (as a hidden page): a page built only when first opened
        // appeared in place, without the slide the others have (Flock Issues).
        lazy: false,
        tabBarPosition: wide ? 'left' : 'bottom',
        sceneStyle: pageStyle(),
        // Phones: the pages slide like the chat filters do (one spring, the mirror going back).
        // Desktop Telegram glides a short way, like its folders (Flock Issues).
        ...(!wide ? { animation: 'shift' as const, ...tabSlide(width) } : desktopGlide() ? { animation: 'shift' as const, ...tabSlide(width, DESK_SLIDE) } : {}),
      }}>
      <Tabs.Screen name="index" options={{ title: t('Chats') }} />
      <Tabs.Screen name="calls" options={{ title: t('Calls') }} />
      <Tabs.Screen name="contacts" options={{ title: t('Contacts') }} />
      <Tabs.Screen name="settings" options={{ title: t('Settings') }} />
      {/* Hidden tab: opened from the avatar, not listed in the tab bar (see TABS in tab-bars.tsx). */}
      <Tabs.Screen name="profile" options={{ title: t('Profile') }} />
    </Tabs>
  );
}
