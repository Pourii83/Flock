import type { DocumentPickerAsset } from 'expo-document-picker';

import { getApiUrl } from './config';
import type { ServerDraft } from './drafts';
import type { Bundle } from './e2e2/session';
import type { GifList } from './gifs';
import type { ScheduledMessage } from './scheduled';
import type { ActiveCall, CallLog, Conversation, Message, PublicRoom, Reaction, Room, SecretDevice, User } from './types';
import { t } from '@/lib/i18n';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

let authToken: string | null = null;
let onUnauthorized: (() => void) | null = null;

export const setAuthToken = (token: string | null) => {
  authToken = token;
};
export const setUnauthorizedHandler = (fn: (() => void) | null) => {
  onUnauthorized = fn;
};

/** A meeting guest's pass: lets a guest fetch the ICE/TURN servers (the only REST call they make). */
let guestPass: string | null = null;
export const setGuestPass = (token: string | null) => {
  guestPass = token;
};

export const getAuthHeaders =(): Record<string, string> => (authToken ? { Authorization: `Bearer ${authToken}` } : {});

async function readResponse<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && authToken) onUnauthorized?.();
    // Server messages are English; translate the known ones.
    throw new ApiError((data as any).error ? t((data as any).error) : t('Request failed ({status})', { status: res.status }), res.status);
  }
  return data as T;
}

async function request<T>(method: string, path: string, body?: unknown, tokenOverride?: string | null): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${getApiUrl()}/api${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(tokenOverride ? { Authorization: `Bearer ${tokenOverride}` } : getAuthHeaders()),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(t("Can't reach the Flock server. Check your connection."), 0);
  }
  return readResponse<T>(res);
}

async function postUploadForm(conversationId: string, form: FormData, onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<Message> {
  if (signal?.aborted) throw new Error('Upload cancelled');
  const url = `${getApiUrl()}/api/conversations/${conversationId}/files`;
  // fetch() cannot report upload progress; XHR can, so big files get a real bar on web/desktop.
  if (onProgress && typeof XMLHttpRequest !== 'undefined') {
    return new Promise<Message>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      for (const [name, value] of Object.entries(getAuthHeaders())) xhr.setRequestHeader(name, value);
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(Math.min(1, event.loaded / event.total));
      };
      xhr.onload = () => {
        let data: any = {};
        try {
          data = JSON.parse(xhr.responseText || '{}');
        } catch {
          data = {};
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress(1);
          resolve(data as Message);
          return;
        }
        if (xhr.status === 401 && authToken) onUnauthorized?.();
        reject(new ApiError(data?.error ? t(data.error) : t('Request failed ({status})', { status: xhr.status }), xhr.status));
      };
      xhr.onerror = () => reject(new ApiError(t("Can't reach the Flock server. Check your connection."), 0));
      const abort = () => xhr.abort();
      xhr.onabort = () => reject(new Error('Upload cancelled'));
      signal?.addEventListener('abort', abort, { once: true });
      xhr.onloadend = () => signal?.removeEventListener('abort', abort);
      xhr.send(form);
    });
  }
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: form,
      signal,
    });
  } catch {
    throw new ApiError(t("Can't reach the Flock server. Check your connection."), 0);
  }
  return readResponse<Message>(res);
}

async function uploadFile(
  conversationId: string,
  asset: DocumentPickerAsset,
  replyToId?: string,
  caption?: string,
  /** 0..1 upload progress, when the platform can report it (web/desktop). */
  onProgress?: (fraction: number) => void,
  /** Secret chats: the encrypted metadata (name, type, key, caption) of an encrypted file. */
  sealed?: string,
  /** Voice messages: the loudness bars and the length (secret chats carry them inside `sealed`). */
  waveform?: string | null,
  durationMs?: number,
  signal?: AbortSignal,
): Promise<Message> {
  const form = new FormData();
  const part = asset.file ?? ({ uri: asset.uri, name: asset.name, type: asset.mimeType || 'application/octet-stream' } as any);
  form.append('file', part);
  if (!sealed && asset.name) form.append('fileName', asset.name);
  if (replyToId) form.append('replyToId', replyToId);
  if (caption?.trim()) form.append('caption', caption.trim());
  if (sealed) form.append('sealed', sealed);
  if (waveform && !sealed) form.append('waveform', waveform);
  if (durationMs && !sealed) form.append('durationMs', String(Math.round(durationMs)));
  return postUploadForm(conversationId, form, onProgress, signal);
}

async function uploadFiles(
  conversationId: string,
  assets: DocumentPickerAsset[],
  replyToId?: string,
  caption?: string,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<Message> {
  if (assets.length <= 1 && assets[0]) return uploadFile(conversationId, assets[0], replyToId, caption, onProgress, undefined, undefined, undefined, signal);
  const form = new FormData();
  for (const asset of assets) {
    const part = asset.file ?? ({ uri: asset.uri, name: asset.name, type: asset.mimeType || 'application/octet-stream' } as any);
    form.append('files', part);
  }
  form.append('fileNames', JSON.stringify(assets.map((a) => a.name || 'File')));
  if (replyToId) form.append('replyToId', replyToId);
  if (caption?.trim()) form.append('caption', caption.trim());
  return postUploadForm(conversationId, form, onProgress, signal);
}

async function uploadGif(asset: DocumentPickerAsset): Promise<GifList> {
  const form = new FormData();
  form.append('file', asset.file ?? ({ uri: asset.uri, name: asset.name, type: asset.mimeType || 'image/gif' } as any));
  let res: Response;
  try {
    res = await fetch(`${getApiUrl()}/api/me/gifs`, { method: 'POST', headers: getAuthHeaders(), body: form });
  } catch {
    throw new ApiError(t("Can't reach the Flock server. Check your connection."), 0);
  }
  return readResponse<GifList>(res);
}

type AuthResponse = { token: string; user: User };

/** One place this account is signed in (Settings → Devices). */
export type DeviceSession = {
  id: string;
  current: boolean;
  online: boolean;
  app: string;
  os: string;
  kind: 'phone' | 'tablet' | 'computer' | 'unknown';
  ip: string | null;
  createdAt: number;
  lastSeenAt: number;
  /** It reads my (v2) secret chats. */
  secretChats?: boolean;
};

/** Server-wide settings the admin changes in App settings. */
/** The server's Firebase project, as the Android app starts Firebase with it (Google notifications). */
export type FirebaseClientConfig = { projectId: string; appId: string; apiKey: string; senderId: string };

export type AppSettings = {
  allowRegistration: boolean;
  allowGuestMeetings: boolean;
  maxUploadMb: number;
  /** Photos and videos one message can carry (an album), 1–100. */
  maxUploadFiles: number;
  fileRetentionDays: number;
  /** All of one person's own GIFs together, 1–1000 MB; missing on an older server. */
  gifStorageMb?: number;
  /** Most people in one call, 2–50; missing on an older server. */
  maxCallParticipants?: number;
  /** Shortest password that can be set, 6–64; missing on an older server. */
  minPasswordLength?: number;
  /** The app's name, shown everywhere instead of "Flock" (1–40 characters). */
  appName: string;
};

/** Public branding every client can read without signing in. */
export type Branding = { appName: string; repoUrl: string; showRepoLinks: boolean; version: string | null };

/** What an invite link leads to, shown before joining. */
export type InviteInfo = { id: string; type: 'group' | 'channel'; name: string; description: string; avatarUrl: string | null; memberCount: number; member: boolean };

/** The installed server version and its changelog (empty when the package has none). */
export type UpdateInfo = { version: string | null; notes: string; notesFa?: string };

/** Admin-only: installed server release vs the latest GitHub release (Releases, not commits). */
export type ServerUpdateInfo = {
  current: string | null;
  latest: string | null;
  updateAvailable: boolean;
  /** False until the server owner turns self-update on (SELF_UPDATE_ENABLED=1); the admin app can only view the release then. */
  selfUpdateEnabled: boolean;
  notes: string;
  url: string;
  publishedAt: string | null;
};

export type ServerUsage = {
  version: string | null;
  cpu: { percent: number; cores: number; load: number[] };
  memory: { total: number; free: number; flock: number };
  disk: { total: number; free: number } | null;
  storage: { uploads: number; database: number; /** Installed program on disk; null when running from source. */ install?: number | null };
  uptime: { system: number; flock: number };
  counts: {
    users: number;
    online: number;
    conversations: number;
    messages: number;
    files: number;
    openRooms: number;
    liveCalls: number;
    liveRooms: number;
    inCalls: number;
  };
};

export type SharedKind = 'media' | 'files' | 'links' | 'audio';
export type SharedCounts = Record<SharedKind, number>;

export const api = {
  preview: (url: string) => request<{ title: string; description?: string } | null>('POST', '/link-preview', { url }),
  login: (username: string, password: string) => request<AuthResponse>('POST', '/auth/login', { username, password }),
  register: (username: string, displayName: string, password: string) =>
    request<AuthResponse>('POST', '/auth/register', { username, displayName, password }),
  me: () => request<User>('GET', '/me'),
  updateMe: (patch: Partial<Pick<User, 'displayName' | 'bio' | 'title' | 'username' | 'accent'>>) => request<User>('PATCH', '/me', patch),
  setAvatar: (base64: string) => request<User>('PUT', '/me/avatar', { data: base64 }),
  removeAvatar: () => request<User>('DELETE', '/me/avatar'),
  /** Directory search (the server needs 3+ characters). */
  users: (q = '') => request<User[]>('GET', `/users?q=${encodeURIComponent(q)}`),
  adminSettings: () => request<AppSettings>('GET', '/admin/settings'),
  updateAdminSettings: (patch: Partial<AppSettings>) => request<AppSettings>('PATCH', '/admin/settings', patch),
  adminUsage: () => request<ServerUsage>('GET', '/admin/usage'),
  /** Admin-only: makes an account (works even when sign-up is closed). */
  adminCreateUser: (body: { username: string; displayName: string; password: string; mustChangePassword: boolean }) =>
    request<{ user: User; mustChangePassword: boolean }>('POST', '/admin/users', body),
  /** Ends a session on the server. Outside request(): by now the app is signed out, and a late 401 must not touch the next session. */
  endSession: (headers: Record<string, string>) =>
    void fetch(`${getApiUrl()}/api/auth/logout`, { method: 'POST', headers, keepalive: true }).catch(() => {}),
  /** The devices signed in to this account, this one first. */
  sessions: () => request<DeviceSession[]>('GET', '/me/sessions'),
  endDeviceSession: (id: string) => request<{ ok: true }>('DELETE', `/me/sessions/${id}`),
  /** Signs out every other device; this one continues with the returned token. */
  endOtherSessions: () => request<AuthResponse>('DELETE', '/me/sessions'),
  /** Signs out the account's other devices too; this one continues with the returned token. */
  changePassword: (currentPassword: string, newPassword: string) => request<AuthResponse>('POST', '/me/password', { currentPassword, newPassword }),
  /** Admin-only: latest GitHub release vs the installed server release. */
  serverUpdate: () => request<ServerUpdateInfo>('GET', '/admin/server-update'),
  startServerUpdate: (tag: string) => request<{ ok: boolean; started?: boolean; error?: string }>('POST', '/admin/server-update', { tag }),
  health: () => request<{ ok: boolean; maxUploadMb?: number; maxUploadFiles?: number; minPasswordLength?: number }>('GET', '/health'),
  /** Public branding: app name, project link and the server's installed version. */
  branding: () => request<Branding>('GET', '/branding'),
  /** The installed server version and the changelog packaged with it. */
  updateInfo: () => request<UpdateInfo>('GET', '/update'),
  rooms: () => request<Room[]>('GET', '/rooms'),
  /** Deletes calls from my history only. */
  hideCalls: (ids: string[]) => request<{ hidden: number }>('POST', '/calls/hide', { ids }),
  /** expiresInMinutes null = open until closed. */
  createRoom: (title: string, expiresInMinutes: number | null) => request<Room>('POST', '/rooms', { title, expiresInMinutes }),
  closeRoom: (id: string) => request<Room>('DELETE', `/rooms/${id}`),
  publicRoom: (code: string) => request<PublicRoom>('GET', `/rooms/public/${encodeURIComponent(code)}`),
  joinRoomAsGuest: (code: string, name: string) => request<AuthResponse>('POST', `/rooms/public/${encodeURIComponent(code)}/guest`, { name }),
  /** People I already share a chat with. */
  contacts: (q = '') => request<User[]>('GET', `/users?scope=contacts&q=${encodeURIComponent(q)}`),
  conversations: () => request<Conversation[]>('GET', '/conversations'),
  conversation: (id: string) => request<Conversation>('GET', `/conversations/${id}`),
  registerDevice: (publicKey: string) => request<{ id: string }>('POST', '/devices', { publicKey }),
  // Secret chats v2: the devices' public keys.
  userDevices: (userId: string) => request<SecretDevice[]>('GET', `/users/${userId}/devices`),
  /** This device is used with this session. 404 when the server has no keys of it. */
  useDevice: (id: string) => request<{ oneTimePrekeys: number; signedPrekey: { id: number } | null }>('PUT', `/devices/${id}/session`),
  putDeviceBundle: (id: string, bundle: Omit<Bundle, 'oneTimePrekey'> & { oneTimePrekeys: { id: number; publicKey: string }[] }) => request<unknown>('PUT', `/devices/${id}/bundle`, bundle),
  addPrekeys: (id: string, oneTimePrekeys: { id: number; publicKey: string }[]) => request<unknown>('POST', `/devices/${id}/prekeys`, { oneTimePrekeys }),
  /** What a session with this device starts from; uses up one of its one-time keys. */
  takeBundle: (id: string) => request<Bundle & { deviceId: string; userId: string }>('POST', `/devices/${id}/bundle`),
  createSecretConversation: (userId: string, deviceId: string, version: 1 | 2 = 1) => request<Conversation>('POST', '/conversations/secret', { userId, deviceId, version }),
  acceptSecret: (id: string, deviceId: string) => request<Conversation>('POST', `/conversations/${id}/secret/accept`, { deviceId }),
  createGroup: (userIds: string[], name: string, description: string, channel = false) =>
    request<Conversation>('POST', '/conversations', { userIds, name, description, ...(channel ? { channel: true } : {}) }),
  updateGroupInfo: (id: string, patch: { name?: string; description?: string }) =>
    request<Conversation>('PATCH', `/conversations/${id}/info`, patch),
  setGroupAvatar: (id: string, base64: string) => request<Conversation>('PUT', `/conversations/${id}/avatar`, { data: base64 }),
  removeGroupAvatar: (id: string) => request<Conversation>('DELETE', `/conversations/${id}/avatar`),
  /** The group/channel's invite code (null when there is no active link). */
  groupInvite: (id: string) => request<{ code: string | null }>('GET', `/conversations/${id}/invite`),
  /** Creates the link when there is none; `reset` (owner) replaces it and so revokes the old one. */
  createGroupInvite: (id: string, reset = false) => request<{ code: string | null }>('POST', `/conversations/${id}/invite`, reset ? { reset: true } : {}),
  revokeGroupInvite: (id: string) => request<{ code: string | null }>('DELETE', `/conversations/${id}/invite`),
  /** A short-lived signed link for streaming a file (`url` is the attachment's /api/files/<id> URL). */
  fileLink: (url: string) => request<{ url: string }>('POST', `${url.replace(/^\/api/, '')}/link`),
  inviteInfo: (code: string) => request<InviteInfo>('GET', `/invite/${encodeURIComponent(code)}`),
  joinInvite: (code: string) => request<Conversation>('POST', `/invite/${encodeURIComponent(code)}/join`),
  addMembers: (id: string, userIds: string[]) => request<Conversation>('POST', `/conversations/${id}/members`, { userIds }),
  /** Delete chat: for me (direct chats, Saved Messages; groups: leave), or `everyone` (the other person / all members). */
  deleteConversation: (id: string, everyone: boolean) => request<{ ok: true }>('DELETE', `/conversations/${id}`, { everyone }),
  /** Removes a member, or leaves when `userId` is yourself. */
  removeMember: (id: string, userId: string) => request<{ ok: true }>('DELETE', `/conversations/${id}/members/${userId}`),
  setMemberRole: (id: string, userId: string, role: 'admin' | 'member' | 'owner') =>
    request<Conversation>('PATCH', `/conversations/${id}/members/${userId}`, { role }),
  activeCalls: () => request<ActiveCall[]>('GET', '/calls/active'),
  invitedCall: (callId: string) => request<ActiveCall>('GET', `/calls/${callId}/active`),
  createConversation: (userIds: string[], name?: string) =>
    request<Conversation>('POST', '/conversations', { userIds, name }),
  updateConversation: (id: string, patch: { pinned?: boolean; muted?: boolean }) =>
    request<Conversation>('PATCH', `/conversations/${id}`, patch),
  messages: (id: string, before?: number) =>
    request<Message[]>('GET', `/conversations/${id}/messages${before ? `?before=${before}` : ''}`),
  /** Case-insensitive search inside one conversation; newest matches first. */
  searchMessages: (id: string, q: string, before?: number) =>
    request<Message[]>(
      'GET',
      `/conversations/${id}/search?q=${encodeURIComponent(q)}${before ? `&before=${before}` : ''}`,
    ),
  /** Saves the order of my pinned chats, top to bottom. */
  setPinOrder: (ids: string[]) => request<{ ok: boolean }>('PUT', '/conversations/pin-order', { ids }),
  /** Block (true) or unblock (false) a user; my devices get the refreshed one-to-one chat. */
  blockUser: (userId: string, on: boolean) => request<{ blocked: boolean }>('POST', `/users/${userId}/block`, { on }),
  /** How many photos/videos, files, links and audio clips a conversation has (info panel tabs). */
  sharedCounts: (id: string) => request<SharedCounts>('GET', `/conversations/${id}/shared`),
  /** One shared kind, newest first; `before` pages back. */
  shared: (id: string, type: SharedKind, before?: number) =>
    request<Message[]>('GET', `/conversations/${id}/shared?type=${type}${before ? `&before=${before}` : ''}`),
  /** Pinned messages of one conversation, newest pin first. */
  pinnedMessages: (id: string) => request<Message[]>('GET', `/conversations/${id}/pinned`),
  sendMessage: (id: string, body: string, replyToId?: string, replyQuote?: string) =>
    request<Message>('POST', `/conversations/${id}/messages`, { body, replyToId, ...(replyQuote ? { replyQuote } : {}) }),
  uploadFile,
  /** Same upload as `uploadFile`, with an optional caption stored as the message text. */
  sendFile: uploadFile,
  /** Uploads multiple photos into a single message. */
  sendFiles: uploadFiles,
  /** Add (`on` true), remove (false) or toggle (omitted) my reaction. */
  react: (messageId: string, emoji: string, on?: boolean) =>
    request<{ messageId: string; reactions: Reaction[] }>('POST', `/messages/${messageId}/react`, { emoji, on }),
  /** Edits the text of my own message; returns the updated message. */
  editMessage: (messageId: string, body: string) => request<Message>('PATCH', `/messages/${messageId}`, { body }),
  /** Deletes my own message (and its file, when it has one). */
  deleteMessage: (messageId: string) =>
    request<{ ok: true; messageId: string }>('DELETE', `/messages/${messageId}`),
  /** Copies a message into another conversation I'm in, noting the original sender. */
  forwardMessage: (messageId: string, conversationId: string, hideSender = false) =>
    request<Message>('POST', `/messages/${messageId}/forward`, { conversationId, ...(hideSender ? { hideSender: true } : {}) }),
  /** Pins, unpins (`on: false`) or toggles (omitted) a message. */
  pinMessage: (messageId: string, on?: boolean) =>
    request<{ messageId: string; pinnedAt: number | null }>('POST', `/messages/${messageId}/pin`, { on }),
  /** Copies a message into my Saved Messages (created on first use). */
  saveMessage: (messageId: string) => request<Message>('POST', `/messages/${messageId}/save`),
  savedMessages: () => request<Conversation>('GET', '/conversations/saved'),
  messageInfo: (messageId: string) =>
    request<{ seen: { userId: string; at: number | null }[]; reactions: { userId: string; emoji: string; at: number }[] }>('GET', `/messages/${messageId}/info`),
  pushKey: () => request<{ publicKey: string; fcm?: FirebaseClientConfig | null }>('GET', '/push/key'),
  /** Android: registers this device for notifications ('direct' returns the device's stream key). */
  pushDeviceRegister: (body: { provider: 'fcm'; token: string; preview: boolean; lang: string; rings: boolean } | { provider: 'direct'; key?: string; preview: boolean; lang: string; rings: boolean }) =>
    request<{ key?: string }>('POST', '/push/devices', body),
  pushDeviceRemove: (body: { provider: 'fcm'; token: string } | { provider: 'direct'; key: string }) => request<{ ok: true }>('DELETE', '/push/devices', body),
  pushSubscribe: (subscription: PushSubscriptionJSON, preview: boolean, lang: string) =>
    request<{ ok: true }>('POST', '/push/subscribe', { subscription, preview, lang }),
  pushUnsubscribe: (endpoint: string) => request<{ ok: true }>('DELETE', '/push/subscribe', { endpoint }),
  marks: () => request<Record<string, number>>('GET', '/me/marks'),
  drafts: () => request<ServerDraft[]>('GET', '/me/drafts'),
  gifs: () => request<GifList>('GET', '/me/gifs'),
  addGif: uploadGif,
  addGifFromMessage: (messageId: string) => request<GifList>('POST', `/messages/${messageId}/gif`),
  removeGif: (id: string) => request<GifList>('DELETE', `/me/gifs/${id}`),
  sendGif: (conversationId: string, gifId: string, replyToId?: string) => request<Message>('POST', `/conversations/${conversationId}/gif`, { gifId, replyToId }),
  scheduled: (id: string) => request<ScheduledMessage[]>('GET', `/conversations/${id}/scheduled`),
  schedule: (id: string, message: { body: string; sendAt: number; replyToId?: string; replyQuote?: string }) => request<ScheduledMessage>('POST', `/conversations/${id}/scheduled`, message),
  moveScheduled: (scheduledId: string, sendAt: number) => request<ScheduledMessage>('PATCH', `/scheduled/${scheduledId}`, { sendAt }),
  removeScheduled: (scheduledId: string) => request<{ ok: true }>('DELETE', `/scheduled/${scheduledId}`),
  sendScheduled: (scheduledId: string) => request<Message>('POST', `/scheduled/${scheduledId}/send`),
  /** `from`: this app's own mark, so it knows the echo of its own change. Empty text removes the draft. */
  saveDraft: (id: string, text: string, from: string) => request<ServerDraft>('PUT', `/conversations/${id}/draft`, { text, from }),
  setMark: (key: string, value: number) => request<{ key: string; value: number }>('PUT', `/me/marks/${encodeURIComponent(key)}`, { value }),
  markRead: (id: string) => request<{ readAt: number }>('POST', `/conversations/${id}/read`),
  calls: () => request<CallLog[]>('GET', '/calls'),
  ice: () => request<{ iceServers: RTCIceServer[]; iceTransportPolicy?: RTCIceTransportPolicy }>('GET', '/ice', undefined, authToken ? null : guestPass),
};
