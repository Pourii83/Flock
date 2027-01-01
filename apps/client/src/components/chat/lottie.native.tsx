// Android: Airbnb's native Lottie player. It keeps downloaded files on the phone by their address.
import LottieView from 'lottie-react-native';
import { useEffect, useRef, useState } from 'react';

import type { LottieProps } from './lottie';

export function Lottie({ url, size, rest, frames, run, onReady, onFail }: LottieProps) {
  const view = useRef<LottieView>(null);
  const [loaded, setLoaded] = useState(false);

  /** The first half of a round (from where it stands to the end) is playing; the second comes next. */
  const firstHalf = useRef(false);

  useEffect(() => {
    if (!loaded) return;
    if (run > 0) {
      firstHalf.current = rest > 0;
      view.current?.play(rest, frames);
    } else if (rest > 0) {
      // Straight to the frame it stands on.
      view.current?.play(rest - 1, rest);
    }
  }, [run, loaded, rest, frames]);

  return (
    <LottieView
      ref={view}
      source={{ uri: url }}
      autoPlay={false}
      loop={false}
      resizeMode="contain"
      // Offline, or a server from before the animations: the still emoji is shown.
      onAnimationFailure={onFail}
      onAnimationLoaded={() => {
        setLoaded(true);
        onReady();
      }}
      onAnimationFinish={(cancelled) => {
        if (cancelled || !firstHalf.current) return;
        firstHalf.current = false;
        view.current?.play(0, rest);
      }}
      style={{ position: 'absolute', top: 0, left: 0, width: size, height: size, pointerEvents: 'none' }}
    />
  );
}
