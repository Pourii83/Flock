import { Alert, Platform } from 'react-native';

export type ConfirmRequest = {
  title: string;
  message: string;
  okLabel: string;
  cancelLabel: string;
  /** The OK button's look: red for what destroys something (the default), accent for a plain choice. */
  tone: 'danger' | 'primary';
  resolve: (ok: boolean) => void;
};

let active: ConfirmRequest | null = null;
const listeners = new Set<() => void>();

export const getActiveConfirm = () => active;
export const subscribeConfirm = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

export function resolveConfirm(ok: boolean) {
  const current = active;
  active = null;
  listeners.forEach((fn) => fn());
  current?.resolve(ok);
}

/** Yes/No confirmation that works on web, desktop and native using an app-styled dialog. */
export function confirm(title: string, message: string, okLabel: string, cancelLabel: string, tone: 'danger' | 'primary' = 'danger'): Promise<boolean> {
  if (Platform.OS !== 'web') {
    return new Promise((resolve) =>
      Alert.alert(title, message, [
        { text: cancelLabel, style: 'cancel', onPress: () => resolve(false) },
        { text: okLabel, style: tone === 'danger' ? 'destructive' : 'default', onPress: () => resolve(true) },
      ]),
    );
  }
  return new Promise((resolve) => {
    if (active) active.resolve(false);
    active = { title, message, okLabel, cancelLabel, tone, resolve };
    listeners.forEach((fn) => fn());
  });
}
