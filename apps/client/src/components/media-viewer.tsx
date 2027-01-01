import * as Clipboard from 'expo-clipboard';
import { Image } from 'expo-image';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Easing, Modal, Platform, ScrollView, StyleSheet, useWindowDimensions, View, type GestureResponderEvent } from 'react-native';
import { Pressable } from '@/components/pressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useBackStep } from '@/hooks/use-back-step';
import { useIsWide } from '@/hooks/use-layout';
import { getAuthHeaders } from '@/lib/api';
import { attachmentSource, copyImageAttachment, openAttachment, openAttachmentInTab } from '@/lib/attachments';
import { getApiUrl } from '@/lib/config';
import { isRTL, num, t } from '@/lib/i18n';
import { SLIDE_SPRING } from '@/lib/page-slide';
import { isLocalUrl } from '@/lib/sealed-files';
import type { Message } from '@/lib/types';
import { colors, fonts, noRing, radius } from '@/theme';
import { viewerPill } from '@/skins/media-viewer';
import { ContextMenu, type ContextMenuItem } from './context-menu';
import { LinkedText } from './linked-text';
import { MediaVideo, type VideoHandle } from './media-video';
import { contentDirection, Icon, IconButton, T, Tooltip } from './ui';
import { FlockLoader } from './loader';

/** `messageId`: the message it was sent in, for "Show in chat" once the viewer has moved on to another one. */
export type ViewerMedia = { url: string; name: string; mimeType: string; messageId?: string };

const BAR = 64;
const BUTTON = { color: '#fff', bg: 'rgba(255,255,255,0.10)', activeBg: 'rgba(255,255,255,0.20)' };
const TEXT_EXT_RE = /\.(txt|md|markdown|log|csv|json)$/i;
const MD_EXT_RE = /\.(md|markdown)$/i;
/** How far the buttons zoom, and how far fingers may stretch it before it springs back to that. */
const MAX_ZOOM = 4;
const STRETCH = 5;
type Place = { z: number; x: number; y: number };
const clock = () => Date.now();
/** Double tap: how far it zooms in, and how close together (ms, px) the two taps are. */
const TAP_ZOOM = 2.5;
const TAP_GAP = 300;
const TAP_REACH = 40;
/** The bottom of a video, where its own controls are: a finger there is theirs. */
const CONTROLS = 64;
/** Room under a video for the speed buttons. */
const SPEEDS_ROOM = 44;
/** A thrown picture slides on and slows down by itself, like Telegram's (Flock Issues): this is how slowly (ms). */
const GLIDE = 325;
const glide = (k: number) => (1 - Math.exp(-6 * k)) / (1 - Math.exp(-6));
const EDGE_SPRING = { stiffness: 120, damping: 21, mass: 1 };
const clamp = (v: number, max: number) => Math.max(-max, Math.min(max, v));
const HOME: Place = { z: 1, x: 0, y: 0 };
/** A finger turns the pages here, so the arrow buttons (which cover the picture) are left out. */
const byTouch = () => Platform.OS !== 'web' || (typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches);

/** Every photo and video of these messages that can still be opened, in their order. */
export function viewables(messages: Message[]): ViewerMedia[] {
  return messages.flatMap((m) =>
    (m.attachments?.length ? m.attachments : m.attachment ? [m.attachment] : [])
      .filter((a) => !a.expired && !!a.url && /^(image|video)\//.test(a.mimeType))
      .map((a) => ({ url: a.url!, name: a.name, mimeType: a.mimeType, messageId: m.id })),
  );
}

export function isPreviewableText(media: { name: string; mimeType: string } | null | undefined) {
  if (!media) return false;
  return media.mimeType.startsWith('text/') || TEXT_EXT_RE.test(media.name);
}

/** Lightweight Markdown renderer for `.md` attachment previews (headings, lists, code blocks, inline formatting). */
function MarkdownPreview({ text }: { text: string }) {
  const blocks: { kind: 'code' | 'h1' | 'h2' | 'h3' | 'li' | 'p'; text: string }[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let inCode = false;
  let codeBuf: string[] = [];
  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      if (inCode) {
        blocks.push({ kind: 'code', text: codeBuf.join('\n') });
        codeBuf = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(line);
      continue;
    }
    if (line.startsWith('### ')) blocks.push({ kind: 'h3', text: line.slice(4) });
    else if (line.startsWith('## ')) blocks.push({ kind: 'h2', text: line.slice(3) });
    else if (line.startsWith('# ')) blocks.push({ kind: 'h1', text: line.slice(2) });
    else if (/^\s*[-*•]\s+/.test(line)) blocks.push({ kind: 'li', text: line.replace(/^\s*[-*•]\s+/, '') });
    else blocks.push({ kind: 'p', text: line });
  }
  if (codeBuf.length) blocks.push({ kind: 'code', text: codeBuf.join('\n') });

  return (
    <View style={{ gap: 8 }}>
      {blocks.map((b, i) => {
        if (b.kind === 'code') {
          return (
            <View key={i} style={{ backgroundColor: 'rgba(0,0,0,0.35)', borderRadius: radius.md, padding: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' }}>
              <T variant="body" color="#E2E8F0" selectable style={{ fontFamily: Platform.OS === 'web' ? 'monospace' : fonts.regular, writingDirection: 'ltr', textAlign: 'left' }}>
                {b.text}
              </T>
            </View>
          );
        }
        if (b.kind === 'h1' || b.kind === 'h2' || b.kind === 'h3') {
          const size = b.kind === 'h1' ? 22 : b.kind === 'h2' ? 18 : 16;
          return (
            <LinkedText key={i} variant="headlineSm" color="#fff" codeBackground="rgba(255,255,255,0.12)" codeColor="#fff" selectable style={{ fontSize: size, marginTop: i > 0 ? 6 : 0 }}>
              {b.text}
            </LinkedText>
          );
        }
        if (b.kind === 'li') {
          const dir = contentDirection(b.text);
          return (
            <View key={i} style={{ flexDirection: 'row', gap: 8, paddingStart: 8 }}>
              <T color={colors.amber}>•</T>
              <LinkedText variant="body" color="#F1F5F9" codeBackground="rgba(255,255,255,0.12)" codeColor="#fff" selectable style={[{ flex: 1 }, dir.style]}>
                {b.text}
              </LinkedText>
            </View>
          );
        }
        if (!b.text.trim()) return <View key={i} style={{ height: 6 }} />;
        return (
          <LinkedText key={i} variant="body" color="#F1F5F9" codeBackground="rgba(255,255,255,0.12)" codeColor="#fff" selectable>
            {b.text}
          </LinkedText>
        );
      })}
    </View>
  );
}

/** The whole side of the screen turns to the one before or after, with its button in the middle (Flock Issues). */
function SideZone({ side, label, off, overPicture, top, width, onPress }: { side: 'start' | 'end'; label: string; off: boolean; overPicture: boolean; top: number; width: number; onPress: () => void }) {
  const zone = { position: 'absolute' as const, top, bottom: 0, [side]: 0, width, paddingHorizontal: 16, justifyContent: 'center' as const, alignItems: side === 'start' ? ('flex-start' as const) : ('flex-end' as const) };
  // Nothing further that way: still not the backdrop, or one click too many would close the viewer.
  if (off) return overPicture ? null : <Pressable accessible={false} tabIndex={-1} onPress={(e) => e?.stopPropagation?.()} style={[zone, { cursor: 'auto' } as object]} />;
  return (
    <View pointerEvents="box-none" style={zone}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={(e) => {
          e?.stopPropagation?.();
          onPress();
        }}
        // A zoomed picture reaches under the sides and is dragged there: only the button itself then.
        style={overPicture ? { borderRadius: 20 } : { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, paddingHorizontal: 16, justifyContent: 'center', alignItems: zone.alignItems }}>
        {({ hovered, pressed }: any) => (
          <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: hovered || pressed ? BUTTON.activeBg : BUTTON.bg }}>
            <Icon name={side === 'start' ? 'chevron-left' : 'chevron-right'} size={20} color={BUTTON.color} />
          </View>
        )}
      </Pressable>
    </View>
  );
}

/**
 * Telegram-style viewer for image/video/text attachments: the media pops into the middle of a dimmed
 * screen. On touch screens two fingers zoom, a sideways swipe turns to the next one and a pull down
 * closes it. Supports image zoom, `.txt`/`.md` previews, video speed, and multi-photo galleries.
 */
export function MediaViewer({
  media,
  gallery,
  initialIndex = 0,
  onClose,
  onShowInChat,
}: {
  media: ViewerMedia | null;
  gallery?: ViewerMedia[] | null;
  initialIndex?: number;
  onClose: () => void;
  /** Shown from outside the chat: scroll the chat to this message. */
  onShowInChat?: (media: ViewerMedia) => void;
}) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const wide = useIsWide();
  const items = !media ? [] : gallery?.length ? gallery : [media];
  const navKey = `${media?.url ?? ''}|${gallery?.map((g) => g.url).join(',') ?? ''}|${initialIndex}`;
  const [nav, setNav] = useState<{ key: string; index: number }>({ key: navKey, index: initialIndex });
  const index = nav.key === navKey ? nav.index : initialIndex;
  const setIndex = (next: number) => setNav({ key: navKey, index: next });
  const active = items[Math.min(Math.max(0, index), Math.max(0, items.length - 1))] ?? null;

  // Each picture's own size, by url: the neighbours are measured before their turn comes.
  const [sizes, setSizes] = useState<Record<string, { width: number; height: number }>>({});
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<{ url: string; text: string } | null>(null);
  const [pop] = useState(() => new Animated.Value(0));
  const [menuPoint, setMenuPoint] = useState<{ x: number; y: number } | null>(null);

  const activeUrl = active?.url ?? '';
  // The picture's place, moved straight by the fingers with no render in between: `at` is the page in
  // view (between two while one is swiped in), `drop` how far it is pulled down to close.
  const [move] = useState(() => ({
    at: new Animated.Value(initialIndex),
    z: new Animated.Value(1),
    x: new Animated.Value(0),
    y: new Animated.Value(0),
    drop: new Animated.Value(0),
  }));
  const place = useRef<Place>(HOME);
  // What the buttons show, by url: settled zoom only.
  const [zoomState, setZoomState] = useState<{ url: string; value: number }>({ url: activeUrl, value: 1 });
  const zoom = zoomState.url === activeUrl ? zoomState.value : 1;
  const dragRef = useRef<{ x: number; y: number; from: Place } | null>(null);
  /** The mouse moved the zoomed video: letting go is not a click that pauses it. */
  const dragged = useRef(false);
  // Before the first frame of a newly opened picture: its own page, unzoomed and in place.
  const opened = !!media;
  useLayoutEffect(() => {
    // Not as it closes: its last frames are still on screen, and a picture pulled down (with the dark behind
    // it faded out) came back for a blink (Flock Issues).
    if (!opened) return;
    place.current = HOME;
    move.at.setValue(initialIndex);
    move.z.setValue(1);
    move.x.setValue(0);
    move.y.setValue(0);
    move.drop.setValue(0);
  }, [opened, navKey, initialIndex, move]);
  // Pulled down and faded out already: the window's own fade would only show the empty bars once more.
  const [pulledAway, setPulledAway] = useState(false);

  // Text / Markdown preview content.
  const isText = isPreviewableText(active);
  const isMarkdown = !!active && MD_EXT_RE.test(active.name);
  const [textDoc, setTextDoc] = useState<{ url: string; body: string } | null>(null);
  const textLoading = !!active && isText && textDoc?.url !== active.url && error?.url !== active.url;
  const [copiedText, setCopiedText] = useState(false);

  useEffect(() => {
    if (!activeUrl || !isText) return;
    let cancelled = false;
    const full = isLocalUrl(activeUrl) ? activeUrl : `${getApiUrl()}${activeUrl}`;
    fetch(full, isLocalUrl(activeUrl) ? undefined : { headers: getAuthHeaders() })
      .then(async (res) => {
        if (!res.ok) throw new Error(res.status === 410 ? t('File expired') : t('Could not download file'));
        return res.text();
      })
      .then((body) => {
        if (!cancelled) setTextDoc({ url: activeUrl, body });
      })
      .catch((e) => {
        if (!cancelled) setError({ url: activeUrl, text: e instanceof Error ? e.message : t('Could not download file') });
      });
    return () => {
      cancelled = true;
    };
  }, [activeUrl, isText]);

  // Once per picture, by its address: the parent hands over a fresh `media` on every render, and each one
  // started the opening again, so the picture kept fading in and out (Flock Issues).
  // One that was swiped in is on screen already.
  const slidTo = useRef('');
  useEffect(() => {
    if (!activeUrl) {
      slidTo.current = '';
      return;
    }
    if (slidTo.current === activeUrl) return;
    pop.setValue(0);
    Animated.timing(pop, { toValue: 1, duration: 180, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web' }).start();
  }, [activeUrl, pop]);

  const isOpen = !!active;
  // The pull down closes from an animation's end: by then the parent may have passed another onClose.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  const leaveEntry = useBackStep(isOpen && Platform.OS === 'web', onClose);

  const maxW = wide ? Math.min(width * 0.72, 1100) : width;
  const maxH = wide ? Math.min(height * 0.78, 820) : height - insets.top - insets.bottom - BAR * 2;
  // Desktop never blows small media up past 1.5x; phones always fill the available width or height.
  const fit = (w: number, h: number, video = false) => {
    const scale = Math.min(maxW / w, (video ? maxH - SPEEDS_ROOM : maxH) / h, wide ? 1.5 : Infinity);
    return { width: Math.round(w * scale), height: Math.round(h * scale) };
  };

  const download = async () => {
    if (!active) return;
    setDownloading(true);
    setError(null);
    try {
      await openAttachment(active.url, active.name, active.mimeType);
    } catch (e) {
      setError({ url: active.url, text: e instanceof Error ? e.message : t('Could not download file') });
    } finally {
      setDownloading(false);
    }
  };

  const isVideo = !!active?.mimeType.startsWith('video/');
  const isImage = !!active && !isVideo && !isText;
  // Photos and videos both zoom, move under the fingers and glide (Flock Issues).
  const zooms = isImage || isVideo;
  const videoRef = useRef<VideoHandle | null>(null);

  /** The middle of the picture's own space, between the bar on top and the bottom of the screen. */
  const stageY = (insets.top + BAR + height - insets.bottom - 16) / 2;
  const boxOf = (url: string) => (sizes[url] ? fit(sizes[url]!.width, sizes[url]!.height, !!items.find((i) => i.url === url)?.mimeType.startsWith('video/')) : null);
  /** How far a picture zoomed `z` times can move before its edge comes inside the screen's. */
  const room = (z: number) => {
    const size = boxOf(activeUrl);
    if (!size || z <= 1) return { x: 0, y: 0 };
    return { x: Math.max(0, (size.width * z - width) / 2), y: Math.max(0, (size.height * z - maxH) / 2) };
  };
  /** Keeps a zoomed picture's edges from being dragged past the screen's. */
  const inside = (p: Place): Place => {
    const max = room(p.z);
    return { z: p.z, x: clamp(p.x, max.x), y: clamp(p.y, max.y) };
  };
  /** Under a finger it goes on past the edge, but only gives a little. */
  const stretched = (p: Place): Place => {
    const at = inside(p);
    return { z: p.z, x: at.x + (p.x - at.x) * 0.35, y: at.y + (p.y - at.y) * 0.35 };
  };
  /** Let go: it slides on with the finger's speed (px/ms), and an edge catches it softly. */
  const throwTo = (vx: number, vy: number) => {
    const from = place.current;
    const max = room(from.z);
    const next = { ...from };
    ([['x', vx], ['y', vy]] as const).forEach(([k, v]) => {
      const to = from[k] + v * GLIDE;
      next[k] = clamp(to, max[k]);
      if (next[k] === from[k]) return;
      if (next[k] === to) Animated.timing(move[k], { toValue: to, duration: GLIDE * 6, easing: glide, useNativeDriver: false }).start();
      else Animated.spring(move[k], { toValue: next[k], velocity: v * 1000, ...EDGE_SPRING, useNativeDriver: false }).start();
    });
    place.current = next;
  };
  const put = (p: Place, smooth = false) => {
    place.current = p;
    (['z', 'x', 'y'] as const).forEach((k) => {
      if (smooth) Animated.timing(move[k], { toValue: p[k], duration: 180, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
      else {
        move[k].stopAnimation();
        move[k].setValue(p[k]);
      }
    });
  };
  const zoomTo = (value: number) => {
    const z = Math.max(1, Math.min(MAX_ZOOM, Math.round(value * 100) / 100));
    const now = place.current;
    put(inside({ z, x: (now.x * z) / now.z, y: (now.y * z) / now.z }), true);
    setZoomState({ url: activeUrl, value: z });
  };
  const adjustZoom = (delta: number) => zoomTo(place.current.z + delta);

  /** Turns to another item: sliding on phones, in place on the desktop. `velocity` in pages a second. */
  const slides = !wide;
  const goTo = (next: number, velocity = 0) => {
    if (next < 0 || next >= items.length) return;
    if (next !== index) {
      put(HOME);
      setZoomState({ url: items[next]!.url, value: 1 });
      if (slides) slidTo.current = items[next]!.url;
      setIndex(next);
    }
    if (slides) Animated.spring(move.at, { toValue: next, velocity, ...SLIDE_SPRING, overshootClamping: true, useNativeDriver: false }).start();
    else move.at.setValue(next);
  };

  useEffect(() => {
    if (!active || Platform.OS !== 'web') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
      if (e.key === 'ArrowRight') goTo(index + 1);
      if (e.key === 'ArrowLeft') goTo(index - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Ctrl and the wheel zoom on what is under the mouse, as on a map (Flock Issues); a touchpad's pinch
  // arrives as the same thing. Not passive: the browser would zoom the whole page with it.
  useEffect(() => {
    if (!active || Platform.OS !== 'web') return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (!zooms) return;
      const now = place.current;
      const turn = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
      const z = Math.max(1, Math.min(MAX_ZOOM, now.z * Math.exp(-Math.max(-120, Math.min(120, turn)) * 0.0022)));
      const grow = z / now.z;
      const px = e.clientX - width / 2;
      const py = e.clientY - stageY;
      put(inside({ z, x: px - (px - now.x) * grow, y: py - (py - now.y) * grow }));
      setZoomState({ url: activeUrl, value: z });
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => window.removeEventListener('wheel', onWheel);
  });

  // ---- fingers: two zoom; one moves a zoomed picture, turns the pages sideways, or pulls it down to close.
  const side = isRTL() ? -1 : 1; // the next one lies toward the end of the row: the left in Persian
  const hand = useRef<{
    mode: 'wait' | 'none' | 'pinch' | 'pan' | 'turn' | 'close';
    x: number;
    y: number;
    gap: number;
    from: Place;
    /** Where it was on its way to when the finger came down. */
    aim: Place;
    at: number;
    lastX: number;
    lastY: number;
    time: number;
    vx: number;
    vy: number;
  } | null>(null);
  // A finger that moved is not a tap on what lies under it (the backdrop closes the viewer).
  const moved = useRef(false);
  const lastTap = useRef<{ x: number; y: number; time: number } | null>(null);
  const playTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(playTimer.current), [activeUrl]);
  const touchPoint = (e: GestureResponderEvent) => {
    const list = Array.from((e.nativeEvent.touches ?? []) as ArrayLike<{ pageX: number; pageY: number }>);
    const [a, b] = list;
    if (!a) return null;
    return b
      ? { n: 2, x: (a.pageX + b.pageX) / 2, y: (a.pageY + b.pageY) / 2, gap: Math.max(1, Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY)) }
      : { n: 1, x: a.pageX, y: a.pageY, gap: 1 };
  };
  /** On a video's own controls, which move and grow with it. */
  const onControls = (p: { x: number; y: number }, now: Place) => {
    const box = isVideo ? boxOf(activeUrl) : null;
    if (!box) return false;
    const bottom = stageY + now.y + (box.height * now.z) / 2;
    return p.y < bottom && p.y > bottom - CONTROLS * now.z && Math.abs(p.x - width / 2 - now.x) < (box.width * now.z) / 2;
  };
  const begin = (e: GestureResponderEvent) => {
    const p = touchPoint(e);
    if (!p || !active || isText) return;
    const old = hand.current;
    if (!old) moved.current = false;
    // A second finger in the middle of a turn or a pull changes nothing.
    if (old && (old.mode === 'turn' || old.mode === 'close')) return;
    let at = index;
    move.at.stopAnimation((v) => (at = v));
    // Caught while it still moves: it stays under the finger, where it is.
    const aim = place.current;
    const now = { ...aim };
    (['z', 'x', 'y'] as const).forEach((k) => move[k].stopAnimation((v) => (now[k] = v)));
    place.current = now;
    const mode = p.n === 2 ? (zooms ? 'pinch' : 'none') : onControls(p, now) ? 'none' : 'wait';
    if (p.n === 2) moved.current = true;
    hand.current = { mode, x: p.x, y: p.y, gap: p.gap, from: now, aim: old?.aim ?? aim, at, lastX: p.x, lastY: p.y, time: clock(), vx: 0, vy: 0 };
  };
  const drag = (e: GestureResponderEvent) => {
    const h = hand.current;
    const p = touchPoint(e);
    if (!h || !p) return;
    const dx = p.x - h.x;
    const dy = p.y - h.y;
    if (h.mode === 'wait') {
      if (Math.hypot(dx, dy) < 8) return;
      moved.current = true;
      h.mode = zooms && place.current.z > 1.01 ? 'pan' : Math.abs(dx) > Math.abs(dy) ? (items.length > 1 ? 'turn' : 'none') : dy > 0 ? 'close' : 'none';
      // Counted from here, so nothing jumps by the distance it took to tell.
      h.x = p.x;
      h.y = p.y;
      return;
    }
    const now = clock();
    if (now > h.time) {
      const k = 0.6;
      h.vx = h.vx * (1 - k) + ((p.x - h.lastX) / (now - h.time)) * k;
      h.vy = h.vy * (1 - k) + ((p.y - h.lastY) / (now - h.time)) * k;
      h.lastX = p.x;
      h.lastY = p.y;
      h.time = now;
    }
    if (h.mode === 'pinch' && p.n === 2) {
      const z = Math.max(0.7, Math.min(STRETCH, (h.from.z * p.gap) / h.gap));
      // What was between the fingers stays between them.
      const grow = z / h.from.z;
      put({ z, x: p.x - width / 2 - (h.x - width / 2 - h.from.x) * grow, y: p.y - stageY - (h.y - stageY - h.from.y) * grow });
    } else if (h.mode === 'pan') put(stretched({ z: h.from.z, x: h.from.x + dx, y: h.from.y + dy }));
    else if (h.mode === 'turn') {
      const to = h.at - (dx / width) * side;
      const last = items.length - 1;
      // Past either end it only gives a little.
      move.at.setValue(to < 0 ? to * 0.25 : to > last ? last + (to - last) * 0.25 : Math.max(index - 1, Math.min(index + 1, to)));
    } else if (h.mode === 'close') move.drop.setValue(Math.max(0, dy));
  };
  const release = (e: GestureResponderEvent) => {
    const h = hand.current;
    if (!h) return;
    const p = touchPoint(e);
    if (p) {
      // One finger of the two left: it goes on moving the picture from where it is.
      if (h.mode === 'pinch') hand.current = { ...h, mode: 'pan', x: p.x, y: p.y, from: place.current, lastX: p.x, lastY: p.y, time: clock(), vx: 0, vy: 0 };
      return;
    }
    hand.current = null;
    const quiet = clock() - h.time > 120; // held still before letting go: no throw
    const vx = quiet ? 0 : h.vx;
    const vy = quiet ? 0 : h.vy;
    if (h.mode === 'turn') {
      const dx = h.lastX - h.x;
      const far = Math.abs(dx) > width * 0.2 || (Math.abs(vx) > 0.35 && Math.sign(vx) === Math.sign(dx));
      const next = far ? Math.max(0, Math.min(items.length - 1, index - Math.sign(dx) * side)) : index;
      return goTo(next, (-vx * side * 1000) / width);
    }
    if (h.mode === 'close') {
      if (h.lastY - h.y > 110 || vy > 0.6) {
        Animated.timing(move.drop, { toValue: height, duration: 180, easing: Easing.in(Easing.quad), useNativeDriver: false }).start(() => {
          setPulledAway(true);
          onCloseRef.current();
          setTimeout(() => setPulledAway(false), 400);
        });
      } else Animated.spring(move.drop, { toValue: 0, ...SLIDE_SPRING, useNativeDriver: false }).start();
      return;
    }
    if (h.at !== index) goTo(index); // touched in the middle of a turn: let it finish
    const now = place.current;
    if ((h.mode === 'pinch' || h.mode === 'pan') && zooms) {
      const z = now.z < 1.05 ? 1 : Math.min(MAX_ZOOM, now.z);
      if (h.mode === 'pan' && z === now.z) throwTo(vx, vy);
      else put(inside({ z, x: (now.x * z) / now.z, y: (now.y * z) / now.z }), true);
      if (z !== zoom) setZoomState({ url: activeUrl, value: z });
      return;
    }
    if (h.mode !== 'wait' || !zooms) return;
    // A tap. The second of two zooms in on what was tapped, or back out (Flock Issues).
    const box = boxOf(activeUrl);
    const onPicture = !!box && h.y > insets.top + BAR && Math.abs(h.x - width / 2 - now.x) <= (box.width * now.z) / 2 && Math.abs(h.y - stageY - now.y) <= (box.height * now.z) / 2;
    const before = lastTap.current;
    const time = clock();
    clearTimeout(playTimer.current);
    lastTap.current = onPicture && byTouch() ? { x: h.x, y: h.y, time } : null;
    if (lastTap.current && before && time - before.time < TAP_GAP && Math.hypot(h.x - before.x, h.y - before.y) < TAP_REACH) {
      lastTap.current = null;
      const z = h.aim.z > 1.01 ? 1 : TAP_ZOOM;
      const grow = z / now.z;
      const px = h.x - width / 2;
      const py = h.y - stageY;
      put(z === 1 ? HOME : inside({ z, x: px - (px - now.x) * grow, y: py - (py - now.y) * grow }), true);
      setZoomState({ url: activeUrl, value: z });
      return;
    }
    // A video's single tap plays or pauses it, once it is clear that no second one follows.
    if (isVideo && onPicture && byTouch()) playTimer.current = setTimeout(() => videoRef.current?.toggle(), TAP_GAP);
    // One tap stops a sliding picture; one caught in the middle of zooming goes on to where it was going.
    const rest = Math.abs(now.z - h.aim.z) > 0.001 ? h.aim : inside(now);
    if (rest.x !== now.x || rest.y !== now.y || rest.z !== now.z) put(rest, true);
  };
  const touch = { onTouchStart: begin, onTouchMove: drag, onTouchEnd: release, onTouchCancel: release };

  const run = (action: (url: string) => Promise<void>) => {
    if (!active) return;
    const url = active.url;
    setError(null);
    action(url).catch((e) => setError({ url, text: e instanceof Error ? e.message : t('Something went wrong') }));
  };
  // Right-click inside the viewer is about the photo/video, not the message behind it.
  const onContextMenu = (e: any) => {
    e.preventDefault?.();
    e.stopPropagation?.();
    setMenuPoint({ x: e.clientX ?? e.nativeEvent?.pageX ?? 0, y: e.clientY ?? e.nativeEvent?.pageY ?? 0 });
  };
  const handleShowInChat = () => {
    leaveEntry();
    if (active) onShowInChat?.(active);
  };
  const menuItems: ContextMenuItem[] = [
    { icon: 'download', label: t('Download'), onPress: () => void download() },
    ...(isImage && Platform.OS === 'web' ? [{ icon: 'copy' as const, label: t('Copy image'), onPress: () => run(copyImageAttachment) }] : []),
    ...(Platform.OS === 'web' ? [{ icon: 'external-link' as const, label: t('Open in new tab'), onPress: () => run(openAttachmentInTab) }] : []),
    ...(onShowInChat ? [{ icon: 'eye' as const, label: t('Show in chat'), onPress: handleShowInChat }] : []),
    { icon: 'x', label: t('Close viewer'), onPress: onClose },
  ];
  const errorText = active && error?.url === active.url ? error.text : '';
  const scale = pop.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] });
  const textBody = active && textDoc?.url === active.url ? textDoc.body : '';

  const compactBtn = width < 420 ? 36 : 40;
  const closeNow = (e?: any) => {
    e?.stopPropagation?.();
    onClose();
  };
  const closeByTap = (e?: any) => {
    if (!moved.current) closeNow(e);
  };
  // The one in view and, on phones, the ones a swipe brings in.
  const pages = active ? items.map((item, i) => ({ item, i })).filter(({ i }) => i === index || (slides && Math.abs(i - index) === 1)) : [];
  const fall = move.drop.interpolate({ inputRange: [0, height], outputRange: [1, 0.7], extrapolate: 'clamp' });

  const pillStyle = viewerPill();
  // What is free beside the widest picture (see maxW), and never so thin that it has to be aimed at.
  const zoneWidth = Math.max(88, (width - maxW) / 2);

  return (
    <Modal visible={!!active} transparent animationType={pulledAway ? 'none' : 'fade'} onRequestClose={onClose} statusBarTranslucent>
      <View
        {...(Platform.OS === 'web' ? ({ onContextMenu } as object) : {})}
        {...touch}
        style={{ flex: 1, cursor: 'auto', ...(isText ? {} : { touchAction: 'none' }) } as any}>
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(5,7,11,0.88)', opacity: move.drop.interpolate({ inputRange: [0, height * 0.6], outputRange: [1, 0], extrapolate: 'clamp' }) }]}
        />
        {/* Backdrop sits behind stage & header so Pressables never nest or swallow top-bar taps on touch devices. */}
        <Pressable accessibilityLabel={t('Close')} onPress={closeByTap} style={{ ...noRing, position: 'absolute', inset: 0, zIndex: 1 }} />

        <View pointerEvents="box-none" style={{ flex: 1, zIndex: 2, alignItems: 'center', justifyContent: 'center', paddingTop: insets.top + BAR, paddingBottom: insets.bottom + 16 }}>
          {pages.map(({ item, i }) => {
            const here = i === index;
            const photo = !item.mimeType.startsWith('video/') && !isPreviewableText(item);
            const box = photo ? boxOf(item.url) : null;
            // Apps decode a picture at the size it is laid out: a zoomed one is laid out larger, to stay sharp.
            const sharp = Platform.OS !== 'web' && here && zoom > 1 ? 2 : 1;
            return (
            <Animated.View
              // By its place in the row: the one swiped in stays the same picture once it is the chosen one.
              key={i}
              pointerEvents={here ? 'box-none' : 'none'}
              style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center', paddingTop: insets.top + BAR, paddingBottom: insets.bottom + 16, transform: [{ translateX: Animated.multiply(Animated.subtract(i, move.at), width * side) }, { translateY: move.drop }, { scale: fall }] }]}>
            <Animated.View style={here ? { opacity: pop, transform: [{ scale }], alignItems: 'center', justifyContent: 'center' } : { alignItems: 'center', justifyContent: 'center' }}>
              {photo && !box && <FlockLoader color={colors.amber} style={{ position: 'absolute' }} />}
              <Pressable
                onPress={(e) => {
                  e.stopPropagation();
                }}
                {...((photo || item.mimeType.startsWith('video/')) && Platform.OS === 'web'
                  ? ({
                      // The mouse; fingers are handled for the whole screen.
                      onPointerDown: (e: PointerEvent) => {
                        if (e.pointerType !== 'mouse' || place.current.z <= 1) return;
                        dragged.current = false;
                        dragRef.current = { x: e.clientX, y: e.clientY, from: place.current };
                      },
                      onPointerMove: (e: PointerEvent) => {
                        const d = dragRef.current;
                        if (!d) return;
                        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) dragged.current = true;
                        put(inside({ z: d.from.z, x: d.from.x + e.clientX - d.x, y: d.from.y + e.clientY - d.y }));
                      },
                      onPointerUp: () => {
                        dragRef.current = null;
                      },
                      onPointerCancel: () => {
                        dragRef.current = null;
                      },
                    } as object)
                  : {})}
                style={{ cursor: photo && zoom > 1 ? 'grab' : 'auto', overflow: photo || item.mimeType.startsWith('video/') ? 'visible' : 'hidden', borderRadius: photo && wide && zoom === 1 ? 12 : 0 } as any}>
                {!photo && !here ? (
                  // Not opened yet: a video starts, and a text is read, when its turn comes.
                  <Icon name={item.mimeType.startsWith('video/') ? 'play' : 'file-text'} size={44} color="#fff" />
                ) : item.mimeType.startsWith('video/') ? (
                  <MediaVideo
                    url={item.url}
                    fit={(w, h) => fit(w, h, true)}
                    handle={videoRef}
                    onSize={(size) => setSizes((all) => (all[item.url] ? all : { ...all, [item.url]: size }))}
                    place={{ transform: [{ translateX: move.x }, { translateY: move.y }, { scale: move.z }] }}
                    // Over the picture, short of its controls: fingers and a zoomed one's mouse act on the whole.
                    cover={byTouch() || zoom > 1 ? CONTROLS : null}
                    zoomed={zoom > 1}
                    onCoverClick={() => {
                      if (!dragged.current) videoRef.current?.toggle();
                      dragged.current = false;
                    }}
                  />
                ) : !photo ? (
                  <View
                    style={{
                      width: Math.min(width - 32, 760),
                      maxHeight: Math.max(260, height - insets.top - insets.bottom - BAR - 48),
                      backgroundColor: '#111622',
                      borderRadius: radius.xl,
                      borderWidth: 1,
                      borderColor: 'rgba(255,255,255,0.14)',
                      overflow: 'hidden',
                    }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.1)' }}>
                      <T variant="label" color="#94A3B8">
                        {isMarkdown ? 'Markdown' : t('Text preview')}
                      </T>
                      <Pressable
                        onPress={(e) => {
                          e?.stopPropagation?.();
                          if (!textBody) return;
                          void Clipboard.setStringAsync(textBody).then(() => {
                            setCopiedText(true);
                            setTimeout(() => setCopiedText(false), 1800);
                          });
                        }}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 5, borderRadius: radius.pill, backgroundColor: 'rgba(255,255,255,0.08)' }}>
                        <Icon name={copiedText ? 'check' : 'copy'} size={13} color="#fff" />
                        <T variant="labelSm" color="#fff">
                          {copiedText ? t('Copied') : t('Copy')}
                        </T>
                      </Pressable>
                    </View>
                    <ScrollView contentContainerStyle={{ padding: 18 }}>
                      {textLoading ? (
                        <FlockLoader color={colors.amber} style={{ marginVertical: 24 }} />
                      ) : isMarkdown ? (
                        <MarkdownPreview text={textBody} />
                      ) : (
                        <T variant="body" color="#E2E8F0" selectable style={{ fontFamily: Platform.OS === 'web' ? 'monospace' : fonts.regular, lineHeight: 22 }}>
                          {textBody}
                        </T>
                      )}
                    </ScrollView>
                  </View>
                ) : (
                  <Animated.View style={[{ width: box?.width ?? 1, height: box?.height ?? 1 }, here && { transform: [{ translateX: move.x }, { translateY: move.y }, { scale: move.z }] }]}>
                    <Image
                      source={attachmentSource(item.url)}
                      onLoad={(e) => {
                        const next = { width: e.source.width || 800, height: e.source.height || 600 };
                        setSizes((all) => (all[item.url] ? all : { ...all, [item.url]: next }));
                      }}
                      style={
                        {
                          width: box ? box.width * sharp : 1,
                          height: box ? box.height * sharp : 1,
                          marginLeft: box ? (box.width * (1 - sharp)) / 2 : 0,
                          marginTop: box ? (box.height * (1 - sharp)) / 2 : 0,
                          transform: [{ scale: 1 / sharp }],
                          opacity: box ? 1 : 0,
                          borderRadius: wide && zoom === 1 ? 12 : 0,
                        } as const
                      }
                      contentFit="contain"
                    />
                  </Animated.View>
                )}
              </Pressable>
            </Animated.View>
            </Animated.View>
            );
          })}
          {items.length > 1 && (isText || !byTouch()) && (
            <>
              <SideZone side="start" label={t('Previous')} off={index === 0} overPicture={zoom > 1} top={insets.top + BAR} width={zoneWidth} onPress={() => goTo(index - 1)} />
              <SideZone side="end" label={t('Next')} off={index >= items.length - 1} overPicture={zoom > 1} top={insets.top + BAR} width={zoneWidth} onPress={() => goTo(index + 1)} />
            </>
          )}
          {!!errorText && (
            <T variant="bodySm" color={colors.danger} style={{ position: 'absolute', bottom: insets.bottom + 24 }}>
              {errorText}
            </T>
          )}
        </View>

        {/* Rendered last with high zIndex so zoomed/centered stage elements can never block the Close button on phones. */}
        <View
          pointerEvents="box-none"
          style={{
            position: 'absolute',
            top: insets.top,
            left: 0,
            right: 0,
            height: BAR,
            flexDirection: 'row',
            alignItems: 'center',
            gap: width < 420 ? 6 : 8,
            paddingHorizontal: width < 420 ? 12 : 16,
            zIndex: 20,
            elevation: 20,
          }}>
          <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <View
              style={{
                flexShrink: 1,
                maxWidth: '100%',
                backgroundColor: pillStyle.backgroundColor,
                borderWidth: 1,
                borderColor: pillStyle.borderColor,
                borderRadius: radius.pill,
                paddingHorizontal: 12,
                paddingVertical: 6,
              }}>
              <T variant="labelLg" color={pillStyle.textColor} numberOfLines={1}>
                {active?.name}
              </T>
            </View>
            {items.length > 1 && (
              <View
                style={{
                  backgroundColor: pillStyle.backgroundColor,
                  borderWidth: pillStyle.borderWidth,
                  borderColor: pillStyle.borderColor,
                  borderRadius: radius.pill,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                }}>
                <T variant="label" color={pillStyle.textColor} style={{ fontVariant: ['tabular-nums'] }}>
                  {`${num(index + 1)} / ${num(items.length)}`}
                </T>
              </View>
            )}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 0, gap: width < 420 ? 4 : 6 }}>
            {zooms && (
              <>
                {zoom > 1 && (
                  <>
                    <Tooltip label={t('Zoom out')} side="bottom" style={{ alignSelf: 'center' }}>
                      <IconButton
                        name="zoom-out"
                        label={t('Zoom out')}
                        {...BUTTON}
                        size={compactBtn}
                        onPress={(e) => {
                          e?.stopPropagation?.();
                          adjustZoom(-0.5);
                        }}
                      />
                    </Tooltip>
                    <Pressable
                      onPress={(e) => {
                        e?.stopPropagation?.();
                        zoomTo(1);
                      }}
                      style={{ height: compactBtn, paddingHorizontal: 9, borderRadius: compactBtn / 2, backgroundColor: BUTTON.bg, alignItems: 'center', justifyContent: 'center' }}>
                      <T variant="label" color="#fff" style={{ fontVariant: ['tabular-nums'] }}>{`${zoom.toFixed(1).replace(/\.0$/, '')}×`}</T>
                    </Pressable>
                  </>
                )}
                <Tooltip label={t('Zoom in')} side="bottom" style={{ alignSelf: 'center' }}>
                  <IconButton
                    name="zoom-in"
                    label={t('Zoom in')}
                    {...BUTTON}
                    size={compactBtn}
                    disabled={zoom >= MAX_ZOOM}
                    onPress={(e) => {
                      e?.stopPropagation?.();
                      adjustZoom(0.5);
                    }}
                  />
                </Tooltip>
              </>
            )}
            {downloading ? (
              <View style={{ width: compactBtn, alignItems: 'center' }}>
                <ActivityIndicator color="#fff" />
              </View>
            ) : (
              <Tooltip label={t('Download')} side="bottom" style={{ alignSelf: 'center' }}>
                <IconButton
                  name="download"
                  label={t('Download')}
                  {...BUTTON}
                  size={compactBtn}
                  onPress={(e) => {
                    e?.stopPropagation?.();
                    void download();
                  }}
                />
              </Tooltip>
            )}
            {onShowInChat && (
              <Tooltip label={t('Show in chat')} side="bottom" style={{ alignSelf: 'center' }}>
                <IconButton
                  name="eye"
                  label={t('Show in chat')}
                  {...BUTTON}
                  size={compactBtn}
                  onPress={(e) => {
                    e?.stopPropagation?.();
                    handleShowInChat();
                  }}
                />
              </Tooltip>
            )}
            <Tooltip label={t('Close')} side="bottom" style={{ alignSelf: 'center' }}>
              <IconButton name="x" label={t('Close')} {...BUTTON} size={compactBtn} hitSlop={8} onPress={closeNow} />
            </Tooltip>
          </View>
        </View>
      </View>
      <ContextMenu point={active ? menuPoint : null} items={menuItems} onClose={() => setMenuPoint(null)} />
    </Modal>
  );
}
