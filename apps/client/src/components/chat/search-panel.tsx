import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Platform,
  View,
} from 'react-native';
import { Pressable } from '@/components/pressable';

import { dayAndTime } from '@/lib/format';
import type { Message } from '@/lib/types';
import { chatStore } from '@/state/chat-store';
import { colors, floatSurface, hoverFill, radius } from '@/theme';
import { Icon, SearchBar, T } from '../ui';
import { t } from '@/lib/i18n';

/** In-conversation message search with debounced server queries and a results list. */
export function SearchPanel({
  conversationId,
  floating,
  column,
  onClose,
  onSelect,
}: {
  conversationId: string;
  /** Liquid Glass: a glass field floating over the thread, as wide as the pinned message above it. */
  floating?: boolean;
  /** Telegram: the floating header's side inset and widest column, so the field lines up under it. */
  column?: { pad: number; max?: number };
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

  // The field is a bar of its own, the X inside it: floating glass over the thread in Liquid Glass,
  // otherwise a full-width strip under the header like the pinned message (Flock Issues).
  const glassBox = {
    ...floatSurface({ border: colors.border }),
  };
  const found = !!error || (searched && !loading) || results.length > 0;
  return (
    <View
      pointerEvents="box-none"
      style={
        floating
          ? { paddingHorizontal: column?.pad ?? 16, paddingTop: 12, gap: 8, alignItems: 'center' }
          : { paddingTop: 8, backgroundColor: colors.canvas, borderBottomWidth: 1, borderBottomColor: colors.surfaceHigh }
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
          floating
            ? { ...glassBox, height: 48, paddingHorizontal: 16, width: '100%', maxWidth: column?.max }
            : { height: 48, paddingHorizontal: 16, borderRadius: 0, borderWidth: 0, backgroundColor: colors.panel }
        }
      />
      {found && (
      <View style={floating ? { ...glassBox, padding: 8, gap: 8, width: '100%', maxWidth: column?.max } : { paddingHorizontal: 16, paddingVertical: 10, gap: 8, borderTopWidth: 1, borderTopColor: colors.surfaceHigh }}>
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
      )}
    </View>
  );
}
