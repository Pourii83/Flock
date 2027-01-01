// Full emoji picker: search, category tabs, recents. The dataset comes from Unicode's
// emoji-test.txt (see lib/emoji.ts) and covers every fully-qualified emoji (including flags).
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Modal,
  Platform,
  ScrollView,
  TextInput,
  View,
  type TextInputInstance,
  type ViewStyle,
  type StyleProp,
} from 'react-native';
import { Pressable } from '@/components/pressable';

import type { EmojiCategoryId } from '@/lib/emoji';
import type { Gif } from '@/lib/gifs';
import { t } from '@/lib/i18n';
import { getItem, setItem } from '@/lib/storage';
import { colors, fonts, frostedOnGlass, hoverFill, nestedRadius, noRing, radius } from '@/theme';
import { Segmented } from './controls';
import { GifPanel } from './gif-panel';
import { Icon, T, Tooltip, noOutline, persianFont } from './ui';

const RECENT_KEY = 'flock.emoji.recent';
const MAX_RECENT = 24;
/** Columns in a phone-wide panel; a wider one (a phone held sideways) fits more instead of bigger emoji. */
const COLUMNS = 8;
const MAX_CELL = 46;
const HEADER_H = 32;
/** The top row: the search box, or the GIF tab's name, with the close button. */
const SEARCH_H = 38;
/** The search box, the category tabs and the gaps under them: what the GIF tab fills instead. */
const ABOVE_GRID = SEARCH_H + 8 + 34 + 8;

/** The tab last used, kept for the session like Telegram's. */
export type PickerTab = 'emoji' | 'gif';
let lastTab: PickerTab = 'emoji';
export const lastPickerTab = () => lastTab;

type Row = { key: string; header?: string; emojis?: string[] };

/**
 * Recently used emoji, kept for the session once read. They sit at the top of the grid, so reading them
 * after the grid was drawn pushed every emoji down a row or more (user report: layout shift).
 */
let recentCache: string[] | null = null;
const rememberRecents = (list: string[]) => {
  recentCache = list;
};

type EmojiData = typeof import('@/lib/emoji');
type EmojiGroup = EmojiData['EMOJI_GROUPS'][number];

// The emoji tables are large and only needed once the picker opens: loaded as their own chunk.
let emojiData: Promise<EmojiData> | null = null;
const loadEmojiData = () =>
  (emojiData ??= import('@/lib/emoji').catch((e) => {
    // Not remembered, so opening the picker again (back online) tries again.
    emojiData = null;
    throw e;
  }));

const allEmojis = (data: EmojiData): { emoji: string; haystack: string }[] =>
  data.EMOJI_GROUPS.flatMap((group) =>
    group.emojis.map((emoji) => ({
      emoji,
      haystack: `${data.EMOJI_NAMES[emoji] ?? ''} ${data.EMOJI_ALIASES[emoji] ?? ''} ${group.name}`.toLowerCase(),
    })),
  );

const chunk = (list: string[], size: number, prefix: string): Row[] => {
  const rows: Row[] = [];
  for (let i = 0; i < list.length; i += size) rows.push({ key: `${prefix}-${i}`, emojis: list.slice(i, i + size) });
  return rows;
};

const categoryRows = (recents: string[], columns: number, groups: EmojiGroup[]): Row[] => {
  const rows: Row[] = [];
  if (recents.length) {
    rows.push({ key: 'header-recent', header: t('Recent') });
    rows.push(...chunk(recents, columns, 'recent'));
  }
  for (const group of groups) {
    rows.push({ key: `header-${group.id}`, header: t(group.name) });
    rows.push(...chunk(group.emojis, columns, group.id));
  }
  return rows;
};

export function EmojiPicker({
  onPick,
  onClose,
  closeOnPick = false,
  autoFocus = false,
  maxHeight = 264,
  style,
  framed = true,
  onGif,
  onTab,
}: {
  onPick: (emoji: string) => void;
  /** Adds the GIF tab at the bottom, where one can be sent. */
  onGif?: (gif: Gif) => void;
  /** The tab changed: the button that opened the panel shows it. */
  onTab?: (tab: PickerTab) => void;
  onClose?: () => void;
  /** Close after a pick (used when the picker reacts to a message). */
  closeOnPick?: boolean;
  autoFocus?: boolean;
  maxHeight?: number;
  style?: StyleProp<ViewStyle>;
  /** Draw the panel's own frame. False when the container (a call popover) already has one. */
  framed?: boolean;
}) {
  const [tab, setTab] = useState(onGif ? lastTab : 'emoji');
  const [query, setQuery] = useState('');
  const [recents, setRecents] = useState<string[] | null>(recentCache);
  const [data, setData] = useState<EmojiData | null>(null);
  const [active, setActive] = useState<EmojiCategoryId>('smileys');
  const [width, setWidth] = useState(0);
  // The web can open the panel before it has a size (a popover still laying out): after a moment the
  // grid is drawn at the default width rather than left empty.
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const id = setTimeout(() => setWaited(true), 150);
    return () => clearTimeout(id);
  }, []);
  useEffect(() => {
    let mounted = true;
    void loadEmojiData().then(
      (loaded) => mounted && setData(loaded),
      () => {},
    );
    return () => {
      mounted = false;
    };
  }, []);
  // Drawn once, at its final size and with its recents row: nothing moves after it appears.
  const ready = (width > 0 || waited) && recents !== null && data !== null;
  const listRef = useRef<FlatList<Row>>(null);
  const scrollY = useRef(0);
  const searchRef = useRef<TextInputInstance>(null);

  useEffect(() => {
    if (recentCache) return;
    let mounted = true;
    const done = (list: string[]) => {
      rememberRecents(list);
      if (mounted) setRecents(list);
    };
    void Promise.resolve(getItem(RECENT_KEY)).then((raw) => {
      try {
        const parsed = raw ? JSON.parse(raw) : [];
        done(Array.isArray(parsed) ? parsed.filter((e): e is string => typeof e === 'string').slice(0, MAX_RECENT) : []);
      } catch {
        done([]); // A corrupt recents list counts as none.
      }
    }, () => done([]));
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (autoFocus) searchRef.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    if (Platform.OS !== 'web' || !onClose) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const panelWidth = width || 336;
  // The room inside the panel's padding (10 each side) and border (1 each side); the last column used
  // to be clipped because the border and the scrollbar weren't counted (user report). A frameless picker
  // has neither, so its grid may use the whole width.
  const gridWidth = Math.max(200, panelWidth - (framed ? 22 : 0));
  const columns = Math.max(COLUMNS, Math.floor(gridWidth / MAX_CELL));
  const cell = Math.floor(gridWidth / columns);

  const all = useMemo(() => (data ? allEmojis(data) : []), [data]);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q) {
      const matches = all.filter((entry) => entry.haystack.includes(q)).map((entry) => entry.emoji);
      return matches.length ? chunk(matches, columns, 'search') : [];
    }
    return categoryRows(recents ?? [], columns, data?.EMOJI_GROUPS ?? []);
  }, [all, data, query, recents, columns]);

  // Fixed row heights let the list scroll to a category tab without measuring.
  const layout = useMemo(() => {
    const offsets: number[] = [];
    let top = 0;
    for (const row of rows) {
      offsets.push(top);
      top += row.header ? HEADER_H : cell;
    }
    return { offsets, length: top };
  }, [rows, cell]);

  const pick = (emoji: string) => {
    const next = [emoji, ...(recents ?? []).filter((e) => e !== emoji)].slice(0, MAX_RECENT);
    rememberRecents(next);
    setRecents(next);
    void Promise.resolve(setItem(RECENT_KEY, JSON.stringify(next))).catch(() => {});
    onPick(emoji);
    if (closeOnPick) onClose?.();
  };

  const scrollToCategory = (id: EmojiCategoryId) => {
    setActive(id);
    setQuery('');
    const index = rows.findIndex((row) => row.key === `header-${id}`);
    if (index < 0) return;
    const to = layout.offsets[index] ?? 0;
    const away = to - scrollY.current;
    // A far category jumps to a screen short of it and glides in from there: scrolling past hundreds
    // of emoji took seconds (Flock Issues).
    if (Math.abs(away) <= maxHeight * 2) return listRef.current?.scrollToOffset({ offset: to, animated: true });
    listRef.current?.scrollToOffset({ offset: Math.max(0, to - Math.sign(away) * maxHeight), animated: false });
    requestAnimationFrame(() => listRef.current?.scrollToOffset({ offset: to, animated: true }));
  };

  const closeButton = onClose ? (
    <Tooltip label={t('Close')}>
      <Pressable
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel={t('Close')}
        style={({ hovered, pressed }: any) => ({
          width: 32,
          height: 32,
          borderRadius: 16,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: hoverFill({ pressed, hovered }),
        })}>
        <Icon name="x" size={16} color={colors.textMuted} />
      </Pressable>
    </Tooltip>
  ) : null;

  return (
    <View
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={[
        framed
          ? {
              width: '100%',
              maxWidth: 380,
              backgroundColor: colors.surface,
              borderRadius: radius.lg,
              borderWidth: 1,
              borderColor: colors.surfaceHigh,
              padding: 10,
              gap: 8,
              // Liquid Glass: it floats over the messages, so it is frosted glass you can read on.
              ...frostedOnGlass(),
            }
          : { width: '100%', maxWidth: 380, backgroundColor: 'transparent', padding: 0, gap: 8 },
        style,
      ]}>
      {tab === 'gif' && onGif ? (
        <>
          {closeButton && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: SEARCH_H }}>
              <T variant="labelLg" numberOfLines={1} style={{ flex: 1, paddingHorizontal: 4 }}>
                {t('My GIFs')}
              </T>
              {closeButton}
            </View>
          )}
          <GifPanel height={maxHeight + ABOVE_GRID - (closeButton ? SEARCH_H + 8 : 0)} width={gridWidth} onPick={onGif} />
        </>
      ) : (
      <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View
          style={{
            flex: 1,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            height: SEARCH_H,
            backgroundColor: colors.well,
            borderRadius: nestedRadius(radius.lg, 11),
            borderWidth: 1,
            borderColor: colors.surfaceHigh,
            paddingHorizontal: 10,
          }}>
          <Icon name="search" size={15} color={colors.textMuted} />
          <TextInput
            ref={searchRef}
            value={query}
            onChangeText={setQuery}
            placeholder={t('Search emoji')}
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            style={[
              { flex: 1, minWidth: 0, color: colors.text, fontFamily: fonts.regular, fontSize: 14, height: '100%' },
              noOutline,
              persianFont(query || t('Search emoji'), [{ fontFamily: fonts.regular }]),
            ]}
          />
          {!!query && (
            <Pressable onPress={() => setQuery('')} accessibilityLabel={t('Clear search')} hitSlop={6}>
              <Icon name="x" size={14} color={colors.textMuted} />
            </Pressable>
          )}
        </View>
        {closeButton}
      </View>
      {data && !query && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 4 }} style={{ maxHeight: 36 }}>
          {data.EMOJI_CATEGORY_TABS.map((tab) => {
            const selected = active === tab.id && !query;
            return (
              <Tooltip key={tab.id} label={t(tab.name)}>
                <Pressable
                  onPress={() => scrollToCategory(tab.id)}
                  accessibilityRole="button"
                  accessibilityLabel={t(tab.name)}
                  style={({ hovered, pressed }: any) => ({
                    width: 34,
                    height: 34,
                    borderRadius: radius.md,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: selected ? colors.amberTint : hoverFill({ pressed, hovered }),
                    borderWidth: 1,
                    borderColor: selected ? colors.amber : 'transparent',
                  })}>
                  <T style={{ fontSize: 17, lineHeight: 22 }}>{tab.icon}</T>
                </Pressable>
              </Tooltip>
            );
          })}
        </ScrollView>
      )}
      {/* The cell size follows the panel's measured width. Until that width is known the grid isn't drawn
          (a box of the same height holds its place): drawing it at a guessed width first made every emoji
          start small and then grow, which looked like lag (user report). */}
      {!ready ? (
        <View style={{ height: maxHeight }} />
      ) : (
      // No fade of its own: the panel around it already fades in, and a second, later fade made the grid
      // arrive after the search box and slide into place (user report: layout shift in calls).
      <FlatList
        ref={listRef}
        // Inside a call's scrolling popover on Android the grid still scrolls by itself.
        nestedScrollEnabled
        data={rows}
        initialNumToRender={Math.ceil(maxHeight / cell) + 2}
        // Rows beyond the panel are drawn a few at a time and only a couple of screens ahead: drawing ~500
        // emoji in big batches right after opening held up a running call for most of a second.
        maxToRenderPerBatch={4}
        windowSize={5}
        keyExtractor={(row) => row.key}
        style={{ maxHeight }}
        scrollEventThrottle={16}
        onScroll={(e) => {
          scrollY.current = e.nativeEvent.contentOffset.y;
        }}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 4 }}
        keyboardShouldPersistTaps="handled"
        getItemLayout={(_, index) => ({
          length: rows[index]?.header ? HEADER_H : cell,
          offset: layout.offsets[index] ?? 0,
          index,
        })}
        onScrollToIndexFailed={() => {
          // Rows are fixed-height so this should not happen; retry once after layout settles.
          setTimeout(() => listRef.current?.scrollToOffset({ offset: 0, animated: false }), 50);
        }}
        ListEmptyComponent={
          <View style={{ paddingVertical: 24, alignItems: 'center' }}>
            <T variant="bodySm" color={colors.textMuted}>
              {t('No emoji found.')}
            </T>
          </View>
        }
        renderItem={({ item }) =>
          item.header ? (
            <View style={{ height: HEADER_H, justifyContent: 'center', paddingHorizontal: 4 }}>
              <T variant="labelSm" color={colors.textMuted} style={{ textTransform: 'uppercase', letterSpacing: 0.6 }}>
                {item.header}
              </T>
            </View>
          ) : (
            <View style={{ flexDirection: 'row', height: cell }}>
              {(item.emojis ?? []).map((emoji) => (
                <Pressable
                  key={emoji}
                  onPress={() => pick(emoji)}
                  accessibilityRole="button"
                  accessibilityLabel={data?.EMOJI_NAMES[emoji] ?? emoji}
                  style={({ hovered, pressed }: any) => ({
                    width: cell,
                    height: cell,
                    borderRadius: radius.md,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: hoverFill({ pressed, hovered }),
                  })}>
                  <T style={{ fontSize: Math.round(cell * 0.58), lineHeight: Math.round(cell * 0.72) }}>{emoji}</T>
                </Pressable>
              ))}
            </View>
          )
        }
      />
      )}
      </>
      )}
      {!!onGif && (
        <Segmented
          fit
          size="sm"
          tone="neutral"
          label={t('Emoji or GIF')}
          value={tab}
          onChange={(next) => {
            lastTab = next;
            setTab(next);
            onTab?.(next);
          }}
          options={[
            { value: 'emoji', label: t('Emoji') },
            { value: 'gif', label: t('GIF') },
          ]}
        />
      )}
    </View>
  );
}

/** Centered dialog version, used by the message menu's "+" button. */
export function EmojiPickerModal({ onPick, onClose }: { onPick: (emoji: string) => void; onClose: () => void }) {
  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose}>
      <Pressable
        style={{ ...noRing, flex: 1, backgroundColor: colors.scrim, alignItems: 'center', justifyContent: 'center', padding: 16 }}
        onPress={onClose}
        accessibilityLabel={t('Close')}>
        <Pressable onPress={(event) => event.stopPropagation()} style={{ width: '100%', maxWidth: 400, maxHeight: '84%' }}>
          <EmojiPicker onPick={onPick} onClose={onClose} closeOnPick maxHeight={320} />
        </Pressable>
      </Pressable>
    </Modal>
  );
}
