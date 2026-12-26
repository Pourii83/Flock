import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Platform, type LayoutChangeEvent, type ViewInstance } from 'react-native';

import { clamp, prefersReducedMotion, Spring, SPRINGS, useFrameJob } from '@/lib/spring';
import { isGlass, liquidPhone } from '@/theme';

type Rect = { x: number; y: number; w: number; h: number };

/** While it travels the highlight swells (the Liquid Glass kit's GlassLens): width +12 %, height +35 %. */
const TRAVEL_W = 0.12;
const TRAVEL_H = 0.35;
/** It counts as travelling until it is within 6 % of the item's width from it. */
const ARRIVED = 0.06;

const node = (ref: { current: ViewInstance | null }) => ref.current as unknown as HTMLElement | null;

/** Where an element sits in the page, the way react-native-web's onLayout measures it (offsets, so a press's scale doesn't count). */
function offsetRect(el: HTMLElement) {
  let x = el.offsetLeft;
  let y = el.offsetTop;
  for (let p = el.offsetParent as HTMLElement | null; p; p = p.offsetParent as HTMLElement | null) {
    x += p.offsetLeft + p.clientLeft - p.scrollLeft;
    y += p.offsetTop + p.clientTop - p.scrollTop;
  }
  return { x, y };
}

/**
 * One highlight that slides between the items of a row (a segmented control, the phone tab bar)
 * instead of each item painting its own, moving the way the Liquid Glass kit's lens does.
 *
 * Its place and width are springs (the kit's `slide`); while it travels, or while an item is held,
 * a third spring opens it: it swells, and with `lens` it turns from the coloured pill into clear
 * glass laid over the items (a second node) that bends what it passes, then goes back to colour as
 * it lands, with a small give. The springs write straight onto the nodes every frame on the web, as
 * transforms only: the nodes keep the size of the item they head for, so the glass's refraction
 * map is built once per move, not every frame. On Android the highlight simply sits under the
 * chosen item.
 *
 * While it is open, the row carries `data-lq-travel`, and the chosen item's colours (marked
 * `data-lq-chosen`) fall back to `--lq-rest`, so its label reads under the clear glass.
 */
export function useSlidingHighlight(
  index: number,
  {
    lens,
    tall = TRAVEL_H,
  }: {
    lens: boolean;
    /** How much taller it swells while travelling; less where the row clips it (a scrolling row). */
    tall?: number;
  },
) {
  const web = Platform.OS === 'web';
  // Only Liquid Glass swells and bounces; the other themes (Telegram) just glide across (Flock Issues).
  const liquid = isGlass();
  const rects = useRef<Rect[]>([]);
  // The web: each item's node, so a change anywhere in the row can measure them all again.
  const items = useRef<(HTMLElement | undefined)[]>([]);
  const pill = useRef<ViewInstance>(null);
  const drop = useRef<ViewInstance>(null);
  const [held, setHeld] = useState<number | null>(null);
  const letGo = useRef<ReturnType<typeof setTimeout> | null>(null);
  const springs = useRef<{ x: Spring; w: Spring; open: Spring } | null>(null);
  // Once it has arrived it stays arrived until the next move: the slide's small overshoot must not
  // carry it back past the line and open the glass a second time.
  const arrived = useRef(true);
  // Android: no frame loop, just the chosen item's box, kept in state.
  const [still, setStill] = useState<Rect | null>(null);
  // Phones: the same box on springs, so the highlight glides to a new choice instead of jumping
  // there (it only moved in one frame before). Size and place are layout props: JS-driven.
  const [glide] = useState(() => ({ x: new Animated.Value(0), y: new Animated.Value(0), w: new Animated.Value(0), h: new Animated.Value(0), swell: new Animated.Value(0) }));
  const calm = useRef(false);
  useEffect(() => {
    if (web) return;
    void AccessibilityInfo.isReduceMotionEnabled().then((v) => {
      calm.current = v;
    });
  }, [web]);

  const target = () => rects.current[held ?? index];
  const paint = () => {
    const s = springs.current;
    const r = target();
    const p = node(pill);
    if (!s || !p || !r) return;
    const open = s.open.value;
    const clear = lens ? clamp(open) : 0;
    // Lite keeps the coloured pill and swells it less.
    const bulge = liquid ? clamp(open, -0.12, 1.15) * (lens ? 1 : 0.4) : 0;
    const w = Math.max(1, s.w.value);
    const sx = (w / r.w) * (1 + TRAVEL_W * bulge);
    const sy = 1 + tall * bulge;
    const left = s.x.value + w / 2 - r.w / 2;
    const transform = `translate3d(${left.toFixed(2)}px, ${r.y.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
    const l = node(drop);
    for (const el of l ? [p, l] : [p]) {
      const width = `${r.w}px`;
      if (el.style.width !== width) el.style.width = width;
      el.style.height = `${r.h}px`;
      el.style.transform = transform;
    }
    p.style.opacity = (1 - clear).toFixed(3);
    if (l) l.style.opacity = clear.toFixed(3);
    const row = p.parentElement;
    if (row) {
      if (lens && clear > 0.3 && held === null) row.dataset.lqTravel = '';
      else delete row.dataset.lqTravel;
    }
  };
  const paintRef = useRef(paint);
  useLayoutEffect(() => {
    paintRef.current = paint;
  });
  const kick = useFrameJob((dt) => {
    const s = springs.current;
    const r = target();
    if (!s || !r || !node(pill)?.isConnected) return false;
    s.x.step(dt);
    s.w.step(dt);
    if (Math.abs(s.x.value - r.x) <= r.w * ARRIVED) arrived.current = true;
    const travelling = held === null && !arrived.current;
    s.open.target = held !== null || travelling ? 1 : 0;
    s.open.step(dt);
    const done = s.x.settled(100) && s.w.settled(100) && s.open.settled();
    if (done) {
      s.x.finish();
      s.w.finish();
      s.open.finish();
    }
    paint();
    return !done;
  });
  // A finger is dragging the pages: the highlight's place comes from there, not from the chosen item.
  const following = useRef(false);
  const go = (jump: boolean) => {
    const r = target();
    if (!r || following.current) return;
    if (!web) {
      setStill(r);
      const to = { x: r.x, y: r.y, w: r.w, h: r.h };
      if (jump || calm.current) {
        (Object.keys(to) as (keyof typeof to)[]).forEach((k) => glide[k].setValue(to[k]));
        return;
      }
      Animated.parallel([
        ...(Object.keys(to) as (keyof typeof to)[]).map((k) =>
          Animated.spring(glide[k], { toValue: to[k], useNativeDriver: false, stiffness: 420, damping: 34, mass: 1 }),
        ),
        // Liquid Glass Full: it swells like a drop on the way and settles with a wobble.
        ...(liquidPhone()
          ? [
              Animated.sequence([
                Animated.timing(glide.swell, { toValue: 1, duration: 110, useNativeDriver: false }),
                Animated.spring(glide.swell, { toValue: 0, useNativeDriver: false, stiffness: 240, damping: 9, mass: 0.8 }),
              ]),
            ]
          : []),
      ]).start();
      return;
    }
    const slide = liquid ? SPRINGS.slide : SPRINGS.glide;
    if (!springs.current) springs.current = { x: new Spring(r.x, slide), w: new Spring(r.w, slide), open: new Spring(0, SPRINGS.press) };
    const s = springs.current;
    if (Math.abs(s.x.value - r.x) > r.w * ARRIVED) arrived.current = false;
    s.x.target = r.x;
    s.w.target = r.w;
    if (jump || prefersReducedMotion()) {
      s.x.finish();
      s.w.finish();
      s.open.set(0);
      paint();
      return;
    }
    kick();
  };

  // The first layout places it without motion; later changes of choice or hold glide.
  const placed = useRef(false);
  useLayoutEffect(() => {
    if (placed.current) go(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, held]);
  useEffect(
    () => () => {
      if (letGo.current) clearTimeout(letGo.current);
    },
    [],
  );

  // onLayout on the web only fires when an item's size changes. An item can move without that: in
  // Persian the row runs from the right, so when a later item widens (an unread dot, a count) or the
  // row itself changes width, the earlier ones shift and the highlight would stay where they were.
  // So any change measures every item again, and the row is watched too.
  const remeasure = () => {
    let moved = false;
    items.current.forEach((el, i) => {
      const parent = el?.parentElement;
      if (!el || !parent || !el.isConnected) return;
      const a = offsetRect(el);
      const b = offsetRect(parent);
      const next = { x: a.x - b.x, y: a.y - b.y, w: el.offsetWidth, h: el.offsetHeight };
      const old = rects.current[i];
      if (old && old.x === next.x && old.y === next.y && old.w === next.w && old.h === next.h) return;
      rects.current[i] = next;
      if (i === (held ?? index)) moved = true;
    });
    // The item moved under it, nothing was chosen: it follows at once instead of sliding.
    if (moved && placed.current) go(true);
  };
  const remeasureRef = useRef(remeasure);
  useLayoutEffect(() => {
    remeasureRef.current = remeasure;
  });
  // The row is watched from the first item measured (the highlight may mount after this hook's first effects).
  const watch = useRef<{ row: HTMLElement; observer: ResizeObserver } | null>(null);
  const watchRow = (row: HTMLElement | null | undefined) => {
    if (!row || watch.current?.row === row || typeof ResizeObserver === 'undefined') return;
    watch.current?.observer.disconnect();
    const observer = new ResizeObserver(() => remeasureRef.current());
    observer.observe(row);
    watch.current = { row, observer };
  };
  useEffect(() => () => watch.current?.observer.disconnect(), []);
  useEffect(() => {
    if (held === null) return;
    // A press that turned into a scroll or left the row never gets its release.
    const timer = setTimeout(() => setHeld(null), 1500);
    return () => clearTimeout(timer);
  }, [held]);

  const goRef = useRef(go);
  useLayoutEffect(() => {
    goRef.current = go;
  });
  const [drag] = useState(() => ({
    /** Puts the highlight `t` (0…1) of the way from item `a` to item `b`; returns that place. */
    follow: (a: number, b: number, t: number): Rect | null => {
      const from = rects.current[a];
      const to = rects.current[b];
      if (!from || !to || !placed.current) return null;
      following.current = true;
      const mix = (k: keyof Rect) => from[k] + (to[k] - from[k]) * t;
      const r = { x: mix('x'), y: mix('y'), w: mix('w'), h: mix('h') };
      if (!web) {
        (Object.keys(r) as (keyof Rect)[]).forEach((k) => glide[k].setValue(r[k]));
      } else if (springs.current) {
        springs.current.x.set(r.x);
        springs.current.w.set(r.w);
        paintRef.current();
      }
      return r;
    },
    /** The pages are at rest (or a tap takes over): back to following the chosen item. */
    release: () => {
      if (!following.current) return;
      following.current = false;
      goRef.current(false);
    },
  }));

  return {
    /** For pages dragged by a finger: moves the highlight along with them. */
    drag,
    pill,
    drop,
    /** Android: where the highlight sits (the web places it itself). */
    still,
    /** Phones: `still` on springs, for an Animated.View's left, top, width and height; `swell` (0…1) for its scale. */
    glide,
    itemLayout: (i: number) => (e: LayoutChangeEvent) => {
      const { x, y, width, height } = e.nativeEvent.layout;
      rects.current[i] = { x, y, w: width, h: height };
      if (web) {
        const el = (e.nativeEvent as unknown as { target?: HTMLElement }).target;
        items.current[i] = el;
        watchRow(el?.parentElement);
        remeasure();
      }
      if (i !== (held ?? index)) return;
      go(!placed.current);
      placed.current = true;
    },
    /** Hold an item: the highlight moves under it and opens over it. */
    pressIn: (i: number) => {
      if (letGo.current) clearTimeout(letGo.current);
      setHeld(i);
    },
    // Let go a moment later, so the item the press chose has become the chosen one by then and the
    // highlight doesn't start back toward the old one first.
    pressOut: () => {
      letGo.current = setTimeout(() => setHeld(null), 120);
    },
  };
}
