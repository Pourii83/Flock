import {
  Platform,
  View,
} from 'react-native';
import { Pressable } from '@/components/pressable';

import { clock } from '@/lib/format';
import { callLine, parseCallLog } from '@/lib/call-log';
import { pinNoteRef, systemText } from '@/lib/system-message';
import type { Conversation, Message } from '@/lib/types';
import { useTyping } from '@/state/chat-store';
import { chatColumn, chatSkin, colors, getThemeMode, material, radius } from '@/theme';
import { TypingDots } from '../typing-dots';
import { Icon, PushPin, Tooltip, T } from '../ui';
import { t, isRTL } from '@/lib/i18n';
import { noteId } from './shared';
import { ReactionChips } from './bubble';

/** Selection works on notes (pinned, group and call notes) like it does on bubbles. */
type NoteSelect = {
  desktop?: boolean;
  selected?: boolean;
  selectionMode?: boolean;
  onToggleSelect?: () => void;
};

/** The row around a note: tinted edge to edge while selecting, like a picked message. */
function rowStyle(desktop: boolean | undefined, selected: boolean | undefined, selectionMode: boolean | undefined, hovered: boolean) {
  return [
    {
      marginVertical: 8,
      // Same content width as the normal row: only the tinted band grows outward.
      marginHorizontal: selectionMode ? (desktop ? -32 : -14) : 0,
      paddingHorizontal: selectionMode ? (desktop ? 56 : 38) : 24,
      paddingVertical: selectionMode ? 1 : 0,
      alignItems: 'center' as const,
      backgroundColor: selected ? colors.amberTint : selectionMode && hovered ? colors.surface : 'transparent',
    },
    Platform.OS === 'web'
      ? ({
          outlineStyle: 'none',
          cursor: selectionMode ? 'pointer' : 'auto',
          transitionProperty: 'background-color',
          transitionDuration: selected || selectionMode ? '0ms' : '1100ms',
          transitionTimingFunction: 'ease-out',
        } as object)
      : null,
  ];
}

/** The tick circle at the row's start edge, in the same place as a bubble's tick. */
function SelectTick({ show, selected, desktop }: { show?: boolean; selected?: boolean; desktop?: boolean }) {
  if (!show) return null;
  return (
    <View pointerEvents="none" style={{ position: 'absolute', start: desktop ? 4 : 8, top: 0, bottom: 0, justifyContent: 'center' }}>
      <View
        style={{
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
    </View>
  );
}

/**
 * Centered note for group events ("Maya added Leo", "Leo is now an admin"…). A "pinned" note works like
 * a call note (user request): tap it to go to the pinned message; right-click or long-press it to
 * reply, react or delete.
 */
export function SystemNote({
  message,
  meId,
  menuOpen,
  onOpenMenu,
  onJumpTo,
  owner,
  desktop,
  selected,
  selectionMode,
  onToggleSelect,
}: {
  message: Message;
  meId: string | undefined;
  menuOpen: boolean;
  onOpenMenu: (point: { x: number; y: number }) => void;
  owner: boolean;
  onJumpTo: (id: string) => void;
} & NoteSelect) {
  const pinRef = pinNoteRef(message.body);
  const ink = selected ? colors.onAmber : colors.textMuted;
  const text = (
    <T variant="bodySm" color={ink} style={{ textAlign: 'center' }}>
      {systemText(message.body)}
    </T>
  );
  // Other group events stay out of a selection; the group's owner can still delete one from its menu.
  if (pinRef === null && !owner)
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
    <Pressable
      onPress={selectionMode ? onToggleSelect : undefined}
      tabIndex={selectionMode && onToggleSelect ? 0 : -1}
      {...noteId(message.id)}
      style={({ hovered }: any) => rowStyle(desktop, selected, selectionMode, hovered)}>
      <SelectTick show={selectionMode} selected={selected} desktop={desktop} />
      {/* The tooltip's box starts at the leading edge by default; a pin note sits in the middle like a call (user report). */}
      <Tooltip label={pinRef === null ? t('Message actions') : t('Show the pinned message')} style={{ alignSelf: 'center' }}>
        <Pressable
          // In selection mode the row itself takes the tap (a pressable would swallow it here).
          pointerEvents={selectionMode ? 'none' : 'auto'}
          onPress={() => pinRef && onJumpTo(pinRef)}
          onLongPress={openAtTouch}
          delayLongPress={350}
          accessibilityRole="button"
          accessibilityLabel={pinRef === null ? t('Message actions') : t('Show the pinned message')}
          {...(Platform.OS === 'web' ? ({ onContextMenu: openAtPointer } as object) : {})}
          style={({ hovered }: any) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            backgroundColor: selected ? colors.amber : hovered ? colors.surfaceHigh : colors.surface,
            borderRadius: radius.pill,
            borderWidth: 1,
            borderColor: menuOpen ? colors.amber : 'transparent',
            paddingHorizontal: 14,
            paddingVertical: 6,
          })}>
          {pinRef !== null && <PushPin size={13} color={selected ? colors.onAmber : colors.textMuted} />}
          {text}
        </Pressable>
      </Tooltip>
      <ReactionChips message={message} mine={false} meId={meId} center />
    </Pressable>
  );
}

/**
 * A finished call, as a compact centered row: icon, what kind of call it was, and how it ended.
 * It opens the same message menu as a bubble (reply, react, delete), so a call log can be answered
 * or cleared from the chat instead of sitting there for good (user request).
 */
export function CallNote({
  message,
  meId,
  menuOpen,
  onOpenMenu,
  desktop,
  selected,
  selectionMode,
  onToggleSelect,
}: {
  message: Message;
  meId: string | undefined;
  menuOpen: boolean;
  onOpenMenu: (point: { x: number; y: number }) => void;
} & NoteSelect) {
  const line = callLine(message.call ?? parseCallLog(message, meId));
  const tone = selected ? colors.onAmber : line.missed ? colors.danger : colors.textMuted;
  const openAtPointer = (event: any) => {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    onOpenMenu({ x: event?.clientX ?? 24, y: event?.clientY ?? 120 });
  };
  const openAtTouch = (event: any) =>
    onOpenMenu({ x: event?.nativeEvent?.pageX ?? 24, y: event?.nativeEvent?.pageY ?? 120 });
  return (
    <Pressable
      onPress={selectionMode ? onToggleSelect : undefined}
      tabIndex={selectionMode && onToggleSelect ? 0 : -1}
      {...noteId(message.id)}
      style={({ hovered }: any) => rowStyle(desktop, selected, selectionMode, hovered)}>
      <SelectTick show={selectionMode} selected={selected} desktop={desktop} />
      <Pressable
        pointerEvents={selectionMode ? 'none' : 'auto'}
        onLongPress={openAtTouch}
        delayLongPress={350}
        accessibilityRole="button"
        accessibilityLabel={t('Message actions')}
        {...(Platform.OS === 'web' ? ({ onContextMenu: openAtPointer } as object) : {})}
        style={({ hovered }: any) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          backgroundColor: selected ? colors.amber : hovered ? colors.surfaceHigh : colors.surface,
          borderRadius: radius.pill,
          borderWidth: 1,
          borderColor: menuOpen ? colors.amber : 'transparent',
          paddingHorizontal: 14,
          paddingVertical: 7,
        })}>
        <Icon name={line.icon} size={15} color={selected ? colors.onAmber : line.missed ? colors.danger : colors.teal} />
        <T variant="bodySm" color={selected ? colors.onAmber : line.missed ? colors.danger : colors.text}>
          {line.title}
        </T>
        {!!line.sub && (
          <T variant="bodySm" color={tone}>
            {`· ${line.sub}`}
          </T>
        )}
        <T variant="bodySm" color={selected ? colors.onAmber : colors.textDim}>
          {clock(message.createdAt)}
        </T>
      </Pressable>
      <ReactionChips message={message} mine={false} meId={meId} center />
    </Pressable>
  );
}

export function DayDivider({ label, desktop }: { label: string; desktop: boolean }) {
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

export function EmptyThread({ conversation }: { conversation: Conversation }) {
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

export function TypingIndicator({ conversation, floating, desktop }: { conversation: Conversation; floating?: boolean; desktop?: boolean }) {
  const typing = useTyping(conversation.id);
  if (!typing.length) return null;
  const names = typing.map((id) => conversation.members.find((m) => m.id === id)?.displayName.split(' ')[0]).filter(Boolean);
  const colMax = desktop ? chatColumn(48) : undefined;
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
