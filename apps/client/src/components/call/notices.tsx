import { useEffect, useState } from 'react';
import { Animated, Easing, Platform, StyleSheet, View } from 'react-native';
import { Pressable } from '@/components/pressable';

import { useCalls, type CallChatMessage } from '@/state/calls';
import { colors, floatSurface, radius } from '@/theme';
import { Button, Icon, T } from '../ui';
import { t } from '@/lib/i18n';
import { TOAST_MS } from './shared';

/**
 * The microphone couldn't be opened, so the call isn't connected however it looks: said plainly in
 * the middle of the call, with a way to ask again (Flock Issues).
 */
export function MediaBlockedCard() {
  const { call, retryMedia, hangUp } = useCalls();
  const [busy, setBusy] = useState(false);
  return (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center', padding: 24, zIndex: 20 }]}>
      <View
        accessibilityRole="alert"
        style={{ width: '100%', maxWidth: 380, gap: 14, padding: 20, ...floatSurface({ border: colors.danger }) }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Icon name="mic-off" size={20} color={colors.danger} />
          <T variant="labelLg" style={{ flex: 1 }}>
            {t("You're not connected to this call")}
          </T>
        </View>
        <T variant="body" color={colors.textMuted}>
          {t("Flock needs your microphone to connect you. The call won't connect until you allow it.")}
        </T>
        {!!call.notice && (
          <T variant="bodySm" color={colors.textMuted}>
            {call.notice}
          </T>
        )}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button
            title={t('Try again')}
            icon="refresh-cw"
            loading={busy}
            style={{ flex: 1 }}
            onPress={() => {
              setBusy(true);
              void retryMedia().finally(() => setBusy(false));
            }}
          />
          <Button title={t('Hang up')} icon="phone-off" variant="danger" style={{ flex: 1 }} onPress={hangUp} />
        </View>
      </View>
    </View>
  );
}

/**
 * Messages that arrive in the call chat while it is closed: a short card above the controls that
 * fades out by itself (tap opens the chat). Up to three at a time, newest at the bottom.
 */
export function ChatToasts({ messages, hidden, bottom, onOpen }: { messages: CallChatMessage[]; hidden: boolean; bottom: number; onOpen: () => void }) {
  const [seen, setSeen] = useState(messages.length);
  const [toasts, setToasts] = useState<CallChatMessage[]>([]);
  // New messages are picked up while rendering (not in an effect), so nothing renders twice.
  if (messages.length !== seen) {
    setSeen(messages.length);
    const fresh = messages.length > seen ? messages.slice(seen).filter((m) => !m.mine) : [];
    if (!hidden && fresh.length) setToasts((list) => [...list, ...fresh].slice(-3));
  }
  if (hidden && toasts.length) setToasts([]);
  if (!toasts.length) return null;
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', start: 12, end: 12, bottom, alignItems: 'center', gap: 8, zIndex: 30 }}>
      {toasts.map((m) => (
        <ChatToast key={m.id} message={m} onOpen={onOpen} onDone={() => setToasts((list) => list.filter((x) => x.id !== m.id))} />
      ))}
    </View>
  );
}

export function ChatToast({ message, onOpen, onDone }: { message: CallChatMessage; onOpen: () => void; onDone: () => void }) {
  const [fade] = useState(() => new Animated.Value(0));
  useEffect(() => {
    Animated.timing(fade, { toValue: 1, duration: 180, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web' }).start();
    const timer = setTimeout(() => {
      Animated.timing(fade, { toValue: 0, duration: 400, easing: Easing.in(Easing.cubic), useNativeDriver: Platform.OS !== 'web' }).start(({ finished }) => finished && onDone());
    }, TOAST_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per toast
  }, []);
  return (
    <Animated.View style={{ opacity: fade, transform: [{ translateY: fade.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }], maxWidth: 420, width: '100%' }}>
      <Pressable
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={t('Open call chat')}
        // Solid, not glass: it has to read over any video or shared screen.
        style={{
          flexDirection: 'row',
          alignItems: 'flex-start',
          gap: 10,
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderRadius: radius.lg,
          backgroundColor: colors.surfaceHigh,
          borderWidth: 1,
          borderColor: colors.surfaceHighest,
          borderStartWidth: 3,
          borderStartColor: colors.amber,
          ...(Platform.OS === 'web' ? ({ boxShadow: '0 8px 24px rgba(0,0,0,0.45)' } as object) : { elevation: 8 }),
        }}>
        <View style={{ marginTop: 2 }}>
          <Icon name="message-square" size={16} color={colors.amberText} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          {!!message.author && (
            <T variant="label" color={colors.amberText} numberOfLines={1}>
              {message.author}
            </T>
          )}
          <T variant="body" numberOfLines={2}>
            {message.text}
          </T>
        </View>
      </Pressable>
    </Animated.View>
  );
}
