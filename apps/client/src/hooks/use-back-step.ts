import { useEffect, useRef } from 'react';
import { BackHandler, Platform } from 'react-native';

/** Until when a step back is the one a closing layer took itself, not the user's. */
let ownBackUntil = 0;

/**
 * While `active`, the phone's Back (or the browser's) calls `onBack` instead of leaving the page.
 * On the web it stands on a history entry of its own, taken away again when it closes some other way.
 * Returns a function that leaves that entry alone, for a close that goes on to another page itself.
 */
export function useBackStep(active: boolean, onBack: () => void) {
  // Parents pass a fresh function on every render: the entry follows `active` alone, or each re-render
  // would pop it (history.back) and push a new one, and that pop could close the layer.
  const onBackRef = useRef(onBack);
  useEffect(() => {
    onBackRef.current = onBack;
  }, [onBack]);
  const gone = useRef(false);
  useEffect(() => {
    if (!active) return;
    if (Platform.OS !== 'web') {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        onBackRef.current();
        return true;
      });
      return () => sub.remove();
    }
    if (typeof window === 'undefined') return;
    gone.current = false;
    window.history.pushState({ flockBackStep: true }, '');
    const onPop = () => {
      // The step back a layer takes when it closes arrives later. One opened in between (a quick
      // second tap, or another picture) heard it as Back and shut at once, so some pictures
      // opened and closed over and over (Flock Issues): those steps are ours, not the user's.
      if (Date.now() < ownBackUntil) {
        ownBackUntil = 0;
        return;
      }
      gone.current = true;
      onBackRef.current();
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      if (!gone.current && (window.history.state as { flockBackStep?: boolean } | null)?.flockBackStep) {
        // Expected within a moment; past that, a Back is the user's again.
        ownBackUntil = Date.now() + 800;
        window.history.back();
      }
    };
  }, [active]);
  return () => {
    gone.current = true;
  };
}
