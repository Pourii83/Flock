import { useLocalSearchParams } from 'expo-router';

import { SettingsSectionPage } from '../(tabs)/settings';

/** Phones: a section of Settings on its own page. */
export default function SettingsSectionScreen() {
  const { section } = useLocalSearchParams<{ section: string }>();
  return <SettingsSectionPage section={section} />;
}
