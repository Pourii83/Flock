import { getSwipeLoop } from '@/lib/chat-prefs';
import { deleteChat } from '@/lib/delete-chat';
import { DESK_SLIDE, SLIDE_DISTANCE, SLIDE_SPRING, slideIn, slideOpacity, slideSide } from '@/lib/page-slide';
import { compareConversations } from '@/lib/conversation-order';
import { router, useFocusEffect } from 'expo-router';
import { Children, cloneElement, isValidElement, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Animated, FlatList, Modal, PanResponder, Platform, RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { Pressable } from '@/components/pressable';

import { ContextMenu, type ContextMenuItem } from '@/components/context-menu';
import { ChangelogModal, UpdateBanner } from '@/components/update-banner';
import { attachmentSource } from '@/lib/attachments';
import { useDraft, useDraftTimes } from '@/lib/drafts';
import { shortTime } from '@/lib/format';
import { plainPreview, systemText } from '@/lib/system-message';
import type { Conversation, Message } from '@/lib/types';
import { useAuth } from '@/state/auth';
import { chatStore, useChat } from '@/state/chat-store';
import { barLift, chosenChip, clear, colors, controlRadius, desktopGlide, floatsPanes, fonts, liquidFull, liquidWeb, material, radius, slidesHighlight, tabBarRoom } from '@/theme';
import { chatRowInk, chatRowSkin } from '@/skins/chat-row';
import { ConversationAvatar, MegaphoneIcon, isSavedConversation } from './avatar';
import { TabItem } from './controls';
import { useSlidingHighlight } from './controls/sliding';
import { Button, Chip, CHIP_HEIGHT, Icon, IconButton, PushPin, SearchBar, T, Tooltip, UnreadBadge } from './ui';
import { VideoThumb } from './video-thumb';
import { VoiceBar } from './voice-bar';
import { InstallTip } from './install-tip';
import { MobileHeader } from './shell';
import { t, num, isRTL } from '@/lib/i18n';
import { FlockLoader } from './loader';

type Filter = 'all' | 'unread' | 'people' | 'groups' | 'channels';
/** The filters in tab order (a swipe steps through them). */
const FILTERS: Filter[] = ['all', 'unread', 'people', 'groups', 'channels'];
/**
 * The filter a swipe lands on. Toward the end of the row is "next" (a leftward swipe in English,
 * rightward in Persian). Past either end it stays put, unless the loop setting is on: then it wraps
 * (user request; off by default).
 */
function nextFilter(current: Filter, dx: number): Filter {
  const forward = isRTL() ? dx > 0 : dx < 0;
  const index = FILTERS.indexOf(current) + (forward ? 1 : -1);
  if (index >= 0 && index < FILTERS.length) return FILTERS[index]!;
  return getSwipeLoop() ? FILTERS[(index + FILTERS.length) % FILTERS.length]! : current;
}

/** Window coordinates of a press. react-native-web exposes clientX/clientY or pageX/pageY. */
function pressPoint(event: any): { x: number; y: number } {
  const native = event?.nativeEvent ?? event ?? {};
  const web = typeof window !== 'undefined' ? (window as any).event : undefined;
  const x = native.pageX ?? native.clientX ?? event?.pageX ?? event?.clientX ?? web?.clientX;
  const y = native.pageY ?? native.clientY ?? event?.pageY ?? event?.clientY ?? web?.clientY;
  return typeof x === 'number' && typeof y === 'number' ? { x, y } : { x: 24, y: 120 };
}

function useFilteredConversations(query: string, filter: Filter) {
  const all = useChat((s) => s.conversations);
  const draftTimes = useDraftTimes();
  // A chat with an unsent draft moves up to when the draft was started (pinned chats stay first).
  const conversations = useMemo(() => {
    if (!Object.keys(draftTimes).length) return all;
    const at = (c: Conversation) => Math.max(c.updatedAt, draftTimes[c.id] ?? 0);
    return [...all].sort((a, b) => compareConversations(a, b, at));
  }, [all, draftTimes]);
  return useMemo(() => {
    const q = query.trim().toLowerCase();
    return conversations.filter((c) => {
      if (filter === 'unread' && c.unreadCount === 0) return false;
      if (filter === 'people' && (c.type !== 'direct' || isSavedConversation(c))) return false;
      if (filter === 'groups' && c.type !== 'group') return false;
      if (filter === 'channels' && c.type !== 'channel') return false;
      if (!q) return true;
      return (
        (isSavedConversation(c) ? t('Saved Messages') : c.name).toLowerCase().includes(q) ||
        c.members.some((m) => m.username.toLowerCase().includes(q)) ||
        (c.lastMessage?.kind === 'file' ? c.lastMessage.attachment?.name : c.lastMessage?.kind === 'text' ? c.lastMessage.body : '')?.toLowerCase().includes(q)
      );
    });
  }, [conversations, query, filter]);
}

function Preview({ c, meId, typing, draft, ink }: { c: Conversation; meId?: string; typing: boolean; draft?: string; /** One colour for all of it (a selected Telegram row). */ ink?: string }) {
  if (typing)
    return (
      <T variant="body" color={ink ?? colors.amberText} numberOfLines={1} style={{ flex: 1 }}>
        {t('typing…')}
      </T>
    );
  if (draft)
    return (
      <T variant="body" color={ink ?? colors.textMuted} numberOfLines={1} style={{ flex: 1, fontSize: 15 }}>
        <T variant="body" color={ink ?? colors.danger} style={{ fontSize: 15 }}>
          {`${t('Draft:')} `}
        </T>
        {draft.replace(/\s+/g, ' ')}
      </T>
    );
  const m = c.lastMessage;
  if (!m)
    return (
      <T variant="body" color={ink ?? colors.textDim} numberOfLines={1} style={{ flex: 1 }}>
        {t('Say hello 👋')}
      </T>
    );
  if (m.kind === 'system')
    return (
      <T variant="body" color={ink ?? colors.textMuted} numberOfLines={1} style={{ flex: 1, fontStyle: 'italic' }}>
        {systemText(m.body)}
      </T>
    );
  const media = m.kind === 'file' ? previewMedia(m) : null;
  const isImage = m.kind === 'file' && !!m.attachment?.mimeType.startsWith('image/');
  const isVideo = m.kind === 'file' && !!m.attachment?.mimeType.startsWith('video/');
  const preview =
    m.kind === 'file' && m.attachment?.mimeType.startsWith('audio/')
      ? `🎤 ${t('Voice message')}`
      : isImage
        ? t('Photo')
        : isVideo
          ? t('Video')
          : m.kind === 'file'
            ? t('File: {name}', { name: m.attachment?.name ?? t('File') })
            : m.kind === 'call_invite'
              ? t('Group call invitation')
              : plainPreview(m.body);
  const mine = m.senderId === meId;
  const read = mine && c.othersReadAt >= m.createdAt;
  const sender = c.type === 'group' && !mine ? `${c.members.find((u) => u.id === m.senderId)?.displayName.split(' ')[0]}: ` : '';
  return (
    <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      {mine && <Icon name={read ? 'check-circle' : 'check'} size={14} color={ink ?? (read ? colors.teal : colors.textMuted)} />}
      {media && (
        <View style={{ width: 18, height: 18, borderRadius: 4, overflow: 'hidden', backgroundColor: colors.surfaceHigh, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          {media === 'image' ? (
            <Image source={attachmentSource(m.attachment!.url!)} style={{ width: 18, height: 18 }} contentFit="cover" />
          ) : Platform.OS === 'web' ? (
            <VideoThumb url={m.attachment!.url!} size={m.attachment!.size} mimeType={m.attachment!.mimeType} />
          ) : (
            <Icon name="film" size={11} color={ink ?? colors.textMuted} />
          )}
        </View>
      )}
      <T variant="body" color={ink ?? (c.unreadCount ? colors.text : colors.textMuted)} numberOfLines={1} style={{ flex: 1, fontSize: 15 }}>
        {sender}
        {preview}
      </T>
    </View>
  );
}

/**
 * A quick look at a chat without opening it: Alt+click on the web, long-press on phones. The thread is
 * read-only here and nothing gets marked as read.
 */
/** A photo or video the preview can show as a picture: not a secret chat's sealed file, not expired. */
function previewMedia(m: Message): 'image' | 'video' | null {
  const a = m.kind === 'file' ? m.attachment : undefined;
  if (!a?.url || a.expired || a.sealed) return null;
  return a.mimeType.startsWith('image/') ? 'image' : a.mimeType.startsWith('video/') ? 'video' : null;
}

function ChatPreviewDialog({ c, visible, onClose, onOpen }: { c: Conversation; visible: boolean; onClose: () => void; onOpen: () => void }) {
  return (
    <Modal transparent animationType={Platform.OS === 'web' ? 'none' : 'fade'} visible={visible} onRequestClose={onClose}>
      {/* On the web the Modal has no animation of its own: the scrim fades in and the card grows into place
          (Flock Issues: the preview popped open stiffly). */}
      <View
        style={{ flex: 1, backgroundColor: colors.scrim, alignItems: 'center', justifyContent: 'center', padding: 24 }}
        {...(Platform.OS === 'web' ? ({ dataSet: { appear: 'fade' } } as object) : {})}>
        <Pressable accessibilityLabel={t('Close')} onPress={onClose} style={StyleSheet.absoluteFill} />
        {visible && <ChatPreviewContent c={c} onClose={onClose} onOpen={onOpen} />}
      </View>
    </Modal>
  );
}

function ChatPreviewContent({ c, onClose, onOpen }: { c: Conversation; onClose: () => void; onOpen: () => void }) {
  const { user } = useAuth();
  const messages = useChat((s) => s.messages[c.id]);
  const hasMore = useChat((s) => s.hasMore[c.id]);
  const typing = useChat((s) => (s.typing[c.id]?.length ?? 0) > 0);
  const name = isSavedConversation(c) ? t('Saved Messages') : c.name;
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [positionedFor, setPositionedFor] = useState<string | null>(null);
  const unreadDividerY = useRef<number | null>(null);
  const fetchingUnread = useRef(false);

  // Peeking loads the thread if it was never opened; it stays unread.
  useEffect(() => {
    if (!messages?.length) {
      void chatStore.loadMessages(c.id).catch(() => {});
    }
  }, [c.id, messages?.length]);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const list = useMemo(() => messages ?? [], [messages]);
  const firstUnreadId = useMemo(() => {
    if (!c.unreadCount || list.length === 0) return null;
    let remaining = c.unreadCount;
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i]!;
      if (m.senderId !== user?.id) remaining--;
      if (remaining <= 0) return m.id;
    }
    return list[Math.max(0, list.length - c.unreadCount)]?.id ?? list[0]!.id;
  }, [c.unreadCount, list, user?.id]);

  // If there are more unread messages than currently loaded, fetch older batches so preview starts at the first unread.
  useEffect(() => {
    if (!c.unreadCount || !hasMore || fetchingUnread.current || list.length === 0) return;
    const incomingCount = list.filter((m) => m.senderId !== user?.id).length;
    if (incomingCount >= c.unreadCount || list.length >= 200) return;
    fetchingUnread.current = true;
    void chatStore
      .loadOlder(c.id)
      .catch(() => {})
      .finally(() => {
        fetchingUnread.current = false;
      });
  }, [c.id, c.unreadCount, hasMore, list, user?.id]);

  // Position once per open: jump to the first unread message when unread > 0, otherwise open at the bottom.
  useEffect(() => {
    if (list.length === 0 || positionedFor === c.id) return;
    if (firstUnreadId && unreadDividerY.current === null) return;
    const id = setTimeout(() => {
      if (firstUnreadId && unreadDividerY.current !== null) {
        scrollRef.current?.scrollTo({ y: Math.max(0, unreadDividerY.current - 12), animated: false });
      } else {
        scrollRef.current?.scrollToEnd({ animated: false });
      }
      setPositionedFor(c.id);
    }, 30);
    return () => clearTimeout(id);
  }, [c.id, list.length, firstUnreadId, positionedFor]);

  const loadEarlier = async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      await chatStore.loadOlder(c.id);
    } finally {
      setLoadingMore(false);
    }
  };

  const group = c.type !== 'direct';
  return (
    <View
      style={{
        width: '100%',
        maxWidth: 420,
        maxHeight: '78%',
        borderRadius: radius.xl,
        borderWidth: 1,
        borderColor: colors.surfaceHigh,
        backgroundColor: colors.rail,
        ...material('float'),
        padding: 18,
        gap: 14,
      }}
      {...(Platform.OS === 'web' ? ({ dataSet: { appear: 'pop' } } as object) : {})}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <ConversationAvatar conversation={c} meId={user?.id} size={44} ringBg={colors.rail} />
        <View style={{ flex: 1, gap: 2 }}>
          <T variant="labelLg" numberOfLines={1}>
            {name}
          </T>
          <T variant="bodySm" color={colors.textMuted} numberOfLines={1}>
            {t('Chat preview')}
            {group ? ` · ${t('{n} members', { n: num(c.members.length) })}` : ''}
          </T>
        </View>
        <IconButton name="x" label={t('Close')} onPress={onClose} size={32} iconSize={16} />
      </View>

      <ScrollView
        ref={scrollRef}
        style={{ flexGrow: 0 }}
        contentContainerStyle={{ gap: 8 }}
        onContentSizeChange={() => {
          if (positionedFor === c.id || list.length === 0) return;
          if (!firstUnreadId) {
            scrollRef.current?.scrollToEnd({ animated: false });
            setPositionedFor(c.id);
          }
        }}>
        {hasMore && list.length > 0 && (
          <Pressable onPress={() => void loadEarlier()} disabled={loadingMore} style={{ alignSelf: 'center', paddingVertical: 6, paddingHorizontal: 12 }}>
            <T variant="labelSm" color={colors.amberText}>
              {loadingMore ? t('Loading…') : t('Load earlier messages')}
            </T>
          </Pressable>
        )}
        {list.length === 0 ? (
          <T variant="body" color={colors.textMuted} style={{ textAlign: 'center', paddingVertical: 18 }}>
            {typing ? t('typing…') : t('Say hello 👋')}
          </T>
        ) : (
          list.map((m) => {
            const mine = m.senderId === user?.id;
            const sender = !mine && group ? chatStore.memberName(c.id, m.senderId) : '';
            const media = previewMedia(m);
            const caption = media ? (m.body ?? '').trim() : '';
            const text = media
              ? caption && caption !== m.attachment?.name.trim()
                ? plainPreview(caption)
                : ''
              : m.kind === 'file'
                ? m.attachment?.mimeType.startsWith('audio/')
                  ? `🎤 ${t('Voice message')}`
                  : `📎 ${m.attachment?.name ?? t('File')}`
                : m.kind === 'system'
                  ? systemText(m.body)
                  : plainPreview(m.body);
            const showUnreadHere = firstUnreadId === m.id;
            return (
              <View
                key={m.id}
                onLayout={
                  showUnreadHere
                    ? (e) => {
                        unreadDividerY.current = e.nativeEvent.layout.y;
                        if (positionedFor !== c.id) {
                          scrollRef.current?.scrollTo({ y: Math.max(0, e.nativeEvent.layout.y - 12), animated: false });
                          setPositionedFor(c.id);
                        }
                      }
                    : undefined
                }
                style={{ gap: 6 }}>
                {showUnreadHere && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}>
                    <View style={{ flex: 1, height: 1, backgroundColor: colors.amber }} />
                    <T variant="labelSm" color={colors.amberText}>
                      {t('Unread messages')}
                    </T>
                    <View style={{ flex: 1, height: 1, backgroundColor: colors.amber }} />
                  </View>
                )}
                <View style={{ alignItems: mine ? 'flex-end' : 'flex-start' }}>
                  <View
                    style={{
                      maxWidth: '85%',
                      paddingHorizontal: media ? 4 : 12,
                      paddingVertical: media ? 4 : 8,
                      gap: 6,
                      borderRadius: 14,
                      backgroundColor: mine ? colors.amberSoft : colors.bubble !== colors.rail ? colors.bubble : colors.surfaceHigh,
                      borderWidth: mine ? 0 : 1,
                      borderColor: colors.border,
                    }}>
                    {!!sender && (
                      <T variant="labelSm" color={colors.amberText} numberOfLines={1} style={media ? { paddingHorizontal: 8, paddingTop: 4 } : undefined}>
                        {sender}
                      </T>
                    )}
                    {/* Photos and videos show as themselves, like in the chat (user request). */}
                    {media && (
                      <View style={{ width: 220, aspectRatio: 4 / 3, borderRadius: 10, overflow: 'hidden', backgroundColor: colors.surfaceHigh, alignItems: 'center', justifyContent: 'center' }}>
                        {media === 'image' ? (
                          <Image source={attachmentSource(m.attachment!.url!)} style={{ width: '100%', height: '100%' }} contentFit="cover" />
                        ) : (
                          <>
                            <VideoThumb url={m.attachment!.url!} size={m.attachment!.size} mimeType={m.attachment!.mimeType} />
                            <View style={{ position: 'absolute', width: 40, height: 40, borderRadius: 20, backgroundColor: colors.glass, alignItems: 'center', justifyContent: 'center' }}>
                              <Icon name="play" size={18} />
                            </View>
                          </>
                        )}
                      </View>
                    )}
                    {!!text && (
                      <T variant="body" color={mine ? colors.onAmberSoft : colors.text} style={media ? { paddingHorizontal: 8, paddingBottom: 4 } : undefined}>
                        {text}
                      </T>
                    )}
                  </View>
                </View>
              </View>
            );
          })
        )}
      </ScrollView>

      {/* The long-press menu's actions stay reachable from here. */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Button title={c.pinned ? t('Unpin') : t('Pin')} variant="ghost" size="sm" onPress={() => void chatStore.setPinned(c.id, !c.pinned)} />
        <Button title={c.muted ? t('Unmute') : t('Mute')} variant="ghost" size="sm" onPress={() => void chatStore.setMuted(c.id, !c.muted)} />
        <Button title={t('Mark as read')} variant="ghost" size="sm" disabled={!c.unreadCount} onPress={() => chatStore.markRead(c.id)} />
        <Button title={t('Delete chat')} variant="ghost" size="sm" onPress={() => void deleteChat(c).catch(() => {})} />
      </View>
      <Button title={t('Open chat')} icon="message-square" onPress={onOpen} />
    </View>
  );
}


/** How much of a chat's last message its hover label shows. */
const HOVER_CHARS = 128;
const clip = (text: string, n: number) => (text.length > n ? `${text.slice(0, n).trimEnd()}…` : text);

export function ChatRow({
  c,
  selected,
  onPress,
  card,
  canMoveUp,
  canMoveDown,
}: {
  /** Pinned chats: whether there's another pin above / below to swap with. */
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  c: Conversation;
  selected?: boolean;
  onPress: () => void;
  /** Mobile renders each row as a rounded card (Stitch mobile list). */
  card?: boolean;
}) {
  const { user } = useAuth();
  const typing = useChat((s) => (s.typing[c.id]?.length ?? 0) > 0);
  // The open chat shows its draft in its own composer; every other chat shows it here.
  const draft = useDraft(c.id);
  const unread = c.unreadCount > 0;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [preview, setPreview] = useState(false);
  const pressAt = useRef({ x: 0, y: 0 });
  const avatarRef = useRef<ComponentRef<typeof View>>(null);
  // Alt+click peeks at the chat instead of opening it (web). Listened to on the element itself: the
  // press handler never fires while a modifier key is held, and onClick isn't passed through.
  const rowRef = useRef<ComponentRef<typeof Pressable>>(null);
  useEffect(() => {
    const node = rowRef.current as unknown as HTMLElement | null;
    if (Platform.OS !== 'web' || !node?.addEventListener) return;
    const onClick = (event: MouseEvent) => {
      if (!event.altKey) return;
      event.preventDefault();
      event.stopPropagation();
      setPreview(true);
    };
    node.addEventListener('click', onClick, true);
    return () => node.removeEventListener('click', onClick, true);
  }, []);
  const name = isSavedConversation(c) ? t('Saved Messages') : c.name;
  // Telegram Web's list: rounded rows; the open chat is filled with the accent, its text white.
  const onBlue = chatRowInk(!!selected, !!card);

  // Right-click on desktop (and the actions row in the preview): pin, mute and mark-read.
  const openMenu = (event: any) => {
    event?.preventDefault?.();
    setMenu(pressPoint(event));
  };
  const items: ContextMenuItem[] = [
    { icon: 'eye', label: t('Quick Preview'), onPress: () => setPreview(true) },
    { pin: true, label: c.pinned ? t('Unpin') : t('Pin'), onPress: () => void chatStore.setPinned(c.id, !c.pinned) },
    { icon: c.muted ? 'bell' : 'bell-off', label: c.muted ? t('Unmute') : t('Mute'), onPress: () => void chatStore.setMuted(c.id, !c.muted) },
    // Pinned chats can be reordered: one place up or down among the pins.
    ...(c.pinned && canMoveUp ? [{ icon: 'arrow-up' as const, label: t('Move up'), onPress: () => void chatStore.movePinned(c.id, -1) }] : []),
    ...(c.pinned && canMoveDown ? [{ icon: 'arrow-down' as const, label: t('Move down'), onPress: () => void chatStore.movePinned(c.id, 1) }] : []),
    { icon: 'check-circle', label: t('Mark as read'), disabled: !unread, onPress: () => chatStore.markRead(c.id) },
    { icon: 'trash-2', label: t('Delete chat'), danger: true, onPress: () => void deleteChat(c).catch(() => {}) },
  ];

  // Desktop: hovering a chat shows the start of its last message (Flock Issues), the row being one line.
  const last = c.lastMessage;
  const hoverText = !card && !typing && last?.kind === 'text' ? clip(plainPreview(last.body).replace(/\s+/g, ' ').trim(), HOVER_CHARS) : '';
  const row = (
      <Pressable
        onPress={() => onPress()}
        // Long-press on a phone: on the picture it peeks at the chat; anywhere else it opens the chat's
        // menu (pin, mute, mark read), a phone having no right click (Flock Issues).
        onPressIn={(e: any) => {
          pressAt.current = { x: e?.nativeEvent?.pageX ?? 0, y: e?.nativeEvent?.pageY ?? 0 };
        }}
        onLongPress={() => {
          const at = pressAt.current;
          const box = avatarRef.current;
          if (!box) return setPreview(true);
          box.measureInWindow((x, y, w, h) => {
            const onPicture = at.x >= x - 6 && at.x <= x + w + 6 && at.y >= y - 6 && at.y <= y + h + 6;
            if (onPicture) setPreview(true);
            else setMenu(at);
          });
        }}
        delayLongPress={400}
        accessibilityRole="button"
        accessibilityLabel={name}
        ref={rowRef}
        {...(Platform.OS === 'web' ? ({ dataSet: { chatRow: '1' } } as object) : {})}
        // A phone's browser also reports a long press as a right click: the long press handles it there.
        {...(Platform.OS === 'web' ? { onContextMenu: card ? (e: any) => e?.preventDefault?.() : openMenu } : {})}
        style={({ hovered, pressed }: any) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: 14,
          paddingHorizontal: 14,
          // The 3px amber edge is 2px thicker than the others' 1px: take it back so the content doesn't shift.
          paddingStart: selected ? 12 : 14,
          paddingVertical: card ? 16 : 12,
          minHeight: 68,
          borderRadius: radius.lg,
          // Stitch: phone rows are cards; the open chat on desktop is a card with a soft amber edge.
          backgroundColor: pressed ? colors.surfaceHigh : selected || card ? colors.surface : hovered ? colors.hover : 'transparent',
          borderWidth: 1,
          borderColor: selected ? colors.amberGlow : card ? colors.border : 'transparent',
          // The open chat is marked by its leading edge drawn as one amber line.
          borderStartWidth: selected ? 3 : 1,
          borderStartColor: selected ? colors.amber : card ? colors.border : 'transparent',
          // Desktop rows run the full width of the list, past the header's padding.
          marginHorizontal: card ? 0 : -8,
          ...chatRowSkin({ selected: !!selected, card: !!card, pressed, hovered }),
        })}>
        <View ref={avatarRef} collapsable={false}>
          <ConversationAvatar conversation={c} meId={user?.id} size={card ? 52 : 48} ringBg={selected ? colors.surface : colors.canvas} />
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {!!c.secret && <Icon name="lock" size={13} color={colors.teal} />}
            <T variant="labelLg" color={onBlue} numberOfLines={1} style={{ flexShrink: 1, fontSize: card ? 17 : 15, fontFamily: unread ? fonts.bold : fonts.medium }}>
              {name}
            </T>
            {c.pinned && <PushPin size={12} color={onBlue ?? colors.textMuted} />}
            {c.muted && <Icon name="bell-off" size={12} color={onBlue ?? colors.textMuted} />}
            <View style={{ flex: 1 }} />
            <T variant="label" color={onBlue ?? (unread ? colors.amberText : colors.textMuted)} style={{ fontVariant: ['tabular-nums'] }}>
              {shortTime(c.updatedAt)}
            </T>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Preview c={c} meId={user?.id} typing={typing} draft={selected ? undefined : draft.trim() || undefined} ink={onBlue && 'rgba(255, 255, 255, 0.85)'} />
            {unread && c.unreadMention && <T variant="labelLg" color={onBlue ?? colors.amberText}>@</T>}
            <UnreadBadge count={c.unreadCount} style={c.muted ? { backgroundColor: colors.surfaceHighest } : undefined} />
          </View>
        </View>
      </Pressable>
  );

  return (
    <>
      {hoverText ? (
        <Tooltip label={hoverText} side="end" delay={600} lines={6} width={300} style={{ alignSelf: 'stretch' }}>
          {row}
        </Tooltip>
      ) : (
        row
      )}
      <ContextMenu point={menu} items={items} title={name} onClose={() => setMenu(null)} />
      <ChatPreviewDialog
        c={c}
        visible={preview}
        onClose={() => setPreview(false)}
        onOpen={() => {
          setPreview(false);
          onPress();
        }}
      />
    </>
  );
}

/**
 * The filter chips: one row that scrolls sideways when they don't fit, instead of wrapping onto a second
 * line. An edge with more chips beyond it shows a thin accent line, so it's clear the row goes on
 * (user request). Desktop web also shows a thin scrollbar under the chips on hover (CSS in index.html);
 * phones (and the apps) swipe it, with no scrollbar and no space kept for one.
 */
function ChipRow({
  desktop,
  children,
  cueHeight = CHIP_HEIGHT,
  contentStyle,
  activeIndex,
}: {
  desktop: boolean;
  children: ReactNode;
  /** Height of the edge lines: the items' own height. */
  cueHeight?: number;
  contentStyle?: StyleProp<ViewStyle>;
  /** The chosen item: scrolled into view when it changes (a swipe can pick one that is off screen). */
  activeIndex?: number;
}) {
  const [box, setBox] = useState({ view: 0, content: 0, x: 0 });
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const items = useRef<(ComponentRef<typeof View> | null)[]>([]);
  const itemX = useRef<number[]>([]);
  useEffect(() => {
    if (activeIndex === undefined) return;
    const node = items.current[activeIndex] as unknown as { scrollIntoView?: (options: object) => void } | null;
    if (Platform.OS === 'web' && node?.scrollIntoView) node.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
    else scrollRef.current?.scrollTo({ x: Math.max(0, (itemX.current[activeIndex] ?? 0) - box.view / 2), animated: true });
  }, [activeIndex, box.view]);
  // A mouse wheel or a drag scrolls the row sideways (user request: an easy scroll for the desktop tabs). Wheel only
  // while the row overflows and the wheel moves up/down; a sideways trackpad swipe keeps its own way.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const node = (scrollRef.current as unknown as { getScrollableNode?: () => HTMLElement | null } | null)?.getScrollableNode?.();
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      if (node.scrollWidth <= node.clientWidth + 1 || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      event.preventDefault();
      // Down moves toward the end of the row, which is leftward in Persian.
      node.scrollBy({ left: (isRTL() ? -1 : 1) * event.deltaY, behavior: 'smooth' });
    };
    // Holding the mouse button down on the row and dragging pulls it left or right (user request). Past a
    // few pixels it counts as a drag, and the click that ends it doesn't pick the tab under the pointer
    // (react-native-web presses on `click`, which this stops before it reaches React).
    let drag: { x: number; left: number; moved: boolean } | null = null;
    let swallowClick = false;
    // A drag must not select the labels' text: react-native-web drops a press while text is selected,
    // so the first click after a drag did nothing.
    node.style.userSelect = 'none';
    const onDown = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || event.button !== 0 || node.scrollWidth <= node.clientWidth + 1) return;
      drag = { x: event.clientX, left: node.scrollLeft, moved: false };
      // Held: an open hand; moving: a closed one (user request). The attribute's CSS (theme.ts) wins over
      // the chips' own pointer cursor.
      node.dataset.hdrag = 'grab';
    };
    const onMove = (event: PointerEvent) => {
      if (!drag) return;
      const dx = event.clientX - drag.x;
      if (!drag.moved) {
        if (Math.abs(dx) < 5) return;
        drag.moved = true;
        node.dataset.hdrag = 'grabbing';
        window.getSelection()?.removeAllRanges();
      }
      node.scrollLeft = drag.left - dx;
    };
    const onUp = () => {
      if (drag?.moved) {
        swallowClick = true;
        setTimeout(() => (swallowClick = false), 0);
      }
      drag = null;
      delete node.dataset.hdrag;
    };
    const onClick = (event: MouseEvent) => {
      if (!swallowClick) return;
      swallowClick = false;
      event.stopPropagation();
      event.preventDefault();
    };
    const onDragStart = (event: DragEvent) => event.preventDefault();
    node.addEventListener('wheel', onWheel, { passive: false });
    node.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    node.addEventListener('click', onClick, true);
    node.addEventListener('dragstart', onDragStart);
    return () => {
      node.removeEventListener('wheel', onWheel);
      node.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      node.removeEventListener('click', onClick, true);
      node.removeEventListener('dragstart', onDragStart);
    };
  }, []);
  // RTL web reports the offset as negative from the start edge, so only its size counts.
  const room = box.content - box.view;
  const moreAtStart = room > 1 && Math.abs(box.x) > 1;
  const moreAtEnd = room > 1 && Math.abs(box.x) < room - 1;
  const rtl = isRTL();
  const fade = (edge: 'start' | 'end') => (
    <LinearGradient
      pointerEvents="none"
      // Soft edge fade matching the rail surface rather than a hard accent bar over text.
      colors={[colors.rail, clear(colors.rail)]}
      // From the edge inward: the physical direction flips in Persian, where "start" is the right side.
      start={{ x: (edge === 'start') !== rtl ? 0 : 1, y: 0 }}
      end={{ x: (edge === 'start') !== rtl ? 1 : 0, y: 0 }}
      style={{ position: 'absolute', top: 0, height: cueHeight, width: 18, [edge]: 0 }}
    />
  );
  // Liquid Glass & Telegram (the pill filters): one capsule holds the row, like the phone tab bar,
  // with no accent cue lines or horizontal scrollbar underneath (drag/wheel/swipe moves it).
  const capsule = floatsPanes() && activeIndex !== undefined;
  // Liquid Glass on the web: one highlight slides under the chosen chip, inside the scrolling content
  // so it scrolls with the chips (the tab bar's, useSlidingHighlight). It may swell only into the 4px
  // the content keeps above and below the chips: the scroll box clips the rest.
  // Phones too (Telegram and Liquid Glass): the chosen chip used to light up in one frame there.
  const slide = capsule && (slidesHighlight() || Platform.OS !== 'web');
  const lens = slide && liquidWeb() && liquidFull();
  const { pill, drop, still, glide, itemLayout, pressIn, pressOut } = useSlidingHighlight(activeIndex ?? 0, { lens, tall: 8 / CHIP_HEIGHT - 0.02 });
  const highlight = { position: 'absolute', left: 0, top: 0, borderRadius: radius.pill, willChange: 'transform, width, opacity' } as const;
  return (
    <View
      style={[
        { flexGrow: desktop ? 1 : 0, flexShrink: 1, minWidth: 0 },
        capsule && [
          {
            borderRadius: radius.pill,
            borderWidth: 1,
            borderColor: colors.border,
            ...barLift('bar'),
            ...(slide ? { paddingHorizontal: 4 } : { padding: 4 }),
            overflow: 'hidden',
          },
        ],
      ]}>
      <ScrollView
        ref={scrollRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        {...(Platform.OS === 'web' ? ({ dataSet: { chatScroll: '1' } } as object) : {})}
        onLayout={(e) => {
          const view = e.nativeEvent.layout.width;
          setBox((b) => (b.view === view ? b : { ...b, view }));
        }}
        onContentSizeChange={(content) => setBox((b) => (b.content === content ? b : { ...b, content }))}
        onScroll={(e) => {
          const x = e.nativeEvent.contentOffset.x;
          setBox((b) => (b.x === x ? b : { ...b, x }));
        }}
        scrollEventThrottle={16}
        contentContainerStyle={[{ gap: capsule ? 2 : 8 }, slide ? { paddingVertical: 4 } : null, contentStyle]}>
        {slide &&
          (Platform.OS === 'web' ? (
            <View ref={pill} pointerEvents="none" style={[highlight as object, chosenChip()]} />
          ) : (
            <Animated.View
              pointerEvents="none"
              style={[
                { position: 'absolute', borderRadius: radius.pill, left: glide.x, top: glide.y, width: glide.w, height: glide.h, opacity: still ? 1 : 0, transform: [{ scaleX: glide.swell.interpolate({ inputRange: [0, 1], outputRange: [1, 1.14] }) }, { scaleY: glide.swell.interpolate({ inputRange: [0, 1], outputRange: [1, 1.1] }) }] },
                chosenChip(),
              ]}
            />
          ))}
        {activeIndex === undefined
          ? children
          : Children.map(children, (child, index) => (
              <View
                ref={(node) => {
                  items.current[index] = node;
                }}
                onLayout={(e) => {
                  itemX.current[index] = e.nativeEvent.layout.x + e.nativeEvent.layout.width / 2;
                  if (slide) itemLayout(index)(e);
                }}>
                {slide && isValidElement(child)
                  ? cloneElement(child as React.ReactElement<{ slid?: boolean; onPressIn?: () => void; onPressOut?: () => void }>, {
                      slid: true,
                      ...(lens ? { onPressIn: () => pressIn(index), onPressOut: pressOut } : {}),
                    })
                  : child}
              </View>
            ))}
        {lens && (
          // Above the chips, so its rim bends their labels.
          <View ref={drop} pointerEvents="none" style={[highlight as object, { opacity: 0, backgroundColor: 'rgba(255, 255, 255, 0.04)', ...material('drop') }]} />
        )}
      </ScrollView>
      {moreAtStart && !capsule && fade('start')}
      {moreAtEnd && !capsule && fade('end')}
    </View>
  );
}

const TAB_HEIGHT = 38;

/**
 * Desktop filters as text tabs under the search field (user request: a cleaner desktop header than
 * the phone's pills). They share the width evenly; on a narrow column they scroll like the pills,
 * with the same accent edge lines. The active tab is underlined in the accent color.
 */
function FilterTabs({ tabs, active, onPick }: { tabs: { id: Filter; label: string; count?: number; badge?: number }[]; active: Filter; onPick: (id: Filter) => void }) {
  return (
    <View style={{ borderBottomWidth: 1, borderBottomColor: colors.surfaceHigh }}>
      <ChipRow desktop={false} cueHeight={TAB_HEIGHT} contentStyle={{ gap: 0, flexGrow: 1 }}>
        {tabs.map((tab) => (
          <TabItem key={tab.id} grow label={tab.label} count={tab.count} badge={tab.badge} selected={tab.id === active} onPress={() => onPick(tab.id)} />
        ))}
      </ChipRow>
    </View>
  );
}

export function ChatList({
  variant,
  selectedId,
  onOpen,
  onNewChat,
}: {
  variant: 'mobile' | 'desktop';
  selectedId?: string;
  onOpen: (c: Conversation) => void;
  onNewChat: () => void;
}) {
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const { width } = useWindowDimensions();
  const [swipeX] = useState(() => new Animated.Value(0));
  const [mobileScrolling, setMobileScrolling] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [pullOffset, setPullOffset] = useState(0);
  const listScrollY = useRef(0);
  const folderList = useRef<FlatList<Conversation>>(null);
  const positions = useRef<Partial<Record<Filter, number>>>({});
  useEffect(() => {
    const frame = requestAnimationFrame(() => folderList.current?.scrollToOffset({ offset: positions.current[filter] ?? 0, animated: false }));
    return () => cancelAnimationFrame(frame);
  }, [filter]);
  // Phones on the web: back on Chats from another tab, the list sometimes stayed blank, just the
  // wallpaper (an installed PWA on a Xiaomi phone, Flock Issues): it had measured itself while the tab
  // was hidden and drew no rows. If no row is on screen a moment after coming back, draw it afresh.
  const [listEpoch, setListEpoch] = useState(0);
  const listBox = useRef<ComponentRef<typeof View>>(null);
  const listCount = useRef(0);
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'web') return;
      const timer = setTimeout(() => {
        const node = listBox.current as unknown as HTMLElement | null;
        if (!node || node.clientHeight < 40 || !listCount.current) return;
        if (!node.querySelector('[data-chat-row]')) setListEpoch((n) => n + 1);
      }, 350);
      return () => clearTimeout(timer);
    }, []),
  );
  const pullStartY = useRef<number | null>(null);
  const scrollFadeRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bumpMobileScroll = useCallback(() => {
    setMobileScrolling(true);
    if (scrollFadeRef.current) clearTimeout(scrollFadeRef.current);
    scrollFadeRef.current = setTimeout(() => setMobileScrolling(false), 900);
  }, []);
  const refreshChats = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await chatStore.refreshConversations();
    } finally {
      setRefreshing(false);
      setPullOffset(0);
    }
  }, [refreshing]);
  useEffect(() => () => { if (scrollFadeRef.current) clearTimeout(scrollFadeRef.current); }, []);
  const [newMenu, setNewMenu] = useState<{ x: number; y: number } | null>(null);
  const plusRef = useRef<ComponentRef<typeof View>>(null);
  // The "+" menu opens right under its button (not at the pointer), lining up with the button's
  // outer edge: right edge in English, left edge in Persian where the header is mirrored.
  const openNewMenu = (event: unknown) => {
    const MENU_WIDTH = 190;
    const node = plusRef.current;
    if (!node?.measureInWindow) return setNewMenu(pressPoint(event));
    node.measureInWindow((x, y, w, h) => {
      if (!Number.isFinite(x) || !(w > 0)) return setNewMenu(pressPoint(event));
      setNewMenu({ x: isRTL() ? x : x + w - MENU_WIDTH, y: y + h + 6 });
    });
  };
  const loaded = useChat((s) => s.loaded);
  const all = useChat((s) => s.conversations);
  const list = useFilteredConversations(query, filter);
  useEffect(() => {
    listCount.current = list.length;
  }, [list.length]);
  const unreadCount = all.filter((c) => c.unreadCount > 0).length;
  const peopleCount = all.filter((c) => c.type === 'direct' && !isSavedConversation(c)).length;
  const groupCount = all.filter((c) => c.type === 'group').length;
  const channelCount = all.filter((c) => c.type === 'channel').length;
  const desktop = variant === 'desktop';
  // My pins top to bottom (from all chats, not just the filtered ones), for the Move up/down actions.
  const pinOrder = useMemo(() => all.filter((c) => c.pinned).sort((a, b) => compareConversations(a, b)).map((c) => c.id), [all]);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setQuery('');
  }, []);

  // Esc closes the compact search field, like the old search box did.
  useEffect(() => {
    if (!searchOpen || Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeSearch();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [searchOpen, closeSearch]);

  const newChatItems: ContextMenuItem[] = [
    { icon: 'message-square', label: t('New chat'), onPress: onNewChat },
    { icon: 'users', label: t('New group'), onPress: () => router.push('/new-group') },
    { glyph: (color) => <MegaphoneIcon size={16} color={color} />, label: t('New channel'), onPress: () => router.push({ pathname: '/new-group', params: { kind: 'channel' } }) },
  ];

  // Phones: search and "+" in the top header beside the "Chats" title (the desktop has its own row).
  const actions = (
    <>
      <Tooltip label={searchOpen ? t('Close search') : t('Search')} side="bottom" style={{ alignSelf: 'center' }}>
        <IconButton
          name={searchOpen ? 'x' : 'search'}
          label={searchOpen ? t('Close search') : t('Search')}
          onPress={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
          bg={colors.surface}
          size={38}
          iconSize={17}
          color={colors.text}
          rounded={controlRadius()}
        />
      </Tooltip>
      <Tooltip label={t('New chat')} side="bottom" style={{ alignSelf: 'center' }}>
        <IconButton
          ref={plusRef}
          name="plus"
          label={t('New chat')}
          onPress={openNewMenu}
          size={38}
          iconSize={19}
          color={colors.onAmber}
          bg={colors.amber}
          activeBg={colors.amber}
          rounded={controlRadius()}
        />
      </Tooltip>
    </>
  );

  // Phones: the list follows a sideways swipe; let go past the line (or with a flick) and the next
  // filter's list takes its place at once, coming in from the side the finger came from and springing
  // home with the finger's speed. One motion, and a swipe either way is the other's mirror (the old
  // slide-out, swap, slide-in had the list re-render mid-motion and stutter). A tapped chip slides
  // the same way (pickFilter).
  const [swipe] = useState(() => {
    let cur = { filter, width };
    const back = (velocity = 0) => {
      swipeX.stopAnimation();
      Animated.spring(swipeX, { toValue: 0, velocity, ...SLIDE_SPRING, useNativeDriver: false }).start();
    };
    const responder = PanResponder.create({
      // Only a clearly sideways move: vertical scrolling and taps stay with the list.
      onMoveShouldSetPanResponderCapture: (_e, g) => Math.abs(g.dx) > 14 && Math.abs(g.dx) > Math.abs(g.dy) * 1.6,
      onPanResponderGrant: () => swipeX.stopAnimation(),
      onPanResponderMove: (_e, g) => {
        // Counted from where the swipe was claimed, so the list doesn't jump by the claim distance.
        const dx = g.dx - Math.sign(g.dx) * 14;
        const canStep = nextFilter(cur.filter, g.dx) !== cur.filter;
        swipeX.setValue(canStep ? dx : dx * 0.22);
      },
      onPanResponderRelease: (_e, g) => {
        const target = nextFilter(cur.filter, g.dx);
        const w = Math.max(240, cur.width);
        const committed = (Math.abs(g.dx) > w * 0.18 || (Math.abs(g.vx) > 0.35 && Math.sign(g.vx) === Math.sign(g.dx))) && target !== cur.filter;
        if (!committed) return back(g.vx);
        cur = { ...cur, filter: target };
        setFilter(target);
        // The new list starts as far out on the other side as the old one had come, at least a slide's
        // distance, and keeps the flick's speed on its way home.
        const from = -Math.sign(g.dx) * Math.max(w * SLIDE_DISTANCE, w * 0.5 - Math.abs(g.dx) * 0.5);
        slideIn(swipeX, from, g.vx);
      },
      onPanResponderTerminate: () => back(),
      onPanResponderTerminationRequest: () => false,
    });
    return {
      responder,
      setLatest: (next: typeof cur) => {
        cur = next;
      },
    };
  });
  useEffect(() => {
    swipe.setLatest({ filter, width });
  }, [swipe, filter, width]);

  // Desktop Telegram: a folder's list glides a short way in, like the pages (Flock Issues).
  const deskSlide = desktop && desktopGlide();
  // A tapped filter: on phones its list slides in like a swiped one, from the side its chip lies on.
  const pickFilter = (next: Filter) => {
    if (next === filter) {
      folderList.current?.scrollToOffset({ offset: 0, animated: true });
      return;
    }
    setFilter(next);
    const side = slideSide(FILTERS.indexOf(next) > FILTERS.indexOf(filter));
    if (!desktop) slideIn(swipeX, side * Math.max(240, width) * SLIDE_DISTANCE);
    else if (deskSlide) slideIn(swipeX, side * DESK_SLIDE);
  };

  const chips = (
    <ChipRow desktop={desktop} activeIndex={FILTERS.indexOf(filter)}>
      <Chip label={t('All')} count={all.length} active={filter === 'all'} onPress={() => pickFilter('all')} />
      <Chip label={t('Unread')} dot={unreadCount > 0} active={filter === 'unread'} onPress={() => pickFilter('unread')} />
      <Chip label={t('People')} count={peopleCount} active={filter === 'people'} onPress={() => pickFilter('people')} />
      <Chip label={t('Groups')} count={groupCount} active={filter === 'groups'} onPress={() => pickFilter('groups')} />
      <Chip label={t('Channels')} count={channelCount} active={filter === 'channels'} onPress={() => pickFilter('channels')} />
    </ChipRow>
  );

  // Desktop: search is always there (Esc clears it) with "+" beside it, and the filters sit under it as tabs.
  const desktopTop = (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <SearchBar value={query} onChangeText={setQuery} onEscape={() => setQuery('')} placeholder={t('Search chats…')} style={{ flex: 1, height: 40 }} />
        <Tooltip label={t('New chat')} side="bottom" style={{ alignSelf: 'center' }}>
          <IconButton
            ref={plusRef}
            name="plus"
            label={t('New chat')}
            onPress={openNewMenu}
            size={40}
            iconSize={19}
            color={colors.onAmber}
            bg={colors.amber}
            activeBg={colors.amber}
            rounded={controlRadius()}
          />
        </Tooltip>
      </View>
      {/* Liquid Glass & Telegram use pill filters; Classic keeps underlined text tabs. */}
      {floatsPanes() ? (
        chips
      ) : (
        <FilterTabs
          active={filter}
          onPick={pickFilter}
          tabs={[
            { id: 'all', label: t('All'), count: all.length },
            { id: 'unread', label: t('Unread'), badge: unreadCount },
            { id: 'people', label: t('People'), count: peopleCount },
            { id: 'groups', label: t('Groups'), count: groupCount },
            { id: 'channels', label: t('Channels'), count: channelCount },
          ]}
        />
      )}
    </>
  );

  const floatingChips = !desktop && floatsPanes();
  const header = (
    <View style={{ gap: 12, paddingHorizontal: 16, paddingTop: desktop ? 16 : floatingChips ? 0 : 12, paddingBottom: floatingChips ? 0 : 10 }}>
      {desktop ? desktopTop : !floatingChips ? chips : null}

      {/* New version box: takes the place the sidebar search used to occupy. */}
      <UpdateBanner />

      {!desktop && searchOpen && (
        <SearchBar
          autoFocus
          value={query}
          onChangeText={setQuery}
          onEscape={closeSearch}
          placeholder={t('Search chats, messages, people…')}
          style={{ height: 52, marginTop: 10, marginBottom: floatingChips ? 6 : 0 }}
        />
      )}
    </View>
  );

  const swipeOpacity = desktop ? (deskSlide ? slideOpacity(swipeX, DESK_SLIDE / SLIDE_DISTANCE) : 1) : slideOpacity(swipeX, Math.max(240, width));

  return (
    <View style={{ flex: 1 }}>
      {!desktop && (
        <>
          <MobileHeader title={t('Chats')} actions={actions} />
          {/* Phones: the list owns the screen, so the voice player sits here; inside a chat the thread
              shows it under the header. */}
          <VoiceBar />
          <InstallTip />
        </>
      )}
      {header}
      <View
        style={[{ flex: 1, overflow: 'hidden' }, !desktop && Platform.OS === 'web' ? ({ touchAction: 'pan-y' } as object) : null]}
        {...(desktop ? {} : swipe.responder.panHandlers)}>
        {floatingChips && (
          <View pointerEvents="box-none" style={{ position: 'absolute', top: 8, start: 16, end: 16, zIndex: 10 }}>
            {chips}
          </View>
        )}
        <Animated.View
          ref={listBox}
          style={[{ flex: 1 }, (!desktop || deskSlide) && { transform: [{ translateX: swipeX }], opacity: swipeOpacity }]}
          {...(Platform.OS === 'web'
            ? ({
                onTouchStart: (e: any) => {
                  if (listScrollY.current <= 2 && !refreshing) pullStartY.current = e?.touches?.[0]?.clientY ?? null;
                },
                onTouchMove: (e: any) => {
                  if (pullStartY.current === null || listScrollY.current > 2 || refreshing) return;
                  const dy = (e?.touches?.[0]?.clientY ?? 0) - pullStartY.current;
                  setPullOffset(dy > 0 ? Math.min(72, dy * 0.5) : 0);
                },
                onTouchEnd: () => {
                  if (pullStartY.current === null) return;
                  pullStartY.current = null;
                  if (pullOffset >= 48) void refreshChats();
                  else setPullOffset(0);
                },
              } as object)
            : {})}>
          {(refreshing || pullOffset > 8) && (
            <View style={{ alignItems: 'center', justifyContent: 'center', paddingTop: floatingChips ? 54 : 8, paddingBottom: 6 }}>
              <FlockLoader size={30} color={colors.amberText} style={{ opacity: refreshing ? 1 : Math.min(1, pullOffset / 48) }} />
            </View>
          )}
          <FlatList
            ref={folderList}
            key={listEpoch}
            data={list}
            keyExtractor={(c) => c.id}
            {...(!desktop && Platform.OS === 'web' ? ({ dataSet: { mobileScroll: mobileScrolling ? 'active' : '1' } } as object) : {})}
            showsVerticalScrollIndicator={desktop || mobileScrolling}
            onScroll={(e) => {
              listScrollY.current = e.nativeEvent.contentOffset.y;
              if (!query) positions.current[filter] = listScrollY.current;
              if (!desktop) bumpMobileScroll();
            }}
            scrollEventThrottle={16}
            refreshControl={Platform.OS !== 'web' ? <RefreshControl refreshing={refreshing} onRefresh={() => void refreshChats()} tintColor={colors.amber} /> : undefined}
            contentContainerStyle={{
              ...(list.length === 0 ? { flexGrow: 1 } : {}),
              padding: 16,
              paddingTop: floatingChips ? 60 : 2,
              gap: desktop ? 2 : 8,
              paddingBottom: 24 + (desktop ? 0 : tabBarRoom()),
            }}
            renderItem={({ item }) => (
              <ChatRow
                c={item}
                card={!desktop}
                selected={item.id === selectedId}
                onPress={() => onOpen(item)}
                canMoveUp={item.pinned && pinOrder.indexOf(item.id) > 0}
                canMoveDown={item.pinned && pinOrder.indexOf(item.id) < pinOrder.length - 1}
              />
            )}
            ListEmptyComponent={
              !loaded ? (
                <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
                  <FlockLoader color={colors.amberText} />
                </View>
              ) : (
                <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingVertical: 48, paddingHorizontal: 24 }}>
                  <Icon name={query ? 'search' : 'message-circle'} size={32} color={colors.textDim} />
                  <T variant="body" color={colors.textMuted} style={{ textAlign: 'center' }}>
                    {query ? t('No chats match your search.') : filter !== 'all' ? t('Nothing here yet.') : t('No conversations yet. Start one with someone from your flock.')}
                  </T>
                  {!query && filter === 'all' && <Button title={t('Start a chat')} icon="plus" size="sm" onPress={onNewChat} />}
                </View>
              )
            }
          />
        </Animated.View>
      </View>
      <ContextMenu point={newMenu} items={newChatItems} onClose={() => setNewMenu(null)} />
      <ChangelogModal />
    </View>
  );
}
