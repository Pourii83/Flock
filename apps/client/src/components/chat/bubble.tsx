import { Image } from 'expo-image';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Animated,
  PanResponder,
  Platform,
  View,
} from 'react-native';
import { Pressable } from '@/components/pressable';

import { clock } from '@/lib/format';
import { attachmentSource, openAttachment } from '@/lib/attachments';
import { GifVideo } from '../gif-video';
import { VideoThumb } from '../video-thumb';
import { VoicePlayer } from '../voice-player';
import { isGifVideo } from '@/lib/gifs';
import { getQuickReaction, useAutoDownloadPhotos, useAutoDownloadVideos } from '@/lib/chat-prefs';
import { useSealedUrl } from '@/lib/sealed-files';
import { api } from '@/lib/api';
import { bigEmojis } from '@/lib/big-emoji';
import { BigEmojis, emojisMove, ReactionEmoji } from './big-emoji';
import { replyText } from '@/lib/system-message';
import type { Attachment, Conversation, Message } from '@/lib/types';
import { useAuth } from '@/state/auth';
import { useCalls } from '@/state/calls';
import { useIsWide } from '@/hooks/use-layout';
import { chatStore } from '@/state/chat-store';
import { chatSkin, colors, material, nestedRadius, ownBubbleFill, radius } from '@/theme';
import { Avatar } from '../avatar';
import { LinkedText } from '../linked-text';
import { isPreviewableText, MediaViewer, viewables, type ViewerMedia } from '../media-viewer';
import { Button, contentDirection, Icon, IconButton, PushPin, Tooltip, T, type IconName } from '../ui';
import { t, num } from '@/lib/i18n';
import Svg, { Path } from 'react-native-svg';
import { ReplyThumb, Row, bytesLabel, useMentions } from './shared';

/**
 * Telegram's bubble tail: a curved spur at the bubble's bottom corner on the sender's side, in the
 * bubble's own color. Drawn pointing right and mirrored for the other side (and for Persian).
 */
// A message's row runs left to right in every language (mine on the right). The phone apps read "start"
// from the row; react-native-web reads it from the page, so in Persian the tails, corners and indents
// landed on the wrong side (Flock Issues). There the sides are named outright.
const WEB = Platform.OS === 'web';
const toLeft = (n: number) => (WEB ? { left: n } : { start: n });
const toRight = (n: number) => (WEB ? { right: n } : { end: n });
const indentLeft = (n: number) => (WEB ? { paddingLeft: n } : { paddingStart: n });
const cornerRadii = (c: { topLeft: number; topRight: number; bottomLeft: number; bottomRight: number }) =>
  WEB
    ? { borderTopLeftRadius: c.topLeft, borderTopRightRadius: c.topRight, borderBottomLeftRadius: c.bottomLeft, borderBottomRightRadius: c.bottomRight }
    : { borderTopStartRadius: c.topLeft, borderTopEndRadius: c.topRight, borderBottomStartRadius: c.bottomLeft, borderBottomEndRadius: c.bottomRight };

function GLinkPreview({ body, ink }: { body: string; ink: string }) {
  // [label](address): the preview is of the address, never of what the label says.
  const url = body.replace(/\[[^\]\n]+\]\((https?:\/\/[^\s<>")]+)\)/gi, '$1').match(/https:\/\/[^\s<>"')\]]+/i)?.[0]?.replace(/[.,!?;]+$/, '');
  const [result, setResult] = useState<{ url: string; title: string; description?: string } | null>(null);
  useEffect(() => {
    if (!url) return;
    let active = true;
    const timer = setTimeout(() => {
      api.preview(url).then((data) => { if (active && data) setResult({ ...data, url }); }).catch(() => {});
    }, 400);
    return () => { active = false; clearTimeout(timer); };
  }, [url]);
  if (!result || result.url !== url) return null;
  return (
    <Pressable onPress={() => void Linking.openURL(result.url)} style={{ borderStartWidth: 3, borderStartColor: ink, paddingStart: 10, gap: 3, maxWidth: 330 }}>
      <T variant="label" color={ink} numberOfLines={1}>{new URL(result.url).hostname}</T>
      <T variant="labelLg" color={ink} numberOfLines={2}>{result.title}</T>
      {!!result.description && <T variant="bodySm" color={ink} numberOfLines={3}>{result.description}</T>}
    </Pressable>
  );
}

export function BubbleTail({ color, mine }: { color: string; mine: boolean }) {
  const flip = !mine;
  return (
    <View
      pointerEvents="none"
      style={[
        { position: 'absolute', bottom: 0, width: 9, height: 14 },
        mine ? toRight(-8) : toLeft(-8),
        flip ? { transform: [{ scaleX: -1 }] } : null,
      ]}>
      <Svg width={9} height={14} viewBox="0 0 9 14">
        <Path d="M0 0 C0 6.5 1.8 11 9 14 L0 14 Z" fill={color} />
      </Svg>
    </View>
  );
}

/** The emoji chips under or inside a message: tapping one toggles my own reaction. */
export function ReactionChips({ message, mine, meId, center, insideBubble }: { message: Message; mine: boolean; meId?: string; center?: boolean; insideBubble?: boolean }) {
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
            <ReactionEmoji messageId={message.id} emoji={r.emoji} size={insideBubble ? 15 : 16} count={r.userIds.length} />
            <T variant="label" color={insideBubble ? (own ? (mine ? colors.onAmberSoft : colors.amberText) : mine ? colors.amberSoftInk : colors.textMuted) : own ? colors.amberText : colors.textMuted}>
              {num(r.userIds.length)}
            </T>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Receipt({ message, conversation }: { message: Message; conversation: Conversation }) {
  if (message.failed) return <Icon name="alert-circle" size={13} color={colors.danger} />;
  if (message.pending) return <Icon name="clock" size={12} color={colors.textMuted} />;
  const read = conversation.othersReadAt >= message.createdAt;
  return <Icon name={read ? 'check-circle' : 'check'} size={13} color={read ? colors.teal : colors.textMuted} />;
}

/** Web: is there text that can be selected right under the pointer (not just the nearest, as browsers answer)? */
function textAt(x: number, y: number) {
  const doc = document as any;
  const caret = doc.caretPositionFromPoint?.(x, y) ?? doc.caretRangeFromPoint?.(x, y);
  const node: Node | undefined = caret?.offsetNode ?? caret?.startContainer;
  if (node?.nodeType !== Node.TEXT_NODE || !node.parentElement || getComputedStyle(node.parentElement).userSelect === 'none') return false;
  const range = document.createRange();
  range.selectNodeContents(node);
  return [...range.getClientRects()].some((r) => x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2);
}

export function Bubble({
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
  onOpenMenu: (point: { x: number; y: number }, link?: string) => void;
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
  const gone = !!m.replyTo?.deleted;
  const replyLine = !m.replyTo ? '' : gone ? t('Deleted message') : (m.replyTo.quote ?? replyText(m.replyTo));
  // One to three emojis alone: large, with no bubble around them (Flock Issues).
  const emojis = m.kind === 'text' && !m.replyTo && !m.forwardedFrom && !m.failed ? bigEmojis(m.body) : [];
  const big = emojis.length;
  const moving = !!big && emojisMove(emojis);
  const [emojiTaps, setEmojiTaps] = useState(0);
  const bigSize = [0, 64, 50, 42][big]!;
  // A photo or video fills its bubble: only the bubble's thin edge shows around it (no padding).
  const framedMedia =
    m.kind === 'file' && !!m.attachment && !m.attachment.expired && !!m.attachment.url && /^(image|video)\//.test(m.attachment.mimeType);
  // Each corner of the bubble: the speaker's corner pinched, and a grouped bubble's joined corners small.
  const corners = telegram
    ? {
        topLeft: !mine && !first ? skin.bubbleGrouped : r,
        bottomLeft: !mine ? (last ? skin.bubbleCorner : skin.bubbleGrouped) : r,
        topRight: mine && !first ? skin.bubbleGrouped : r,
        bottomRight: mine ? (last ? skin.bubbleCorner : skin.bubbleGrouped) : r,
      }
    : {
        bottomLeft: !mine ? skin.bubbleCorner : r,
        topLeft: !mine && !first ? skin.bubbleGrouped : r,
        bottomRight: mine ? skin.bubbleCorner : r,
        topRight: mine && !first ? skin.bubbleGrouped : r,
      };
  // A photo or video follows those corners from just inside the bubble's edge, so no corner of the
  // bubble's colour shows past the picture (Flock Issues). Under a quote or a "forwarded" line its
  // top corners are nearly square.
  const edge = telegram ? 0 : 1.5;
  const inner = (c: number) => Math.max(0, c - edge);
  const headed = !!m.replyTo || !!m.forwardedFrom;
  const mediaCorners = {
    topLeft: headed ? 4 : inner(corners.topLeft),
    topRight: headed ? 4 : inner(corners.topRight),
    bottomLeft: inner(corners.bottomLeft),
    bottomRight: inner(corners.bottomRight),
  };
  // Pending messages don't exist on the server yet; a failed one has a small menu of its own
  // (copy its text, or cancel the send).
  const canAct = !m.pending && !m.failed;
  const menuable = canAct || !!m.failed;
  const web = Platform.OS === 'web';
  const editedAt = m.editedAt;
  const isPinned = !!m.pinnedAt;

  // Phones: swipe left anywhere on a message's row to reply (Telegram style), beside the bubble too
  // (Flock Issues). The bubble moves with the finger; the row listens.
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
    // On a link the menu copies its address instead of the whole text (Flock Issues).
    const link = (event?.target as HTMLElement | undefined)?.closest?.('[data-flock-href]')?.getAttribute('data-flock-href') ?? undefined;
    onOpenMenu({ x: event?.clientX ?? event?.nativeEvent?.pageX ?? 0, y: event?.clientY ?? event?.nativeEvent?.pageY ?? 0 }, link);
  };
  // On the phone, tapping the empty space beside a bubble opens the same menu.
  const openAtTouch = (event: any) => {
    if (!menuable || selectionMode) return;
    onOpenMenu({
      x: event?.clientX ?? event?.nativeEvent?.pageX ?? event?.nativeEvent?.locationX ?? 24,
      y: event?.clientY ?? event?.nativeEvent?.pageY ?? event?.nativeEvent?.locationY ?? 120,
    });
  };
  // A double click, or a double tap on a phone, puts the quick reaction on the message (Settings,
  // Chats & media) and takes it back (Flock Issues). What is pressed inside the bubble keeps its own click.
  const quickReact = () => void chatStore.react(m, getQuickReaction());
  // On computers only a double click on empty space reacts, in the bubble or beside it, as in Telegram: on
  // words it selects the word, as everywhere (Flock Issues). react-native-web passes no double click on, so
  // it is read from the second press and its release.
  const onEmptySpace = (event: any) =>
    event.button === 0 &&
    !(event.target as HTMLElement).closest('a, button, [role="button"], [role="link"], [data-flock-link], video, audio, input') &&
    !textAt(event.clientX, event.clientY);
  // Both presses count: a first one on a reaction takes it away, and the second then lands on what was under it.
  const firstPressEmpty = useRef(false);
  const onPress = (event: any) => {
    if (event.detail === 1) firstPressEmpty.current = onEmptySpace(event);
    // Or the browser would select the nearest word.
    else if (event.detail === 2 && firstPressEmpty.current && onEmptySpace(event)) event.preventDefault();
  };
  const onSecondClick = (event: any) => {
    if (event.detail !== 2 || !firstPressEmpty.current || !onEmptySpace(event)) return;
    window.getSelection()?.removeAllRanges();
    quickReact();
  };
  // A single tap opens the menu, once it is clear that no second one follows.
  const firstTap = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (firstTap.current && clearTimeout(firstTap.current)), []);
  const onTap = (event: any) => {
    if (!canAct) return openAtTouch(event);
    if (firstTap.current) {
      clearTimeout(firstTap.current);
      firstTap.current = null;
      return quickReact();
    }
    const at = { clientX: event?.clientX, clientY: event?.clientY, nativeEvent: { pageX: event?.nativeEvent?.pageX, pageY: event?.nativeEvent?.pageY } };
    firstTap.current = setTimeout(() => {
      firstTap.current = null;
      openAtTouch(at);
    }, 240);
  };
  // Large emojis move again on a tap; two taps still react, and the space beside them opens the menu.
  const onEmojiTap = (event: any) => {
    setEmojiTaps((n) => n + 1);
    if (desktop || !canAct) return;
    if (firstTap.current) return onTap(event);
    firstTap.current = setTimeout(() => {
      firstTap.current = null;
    }, 240);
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
  // Kept (hidden) while selecting: the room it holds beside the bubble stays, so picking messages never
  // makes a bubble wider (Flock Issues).
  const hoverControls = web && desktop && menuable && (
    <View
      pointerEvents={selectionMode ? 'none' : 'auto'}
      aria-hidden={selectionMode || undefined}
      style={{ flexDirection: 'row', alignSelf: 'flex-end', marginBottom: 4, gap: 4, opacity: selectionMode ? 0 : 1 }}>
      {canAct && hoverButton('corner-up-left', t('Reply'), onReply)}
      {hoverButton('more-horizontal', t('Message actions'), openFromButton)}
    </View>
  );
  // Long-press on a phone: pick the message for multi-select, or open a failed one's menu.
  const longPress = selectionMode && canAct ? toggleSelection : !web || !desktop ? (m.failed ? openAtTouch : canAct ? toggleSelection : undefined) : undefined;
  // Time, pin, edited mark and ticks. Flock draws them under the bubble; a theme can put them inside
  // it, on the bubble's bottom end (Telegram), where its own text and tick colors are readable.
  const photoTime = framedMedia && !!m.attachment && (m.attachment.mimeType.startsWith('image/') || isGifVideo(m.attachment)) && (!m.body.trim() || m.body.trim() === m.attachment.name.trim()) && !m.reactions?.some((r) => r.userIds.length) && !m.failed;
  const metaPill = !!big && skin.metaInBubble; // on the wallpaper itself: its own dark pill, as on photos
  const metaColor = photoTime || metaPill ? '#fff' : skin.metaInBubble ? (mine ? colors.amberSoftMuted : colors.textMuted) : colors.textMuted;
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
  const tail = skin.tail && last && !big;
  const swipeHintOpacity = swipeX.interpolate({ inputRange: [-44, -12, 0], outputRange: [1, 0.35, 0], extrapolate: 'clamp' });
  const hasAvatarCol = !mine && !tgDirect;

  return (
    // A sideways finger on the row is ours (swipe to reply), not the browser's: some phones' browsers took
    // it for their own gesture and the swipe never arrived (Flock Issues: direct chats).
    <View {...(!desktop ? swipeReply.responder.panHandlers : {})} style={!desktop && web ? ({ touchAction: 'pan-y' } as object) : undefined}>
    <Pressable
      {...(web ? ({ dataSet: { messageId: m.id }, ...(canAct && desktop && !selectionMode ? { onMouseDown: onPress, onMouseUp: onSecondClick } : {}), onContextMenu: menuable && !selectionMode ? openAtPointer : undefined, onPointerEnter: () => setHovered(true), onPointerLeave: () => setHovered(false) } as object) : {})}
      // While selecting, a tap anywhere on the row picks or drops the message (not only the tick).
      onPress={selectionMode ? toggleSelection : !desktop ? onTap : undefined}
      style={{
        flexDirection: 'row',
        alignItems: 'flex-end',
        gap: 10,
        // Space above as padding, not margin: picked rows next to each other join into one band.
        paddingTop: first ? 14 : 3,
        direction: 'ltr',
        justifyContent: mine ? 'flex-end' : 'flex-start',
        // A picked message tints its whole row edge to edge, like Telegram.
        marginHorizontal: desktop ? -32 : -14,
        paddingHorizontal: desktop ? 32 : 14,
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
        // Bottom-aligned tick at the row's start edge, so tall messages keep it reachable. Laid over the
        // row's edge rather than beside the message: selecting never resizes a bubble (Flock Issues).
        <View
          style={{
            position: 'absolute',
            ...toLeft(desktop ? 4 : 8),
            bottom: (!skin.metaInBubble ? 24 : 6) + 3,
            width: 24,
            height: 24,
            borderRadius: 12,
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
      <View
        style={{
          maxWidth: desktop ? '76%' : '82%',
          alignItems: mine ? 'flex-end' : 'flex-start',
          gap: 6,
          // A phone's edge has no room for the tick: someone else's message slides over by its width
          // (moved, not resized).
          ...(selectionMode && !desktop && !mine ? { transform: [{ translateX: 30 }] } : null),
        }}>
        {showSender && (
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'baseline', paddingRight: 4, ...indentLeft(hasAvatarCol ? 48 : 4) }}>
            <T variant="labelLg">{sender?.displayName ?? t('Someone')}</T>
          </View>
        )}
        {/* Group Avatar + HoverControls with the Bubble so Avatar always aligns to the bubble bottom even when reactions sit below. */}
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 10, maxWidth: '100%' }}>
          {hasAvatarCol && <View style={{ width: 34 }}>{last && <Avatar user={sender} size={34} showPresence={false} />}</View>}
          {mine && hoverControls}
          <Animated.View
            style={[
              { flexShrink: 1 },
              !desktop && { transform: [{ translateX: swipeX }] },
            ]}>
            <Pressable
              onPress={selectionMode ? toggleSelection : m.failed ? () => chatStore.retry(m) : moving ? onEmojiTap : !desktop ? onTap : undefined}
              onLongPress={longPress}
              delayLongPress={350}
              {...(web && menuable && !selectionMode ? ({ onContextMenu: openAtPointer } as object) : {})}
              style={[
                {
                  backgroundColor: big ? 'transparent' : bubbleBg,
                  // Liquid Glass: a bubble is a small pane of glass (rim and sheen, no blur: bubbles are many).
                  ...(framedMedia || big ? {} : material(mine ? 'pearl' : 'bubble')),
                  // The border is always there (transparent when idle) so highlighting it doesn't shift the bubble.
                  paddingHorizontal: framedMedia ? 0 : big ? 2 : telegram ? 12 : 16,
                  paddingVertical: framedMedia || big ? 0 : telegram ? 7 : 11,
                  borderRadius: r,
                  ...cornerRadii(corners),
                  opacity: m.pending ? 0.75 : 1,
                  gap: framedMedia ? 0 : telegram ? 2 : 8,
                  // Their messages are cards with a hairline edge; mine are amber. Highlighting only
                  // recolors the edge, so the bubble never shifts. Telegram's bubbles have no edge: a
                  // soft shadow lifts them off the wallpaper instead, as its client draws them.
                  borderWidth: telegram ? 0 : 1.5,
                  borderColor: menuOpen ? colors.amber : mine || telegram || big ? 'transparent' : colors.border,
                  ...(telegram && !big ? { shadowColor: '#000000', shadowOpacity: 0.12, shadowRadius: 1.5, shadowOffset: { width: 0, height: 1 } } : null),
                  ...(telegram && menuOpen ? { borderWidth: 0 } : null),
                },
                web && (hovered || menuOpen) && ({ filter: 'brightness(1.06)' } as object),
              ]}>
              {m.replyTo && (
                // Tapping the quote scrolls to the original message and highlights it (like Telegram).
                <Pressable
                  onPress={selectionMode ? onToggleSelect : gone ? undefined : () => m.replyTo && onJumpTo(m.replyTo.id, m.replyTo.quote)}
                  accessibilityRole="button"
                  accessibilityLabel={gone ? t('Deleted message') : t('Go to the original message')}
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
                    {!gone && (
                      <T variant="label" color={mine ? colors.amberSoftInk : colors.amberText}>
                        {m.replyTo.senderName}
                      </T>
                    )}
                    <T variant="body" color={mine ? colors.onAmberSoft : colors.textMuted} numberOfLines={2} {...({ dataSet: contentDirection(replyLine).dataSet } as object)} style={[{ fontStyle: 'italic' }, contentDirection(replyLine).style]}>
                      {m.replyTo.quote && !gone ? `“${replyLine}”` : replyLine}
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
              ) : big ? (
                <BigEmojis id={m.id} waiting={!!m.pending} emojis={emojis} size={bigSize} taps={emojiTaps} selectable={desktop} />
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
              {!conversation.secret && m.kind === 'text' && !m.pending && m.body.includes('https://') && <GLinkPreview body={m.body} ink={fg} />}
              {skin.metaInBubble && !photoTime && (
                <View style={framedMedia ? { paddingHorizontal: 10, paddingTop: 4, paddingBottom: 7 } : undefined}>
                  <ReactionChips message={m} mine={mine} meId={meId} insideBubble={!big} />
                </View>
              )}
              {/* Telegram keeps the time and ticks inside the bubble, on its bottom end. */}
              {skin.metaInBubble && !photoTime && (
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    alignSelf: 'flex-end',
                    gap: 4,
                    marginBottom: framedMedia ? 0 : -2,
                    ...(framedMedia ? { paddingHorizontal: 10, paddingTop: 2, paddingBottom: 7 } : null),
                    ...(metaPill ? { marginTop: 2, marginBottom: 0, backgroundColor: 'rgba(0,0,0,0.45)', borderRadius: 16, paddingHorizontal: 8, paddingVertical: 3 } : null),
                  }}>
                  {meta}
                </View>
              )}
              {photoTime && <View pointerEvents="none" style={{ position: 'absolute', bottom: 6, right: 6, backgroundColor: 'rgba(0,0,0,0.58)', borderRadius: 16, paddingHorizontal: 8, paddingVertical: 3, flexDirection: 'row', alignItems: 'center', gap: 4 }}>{meta}</View>}
              {tail && <BubbleTail color={bubbleBg} mine={mine} />}
            </Pressable>
          </Animated.View>
          {!mine && hoverControls}
        </View>
        {!skin.metaInBubble && !photoTime && (
          <View style={hasAvatarCol ? indentLeft(44) : undefined}>
            <ReactionChips message={m} mine={mine} meId={meId} />
          </View>
        )}
        {/* Every message shows its own time; pin/edited state lives in the same row. */}
        {!skin.metaInBubble && !photoTime && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: 4, ...indentLeft(hasAvatarCol ? 48 : 4) }}>
            {meta}
          </View>
        )}
      </View>
    </Pressable>
    </View>
  );
}

/** Each photo's and video's shape, once known, by file: a frame drawn again starts at it. */
const mediaRatios = new Map<string, number>();
/** How tall (3:5) or wide (2:1) a media frame may get; beyond that the picture is cropped. */
const MIN_RATIO = 0.6;
const MAX_RATIO = 2;

export function AttachmentCard({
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
  corners?: { topLeft: number; topRight: number; bottomLeft: number; bottomRight: number };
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
  // What the viewer shows, taken when it opens: a message that arrives meanwhile doesn't move it.
  const [viewing, setViewing] = useState<{ items: ViewerMedia[]; index: number } | null>(null);
  const wide = useIsWide();
  // The video's own proportions (known once its first frame is read); 16:9 until then.
  const [videoRatio, setVideoRatio] = useState(() => (attachment.url && mediaRatios.get(attachment.url)) || 16 / 9);
  // A photo's frame takes the picture's own shape once it is known (Flock Issues), kept per file so a
  // row drawn again doesn't jump from 4:3 to it.
  const [imageRatio, setImageRatio] = useState(() => (attachment.url && mediaRatios.get(attachment.url)) || 4 / 3);
  const noteRatio = (w: number, h: number, set: (r: number) => void) => {
    if (!(w > 0 && h > 0)) return;
    const r = Math.min(MAX_RATIO, Math.max(MIN_RATIO, w / h));
    if (attachment.url) mediaRatios.set(attachment.url, r);
    set(r);
  };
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
  const view = (index: number) => {
    const chosen = gallery[index];
    if (!chosen) return;
    // A swipe, or the arrows, go on to the chat's other photos and videos, not only this message's (Flock
    // Issues). Not on a phone where they wait for a tap to load: a swipe would load them unasked.
    const all = (wide || autoPhotos) && /^(image|video)\//.test(chosen.mimeType) ? viewables(chatStore.state.messages[message.conversationId] ?? []) : [];
    const at = all.findIndex((g) => g.url === chosen.url);
    setViewing(at >= 0 ? { items: all, index: at } : { items: gallery, index });
  };
  const press = () => {
    if (media || previewableText) view(0);
    else void download(attachment);
  };
  const open = caption || chatSkin().metaInBubble;
  const frameCorners = corners ?? { topLeft: radius.lg - 1, topRight: radius.lg - 1, bottomLeft: radius.lg - 1, bottomRight: radius.lg - 1 };
  const frameRadius = framed
    ? {
        ...cornerRadii(open ? { ...frameCorners, bottomLeft: 4, bottomRight: 4 } : frameCorners),
      }
    : { borderRadius: 12 };

  return (
    <View style={{ minWidth: 210, maxWidth: 320, gap: framed ? 0 : 8 }}>
      <MediaViewer
        media={viewing?.items[viewing.index] ?? null}
        gallery={viewing && viewing.items.length > 1 ? viewing.items : null}
        initialIndex={viewing?.index ?? 0}
        onClose={() => setViewing(null)}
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
                onPress={() => view(gIdx >= 0 ? gIdx : 0)}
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
            <Pressable onPress={() => view(0)} accessibilityLabel={attachment.name} style={{ width: '100%' }}>
              {image ? (
                <Image
                  source={attachmentSource(attachment.url)}
                  style={{ width: '100%', aspectRatio: imageRatio, backgroundColor: colors.surface }}
                  contentFit="cover"
                  onLoad={(e) => noteRatio(e.source.width, e.source.height, setImageRatio)}
                />
              ) : isGifVideo(attachment) ? (
                <View style={{ width: '100%', aspectRatio: videoRatio, backgroundColor: colors.surface, overflow: 'hidden' }}>
                  <GifVideo url={attachment.url} onSize={(w, h) => noteRatio(w, h, setVideoRatio)} />
                </View>
              ) : (
                <View style={{ width: '100%', aspectRatio: videoRatio, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, overflow: 'hidden' }}>
                  <VideoThumb
                    url={attachment.url}
                    size={attachment.size}
                    mimeType={attachment.mimeType}
                    onSize={(w, h) => noteRatio(w, h, setVideoRatio)}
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

export function CallInviteCard({ message, mine }: { message: Message; mine: boolean }) {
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
