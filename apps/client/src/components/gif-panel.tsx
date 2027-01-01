// The GIF tab of the emoji panel (Flock Issues): the person's own GIFs, empty until they add some.
import * as DocumentPicker from 'expo-document-picker';
import { Image } from 'expo-image';
import { useState } from 'react';
import { ActivityIndicator, FlatList, View } from 'react-native';
import { Pressable } from '@/components/pressable';

import { attachmentSource } from '@/lib/attachments';
import { addGif, removeGif, useGifs, type Gif } from '@/lib/gifs';
import { num, t } from '@/lib/i18n';
import { colors, hoverFill, radius } from '@/theme';
import { ContextMenu } from './context-menu';
import { GifTile } from './gif-video';
import { Button, Icon, T } from './ui';

const GAP = 6;
const ADD = 'add';

const megabytes = (bytes: number) => num(Math.round((bytes / 1024 / 1024) * 10) / 10);

export function GifPanel({ height, width, onPick }: { height: number; width: number; onPick: (gif: Gif) => void }) {
  const [error, setError] = useState('');
  const failed = (e: unknown) => setError(e instanceof Error ? e.message : t('Something went wrong'));
  const list = useGifs(failed);
  const [adding, setAdding] = useState(false);
  const [menu, setMenu] = useState<{ gif: Gif; x: number; y: number } | null>(null);
  const columns = Math.max(3, Math.floor(width / 130));
  const cell = Math.floor((width - GAP * (columns - 1)) / columns);

  const add = async () => {
    setError('');
    try {
      const picked = await DocumentPicker.getDocumentAsync({ type: ['image/gif', 'video/mp4'], copyToCacheDirectory: true, multiple: true, base64: false });
      if (picked.canceled) return;
      setAdding(true);
      // One after the other: each is checked against what the ones before it left.
      for (const asset of [...picked.assets].reverse()) await addGif(asset);
    } catch (e) {
      failed(e);
    } finally {
      setAdding(false);
    }
  };
  const openMenu = (gif: Gif, e: any) => {
    e?.preventDefault?.();
    setMenu({ gif, x: e?.nativeEvent?.pageX ?? 40, y: e?.nativeEvent?.pageY ?? 200 });
  };

  const note = error ? (
    <T variant="bodySm" color={colors.danger} style={{ textAlign: 'center' }}>
      {error}
    </T>
  ) : null;
  if (!list) return <View style={{ height, alignItems: 'center', justifyContent: 'center', padding: 16 }}>{note ?? <ActivityIndicator color={colors.textMuted} />}</View>;
  if (!list.items.length)
    return (
      <View style={{ height, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 16 }}>
        <T variant="bodySm" color={colors.textMuted} style={{ textAlign: 'center', maxWidth: 260 }}>
          {t('Your own GIFs go here, up to {n} MB in all.', { n: megabytes(list.limit) })}
        </T>
        <Button title={t('Add GIF')} icon="plus" size="sm" loading={adding} onPress={() => void add()} />
        {note}
      </View>
    );
  return (
    <View style={{ height, gap: 6 }}>
      <FlatList
        key={columns}
        data={[ADD, ...list.items] as (typeof ADD | Gif)[]}
        numColumns={columns}
        keyExtractor={(g) => (g === ADD ? ADD : (g as Gif).id)}
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        // Every drawn GIF is playing: only about a screen ahead.
        windowSize={3}
        initialNumToRender={12}
        style={{ flex: 1 }}
        columnWrapperStyle={{ gap: GAP }}
        contentContainerStyle={{ gap: GAP }}
        renderItem={({ item }) =>
          typeof item === 'string' ? (
            <Pressable
              onPress={() => void add()}
              disabled={adding}
              accessibilityRole="button"
              accessibilityLabel={t('Add GIF')}
              style={({ hovered, pressed }: any) => ({
                width: cell,
                height: cell,
                borderRadius: radius.md,
                borderWidth: 1,
                borderColor: colors.surfaceHigh,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: hoverFill({ pressed, hovered }, colors.well),
              })}>
              {adding ? <ActivityIndicator color={colors.textMuted} /> : <Icon name="plus" size={22} color={colors.textMuted} />}
            </Pressable>
          ) : (
            <Pressable
              onPress={() => onPick(item)}
              onLongPress={(e) => openMenu(item, e)}
              {...({ onContextMenu: (e: any) => openMenu(item, e) } as object)}
              accessibilityRole="button"
              accessibilityLabel={t('Send GIF')}
              style={({ hovered, pressed }: any) => ({ width: cell, height: cell, borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.well, opacity: pressed ? 0.7 : hovered ? 0.88 : 1 })}>
              {item.video ? <GifTile url={item.url} /> : <Image source={attachmentSource(item.url)} style={{ width: '100%', height: '100%' }} contentFit="cover" recyclingKey={item.id} />}
            </Pressable>
          )
        }
      />
      {note ?? (
        <T variant="bodySm" color={colors.textMuted} style={{ textAlign: 'center' }}>
          {t('{used} of {n} MB used', { used: megabytes(list.used), n: megabytes(list.limit) })}
        </T>
      )}
      <ContextMenu
        point={menu}
        onClose={() => setMenu(null)}
        items={
          menu
            ? [
                { icon: 'send', label: t('Send'), onPress: () => onPick(menu.gif) },
                { icon: 'trash-2', label: t('Delete'), danger: true, onPress: () => void removeGif(menu.gif.id).catch(failed) },
              ]
            : []
        }
      />
    </View>
  );
}
