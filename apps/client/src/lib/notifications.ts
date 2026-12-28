// Notifications for new messages, incoming calls and messages in a call's chat.
// - Browsers and the installed PWA: Web Push. The server sends each message to this device's push
//   subscription, so it arrives even when Flock is closed or the phone put it to sleep; the service
//   worker (public/sw.js) shows it. While the app is open and in front, nothing pops up.
// - Where push isn't available (the Windows app, some browsers): the page shows the notification
//   itself while it is open, through the service worker when there is one (Chrome on Android only
//   allows that) or the Notification API.
// - The Android app (modules/flock-push), in the way the user picks in Settings:
//   "fcm": Google's push service, through the Firebase project the server is set up with;
//   "direct": a background service keeps its own connection to the server (no Google needed).
//   Either way the server writes the notification and the app draws it while it isn't on screen.
import { router } from 'expo-router';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Dimensions, PermissionsAndroid, Platform } from 'react-native';

import FlockPush, { type PushMode, type PushStatus } from '../../modules/flock-push';
import { WIDE_BREAKPOINT } from '@/theme';
import { api } from './api';
import { getApiUrl } from './config';
import { getLang, t } from './i18n';

/** The Android notification module (null on the web and in apps built before it existed). */
const native = Platform.OS === 'android' ? FlockPush : null;
export const androidPush = !!native;

export type NotifySettings = {
  /** New messages in chats that aren't open (muted chats never notify). */
  messages: boolean;
  /** Show the message text in the notification (off: only who wrote). */
  preview: boolean;
  /** Messages in a call's / meeting's chat while the window is in the background. */
  meetings: boolean;
  /** Android: how notifications reach the phone while Flock is closed (the user's choice). */
  delivery: PushMode;
};

const KEY = 'flock.notify';
const DEFAULTS: NotifySettings = { messages: true, preview: true, meetings: true, delivery: 'off' };

const webNotifications = Platform.OS === 'web' && typeof window !== 'undefined' && 'Notification' in window;
export const notificationsSupported = webNotifications || !!native;

function readSaved() {
  try {
    return native ? native.getItem(KEY) : localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function load(): NotifySettings {
  if (!notificationsSupported) return DEFAULTS;
  try {
    const saved = JSON.parse(readSaved() ?? 'null') as Partial<NotifySettings> | null;
    return { ...DEFAULTS, ...(saved && typeof saved === 'object' ? saved : {}) };
  } catch {
    return DEFAULTS;
  }
}

/** Android: where setting up the chosen way stands, for the settings screen. */
export type DeliveryState = { status: 'idle' | 'working' | 'ready' | 'error'; error?: string; fcmOnServer: boolean | null };

let settings = load();
let permission: NotificationPermission | 'unsupported' = webNotifications ? Notification.permission : native ? 'default' : 'unsupported';
let delivery: DeliveryState = { status: 'idle', fcmOnServer: null };
let snapshot = { settings, permission, delivery };
const listeners = new Set<() => void>();
const emit = () => {
  snapshot = { settings, permission, delivery };
  listeners.forEach((fn) => fn());
};
const setDelivery = (patch: Partial<DeliveryState>) => {
  delivery = { ...delivery, ...patch };
  emit();
};

export function setNotifySetting<K extends keyof NotifySettings>(key: K, value: NotifySettings[K]) {
  settings = { ...settings, [key]: value };
  try {
    if (native) native.setItem(KEY, JSON.stringify(settings));
    else localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {}
  emit();
  // Turning something on is the moment to ask for permission.
  const on = value === true || (key === 'delivery' && value !== 'off');
  if (on && permission === 'default') {
    void requestNotificationPermission();
    return; // it syncs once the answer is in
  }
  // The server writes the push notifications: tell it what this device wants.
  void syncPush();
}

// Read only on Android: react-native-web has no PermissionsAndroid, and touching it at load time
// would stop the whole web app.
const androidPermission = () => PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
/** Android 13+ asks for notification permission; older versions allow it from install. */
const androidAsks = () => Platform.OS === 'android' && Number(Platform.Version) >= 33;

/** Android: reads whether notifications are allowed (call when the app starts and comes back). */
export async function refreshNotificationPermission() {
  if (!native) return permission;
  const granted = !androidAsks() || (await PermissionsAndroid.check(androidPermission()).catch(() => false));
  // Not granted: asking may still work, or Android answers "never ask again" (then it says so).
  const next = granted ? 'granted' : permission === 'denied' ? 'denied' : 'default';
  if (next !== permission) {
    permission = next;
    emit();
  }
  return permission;
}

export async function requestNotificationPermission() {
  if (!notificationsSupported) return 'unsupported' as const;
  if (native) {
    if (!androidAsks()) permission = 'granted';
    else {
      const answer = await PermissionsAndroid.request(androidPermission()).catch(() => PermissionsAndroid.RESULTS.DENIED);
      permission = answer === PermissionsAndroid.RESULTS.GRANTED ? 'granted' : answer === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN ? 'denied' : 'default';
    }
    emit();
    void syncPush();
    return permission;
  }
  try {
    permission = await Notification.requestPermission();
  } catch {
    permission = Notification.permission;
  }
  emit();
  void syncPush();
  return permission;
}

// ---------- Web Push ----------

const PUSH_KEY = 'flock.push';
/** This device's push subscription is registered with the server (page notifications then stay quiet). */
let pushActive = (() => {
  try {
    return webNotifications && !!localStorage.getItem(PUSH_KEY);
  } catch {
    return false;
  }
})();

const pushSupported = () =>
  webNotifications && typeof navigator !== 'undefined' && 'serviceWorker' in navigator && typeof window !== 'undefined' && 'PushManager' in window;

function base64ToBytes(base64: string) {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/**
 * Subscribes this device to push (or drops the subscription when message notifications are off).
 * Called after sign-in, when permission is granted and when a setting changes. Never throws.
 */
export async function syncPush() {
  if (native) return syncAndroid();
  if (!pushSupported()) return;
  try {
    const registration = await navigator.serviceWorker.ready;
    const current = await registration.pushManager.getSubscription();
    if (!settings.messages || permission !== 'granted') {
      if (current) {
        await api.pushUnsubscribe(current.endpoint).catch(() => {});
        await current.unsubscribe().catch(() => {});
      }
      pushActive = false;
      localStorage.removeItem(PUSH_KEY);
      return;
    }
    const { publicKey } = await api.pushKey();
    if (!publicKey) return;
    let subscription = current;
    // A subscription made for another server key can't be used: replace it.
    const key = subscription?.options?.applicationServerKey;
    if (subscription && key && btoa(String.fromCharCode(...new Uint8Array(key))).replace(/=+$/, '') !== btoa(String.fromCharCode(...base64ToBytes(publicKey))).replace(/=+$/, '')) {
      await subscription.unsubscribe().catch(() => {});
      subscription = null;
    }
    subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64ToBytes(publicKey) as BufferSource });
    await api.pushSubscribe(subscription.toJSON(), settings.preview, getLang());
    pushActive = true;
    localStorage.setItem(PUSH_KEY, subscription.endpoint);
  } catch (error) {
    // No push service (blocked network, a browser without one): page notifications still work.
    console.warn('[flock] push subscription failed', error);
    pushActive = false;
    try {
      localStorage.removeItem(PUSH_KEY);
    } catch {}
  }
}

// ---------- Android ----------

const FCM_TOKEN = 'push.fcmToken';
const DIRECT_KEY = 'push.directKey';

/** Forgets this device's registration of one kind on the server and on the phone. */
async function dropAndroid(kind: 'fcm' | 'direct', tellServer: boolean) {
  if (!native) return;
  const saved = native.getItem(kind === 'fcm' ? FCM_TOKEN : DIRECT_KEY);
  if (!saved) return;
  if (tellServer) await api.pushDeviceRemove(kind === 'fcm' ? { provider: 'fcm', token: saved } : { provider: 'direct', key: saved }).catch(() => {});
  native.setItem(kind === 'fcm' ? FCM_TOKEN : DIRECT_KEY, null);
}

function fcmError(error: unknown) {
  const code = (error as { code?: string } | null)?.code ?? '';
  if (code === 'NO_PLAY_SERVICES') return t('This phone doesn’t have Google Play services. Choose Direct connection instead.');
  if (code === 'RESTART') return t('Close Flock completely and open it again to finish.');
  return t('Google’s notification service couldn’t be reached. Try again later, or choose Direct connection.');
}

let syncing: Promise<void> | null = null;
let syncAgain = false;

/** Registers this phone the way the user chose (and drops the other way). Never throws. */
function syncAndroid(): Promise<void> {
  if (syncing) {
    syncAgain = true;
    return syncing;
  }
  syncing = (async () => {
    do {
      syncAgain = false;
      await syncAndroidOnce();
    } while (syncAgain);
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}

async function syncAndroidOnce() {
  if (!native) return;
  await refreshNotificationPermission();
  const want: PushMode = settings.messages && permission === 'granted' ? settings.delivery : 'off';
  const lang = getLang();
  setDelivery({ status: want === 'off' ? 'idle' : 'working', error: undefined });
  try {
    const { fcm } = await api.pushKey();
    setDelivery({ fcmOnServer: !!fcm });
    if (want !== 'fcm') await dropAndroid('fcm', true);
    if (want !== 'direct') await dropAndroid('direct', true);
    let key: string | null = null;
    if (want === 'fcm') {
      if (!fcm) throw new Error(t('This server isn’t set up for Google notifications. Ask its admin, or choose Direct connection.'));
      let token: string;
      try {
        token = await native.fcmToken(JSON.stringify(fcm));
      } catch (error) {
        throw new Error(fcmError(error));
      }
      await api.pushDeviceRegister({ provider: 'fcm', token, preview: settings.preview, lang, rings: true });
      native.setItem(FCM_TOKEN, token);
    } else if (want === 'direct') {
      const result = await api.pushDeviceRegister({ provider: 'direct', key: native.getItem(DIRECT_KEY) ?? undefined, preview: settings.preview, lang, rings: true });
      if (!result.key) throw new Error(t('The server didn’t accept this phone. Try again later.'));
      key = result.key;
      native.setItem(DIRECT_KEY, key);
    }
    native.configure(getApiUrl(), key, lang);
    native.setMode(want);
    setDelivery({ status: want === 'off' ? 'idle' : 'ready' });
  } catch (error) {
    // The phone keeps what it had: a server that is unreachable for a moment doesn't switch anything off.
    setDelivery({ status: 'error', error: error instanceof Error ? error.message : String(error) });
  }
}

/** Android: the background connection's live state, read every few seconds while shown. */
export function useAndroidPushStatus(): PushStatus | null {
  const [status, setStatus] = useState<PushStatus | null>(() => native?.getStatus() ?? null);
  useEffect(() => {
    if (!native) return;
    const timer = setInterval(() => setStatus(native.getStatus()), 2000);
    return () => clearInterval(timer);
  }, []);
  return status;
}

/** Android: opens the system screen that lets Flock run in the background without limits. */
export const openBatterySettings = () => native?.openBatterySettings() ?? false;

/** Android 14+: opens the switch that lets calls cover the lock screen. */
export const openFullScreenSettings = () => native?.openFullScreenSettings() ?? false;

// ---------- Android: a call while Flock isn't on screen ----------

/** Rings with the phone's ringtone and call screen; false where the app has to ring by itself. */
export const ringOnPhone = (call: { callId: string; title: string; video: boolean }) =>
  native?.ringCall(JSON.stringify({ ...call, body: call.video ? t('Incoming video call') : t('Incoming call') })) ?? false;

/** The call is over (or answered here), or the app itself rings for it from now on (`over` false). */
export const stopPhoneRing = (callId: string, over = true) => native?.stopRinging(callId, over);

/** The call answered on the phone's call screen just now (once), for the app to join. */
export const takeAnsweredCall = () => native?.takeAnswer() ?? null;

/** The call was declined on the phone's call screen or its notification. */
export function onPhoneDecline(listener: (callId: string) => void) {
  const sub = native?.addListener('onCallDeclined', (e) => listener(e.callId));
  return () => sub?.remove();
}

/** Signing out: this device stops receiving that account's notifications. */
export async function dropPush({ tellServer = true }: { tellServer?: boolean } = {}) {
  if (native) {
    native.setMode('off');
    await dropAndroid('fcm', tellServer);
    await dropAndroid('direct', tellServer);
    native.configure(getApiUrl(), null, getLang());
    setDelivery({ status: 'idle', error: undefined });
    return;
  }
  if (!pushSupported()) return;
  try {
    // Not serviceWorker.ready: with no worker registered (dev server, a browser that refused it) it
    // never settles, and signing out would hang forever.
    const registration = await navigator.serviceWorker.getRegistration();
    const current = await registration?.pushManager.getSubscription();
    if (current) {
      // A rejected (expired) session can't tell the server; the server drops dead endpoints itself.
      if (tellServer) await api.pushUnsubscribe(current.endpoint).catch(() => {});
      await current.unsubscribe().catch(() => {});
    }
  } catch {}
  pushActive = false;
  try {
    localStorage.removeItem(PUSH_KEY);
  } catch {}
}

/** Opens a conversation (a tapped notification). */
export function openConversationFromNotification(conversationId: string) {
  const wide = Dimensions.get('window').width >= WIDE_BREAKPOINT;
  if (wide) router.navigate({ pathname: '/', params: { c: conversationId } });
  else router.push(`/chat/${conversationId}`);
}

// The service worker asks an open window to show the chat whose notification was tapped.
if (webNotifications && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (event) => {
    const data = event.data as { type?: string; conversationId?: string } | null;
    if (data?.type === 'flock-open' && data.conversationId) openConversationFromNotification(data.conversationId);
  });
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

export function useNotifySettings() {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
}

const windowActive = () => typeof document !== 'undefined' && document.visibilityState === 'visible' && document.hasFocus();

async function show(title: string, body: string, tag: string, conversationId?: string) {
  if (!webNotifications || permission !== 'granted') return;
  const options = { body, tag, icon: '/icon-192.png', badge: '/icon-192.png', data: { conversationId: conversationId ?? null } };
  // Desktop browsers and the Windows app: a page notification. Chrome on Android refuses that
  // (`new Notification()` throws there), so it goes through the service worker, whose click handler
  // then opens the chat.
  try {
    const n = new Notification(title, options);
    n.onclick = () => {
      window.focus();
      if (conversationId) openConversationFromNotification(conversationId);
      n.close();
    };
    return;
  } catch {}
  try {
    const registration = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
    await registration?.showNotification(title, options);
  } catch {}
}

/** A new message arrived in a chat that isn't on screen (or the window is in the background). */
export function notifyMessage(opts: { conversationId: string; title: string; sender: string | null; text: string; open: boolean; muted: boolean }) {
  // Android: the server's notification covers it, and the app draws nothing while it is on screen.
  if (native || !settings.messages || opts.muted) return;
  // With push on, the server's notification covers it (and the service worker skips it while the
  // app is in front); showing one here too would ring twice.
  if (pushActive) return;
  if (opts.open && windowActive()) return;
  const who = opts.sender ? `${opts.sender}: ` : '';
  const body = settings.preview ? `${who}${opts.text}` : (opts.sender ?? '');
  void show(opts.title, body.slice(0, 180), `chat-${opts.conversationId}`, opts.conversationId);
}

/** A message in the call/meeting chat while the window is in the background. */
export function notifyCallChat(opts: { title: string; author: string | null; text: string }) {
  if (native || !settings.meetings || windowActive()) return;
  const body = settings.preview ? `${opts.author ? `${opts.author}: ` : ''}${opts.text}` : (opts.author ?? '');
  void show(opts.title, body.slice(0, 180), 'call-chat');
}
