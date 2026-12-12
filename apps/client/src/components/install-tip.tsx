import { View } from 'react-native';
import { Pressable } from '@/components/pressable';

import { t } from '@/lib/i18n';
import { installApp, useInstallTip } from '@/lib/pwa-install';
import { colors, controlRadius } from '@/theme';
import { Icon, IconButton, T } from './ui';

/**
 * A phone browser's nudge to install the app on the home screen (Flock Issues). A tap installs (or
 * shows how); the cross hides it for good, and Settings → About still offers it.
 */
export function InstallTip() {
  const [show, dismiss] = useInstallTip();
  if (!show) return null;
  return (
    <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
      {/* The tip and its cross sit side by side: a button may not hold another button. */}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          paddingEnd: 6,
          borderRadius: controlRadius(),
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface,
          overflow: 'hidden',
        }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('Install Flock')}
          onPress={() => void installApp().then((done) => done && dismiss())}
          style={({ pressed }: any) => ({
            flex: 1,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            paddingStart: 14,
            paddingVertical: 8,
            opacity: pressed ? 0.7 : 1,
          })}>
          <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: colors.amberTint, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="download" size={17} color={colors.amberText} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <T variant="labelLg" numberOfLines={1}>
              {t('Install Flock')}
            </T>
            <T variant="bodySm" color={colors.textMuted} numberOfLines={2}>
              {t('Tap to add the app to your home screen.')}
            </T>
          </View>
        </Pressable>
        <IconButton name="x" label={t('Close')} onPress={dismiss} size={30} iconSize={15} />
      </View>
    </View>
  );
}
