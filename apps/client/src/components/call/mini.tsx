import { useEffect, useState } from 'react';
import { Animated, PanResponder, Platform, ScrollView, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent, type LayoutRectangle } from 'react-native';
import { Pressable } from '@/components/pressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useIsWide } from '@/hooks/use-layout';
import { timer } from '@/lib/format';
import { useCalls } from '@/state/calls';
import { colors, hoverFill, softShadow } from '@/theme';
import { Avatar } from '../avatar';
import { Icon, T, Tooltip, type IconName } from '../ui';
import { VideoView } from '../video-view';
import { isRTL, num, t } from '@/lib/i18n';
import { NetBadge, callName, netBadgeLabel, styles, useElapsed } from './shared';

/** What the floating Android window shows: just the other person's video (or mine, or their picture). */
export function PipCall() {
  const { call } = useCalls();
  const remote = call.remotes.find((r) => (r.video || r.screen) && !!r.stream?.getVideoTracks().length);
  const stream = remote?.stream ?? (!call.cameraOff ? call.localStream : null);
  const person = remote?.user ?? call.remotes[0]?.user ?? call.peer;
  return (
    <View style={[StyleSheet.absoluteFill, { zIndex: 100, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' }]}>
      {stream ? (
        <VideoView key={`pip-${stream.id}`} stream={stream} version={call.mediaVersion} mirror={!remote && call.frontCamera} contain={!!remote?.screen} />
      ) : (
        <Avatar user={person} size={64} showPresence={false} />
      )}
    </View>
  );
}

/**
 * Drag support for the floating call window. There's only ever one, so its state lives here and
 * survives minimize/restore. The window keeps its default anchor and moves with a translate,
 * clamped to the visible screen. Small movements stay taps, so the buttons inside keep working.
 */
export const miniDrag = (() => {
  const pan = new Animated.ValueXY();
  let offset = { x: 0, y: 0 };
  let box: LayoutRectangle | null = null;
  /** The window size when `box` was measured. */
  let boxScreen = { width: 0, height: 0 };
  let screen = { width: 0, height: 0, top: 0, bottom: 0, left: 0, right: 0 };
  /**
   * Where the window sits now, before the drag offset. On the web onLayout only fires when its size
   * changes (a ResizeObserver), not when a rotation moves it, so the measured spot is shifted by the
   * change in window size: it's anchored to the bottom and the end (the right edge; the left in
   * Persian). Using the stale spot pushed it off a phone turned back to portrait (user report).
   */
  const anchored = (): LayoutRectangle | null => {
    // Native onLayout reports moves too, so its measurement is already current.
    if (!box || !boxScreen.width || Platform.OS !== 'web') return box;
    const dx = isRTL() ? 0 : screen.width - boxScreen.width;
    return { ...box, x: box.x + dx, y: box.y + screen.height - boxScreen.height };
  };
  const clamp = (x: number, y: number) => {
    const b = anchored();
    if (!b || !screen.width) return { x, y };
    const m = 8;
    return {
      x: Math.min(Math.max(x, screen.left + m - b.x), screen.width - screen.right - m - b.width - b.x),
      y: Math.min(Math.max(y, screen.top + m - b.y), screen.height - screen.bottom - m - b.height - b.y),
    };
  };
  const settle = (x: number, y: number) => {
    offset = clamp(x, y);
    pan.setValue(offset);
  };
  // Browsers still fire a click after the mouse is released at the end of a drag.
  let draggedAt = 0;
  const release = (x: number, y: number) => {
    draggedAt = Date.now();
    settle(x, y);
  };
  const responder = PanResponder.create({
    // Capture only real drags so taps still reach the buttons underneath.
    onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dx) + Math.abs(g.dy) > 6,
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_, g) => pan.setValue(clamp(offset.x + g.dx, offset.y + g.dy)),
    onPanResponderRelease: (_, g) => release(offset.x + g.dx, offset.y + g.dy),
    onPanResponderTerminate: (_, g) => release(offset.x + g.dx, offset.y + g.dy),
  });
  return {
    /** True right after a drag ended: ignore the click that comes with letting go. */
    justDragged: () => Date.now() - draggedAt < 350,
    handlers: responder.panHandlers,
    transform: pan.getTranslateTransform(),
    setScreen: (next: typeof screen) => {
      // Measured before the window size was known: it was measured in this window.
      if (box && !boxScreen.width) boxScreen = { width: next.width, height: next.height };
      screen = next;
      settle(offset.x, offset.y);
    },
    onLayout: (e: LayoutChangeEvent) => {
      box = e.nativeEvent.layout;
      boxScreen = { width: screen.width, height: screen.height };
      settle(offset.x, offset.y);
    },
  };
})();

export function useMiniDrag() {
  const { width, height } = useWindowDimensions();
  const { top, bottom, left, right } = useSafeAreaInsets();
  // Keep it on screen after rotation / window resizes.
  useEffect(() => miniDrag.setScreen({ width, height, top, bottom, left, right }), [width, height, top, bottom, left, right]);
  return miniDrag;
}

/** Floating call window: the app stays usable underneath and the call keeps running. */
export function MiniCall() {
  const { call, toggleMic, hangUp, setMinimized, setMiniPreview } = useCalls();
  const { self: user } = useCalls();
  const wide = useIsWide();
  const [peopleOpen, setPeopleOpen] = useState(false);
  const elapsed = useElapsed(call.answeredAt);
  const withVideo = call.remotes.find((r) => r.video && r.stream?.getVideoTracks().length);
  // A live thumbnail of whoever is streaming (screen or camera); the viewer can hide it for the rest of the call.
  const preview = !!withVideo && call.miniPreview;
  const shown = withVideo ?? call.remotes[0];
  const drag = useMiniDrag();
  return (
    <Animated.View
      onLayout={drag.onLayout}
      style={[
        styles.mini,
        // Above the message composer (desktop) and the tab bar / composer (phones).
        { width: wide ? 280 : 240, bottom: wide ? 104 : 150, transform: drag.transform },
        Platform.OS === 'web' ? ({ ...softShadow('0 12px 36px rgba(0,0,0,0.45)'), cursor: 'grab', userSelect: 'none' } as object) : {},
      ]}>
      {/* The header and the button row are drag handles; the participant list keeps its own scroll. */}
      <View {...drag.handlers}>
        <Pressable onPress={() => !drag.justDragged() && setMinimized(false)} accessibilityLabel={t('Return to call')}>
          {preview && withVideo ? (
            <View style={{ height: wide ? 130 : 110, backgroundColor: colors.rail }}>
              <VideoView key={`mini-${withVideo.userId}`} stream={withVideo.stream} version={call.mediaVersion} contain={withVideo.screen} overlay />
            </View>
          ) : null}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, paddingBottom: 6 }}>
            {!preview && <Avatar user={shown?.user ?? call.peer} size={36} showPresence={false} ring={shown?.speaking ? colors.amber : colors.hairline} />}
            <View style={{ flex: 1, minWidth: 0 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <T variant="labelLg" numberOfLines={1} style={{ flexShrink: 1 }}>
                  {callName(call, shown?.user)}
                </T>
                <NetBadge q={shown?.net} size={18} label={netBadgeLabel(shown?.net, shown?.user?.displayName)} />
              </View>
              <T variant="bodySm" color={colors.amberText} style={{ fontVariant: ['tabular-nums'] }}>
                {timer(elapsed)}
                {call.isGroup ? ` · ${t('{n} in call', { n: num(call.remotes.length + 1) })}` : ''}
              </T>
            </View>
          </View>
        </Pressable>
      </View>
      {peopleOpen && call.isGroup && (
        <ScrollView style={{ maxHeight: 176 }} contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 6, gap: 8 }}>
          {[user, ...call.remotes.map((remote) => remote.user)].filter(Boolean).map((person) => (
            <View key={person!.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Avatar user={person} size={32} showPresence={false} ring={(person!.id === user?.id ? call.localSpeaking : call.remotes.find((remote) => remote.userId === person!.id)?.speaking) ? colors.amber : colors.hairline} />
              <T variant="label" numberOfLines={1} style={{ flex: 1 }}>
                {person!.id === user?.id ? t('You') : person!.displayName}
              </T>
            </View>
          ))}
        </ScrollView>
      )}
      <View {...drag.handlers} style={{ flexDirection: 'row', gap: 8, padding: 12, paddingTop: 6, justifyContent: 'flex-end' }}>
        <MiniButton icon={call.micMuted ? 'mic-off' : 'mic'} active={!call.micMuted} ring={!!call.localSpeaking} onPress={toggleMic} label={t('Microphone')} />
        {!!withVideo && (
          <MiniButton
            icon={call.miniPreview ? 'eye' : 'eye-off'}
            active={call.miniPreview}
            onPress={() => setMiniPreview(!call.miniPreview)}
            label={call.miniPreview ? t('Hide video preview') : t('Show video preview')}
          />
        )}
        {call.isGroup && (
          <MiniButton icon="users" active={peopleOpen} onPress={() => setPeopleOpen((open) => !open)} label={t('Show participants')} />
        )}
        <MiniButton icon="maximize-2" active={false} onPress={() => !drag.justDragged() && setMinimized(false)} label={t('Return to call')} />
        <Tooltip label={t('Hang up')}>
          <Pressable
            accessibilityLabel={t('Hang up')}
            onPress={hangUp}
            style={({ pressed, hovered }: any) => ({
              width: 52,
              height: 40,
              borderRadius: 20,
              // Like Leave group: a tinted surface with a red icon, not a loud red fill.
              backgroundColor: pressed || hovered ? colors.dangerTintStrong : colors.dangerTint,
              alignItems: 'center',
              justifyContent: 'center',
            })}>
            <Icon name="phone-off" size={18} color={colors.danger} />
          </Pressable>
        </Tooltip>
      </View>
    </Animated.View>
  );
}

export function MiniButton({ icon, active, onPress, label, ring }: { icon: IconName; active: boolean; onPress: () => void; label: string; ring?: boolean }) {
  return (
    <Tooltip label={label}>
      <Pressable
        accessibilityLabel={label}
        onPress={onPress}
        style={({ pressed, hovered }: any) => ({
          width: 40,
          height: 40,
          borderRadius: 20,
          // Lights up while I'm talking (others see the same on my avatar).
          borderWidth: 2,
          borderColor: ring ? colors.amber : 'transparent',
          backgroundColor: active ? colors.amberGlow : hoverFill({ pressed, hovered }, colors.surfaceHigh),
          alignItems: 'center',
          justifyContent: 'center',
        })}>
        <Icon name={icon} size={18} color={active ? colors.amberText : colors.text} />
      </Pressable>
    </Tooltip>
  );
}
