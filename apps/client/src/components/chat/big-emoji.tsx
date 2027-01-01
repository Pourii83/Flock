import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Platform, View } from 'react-native';

import { emojiAnimation, firstPlay, playedBefore, useMessageOnScreen } from '@/lib/animated-emoji';
import { colors } from '@/theme';
import { T } from '../ui';
import { Lottie } from './lottie';

let still = false;
void AccessibilityInfo.isReduceMotionEnabled().then((v) => {
  still = v;
});
AccessibilityInfo.addEventListener('reduceMotionChanged', (v) => {
  still = v;
});

/** Whether tapping the message has something to play. */
export const emojisMove = (emojis: string[]) => !still && emojis.some((e) => emojiAnimation(e));

/** A file that isn't here by then (ms) may never come: the letter takes its place. */
const GIVE_UP = 5000;

/** A soft disc where an animation is about to be. It comes up slowly, so one that is here at once never shows it. */
function Waiting({ size }: { size: number }) {
  const [glow] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const to = (toValue: number, duration: number) => Animated.timing(glow, { toValue, duration, useNativeDriver: Platform.OS !== 'web' });
    const beat = Animated.sequence([Animated.delay(180), to(0.9, 250), Animated.loop(Animated.sequence([to(0.45, 600), to(0.9, 600)]))]);
    beat.start();
    return () => beat.stop();
  }, [glow]);
  return <Animated.View pointerEvents="none" style={{ position: 'absolute', width: size, height: size, borderRadius: size / 2, backgroundColor: colors.surfaceHigh, opacity: glow }} />;
}

/**
 * One emoji. The letter itself stays underneath, to select and copy, but is only seen where nothing moves:
 * the phone's own drawing of it is another one, and it jumped when the animation took over (Flock Issues).
 */
function One({ emoji, size, run, selectable }: { emoji: string; size: number; run: number; selectable: boolean }) {
  const [state, setState] = useState<'wait' | 'ready' | 'failed'>('wait');
  const box = Math.round(size * 1.2);
  const animation = still ? null : emojiAnimation(emoji);
  const loading = run >= 0 && !!animation && state === 'wait';
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setState((s) => (s === 'wait' ? 'failed' : s)), GIVE_UP);
    return () => clearTimeout(timer);
  }, [loading]);
  return (
    <View style={{ width: box, height: box, alignItems: 'center', justifyContent: 'center' }}>
      <T selectable={selectable} style={{ fontSize: size, lineHeight: box, opacity: animation && state !== 'failed' ? 0 : 1 }}>
        {emoji}
      </T>
      {!!animation && state === 'wait' && <Waiting size={Math.round(size * 0.9)} />}
      {!!animation && run >= 0 && <Lottie {...animation} size={box} run={run} onReady={() => setState('ready')} onFail={() => setState('failed')} />}
    </View>
  );
}

/** How often something on screen has played: -1 while it hasn't been seen (nothing is loaded), 0 when it stands still. */
function useFirstPlay(key: string, messageId: string, waiting = false) {
  const onScreen = useMessageOnScreen(messageId);
  // Back from a scroll: it is in place at once.
  const [first, setFirst] = useState(() => (playedBefore(key) ? 0 : -1));
  useEffect(() => {
    if (!onScreen || waiting || first >= 0 || still) return;
    // Flicking past a message neither loads nor plays it.
    const timer = setTimeout(() => setFirst(firstPlay(key) ? 1 : 0), 120);
    return () => clearTimeout(timer);
  }, [onScreen, waiting, first, key]);
  return first;
}

/** The emoji of a reaction: it moves when it is first seen and again each time someone adds theirs (Flock Issues). */
export function ReactionEmoji({ messageId, emoji, size, count }: { messageId: string; emoji: string; size: number; count: number }) {
  const first = useFirstPlay(`${messageId} ${emoji}`, messageId);
  const [seen, setSeen] = useState({ count, added: 0 });
  if (seen.count !== count) setSeen({ count, added: seen.added + (count > seen.count ? 1 : 0) });
  return <One emoji={emoji} size={size} run={first < 0 ? -1 : first + seen.added} selectable={false} />;
}

/** A message of one to three emojis: large, moving once when it is first seen and on every tap (`taps`). One on its way (`waiting`) starts once it is sent. */
export function BigEmojis({ id, waiting, emojis, size, taps, selectable }: { id: string; waiting: boolean; emojis: string[]; size: number; taps: number; selectable: boolean }) {
  const first = useFirstPlay(id, id, waiting);
  return (
    <View style={{ flexDirection: 'row', alignSelf: 'flex-start' }}>
      {emojis.map((emoji, i) => (
        <One key={i} emoji={emoji} size={size} run={first < 0 ? (waiting ? 0 : -1) : first + taps} selectable={selectable} />
      ))}
    </View>
  );
}
