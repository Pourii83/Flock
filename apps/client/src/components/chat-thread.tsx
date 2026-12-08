import { onJumpRequest, onScrollToBottom, takeJump } from '@/lib/jump';
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import * as ScreenCapture from 'expo-screen-capture';
import { LinearGradient } from 'expo-linear-gradient';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  TextInput,
  useWindowDimensions,
  View,
  type TextInputInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { clock, dayDivider, dayAndTime, lastSeenLabel, sameDay } from '@/lib/format';
import { attachmentSource, openAttachment } from '@/lib/attachments';
import { VideoThumb } from './video-thumb';
import { VoicePlayer } from './voice-player';
import { canRecordVoice, microphoneAllowed, useVoiceRecorder, type VoiceClip } from '@/lib/voice-recorder';
import { useAutoDownloadPhotos, useAutoDownloadVideos } from '@/lib/chat-prefs';
import { SECRET_FILE_MAX_MB, useSealedUrl } from '@/lib/sealed-files';
import { api } from '@/lib/api';
import { callLine, parseCallLog } from '@/lib/call-log';
import { confirm } from '@/lib/confirm';
import { clearDraft, setDraft, useDraft } from '@/lib/drafts';
import { ensureDevice, safetyEmojis, useDevice, useSecretStatus } from '@/lib/e2e';
import { toggleMarker } from '@/lib/rich-text';
import { pinNoteRef, replyText, systemText } from '@/lib/system-message';
import type { Attachment, Conversation, Message } from '@/lib/types';
import { useAuth } from '@/state/auth';
import { useIsWide } from '@/hooks/use-layout';
import { useCalls } from '@/state/calls';
import { chatStore, useChat, useConversation, useMessages, usePinned, usePinnedList, useTyping } from '@/state/chat-store';
import { appear, chatSkin, clear, colors, floatsPanes, fonts, getThemeMode, isGlass, isTelegram, material, nestedRadius, ownBubbleFill, radius } from '@/theme';
import { ChatWallpaper } from './chat-wallpaper';
import { Avatar, ConversationAvatar, MegaphoneIcon } from './avatar';
import { ContextMenu } from './context-menu';
import { EmojiPicker } from './emoji-picker';
import { LinkedText } from './linked-text';
import { TypingDots } from './typing-dots';
import { isPreviewableText, MediaViewer, type ViewerMedia } from './media-viewer';
import { canOwnerRemove, MessageMenu } from './message-menu';
import { ForwardDialog } from './message-menu';
import { Button, contentDirection, Icon, IconButton, PushPin, SearchBar, Tooltip, noOutline, persianFont, T, type IconName } from './ui';
import { VoiceBar } from './voice-bar';
import { t, num, isRTL } from '@/lib/i18n';
import Svg, { Path } from 'react-native-svg';
import { FlockLoader } from './loader';

type Row =
  | { type: 'message'; message: Message; first: boolean; last: boolean }
  | { type: 'day'; key: string; label: string }
  | { type: 'system'; message: Message }
  | { type: 'call'; message: Message };

function buildRows(messages: Message[]): Row[] {
  const rows: Row[] = [];
  messages.forEach((m, i) => {
    const prev = messages[i - 1];
    const next = messages[i + 1];
    if (!prev || !sameDay(prev.createdAt, m.createdAt)) rows.push({ type: 'day', key: `day-${m.createdAt}`, label: dayDivider(m.createdAt) });
    if (m.kind === 'system') {
      rows.push({ type: 'system', message: m });
      return;
    }
    if (m.kind === 'call') {
      rows.push({ type: 'call', message: m });
      return;
    }
    const standalone = (x: Message) => x.kind === 'system' || x.kind === 'call';
    const groupedWithPrev = prev && !standalone(prev) && prev.senderId === m.senderId && sameDay(prev.createdAt, m.createdAt) && m.createdAt - prev.createdAt < 5 * 60_000;
    const groupedWithNext = next && !standalone(next) && next.senderId === m.senderId && sameDay(next.createdAt, m.createdAt) && next.createdAt - m.createdAt < 5 * 60_000;
    rows.push({ type: 'message', message: m, first: !groupedWithPrev, last: !groupedWithNext });
  });
  return rows.reverse(); // inverted list
}

/**
 * Where each chat was left, by offset from the newest message (the list is inverted). Switching to
 * another chat and back returns to the same place instead of jumping to the bottom (user request).
 */
const savedScroll = new Map<string, number>();

/** Web: notes carry their message's id like bubbles do, so a jump can find them on the page. */
const noteId = (id: string) => (Platform.OS === 'web' ? ({ dataSet: { messageId: id } } as object) : {});

/** A browser on an Android phone (Chrome, Brave…), where the page's spellcheck popup hides the keyboard. */
const ANDROID_BROWSER = Platform.OS === 'web' && typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

/** The desktop app's bridge (Electron preload); absent in a browser and on phones. */
function desktopBridge() {
  return typeof window !== 'undefined' ? (window as { flockDesktop?: { setContentProtection?: (on: boolean) => void } }).flockDesktop : undefined;
}

/** The @word being typed right before the caret, if any (letters, digits and _ like usernames). */
const MENTION_AT_CARET = /(^|[^A-Za-z0-9_.])@([A-Za-z0-9_]*)$/;

/**
 * @mentions in a group or channel: which usernames can be tapped, and the tap, which opens (or
 * starts) the direct chat with that member (Flock Issues).
 */
function useMentions(conversationId: string) {
  const conversation = useConversation(conversationId);
  const { user } = useAuth();
  const wide = useIsWide();
  const members = conversation?.type === 'direct' ? undefined : conversation?.members;
  const mentionable = useMemo(
    () => (members ? new Set(members.filter((m) => m.id !== user?.id).map((m) => m.username.toLowerCase())) : undefined),
    [members, user?.id],
  );
  const onMentionPress = useCallback(
    (username: string) => {
      const member = members?.find((m) => m.username.toLowerCase() === username.toLowerCase());
      if (!member || member.id === user?.id) return;
      void api
        .createConversation([member.id])
        .then((c) => {
          chatStore.upsertConversation(c);
          if (wide) router.navigate({ pathname: '/', params: { c: c.id } });
          else router.push(`/chat/${c.id}`);
        })
        .catch(() => {});
    },
    [members, user?.id, wide],
  );
  return mentionable ? { mentionable, onMentionPress } : {};
}

export function ChatThread({
  conversationId,
  variant,
  onBack,
  detailsOpen,
  onToggleDetails,
}: {
  conversationId: string;
  variant: 'mobile' | 'desktop';
  onBack?: () => void;
  detailsOpen?: boolean;
  onToggleDetails?: () => void;
}) {
  const conversation = useConversation(conversationId);
  const messages = useMessages(conversationId);
  const loadedMessages = useChat((s) => !!s.messages[conversationId]);
  const hasMore = useChat((s) => !!s.hasMore[conversationId]);
  const latestPin = usePinned(conversationId);
  const pinnedList = usePinnedList(conversationId);
  // Several pins: the banner shows one at a time; tapping it jumps there and moves to the next older pin.
  const [pinIndex, setPinIndex] = useState(0);
  const pinCount = pinnedList.length;
  // Pins arrive in chat order; show the newest first and step back through the older ones.
  const pinned = pinCount ? pinnedList[pinCount - 1 - (pinIndex % pinCount)]! : latestPin;
  const { user } = useAuth();
  // Channels are broadcast-only: only the owner and admins get a composer.
  const myRole = conversation?.members.find((m) => m.id === user?.id)?.role;
  const canPost = conversation?.type !== 'channel' || myRole === 'owner' || myRole === 'admin';
  // The message being answered, and optionally the part of its text the reply quotes.
  const [reply, setReply] = useState<{ message: Message; quote?: string } | null>(null);
  const replyTo = reply?.message ?? null;
  const setReplyTo = useCallback((message: Message | null, quote?: string) => setReply(message ? { message, quote } : null), []);
  const [editing, setEditing] = useState<Message | null>(null);
  const [menu, setMenu] = useState<{ message: Message; point: { x: number; y: number } } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const desktop = variant === 'desktop';
  const flat = chatSkin().chrome === 'flat';
  // Liquid Glass (web): the composer floats over the thread; the list keeps this much room under it.
  // Telegram Web floats its composer over the wallpaper too.
  const floatDock = (isGlass() || isTelegram()) && Platform.OS === 'web';
  const floatHeader = flat && !desktop;
  // Liquid Glass and Telegram (web): the pinned message, the search, a running call and the secret
  // chat note float over the thread, so the messages pass behind them instead of stopping at a filled
  // band under the header (Flock Issues). Telegram keeps its pinned message attached to the header.
  const floatTop = floatsPanes() && Platform.OS === 'web';
  const [barsHeight, setBarsHeight] = useState(0);
  const [dockHeight, setDockHeight] = useState(0);
  const [headerHeight, setHeaderHeight] = useState(0);
  const [privacyShield, setPrivacyShield] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  // The words a reply quoted from the message it jumps to: marked in that message for as long as it glows.
  const [highlightQuote, setHighlightQuote] = useState<string | null>(null);
  // A jump waits for the list to render the message it just paged in (it used to take two taps).
  const [pendingJump, setPendingJump] = useState<string | null>(null);
  // Web: while a jump walks through history the list draws its rows in big batches, not ten at a time.
  const [racing, setRacing] = useState(false);
  const [actionError, setActionError] = useState('');
  const [loadError, setLoadError] = useState(false);
  // Mobile multi-select: long-press a bubble to select it, then use the bar that replaces the header.
  const [selection, setSelection] = useState<string[]>([]);
  const [forwardOpen, setForwardOpen] = useState(false);
  const listRef = useRef<FlatList<Row>>(null);
  const scrollRetry = useRef(0);
  // The live offset (0 = the newest message) and where a jump took the reader from.
  const scrollOffset = useRef(0);
  const jumpOrigin = useRef<number | null>(null);
  const restoredScroll = useRef(false);
  const timers = useRef<{
    highlight?: ReturnType<typeof setTimeout>;
    error?: ReturnType<typeof setTimeout>;
    settle?: ReturnType<typeof setTimeout>[];
    walk?: ReturnType<typeof setTimeout>;
  }>({});

  // Parents key this component by conversationId, so local state resets on switch.
  useEffect(() => {
    chatStore.openConversation(conversationId).catch(() => setLoadError(true));
    return () => chatStore.closeConversation(conversationId);
  }, [conversationId]);

  // Secret chats: the phone app and the desktop app block screenshots and screen recording at the
  // OS level; a browser cannot, so there it only hides the chat when it can tell a capture is coming.
  useEffect(() => {
    if (!conversation?.secret) return;
    if (Platform.OS !== 'web') {
      // Android: FLAG_SECURE (screenshots come out black, recordings blank). iOS: hides the screen from recordings.
      const key = `secret-${conversationId}`;
      ScreenCapture.preventScreenCaptureAsync(key).catch(() => {});
      return () => {
        ScreenCapture.allowScreenCaptureAsync(key).catch(() => {});
      };
    }
    const bridge = desktopBridge();
    bridge?.setContentProtection?.(true);
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return () => bridge?.setContentProtection?.(false);
    }
    let shieldTimer: ReturnType<typeof setTimeout> | null = null;
    const flashShield = () => {
      setPrivacyShield(true);
      if (shieldTimer) clearTimeout(shieldTimer);
      shieldTimer = setTimeout(() => setPrivacyShield(false), 1600);
    };
    const onVisibility = () => setPrivacyShield(document.hidden);
    // Screenshot tools (Win+Shift+S, Snipping Tool, a capture app) take the focus first: the chat is
    // hidden whenever the window isn't the one in use. Still best effort, a browser can't stop all of them.
    const onBlurWindow = () => setPrivacyShield(true);
    const onFocusWindow = () => setPrivacyShield(document.hidden);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'PrintScreen' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p')) {
        e.preventDefault();
        flashShield();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlurWindow);
    window.addEventListener('focus', onFocusWindow);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    window.addEventListener('beforeprint', flashShield);
    return () => {
      bridge?.setContentProtection?.(false);
      if (shieldTimer) clearTimeout(shieldTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlurWindow);
      window.removeEventListener('focus', onFocusWindow);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      window.removeEventListener('beforeprint', flashShield);
      setPrivacyShield(false);
    };
  }, [conversation?.secret, conversationId]);

  // Mark read when new messages arrive while open.
  useEffect(() => {
    if (conversation?.unreadCount) chatStore.markRead(conversationId);
  }, [conversation?.unreadCount, conversationId]);

  // Clear the transient highlight/error timers on unmount.
  useEffect(() => {
    const current = timers.current;
    return () => {
      clearTimeout(current.highlight);
      clearTimeout(current.error);
    };
  }, []);

  // Esc leaves selection mode, search, edit, or reply on desktop (before closing the chat itself).
  const selecting = selection.length > 0;
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (selecting) {
        event.preventDefault();
        setSelection([]);
      } else if (searchOpen) {
        event.preventDefault();
        setSearchOpen(false);
      } else if (editing) {
        event.preventDefault();
        setEditing(null);
      } else if (reply) {
        event.preventDefault();
        setReply(null);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selecting, searchOpen, editing, reply]);

  // Clicking the already-open chat in the sidebar scrolls straight to the newest message.
  const cancelJumpRef = useRef(() => {});
  useEffect(() => {
    return onScrollToBottom((id) => {
      if (id !== conversationId) return;
      jumpOrigin.current = null;
      cancelJumpRef.current();
      try {
        listRef.current?.scrollToOffset({ offset: 0, animated: true });
      } catch {
        // Ignore if list isn't mounted yet.
      }
    });
  }, [conversationId]);

  // Desktop web: FlatList inverted uses scaleY(-1), which reverses browser middle-click autoscroll;
  // handle middle-click drag here so pulling up scrolls up and pulling down scrolls down naturally.
  useEffect(() => {
    if (Platform.OS !== 'web' || !desktop || typeof window === 'undefined' || typeof document === 'undefined') return;
    let active: { scroller: HTMLElement; originY: number; curY: number; moved: boolean; raf: number; layer: HTMLDivElement } | null = null;
    // While it scrolls, a layer over the whole window carries the scroll cursor (on body alone, the
    // bubbles' and links' own cursors won over it) and the round mark where the press began, like the
    // browser's own middle-click scrolling.
    const MARK =
      '<svg width="28" height="28" viewBox="0 0 28 28" xmlns="http://www.w3.org/2000/svg"><circle cx="14" cy="14" r="12.5" fill="rgba(255,255,255,0.92)" stroke="rgba(0,0,0,0.55)"/><path d="M14 5l4 5h-8zM14 23l-4-5h8z" fill="#222"/><circle cx="14" cy="14" r="1.6" fill="#222"/></svg>';
    const stop = () => {
      if (!active) return;
      cancelAnimationFrame(active.raf);
      active.layer.remove();
      active = null;
    };
    const tick = () => {
      if (!active) return;
      const dy = active.curY - active.originY;
      if (Math.abs(dy) > 8) {
        active.scroller.scrollTop -= dy * 0.22;
      }
      active.layer.style.cursor = dy > 8 ? 's-resize' : dy < -8 ? 'n-resize' : 'ns-resize';
      active.raf = requestAnimationFrame(tick);
    };
    const onMouseDown = (e: MouseEvent) => {
      if (active) {
        e.preventDefault();
        stop();
        return;
      }
      if (e.button !== 1) return;
      const scroller = (e.target as HTMLElement | null)?.closest?.('[data-chat-scroll]') as HTMLElement | null;
      if (!scroller) return;
      e.preventDefault();
      const layer = document.createElement('div');
      layer.setAttribute('aria-hidden', 'true');
      layer.style.cssText = 'position:fixed;inset:0;z-index:2147483647;cursor:ns-resize;background:transparent';
      const mark = document.createElement('div');
      mark.style.cssText = `position:absolute;left:${e.clientX - 14}px;top:${e.clientY - 14}px;width:28px;height:28px;pointer-events:none`;
      mark.innerHTML = MARK;
      layer.appendChild(mark);
      document.body.appendChild(layer);
      active = { scroller, originY: e.clientY, curY: e.clientY, moved: false, raf: 0, layer };
      active.raf = requestAnimationFrame(tick);
    };
    const onMouseMove = (e: MouseEvent) => {
      if (!active) return;
      if (Math.abs(e.clientY - active.originY) > 6) active.moved = true;
      active.curY = e.clientY;
    };
    const onMouseUp = (e: MouseEvent) => {
      if (active && e.button === 1 && active.moved) stop();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') stop();
    };
    window.addEventListener('mousedown', onMouseDown, { capture: true });
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', stop);
    return () => {
      stop();
      window.removeEventListener('mousedown', onMouseDown, { capture: true });
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', stop);
    };
  }, [desktop]);

  const rows = useMemo(() => buildRows(messages), [messages]);
  const rowsRef = useRef(rows);
  const messagesRef = useRef(messages);
  useEffect(() => {
    rowsRef.current = rows;
    messagesRef.current = messages;
  });
  // Floating date over the list while scrolling up: the day of the oldest row on screen (clickable to jump to day start).
  const [floatingDay, setFloatingDay] = useState<{ label: string; createdAt: number; firstMessageId: string } | null>(null);
  const [dayHovered, setDayHovered] = useState(false);
  const [scrolledUp, setScrolledUp] = useState(false);
  // The "newest messages" button and floating day badge show while scrolling and fade out a few seconds
  // after it stops; scrolling again brings them back (user request).
  const [scrolling, setScrolling] = useState(false);
  const scrollIdle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noteScroll = () => {
    setScrolling(true);
    if (scrollIdle.current) clearTimeout(scrollIdle.current);
    scrollIdle.current = setTimeout(() => setScrolling(false), 2500);
  };
  useEffect(() => () => {
    if (scrollIdle.current) clearTimeout(scrollIdle.current);
  }, []);
  const [listTop, setListTop] = useState(0);
  // FlatList needs the same function for its whole life.
  const [onViewable] = useState(() => ({ viewableItems }: { viewableItems: { item: Row; index?: number | null }[] }) => {
    let top: Row | null = null;
    let topIndex = -1;
    for (const v of viewableItems) {
      if (v.index != null && v.index > topIndex) {
        topIndex = v.index;
        top = v.item;
      }
    }
    if (!top) return;
    if (top.type === 'day') {
      setFloatingDay(null);
      return;
    }
    const createdAt = top.message.createdAt;
    const first = messagesRef.current.find((msg) => sameDay(msg.createdAt, createdAt));
    setFloatingDay({ label: dayDivider(createdAt), createdAt, firstMessageId: first?.id ?? top.message.id });
  });
  // Android edge-to-edge windows can report the IME without resizing the React tree,
  // so adjust this screen's height explicitly to keep the composer above the keyboard.
  const keyboardBehavior = Platform.select({ ios: 'padding' as const, android: 'height' as const });

  const showError = (text: string) => {
    setActionError(text);
    clearTimeout(timers.current.error);
    timers.current.error = setTimeout(() => setActionError(''), 4000);
  };

  // ---------- mobile multi-select ----------
  const selectedMessages = messages.filter((m) => selection.includes(m.id));
  const clearSelection = () => setSelection([]);
  const toggleSelected = (id: string) => setSelection((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const copySelected = async () => {
    const many = selectedMessages.length > 1 && conversation?.type !== 'direct';
    const body = selectedMessages
      .map((m) => ({ m, text: editableText(m).trim() }))
      .filter((x) => x.text)
      .map(({ m, text }) => (many ? `${chatStore.memberName(conversationId, m.senderId)}: ${text}` : text))
      .join('\n\n');
    if (body) await Clipboard.setStringAsync(body).catch(() => showError(t('Something went wrong')));
    clearSelection();
  };
  const deleteSelected = async () => {
    if (!selectedMessages.length) return;
    const others = selectedMessages.filter((m) => m.senderId !== user?.id).length;
    const ok = await confirm(
      t('Delete message'),
      others
        ? t('Delete {n} messages for everyone? {others} of them were sent by other people; they will be deleted for them too. This can’t be undone.', { n: num(selectedMessages.length), others: num(others) })
        : t('Delete {n} messages?', { n: num(selectedMessages.length) }),
      t('Delete'),
      t('Cancel'),
    );
    if (!ok) return;
    for (const message of selectedMessages) {
      try {
        await chatStore.deleteMessage(message);
      } catch {
        showError(t('Could not delete the message'));
        break;
      }
    }
    clearSelection();
  };
  const pinSelected = async () => {
    const first = selectedMessages[0];
    if (!first) return;
    try {
      await chatStore.setPinnedMessage(first, true);
    } catch {
      showError(t('Could not pin the message'));
    }
    clearSelection();
  };
  const saveSelected = async () => {
    const first = selectedMessages[0];
    if (!first) return;
    try {
      await chatStore.saveMessage(first);
    } catch {
      showError(t('This message can’t be saved'));
    }
    clearSelection();
  };

  /**
   * Stops a jump in progress: its walk, its re-aims and its glow. Without it "go to newest" (or a new
   * jump) was pulled back to the old target until the glow had faded (Flock Issues).
   */
  const jumpSeq = useRef(0);
  const cancelJump = () => {
    jumpSeq.current += 1;
    timers.current.settle?.forEach(clearTimeout);
    clearTimeout(timers.current.walk);
    clearTimeout(timers.current.highlight);
    setPendingJump(null);
    setRacing(false);
    setHighlightId(null);
    setHighlightQuote(null);
  };

  /** Jumps to a message: pages older history in (bounded) until it is loaded, then highlights it. */
  const jumpTo = async (messageId: string, quote?: string, seq = (cancelJump(), jumpSeq.current)) => {
    // A jump asked for on opening ("Show in chat", a search hit) wins over returning to the saved spot.
    restoredScroll.current = true;
    const found = await chatStore.findMessage(conversationId, messageId).catch(() => null);
    // Another jump (or "go to newest") came while this one was paging history in.
    if (seq !== jumpSeq.current) return;
    const loaded = found && (chatStore.state.messages[conversationId] ?? []).some((m) => m.id === messageId);
    if (!loaded) {
      showError(t('Message not found'));
      return;
    }
    jumpOrigin.current = scrollOffset.current;
    setHighlightId(messageId);
    setHighlightQuote(quote ?? null);
    clearTimeout(timers.current.highlight);
    setPendingJump(messageId);
  };

  /** Jumps to the first message of the tapped day, paging older history if that day started earlier. */
  const jumpToDay = async (createdAt: number, fallbackId: string) => {
    cancelJump();
    const seq = jumpSeq.current;
    for (let page = 0; page < 10; page++) {
      if (seq !== jumpSeq.current) return;
      const list = chatStore.state.messages[conversationId] ?? [];
      if (!list.length || !sameDay(list[0]!.createdAt, createdAt) || !chatStore.state.hasMore[conversationId]) break;
      try {
        await chatStore.loadOlder(conversationId);
      } catch {
        break;
      }
    }
    const latest = chatStore.state.messages[conversationId] ?? [];
    const first = latest.find((msg) => sameDay(msg.createdAt, createdAt));
    if (seq !== jumpSeq.current) return;
    await jumpTo(first?.id ?? fallbackId, undefined, seq);
  };
  // Scroll once the rendered rows hold the target: older history paged in by findMessage only reaches
  // the list on a later render, and scrolling before that missed (user report).
  useEffect(() => {
    if (!pendingJump) return;
    // Any row that holds the message: the first one of a day is often a note ("… created the group",
    // a call), and looking only at chat bubbles left such a jump waiting for ever, so "Jump to start
    // of …" stopped going further up (Flock Issues).
    const index = rows.findIndex((row) => row.type !== 'day' && row.message.id === pendingJump);
    if (index < 0) return;
    const target = pendingJump;
    const web = Platform.OS === 'web' && typeof document !== 'undefined';
    const onPage = () => (web ? (document.querySelector(`[data-message-id="${target}"]`) as HTMLElement | null) : null);
    const indexOf = (id: string | undefined) => rowsRef.current.findIndex((row) => row.type !== 'day' && row.message.id === id);
    // Web: the list's own aim uses estimated heights and lands short when hundreds of rows lie in
    // between, and the target isn't drawn there, so aiming again lands in the same place. Step
    // toward it a few screens at a time until it is drawn, then glide it to the middle.
    // One walk at a time, on its own timer: the list reports a scroll it is told to make as the start
    // of a drag, which cancels the settle timers.
    let walking = false;
    // The glow starts once the message is reached (paging and walking far history can take a
    // while), lasts long enough for the eye to find it, then fades.
    let glowing = false;
    const glow = () => {
      if (glowing) return;
      glowing = true;
      clearTimeout(timers.current.highlight);
      timers.current.highlight = setTimeout(() => {
        setHighlightId(null);
        setHighlightQuote(null);
      }, 2600);
    };
    // Centre a drawn row: glide when it is near, land at once when it is screens away (a long smooth
    // scroll through rows still being drawn gets cut short), then check it stayed and correct.
    const land = (el: HTMLElement, checks: number) => {
      const box = el.getBoundingClientRect();
      const off = box.top + box.height / 2 - window.innerHeight / 2;
      if (Math.abs(off) > 40) el.scrollIntoView({ block: 'center', behavior: Math.abs(off) > window.innerHeight * 1.5 ? 'auto' : 'smooth' });
      glow();
      if (checks > 0) timers.current.walk = setTimeout(() => (onPage() ? land(onPage()!, checks - 1) : undefined), 450);
    };
    const walk = (left: number) => {
      walking = false;
      clearTimeout(timers.current.walk);
      setRacing(false);
      const drawn = onPage();
      if (drawn) return land(drawn, 3);
      const node = (listRef.current as unknown as { getScrollableNode?: () => HTMLElement } | null)?.getScrollableNode?.();
      const at = indexOf(target);
      // Given up (or nothing to walk): the glow must still fade.
      if (!node || at < 0 || left <= 0) return glow();
      const shown = Array.from(node.querySelectorAll<HTMLElement>('[data-message-id]'))
        .map((el) => indexOf(el.dataset.messageId))
        .filter((i) => i >= 0);
      if (!shown.length) return glow();
      // The list is inverted: older rows (higher indexes) lie further down its scroll. It draws the
      // next rows only when it hears a scroll, so at the end of what it has drawn a step that can't
      // move nudges back a pixel instead, and the next step goes on.
      const way = at > Math.max(...shown) ? 1 : -1;
      const before = node.scrollTop;
      node.scrollTop = before + way * node.clientHeight * 3;
      if (Math.abs(node.scrollTop - before) < 1) node.scrollTop = before - way;
      walking = true;
      setRacing(true);
      timers.current.walk = setTimeout(() => walk(left - 1), 70);
    };
    const scrollTo = (animated: boolean) => {
      const at = indexOf(target);
      if (at < 0) return;
      // Once the row is drawn its real place is known: go straight there.
      const drawn = onPage();
      if (drawn) {
        if (!walking) land(drawn, 2);
        return;
      }
      if (!web) glow();
      if (walking) return;
      try {
        listRef.current?.scrollToIndex({ index: at, viewPosition: 0.5, animated: web ? false : animated });
      } catch {
        // Variable-height rows can't always be located; onScrollToIndexFailed takes it from here.
      }
      if (web) {
        walking = true;
        requestAnimationFrame(() => walk(120));
      }
    };
    const id = setTimeout(() => {
      setPendingJump(null);
      scrollRetry.current = 0;
      scrollTo(true);
      // A far jump lands on estimated row heights; once the rows around the target are drawn their real
      // heights are known, so aim again to settle exactly on it (user report: replies and quotes
      // sometimes stopped short). A drag by the user cancels this.
      timers.current.settle?.forEach(clearTimeout);
      timers.current.settle = [450, 950, 1500, 2100].map((ms) => setTimeout(() => scrollTo(true), ms));
    }, 0);
    return () => clearTimeout(id);
  }, [pendingJump, rows]);
  useEffect(
    () => () => {
      timers.current.settle?.forEach(clearTimeout);
      clearTimeout(timers.current.walk);
    },
    [],
  );
  // Back into a chat that was left scrolled up: return to that spot, not to the newest message. The
  // list keeps growing as rows lay out, so aim again a few times; a drag cancels it.
  useEffect(() => {
    if (!loadedMessages || restoredScroll.current) return;
    const y = savedScroll.get(conversationId) ?? 0;
    restoredScroll.current = true;
    if (y < 24) return;
    const aim = (animated: boolean) => {
      try {
        listRef.current?.scrollToOffset({ offset: y, animated });
      } catch {
        // Not measured yet; the next attempt (or onScrollToIndexFailed) takes it.
      }
    };
    timers.current.settle?.forEach(clearTimeout);
    timers.current.settle = [
      setTimeout(() => aim(false), 0),
      setTimeout(() => aim(false), 120),
      setTimeout(() => aim(false), 320),
    ];
    return () => timers.current.settle?.forEach(clearTimeout);
  }, [loadedMessages, conversationId]);

  // "Show in chat" from the info panel's tabs: jump when asked (or right away for a request that
  // was waiting while the phone's info page was open).
  const jumpRef = useRef(jumpTo);
  useEffect(() => {
    jumpRef.current = jumpTo;
    cancelJumpRef.current = cancelJump;
  });
  useEffect(() => {
    const check = () => {
      const id = takeJump(conversationId);
      if (id) void jumpRef.current(id);
    };
    check();
    return onJumpRequest(check);
  }, [conversationId]);

  if (!conversation) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
        <FlockLoader color={colors.amberText} />
      </View>
    );
  }

  const unpin = () => {
    if (!pinned) return;
    void chatStore.setPinnedMessage(pinned, false).catch((error) => showError(error instanceof Error ? error.message : t('Could not unpin the message')));
  };

  const pinnedBannerNode = !!pinned ? (
    <PinnedBanner
      attached={flat}
      message={pinned}
      conversation={conversation}
      position={pinCount > 1 ? { index: pinIndex % pinCount, total: pinCount } : null}
      onOpen={() => {
        void jumpTo(pinned.id);
        if (pinCount > 1) setPinIndex((i) => (i + 1) % pinCount);
      }}
      onUnpin={unpin}
    />
  ) : null;

  const floating = floatTop;
  // Room the thread keeps under the floating bars and search field (8 above its 48), not under the
  // results, which drop down over the messages.
  const overlayRoom = floating ? barsHeight + (searchOpen ? 56 : 0) : 0;
  const closeSearch = () => setSearchOpen(false);
  const pickResult = (message: Message) => {
    setSearchOpen(false);
    void jumpTo(message.id);
  };

  const topChrome = (
    <>
      {selection.length > 0 ? (
        <SelectionBar
          count={selection.length}
          single={selectedMessages.length === 1}
          onClose={clearSelection}
          onReply={() => {
            const first = selectedMessages[0];
            if (first) setReplyTo(first);
            clearSelection();
          }}
          onCopy={() => void copySelected()}
          onForward={() => setForwardOpen(true)}
          onSave={() => void saveSelected()}
          onPin={() => void pinSelected()}
          onDelete={() => void deleteSelected()}
          canDelete={selectedMessages.length > 0 && selectedMessages.every((m) => m.senderId === user?.id || (!!conversation && canOwnerRemove(conversation, m)))}
        />
      ) : (
        <ThreadHeader
          conversation={conversation}
          desktop={desktop}
          onBack={onBack}
          detailsOpen={detailsOpen}
          onToggleDetails={onToggleDetails}
          searchOpen={searchOpen}
          onToggleSearch={() => setSearchOpen((v) => !v)}
          pinnedBanner={flat ? pinnedBannerNode : null}
        />
      )}
      <VoiceBar />
      {!flat && !floatTop && pinnedBannerNode}
      {!floatTop && <JoinCallBanner conversation={conversation} desktop={desktop} />}
      {!floatTop && !!conversation.secret && <SecretBanner conversation={conversation} desktop={desktop} />}
    </>
  );

  return (
    <KeyboardAvoidingView
      style={[
        { flex: 1, backgroundColor: colors.chat },
        conversation.secret && Platform.OS === 'web' ? ({ userSelect: 'none', WebkitUserSelect: 'none' } as object) : null,
      ]}
      behavior={keyboardBehavior}>
      <ChatWallpaper />
      {floatHeader ? (
        <View pointerEvents="box-none" onLayout={(e) => setHeaderHeight(e.nativeEvent.layout.height)} style={{ position: 'absolute', top: 0, start: 0, end: 0, zIndex: 8 }}>
          {topChrome}
        </View>
      ) : (
        topChrome
      )}
      {searchOpen && !floatTop && <SearchPanel conversationId={conversationId} onClose={closeSearch} onSelect={pickResult} />}
      {!!actionError && (
        <View style={{ paddingHorizontal: 16, paddingVertical: 8, backgroundColor: colors.dangerTint, borderBottomWidth: 1, borderBottomColor: colors.surfaceHigh }}>
          <T variant="bodySm" color={colors.danger}>
            {actionError}
          </T>
        </View>
      )}
      {loadError ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
          <T color={colors.textMuted}>{t("Couldn't load messages.")}</T>
          <Button
            title={t('Retry')}
            size="sm"
            variant="ghost"
            onPress={() => {
              setLoadError(false);
              chatStore.loadMessages(conversationId).catch(() => setLoadError(true));
            }}
          />
        </View>
      ) : !loadedMessages ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <FlockLoader color={colors.amberText} />
        </View>
      ) : (
        <FlatList
          ref={listRef}
          inverted
          keyboardShouldPersistTaps="handled"
          // Web: no scrollbar inside the thread, and a soft fade at the top edge while there is
          // older history above (both styled in theme.ts).
          {...(Platform.OS === 'web' ? ({ dataSet: { chatScroll: '1', scrolled: scrolledUp ? '1' : '0' } } as object) : {})}
          data={rows}
          keyExtractor={(r) => (r.type === 'day' ? r.key : r.message.id)}
          onEndReached={() => hasMore && chatStore.loadOlder(conversationId)}
          onLayout={(e) => setListTop(e.nativeEvent.layout.y)}
          onViewableItemsChanged={onViewable}
          viewabilityConfig={{ itemVisiblePercentThreshold: 10 }}
          onScroll={(e) => {
            const y = e.nativeEvent.contentOffset.y;
            scrollOffset.current = y;
            savedScroll.set(conversationId, y);
            setScrolledUp(y > 120);
            noteScroll();
          }}
          onScrollBeginDrag={() => timers.current.settle?.forEach(clearTimeout)}
          maxToRenderPerBatch={racing ? 120 : 10}
          scrollEventThrottle={100}
          onEndReachedThreshold={0.3}
          onScrollToIndexFailed={(info) => {
            // Variable-height rows that haven't been laid out yet: jump near the target by the average
            // row height (which renders it), then scroll to it exactly. A few tries at most. The web
            // walks to it instead (the jump effect); aiming here as well pulled each step back.
            if (Platform.OS === 'web' || scrollRetry.current >= 6) return;
            scrollRetry.current += 1;
            listRef.current?.scrollToOffset({ offset: Math.max(0, info.averageItemLength * info.index), animated: false });
            setTimeout(() => listRef.current?.scrollToIndex({ index: info.index, viewPosition: 0.5, animated: true }), 120);
          }}
          contentContainerStyle={{
            paddingHorizontal: desktop ? 32 : 14,
            paddingTop: 16 + (floatDock ? dockHeight : 0),
            paddingBottom: 16 + (floatHeader ? headerHeight : 0) + overlayRoom,
            maxWidth: desktop ? (isTelegram() ? TG_COLUMN : 900) : undefined,
            width: '100%',
            alignSelf: 'center',
          }}
          ListFooterComponent={messages.length === 0 ? <EmptyThread conversation={conversation} /> : undefined}
          renderItem={({ item }) =>
            item.type === 'day' ? (
              <DayDivider label={item.label} desktop={desktop} />
            ) : item.type === 'system' ? (
              <SystemNote
                message={item.message}
                meId={user?.id}
                menuOpen={menu?.message.id === item.message.id}
                onOpenMenu={(point) => setMenu({ message: item.message, point })}
                onJumpTo={(id) => void jumpTo(id)}
              />
            ) : item.type === 'call' ? (
              <CallNote
                message={item.message}
                meId={user?.id}
                menuOpen={menu?.message.id === item.message.id}
                onOpenMenu={(point) => setMenu({ message: item.message, point })}
              />
            ) : (
              <Bubble
                row={item}
                conversation={conversation}
                mine={item.message.senderId === user?.id}
                desktop={desktop}
                highlighted={highlightId === item.message.id}
                highlightQuote={highlightId === item.message.id ? highlightQuote : null}
                menuOpen={menu?.message.id === item.message.id}
                selected={selection.includes(item.message.id)}
                selectionMode={selection.length > 0}
                onToggleSelect={() => toggleSelected(item.message.id)}
                onReply={() => setReplyTo(item.message)}
                onOpenMenu={(point) => setMenu({ message: item.message, point })}
                onJumpTo={(id, quote) => void jumpTo(id, quote)}
              />
            )
          }
        />
      )}
      {floating && (
        <View pointerEvents="box-none" style={{ position: 'absolute', top: floatHeader ? headerHeight : listTop, start: 0, end: 0, zIndex: 7 }}>
          <View pointerEvents="box-none" onLayout={(e) => setBarsHeight(e.nativeEvent.layout.height)}>
            {!flat && pinnedBannerNode}
            <JoinCallBanner conversation={conversation} desktop={desktop} />
            {!!conversation.secret && <SecretBanner conversation={conversation} desktop={desktop} />}
          </View>
          {searchOpen && <SearchPanel floating column={flat ? { pad: desktop ? 16 : 10, max: desktop ? TG_COLUMN : undefined } : undefined} conversationId={conversationId} onClose={closeSearch} onSelect={pickResult} />}
        </View>
      )}
      {loadedMessages && (
        <FloatingDayPill
          visible={scrolledUp && !!floatingDay && (scrolling || dayHovered)}
          label={floatingDay?.label ?? ''}
          top={(floatHeader ? headerHeight : listTop) + overlayRoom + 10}
          onHoverChange={setDayHovered}
          onPress={() => floatingDay && void jumpToDay(floatingDay.createdAt, floatingDay.firstMessageId)}
        />
      )}
      {/* Read back in the history: one tap returns to the newest message. */}
      {loadedMessages && (
        <JumpToNewest
          visible={scrolledUp && scrolling}
          bottom={Math.max(96, dockHeight + 12)}
          onPress={() => {
            // After a reply/quote jump, the first press goes back to the message the jump started
            // from; pressing again goes to the newest message (user request).
            const back = jumpOrigin.current;
            jumpOrigin.current = null;
            cancelJump();
            listRef.current?.scrollToOffset({ offset: back ?? 0, animated: true });
          }}
        />
      )}
      {/* Liquid Glass on the web: the composer floats over the thread, so messages scroll on under its
          glass (user request, like Telegram). Native keeps it in the flow, where the keyboard moves it. */}
      <View
        pointerEvents="box-none"
        onLayout={(e) => setDockHeight(e.nativeEvent.layout.height)}
        style={floatDock ? { position: 'absolute', start: 0, end: 0, bottom: 0, zIndex: 4 } : undefined}>
        <TypingIndicator conversation={conversation} floating={floatDock} desktop={desktop} />
        {conversation.blocked ? (
          <BlockedBar conversation={conversation} />
        ) : conversation.blockedByPeer ? (
          <BlockedBar conversation={conversation} side="peer" />
        ) : canPost ? (
          <Composer
            floating={floatDock}
            conversation={conversation}
            desktop={desktop}
            replyTo={replyTo}
            replyQuote={reply?.quote}
            onClearReply={() => setReplyTo(null)}
            editing={editing}
            onCancelEdit={() => setEditing(null)}
            onSent={() => {
              cancelJump();
              listRef.current?.scrollToOffset({ offset: 0, animated: true });
            }}
            onEditLast={() => {
              const last = [...messages].reverse().find((m) => m.senderId === user?.id && (m.kind === 'text' || m.kind === 'file') && !m.pending && !m.failed);
              if (last) setEditing(last);
            }}
          />
        ) : (
          <ReadOnlyBar />
        )}
      </View>
      {menu && (
        <MessageMenu
          message={menu.message}
          conversation={conversation}
          mine={menu.message.senderId === user?.id}
          pinned={!!menu.message.pinnedAt}
          point={menu.point}
          onReply={() => setReplyTo(menu.message)}
          onQuote={(quote) => setReplyTo(menu.message, quote)}
          onEdit={() => setEditing(menu.message)}
          onSelect={() => toggleSelected(menu.message.id)}
          onError={showError}
          onClose={() => setMenu(null)}
        />
      )}
      {forwardOpen && (
        <ForwardDialog
          messages={selectedMessages}
          currentConversationId={conversation.id}
          onClose={() => {
            setForwardOpen(false);
            clearSelection();
          }}
          onError={showError}
        />
      )}
      {privacyShield && !!conversation.secret && (
        <View
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 40,
            backgroundColor: colors.canvas,
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
            gap: 10,
          }}>
          <Icon name="shield" size={34} color={colors.teal} />
          <T variant="headlineSm">{t('Secret chat protected')}</T>
          <T variant="body" color={colors.textMuted} style={{ textAlign: 'center', maxWidth: 320 }}>
            {desktopBridge()?.setContentProtection
              ? t('Screenshots and screen recording are blocked in Secret Chats.')
              : t('A browser cannot block every screenshot. For full protection, open Secret Chats in the desktop or phone app.')}
          </T>
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

/** The members an @ being typed can tag, over the message box; a tap (or Enter / Tab) picks one. */
function MentionList({
  desktop,
  members,
  active,
  onHover,
  onPick,
}: {
  desktop: boolean;
  members: Conversation['members'];
  active: number;
  onHover: (index: number) => void;
  onPick: (username: string) => void;
}) {
  return (
    <View
      {...appear}
      accessibilityRole="menu"
      style={{
        position: 'absolute',
        bottom: '100%',
        start: desktop ? 24 : 12,
        end: desktop ? undefined : 12,
        width: desktop ? 320 : undefined,
        zIndex: 21,
        marginBottom: 8,
        padding: 6,
        gap: 2,
        borderRadius: radius.xl,
        backgroundColor: colors.panel,
        ...material('float'),
        borderWidth: 1,
        borderColor: colors.surfaceHigh,
        ...(Platform.OS === 'web' ? ({ boxShadow: '0 8px 24px rgba(0,0,0,0.35)' } as object) : {}),
      }}>
      {members.map((m, i) => (
        <Pressable
          key={m.id}
          onPress={() => onPick(m.username)}
          onHoverIn={() => onHover(i)}
          accessibilityRole="menuitem"
          accessibilityLabel={`${m.displayName} @${m.username}`}
          // Keeps the focus (and the caret) in the message box.
          {...(Platform.OS === 'web' ? ({ onMouseDown: (e: any) => e.preventDefault?.() } as object) : {})}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            paddingHorizontal: 8,
            paddingVertical: 6,
            borderRadius: radius.lg,
            backgroundColor: pressed || i === active ? colors.surfaceHigh : 'transparent',
          })}>
          <Avatar user={m} size={30} showPresence={false} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <T variant="labelLg" numberOfLines={1}>
              {m.displayName}
            </T>
            <T variant="bodySm" color={colors.textMuted} numberOfLines={1} style={{ direction: 'ltr', textAlign: isRTL() ? 'right' : 'left' } as object}>
              {`@${m.username}`}
            </T>
          </View>
        </Pressable>
      ))}
    </View>
  );
}

/** Where the composer would be in a channel you only read. */
/** The bar over the message box while words are selected: each button wraps them in Telegram's mark. */
function FormatBar({ desktop, onFormat }: { desktop: boolean; onFormat: (marker: string) => void }) {
  const items: { marker: string; label: string; icon?: IconName; glyph?: ReactNode }[] = [
    { marker: '**', label: t('Bold'), icon: 'bold' },
    { marker: '__', label: t('Italic'), icon: 'italic' },
    { marker: '~~', label: t('Strikethrough'), glyph: <T style={{ fontSize: 16, lineHeight: 20, textDecorationLine: 'line-through', fontFamily: fonts.semibold }}>S</T> },
    { marker: '||', label: t('Spoiler'), icon: 'eye-off' },
    { marker: '`', label: t('Monospace'), icon: 'code' },
  ];
  return (
    <View
      {...appear}
      style={{
        position: 'absolute',
        bottom: '100%',
        start: desktop ? 24 : 12,
        zIndex: 21,
        marginBottom: 8,
        flexDirection: 'row',
        gap: 2,
        padding: 4,
        borderRadius: radius.pill,
        backgroundColor: colors.panel,
        ...material('float'),
        borderWidth: 1,
        borderColor: colors.surfaceHigh,
        ...(Platform.OS === 'web' ? ({ boxShadow: '0 8px 24px rgba(0,0,0,0.35)' } as object) : {}),
      }}>
      {items.map((item) => (
        <Tooltip key={item.marker} label={item.label}>
          <Pressable
            onPress={() => onFormat(item.marker)}
            accessibilityRole="button"
            accessibilityLabel={item.label}
            // Keeps the selection in the box: a mouse press here would otherwise take the focus.
            {...(Platform.OS === 'web' ? ({ onMouseDown: (e: any) => e.preventDefault?.() } as object) : {})}
            style={({ hovered, pressed }: any) => ({
              width: 36,
              height: 36,
              borderRadius: 18,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: pressed ? colors.surfaceHighest : hovered ? colors.surfaceHigh : 'transparent',
            })}>
            {item.glyph ?? <Icon name={item.icon as IconName} size={17} />}
          </Pressable>
        </Tooltip>
      ))}
    </View>
  );
}

/** The centered floating day pill that appears while scrolling up, fades when idle, and jumps to day start on tap. */
function FloatingDayPill({
  visible,
  label,
  top,
  onHoverChange,
  onPress,
}: {
  visible: boolean;
  label: string;
  top: number;
  onHoverChange: (hovered: boolean) => void;
  onPress: () => void;
}) {
  const [shown] = useState(() => new Animated.Value(0));
  const [mounted, setMounted] = useState(visible);
  const [lastLabel, setLastLabel] = useState(label);
  if (label && label !== lastLabel) setLastLabel(label);
  if (visible && !mounted) setMounted(true);
  useEffect(() => {
    const animation = Animated.timing(shown, {
      toValue: visible ? 1 : 0,
      duration: visible ? 160 : 300,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== 'web',
    });
    animation.start(({ finished }) => {
      if (finished && !visible) setMounted(false);
    });
    return () => animation.stop();
  }, [visible, shown]);
  if (!mounted || !lastLabel) return null;
  return (
    <Animated.View
      pointerEvents={visible ? 'box-none' : 'none'}
      style={{
        position: 'absolute',
        top,
        start: 0,
        end: 0,
        alignItems: 'center',
        zIndex: 9,
        opacity: shown,
        transform: [{ translateY: shown.interpolate({ inputRange: [0, 1], outputRange: [-6, 0] }) }],
      }}>
      <Tooltip label={t('Jump to start of {day}', { day: lastLabel })} side="bottom" style={{ alignSelf: 'center' }}>
        <Pressable
          onPress={onPress}
          onHoverIn={() => onHoverChange(true)}
          onHoverOut={() => onHoverChange(false)}
          accessibilityRole="button"
          accessibilityLabel={lastLabel}
          style={({ pressed, hovered }: any) => ({
            backgroundColor: hovered || pressed ? colors.surfaceHigh : colors.glass,
            ...material('float'),
            borderWidth: 1,
            borderColor: colors.hairline,
            borderRadius: radius.pill,
            paddingHorizontal: 14,
            paddingVertical: 5,
            transform: [{ scale: pressed ? 0.96 : 1 }],
          })}>
          <T variant="label" color={colors.text}>
            {lastLabel}
          </T>
        </Pressable>
      </Tooltip>
    </Animated.View>
  );
}

/** The round "go to newest" button: it fades and slides in and out instead of popping (user request). */
function JumpToNewest({ visible, bottom = 96, onPress }: { visible: boolean; bottom?: number; onPress: () => void }) {
  // Telegram's is a solid accent circle with a white arrow; Flock's is a raised surface button.
  const flat = chatSkin().chrome === 'flat';
  const [shown] = useState(() => new Animated.Value(0));
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);
  useEffect(() => {
    const animation = Animated.timing(shown, { toValue: visible ? 1 : 0, duration: visible ? 180 : 320, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web' });
    animation.start(({ finished }) => {
      if (finished && !visible) setMounted(false);
    });
    return () => animation.stop();
  }, [visible, shown]);
  if (!mounted) return null;
  return (
    <Animated.View
      pointerEvents={visible ? 'auto' : 'none'}
      style={{
        position: 'absolute',
        bottom,
        end: 16,
        zIndex: 6,
        opacity: shown,
        transform: [{ translateY: shown.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }, { scale: shown.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1] }) }],
      }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('Go to newest messages')}
        onPress={onPress}
        style={({ pressed }) => ({
          width: 40,
          height: 40,
          borderRadius: 20,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: flat ? colors.amber : pressed ? colors.surfaceHigh : colors.surfaceHighest,
          borderWidth: flat ? 0 : 1,
          borderColor: colors.hairline,
          ...(flat ? { shadowColor: '#000000', shadowOpacity: 0.22, shadowRadius: 6, shadowOffset: { width: 0, height: 2 } } : null),
        })}>
        <Icon name="arrow-down" size={18} color={flat ? colors.onAmber : colors.text} />
      </Pressable>
    </Animated.View>
  );
}

/** A soft ring behind the record button that swells with the microphone's loudness, like Telegram's. */
function RecordHalo({ level, paused, size = 52, reach = 0.55, corner }: { level: () => number; paused: boolean; size?: number; reach?: number; corner?: number }) {
  const [scale] = useState(() => new Animated.Value(1.15));
  // The recorder hands a new function every render; the loop reads whichever is current.
  const levelRef = useRef(level);
  useEffect(() => {
    levelRef.current = level;
  });
  useEffect(() => {
    let frame = 0;
    let smooth = 0;
    let last = 0;
    const tick = (now: number) => {
      // About 30 updates a second is enough for a breathing ring.
      if (now - last > 33) {
        last = now;
        const target = paused ? 0 : levelRef.current();
        smooth += (target - smooth) * (target > smooth ? 0.45 : 0.12);
        scale.setValue(1.15 + smooth * reach);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [paused, scale, reach]);
  return (
    <Animated.View
      pointerEvents="none"
      style={{ position: 'absolute', top: 0, start: 0, width: size, height: size, borderRadius: corner ?? size / 2, backgroundColor: colors.amberGlow, transform: [{ scale }] }}
    />
  );
}

/**
 * Replaces the composer in a one-to-one chat with someone I blocked, or with someone who blocked me
 * (the blocked side is told plainly now, so it knows why its messages go nowhere).
 */
function BlockedBar({ conversation, side = 'me' }: { conversation: Conversation; side?: 'me' | 'peer' }) {
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const peer = conversation.members.find((m) => m.id !== user?.id);
  const [busy, setBusy] = useState(false);
  const unblock = async () => {
    if (!peer) return;
    setBusy(true);
    try {
      await api.blockUser(peer.id, false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        flexWrap: 'wrap',
        gap: 12,
        paddingTop: 12,
        paddingBottom: 12 + insets.bottom,
        paddingHorizontal: 16,
        backgroundColor: colors.surface,
        borderTopWidth: 1,
        borderTopColor: colors.border,
      }}>
      <Icon name="slash" size={16} color={colors.textMuted} />
      <T variant="body" color={colors.textMuted}>
        {side === 'me' ? t('You blocked {name}', { name: conversation.name }) : t('{name} blocked you', { name: conversation.name })}
      </T>
      {side === 'me' && <Button title={t('Unblock')} size="sm" variant="ghost" onPress={() => void unblock()} loading={busy} />}
    </View>
  );
}

function ReadOnlyBar() {
  const insets = useSafeAreaInsets();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingTop: 14,
        paddingBottom: 14 + insets.bottom,
        backgroundColor: colors.surface,
        borderTopWidth: 1,
        borderTopColor: colors.surfaceHigh,
      }}>
      <MegaphoneIcon size={16} color={colors.textMuted} />
      <T variant="body" color={colors.textMuted}>
        {t('Only admins can post in this channel')}
      </T>
    </View>
  );
}

/** Telegram-style selection bar: replaces the thread header while messages are selected on mobile. */
function SelectionBar({
  count,
  single,
  onClose,
  onReply,
  onCopy,
  onForward,
  onSave,
  onPin,
  onDelete,
  canDelete,
}: {
  canDelete: boolean;
  count: number;
  single: boolean;
  onClose: () => void;
  onReply: () => void;
  onCopy: () => void;
  onForward: () => void;
  onSave: () => void;
  onPin: () => void;
  onDelete: () => void;
}) {
  // Sits below the status bar / notch like the thread header it replaces, and a bit taller to tap.
  const insets = useSafeAreaInsets();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
        paddingHorizontal: 6,
        paddingTop: insets.top + 12,
        paddingBottom: 12,
        backgroundColor: colors.surface,
        borderBottomWidth: 1,
        borderBottomColor: colors.surfaceHigh,
      }}>
      <IconButton name="x" label={t('Cancel')} onPress={onClose} size={36} iconSize={18} />
      <T variant="labelLg" numberOfLines={1} style={{ flex: 1, paddingHorizontal: 6 }}>
        {t('{n} selected', { n: num(count) })}
      </T>
      <IconButton name="corner-up-left" label={t('Reply')} onPress={onReply} disabled={!single} size={36} iconSize={17} />
      <IconButton name="copy" label={t('Copy')} onPress={onCopy} size={36} iconSize={17} />
      <IconButton name="corner-up-right" label={t('Forward')} onPress={onForward} size={36} iconSize={17} />
      <IconButton name="bookmark" label={t('Saved Messages')} onPress={onSave} disabled={!single} size={36} iconSize={17} />
      <Tooltip label={t('Pin')}>
        <Pressable
          onPress={onPin}
          disabled={!single}
          accessibilityRole="button"
          accessibilityLabel={t('Pin')}
          style={({ hovered, pressed }: any) => ({
            width: 36,
            height: 36,
            borderRadius: 18,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: single ? 1 : 0.4,
            backgroundColor: hovered || pressed ? colors.surfaceHigh : 'transparent',
          })}>
          <PushPin size={17} color={colors.text} />
        </Pressable>
      </Tooltip>
      <IconButton name="trash-2" label={t('Delete')} onPress={onDelete} disabled={!canDelete} color={colors.danger} size={36} iconSize={17} style={{ opacity: canDelete ? 1 : 0.4 }} />
    </View>
  );
}

/** Banner under the header for the conversation's pinned message: click to jump, X to unpin. */
function PinnedBanner({
  attached,
  message,
  conversation,
  position,
  onOpen,
  onUnpin,
}: {
  attached?: boolean;
  message: Message;
  conversation: Conversation;
  /**
   * Which pinned message is shown (0 = newest) and its total.
   * The list is in chat order, so the newest pin is the last item.
   */
  position: { index: number; total: number } | null;
  onOpen: () => void;
  onUnpin: () => void;
}) {
  const sender = chatStore.memberName(conversation.id, message.senderId);
  const glass = !attached && isGlass();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingStart: 16,
        paddingEnd: 10,
        paddingVertical: 8,
        ...(attached
          ? {
              borderTopWidth: 1,
              borderTopColor: colors.hairline,
            }
          : glass
            ? {
                marginHorizontal: 16,
                marginTop: 8,
                borderRadius: radius.xl,
                backgroundColor: colors.panel,
                ...material('float'),
                borderWidth: 1,
                borderColor: colors.border,
              }
            : {
                backgroundColor: colors.panel,
                ...material('chrome'),
                borderBottomWidth: 1,
                borderBottomColor: colors.surfaceHigh,
                borderStartWidth: 3,
                borderStartColor: colors.amber,
              }),
      }}>
      <Pressable
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={t('Pinned message')}
        style={({ hovered }: any) => ({ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 3, opacity: hovered ? 0.85 : 1 })}>
        {position ? (
          // One bar per pin (up to 4), the shown one lit, like Telegram.
          <View style={{ gap: 2, alignSelf: 'stretch', justifyContent: 'center' }}>
            {Array.from({ length: Math.min(position.total, 4) }).map((_, i) => (
              <View
                key={i}
                style={{ width: 3, flex: 1, maxHeight: 10, borderRadius: 2, backgroundColor: colors.amberText, opacity: i === Math.min(position.index, 3) ? 1 : 0.3 }}
              />
            ))}
          </View>
        ) : (
          <PushPin size={16} color={colors.amberText} />
        )}
        {/* A pinned photo or video shows its picture, like a reply quote (Telegram). */}
        <ReplyThumb attachment={message.attachment} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <T variant="labelSm" color={colors.amberText}>
            {position ? t('Pinned message {n} of {total}', { n: num(position.total - position.index), total: num(position.total) }) : t('Pinned message')}
          </T>
          <T variant="bodySm" color={colors.text} numberOfLines={1}>
            {`${sender}: ${replyText(message)}`}
          </T>
        </View>
      </Pressable>
      <Tooltip label={t('Unpin')} style={{ alignSelf: 'center' }}>
        <IconButton name="x" label={t('Unpin')} onPress={onUnpin} size={30} iconSize={15} color={colors.amberText} />
      </Tooltip>
    </View>
  );
}

/** In-conversation message search with debounced server queries and a results list. */
function SearchPanel({
  conversationId,
  floating,
  column,
  onClose,
  onSelect,
}: {
  conversationId: string;
  /** Liquid Glass: a glass field floating over the thread, as wide as the pinned message above it. */
  floating?: boolean;
  /** Telegram: the floating header's side inset and widest column, so the field lines up under it. */
  column?: { pad: number; max?: number };
  onClose: () => void;
  onSelect: (message: Message) => void;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Message[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef(0);

  const changeQuery = (value: string) => {
    setQuery(value);
    const hasQuery = value.trim().length > 0;
    setLoading(hasQuery);
    if (!hasQuery) {
      setResults([]);
      setSearched(false);
      setError('');
    }
  };

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) return;
    // Debounce so the server isn't queried on every keystroke.
    const timer = setTimeout(() => {
      const current = ++requestId.current;
      chatStore
        .searchMessages(conversationId, trimmed)
        .then((list) => {
          if (current !== requestId.current) return;
          setResults(list);
          setSearched(true);
          setError('');
        })
        .catch((e) => {
          if (current !== requestId.current) return;
          setResults([]);
          setSearched(true);
          setError(e instanceof Error ? e.message : t('Could not search messages'));
        })
        .finally(() => {
          if (current === requestId.current) setLoading(false);
        });
    }, 300);
    return () => clearTimeout(timer);
  }, [query, conversationId]);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  // The field is a bar of its own, the X inside it: floating glass over the thread in Liquid Glass,
  // otherwise a full-width strip under the header like the pinned message (Flock Issues).
  const glassBox = {
    backgroundColor: colors.panel,
    ...material('float'),
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
  };
  const found = !!error || (searched && !loading) || results.length > 0;
  return (
    <View
      pointerEvents="box-none"
      style={
        floating
          ? { paddingHorizontal: column?.pad ?? 16, paddingTop: 8, gap: 8, alignItems: 'center' }
          : { backgroundColor: colors.canvas, borderBottomWidth: 1, borderBottomColor: colors.surfaceHigh }
      }>
      <SearchBar
        value={query}
        onChangeText={changeQuery}
        placeholder={t('Search in this conversation')}
        autoFocus
        onEscape={onClose}
        onClose={onClose}
        right={loading ? <ActivityIndicator color={colors.amberText} size="small" /> : undefined}
        style={
          floating
            ? { ...glassBox, height: 48, paddingHorizontal: 16, width: '100%', maxWidth: column?.max }
            : { height: 48, paddingHorizontal: 16, borderRadius: 0, borderWidth: 0, backgroundColor: colors.panel }
        }
      />
      {found && (
      <View style={floating ? { ...glassBox, padding: 8, gap: 8, width: '100%', maxWidth: column?.max } : { paddingHorizontal: 16, paddingVertical: 10, gap: 8, borderTopWidth: 1, borderTopColor: colors.surfaceHigh }}>
      {!!error && (
        <T variant="bodySm" color={colors.danger}>
          {error}
        </T>
      )}
      {searched && !loading && !error && results.length === 0 && (
        <T variant="bodySm" color={colors.textMuted} style={{ textAlign: 'center', paddingVertical: 12 }}>
          {t('No messages found.')}
        </T>
      )}
      {results.length > 0 && (
        <FlatList
          data={results}
          keyExtractor={(message) => message.id}
          style={{ maxHeight: 260 }}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => (
            <Pressable
              onPress={() => onSelect(item)}
              accessibilityRole="button"
              accessibilityLabel={t('Go to message')}
              style={({ hovered, pressed }: any) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                paddingHorizontal: 10,
                paddingVertical: 8,
                borderRadius: radius.md,
                backgroundColor: pressed ? colors.surfaceHighest : hovered ? colors.surfaceHigh : 'transparent',
              })}>
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <T variant="labelLg" numberOfLines={1} style={{ flexShrink: 1 }}>
                    {chatStore.memberName(conversationId, item.senderId)}
                  </T>
                  <T variant="bodySm" color={colors.textMuted}>
                    {dayAndTime(item.createdAt)}
                  </T>
                </View>
                <T variant="body" color={colors.textMuted} numberOfLines={2}>
                  {item.kind === 'file' ? `📎 ${item.attachment?.name ?? item.body}` : item.body}
                </T>
              </View>
              <Icon name="chevron-right" size={14} color={colors.textDim} />
            </Pressable>
          )}
        />
      )}
      </View>
      )}
    </View>
  );
}

/** The server's upload limits (the admin sets them in App settings), asked once. */
type UploadLimits = { mb: number; files: number };
let uploadLimits: Promise<UploadLimits> | null = null;
function serverUploadLimits() {
  uploadLimits ??= api.health().then(
    (h) => ({ mb: h.maxUploadMb ?? 100, files: h.maxUploadFiles ?? 10 }),
    () => {
      uploadLimits = null;
      return { mb: 100, files: 10 };
    },
  );
  return uploadLimits;
}
const uploadLimitMb = () => serverUploadLimits().then((l) => l.mb);

// ---------- header ----------

function useStatusLine(conversation: Conversation) {
  const { user } = useAuth();
  const typing = useTyping(conversation.id);
  const others = conversation.members.filter((m) => m.id !== user?.id);
  if (conversation.isSaved) return { text: t('Notes and messages saved for yourself'), color: colors.textMuted, dot: false, typing: false };
  if (typing.length) {
    if (conversation.type === 'direct') return { text: t('typing…').replace(/…$/, ''), color: colors.amber, dot: false, typing: true };
    const names = typing.map((id) => others.find((o) => o.id === id)?.displayName.split(' ')[0]).filter(Boolean);
    return { text: t('{names} typing…', { names: names.join('، ') }).replace(/…$/, ''), color: colors.amber, dot: false, typing: true };
  }
  if (conversation.type === 'direct') {
    // A block hides presence both ways: no "Active now" and no last seen, whichever side blocked.
    if (conversation.blocked || conversation.blockedByPeer) return { text: '', color: colors.textMuted, dot: false, typing: false };
    const peer = others[0];
    return { text: lastSeenLabel(!!peer?.online, peer?.lastSeen ?? null), color: peer?.online ? colors.teal : colors.textMuted, dot: false, typing: false };
  }
  const online = others.filter((o) => o.online).length;
  return {
    text:
      (conversation.type === 'channel'
        ? t('{n} subscribers', { n: num(conversation.memberCount ?? conversation.members.length) })
        : t('{n} members', { n: num(conversation.memberCount ?? conversation.members.length) })) +
      (online ? ` · ${t('{n} online', { n: num(online) })}` : ''),
    color: colors.textMuted,
    dot: online > 0,
    typing: false,
  };
}

function ThreadHeader({
  conversation,
  desktop,
  onBack,
  detailsOpen,
  onToggleDetails,
  searchOpen,
  onToggleSearch,
  pinnedBanner,
}: {
  conversation: Conversation;
  desktop: boolean;
  onBack?: () => void;
  detailsOpen?: boolean;
  onToggleDetails?: () => void;
  searchOpen?: boolean;
  onToggleSearch?: () => void;
  pinnedBanner?: ReactNode;
}) {
  const { user } = useAuth();
  const { startCall } = useCalls();
  const insets = useSafeAreaInsets();
  const status = useStatusLine(conversation);
  const flat = chatSkin().chrome === 'flat';
  const peer = conversation.members.find((m) => m.id !== user?.id);
  const pill = conversation.isSaved ? undefined : conversation.type === 'group' ? t('GROUP') : conversation.type === 'channel' ? t('CHANNEL') : peer?.title?.toUpperCase();
  const title = conversation.isSaved ? t('Saved Messages') : conversation.name;
  const actionSize = desktop ? 40 : 38;
  const actionRounded = flat ? 'pill' : 'lg';

  const headerRow = (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: desktop ? 12 : 10,
        paddingTop: flat ? (desktop ? 8 : 8) : desktop ? 14 : insets.top + 8,
        paddingBottom: flat ? 8 : 14,
        paddingHorizontal: flat ? (desktop ? 16 : 12) : desktop ? 24 : 10,
      }}>
      {onBack && <IconButton name="arrow-left" label={t('Back')} onPress={onBack} size={actionSize} iconSize={22} rounded={actionRounded} />}
      <Pressable
        onPress={onToggleDetails ?? (conversation.isSaved ? undefined : () => router.push(`/info/${conversation.id}`))}
        accessibilityLabel={conversation.type === 'group' ? t('Group Info') : conversation.type === 'channel' ? t('Channel Info') : t('Contact Info')}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1, minWidth: 0 }}>
        <ConversationAvatar conversation={conversation} meId={user?.id} size={desktop ? 46 : 42} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            {!!conversation.secret && <Icon name="lock" size={desktop ? 18 : 15} color={colors.teal} />}
            <T variant="headlineSm" numberOfLines={1} style={{ fontSize: desktop ? 21 : 17, flexShrink: 1 }}>
              {title}
            </T>
            {/* The name gives way first: "G…" says nothing, a short "GROUP" always fits. Long contact titles stay capped. */}
            {desktop && !!pill && (
              <View style={{ flexShrink: 0, maxWidth: '45%', backgroundColor: colors.tealTint, borderRadius: radius.sm, paddingHorizontal: 8, paddingVertical: 2 }}>
                <T variant="labelSm" color={colors.teal} numberOfLines={1}>
                  {pill}
                </T>
              </View>
            )}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {status.dot && <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.online }} />}
            <T variant="body" color={status.color} numberOfLines={1} style={{ flexShrink: 1 }}>
              {status.text}
              {!status.typing && desktop && peer && conversation.type === 'direct' ? `  ·  @${peer.username}` : ''}
            </T>
            {status.typing && <TypingDots size={3.5} color={status.color} />}
          </View>
        </View>
      </Pressable>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        {onToggleSearch && (
          <Tooltip label={t('Search in conversation')} side="bottom" style={{ alignSelf: 'center' }}>
            <IconButton
              name="search"
              label={t('Search in conversation')}
              onPress={onToggleSearch}
              size={actionSize}
              iconSize={19}
              rounded={actionRounded}
              bg={searchOpen ? colors.surfaceHigh : 'transparent'}
            />
          </Tooltip>
        )}
        {/* One call button: it starts a voice call; the camera is switched on from inside the call. */}
        {!conversation.isSaved && conversation.type !== 'channel' && !conversation.blocked && (
          <Tooltip label={t('Call')} side="bottom" style={{ alignSelf: 'center' }}>
            <IconButton name="phone" label={t('Call')} onPress={() => startCall(conversation, false)} size={actionSize} iconSize={19} rounded={actionRounded} />
          </Tooltip>
        )}
        {onToggleDetails && desktop && (
          <Tooltip label={t('Toggle details')} side="bottom" style={{ alignSelf: 'center' }}>
            <IconButton
              name="sidebar"
              label={t('Toggle details')}
              onPress={onToggleDetails}
              bg={detailsOpen ? colors.surfaceHigh : colors.surface}
              rounded={actionRounded}
              size={actionSize}
              iconSize={19}
            />
          </Tooltip>
        )}
      </View>
    </View>
  );

  // Telegram: floating rounded bar on both desktop (centered column) and mobile (inset pill over thread);
  // pinned banner unites smoothly inside the same rounded card.
  if (flat) {
    return (
      <View style={{ paddingHorizontal: desktop ? 16 : 10, paddingTop: desktop ? 10 : insets.top + 8, alignItems: 'center' }}>
        <View
          style={{
            width: '100%',
            maxWidth: desktop ? TG_COLUMN : undefined,
            backgroundColor: colors.surface,
            ...material('chrome'),
            borderRadius: radius.xl,
            overflow: 'hidden',
            ...(Platform.OS === 'web' ? ({ boxShadow: '0 1px 6px -1px rgba(0, 0, 0, 0.22)' } as object) : { elevation: 3 }),
          }}>
          {headerRow}
          {pinnedBanner}
        </View>
      </View>
    );
  }

  return (
    <View
      style={{
        backgroundColor: desktop ? colors.canvas : colors.bar,
        ...material('chrome'),
        borderBottomWidth: 1,
        borderBottomColor: colors.surfaceHigh,
      }}>
      {headerRow}
    </View>
  );
}

/** Secret chats: where this chat stands on this device, and accepting it here. */
function SecretBanner({ conversation, desktop }: { conversation: Conversation; desktop?: boolean }) {
  const { user } = useAuth();
  const status = useSecretStatus(conversation, user?.id);
  const device = useDevice();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [codeOpen, setCodeOpen] = useState(false);
  const name = conversation.members.find((m) => m.id !== user?.id)?.displayName ?? t('Someone');
  if (!status || !user) return null;

  const accept = async () => {
    setBusy(true);
    setError('');
    try {
      const mine = await ensureDevice(user.id);
      chatStore.upsertConversation(await api.acceptSecret(conversation.id, mine.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const text =
    status.state === 'ready'
      ? t('End-to-end encrypted. Only this device and {name}’s device can read these messages.', { name })
      : status.state === 'waiting'
        ? t('Waiting for {name} to accept on one of their devices. You can write once they do.', { name })
        : status.state === 'invite'
          ? t('{name} started a secret chat with you. It will be readable only on the device you accept it on.', { name })
          : t('This secret chat lives on another device. Open it there to read and write.');

  const floating = floatsPanes();
  const box = (
    <View
      style={{
        gap: 8,
        paddingHorizontal: 16,
        paddingVertical: 10,
        backgroundColor: colors.tealTint,
        ...(floating
          ? {
              width: '100%',
              maxWidth: desktop ? (isTelegram() ? TG_COLUMN : 900) : undefined,
              borderRadius: radius.xl,
              borderWidth: 1,
              borderColor: colors.border,
              ...material('float'),
            }
          : { borderBottomWidth: 1, borderBottomColor: colors.surfaceHigh }),
      }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Icon name={status.state === 'ready' ? 'lock' : status.state === 'elsewhere' ? 'smartphone' : 'clock'} size={16} color={colors.teal} />
        <T variant="bodySm" style={{ flex: 1 }}>
          {text}
        </T>
        {status.state === 'ready' && (
          <Pressable onPress={() => setCodeOpen((v) => !v)} hitSlop={6}>
            <T variant="label" color={colors.teal}>
              {codeOpen ? t('Hide emojis') : t('Compare emojis')}
            </T>
          </Pressable>
        )}
        {status.state === 'invite' && <Button title={t('Accept on this device')} icon="check" size="sm" loading={busy} onPress={() => void accept()} />}
      </View>
      {codeOpen && status.state === 'ready' && device && (
        <View style={{ gap: 6 }}>
          {/* One row of ten on a wide screen, two rows of five on a phone; always in the same order (left
              to right, also in Persian) so both devices read them alike. */}
          <View
            style={{
              alignSelf: 'flex-start',
              gap: 2,
              backgroundColor: colors.surface,
              borderRadius: radius.lg,
              paddingHorizontal: 12,
              paddingVertical: 6,
              borderWidth: 1,
              borderColor: colors.border,
              direction: 'ltr',
            }}>
            {(desktop ? [0] : [0, 5]).map((start) => (
              <View key={start} style={{ flexDirection: 'row', gap: 10 }}>
                {safetyEmojis(device.publicKey, status.peerKey)
                  .slice(start, start + (desktop ? 10 : 5))
                  .map((emoji, i) => (
                    <T key={i} style={{ fontSize: 24, lineHeight: 32 }}>
                      {emoji}
                    </T>
                  ))}
              </View>
            ))}
          </View>
          <T variant="bodySm" color={colors.textMuted}>
            {t('Compare these emojis with {name} (in person or on a call). If they are the same on both devices, nobody is in the middle.', { name })}
          </T>
        </View>
      )}
      {!!error && (
        <T variant="bodySm" color={colors.danger}>
          {error}
        </T>
      )}
    </View>
  );
  if (floating) return <View style={{ paddingHorizontal: desktop ? 16 : 10, paddingTop: 8, alignItems: 'center' }}>{box}</View>;
  return box;
}

/** A call is running in this conversation and this device isn't in it: offer to join. */
function JoinCallBanner({ conversation, desktop }: { conversation: Conversation; desktop?: boolean }) {
  const { call, joinCall } = useCalls();
  const running = useChat((s) => s.activeCalls[conversation.id]);
  if (!running?.participants.length || call.callId === running.callId) return null;
  const names = running.participants
    .map((id) => conversation.members.find((m) => m.id === id)?.displayName)
    .filter(Boolean)
    .slice(0, 3)
    .join(isRTL() ? '، ' : ', ');
  const floating = floatsPanes();
  const card = (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 10,
        backgroundColor: 'rgba(52, 211, 153, 0.14)',
        ...(floating
          ? {
              width: '100%',
              maxWidth: desktop ? (isTelegram() ? TG_COLUMN : 900) : undefined,
              borderRadius: radius.xl,
              borderWidth: 1,
              borderColor: 'rgba(52, 211, 153, 0.28)',
              ...material('float'),
            }
          : { borderBottomWidth: 1, borderBottomColor: colors.surfaceHigh }),
      }}>
      <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: 'rgba(52, 211, 153, 0.18)', alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={running.video ? 'video' : 'phone'} size={16} color={colors.online} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <T variant="labelLg">{t('Call in progress')}</T>
        <T variant="bodySm" color={colors.textMuted} numberOfLines={1}>
          {t('{n} in call', { n: num(running.participants.length) })}
          {names ? ` · ${names}` : ''}
        </T>
      </View>
      <Button
        title={t('Join')}
        icon="phone-call"
        size="sm"
        disabled={call.phase !== 'idle'}
        onPress={() => joinCall(conversation.id)}
      />
    </View>
  );
  if (floating) return <View style={{ paddingHorizontal: desktop ? 16 : 10, paddingTop: 8, alignItems: 'center' }}>{card}</View>;
  return card;
}

// ---------- messages ----------

/**
 * Centered note for group events ("Maya added Leo", "Leo is now an admin"…). A "pinned" note works like
 * a call note (user request): tap it to go to the pinned message; right-click or long-press it to
 * reply, react or delete.
 */
function SystemNote({
  message,
  meId,
  menuOpen,
  onOpenMenu,
  onJumpTo,
}: {
  message: Message;
  meId: string | undefined;
  menuOpen: boolean;
  onOpenMenu: (point: { x: number; y: number }) => void;
  onJumpTo: (id: string) => void;
}) {
  const pinRef = pinNoteRef(message.body);
  const text = (
    <T variant="bodySm" color={colors.textMuted} style={{ textAlign: 'center' }}>
      {systemText(message.body)}
    </T>
  );
  if (pinRef === null)
    return (
      <View {...noteId(message.id)} style={{ alignItems: 'center', marginVertical: 8, paddingHorizontal: 24 }}>
        <View style={{ backgroundColor: colors.surface, borderRadius: radius.pill, paddingHorizontal: 14, paddingVertical: 6, ...material('lens') }}>{text}</View>
      </View>
    );
  const openAtPointer = (event: any) => {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    onOpenMenu({ x: event?.clientX ?? 24, y: event?.clientY ?? 120 });
  };
  const openAtTouch = (event: any) => onOpenMenu({ x: event?.nativeEvent?.pageX ?? 24, y: event?.nativeEvent?.pageY ?? 120 });
  return (
    <View {...noteId(message.id)} style={{ alignItems: 'center', marginVertical: 8, paddingHorizontal: 24 }}>
      {/* The tooltip's box starts at the leading edge by default; a pin note sits in the middle like a call (user report). */}
      <Tooltip label={t('Show the pinned message')} style={{ alignSelf: 'center' }}>
        <Pressable
          onPress={() => pinRef && onJumpTo(pinRef)}
          onLongPress={openAtTouch}
          delayLongPress={350}
          accessibilityRole="button"
          accessibilityLabel={t('Show the pinned message')}
          {...(Platform.OS === 'web' ? ({ onContextMenu: openAtPointer } as object) : {})}
          style={({ hovered }: any) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            backgroundColor: hovered ? colors.surfaceHigh : colors.surface,
            borderRadius: radius.pill,
            borderWidth: 1,
            borderColor: menuOpen ? colors.amber : 'transparent',
            paddingHorizontal: 14,
            paddingVertical: 6,
          })}>
          <PushPin size={13} color={colors.textMuted} />
          {text}
        </Pressable>
      </Tooltip>
      <ReactionChips message={message} mine={false} meId={meId} center />
    </View>
  );
}

/**
 * A finished call, as a compact centered row: icon, what kind of call it was, and how it ended.
 * It opens the same message menu as a bubble (reply, react, delete), so a call log can be answered
 * or cleared from the chat instead of sitting there for good (user request).
 */
function CallNote({
  message,
  meId,
  menuOpen,
  onOpenMenu,
}: {
  message: Message;
  meId: string | undefined;
  menuOpen: boolean;
  onOpenMenu: (point: { x: number; y: number }) => void;
}) {
  const line = callLine(message.call ?? parseCallLog(message, meId));
  const tone = line.missed ? colors.danger : colors.textMuted;
  const openAtPointer = (event: any) => {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    onOpenMenu({ x: event?.clientX ?? 24, y: event?.clientY ?? 120 });
  };
  const openAtTouch = (event: any) =>
    onOpenMenu({ x: event?.nativeEvent?.pageX ?? 24, y: event?.nativeEvent?.pageY ?? 120 });
  return (
    <View {...noteId(message.id)} style={{ alignItems: 'center', marginVertical: 8, paddingHorizontal: 24 }}>
      <Pressable
        onLongPress={openAtTouch}
        delayLongPress={350}
        accessibilityRole="button"
        accessibilityLabel={t('Message actions')}
        {...(Platform.OS === 'web' ? ({ onContextMenu: openAtPointer } as object) : {})}
        style={({ hovered }: any) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          backgroundColor: hovered ? colors.surfaceHigh : colors.surface,
          borderRadius: radius.pill,
          borderWidth: 1,
          borderColor: menuOpen ? colors.amber : 'transparent',
          paddingHorizontal: 14,
          paddingVertical: 7,
        })}>
        <Icon name={line.icon} size={15} color={line.missed ? colors.danger : colors.teal} />
        <T variant="bodySm" color={line.missed ? colors.danger : colors.text}>
          {line.title}
        </T>
        {!!line.sub && (
          <T variant="bodySm" color={tone}>
            {`· ${line.sub}`}
          </T>
        )}
        <T variant="bodySm" color={colors.textDim}>
          {clock(message.createdAt)}
        </T>
      </Pressable>
      <ReactionChips message={message} mine={false} meId={meId} center />
    </View>
  );
}

/**
 * Telegram's bubble tail: a curved spur at the bubble's bottom corner on the sender's side, in the
 * bubble's own color. Drawn pointing right and mirrored for the other side (and for Persian).
 */
function BubbleTail({ color, mine }: { color: string; mine: boolean }) {
  const flip = mine === isRTL();
  return (
    <View
      pointerEvents="none"
      style={[
        { position: 'absolute', bottom: 0, width: 9, height: 14 },
        mine ? { end: -8 } : { start: -8 },
        flip ? { transform: [{ scaleX: -1 }] } : null,
      ]}>
      <Svg width={9} height={14} viewBox="0 0 9 14">
        <Path d="M0 0 C0 6.5 1.8 11 9 14 L0 14 Z" fill={color} />
      </Svg>
    </View>
  );
}

function DayDivider({ label, desktop }: { label: string; desktop: boolean }) {
  // Flock: a card pill with a clock on phones and rules on desktop. A flat-chrome theme uses
  // Telegram's service pill: translucent over the wallpaper, white text, no clock, no rules.
  const flat = chatSkin().chrome === 'flat';
  // Telegram Web's service pill takes a tint of the wallpaper behind it: grey by night, green by day.
  const service = getThemeMode() === 'dark' ? 'rgba(55, 55, 55, 0.75)' : 'rgba(74, 110, 62, 0.42)';
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: flat ? 12 : 18 }}>
      {desktop && !flat && <View style={{ flex: 1, height: 1, backgroundColor: colors.surfaceHigh }} />}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          backgroundColor: flat ? service : colors.surface,
          borderRadius: radius.pill,
          paddingHorizontal: flat ? 10 : 14,
          paddingVertical: flat ? 4 : 5,
          marginHorizontal: flat || !desktop ? 'auto' : 0,
        }}>
        {!desktop && !flat && <Icon name="clock" size={13} color={colors.textMuted} />}
        <T
          variant="label"
          color={flat ? '#FFFFFF' : colors.textMuted}
          style={{ textTransform: desktop && !flat ? 'uppercase' : 'none', letterSpacing: desktop && !flat ? 1.2 : 0.2 }}>
          {label}
        </T>
      </View>
      {desktop && !flat && <View style={{ flex: 1, height: 1, backgroundColor: colors.surfaceHigh }} />}
    </View>
  );
}

/** The emoji chips under or inside a message: tapping one toggles my own reaction. */
function ReactionChips({ message, mine, meId, center, insideBubble }: { message: Message; mine: boolean; meId?: string; center?: boolean; insideBubble?: boolean }) {
  const reactions = (message.reactions ?? []).filter((reaction) => reaction.userIds.length > 0);
  if (!reactions.length) return null;
  return (
    <View
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: insideBubble ? 4 : 6,
        justifyContent: center ? 'center' : mine && !insideBubble ? 'flex-end' : 'flex-start',
        ...(center ? { alignSelf: 'center', marginTop: 6 } : insideBubble ? { marginTop: 4 } : null),
      }}>
      {reactions.map((r) => {
        const own = !!meId && r.userIds.includes(meId);
        return (
          <Pressable
            key={r.emoji}
            onPress={() => void chatStore.react(message, r.emoji)}
            accessibilityLabel={r.emoji}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 4,
              paddingHorizontal: insideBubble ? 8 : 9,
              paddingVertical: insideBubble ? 2 : 3,
              borderRadius: radius.pill,
              backgroundColor: insideBubble
                ? own
                  ? mine
                    ? colors.amberSoftFillStrong
                    : colors.amberTint
                  : mine
                    ? colors.amberSoftFill
                    : colors.surfaceHigh
                : own
                  ? colors.amberTint
                  : colors.rail,
              borderWidth: insideBubble ? 0 : 1,
              borderColor: own ? colors.amber : colors.border,
            }}>
            <T style={{ fontSize: insideBubble ? 14 : 15, lineHeight: insideBubble ? 18 : 20 }}>{r.emoji}</T>
            <T variant="label" color={insideBubble ? (own ? (mine ? colors.onAmberSoft : colors.amberText) : mine ? colors.amberSoftInk : colors.textMuted) : own ? colors.amberText : colors.textMuted}>
              {num(r.userIds.length)}
            </T>
          </Pressable>
        );
      })}
    </View>
  );
}

function Receipt({ message, conversation }: { message: Message; conversation: Conversation }) {
  if (message.failed) return <Icon name="alert-circle" size={13} color={colors.danger} />;
  if (message.pending) return <Icon name="clock" size={12} color={colors.textMuted} />;
  const read = conversation.othersReadAt >= message.createdAt;
  return <Icon name={read ? 'check-circle' : 'check'} size={13} color={read ? colors.teal : colors.textMuted} />;
}

function Bubble({
  row,
  conversation,
  mine,
  desktop,
  highlighted,
  highlightQuote,
  menuOpen,
  selected,
  selectionMode,
  onToggleSelect,
  onReply,
  onJumpTo,
  onOpenMenu,
}: {
  row: Extract<Row, { type: 'message' }>;
  conversation: Conversation;
  mine: boolean;
  desktop: boolean;
  highlighted: boolean;
  highlightQuote?: string | null;
  menuOpen: boolean;
  selected: boolean;
  selectionMode: boolean;
  onToggleSelect: () => void;
  onReply: () => void;
  /** Scrolls to another message (the one a reply quotes). */
  onJumpTo: (messageId: string, quote?: string) => void;
  onOpenMenu: (point: { x: number; y: number }) => void;
}) {
  const { message: m, first, last } = row;
  const [hovered, setHovered] = useState(false);
  const { user } = useAuth();
  const mentions = useMentions(conversation.id);
  const meId = user?.id;
  const sender = conversation.members.find((u) => u.id === m.senderId);
  // Telegram names the sender and shows an avatar only in groups; a one-to-one chat shows neither.
  const tgDirect = chatSkin().chrome === 'flat' && conversation.type !== 'group';
  const showSender = !mine && first && !tgDirect && conversation.type !== 'channel' && (conversation.type === 'group' || desktop);
  const bubbleBg = mine ? ownBubbleFill() : colors.bubble;
  const fg = mine ? colors.onAmberSoft : colors.text;
  // The theme's bubble shape: Flock's 16px cards with the speaker's corner pinched, or Telegram's
  // 12px bubbles whose last one ends in a tail toward the sender.
  const skin = chatSkin();
  const telegram = skin.chrome === 'flat';
  const r = skin.bubble;
  // The quoted part of the replied-to message, or the whole of it as one readable line.
  const replyLine = m.replyTo ? (m.replyTo.quote ?? replyText(m.replyTo)) : '';
  // A photo or video fills its bubble: only the bubble's thin edge shows around it (no padding).
  const framedMedia =
    m.kind === 'file' && !!m.attachment && !m.attachment.expired && !!m.attachment.url && /^(image|video)\//.test(m.attachment.mimeType);
  // Each corner of the bubble: the speaker's corner pinched, and a grouped bubble's joined corners small.
  const corners = telegram
    ? {
        borderTopStartRadius: !mine && !first ? skin.bubbleGrouped : r,
        borderBottomStartRadius: !mine ? (last ? skin.bubbleCorner : skin.bubbleGrouped) : r,
        borderTopEndRadius: mine && !first ? skin.bubbleGrouped : r,
        borderBottomEndRadius: mine ? (last ? skin.bubbleCorner : skin.bubbleGrouped) : r,
      }
    : {
        borderBottomStartRadius: !mine ? skin.bubbleCorner : r,
        borderTopStartRadius: !mine && !first ? skin.bubbleGrouped : r,
        borderBottomEndRadius: mine ? skin.bubbleCorner : r,
        borderTopEndRadius: mine && !first ? skin.bubbleGrouped : r,
      };
  // A photo or video follows those corners from just inside the bubble's edge, so no corner of the
  // bubble's colour shows past the picture (Flock Issues). Under a quote or a "forwarded" line its
  // top corners are nearly square.
  const edge = telegram ? 0 : 1.5;
  const inner = (c: number) => Math.max(0, c - edge);
  const headed = !!m.replyTo || !!m.forwardedFrom;
  const mediaCorners = {
    topStart: headed ? 4 : inner(corners.borderTopStartRadius),
    topEnd: headed ? 4 : inner(corners.borderTopEndRadius),
    bottomStart: inner(corners.borderBottomStartRadius),
    bottomEnd: inner(corners.borderBottomEndRadius),
  };
  // Pending messages don't exist on the server yet; a failed one has a small menu of its own
  // (copy its text, or cancel the send).
  const canAct = !m.pending && !m.failed;
  const menuable = canAct || !!m.failed;
  const web = Platform.OS === 'web';
  const editedAt = m.editedAt;
  const isPinned = !!m.pinnedAt;

  // Phones: swipe left on a message bubble to reply (Telegram style).
  const [swipeX] = useState(() => new Animated.Value(0));
  const [swipeReply] = useState(() => {
    let latest = { canSwipe: !desktop && canAct && !selectionMode, onReply };
    const responder = PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_e, g) =>
        latest.canSwipe && g.dx < -14 && Math.abs(g.dx) > Math.abs(g.dy) * 1.8,
      onPanResponderMove: (_e, g) => {
        swipeX.setValue(Math.max(-68, Math.min(0, g.dx)));
      },
      onPanResponderRelease: (_e, g) => {
        if (latest.canSwipe && (g.dx <= -44 || g.vx <= -0.45)) latest.onReply();
        Animated.spring(swipeX, { toValue: 0, useNativeDriver: false, tension: 210, friction: 22 }).start();
      },
      onPanResponderTerminate: () => {
        Animated.spring(swipeX, { toValue: 0, useNativeDriver: false, tension: 210, friction: 22 }).start();
      },
    });
    return {
      responder,
      setLatest: (next: typeof latest) => {
        latest = next;
      },
    };
  });
  useEffect(() => {
    swipeReply.setLatest({ canSwipe: !desktop && canAct && !selectionMode, onReply });
  }, [swipeReply, desktop, canAct, selectionMode, onReply]);

  const openAtPointer = (event: any) => {
    if (!menuable) return;
    event?.preventDefault?.();
    event?.stopPropagation?.();
    onOpenMenu({ x: event?.clientX ?? event?.nativeEvent?.pageX ?? 0, y: event?.clientY ?? event?.nativeEvent?.pageY ?? 0 });
  };
  // On the phone, tapping the empty space beside a bubble opens the same menu.
  const openAtTouch = (event: any) => {
    if (!menuable || selectionMode) return;
    onOpenMenu({
      x: event?.clientX ?? event?.nativeEvent?.pageX ?? event?.nativeEvent?.locationX ?? 24,
      y: event?.clientY ?? event?.nativeEvent?.pageY ?? event?.nativeEvent?.locationY ?? 120,
    });
  };
  // Long-press enters selection mode; afterwards a tap toggles the message in/out.
  const toggleSelection = () => {
    if (canAct) onToggleSelect();
  };
  // The hover "more" button anchors the menu at its own press point.
  const openFromButton = (event: any) => {
    if (!menuable) return;
    onOpenMenu({ x: event?.nativeEvent?.pageX ?? event?.clientX ?? 24, y: event?.nativeEvent?.pageY ?? event?.clientY ?? 120 });
  };

  // Hover actions are only Reply and "more"; the more button opens the same menu as right-click.
  const hoverButton = (icon: IconName, label: string, onPress: (event: any) => void) => (
    <Tooltip key={icon} label={label}>
      <Pressable
        onPress={onPress}
        accessibilityLabel={label}
        style={({ hovered: h, pressed }: any) => ({
          width: 30,
          height: 30,
          borderRadius: 15,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: h || pressed ? colors.surfaceHighest : colors.surfaceHigh,
          opacity: hovered || menuOpen ? 1 : 0,
        })}>
        <Icon name={icon} size={15} color={colors.text} />
      </Pressable>
    </Tooltip>
  );
  // Hover actions belong to the desktop layout; phones use swipe-left to reply and long-press selection instead.
  // Align to bottom of bubble so tall text/media bubbles keep Reply & More handy next to the cursor line.
  const hoverControls = web && desktop && menuable && !selectionMode && (
    <View style={{ flexDirection: 'row', alignSelf: 'flex-end', marginBottom: 4, gap: 4 }}>
      {canAct && hoverButton('corner-up-left', t('Reply'), onReply)}
      {hoverButton('more-horizontal', t('Message actions'), openFromButton)}
    </View>
  );
  // Long-press on a phone: pick the message for multi-select, or open a failed one's menu.
  const longPress = selectionMode && canAct ? toggleSelection : !web || !desktop ? (m.failed ? openAtTouch : canAct ? toggleSelection : undefined) : undefined;
  // Time, pin, edited mark and ticks. Flock draws them under the bubble; a theme can put them inside
  // it, on the bubble's bottom end (Telegram), where its own text and tick colors are readable.
  const metaColor = skin.metaInBubble ? (mine ? colors.amberSoftMuted : colors.textMuted) : colors.textMuted;
  const meta = (
    <>
      {isPinned && <PushPin size={11} color={metaColor} />}
      <T variant="bodySm" color={m.failed ? colors.danger : metaColor} style={{ fontVariant: ['tabular-nums'] }}>
        {m.failed ? t('Not sent · tap to retry') : clock(m.createdAt)}
      </T>
      {!!editedAt && !m.failed && (
        <T variant="bodySm" color={skin.metaInBubble ? metaColor : colors.textDim}>
          {t('Edited')}
        </T>
      )}
      {mine && !conversation.isSaved && <Receipt message={m} conversation={conversation} />}
    </>
  );
  // Telegram: the last bubble of a run grows a tail at its bottom corner toward the sender (including media bubbles).
  const tail = skin.tail && last;
  const swipeHintOpacity = swipeX.interpolate({ inputRange: [-44, -12, 0], outputRange: [1, 0.35, 0], extrapolate: 'clamp' });
  const hasAvatarCol = !mine && !tgDirect;

  return (
    <Pressable
      {...(web ? ({ dataSet: { messageId: m.id }, onPointerEnter: () => setHovered(true), onPointerLeave: () => setHovered(false) } as object) : {})}
      // While selecting, a tap anywhere on the row picks or drops the message (not only the tick).
      onPress={selectionMode ? toggleSelection : !desktop ? openAtTouch : undefined}
      style={{
        flexDirection: 'row',
        alignItems: 'flex-end',
        gap: 10,
        // Space above as padding, not margin: picked rows next to each other join into one band.
        paddingTop: (first ? 14 : 3) + (selectionMode ? 1 : 0),
        // Rows overlap by a pixel while selecting: a photo's fractional height would otherwise leave a
        // hairline seam between two tinted rows.
        marginTop: selectionMode ? -1 : 0,
        justifyContent: mine ? 'flex-end' : 'flex-start',
        // A picked message tints its whole row edge to edge, like Telegram.
        marginHorizontal: desktop ? -32 : -14,
        paddingHorizontal: desktop ? 32 : 14,
        paddingBottom: selectionMode ? 3 : 0,
        // A message a reply, pin or search jumped to glows in the selection's tint across its row for
        // a moment, then fades (Flock Issues).
        backgroundColor: selected || highlighted ? colors.amberTint : selectionMode && hovered ? colors.surface : 'transparent',
        // No browser focus frame around a clicked row.
        ...(web
          ? ({
              outlineStyle: 'none',
              transitionProperty: 'background-color',
              transitionDuration: highlighted ? '220ms' : selected || selectionMode ? '0ms' : '1100ms',
              transitionTimingFunction: 'ease-out',
            } as object)
          : {}),
      }}>
      {selectionMode && (
        // Bottom-aligned tick beside the message so tall messages keep selection ticks reachable.
        <View
          style={{
            width: 24,
            height: 24,
            borderRadius: 12,
            alignSelf: 'flex-end',
            marginBottom: !skin.metaInBubble ? 24 : 6,
            // Always at the row's start edge; my own bubbles still sit at the other end.
            marginEnd: mine ? 'auto' : 0,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: selected ? colors.amber : 'transparent',
            borderWidth: selected ? 0 : 2,
            borderColor: colors.surfaceHighest,
          }}>
          {selected && <Icon name="check" size={15} color={colors.onAmber} />}
        </View>
      )}
      {!desktop && canAct && !selectionMode && (
        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute',
            right: 16,
            bottom: !skin.metaInBubble ? 26 : 10,
            width: 28,
            height: 28,
            borderRadius: 14,
            backgroundColor: colors.surfaceHigh,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: swipeHintOpacity,
          }}>
          <Icon name="corner-up-left" size={14} color={colors.amberText} />
        </Animated.View>
      )}
      <View style={{ maxWidth: desktop ? '76%' : '82%', alignItems: mine ? 'flex-end' : 'flex-start', gap: 6 }}>
        {showSender && (
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'baseline', paddingHorizontal: 4, paddingStart: hasAvatarCol ? 48 : 4 }}>
            <T variant="labelLg">{sender?.displayName ?? t('Someone')}</T>
          </View>
        )}
        {/* Group Avatar + HoverControls with the Bubble so Avatar always aligns to the bubble bottom even when reactions sit below. */}
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 10, maxWidth: '100%' }}>
          {hasAvatarCol && <View style={{ width: 34 }}>{last && <Avatar user={sender} size={34} showPresence={false} />}</View>}
          {mine && hoverControls}
          <Animated.View
            style={[{ flexShrink: 1 }, !desktop && { transform: [{ translateX: swipeX }] }]}
            {...(!desktop ? swipeReply.responder.panHandlers : {})}>
            <Pressable
              onPress={selectionMode ? toggleSelection : m.failed ? () => chatStore.retry(m) : !desktop ? openAtTouch : undefined}
              onLongPress={longPress}
              delayLongPress={350}
              {...(web && menuable && !selectionMode ? ({ onDoubleClick: canAct ? onReply : undefined, onContextMenu: openAtPointer } as object) : {})}
              style={[
                {
                  backgroundColor: bubbleBg,
                  // Liquid Glass: a bubble is a small pane of glass (rim and sheen, no blur: bubbles are many).
                  ...(framedMedia ? {} : material(mine ? 'pearl' : 'bubble')),
                  // The border is always there (transparent when idle) so highlighting it doesn't shift the bubble.
                  paddingHorizontal: framedMedia ? 0 : telegram ? 12 : 16,
                  paddingVertical: framedMedia ? 0 : telegram ? 7 : 11,
                  borderRadius: r,
                  ...corners,
                  opacity: m.pending ? 0.75 : 1,
                  gap: framedMedia ? 0 : telegram ? 2 : 8,
                  // Their messages are cards with a hairline edge; mine are amber. Highlighting only
                  // recolors the edge, so the bubble never shifts. Telegram's bubbles have no edge: a
                  // soft shadow lifts them off the wallpaper instead, as its client draws them.
                  borderWidth: telegram ? 0 : 1.5,
                  borderColor: menuOpen ? colors.amber : mine || telegram ? 'transparent' : colors.border,
                  ...(telegram ? { shadowColor: '#000000', shadowOpacity: 0.12, shadowRadius: 1.5, shadowOffset: { width: 0, height: 1 } } : null),
                  ...(telegram && menuOpen ? { borderWidth: 0 } : null),
                },
                web && (hovered || menuOpen) && ({ filter: 'brightness(1.06)' } as object),
              ]}>
              {m.replyTo && (
                // Tapping the quote scrolls to the original message and highlights it (like Telegram).
                <Pressable
                  onPress={selectionMode ? onToggleSelect : () => m.replyTo && onJumpTo(m.replyTo.id, m.replyTo.quote)}
                  accessibilityRole="button"
                  accessibilityLabel={t('Go to the original message')}
                  style={({ hovered }: any) => ({
                    flexDirection: 'row',
                    gap: 10,
                    backgroundColor: mine ? (hovered ? colors.amberSoftFillStrong : colors.amberSoftFill) : hovered ? colors.surfaceHighest : colors.surfaceHigh,
                    borderRadius: framedMedia ? nestedRadius(r, 6 + 1.5) : 10, // in a photo bubble it sits 6px + the 1.5px border from the corner
                    padding: 10,
                    margin: framedMedia ? 6 : 0,
                    // Over a photo or video the quote never grows past the picture (its card tops out at
                    // 320): a long quote used to widen the bubble beyond it (user report).
                    maxWidth: framedMedia ? 320 - 12 : undefined,
                  })}>
                  <View style={{ width: 3, borderRadius: 2, backgroundColor: colors.amber }} />
                  <ReplyThumb attachment={m.replyTo.attachment} />
                  <View style={{ flexShrink: 1 }}>
                    <T variant="label" color={mine ? colors.amberSoftInk : colors.amberText}>
                      {m.replyTo.senderName}
                    </T>
                    <T variant="body" color={mine ? colors.onAmberSoft : colors.textMuted} numberOfLines={2} {...({ dataSet: contentDirection(replyLine).dataSet } as object)} style={[{ fontStyle: 'italic' }, contentDirection(replyLine).style]}>
                      {m.replyTo.quote ? `“${replyLine}”` : replyLine}
                    </T>
                  </View>
                </Pressable>
              )}
              {!!m.forwardedFrom && (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, ...(framedMedia ? { paddingHorizontal: 12, paddingVertical: 7 } : {}) }}>
                  <Icon name="corner-up-right" size={13} color={mine ? colors.amberSoftInk : colors.amberText} />
                  <T variant="label" color={mine ? colors.amberSoftInk : colors.amberText} numberOfLines={1} style={{ flexShrink: 1 }}>
                    {t('Forwarded from {name}', { name: m.forwardedFrom })}
                  </T>
                </View>
              )}
              {m.kind === 'file' ? (
                <AttachmentCard message={m} mine={mine} framed={framedMedia} corners={mediaCorners} />
              ) : m.kind === 'call_invite' ? (
                <CallInviteCard message={m} mine={mine} />
              ) : (
                <LinkedText
                  variant="bodyLg"
                  color={fg}
                  linkColor={mine ? colors.amberSoftLink : colors.amberText}
                  codeBackground={mine ? colors.amberSoftFillStrong : colors.canvas}
                  codeColor={fg}
                  style={{ fontSize: 16, lineHeight: 24 }}
                  mark={highlightQuote ?? undefined}
                  markColor={colors.amberLine}
                  selectable={desktop}
                  {...mentions}>
                  {m.body}
                </LinkedText>
              )}
              {skin.metaInBubble && (
                <View style={framedMedia ? { paddingHorizontal: 10, paddingTop: 4, paddingBottom: 7 } : undefined}>
                  <ReactionChips message={m} mine={mine} meId={meId} insideBubble />
                </View>
              )}
              {/* Telegram keeps the time and ticks inside the bubble, on its bottom end. */}
              {skin.metaInBubble && (
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    alignSelf: 'flex-end',
                    gap: 4,
                    marginBottom: framedMedia ? 0 : -2,
                    ...(framedMedia ? { paddingHorizontal: 10, paddingTop: 2, paddingBottom: 7 } : null),
                  }}>
                  {meta}
                </View>
              )}
              {tail && <BubbleTail color={bubbleBg} mine={mine} />}
            </Pressable>
          </Animated.View>
          {!mine && hoverControls}
        </View>
        {!skin.metaInBubble && (
          <View style={hasAvatarCol ? { paddingStart: 44 } : undefined}>
            <ReactionChips message={m} mine={mine} meId={meId} />
          </View>
        )}
        {/* Every message shows its own time; pin/edited state lives in the same row. */}
        {!skin.metaInBubble && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 4, paddingStart: hasAvatarCol ? 48 : 4 }}>
            {meta}
          </View>
        )}
      </View>
    </Pressable>
  );
}

/**
 * An empty input follows the app's direction (the browser would pick LTR for an empty field and
 * scramble a Persian placeholder with an English name in it); once there is text, the field goes
 * back to guessing the direction from what is typed, so mixed messages still flow naturally.
 */
function emptyInputDirection(value: string) {
  if (value) return {};
  const rtl = isRTL();
  return Platform.OS === 'web'
    ? ({ dir: rtl ? 'rtl' : 'ltr' } as object)
    : ({ textAlign: rtl ? 'right' : 'left', writingDirection: rtl ? 'rtl' : 'ltr' } as object);
}

function bytesLabel(size: number) {
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(size >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  if (size >= 1024) return `${Math.ceil(size / 1024)} KB`;
  return `${size} B`;
}

function AttachmentCard({
  message,
  mine,
  framed,
  corners,
}: {
  message: Message;
  mine: boolean;
  /** The bubble frames the photo/video itself (no padding). */
  framed?: boolean;
  /** The bubble's inner corners, which a framed photo or video follows. */
  corners?: { topStart: number; topEnd: number; bottomStart: number; bottomEnd: number };
}) {
  const mentions = useMentions(message.conversationId);
  // A secret-chat file is downloaded and decrypted first; it then shows from a local URL.
  const sealedFile = useSealedUrl(message.id, message.attachment);
  const autoPhotos = useAutoDownloadPhotos();
  const autoVideos = useAutoDownloadVideos();
  const [revealed, setRevealed] = useState(false);
  const items: Attachment[] = useMemo(() => {
    if (message.attachments?.length) return message.attachments;
    if (message.attachment) return [message.attachment.sealed ? { ...message.attachment, url: sealedFile.url } : message.attachment];
    return [];
  }, [message.attachments, message.attachment, sealedFile.url]);
  const attachment = items[0] ?? null;
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const [viewIndex, setViewIndex] = useState<number | null>(null);
  // The video's own proportions (known once its first frame is read); 16:9 until then.
  const [videoRatio, setVideoRatio] = useState(16 / 9);
  if (!attachment) return <T color={mine ? colors.onAmberSoft : colors.textMuted}>{t('File unavailable')}</T>;
  if (message.secret === 'locked') return <T color={mine ? colors.onAmberSoft : colors.textMuted}>{message.body}</T>;
  if (attachment.sealed && !attachment.expired && !attachment.url)
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 200 }}>
        {sealedFile.error ? <Icon name="alert-circle" size={18} color={colors.danger} /> : <ActivityIndicator color={mine ? colors.onAmberSoft : colors.amberText} />}
        <View style={{ flex: 1, minWidth: 0 }}>
          <T variant="labelLg" color={mine ? colors.onAmberSoft : colors.text} numberOfLines={1}>{attachment.name}</T>
          <T variant="bodySm" color={sealedFile.error ? colors.danger : mine ? colors.amberSoftMuted : colors.textMuted}>
            {sealedFile.error || t('Decrypting…')}
          </T>
        </View>
      </View>
    );
  const multi = items.length > 1;
  const expired = attachment.expired || !attachment.url;
  const image = attachment.mimeType.startsWith('image/');
  const video = attachment.mimeType.startsWith('video/');
  // Photos and videos open in the viewer; the download icon still saves the file.
  const media = image || video;
  const audio = attachment.mimeType.startsWith('audio/');
  const previewableText = !media && !audio && isPreviewableText(attachment);
  const gallery: ViewerMedia[] = items
    .filter((it) => !it.expired && !!it.url && (it.mimeType.startsWith('image/') || it.mimeType.startsWith('video/') || isPreviewableText(it)))
    .map((it) => ({ url: it.url!, name: it.name, mimeType: it.mimeType }));
  // A file message's body is the caption the sender typed; with no caption the server stores the
  // file name, which isn't repeated underneath.
  const rawCaption = (message.body ?? '').trim();
  const caption = rawCaption === attachment.name.trim() ? '' : rawCaption;
  const shouldAutoLoad = mine || revealed || (image ? autoPhotos : video ? autoVideos : true);
  const download = async (target: Attachment = attachment) => {
    if (!target.url) return;
    setOpening(true);
    setError('');
    try {
      await openAttachment(target.url, target.name, target.mimeType);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Could not download file'));
    } finally {
      setOpening(false);
    }
  };
  const press = () => {
    if (media || previewableText) setViewIndex(0);
    else void download(attachment);
  };
  const open = caption || chatSkin().metaInBubble;
  const frameCorners = corners ?? { topStart: radius.lg - 1, topEnd: radius.lg - 1, bottomStart: radius.lg - 1, bottomEnd: radius.lg - 1 };
  const frameRadius = framed
    ? {
        borderTopStartRadius: frameCorners.topStart,
        borderTopEndRadius: frameCorners.topEnd,
        borderBottomStartRadius: open ? 4 : frameCorners.bottomStart,
        borderBottomEndRadius: open ? 4 : frameCorners.bottomEnd,
      }
    : { borderRadius: 12 };

  return (
    <View style={{ minWidth: 210, maxWidth: 320, gap: framed ? 0 : 8 }}>
      <MediaViewer
        media={viewIndex !== null ? (gallery[viewIndex] ?? null) : null}
        gallery={viewIndex !== null && gallery.length > 1 ? gallery : null}
        initialIndex={viewIndex ?? 0}
        onClose={() => setViewIndex(null)}
      />
      {audio && !expired && attachment.url ? (
        <VoicePlayer
          url={attachment.url}
          mine={mine}
          waveform={attachment.waveform}
          duration={attachment.duration}
          title={attachment.name || t('Voice message')}
          subtitle={chatStore.state.conversations.find((c) => c.id === message.conversationId)?.name ?? ''}
          conversationId={message.conversationId}
          messageId={message.id}
        />
      ) : multi && media && !expired ? (
        <View style={[{ overflow: 'hidden', backgroundColor: colors.surface, padding: 2, gap: 3, flexDirection: 'row', flexWrap: 'wrap' }, frameRadius]}>
          {items.map((item, idx) => {
            if (!item.url) return null;
            const itemVideo = item.mimeType.startsWith('video/');
            const fullRow = items.length % 2 === 1 && idx === 0;
            const gIdx = gallery.findIndex((g) => g.url === item.url);
            return (
              <Pressable
                key={`${item.url}-${idx}`}
                onPress={() => setViewIndex(gIdx >= 0 ? gIdx : 0)}
                accessibilityLabel={item.name}
                style={{
                  width: fullRow ? '100%' : '49%',
                  aspectRatio: fullRow ? 16 / 9 : 1,
                  borderRadius: 6,
                  overflow: 'hidden',
                  backgroundColor: colors.surfaceHigh,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}>
                {!shouldAutoLoad ? (
                  <View style={{ flex: 1, width: '100%', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
                    <Icon name={itemVideo ? 'film' : 'image'} size={20} color={colors.amberText} />
                    <T variant="bodySm" color={colors.textMuted}>{bytesLabel(item.size)}</T>
                  </View>
                ) : itemVideo ? (
                  <>
                    <VideoThumb url={item.url} size={item.size} mimeType={item.mimeType} />
                    <View pointerEvents="none" style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.18)' }} />
                    <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: colors.glass, alignItems: 'center', justifyContent: 'center' }}>
                      <Icon name="play" size={18} color={colors.text} />
                    </View>
                  </>
                ) : (
                  <Image source={attachmentSource(item.url)} style={{ width: '100%', height: '100%' }} contentFit="cover" />
                )}
              </Pressable>
            );
          })}
          {!shouldAutoLoad && (
            <Pressable
              onPress={() => setRevealed(true)}
              style={{ width: '100%', paddingVertical: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceHigh }}>
              <T variant="labelSm" color={colors.amberText}>{t('Tap to load media')}</T>
            </Pressable>
          )}
        </View>
      ) : media && !expired && attachment.url ? (
        !shouldAutoLoad ? (
          <Pressable
            onPress={() => setRevealed(true)}
            style={[{ paddingHorizontal: 14, paddingVertical: 14, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.surface }, frameRadius]}>
            <View style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: colors.surfaceHigh, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="download" size={19} color={colors.amberText} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <T variant="labelLg" color={mine ? colors.onAmberSoft : colors.text} numberOfLines={1}>
                {video ? t('Video') : t('Photo')}
              </T>
              <T variant="bodySm" color={mine ? colors.amberSoftMuted : colors.textMuted}>
                {bytesLabel(attachment.size)} · {t('Tap to load')}
              </T>
            </View>
          </Pressable>
        ) : (
          // Photos/videos: clean media frame with only the corner download icon (no filename clutter).
          <View style={[{ position: 'relative', overflow: 'hidden', backgroundColor: colors.surface }, frameRadius]}>
            <Pressable onPress={() => setViewIndex(0)} accessibilityLabel={attachment.name} style={{ width: '100%' }}>
              {image ? (
                <Image source={attachmentSource(attachment.url)} style={{ width: '100%', aspectRatio: 4 / 3, backgroundColor: colors.surface }} contentFit="cover" />
              ) : (
                <View style={{ width: '100%', aspectRatio: videoRatio, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, overflow: 'hidden' }}>
                  <VideoThumb
                    url={attachment.url}
                    size={attachment.size}
                    mimeType={attachment.mimeType}
                    onSize={(w, h) => h > 0 && setVideoRatio(Math.min(2, Math.max(0.75, w / h)))}
                  />
                  {/* A soft scrim keeps the play button readable over any frame. */}
                  <View pointerEvents="none" style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.18)' }} />
                  <View style={{ width: 54, height: 54, borderRadius: 27, backgroundColor: colors.glass, alignItems: 'center', justifyContent: 'center' }}>
                    <Icon name="play" size={22} color={colors.text} />
                  </View>
                </View>
              )}
            </Pressable>
            <View pointerEvents="box-none" style={{ position: 'absolute', top: 8, end: 8 }}>
              <Tooltip label={t('Download')}>
                <IconButton
                  name="download"
                  label={t('Download')}
                  size={30}
                  iconSize={14}
                  color={colors.text}
                  bg={colors.glass}
                  activeBg={colors.surfaceHigh}
                  disabled={opening}
                  onPress={() => void download(attachment)}
                />
              </Tooltip>
            </View>
          </View>
        )
      ) : (
        <Pressable onPress={press} disabled={expired || opening} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <View style={{ width: 42, height: 42, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: mine ? colors.amberSoftFill : colors.surface }}>
            {opening ? <ActivityIndicator color={mine ? colors.onAmberSoft : colors.amberText} /> : <Icon name={expired ? 'clock' : previewableText ? 'file-text' : image ? 'image' : video ? 'film' : 'file'} size={20} color={mine ? colors.onAmberSoft : colors.amberText} />}
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <T variant="labelLg" color={mine ? colors.onAmberSoft : colors.text} numberOfLines={2}>{attachment.name}</T>
            <T variant="bodySm" color={mine ? colors.amberSoftMuted : colors.textMuted}>
              {expired ? t('File expired') : `${bytesLabel(attachment.size)} · ${previewableText ? t('Tap to preview') : t('Original quality')}`}
            </T>
          </View>
          {!expired && (
            <IconButton
              name="download"
              label={t('Download')}
              size={36}
              iconSize={18}
              color={mine ? colors.onAmberSoft : colors.amberText}
              activeBg={mine ? colors.amberSoftFill : colors.surface}
              disabled={opening}
              onPress={() => void download(attachment)}
            />
          )}
        </Pressable>
      )}
      {!!caption && (
        <LinkedText
          variant="bodyLg"
          color={mine ? colors.onAmberSoft : colors.text}
          linkColor={mine ? colors.amberSoftLink : colors.amberText}
          codeBackground={mine ? colors.amberSoftFillStrong : colors.canvas}
          codeColor={mine ? colors.onAmberSoft : colors.text}
          style={{ fontSize: 16, lineHeight: 24, ...(framed ? { paddingHorizontal: 14, paddingTop: 8, paddingBottom: 10 } : {}) }}
          {...mentions}>
          {caption}
        </LinkedText>
      )}
      {!!error && (
        <T variant="bodySm" color={colors.danger} style={framed ? { paddingHorizontal: 14, paddingBottom: 8 } : undefined}>
          {error}
        </T>
      )}
    </View>
  );
}

function CallInviteCard({ message, mine }: { message: Message; mine: boolean }) {
  const { call, joinInvitedCall } = useCalls();
  let data: { callId?: string; title?: string; inviter?: string } = {};
  try { data = JSON.parse(message.body); } catch { /* Older malformed invite: render as ended. */ }
  const [active, setActive] = useState<boolean | null>(() => data.callId ? null : false);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let mounted = true;
    if (!data.callId) return;
    api.invitedCall(data.callId).then(() => mounted && setActive(true)).catch(() => mounted && setActive(false));
    return () => { mounted = false; };
  }, [data.callId]);

  const join = async () => {
    if (!data.callId) return;
    setJoining(true);
    setError('');
    try {
      await joinInvitedCall(data.callId);
    } catch (e) {
      setActive(false);
      setError(e instanceof Error ? e.message : t('This call has ended'));
    } finally {
      setJoining(false);
    }
  };

  return (
    <View style={{ minWidth: 230, gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <View style={{ width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: mine ? colors.amberSoftFill : colors.tealTint }}>
          <Icon name="phone-call" size={20} color={mine ? colors.onAmberSoft : colors.teal} />
        </View>
        <View style={{ flex: 1 }}>
          <T variant="labelLg" color={mine ? colors.onAmberSoft : colors.text}>{t('Group call invitation')}</T>
          <T variant="bodySm" color={mine ? colors.amberSoftMuted : colors.textMuted} numberOfLines={1}>{data.title ?? t('Group call')}</T>
        </View>
      </View>
      {active === false ? (
        <T variant="bodySm" color={mine ? colors.amberSoftMuted : colors.textMuted}>{t('This call has ended')}</T>
      ) : (
        <Button
          title={active === null ? t('Checking call…') : t('Join call')}
          icon="phone-call"
          size="sm"
          variant={mine ? 'ghost' : 'primary'}
          disabled={active !== true || call.phase !== 'idle'}
          loading={joining}
          onPress={() => void join()}
        />
      )}
      {!!error && <T variant="bodySm" color={colors.danger}>{error}</T>}
    </View>
  );
}

function EmptyThread({ conversation }: { conversation: Conversation }) {
  if (conversation.isSaved)
    return (
      <View style={{ alignItems: 'center', gap: 10, paddingVertical: 48, paddingHorizontal: 24 }}>
        <View style={{ width: 64, height: 64, borderRadius: 20, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="bookmark" size={28} color={colors.amberText} />
        </View>
        <T variant="headlineSm">{t('Saved Messages')}</T>
        <T variant="body" color={colors.textMuted} style={{ textAlign: 'center' }}>
          {t('Write notes to yourself, or save any message here with its bookmark button.')}
        </T>
      </View>
    );
  return (
    <View style={{ alignItems: 'center', gap: 10, paddingVertical: 48 }}>
      <View style={{ width: 64, height: 64, borderRadius: 20, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="message-circle" size={28} color={colors.amberText} />
      </View>
      <T variant="headlineSm">{t('Start the conversation')}</T>
      <T variant="body" color={colors.textMuted} style={{ textAlign: 'center' }}>
        {t('Say hi to {name} — messages appear here in real time.', { name: conversation.name })}
      </T>
    </View>
  );
}

function TypingIndicator({ conversation, floating, desktop }: { conversation: Conversation; floating?: boolean; desktop?: boolean }) {
  const typing = useTyping(conversation.id);
  if (!typing.length) return null;
  const names = typing.map((id) => conversation.members.find((m) => m.id === id)?.displayName.split(' ')[0]).filter(Boolean);
  const colMax = desktop ? (isTelegram() ? TG_COLUMN + 48 : 900) : undefined;
  return (
    <View style={{ width: '100%', maxWidth: colMax, alignSelf: 'center', paddingHorizontal: desktop ? 24 : 12 }}>
      <View
        style={
          floating
            ? // Over the messages: a small glass pill aligned with the conversation box edge.
              [{ flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', marginBottom: 6, paddingHorizontal: 12, paddingVertical: 5, borderRadius: radius.pill, backgroundColor: colors.panel }, material('float')]
            : { flexDirection: 'row', alignItems: 'center', gap: 8, paddingBottom: 6 }
        }>
        <TypingDots />
        <T variant="bodySm" color={colors.textMuted}>
          {t(names.length > 1 ? '{names} are typing…' : '{names} is typing…', { names: names.join(isRTL() ? '، ' : ', ') })}
        </T>
      </View>
    </View>
  );
}

// ---------- composer ----------

type StagedItem = { asset: DocumentPicker.DocumentPickerAsset; preview: string | null };

function assetPreview(asset: DocumentPicker.DocumentPickerAsset): string | null {
  const blob = (asset as { file?: Blob }).file;
  if (asset.uri?.startsWith('blob:')) return asset.uri;
  if (blob && typeof URL !== 'undefined') return URL.createObjectURL(blob);
  return asset.uri || null;
}

function Composer({
  conversation,
  desktop,
  replyTo,
  replyQuote,
  onClearReply,
  editing,
  onCancelEdit,
  onSent,
  onEditLast,
  floating,
}: {
  conversation: Conversation;
  desktop: boolean;
  /** Liquid Glass on the web: the composer floats over the messages (a glass bar they pass under). */
  floating?: boolean;
  replyTo: Message | null;
  /** Only this part of `replyTo`'s text is quoted. */
  replyQuote?: string;
  onClearReply: () => void;
  /** Message being edited: the composer prefills it and Saves instead of Sending. */
  editing: Message | null;
  onCancelEdit: () => void;
  /** A message left the composer: the thread scrolls back down to it. */
  onSent?: () => void;
  /** Arrow-up in an empty composer: edit my last message. */
  onEditLast?: () => void;
}) {
  const { user } = useAuth();
  // A flat-chrome theme (Telegram) draws its composer as a pill with a round send button.
  const flat = chatSkin().chrome === 'flat';
  const secret = useSecretStatus(conversation, user?.id);
  const blocked = !!conversation.secret && secret?.state !== 'ready';
  // Secret chats send files too: they are encrypted on this device before upload.
  const filesAllowed = true;
  // Unsent text lives in the per-conversation draft store (restored when switching chats).
  const draft = useDraft(conversation.id);
  const [editText, setEditText] = useState<string | null>(null);
  // While editing, the composer is detached from the draft; cancel restores the draft untouched.
  const text = editing ? (editText ?? editableText(editing)) : draft;
  const setText = (value: string) => {
    if (editing) setEditText(value);
    else setDraft(conversation.id, value);
  };
  const seenEditId = useRef<string | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  /** 0..1 while a file is uploading (web/desktop); null otherwise. */
  const [progress, setProgress] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  /** A file is being dragged over the app: show the drop hint while the chat is open. */
  const [dragOver, setDragOver] = useState(false);
  // Images/files staged from a paste, drop or picker: waits for Send with an optional caption. An album
  // holds as many photos and videos as the admin allows in one message (App settings).
  const [staged, setStaged] = useState<StagedItem[]>([]);
  const [maxFiles, setMaxFiles] = useState(10);
  useEffect(() => {
    let live = true;
    void serverUploadLimits().then((l) => live && setMaxFiles(l.files));
    return () => {
      live = false;
    };
  }, []);
  const stagedRef = useRef<StagedItem[]>([]);
  useEffect(() => {
    stagedRef.current = staged;
  }, [staged]);
  const inputRef = useRef<TextInputInstance>(null);
  // The composer's edge lights up in amber while it has focus (Stitch).
  const [inputFocused, setInputFocused] = useState(false);
  const [inputHeight, setInputHeight] = useState(50);
  // Selected words get a small formatting bar (bold, italic, …) above the box, like Telegram. It
  // outlives a blur for a moment, so a tap on the bar (which can take the focus) still lands.
  const selection = useRef({ start: 0, end: 0 });
  const [formatting, setFormatting] = useState(false);
  const formatBlur = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readSelection = () => {
    const node = inputRef.current as unknown as HTMLTextAreaElement | null;
    if (Platform.OS === 'web' && node && typeof node.selectionStart === 'number') selection.current = { start: node.selectionStart, end: node.selectionEnd };
    return selection.current;
  };
  // @mentions: typing @ in a group lists the members who can be tagged; picking one writes their
  // username (Flock Issues). The caret is followed so a mention in the middle of the text works too.
  const [caret, setCaret] = useState<number | null>(null);
  const [mentionActive, setMentionActive] = useState(0);
  const [mentionClosed, setMentionClosed] = useState(false);
  const mentionMembers = useMemo(
    () => (conversation.type === 'direct' ? [] : conversation.members.filter((m) => m.id !== user?.id)),
    [conversation.type, conversation.members, user?.id],
  );
  const caretAt = Math.min(caret ?? text.length, text.length);
  const atMatch = mentionMembers.length && !mentionClosed ? MENTION_AT_CARET.exec(text.slice(0, caretAt)) : null;
  const mentionQuery = atMatch ? atMatch[2]!.toLowerCase() : null;
  const mentionList =
    mentionQuery === null
      ? []
      : mentionMembers
          .filter((m) => m.username.toLowerCase().startsWith(mentionQuery) || m.displayName.toLowerCase().split(/\s+/).some((w) => w.startsWith(mentionQuery)))
          .slice(0, 6);
  const mentionIndex = Math.min(mentionActive, Math.max(0, mentionList.length - 1));
  const pickMention = (username: string) => {
    if (!atMatch) return;
    const start = caretAt - atMatch[2]!.length - 1;
    const insert = `@${username} `;
    const next = text.slice(0, start) + insert + text.slice(caretAt);
    const at = start + insert.length;
    pendingSelection.current = { text: next, start: at, end: at };
    setCaret(at);
    setMentionActive(0);
    onChange(next);
  };
  const applyFormat = (marker: string) => {
    const { start, end } = readSelection();
    if (end <= start) return;
    const next = toggleMarker(text, start, end, marker);
    selection.current = { start: next.start, end: next.end };
    pendingSelection.current = next;
    onChange(next.text);
  };
  // Put the same words back under the selection once the new text is in the box (writing the value
  // moves the caret to the end).
  const pendingSelection = useRef<{ text: string; start: number; end: number } | null>(null);
  useLayoutEffect(() => {
    const want = pendingSelection.current;
    if (!want || want.text !== text) return;
    pendingSelection.current = null;
    const node = inputRef.current as unknown as (HTMLTextAreaElement & { setSelection?: (a: number, b: number) => void }) | null;
    node?.focus();
    if (Platform.OS === 'web') node?.setSelectionRange?.(want.start, want.end);
    else node?.setSelection?.(want.start, want.end);
  }, [text]);
  // A phone held sideways has little height: the emoji panel is shorter there.
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  // Which edge of a long message has more text past it: that edge fades instead of showing a bar.
  const [inputMore, setInputMore] = useState<'none' | 'top' | 'bottom' | 'both'>('none');
  const nativeInputContent = useRef(0);
  const nativeInputOffset = useRef(0);
  const moreFrom = (top: number, visible: number, total: number) => {
    const up = top > 1;
    const down = top + visible < total - 1;
    setInputMore(up && down ? 'both' : up ? 'top' : down ? 'bottom' : 'none');
  };
  const insets = useSafeAreaInsets();
  const hasStaged = staged.length > 0;
  const canSend = !uploading && !savingEdit && (text.trim().length > 0 || (hasStaged && !editing) || editing?.kind === 'file');
  // Voice messages (web/desktop): with nothing typed, the send button becomes a microphone.
  const voice = useVoiceRecorder();
  // Nothing scrolls while recording (styled in theme.ts).
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined' || !voice.recording) return;
    document.documentElement.dataset.recording = '1';
    return () => {
      delete document.documentElement.dataset.recording;
    };
  }, [voice.recording]);
  // Phones: hold the mic to record, let go to get the clip ready (play it back, then send or delete).
  const [ready, setReady] = useState<{ clip: VoiceClip; url: string } | null>(null);
  const voiceClip = ready?.clip ?? null;
  const voiceUrl = ready?.url ?? null;
  /** Keeps (or drops, with null) the recorded clip, with a local URL to play it back. */
  const setVoiceClip = (clip: VoiceClip | null) =>
    setReady((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return clip ? { clip, url: URL.createObjectURL(clip.file) } : null;
    });
  const holding = useRef(false);
  const heldPress = useRef(false);
  // A recording locked by swiping up keeps going after the finger is lifted (user request).
  const [locked, setLocked] = useState(false);
  const lockedRef = useRef(false);
  const holdStartY = useRef<number | null>(null);
  const setLock = (value: boolean) => {
    lockedRef.current = value;
    setLocked(value);
  };
  const showMic = canRecordVoice && filesAllowed && !text.trim() && !hasStaged && !editing && !uploading && !voiceClip;
  const stopToPreview = async () => {
    const clip = await voice.stop();
    if (clip) setVoiceClip(clip);
    else setUploadError(t('Hold the microphone button to record'));
    setLock(false);
  };
  const startHold = async (event?: any) => {
    if (!showMic) return;
    holding.current = true;
    heldPress.current = true;
    setLock(false);
    holdStartY.current = event?.nativeEvent?.pageY ?? event?.nativeEvent?.clientY ?? null;
    // First use: the permission prompt would cut the hold short, so this touch only asks for it.
    try {
      if (!(await microphoneAllowed())) {
        holding.current = false;
        setUploadError(t('Microphone allowed. Now hold the button to record.'));
        return;
      }
    } catch {
      holding.current = false;
      setUploadError(t('The microphone isn’t available. Allow it in the browser and try again.'));
      return;
    }
    if (!holding.current) return;
    setUploadError('');
    await startVoice();
    // Let go before the microphone was ready: end right away (too short, so nothing is kept).
    if (!holding.current) void stopToPreview();
  };
  const endHold = () => {
    holding.current = false;
    // Locked: lifting the finger only ends the hold, not the recording.
    if (voice.recording && !lockedRef.current) void stopToPreview();
    // The click that may follow this release must not send; one that never comes (a long touch
    // has none) mustn't swallow the next real tap either.
    setTimeout(() => {
      heldPress.current = false;
    }, 400);
  };
  // Web: a finger (or the mouse) dragged up while recording locks it, so letting go keeps it going.
  useEffect(() => {
    if (Platform.OS !== 'web' || !voice.recording || locked) return;
    const onMove = (event: PointerEvent) => {
      const from = holdStartY.current;
      if (from == null || lockedRef.current) return;
      if (from - event.clientY > 60) {
        lockedRef.current = true;
        setLocked(true);
      }
    };
    window.addEventListener('pointermove', onMove);
    return () => window.removeEventListener('pointermove', onMove);
  }, [voice.recording, locked]);

  const startVoice = async () => {
    setUploadError('');
    setEmojiOpen(false);
    try {
      await voice.start();
    } catch {
      setUploadError(t('The microphone isn’t available. Allow it in the browser and try again.'));
    }
  };
  const sendVoice = async (ready?: VoiceClip) => {
    const clip = ready ?? (await voice.stop());
    if (!clip) return;
    setUploading(true);
    setProgress(0);
    try {
      await chatStore.sendFile(
        conversation.id,
        { uri: '', name: clip.file.name, size: clip.file.size, mimeType: clip.file.type, lastModified: clip.file.lastModified, file: clip.file } as DocumentPicker.DocumentPickerAsset,
        replyTo,
        undefined,
        (f) => setProgress(f),
        clip.waveform,
        clip.seconds,
      );
      setVoiceClip(null);
      onClearReply();
      onSent?.();
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : t('Could not upload file'));
    } finally {
      setUploading(false);
      setProgress(null);
    }
  };
  /** The round button: send text or a ready voice clip; on desktop also start/finish a recording. */
  const mainAction = () => {
    // The release of a hold-to-record press isn't a "send".
    if (heldPress.current) {
      heldPress.current = false;
      return;
    }
    if (voiceClip) return void sendVoice(voiceClip);
    if (voice.recording) return void sendVoice();
    if (showMic) {
      if (desktop) void startVoice();
      else setUploadError(t('Hold the microphone button to record'));
      return;
    }
    send();
  };
  const mainIcon: IconName = voice.recording && (desktop || locked) ? 'send' : voiceClip ? 'send' : showMic || voice.recording ? 'mic' : editing ? 'check' : 'send';
  const mainEnabled = canSend || showMic || voice.recording || !!voiceClip;

  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return;
    // scrollHeight cannot shrink below a fixed textarea height; measure it unconstrained.
    const node = inputRef.current as unknown as HTMLTextAreaElement | null;
    if (!node) return;
    const previous = node.style.height;
    node.style.height = '0px';
    const height = node.scrollHeight;
    node.style.height = previous;
    setInputHeight(Math.min(140, Math.max(50, height)));
    // Typing on the last line keeps the box scrolled to its end (the caret's line used to sit half under
    // the bottom fade); changing words higher up leaves the scroll alone (user request).
    const onLastLine = !node.value.slice(node.selectionEnd ?? node.value.length).includes('\n');
    // After the new height is applied, see which edges have more text beyond them.
    const frame = requestAnimationFrame(() => {
      if (onLastLine && document.activeElement === node) node.scrollTop = node.scrollHeight;
      moreFrom(node.scrollTop, node.clientHeight, node.scrollHeight);
    });
    return () => cancelAnimationFrame(frame);
  }, [text]);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = inputRef.current as unknown as HTMLTextAreaElement | null;
    if (!node?.addEventListener) return;
    const onScroll = () => moreFrom(node.scrollTop, node.clientHeight, node.scrollHeight);
    node.addEventListener('scroll', onScroll, { passive: true });
    return () => node.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (replyTo) inputRef.current?.focus();
  }, [replyTo, replyQuote]);

  // Entering edit mode prefills the input once; store updates must not clobber the typed text.
  useEffect(() => {
    if (!editing) return;
    if (seenEditId.current === editing.id) return;
    seenEditId.current = editing.id;
    setEditText(editableText(editing));
    setEmojiOpen(false);
    setStaged([]);
    inputRef.current?.focus();
  }, [editing]);

  // Release any local object URLs of staged web images on unmount.
  useEffect(() => {
    return () => {
      if (typeof URL === 'undefined') return;
      stagedRef.current.forEach((item) => {
        if (item.preview?.startsWith('blob:')) URL.revokeObjectURL(item.preview);
      });
    };
  }, []);

  const saveEdit = async () => {
    const body = text.trim();
    if (!editing || (!body && editing.kind !== 'file') || savingEdit) return;
    setSavingEdit(true);
    setUploadError('');
    try {
      await chatStore.editMessage(editing, body);
      onCancelEdit();
      setEditText(null);
      inputRef.current?.focus();
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : t('Could not save changes'));
    } finally {
      setSavingEdit(false);
    }
  };

  const onChange = (value: string) => {
    setText(value);
    setMentionClosed(false);
    if (Platform.OS === 'web') setCaret(readSelection().end);
    if (!editing) chatStore.notifyTyping(conversation.id, value.length > 0);
  };

  const insertEmoji = (emoji: string) => {
    setText(text + emoji);
    // On phones the panel takes the keyboard's place, so focusing would bring the keyboard back.
    if (desktop) inputRef.current?.focus();
  };

  /** Phones: the emoji panel replaces the keyboard (never both); desktop: a floating panel. */
  const toggleEmoji = () => {
    if (emojiOpen) {
      setEmojiOpen(false);
      if (!desktop) inputRef.current?.focus();
      return;
    }
    if (!desktop) {
      inputRef.current?.blur();
      Keyboard.dismiss();
    }
    setEmojiOpen(true);
  };

  const checkSize = async (asset: DocumentPicker.DocumentPickerAsset) => {
    const serverMax = await uploadLimitMb();
    const maxMb = conversation.secret ? Math.min(serverMax, SECRET_FILE_MAX_MB) : serverMax;
    if ((asset.size ?? 0) > maxMb * 1024 * 1024) {
      setUploadError(t('Files can be up to {n} MB', { n: num(maxMb) }));
      return false;
    }
    return true;
  };

  const isVisualMedia = (asset: DocumentPicker.DocumentPickerAsset) =>
    !!asset.mimeType?.startsWith('image/') || !!asset.mimeType?.startsWith('video/');

  /** Pasting, picking or dropping files stages them (an album of up to `maxFiles` photos and videos) for Send. */
  const stageAssets = async (assets: DocumentPicker.DocumentPickerAsset[]) => {
    setUploadError('');
    for (const asset of assets) {
      if (!(await checkSize(asset))) return;
    }
    if (!assets.length) return;
    const prev = stagedRef.current;
    // Photos and videos join the album being prepared; any other file replaces it and goes alone.
    const album = assets.every(isVisualMedia) && prev.every((p) => isVisualMedia(p.asset));
    const wanted = album ? [...prev.map((p) => p.asset), ...assets] : assets.slice(0, 1);
    if (album && wanted.length > maxFiles) setUploadError(t('Up to {n} files in one message', { n: num(maxFiles) }));
    const keep = album ? prev.slice(0, maxFiles) : [];
    const added = assets.slice(0, Math.max(0, (album ? maxFiles : 1) - keep.length)).map((asset) => ({ asset, preview: assetPreview(asset) }));
    // Release the previews of whatever was dropped from the album.
    if (typeof URL !== 'undefined') prev.filter((p) => !keep.includes(p)).forEach((p) => p.preview?.startsWith('blob:') && URL.revokeObjectURL(p.preview));
    const next = [...keep, ...added];
    stagedRef.current = next;
    setStaged(next);
    setEmojiOpen(false);
    // The message box is the caption: one box and one send button for the whole send.
    setTimeout(() => inputRef.current?.focus(), 50);
  };

  const removeStagedAt = (index: number) => {
    setStaged((prev) => {
      const removed = prev[index];
      if (removed?.preview?.startsWith('blob:') && typeof URL !== 'undefined') URL.revokeObjectURL(removed.preview);
      return prev.filter((_, i) => i !== index);
    });
  };

  const cancelStaged = () => {
    setStaged((prev) => {
      if (typeof URL !== 'undefined') prev.forEach((p) => p.preview?.startsWith('blob:') && URL.revokeObjectURL(p.preview));
      return [];
    });
    setUploadError('');
  };

  const sendStaged = async () => {
    if (!staged.length || uploading) return;
    for (const item of staged) {
      if (!(await checkSize(item.asset))) return;
    }
    setUploading(true);
    setUploadError('');
    setProgress(0);
    try {
      await chatStore.sendFiles(
        conversation.id,
        staged.map((s) => s.asset),
        replyTo,
        text.trim(),
        (f) => setProgress(f),
      );
      cancelStaged();
      setText('');
      onClearReply();
      onSent?.();
      inputRef.current?.focus();
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : t('Could not upload file'));
    } finally {
      setUploading(false);
      setProgress(null);
    }
  };

  // The paperclip asks first: the gallery (photos and videos) or any file (user request).
  const attachRef = useRef<ComponentRef<typeof View>>(null);
  const [attachMenu, setAttachMenu] = useState<{ x: number; y: number; bottom: number } | null>(null);
  const openAttachMenu = () => {
    const node = attachRef.current;
    if (!node) return void pickFile();
    // Right above the paperclip, lined up with whichever edge of it faces the middle of the window, so
    // the menu opens over the button instead of off to one side (user report).
    node.measureInWindow((x, y, width) => {
      const menuWidth = 200;
      const menuHeight = 10 + 2 * 44;
      const towardEnd = x + width / 2 > windowWidth / 2;
      // Hung from the bottom edge: when a phone keyboard closes the box drops to the bottom and the menu
      // keeps its place right above it, instead of staying in mid-screen (user report).
      setAttachMenu({ x: Math.max(8, towardEnd ? x + width - menuWidth : x), y: Math.max(8, y - menuHeight - 6), bottom: windowHeight - y + 6 });
    });
  };
  const pickMedia = async () => {
    setUploadError('');
    // The web has no gallery of its own: the browser's picker, limited to pictures and videos, opens
    // the phone's gallery there.
    if (Platform.OS === 'web') {
      const picked = await DocumentPicker.getDocumentAsync({ type: ['image/*', 'video/*'], multiple: maxFiles > 1, base64: false });
      if (!picked.canceled && picked.assets.length) await stageAssets(picked.assets);
      return;
    }
    const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], quality: 1, allowsMultipleSelection: maxFiles > 1, selectionLimit: maxFiles });
    const list = picked.canceled ? [] : picked.assets ?? [];
    if (!list.length) return;
    await stageAssets(
      list.map((item) => {
        const video = item.type === 'video';
        return {
          uri: item.uri,
          name: item.fileName || (video ? `video-${Date.now()}.mp4` : `photo-${Date.now()}.jpg`),
          size: item.fileSize,
          mimeType: item.mimeType || (video ? 'video/mp4' : 'image/jpeg'),
          lastModified: Date.now(),
        } as DocumentPicker.DocumentPickerAsset;
      }),
    );
  };
  const pickFile = async () => {
    setUploadError('');
    const picked = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, multiple: false, base64: false });
    if (picked.canceled) return;
    const asset = picked.assets[0];
    // Any file (image, zip, document, …) waits in the composer for Send/Cancel, like Telegram.
    if (asset) await stageAssets([asset]);
  };

  /** Send button / Enter: saves an edit, uploads staged attachments, or sends the typed message. */
  const send = () => {
    if (editing) {
      void saveEdit();
      return;
    }
    if (hasStaged) {
      void sendStaged();
      return;
    }
    const body = text.trim();
    if (!body) return;
    setText('');
    chatStore.notifyTyping(conversation.id, false);
    chatStore.send(conversation.id, body, replyTo, replyQuote);
    onClearReply();
    onSent?.();
    // Desktop keeps the box focused for the next message. Phones: an open emoji panel stays open after
    // sending, so the system keyboard doesn't pop up under it (user report); only the keyboard case
    // refocuses the box.
    if (desktop || !emojiOpen) inputRef.current?.focus();
  };

  // Ctrl+V with image(s) on the clipboard stages them for a caption (works even if focused outside another input).
  const stageRef = useRef(stageAssets);
  useEffect(() => {
    stageRef.current = stageAssets;
  });
  useEffect(() => {
    if (Platform.OS !== 'web' || blocked || !filesAllowed || typeof window === 'undefined') return;
    const node = inputRef.current as unknown as HTMLTextAreaElement | null;
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      const active = document.activeElement as HTMLElement | null;
      const inComposer = !!node && (target === node || active === node);
      const inOtherInput = !inComposer && (active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA' || active?.isContentEditable);
      if (inOtherInput) return;
      const data = event.clipboardData;
      if (!data) return;
      // Word, Excel and web pages also put a picture of the copied text on the clipboard: text wins, so it pastes as text.
      if (data.getData('text/plain')) return;
      const fromItems = Array.from(data.items ?? [])
        .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
        .map((item) => item.getAsFile())
        .filter((f): f is File => !!f);
      const fromFiles = fromItems.length
        ? fromItems
        : Array.from(data.files ?? []).filter((f) => f.type.startsWith('image/'));
      if (!fromFiles.length) return;
      event.preventDefault();
      const assets = fromFiles.map((file, idx) => {
        const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg').replace(/\+.*/, '') || 'png';
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
        const name = file.name && file.name !== 'image.png' ? file.name : `pasted-${stamp}${fromFiles.length > 1 ? `-${idx + 1}` : ''}.${ext}`;
        const named = new File([file], name, { type: file.type });
        return {
          uri: '', // unused on web: the upload sends `file`
          name,
          size: named.size,
          mimeType: named.type,
          lastModified: named.lastModified,
          file: named,
        };
      });
      void stageRef.current(assets);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [blocked, filesAllowed]);

  // Drag file(s) from the OS onto the chat: stage them for a caption, same as paste/pick.
  useEffect(() => {
    if (Platform.OS !== 'web' || blocked || !filesAllowed) return;
    const hasFiles = (event: DragEvent) => !!event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files');
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setDragOver(true);
    };
    const onDragLeave = (event: DragEvent) => {
      // relatedTarget is set while moving between elements; only a window leave ends the drag.
      if (event.relatedTarget) return;
      setDragOver(false);
    };
    const onDrop = (event: DragEvent) => {
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (!files.length) return;
      event.preventDefault();
      setDragOver(false);
      const assets = files.map((file) => {
        const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg').replace(/\+.*/, '') || 'bin';
        return {
          uri: '', // unused on web: the upload sends `file`
          name: file.name || `dropped-${Date.now()}.${ext}`,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
          lastModified: file.lastModified,
          file,
        };
      });
      void stageRef.current(assets);
    };
    const onDragEnd = () => setDragOver(false);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('dragend', onDragEnd);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('dragend', onDragEnd);
    };
  }, [blocked, filesAllowed]);


  // Just "Message", like other messengers (Saved Messages keeps its own hint).
  const placeholder = conversation.isSaved ? t('Write a note…') : t('Message');
  // Secret chat not usable on this device yet: the banner above says why.
  if (blocked) return null;
  // Floating: each piece (the text box, the reply/edit bar, an attachment) is its own pane of glass
  // over the messages, opaque enough to read and blurred behind.
  const glassPanel: object = floating
    ? {
        backgroundColor: colors.panel,
        ...material('float'),
        // Telegram Web: solid rounded panels lifted off the wallpaper by a soft shadow.
        ...(flat ? ({ boxShadow: '0 1px 8px 1px rgba(0, 0, 0, 0.12)', borderWidth: 0 } as object) : null),
      }
    : {};

  return (
    <View
      style={{
        // Telegram Web: the composer is as wide as the conversation column, centred.
        ...(flat && desktop ? { alignSelf: 'center', width: '100%', maxWidth: TG_COLUMN + 48 } : null),
        // Phones: like Telegram, the box runs almost edge to edge and close to the bottom.
        paddingHorizontal: desktop ? 24 : 8,
        paddingTop: desktop ? 10 : 8,
        paddingBottom: desktop ? 18 : Math.max(insets.bottom, 8),
        // Floating (Liquid Glass, web): no bar at all, only the text box and its panels float over the
        // messages as glass (user request, like Telegram).
        backgroundColor: floating ? 'transparent' : desktop ? colors.canvas : colors.barDeep,
        ...(floating ? {} : material('chrome')),
        borderTopWidth: desktop && !floating ? 1 : 0,
        borderTopColor: colors.surfaceHigh,
        gap: 10,
        position: 'relative',
        // The record halo may reach past the screen's side; it is cut there instead of widening the page.
        ...(Platform.OS === 'web' ? ({ overflowX: 'clip' } as object) : {}),
      }}>
      {editing && (
        <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.surface, borderRadius: radius.lg, padding: 10, paddingStart: 14 }, glassPanel]}>
          <View style={{ width: 3, alignSelf: 'stretch', borderRadius: 2, backgroundColor: colors.amber }} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <T variant="label" color={colors.amberText}>
              {t('Editing message')}
            </T>
            <T variant="body" color={colors.textMuted} numberOfLines={1}>
              {editing.body}
            </T>
          </View>
          <Tooltip label={t('Cancel edit')}>
            <IconButton
              name="x"
              label={t('Cancel edit')}
              onPress={() => {
                onCancelEdit();
                setEditText(null);
                inputRef.current?.focus();
              }}
              size={32}
              iconSize={16}
            />
          </Tooltip>
        </View>
      )}
      {replyTo && !editing && (
        <View {...appear} style={[{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.surface, borderRadius: radius.lg, padding: 10, paddingStart: 14 }, glassPanel]}>
          <View style={{ width: 3, alignSelf: 'stretch', borderRadius: 2, backgroundColor: colors.amber }} />
          {!replyQuote && <ReplyThumb attachment={replyTo.attachment} />}
          <View style={{ flex: 1 }}>
            <T variant="label" color={colors.amberText}>
              {replyQuote
                ? t('Quoting {name}', { name: chatStore.memberName(conversation.id, replyTo.senderId) })
                : t('Replying to {name}', { name: chatStore.memberName(conversation.id, replyTo.senderId) })}
            </T>
            <T variant="body" color={colors.textMuted} numberOfLines={1} style={replyQuote ? { fontStyle: 'italic' } : undefined}>
              {replyQuote ? `“${replyQuote}”` : replyText(replyTo)}
            </T>
          </View>
          <IconButton name="x" label={t('Cancel reply')} onPress={onClearReply} size={32} iconSize={16} />
        </View>
      )}
      {hasStaged && (
        <View
          {...appear}
          style={{
            flexDirection: 'row',
            gap: 10,
            backgroundColor: colors.surface,
            borderRadius: radius.lg,
            borderWidth: 1,
            borderColor: colors.surfaceHigh,
            padding: 10,
            ...glassPanel,
          }}>
          {staged.length === 1 && !staged.every((s) => isVisualMedia(s.asset)) ? (
            <>
              {staged[0]!.preview ? (
                <Image source={{ uri: staged[0]!.preview }} style={{ width: 76, height: 76, borderRadius: 10, backgroundColor: colors.surfaceHigh }} contentFit="cover" />
              ) : (
                <View style={{ width: 76, height: 76, borderRadius: 10, backgroundColor: colors.surfaceHigh, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name="file" size={22} color={colors.amberText} />
                </View>
              )}
              <View style={{ flex: 1, minWidth: 0, gap: 4, justifyContent: 'center' }}>
                <T variant="labelLg" numberOfLines={1}>
                  {staged[0]!.asset.name}
                </T>
                <T variant="bodySm" color={colors.textMuted} numberOfLines={1}>
                  {bytesLabel(staged[0]!.asset.size ?? 0)} · {t('Write the caption in the message box')}
                </T>
              </View>
              <View style={{ justifyContent: 'flex-start', alignItems: 'flex-end' }}>
                <IconButton name="x" label={t('Cancel')} onPress={cancelStaged} size={30} iconSize={15} />
              </View>
            </>
          ) : (
            <View style={{ flex: 1, minWidth: 0, gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <T variant="labelLg" numberOfLines={1} style={{ flex: 1 }}>
                  {staged.length === 1
                    ? staged[0]!.asset.name
                    : t('{n} items selected', { n: num(staged.length) })}
                </T>
                <T variant="bodySm" color={colors.textMuted} numberOfLines={1}>
                  {t('Write the caption in the message box')}
                </T>
                <IconButton name="x" label={t('Cancel')} onPress={cancelStaged} size={28} iconSize={15} />
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, alignItems: 'center' }}>
                {staged.map((item, idx) => (
                  <View key={`${item.asset.name}-${idx}`} style={{ position: 'relative', width: 72, height: 72, borderRadius: 10, overflow: 'hidden', backgroundColor: colors.surfaceHigh }}>
                    {item.preview ? (
                      <Image source={{ uri: item.preview }} style={{ width: '100%', height: '100%' }} contentFit="cover" />
                    ) : (
                      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
                        <Icon name="file" size={20} color={colors.amberText} />
                      </View>
                    )}
                    <Pressable
                      onPress={() => removeStagedAt(idx)}
                      accessibilityLabel={t('Remove')}
                      style={{
                        position: 'absolute',
                        top: 4,
                        end: 4,
                        width: 22,
                        height: 22,
                        borderRadius: 11,
                        backgroundColor: 'rgba(0,0,0,0.6)',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}>
                      <Icon name="x" size={13} color="#fff" />
                    </Pressable>
                  </View>
                ))}
                {staged.length < maxFiles && (
                  <Pressable
                    onPress={() => void pickMedia()}
                    accessibilityLabel={t('Add more photos')}
                    style={{
                      width: 72,
                      height: 72,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: colors.surfaceHigh,
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 4,
                    }}>
                    <Icon name="plus" size={20} color={colors.amberText} />
                  </Pressable>
                )}
              </ScrollView>
            </View>
          )}
        </View>
      )}
      {progress !== null && (
        <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 10 }, floating && { borderRadius: radius.lg, paddingHorizontal: 14, paddingVertical: 10 }, glassPanel]}>
          <T variant="bodySm" color={colors.textMuted} style={{ fontVariant: ['tabular-nums'] }}>
            {t('Uploading…')} {Math.round(progress * 100)}%
          </T>
          <View style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: colors.surfaceHigh, overflow: 'hidden' }}>
            <View style={{ width: `${Math.max(2, Math.round(progress * 100))}%`, height: '100%', backgroundColor: colors.amber }} />
          </View>
        </View>
      )}
      {emojiOpen && desktop && (
        // Floats over the messages instead of pushing them up. A fixed width: sized by its content, the
        // panel widened over several frames as the grid drew in, so the emoji seemed to grow (user report).
        <View {...appear} style={{ position: 'absolute', bottom: '100%', start: 24, zIndex: 20, marginBottom: 8, width: 380, maxWidth: '90%' }}>
          <EmojiPicker onPick={insertEmoji} onClose={() => setEmojiOpen(false)} maxHeight={300} />
        </View>
      )}
      {formatting && !voice.recording && !voiceClip && (
        <FormatBar desktop={desktop} onFormat={applyFormat} />
      )}
      {!formatting && mentionList.length > 0 && !voice.recording && !voiceClip && (
        <MentionList desktop={desktop} members={mentionList} active={mentionIndex} onHover={setMentionActive} onPick={pickMention} />
      )}
      {!!uploadError && <T variant="bodySm" color={colors.danger}>{uploadError}</T>}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: desktop ? 10 : 6 }}>
        <View
          style={{
            flex: 1,
            flexDirection: 'row',
            // Icons stay on the bottom line while the text grows upward.
            alignItems: 'flex-end',
            backgroundColor: colors.surface,
            ...glassPanel,
            // Single-line Telegram uses pill-rounded ends (26px); multi-line caps corners at 20px so tall boxes never bulge into ovals.
            borderRadius: flat ? (!!text && inputHeight > 60 ? 20 : 26) : desktop ? radius.lg : !!text && inputHeight > 60 ? 18 : 24,
            borderWidth: flat ? 1 : 1.5,
            borderColor: inputFocused ? colors.amber : colors.border,
            // A recording or a ready clip fills the box edge to edge, with even space on both sides.
            paddingStart: desktop ? COMPOSER_PAD : voice.recording || voiceClip ? 6 : 5,
            paddingEnd: desktop ? COMPOSER_PAD : voice.recording || voiceClip ? 14 : 5,
            minHeight: 52,
          }}>
          {/* Every icon sits in a box as tall as one line of text, so it lines up with the text on
              the first line and stays on the bottom line as the message grows. */}
          {desktop && (
            <View style={lineBox}>
              {filesAllowed && (
                <Tooltip label={t('Upload file')} style={{ alignSelf: 'center' }}>
                  <View ref={attachRef} collapsable={false}>
                    <IconButton name="paperclip" label={t('Upload file')} onPress={openAttachMenu} disabled={uploading} size={44} rounded={flat ? 'pill' : COMPOSER_INNER_RADIUS} color={attachMenu ? colors.amberText : colors.textMuted} />
                  </View>
                </Tooltip>
              )}
              <Tooltip label={t('Emoji')} style={{ alignSelf: 'center' }}>
                <IconButton name="smile" label={t('Emoji')} onPress={toggleEmoji} size={44} rounded={flat ? 'pill' : COMPOSER_INNER_RADIUS} color={emojiOpen ? colors.amberText : colors.textMuted} />
              </Tooltip>
            </View>
          )}
          {!desktop && !voice.recording && !voiceClip && (
            <View style={lineBox}>
              <IconButton name={emojiOpen ? 'type' : 'smile'} label={emojiOpen ? t('Keyboard') : t('Emoji')} onPress={toggleEmoji} size={42} rounded={flat ? 'pill' : COMPOSER_INNER_RADIUS} color={emojiOpen ? colors.amberText : colors.textMuted} iconSize={22} />
            </View>
          )}
          {voice.recording && (
            // Stretched to the box's full height so the time and Cancel sit on its middle line (user report).
            <View style={{ flex: 1, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 6 }}>
              {desktop && (
                <Tooltip label={t('Cancel recording')} style={{ alignSelf: 'center' }}>
                  <IconButton name="x" label={t('Cancel recording')} onPress={voice.cancel} size={36} iconSize={18} color={colors.danger} bg={colors.surfaceHigh} activeBg={colors.surfaceHighest} rounded={flat ? 'pill' : nestedRadius(COMPOSER_INNER_RADIUS, 4)} />
                </Tooltip>
              )}
              {desktop && (
                <Tooltip label={voice.paused ? t('Resume recording') : t('Pause recording')} style={{ alignSelf: 'center' }}>
                  <IconButton
                    name={voice.paused ? 'mic' : 'pause'}
                    label={voice.paused ? t('Resume recording') : t('Pause recording')}
                    onPress={voice.togglePause}
                    size={36}
                    iconSize={17}
                    color={voice.paused ? colors.danger : colors.text}
                    bg={colors.surfaceHigh}
                    activeBg={colors.surfaceHighest}
                    rounded={flat ? 'pill' : nestedRadius(COMPOSER_INNER_RADIUS, 4)}
                  />
                </Tooltip>
              )}
              <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: voice.paused ? colors.textMuted : colors.danger }} />
              <T variant="body" color={colors.text} style={{ fontVariant: ['tabular-nums'] }}>
                {`${Math.floor(voice.seconds / 60)}:${String(voice.seconds % 60).padStart(2, '0')}`}
              </T>
              {!desktop && locked ? (
                // Locked (phone): the hand is free, so the bar offers Cancel in its middle, like Telegram.
                <View style={{ flex: 1, alignItems: 'center' }}>
                  <Pressable
                    onPress={() => {
                      voice.cancel();
                      setLock(false);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={t('Cancel recording')}
                    hitSlop={8}
                    style={({ pressed }) => ({ paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: pressed ? colors.surfaceHigh : 'transparent' })}>
                    <T variant="label" color={colors.amberText} style={{ letterSpacing: 0.6 }}>
                      {t('Cancel').toLocaleUpperCase()}
                    </T>
                  </Pressable>
                </View>
              ) : (
                <T variant="bodySm" color={colors.textMuted} numberOfLines={1} style={{ flex: 1 }}>
                  {voice.paused ? (desktop ? t('Paused — tap send to finish') : t('Paused')) : desktop ? t('Recording… tap send to finish') : t('Recording… slide up to lock')}
                </T>
              )}
            </View>
          )}
          {!!voiceClip && !voice.recording && (
            <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 50, paddingVertical: 4 }}>
              <IconButton name="trash-2" label={t('Delete recording')} onPress={() => setVoiceClip(null)} size={36} iconSize={18} rounded={flat ? 'pill' : COMPOSER_INNER_RADIUS} color={colors.danger} />
              <View style={{ flex: 1, minWidth: 0 }}>
                {!!voiceUrl && <VoicePlayer url={voiceUrl} mine={false} waveform={voiceClip.waveform} duration={voiceClip.seconds} compact />}
              </View>
            </View>
          )}
          <View style={[{ flex: 1, alignSelf: 'stretch', justifyContent: 'flex-end' }, (voice.recording || !!voiceClip) && { display: 'none' }]}>
            <TextInput
              ref={inputRef}
              value={text}
              onChangeText={onChange}
              {...(Platform.OS === 'web' ? ({ dataSet: { composerInput: '1', more: inputMore } } as object) : {})}
              onScroll={(event: any) => {
                if (Platform.OS === 'web') return;
                nativeInputOffset.current = event.nativeEvent.contentOffset?.y ?? 0;
                moreFrom(nativeInputOffset.current, inputHeight, nativeInputContent.current);
              }}
              placeholder={hasStaged ? t('Add a caption…') : placeholder}
              placeholderTextColor={colors.textMuted}
              {...emptyInputDirection(text)}
              // Android browsers: tapping an underlined word opens Chrome's own suggestion popup,
              // which hides the keyboard while it is open (Flock Issues). Without the browser's
              // spellcheck the keyboard's own suggestion bar offers the corrections and stays up.
              spellCheck={!ANDROID_BROWSER}
              multiline
              numberOfLines={1}
              onContentSizeChange={(event) => {
                // Web sizes itself in the layout effect above: measuring here resizes the textarea,
                // which fires this event again and locks the page in a loop.
                if (Platform.OS === 'web') return;
                const content = event.nativeEvent.contentSize.height;
                const visible = Math.min(140, Math.max(50, content));
                nativeInputContent.current = content;
                setInputHeight(visible);
                moreFrom(nativeInputOffset.current, visible, content);
              }}
              onSelectionChange={(event) => {
                const { start, end } = event.nativeEvent.selection;
                selection.current = { start: Math.min(start, end), end: Math.max(start, end) };
                setFormatting(end !== start);
                setCaret(start === end ? end : null);
              }}
              onFocus={() => {
                setInputFocused(true);
                setMentionClosed(false);
                if (formatBlur.current) clearTimeout(formatBlur.current);
                if (!desktop && emojiOpen) setEmojiOpen(false);
              }}
              onBlur={() => {
                setInputFocused(false);
                if (formatBlur.current) clearTimeout(formatBlur.current);
                // The mention list closes with it, a moment later, so a tap on it still lands.
                formatBlur.current = setTimeout(() => {
                  setFormatting(false);
                  setMentionClosed(true);
                }, 250);
              }}
              onKeyPress={(e: any) => {
                if (Platform.OS !== 'web') return;
                const key = e.nativeEvent.key;
                // Telegram Desktop's shortcuts for the selected words.
                const mod = e.nativeEvent.ctrlKey || e.nativeEvent.metaKey;
                const lower = typeof key === 'string' ? key.toLowerCase() : '';
                const shortcut = !mod
                  ? null
                  : !e.nativeEvent.shiftKey
                    ? lower === 'b' ? '**' : lower === 'i' ? '__' : null
                    : lower === 'x' ? '~~' : lower === 'p' ? '||' : lower === 'm' ? '`' : null;
                if (shortcut) {
                  e.preventDefault();
                  applyFormat(shortcut);
                  return;
                }
                if (mentionList.length) {
                  if (key === 'ArrowDown' || key === 'ArrowUp') {
                    e.preventDefault();
                    const n = mentionList.length;
                    setMentionActive((mentionIndex + (key === 'ArrowDown' ? 1 : n - 1)) % n);
                    return;
                  }
                  if ((key === 'Enter' && !e.nativeEvent.shiftKey) || key === 'Tab') {
                    e.preventDefault();
                    pickMention(mentionList[mentionIndex]!.username);
                    return;
                  }
                  if (key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation?.();
                    setMentionClosed(true);
                    return;
                  }
                }
                // Touch keyboards: Enter is a new line, the send button sends (like Telegram).
                if (key === 'Enter' && !e.nativeEvent.shiftKey && !touchKeyboard()) {
                  e.preventDefault();
                  send();
                } else if (key === 'ArrowUp' && !text && !editing && !hasStaged && onEditLast) {
                  e.preventDefault();
                  onEditLast();
                }
              }}
              style={[
                {
                  color: colors.text,
                  fontFamily: fonts.regular,
                  fontSize: 16,
                  lineHeight: 22,
                  paddingVertical: 14,
                  paddingHorizontal: desktop ? 8 : 4,
                  maxHeight: 140,
                  height: text ? inputHeight : 50,
                  textAlignVertical: 'center',
                },
                noOutline,
                persianFont(text || placeholder, { fontFamily: fonts.regular }),
              ]}
            />
            {/* Phones (native): the same fades, drawn over the text in the box's own color. */}
            {Platform.OS !== 'web' && (inputMore === 'top' || inputMore === 'both') && (
              <LinearGradient pointerEvents="none" colors={[colors.surface, clear(colors.surface)]} style={{ position: 'absolute', top: 0, start: 0, end: 0, height: 22 }} />
            )}
            {Platform.OS !== 'web' && (inputMore === 'bottom' || inputMore === 'both') && (
              <LinearGradient pointerEvents="none" colors={[clear(colors.surface), colors.surface]} style={{ position: 'absolute', bottom: 0, start: 0, end: 0, height: 22 }} />
            )}
          </View>
          {!desktop && filesAllowed && !voice.recording && !voiceClip && (
            <View style={lineBox}>
              <View ref={attachRef} collapsable={false}>
                <IconButton name="paperclip" label={t('Upload file')} onPress={openAttachMenu} disabled={uploading} size={42} rounded={flat ? 'pill' : COMPOSER_INNER_RADIUS} color={attachMenu ? colors.amberText : colors.textMuted} iconSize={21} />
              </View>
            </View>
          )}
          {desktop && (
            <View style={lineBox}>
            <Tooltip label={voice.recording ? t('Send voice message') : showMic ? t('Record a voice message') : editing ? t('Save changes') : t('Send')} style={{ alignSelf: 'center' }}>
            {/* Recording on desktop too: the same breathing halo as on phones, with theme-matched button shape. */}
            {voice.recording && <RecordHalo level={voice.level} paused={voice.paused} size={44} reach={0.4} corner={flat ? 22 : COMPOSER_INNER_RADIUS} />}
            <Pressable
              onPress={mainAction}
              disabled={!mainEnabled}
              accessibilityLabel={voice.recording ? t('Send voice message') : showMic ? t('Record a voice message') : editing ? t('Save changes') : t('Send')}
              style={{
                width: 44,
                height: 44,
                borderRadius: flat ? radius.pill : COMPOSER_INNER_RADIUS,
                backgroundColor: mainEnabled ? colors.amber : colors.surfaceHigh,
                alignItems: 'center',
                justifyContent: 'center',
                ...material(mainEnabled ? 'tint' : 'lens'),
              }}>
              {savingEdit ? <ActivityIndicator color={colors.onAmber} size="small" /> : <Icon name={mainIcon} size={18} color={mainEnabled ? colors.onAmber : colors.textMuted} />}
            </Pressable>
            </Tooltip>
            </View>
          )}
        </View>
        {!desktop && (
          <View>
          {/* Holding the mic: a lock waits above it (slide up to keep recording hands-free). Once
              locked, a pause button takes its place (user request, like Telegram). */}
          {voice.recording && (
            <View pointerEvents="box-none" style={{ position: 'absolute', bottom: 52 + 26, start: 6, alignItems: 'center', zIndex: 2 }}>
              {locked ? (
                <Pressable
                  onPress={voice.togglePause}
                  accessibilityRole="button"
                  accessibilityLabel={voice.paused ? t('Resume recording') : t('Pause recording')}
                  style={({ pressed }) => ({
                    width: 40,
                    height: 40,
                    borderRadius: 20,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: pressed ? colors.surfaceHighest : colors.surfaceHigh,
                    borderWidth: 1,
                    borderColor: colors.hairline,
                  })}>
                  <Icon name={voice.paused ? 'mic' : 'pause'} size={18} color={voice.paused ? colors.danger : colors.text} />
                </Pressable>
              ) : (
                <View
                  pointerEvents="none"
                  style={{ width: 40, paddingVertical: 10, gap: 4, borderRadius: 20, alignItems: 'center', backgroundColor: colors.surfaceHigh, borderWidth: 1, borderColor: colors.hairline }}>
                  <Icon name="lock" size={17} color={colors.text} />
                  <Icon name="chevron-up" size={16} color={colors.textMuted} />
                </View>
              )}
            </View>
          )}
          {/* The button keeps its size while recording; a halo behind it breathes with the voice (user request). */}
          {voice.recording && <RecordHalo level={voice.level} paused={voice.paused} corner={flat ? undefined : radius.lg} />}
          <Pressable
            onPress={mainAction}
            onPressIn={showMic ? (event: any) => void startHold(event) : undefined}
            onPressOut={showMic || voice.recording ? endHold : undefined}
            // A long touch fires the browser's context menu, which would end the press (and the
            // recording) after half a second; handling the long press keeps it going. A finger that
            // drifts a little mustn't cancel it either.
            onLongPress={showMic || voice.recording ? () => {} : undefined}
            delayLongPress={300}
            cancelable={!(showMic || voice.recording)}
            {...(Platform.OS === 'web' ? ({ onContextMenu: (e: any) => e.preventDefault?.() } as object) : {})}
            disabled={!mainEnabled}
            accessibilityLabel={voice.recording ? t('Send voice message') : showMic ? t('Record a voice message') : editing ? t('Save changes') : t('Send')}
            style={({ pressed }) => ({
              width: 52,
              height: 52,
              borderRadius: flat ? 26 : radius.lg,
              backgroundColor: colors.amber,
              opacity: mainEnabled ? 1 : 0.55,
              alignItems: 'center',
              justifyContent: 'center',
              transform: [{ scale: pressed && !voice.recording ? 0.94 : 1 }],
              shadowColor: colors.amber,
              shadowOpacity: mainEnabled && !flat ? 0.4 : 0,
              shadowRadius: 12,
              ...(mainEnabled ? material('tint') : {}),
              // No text selection, callout menu or scrolling from a held finger.
              ...(Platform.OS === 'web' ? ({ userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', touchAction: 'none' } as object) : {}),
            })}>
            {savingEdit ? <ActivityIndicator color={colors.onAmber} /> : <Icon name={mainIcon} size={22} color={colors.onAmber} />}
          </Pressable>
          </View>
        )}
      </View>
      <ContextMenu
        point={attachMenu}
        onClose={() => setAttachMenu(null)}
        items={[
          { icon: 'image', label: t('Photo or video'), onPress: () => void pickMedia() },
          { icon: 'file', label: t('File'), onPress: () => void pickFile() },
        ]}
      />
      {emojiOpen && !desktop && (
        // Sits where the keyboard was.
        <View {...appear}>
          <EmojiPicker onPick={insertEmoji} onClose={() => setEmojiOpen(false)} maxHeight={windowHeight < 500 ? 200 : 280} style={{ maxWidth: '100%' }} />
        </View>
      )}
    </View>
  );
}

/** A photo or video being replied to: a small square of the picture beside the quote, like Telegram. */
function ReplyThumb({ attachment }: { attachment?: { mimeType: string; url: string | null } | null }) {
  if (!attachment?.url || !/^(image|video)\//.test(attachment.mimeType)) return null;
  const size = 40;
  return (
    <View style={{ width: size, height: size, borderRadius: 6, overflow: 'hidden', backgroundColor: colors.surface, alignSelf: 'center', alignItems: 'center', justifyContent: 'center' }}>
      {attachment.mimeType.startsWith('image/') ? (
        <Image source={attachmentSource(attachment.url)} style={{ width: size, height: size }} contentFit="cover" />
      ) : (
        <>
          <View style={{ position: 'absolute', inset: 0 }}>
            <VideoThumb url={attachment.url} />
          </View>
          <Icon name="play" size={14} color="#fff" />
        </>
      )}
    </View>
  );
}

/** One composer text line tall (the input's single-line height): icons centered on it. */
const lineBox = { height: 50, flexDirection: 'row', alignItems: 'center' } as const;
// Desktop composer: its 44px buttons sit the same distance from the box on every side (half of
// lineBox minus the button, plus the 1.5px border), so their corners share the box's centers.
const COMPOSER_BORDER = 1.5;
const COMPOSER_GAP = (lineBox.height - 44) / 2 + COMPOSER_BORDER;
const COMPOSER_PAD = COMPOSER_GAP - COMPOSER_BORDER;
// The composer's buttons take the same corner as every other square control (the "+" in the chat list,
// the header buttons): one radius for one design, instead of a nearly-round square sitting next to a
// squarer one (user report).
const COMPOSER_INNER_RADIUS = radius.lg;
/** Telegram Web's conversation column: the messages, header and composer are at most this wide. */
const TG_COLUMN = 744;

/** What the composer shows when editing: a photo's caption (empty when it only has the file name). */
function editableText(m: Message) {
  if (m.kind === 'file' && m.attachment && m.body.trim() === m.attachment.name.trim()) return '';
  return m.body;
}

/** A phone/tablet browser: its on-screen keyboard has no Shift+Enter, so Enter adds a line. */
function touchKeyboard() {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(pointer: fine)').matches;
}
