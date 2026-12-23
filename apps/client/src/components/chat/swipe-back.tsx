import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Easing, PanResponder, Platform, View, useWindowDimensions } from 'react-native';

const web = Platform.OS === 'web';
/** The browser's own back gesture starts at the very edge of the screen (iPhones): that strip stays its. */
const EDGE = 24;

/** Web: the stack's page the touched element is on, and the page under it, which the stack keeps hidden. */
function pagesOf(node: HTMLElement | null) {
  for (let el = node; el?.parentElement; el = el.parentElement) {
    const under = el.previousElementSibling as HTMLElement | null;
    if (under && el.clientWidth >= window.innerWidth && getComputedStyle(under).display === 'none' && getComputedStyle(el).position === 'absolute') return { page: el, under };
  }
  return null;
}

/** Inside something that scrolls sideways itself and still has room to: that drag is its own. */
function scrollsSideways(target: HTMLElement | null) {
  for (let el = target; el; el = el.parentElement) {
    if (el.scrollLeft && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
  }
  return false;
}

/**
 * Phones: dragging a chat to the right goes back, the page following the finger (Flock Issues, like
 * Telegram); to the left stays a reply. On the web the page underneath shows while it moves.
 */
export function SwipeBack({ enabled, onBack, children }: { enabled: boolean; onBack?: () => void; children: ReactNode }) {
  const { width } = useWindowDimensions();
  const [x] = useState(() => new Animated.Value(0));
  const [swipe] = useState(() => {
    let cur = { enabled, onBack, width };
    let pages: ReturnType<typeof pagesOf> = null;
    let allowed = true;
    let leaving = false;
    let touched: HTMLElement | null = null;
    const paint = (value: number) => {
      if (!pages) return;
      pages.page.style.transform = value ? `translate3d(${value}px, 0, 0)` : '';
    };
    const clean = () => {
      if (!pages) return;
      pages.page.style.transform = '';
      pages.page.style.boxShadow = '';
      pages.under.style.display = '';
      pages.under.style.pointerEvents = '';
      pages = null;
    };
    const home = () => {
      if (!leaving) Animated.timing(x, { toValue: 0, duration: 200, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start(({ finished }) => finished && clean());
    };
    const responder = PanResponder.create({
      onStartShouldSetPanResponderCapture: (e) => {
        touched = web ? (e.nativeEvent.target as unknown as HTMLElement | null) : null;
        allowed = !touched?.closest?.('[data-no-swipe-back]') && !scrollsSideways(touched);
        return false;
      },
      // Asked after the parts of the chat with a drag of their own (a voice message's waveform).
      onMoveShouldSetPanResponder: (_e, g) =>
        cur.enabled && allowed && !leaving && g.dx > 18 && g.dx > Math.abs(g.dy) * 1.8 && (!web || g.moveX - g.dx > EDGE),
      onPanResponderGrant: () => {
        x.stopAnimation();
        if (!web) return;
        clean();
        pages = pagesOf(touched);
        if (!pages) return;
        pages.under.style.display = 'flex';
        pages.under.style.pointerEvents = 'none';
        pages.page.style.boxShadow = '0 0 24px rgba(0, 0, 0, 0.35)';
      },
      // Counted from where the swipe was claimed, so the page doesn't jump by the claim distance.
      onPanResponderMove: (_e, g) => x.setValue(Math.max(0, g.dx)),
      onPanResponderRelease: (_e, g) => {
        if (g.dx < cur.width * 0.33 && !(g.vx > 0.45 && g.dx > 40)) return home();
        leaving = true;
        Animated.timing(x, { toValue: cur.width, duration: 170, easing: Easing.out(Easing.quad), useNativeDriver: false }).start(() => {
          cur.onBack?.();
          // By then the stack has shown the page underneath itself and taken this one away.
          setTimeout(() => {
            leaving = false;
            x.setValue(0);
            clean();
          }, 80);
        });
      },
      onPanResponderTerminate: home,
      onPanResponderTerminationRequest: () => false,
    });
    return {
      responder,
      paint,
      clean,
      setLatest: (next: typeof cur) => {
        cur = next;
      },
    };
  });
  useEffect(() => swipe.setLatest({ enabled, onBack, width }), [swipe, enabled, onBack, width]);
  useEffect(() => {
    if (!web) return;
    const id = x.addListener(({ value }) => swipe.paint(value));
    return () => {
      x.removeListener(id);
      swipe.clean();
    };
  }, [x, swipe]);
  if (web)
    return (
      <View style={{ flex: 1 }} {...swipe.responder.panHandlers}>
        {children}
      </View>
    );
  return (
    <Animated.View style={{ flex: 1, transform: [{ translateX: x }] }} {...swipe.responder.panHandlers}>
      {children}
    </Animated.View>
  );
}
