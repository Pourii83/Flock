import { Animated, Platform } from 'react-native';

import { isRTL } from '@/lib/i18n';

/**
 * How the phone moves between neighbouring pages: the chat filters (a swipe or a chip) and the main
 * tabs (Chats, Calls, Contacts, Settings). The new page comes in from the side of the one it replaces'
 * neighbour, a third of the screen away, fading up, on one spring; going back is the exact mirror.
 */
export const SLIDE_DISTANCE = 0.3;
/** About 0.4 s with the smallest settle, the same for every page change. */
export const SLIDE_SPRING = { stiffness: 220, damping: 27, mass: 1 };

/**
 * Which side a page comes in from: +1 the end side, −1 the start side. Moving forward (to a later
 * filter or tab) the new page comes from the end side, which is the left in Persian.
 */
export function slideSide(forward: boolean) {
  return forward !== isRTL() ? 1 : -1;
}

/** Puts a page `from` px off to the side and lets it spring home, carrying a swipe's speed (px/ms). */
export function slideIn(value: Animated.Value, from: number, velocity = 0) {
  value.stopAnimation();
  value.setValue(from);
  markPaging(true);
  Animated.spring(value, { toValue: 0, velocity, ...SLIDE_SPRING, useNativeDriver: false }).start(() => markPaging(false));
}

/** Opacity for a page at `x` px from home: fully clear at the slide's start distance, solid at home. */
export function slideOpacity(value: Animated.Value, width: number) {
  const d = width * SLIDE_DISTANCE;
  return value.interpolate({ inputRange: [-d * 1.6, -d, 0, d, d * 1.6], outputRange: [0.15, 0.45, 1, 0.45, 0.15], extrapolate: 'clamp' });
}

/**
 * The main tabs' scene animation (react-navigation's bottom tabs): the same slide and fade. `distance`
 * overrides how far a page starts (desktop Telegram: a short glide, not a third of the window).
 */
export function tabSlide(width: number, distance = width * SLIDE_DISTANCE) {
  const d = distance * (isRTL() ? -1 : 1);
  return {
    transitionSpec: { animation: 'spring' as const, config: SLIDE_SPRING },
    sceneStyleInterpolator: ({ current }: { current: { progress: Animated.AnimatedInterpolation<number> } }) => ({
      sceneStyle: {
        opacity: current.progress.interpolate({ inputRange: [-1, -0.6, 0, 0.6, 1], outputRange: [0, 0.2, 1, 0.2, 0] }),
        transform: [{ translateX: current.progress.interpolate({ inputRange: [-1, 0, 1], outputRange: [-d, 0, d] }) }],
      },
    }),
  };
}

/** Desktop Telegram: how far a page or a folder's list starts off to the side. */
export const DESK_SLIDE = 40;

let pagingTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * Marks the page as mid-slide (`html[data-paging]`) on the web, so a theme can drop what is costly to
 * redraw on every frame of the slide (Liquid Glass Lite: the blur behind its bars, see theme.ts). The
 * mark clears itself if the end never comes.
 */
export function markPaging(on: boolean) {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return;
  if (pagingTimer) clearTimeout(pagingTimer);
  pagingTimer = null;
  if (on) {
    document.documentElement.dataset.paging = '';
    pagingTimer = setTimeout(() => markPaging(false), 1200);
  } else delete document.documentElement.dataset.paging;
}
