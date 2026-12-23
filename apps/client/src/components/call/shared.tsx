import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Animated, Easing, Platform, StyleSheet, View } from 'react-native';

import { type NetQuality } from '@/state/calls';
import { colors, material, onThemeChange, radius } from '@/theme';
import { Icon, T, Tooltip, type IconName } from '../ui';
import type { User } from '@/lib/types';
import { t } from '@/lib/i18n';

export const REACTIONS = ['❤️', '👏', '👍', '🔥', '✨'];

/** Width of the call chat when it is pinned beside the stage. */
export const CALL_CHAT_DOCK_WIDTH = 340;

/** Small badge for a weak connection (nothing while it's fine): amber = weak, red = very weak. */
export function NetBadge({ q, size = 22, style, label }: { q?: NetQuality; size?: number; style?: object; label?: string }) {
  if (!q || q === 'good') return null;
  const color = q === 'poor' ? colors.danger : colors.amber;
  const text = label ?? (q === 'poor' ? t('Very weak connection') : t('Weak connection'));
  return (
    <Tooltip label={text}>
      <View
        accessibilityRole="image"
        accessibilityLabel={text}
        style={[
          { width: size, height: size, borderRadius: size / 2, backgroundColor: colors.panel, borderWidth: 1.5, borderColor: color, alignItems: 'center', justifyContent: 'center' },
          style,
        ]}>
        <Icon name={q === 'poor' ? 'wifi-off' : 'wifi'} size={Math.round(size * 0.55)} color={color} />
      </View>
    </Tooltip>
  );
}

/** Tooltip text for a connection badge: which side is weak, and how weak. */
export function netBadgeLabel(q: NetQuality | undefined, who?: string | null) {
  if (!q || q === 'good') return '';
  if (who === 'you') return q === 'poor' ? t('Your connection is very weak') : t('Your connection is weak');
  if (who) return q === 'poor' ? t("{name}'s connection is very weak", { name: who }) : t("{name}'s connection is weak", { name: who });
  return q === 'poor' ? t('Very weak connection') : t('Weak connection');
}

/** What a call is called: the group's title, or for a direct call the other person's name. */
export function callName(call: { isGroup: boolean; title: string; peer: User | null }, other?: User | null) {
  if (call.isGroup) return call.title;
  return other?.displayName ?? call.peer?.displayName ?? call.title;
}

export function usePulse() {
  const [v] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const loop = Animated.loop(
      // Not an interaction: an endless one holds lists' rendering back (see loader.tsx).
      Animated.timing(v, { toValue: 1, duration: 1800, easing: Easing.out(Easing.quad), useNativeDriver: Platform.OS !== 'web', isInteraction: false }),
    );
    loop.start();
    return () => loop.stop();
  }, [v]);
  return v;
}

export function Notice({ text }: { text: string }) {
  return (
    <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name="info" size={14} color={colors.textMuted} />
      <T variant="bodySm" color={colors.textMuted} style={{ textAlign: 'center', flexShrink: 1 }}>
        {text}
      </T>
    </View>
  );
}

export const TOAST_MS = 4500;
/** How long the controls a tap brought up stay before they fade away over a shared screen. */
export const CONTROLS_HIDE_MS = 4000;
/** One duration and one curve for the controls: they fade, and the stage and its pills follow them. */
export const CHROME_MS = 320;
export const CHROME_EASE = 'cubic-bezier(0.2, 0, 0, 1)';

/** A style the browser transitions by itself; null on a phone, where Animated does the same work. */
export const webTransition = (...props: string[]) =>
  Platform.OS === 'web' ? { transition: props.map((p) => `${p} ${CHROME_MS}ms ${CHROME_EASE}`).join(', ') } : null;

/**
 * The controls' fade as one value: null in the browser, where the transition above is enough, and an
 * Animated value on a phone, which the stage padding rides too (padding can't be driven natively).
 */
export function useChromeFade(hidden: boolean) {
  const web = Platform.OS === 'web';
  const [fade] = useState(() => new Animated.Value(hidden ? 0 : 1));
  useEffect(() => {
    if (web) return;
    Animated.timing(fade, { toValue: hidden ? 0 : 1, duration: CHROME_MS, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
  }, [hidden, fade, web]);
  return web ? null : fade;
}

export function useElapsed(since: number | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return since ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
}

export type Panel = 'chat' | 'quality' | 'invite' | 'audio' | 'mic' | 'more' | 'reactions' | 'cameras' | 'watch' | null;

/** Where a dock button sits (horizontal centre in window coordinates) so its popover can open above it. */
export function useAnchor() {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const [x, setX] = useState<number | null>(null);
  // Returned as separate values so render code never reads through a ref-holding object.
  const measure = (then: () => void) => {
    const node = ref.current;
    if (!node?.measureInWindow) return then();
    node.measureInWindow((px, _py, w) => {
      if (Number.isFinite(px) && w > 0) setX(px + w / 2);
      then();
    });
  };
  return [x, ref, measure] as const;
}

/** What to do when the microphone or camera don't work (the failure guidance, in the panels). */
export function MediaHelpNote() {
  return (
    <View style={{ gap: 8, padding: 12, borderRadius: radius.lg, backgroundColor: colors.surfaceHigh }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Icon name="help-circle" size={15} color={colors.amberText} />
        <T variant="labelLg">{t('Audio & video setup')}</T>
      </View>
      {[
        t('Allow the microphone and camera in your browser site settings (the lock icon next to the address), then reload.'),
        t('Close other apps that use the microphone or camera and try again.'),
        t('If an extension or browser policy blocks calls, turn it off or use the Flock desktop app.'),
      ].map((line) => (
        <View key={line} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
          <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: colors.textMuted, marginTop: 7 }} />
          <T variant="bodySm" color={colors.textMuted} style={{ flex: 1 }}>
            {line}
          </T>
        </View>
      ))}
    </View>
  );
}

export type MenuItem = { icon?: IconName; hand?: boolean; label: string; active?: boolean; badge?: number; onPress: () => void; /** Spans both columns. */ full?: boolean };

/** Someone on the call screen: me or a remote participant (or a placeholder while waiting). */
export type Person = {
  id: string;
  user: User | null;
  self?: boolean;
  stream: MediaStream | null;
  /** Show their camera (not a shared screen) in the tile. */
  video: boolean;
  mirror?: boolean;
  speaking?: boolean;
  /** Their microphone audio, for the level meter. */
  audio?: MediaStream | null;
  net?: NetQuality;
  /** They're sharing their screen (it can be opened on the stage). */
  screen?: boolean;
  /** The shared screen itself, for the dimmed preview on a tile while it isn't open. */
  screenStream?: MediaStream | null;
  muted?: boolean;
  /** They turned the call's sound off and hear nobody. */
  deafened?: boolean;
  /** Hand raised in a group call. */
  raised?: boolean;
  connecting?: boolean;
  /** No one here yet: show this text instead of a person. */
  placeholder?: string;
};

// Rebuilt when the theme changes, since the tokens are read when the sheet is made.
export const makeStyles = () => StyleSheet.create({
  glass: {
    backgroundColor: colors.glass,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.hairline,
    ...(Platform.OS === 'web' ? ({ backdropFilter: 'blur(16px)' } as object) : {}),
  },
  tag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  mini: {
    position: 'absolute',
    end: 16,
    borderRadius: radius.xl,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.panel,
    elevation: 12,
    // Liquid Glass: frosted, so the chat under the floating window can't show through its text.
    ...material('float'),
  },
  pip: {
    width: 120,
    height: 170,
    borderRadius: radius.lg,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.rail,
  },
  popover: {
    position: 'absolute',
    alignSelf: 'center',
    width: 360,
    maxWidth: '94%',
    maxHeight: '70%',
    gap: 14,
    padding: 14,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.panel,
    elevation: 18,
    ...material('float'),
  },
  sidePanel: {
    position: 'absolute',
    end: 16,
    top: 88,
    width: 340,
    maxWidth: '92%',
    maxHeight: '76%',
    gap: 20,
    padding: 18,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.panel,
    elevation: 18,
    ...material('float'),
  },
});
export let styles = makeStyles();
onThemeChange(() => {
  styles = makeStyles();
});
