import { useState } from 'react';
import {
  View,
} from 'react-native';
import { Pressable } from '@/components/pressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { api } from '@/lib/api';
import { chatEmojis, ensureDevice, useSecretStatus } from '@/lib/e2e';
import { replyText } from '@/lib/system-message';
import type { Conversation, Message } from '@/lib/types';
import { useAuth } from '@/state/auth';
import { useCalls } from '@/state/calls';
import { chatStore, useChat } from '@/state/chat-store';
import { chatColumn, colors, floatsPanes, floatSurface, material, radius, tintedFloat } from '@/theme';
import { Button, Icon, IconButton, PushPin, Tooltip, T } from '../ui';
import { t, num, isRTL } from '@/lib/i18n';
import { ReplyThumb } from './shared';

/**
 * Replaces the composer in a one-to-one chat with someone I blocked, or with someone who blocked me
 * (the blocked side is told plainly now, so it knows why its messages go nowhere).
 */
export function BlockedBar({ conversation, side = 'me' }: { conversation: Conversation; side?: 'me' | 'peer' }) {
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

export function ReadOnlyBar({ conversation, desktop, floating }: { conversation: Conversation; desktop: boolean; /** Over the messages, like the message box. */ floating: boolean }) {
  const insets = useSafeAreaInsets();
  // Nobody here but the admins writes: the place of the message box turns the channel's sound on and off,
  // like Telegram's (Flock Issues).
  const label = conversation.muted ? t('Unmute') : t('Mute');
  return (
    // The message box's place and room, so changing chats moves nothing.
    <View
      style={{
        ...(chatColumn() && desktop ? { alignSelf: 'center', width: '100%', maxWidth: chatColumn(48) } : null),
        paddingHorizontal: desktop ? 24 : 8,
        paddingTop: desktop ? 10 : 8,
        paddingBottom: desktop ? 18 : Math.max(insets.bottom, 8),
        backgroundColor: floating ? 'transparent' : desktop ? colors.canvas : colors.barDeep,
        ...(floating ? {} : material('chrome')),
        borderTopWidth: desktop && !floating ? 1 : 0,
        borderTopColor: colors.surfaceHigh,
      }}>
      <Button
        title={label}
        icon={conversation.muted ? 'bell' : 'bell-off'}
        variant="ghost"
        style={[{ height: 52 }, floating && { backgroundColor: colors.surface, ...material('card') }]}
        onPress={() => void chatStore.setMuted(conversation.id, !conversation.muted)}
      />
    </View>
  );
}

/** Banner under the header for the conversation's pinned message: click to jump, X to unpin. */
export function PinnedBanner({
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
  // Floating panes (Liquid Glass): the pin is a panel of its own over the thread; Telegram attaches it to the header.
  const glass = !attached && floatsPanes();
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
                ...floatSurface({ border: colors.border }),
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
        <IconButton name="x" label={t('Unpin')} onPress={onUnpin} size={30} iconSize={15} color={colors.textMuted} />
      </Tooltip>
    </View>
  );
}

/** Secret chats: where this chat stands on this device, and accepting it here. */
export function SecretBanner({ conversation, desktop }: { conversation: Conversation; desktop?: boolean }) {
  const { user } = useAuth();
  const status = useSecretStatus(conversation, user?.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [codeOpen, setCodeOpen] = useState(false);
  const name = conversation.members.find((m) => m.id !== user?.id)?.displayName ?? t('Someone');
  if (!status || !user || status.state === 'loading') return null;
  const v2 = conversation.secret?.version === 2;

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const accept = () => run(async () => chatStore.upsertConversation(await api.acceptSecret(conversation.id, (await ensureDevice(user.id)).id)));
  const confirmNew = () => run(() => chatStore.confirmSecretDevices(conversation));

  const text =
    status.state === 'newDevice'
      ? [
          ...(status.of.includes('peer') ? [t('{name} signed in on a new device.', { name })] : []),
          ...(status.of.includes('me') ? [t('Your account was signed in on a new device. If that wasn’t you, sign it out in Settings → Devices.')] : []),
          t('Nothing is sent here until you confirm it. Compare the emojis with {name} first: if they differ, someone may be in the middle.', { name }),
        ].join(' ')
      : status.state === 'away'
      ? t('{name} isn’t signed in on a device that can read secret chats. You can write once they are.', { name })
      : v2 && status.state === 'ready'
      ? t('End-to-end encrypted. Only your devices and {name}’s devices can read these messages.', { name })
      : v2 && status.state === 'elsewhere'
      ? t('This secret chat can’t be used on this device now')
      : status.state === 'ready'
      ? t('End-to-end encrypted. Only this device and {name}’s device can read these messages.', { name })
      : status.state === 'waiting'
        ? t('Waiting for {name} to accept on one of their devices. You can write once they do.', { name })
        : status.state === 'invite'
          ? t('{name} started a secret chat with you. It will be readable only on the device you accept it on.', { name })
          : status.state === 'changed'
            ? t('The encryption key of {name} in this chat has changed, so someone may be trying to read it. Nothing is sent here any more. Delete this chat, start a new secret chat and compare the emojis.', { name })
            : t('This secret chat lives on another device. Open it there to read and write.');

  const asks = status.state === 'newDevice';
  const changed = status.state === 'changed' || asks;
  const emojis = codeOpen ? chatEmojis(conversation, status) : null;
  const compare = (
    <Pressable onPress={() => setCodeOpen((v) => !v)} hitSlop={6}>
      <T variant="label" color={changed ? colors.danger : colors.teal}>
        {codeOpen ? t('Hide emojis') : t('Compare emojis')}
      </T>
    </Pressable>
  );
  const floating = floatsPanes();
  const box = (
    <View
      style={{
        gap: 8,
        paddingHorizontal: 16,
        paddingVertical: 10,
        // Floating over the messages, a bare see-through tint let them show through the note (Flock
        // Issues): the tint lies over the theme's panel fill, as on the running-call banner.
        backgroundColor: changed ? colors.dangerTint : colors.tealTint,
        ...(floating
          ? {
              width: '100%',
              maxWidth: desktop ? chatColumn() : undefined,
              borderRadius: radius.xl,
              borderWidth: 1,
              borderColor: colors.border,
              ...tintedFloat(changed ? colors.dangerTint : colors.tealTint),
            }
          : { borderBottomWidth: 1, borderBottomColor: colors.surfaceHigh }),
      }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Icon name={status.state === 'ready' ? 'lock' : changed ? 'alert-triangle' : status.state === 'elsewhere' ? 'smartphone' : 'clock'} size={16} color={changed ? colors.danger : colors.teal} />
        <T variant="bodySm" color={changed ? colors.danger : undefined} style={{ flex: 1 }}>
          {text}
        </T>
        {status.state === 'ready' && compare}
        {status.state === 'invite' && <Button title={t('Accept on this device')} icon="check" size="sm" loading={busy} onPress={() => void accept()} />}
      </View>
      {/* Under the warning: beside it, two buttons left its words a narrow column. */}
      {asks && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16, paddingStart: 26 }}>
          <Button title={t('Confirm device')} icon="check" size="sm" variant="ghost" loading={busy} onPress={() => void confirmNew()} />
          {compare}
        </View>
      )}
      {!!emojis && (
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
                {emojis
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
export function JoinCallBanner({ conversation, desktop }: { conversation: Conversation; desktop?: boolean }) {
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
        ...(floating
          ? {
              width: '100%',
              maxWidth: desktop ? chatColumn() : undefined,
              borderRadius: radius.xl,
              borderWidth: 1,
              borderColor: 'rgba(52, 211, 153, 0.28)',
              ...tintedFloat('rgba(52, 211, 153, 0.14)'),
            }
          : { backgroundColor: 'rgba(52, 211, 153, 0.14)', borderBottomWidth: 1, borderBottomColor: colors.surfaceHigh }),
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
