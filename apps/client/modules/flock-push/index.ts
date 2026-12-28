import { requireOptionalNativeModule } from 'expo';

export type PushMode = 'off' | 'fcm' | 'direct';

export type PushStatus = {
  mode: PushMode;
  /** The direct connection: off, connecting, connected, offline (retrying) or rejected (re-register). */
  direct: 'off' | 'connecting' | 'connected' | 'offline' | 'rejected';
  since: number;
  playServices: boolean;
  batteryUnrestricted: boolean;
  /** Calls may cover the lock screen (Android 14+ can switch that off). */
  fullScreenCalls: boolean;
};

type FlockPushNative = {
  getItem(key: string): string | null;
  setItem(key: string, value: string | null): void;
  configure(url: string, key: string | null, lang: string): void;
  setMode(mode: PushMode): void;
  getStatus(): PushStatus;
  fcmToken(firebaseOptionsJson: string): Promise<string>;
  openBatterySettings(): boolean;
  openFullScreenSettings(): boolean;
  /** { callId, title, body, video }: the phone's ringtone and call screen while Flock isn't on screen. */
  ringCall(json: string): boolean;
  stopRinging(callId: string, over: boolean): void;
  takeAnswer(): string | null;
  addListener(event: 'onCallDeclined', listener: (e: { callId: string }) => void): { remove(): void };
};

/** The Android module, or null (web, iOS, or an app built before it existed). */
export default requireOptionalNativeModule<FlockPushNative>('FlockPush');
