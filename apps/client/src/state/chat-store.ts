import { compareConversations } from '@/lib/conversation-order';
import { useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import { io, type Socket } from 'socket.io-client';
import type { DocumentPickerAsset } from 'expo-document-picker';

import { api, setGuestPass } from '@/lib/api';
import { getApiUrl } from '@/lib/config';
import { decryptText, encryptText, forgetLoadedDevice, keepSecret, loadDevice, onDeviceChange, secretStatus } from '@/lib/e2e';
import { devicesChanged, checkDevices, confirmDevices, deviceSince, forgetChat, forgetMessage, forgetWords, onSecretChange, openedText, openMessages, recall, renewSecret, sendSealed, startSecret, stopSecret, type SealedItem } from '@/lib/e2e2/secret';
import { callPreview, parseCallLog } from '@/lib/call-log';
import { receiveDraft, stopDrafts, syncDrafts } from '@/lib/drafts';
import { clearAllStaged } from '@/lib/staged-files';
import { downloadAsset } from '@/lib/attachments';
import { clearGifs, gifFile, loadGifs, type Gif } from '@/lib/gifs';
import { clearScheduled, refreshScheduled, scheduledChanged } from '@/lib/scheduled';
import type { Conversation, Message, Reaction, User, ActiveCall } from '@/lib/types';
import { t } from '@/lib/i18n';
import { notifyMessage } from '@/lib/notifications';
import { forgetSealed, parseSealedMeta, sealFile, wipeSealedFiles } from '@/lib/sealed-files';
import { plainPreview, systemText } from '@/lib/system-message';
import { refreshUpdateInfo } from '@/lib/update';

type State = {
  connected: boolean;
  loaded: boolean;
  conversations: Conversation[];
  messages: Record<string, Message[]>;
  hasMore: Record<string, boolean>;
  /** conversationId -> userIds currently typing */
  typing: Record<string, string[]>;
  /** conversationId -> call running there (group calls can be joined late). */
  activeCalls: Record<string, ActiveCall>;
  /** conversationId -> its latest pinned message, when the server knows one. */
  pinned: Record<string, Message | null>;
  /** Which conversations already had their pinned message fetched. */
  pinnedLoaded: Record<string, boolean>;
  /** conversationId -> every pinned message in chat order (oldest first); the banner walks back from the newest. */
  pinnedList: Record<string, Message[]>;
  /** Markers shared by all my devices (e.g. the newest missed call I looked at). */
  marks: Record<string, number>;
  /** Set while a meeting guest (no account) is connected only for a meeting room. */
  guest: User | null;
};

const initialState = (): State => ({
  connected: false,
  loaded: false,
  conversations: [],
  messages: {},
  hasMore: {},
  typing: {},
  activeCalls: {},
  pinned: {},
  pinnedLoaded: {},
  pinnedList: {},
  marks: {},
  guest: null,
});

const sortConversations = (list: Conversation[]) => [...list].sort((a, b) => compareConversations(a, b));

/** How far back a v2 secret chat is opened when this device was away: 40 pages of 50. */
const CATCH_UP_PAGES = 40;

/**
 * Single source of truth for chats: REST for history, Socket.IO for live updates.
 * Components read slices through `useChat(selector)`.
 */
class ChatStore {
  state: State = initialState();
  socket: Socket | null = null;
  me: User | null = null;
  /** Conversation currently on screen; incoming messages there are marked read immediately. */
  openConversationId: string | null = null;

  private listeners = new Set<() => void>();
  private stopResumeWatch: (() => void) | null = null;
  private typingTimers = new Map<string, ReturnType<typeof setTimeout>>();

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private set(patch: Partial<State> | ((s: State) => Partial<State>)) {
    const next = typeof patch === 'function' ? patch(this.state) : patch;
    const keys = Object.keys(next) as (keyof State)[];
    // A patch that changes nothing re-renders nothing.
    if (!keys.some((k) => !Object.is(this.state[k], next[k]))) return;
    this.state = { ...this.state, ...next };
    this.listeners.forEach((fn) => fn());
  }

  // ---------- lifecycle ----------

  start(token: string, me: User) {
    this.stop();
    this.me = me;
    // Secret chats need this device's key; once it's loaded, decrypt what's already here.
    const watches = [onDeviceChange(() => this.revealAll()), onSecretChange(() => this.revealAll())];
    this.stopDeviceWatch = () => watches.forEach((stop) => stop());
    void loadDevice(me.id);
    void startSecret(me.id);
    const socket = io(getApiUrl(), { auth: { token }, transports: ['websocket', 'polling'] });
    this.socket = socket;
    this.stopResumeWatch = watchResume(() => {
      // A phone or a hidden tab may have slept with its socket still "connected" and missed events.
      if (socket.connected) {
        void this.resyncLoaded();
        void syncDrafts(this.draftGoes);
        refreshScheduled();
      }
      else socket.connect();
    });

    let connectedBefore = false;
    socket.on('connect', () => {
      this.set({ connected: true });
      void renewSecret(me.id);
      refreshScheduled();
      // Then the unsent texts: which chats they may be sent for is known only from the list.
      void this.refreshConversations().then(() => {
        if (socket === this.socket) void syncDrafts(this.draftGoes);
      });
      // Edits, reactions and deletions sent while this device was cut off never reach it: catch up
      // the threads already loaded (Flock Issues: two devices on one account drifted apart).
      if (connectedBefore) void this.resyncLoaded();
      connectedBefore = true;
      // A reconnect often means the server restarted, usually for an update: ask for its version now.
      void refreshUpdateInfo();
      api.marks().then((marks) => this.set((s) => ({ marks: mergeMarks(s.marks, marks) })), () => {});
    });
    socket.on('mark', ({ key, value }: { key: string; value: number }) => this.set((s) => ({ marks: mergeMarks(s.marks, { [key]: value }) })));
    socket.on('draft', receiveDraft);
    socket.on('secret:devices', ({ userId }: { userId: string }) => void devicesChanged(userId).then(() => this.reopen()));
    socket.on('gifs', () => void loadGifs().catch(() => {}));
    socket.on('scheduled', ({ conversationId }: { conversationId: string }) => scheduledChanged(conversationId));
    socket.on('disconnect', (reason) => {
      this.set({ connected: false });
      // The server cut this session (its password was changed elsewhere): the socket won't come back
      // by itself. Asking who I am then gets 401, which signs this device out. Waits a moment so a
      // device that changed the password itself has its fresh token by then.
      if (reason === 'io server disconnect') setTimeout(() => void api.me().catch(() => {}), 2000);
    });
    socket.on('message:new', (m: Message) => this.whenOpen(m, () => this.receiveMessage(m)));
    socket.on('message:updated', (payload: { conversationId?: string; message?: Message } | Message) => {
      const m = (payload as { message?: Message }).message ?? (payload as Message);
      this.whenOpen(m, () => this.updateMessage(m));
    });
    socket.on('message:deleted', (payload: unknown) => this.removeMessage(payload));
    socket.on('message:pinned', (payload: unknown) => this.handlePinned(payload));
    socket.on('message:reactions', ({ conversationId, messageId, reactions }: { conversationId: string; messageId: string; reactions: Reaction[] }) =>
      this.setReactions(conversationId, messageId, reactions),
    );
    socket.on('conversation:new', (c: Conversation) => c && this.upsertConversation(c));
    socket.on('conversation:removed', ({ conversationId }: { conversationId: string }) => this.dropConversation(conversationId));
    socket.on('call:state', (c: ActiveCall & { callId: string | null }) =>
      this.set((s) => {
        const activeCalls = { ...s.activeCalls };
        if (c.callId) activeCalls[c.conversationId] = c;
        else delete activeCalls[c.conversationId];
        return { activeCalls };
      }),
    );
    socket.on('conversation:read', ({ conversationId, userId, readAt }) => {
      // I read it on another device: this one drops the unread count too.
      if (userId === this.me?.id) {
        this.patchConversation(conversationId, (c) =>
          c.unreadCount && (!c.lastMessage || c.lastMessage.createdAt <= readAt) ? { unreadCount: 0, unreadMention: false } : {},
        );
        return;
      }
      this.patchConversation(conversationId, (c) => ({
        othersReadAt: c.type === 'direct' ? readAt : Math.max(c.othersReadAt, readAt),
        members: c.members.map((m) => (m.id === userId ? { ...m, readAt } : m)),
      }));
    });
    socket.on('typing', ({ conversationId, userId, typing }) => this.setTyping(conversationId, userId, typing));
    socket.on('presence', ({ userId, online, lastSeen }) => this.patchUser(userId, { online, lastSeen }));
    socket.on('user:updated', (u: User) => this.patchUser(u.id, u));
  }

  /** A meeting guest: a socket for room signaling only — no chats, no presence. */
  startGuest(token: string, me: User) {
    this.stop();
    this.me = me;
    setGuestPass(token);
    const socket = io(getApiUrl(), { auth: { token }, transports: ['websocket', 'polling'] });
    this.socket = socket;
    this.set({ guest: me });
    socket.on('connect', () => this.set({ connected: true }));
    socket.on('disconnect', () => this.set({ connected: false }));
  }

  /** Whether this chat's unsent text goes to my other devices: never a secret chat's (the server would read it). */
  private draftGoes = (id: string) => {
    const c = this.state.conversations.find((x) => x.id === id);
    return !!c && !c.secret;
  };

  private stopDeviceWatch: (() => void) | null = null;

  // ---------- secret chats ----------

  private isV2 = (c: Conversation | undefined) => c?.secret?.version === 2;

  /** What can be opened in these messages of a v2 chat: their own texts and the ones they quote. */
  private sealedIn(messages: Message[]): SealedItem[] {
    const sealed = (kind: string | undefined) => !kind || kind === 'text' || kind === 'file';
    return messages.flatMap((m) => [
      ...(m.replyTo && !m.replyTo.deleted && sealed(m.replyTo.kind) ? [{ id: m.replyTo.id, senderId: m.replyTo.senderId, body: m.sealedReply ?? m.replyTo.body }] : []),
      ...(sealed(m.kind) ? [{ id: m.id, senderId: m.senderId, body: m.sealedBody ?? m.body }] : []),
    ]);
  }

  /** Opens what a v2 chat's messages (oldest first) hold, then all of them as they are shown. */
  private async opened(conversationId: string, messages: Message[]): Promise<Message[]> {
    const c = this.state.conversations.find((x) => x.id === conversationId);
    if (this.isV2(c)) await openMessages(c!, this.sealedIn(messages)).catch(() => {});
    return messages.map((m) => this.reveal(m));
  }

  private openings: Promise<unknown> = Promise.resolve();
  /** A message of a v2 chat is opened before it is dealt with, one after another; any other goes on at once. */
  private whenOpen(m: Message, then: () => void) {
    const c = this.state.conversations.find((x) => x.id === m.conversationId);
    if (!this.isV2(c)) return then();
    const me = this.me;
    this.openings = this.openings
      .then(() => openMessages(c!, this.sealedIn([m])))
      .catch(() => {})
      .then(() => me === this.me && then());
  }

  /** Opens what was still closed in everything loaded, after new devices were confirmed. */
  private async reopen() {
    for (const c of this.state.conversations.filter((x) => this.isV2(x))) {
      const closed = (this.state.messages[c.id] ?? []).filter((m) => m.secret === 'locked');
      if (closed.length) await openMessages(c, this.sealedIn(closed)).catch(() => {});
      void this.catchUp(c.id);
    }
  }

  async confirmSecretDevices(c: Conversation) {
    await confirmDevices(c);
    await this.reopen();
  }

  private catchingUp = new Set<string>();
  /**
   * A v2 chat's messages open in order, and keys of passed-over ones are kept for a while only: what came
   * while this device was away is opened from the oldest on, back to the last one it opened.
   */
  private async catchUp(id: string) {
    const c = this.state.conversations.find((x) => x.id === id);
    if (!c?.lastMessage || !this.isV2(c) || c.lastMessage.secret !== 'locked' || this.catchingUp.has(id)) return;
    this.catchingUp.add(id);
    try {
      let all: Message[] = [];
      for (let page = 0; page < CATCH_UP_PAGES; page++) {
        const list = await api.messages(id, all[0]?.createdAt);
        all = [...list, ...all];
        if (list.length < 50 || (await recall(c, this.sealedIn(list))) || list[0]!.createdAt < deviceSince()) break;
      }
      await openMessages(c, this.sealedIn(all));
      this.revealAll();
    } catch {
      // Not connected: the next connection tries again.
    } finally {
      this.catchingUp.delete(id);
    }
  }

  /** Seals a text the way this secret chat does and hands it to `send`. */
  private async sendSecret<T>(c: Conversation, text: string, send: (wire: string) => Promise<T>): Promise<T> {
    if (this.isV2(c)) return sendSealed(c, text, send);
    const status = secretStatus(c, this.me?.id);
    if (status?.state !== 'ready' || !('peerKey' in status)) throw new Error(t('This secret chat can’t be used on this device now'));
    return send(encryptText(text, status.peerKey));
  }

  /** Decrypts a secret-chat message for display (and its quoted reply); other messages pass through. */
  private reveal(m: Message, conversation?: Conversation): Message {
    // Call log entries are plaintext metadata: parse once, and give list previews a readable one-liner.
    if (m.kind === 'call') {
      if (m.call) return m;
      const call = parseCallLog(m, this.me?.id);
      return { ...m, call, body: callPreview(call) };
    }
    const c = conversation ?? this.state.conversations.find((x) => x.id === m.conversationId);
    if (!c?.secret || (m.kind !== 'text' && m.kind !== 'file') || m.secret === 'ok') return m;
    const status = secretStatus(c, this.me?.id);
    const v2 = this.isV2(c);
    const open = (body: string, id: string, senderId: string) =>
      v2 ? openedText(c.id, { id, senderId, body }) : status?.state === 'ready' && 'peerKey' in status ? decryptText(body, status.peerKey) : null;
    // v2 ones can open later (a device gets confirmed), so what came stays with them.
    const sealed: Pick<Message, 'sealedBody' | 'sealedReply'> = v2 ? { sealedBody: m.sealedBody ?? m.body, ...(m.replyTo ? { sealedReply: m.sealedReply ?? m.replyTo.body } : {}) } : {};
    const locked = v2 ? t('Encrypted message that can’t be read on this device') : t('Encrypted message — readable only on the device this secret chat lives on');
    const body = open(sealed.sealedBody ?? m.body, m.id, m.senderId);
    // A quoted call log or group note is plaintext, not ciphertext.
    const plainQuote = m.replyTo?.kind === 'call' || m.replyTo?.kind === 'system' || m.replyTo?.deleted;
    const reply = m.replyTo ? (plainQuote ? m.replyTo.body : open(sealed.sealedReply ?? m.replyTo.body, m.replyTo.id, m.replyTo.senderId)) : null;
    // An encrypted file: its real name, type, size, caption and key are inside the text.
    if (m.kind === 'file') {
      const meta = body ? parseSealedMeta(body) : null;
      return {
        ...m,
        ...sealed,
        body: meta ? (meta.caption || meta.name) : locked,
        secret: meta ? 'ok' : 'locked',
        attachment:
          meta && m.attachment
            ? { ...m.attachment, name: meta.name, mimeType: meta.mime, size: meta.size, sealed: { k: meta.k, n: meta.n, ...(meta.c ? { c: meta.c, size: meta.size } : {}) }, ...(meta.w ? { waveform: meta.w } : {}), ...(meta.d ? { duration: meta.d } : {}) }
            : m.attachment,
        replyTo: m.replyTo ? { ...m.replyTo, body: reply ?? t('Encrypted message') } : null,
      };
    }
    return {
      ...m,
      ...sealed,
      body: body ?? locked,
      secret: body === null ? 'locked' : 'ok',
      replyTo: m.replyTo ? { ...m.replyTo, body: reply ?? t('Encrypted message') } : null,
    };
  }

  private revealConversation(fresh: Conversation): Conversation {
    const c = keepSecret(fresh);
    // Saved Messages is named on the client so the title follows the app language.
    const named = c.isSaved ? { ...c, name: t('Saved Messages') } : c;
    return named.lastMessage ? { ...named, lastMessage: this.reveal(named.lastMessage, named) } : named;
  }

  /** Re-run decryption on everything loaded (this device's key arrived, or a chat was accepted). */
  private revealAll() {
    // Nothing to open when no secret chat is loaded; this runs on every device-key event.
    if (!this.state.conversations.some((c) => c.secret)) return;
    this.set((s) => ({
      conversations: s.conversations.map((c) => this.revealConversation(c)),
      messages: Object.fromEntries(
        Object.entries(s.messages).map(([id, list]) => {
          const c = s.conversations.find((x) => x.id === id);
          return [id, c?.secret ? list.map((m) => this.reveal(m, c)) : list];
        }),
      ),
    }));
  }

  stop() {
    this.stopDeviceWatch?.();
    this.stopDeviceWatch = null;
    this.stopResumeWatch?.();
    this.stopResumeWatch = null;
    stopDrafts();
    clearAllStaged();
    clearScheduled();
    clearGifs();
    forgetLoadedDevice();
    stopSecret();
    wipeSealedFiles();
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    this.socket = null;
    this.me = null;
    setGuestPass(null);
    this.typingTimers.forEach(clearTimeout);
    this.typingTimers.clear();
    this.readTimers.forEach(clearTimeout);
    this.readTimers.clear();
    this.state = initialState();
    this.listeners.forEach((fn) => fn());
  }

  // ---------- conversations ----------

  async refreshConversations() {
    try {
      const [list, calls] = await Promise.all([api.conversations(), api.activeCalls().catch(() => [])]);
      this.set({
        conversations: sortConversations(list.map((c) => this.revealConversation(c))),
        activeCalls: Object.fromEntries(calls.map((c) => [c.conversationId, c])),
        loaded: true,
      });
      for (const c of list) {
        void this.catchUp(c.id);
        if (c.id === this.openConversationId) void checkDevices(c);
      }
    } catch {
      this.set({ loaded: true });
    }
  }

  /** Removed from a group (or left): forget it locally. */
  dropConversation(id: string) {
    void forgetChat(id);
    void forgetSealed((this.state.messages[id] ?? []).map((m) => m.id));
    this.set((s) => {
      const messages = { ...s.messages };
      delete messages[id];
      return { conversations: s.conversations.filter((c) => c.id !== id), messages };
    });
  }

  upsertConversation(c: Conversation) {
    const before = this.state.conversations.find((x) => x.id === c.id);
    this.set((s) => ({
      conversations: sortConversations([this.revealConversation(c), ...s.conversations.filter((x) => x.id !== c.id)]),
    }));
    // A secret chat was just accepted: messages that were sealed for it can be opened now.
    if (c.secret && before?.secret?.recipientKey !== c.secret.recipientKey) this.revealAll();
    void this.catchUp(c.id);
    if (c.id === this.openConversationId) void checkDevices(c);
  }

  private patchConversation(id: string, fn: (c: Conversation) => Partial<Conversation>) {
    const current = this.state.conversations.find((c) => c.id === id);
    if (!current) return;
    const patch = fn(current);
    const keys = Object.keys(patch) as (keyof Conversation)[];
    if (!keys.some((k) => !Object.is(current[k], patch[k]))) return;
    this.set((s) => ({
      conversations: sortConversations(s.conversations.map((c) => (c.id === id ? { ...c, ...patch } : c))),
    }));
  }

  /** Applies a profile change (name, photo…) everywhere the user appears. */
  updateUser(user: User) {
    if (this.me?.id === user.id) this.me = user;
    this.patchUser(user.id, user);
  }

  private patchUser(userId: string, patch: Partial<User>) {
    const keys = Object.keys(patch) as (keyof User)[];
    let changed = false;
    const conversations = this.state.conversations.map((c) => {
      const member = c.members.find((m) => m.id === userId);
      if (!member) return c;
      // Presence arrives often: only the chats that really show this user are rebuilt.
      const memberChanged = keys.some((k) => !Object.is(member[k], patch[k]));
      const name = c.type === 'direct' && patch.displayName && userId !== this.me?.id ? patch.displayName : c.name;
      if (!memberChanged && name === c.name) return c;
      changed = true;
      return {
        ...c,
        members: memberChanged ? c.members.map((m) => (m.id === userId ? { ...m, ...patch } : m)) : c.members,
        name,
      };
    });
    if (changed) this.set({ conversations });
  }

  async setPinned(id: string, pinned: boolean) {
    // Like the server: a new pin goes on top, an unpinned chat forgets its place.
    const top = Math.min(0, ...this.state.conversations.filter((c) => c.pinned && c.pinRank != null).map((c) => c.pinRank as number));
    const before = this.state.conversations.find((c) => c.id === id);
    this.patchConversation(id, () => ({ pinned, pinRank: pinned ? top - 1 : null }));
    await api
      .updateConversation(id, { pinned })
      .catch(() => this.patchConversation(id, () => ({ pinned: !pinned, pinRank: before?.pinRank ?? null })));
  }

  /** Moves a pinned chat one place up (-1) or down (+1) among my pins. */
  async movePinned(id: string, step: -1 | 1) {
    const pins = this.state.conversations.filter((c) => c.pinned).sort((a, b) => compareConversations(a, b));
    const from = pins.findIndex((c) => c.id === id);
    const to = from + step;
    if (from < 0 || to < 0 || to >= pins.length) return;
    const order = pins.map((c) => c.id);
    [order[from], order[to]] = [order[to]!, order[from]!];
    const previous = new Map(pins.map((c) => [c.id, c.pinRank ?? null]));
    const rank = new Map(order.map((cid, i) => [cid, i + 1]));
    this.set((s) => ({
      conversations: sortConversations(s.conversations.map((c) => (rank.has(c.id) ? { ...c, pinRank: rank.get(c.id)! } : c))),
    }));
    await api.setPinOrder(order).catch(() =>
      this.set((s) => ({
        conversations: sortConversations(s.conversations.map((c) => (previous.has(c.id) ? { ...c, pinRank: previous.get(c.id)! } : c))),
      })),
    );
  }

  async setMuted(id: string, muted: boolean) {
    this.patchConversation(id, () => ({ muted }));
    await api.updateConversation(id, { muted }).catch(() => this.patchConversation(id, () => ({ muted: !muted })));
  }

  /** Mutes or unmutes several chats: shown at once, then saved one after another. */
  async setMutedAll(ids: string[], muted: boolean) {
    const change = this.state.conversations.filter((c) => ids.includes(c.id) && c.muted !== muted).map((c) => c.id);
    change.forEach((id) => this.patchConversation(id, () => ({ muted })));
    for (const id of change) await api.updateConversation(id, { muted }).catch(() => this.patchConversation(id, () => ({ muted: !muted })));
  }

  async openConversation(id: string) {
    this.openConversationId = id;
    if (!this.state.messages[id]) await this.loadMessages(id);
    if (!this.state.pinnedLoaded[id]) void this.loadPinned(id);
    const c = this.state.conversations.find((x) => x.id === id);
    if (c) void checkDevices(c);
    this.markRead(id);
  }

  closeConversation(id: string) {
    if (this.openConversationId === id) this.openConversationId = null;
    // Now, not after the pause: the server marks everything up to that moment as read, and a message
    // that lands after leaving the chat has not been seen.
    this.sendQueuedRead(id);
  }

  markRead(id: string) {
    const c = this.state.conversations.find((x) => x.id === id);
    if (c && c.unreadCount === 0) return;
    this.patchConversation(id, () => ({ unreadCount: 0, unreadMention: false }));
    this.queueRead(id);
  }

  // Read receipts can arrive in a burst (opening a chat while messages land); one call per chat
  // every 300 ms is enough. A waiting call is not pushed back, so a busy chat is still marked read.
  private readTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private queueRead(id: string) {
    if (!this.readTimers.has(id)) this.readTimers.set(id, setTimeout(() => this.sendQueuedRead(id), 300));
  }
  private sendQueuedRead(id: string) {
    const timer = this.readTimers.get(id);
    if (!timer) return;
    clearTimeout(timer);
    this.readTimers.delete(id);
    api.markRead(id).catch(() => {});
  }

  // ---------- messages ----------

  private olderInFlight = new Map<string, Promise<void>>();

  async loadMessages(id: string) {
    const list = await this.opened(id, await api.messages(id));
    this.set((s) => ({
      messages: { ...s.messages, [id]: list },
      hasMore: { ...s.hasMore, [id]: list.length >= 50 },
    }));
  }

  private resyncing = false;
  private resyncedAt = 0;

  /**
   * Fetches the newest page of every thread already loaded and lays it over what is shown: edited
   * text, reactions and pins are taken from the server, messages that arrived are added and ones
   * deleted inside that page are dropped. Messages still being sent stay as they are.
   */
  async resyncLoaded() {
    // Switching tabs back and forth fetches once, not every time.
    if (this.resyncing || Date.now() - this.resyncedAt < 5000) return;
    this.resyncing = true;
    this.resyncedAt = Date.now();
    try {
      const ids = Object.keys(this.state.messages).filter((id) => this.state.messages[id]?.length);
      // A few threads at a time, not one by one and not all at once. Each is laid over as soon as it
      // answers: waiting for the slowest would drop what arrived in the others meanwhile.
      await mapParallel(ids, RESYNC_PARALLEL, async (id) => {
        const known = new Set(this.state.messages[id]?.map((m) => m.id));
        let latest: Message[];
        try {
          latest = await this.opened(id, await api.messages(id));
        } catch {
          return;
        }
        this.set((s) => {
          const list = s.messages[id];
          if (!list) return {};
          const merged = mergeLatest(list, latest, known);
          return merged === list ? {} : { messages: { ...s.messages, [id]: merged } };
        });
      });
    } finally {
      this.resyncing = false;
    }
  }

  async loadOlder(id: string) {
    const pending = this.olderInFlight.get(id);
    if (pending) return pending;
    const current = this.state.messages[id];
    if (!current?.length || !this.state.hasMore[id]) return;
    const job = (async () => {
      const older = await this.opened(id, await api.messages(id, current[0]!.createdAt));
      this.set((s) => {
        const list = s.messages[id] ?? [];
        const seen = new Set(list.map((m) => m.id));
        const fresh = older.filter((m) => !seen.has(m.id));
        return {
          messages: { ...s.messages, [id]: [...fresh, ...list] },
          hasMore: { ...s.hasMore, [id]: older.length >= 50 },
        };
      });
    })().finally(() => {
      this.olderInFlight.delete(id);
    });
    this.olderInFlight.set(id, job);
    return job;
  }

  /** Loads (once) the conversation's currently pinned message for the thread banner. */
  async loadPinned(conversationId: string, force = false) {
    if (this.state.pinnedLoaded[conversationId] && !force) return;
    try {
      const list = await this.opened(conversationId, await api.pinnedMessages(conversationId));
      // Server sends chat order (oldest first); the banner shows the newest pin first.
      const ordered = [...list].sort((a, b) => a.createdAt - b.createdAt);
      const latest = ordered[ordered.length - 1];
      this.set((s) => ({
        pinned: { ...s.pinned, [conversationId]: latest ?? null },
        pinnedLoaded: { ...s.pinnedLoaded, [conversationId]: true },
        pinnedList: { ...s.pinnedList, [conversationId]: ordered },
      }));
      if (latest) this.upsertMessage(latest);
    } catch {
      // Older servers without pin support: no banner.
      this.set((s) => ({ pinnedLoaded: { ...s.pinnedLoaded, [conversationId]: true } }));
    }
  }

  private messageById(conversationId: string, messageId: string | undefined): Message | undefined {
    if (!messageId) return undefined;
    return this.state.messages[conversationId]?.find((m) => m.id === messageId);
  }

  /** Updates a loaded message, or inserts it (chronologically) when it's older than what's loaded. */
  upsertMessage(incoming: Message) {
    const m = this.reveal(incoming);
    const list = this.state.messages[m.conversationId];
    if (!list) return;
    if (list.some((existing) => existing.id === m.id)) {
      this.updateMessage(m);
      return;
    }
    // Older than everything loaded while there is more history: it would sit alone above a hole, and
    // the next page would be fetched from it, so the messages in between never showed (a pinned
    // message far back did this: scrolling up skipped whole days). Paging brings it in in order.
    if (list.length && m.createdAt < list[0]!.createdAt && this.state.hasMore[m.conversationId]) return;
    const at = list.findIndex((existing) => existing.createdAt > m.createdAt);
    const next = at < 0 ? [...list, m] : [...list.slice(0, at), m, ...list.slice(at)];
    this.set((s) => ({ messages: { ...s.messages, [m.conversationId]: next } }));
  }

  private setPinnedLocal(conversationId: string, message: Message | null) {
    this.set((s) => ({
      pinned: { ...s.pinned, [conversationId]: message },
      pinnedLoaded: { ...s.pinnedLoaded, [conversationId]: true },
    }));
    // The full list (for stepping through several pins) comes from the server.
    void this.loadPinned(conversationId, true);
  }

  /** Moves one of my shared markers forward on every device. */
  setMark(key: string, value: number) {
    if ((this.state.marks[key] ?? 0) >= value) return;
    this.set((s) => ({ marks: { ...s.marks, [key]: value } }));
    api.setMark(key, value).catch(() => {});
  }

  /** Applies an edited message or a server-side field change to the loaded list. */
  private updateMessage(incoming: Message) {
    const m = this.reveal(incoming);
    const editedAt = m.editedAt;
    const pinnedAt = m.pinnedAt;
    const before = this.messageById(m.conversationId, m.id)?.sealedBody;
    if (before && m.sealedBody && before !== m.sealedBody) void forgetWords(m.conversationId, before);
    this.patchMessage(m.conversationId, m.id, () => ({
      body: m.body,
      ...(m.sealedBody ? { secret: m.secret, sealedBody: m.sealedBody } : {}),
      ...(m.reactions ? { reactions: m.reactions } : {}),
      ...(editedAt != null ? { editedAt } : {}),
      ...(pinnedAt != null ? { pinnedAt } : {}),
    }));
    const conversation = this.state.conversations.find((c) => c.id === m.conversationId);
    if (conversation?.lastMessage?.id === m.id) this.patchConversation(m.conversationId, () => ({ lastMessage: m }));
    // Only refresh the banner when it already shows this message; an edit must not replace a newer pin.
    // It never asks the server again: loading the pins comes through here too, and the two called each
    // other without end, some ten requests a second for as long as such a chat was open.
    if (pinnedAt && this.state.pinned[m.conversationId]?.id === m.id) {
      this.set((s) => ({
        pinned: { ...s.pinned, [m.conversationId]: m },
        pinnedList: { ...s.pinnedList, [m.conversationId]: (s.pinnedList[m.conversationId] ?? []).map((p) => (p.id === m.id ? m : p)) },
      }));
    }
  }

  /** Messages deleted while the app is open: the thread plays its dissolve only for these. */
  readonly deletedIds = new Set<string>();

  /** `message:deleted` arrives as an id, or as { messageId, conversationId }. */
  private removeMessage(payload: unknown) {
    const data = (typeof payload === 'string' ? { messageId: payload } : (payload ?? {})) as {
      id?: string;
      messageId?: string;
      conversationId?: string;
    };
    const messageId = data.messageId ?? data.id;
    if (!messageId) return;
    this.deletedIds.add(messageId);
    void forgetSealed([messageId]);
    if (data.conversationId) void forgetMessage(data.conversationId, messageId);
    // Was it the pinned message on the banner? Then the next pin (if any) takes its place.
    const bannerConversation = Object.keys(this.state.pinned).find((id) => this.state.pinned[id]?.id === messageId);
    this.set((s) => {
      const messages = { ...s.messages };
      const ids = data.conversationId ? [data.conversationId] : Object.keys(messages);
      let removedConversation: string | undefined;
      for (const id of ids) {
        const list = messages[id];
        if (!list?.some((m) => m.id === messageId)) continue;
        // Replies to it stay replies, to a deleted message (Flock Issues: they went on showing its words).
        messages[id] = list
          .filter((m) => m.id !== messageId)
          .map((m) => (m.replyTo?.id === messageId ? { ...m, replyTo: { id: messageId, body: '', senderId: '', senderName: '', deleted: true } } : m));
        removedConversation = id;
        break;
      }
      const pinned = { ...s.pinned };
      const pinnedId = removedConversation ?? data.conversationId;
      if (pinnedId && pinned[pinnedId]?.id === messageId) pinned[pinnedId] = null;
      return { messages, pinned };
    });
    if (bannerConversation) void this.loadPinned(bannerConversation, true);
    // Keep the chat list preview in sync when the last message disappeared.
    for (const c of this.state.conversations) {
      if (c.lastMessage?.id !== messageId) continue;
      const list = this.state.messages[c.id] ?? [];
      this.patchConversation(c.id, () => ({ lastMessage: list[list.length - 1] ?? null }));
    }
  }

  /** `message:pinned` arrives as { conversationId, messageId, pinnedAt } (pinnedAt null = unpinned). */
  private handlePinned(payload: unknown) {
    const data = (payload ?? {}) as Record<string, unknown>;
    const conversationId = data.conversationId as string | undefined;
    if (!conversationId) return;
    const messageId = data.messageId as string | undefined;
    const hasPinnedAt = Object.prototype.hasOwnProperty.call(data, 'pinnedAt');
    const explicit = typeof data.pinned === 'boolean' ? data.pinned : undefined;
    const pinnedAt = (hasPinnedAt ? (data.pinnedAt as number | null) : undefined) ?? null;
    const pinned = explicit ?? pinnedAt != null;
    if (messageId) this.patchMessage(conversationId, messageId, () => ({ pinnedAt }));
    if (!pinned) {
      this.setPinnedLocal(conversationId, null);
      // Another pinned message may be next in line for the banner.
      if (this.state.messages[conversationId]) void this.loadPinned(conversationId, true);
      return;
    }
    // The banner shows the message text: it may not be in the loaded page yet.
    const known = this.messageById(conversationId, messageId);
    if (known) this.setPinnedLocal(conversationId, { ...known, pinnedAt });
    else void this.loadPinned(conversationId, true);
  }

  /** Pin or unpin a message (the banner and the server event keep every client in sync). */
  async setPinnedMessage(message: Message, pinned: boolean) {
    const result = await api.pinMessage(message.id, pinned);
    const pinnedAt = pinned ? (result.pinnedAt ?? Date.now()) : null;
    this.patchMessage(message.conversationId, message.id, () => ({ pinnedAt }));
    this.setPinnedLocal(message.conversationId, pinned ? { ...message, pinnedAt } : null);
    return pinned;
  }

  /** Saves an edited body; secret chats re-encrypt for the peer device like send() does. */
  async editMessage(message: Message, body: string) {
    const trimmed = body.trim();
    // A photo/file may lose its caption; the server shows the file name instead.
    if (!trimmed && message.kind !== 'file') throw new Error(t('Message is empty'));
    const conversation = this.state.conversations.find((c) => c.id === message.conversationId);
    const save = (wire: string) => api.editMessage(message.id, wire);
    const updated = conversation?.secret ? await this.sendSecret(conversation, trimmed, save) : await save(trimmed);
    const before = this.messageById(message.conversationId, message.id)?.sealedBody;
    if (before && before !== updated.body) void forgetWords(message.conversationId, before);
    const editedAt = updated.editedAt ?? Date.now();
    const shown = message.kind === 'file' ? updated.body : trimmed;
    this.patchMessage(message.conversationId, message.id, () => ({ body: shown, editedAt, ...(this.isV2(conversation) ? { sealedBody: updated.body } : {}) }));
    const known = this.messageById(message.conversationId, message.id);
    if (known && this.state.conversations.find((c) => c.id === message.conversationId)?.lastMessage?.id === message.id) {
      this.patchConversation(message.conversationId, () => ({ lastMessage: { ...known, body: trimmed } }));
    }
    return { ...message, body: trimmed, editedAt };
  }

  async deleteMessage(message: Message) {
    await api.deleteMessage(message.id);
    this.removeMessage({ conversationId: message.conversationId, messageId: message.id });
  }

  /** Copies a message into another conversation ("forwarded from …"). */
  async forwardMessage(message: Message, targetConversationId: string, hideSender = false) {
    const forwarded = await api.forwardMessage(message.id, targetConversationId, hideSender);
    this.receiveMessage(forwarded);
    return forwarded;
  }

  async searchMessages(conversationId: string, query: string) {
    return this.opened(conversationId, await api.searchMessages(conversationId, query));
  }

  /** Makes sure a message is loaded (bounded paging) so the thread can scroll to it. */
  async findMessage(conversationId: string, messageId: string): Promise<Message | null> {
    const local = () => this.state.messages[conversationId]?.find((m) => m.id === messageId);
    const found = local();
    if (found) return found;
    if (!this.state.messages[conversationId]) {
      await this.loadMessages(conversationId).catch(() => {});
      const afterLoad = local();
      if (afterLoad) return afterLoad;
    }
    for (let page = 0; page < 20; page++) {
      if (!this.state.hasMore[conversationId]) break;
      try {
        await this.loadOlder(conversationId);
      } catch {
        break;
      }
      const hit = local();
      if (hit) return hit;
    }
    // Too far back to page in (bounded); the caller decides what to do with it.
    const pinned = this.state.pinned[conversationId];
    return pinned?.id === messageId ? pinned : null;
  }

  private receiveMessage(incoming: Message) {
    const m = this.reveal(incoming);
    this.set((s) => {
      const list = s.messages[m.conversationId];
      if (!list) return {};
      if (list.some((x) => x.id === m.id)) return {};
      return { messages: { ...s.messages, [m.conversationId]: [...list, m] } };
    });
    if (m.pinnedAt) this.setPinnedLocal(m.conversationId, m);
    const known = this.state.conversations.find((c) => c.id === m.conversationId);
    if (!known) {
      api.conversation(m.conversationId).then((c) => this.upsertConversation(c), () => {});
      return;
    }
    const mine = m.senderId === this.me?.id;
    const viewing = this.openConversationId === m.conversationId;
    this.patchConversation(m.conversationId, (c) => ({
      lastMessage: m,
      updatedAt: m.createdAt,
      unreadCount: mine || viewing ? c.unreadCount : c.unreadCount + 1,
      unreadMention: c.unreadMention || (!mine && !viewing && c.type !== 'direct' && (m.kind === 'text' || m.kind === 'file') &&
        Array.from(m.body.matchAll(/(?:^|[^\w.])@([\w.]+)/g)).some((match) => match[1].toLowerCase() === this.me?.username.toLowerCase())),
    }));
    this.setTyping(m.conversationId, m.senderId, false);
    if (viewing && !mine) this.queueRead(m.conversationId);
    if (!mine && m.kind !== 'call') {
      const c = this.state.conversations.find((x) => x.id === m.conversationId)!;
      const text =
        m.kind === 'file' && m.attachment?.mimeType.startsWith('audio/')
          ? `🎤 ${t('Voice message')}`
          : m.kind === 'file'
          ? `📎 ${m.body && m.body !== m.attachment?.name ? plainPreview(m.body) : (m.attachment?.name ?? t('File'))}`
          : m.kind === 'system'
            ? systemText(m.body)
            : m.kind === 'call_invite'
              ? t('Group call invitation')
              : plainPreview(m.body);
      notifyMessage({
        conversationId: c.id,
        title: c.name,
        sender: c.type === 'group' && m.kind !== 'system' ? this.memberName(c.id, m.senderId) : null,
        text,
        open: viewing,
        muted: c.muted,
      });
    }
  }

  /**
   * Sends text. The server takes at most 4000 characters per message, so a longer text goes out as
   * several messages, split on a line break or a space where possible (user request).
   */
  async send(conversationId: string, body: string, replyTo?: Message | null, quote?: string) {
    const parts = splitBody(body);
    for (let i = 0; i < parts.length; i++) await this.sendOne(conversationId, parts[i], i === 0 ? replyTo : null, i === 0 ? quote : undefined);
  }

  /** `quote`: the part of `replyTo`'s text this reply quotes (not in secret chats). */
  private async sendOne(conversationId: string, body: string, replyTo?: Message | null, quote?: string) {
    const me = this.me;
    if (!me) return;
    const tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const optimistic: Message = {
      id: tempId,
      conversationId,
      senderId: me.id,
      kind: 'text',
      body,
      attachment: null,
      replyTo: replyTo
        ? {
            id: replyTo.id,
            body: replyTo.body,
            kind: replyTo.kind,
            ...(quote ? { quote } : {}),
            senderId: replyTo.senderId,
            senderName: this.memberName(conversationId, replyTo.senderId),
            ...(replyTo.attachment ? { attachment: { name: replyTo.attachment.name, mimeType: replyTo.attachment.mimeType, url: replyTo.attachment.url } } : {}),
          }
        : null,
      createdAt: Date.now(),
      pending: true,
    };
    const replace = (fn: (list: Message[]) => Message[]) =>
      this.set((s) => ({ messages: { ...s.messages, [conversationId]: fn(s.messages[conversationId] ?? []) } }));

    replace((list) => [...list, optimistic]);
    this.patchConversation(conversationId, () => ({ lastMessage: optimistic, updatedAt: optimistic.createdAt }));
    try {
      // Secret chats: only ciphertext leaves this device; the plaintext stays in memory here.
      const conversation = this.state.conversations.find((c) => c.id === conversationId);
      const post = (wire: string) => api.sendMessage(conversationId, wire, replyTo?.id, conversation?.secret ? undefined : quote);
      const sent = conversation?.secret ? await this.sendSecret(conversation, body, post) : await post(body);
      const saved = conversation?.secret ? { ...sent, body, secret: 'ok' as const, ...(this.isV2(conversation) ? { sealedBody: sent.body, ...(sent.replyTo ? { sealedReply: sent.replyTo.body } : {}) } : {}), replyTo: optimistic.replyTo && sent.replyTo ? { ...sent.replyTo, body: optimistic.replyTo.body } : sent.replyTo } : sent;
      // The socket echo may already have delivered it.
      replace((list) =>
        list.some((x) => x.id === saved.id) ? list.filter((x) => x.id !== tempId) : list.map((x) => (x.id === tempId ? saved : x)),
      );
      this.patchConversation(conversationId, () => ({ lastMessage: saved, updatedAt: saved.createdAt }));
    } catch {
      replace((list) => list.map((x) => (x.id === tempId ? { ...x, pending: false, failed: true } : x)));
    }
  }

  async sendFile(
    conversationId: string,
    asset: DocumentPickerAsset,
    replyTo?: Message | null,
    caption?: string,
    onProgress?: (fraction: number) => void,
    /** Voice messages: the loudness bars measured while recording, and the length in seconds. */
    waveform?: string | null,
    seconds?: number,
    signal?: AbortSignal,
  ) {
    const trimmed = caption?.trim();
    // Secret chats: encrypt the file here; only ciphertext (and sealed metadata) is uploaded.
    const conversation = this.state.conversations.find((c) => c.id === conversationId);
    const status = conversation ? secretStatus(conversation, this.me?.id) : null;
    if (conversation?.secret) {
      const v2 = this.isV2(conversation);
      if (status?.state !== 'ready') throw new Error(v2 ? t('This secret chat can’t be used on this device now') : t('Waiting for the other person to accept the secret chat'));
      const { upload, meta } = await sealFile(asset, trimmed, waveform, seconds, v2);
      const saved = await this.sendSecret(conversation, JSON.stringify(meta), (sealed) => api.sendFile(conversationId, upload, replyTo?.id, undefined, onProgress, sealed, undefined, undefined, signal));
      this.whenOpen(saved, () => this.receiveMessage(saved));
      return saved;
    }
    const saved = await api.sendFile(conversationId, asset, replyTo?.id, trimmed || undefined, onProgress, undefined, waveform, seconds ? seconds * 1000 : undefined, signal);
    // Socket delivery and the HTTP response can race; receiveMessage de-duplicates by id.
    this.receiveMessage(saved);
    return saved;
  }

  /** Sends one of my GIFs; a secret chat gets it encrypted on this device, like any other file. */
  async sendGif(conversationId: string, gif: Gif, replyTo?: Message | null) {
    if (this.state.conversations.find((c) => c.id === conversationId)?.secret) {
      const { name, mimeType } = gifFile(gif);
      return this.sendFile(conversationId, await downloadAsset(gif.url, name, mimeType), replyTo);
    }
    const saved = await api.sendGif(conversationId, gif.id, replyTo?.id);
    this.receiveMessage(saved);
    return saved;
  }

  /** Sends multiple images into one message (secret chats encrypt and send each separately). */
  async sendFiles(
    conversationId: string,
    assets: DocumentPickerAsset[],
    replyTo?: Message | null,
    caption?: string,
    onProgress?: (fraction: number) => void,
    signal?: AbortSignal,
  ) {
    if (assets.length <= 1 && assets[0]) return this.sendFile(conversationId, assets[0], replyTo, caption, onProgress, undefined, undefined, signal);
    const conversation = this.state.conversations.find((c) => c.id === conversationId);
    if (conversation?.secret) {
      let last: Message | undefined;
      for (let i = 0; i < assets.length; i++) {
        last = await this.sendFile(conversationId, assets[i]!, i === 0 ? replyTo : null, i === 0 ? caption : undefined, (f) => onProgress?.((i + f) / assets.length), undefined, undefined, signal);
      }
      return last;
    }
    const saved = await api.sendFiles(conversationId, assets, replyTo?.id, caption?.trim() || undefined, onProgress, signal);
    this.receiveMessage(saved);
    return saved;
  }

  // ---------- reactions ----------

  private patchMessage(conversationId: string, id: string, fn: (m: Message) => Partial<Message>) {
    const list = this.state.messages[conversationId];
    const current = list?.find((m) => m.id === id);
    if (!list || !current) return;
    const patch = fn(current);
    const keys = Object.keys(patch) as (keyof Message)[];
    if (!keys.some((k) => !Object.is(current[k], patch[k]))) return;
    this.set((s) => ({
      messages: {
        ...s.messages,
        [conversationId]: (s.messages[conversationId] ?? []).map((m) => (m.id === id ? { ...m, ...patch } : m)),
      },
    }));
  }

  private setReactions(conversationId: string, messageId: string, reactions: Reaction[]) {
    this.patchMessage(conversationId, messageId, () => ({ reactions }));
  }

  /** Toggles my reaction on a message (optimistic; the server's list wins once it answers). */
  async react(m: Message, emoji: string) {
    const meId = this.me?.id;
    if (!meId || m.pending || m.failed) return;
    const on = !m.reactions?.find((r) => r.emoji === emoji)?.userIds.includes(meId);
    const apply = (list: Reaction[] | undefined, add: boolean): Reaction[] => {
      const rest = (list ?? []).map((r) => (r.emoji === emoji ? { ...r, userIds: r.userIds.filter((u) => u !== meId) } : r));
      const next = add ? (rest.some((r) => r.emoji === emoji) ? rest.map((r) => (r.emoji === emoji ? { ...r, userIds: [...r.userIds, meId] } : r)) : [...rest, { emoji, userIds: [meId] }]) : rest;
      return next.filter((r) => r.userIds.length > 0);
    };
    this.patchMessage(m.conversationId, m.id, (x) => ({ reactions: apply(x.reactions, on) }));
    try {
      const res = await api.react(m.id, emoji, on);
      this.setReactions(m.conversationId, m.id, res.reactions);
    } catch {
      this.patchMessage(m.conversationId, m.id, (x) => ({ reactions: apply(x.reactions, !on) }));
    }
  }

  // ---------- saved messages ----------

  /** Opens (creating on first use) my Saved Messages chat; resolves to its conversation id. */
  async openSavedMessages(): Promise<string> {
    const c = await api.savedMessages();
    this.upsertConversation(c);
    return c.id;
  }

  /** Copies a message into Saved Messages ("forwarded from <name>"). */
  async saveMessage(m: Message) {
    const saved = await api.saveMessage(m.id);
    this.receiveMessage(saved);
    return saved;
  }

  /** Drops a message that never reached the server ("Cancel sending" in its menu). */
  discard(m: Message) {
    this.set((s) => {
      const list = (s.messages[m.conversationId] ?? []).filter((x) => x.id !== m.id);
      return {
        messages: { ...s.messages, [m.conversationId]: list },
        conversations: s.conversations.map((c) => (c.id === m.conversationId ? { ...c, lastMessage: list[list.length - 1] ?? null } : c)),
      };
    });
  }

  async retry(m: Message) {
    this.set((s) => ({
      messages: { ...s.messages, [m.conversationId]: (s.messages[m.conversationId] ?? []).filter((x) => x.id !== m.id) },
    }));
    await this.send(m.conversationId, m.body);
  }

  memberName(conversationId: string, userId: string) {
    if (userId === this.me?.id) return t('You');
    const c = this.state.conversations.find((x) => x.id === conversationId);
    return c?.members.find((u) => u.id === userId)?.displayName ?? t('Someone');
  }

  // ---------- typing ----------

  private lastTypingSent = 0;

  notifyTyping(conversationId: string, typing: boolean) {
    const t = Date.now();
    if (typing && t - this.lastTypingSent < 2500) return;
    this.lastTypingSent = typing ? t : 0;
    this.socket?.emit('typing', { conversationId, typing });
  }

  private setTyping(conversationId: string, userId: string, typing: boolean) {
    const key = `${conversationId}:${userId}`;
    clearTimeout(this.typingTimers.get(key));
    this.typingTimers.delete(key);
    if (typing) this.typingTimers.set(key, setTimeout(() => this.setTyping(conversationId, userId, false), 5000));
    const current = this.state.typing[conversationId] ?? [];
    const next = typing ? [...new Set([...current, userId])] : current.filter((id) => id !== userId);
    if (next.length === current.length && next.every((id, i) => id === current[i])) return;
    this.set((s) => ({ typing: { ...s.typing, [conversationId]: next } }));
  }
}

/** The server's per-message limit (server/src/routes.js); longer text is sent in pieces. */
const MAX_BODY = 4000;

/** Cuts text into message-sized pieces, preferring a line break, then a space, near the limit. */
function splitBody(body: string, max = MAX_BODY): string[] {
  if (body.length <= max) return [body];
  const parts: string[] = [];
  let rest = body;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    const line = window.lastIndexOf('\n');
    const space = window.lastIndexOf(' ');
    const cut = line > max * 0.6 ? line + 1 : space > max * 0.6 ? space + 1 : max;
    const piece = rest.slice(0, cut).trimEnd();
    if (piece) parts.push(piece);
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  if (rest) parts.push(rest);
  return parts.length ? parts : [body];
}

/** How many threads resyncLoaded fetches at the same time. */
const RESYNC_PARALLEL = 3;

/** Runs `fn` over `items` with at most `limit` in flight. */
async function mapParallel<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** Reactions come freshly parsed with every answer, so they are compared by content. */
const sameReactions = (a: Reaction[] | undefined, b: Reaction[] | undefined) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Lays the server's newest page over the loaded thread; returns `list` itself when nothing differs.
 * `known`: the messages loaded when the page was asked for. One that arrived since may be missing
 * from the page without having been deleted.
 */
function mergeLatest(list: Message[], latest: Message[], known: Set<string>): Message[] {
  const fresh = new Map(latest.map((m) => [m.id, m]));
  const oldest = latest.length >= 50 ? latest[0]!.createdAt : -Infinity;
  let changed = false;
  const kept: Message[] = [];
  for (const m of list) {
    const f = fresh.get(m.id);
    if (f) {
      if (m.body === f.body && sameReactions(m.reactions, f.reactions) && m.editedAt === f.editedAt && m.pinnedAt === f.pinnedAt && !!m.replyTo?.deleted === !!f.replyTo?.deleted) {
        kept.push(m);
      } else {
        changed = true;
        kept.push({ ...m, body: f.body, reactions: f.reactions, editedAt: f.editedAt, pinnedAt: f.pinnedAt, replyTo: f.replyTo?.deleted ? f.replyTo : m.replyTo });
      }
    } else if (m.pending || m.failed || m.createdAt < oldest || !known.has(m.id)) {
      kept.push(m);
    } else {
      changed = true;
    }
  }
  const have = new Set(kept.map((m) => m.id));
  const added = latest.filter((m) => !have.has(m.id));
  if (!changed && !added.length) return list;
  return added.length ? [...kept, ...added].sort((a, b) => a.createdAt - b.createdAt) : kept;
}

export const chatStore = new ChatStore();

export function useChat<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(
    chatStore.subscribe,
    () => selector(chatStore.state),
    () => selector(chatStore.state),
  );
}

const EMPTY: never[] = [];
export const useConversation = (id: string | undefined) =>
  useChat((s) => (id ? s.conversations.find((c) => c.id === id) : undefined));
export const useMessages = (id: string) => useChat((s) => s.messages[id] ?? EMPTY);
export const useTyping = (id: string) => useChat((s) => s.typing[id] ?? EMPTY);
export const usePinned = (id: string) => useChat((s) => s.pinned[id] ?? null);
export const usePinnedList = (id: string) => useChat((s) => s.pinnedList[id] ?? EMPTY);
export const useMark = (key: string) => useChat((s) => s.marks[key] ?? 0);

function mergeMarks(a: Record<string, number>, b: Record<string, number>) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = Math.max(out[k] ?? 0, Number(v) || 0);
  return out;
}

/** Calls `fn` when the app comes back to the foreground (a tab shown again, the app reopened). */
function watchResume(fn: () => void): () => void {
  if (Platform.OS === 'web') {
    if (typeof document === 'undefined') return () => {};
    const onVisible = () => document.visibilityState === 'visible' && fn();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }
  let last = AppState.currentState;
  const sub = AppState.addEventListener('change', (next) => {
    if (next === 'active' && last !== 'active') fn();
    last = next;
  });
  return () => sub.remove();
}
