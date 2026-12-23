import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Platform,
  View,
} from 'react-native';
import { Pressable } from '@/components/pressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { dayAndTime } from '@/lib/format';
import type { Message } from '@/lib/types';
import { chatStore } from '@/state/chat-store';
import { chatColumn, chatSkin, colors, floatSurface, hoverFill, material, radius } from '@/theme';
import { Icon, SearchBar, T } from '../ui';
import { t } from '@/lib/i18n';

/**
 * In-conversation message search with debounced server queries and a results list. The field stands
 * where the chat's header was, at the header's own size, until its X brings the header back; the
 * results hang under it over the messages (Flock Issues, like Telegram).
 */
export function SearchPanel({
  conversationId,
  desktop,
  onFieldHeight,
  onClose,
  onSelect,
}: {
  conversationId: string;
  desktop: boolean;
  /** The room the field takes at the top; the results under it don't count. */
  onFieldHeight: (height: number) => void;
  onClose: () => void;
  onSelect: (message: Message) => void;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Message[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef(0);

  const changeQuery = (value: string) => {
    setQuery(value);
    const hasQuery = value.trim().length > 0;
    setLoading(hasQuery);
    if (!hasQuery) {
      setResults([]);
      setSearched(false);
      setError('');
    }
  };

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) return;
    // Debounce so the server isn't queried on every keystroke.
    const timer = setTimeout(() => {
      const current = ++requestId.current;
      chatStore
        .searchMessages(conversationId, trimmed)
        .then((list) => {
          if (current !== requestId.current) return;
          setResults(list);
          setSearched(true);
          setError('');
        })
        .catch((e) => {
          if (current !== requestId.current) return;
          setResults([]);
          setSearched(true);
          setError(e instanceof Error ? e.message : t('Could not search messages'));
        })
        .finally(() => {
          if (current === requestId.current) setLoading(false);
        });
    }, 300);
    return () => clearTimeout(timer);
  }, [query, conversationId]);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const insets = useSafeAreaInsets();
  // Telegram: a floating card like its header. The other themes: the header's bar with the field in it.
  const flat = chatSkin().chrome === 'flat';
  const pad = flat ? (desktop ? 16 : 10) : desktop ? 24 : 10;
  const column = { width: '100%', maxWidth: flat && desktop ? chatColumn() : undefined, alignSelf: 'center' } as const;
  const found = !!error || (searched && !loading) || results.length > 0;
  return (
    <View pointerEvents="box-none">
      <View
        onLayout={(e) => onFieldHeight(e.nativeEvent.layout.height)}
        style={
          flat
            ? { paddingHorizontal: pad, paddingTop: desktop ? 10 : insets.top + 8 }
            : {
                paddingHorizontal: pad,
                paddingTop: desktop ? 14 : insets.top + 8,
                paddingBottom: 14,
                backgroundColor: desktop ? colors.canvas : colors.bar,
                ...material('chrome'),
                borderBottomWidth: 1,
                borderBottomColor: colors.surfaceHigh,
              }
        }>
      <SearchBar
        value={query}
        onChangeText={changeQuery}
        placeholder={t('Search in this conversation')}
        autoFocus
        onEscape={onClose}
        onClose={onClose}
        right={loading ? <ActivityIndicator color={colors.amberText} size="small" /> : undefined}
        style={
          flat
            ? {
                ...column,
                height: desktop ? 62 : 58,
                paddingHorizontal: 18,
                borderRadius: radius.xl,
                borderWidth: 0,
                ...(Platform.OS === 'web' ? ({ boxShadow: '0 1px 6px -1px rgba(0, 0, 0, 0.22)' } as object) : { elevation: 3 }),
              }
            : { height: desktop ? 46 : 42 }
        }
      />
      </View>
      {found && (
      <View pointerEvents="box-none" style={{ paddingHorizontal: pad, paddingTop: 8 }}>
      <View style={{ ...floatSurface({ border: colors.border }), ...column, padding: 8, gap: 8 }}>
      {!!error && (
        <T variant="bodySm" color={colors.danger}>
          {error}
        </T>
      )}
      {searched && !loading && !error && results.length === 0 && (
        <T variant="bodySm" color={colors.textMuted} style={{ textAlign: 'center', paddingVertical: 12 }}>
          {t('No messages found.')}
        </T>
      )}
      {results.length > 0 && (
        <FlatList
          data={results}
          keyExtractor={(message) => message.id}
          style={{ maxHeight: 260 }}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => (
            <Pressable
              onPress={() => onSelect(item)}
              accessibilityRole="button"
              accessibilityLabel={t('Go to message')}
              style={({ hovered, pressed }: any) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                paddingHorizontal: 10,
                paddingVertical: 8,
                borderRadius: radius.md,
                backgroundColor: hoverFill({ pressed, hovered }),
              })}>
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <T variant="labelLg" numberOfLines={1} style={{ flexShrink: 1 }}>
                    {chatStore.memberName(conversationId, item.senderId)}
                  </T>
                  <T variant="bodySm" color={colors.textMuted}>
                    {dayAndTime(item.createdAt)}
                  </T>
                </View>
                <T variant="body" color={colors.textMuted} numberOfLines={2}>
                  {item.kind === 'file' ? `📎 ${item.attachment?.name ?? item.body}` : item.body}
                </T>
              </View>
              <Icon name="chevron-right" size={14} color={colors.textDim} />
            </Pressable>
          )}
        />
      )}
      </View>
      </View>
      )}
    </View>
  );
}
