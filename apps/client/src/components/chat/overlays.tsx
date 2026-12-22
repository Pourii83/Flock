import { useEffect, useState, type ReactNode } from 'react';
import {
  Animated,
  Easing,
  Platform,
  View,
} from 'react-native';
import { Pressable } from '@/components/pressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { chatColumn, chatSkin, colors, hoverFill, material, radius } from '@/theme';
import { Icon, IconButton, PushPin, Tooltip, T } from '../ui';
import { t, num } from '@/lib/i18n';

/** The centered floating day pill that appears while scrolling up, fades when idle, and jumps to day start on tap. */
export function FloatingDayPill({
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
export function JumpToNewest({ visible, bottom = 96, onPress }: { visible: boolean; bottom?: number; onPress: () => void }) {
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

/** Telegram-style selection bar: replaces the thread header while messages are selected on mobile. */
export function SelectionBar({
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
  canForward = true,
  canKeep = true,
  card,
  voiceBar,
}: {
  canForward?: boolean;
  /** Can the one selected message be saved or pinned (a text or a file, not a note)? */
  canKeep?: boolean;
  /** The playing voice message, inside the card under its row, as in the chat's header. */
  voiceBar?: ReactNode;
  /** Telegram: the same floating rounded card as the chat's header, over the messages (Flock Issues). */
  card?: { desktop: boolean };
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
  const row = card
    ? {
        // As tall as the chat's header row it stands in for, so the card doesn't jump.
        minHeight: 66,
        paddingHorizontal: 6,
        paddingVertical: 8,
      }
    : {
        paddingHorizontal: 6,
        paddingTop: insets.top + 12,
        paddingBottom: 12,
        backgroundColor: colors.surface,
        borderBottomWidth: 1,
        borderBottomColor: colors.surfaceHigh,
      };
  const bar = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, ...row }}>
      <IconButton name="x" label={t('Cancel')} onPress={onClose} size={36} iconSize={18} />
      <T variant="labelLg" numberOfLines={1} accessibilityLabel={t('{n} selected', { n: num(count) })} style={{ flex: 1, paddingHorizontal: 6, ...(card && !card.desktop ? { fontSize: 17 } : null) }}>
        {/* A phone's card has room for the count only beside its seven buttons (Telegram shows it so). */}
        {card && !card.desktop ? num(count) : t('{n} selected', { n: num(count) })}
      </T>
      <IconButton name="corner-up-left" label={t('Reply')} onPress={onReply} disabled={!single} size={36} iconSize={17} />
      <IconButton name="copy" label={t('Copy')} onPress={onCopy} size={36} iconSize={17} />
      <IconButton name="corner-up-right" label={t('Forward')} onPress={onForward} disabled={!canForward} size={36} iconSize={17} style={{ opacity: canForward ? 1 : 0.4 }} />
      <IconButton name="bookmark" label={t('Saved Messages')} onPress={onSave} disabled={!single || !canKeep} size={36} iconSize={17} />
      {/* Centred like its neighbours: a tooltip's wrapper otherwise sits at the row's top (Flock Issues). */}
      <Tooltip label={t('Pin')} style={{ alignSelf: 'center' }}>
        <Pressable
          onPress={onPin}
          disabled={!single || !canKeep}
          accessibilityRole="button"
          accessibilityLabel={t('Pin')}
          style={({ hovered, pressed }: any) => ({
            width: 36,
            height: 36,
            borderRadius: 18,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: single && canKeep ? 1 : 0.4,
            backgroundColor: hoverFill({ pressed, hovered }),
          })}>
          <PushPin size={17} color={colors.text} />
        </Pressable>
      </Tooltip>
      <IconButton name="trash-2" label={t('Delete')} onPress={onDelete} disabled={!canDelete} color={colors.danger} size={36} iconSize={17} style={{ opacity: canDelete ? 1 : 0.4 }} />
    </View>
  );
  if (!card) return bar;
  return (
    <View style={{ paddingHorizontal: card.desktop ? 16 : 10, paddingTop: card.desktop ? 10 : insets.top + 8, alignItems: 'center' }} pointerEvents="box-none">
      <View
        style={{
          width: '100%',
          maxWidth: card.desktop ? chatColumn() : undefined,
          backgroundColor: colors.surface,
          ...material('chrome'),
          borderRadius: radius.xl,
          ...(Platform.OS === 'web' ? ({ boxShadow: '0 1px 6px -1px rgba(0, 0, 0, 0.22)' } as object) : { elevation: 3 }),
        }}>
        {bar}
        {voiceBar ? <View style={{ zIndex: 2 }}>{voiceBar}</View> : null}
      </View>
    </View>
  );
}
