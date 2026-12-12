import { router } from 'expo-router';
import { type ReactNode } from 'react';
import {
  Platform,
  View,
} from 'react-native';
import { Pressable } from '@/components/pressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { lastSeenLabel } from '@/lib/format';
import type { Conversation } from '@/lib/types';
import { useAuth } from '@/state/auth';
import { useCalls } from '@/state/calls';
import { useTyping } from '@/state/chat-store';
import { chatColumn, chatSkin, colors, controlRadius, material, radius } from '@/theme';
import { ConversationAvatar } from '../avatar';
import { TypingDots } from '../typing-dots';
import { Icon, IconButton, Tooltip, T } from '../ui';
import { t, num } from '@/lib/i18n';

export function useStatusLine(conversation: Conversation) {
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

export function ThreadHeader({
  conversation,
  desktop,
  onBack,
  detailsOpen,
  onToggleDetails,
  searchOpen,
  onToggleSearch,
  pinnedBanner,
  voiceBar,
}: {
  conversation: Conversation;
  desktop: boolean;
  onBack?: () => void;
  detailsOpen?: boolean;
  onToggleDetails?: () => void;
  searchOpen?: boolean;
  onToggleSearch?: () => void;
  pinnedBanner?: ReactNode;
  /** Telegram: the voice player, inside the same floating card, under the title row. */
  voiceBar?: ReactNode;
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
  const actionRounded = controlRadius();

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
            maxWidth: desktop ? chatColumn() : undefined,
            backgroundColor: colors.surface,
            ...material('chrome'),
            borderRadius: radius.xl,
            // Not clipped: the voice bar's volume and speed cards hang out below the card, over the
            // messages (Flock Issues). The pinned banner, last inside, keeps the round corners itself.
            ...(Platform.OS === 'web' ? ({ boxShadow: '0 1px 6px -1px rgba(0, 0, 0, 0.22)' } as object) : { elevation: 3 }),
          }}>
          {headerRow}
          {voiceBar ? <View style={{ zIndex: 2 }}>{voiceBar}</View> : null}
          {pinnedBanner ? (
            <View style={{ borderBottomLeftRadius: radius.xl, borderBottomRightRadius: radius.xl, overflow: 'hidden' }}>{pinnedBanner}</View>
          ) : null}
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
