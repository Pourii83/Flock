import { useEvent } from 'expo';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useState } from 'react';
import { View } from 'react-native';
import { Pressable } from '@/components/pressable';

import { attachmentSource } from '@/lib/attachments';
import { t } from '@/lib/i18n';
import { colors, radius } from '@/theme';
import { T } from './ui';
import { FlockLoader } from './loader';

const SPEEDS = [1, 1.25, 1.5, 2] as const;

/** Plays an attachment video in the media viewer (Android/iOS); streams straight from the authenticated endpoint. */
export function MediaVideo({ url, fit }: { url: string; fit: (w: number, h: number) => { width: number; height: number } }) {
  const [speed, setSpeed] = useState<number>(1);
  const player = useVideoPlayer(attachmentSource(url), (p) => p.play());
  const { videoTrack } = useEvent(player, 'videoTrackChange', { videoTrack: player.videoTrack });
  const { status } = useEvent(player, 'statusChange', { status: player.status });

  const pickSpeed = (next: number) => {
    setSpeed(next);
    Reflect.set(player as object, 'playbackRate', next);
  };

  if (status === 'error') return <T color="#fff">{t('Could not download file')}</T>;
  const size = videoTrack?.size;
  const box = size?.width && size?.height ? fit(size.width, size.height) : fit(16, 9);
  return (
    <View style={{ alignItems: 'center', justifyContent: 'center', gap: 10 }}>
      <View style={{ width: box.width, height: box.height, alignItems: 'center', justifyContent: 'center' }}>
        <VideoView player={player} nativeControls contentFit="contain" style={{ width: box.width, height: box.height, backgroundColor: '#000' }} />
        {status === 'loading' && <FlockLoader color={colors.amber} style={{ position: 'absolute' }} />}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(255,255,255,0.1)', borderRadius: radius.pill, padding: 4 }}>
        {SPEEDS.map((s) => {
          const active = s === speed;
          return (
            <Pressable
              key={s}
              onPress={() => pickSpeed(s)}
              accessibilityRole="button"
              accessibilityLabel={`${s}x`}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: radius.pill,
                backgroundColor: active ? colors.amber : 'transparent',
              }}>
              <T variant="label" color={active ? colors.onAmber : '#fff'} style={{ fontVariant: ['tabular-nums'] }}>
                {`${s}×`}
              </T>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
