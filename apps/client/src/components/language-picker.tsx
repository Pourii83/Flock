import { View } from 'react-native';

import { LANGUAGES, setLang, useLang } from '@/lib/i18n';
import { markRemount } from '@/lib/settings-scroll';
import { colors } from '@/theme';
import { Segmented } from './controls';
import { Icon } from './ui';

/** Segmented English / فارسی switch. Changing it re-renders the app in the new language and direction. */
export function LanguagePicker({ compact }: { compact?: boolean }) {
  const lang = useLang();
  return (
    <Segmented
      fit={compact}
      size={compact ? 'sm' : 'md'}
      leading={
        compact ? (
          <View style={{ paddingHorizontal: 8 }}>
            <Icon name="globe" size={15} color={colors.textMuted} />
          </View>
        ) : undefined
      }
      // Each label in its own script/font so both are always readable.
      options={LANGUAGES.map((l) => ({
        value: l.code,
        label: l.label,
        labelStyle: { fontFamily: l.code === 'fa' ? 'Vazirmatn_600SemiBold' : 'Inter_600SemiBold', letterSpacing: 0 },
      }))}
      value={lang}
      onChange={(code) => {
        void markRemount().then(() => setLang(code));
      }}
    />
  );
}
