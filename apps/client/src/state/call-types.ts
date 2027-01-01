// Shared call types, presets and the idle state. The call logic lives in state/calls.tsx.
import type { AudioDeviceChoice, VideoDeviceChoice } from '@/lib/native-media';
import type { NoiseMode } from '@/lib/noise';
import type { Conversation, User } from '@/lib/types';

export type CallPhase = 'idle' | 'outgoing' | 'incoming' | 'active';

export type CallChatMessage = { id: string; mine: boolean; text: string; at: number; author?: string };
export type VoiceBitrate = 160 | 320;
/** How long one reaction floats from the bottom of the call screen to the top. */
export const REACTION_MS = 3200;
export type CallReaction = { emoji: string; name: string; key: string; /** -1…1, side-to-side sway direction and width. */ drift: number };
export type StreamQuality = '2k' | '1080p' | '720p' | '480p';
export type StreamFps = 60 | 30 | 15;

/** Connection quality, from loss, delay and jitter (see the quality effect in CallProvider). */
export type NetQuality = 'good' | 'fair' | 'poor';

/** How a meeting is entered. Only the guest page offers this choice, so only it passes one. */
export type JoinStart = { muted: boolean; speakerMuted: boolean };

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
  /** The page it came from, when `url` is the file behind it (Aparat). */
  page?: string;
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

export const IDLE: CallState = {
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

export const STREAM_PRESETS: Record<StreamQuality, { width: number; height: number; maxBitrate: number }> = {
  '2k': { width: 2560, height: 1440, maxBitrate: 8_000_000 },
  '1080p': { width: 1920, height: 1080, maxBitrate: 5_000_000 },
  '720p': { width: 1280, height: 720, maxBitrate: 2_500_000 },
  '480p': { width: 854, height: 480, maxBitrate: 1_200_000 },
};

export type CallApi = {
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
