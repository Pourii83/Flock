import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useState } from 'react';
import { Animated, Easing, Platform, useWindowDimensions, View } from 'react-native';
import { Pressable } from '@/components/pressable';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useCalls } from '@/state/calls';
import { useConversation } from '@/state/chat-store';
import { clear, colors, radius } from '@/theme';
import { Avatar, ConversationAvatar } from '../avatar';
import { Icon, T, type IconName } from '../ui';
import { TypingDots } from '../typing-dots';
import { t } from '@/lib/i18n';
import { Notice, callName, usePulse } from './shared';

export function RoundAction({
  icon,
  label,
  bg,
  color = colors.text,
  size = 72,
  onPress,
  glow,
}: {
  icon: IconName;
  label?: string;
  bg: string;
  color?: string;
  size?: number;
  onPress: () => void;
  glow?: string;
}) {
  return (
    <View style={{ alignItems: 'center', gap: 10 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={onPress}
        style={({ pressed }) => ({
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: bg,
          alignItems: 'center',
          justifyContent: 'center',
          transform: [{ scale: pressed ? 0.94 : 1 }],
          shadowColor: glow,
          shadowOpacity: glow ? 0.55 : 0,
          shadowRadius: 24,
          shadowOffset: { width: 0, height: 0 },
          elevation: glow ? 10 : 0,
        })}>
        <Icon name={icon} size={size * 0.38} color={color} />
      </Pressable>
      {label && (
        <T variant="labelLg" color={colors.amberSoftText} style={{ fontSize: 15 }}>
          {label}
        </T>
      )}
    </View>
  );
}

/** Incoming (Stitch "Incoming Video Call") and outgoing ringing screen. */
export function RingingCall() {
  const { call, accept, decline, hangUp } = useCalls();
  const { self: user } = useCalls();
  const conversation = useConversation(call.conversationId ?? undefined);
  const pulse = usePulse();
  const incoming = call.phase === 'incoming';
  // A phone held sideways has very little height: the avatar and the type shrink so the
  // accept/decline buttons always stay on screen (user report).
  const { width, height } = useWindowDimensions();
  const compact = height < 560;
  const landscape = compact && width > height;
  const actionSize = compact ? 58 : 72;
  // Only the middle block gives way, so the buttons always keep their room: the ring follows
  // whatever height is left after the name and the line under it (a phone held sideways).
  // Start from an estimate of the room the middle block gets, so the ring never has to jump from one
  // size to another on the first frame (user report). The real measurement only fine-tunes it, under
  // a short fade, so the correction is never visible.
  const [middleHeight, setMiddleHeight] = useState(() => Math.max(0, height - (compact ? 210 : 360)));
  const textHeight = compact ? 84 : 150;
  const ringSize = landscape
    ? Math.max(72, Math.min(150, height - 210))
    : Math.max(72, Math.min(240, (middleHeight || (compact ? 150 : 240)) - textHeight));
  const avatarSize = Math.round(ringSize * 0.75);
  const [ringFade] = useState(() => new Animated.Value(0));
  useEffect(() => {
    Animated.timing(ringFade, { toValue: 1, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web' }).start();
  }, [ringFade]);
  const ringScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.25] });
  const ringOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.5, 0] });

  const badge = (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.surface, borderRadius: radius.pill, paddingHorizontal: 18, paddingVertical: 8 }}>
        <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: colors.amber }} />
        <T variant="overline" color={colors.amberText} style={{ fontSize: 14 }}>
          {call.video ? t('FLOCK HD VIDEO') : t('FLOCK VOICE')}
        </T>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <T variant="body" color={colors.amberSoftText}>
          {t('Secure session')}
        </T>
        <Icon name="lock" size={14} color={colors.teal} />
      </View>
    </>
  );
  const ring = (
    <View style={{ width: ringSize, height: ringSize, alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View
        style={{
          position: 'absolute',
          width: ringSize,
          height: ringSize,
          borderRadius: ringSize / 2,
          borderWidth: compact ? 12 : 18,
          borderColor: colors.amberGlow,
          opacity: ringOpacity,
          transform: [{ scale: ringScale }],
        }}
      />
      <View
        style={{
          position: 'absolute',
          width: ringSize - 10,
          height: ringSize - 10,
          borderRadius: (ringSize - 10) / 2,
          borderWidth: compact ? 10 : 14,
          borderColor: colors.amberGlow,
        }}
      />
      {call.isGroup && conversation ? (
        <ConversationAvatar conversation={conversation} meId={user?.id} size={avatarSize} />
      ) : (
        <Avatar user={call.peer} size={avatarSize} ring={colors.teal} ringBg={colors.canvas} />
      )}
    </View>
  );
  const identity = (
    <>
      <T variant="display" style={{ fontSize: compact ? 26 : 40, textAlign: 'center' }}>
        {callName(call)}
      </T>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <T variant="bodyLg" color={colors.amberSoftText} style={{ fontSize: compact ? 15 : 18, textAlign: 'center' }}>
          {incoming
            ? call.isGroup && call.peer
              ? t('{name} is calling the group', { name: call.peer.displayName })
              : call.video
                ? t('Flock Video Calling')
                : t('Flock Voice Calling')
            : t('Ringing')}
        </T>
        {!incoming && <TypingDots size={5} color={colors.amberText} />}
        <Icon name="bar-chart-2" size={18} color={colors.amberText} />
      </View>
      {!compact && !call.isGroup && !!call.peer?.title && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.surface, borderRadius: radius.pill, paddingHorizontal: 14, paddingVertical: 6 }}>
          <Icon name="briefcase" size={14} color={colors.textMuted} />
          <T variant="body" color={colors.amberSoftText}>
            {call.peer.title}
          </T>
        </View>
      )}
    </>
  );
  const quick = (
    <>
      {incoming && (
        <View style={{ flexDirection: 'row', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
          {[
            { icon: 'message-square' as const, text: t("Can't talk right now") },
            { icon: 'clock' as const, text: t('Call you back?') },
          ].map((q) => (
            <Pressable
              key={q.text}
              onPress={() => decline(q.text)}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                backgroundColor: pressed ? colors.surfaceHigh : colors.surface,
                borderRadius: radius.pill,
                paddingHorizontal: 16,
                paddingVertical: 12,
              })}>
              <Icon name={q.icon} size={16} color={colors.amberText} />
              <T variant="body" style={{ fontSize: 15 }}>
                {q.text}
              </T>
            </Pressable>
          ))}
        </View>
      )}
    </>
  );
  const actions = (
    <>
      <View style={{ flexDirection: 'row', justifyContent: 'space-evenly', alignItems: 'flex-start' }}>
        {incoming ? (
          <>
            <RoundAction icon="phone-off" label={t('Decline')} bg={colors.dangerDeep} color={colors.dangerText} glow={colors.danger} size={actionSize} onPress={() => decline()} />
            {call.video && (
              <View style={{ paddingTop: compact ? 4 : 10 }}>
                <RoundAction icon="video-off" label={t('Audio only')} bg={colors.surfaceHigh} size={Math.round(actionSize * 0.72)} onPress={() => accept(true)} />
              </View>
            )}
            <RoundAction
              icon={call.video ? 'video' : 'phone'}
              label={t('Accept')}
              bg={colors.online}
              color="#003824"
              glow={colors.accept}
              size={actionSize}
              onPress={() => accept()}
            />
          </>
        ) : (
          <RoundAction icon="phone-off" label={t('Cancel')} bg={colors.dangerDeep} color={colors.dangerText} glow={colors.danger} size={actionSize} onPress={hangUp} />
        )}
      </View>
      {!!call.notice && <Notice text={call.notice} />}
    </>
  );

  // A phone held sideways: who is calling on one side, the answers on the other, so nothing has to
  // squeeze into the little height left (user report: the status ran into the avatar).
  if (landscape) {
    return (
      <SafeAreaView style={{ flex: 1 }}>
        <LinearGradient colors={[colors.amberTint, clear(colors.canvas)]} style={{ position: 'absolute', left: 0, right: 0, top: 0, height: '60%' }} />
        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 24, paddingVertical: 12, gap: 24, maxWidth: 900, width: '100%', alignSelf: 'center' }}>
          <Animated.View style={{ flex: 1, alignItems: 'center', gap: 8, opacity: ringFade }}>
            {badge}
            {ring}
            {identity}
          </Animated.View>
          <View style={{ flex: 1, gap: 18, justifyContent: 'center' }}>
            {quick}
            {actions}
          </View>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={{ flex: 1 }}>
      <LinearGradient
        colors={[colors.amberTint, clear(colors.canvas)]}
        style={{ position: 'absolute', left: 0, right: 0, top: 0, height: '60%' }}
      />
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'space-between', padding: compact ? 14 : 24, maxWidth: 520, width: '100%', alignSelf: 'center' }}>
        <View style={{ alignItems: 'center', gap: 8, paddingTop: compact ? 4 : 16 }}>
          {badge}
        </View>

        <Animated.View
          style={{ flex: 1, minHeight: 0, alignItems: 'center', justifyContent: 'center', gap: compact ? 8 : 14, opacity: ringFade }}
          onLayout={(e) => setMiddleHeight(e.nativeEvent.layout.height)}>
          {ring}
          {identity}
        </Animated.View>

        <View style={{ width: '100%', gap: compact ? 14 : 32, paddingBottom: 12 }}>
          {quick}
          {actions}
        </View>
      </View>
    </SafeAreaView>
  );
}
