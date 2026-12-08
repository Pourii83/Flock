import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useCallback, useMemo } from 'react';
import {
  Platform,
  View,
} from 'react-native';

import { attachmentSource } from '@/lib/attachments';
import { VideoThumb } from '../video-thumb';
import { api } from '@/lib/api';
import type { Message } from '@/lib/types';
import { useAuth } from '@/state/auth';
import { useIsWide } from '@/hooks/use-layout';
import { chatStore, useConversation } from '@/state/chat-store';
import { colors, radius } from '@/theme';
import { Icon } from '../ui';
import { isRTL } from '@/lib/i18n';

export type Row =
  | { type: 'message'; message: Message; first: boolean; last: boolean }
  | { type: 'day'; key: string; label: string }
  | { type: 'system'; message: Message }
  | { type: 'call'; message: Message };

/** Web: notes carry their message's id like bubbles do, so a jump can find them on the page. */
export const noteId = (id: string) => (Platform.OS === 'web' ? ({ dataSet: { messageId: id } } as object) : {});

/** A browser on an Android phone (Chrome, Brave…), where the page's spellcheck popup hides the keyboard. */
export const ANDROID_BROWSER = Platform.OS === 'web' && typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

/** The desktop app's bridge (Electron preload); absent in a browser and on phones. */
export function desktopBridge() {
  return typeof window !== 'undefined' ? (window as { flockDesktop?: { setContentProtection?: (on: boolean) => void } }).flockDesktop : undefined;
}

/** The @word being typed right before the caret, if any (letters, digits and _ like usernames). */
export const MENTION_AT_CARET = /(^|[^A-Za-z0-9_.])@([A-Za-z0-9_]*)$/;

/**
 * @mentions in a group or channel: which usernames can be tapped, and the tap, which opens (or
 * starts) the direct chat with that member (Flock Issues).
 */
export function useMentions(conversationId: string) {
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

/** The server's upload limits (the admin sets them in App settings), asked once. */
export type UploadLimits = { mb: number; files: number };
export let uploadLimits: Promise<UploadLimits> | null = null;
export function serverUploadLimits() {
  uploadLimits ??= api.health().then(
    (h) => ({ mb: h.maxUploadMb ?? 100, files: h.maxUploadFiles ?? 10 }),
    () => {
      uploadLimits = null;
      return { mb: 100, files: 10 };
    },
  );
  return uploadLimits;
}
export const uploadLimitMb = () => serverUploadLimits().then((l) => l.mb);

// ---------- header ----------

/**
 * An empty input follows the app's direction (the browser would pick LTR for an empty field and
 * scramble a Persian placeholder with an English name in it); once there is text, the field goes
 * back to guessing the direction from what is typed, so mixed messages still flow naturally.
 */
export function emptyInputDirection(value: string) {
  if (value) return {};
  const rtl = isRTL();
  return Platform.OS === 'web'
    ? ({ dir: rtl ? 'rtl' : 'ltr' } as object)
    : ({ textAlign: rtl ? 'right' : 'left', writingDirection: rtl ? 'rtl' : 'ltr' } as object);
}

export function bytesLabel(size: number) {
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(size >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  if (size >= 1024) return `${Math.ceil(size / 1024)} KB`;
  return `${size} B`;
}

/** A photo or video being replied to: a small square of the picture beside the quote, like Telegram. */
export function ReplyThumb({ attachment }: { attachment?: { mimeType: string; url: string | null } | null }) {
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
export const lineBox = { height: 50, flexDirection: 'row', alignItems: 'center' } as const;
// Desktop composer: its 44px buttons sit the same distance from the box on every side (half of
// lineBox minus the button, plus the 1.5px border), so their corners share the box's centers.
export const COMPOSER_BORDER = 1.5;
export const COMPOSER_GAP = (lineBox.height - 44) / 2 + COMPOSER_BORDER;
export const COMPOSER_PAD = COMPOSER_GAP - COMPOSER_BORDER;
// The composer's buttons take the same corner as every other square control (the "+" in the chat list,
// the header buttons): one radius for one design, instead of a nearly-round square sitting next to a
// squarer one (user report).
export const COMPOSER_INNER_RADIUS = radius.lg;
/** Telegram Web's conversation column: the messages, header and composer are at most this wide. */

/** What the composer shows when editing: a photo's caption (empty when it only has the file name). */
export function editableText(m: Message) {
  if (m.kind === 'file' && m.attachment && m.body.trim() === m.attachment.name.trim()) return '';
  return m.body;
}

/** A phone/tablet browser: its on-screen keyboard has no Shift+Enter, so Enter adds a line. */
export function touchKeyboard() {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(pointer: fine)').matches;
}
