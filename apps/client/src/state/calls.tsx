import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Dimensions, PixelRatio, Platform } from 'react-native';

import { callAudio, listCameras, ROUTE_PREFIX, switchCamera, type AudioDeviceChoice, type VideoDeviceChoice } from '@/lib/native-media';
import { api } from '@/lib/api';
import { playParticipantSound, playCallChatSound, playRaiseHandSound, playReactionSound } from '@/lib/call-sounds';
import { notifyCallChat } from '@/lib/notifications';
import { getNoisePreference, micConstraints, processMic, strongNoiseSupported, type NoiseMode } from '@/lib/noise';
import {
  createPeer,
  getCameraTrack,
  getFacingCameraTrack,
  getLocalMedia,
  loadIceConfig,
  mediaErrorMessage,
  rtcSupported,
  screenShareSupported,
  screenShareUnavailableMessage,
  webrtcBlockedMessage,
} from '@/lib/rtc';
import { isIos } from '@/lib/pwa-install';
import { keepScreenAwake } from '@/lib/screen-awake';
import type { Conversation, User } from '@/lib/types';
import { useAuth } from './auth';
import { chatStore, useChat } from './chat-store';
import { t } from '@/lib/i18n';

export type CallPhase = 'idle' | 'outgoing' | 'incoming' | 'active';

export type CallChatMessage = { id: string; mine: boolean; text: string; at: number; author?: string };
export type VoiceBitrate = 160 | 320;
/** How long one reaction floats from the bottom of the call screen to the top. */
export const REACTION_MS = 3200;
const REACTION_COOLDOWN_MS = 400;
export type CallReaction = { emoji: string; name: string; key: string; /** -1…1, side-to-side sway direction and width. */ drift: number };
export type StreamQuality = '2k' | '1080p' | '720p' | '480p';
export type StreamFps = 60 | 30 | 15;

/** Someone else in the call (one peer connection each — calls are a mesh). */
/** Connection quality, from loss, delay and jitter (see the quality effect in CallProvider). */
export type NetQuality = 'good' | 'fair' | 'poor';

/** The microphone / speaker picked last time (web: device ids are per site, so they keep). */
const DEVICE_KEYS = { input: 'flock.audioInput', output: 'flock.audioOutput' } as const;
export function savedDevice(kind: keyof typeof DEVICE_KEYS) {
  if (Platform.OS !== 'web') return 'default';
  try {
    return globalThis.localStorage?.getItem(DEVICE_KEYS[kind]) || 'default';
  } catch {
    return 'default';
  }
}
/** Joining with the microphone off (the meeting link page's choice; lasts until it is changed). */
const START_MUTED_KEY = 'flock.startMuted';
export function savedStartMuted(): boolean {
  if (Platform.OS !== 'web') return false;
  try {
    return globalThis.localStorage?.getItem(START_MUTED_KEY) === '1';
  } catch {
    return false;
  }
}
export function saveStartMuted(on: boolean) {
  if (Platform.OS !== 'web') return;
  try {
    if (on) globalThis.localStorage?.setItem(START_MUTED_KEY, '1');
    else globalThis.localStorage?.removeItem(START_MUTED_KEY);
  } catch {}
}

/** Joining with everyone's audio muted (the meeting link page's speaker circle). */
const START_SPEAKER_MUTED_KEY = 'flock.startSpeakerMuted';
export function savedStartSpeakerMuted(): boolean {
  if (Platform.OS !== 'web') return false;
  try {
    return globalThis.localStorage?.getItem(START_SPEAKER_MUTED_KEY) === '1';
  } catch {
    return false;
  }
}
export function saveStartSpeakerMuted(on: boolean) {
  if (Platform.OS !== 'web') return;
  try {
    if (on) globalThis.localStorage?.setItem(START_SPEAKER_MUTED_KEY, '1');
    else globalThis.localStorage?.removeItem(START_SPEAKER_MUTED_KEY);
  } catch {}
}

/** How a meeting is entered. Only the guest page offers this choice, so only it passes one. */
export type JoinStart = { muted: boolean; speakerMuted: boolean };

export function saveDevice(kind: keyof typeof DEVICE_KEYS, id: string) {
  if (Platform.OS !== 'web') return;
  try {
    if (id === 'default') globalThis.localStorage?.removeItem(DEVICE_KEYS[kind]);
    else globalThis.localStorage?.setItem(DEVICE_KEYS[kind], id);
  } catch {}
}

export type CallRemote = {
  volume?: number;
  speaking?: boolean;
  /** They muted their microphone (announced over signaling). */
  muted?: boolean;
  /** They turned the call's sound off, so they hear nobody (announced over signaling). */
  deafened?: boolean;
  /** How well my connection to them is doing (absent until measured). */
  net?: NetQuality;
  userId: string;
  user: User | null;
  stream: MediaStream | null;
  /** What they are sending, as announced over signaling. */
  video: boolean;
  screen: boolean;
};

export type CallMediaPermissions = { playPause: boolean; seek: boolean; mute: boolean };
export type CallMediaKind = 'youtube' | 'video' | 'audio' | 'link';
/** A link shared for "watch together" in a call: played in sync, with permissions set by its sharer. */
export type CallMedia = {
  id: string;
  url: string;
  kind: CallMediaKind;
  title: string;
  sharedBy: string;
  sharedByName: string;
  playing: boolean;
  /** Seconds into the link when the state last changed. */
  position: number;
  /** Local clock time of that change (the server's clock is mapped to ours). */
  updatedAt: number;
  /** Goes up with every change people make (not with position heartbeats). */
  rev: number;
  muted: boolean;
  permissions: CallMediaPermissions;
};

export type CallState = {
  localSpeaking?: boolean;
  /** My own connection: weak when the links to most others are weak (it's then likely on my side). */
  localNet?: NetQuality;
  phase: CallPhase;
  callId: string | null;
  conversationId: string | null;
  isGroup: boolean;
  /** The call was started as a video call (ringing UI and initial camera). */
  video: boolean;
  /** Direct calls: the other person. Incoming group calls: who is calling. */
  peer: User | null;
  title: string;
  answeredAt: number | null;
  micMuted: boolean;
  /** Local camera is off (true for voice calls until the user turns it on). */
  cameraOff: boolean;
  sharingScreen: boolean;
  speakerOn: boolean;
  /** Every received call sound is muted from the speaker button (voices, reactions and chat blips). */
  speakerMuted: boolean;
  /** Turning the sound off also muted my microphone: turning it on again gives the microphone back. */
  micMutedBySpeaker: boolean;
  frontCamera: boolean;
  localStream: MediaStream | null;
  screenStream: MediaStream | null;
  remotes: CallRemote[];
  /** Bumped when tracks inside a stream change, so video views re-render. */
  mediaVersion: number;
  /** Detected from WebRTC stats: our audio isn't leaving, or nobody's is arriving. */
  audioIssue: 'send' | 'receive' | null;
  /**
   * The microphone (or camera with it) couldn't be opened: nothing is sent or received until it
   * can be, so the call says so instead of looking connected (Flock Issues). `retryMedia` tries again.
   */
  mediaBlocked: boolean;
  /** Screen share also carries the shared tab/system audio. */
  sharingAudio: boolean;
  /** Noise cancellation currently applied to the mic. */
  noiseMode: NoiseMode;
  /** The call shrank to a floating window so the rest of the app can be used. */
  minimized: boolean;
  /** Show the live stream preview in the minimized window (the choice lasts for the call). */
  miniPreview: boolean;
  /** Temporary chat for this call only (never stored). */
  chat: CallChatMessage[];
  chatUnread: number;
  /** The call chat panel is on screen: incoming messages need no notification sound. */
  chatOpen: boolean;
  notice: string | null;
  /** Reactions currently floating up the screen; each removes itself when its animation ends. */
  reactions: CallReaction[];
  /** I raised my hand in a group call (cleared when the call ends). */
  raised: boolean;
  /** Other participants who currently have their hand raised. */
  raisedBy: string[];
  /** Call-wide voice quality: whoever changes it changes it for everyone in the call. */
  voiceBitrate: VoiceBitrate;
  /** When voiceBitrate was last chosen (0 = default); the newest choice wins across peers. */
  voiceBitrateAt: number;
  streamQuality: StreamQuality;
  streamFps: StreamFps;
  /** True for a non-member admitted only for the lifetime of this group call. */
  guest: boolean;
  /** Set when this call is a meeting room opened from a link. */
  room: { code: string; ownerId: string; expiresAt: number | null } | null;
  /** The link everyone is watching together in this call, if any. */
  sharedMedia: CallMedia | null;
  audioDevices: AudioDeviceChoice[];
  audioInputId: string;
  audioOutputId: string;
  /** Cameras the browser offers (web/desktop); empty on phones, which flip front/back instead. */
  videoDevices: VideoDeviceChoice[];
  /** The camera picked for this call ('default' = the browser's choice). */
  videoDeviceId: string;
};

const IDLE: CallState = {
  phase: 'idle',
  callId: null,
  conversationId: null,
  isGroup: false,
  video: true,
  peer: null,
  title: '',
  answeredAt: null,
  micMuted: false,
  cameraOff: true,
  sharingScreen: false,
  speakerOn: false,
  speakerMuted: false,
  micMutedBySpeaker: false,
  frontCamera: true,
  localStream: null,
  screenStream: null,
  remotes: [],
  mediaVersion: 0,
  audioIssue: null,
  mediaBlocked: false,
  sharingAudio: false,
  noiseMode: 'standard',
  minimized: false,
  miniPreview: true,
  chat: [],
  chatUnread: 0,
  chatOpen: false,
  notice: null,
  reactions: [],
  raised: false,
  raisedBy: [],
  voiceBitrate: 160,
  voiceBitrateAt: 0,
  streamQuality: '1080p',
  streamFps: 30,
  guest: false,
  room: null,
  sharedMedia: null,
  audioDevices: [],
  audioInputId: 'default',
  audioOutputId: 'default',
  videoDevices: [],
  videoDeviceId: 'default',
};

type CallApi = {
  setParticipantVolume: (userId: string, volume: number) => void;
  call: CallState;
  startCall: (conversation: Conversation, video: boolean) => Promise<void>;
  /** Joins the call already running in a conversation (group calls). */
  joinCall: (conversationId: string) => Promise<void>;
  /** Joins a group call from a private temporary invitation. */
  joinInvitedCall: (callId: string) => Promise<void>;
  inviteGuests: (userIds: string[]) => Promise<User[]>;
  /** Shares a link to watch together in this call (meeting room, group or direct call). */
  shareMedia: (url: string, kind: CallMediaKind, title?: string) => Promise<CallMedia | null>;
  /** Play/pause/seek/mute on the shared link, or a position heartbeat (sync). */
  controlMedia: (action: 'play' | 'pause' | 'seek' | 'mute' | 'unmute' | 'sync', value?: number) => void;
  /** The sharer decides what the others may do with the shared link. */
  setMediaPermission: (permission: keyof CallMediaPermissions, allowed: boolean) => void;
  stopMedia: () => void;
  /** Joins a meeting room by its link code; resolves with an error message if it couldn't. */
  joinRoom: (code: string, start?: JoinStart) => Promise<string | null>;
  /** Who I am in calls: my account, or my guest identity in a meeting room. */
  self: User | null;
  accept: (audioOnly?: boolean) => Promise<void>;
  decline: (quickReply?: string) => void;
  hangUp: () => void;
  /** The microphone was blocked: ask for it again and connect once it opens. */
  retryMedia: () => Promise<void>;
  toggleMic: () => void;
  /** Turns the camera on or off at any point of the call, including voice calls. */
  toggleCamera: () => Promise<void>;
  /** Starts or stops screen sharing at any point of the call (web/desktop). */
  toggleScreenShare: () => Promise<void>;
  toggleSpeaker: () => void;
  /** Mutes/unmutes all received call audio (voices plus call sounds) from the speaker button. */
  toggleSpeakerMute: () => void;
  /** Switches the camera mid-call when the browser offers more than one. */
  selectVideoDevice: (deviceId: string) => Promise<void>;
  /** Re-enumerates the cameras (the browser hides them until the camera is allowed). */
  refreshVideoDevices: () => Promise<void>;
  /** Raise/lower my hand in a group call. */
  toggleRaiseHand: () => void;
  lowerHand: () => void;
  /** Told by the call chat panel so incoming messages know whether to play a sound. */
  setChatOpen: (open: boolean) => void;
  /** Switches the mic's noise cancellation live (off / standard / strong AI). */
  setNoiseMode: (mode: NoiseMode) => Promise<void>;
  flipCamera: () => void;
  setMinimized: (minimized: boolean) => void;
  setMiniPreview: (show: boolean) => void;
  sendReaction: (emoji: string) => void;
  sendChat: (text: string) => void;
  /** Marks the in-call chat as read (panel opened). */
  readChat: () => void;
  setVoiceBitrate: (bitrate: VoiceBitrate) => Promise<void>;
  setStreamQuality: (quality: StreamQuality) => Promise<void>;
  setStreamFps: (fps: StreamFps) => Promise<void>;
  refreshAudioDevices: () => Promise<void>;
  selectAudioInput: (deviceId: string) => Promise<void>;
  selectAudioOutput: (deviceId: string) => Promise<void>;
  /** Bumped when the call log should refresh (a call just finished). */
  historyVersion: number;
};

type Peer = {
  pc: RTCPeerConnection;
  pending: RTCIceCandidateInit[];
  offerer: boolean;
  /** Number of my last offer. Answers carry it back, so one to an older offer is not taken for the newest. */
  offerNo: number;
  /** Tries to bring a dropped link back right away. */
  restart: () => void;
};

/** Waits between attempts to bring a dropped link back; the last one repeats for as long as the call runs. */
const RETRY_MS = [5000, 7000, 10_000, 15_000];

/**
 * The most a camera sends in all, shared between everyone in the call. Without a limit the browser goes
 * up until the line is full: on mobile data the sound and the connection itself then got stuck behind
 * the picture, and video calls kept dropping (Flock Issues).
 */
const CAMERA_BITRATE = Platform.OS !== 'web' || isIos() || (typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)) ? 900_000 : 1_800_000;
const CAMERA_BITRATE_MIN = 200_000;

const CallContext = createContext<CallApi | null>(null);

const NATIVE_NOTICE = 'Audio/video needs the installed Flock app — Expo Go only supports call signaling.';

export const STREAM_PRESETS: Record<StreamQuality, { width: number; height: number; maxBitrate: number }> = {
  '2k': { width: 2560, height: 1440, maxBitrate: 8_000_000 },
  '1080p': { width: 1920, height: 1080, maxBitrate: 5_000_000 },
  '720p': { width: 1280, height: 720, maxBitrate: 2_500_000 },
  '480p': { width: 854, height: 480, maxBitrate: 1_200_000 },
};

const memberOf = (conversationId: string | null, userId: string) =>
  chatStore.state.conversations.find((c) => c.id === conversationId)?.members.find((m) => m.id === userId) ?? null;

const MEDIA_KINDS: CallMediaKind[] = ['youtube', 'video', 'audio', 'link'];
/** Maps the server's clock for a shared link to this device's clock, so drift counts right. */
function normalizeMedia(raw: any, now?: number): CallMedia | null {
  if (!raw || typeof raw.url !== 'string' || !raw.url) return null;
  const offset = typeof now === 'number' && Number.isFinite(now) ? Date.now() - now : 0;
  const perm = raw.permissions ?? {};
  return {
    id: String(raw.id ?? ''),
    url: raw.url,
    kind: MEDIA_KINDS.includes(raw.kind) ? raw.kind : 'link',
    title: typeof raw.title === 'string' ? raw.title : '',
    sharedBy: String(raw.sharedBy ?? ''),
    sharedByName: typeof raw.sharedByName === 'string' ? raw.sharedByName : '',
    playing: !!raw.playing,
    position: Math.max(0, Number(raw.position) || 0),
    updatedAt: (Number(raw.updatedAt) || Date.now()) + offset,
    rev: Number(raw.rev) || 0,
    muted: !!raw.muted,
    permissions: { playPause: perm.playPause !== false, seek: perm.seek !== false, mute: perm.mute !== false },
  };
}

export function CallProvider({ children }: { children: ReactNode }) {
  const { user: account } = useAuth();
  const guestUser = useChat((s) => s.guest);
  const user = account ?? guestUser;
  const connected = useChat((s) => s.connected);
  const [call, setCallState] = useState<CallState>(IDLE);
  const [historyVersion, setHistoryVersion] = useState(0);
  // Mirror of `call` that event handlers can read synchronously.
  const callRef = useRef<CallState>(IDLE);
  const setCall = useCallback((next: CallState | ((c: CallState) => CallState)) => {
    callRef.current = typeof next === 'function' ? next(callRef.current) : next;
    setCallState(callRef.current);
  }, []);

  // One peer connection per other participant, keyed by user id.
  const peers = useRef(new Map<string, Peer>());
  /** What each participant last said about their own connection, and when. */
  const netReports = useRef(new Map<string, { q: NetQuality; at: number }>());
  /** replaceMicrophone, for code defined above it (the device watcher). */
  const replaceMicRef = useRef<((mode: NoiseMode, deviceId?: string) => Promise<void>) | null>(null);
  // Signaling from each participant is handled strictly in order (offer before its candidates).
  const queues = useRef(new Map<string, Promise<void>>());
  const iceConfig = useRef<RTCConfiguration | null>(null);
  const acceptedHere = useRef(false);
  const cameraTrack = useRef<MediaStreamTrack | null>(null);
  const screenTrack = useRef<MediaStreamTrack | null>(null);
  const screenAudio = useRef<{ track: MediaStreamTrack; ctx: AudioContext; mixed: MediaStreamTrack; out: MediaStreamAudioDestinationNode; micInput: AudioNode } | null>(null);
  // Releases the current mic pipeline (raw track, plus the RNNoise graph in strong mode).
  const micDispose = useRef<(() => void) | null>(null);
  // Mic/camera may still be waiting on permission when the first offer arrives.
  const mediaReady = useRef<Promise<boolean> | null>(null);

  // Every track the current call opened, also those not in use yet, so that hanging up releases all.
  const openedTracks = useRef(new Set<MediaStreamTrack>());
  const callSession = useRef(0);

  /**
   * Take one before awaiting media. `keep(...tracks)` hands what was opened to the call it was opened
   * for; when that call is over it stops the tracks and returns false. `keep()` only asks if it is over.
   */
  const mediaKeeper = useCallback(() => {
    const session = callSession.current;
    return (...tracks: MediaStreamTrack[]) => {
      const current = session === callSession.current;
      for (const track of tracks) {
        if (current) openedTracks.current.add(track);
        else track.stop();
      }
      return current;
    };
  }, []);

  // One queue per connection (a replaced connection never answers).
  const joinQueues = useRef(new WeakMap<object, Promise<unknown>>());
  // The call that rang here and hasn't been joined yet, also while it is being answered.
  const ringingHere = useRef<string | null>(null);

  /**
   * Sends what puts me into a call (room:join, call:invite, call:accept). Hanging up can come before
   * the answer, when the server has already added me and there may be no callId to end: such an
   * answer ends that call. One at a time, so that this end arrives before a new join of the same call
   * and can't take that one out. Resolves null when there is nothing left to do with the answer; a lost
   * connection is an answer with ok: false.
   */
  const requestJoin = useCallback((event: string, payload: { callId?: string; [key: string]: unknown }, stillHere: () => boolean) => {
    const socket = chatStore.socket;
    if (!socket) return Promise.resolve(null);
    const before = joinQueues.current.get(socket) ?? Promise.resolve();
    const answer = before.then(
      () =>
        new Promise<any>((resolve) => {
          if (!stillHere()) return resolve(null);
          // No answer comes over a lost connection. The server drops me after its grace period, so here
          // the call ends with the reason instead of a call screen that nobody else is in.
          const lost = () => resolve(stillHere() ? { ok: false, error: "Can't reach the Flock server. Check your connection." } : null);
          socket.once('disconnect', lost);
          // From here the server may have me in: hanging up is an end, no longer a decline.
          ringingHere.current = null;
          socket.emit(event, payload, (res: any) => {
            socket.off('disconnect', lost);
            if (stillHere()) return resolve(res);
            if (res?.ok) socket.emit('call:end', { callId: res.callId ?? payload.callId });
            resolve(null);
          });
        }),
    );
    joinQueues.current.set(socket, answer);
    return answer;
  }, []);

  const patch = useCallback((p: Partial<CallState>) => setCall((c) => ({ ...c, ...p })), [setCall]);

  const upsertRemote = useCallback(
    (userId: string, p: Partial<CallRemote> = {}) =>
      setCall((c) => {
        const i = c.remotes.findIndex((r) => r.userId === userId);
        const remotes =
          i < 0
            ? [...c.remotes, { userId, user: memberOf(c.conversationId, userId), stream: null, video: false, screen: false, ...p }]
            : c.remotes.map((r, j) => (j === i ? { ...r, ...p } : r));
        return { ...c, remotes, mediaVersion: c.mediaVersion + 1 };
      }),
    [setCall],
  );

  const closePeer = useCallback(
    (userId: string) => {
      peers.current.get(userId)?.pc.close();
      peers.current.delete(userId);
      queues.current.delete(userId);
      setCall((c) => ({
        ...c,
        remotes: c.remotes.filter((r) => r.userId !== userId),
        // Someone leaving can't keep their hand raised.
        raisedBy: c.raisedBy.filter((id) => id !== userId),
        mediaVersion: c.mediaVersion + 1,
      }));
    },
    [setCall],
  );

  /** What we send: mic (or mic + shared screen audio), and screen > camera > nothing. */
  const outgoingAudio = useCallback(() => screenAudio.current?.mixed ?? callRef.current.localStream?.getAudioTracks()[0] ?? null, []);
  const outgoingVideo = useCallback(() => screenTrack.current ?? (!callRef.current.cameraOff ? cameraTrack.current : null), []);

  /** Swaps the track of one kind on every connection — no renegotiation needed. */
  const setSenders = useCallback(async (kind: 'audio' | 'video', track: MediaStreamTrack | null) => {
    const jobs: Promise<void>[] = [];
    for (const { pc } of peers.current.values()) {
      for (const tr of pc.getTransceivers()) {
        if (tr.receiver.track?.kind === kind && tr.sender.track !== track) jobs.push(tr.sender.replaceTrack(track).catch(() => {}));
      }
    }
    await Promise.all(jobs);
  }, []);

  /** Applies Opus and screen-share limits without renegotiating the call. */
  const applySenderQuality = useCallback(
    async (overrides: Partial<Pick<CallState, 'voiceBitrate' | 'streamQuality' | 'streamFps'>> = {}) => {
      const c = { ...callRef.current, ...overrides };
      const screen = !!screenTrack.current;
      const preset = STREAM_PRESETS[c.streamQuality];
      const screenSettings = screenTrack.current?.getSettings();
      const sourceLongEdge = Math.max(screenSettings?.width ?? 0, screenSettings?.height ?? 0);
      const targetLongEdge = Math.max(preset.width, preset.height);
      const jobs: Promise<void>[] = [];
      for (const { pc } of peers.current.values()) {
        for (const sender of pc.getSenders()) {
          const kind = sender.track?.kind;
          if (kind !== 'audio' && kind !== 'video') continue;
          const params: any = sender.getParameters();
          if (!params.encodings?.length) continue;
          for (const encoding of params.encodings) {
            if (kind === 'audio') {
              encoding.maxBitrate = c.voiceBitrate * 1000;
              // On a full line the voice goes first.
              if (Platform.OS === 'web') encoding.priority = encoding.networkPriority = 'high';
            }
            if (kind === 'video') {
              if (screen) {
                encoding.maxBitrate = preset.maxBitrate;
                encoding.maxFramerate = c.streamFps;
                if (Platform.OS === 'android' && sourceLongEdge) encoding.scaleResolutionDownBy = Math.max(1, sourceLongEdge / targetLongEdge);
                else delete encoding.scaleResolutionDownBy;
              } else {
                encoding.maxBitrate = Math.max(CAMERA_BITRATE_MIN, Math.round(CAMERA_BITRATE / peers.current.size));
                encoding.maxFramerate = 30;
                delete encoding.scaleResolutionDownBy;
              }
            }
          }
          jobs.push(sender.setParameters(params).catch(() => {}));
        }
      }
      await Promise.all(jobs);
    },
    [],
  );

  /** Stops mixing shared-screen audio and puts the plain mic back on the call. */
  const stopScreenAudio = useCallback(() => {
    const mix = screenAudio.current;
    if (!mix) return;
    screenAudio.current = null;
    setSenders('audio', callRef.current.localStream?.getAudioTracks()[0] ?? null);
    mix.track.stop();
    mix.mixed.stop();
    mix.ctx.close().catch(() => {});
  }, [setSenders]);

  const refreshAudioDevices = useCallback(async () => {
    const status = await callAudio.devices();
    const c = callRef.current;
    const unplugged =
      Platform.OS === 'web' && c.audioInputId !== 'default' && status.devices.length > 0 && !status.devices.some((d) => d.kind === 'input' && d.id === c.audioInputId);
    if (unplugged) await replaceMicRef.current?.(c.noiseMode, 'default');
    setCall((current) => {
      const inputs = status.devices.filter((device) => device.kind === 'input');
      const outputs = status.devices.filter((device) => device.kind === 'output');
      const keepInput = inputs.some((device) => device.id === current.audioInputId);
      const keepOutput = outputs.some((device) => device.id === current.audioOutputId);
      return {
        ...current,
        audioDevices: status.devices,
        audioInputId: Platform.OS === 'web' && keepInput ? current.audioInputId : status.selectedInputId,
        audioOutputId: Platform.OS === 'web' && keepOutput ? current.audioOutputId : status.selectedOutputId,
        speakerOn: (Platform.OS === 'web' && keepOutput ? current.audioOutputId : status.selectedOutputId) === 'SPEAKER_PHONE',
      };
    });
  }, [setCall]);

  /** Re-reads the camera list: browsers hide names and ids until the camera has been allowed once. */
  const refreshVideoDevices = useCallback(async () => {
    if (Platform.OS !== 'web') return;
    const devices = await listCameras();
    setCall((current) => {
      const keep = current.videoDeviceId === 'default' || devices.some((device) => device.id === current.videoDeviceId);
      return { ...current, videoDevices: devices, videoDeviceId: keep ? current.videoDeviceId : 'default' };
    });
  }, [setCall]);

  const cleanup = useCallback(() => {
    for (const { pc } of peers.current.values()) pc.close();
    peers.current.clear();
    queues.current.clear();
    acceptedHere.current = false;
    mediaReady.current = null;
    const { localStream } = callRef.current;
    localStream?.getTracks().forEach((t) => t.stop());
    cameraTrack.current?.stop();
    micDispose.current?.();
    micDispose.current = null;
    callSession.current++;
    ringingHere.current = null;
    openedTracks.current.forEach((track) => track.stop());
    openedTracks.current.clear();
    screenTrack.current?.stop();
    cameraTrack.current = null;
    screenTrack.current = null;
    stopScreenAudio();
    callAudio.stop();
    setCall(IDLE);
    setHistoryVersion((v) => v + 1);
  }, [setCall, stopScreenAudio]);

  /** Signaling to one participant, or to everyone else in the call when `to` is omitted. */
  const signal = useCallback((data: unknown, to?: string) => {
    const { callId } = callRef.current;
    // Kept back while offline, socket.io would send them before the call:rejoin, and the server drops those.
    if (callId && chatStore.socket?.connected) chatStore.socket.emit('call:signal', { callId, to, data });
  }, []);

  const lastReaction = useRef(0);
  /** Adds a floating reaction and drops it once its animation has finished. */
  const addReaction = useCallback(
    (emoji: string, name: string) => {
      const key = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setCall((c) => ({ ...c, reactions: [...c.reactions.slice(-23), { emoji, name, key, drift: Math.random() * 2 - 1 }] }));
      setTimeout(() => setCall((c) => ({ ...c, reactions: c.reactions.filter((r) => r.key !== key) })), REACTION_MS + 200);
    },
    [setCall],
  );

  /** Tells the others (or one newcomer) whether our video slot carries the camera or the screen. */
  const announceMedia = useCallback(
    (to?: string) => {
      const c = callRef.current;
      signal({ type: 'media', video: !!screenTrack.current || !c.cameraOff, screen: !!screenTrack.current, muted: c.micMuted, deafened: c.speakerMuted }, to);
      // A newcomer adopts the call's voice quality if someone already changed it.
      if (to && c.voiceBitrateAt) signal({ type: 'quality', voiceBitrate: c.voiceBitrate, at: c.voiceBitrateAt }, to);
    },
    [signal],
  );

  const syncVideoSender = useCallback(async () => {
    await setSenders('video', outgoingVideo());
    await applySenderQuality();
    announceMedia();
  }, [setSenders, outgoingVideo, applySenderQuality, announceMedia]);

  /** Opens mic (and camera for video calls) once per call; false when media is unavailable. */
  /**
   * Phone browsers (Chrome on Android) start a call on the earpiece. When the browser lists call
   * routes and no headset is connected, the mic is reopened on the loudspeaker route, which moves
   * the call's sound there too. A mic the user picked themselves is left alone.
   */
  const preferLoudspeaker = useCallback(async () => {
    if (callRef.current.audioInputId !== 'default') return;
    const status = await callAudio.devices();
    const inputs = status.devices.filter((d) => d.kind === 'input');
    const speaker = inputs.find((d) => d.route === 'speaker');
    if (!speaker || inputs.some((d) => d.route === 'headset')) return;
    if (callRef.current.phase === 'idle' || callRef.current.audioInputId !== 'default') return;
    await replaceMicRef.current?.(callRef.current.noiseMode, speaker.id);
    await refreshAudioDevices();
  }, [refreshAudioDevices]);

  const prepareMedia = useCallback(
    async (video: boolean) => {
      if (!rtcSupported()) {
        patch({ notice: Platform.OS === 'web' ? webrtcBlockedMessage() : t(NATIVE_NOTICE) });
        return false;
      }
      // Hung up before it got here (callAudio.prepare can wait on a permission).
      if (callRef.current.phase === 'idle') return false;
      const keep = mediaKeeper();
      let opening: { stream: MediaStream; cameraError: string | null };
      try {
        const base = micConstraints(getNoisePreference());
        const wanted = savedDevice('input');
        const open = async (id: string) => {
          const result = await getLocalMedia(video, id === 'default' ? base : { ...base, deviceId: { exact: id } });
          // At once: the relay servers may still be loading, and hanging up has to reach these.
          keep(...result.stream.getTracks());
          return result;
        };
        const media = open(wanted).then(
          (result) => ({ ...result, id: wanted }),
          (error) => (wanted === 'default' || !keep() ? Promise.reject(error) : open('default').then((result) => ({ ...result, id: 'default' }))),
        );
        let opened: { stream: MediaStream; cameraError: string | null; id: string };
        [opened, iceConfig.current] = await Promise.all([media, loadIceConfig(api.ice)]);
        if (!keep()) return false;
        opening = opened;
        patch({ audioInputId: opened.id, audioOutputId: savedDevice('output'), notice: opened.cameraError, mediaBlocked: false });
      } catch (error) {
        if (keep()) patch({ notice: mediaErrorMessage(error, video ? 'media' : 'microphone'), mediaBlocked: true });
        return false;
      }
      const { stream } = opening;
      // Run the mic through the preferred noise cancellation before it is sent.
      const rawMic = stream.getAudioTracks()[0];
      let noiseMode = getNoisePreference();
      if (rawMic) {
        const chain = await processMic(rawMic, noiseMode);
        if (!keep()) {
          chain.dispose();
          return false;
        }
        if (chain.track !== rawMic) {
          stream.removeTrack(rawMic);
          stream.addTrack(chain.track);
        } else if (noiseMode === 'strong') noiseMode = 'standard';
        micDispose.current = chain.dispose;
      }
      const cam = stream.getVideoTracks()[0] ?? null;
      cameraTrack.current = cam;
      // With the camera allowed, the browser now reveals the rest of its camera list.
      if (cam) void refreshVideoDevices();
      // Muted before the mic was ready: it must never be live, not even until the join answers.
      stream.getAudioTracks().forEach((track) => (track.enabled = !callRef.current.micMuted));
      patch({ localStream: stream, cameraOff: !cam, noiseMode });
      if (Platform.OS === 'web') void preferLoudspeaker();
      return true;
    },
    [patch, mediaKeeper, refreshVideoDevices, preferLoudspeaker],
  );

  /** A connection to one participant. The newcomer of the pair is the offerer. */
  const makePeer = useCallback(
    (userId: string, offerer: boolean) => {
      const local = callRef.current.localStream;
      if (!local || !iceConfig.current) return null;
      let pc: RTCPeerConnection;
      try {
        pc = createPeer(
          iceConfig.current,
          (d) => signal(d, userId),
          (remote) => upsertRemote(userId, { stream: remote }),
        );
      } catch (error) {
        // An extension/policy can leave getUserMedia working while RTCPeerConnection is blocked.
        console.warn('[flock] peer connection failed', error);
        patch({ notice: Platform.OS === 'web' ? webrtcBlockedMessage() : t(NATIVE_NOTICE) });
        return null;
      }
      const entry: Peer = { pc, pending: [], offerer, offerNo: 0, restart: () => {} };
      peers.current.set(userId, entry);
      // A link that drops (packet loss, Wi-Fi ↔ mobile data…) is restarted for as long as the call runs: a
      // phone can be without a line for a minute. The offerer of the pair renegotiates; the other side
      // asks for it, and offers by itself every second time (an older app doesn't know the question).
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      let attempts = 0;
      const restart = async () => {
        retryTimer = null;
        if (peers.current.get(userId)?.pc !== pc || ['connected', 'completed', 'closed'].includes(pc.iceConnectionState)) return;
        retryTimer = setTimeout(() => void restart(), RETRY_MS[Math.min(attempts, RETRY_MS.length - 1)]);
        // Offline: nothing would arrive. The reconnect restarts it.
        if (!chatStore.socket?.connected) return;
        attempts += 1;
        if (!offerer && attempts % 2 === 1) {
          signal({ type: 'restart' }, userId);
          return;
        }
        try {
          const offer = await pc.createOffer({ iceRestart: true });
          await pc.setLocalDescription(offer);
          signal({ type: 'offer', sdp: offer.sdp, n: ++entry.offerNo }, userId);
        } catch {}
      };
      entry.restart = () => {
        if (retryTimer) clearTimeout(retryTimer);
        attempts = 0;
        void restart();
      };
      pc.oniceconnectionstatechange = () => {
        const state = pc.iceConnectionState;
        if (state === 'connected' || state === 'completed') {
          attempts = 0;
          if (retryTimer) clearTimeout(retryTimer);
          retryTimer = null;
          return;
        }
        if (state === 'closed' && retryTimer) clearTimeout(retryTimer);
        if ((state === 'disconnected' || state === 'failed') && !retryTimer) {
          // 'disconnected' often heals by itself: give it a moment before restarting.
          retryTimer = setTimeout(() => void restart(), state === 'failed' ? 0 : 2000);
        }
      };
      if (offerer) {
        // Always negotiate a video slot, so camera/screen can be added mid-call with replaceTrack().
        pc.addTransceiver(outgoingAudio() ?? 'audio', { direction: 'sendrecv', streams: [local] });
        pc.addTransceiver(outgoingVideo() ?? 'video', { direction: 'sendrecv', streams: [local] });
      }
      // Dev-only hooks for call diagnostics (e2e tests read WebRTC stats through them).
      if (__DEV__) {
        (globalThis as any).__flockPc = pc;
        (globalThis as any).__flockPeers = peers.current;
        (globalThis as any).__flockNet = netReports.current;
      }
      upsertRemote(userId);
      return entry;
    },
    [patch, signal, upsertRemote, outgoingAudio, outgoingVideo],
  );

  const offerTo = useCallback(
    async (userId: string) => {
      const entry = peers.current.get(userId) ?? makePeer(userId, true);
      if (!entry) {
        upsertRemote(userId);
        return;
      }
      const offer = await entry.pc.createOffer();
      await entry.pc.setLocalDescription(offer);
      await applySenderQuality();
      signal({ type: 'offer', sdp: offer.sdp, n: ++entry.offerNo }, userId);
    },
    [makePeer, signal, upsertRemote, applySenderQuality],
  );

  /** Becomes a participant: the server answers with who is already in, and we connect to each. */
  const join = useCallback(
    (callId: string) => {
      const stillHere = mediaKeeper();
      void requestJoin('call:accept', { callId }, stillHere).then(async (res) => {
        if (!res) return;
        if (!res.ok) {
          cleanup();
          return;
        }
        if (callRef.current.callId !== callId) return;
        patch({
          isGroup: !!res.isGroup,
          conversationId: res.conversationId ?? callRef.current.conversationId,
          // A direct call keeps the other person's name (older servers sent the caller's view of it).
          title: res.isGroup ? (res.title ?? callRef.current.title) : callRef.current.title,
          guest: !!res.guest,
          ...(res.media !== undefined ? { sharedMedia: normalizeMedia(res.media, res.now) } : {}),
        });
        const ready = await mediaReady.current;
        for (const participant of (res.participants ?? []) as User[]) {
          if (!stillHere()) return;
          upsertRemote(participant.id, { user: participant });
          if (ready) await offerTo(participant.id).catch((e) => console.warn('[flock] offer failed', e));
        }
      });
    },
    [cleanup, patch, mediaKeeper, requestJoin, offerTo, upsertRemote],
  );

  const handleSignal = useCallback(
    async (from: string, data: any) => {
      if (data?.type === 'reaction' && typeof data.emoji === 'string') {
        const name = memberOf(callRef.current.conversationId, from)?.displayName ?? callRef.current.remotes.find((r) => r.userId === from)?.user?.displayName ?? callRef.current.peer?.displayName ?? '';
        addReaction(data.emoji.slice(0, 16), name);
        if (!callRef.current.speakerMuted) playReactionSound('receive', data.emoji.slice(0, 16));
        return;
      }
      if (data?.type === 'raise' && typeof data.raised === 'boolean') {
        if (data.raised && !callRef.current.raisedBy.includes(from) && !callRef.current.speakerMuted) playRaiseHandSound();
        setCall((c) => ({
          ...c,
          raisedBy: data.raised ? (c.raisedBy.includes(from) ? c.raisedBy : [...c.raisedBy, from]) : c.raisedBy.filter((id) => id !== from),
        }));
        return;
      }
      if (data?.type === 'net' && (data.q === 'good' || data.q === 'fair' || data.q === 'poor')) {
        netReports.current.set(from, { q: data.q, at: Date.now() });
        return;
      }
      if (data?.type === 'quality' && (data.voiceBitrate === 160 || data.voiceBitrate === 320) && typeof data.at === 'number') {
        if (data.at <= callRef.current.voiceBitrateAt) return;
        patch({ voiceBitrate: data.voiceBitrate, voiceBitrateAt: data.at });
        await applySenderQuality({ voiceBitrate: data.voiceBitrate });
        return;
      }
      if (data?.type === 'chat' && typeof data.text === 'string') {
        const author = callRef.current.isGroup
          ? memberOf(callRef.current.conversationId, from)?.displayName ?? callRef.current.remotes.find((r) => r.userId === from)?.user?.displayName
          : undefined;
        const msg: CallChatMessage = { id: String(data.id ?? Date.now()), mine: false, text: data.text.slice(0, 2000), at: Date.now(), author };
        setCall((c) => ({ ...c, chat: [...c.chat, msg], chatUnread: c.chatUnread + 1 }));
        // A short notification while the chat panel is closed (and the speaker isn't muted).
        if (!callRef.current.chatOpen && !callRef.current.speakerMuted) playCallChatSound();
        // In the background (another tab/app): a system notification too.
        notifyCallChat({ title: callRef.current.title || t('Call chat'), author: author ?? null, text: msg.text });
        return;
      }
      if (data?.type === 'muted' && typeof data.muted === 'boolean') {
        upsertRemote(from, { muted: data.muted, ...(typeof data.deafened === 'boolean' ? { deafened: data.deafened } : {}) });
        return;
      }
      if (data?.type === 'media') {
        upsertRemote(from, { video: !!data.video, screen: !!data.screen, ...(typeof data.muted === 'boolean' ? { muted: data.muted } : {}), ...(typeof data.deafened === 'boolean' ? { deafened: data.deafened } : {}) });
        return;
      }
      if (data?.type === 'offer') {
        if (!(await mediaReady.current)) return;
        const entry = peers.current.get(from) ?? makePeer(from, false);
        if (!entry) return;
        const { pc } = entry;
        // Both offered at once: the offerer's stands, the other side takes its own back.
        if (pc.signalingState === 'have-local-offer') {
          if (entry.offerer) return;
          await pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
        }
        await pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
        // Send our mic and current video back on the slots the offer created.
        for (const tr of pc.getTransceivers()) {
          const kind = tr.receiver.track?.kind;
          if (kind !== 'audio' && kind !== 'video') continue;
          tr.direction = 'sendrecv';
          const track = kind === 'audio' ? outgoingAudio() : outgoingVideo();
          if (tr.sender.track !== track) await tr.sender.replaceTrack(track).catch(() => {});
        }
        for (const cand of entry.pending) await pc.addIceCandidate(cand).catch(() => {});
        entry.pending = [];
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await applySenderQuality();
        signal({ type: 'answer', sdp: answer.sdp, n: data.n }, from);
        announceMedia(from);
        return;
      }
      const entry = peers.current.get(from);
      if (!entry) return;
      if (data?.type === 'restart') {
        if (!['connected', 'completed'].includes(entry.pc.iceConnectionState)) entry.restart();
        return;
      }
      if (data?.type === 'answer') {
        // An answer to an offer that a newer one (or theirs) has replaced.
        if (entry.pc.signalingState !== 'have-local-offer' || (typeof data.n === 'number' && data.n !== entry.offerNo)) return;
        await entry.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
        for (const cand of entry.pending) await entry.pc.addIceCandidate(cand).catch(() => {});
        entry.pending = [];
        announceMedia(from);
      } else if (data?.type === 'candidate') {
        if (entry.pc.remoteDescription) await entry.pc.addIceCandidate(data.candidate).catch(() => {});
        else entry.pending.push(data.candidate);
      }
    },
    [patch, setCall, upsertRemote, makePeer, outgoingAudio, outgoingVideo, signal, announceMedia, applySenderQuality, addReaction],
  );

  // ---------- socket events ----------

  useEffect(() => {
    const socket = chatStore.socket;
    if (!socket || !user) return;

    const toActive = () => {
      if (callRef.current.phase !== 'outgoing') return;
      callAudio.stopRingback();
      patch({ phase: 'active', answeredAt: Date.now() });
    };

    const onIncoming = (p: { callId: string; conversationId: string; video: boolean; caller: User; title: string; isGroup?: boolean }) => {
      if (callRef.current.phase !== 'idle') {
        if (callRef.current.callId !== p.callId) socket.emit('call:decline', { callId: p.callId });
        return;
      }
      setCall({
        ...IDLE,
        phase: 'incoming',
        callId: p.callId,
        conversationId: p.conversationId,
        isGroup: !!p.isGroup,
        video: p.video,
        peer: p.caller,
        title: p.title,
      });
      ringingHere.current = p.callId;
      callAudio.startRingtone();
    };

    const onAccepted = ({ callId, by }: { callId: string; by: string }) => {
      if (callRef.current.callId !== callId) return;
      if (by === user.id) {
        // Answered on another of my devices.
        ringingHere.current = null;
        if (!acceptedHere.current) cleanup();
        return;
      }
      toActive();
    };

    const onJoined = ({ callId, userId, user: joinedUser }: { callId: string; userId: string; user?: User }) => {
      if (callRef.current.callId !== callId || userId === user.id) return;
      const current = callRef.current;
      if (current.phase === 'active' && current.isGroup && !current.speakerMuted && !current.remotes.some((r) => r.userId === userId)) playParticipantSound(true);
      // Re-joined from another device: the old connection is dead, the new device will offer.
      if (peers.current.has(userId)) closePeer(userId);
      upsertRemote(userId, { user: joinedUser ?? memberOf(callRef.current.conversationId, userId) });
      toActive();
    };

    const onLeft = ({ callId, userId }: { callId: string; userId: string }) => {
      const current = callRef.current;
      if (current.callId !== callId) return;
      if (current.phase === 'active' && current.isGroup && !current.speakerMuted && current.remotes.some((r) => r.userId === userId)) playParticipantSound(false);
      closePeer(userId);
      // Fewer people: each of them gets a larger share of my camera's limit.
      void applySenderQuality();
    };

    const onRingStop = ({ callId }: { callId: string }) => {
      const c = callRef.current;
      if (c.callId === callId && c.phase === 'incoming') cleanup();
    };

    const onSignal = ({ callId, from, data }: { callId: string; from: string; data: any }) => {
      if (callRef.current.callId !== callId || !from) return;
      const next = (queues.current.get(from) ?? Promise.resolve())
        .then(() => handleSignal(from, data))
        .catch((e) => console.warn('[flock] call signal failed', e));
      queues.current.set(from, next);
    };

    const onEnded = ({ callId }: { callId: string }) => {
      if (callRef.current.callId === callId) cleanup();
    };

    const onMedia = ({ callId, media, now }: { callId: string; media: unknown; now?: number }) => {
      if (callRef.current.callId !== callId) return;
      setCall((c) => ({ ...c, sharedMedia: normalizeMedia(media, now) }));
    };

    // The server connection came back mid-call: take my place in the call again on this connection.
    // The call itself ends only if the server already gave up on me (after its grace period).
    const onReconnect = () => {
      const c = callRef.current;
      if (!c.callId || (c.phase !== 'active' && c.phase !== 'outgoing')) return;
      socket.timeout(8000).emit('call:rejoin', { callId: c.callId }, (err: unknown, res: any) => {
        if (callRef.current.callId !== c.callId) return;
        if (err) return;
        if (res?.error) {
          cleanup();
          return;
        }
        if (res?.media !== undefined) patch({ sharedMedia: normalizeMedia(res.media, res.now) });
        // Links that died while I was away renegotiate from my side.
        for (const [userId, peer] of peers.current) {
          // What I switched on or off meanwhile never reached them.
          announceMedia(userId);
          if (!['connected', 'completed'].includes(peer.pc.iceConnectionState)) peer.restart();
        }
      });
    };

    socket.on('call:incoming', onIncoming);
    socket.on('call:accepted', onAccepted);
    socket.on('call:participant-joined', onJoined);
    socket.on('call:participant-left', onLeft);
    socket.on('call:ring-stop', onRingStop);
    socket.on('call:signal', onSignal);
    socket.on('call:ended', onEnded);
    socket.on('call:media', onMedia);
    socket.on('connect', onReconnect);
    return () => {
      socket.off('connect', onReconnect);
      socket.off('call:incoming', onIncoming);
      socket.off('call:accepted', onAccepted);
      socket.off('call:participant-joined', onJoined);
      socket.off('call:participant-left', onLeft);
      socket.off('call:ring-stop', onRingStop);
      socket.off('call:signal', onSignal);
      socket.off('call:ended', onEnded);
      socket.off('call:media', onMedia);
    };
  }, [user, connected, cleanup, patch, setCall, closePeer, upsertRemote, handleSignal, signal, announceMedia, applySenderQuality]);

  // Watch real audio flow: video can work while audio silently doesn't (muted device, blocked playback…).
  useEffect(() => {
    if (call.phase !== 'active') return;
    let lastSent = -1;
    let lastReceived = -1;
    let stuckSend = 0;
    let stuckReceive = 0;
    const id = setInterval(async () => {
      const live = [...peers.current.values()].filter(({ pc }) => ['connected', 'completed'].includes(pc.iceConnectionState));
      if (!live.length) return;
      let sent = 0;
      let received = 0;
      try {
        for (const { pc } of live) {
          const stats = await pc.getStats();
          stats.forEach((r: any) => {
            const kind = r.kind ?? r.mediaType;
            if (r.type === 'outbound-rtp' && kind === 'audio') sent += r.bytesSent ?? 0;
            if (r.type === 'inbound-rtp' && kind === 'audio') received += r.bytesReceived ?? 0;
          });
        }
      } catch {
        return;
      }
      // Someone joining or leaving changes the totals: start counting again.
      if (sent < lastSent || received < lastReceived) lastSent = lastReceived = -1;
      stuckSend = lastSent >= 0 && sent <= lastSent && !callRef.current.micMuted ? stuckSend + 1 : 0;
      stuckReceive = lastReceived >= 0 && received <= lastReceived ? stuckReceive + 1 : 0;
      lastSent = sent;
      lastReceived = received;
      const issue = stuckSend >= 3 ? 'send' : stuckReceive >= 3 ? 'receive' : null;
      if (issue !== callRef.current.audioIssue) {
        if (issue) console.warn('[flock] call audio problem:', issue, { sent, received });
        patch({ audioIssue: issue });
      }
    }, 2000);
    return () => clearInterval(id);
  }, [call.phase, patch]);

  // Keep the in-call picker synchronized when a headset, AirPods, USB mic or
  // browser audio device is connected/disconnected.
  useEffect(() => {
    if (call.phase !== 'active') return;
    void refreshAudioDevices();
    void refreshVideoDevices();
    // A plugged/unplugged headset or webcam changes both lists.
    return callAudio.watchDevices(() => {
      void refreshAudioDevices();
      void refreshVideoDevices();
    });
  }, [call.phase, refreshAudioDevices, refreshVideoDevices]);

  // A phone must not switch its screen off in the middle of a call.
  const inCall = call.phase === 'active' || call.phase === 'outgoing';
  useEffect(() => (inCall ? keepScreenAwake() : undefined), [inCall]);

  // Closing/reloading the tab ends the call right away (the server also ends it when the socket drops).
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onLeave = () => {
      const c = callRef.current;
      if (c.phase === 'idle' || !c.callId) return;
      chatStore.socket?.emit(c.phase === 'incoming' ? 'call:decline' : 'call:end', { callId: c.callId });
    };
    window.addEventListener('pagehide', onLeave);
    return () => window.removeEventListener('pagehide', onLeave);
  }, []);

  // Hang up if the user signs out mid-call.
  useEffect(() => {
    if (!user && callRef.current.phase !== 'idle') cleanup();
  }, [user, cleanup]);

  // ---------- actions ----------

  const accept = useCallback(
    async (audioOnly?: boolean) => {
      const c = callRef.current;
      if (c.phase !== 'incoming' || !c.callId) return;
      acceptedHere.current = true;
      const video = c.video && !audioOnly;
      patch({ phase: 'active', answeredAt: Date.now(), video, speakerOn: video });
      const stillHere = mediaKeeper();
      await callAudio.prepare();
      if (!stillHere()) return;
      callAudio.start(video);
      mediaReady.current = prepareMedia(video);
      await mediaReady.current;
      if (stillHere()) join(c.callId);
    },
    [patch, mediaKeeper, prepareMedia, join],
  );

  const joinCall = useCallback(
    async (conversationId: string) => {
      const running = chatStore.state.activeCalls[conversationId];
      const conversation = chatStore.state.conversations.find((c) => c.id === conversationId);
      if (!running || !conversation || callRef.current.phase !== 'idle') return;
      setCall({
        ...IDLE,
        phase: 'incoming',
        callId: running.callId,
        conversationId,
        isGroup: conversation.type === 'group',
        video: running.video,
        peer: conversation.type === 'direct' ? (conversation.members.find((m) => m.id !== user?.id) ?? null) : null,
        title: conversation.name,
      });
      // Join with the camera off; it can be turned on from the dock.
      await accept(true);
    },
    [setCall, accept, user],
  );

  const joinInvitedCall = useCallback(
    async (callId: string) => {
      if (callRef.current.phase !== 'idle') return;
      const running = await api.invitedCall(callId);
      setCall({
        ...IDLE,
        phase: 'incoming',
        callId,
        conversationId: running.conversationId,
        isGroup: true,
        video: running.video,
        title: running.title ?? t('Group call'),
        guest: true,
      });
      await accept(true);
    },
    [accept, setCall],
  );

  const inviteGuests = useCallback(async (userIds: string[]) => {
    const callId = callRef.current.callId;
    if (!callId || !chatStore.socket || !userIds.length) return [];
    return new Promise<User[]>((resolve, reject) => {
      chatStore.socket?.emit('call:invite-guests', { callId, userIds }, (res: any) => {
        if (!res?.ok) reject(new Error(t(res?.error || 'Could not send invitation')));
        else resolve((res.invited ?? []) as User[]);
      });
    });
  }, []);

  const joinRoom = useCallback(
    async (code: string, start?: JoinStart) => {
      const socket = chatStore.socket;
      if (callRef.current.phase !== 'idle') return t('You are already in a call');
      if (!socket) return t("Can't reach the Flock server. Check your connection.");
      // Join with the camera off; it can be turned on from the dock.
      setCall({
        ...IDLE,
        phase: 'active',
        isGroup: true,
        video: false,
        answeredAt: Date.now(),
        title: t('Meeting'),
        guest: !account,
        // With the sound off the microphone is off too, as in the call itself (toggleSpeakerMute).
        micMuted: !!start?.muted || !!start?.speakerMuted,
        speakerMuted: !!start?.speakerMuted,
        micMutedBySpeaker: !!start?.speakerMuted && !start.muted,
      });
      acceptedHere.current = true;
      const stillHere = mediaKeeper();
      await callAudio.prepare();
      if (!stillHere()) return null;
      callAudio.start(false);
      mediaReady.current = prepareMedia(false);
      const res = await requestJoin('room:join', { code }, stillHere);
      if (!res) return null;
      if (!res.ok) {
        cleanup();
        return t(res.error || 'This meeting has ended');
      }
      patch({
        callId: res.callId,
        title: res.title || t('Meeting'),
        room: res.room,
        ...(res.media !== undefined ? { sharedMedia: normalizeMedia(res.media, res.now) } : {}),
      });
      const ready = await mediaReady.current;
      // The tracks already follow it (see prepareMedia); the others still have to be told.
      if (ready && callRef.current.micMuted) signal({ type: 'muted', muted: true, deafened: callRef.current.speakerMuted });
      for (const participant of (res.participants ?? []) as User[]) {
        if (!stillHere()) return null;
        upsertRemote(participant.id, { user: participant });
        if (ready) await offerTo(participant.id).catch((e) => console.warn('[flock] offer failed', e));
      }
      return null;
    },
    [account, setCall, mediaKeeper, requestJoin, prepareMedia, cleanup, patch, signal, upsertRemote, offerTo],
  );

  const startCall = useCallback(
    async (conversation: Conversation, video: boolean) => {
      if (callRef.current.phase !== 'idle' || !chatStore.socket) return;
      if (chatStore.state.activeCalls[conversation.id]) return joinCall(conversation.id);
      const isGroup = conversation.type === 'group';
      const peer = isGroup ? null : (conversation.members.find((m) => m.id !== user?.id) ?? null);
      setCall({ ...IDLE, phase: 'outgoing', conversationId: conversation.id, isGroup, video, peer, title: conversation.name, speakerOn: video });
      const stillHere = mediaKeeper();
      await callAudio.prepare();
      if (!stillHere()) return;
      callAudio.start(video);
      callAudio.startRingback();
      mediaReady.current = prepareMedia(video);
      void requestJoin('call:invite', { conversationId: conversation.id, video }, stillHere).then(async (res) => {
        if (!res) return;
        if (!res.ok) {
          cleanup();
          return;
        }
        patch({ callId: res.callId });
        if (res.alreadyRunning) {
          // Someone started a call here at the same moment: join theirs instead.
          acceptedHere.current = true;
          callAudio.stopRingback();
          patch({ phase: 'active', answeredAt: Date.now() });
          await mediaReady.current;
          if (stillHere()) join(res.callId);
        }
      });
      await mediaReady.current;
    },
    [user, cleanup, patch, mediaKeeper, requestJoin, prepareMedia, setCall, joinCall, join],
  );

  const decline = useCallback(
    (quickReply?: string) => {
      const c = callRef.current;
      if (c.callId) chatStore.socket?.emit('call:decline', { callId: c.callId });
      if (quickReply && c.conversationId) chatStore.send(c.conversationId, quickReply);
      cleanup();
    },
    [cleanup],
  );

  const hangUp = useCallback(() => {
    const c = callRef.current;
    if (c.callId) {
      // Answered, but the microphone was still opening: the server hasn't got me in, so that is a decline.
      const event = ringingHere.current === c.callId ? 'call:decline' : 'call:end';
      chatStore.socket?.emit(event, { callId: c.callId });
    }
    cleanup();
  }, [cleanup]);

  const replaceMicrophone = useCallback(
    async (mode: NoiseMode, deviceId = callRef.current.audioInputId) => {
      const c = callRef.current;
      if (mode === 'strong' && !strongNoiseSupported()) mode = 'standard';
      if (!c.localStream) return;
      const keep = mediaKeeper();
      let raw: MediaStreamTrack;
      try {
        const base = micConstraints(mode);
        const constraints = Platform.OS === 'web' && deviceId && deviceId !== 'default' ? { ...base, deviceId: { exact: deviceId } } : base;
        raw = (await navigator.mediaDevices.getUserMedia({ audio: constraints })).getAudioTracks()[0]!;
      } catch (error) {
        if (keep()) patch({ notice: mediaErrorMessage(error, 'microphone') });
        return;
      }
      if (!keep(raw)) return;
      const chain = await processMic(raw, mode);
      if (!keep()) {
        chain.dispose();
        return;
      }
      const applied: NoiseMode = mode === 'strong' && chain.track === raw ? 'standard' : mode;
      // Read now, not from `c`: mute can change while the microphone opens. Only the track that is
      // sent is switched, as in toggleMic; a disabled raw track would feed the noise filter silence.
      chain.track.enabled = !callRef.current.micMuted;
      // Swap the mic everywhere it is used: the live screen-audio mix, or the call's audio senders.
      const mix = screenAudio.current;
      if (mix) {
        const input = mix.ctx.createMediaStreamSource(new MediaStream([chain.track]));
        input.connect(mix.out);
        mix.micInput.disconnect();
        mix.micInput = input;
      } else {
        await setSenders('audio', chain.track);
        if (!keep()) {
          chain.dispose();
          return;
        }
      }
      const old = c.localStream.getAudioTracks()[0];
      if (old) c.localStream.removeTrack(old);
      c.localStream.addTrack(chain.track);
      micDispose.current?.();
      micDispose.current = chain.dispose;
      setCall((s) => ({ ...s, noiseMode: applied, audioInputId: deviceId || 'default', notice: null, mediaVersion: s.mediaVersion + 1 }));
    },
    [patch, mediaKeeper, setCall, setSenders],
  );

  useEffect(() => {
    replaceMicRef.current = replaceMicrophone;
  }, [replaceMicrophone]);

  const setNoiseMode = useCallback((mode: NoiseMode) => replaceMicrophone(mode), [replaceMicrophone]);

  const selectAudioInput = useCallback(
    async (deviceId: string) => {
      if (Platform.OS === 'web') {
        if (deviceId === callRef.current.audioInputId) return;
        await replaceMicrophone(callRef.current.noiseMode, deviceId);
        if (callRef.current.audioInputId === deviceId) saveDevice('input', deviceId);
        await refreshAudioDevices();
        return;
      }
      await callAudio.selectRoute(deviceId);
      await refreshAudioDevices();
    },
    [refreshAudioDevices, replaceMicrophone],
  );

  const selectAudioOutput = useCallback(
    async (deviceId: string) => {
      if (Platform.OS === 'web') {
        // A phone call route (loudspeaker / earpiece / headset) is switched through the mic it pairs with.
        if (deviceId.startsWith(ROUTE_PREFIX)) {
          const inputId = deviceId.slice(ROUTE_PREFIX.length);
          if (inputId !== callRef.current.audioInputId) await replaceMicrophone(callRef.current.noiseMode, inputId);
          await refreshAudioDevices();
          return;
        }
        patch({ audioOutputId: deviceId });
        saveDevice('output', deviceId);
        return;
      }
      await callAudio.selectRoute(deviceId);
      await refreshAudioDevices();
    },
    [patch, refreshAudioDevices, replaceMicrophone],
  );

  /** Sets my microphone and the call's sound together, and lets the others show it on my tile. */
  const setMyAudio = useCallback(
    (next: { micMuted: boolean; speakerMuted: boolean; micMutedBySpeaker: boolean }) => {
      callRef.current.localStream?.getAudioTracks().forEach((t) => (t.enabled = !next.micMuted));
      patch(next);
      signal({ type: 'muted', muted: next.micMuted, deafened: next.speakerMuted });
    },
    [patch, signal],
  );

  const toggleMic = useCallback(() => {
    const c = callRef.current;
    const micMuted = !c.micMuted;
    // Speaking while hearing nobody makes no sense: opening the microphone brings the sound back too,
    // like Discord (Flock Issues).
    setMyAudio({ micMuted, speakerMuted: micMuted && c.speakerMuted, micMutedBySpeaker: false });
  }, [setMyAudio]);

  const toggleCamera = useCallback(async () => {
    const c = callRef.current;
    if (!c.localStream) {
      if (!rtcSupported()) patch({ notice: Platform.OS === 'web' ? webrtcBlockedMessage() : t(NATIVE_NOTICE) });
      return;
    }
    if (!c.cameraOff) {
      // Release the camera entirely (its light goes off), not just mute it.
      const cam = cameraTrack.current;
      cameraTrack.current = null;
      if (cam) {
        c.localStream.removeTrack(cam);
        cam.stop();
      }
      setCall((s) => ({ ...s, cameraOff: true, mediaVersion: s.mediaVersion + 1 }));
      await syncVideoSender();
      return;
    }
    const keep = mediaKeeper();
    try {
      // Turn on the camera picked earlier in the call, if any.
      const cam = await getCameraTrack(c.videoDeviceId);
      if (!keep(cam)) return;
      cameraTrack.current = cam;
      c.localStream.addTrack(cam);
      setCall((s) => ({ ...s, cameraOff: false, frontCamera: cam.getSettings?.().facingMode !== 'environment', notice: null, mediaVersion: s.mediaVersion + 1 }));
      await syncVideoSender();
      void refreshVideoDevices();
    } catch (e: any) {
      if (keep()) patch({ notice: e.message });
    }
  }, [patch, mediaKeeper, setCall, syncVideoSender, refreshVideoDevices]);

  /** Swaps the local camera for another one without dropping the call. */
  const selectVideoDevice = useCallback(
    async (deviceId: string) => {
      const c = callRef.current;
      if (!c.localStream) {
        patch({ notice: t('Turn the camera on first, then switch it.') });
        return;
      }
      if (!c.cameraOff && c.videoDeviceId === deviceId) return;
      const keep = mediaKeeper();
      try {
        let track: MediaStreamTrack;
        try {
          track = await getCameraTrack(deviceId);
        } catch (first) {
          // Phones open one camera at a time: release the current one and try again.
          const current = cameraTrack.current;
          if (!current || !keep()) throw first;
          current.stop();
          track = await getCameraTrack(deviceId);
        }
        if (!keep(track)) return;
        const old = cameraTrack.current;
        cameraTrack.current = track;
        c.localStream.addTrack(track);
        if (old) {
          c.localStream.removeTrack(old);
          old.stop();
        }
        setCall((s) => ({ ...s, cameraOff: false, videoDeviceId: deviceId, notice: null, mediaVersion: s.mediaVersion + 1 }));
        await syncVideoSender();
        void refreshVideoDevices();
      } catch (e: any) {
        if (keep()) patch({ notice: e.message });
      }
    },
    [patch, mediaKeeper, setCall, syncVideoSender, refreshVideoDevices],
  );

  const toggleScreenShare = useCallback(async () => {
    if (!callRef.current.localStream) return;
    if (screenTrack.current) {
      const t = screenTrack.current;
      screenTrack.current = null;
      t.stop();
      stopScreenAudio();
      patch({ sharingScreen: false, sharingAudio: false, screenStream: null });
      await syncVideoSender();
      return;
    }
    if (!screenShareSupported()) {
      patch({ notice: screenShareUnavailableMessage() });
      return;
    }
    const keep = mediaKeeper();
    try {
      const preset = STREAM_PRESETS[callRef.current.streamQuality];
      const fps = callRef.current.streamFps;
      let display: MediaStream;
      if (Platform.OS === 'android') {
        const screen = Dimensions.get('screen');
        const physicalLongEdge = Math.max(screen.width, screen.height) * PixelRatio.get();
        // Capture up to 2K once; sender scaling applies the live 1080p/720p/480p choice
        // without showing Android's MediaProjection permission dialog again.
        const resolutionScale = Math.min(1, Math.max(STREAM_PRESETS['2k'].width, STREAM_PRESETS['2k'].height) / physicalLongEdge);
        display = await (navigator.mediaDevices as any).getDisplayMedia({
          android: { createConfigForDefaultDisplay: true, resolutionScale },
        });
      } else {
        // Asking for audio makes the browser offer "Share tab/system audio" in its own picker (like Google Meet).
        display = await (navigator.mediaDevices as any).getDisplayMedia({
          video: {
            width: { ideal: preset.width, max: preset.width },
            height: { ideal: preset.height, max: preset.height },
            frameRate: { ideal: fps, max: fps },
          },
          // restrictOwnAudio keeps Flock's own playback (the other callers' voices) out of captured
          // system audio — otherwise they hear themselves echoed back.
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, restrictOwnAudio: true },
          systemAudio: 'include',
          selfBrowserSurface: 'exclude',
          surfaceSwitching: 'include',
        });
      }
      if (!keep(...display.getTracks())) return;
      const track = display.getVideoTracks()[0]!;
      if ('contentHint' in track) track.contentHint = 'detail';
      screenTrack.current = track;
      // The browser's own "Stop sharing" button ends the track.
      track.onended = () => {
        if (screenTrack.current !== track) return;
        screenTrack.current = null;
        stopScreenAudio();
        patch({ sharingScreen: false, sharingAudio: false, screenStream: null });
        syncVideoSender();
      };

      // Mix the shared audio with the mic into the existing audio senders — no renegotiation.
      let shared: MediaStreamTrack | undefined = Platform.OS === 'web' ? display.getAudioTracks()[0] : undefined;
      let notice: string | null = null;
      const surface = (track.getSettings() as { displaySurface?: string }).displaySurface;
      const ownAudioExcluded = (shared?.getSettings() as { restrictOwnAudio?: boolean } | undefined)?.restrictOwnAudio === true;
      if (shared && surface === 'monitor' && !ownAudioExcluded) {
        // This browser can't remove the call from system audio: sharing it would echo the other
        // callers' voices back to them, so share the screen without sound.
        shared.stop();
        shared = undefined;
        notice = t("Your browser can't keep the call out of system audio, so the screen is shared without sound. Share a tab to include its audio.");
      }
      const mic = callRef.current.localStream?.getAudioTracks()[0];
      let withAudio = false;
      if (shared && mic) {
        const ctx = new AudioContext();
        const out = ctx.createMediaStreamDestination();
        const micInput = ctx.createMediaStreamSource(new MediaStream([mic]));
        micInput.connect(out);
        ctx.createMediaStreamSource(new MediaStream([shared])).connect(out);
        const mixed = out.stream.getAudioTracks()[0]!;
        screenAudio.current = { track: shared, ctx, mixed, out, micInput };
        await setSenders('audio', mixed);
        if (!keep()) return;
        withAudio = true;
      }
      patch({ sharingScreen: true, sharingAudio: withAudio, screenStream: new MediaStream([track]), notice });
      await syncVideoSender();
    } catch (error) {
      // The user chose "Cancel" in the browser's own picker: no message.
      const name = (error as { name?: string } | null)?.name;
      if (keep() && name !== 'NotAllowedError' && name !== 'PermissionDeniedError' && name !== 'AbortError') {
        patch({ notice: mediaErrorMessage(error, 'screen') });
      }
    }
  }, [patch, mediaKeeper, syncVideoSender, setSenders, stopScreenAudio]);

  const setVoiceBitrate = useCallback(
    async (voiceBitrate: VoiceBitrate) => {
      const at = Math.max(Date.now(), callRef.current.voiceBitrateAt + 1);
      patch({ voiceBitrate, voiceBitrateAt: at });
      signal({ type: 'quality', voiceBitrate, at });
      await applySenderQuality({ voiceBitrate });
    },
    [applySenderQuality, patch, signal],
  );

  const setStreamQuality = useCallback(
    async (streamQuality: StreamQuality) => {
      patch({ streamQuality });
      const track = screenTrack.current;
      if (Platform.OS === 'web' && track) {
        const preset = STREAM_PRESETS[streamQuality];
        await track
          .applyConstraints({ width: { ideal: preset.width, max: preset.width }, height: { ideal: preset.height, max: preset.height } })
          .catch(() => {});
      }
      await applySenderQuality({ streamQuality });
    },
    [applySenderQuality, patch],
  );

  const setStreamFps = useCallback(
    async (streamFps: StreamFps) => {
      patch({ streamFps });
      if (Platform.OS === 'web' && screenTrack.current) {
        await screenTrack.current.applyConstraints({ frameRate: { ideal: streamFps, max: streamFps } }).catch(() => {});
      }
      await applySenderQuality({ streamFps });
    },
    [applySenderQuality, patch],
  );

  const toggleSpeaker = useCallback(() => {
    void selectAudioOutput(callRef.current.speakerOn ? 'AUTOMATIC' : 'SPEAKER_PHONE');
  }, [selectAudioOutput]);

  /**
   * Speaker button: silences every received call sound without touching the per-person volumes. The
   * microphone goes off with it, and comes back with it unless it was already off (Flock Issues, like Discord).
   */
  const toggleSpeakerMute = useCallback(() => {
    const c = callRef.current;
    if (c.speakerMuted) setMyAudio({ micMuted: c.micMuted && !c.micMutedBySpeaker, speakerMuted: false, micMutedBySpeaker: false });
    else setMyAudio({ micMuted: true, speakerMuted: true, micMutedBySpeaker: !c.micMuted });
  }, [setMyAudio]);

  /**
   * Browser front/back switch. Asks for the other *facing* (not the next device in the list, which
   * on phones holds several back lenses), and closes the current camera first when the phone can't
   * keep two open; if the other side won't open, the camera we had comes back.
   */
  const flipWebCamera = useCallback(async () => {
    const c = callRef.current;
    if (!c.localStream || c.cameraOff) return;
    const old = cameraTrack.current;
    const facing = (old?.getSettings?.().facingMode as string | undefined) ?? (c.frontCamera ? 'user' : 'environment');
    const target: 'user' | 'environment' = facing === 'environment' ? 'user' : 'environment';
    const keep = mediaKeeper();
    const put = async (track: MediaStreamTrack, front: boolean) => {
      if (!keep(track)) return;
      cameraTrack.current = track;
      c.localStream!.addTrack(track);
      if (old && old !== track) c.localStream!.removeTrack(old);
      setCall((s) => ({ ...s, cameraOff: false, frontCamera: front, videoDeviceId: track.getSettings?.().deviceId ?? 'default', notice: null, mediaVersion: s.mediaVersion + 1 }));
      await syncVideoSender();
    };
    try {
      let track: MediaStreamTrack;
      try {
        track = await getFacingCameraTrack(target);
      } catch {
        if (!keep()) return;
        old?.stop();
        track = await getFacingCameraTrack(target);
      }
      if (old && old.readyState !== 'ended') old.stop();
      await put(track, target === 'user');
    } catch (e) {
      if (!keep()) return;
      patch({ notice: e instanceof Error ? e.message : String(e) });
      // Bring the previous camera back so the call doesn't lose video.
      if (old?.readyState === 'ended') {
        try {
          await put(await getFacingCameraTrack(target === 'user' ? 'environment' : 'user'), target !== 'user');
        } catch {}
      }
    }
  }, [patch, mediaKeeper, setCall, syncVideoSender]);

  const flipCamera = useCallback(() => {
    const c = callRef.current;
    if (Platform.OS === 'web') {
      void flipWebCamera();
      return;
    }
    switchCamera(c.localStream);
    patch({ frontCamera: !c.frontCamera });
  }, [patch, flipWebCamera]);


  // Phones close the camera when another app or a phone call takes it, and it stays closed: the others then
  // see a still picture. Open it again once the page is in front. Links that dropped meanwhile are
  // retried at once, also when the line comes back.
  useEffect(() => {
    if (!inCall || Platform.OS !== 'web' || typeof document === 'undefined') return;
    let opening = false;
    const reopenCamera = async () => {
      const c = callRef.current;
      const old = cameraTrack.current;
      if (opening || c.cameraOff || !c.localStream || old?.readyState !== 'ended') return;
      opening = true;
      const keep = mediaKeeper();
      try {
        const cam = c.frontCamera ? await getCameraTrack(c.videoDeviceId) : await getFacingCameraTrack('environment');
        if (!keep(cam)) return;
        if (callRef.current.cameraOff || cameraTrack.current !== old) return cam.stop();
        cameraTrack.current = cam;
        c.localStream.removeTrack(old);
        c.localStream.addTrack(cam);
        setCall((s) => ({ ...s, mediaVersion: s.mediaVersion + 1 }));
        await syncVideoSender();
      } catch {
        // Still taken: tried again the next time the page comes to the front.
      } finally {
        opening = false;
      }
    };
    const back = () => {
      if (document.visibilityState !== 'visible') return;
      for (const { pc, restart } of peers.current.values()) if (['disconnected', 'failed'].includes(pc.iceConnectionState)) restart();
      void reopenCamera();
    };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('online', back);
    return () => {
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('online', back);
    };
  }, [inCall, mediaKeeper, setCall, syncVideoSender]);

  const setMinimized = useCallback((minimized: boolean) => patch({ minimized }), [patch]);
  const setMiniPreview = useCallback((miniPreview: boolean) => patch({ miniPreview }), [patch]);

  const toggleRaiseHand = useCallback(() => {
    const c = callRef.current;
    // Direct calls have no hand to raise.
    if (!c.isGroup) return;
    const raised = !c.raised;
    if (raised) playRaiseHandSound();
    patch({ raised });
    signal({ type: 'raise', raised });
  }, [patch, signal]);

  const lowerHand = useCallback(() => {
    if (!callRef.current.raised) return;
    patch({ raised: false });
    signal({ type: 'raise', raised: false });
  }, [patch, signal]);

  const sendReaction = useCallback(
    (emoji: string) => {
      // A short cooldown keeps rapid taps from piling emojis on top of each other.
      const now = Date.now();
      if (now - lastReaction.current < REACTION_COOLDOWN_MS) return;
      lastReaction.current = now;
      signal({ type: 'reaction', emoji });
      addReaction(emoji, t('You'));
      playReactionSound('send', emoji);
    },
    [signal, addReaction],
  );

  const sendChat = useCallback(
    (text: string) => {
      const body = text.trim().slice(0, 2000);
      if (!body) return;
      const msg: CallChatMessage = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, mine: true, text: body, at: Date.now() };
      signal({ type: 'chat', id: msg.id, text: body });
      setCall((c) => ({ ...c, chat: [...c.chat, msg] }));
    },
    [signal, setCall],
  );

  const readChat = useCallback(() => patch({ chatUnread: 0 }), [patch]);
  const setChatOpen = useCallback((chatOpen: boolean) => patch({ chatOpen }), [patch]);

  const setParticipantVolume = useCallback((userId: string, volume: number) => {
    if (!Number.isFinite(volume)) return;
    setCall((current) => ({ ...current, remotes: current.remotes.map((remote) => remote.userId === userId ? { ...remote, volume: Math.max(0, Math.min(1, volume)) } : remote) }));
  }, [setCall]);

  // Connection quality, every 2 s. Both ends of a link see the same loss and round trip, so a link
  // alone can't say whose internet is weak. Each of us judges our own connection (our round trip to the
  // server, plus our call links when they agree) and tells the others; their badge shows what they said.
  useEffect(() => {
    if (call.phase !== 'active') return;
    let disposed = false;
    const previous = new Map<string, { received: number; lost: number }>();
    const pings: number[] = [];
    const rank = { good: 0, fair: 1, poor: 2 } as const;
    const levels = ['good', 'fair', 'poor'] as const;
    netReports.current.clear();

    /** My round trip to the server in ms, or Infinity when it doesn't answer in time. */
    const ping = () =>
      new Promise<number>((resolve) => {
        const socket = chatStore.socket;
        if (!socket?.connected) return resolve(Infinity);
        const started = Date.now();
        socket.timeout(3000).emit('net:ping', null, (err: unknown) => resolve(err ? Infinity : Date.now() - started));
      });

    const timer = setInterval(async () => {
      const links = new Map<string, NetQuality>();
      const [serverRtt] = await Promise.all([
        ping(),
        (async () => {
          for (const [userId, { pc }] of peers.current) {
            if (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed') {
              links.set(userId, 'poor');
              continue;
            }
            if (!['connected', 'completed'].includes(pc.iceConnectionState)) continue;
            const stats = await pc.getStats().catch(() => null);
            if (!stats) continue;
            let rtt = 0;
            let jitter = 0;
            let received = 0;
            let lost = 0;
            let upLoss = 0;
            stats.forEach((r: any) => {
              if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded' && typeof r.currentRoundTripTime === 'number') rtt = Math.max(rtt, r.currentRoundTripTime);
              if (r.type === 'inbound-rtp' && (r.kind ?? r.mediaType) === 'audio') {
                received += r.packetsReceived ?? 0;
                lost += Math.max(0, r.packetsLost ?? 0);
                jitter = Math.max(jitter, r.jitter ?? 0);
              }
              if (r.type === 'remote-inbound-rtp' && (r.kind ?? r.mediaType) === 'audio') {
                upLoss = Math.max(upLoss, r.fractionLost ?? 0);
                if (typeof r.roundTripTime === 'number') rtt = Math.max(rtt, r.roundTripTime);
              }
            });
            const before = previous.get(userId);
            previous.set(userId, { received, lost });
            const dReceived = before ? received - before.received : 0;
            const dLost = before ? lost - before.lost : 0;
            const downLoss = dReceived + dLost > 0 ? dLost / (dReceived + dLost) : 0;
            const loss = Math.max(downLoss, upLoss);
            links.set(userId, loss > 0.1 || rtt > 0.7 || jitter > 0.12 ? 'poor' : loss > 0.03 || rtt > 0.35 || jitter > 0.05 ? 'fair' : 'good');
          }
        })(),
      ]);
      if (disposed) return;

      // My own connection: the round trip to the server (median of the last three) says the most.
      pings.push(serverRtt);
      if (pings.length > 3) pings.shift();
      const typical = [...pings].sort((a, b) => a - b)[Math.floor((pings.length - 1) / 2)]!;
      let own: number = rank[typical > 900 ? 'poor' : typical > 400 ? 'fair' : 'good'];
      // Call links count against me only when most of them are weak (one weak link points at them),
      // or, with just one other person, when my server round trip already looks shaky.
      const linkRanks = [...links.values()].map((q) => rank[q]).sort((a, b) => a - b);
      if (linkRanks.length >= 2) own = Math.max(own, linkRanks[Math.floor((linkRanks.length - 1) / 2)]!);
      else if (linkRanks.length === 1 && own >= rank.fair) own = Math.max(own, linkRanks[0]!);
      const localNet = levels[Math.min(own, 2)]!;
      signal({ type: 'net', q: localNet });

      // Everyone else: what they last reported; a dropped link is poor whatever they said; someone who
      // doesn't report (an older app) falls back to the link measurement. But while my own connection
      // is the weak one, a bad link or a late report says nothing about them: their reports reach me
      // late on my slow line, and falling back to the link showed everyone as weak along with me
      // (Flock Issues). Then they keep what they last said.
      const now = Date.now();
      const mineWeak = own >= rank.fair;
      setCall((current) => {
        const remotes = current.remotes.map((r) => {
          const report = netReports.current.get(r.userId);
          const link = links.get(r.userId);
          const pc = peers.current.get(r.userId)?.pc;
          const dropped = pc?.iceConnectionState === 'disconnected' || pc?.iceConnectionState === 'failed';
          const fresh = !!report && now - report.at < 7000;
          const net: NetQuality | undefined =
            dropped && !mineWeak ? 'poor' : fresh ? report!.q : mineWeak ? report?.q : link;
          return net !== r.net ? { ...r, net } : r;
        });
        if (current.localNet === localNet && remotes.every((r, i) => r === current.remotes[i])) return current;
        return { ...current, localNet, remotes };
      });
    }, 2000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [call.phase, setCall, signal]);

  useEffect(() => {
    if (call.phase !== 'active') return;
    let disposed = false;
    let busy = false;
    // Read existing WebRTC levels without adding an audio pipeline or remounting video views.
    const energy = new Map<string, { energy: number; duration: number }>();
    const lastVoice = new Map<string, number>();
    const timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const active = new Set<string>();
        for (const [userId, { pc }] of peers.current) {
          const stats = await pc.getStats().catch(() => null);
          if (!stats || disposed) continue;
          stats.forEach((report: any) => {
            if ((report.kind ?? report.mediaType) !== 'audio') return;
            const local = report.type === 'media-source';
            if (!local && report.type !== 'inbound-rtp') return;
            const key = `${userId}:${report.id}`;
            const previous = energy.get(key);
            let level = report.audioLevel ?? 0;
            if (typeof report.totalAudioEnergy === 'number' && typeof report.totalSamplesDuration === 'number') {
              if (report.audioLevel == null && previous && report.totalSamplesDuration > previous.duration) {
                level = Math.sqrt(Math.max(0, (report.totalAudioEnergy - previous.energy) / (report.totalSamplesDuration - previous.duration)));
              }
              energy.set(key, { energy: report.totalAudioEnergy, duration: report.totalSamplesDuration });
            }
            if (level > 0.025 && (!local || !callRef.current.micMuted)) active.add(local ? 'local' : userId);
          });
        }
        if (disposed) return;
        const now = Date.now();
        active.forEach((id) => lastVoice.set(id, now));
        const speaking = (id: string) => now - (lastVoice.get(id) ?? 0) < 450;
        setCall((current) => {
          const localSpeaking = !current.micMuted && speaking('local');
          const remotes = current.remotes.map((remote) => !!remote.speaking === speaking(remote.userId) ? remote : { ...remote, speaking: speaking(remote.userId) });
          if (!!current.localSpeaking === localSpeaking && remotes.every((remote, index) => remote === current.remotes[index])) return current;
          return { ...current, localSpeaking, remotes };
        });
      } catch { /* A peer can close while its stats are being read. */ }
      finally { busy = false; }
    }, 200);
    return () => { disposed = true; clearInterval(timer); };
  }, [call.phase, call.callId, setCall]);

  // After the microphone was blocked: open it again and, once it opens, connect to everyone already
  // in the call (their offers were turned away while there was nothing to answer with).
  const retryMedia = useCallback(async () => {
    const c = callRef.current;
    if (c.phase === 'idle' || !c.mediaBlocked) return;
    patch({ notice: null });
    const attempt = prepareMedia(false);
    mediaReady.current = attempt;
    if (!(await attempt)) return;
    if (callRef.current.micMuted) signal({ type: 'muted', muted: true, deafened: callRef.current.speakerMuted });
    for (const remote of callRef.current.remotes) await offerTo(remote.userId).catch((e) => console.warn('[flock] offer failed', e));
  }, [patch, prepareMedia, signal, offerTo]);

  const shareMedia = useCallback(
    async (url: string, kind: CallMediaKind, title?: string) => {
      const callId = callRef.current.callId;
      const socket = chatStore.socket;
      if (!callId || !socket) return null;
      // An older server never answers: give up after a while instead of leaving the button spinning.
      const res = await new Promise<any>((resolve) =>
        socket.timeout(8000).emit('call:media:share', { callId, url, kind, title }, (err: unknown, answer: any) => resolve(err ? null : answer)),
      );
      if (!res?.ok) {
        throw new Error(
          res?.error === 'invalid link'
            ? t('Enter a valid link that starts with http:// or https://')
            : res?.error === 'someone else is sharing'
              ? t('Someone else is already sharing a link in this call')
              : t('Could not share this link'),
        );
      }
      if (callRef.current.callId !== callId) return null;
      const shared = normalizeMedia(res.media, res.now);
      patch({ sharedMedia: shared });
      return shared;
    },
    [patch],
  );

  const controlMedia = useCallback(
    (action: 'play' | 'pause' | 'seek' | 'mute' | 'unmute' | 'sync', value?: number) => {
      const { callId, sharedMedia } = callRef.current;
      if (!callId || !sharedMedia) return;
      const at = typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : undefined;
      // Follow the change here at once; the server's broadcast then reaches the others.
      setCall((c) => {
        const cur = c.sharedMedia;
        if (!cur) return c;
        // Muting leaves the clock alone; everything else restarts it from the given (or current) place.
        if (action === 'mute' || action === 'unmute') return { ...c, sharedMedia: { ...cur, muted: action === 'mute' } };
        const now = Date.now();
        const position = at ?? cur.position + (cur.playing ? Math.max(0, now - cur.updatedAt) / 1000 : 0);
        const playing = action === 'play' ? true : action === 'pause' ? false : cur.playing;
        return { ...c, sharedMedia: { ...cur, playing, position, updatedAt: now } };
      });
      chatStore.socket?.emit('call:media:control', { callId, action, value: at, rev: sharedMedia.rev });
    },
    [setCall],
  );

  const setMediaPermission = useCallback(
    (permission: keyof CallMediaPermissions, allowed: boolean) => {
      const { callId, sharedMedia } = callRef.current;
      if (!callId || !sharedMedia || sharedMedia.sharedBy !== user?.id) return;
      setCall((c) =>
        c.sharedMedia ? { ...c, sharedMedia: { ...c.sharedMedia, permissions: { ...c.sharedMedia.permissions, [permission]: !!allowed } } } : c,
      );
      chatStore.socket?.emit('call:media:permission', { callId, permission, allowed: !!allowed });
    },
    [setCall, user?.id],
  );

  const stopMedia = useCallback(() => {
    const { callId, sharedMedia } = callRef.current;
    if (!callId || !sharedMedia) return;
    setCall((c) => ({ ...c, sharedMedia: null }));
    chatStore.socket?.emit('call:media:stop', { callId });
  }, [setCall]);

  const value = useMemo<CallApi>(
    () => ({
      call,
      retryMedia,
      setParticipantVolume,
      startCall,
      joinCall,
      joinInvitedCall,
      inviteGuests,
      shareMedia,
      controlMedia,
      setMediaPermission,
      stopMedia,
      joinRoom,
      self: user,
      accept,
      decline,
      hangUp,
      toggleMic,
      toggleCamera,
      toggleScreenShare,
      toggleSpeaker,
      toggleSpeakerMute,
      selectVideoDevice,
      refreshVideoDevices,
      toggleRaiseHand,
      lowerHand,
      setChatOpen,
      setNoiseMode,
      flipCamera,
      setMinimized,
      setMiniPreview,
      sendReaction,
      sendChat,
      readChat,
      setVoiceBitrate,
      setStreamQuality,
      setStreamFps,
      refreshAudioDevices,
      selectAudioInput,
      selectAudioOutput,
      historyVersion,
    }),
    [
      call,
      setParticipantVolume,
      startCall,
      joinCall,
      joinInvitedCall,
      inviteGuests,
      shareMedia,
      controlMedia,
      setMediaPermission,
      stopMedia,
      joinRoom,
      user,
      accept,
      decline,
      hangUp,
      toggleMic,
      toggleCamera,
      toggleScreenShare,
      toggleSpeaker,
      toggleSpeakerMute,
      selectVideoDevice,
      refreshVideoDevices,
      toggleRaiseHand,
      lowerHand,
      setChatOpen,
      setNoiseMode,
      flipCamera,
      setMinimized,
      setMiniPreview,
      sendReaction,
      sendChat,
      readChat,
      setVoiceBitrate,
      setStreamQuality,
      setStreamFps,
      refreshAudioDevices,
      selectAudioInput,
      selectAudioOutput,
      historyVersion,
      retryMedia,
    ],
  );

  return <CallContext.Provider value={value}>{children}</CallContext.Provider>;
}

export function useCalls() {
  const ctx = useContext(CallContext);
  if (!ctx) throw new Error('useCalls must be used inside CallProvider');
  return ctx;
}
