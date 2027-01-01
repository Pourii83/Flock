import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Animated, View } from 'react-native';
import { Pressable } from '@/components/pressable';

import { api } from '@/lib/api';
import { isLocalUrl } from '@/lib/sealed-files';
import { getApiUrl } from '@/lib/config';
import { t } from '@/lib/i18n';
import { colors, radius } from '@/theme';
import { T, Tooltip } from './ui';
import { FlockLoader } from './loader';
import type { MediaVideoProps } from './media-video';

export type { VideoHandle } from './media-video';

const SPEEDS = [1, 1.25, 1.5, 2] as const;

/**
 * Plays an attachment video in the media viewer (web/Electron). The file endpoint needs the
 * Authorization header, which a <video> can't send, so it plays from a short-lived signed link and
 * streams (seeking works, and nothing is downloaded up front).
 */
export function MediaVideo({ url, fit, handle, onSize, place, cover, zoomed, onCoverClick }: MediaVideoProps) {
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [speed, setSpeed] = useState<number>(1);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    (isLocalUrl(url) ? Promise.resolve(url) : api.fileLink(url).then(({ url: signed }) => `${getApiUrl()}${signed}`))
      .then((full) => !cancelled && setSrc(full))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : t('Could not download file')));
    return () => {
      cancelled = true;
    };
  }, [url]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = speed;
  }, [speed, src]);

  useImperativeHandle(
    handle,
    () => ({
      toggle: () => {
        const video = videoRef.current;
        if (!video) return;
        if (video.paused) void video.play().catch(() => {});
        else video.pause();
      },
    }),
    [],
  );

  const cycleSpeed = () => {
    const idx = SPEEDS.indexOf(speed as (typeof SPEEDS)[number]);
    setSpeed(SPEEDS[(idx + 1) % SPEEDS.length]!);
  };

  if (error) return <T color="#fff">{error}</T>;
  const box = size ? fit(size.width, size.height) : null;
  return (
    <View style={{ alignItems: 'center', justifyContent: 'center' }}>
      {(!src || !box) && <FlockLoader color={colors.amber} />}
      {src && (
        <Animated.View style={place}>
        <video
          ref={videoRef}
          src={src}
          controls
          autoPlay
          playsInline
          onLoadedMetadata={(e) => {
            e.currentTarget.playbackRate = speed;
            const next = { width: e.currentTarget.videoWidth || 640, height: e.currentTarget.videoHeight || 360 };
            setSize(next);
            onSize(next);
          }}
          style={{
            width: box?.width ?? 1,
            height: box?.height ?? 1,
            opacity: box ? 1 : 0,
            position: box ? 'relative' : 'absolute',
            borderRadius: 12,
            backgroundColor: '#000',
            display: 'block',
            outline: 'none',
          }}
        />
        {!!box && cover !== null && (
          <View
            style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: cover }}
            // Fingers are read for the whole screen by the viewer; this is the mouse's click.
            {...({ onClick: (e: any) => (e.nativeEvent?.pointerType ?? 'mouse') === 'mouse' && onCoverClick() } as object)}
          />
        )}
        </Animated.View>
      )}
      {!!box && (
        // Under the picture and not counted with it, so the picture stays in the very middle, where it zooms from.
        <View style={{ position: 'absolute', top: '100%', marginTop: 10, display: zoomed ? 'none' : 'flex', flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(255,255,255,0.1)', borderRadius: radius.pill, padding: 4 }}>
          {SPEEDS.map((s) => {
            const active = s === speed;
            return (
              <Tooltip key={s} label={t('Playback speed')}>
                <Pressable
                  onPress={() => setSpeed(s)}
                  accessibilityRole="button"
                  accessibilityLabel={`${s}x`}
                  style={({ hovered }: any) => ({
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: radius.pill,
                    backgroundColor: active ? colors.amber : hovered ? 'rgba(255,255,255,0.16)' : 'transparent',
                  })}>
                  <T variant="label" color={active ? colors.onAmber : '#fff'} style={{ fontVariant: ['tabular-nums'] }}>
                    {`${s}×`}
                  </T>
                </Pressable>
              </Tooltip>
            );
          })}
          <Pressable onPress={cycleSpeed} style={{ display: 'none' }} />
        </View>
      )}
    </View>
  );
}
