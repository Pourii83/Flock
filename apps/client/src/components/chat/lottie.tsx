// Web and desktop: plays one Lottie file with lottie-web's small SVG player, which is only
// downloaded once a chat shows an emoji that moves.
import type { AnimationItem } from 'lottie-web';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { View } from 'react-native';

export type LottieProps = {
  url: string;
  size: number;
  /** The frame it stands still on. */
  rest: number;
  frames: number;
  /** Plays once around each time this grows; 0 stands still. */
  run: number;
  /** It is drawn. */
  onReady: () => void;
  /** The file can't be had. */
  onFail: () => void;
};

/** Files read in this session, as text: the player changes the object it is given. */
const files = new Map<string, Promise<string>>();
function read(url: string) {
  let file = files.get(url);
  if (!file) {
    file = fetch(url).then((res) => {
      if (!res.ok) throw new Error(String(res.status));
      return res.text();
    });
    // Asked again next time, when the network may be back.
    file.catch(() => files.delete(url));
    files.set(url, file);
    if (files.size > 60) files.delete(files.keys().next().value!);
  }
  return file;
}

export function Lottie({ url, size, rest, frames, run, onReady, onFail }: LottieProps) {
  const box = useRef<ComponentRef<typeof View>>(null);
  const [player, setPlayer] = useState<AnimationItem | null>(null);
  const tell = useRef({ onReady, onFail });
  useEffect(() => {
    tell.current = { onReady, onFail };
  }, [onReady, onFail]);

  useEffect(() => {
    let gone = false;
    let item: AnimationItem | null = null;
    void (async () => {
      try {
        const [{ default: lottie }, text] = await Promise.all([import('lottie-web/build/player/lottie_light'), read(url)]);
        if (gone || !box.current) return;
        item = lottie.loadAnimation({ container: box.current as unknown as Element, renderer: 'svg', loop: false, autoplay: false, animationData: JSON.parse(text) });
        item.goToAndStop(rest, true);
        item.addEventListener('complete', () => item?.goToAndStop(rest, true));
        setPlayer(item);
        tell.current.onReady();
      } catch {
        // Offline, or a server from before the animations: the still emoji is shown.
        if (!gone) tell.current.onFail();
      }
    })();
    return () => {
      gone = true;
      item?.destroy();
      setPlayer(null);
    };
  }, [url, rest]);

  useEffect(() => {
    if (run <= 0 || !player) return;
    // From where it stands to the end, then from the start back to there: no jump on either side.
    if (rest > 0) player.playSegments([[rest, frames], [0, rest]], true);
    else player.playSegments([0, frames], true);
  }, [run, player, rest, frames]);

  return <View ref={box} pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, width: size, height: size }} />;
}
