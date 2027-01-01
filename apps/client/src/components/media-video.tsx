import { useEvent } from 'expo';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useEffect, useImperativeHandle, useState, type RefObject } from 'react';
import { Animated, View } from 'react-native';
import { Pressable } from '@/components/pressable';

import { attachmentSource } from '@/lib/attachments';
import { t } from '@/lib/i18n';
import { colors, radius } from '@/theme';
import { T } from './ui';
import { FlockLoader } from './loader';

const SPEEDS = [1, 1.25, 1.5, 2] as const;

/** What the viewer's own gestures ask of the player. */
export type VideoHandle = { toggle: () => void };
export type MediaVideoProps = {
  url: string;
  fit: (w: number, h: number) => { width: number; height: number };
  handle: RefObject<VideoHandle | null>;
  onSize: (size: { width: number; height: number }) => void;
  /** Where the fingers have put it (the viewer's animated transform). */
  place: object;
  /** Lies over the picture and leaves this much at the bottom for the player's own controls; null for none. */
  cover: number | null;
  zoomed: boolean;
  onCoverClick: () => void;
};

/** Plays an attachment video in the media viewer (Android/iOS); streams straight from the authenticated endpoint. */
export function MediaVideo({ url, fit, handle, onSize, place, cover, zoomed }: MediaVideoProps) {
  const [speed, setSpeed] = useState<number>(1);
  const player = useVideoPlayer(attachmentSource(url), (p) => p.play());
  const { videoTrack } = useEvent(player, 'videoTrackChange', { videoTrack: player.videoTrack });
  const { status } = useEvent(player, 'statusChange', { status: player.status });

  const pickSpeed = (next: number) => {
    setSpeed(next);
    Reflect.set(player as object, 'playbackRate', next);
  };

  useImperativeHandle(handle, () => ({ toggle: () => (player.playing ? player.pause() : player.play()) }), [player]);
  const width = videoTrack?.size?.width;
  const height = videoTrack?.size?.height;
  useEffect(() => {
    if (width && height) onSize({ width, height });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per size
  }, [width, height]);

  if (status === 'error') return <T color="#fff">{t('Could not download file')}</T>;
  const box = width && height ? fit(width, height) : fit(16, 9);
  return (
    <View style={{ alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View style={[{ width: box.width, height: box.height, alignItems: 'center', justifyContent: 'center' }, place]}>
        <VideoView player={player} nativeControls contentFit="contain" style={{ width: box.width, height: box.height, backgroundColor: '#000' }} />
        {status === 'loading' && <FlockLoader color={colors.amber} style={{ position: 'absolute' }} />}
        {cover !== null && <View collapsable={false} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: cover }} />}
      </Animated.View>
      {/* Under the picture and not counted with it, so the picture stays in the very middle, where it zooms from. */}
      <View style={{ position: 'absolute', top: '100%', marginTop: 10, display: zoomed ? 'none' : 'flex', flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(255,255,255,0.1)', borderRadius: radius.pill, padding: 4 }}>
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
