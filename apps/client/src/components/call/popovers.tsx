import { useEffect, useState, type ReactNode } from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { Pressable } from '@/components/pressable';

import { api } from '@/lib/api';
import { outputInUse, type AudioDeviceChoice } from '@/lib/native-media';
import { getNoisePreference, strongNoiseSupported } from '@/lib/noise';
import { setCallChatSounds, setReactionSounds, useCallSoundSettings } from '@/lib/call-sounds';
import { STREAM_PRESETS, useCalls, type StreamFps, type StreamQuality, type VoiceBitrate } from '@/state/calls';
import { useConversation } from '@/state/chat-store';
import { appear, colors, fadeIn, hoverFill, radius } from '@/theme';
import { Avatar } from '../avatar';
import { Button, HandIcon, Icon, T, Tooltip, type IconName, UnreadBadge } from '../ui';
import type { User } from '@/lib/types';
import { EmojiPicker } from '../emoji-picker';
import { Slider, SwitchRow } from '../controls';
import { num, t } from '@/lib/i18n';
import { playTestTone } from '@/lib/test-tone';
import { LevelMeter } from '../call/level-meter';
import { MediaHelpNote, MenuItem, REACTIONS, styles } from './shared';

/**
 * The reaction emoji, shown only while the smile button is open; picking one closes it. "+" swaps in the
 * full emoji list without a frame of its own: the Popover already draws one (user report: two boxes).
 */
export function ReactionsPopover({
  onPick,
  onClose,
  bottom,
  anchorX,
  stageWidth,
}: {
  onPick: (emoji: string) => void;
  onClose: () => void;
  bottom: number;
  anchorX: number | null;
  stageWidth: number;
}) {
  // "+" opens the full emoji list: any emoji can be sent, and the rest use the default reaction sound.
  const [more, setMore] = useState(false);
  return (
    <Popover
      onClose={onClose}
      bottom={bottom}
      anchorX={anchorX}
      stageWidth={stageWidth}
      flush={more}
      width={more ? Math.min(380, Math.max(260, (stageWidth || 400) - 24)) : Math.min(380, 62 * REACTIONS.length + 46)}>
      {more ? (
        <View {...fadeIn}>
          <EmojiPicker onPick={(emoji) => onPick(emoji)} onClose={() => setMore(false)} closeOnPick maxHeight={240} framed={false} style={{ maxWidth: '100%' }} />
        </View>
      ) : (
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 2 }}>
          {REACTIONS.map((e) => (
            <Tooltip key={e} label={t('React with {emoji}', { emoji: e })}>
              <Pressable
                accessibilityLabel={t('React with {emoji}', { emoji: e })}
                onPress={() => onPick(e)}
                style={({ pressed, hovered }: any) => ({
                  paddingHorizontal: 11,
                  paddingVertical: 6,
                  borderRadius: radius.pill,
                  backgroundColor: pressed || hovered ? colors.surfaceHighest : 'transparent',
                  transform: [{ scale: pressed ? 1.15 : 1 }],
                })}>
                <T style={{ fontSize: 24 }}>{e}</T>
              </Pressable>
            </Tooltip>
          ))}
          <Tooltip label={t('More reactions')}>
            <Pressable
              accessibilityLabel={t('More reactions')}
              onPress={() => setMore(true)}
              style={({ pressed, hovered }: any) => ({
                paddingHorizontal: 11,
                paddingVertical: 6,
                borderRadius: radius.pill,
                backgroundColor: pressed || hovered ? colors.surfaceHighest : 'transparent',
              })}>
              <Icon name="plus" size={20} color={colors.textMuted} />
            </Pressable>
          </Tooltip>
        </View>
      )}
    </Popover>
  );
}

/** Camera list: which webcam the call sends. Switching swaps the track; the call keeps running. */
export function CameraPanel({ onClose, bottom, anchorX, stageWidth }: { onClose: () => void; bottom: number; anchorX: number | null; stageWidth: number }) {
  const { call, selectVideoDevice, refreshVideoDevices } = useCalls();
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    void refreshVideoDevices();
  }, [refreshVideoDevices]);
  const pick = async (deviceId: string) => {
    if (busy) return;
    setBusy(deviceId);
    try {
      await selectVideoDevice(deviceId);
    } finally {
      setBusy(null);
    }
    onClose();
  };
  return (
    <Popover title={t('Camera settings')} onClose={onClose} bottom={bottom} anchorX={anchorX} stageWidth={stageWidth}>
      {call.videoDevices.map((device) => {
        const selected = !call.cameraOff && device.id === call.videoDeviceId;
        return (
          <Tooltip key={device.id} label={device.label} style={{ alignSelf: 'stretch' }}>
            <Pressable
              disabled={busy !== null}
              onPress={() => void pick(device.id)}
              accessibilityLabel={device.label}
              style={({ pressed, hovered }: any) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                minHeight: 44,
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderRadius: radius.lg,
                borderWidth: 1,
                borderColor: selected ? colors.amber : colors.surfaceHighest,
                backgroundColor: selected ? colors.amberTint : hoverFill({ pressed, hovered }, colors.surfaceHigh),
              })}>
              <Icon name={busy === device.id ? 'loader' : selected ? 'check-circle' : 'circle'} size={17} color={selected ? colors.amberText : colors.textMuted} />
              <T variant="body" style={{ flex: 1 }} numberOfLines={2}>
                {device.label}
              </T>
            </Pressable>
          </Tooltip>
        );
      })}
      {!call.videoDevices.length && <T color={colors.textMuted}>{t('No camera found. Connect one and try again.')}</T>}
      <T variant="bodySm" color={colors.textMuted}>
        {t('Switching cameras keeps the call connected.')}
      </T>
    </Popover>
  );
}

/**
 * Live level of every microphone while the mic panel is open: a short-lived getUserMedia per device
 * feeds the existing LevelMeter analyser. All tracks stop when the panel closes; a device that can't
 * be opened just has no bars.
 */
export function useInputDeviceMeters(all: AudioDeviceChoice[], selected: string) {
  // On a phone, opening a microphone moves the whole call's sound to its route: listening to all of them in turn
  // took the sound off the headset (Flock Issues). Only the one in use is metered there.
  const devices = all.some((device) => device.route) ? all.filter((device) => device.id === selected) : all;
  const [meters, setMeters] = useState<Record<string, MediaStream | null>>({});
  const key = devices.map((device) => device.id).join('|');
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return;
    let cancelled = false;
    const opened: MediaStream[] = [];
    const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    void (async () => {
      for (const device of devices) {
        if (cancelled) break;
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: device.id === 'default' ? base : { ...base, deviceId: { exact: device.id } },
          });
          if (cancelled) {
            stream.getTracks().forEach((track) => track.stop());
            break;
          }
          opened.push(stream);
          setMeters((current) => ({ ...current, [device.id]: stream }));
        } catch {
          if (!cancelled) setMeters((current) => ({ ...current, [device.id]: null }));
        }
      }
    })();
    return () => {
      cancelled = true;
      opened.forEach((stream) => stream.getTracks().forEach((track) => track.stop()));
      setMeters({});
    };
    // The device id list is the identity of this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return meters;
}

/** Microphone popover: noise cancellation, live input levels and the input device. */
export function MicPanel({ onClose, bottom, anchorX, stageWidth }: { onClose: () => void; bottom: number; anchorX?: number | null; stageWidth?: number }) {
  const { call, setNoiseMode, refreshAudioDevices, selectAudioInput } = useCalls();
  useEffect(() => {
    void refreshAudioDevices();
  }, [refreshAudioDevices]);
  const inputs = call.audioDevices.filter((device) => device.kind === 'input');
  const meters = useInputDeviceMeters(inputs, call.audioInputId);
  const on = call.noiseMode !== 'off';
  const strong = strongNoiseSupported();
  const toggleNoise = (next: boolean) => {
    if (!next) return setNoiseMode('off');
    const preferred = getNoisePreference();
    setNoiseMode(preferred !== 'off' ? preferred : strong ? 'strong' : 'standard');
  };
  return (
    <Popover title={t('Microphone')} onClose={onClose} bottom={bottom} anchorX={anchorX} stageWidth={stageWidth}>
      <Tooltip label={t('Noise cancellation')} style={{ alignSelf: 'stretch' }}>
        <SwitchRow framed label={t('Noise cancellation')} description={t('Filters out keyboard, fan and background noise.')} value={on} onChange={(next) => void toggleNoise(next)} />
      </Tooltip>
      {on && strong && (
        <ChoiceRow
          values={['standard', 'strong'] as const}
          value={call.noiseMode === 'strong' ? 'strong' : 'standard'}
          label={t('Strength')}
          display={(v) => (v === 'strong' ? t('Strong (AI)') : t('Standard'))}
          onChange={(v) => setNoiseMode(v)}
        />
      )}
      {inputs.length > 0 && <DeviceSection title={t('Microphone input')} icon="mic" devices={inputs} selected={call.audioInputId} onSelect={selectAudioInput} meters={meters} />}
      <MediaHelpNote />
    </Popover>
  );
}

/** Phone overflow sheet (Stitch): quick reactions on top, then the other controls as two-column tiles. */
export function MoreSheet({ items, onClose, bottom, onReact }: { items: MenuItem[]; onClose: () => void; bottom: number; onReact: (emoji: string) => void }) {
  // "+" opens the full emoji list: any emoji can be sent, and the rest use the default reaction sound.
  const [more, setMore] = useState(false);
  return (
    <Popover onClose={onClose} bottom={bottom}>
      <View style={{ gap: 12 }}>
        <T variant="overline" color={colors.textMuted} style={{ textTransform: 'uppercase', paddingHorizontal: 2 }}>
          {t('Quick reaction')}
        </T>
        {more ? (
          <View {...fadeIn}>
            <EmojiPicker onPick={(emoji) => onReact(emoji)} onClose={() => setMore(false)} closeOnPick maxHeight={240} framed={false} style={{ maxWidth: '100%' }} />
          </View>
        ) : (
        <View style={{ flexDirection: 'row', gap: 6, padding: 6, borderRadius: radius.lg, backgroundColor: colors.well }}>
          {REACTIONS.map((e) => (
            <Pressable
              key={e}
              accessibilityLabel={t('React with {emoji}', { emoji: e })}
              onPress={() => onReact(e)}
              style={({ pressed, hovered }: any) => ({
                flex: 1,
                alignItems: 'center',
                paddingVertical: 9,
                borderRadius: radius.md + 2,
                backgroundColor: hoverFill({ pressed, hovered }, colors.surfaceHigh),
                transform: [{ scale: pressed ? 1.12 : 1 }],
              })}>
              <T style={{ fontSize: 22, lineHeight: 28 }}>{e}</T>
            </Pressable>
          ))}
          <Pressable
            accessibilityLabel={t('More reactions')}
            onPress={() => setMore(true)}
            style={({ pressed, hovered }: any) => ({
              width: 40,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: radius.md + 2,
              backgroundColor: hoverFill({ pressed, hovered }, colors.surfaceHigh),
            })}>
            <Icon name="plus" size={19} color={colors.textMuted} />
          </Pressable>
        </View>
        )}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {items.map((item) => (
            <Pressable
              key={item.label}
              accessibilityLabel={item.label}
              onPress={() => {
                onClose();
                item.onPress();
              }}
              style={({ pressed, hovered }: any) => ({
                width: item.full ? '100%' : '48.5%',
                flexGrow: 1,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                minHeight: 60,
                paddingHorizontal: 12,
                borderRadius: radius.lg,
                borderWidth: 1,
                borderColor: item.active ? colors.amber : colors.border,
                backgroundColor: item.active ? colors.amberTint : hoverFill({ pressed, hovered }, colors.surfaceHigh),
              })}>
              <View
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 18,
                  backgroundColor: item.active ? colors.amberGlow : colors.surface,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}>
                {item.hand ? <HandIcon size={17} color={item.active ? colors.amberText : colors.text} /> : <Icon name={item.icon as IconName} size={17} color={item.active ? colors.amberText : colors.text} />}
              </View>
              <T variant="label" color={item.active ? colors.amberText : colors.text} numberOfLines={2} style={{ flex: 1 }}>
                {item.label}
              </T>
              {!!item.badge && <UnreadBadge count={item.badge} />}
            </Pressable>
          ))}
        </View>
      </View>
    </Popover>
  );
}

/** A panel that opens just above the dock; with anchorX it is centred on that x (the owning button). */
export function Popover({
  title,
  onClose,
  bottom,
  anchorX,
  stageWidth,
  width = 360,
  flush = false,
  children,
}: {
  title?: string;
  onClose: () => void;
  bottom: number;
  anchorX?: number | null;
  stageWidth?: number;
  width?: number;
  /** No end padding: the content scrolls itself, so the strip would only look like an empty gutter. */
  flush?: boolean;
  children: ReactNode;
}) {
  let placement: object | null = null;
  if (anchorX != null && stageWidth) {
    const w = Math.min(width, stageWidth * 0.94);
    placement = { width: w, alignSelf: 'auto', left: Math.min(Math.max(anchorX - w / 2, 8), Math.max(8, stageWidth - w - 8)) };
  }
  return (
    <View
      // Fades in. Its width doesn't animate: the emoji grid sizes its cells from the width, and a width
      // in motion redrew them every frame (user report: layout shift).
      {...appear}
      style={[
        styles.popover,
        { bottom: bottom + 4 },
        placement,
        Platform.OS === 'web' ? ({ boxShadow: '0 18px 50px rgba(0,0,0,0.5)' } as object) : null,
      ]}>
      {!!title && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingStart: 4 }}>
          <T variant="headlineSm" style={{ flex: 1 }}>
            {title}
          </T>
          <Tooltip label={t('Close')}>
            <Pressable
              onPress={onClose}
              accessibilityLabel={t('Close')}
              style={({ pressed, hovered }: any) => ({ padding: 6, borderRadius: 12, backgroundColor: hoverFill({ pressed, hovered }) })}>
              <Icon name="x" />
            </Pressable>
          </Tooltip>
        </View>
      )}
      <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 14, paddingEnd: flush ? 0 : 12 }}>
        {children}
      </ScrollView>
    </View>
  );
}

export function PanelShell({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <View style={[styles.sidePanel, Platform.OS === 'web' ? ({ boxShadow: '0 18px 50px rgba(0,0,0,0.5)' } as object) : null]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <T variant="headlineSm" style={{ flex: 1 }}>{title}</T>
        <Tooltip label={t('Close')}>
          <Pressable
            onPress={onClose}
            accessibilityLabel={t('Close')}
            style={({ pressed, hovered }: any) => ({ padding: 8, borderRadius: 12, backgroundColor: hoverFill({ pressed, hovered }) })}>
            <Icon name="x" />
          </Pressable>
        </Tooltip>
      </View>
      {children}
    </View>
  );
}

export function ChoiceRow<T extends string | number>({ values, value, label, display, onChange }: { values: readonly T[]; value: T; label: string; display?: (value: T) => string; onChange: (value: T) => void }) {
  return (
    <View style={{ gap: 8 }}>
      <T variant="labelLg">{label}</T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {values.map((item) => (
          <Pressable
            key={String(item)}
            onPress={() => onChange(item)}
            style={({ pressed, hovered }: any) => ({ paddingHorizontal: 14, paddingVertical: 9, borderRadius: radius.pill, borderWidth: 1, borderColor: item === value ? colors.amber : colors.surfaceHighest, backgroundColor: item === value ? colors.amberTint : hoverFill({ pressed, hovered }, colors.surfaceHigh) })}>
            <T variant="label" color={item === value ? colors.amberText : colors.text}>{display?.(item) ?? String(item)}</T>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export function CallQualityPanel({ onClose, bottom, anchorX, stageWidth }: { onClose: () => void; bottom: number; anchorX?: number | null; stageWidth?: number }) {
  const { call, setVoiceBitrate, setStreamQuality, setStreamFps } = useCalls();
  const sound = useCallSoundSettings();
  const qualities: readonly StreamQuality[] = ['2k', '1080p', '720p', '480p'];
  const rates: readonly VoiceBitrate[] = [160, 320];
  const fps: readonly StreamFps[] = [60, 30, 15];
  return (
    <Popover title={t('Call quality')} onClose={onClose} bottom={bottom} anchorX={anchorX} stageWidth={stageWidth}>
      <View style={{ gap: 6 }}>
        <ChoiceRow values={rates} value={call.voiceBitrate} label={t('Voice quality')} display={(v) => `${v} Kbps`} onChange={(v) => void setVoiceBitrate(v)} />
        <T variant="bodySm" color={colors.textMuted}>{t('Applies to everyone in this call.')}</T>
      </View>
      {call.sharingScreen ? (
        <>
          <ChoiceRow
            values={qualities}
            value={call.streamQuality}
            label={t('Screen share quality')}
            display={(v) => v === '2k' ? `2K · ${STREAM_PRESETS[v].width}×${STREAM_PRESETS[v].height}` : v.toUpperCase()}
            onChange={(v) => void setStreamQuality(v)}
          />
          <ChoiceRow values={fps} value={call.streamFps} label={t('Screen share FPS')} display={(v) => `${v} FPS`} onChange={(v) => void setStreamFps(v)} />
        </>
      ) : (
        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center', padding: 12, borderRadius: radius.lg, backgroundColor: colors.surfaceHigh }}>
          <Icon name="monitor" size={16} color={colors.textMuted} />
          <T variant="bodySm" color={colors.textMuted} style={{ flex: 1 }}>{t('Screen share quality and FPS appear here once you start sharing your screen.')}</T>
        </View>
      )}
      <View style={{ gap: 8 }}>
        <T variant="labelLg">{t('Call sounds')}</T>
        <Tooltip label={t('Reaction sounds')} style={{ alignSelf: 'stretch' }}>
          <SwitchRow
            framed
            label={t('Reaction sounds')}
            description={t('A short tone when you send or receive a reaction.')}
            value={sound.reactionSounds}
            onChange={(next) => setReactionSounds(next)}
          />
        </Tooltip>
        <Tooltip label={t('Call chat sounds')} style={{ alignSelf: 'stretch' }}>
          <SwitchRow
            framed
            label={t('Call chat sounds')}
            description={t('A notification when a message arrives in the call chat.')}
            value={sound.chatSounds}
            onChange={(next) => setCallChatSounds(next)}
          />
        </Tooltip>
      </View>
    </Popover>
  );
}

export function DeviceSection({
  title,
  icon,
  devices,
  selected,
  onSelect,
  meters,
}: {
  title: string;
  icon: IconName;
  devices: { id: string; label: string }[];
  selected: string;
  onSelect: (id: string) => Promise<void>;
  /** Live input streams, so every microphone row shows its own level while this panel is open. */
  meters?: Record<string, MediaStream | null>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Icon name={icon} size={16} color={colors.amberText} />
        <T variant="labelLg">{title}</T>
      </View>
      {devices.map((device) => {
        const meter = meters?.[device.id];
        return (
          <Tooltip key={device.id} label={device.label} style={{ alignSelf: 'stretch' }}>
            <Pressable
              disabled={busy !== null}
              onPress={async () => {
                setBusy(device.id);
                try { await onSelect(device.id); } finally { setBusy(null); }
              }}
              accessibilityLabel={device.label}
              style={({ pressed, hovered }: any) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                minHeight: 44,
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderRadius: radius.lg,
                borderWidth: 1,
                borderColor: selected === device.id ? colors.amber : colors.surfaceHighest,
                backgroundColor: selected === device.id ? colors.amberTint : hoverFill({ pressed, hovered }, colors.surfaceHigh),
              })}>
              <Icon name={busy === device.id ? 'loader' : selected === device.id ? 'check-circle' : 'circle'} size={17} color={selected === device.id ? colors.amberText : colors.textMuted} />
              <T variant="body" style={{ flex: 1 }} numberOfLines={2}>{device.label}</T>
              {/* Live level bar per input, like the browser's own device picker. */}
              {!!meter && <LevelMeter stream={meter} height={22} width={3} />}
            </Pressable>
          </Tooltip>
        );
      })}
    </View>
  );
}

/** Sound output popover: mute-all, per-person volume, output device and a test sound. */
export function AudioDevicePanel({ onClose, bottom, anchorX, stageWidth }: { onClose: () => void; bottom: number; anchorX: number | null; stageWidth: number }) {
  const { call, refreshAudioDevices, selectAudioOutput, setParticipantVolume, toggleSpeakerMute } = useCalls();
  const [tone, setTone] = useState<'idle' | 'playing' | 'failed'>('idle');
  useEffect(() => { void refreshAudioDevices(); }, [refreshAudioDevices]);
  const outputs = call.audioDevices.filter((device) => device.kind === 'output');
  // On a phone browser the outputs are call routes, ticked by the mic route in use.
  const selectedOutput = Platform.OS === 'web' ? outputInUse(call.audioDevices, call.audioInputId, call.audioOutputId) : call.audioOutputId;
  const testSound = async () => {
    setTone('playing');
    const ok = await playTestTone(call.audioOutputId);
    setTone(ok ? 'idle' : 'failed');
  };
  return (
    <Popover title={t('Sound output')} onClose={onClose} bottom={bottom} anchorX={anchorX} stageWidth={stageWidth}>
      <Tooltip label={call.speakerMuted ? t('Unmute call audio') : t('Mute call audio')} style={{ alignSelf: 'stretch' }}>
        <SwitchRow
            framed
          label={t('Mute all call audio')}
          description={t("Mutes everyone's voice and call sounds on your device. Each person's volume below still applies when you unmute.")}
          value={call.speakerMuted}
          onChange={() => toggleSpeakerMute()}
        />
      </Tooltip>
      {call.remotes.length > 0 && (
        <T variant="labelLg" color={call.speakerMuted ? colors.textMuted : colors.text}>
          {t('Participant volume')}
        </T>
      )}
      {call.remotes.map((remote) => (
        <View key={remote.userId} style={{ gap: 4, opacity: call.speakerMuted ? 0.55 : 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Icon name={(remote.volume ?? 1) === 0 ? 'volume-x' : (remote.volume ?? 1) < 0.5 ? 'volume-1' : 'volume-2'} size={16} color={colors.textMuted} />
            <T variant="label" style={{ flex: 1 }} numberOfLines={1}>{remote.user?.displayName ?? t('Someone')}</T>
            <T variant="label" color={colors.amberText} style={{ fontVariant: ['tabular-nums'], minWidth: 44, textAlign: 'right' }}>{num(Math.round((remote.volume ?? 1) * 100))}%</T>
          </View>
          <Slider value={remote.volume ?? 1} label={t('Volume of {name}', { name: remote.user?.displayName ?? t('Someone') })} onChange={(value) => setParticipantVolume(remote.userId, value)} />
        </View>
      ))}
      <DeviceSection title={t('Sound output')} icon="volume-2" devices={outputs} selected={selectedOutput} onSelect={selectAudioOutput} />
      {Platform.OS === 'web' ? (
        <Button title={tone === 'failed' ? t('Could not play the test sound') : t('Test sound')} size="sm" variant="ghost" loading={tone === 'playing'} onPress={() => void testSound()} />
      ) : (
        <T variant="bodySm" color={colors.textMuted}>{t('On phones, Bluetooth and wired communication routes pair their microphone and speaker together.')}</T>
      )}
      {!outputs.length && <T color={colors.textMuted}>{t('No audio devices found')}</T>}
      <MediaHelpNote />
    </Popover>
  );
}

export function CallInvitePanel({ onClose }: { onClose: () => void }) {
  const { call, inviteGuests } = useCalls();
  const { self: user } = useCalls();
  const conversation = useConversation(call.conversationId ?? undefined);
  const [users, setUsers] = useState<User[]>([]);
  const [sent, setSent] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    api.contacts().then((items) => active && setUsers(items)).catch((e) => active && setError(e instanceof Error ? e.message : t('Could not load people'))).finally(() => active && setLoading(false));
    return () => { active = false; };
  }, []);

  const excluded = new Set([user?.id, ...(conversation?.members.map((member) => member.id) ?? []), ...call.remotes.map((remote) => remote.userId)]);
  const candidates = users.filter((person) => !excluded.has(person.id));
  const invite = async (person: User) => {
    setBusy(person.id);
    setError('');
    try {
      await inviteGuests([person.id]);
      setSent((current) => new Set(current).add(person.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Could not send invitation'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <PanelShell title={t('Invite to call')} onClose={onClose}>
      <T variant="bodySm" color={colors.textMuted}>{t('They can join this call temporarily without joining the group.')}</T>
      <ScrollView style={{ maxHeight: 360 }} contentContainerStyle={{ gap: 8 }}>
        {loading && <T color={colors.textMuted}>{t('Loading…')}</T>}
        {!loading && !candidates.length && <T color={colors.textMuted}>{t('No one else to invite')}</T>}
        {candidates.map((person) => (
          <View key={person.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 }}>
            <Avatar user={person} size={40} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <T variant="labelLg" numberOfLines={1}>{person.displayName}</T>
              <T variant="bodySm" color={colors.textMuted}>@{person.username}</T>
            </View>
            <Button
              title={sent.has(person.id) ? t('Invited') : t('Invite')}
              size="sm"
              variant={sent.has(person.id) ? 'ghost' : 'primary'}
              disabled={sent.has(person.id)}
              loading={busy === person.id}
              onPress={() => void invite(person)}
            />
          </View>
        ))}
      </ScrollView>
      {!!error && <T variant="bodySm" color={colors.danger}>{error}</T>}
    </PanelShell>
  );
}
