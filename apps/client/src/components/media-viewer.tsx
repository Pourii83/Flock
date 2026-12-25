import * as Clipboard from 'expo-clipboard';
import { Image } from 'expo-image';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Easing, Modal, Platform, ScrollView, useWindowDimensions, View } from 'react-native';
import { Pressable } from '@/components/pressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useIsWide } from '@/hooks/use-layout';
import { getAuthHeaders } from '@/lib/api';
import { attachmentSource, copyImageAttachment, openAttachment, openAttachmentInTab } from '@/lib/attachments';
import { getApiUrl } from '@/lib/config';
import { num, t } from '@/lib/i18n';
import { isLocalUrl } from '@/lib/sealed-files';
import { colors, fonts, radius } from '@/theme';
import { viewerPill } from '@/skins/media-viewer';
import { ContextMenu, type ContextMenuItem } from './context-menu';
import { LinkedText } from './linked-text';
import { MediaVideo } from './media-video';
import { contentDirection, Icon, IconButton, T, Tooltip } from './ui';
import { FlockLoader } from './loader';

export type ViewerMedia = { url: string; name: string; mimeType: string };

const BAR = 64;
const BUTTON = { color: '#fff', bg: 'rgba(255,255,255,0.10)', activeBg: 'rgba(255,255,255,0.20)' };
const TEXT_EXT_RE = /\.(txt|md|markdown|log|csv|json)$/i;
const MD_EXT_RE = /\.(md|markdown)$/i;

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

/**
 * Telegram-style viewer for image/video/text attachments: the media pops into the middle of a dimmed
 * screen. Supports image zoom, `.txt`/`.md` previews, video speed, and multi-photo galleries.
 */
/** Until when a step back is the one a closing viewer took itself, not the user's (see the history effect). */
let ownBackUntil = 0;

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
  onShowInChat?: () => void;
}) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const wide = useIsWide();
  const items = !media ? [] : gallery?.length ? gallery : [media];
  const navKey = `${media?.url ?? ''}|${gallery?.map((g) => g.url).join(',') ?? ''}|${initialIndex}`;
  const [nav, setNav] = useState<{ key: string; index: number }>({ key: navKey, index: initialIndex });
  const index = nav.key === navKey ? nav.index : initialIndex;
  const setIndex = (next: number | ((i: number) => number)) =>
    setNav((prev) => {
      const cur = prev.key === navKey ? prev.index : initialIndex;
      return { key: navKey, index: typeof next === 'function' ? next(cur) : next };
    });
  const active = items[Math.min(Math.max(0, index), Math.max(0, items.length - 1))] ?? null;

  // Keyed by url so a stale size from a previous image is never applied to the next one.
  const [loaded, setLoaded] = useState<{ url: string; width: number; height: number } | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<{ url: string; text: string } | null>(null);
  const [pop] = useState(() => new Animated.Value(0));
  const [menuPoint, setMenuPoint] = useState<{ x: number; y: number } | null>(null);

  // Image zoom & pan state (keyed by active url so switching images resets zoom without an effect).
  const activeUrl = active?.url ?? '';
  const [zoomState, setZoomState] = useState<{ url: string; value: number }>({ url: activeUrl, value: 1 });
  const [panState, setPanState] = useState<{ url: string; x: number; y: number }>({ url: activeUrl, x: 0, y: 0 });
  const zoom = zoomState.url === activeUrl ? zoomState.value : 1;
  const pan = panState.url === activeUrl ? { x: panState.x, y: panState.y } : { x: 0, y: 0 };
  const setZoom = (next: number | ((z: number) => number)) =>
    setZoomState((prev) => {
      const cur = prev.url === activeUrl ? prev.value : 1;
      return { url: activeUrl, value: typeof next === 'function' ? next(cur) : next };
    });
  const setPan = (next: { x: number; y: number } | ((p: { x: number; y: number }) => { x: number; y: number })) =>
    setPanState((prev) => {
      const cur = prev.url === activeUrl ? { x: prev.x, y: prev.y } : { x: 0, y: 0 };
      const val = typeof next === 'function' ? next(cur) : next;
      return { url: activeUrl, x: val.x, y: val.y };
    });
  const dragRef = useRef<{ x: number; y: number; startX: number; startY: number } | null>(null);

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
  useEffect(() => {
    if (!activeUrl) return;
    pop.setValue(0);
    Animated.timing(pop, { toValue: 1, duration: 180, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web' }).start();
  }, [activeUrl, pop]);

  const isOpen = !!active;
  const closedByHistoryRef = useRef(false);
  // Parents pass a fresh onClose on every render: the history entry follows isOpen alone, or each
  // re-render would pop it (history.back) and push a new one, and that pop could close the viewer.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    if (!isOpen || Platform.OS !== 'web' || typeof window === 'undefined') return;
    closedByHistoryRef.current = false;
    window.history.pushState({ flockMediaViewer: true }, '');
    const onPop = () => {
      // The step back a viewer takes when it closes arrives later. A viewer opened in between (a
      // quick second tap, or another picture) heard it as Back and shut at once, so some pictures
      // opened and closed over and over (Flock Issues): those steps are ours, not the user's.
      if (Date.now() < ownBackUntil) {
        ownBackUntil = 0;
        return;
      }
      closedByHistoryRef.current = true;
      onCloseRef.current();
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      if (!closedByHistoryRef.current && (window.history.state as { flockMediaViewer?: boolean } | null)?.flockMediaViewer) {
        // Expected within a moment; past that, a Back is the user's again.
        ownBackUntil = Date.now() + 800;
        window.history.back();
      }
    };
  }, [isOpen]);

  useEffect(() => {
    if (!active || Platform.OS !== 'web') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
      if (items.length > 1 && e.key === 'ArrowRight') setIndex((i) => Math.min(items.length - 1, i + 1));
      if (items.length > 1 && e.key === 'ArrowLeft') setIndex((i) => Math.max(0, i - 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, onClose, items.length]);

  const maxW = wide ? Math.min(width * 0.72, 1100) : width;
  const maxH = wide ? Math.min(height * 0.78, 820) : height - insets.top - insets.bottom - BAR * 2;
  // Desktop never blows small media up past 1.5x; phones always fill the available width or height.
  const fit = (w: number, h: number) => {
    const scale = Math.min(maxW / w, maxH / h, wide ? 1.5 : Infinity);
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

  const adjustZoom = (delta: number) => {
    setZoom((z) => {
      const next = Math.max(1, Math.min(4, Math.round((z + delta) * 100) / 100));
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  };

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
    closedByHistoryRef.current = true;
    onShowInChat?.();
  };
  const menuItems: ContextMenuItem[] = [
    { icon: 'download', label: t('Download'), onPress: () => void download() },
    ...(isImage && Platform.OS === 'web' ? [{ icon: 'copy' as const, label: t('Copy image'), onPress: () => run(copyImageAttachment) }] : []),
    ...(Platform.OS === 'web' ? [{ icon: 'external-link' as const, label: t('Open in new tab'), onPress: () => run(openAttachmentInTab) }] : []),
    ...(onShowInChat ? [{ icon: 'eye' as const, label: t('Show in chat'), onPress: handleShowInChat }] : []),
    { icon: 'x', label: t('Close viewer'), onPress: onClose },
  ];
  const box = active && loaded?.url === active.url ? fit(loaded.width, loaded.height) : null;
  const errorText = active && error?.url === active.url ? error.text : '';
  const scale = pop.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] });
  const textBody = active && textDoc?.url === active.url ? textDoc.body : '';

  const compactBtn = width < 420 ? 36 : 40;
  const closeNow = (e?: any) => {
    e?.stopPropagation?.();
    onClose();
  };

  const pillStyle = viewerPill();

  return (
    <Modal visible={!!active} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View
        {...(Platform.OS === 'web' ? ({ onContextMenu } as object) : {})}
        style={{ flex: 1, backgroundColor: 'rgba(5,7,11,0.88)', cursor: 'auto' } as any}>
        {/* Backdrop sits behind stage & header so Pressables never nest or swallow top-bar taps on touch devices. */}
        <Pressable accessibilityLabel={t('Close')} onPress={closeNow} style={{ position: 'absolute', inset: 0, zIndex: 1 }} />

        <View pointerEvents="box-none" style={{ flex: 1, zIndex: 2, alignItems: 'center', justifyContent: 'center', paddingTop: insets.top + BAR, paddingBottom: insets.bottom + 16 }}>
          {active && (
            <Animated.View style={{ opacity: pop, transform: [{ scale }], alignItems: 'center', justifyContent: 'center' }}>
              {isImage && !box && <FlockLoader color={colors.amber} style={{ position: 'absolute' }} />}
              <Pressable
                onPress={(e) => {
                  e.stopPropagation();
                }}
                {...(isImage && Platform.OS === 'web'
                  ? ({
                      onPointerDown: (e: PointerEvent) => {
                        if (zoom <= 1) return;
                        dragRef.current = { x: e.clientX, y: e.clientY, startX: pan.x, startY: pan.y };
                      },
                      onPointerMove: (e: PointerEvent) => {
                        if (!dragRef.current || zoom <= 1) return;
                        setPan({ x: dragRef.current.startX + (e.clientX - dragRef.current.x), y: dragRef.current.startY + (e.clientY - dragRef.current.y) });
                      },
                      onPointerUp: () => {
                        dragRef.current = null;
                      },
                      onPointerCancel: () => {
                        dragRef.current = null;
                      },
                    } as object)
                  : {})}
                style={{ cursor: isImage && zoom > 1 ? 'grab' : 'auto', overflow: isImage ? 'visible' : 'hidden', borderRadius: isImage && wide && zoom === 1 ? 12 : 0 } as any}>
                {isVideo ? (
                  <MediaVideo url={active.url} fit={fit} />
                ) : isText ? (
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
                  <View style={{ transform: [{ translateX: pan.x }, { translateY: pan.y }] }}>
                    <Image
                      source={attachmentSource(active.url)}
                      onLoad={(e) => setLoaded({ url: active.url, width: e.source.width || 800, height: e.source.height || 600 })}
                      style={{
                        width: box ? Math.round(box.width * zoom) : 1,
                        height: box ? Math.round(box.height * zoom) : 1,
                        opacity: box ? 1 : 0,
                        borderRadius: wide && zoom === 1 ? 12 : 0,
                      }}
                      contentFit="contain"
                    />
                  </View>
                )}
              </Pressable>
            </Animated.View>
          )}
          {items.length > 1 && (
            <>
              {index > 0 && (
                <View style={{ position: 'absolute', start: 16 }}>
                  <IconButton
                    name="chevron-left"
                    label={t('Previous')}
                    {...BUTTON}
                    onPress={(e) => {
                      e?.stopPropagation?.();
                      setIndex((i) => Math.max(0, i - 1));
                    }}
                  />
                </View>
              )}
              {index < items.length - 1 && (
                <View style={{ position: 'absolute', end: 16 }}>
                  <IconButton
                    name="chevron-right"
                    label={t('Next')}
                    {...BUTTON}
                    onPress={(e) => {
                      e?.stopPropagation?.();
                      setIndex((i) => Math.min(items.length - 1, i + 1));
                    }}
                  />
                </View>
              )}
            </>
          )}
          {!!errorText && (
            <T variant="bodySm" color={colors.danger} style={{ marginTop: 12 }}>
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
            {isImage && (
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
                        setZoom(1);
                        setPan({ x: 0, y: 0 });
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
                    disabled={zoom >= 4}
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
