import { Alert, Platform } from 'react-native';

export type ConfirmRequest = {
  title: string;
  message: string;
  okLabel: string;
  /** Empty for a notice, which has only OK. */
  cancelLabel: string;
  /** The OK button's look: red for what destroys something (the default), accent for a plain choice. */
  tone: 'danger' | 'primary';
  /** A checkbox under the message (e.g. "Also delete for Bob"); its state is in `checked`. */
  option?: { label: string; checked: boolean };
  resolve: (ok: boolean, checked: boolean) => void;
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
  current?.resolve(ok, !!current.option?.checked);
}

/** Ticks or clears the open dialog's checkbox. */
export function setConfirmOption(checked: boolean) {
  if (!active?.option) return;
  active = { ...active, option: { ...active.option, checked } };
  listeners.forEach((fn) => fn());
}

/**
 * A confirmation with one checkbox, off unless `checked` says otherwise: resolves null when
 * cancelled, else whether the box was ticked. The app's own dialog on every platform (a system
 * alert has no checkbox).
 */
export function confirmWithOption(
  title: string,
  message: string,
  okLabel: string,
  cancelLabel: string,
  option: { label: string; checked?: boolean },
): Promise<{ checked: boolean } | null> {
  return new Promise((resolve) => {
    if (active) active.resolve(false, false);
    const req: ConfirmRequest = {
      title,
      message,
      okLabel,
      cancelLabel,
      tone: 'danger',
      option: { label: option.label, checked: !!option.checked },
      resolve: (ok, checked) => resolve(ok ? { checked } : null),
    };
    active = req;
    listeners.forEach((fn) => fn());
  });
}

/** Says something that needs no answer: the same dialog with one button. */
export function notice(title: string, message: string, okLabel: string): void {
  if (Platform.OS !== 'web') return Alert.alert(title, message, [{ text: okLabel }]);
  if (active) active.resolve(false, false);
  active = { title, message, okLabel, cancelLabel: '', tone: 'primary', resolve: () => {} };
  listeners.forEach((fn) => fn());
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
    if (active) active.resolve(false, false);
    active = { title, message, okLabel, cancelLabel, tone, resolve };
    listeners.forEach((fn) => fn());
  });
}
