import { requireOptionalNativeModule } from 'expo';

export type PushMode = 'off' | 'fcm' | 'direct';

export type PushStatus = {
  mode: PushMode;
  /** The direct connection: off, connecting, connected, offline (retrying) or rejected (re-register). */
  direct: 'off' | 'connecting' | 'connected' | 'offline' | 'rejected';
  since: number;
  playServices: boolean;
  batteryUnrestricted: boolean;
};

type FlockPushNative = {
  getItem(key: string): string | null;
  setItem(key: string, value: string | null): void;
  configure(url: string, key: string | null, lang: string): void;
  setMode(mode: PushMode): void;
  getStatus(): PushStatus;
  fcmToken(firebaseOptionsJson: string): Promise<string>;
  openBatterySettings(): boolean;
};

/** The Android module, or null (web, iOS, or an app built before it existed). */
export default requireOptionalNativeModule<FlockPushNative>('FlockPush');
