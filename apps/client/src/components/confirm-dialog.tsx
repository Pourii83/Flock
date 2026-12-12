import { useEffect, useSyncExternalStore } from 'react';
import { Modal, Platform, View } from 'react-native';
import { Pressable } from '@/components/pressable';

import { getActiveConfirm, resolveConfirm, setConfirmOption, subscribeConfirm } from '@/lib/confirm';
import { t } from '@/lib/i18n';
import { colors, floatSurface } from '@/theme';
import { Button, Icon, IconButton, T } from './ui';

/** App-styled confirmation dialog for web/desktop (replaces native browser window.confirm). */
export function ConfirmDialogHost() {
  const req = useSyncExternalStore(subscribeConfirm, getActiveConfirm, getActiveConfirm);

  useEffect(() => {
    if (!req || Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') resolveConfirm(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [req]);

  if (!req) return null;
  return (
    <Modal transparent animationType="fade" visible onRequestClose={() => resolveConfirm(false)}>
      <Pressable
        onPress={() => resolveConfirm(false)}
        accessibilityLabel={t('Close')}
        style={{ flex: 1, backgroundColor: colors.scrim, alignItems: 'center', justifyContent: 'center', padding: 20 }}>
        <Pressable
          onPress={(e) => e.stopPropagation()}
          style={{
            width: '100%',
            maxWidth: 420,
            ...floatSurface(),
            overflow: 'hidden',
          }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              paddingHorizontal: 18,
              paddingVertical: 14,
              borderBottomWidth: 1,
              borderBottomColor: colors.hairline,
            }}>
            <Icon name="alert-triangle" size={18} color={colors.danger} />
            <T variant="labelLg" style={{ flex: 1, fontSize: 15 }}>
              {req.title}
            </T>
            <IconButton name="x" label={t('Close')} onPress={() => resolveConfirm(false)} size={32} iconSize={16} />
          </View>
          <View style={{ padding: 18, gap: 18 }}>
            <T variant="body" color={colors.textMuted}>
              {req.message}
            </T>
            {req.option && (
              <Pressable
                onPress={() => setConfirmOption(!req.option!.checked)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: req.option.checked }}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 10, alignSelf: 'flex-start' }}>
                <View
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 5,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: req.option.checked ? colors.amber : 'transparent',
                    borderWidth: req.option.checked ? 0 : 2,
                    borderColor: colors.surfaceHighest,
                  }}>
                  {req.option.checked && <Icon name="check" size={14} color={colors.onAmber} />}
                </View>
                <T variant="body">{req.option.label}</T>
              </Pressable>
            )}
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10 }}>
              <Button title={req.cancelLabel} variant="ghost" size="sm" onPress={() => resolveConfirm(false)} />
              <Button title={req.okLabel} variant={req.tone} size="sm" onPress={() => resolveConfirm(true)} />
            </View>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
