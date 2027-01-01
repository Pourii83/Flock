import { useEvent } from 'expo';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useEffect } from 'react';
import { StyleSheet } from 'react-native';

import { attachmentSource } from '@/lib/attachments';
import { VideoThumb } from './video-thumb';

/** A silent MP4 that plays by itself, over and over, like a GIF (Android/iOS). Fills its parent. */
export function GifVideo({ url, onSize }: { url: string; onSize?: (width: number, height: number) => void }) {
  const player = useVideoPlayer(attachmentSource(url), (p) => {
    p.loop = true;
    p.muted = true;
    // Music from another app plays on.
    p.audioMixingMode = 'mixWithOthers';
    p.play();
  });
  const { videoTrack } = useEvent(player, 'videoTrackChange', { videoTrack: player.videoTrack });
  const width = videoTrack?.size?.width;
  const height = videoTrack?.size?.height;
  useEffect(() => {
    if (width && height) onSize?.(width, height);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per size
  }, [width, height]);
  return <VideoView player={player} nativeControls={false} contentFit="cover" pointerEvents="none" style={StyleSheet.absoluteFill} />;
}

/** One in the GIF panel: a still, since a phone can't play a screenful of videos at once. */
export const GifTile = ({ url }: { url: string }) => <VideoThumb url={url} />;
