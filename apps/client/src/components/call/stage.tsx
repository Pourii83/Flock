import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Easing, Image, PanResponder, Platform, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Pressable } from '@/components/pressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useIsWide } from '@/hooks/use-layout';
import { REACTION_MS, type CallReaction } from '@/state/calls';
import { colors, radius } from '@/theme';
import { Avatar } from '../avatar';
import { HandIcon, Icon, T, Tooltip, type IconName } from '../ui';
import { VideoView } from '../video-view';
import { isRTL, t } from '@/lib/i18n';
import { LevelMeter } from '../call/level-meter';
import { NetBadge, Person, netBadgeLabel, styles } from './shared';

/** One reaction drifting up the whole call screen, swaying side to side, with who sent it. */
export function FloatingReaction({ reaction, stage }: { reaction: CallReaction; stage: { width: number; height: number } }) {
  const [progress] = useState(() => new Animated.Value(0));
  useEffect(() => {
    Animated.timing(progress, { toValue: 1, duration: REACTION_MS, easing: Easing.out(Easing.sin), useNativeDriver: Platform.OS !== 'web' }).start();
  }, [progress]);
  const height = stage.height || 600;
  const width = stage.width || 400;
  // Start around the middle; sway width and direction come with the reaction.
  const startX = width / 2 - 40 + reaction.drift * Math.min(120, width / 4);
  const sway = (24 + Math.abs(reaction.drift) * 26) * (reaction.drift < 0 ? -1 : 1);
  return (
    <Animated.View
      style={{
        position: 'absolute',
        left: startX,
        top: height - 140,
        width: 80,
        alignItems: 'center',
        opacity: progress.interpolate({ inputRange: [0, 0.08, 0.75, 1], outputRange: [0, 1, 1, 0] }),
        transform: [
          { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [0, -(height - 120)] }) },
          { translateX: progress.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange: [0, sway, 0, -sway, 0] }) },
          { scale: progress.interpolate({ inputRange: [0, 0.1, 1], outputRange: [0.4, 1.1, 0.9] }) },
        ],
      }}>
      <T style={{ fontSize: 44, lineHeight: 54 }}>{reaction.emoji}</T>
      {!!reaction.name && (
        <View style={[styles.glass, { paddingHorizontal: 8, paddingVertical: 2, maxWidth: 120 }]}>
          <T variant="labelSm" numberOfLines={1}>
            {reaction.name}
          </T>
        </View>
      )}
    </Animated.View>
  );
}

export type Corner = 'tl' | 'tr' | 'bl' | 'br';
// Remembered for the rest of the session, across calls.
export let selfCorner: Corner = 'tr';

export type CornerGeometry = { spot: (corner: Corner) => { x: number; y: number }; stage: { width: number; height: number }; w: number; h: number };

/** Drag state for the self view; snaps to the corner nearest to where it was let go. */
export function createCornerDrag(start: { x: number; y: number }) {
  const pos = new Animated.ValueXY(start);
  let geo: CornerGeometry | null = null;
  let dragging = false;
  let draggedAt = 0;
  let origin = { x: 0, y: 0 };
  // A short push or a flick toward a side is enough; it doesn't have to cross the middle of the screen.
  const SWITCH_PX = 40;
  const FLICK = 0.3;
  const snap = (g: { dx: number; dy: number; vx: number; vy: number }) => {
    dragging = false;
    draggedAt = Date.now();
    if (!geo) return;
    const [v, h] = selfCorner.split('') as ['t' | 'b', 'l' | 'r'];
    const nextH = Math.abs(g.dx) > SWITCH_PX || Math.abs(g.vx) > FLICK ? (g.dx + g.vx * 100 < 0 ? 'l' : 'r') : h;
    const nextV = Math.abs(g.dy) > SWITCH_PX || Math.abs(g.vy) > FLICK ? (g.dy + g.vy * 100 < 0 ? 't' : 'b') : v;
    selfCorner = `${nextV}${nextH}` as Corner;
    Animated.spring(pos, { toValue: geo.spot(selfCorner), useNativeDriver: false, friction: 7, tension: 60 }).start();
  };
  const responder = PanResponder.create({
    // Only real drags; a tap still reaches the preview.
    onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dx) + Math.abs(g.dy) > 6,
    onPanResponderGrant: () => {
      dragging = true;
      pos.stopAnimation((value) => (origin = value));
    },
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_, g) => pos.setValue({ x: origin.x + g.dx, y: origin.y + g.dy }),
    onPanResponderRelease: (_, g) => snap(g),
    onPanResponderTerminate: (_, g) => snap(g),
  });
  return {
    pos,
    responder,
    /** True right after a drag ended: ignore the click that comes with letting go. */
    justDragged: () => Date.now() - draggedAt < 350,
    update(next: CornerGeometry) {
      const moved = !geo || next.spot(selfCorner).x !== geo.spot(selfCorner).x || next.spot(selfCorner).y !== geo.spot(selfCorner).y;
      geo = next;
      if (moved && !dragging) pos.setValue(next.spot(selfCorner));
    },
  };
}

/** The local camera / screen preview. Drag it anywhere; it snaps to the nearest corner. */
export function SelfView({
  stage,
  topReserve,
  bottomReserve,
  speaking,
  onPress,
  children,
}: {
  stage: { width: number; height: number };
  topReserve: number;
  bottomReserve: number;
  speaking: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  const wide = useIsWide();
  const insets = useSafeAreaInsets();
  const w = wide ? 200 : 112;
  const h = wide ? 130 : 160;
  const spot = (corner: Corner) => {
    const m = 16;
    const left = corner === 'tl' || corner === 'bl';
    const top = corner === 'tl' || corner === 'tr';
    return {
      x: left ? insets.left + m : Math.max(m, stage.width - insets.right - m - w),
      // Top-left sits below the timer / minimize pill and the status tags.
      y: top ? (left ? Math.max(topReserve, insets.top + 108) : topReserve) : Math.max(topReserve, stage.height - bottomReserve - h),
    };
  };
  const [drag] = useState(() => createCornerDrag(spot(selfCorner)));
  // Keep the geometry current and follow the layout (rotation, resizes, dock height) while resting in a corner.
  useEffect(() => drag.update({ spot, stage, w, h }));
  const { pos, responder } = drag;

  if (!stage.width) return null;
  return (
    <Animated.View
      {...responder.panHandlers}
      style={[
        styles.pip,
        {
          position: 'absolute',
          width: w,
          height: h,
          borderColor: speaking ? colors.amber : colors.hairline,
          borderWidth: 2,
          // The native video is a SurfaceView, and on some phones (seen on a Samsung) it stays blank inside
          // a parent that is moved with a transform, which is what dragging introduced. So on phones the
          // preview moves with left/top (a real layout position); the web keeps the transform.
          ...(Platform.OS === 'web' ? { left: 0, top: 0, transform: pos.getTranslateTransform() } : { left: pos.x, top: pos.y }),
        },
        Platform.OS === 'web' ? ({ cursor: 'grab', userSelect: 'none', touchAction: 'none', boxShadow: '0 10px 30px rgba(0,0,0,0.45)' } as object) : null,
      ]}>
      <Pressable style={{ flex: 1 }} onPress={() => !drag.justDragged() && onPress()} accessibilityLabel={t('Your video — drag to move')}>
        {children}
      </Pressable>
    </Animated.View>
  );
}

/** How often a closed share's preview picture is refreshed. */
export const SCREEN_PREVIEW_MS = 5000;

/**
 * A shared screen that isn't open: a dimmed picture of it, refreshed now and then (like Discord), so
 * the tile shows what is being shared without playing the stream. Phones show the stream dimmed.
 */
export function ScreenPreview({ stream, version }: { stream: MediaStream; version: number }) {
  const [frame, setFrame] = useState<string | null>(null);
  const trackId = stream.getVideoTracks()[0]?.id;
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = new MediaStream(stream.getVideoTracks());
    void video.play().catch(() => {});
    const canvas = document.createElement('canvas');
    const grab = () => {
      if (!video.videoWidth) return;
      const scale = Math.min(1, 480 / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
      try {
        setFrame(canvas.toDataURL('image/jpeg', 0.7));
      } catch {
        // A frame the canvas refuses: keep the last one.
      }
    };
    video.addEventListener('loadeddata', grab);
    const id = setInterval(grab, SCREEN_PREVIEW_MS);
    return () => {
      clearInterval(id);
      video.removeEventListener('loadeddata', grab);
      video.pause();
      video.srcObject = null;
    };
  }, [stream, trackId]);
  return (
    <View style={{ flex: 1, backgroundColor: '#05070A' }}>
      {Platform.OS === 'web' ? (
        frame && <Image source={{ uri: frame }} resizeMode="contain" style={{ flex: 1, opacity: 0.4 }} />
      ) : (
        <View style={{ flex: 1, opacity: 0.4 }}>
          <VideoView stream={stream} version={version} contain />
        </View>
      )}
    </View>
  );
}

/** One person's tile: camera video, or their photo on a plain card; the name sits in a corner. */
export function Tile({
  p,
  width,
  height,
  version,
  compact,
  watching,
  onOpenScreen,
  onFlip,
}: {
  p: Person;
  width: number;
  height: number;
  version: number;
  compact?: boolean;
  /** Their screen is the one open on the stage: pressing the tile closes it. */
  watching?: boolean;
  onOpenScreen?: () => void;
  /** My own tile: switch front/back camera. */
  onFlip?: () => void;
}) {
  const avatar = Math.round(Math.max(36, Math.min(120, Math.min(width, height) * 0.32)));
  const name = p.self ? t('You') : (p.user?.displayName ?? '…');
  return (
    <Pressable
      disabled={!p.screen || !onOpenScreen}
      onPress={onOpenScreen}
      accessibilityLabel={p.screen && onOpenScreen ? (watching ? t('Stop watching') : t('Watch screen')) : name}
      style={{
        width,
        height,
        borderRadius: compact ? radius.md : radius.lg,
        overflow: 'hidden',
        backgroundColor: colors.surface,
        borderWidth: 2,
        borderColor: p.speaking ? colors.amber : 'transparent',
      }}>
      {p.placeholder ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 12 }}>
          <Icon name="users" size={compact ? 18 : 26} color={colors.textMuted} />
          <T variant={compact ? 'bodySm' : 'body'} color={colors.textMuted} style={{ textAlign: 'center' }}>
            {p.placeholder}
          </T>
        </View>
      ) : p.screen && p.screenStream && onOpenScreen && !watching ? (
        <ScreenPreview stream={p.screenStream} version={version} />
      ) : p.video && p.stream ? (
        <VideoView key={`tile-${p.id}`} stream={p.stream} version={version} mirror={p.mirror} muted={p.self} />
      ) : (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <Avatar user={p.user} size={avatar} showPresence={false} />
        </View>
      )}
      {p.screen && onOpenScreen && (
        <View style={[styles.tag, { position: 'absolute', top: compact ? 6 : 10, end: compact ? 6 : 10, backgroundColor: colors.amberTint }]}>
          <Icon name={watching ? 'eye-off' : 'monitor'} size={13} color={colors.amberText} />
          {(!compact || width >= 160) && (
            <T variant="label" color={colors.amberText} numberOfLines={1}>
              {watching ? t('Stop watching') : t('Watch screen')}
            </T>
          )}
        </View>
      )}
      {/* A raised hand shows on the tile so everyone can see who wants to speak. */}
      {p.raised && (
        <View
          accessibilityLabel={t('Hand raised')}
          style={[
            styles.glass,
            {
              position: 'absolute',
              top: compact ? 6 : 10,
              start: compact ? 6 : 10,
              paddingHorizontal: compact ? 5 : 8,
              paddingVertical: compact ? 1 : 3,
              borderColor: colors.amber,
              backgroundColor: colors.amberTint,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 4,
            },
          ]}>
          <HandIcon size={compact ? 13 : 16} color={colors.amberText} />
          {!compact && (
            <T variant="label" color={colors.amberText}>
              {t('Hand raised')}
            </T>
          )}
        </View>
      )}
      {/* Flip front/back camera: the corner below the muted badge, across from my name. */}
      {!!onFlip && p.video && (
        <Pressable
          onPress={onFlip}
          accessibilityRole="button"
          accessibilityLabel={t('Switch camera')}
          hitSlop={6}
          style={({ pressed }) => ({
            position: 'absolute',
            bottom: 10,
            end: 10,
            width: 36,
            height: 36,
            borderRadius: 18,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: pressed ? 'rgba(0,0,0,0.75)' : 'rgba(0,0,0,0.5)',
          })}>
          <Icon name="refresh-ccw" size={17} color="#fff" />
        </Pressable>
      )}
      {/* Prominent badges for a muted microphone and for the sound turned off (Flock Issues): the name
          chip at the bottom is easy to miss on a busy stage. */}
      {!p.placeholder && (p.muted || p.deafened) && !p.screen && (
        <View style={{ position: 'absolute', top: compact ? 6 : 10, end: compact ? 6 : 10, flexDirection: 'row', gap: compact ? 4 : 6 }}>
          {p.deafened && <TileBadge icon="volume-x" label={t('Sound off')} compact={compact} />}
          {p.muted && <TileBadge icon="mic-off" label={t('Muted')} compact={compact} />}
        </View>
      )}
      {!p.placeholder && (
        <View style={{ position: 'absolute', end: compact ? 6 : 10, bottom: compact ? 6 : 10 }}>
          <LevelMeter stream={p.audio} speaking={p.speaking} silent={p.muted} version={version} height={compact ? 20 : 30} />
        </View>
      )}
      {!p.placeholder && (
        <View
          style={[
            styles.glass,
            {
              position: 'absolute',
              start: compact ? 6 : 10,
              bottom: compact ? 6 : 10,
              maxWidth: width - (compact ? 12 : 20),
              paddingHorizontal: compact ? 7 : 10,
              paddingVertical: compact ? 2 : 4,
              flexDirection: 'row',
              gap: 5,
              alignItems: 'center',
            },
          ]}>
          {p.connecting && <Icon name="loader" size={12} color={colors.textMuted} />}
          {p.muted && <Icon name="mic-off" size={12} color={colors.danger} />}
          {p.deafened && <Icon name="volume-x" size={12} color={colors.danger} />}
          {p.screen && <Icon name="monitor" size={12} color={colors.amberText} />}
          <T variant={compact ? 'labelSm' : 'label'} numberOfLines={1} style={{ flexShrink: 1 }}>
            {name}
          </T>
          <NetBadge q={p.net} size={compact ? 16 : 18} label={netBadgeLabel(p.net, p.self ? 'you' : p.user?.displayName)} />
        </View>
      )}
    </Pressable>
  );
}

/** A round red badge in a tile's top corner: microphone off, or sound off. */
function TileBadge({ icon, label, compact }: { icon: IconName; label: string; compact?: boolean }) {
  const size = compact ? 22 : 26;
  return (
    <View accessibilityLabel={label} style={[styles.glass, { width: size, height: size, alignItems: 'center', justifyContent: 'center', borderColor: colors.danger }]}>
      <Icon name={icon} size={compact ? 12 : 14} color={colors.danger} />
    </View>
  );
}

/** Tile size that fills the area best for n tiles (about 16:9 each). */
export function tileLayout(n: number, width: number, height: number, gap: number) {
  let best = { cols: 1, w: 0, h: 0 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const cellW = (width - gap * (cols - 1)) / cols;
    const cellH = (height - gap * (rows - 1)) / rows;
    // Keep tiles between portrait-ish and wide; a lone tile may fill the space.
    const w = Math.max(0, Math.min(cellW, cellH * 1.9));
    const h = Math.max(0, Math.min(cellH, w * 1.1));
    if (w * h > best.w * best.h) best = { cols, w, h };
  }
  return best;
}

/** Everyone as tiles, me first (Google Meet style). */
export function TileGrid({ people, version, padStyle, onOpenScreen, onFlip }: { people: Person[]; version: number; padStyle: object; onOpenScreen: (id: string) => void; onFlip?: () => void }) {
  const [area, setArea] = useState({ width: 0, height: 0 });
  // Never larger than the window, even if a measurement goes stale, so tiles cannot spill under
  // the dock or off the screen.
  const win = useWindowDimensions();
  const gap = 10;
  const { w, h } = tileLayout(people.length, Math.min(area.width, win.width), Math.min(area.height, win.height), gap);
  return (
    <Animated.View style={[{ flex: 1, paddingHorizontal: 10 }, padStyle]}>
      {/* The box that is measured holds no tiles: they sit in a layer over it. With the tiles inside,
          Firefox let the box grow to fit them, the tiles were sized from that taller box, and so on:
          two people overflowed the screen under the dock (Flock Issues). */}
      <View style={{ flex: 1 }} onLayout={(e) => setArea({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}>
        <View
          style={[StyleSheet.absoluteFill, { flexDirection: 'row', flexWrap: 'wrap', alignContent: 'center', justifyContent: 'center', gap }]}>
          {area.width > 0 &&
            people.map((p) => <Tile key={p.id} p={p} width={w} height={h} version={version} onOpenScreen={p.screen ? () => onOpenScreen(p.id) : undefined} onFlip={p.self ? onFlip : undefined} />)}
        </View>
      </View>
    </Animated.View>
  );
}

/** A shared screen in the middle; everyone (me first) in a strip beside it, or below it on phones.
 *  "Full width" drops the strip and lets the stream use the whole stage. */
export function ScreenStage({
  stream,
  ownerName,
  ownerSpeaking,
  people,
  version,
  padStyle,
  fullWidth,
  shownId,
  onToggleScreen,
  onToggleFullWidth,
}: {
  stream: MediaStream | null | undefined;
  ownerName: string;
  ownerSpeaking: boolean;
  people: Person[];
  version: number;
  padStyle: object;
  fullWidth: boolean;
  /** Whose screen is open: their strip tile closes it. */
  shownId: string | null;
  onToggleScreen: (id: string) => void;
  onToggleFullWidth: () => void;
}) {
  const wide = useIsWide();
  const rtl = isRTL();
  // Back from another tab: the browser can leave the shared screen in its floating window, and the
  // inline video stays blank until the screen is closed and opened again. Remount it on return.
  const [returnedAt, setReturnedAt] = useState(0);
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      // useAutoPip owns the floating window. Only refresh the inline video here.
      setReturnedAt((n) => n + 1);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  const stripTile = wide ? { width: 200, height: 118 } : { width: 124, height: 88 };
  const stripIcon: IconName = wide
    ? fullWidth !== rtl
      ? 'chevron-left'
      : 'chevron-right'
    : fullWidth
      ? 'chevron-up'
      : 'chevron-down';
  const stripToggleLabel = fullWidth ? t('Show participants') : t('Hide participants');
  // The strip slides shut and open instead of popping (Flock Issues): its width (its height on a
  // phone), the gap beside it and the stage's padding all follow one value. Also with the system's
  // animations turned off: it is short, answers a press, and without it the picture jumps (Flock Issues).
  const [open] = useState(() => new Animated.Value(fullWidth ? 0 : 1));
  const [stripShown, setStripShown] = useState(!fullWidth);
  if (!fullWidth && !stripShown) setStripShown(true);
  useEffect(() => {
    const animation = Animated.timing(open, {
      toValue: fullWidth ? 0 : 1,
      duration: 280,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    });
    animation.start(({ finished }) => {
      if (finished && fullWidth) setStripShown(false);
    });
    return () => animation.stop();
  }, [fullWidth, open]);
  const along = (closed: number, opened: number) => open.interpolate({ inputRange: [0, 1], outputRange: [closed, opened] });
  const strip = !stripShown ? null : (
    <Animated.View
      style={[
        { overflow: 'hidden', flexGrow: 0, flexShrink: 0, opacity: open },
        wide ? { width: along(0, stripTile.width), marginStart: along(0, 10) } : { height: along(0, stripTile.height), marginTop: along(0, 10), marginHorizontal: 10 },
      ]}>
    <ScrollView
      horizontal={!wide}
      style={wide ? { width: stripTile.width, flexGrow: 0, flexShrink: 0 } : { height: stripTile.height, flexGrow: 0, flexShrink: 0 }}
      contentContainerStyle={{ gap: 8 }}
      showsVerticalScrollIndicator={false}
      showsHorizontalScrollIndicator={false}>
      {people.map((p) => (
        <Tile
          key={p.id}
          p={p}
          width={stripTile.width}
          height={stripTile.height}
          version={version}
          compact
          watching={p.id === shownId}
          onOpenScreen={p.screen ? () => onToggleScreen(p.id) : undefined}
        />
      ))}
    </ScrollView>
    </Animated.View>
  );
  /* The handle that hides or shows the people strip. On a wide screen it sits on the line between the
      screen and the strip (the tester's sketch); with the strip hidden it waits at the window's edge;
      on a phone it stays in the screen's corner above the strip. It stays while the controls auto-hide. */
  const handle = (
    <Animated.View
      style={{
        position: 'absolute',
        zIndex: 4,
        ...(wide ? { end: along(8, 10 + stripTile.width + 5 - 14), top: '50%', marginTop: -24 } : { bottom: 10, end: 12 }),
      }}>
    <Tooltip label={stripToggleLabel} side="top">
      <Pressable
        onPress={onToggleFullWidth}
        accessibilityRole="button"
        accessibilityLabel={stripToggleLabel}
        hitSlop={8}
        style={({ pressed, hovered }: any) => ({
          ...(wide ? { width: 28, height: 48 } : { width: 44, height: 30 }),
          borderRadius: radius.pill,
          backgroundColor: pressed || hovered ? colors.surfaceHighest : colors.glass,
          borderWidth: 1,
          borderColor: colors.hairline,
          alignItems: 'center',
          justifyContent: 'center',
        })}>
        <Icon name={stripIcon} size={16} color="#fff" />
      </Pressable>
    </Tooltip>
    </Animated.View>
  );
  return (
    <Animated.View style={[{ flex: 1, minHeight: 0, flexDirection: wide ? 'row' : 'column' }, padStyle]}>
      <Animated.View
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          marginStart: along(0, 10),
          // The strip's own margin gives the gap; the far side keeps the stage's edge.
          marginEnd: wide ? 0 : along(0, 10),
          borderRadius: along(0, radius.lg),
          overflow: 'hidden',
          backgroundColor: '#05070A',
          borderWidth: fullWidth ? 0 : 2,
          borderColor: ownerSpeaking ? colors.amber : colors.hairline,
        }}>
        {!!stream && <VideoView key={`focused-screen-${ownerName}-${returnedAt}`} stream={stream} version={version} contain />}
        <View style={[styles.glass, { position: 'absolute', start: 12, bottom: 12, paddingHorizontal: 12, paddingVertical: 6, maxWidth: '70%' }]}>
          <T variant="label" numberOfLines={1}>
            {t('{name} is sharing', { name: ownerName })}
          </T>
        </View>
        {!wide && handle}
      </Animated.View>
      {strip}
      {wide && <Animated.View style={{ width: along(0, 10) }} />}
      {wide && handle}
    </Animated.View>
  );
}
