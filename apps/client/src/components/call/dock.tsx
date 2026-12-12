import { type ReactNode } from 'react';
import { View } from 'react-native';
import { Pressable } from '@/components/pressable';

import { useIsWide } from '@/hooks/use-layout';
import { colors, hoverFill, material, radius } from '@/theme';
import { HandIcon, Icon, T, Tooltip, type IconName, UnreadBadge } from '../ui';
import { t } from '@/lib/i18n';

/** The small round handle on a dock button's corner that opens its menu.
 *  It sits inside the circle: hanging below it pushed into the dock's label row (user report). */
export function ChevronBadge({ label, open, onPress }: { label: string; open: boolean; onPress: () => void }) {
  return (
    <View style={{ position: 'absolute', end: 0, bottom: 0 }}>
      <Tooltip label={label} side="bottom">
        <Pressable
          accessibilityLabel={label}
          onPress={onPress}
          hitSlop={6}
          style={({ pressed, hovered }: any) => ({
            width: 22,
            height: 22,
            borderRadius: 11,
            borderWidth: 2,
            borderColor: colors.base,
            backgroundColor: open ? colors.amber : pressed || hovered ? colors.panel : colors.barDeep,
            ...(!open ? material('float') : null),
            alignItems: 'center',
            justifyContent: 'center',
          })}>
          <Icon name={open ? 'chevron-down' : 'chevron-up'} size={12} color={open ? colors.onAmber : colors.text} />
        </Pressable>
      </Tooltip>
    </View>
  );
}

/** Mic toggle with a small handle that opens the microphone settings. */
export function MicButton({ muted, speaking, panelOpen, onToggle, onOpenPanel, size }: { muted: boolean; speaking: boolean; panelOpen: boolean; onToggle: () => void; onOpenPanel: () => void; size?: number }) {
  return (
    <View>
      <DockButton icon={muted ? 'mic-off' : 'mic'} active={!muted} danger={muted} ring={speaking} onPress={onToggle} label={muted ? t('Unmute') : t('Mute')} size={size} />
      <ChevronBadge label={t('Microphone settings')} open={panelOpen} onPress={onOpenPanel} />
    </View>
  );
}

/**
 * Speaker: pressing it mutes/unmutes everyone's audio (like the mic button mutes my microphone);
 * the small handle opens the sound output menu where each person's volume stays adjustable.
 */
export function OutputButton({ muted, panelOpen, onToggleMute, onOpenPanel, size }: { muted: boolean; panelOpen: boolean; onToggleMute: () => void; onOpenPanel: () => void; size?: number }) {
  const label = muted ? t('Unmute call audio') : t('Mute call audio');
  return (
    <View>
      <DockButton icon={muted ? 'volume-x' : 'volume-2'} active={!muted} danger={muted} onPress={onToggleMute} label={label} size={size} />
      <ChevronBadge label={t('Sound output settings')} open={panelOpen} onPress={onOpenPanel} />
    </View>
  );
}

/** Camera toggle with a handle that opens the camera list (where the platform can list cameras). */
export function CameraButton({
  off,
  panelOpen,
  onToggle,
  onOpenPanel,
  canSwitch,
  size,
}: {
  off: boolean;
  panelOpen: boolean;
  onToggle: () => void;
  onOpenPanel: () => void;
  canSwitch: boolean;
  size?: number;
}) {
  return (
    <View>
      <DockButton icon={off ? 'video-off' : 'video'} active={!off} onPress={onToggle} label={off ? t('Turn camera on') : t('Turn camera off')} size={size} />
      {canSwitch && <ChevronBadge label={t('Camera settings')} open={panelOpen} onPress={onOpenPanel} />}
    </View>
  );
}

/** One column of the phone dock: a round control with its name underneath.
 *  Every column is the same width and the name stays inside it, so the six buttons line up. */
export function DockTile({ label, on, danger, children }: { label: string; on?: boolean; danger?: boolean; children: ReactNode }) {
  return (
    <View style={{ flex: 1, minWidth: 0, alignItems: 'center', gap: 7 }}>
      {/* Its own centred box: a tooltip wrapper (web) aligns to the start, which pushed Chat and More
          off their labels (user report). */}
      <View>{children}</View>
      <T
        variant="labelSm"
        color={danger ? colors.danger : on ? colors.amberText : colors.textMuted}
        numberOfLines={1}
        style={{ alignSelf: 'stretch', textAlign: 'center' }}>
        {label}
      </T>
    </View>
  );
}

/** A labelled pill on the phone dock's second row (raise hand, share screen, flip). */
export function DockPill({ icon, hand, label, active, onPress }: { icon?: IconName; hand?: boolean; label: string; active?: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        height: 38,
        paddingHorizontal: 14,
        borderRadius: radius.pill,
        backgroundColor: active ? colors.amberGlow : pressed ? colors.surfaceHighest : colors.surfaceHigh,
      })}>
      {hand ? <HandIcon size={16} color={active ? colors.amberText : colors.text} /> : <Icon name={icon as IconName} size={16} color={active ? colors.amberText : colors.text} />}
      <T variant="label" color={active ? colors.amberText : colors.text} numberOfLines={1}>
        {label}
      </T>
    </Pressable>
  );
}

export function DockButton({
  icon,
  hand,
  active,
  onPress,
  label,
  badge = 0,
  danger,
  ring,
  size: sizeProp,
}: {
  icon?: IconName;
  /** Monochrome raised-hand glyph instead of a Feather icon. */
  hand?: boolean;
  active: boolean;
  onPress: () => void;
  label: string;
  badge?: number;
  danger?: boolean;
  ring?: boolean;
  size?: number;
}) {
  const wide = useIsWide();
  const size = sizeProp ?? (wide ? 54 : 50);
  return (
    <Tooltip label={label}>
      <Pressable
        accessibilityLabel={label}
        onPress={onPress}
        style={({ pressed, hovered }: any) => ({
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: danger ? colors.dangerTint : active ? colors.amberGlow : hoverFill({ pressed, hovered }, colors.surfaceHigh),
          alignItems: 'center',
          justifyContent: 'center',
          transform: [{ scale: pressed ? 0.94 : 1 }],
          // The mic lights up while I'm talking (others see the same on my avatar).
          borderWidth: 2,
          borderColor: ring ? colors.amber : 'transparent',
        })}>
        {hand ? (
          <HandIcon size={Math.round(size * 0.41)} color={danger ? colors.danger : active ? colors.amberText : colors.text} />
        ) : (
          <Icon name={icon as IconName} size={Math.round(size * 0.41)} color={danger ? colors.danger : active ? colors.amberText : colors.text} />
        )}
        {badge > 0 && <UnreadBadge count={badge} style={{ position: 'absolute', top: 2, end: 2 }} />}
      </Pressable>
    </Tooltip>
  );
}
