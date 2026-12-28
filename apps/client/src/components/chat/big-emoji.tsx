import { useEffect, useState } from 'react';
import { AccessibilityInfo, View } from 'react-native';

import { emojiAnimation, firstPlay, useMessageOnScreen } from '@/lib/animated-emoji';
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

/** One emoji; the letter itself stays underneath, to select and copy, and while the animation isn't there. */
function One({ emoji, size, run, selectable }: { emoji: string; size: number; run: number; selectable: boolean }) {
  const [ready, setReady] = useState(false);
  const box = Math.round(size * 1.2);
  const animation = run >= 0 ? emojiAnimation(emoji) : null;
  return (
    <View style={{ width: box, height: box, alignItems: 'center', justifyContent: 'center' }}>
      <T selectable={selectable} style={{ fontSize: size, lineHeight: box, opacity: ready ? 0 : 1 }}>
        {emoji}
      </T>
      {!!animation && <Lottie {...animation} size={box} run={run} onReady={() => setReady(true)} />}
    </View>
  );
}

/** A message of one to three emojis: large, moving once when it is first seen and on every tap (`taps`). One on its way (`waiting`) starts once it is sent. */
export function BigEmojis({ id, waiting, emojis, size, taps, selectable }: { id: string; waiting: boolean; emojis: string[]; size: number; taps: number; selectable: boolean }) {
  const onScreen = useMessageOnScreen(id);
  // -1: not seen yet, nothing is loaded. 0: standing still, it played before.
  const [first, setFirst] = useState(-1);
  useEffect(() => {
    if (!onScreen || waiting || first >= 0 || still) return;
    // Flicking past a message neither loads nor plays it.
    const timer = setTimeout(() => setFirst(firstPlay(id) ? 1 : 0), 120);
    return () => clearTimeout(timer);
  }, [onScreen, waiting, first, id]);
  return (
    <View style={{ flexDirection: 'row', alignSelf: 'flex-start' }}>
      {emojis.map((emoji, i) => (
        <One key={i} emoji={emoji} size={size} run={first < 0 ? -1 : first + taps} selectable={selectable} />
      ))}
    </View>
  );
}
