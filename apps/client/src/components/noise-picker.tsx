import { useState } from 'react';
import { View } from 'react-native';

import { t } from '@/lib/i18n';
import { getNoisePreference, setNoisePreference, strongNoiseSupported, type NoiseMode } from '@/lib/noise';
import { colors } from '@/theme';
import { Segmented } from './controls';
import { T } from './ui';

const OPTIONS: { mode: NoiseMode; label: string }[] = [
  { mode: 'off', label: 'Off' },
  { mode: 'standard', label: 'Standard' },
  { mode: 'strong', label: 'Strong (AI)' },
];

/** Default noise cancellation for calls (Settings). In a call, the dock button switches it live. */
export function NoisePicker() {
  const [mode, setMode] = useState(getNoisePreference());
  const options = OPTIONS.filter((o) => o.mode !== 'strong' || strongNoiseSupported());
  return (
    <View style={{ gap: 8 }}>
      <Segmented
        label={t('Noise cancellation')}
        options={options.map((o) => ({ value: o.mode, label: t(o.label) }))}
        value={mode}
        onChange={(next) => {
          setMode(next);
          setNoisePreference(next);
        }}
      />
      <T variant="bodySm" color={colors.textDim}>
        {t(
          mode === 'strong'
            ? 'Removes keyboard, fan and street noise with an on-device AI filter. Your audio never leaves the call.'
            : mode === 'standard'
              ? "Your device's built-in noise suppression."
              : 'Natural, unfiltered sound — best for music.',
        )}
      </T>
    </View>
  );
}
