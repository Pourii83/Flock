import { onJumpRequest, onScrollToBottom, takeJump } from '@/lib/jump';
import * as Clipboard from 'expo-clipboard';
import * as ScreenCapture from 'expo-screen-capture';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  View,
} from 'react-native';

import { dayDivider, sameDay } from '@/lib/format';
import { confirm } from '@/lib/confirm';
import type { Message } from '@/lib/types';
import { useAuth } from '@/state/auth';
import { callPreview, parseCallLog } from '@/lib/call-log';
import { pinNoteRef, systemText } from '@/lib/system-message';
import { glideScroll } from '@/lib/glide';
import { chatStore, useChat, useConversation, useMessages, usePinned, usePinnedList } from '@/state/chat-store';
import { chatColumn, chatSkin, colors, floatsPanes } from '@/theme';
import { ChatWallpaper } from './chat-wallpaper';
import { canOwnerRemove, ForwardDialog, MessageMenu } from './message-menu';
import { Button, Icon, T } from './ui';
import { VoiceBar } from './voice-bar';
import { t, num } from '@/lib/i18n';
import { FlockLoader } from './loader';
import { Row, desktopBridge, editableText } from './chat/shared';
import { Composer } from './chat/composer';
import { Bubble } from './chat/bubble';
import { CallNote, DayDivider, EmptyThread, SystemNote, TypingIndicator } from './chat/notes';
import { ThreadHeader } from './chat/header';
import { BlockedBar, JoinCallBanner, PinnedBanner, ReadOnlyBar, SecretBanner } from './chat/banners';
import { SearchPanel } from './chat/search-panel';
import { FloatingDayPill, JumpToNewest, SelectionBar } from './chat/overlays';
import { Dissolve, DISSOLVE_MS } from './chat/dissolve';
import { EdgeShade } from './chat/edge-shade';
import { SwipeBack } from './chat/swipe-back';
import { useDragSelect } from './chat/drag-select';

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

/** Group events ("Maya added Leo") stay out of a selection: nobody can delete or forward them. */
const selectable = (m: Message) => m.kind !== 'system' || pinNoteRef(m.body) !== null;

/** What a pin or call note says on screen; its stored body is JSON. Null for ordinary messages. */
function noteText(m: Message, meId: string | undefined) {
  if (m.kind === 'system') return systemText(m.body);
  if (m.kind !== 'call') return null;
  return callPreview(m.call ?? parseCallLog(m, meId));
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
  // Several pins (Telegram, Flock Issues): the banner shows the nearest pin above what is on screen,
  // the one scrolling up reaches next. Tapping it jumps there, and with that pin now on screen the
  // banner moves on to the next one up; scrolling back down brings it back. With no pin above the
  // view (past the oldest), it starts again from the newest.
  // `viewTop`: when the topmost message on screen was sent (null: not known yet, the newest end).
  // Kept with its chat, so another chat starts from its newest pin.
  const [viewTopOf, setViewTopOf] = useState<{ id: string; at: number } | null>(null);
  const viewTop = viewTopOf?.id === conversationId ? viewTopOf.at : null;
  const viewChat = useRef(conversationId);
  useEffect(() => {
    viewChat.current = conversationId;
  }, [conversationId]);
  const pinCount = pinnedList.length;
  // Pins arrive in chat order (oldest first).
  let pinAt = pinCount - 1;
  if (viewTop != null) {
    while (pinAt >= 0 && pinnedList[pinAt]!.createdAt >= viewTop) pinAt--;
    if (pinAt < 0) pinAt = pinCount - 1;
  }
  const pinIndex = pinCount - 1 - pinAt; // 0 = the newest
  const pinned = pinCount ? pinnedList[pinAt]! : latestPin;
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
  // Ctrl+F (Cmd+F) in an open chat opens its own search, not the browser's find bar (Flock Issues).
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      // The key's place, not its letter: on a Persian layout the same key gives "ب".
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || (e.code !== 'KeyF' && e.key.toLowerCase() !== 'f')) return;
      e.preventDefault();
      setSearchOpen(true);
      // Already open: back into its field, with the words selected to type over.
      const field = document.querySelector<HTMLInputElement>(`input[placeholder="${t('Search in this conversation')}"]`);
      if (field) {
        field.focus();
        field.select();
      }
    };
    // Captured first, so a focused field (the composer) can't keep the keys to itself.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const desktop = variant === 'desktop';
  const flat = chatSkin().chrome === 'flat';
  // Liquid Glass (web): the composer floats over the thread; the list keeps this much room under it.
  // Telegram Web floats its composer over the wallpaper too.
  const floatDock = floatsPanes() && Platform.OS === 'web';
  const floatHeader = flat && !desktop;
  // Liquid Glass and Telegram (web): the pinned message, the search, a running call and the secret
  // chat note float over the thread, so the messages pass behind them instead of stopping at a filled
  // band under the header (Flock Issues). Telegram keeps its pinned message attached to the header.
  const floatTop = floatsPanes() && Platform.OS === 'web';
  const [barsHeight, setBarsHeight] = useState(0);
  const [dockHeight, setDockHeight] = useState(0);
  const [headerBox, setHeaderHeight] = useState(0);
  // The search field stands in for the header while it is open.
  const [searchHeight, setSearchHeight] = useState(0);
  const headerHeight = searchOpen ? searchHeight : headerBox;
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
  /** Stops a scroll to the newest message (or back from a jump) part-way. */
  const stopGlide = useRef(() => {});
  const glideTo = useCallback((offset: number) => {
    stopGlide.current();
    const list = listRef.current;
    const node = Platform.OS === 'web' ? (list as unknown as { getScrollableNode?: () => HTMLElement } | null)?.getScrollableNode?.() : null;
    if (node) stopGlide.current = glideScroll(node, offset);
    else {
      try {
        list?.scrollToOffset({ offset, animated: true });
      } catch {
        // Ignore if list isn't mounted yet.
      }
    }
  }, []);
  useEffect(() => () => stopGlide.current(), []);
  useEffect(() => {
    return onScrollToBottom((id) => {
      if (id !== conversationId) return;
      jumpOrigin.current = null;
      cancelJumpRef.current();
      glideTo(0);
    });
  }, [conversationId, glideTo]);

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
  // Telegram-style powder dissolve on the web: a deleted message stays for one short animation while
  // it breaks into dust, while the real list places the rows after it straight away. The ghosts are
  // display-only, so nothing else (jumps, selection, read markers) sees them.
  type GhostRow = { id: string; row: Row; afterId?: string; beforeId?: string };
  const rowKey = (r: Row) => (r.type === 'day' ? r.key : r.message.id);
  const [ghostState, setGhostState] = useState<{ conv: string; rows: Row[]; ghosts: GhostRow[] }>(() => ({ conv: conversationId, rows, ghosts: [] }));
  let ghosts = ghostState.ghosts;
  if (ghostState.conv !== conversationId || ghostState.rows !== rows) {
    // Detected while rendering (the same pattern as the dismissed screen state in the call overlay):
    // rows that were here last time and are gone now get one ghost, anchored to a surviving neighbour.
    const alive = new Set(rows.map(rowKey));
    const kept =
      Platform.OS === 'web' && ghostState.conv === conversationId
        ? ghostState.ghosts.filter((g) => {
            if (alive.has(g.id)) return false;
            const anchor = g.afterId ?? g.beforeId;
            return !anchor || alive.has(anchor);
          })
        : [];
    const add: GhostRow[] = [];
    if (Platform.OS === 'web' && ghostState.conv === conversationId) {
      for (const row of ghostState.rows) {
        if (row.type === 'day') continue;
        const id = row.message.id;
        // Only what was really deleted: rows also leave when a jump loads another stretch of history.
        if (alive.has(id) || !chatStore.deletedIds.has(id)) continue;
        if (kept.some((g) => g.id === id) || add.some((g) => g.id === id)) continue;
        if (add.length >= 12) break;
        const index = ghostState.rows.indexOf(row);
        let afterId: string | undefined;
        for (let i = index - 1; i >= 0; i -= 1) {
          const key = rowKey(ghostState.rows[i]);
          if (alive.has(key)) {
            afterId = key;
            break;
          }
        }
        let beforeId: string | undefined;
        if (!afterId) {
          for (let i = index + 1; i < ghostState.rows.length; i += 1) {
            const key = rowKey(ghostState.rows[i]);
            if (alive.has(key)) {
              beforeId = key;
              break;
            }
          }
        }
        add.push({ id, row, afterId, beforeId });
      }
    }
    ghosts = [...kept, ...add];
    setGhostState({ conv: conversationId, rows, ghosts });
  }
  // Each ghost is removed once its dissolve has finished.
  const ghostTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const scheduledGhosts = useRef(new Set<string>());
  useEffect(() => {
    for (const ghost of ghosts) {
      if (scheduledGhosts.current.has(ghost.id)) continue;
      scheduledGhosts.current.add(ghost.id);
      const timer = setTimeout(() => {
        scheduledGhosts.current.delete(ghost.id);
        setGhostState((s) => {
          const left = s.ghosts.filter((g) => g.id !== ghost.id);
          return left.length === s.ghosts.length ? s : { ...s, ghosts: left };
        });
      }, DISSOLVE_MS + 40);
      ghostTimers.current.push(timer);
    }
  }, [ghosts]);
  useEffect(
    () => () => {
      ghostTimers.current.forEach(clearTimeout);
      ghostTimers.current = [];
      scheduledGhosts.current.clear();
    },
    [],
  );
  const displayRows = useMemo(() => {
    if (!ghosts.length) return rows;
    const list = [...rows];
    for (const ghost of ghosts) {
      if (ghost.afterId) {
        const at = list.findIndex((r) => rowKey(r) === ghost.afterId);
        if (at >= 0) {
          list.splice(at + 1, 0, ghost.row);
          continue;
        }
      }
      if (ghost.beforeId) {
        const at = list.findIndex((r) => rowKey(r) === ghost.beforeId);
        if (at >= 0) {
          list.splice(at, 0, ghost.row);
          continue;
        }
      }
      list.push(ghost.row);
    }
    return list;
  }, [rows, ghosts]);
  const ghostIds = useMemo(() => new Set(ghosts.map((g) => g.id)), [ghosts]);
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
    let topMessage = -1;
    let topMessageAt: number | null = null;
    for (const v of viewableItems) {
      if (v.index != null && v.index > topIndex) {
        topIndex = v.index;
        top = v.item;
      }
      if (v.index != null && v.index > topMessage && v.item.type !== 'day') {
        topMessage = v.index;
        topMessageAt = v.item.message.createdAt;
      }
    }
    if (topMessageAt != null) {
      const at = topMessageAt;
      setViewTopOf((v) => (v?.id === viewChat.current && v.at === at ? v : { id: viewChat.current, at }));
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
  // Telegram's drag to pick a run of messages (Flock Issues): mouse press-and-move, or hold and slide.
  const selectionRef = useRef(selection);
  useEffect(() => {
    selectionRef.current = selection;
  }, [selection]);
  useDragSelect({
    enabled: loadedMessages,
    scope: conversationId,
    node: () => (listRef.current as unknown as { getScrollableNode?: () => HTMLElement } | null)?.getScrollableNode?.(),
    order: () =>
      rowsRef.current.flatMap((row) => (row.type !== 'day' && !row.message.pending && !row.message.failed && selectable(row.message) ? [row.message.id] : [])),
    get: () => selectionRef.current,
    set: (ids) => {
      selectionRef.current = ids;
      setSelection(ids);
    },
  });
  const selectedMessages = messages.filter((m) => selection.includes(m.id));
  // Only texts and files can be forwarded, saved or pinned (the server refuses pin and call notes).
  const forwardable = selectedMessages.filter((m) => m.kind === 'text' || m.kind === 'file');
  const clearSelection = () => setSelection([]);
  const toggleSelected = (id: string) => setSelection((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const copySelected = async () => {
    const many = selectedMessages.length > 1 && conversation?.type !== 'direct';
    const body = selectedMessages
      .map((m) => ({ m, text: noteText(m, user?.id) ?? editableText(m).trim() }))
      .filter((x) => x.text)
      .map(({ m, text }) => (many && noteText(m, user?.id) === null ? `${chatStore.memberName(conversationId, m.senderId)}: ${text}` : text))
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
    stopGlide.current();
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
    const sequence = jumpSeq.current;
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
      if (Math.abs(off) > 40) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      glow();
      if (checks > 0 && sequence === jumpSeq.current) timers.current.walk = setTimeout(() => (onPage() ? land(onPage()!, checks - 1) : undefined), 450);
    };
    const walk = (left: number) => {
      if (sequence !== jumpSeq.current) return;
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
  // Web: the user's own wheel, touch, drag or key ends a jump at once. Its re-aims (settle, the
  // landing checks) otherwise pulled the list back to the message a moment after one scrolled away
  // (Flock Issues: a pinned message or a day's start, then scrolling at once). A scroll the list is
  // told to make fires none of these.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = (listRef.current as unknown as { getScrollableNode?: () => HTMLElement } | null)?.getScrollableNode?.();
    if (!node) return;
    const stop = () => {
      stopGlide.current();
      jumpSeq.current++;
      setRacing(false);
      timers.current.settle?.forEach(clearTimeout);
      timers.current.settle = [];
      clearTimeout(timers.current.walk);
    };
    const onKey = (e: KeyboardEvent) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) stop();
    };
    const opts = { passive: true } as AddEventListenerOptions;
    node.addEventListener('wheel', stop, opts);
    node.addEventListener('touchstart', stop, opts);
    node.addEventListener('pointerdown', stop, opts);
    window.addEventListener('keydown', onKey);
    return () => {
      node.removeEventListener('wheel', stop);
      node.removeEventListener('touchstart', stop);
      node.removeEventListener('pointerdown', stop);
      window.removeEventListener('keydown', onKey);
    };
  }, [loadedMessages, conversationId]);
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
        // The view is about to stand at this pin: the banner moves on to the next one up at once,
        // not only when the list next reports what it shows (a jump can scroll without that).
        setViewTopOf({ id: conversationId, at: pinned.createdAt });
        void jumpTo(pinned.id);
      }}
      onUnpin={unpin}
    />
  ) : null;

  const floating = floatTop;
  // Searching: only the field stays, in the header's place (Flock Issues).
  const searching = searchOpen && selection.length === 0;
  // Room the thread keeps under the floating bars.
  const overlayRoom = floating && !searching ? barsHeight : 0;
  const closeSearch = () => setSearchOpen(false);
  const pickResult = (message: Message) => {
    setSearchOpen(false);
    void jumpTo(message.id);
  };

  const topChrome = (
    <>
      {selection.length > 0 ? (
        <SelectionBar
          card={flat ? { desktop } : undefined}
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
          canForward={forwardable.length > 0}
          canKeep={forwardable.length > 0}
          onSave={() => void saveSelected()}
          onPin={() => void pinSelected()}
          onDelete={() => void deleteSelected()}
          canDelete={selectedMessages.length > 0 && selectedMessages.every((m) => m.senderId === user?.id || (!!conversation && canOwnerRemove(conversation, m)))}
          voiceBar={flat ? <VoiceBar embedded /> : null}
        />
      ) : (
        <ThreadHeader
          conversation={conversation}
          desktop={desktop}
          onBack={onBack}
          detailsOpen={detailsOpen}
          onToggleDetails={onToggleDetails}
          onSearch={() => setSearchOpen(true)}
          pinnedBanner={flat ? pinnedBannerNode : null}
          voiceBar={flat ? <VoiceBar embedded /> : null}
        />
      )}
      {!flat && <VoiceBar />}
      {!flat && !floatTop && pinnedBannerNode}
      {!floatTop && <JoinCallBanner conversation={conversation} desktop={desktop} />}
      {!floatTop && !!conversation.secret && <SecretBanner conversation={conversation} desktop={desktop} />}
    </>
  );

  return (
    <SwipeBack enabled={!desktop && !!onBack && !searchOpen && selection.length === 0} onBack={onBack}>
    <KeyboardAvoidingView
      style={[
        { flex: 1, backgroundColor: colors.chat },
        conversation.secret && Platform.OS === 'web' ? ({ userSelect: 'none', WebkitUserSelect: 'none' } as object) : null,
      ]}
      behavior={keyboardBehavior}>
      <ChatWallpaper />
      {searching ? (
        <>
          {!floatHeader && <View style={{ height: searchHeight }} />}
          <View pointerEvents="box-none" style={{ position: 'absolute', top: 0, start: 0, end: 0, zIndex: 9 }}>
            <SearchPanel desktop={desktop} onFieldHeight={setSearchHeight} conversationId={conversationId} onClose={closeSearch} onSelect={pickResult} />
          </View>
        </>
      ) : floatHeader ? (
        <View pointerEvents="box-none" onLayout={(e) => setHeaderHeight(e.nativeEvent.layout.height)} style={{ position: 'absolute', top: 0, start: 0, end: 0, zIndex: 8 }}>
          {topChrome}
        </View>
      ) : (
        // Above the messages: the voice bar's volume and speed cards hang down over them (Flock Issues).
        <View style={{ zIndex: 9 }}>{topChrome}</View>
      )}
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
          // A sideways finger is the chat's (reply, back), not the browser's.
          style={!desktop && Platform.OS === 'web' ? ({ touchAction: 'pan-y' } as object) : undefined}
          // Web: no scrollbar inside the thread, and a soft fade at the top edge while there is
          // older history above (both styled in theme.ts).
          {...(Platform.OS === 'web' ? ({ dataSet: { chatScroll: '1', scrolled: scrolledUp ? '1' : '0' } } as object) : {})}
          data={displayRows}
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
            maxWidth: desktop ? chatColumn() : undefined,
            width: '100%',
            alignSelf: 'center',
          }}
          ListFooterComponent={messages.length === 0 ? <EmptyThread conversation={conversation} /> : undefined}
          renderItem={({ item }) => {
            const node =
              item.type === 'day' ? (
                <DayDivider label={item.label} desktop={desktop} />
              ) : item.type === 'system' ? (
                <SystemNote
                  owner={conversation.myRole === 'owner'}
                  message={item.message}
                  meId={user?.id}
                  menuOpen={menu?.message.id === item.message.id}
                  onOpenMenu={(point) => setMenu({ message: item.message, point })}
                  onJumpTo={(id) => void jumpTo(id)}
                  desktop={desktop}
                  selected={selection.includes(item.message.id)}
                  selectionMode={selection.length > 0}
                  onToggleSelect={selectable(item.message) ? () => toggleSelected(item.message.id) : undefined}
                />
              ) : item.type === 'call' ? (
                <CallNote
                  message={item.message}
                  meId={user?.id}
                  menuOpen={menu?.message.id === item.message.id}
                  onOpenMenu={(point) => setMenu({ message: item.message, point })}
                  desktop={desktop}
                  selected={selection.includes(item.message.id)}
                  selectionMode={selection.length > 0}
                  onToggleSelect={() => toggleSelected(item.message.id)}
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
              );
            // A message that was just deleted: keep its node while it turns to dust.
            if (item.type !== 'day' && Platform.OS === 'web' && ghostIds.has(item.message.id))
              return (
                <Dissolve>{node}</Dissolve>
              );
            return node;
          }}
        />
      )}
      {floating && !searching && (
        <View pointerEvents="box-none" style={{ position: 'absolute', top: floatHeader ? headerHeight : listTop, start: 0, end: 0, zIndex: 7 }}>
          <View pointerEvents="box-none" onLayout={(e) => setBarsHeight(e.nativeEvent.layout.height)}>
            {!flat && pinnedBannerNode}
            <JoinCallBanner conversation={conversation} desktop={desktop} />
            {!!conversation.secret && <SecretBanner conversation={conversation} desktop={desktop} />}
          </View>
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
            glideTo(back ?? 0);
          }}
        />
      )}
      {/* Telegram's floating bars: a soft shade behind them. Selecting keeps it; it belongs to the edge. */}
      {floatHeader && <EdgeShade edge="top" height={headerHeight + overlayRoom + 28} />}
      {flat && floatDock && !searching && <EdgeShade edge="bottom" height={dockHeight + 28} />}
      {/* Liquid Glass on the web: the composer floats over the thread, so messages scroll on under its
          glass (user request, like Telegram). Native keeps it in the flow, where the keyboard moves it. */}
      <View
        pointerEvents="box-none"
        onLayout={(e) => setDockHeight(e.nativeEvent.layout.height)}
        {...(Platform.OS === 'web' ? ({ dataSet: { noSwipeBack: '1' } } as object) : {})}
        // Hidden while searching, not taken away: a file or a reply waiting in it stays.
        style={[floatDock ? { position: 'absolute', start: 0, end: 0, bottom: 0, zIndex: 4 } : null, searching ? { display: 'none' } : null]}>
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
              glideTo(0);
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
        <MessageMenu key={menu.message.id + '-' + menu.point.x + '-' + menu.point.y}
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
          messages={forwardable}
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
            backgroundColor: colors.base,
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
    </SwipeBack>
  );
}
