import * as Clipboard from 'expo-clipboard';
import { useEffect, useState } from 'react';
import { Animated, Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Pressable } from '@/components/pressable';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { useIsWide } from '@/hooks/use-layout';
import { meetingLink } from '@/lib/config';
import { timer } from '@/lib/format';
import { setImmersive } from '@/lib/immersive';
import { useCallAutoHide } from '@/lib/chat-prefs';
import { canSwitchCamera } from '@/lib/native-media';
import { enterPip, pipAvailable, useAutoPip } from '@/lib/pip';
import { isIos } from '@/lib/pwa-install';
import { enterNativePip, nativePipSupported, useInNativePip, useNativeAutoPip } from '@/lib/native-pip';
import { useCalls, type CallRemote } from '@/state/calls';
import { colors, hoverFill, pageStyle, radius } from '@/theme';
import { HandIcon, Icon, T, Tooltip } from './ui';
import { CallChatPanel } from './call-chat';
import { RemoteAudio } from './remote-audio';
import { VideoView } from './video-view';
import { num, t } from '@/lib/i18n';
import { ANDROID_BROWSER } from './chat/shared';
import { LevelMeter } from './call/level-meter';
import { CALL_CHAT_DOCK_WIDTH, CONTROLS_HIDE_MS, MenuItem, NetBadge, Notice, Panel, Person, callName, netBadgeLabel, styles, useAnchor, useChromeFade, useElapsed, webTransition } from './call/shared';
import { MiniCall, PipCall } from './call/mini';
import { RingingCall } from './call/ringing';
import { ChatToasts, MediaBlockedCard } from './call/notices';
import { AudioDevicePanel, CallInvitePanel, CallQualityPanel, CameraPanel, MicPanel, MoreSheet, ReactionsPopover } from './call/popovers';
import { CameraButton, DockButton, DockTile, MicButton, OutputButton } from './call/dock';
import { FloatingReaction, ScreenStage, SelfView, TileGrid } from './call/stage';
import { WatchCard, WatchSharePanel } from './call/watch';

export function CallOverlay() {
  const { call } = useCalls();
  // Android app: during a video call, leaving the app floats it in a small window (like Meet).
  const remoteVideo = call.remotes.find((r) => (r.video || r.screen) && !!r.stream?.getVideoTracks().length);
  const myVideo = !call.cameraOff && !!call.localStream?.getVideoTracks().length;
  useNativeAutoPip(call.phase === 'active' && (!!remoteVideo || myVideo), !!remoteVideo?.screen);
  const inPip = useInNativePip();
  if (call.phase === 'idle') return null;
  if (inPip && call.phase === 'active') return <PipCall />;
  const minimized = call.phase === 'active' && call.minimized;
  return (
    <View style={[StyleSheet.absoluteFill, { zIndex: 100 }]} pointerEvents="box-none">
      {minimized ? (
        <MiniCall />
      ) : (
        <View style={[StyleSheet.absoluteFill, pageStyle()]}>{call.phase === 'active' ? <ActiveCall /> : <RingingCall />}</View>
      )}
      {/* One persistent audio output per participant (web) — it keeps playing while minimized. */}
      {call.phase === 'active' &&
        call.remotes.map((r) => (
          <RemoteAudio
            key={r.userId}
            stream={r.stream}
            version={call.mediaVersion}
            outputDeviceId={call.audioOutputId}
            // The speaker button silences everyone, on top of each person's own volume.
            volume={call.speakerMuted ? 0 : (r.volume ?? 1)}
          />
        ))}
    </View>
  );
}

/** Stitch "Active Video Call": full-bleed remote, draggable self view, glass control dock. */
function ActiveCall() {
  const { call, hangUp, toggleMic, toggleCamera, toggleScreenShare, flipCamera, sendReaction, setMinimized, toggleSpeakerMute, toggleRaiseHand, lowerHand } = useCalls();
  const { self: user } = useCalls();
  const wide = useIsWide();
  const { width: windowWidth } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // Tap the stage to hide the controls (less visual noise), tap again to bring them back.
  const [controlsHidden, setControlsHidden] = useState(false);
  // They fade instead of snapping (user request), on phones as well as in the browser.
  const fade = useChromeFade(controlsHidden);
  // The bars also glide off their edge as they fade, the top one up and the dock down, instead of only
  // going see-through where they stand (Flock Issues: they left the phone's screen stiffly).
  const slideOff = (dy: number) =>
    fade
      ? { opacity: fade, transform: [{ translateY: fade.interpolate({ inputRange: [0, 1], outputRange: [dy, 0] }) }] }
      : { opacity: controlsHidden ? 0 : 1, transform: [{ translateY: controlsHidden ? dy : 0 }], ...webTransition('opacity', 'transform') };
  const chromeTop = slideOff(-24);
  const chromeBottom = slideOff(32);
  /** I chose not to see my own camera (it still goes out to the others). */
  const [selfHidden, setSelfHidden] = useState(false);
  // One panel at a time.
  const [panel, setPanel] = useState<Panel>(null);
  // The chat can be pinned: it then docks to the side and the stage makes room for it.
  const [chatPinned, setChatPinned] = useState(false);
  const chatDocked = wide && chatPinned;
  const chatVisible = chatDocked || panel === 'chat';
  const closeChat = () => {
    setChatPinned(false);
    if (panel === 'chat') setPanel(null);
  };
  const stageEnd = chatDocked ? CALL_CHAT_DOCK_WIDTH : 0;
  const toggle = (p: Exclude<Panel, null>) => setPanel((open) => (open === p ? null : p));
  // Popovers open right above the button that owns them: measure it first, then show.
  const [outX, outRef, measureOut] = useAnchor();
  const [reactX, reactRef, measureReact] = useAnchor();
  const [camX, camRef, measureCam] = useAnchor();
  const [micX, micRef, measureMic] = useAnchor();
  const [qualX, qualRef, measureQual] = useAnchor();
  const openAt = (measure: ReturnType<typeof useAnchor>[2], p: Exclude<Panel, null>) => {
    if (panel === p) return setPanel(null);
    measure(() => setPanel(p));
  };
  const [focusedScreen, setFocusedScreen] = useState<string | null>(null);
  // "Full width" on a shared screen collapses the participant strip so only the stream shows.
  // It is remembered per sharer and drops back to the normal layout when the screen closes.
  const [fullWidthSharer, setFullWidthSharer] = useState<string | null>(null);
  const [stage, setStage] = useState({ width: 0, height: 0 });
  // The stage area the call itself may use: everything except a pinned chat column.
  const stageBox = { width: Math.max(0, stage.width - stageEnd), height: stage.height };
  const [dockHeight, setDockHeight] = useState(180);
  const [headerHeight, setHeaderHeight] = useState(116);
  const chromePointer = controlsHidden ? 'none' : 'box-none';
  const elapsed = useElapsed(call.answeredAt);
  // Each participant announces when their video slot carries camera or screen.
  const hasVideo = (r: CallRemote) => r.video && !!r.stream?.getVideoTracks().length;
  const single = !call.isGroup && call.remotes.length <= 1 ? call.remotes[0] : undefined;
  const anyVideo = call.remotes.some(hasVideo) || !call.cameraOff || call.sharingScreen;
  // Video calls use the whole phone screen: status bar and navigation buttons hide (swipe from an edge to see them).
  useEffect(() => {
    setImmersive(anyVideo);
    return () => setImmersive(false);
  }, [anyVideo]);
  const anyScreen = call.remotes.some((r) => r.screen) || call.sharingScreen;
  const camOn = !call.cameraOff && !!call.localStream?.getVideoTracks().length;

  // Everyone on screen, me first.
  const people: Person[] = [
    {
      id: 'local',
      user,
      self: true,
      stream: camOn && !selfHidden ? call.localStream : null,
      video: camOn && !selfHidden,
      mirror: call.frontCamera,
      speaking: !!call.localSpeaking,
      audio: call.localStream,
      net: call.localNet,
      // A blocked microphone: the loader is on my tile, since I'm the one not connected (Flock Issues).
      muted: call.micMuted || call.mediaBlocked,
      deafened: call.speakerMuted,
      connecting: call.mediaBlocked,
      screen: call.sharingScreen,
      screenStream: call.sharingScreen ? call.screenStream : null,
      raised: call.raised,
    },
    ...call.remotes.map((r) => ({
      id: r.userId,
      user: r.user,
      stream: r.stream,
      video: hasVideo(r) && !r.screen,
      speaking: !!r.speaking,
      audio: r.stream,
      net: r.net,
      muted: r.muted,
      deafened: r.deafened,
      screen: r.screen && hasVideo(r),
      screenStream: r.screen && hasVideo(r) ? r.stream : null,
      // They are in the call; with my microphone blocked the missing link is mine, not theirs.
      connecting: !r.stream && !call.mediaBlocked,
      raised: call.raisedBy.includes(r.userId),
    })),
  ];
  if (!call.remotes.length) {
    people.push(
      call.isGroup || !call.peer
        ? { id: 'waiting', user: null, stream: null, video: false, placeholder: t('Waiting for others to join…') }
        : { id: 'peer', user: call.peer, stream: null, video: false, connecting: true },
    );
  }

  // Like Discord (user request): someone's share opens on the stage at first; tapping the sharer's tile
  // in the strip closes it, and the call goes back to the tiles, where their tile shows a dimmed,
  // now-and-then picture of the screen with "Watch screen" to open it again. My own share never opens
  // by itself (a screen showing itself is a hall of mirrors); my tile opens it.
  const sharers = [...call.remotes.filter((r) => r.screen && hasVideo(r)).map((r) => r.userId), ...(call.sharingScreen ? ['local'] : [])];
  const [dismissed, setDismissed] = useState<{ sharers: string; ids: string[] }>({ sharers: '', ids: [] });
  const sharersKey = sharers.join(',');
  // A sharer who stops and shares again opens on the stage again: whoever stopped is forgotten, adjusted
  // while rendering (React's pattern for state that follows a changed input).
  if (dismissed.sharers !== sharersKey) setDismissed({ sharers: sharersKey, ids: dismissed.ids.filter((id) => sharers.includes(id)) });
  const dismissedScreens = dismissed.ids;
  const shownScreen =
    focusedScreen && sharers.includes(focusedScreen)
      ? focusedScreen
      : (sharers.find((id) => id !== 'local' && !dismissedScreens.includes(id)) ?? null);
  const toggleScreen = (id: string) => {
    if (id === shownScreen) {
      setDismissed((d) => (d.ids.includes(id) ? d : { ...d, ids: [...d.ids, id] }));
      setFocusedScreen(null);
      setFullWidthSharer(null);
    } else {
      setFocusedScreen(id);
    }
  };
  const shownRemote = call.remotes.find((r) => r.userId === shownScreen);
  // A full-width shared screen takes the whole stage: the people strip collapses and is not shown,
  // so the viewer can watch the stream without the tiles beside it.
  // Someone's screen fills the stage: the controls a tap brings up fade away by themselves, so the
  // shared screen is never left half covered (user request). An open panel keeps them up.
  // Settings > Calls & audio sets the default; More can change it for this call only (Flock Issues).
  const autoHideDefault = useCallAutoHide();
  const [autoHideHere, setAutoHideHere] = useState<{ callId: string | null; on: boolean } | null>(null);
  const autoHide = autoHideHere && autoHideHere.callId === call.callId ? autoHideHere.on : autoHideDefault;
  useEffect(() => {
    if (!autoHide || controlsHidden || panel || !shownScreen) return;
    const id = setTimeout(() => setControlsHidden(true), CONTROLS_HIDE_MS);
    return () => clearTimeout(id);
  }, [autoHide, controlsHidden, panel, shownScreen]);
  const fullWidth = !!shownScreen && fullWidthSharer === shownScreen;
  const toggleFullWidth = () => setFullWidthSharer((current) => (current === shownScreen ? null : shownScreen));
  // One-to-one video: their camera fills the screen and mine floats in a corner.
  const fullBleed = !shownScreen && !!single && hasVideo(single) && !single.screen;
  // The front/back toggle sits on that floating preview; without it, it stays in the dock.
  const selfViewShown = fullBleed && camOn && !selfHidden;
  // With the controls hidden, the stage takes the room they leave. Both pads ride the fade above, so
  // the video grows with the controls instead of jumping (user report).
  // Clear the status pill and tags (they can wrap to a second line), with a little air below them.
  const padTopShown = insets.top + headerHeight + 6;
  const padTopHidden = insets.top + 12;
  const padBottomShown = dockHeight + insets.bottom + 4;
  const padBottomHidden = insets.bottom + 12;
  // The resting number the browser transitions, or the interpolation the phone animates.
  const pad = (shown: number, hidden: number) =>
    fade ? fade.interpolate({ inputRange: [0, 1], outputRange: [hidden, shown] }) : controlsHidden ? hidden : shown;
  const padTop = pad(padTopShown, padTopHidden);
  const padBottom = pad(padBottomShown, padBottomHidden);
  const stagePad = { paddingTop: padTop, paddingBottom: padBottom, ...webTransition('padding-top', 'padding-bottom') };
  // Overlays that only take a number (the floating self view) use the resting position.
  const padBottomNow = controlsHidden ? padBottomHidden : padBottomShown;

  // Meeting rooms are invited to by sharing their link; group calls by picking people.
  const canInvite = call.isGroup && !call.guest && !call.room;
  const [linkCopied, setLinkCopied] = useState(false);
  const copyMeetingLink = async () => {
    if (!call.room) return;
    await Clipboard.setStringAsync(meetingLink(call.room.code));
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 2000);
  };
  // The other person's video floats in a small window when the user leaves the tab/app (web).
  const pipStream = call.remotes.find((r) => (r.video || r.screen) && !!r.stream?.getVideoTracks().length)?.stream ?? null;
  useAutoPip(pipStream, call.phase === 'active' && !!pipStream);
  const canPip = (pipAvailable && !!pipStream) || (nativePipSupported && (!!pipStream || camOn));
  // Front/back toggle: phones (native), and browsers that see more than one camera.
  const canFlip = (canSwitchCamera || (Platform.OS === 'web' && call.videoDevices.length > 1)) && !call.cameraOff;
  // A chevron on the camera button opens the camera list, like the mic and speaker buttons. Computers
  // only: phones, in the browser too, just flip front/back. Picking a camera also turns it on.
  const canSwitchCameras = Platform.OS === 'web' && !ANDROID_BROWSER && !isIos();
  // Phones keep the essentials in the dock and the rest behind "More". Their buttons shrink a little
  // so five of them plus the hang-up button still fit on a small screen.
  // The front/back toggle joins the dock only when my floating preview (which carries it) isn't shown.
  const dockSize = wide ? 54 : Math.max(34, Math.min(46, Math.floor((windowWidth - 125) / 5)));
  const raisedCount = (call.raised ? 1 : 0) + call.raisedBy.length;
  const raisedText =
    raisedCount > 1
      ? t('{count} people raised their hands', { count: num(raisedCount) })
      : call.raised
        ? t('You raised your hand')
        : t('{name} raised a hand', { name: call.remotes.find((r) => call.raisedBy.includes(r.userId))?.user?.displayName ?? t('Someone') });
  // Phones (Stitch "Call Controls & Options"): the dock holds mic, speaker, camera, chat and hang-up,
  // in one row; raise hand, screen sharing and everything else are behind "More" (Flock Issues), whose
  // sheet opens with a row of quick reactions.
  const moreItems: MenuItem[] = [
    // Phones keep raise hand and screen sharing here instead of on the dock.
    ...(!wide && call.isGroup ? [{ hand: true, label: call.raised ? t('Lower hand') : t('Raise hand'), active: call.raised, onPress: toggleRaiseHand }] : []),
    ...(!wide
      ? [{ icon: 'monitor' as const, label: call.sharingScreen ? t('Stop sharing') : t('Share screen'), active: call.sharingScreen, onPress: () => void toggleScreenShare() }]
      : []),
    ...(canPip ? [{ icon: 'minimize-2' as const, label: t('Picture in picture'), onPress: () => (nativePipSupported ? void enterNativePip() : void enterPip(pipStream)) }] : []),
    ...(camOn ? [{ icon: selfHidden ? ('eye' as const) : ('eye-off' as const), label: selfHidden ? t('Show my video') : t('Hide my video'), onPress: () => setSelfHidden((h) => !h) }] : []),
    { icon: 'sliders', label: t('Call quality'), onPress: () => setPanel('quality') },
    // Lit while on; a press changes it for this call only, the default in Settings stays as it is.
    { icon: 'eye-off', label: t('Hide call controls automatically'), active: autoHide, onPress: () => setAutoHideHere({ callId: call.callId, on: !autoHide }) },
    ...(canInvite ? [{ icon: 'user-plus' as const, label: t('Invite to call'), onPress: () => setPanel('invite') }] : []),
    ...(call.room ? [{ icon: 'link' as const, label: t('Copy meeting link'), onPress: () => void copyMeetingLink() }] : []),
    { icon: 'tv' as const, label: t('Watch together'), active: !!call.sharedMedia, onPress: () => setPanel('watch') },
    { icon: 'minimize-2', label: t('Minimize call'), onPress: () => setMinimized(true), full: true },
  ];
  // Phone dock: six equal columns across the panel (every gap between buttons the same).
  const tileSize = Math.max(38, Math.min(50, Math.floor((Math.min(windowWidth, 520) - 16 - 20) / 6) - 12));

  // Phone, others' cameras still off (the grid): the flip button sits on my own tile instead of the dock.
  const flipOnTile = (!wide || !canSwitchCameras) && canFlip && !selfHidden && !shownScreen && !(fullBleed && single);

  return (
    <View style={{ flex: 1, backgroundColor: colors.canvas }} onLayout={(e) => setStage({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}>
      {/* Remote stage — tap closes an open panel, otherwise toggles the controls */}
      <Pressable
        style={[StyleSheet.absoluteFill, stageEnd ? { end: stageEnd } : null]}
        onPress={() => {
          // A pinned chat is part of the layout, not a popover: only its own close button shuts it.
          if (panel && !(chatDocked && panel === 'chat')) setPanel(null);
          else setControlsHidden((h) => !h);
        }}
        accessibilityLabel={t('Show or hide controls')}
        {...(Platform.OS === 'web' ? { tabIndex: -1 } : {})}>
        {shownScreen ? (
          <ScreenStage
            stream={shownScreen === 'local' ? call.screenStream : shownRemote?.stream}
            ownerName={shownScreen === 'local' ? t('You') : (shownRemote?.user?.displayName ?? t('Someone'))}
            ownerSpeaking={shownScreen === 'local' ? !!call.localSpeaking : !!shownRemote?.speaking}
            people={people}
            version={call.mediaVersion}
            padStyle={stagePad}
            fullWidth={fullWidth}
            shownId={shownScreen}
            onToggleScreen={toggleScreen}
            onToggleFullWidth={toggleFullWidth}
          />
        ) : fullBleed && single ? (
          <View style={{ flex: 1, borderWidth: 2, borderColor: single.speaking ? colors.amber : 'transparent' }}>
            <VideoView key={`remote-${single.userId}-${call.mediaVersion}`} stream={single.stream} />
            <Animated.View style={[styles.glass, { position: 'absolute', start: 16, bottom: padBottom, paddingHorizontal: 12, paddingVertical: 5, flexDirection: 'row', gap: 6, alignItems: 'center' }, webTransition('bottom') as object]}>
              <T variant="label">{callName(call, single.user)}</T>
              {single.muted && <Icon name="mic-off" size={14} color={colors.danger} />}
              {single.deafened && <Icon name="volume-x" size={14} color={colors.danger} />}
              <NetBadge q={single.net} size={18} label={netBadgeLabel(single.net, single.user?.displayName)} />
            </Animated.View>
            <Animated.View style={[{ position: 'absolute', end: 16, bottom: padBottom }, webTransition('bottom') as object]}>
              <LevelMeter stream={single.stream} speaking={single.speaking} version={call.mediaVersion} height={36} />
            </Animated.View>
          </View>
        ) : (
          <TileGrid
            people={people}
            version={call.mediaVersion}
            padStyle={stagePad}
            onFlip={flipOnTile ? flipCamera : undefined}
            onOpenScreen={toggleScreen}
          />
        )}
      </Pressable>

      {/* Reactions float from the bottom of the screen to the top */}
      <View style={[StyleSheet.absoluteFill, stageEnd ? { end: stageEnd } : null]} pointerEvents="none">
        {call.reactions.map((r) => (
          <FloatingReaction key={r.key} reaction={r} stage={stageBox} />
        ))}
      </View>

      <SafeAreaView style={[{ flex: 1, justifyContent: 'space-between' }, stageEnd ? { marginEnd: stageEnd } : null]} pointerEvents="box-none">
        {/* Top status */}
        <Animated.View
          style={[{ padding: 16, flexDirection: 'row', alignItems: 'flex-start', gap: 12 }, chromeTop]}
          pointerEvents={chromePointer}
          onLayout={(e) => setHeaderHeight(e.nativeEvent.layout.height)}>
          {/* The badges sit beside the timer on one line (user request), and wrap under it only when the
              screen is too narrow; the stage below gets the height a second line took. */}
          <View style={{ flex: 1, minWidth: 0, gap: 8, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }}>
            <View style={[styles.glass, { flexDirection: 'row', alignItems: 'center', gap: 10, paddingStart: 16, paddingEnd: 6, paddingVertical: 6, maxWidth: '100%' }]}>
              <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: colors.amber }} />
              <T variant="labelLg" style={{ fontSize: 16, fontVariant: ['tabular-nums'] }}>
                {timer(elapsed)}
              </T>
              <T variant="labelLg" color={colors.textMuted}>
                •
              </T>
              <T variant="labelLg" style={{ fontSize: 16, flexShrink: 1 }} numberOfLines={1}>
                {callName(call, single?.user)}
              </T>
              <Tooltip label={t('Watch together')}>
                <Pressable
                  accessibilityLabel={t('Watch together')}
                  onPress={() => setPanel((open) => (open === 'watch' ? null : 'watch'))}
                  hitSlop={8}
                  style={({ pressed }) => ({
                    padding: 7,
                    borderRadius: 16,
                    backgroundColor: panel === 'watch' || call.sharedMedia ? colors.amberTint : pressed ? colors.surfaceHighest : colors.surfaceHigh,
                  })}>
                  <Icon name="tv" size={16} color={panel === 'watch' || call.sharedMedia ? colors.amberText : colors.text} />
                </Pressable>
              </Tooltip>
              <Tooltip label={t('Minimize call')}>
                <Pressable
                  accessibilityLabel={t('Minimize call')}
                  onPress={() => setMinimized(true)}
                  hitSlop={8}
                  style={({ pressed }) => ({ padding: 7, borderRadius: 16, backgroundColor: pressed ? colors.surfaceHighest : colors.surfaceHigh })}>
                  <Icon name="minimize-2" size={16} color={colors.text} />
                </Pressable>
              </Tooltip>
            </View>
            <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
              <View style={[styles.tag, { backgroundColor: colors.tealTint }]}>
                <Icon name="wifi" size={13} color={colors.teal} />
                <T variant="label" color={colors.teal}>
                  {anyScreen ? t('Screen') : anyVideo ? t('HD Video') : t('Voice')}
                </T>
              </View>
              {call.isGroup && (
                <View style={[styles.tag, { backgroundColor: colors.surfaceHigh }]}>
                  <Icon name="users" size={13} color={colors.text} />
                  <T variant="label">{t('{n} in call', { n: num(call.remotes.length + 1) })}</T>
                </View>
              )}
              {!!call.localNet && call.localNet !== 'good' && (
                <View style={[styles.tag, { backgroundColor: call.localNet === 'poor' ? colors.dangerTint : colors.amberTint }]}>
                  <Icon name={call.localNet === 'poor' ? 'wifi-off' : 'wifi'} size={13} color={call.localNet === 'poor' ? colors.danger : colors.amberText} />
                  <T variant="label" color={call.localNet === 'poor' ? colors.danger : colors.amberText}>
                    {call.localNet === 'poor' ? t('Your connection is very weak') : t('Your connection is weak')}
                  </T>
                </View>
              )}
              {call.noiseMode !== 'off' && (
                <View style={[styles.tag, { backgroundColor: colors.amberTint }]}>
                  <Icon name="wind" size={13} color={colors.amberText} />
                  <T variant="label" color={colors.amberText}>
                    {call.noiseMode === 'strong' ? t('Strong (AI)') : t('Noise cancellation')}
                  </T>
                </View>
              )}
            </View>
          </View>
        </Animated.View>

        {/* Bottom controls */}
        {/* Only the buttons set the stage's bottom space: notices and the raised-hand banner float above
            them over the video, so they never push the stage around. */}
        <Animated.View style={[{ padding: wide ? 12 : 8, gap: 10, alignItems: 'center' }, chromeBottom]} pointerEvents={chromePointer}>
          {!!call.notice && !call.mediaBlocked && (
            <View style={[styles.glass, { paddingHorizontal: 14, paddingVertical: 8, maxWidth: '100%' }]}>
              <Notice text={call.notice} />
            </View>
          )}
          {!!call.audioIssue && (
            <View style={[styles.glass, { paddingHorizontal: 14, paddingVertical: 8, borderColor: colors.amber, maxWidth: '100%' }]}>
              <Notice
                text={
                  call.audioIssue === 'send'
                    ? t("Your microphone isn't sending audio — check that it's connected and allowed.")
                    : t("Not receiving the other person's audio — their microphone may be off or blocked.")
                }
              />
            </View>
          )}
          {raisedCount > 0 && (
            <View style={[styles.glass, { paddingHorizontal: 14, paddingVertical: 8, maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 10, borderColor: colors.amber }]}>
              <HandIcon size={18} color={colors.amberText} />
              <T variant="body" style={{ flexShrink: 1 }}>
                {raisedText}
              </T>
              {call.raised && (
                <Tooltip label={t('Lower hand')}>
                  <Pressable
                    onPress={lowerHand}
                    accessibilityLabel={t('Lower hand')}
                    style={({ pressed, hovered }: any) => ({
                      paddingHorizontal: 12,
                      paddingVertical: 5,
                      borderRadius: radius.pill,
                      backgroundColor: hoverFill({ pressed, hovered }, colors.surfaceHigh),
                    })}>
                    <T variant="label" color={colors.amberText}>
                      {t('Lower hand')}
                    </T>
                  </Pressable>
                </Tooltip>
              )}
            </View>
          )}
          <View onLayout={(e) => setDockHeight(e.nativeEvent.layout.height + (wide ? 24 : 16))} style={{ alignSelf: 'stretch', alignItems: 'center' }}>
          {!wide ? (
            <View style={[styles.glass, { borderRadius: radius.xl, padding: 10, gap: 10, width: '100%', maxWidth: 520 }]}>
              <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
                <DockTile label={call.micMuted ? t('Unmute') : t('Mute')} on={!call.micMuted}>
                  <View ref={micRef} collapsable={false}>
                    <MicButton muted={call.micMuted} speaking={!!call.localSpeaking} panelOpen={panel === 'mic'} onToggle={toggleMic} onOpenPanel={() => openAt(measureMic, 'mic')} size={tileSize} />
                  </View>
                </DockTile>
                <DockTile label={t('Speaker')} on={!call.speakerMuted}>
                  <View ref={outRef} collapsable={false}>
                    <OutputButton muted={call.speakerMuted} panelOpen={panel === 'audio'} onToggleMute={toggleSpeakerMute} onOpenPanel={() => openAt(measureOut, 'audio')} size={tileSize} />
                  </View>
                </DockTile>
                <DockTile label={t('Video')} on={!call.cameraOff}>
                  <View ref={camRef} collapsable={false}>
                    <CameraButton
                      off={call.cameraOff}
                      panelOpen={panel === 'cameras'}
                      onToggle={toggleCamera}
                      onOpenPanel={() => openAt(measureCam, 'cameras')}
                      canSwitch={canSwitchCameras}
                      size={tileSize}
                    />
                  </View>
                </DockTile>
                <DockTile label={t('Chat')} on={chatVisible}>
                  <DockButton icon="message-square" active={chatVisible} onPress={chatVisible ? closeChat : () => toggle('chat')} label={t('Call chat')} badge={chatVisible ? 0 : call.chatUnread} size={tileSize} />
                </DockTile>
                <DockTile label={t('More')} on={panel === 'more' || call.sharingScreen}>
                  <DockButton icon="more-horizontal" active={panel === 'more' || call.sharingScreen} onPress={() => toggle('more')} label={t('More options')} size={tileSize} />
                </DockTile>
                <DockTile label={t('Leave')} danger>
                  <Pressable
                    accessibilityLabel={t('Hang up')}
                    onPress={hangUp}
                    style={({ pressed }) => ({
                      width: tileSize,
                      height: tileSize,
                      borderRadius: tileSize / 2,
                      backgroundColor: pressed ? colors.dangerTintStrong : colors.dangerTint,
                      alignItems: 'center',
                      justifyContent: 'center',
                      transform: [{ scale: pressed ? 0.94 : 1 }],
                    })}>
                    <Icon name="phone-off" size={Math.round(tileSize * 0.41)} color={colors.danger} />
                  </Pressable>
                </DockTile>
              </View>
              {/* Flip lives only on my own picture (the self view or my tile), never in the dock (Flock Issues). */}
            </View>
          ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: wide ? 14 : 8, maxWidth: '100%' }}>
            {/* One panel like the phone dock: the same rounded corners, hang-up inside at the end. */}
            <View style={[styles.glass, { flexDirection: 'row', alignItems: 'center', gap: wide ? 8 : 5, padding: wide ? 10 : 5, borderRadius: radius.xl, flexShrink: 1 }]}>
              <View ref={micRef} collapsable={false}>
                <MicButton muted={call.micMuted} speaking={!!call.localSpeaking} panelOpen={panel === 'mic'} onToggle={toggleMic} onOpenPanel={() => openAt(measureMic, 'mic')} size={dockSize} />
              </View>
              <View ref={outRef} collapsable={false}>
                <OutputButton muted={call.speakerMuted} panelOpen={panel === 'audio'} onToggleMute={toggleSpeakerMute} onOpenPanel={() => openAt(measureOut, 'audio')} size={dockSize} />
              </View>
              <View ref={camRef} collapsable={false}>
                <CameraButton
                  off={call.cameraOff}
                  panelOpen={panel === 'cameras'}
                  onToggle={toggleCamera}
                  onOpenPanel={() => openAt(measureCam, 'cameras')}
                  canSwitch={canSwitchCameras}
                  size={dockSize}
                />
              </View>
              {wide && (
                <DockButton icon="monitor" active={call.sharingScreen} onPress={() => void toggleScreenShare()} label={call.sharingScreen ? t('Stop sharing') : t('Share screen')} size={dockSize} />
              )}
              {wide && (
                <View ref={reactRef} collapsable={false}>
                  <DockButton icon="smile" active={panel === 'reactions'} onPress={() => openAt(measureReact, 'reactions')} label={t('Reactions')} size={dockSize} />
                </View>
              )}
              {wide && call.isGroup && <DockButton hand active={call.raised} onPress={toggleRaiseHand} label={call.raised ? t('Lower hand') : t('Raise hand')} size={dockSize} />}
              <DockButton icon="message-square" active={chatVisible} onPress={chatVisible ? closeChat : () => toggle('chat')} label={t('Call chat')} badge={chatVisible ? 0 : call.chatUnread} size={dockSize} />
              {wide ? (
                <>
                  {camOn && (
                    <DockButton icon={selfHidden ? 'eye' : 'eye-off'} active={selfHidden} onPress={() => setSelfHidden((h) => !h)} label={selfHidden ? t('Show my video') : t('Hide my video')} size={dockSize} />
                  )}
                  {canPip && <DockButton icon="minimize-2" active={false} onPress={() => (nativePipSupported ? void enterNativePip() : void enterPip(pipStream))} label={t('Picture in picture')} size={dockSize} />}
                  <View ref={qualRef} collapsable={false}>
                    <DockButton icon="sliders" active={panel === 'quality'} onPress={() => openAt(measureQual, 'quality')} label={t('Call quality')} size={dockSize} />
                  </View>
                  {canInvite && <DockButton icon="user-plus" active={panel === 'invite'} onPress={() => toggle('invite')} label={t('Invite to call')} size={dockSize} />}
                  {!!call.room && <DockButton icon={linkCopied ? 'check' : 'link'} active={linkCopied} onPress={() => void copyMeetingLink()} label={t('Copy meeting link')} size={dockSize} />}
                </>
              ) : (
                <DockButton icon="more-horizontal" active={panel === 'more' || call.sharingScreen} onPress={() => toggle('more')} label={t('More options')} size={dockSize} />
              )}
              <Tooltip label={t('Hang up')}>
                <Pressable
                  accessibilityLabel={t('Hang up')}
                  onPress={hangUp}
                  style={({ pressed, hovered }: any) => ({
                    // As tall as the other buttons (it lives in the same panel), a little wider.
                    width: Math.round(dockSize * 1.35),
                    height: dockSize,
                    borderRadius: dockSize / 2,
                    marginStart: 6,
                    // Like Leave group: a tinted surface with a red icon, not a loud red fill.
                    backgroundColor: pressed || hovered ? colors.dangerTintStrong : colors.dangerTint,
                    alignItems: 'center',
                    justifyContent: 'center',
                  })}>
                  <Icon name="phone-off" size={Math.round(dockSize * 0.42)} color={colors.danger} />
                </Pressable>
              </Tooltip>
            </View>
          </View>
          )}
          </View>
        </Animated.View>
      </SafeAreaView>

      {/* Watch together: the shared link's player floats over the stage while everyone watches. */}
      <WatchCard top={insets.top + headerHeight + 8} endInset={stageEnd} stage={stageBox} />

      {selfViewShown && (
        <SelfView
          stage={stage}
          topReserve={controlsHidden ? insets.top + 16 : insets.top + (wide ? 16 : 108)}
          bottomReserve={padBottomNow + 4}
          speaking={!!call.localSpeaking}
          onPress={() => {}}>
          <VideoView key={`local-cam-${call.mediaVersion}-${single?.stream?.id ?? ''}`} stream={call.localStream} mirror={call.frontCamera} muted overlay />
          <T variant="label" style={{ position: 'absolute', start: 10, bottom: 8 }}>
            {t('You')}
          </T>
          {canFlip && (
            // Its own corner with some breathing room (the name sits at the other one), clear of the rounded edge.
            <View style={{ position: 'absolute', end: 10, bottom: 10 }} pointerEvents="box-none">
              <Tooltip label={t('Switch camera')}>
                <Pressable
                  accessibilityLabel={t('Switch camera')}
                  onPress={flipCamera}
                  hitSlop={6}
                  style={({ pressed, hovered }: any) => ({
                    width: 34,
                    height: 34,
                    borderRadius: 17,
                    backgroundColor: pressed || hovered ? 'rgba(0,0,0,0.75)' : 'rgba(0,0,0,0.5)',
                    alignItems: 'center',
                    justifyContent: 'center',
                  })}>
                  <Icon name="refresh-ccw" size={16} color="#fff" />
                </Pressable>
              </Tooltip>
            </View>
          )}
          <View style={{ position: 'absolute', end: 8, bottom: 8 }}>
            <LevelMeter stream={call.localStream} speaking={!!call.localSpeaking} silent={call.micMuted} version={call.mediaVersion} height={24} />
          </View>
          {call.raised && (
            <View style={[styles.glass, { position: 'absolute', start: 8, top: 8, paddingHorizontal: 7, paddingVertical: 2, borderColor: colors.amber, backgroundColor: colors.amberTint }]}>
              <HandIcon size={16} color={colors.amberText} />
            </View>
          )}
        </SelfView>
      )}

      {/* New chat messages pop up over the stage while the chat isn't open, then fade away. */}
      <ChatToasts messages={call.chat} hidden={chatVisible} bottom={(controlsHidden ? 12 : dockHeight + 8) + insets.bottom} onOpen={() => setPanel('chat')} />

      {chatVisible && (
        <CallChatPanel
          onClose={closeChat}
          pinned={chatDocked}
          // Only a wide screen has room for a pinned column; phones keep the floating panel.
          onTogglePin={wide ? () => { setPanel('chat'); setChatPinned((pinned) => !pinned); } : undefined}
          dockWidth={CALL_CHAT_DOCK_WIDTH}
        />
      )}
      {panel === 'quality' && <CallQualityPanel onClose={() => setPanel(null)} bottom={dockHeight + insets.bottom} anchorX={wide ? qualX : null} stageWidth={stage.width} />}
      {panel === 'invite' && <CallInvitePanel onClose={() => setPanel(null)} />}
      {panel === 'watch' && <WatchSharePanel onClose={() => setPanel(null)} />}
      {panel === 'audio' && <AudioDevicePanel onClose={() => setPanel(null)} bottom={dockHeight + insets.bottom} anchorX={outX} stageWidth={stage.width} />}
      {panel === 'cameras' && <CameraPanel onClose={() => setPanel(null)} bottom={dockHeight + insets.bottom} anchorX={camX} stageWidth={stage.width} />}
      {panel === 'reactions' && (
        <ReactionsPopover
          onPick={(emoji) => {
            sendReaction(emoji);
            setPanel(null);
          }}
          onClose={() => setPanel(null)}
          bottom={dockHeight + insets.bottom}
          anchorX={reactX}
          stageWidth={stage.width}
        />
      )}
      {call.mediaBlocked && <MediaBlockedCard />}
      {panel === 'mic' && <MicPanel onClose={() => setPanel(null)} bottom={dockHeight + insets.bottom} anchorX={micX} stageWidth={stage.width} />}
      {panel === 'more' && (
        <MoreSheet
          items={moreItems}
          onClose={() => setPanel(null)}
          bottom={dockHeight + insets.bottom}
          onReact={(emoji) => {
            sendReaction(emoji);
            setPanel(null);
          }}
        />
      )}
    </View>
  );
}
