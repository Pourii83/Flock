export type User = {
  id: string;
  username: string;
  displayName: string;
  bio: string;
  title: string;
  avatarColor: string;
  /** Server-relative path of the profile photo, or null. */
  avatarUrl: string | null;
  online: boolean;
  lastSeen: number | null;
  /** Only on my own account: I'm the server admin. */
  isAdmin?: boolean;
  /** Only on my own account: the accent colour saved with the profile, so every device matches. */
  accent?: string | null;
  /** Made by the admin with "change password after first sign-in": nothing else works until then. */
  mustChangePassword?: boolean;
};

/** A meeting room: a link that works without an account, until it expires or its owner closes it. */
export type Room = {
  id: string;
  code: string;
  ownerId: string;
  title: string;
  createdAt: number;
  /** null = open until closed. */
  expiresAt: number | null;
  closedAt: number | null;
  /** People connected to the room right now (from the server). */
  participants?: number;
};

export type PublicRoom = {
  code: string;
  title: string;
  expiresAt: number | null;
  open: boolean;
  host: { displayName: string; avatarUrl: string | null; avatarColor: string } | null;
};

export type MessageKind = 'text' | 'system' | 'file' | 'call_invite' | 'call';

/** Opens a secret file. `c` and `size` (plain bytes) come with files sealed in chunks. */
export type SealedKey = { k: string; n: string; c?: number; size?: number };

export type Attachment = {
  name: string;
  mimeType: string;
  size: number;
  expiresAt: number;
  expired: boolean;
  /** Authenticated server-relative URL, null after expiry. */
  url: string | null;
  /** Voice messages: loudness bars, one base-32 digit (0-31) per bar. */
  waveform?: string;
  /** Voice messages: length in seconds, as recorded. */
  duration?: number;
  /** Secret chats: the key that opens the encrypted file (from the decrypted message text). */
  sealed?: SealedKey;
};

export type Message = {
  id: string;
  conversationId: string;
  senderId: string;
  /** Display name of the sender, set by the server on message payloads. */
  senderName?: string | null;
  kind: MessageKind;
  body: string;
  attachment: Attachment | null;
  /** Multi-image messages: all attachments in order (item 0 matches `attachment`). */
  attachments?: Attachment[] | null;
  /** `kind` of the quoted message: a call or a group note is quoted as its readable line. */
  /** `quote`: the part of it the reply quotes (Telegram-style), when not the whole message. */
  /** `attachment`: the quoted message's file (a photo or video quote shows a thumbnail). */
  replyTo: {
    id: string;
    body: string;
    kind?: MessageKind;
    quote?: string;
    senderId: string;
    senderName: string;
    attachment?: { name: string; mimeType: string; url: string | null };
    /** The quoted message was deleted: the reply stays a reply and says so. */
    deleted?: boolean;
  } | null;
  /** Set on copies made into Saved Messages: the original sender's name. */
  forwardedFrom?: string | null;
  /** When the sender last changed the text (null/undefined = never edited). */
  editedAt?: number | null;
  /** When the message was pinned in its conversation (null/undefined = not pinned). */
  pinnedAt?: number | null;
  /** Emoji reactions, oldest first. Plaintext metadata (also in secret chats). */
  reactions?: Reaction[];
  createdAt: number;
  /**
   * Client-only, kind 'call': the parsed call log. The store also rewrites `body` into a localized
   * one-line summary ("Missed voice call") so list previews can show it as-is.
   */
  call?: CallLogEntry;
  /** Client-only: optimistic message not yet confirmed by the server. */
  pending?: boolean;
  failed?: boolean;
  /** Secret chats: 'ok' once decrypted on this device, 'locked' when this device can't read it. */
  secret?: 'ok' | 'locked';
  /** Client-only, secret chats v2: the body as it came, and the quoted message's. */
  sealedBody?: string;
  sealedReply?: string;
};

export type Reaction = { emoji: string; userIds: string[] };

/** What the server stores in the body of a 'call' message when a call in the conversation ends. */
export type CallLogEntry = {
  callId: string;
  video: boolean;
  status: 'completed' | 'missed' | 'declined' | 'cancelled';
  durationSec: number;
  /** I placed this call. */
  outgoing: boolean;
};

export type GroupRole = 'owner' | 'admin' | 'member';

export type Conversation = {
  id: string;
  type: 'direct' | 'group' | 'channel';
  /** My personal "Saved Messages" chat (type is 'direct' with me as the only member). */
  isSaved?: boolean;
  name: string;
  /** Members carry their group role (groups only). */
  /** readAt: how far that member has read this conversation (ms). */
  members: (User & { role?: GroupRole; readAt?: number })[];
  description: string;
  /** Group photo (server-relative), or null. */
  avatarUrl: string | null;
  myRole: GroupRole | null;
  /** Direct chats: I blocked the other person. */
  blocked?: boolean;
  /** Direct chats: the other person blocked me. */
  blockedByPeer?: boolean;
  /** Everyone in the group or channel (the members list can be shorter: channel subscribers don't see each other). */
  memberCount?: number;
  lastMessage: Message | null;
  unreadCount: number;
  unreadMention?: boolean;
  pinned: boolean;
  /** Place among my pinned chats (smaller first); null when not pinned or never reordered. */
  pinRank?: number | null;
  muted: boolean;
  othersReadAt: number;
  createdAt: number;
  updatedAt: number;
  /** End-to-end encrypted direct chat: the two device keys it is bound to (recipient once accepted). */
  secret: SecretInfo | null;
};

/** A device that reads someone's v2 secret chats, and who it says it is. */
export type SecretDevice = { id: string; identity: { sign: string; agree: string; agreeSignature: string } };

export type SecretInfo = {
  /** 2: on all devices of both people (older servers send none: one device each). */
  version?: 1 | 2;
  /** Client-only: this device knows the chat as a v2 one, and the server now says something else. */
  broken?: boolean;
  initiatorUserId: string;
  initiatorDeviceId: string | null;
  initiatorKey: string | null;
  recipientDeviceId: string | null;
  recipientKey: string | null;
};

/** A call currently running in a conversation (for "Join call"). */
export type ActiveCall = {
  conversationId: string;
  callId: string;
  video: boolean;
  startedAt: number;
  participants: string[];
  title?: string;
  isGroup?: boolean;
};

export type CallLog = {
  id: string;
  conversationId: string;
  title: string;
  conversationType: 'direct' | 'group';
  peer: User | null;
  memberCount: number;
  video: boolean;
  direction: 'incoming' | 'outgoing';
  missed: boolean;
  status: 'completed' | 'missed' | 'declined';
  startedAt: number;
  durationSec: number;
};
