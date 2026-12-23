import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Linking, Platform, TextInput, View } from 'react-native';
import { Pressable } from '@/components/pressable';

import { timer } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useCalls, type CallMedia, type CallMediaKind, type CallMediaPermissions } from '@/state/calls';
import { colors, fonts, hoverFill, material, radius } from '@/theme';
import { Slider } from '../controls/slider';
import { Button, Icon, T, Tooltip, type IconName } from '../ui';
import { PanelShell } from './popovers';

const isWeb = Platform.OS === 'web';

const KIND_OPTIONS: { kind: CallMediaKind; label: string; icon: IconName }[] = [
  { kind: 'youtube', label: 'YouTube', icon: 'tv' },
  { kind: 'video', label: 'Video', icon: 'film' },
  { kind: 'audio', label: 'Audio', icon: 'music' },
  { kind: 'link', label: 'Link', icon: 'link' },
];

function kindIcon(kind: CallMediaKind): IconName {
  if (kind === 'youtube') return 'tv';
  if (kind === 'video') return 'film';
  if (kind === 'audio') return 'music';
  return 'link';
}

/** The video id of a YouTube watch, share, shorts, live or embed link. */
function youtubeId(input: string): string | null {
  try {
    const url = new URL(input);
    const host = url.hostname.replace(/^www\./, '');
    if (host === 'youtu.be') return url.pathname.slice(1).split('/')[0] || null;
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
      if (url.pathname === '/watch') return url.searchParams.get('v');
      const match = url.pathname.match(/^\/(embed|shorts|live)\/([^/?#]+)/);
      if (match) return match[2];
    }
  } catch {
    // Not a URL yet (the user is still typing).
  }
  return null;
}

/** Guesses from the link what the call can play inside itself. */
export function detectMediaKind(input: string): CallMediaKind {
  const url = input.trim();
  if (youtubeId(url)) return 'youtube';
  let path = url.toLowerCase();
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    // Keep the raw text.
  }
  if (/\.(mp3|wav|ogg|oga|m4a|aac|flac|opus)(\?.*)?$/.test(path)) return 'audio';
  if (/\.(mp4|webm|m4v|mov|ogv|m3u8)(\?.*)?$/.test(path)) return 'video';
  return 'link';
}

/** Where the shared link should be right now, counting from the last state change. */
function expectedPosition(media: CallMedia) {
  return Math.max(0, media.position + (media.playing ? Math.max(0, Date.now() - media.updatedAt) / 1000 : 0));
}

function PermChip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      style={({ pressed, hovered }: any) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: radius.pill,
        backgroundColor: on ? colors.amberTint : hoverFill({ pressed, hovered }, colors.surfaceHigh),
        borderWidth: 1,
        borderColor: on ? colors.amber : 'transparent',
      })}>
      {on && <Icon name="check" size={11} color={colors.amberText} />}
      <T variant="label" color={on ? colors.amberText : colors.textMuted}>
        {label}
      </T>
    </Pressable>
  );
}

/**
 * The shared link itself: a YouTube iframe or a native video/audio element (web), played in sync from
 * the state the server keeps. The sharer sends a position heartbeat and the others follow it; the
 * play/pause/seek/mute buttons are enabled by the sharer's permissions.
 */
function MediaBody({
  media,
  owner,
  canPlay,
  canSeek,
  canMute,
  controlMedia,
  full,
  onToggleFull,
}: {
  media: CallMedia;
  owner: boolean;
  canPlay: boolean;
  canSeek: boolean;
  canMute: boolean;
  controlMedia: (action: 'play' | 'pause' | 'seek' | 'mute' | 'unmute' | 'sync', value?: number) => void;
  /** The player fills the screen, its controls under the picture. */
  full: boolean;
  onToggleFull: () => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const elRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const listenId = useRef(`flock-watch-${media.id}`);
  const latest = useRef<number | null>(null);
  const ytState = useRef<number>(-1);
  /** Where the seek bar is while it is being dragged; the others jump once, when it is let go. */
  const [dragging, setDragging] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [elReady, setElReady] = useState(false);
  const [time, setTime] = useState(media.position);
  const [duration, setDuration] = useState(0);
  const [blocked, setBlocked] = useState(false);
  const vid = media.kind === 'youtube' ? youtubeId(media.url) : null;
  const embedded = isWeb && (media.kind === 'youtube' ? !!vid : media.kind === 'video' || media.kind === 'audio');

  const sendYt = (func: string, args: unknown[] = []) => {
    iframeRef.current?.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args }), 'https://www.youtube.com');
  };

  // YouTube: listen for its status and ask for updates so the position and play state stay current.
  useEffect(() => {
    if (!isWeb || media.kind !== 'youtube' || !vid) return;
    const onMessage = (event: MessageEvent) => {
      if (typeof event.origin !== 'string' || !/^https:\/\/(www\.)?youtube(-nocookie)?\.com$/.test(event.origin)) return;
      let data: any = event.data;
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data);
        } catch {
          return;
        }
      }
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (data?.event === 'onError') {
        setFailed(true);
        return;
      }
      if (data?.event === 'onStateChange' && typeof data.info === 'number') {
        ytState.current = data.info;
        if (data.info === 1) setBlocked(false);
        return;
      }
      if (data?.event !== 'infoDelivery' || !data.info) return;
      const info = data.info;
      if (typeof info.playerState === 'number') {
        ytState.current = info.playerState;
        if (info.playerState === 1) setBlocked(false);
      }
      if (typeof info.currentTime === 'number') {
        latest.current = info.currentTime;
        setTime(info.currentTime);
      }
      if (typeof info.duration === 'number' && info.duration > 0) setDuration(info.duration);
    };
    window.addEventListener('message', onMessage);
    const listen = () => {
      iframeRef.current?.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: listenId.current, channel: 'widget' }), 'https://www.youtube.com');
    };
    const id = setInterval(listen, 500);
    listen();
    return () => {
      window.removeEventListener('message', onMessage);
      clearInterval(id);
    };
  }, [media.kind, vid]);

  // Direct video/audio: metadata, clock and error events from the element.
  useEffect(() => {
    if (!isWeb || media.kind === 'youtube' || media.kind === 'link') return;
    const el = elRef.current;
    if (!el) return;
    const onMeta = () => {
      setDuration(Number.isFinite(el.duration) ? el.duration : 0);
      setElReady(true);
    };
    const onTime = () => {
      latest.current = el.currentTime;
      setTime(el.currentTime);
    };
    const onPlaying = () => setBlocked(false);
    const onEnded = () => {
      latest.current = el.duration;
      setTime(el.duration);
    };
    const onError = () => setFailed(true);
    if (el.error) onError();
    el.addEventListener('error', onError);
    el.addEventListener('loadedmetadata', onMeta);
    el.addEventListener('durationchange', onMeta);
    el.addEventListener('timeupdate', onTime);
    el.addEventListener('playing', onPlaying);
    el.addEventListener('ended', onEnded);
    if (el.readyState >= 1) onMeta();
    return () => {
      el.removeEventListener('loadedmetadata', onMeta);
      el.removeEventListener('durationchange', onMeta);
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('playing', onPlaying);
      el.removeEventListener('ended', onEnded);
      el.removeEventListener('error', onError);
    };
  }, [media.kind, media.url, media.id]);

  const ended = duration > 0 && time >= duration - 0.4;
  const playing = media.playing && !ended;

  // The link ran out: the sharer pauses the shared state there, so nobody chases a clock past the end.
  useEffect(() => {
    if (owner && ended && media.playing && expectedPosition(media) >= duration - 1) controlMedia('pause', duration);
  }, [owner, ended, media, duration, controlMedia]);

  // The sharer keeps the server's position fresh, so late joiners and drift line up. Only while their
  // player really runs (not buffering or blocked), and starting over after every change, so an old
  // position can't undo someone's seek.
  useEffect(() => {
    if (!owner || !embedded || !media.playing) return;
    const id = setInterval(() => {
      const el = elRef.current;
      const running = media.kind === 'youtube' ? ytState.current === 1 : !!el && !el.paused && el.readyState >= 3;
      if (running && latest.current != null) controlMedia('sync', latest.current);
    }, 3000);
    return () => clearInterval(id);
  }, [owner, embedded, media.playing, media.rev, media.kind, controlMedia]);

  // Everyone follows the shared state: play or pause, sound, and the place when it is off by more than
  // a moment. The others also check on their own, to catch up after buffering.
  useEffect(() => {
    if (!embedded || (media.kind === 'youtube' ? !ready : !elReady)) return;
    const followYouTube = () => {
      sendYt(media.muted ? 'mute' : 'unMute');
      const target = expectedPosition(media);
      const cur = latest.current;
      const over = duration > 0 && target >= duration - 0.4;
      if (media.playing && !over) {
        if (cur == null || Math.abs(cur - target) > 2.5) sendYt('seekTo', [target, true]);
        if (ytState.current !== 1 && ytState.current !== 3) sendYt('playVideo');
        return;
      }
      if (ytState.current === 1 || ytState.current === 3) sendYt('pauseVideo');
      // An unstarted player would begin playing on a seek: it gets its place when playback starts.
      if (!over && ytState.current > 0 && (cur == null || Math.abs(cur - target) > 0.8)) sendYt('seekTo', [target, true]);
    };
    const followElement = () => {
      const el = elRef.current;
      if (!el) return;
      el.muted = media.muted;
      const length = Number.isFinite(el.duration) ? el.duration : Infinity;
      const target = Math.min(length, expectedPosition(media));
      const play = media.playing && target < length - 0.4;
      if (!play && !el.paused) el.pause();
      if (Math.abs(el.currentTime - target) > (play ? 2 : 0.8)) {
        try {
          el.currentTime = target;
        } catch {
          // The browser can refuse a seek before the media is seekable.
        }
      }
      if (play && el.paused)
        el.play().catch((error: unknown) => {
          // A pause that arrives mid-start also rejects; only a refusal needs the person's tap.
          if ((error as { name?: string })?.name === 'NotAllowedError') setBlocked(true);
        });
    };
    const follow = media.kind === 'youtube' ? followYouTube : followElement;
    follow();
    if (owner || !media.playing) return;
    const id = setInterval(follow, 3000);
    return () => clearInterval(id);
  }, [embedded, media, ready, elReady, duration, owner]);

  // YouTube: the browser may refuse to start a video nobody clicked on (autoplay policy).
  useEffect(() => {
    if (!embedded || media.kind !== 'youtube' || !ready || !playing) return;
    const id = setTimeout(() => {
      if (ytState.current !== 1 && ytState.current !== 3) setBlocked(true);
    }, 2500);
    return () => clearTimeout(id);
  }, [embedded, media.kind, ready, playing]);

  const togglePlay = () => {
    if (!canPlay) return;
    // Play at the end starts over.
    if (ended && !media.playing && canSeek) {
      latest.current = null;
      setTime(0);
      controlMedia('play', 0);
      return;
    }
    controlMedia(media.playing ? 'pause' : 'play', canSeek ? (latest.current ?? expectedPosition(media)) : undefined);
  };

  const seekTo = (value: number) => {
    if (!canSeek || !(duration > 0)) return;
    const next = Math.max(0, Math.min(duration, value));
    setTime(next);
    // Unknown until the player reports again, so my own player is moved there too.
    latest.current = null;
    controlMedia('seek', next);
  };

  const openExternally = () => {
    if (isWeb) window.open(media.url, '_blank', 'noopener,noreferrer');
    else Linking.openURL(media.url).catch(() => {});
  };

  const tapToPlay = () => {
    setBlocked(false);
    if (media.kind === 'youtube') {
      const target = expectedPosition(media);
      sendYt('seekTo', [target, true]);
      sendYt('playVideo');
      return;
    }
    const el = elRef.current;
    if (!el) return;
    const target = expectedPosition(media);
    if (Math.abs(el.currentTime - target) > 1) {
      try {
        el.currentTime = target;
      } catch {
        // Ignore.
      }
    }
    el.play().catch(() => {});
  };

  if (!embedded || failed) {
    return (
      <View style={{ gap: 10, paddingHorizontal: 14, paddingVertical: 14, alignItems: 'center' }}>
        <Icon name={kindIcon(media.kind)} size={28} color={colors.amberText} />
        <T variant="bodySm" color={colors.textMuted} style={{ textAlign: 'center' }} numberOfLines={3}>
          {media.url}
        </T>
        {failed && (
          <T variant="bodySm" color={colors.danger} style={{ textAlign: 'center' }}>
            {t('This link can’t be played here')}
          </T>
        )}
        <Button title={t('Open link')} size="sm" variant="ghost" icon="external-link" onPress={openExternally} />
        {!isWeb && (
          <T variant="bodySm" color={colors.textMuted} style={{ textAlign: 'center' }}>
            {t('Playing in sync inside a call works in the browser and desktop app.')}
          </T>
        )}
      </View>
    );
  }

  const ytSrc = vid
    ? `https://www.youtube.com/embed/${encodeURIComponent(vid)}?enablejsapi=1&playsinline=1&rel=0&modestbranding=1&controls=0&disablekb=1&fs=0${/^https?:/.test(window.location.origin) ? `&origin=${encodeURIComponent(window.location.origin)}` : ''}`
    : '';
  const shown = dragging ?? Math.min(time, duration || time);
  const controlButton = (enabled: boolean) => ({ padding: 7, borderRadius: 12, backgroundColor: colors.surfaceHigh, opacity: enabled ? 1 : 0.45 });

  return (
    <View style={full ? { flex: 1 } : null}>
      {media.kind === 'youtube' ? (
        <View style={[{ overflow: 'hidden', backgroundColor: '#000' }, full ? { flex: 1 } : { marginHorizontal: 10, borderRadius: radius.lg }]}>
          <iframe
            ref={iframeRef}
            title={media.title || t('YouTube')}
            src={ytSrc}
            allow="autoplay; encrypted-media; picture-in-picture"
            // YouTube refuses to play for a page that hides where it is embedded.
            referrerPolicy="strict-origin-when-cross-origin"
            onLoad={() => setReady(true)}
            style={{ width: '100%', ...(full ? { height: '100%' } : { aspectRatio: '16 / 9' }), border: 'none', display: 'block', backgroundColor: '#000' }}
          />
        </View>
      ) : (
        <View style={full ? { flex: 1, minHeight: 0 } : { paddingHorizontal: 10 }}>
          {media.kind === 'audio' ? (
            <audio ref={elRef as any} src={media.url} preload="auto" style={{ width: '100%', height: 0, display: 'block' }} />
          ) : (
            <video
              ref={elRef as any}
              src={media.url}
              playsInline
              preload="auto"
              style={{
                width: '100%',
                ...(full ? { height: '100%' } : { aspectRatio: '16 / 9', maxHeight: '46vh', borderRadius: radius.lg }),
                backgroundColor: '#000',
                display: 'block',
                objectFit: 'contain',
              }}
            />
          )}
        </View>
      )}

      {blocked && media.playing && (
        <View style={{ position: 'absolute', inset: 0, marginHorizontal: full ? 0 : 10, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: full ? 0 : radius.lg }}>
          <Button title={t('Tap to play')} size="sm" icon="play" onPress={tapToPlay} />
        </View>
      )}

      {/* A timeline runs left to right in Persian too, like the voice player's. */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 9, direction: 'ltr' }}>
        <Tooltip label={playing ? t('Pause') : t('Play')}>
          <Pressable
            onPress={togglePlay}
            disabled={!canPlay}
            accessibilityLabel={playing ? t('Pause') : t('Play')}
            style={({ pressed, hovered }: any) => [controlButton(canPlay), pressed || hovered ? { backgroundColor: colors.surfaceHighest } : null]}>
            <Icon name={playing ? 'pause' : 'play'} size={16} color={canPlay ? colors.text : colors.textDim} />
          </Pressable>
        </Tooltip>
        <T variant="bodySm" color={colors.textMuted} style={{ fontVariant: ['tabular-nums'], minWidth: 36 }}>
          {timer(Math.floor(shown))}
        </T>
        <View pointerEvents={canSeek && duration > 0 ? 'auto' : 'none'} style={{ flex: 1, minWidth: 40, opacity: canSeek ? 1 : 0.5 }}>
          <Slider
            label={t('Seek')}
            step={0.001}
            value={duration > 0 ? shown / duration : 0}
            onChange={(v) => canSeek && setDragging(v * duration)}
            onCommit={(v) => {
              setDragging(null);
              seekTo(v * duration);
            }}
          />
        </View>
        <T variant="bodySm" color={colors.textMuted} style={{ fontVariant: ['tabular-nums'], minWidth: 36, textAlign: 'right' }}>
          {timer(Math.floor(duration || 0))}
        </T>
        <Tooltip label={media.muted ? t('Unmute') : t('Mute')}>
          <Pressable
            onPress={() => controlMedia(media.muted ? 'unmute' : 'mute')}
            disabled={!canMute}
            accessibilityLabel={media.muted ? t('Unmute') : t('Mute')}
            style={({ pressed, hovered }: any) => [controlButton(canMute), pressed || hovered ? { backgroundColor: colors.surfaceHighest } : null]}>
            <Icon name={media.muted ? 'volume-x' : 'volume-2'} size={16} color={canMute ? colors.text : colors.textDim} />
          </Pressable>
        </Tooltip>
        {media.kind !== 'audio' && (
          <Tooltip label={full ? t('Exit full screen') : t('Full screen')}>
            <Pressable
              onPress={onToggleFull}
              accessibilityLabel={full ? t('Exit full screen') : t('Full screen')}
              style={({ pressed, hovered }: any) => [controlButton(true), pressed || hovered ? { backgroundColor: colors.surfaceHighest } : null]}>
              <Icon name={full ? 'minimize' : 'maximize'} size={16} color={colors.text} />
            </Pressable>
          </Tooltip>
        )}
      </View>
    </View>
  );
}

/** The floating player card over the call stage while a link is shared. */
export function WatchCard({ top, endInset }: { top: number; endInset: number }) {
  const { call, controlMedia, setMediaPermission, stopMedia, self } = useCalls();
  const media = call.sharedMedia;
  // Like a screen share, a new link arrives as its controls only. The player opens when someone asks
  // for it, not by itself in the middle of the call stage.
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  // Full screen takes the whole card, not the bare player, so the shared controls stay the only ones.
  // Where the browser has no full screen for a page (iPhone, the Windows app) it fills the window.
  const [fullFor, setFullFor] = useState<string | null>(null);
  const root = useRef<ComponentRef<typeof View>>(null);
  const full = !!media && fullFor === media.id && openedFor === media.id;
  useEffect(() => {
    if (!isWeb || !full) return;
    const node = root.current as unknown as HTMLElement | null;
    const onChange = () => {
      if (!document.fullscreenElement) setFullFor(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.fullscreenElement) setFullFor(null);
    };
    document.addEventListener('fullscreenchange', onChange);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      window.removeEventListener('keydown', onKey);
      if (node && document.fullscreenElement === node) document.exitFullscreen().catch(() => {});
    };
  }, [full]);
  if (!media) return null;
  // Collapsed until someone opens it, and again for the next link that arrives.
  const collapsed = openedFor !== media.id;
  const owner = media.sharedBy === self?.id;
  const canPlay = owner || media.permissions.playPause;
  const canSeek = owner || media.permissions.seek;
  const canMute = owner || media.permissions.mute;
  const heading =
    media.title || (media.kind === 'youtube' ? 'YouTube' : media.kind === 'video' ? t('Video') : media.kind === 'audio' ? t('Audio') : t('Shared link'));
  const toggleFull = () => {
    if (full) return setFullFor(null);
    setFullFor(media.id);
    // Asked for within the press, or the browser refuses.
    (root.current as unknown as HTMLElement | null)?.requestFullscreen?.({ navigationUI: 'hide' })?.catch(() => {});
  };
  const setPermission = (permission: keyof CallMediaPermissions, allowed: boolean) => setMediaPermission(permission, allowed);
  return (
    <View
      ref={root}
      pointerEvents="box-none"
      style={[
        { position: 'absolute', alignItems: 'center' },
        full
          ? { top: 0, bottom: 0, start: 0, end: 0, zIndex: 60, backgroundColor: '#000' }
          : { top, start: 12, end: endInset + 12, zIndex: 15 },
      ]}>
      <View
        style={[
          {
            width: '100%',
            maxWidth: 520,
            borderRadius: radius.xl,
            borderWidth: 1,
            borderColor: colors.hairline,
            backgroundColor: colors.panel,
            overflow: 'hidden',
            ...material('float'),
          },
          isWeb ? ({ boxShadow: '0 14px 38px rgba(0,0,0,0.42)' } as object) : null,
          full && { flex: 1, maxWidth: '100%', borderRadius: 0, borderWidth: 0 },
          full && ({ padding: 'env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)' } as object),
        ]}>
        {!full && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 8 }}>
          <View style={{ width: 30, height: 30, borderRadius: 10, backgroundColor: colors.amberTint, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={kindIcon(media.kind)} size={16} color={colors.amberText} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <T variant="labelLg" numberOfLines={1}>
              {heading}
            </T>
            <T variant="bodySm" color={colors.textMuted} numberOfLines={1}>
              {owner ? t('Shared by you') : t('Shared by {name}', { name: media.sharedByName || t('Someone') })}
            </T>
          </View>
          <Tooltip label={collapsed ? t('Show player') : t('Minimize player')}>
            <Pressable
              onPress={() => setOpenedFor(collapsed ? media.id : null)}
              accessibilityLabel={collapsed ? t('Show player') : t('Minimize player')}
              style={({ pressed, hovered }: any) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                paddingHorizontal: collapsed ? 10 : 6,
                paddingVertical: 6,
                borderRadius: 10,
                backgroundColor: collapsed ? colors.amberTint : hoverFill({ pressed, hovered }),
              })}>
              {collapsed && (
                <T variant="label" color={colors.amberText}>
                  {t('Watch')}
                </T>
              )}
              <Icon name={collapsed ? 'play' : 'chevron-up'} size={collapsed ? 13 : 16} color={collapsed ? colors.amberText : colors.textMuted} />
            </Pressable>
          </Tooltip>
          {owner && (
            <Tooltip label={t('Stop sharing the link')}>
              <Pressable
                onPress={stopMedia}
                accessibilityLabel={t('Stop sharing the link')}
                style={({ pressed, hovered }: any) => ({ padding: 6, borderRadius: 10, backgroundColor: pressed || hovered ? colors.dangerTintStrong : colors.dangerTint })}>
                <Icon name="x" size={15} color={colors.danger} />
              </Pressable>
            </Tooltip>
          )}
        </View>
        )}
        {!collapsed && <MediaBody key={media.id} media={media} owner={owner} canPlay={canPlay} canSeek={canSeek} canMute={canMute} controlMedia={controlMedia} full={full} onToggleFull={toggleFull} />}
        {media.kind !== 'link' && !full && (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: collapsed ? 4 : 0, paddingBottom: 10 }}>
            {owner ? (
              <>
                <T variant="bodySm" color={colors.textMuted}>
                  {t('Others can:')}
                </T>
                <PermChip label={t('Play/pause')} on={media.permissions.playPause} onPress={() => setPermission('playPause', !media.permissions.playPause)} />
                <PermChip label={t('Seek')} on={media.permissions.seek} onPress={() => setPermission('seek', !media.permissions.seek)} />
                <PermChip label={t('Mute')} on={media.permissions.mute} onPress={() => setPermission('mute', !media.permissions.mute)} />
              </>
            ) : (
              <T variant="bodySm" color={colors.textMuted}>
                {media.permissions.playPause || media.permissions.seek || media.permissions.mute
                  ? t('Watching together — the sharer controls what you can change.')
                  : t('Watching together — only the sharer controls playback.')}
              </T>
            )}
          </View>
        )}
      </View>
    </View>
  );
}

// Built on each render: the colours follow the theme.
const inputStyle = () => ({
  height: 42,
  paddingHorizontal: 12,
  borderRadius: radius.lg,
  backgroundColor: colors.surface,
  borderWidth: 1,
  borderColor: colors.hairline,
  color: colors.text,
  fontFamily: fonts.regular,
  fontSize: 14,
  ...(isWeb ? ({ outlineStyle: 'none' } as object) : {}),
});

/** Share a link to watch together: the link, an optional title, and the detected kind. */
export function WatchSharePanel({ onClose }: { onClose: () => void }) {
  const { call, shareMedia, stopMedia, self } = useCalls();
  const shared = call.sharedMedia;
  const owner = !!shared && shared.sharedBy === self?.id;
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<CallMediaKind>('link');
  const [touchedKind, setTouchedKind] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const changeUrl = (value: string) => {
    setUrl(value);
    setError('');
    if (!touchedKind) setKind(detectMediaKind(value));
  };
  const submit = async () => {
    const link = url.trim();
    if (!link || busy) return;
    setBusy(true);
    setError('');
    try {
      await shareMedia(link, kind, title.trim() || undefined);
      setUrl('');
      setTitle('');
      setTouchedKind(false);
      setKind('link');
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Could not share this link'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <PanelShell title={t('Watch together')} onClose={onClose}>
      <View style={{ gap: 10 }}>
        <T variant="bodySm" color={colors.textMuted}>
          {t('Share a YouTube, video or audio link. Everyone in the call plays it in sync, and you decide what they can control.')}
        </T>
        <TextInput
          value={url}
          onChangeText={changeUrl}
          placeholder={t('Paste a link')}
          placeholderTextColor={colors.textMuted}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          style={inputStyle() as any}
        />
        <TextInput
          value={title}
          onChangeText={setTitle}
          placeholder={t('Title (optional)')}
          placeholderTextColor={colors.textMuted}
          style={inputStyle() as any}
        />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {KIND_OPTIONS.map((option) => {
            const on = kind === option.kind;
            return (
              <Pressable
                key={option.kind}
                onPress={() => {
                  setKind(option.kind);
                  setTouchedKind(true);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                style={({ pressed, hovered }: any) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 5,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: radius.pill,
                  backgroundColor: on ? colors.amberTint : hoverFill({ pressed, hovered }, colors.surfaceHigh),
                  borderWidth: 1,
                  borderColor: on ? colors.amber : 'transparent',
                })}>
                <Icon name={option.icon} size={13} color={on ? colors.amberText : colors.textMuted} />
                <T variant="label" color={on ? colors.amberText : colors.textMuted}>
                  {t(option.label)}
                </T>
              </Pressable>
            );
          })}
        </View>
        {!!error && (
          <T variant="bodySm" color={colors.danger}>
            {error}
          </T>
        )}
        <Button title={t('Share link')} size="sm" onPress={() => void submit()} disabled={!url.trim() || (!!shared && !owner)} loading={busy} />
        {!!shared && (
          <View style={{ gap: 8, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.hairline }}>
            <T variant="bodySm" color={colors.textMuted} numberOfLines={2}>
              {owner ? t('You are sharing a link') : t('{name} is sharing a link', { name: shared.sharedByName || t('Someone') })}
            </T>
            {owner && (
              <Button
                title={t('Stop sharing the link')}
                size="sm"
                variant="ghost"
                icon="square"
                onPress={() => {
                  stopMedia();
                  onClose();
                }}
              />
            )}
          </View>
        )}
        <T variant="bodySm" color={colors.textMuted}>
          {t('YouTube, MP3, MP4 and other direct media links play inside the call. Other links open in a new tab.')}
        </T>
      </View>
    </PanelShell>
  );
}
