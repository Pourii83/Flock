// Settings → Devices (Flock Issues, like Telegram's): every device this account is signed in on, with
// signing one of them out, or all but this one.
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { View } from 'react-native';

import { api, type DeviceSession } from '@/lib/api';
import { confirm } from '@/lib/confirm';
import { lastSeenLabel } from '@/lib/format';
import { t } from '@/lib/i18n';
import { useAuth } from '@/state/auth';
import { colors } from '@/theme';
import { FlockLoader } from './loader';
import { Button, Icon, IconButton, T, Tooltip, type IconName } from './ui';

const ICON: Record<DeviceSession['kind'], IconName> = { phone: 'smartphone', tablet: 'tablet', computer: 'monitor', unknown: 'globe' };

const REFRESH_MS = 15_000;

const deviceName = (s: DeviceSession) => [s.app, s.os].filter(Boolean).join(' · ') || t('Unknown device');

function DeviceRow({ session, busy, onEnd }: { session: DeviceSession; busy?: boolean; onEnd?: () => void }) {
  const online = session.current || session.online;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 8 }}>
      <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: colors.surfaceHigh, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={ICON[session.kind]} size={17} color={colors.amberText} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        {/* Hugs the start edge: a Latin name would otherwise go to the far left in Persian. */}
        <T variant="labelLg" numberOfLines={1} style={{ alignSelf: 'flex-start', maxWidth: '100%' }}>
          {deviceName(session)}
        </T>
        <T variant="bodySm" color={online ? colors.teal : colors.textMuted} numberOfLines={1}>
          {lastSeenLabel(online, session.lastSeenAt)}
        </T>
        {!!session.ip && (
          <T variant="bodySm" color={colors.textMuted} numberOfLines={1}>
            {t('IP address: {ip}', { ip: session.ip })}
          </T>
        )}
        {!!session.secretChats && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Icon name="lock" size={12} color={colors.teal} />
            <T variant="bodySm" color={colors.textMuted} numberOfLines={1}>
              {t('Reads your secret chats')}
            </T>
          </View>
        )}
      </View>
      {onEnd && (
        <Tooltip label={t('Sign out this device')} style={{ alignSelf: 'center' }}>
          <IconButton name="log-out" label={`${t('Sign out this device')}: ${deviceName(session)}`} onPress={onEnd} disabled={busy} size={36} iconSize={17} color={colors.danger} />
        </Tooltip>
      )}
    </View>
  );
}

export function DevicesSettings() {
  const { endOtherSessions } = useAuth();
  const [sessions, setSessions] = useState<DeviceSession[] | null>(null);
  // Off until the page is opened: Settings is also mounted behind Chats, and a loader turning there
  // without end kept the chat list from ever showing.
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSessions(await api.sessions());
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Something went wrong'));
    } finally {
      setLoading(false);
    }
  }, []);
  // Settings stays mounted behind the other tabs: read again each time it is opened, and now and then
  // while it is on screen, so a device that signs in meanwhile shows up.
  useFocusEffect(
    useCallback(() => {
      void load();
      const timer = setInterval(() => void load(), REFRESH_MS);
      return () => clearInterval(timer);
    }, [load]),
  );

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Something went wrong'));
    } finally {
      setBusy(false);
    }
  };
  const end = async (session: DeviceSession) => {
    const sure = await confirm(t('Sign out this device'), t('{device} will be signed out of your account.', { device: deviceName(session) }), t('Sign out'), t('Cancel'));
    if (sure) await run(() => api.endDeviceSession(session.id));
  };
  const endOthers = async () => {
    const sure = await confirm(t('Sign out all other devices'), t('Every device except this one will be signed out of your account.'), t('Sign out'), t('Cancel'));
    if (sure) await run(endOtherSessions);
  };

  const here = sessions?.find((s) => s.current);
  const others = sessions?.filter((s) => !s.current) ?? [];
  const heading = (text: string) => (
    <T variant="overline" color={colors.textMuted} style={{ textTransform: 'uppercase' }}>
      {text}
    </T>
  );
  return (
    <View style={{ gap: 12 }}>
      {loading && !sessions && !error && <FlockLoader color={colors.amberText} style={{ margin: 12 }} />}
      {here && (
        <View style={{ gap: 4 }}>
          {heading(t('This device'))}
          <DeviceRow session={here} />
        </View>
      )}
      {others.length > 0 && (
        <View style={{ gap: 4, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.hairline }}>
          {heading(t('Other devices'))}
          {others.map((s) => (
            <DeviceRow key={s.id} session={s} busy={busy} onEnd={() => void end(s)} />
          ))}
        </View>
      )}
      {sessions && (
        <>
          <Button title={t('Sign out all other devices')} icon="log-out" variant="danger" size="sm" loading={busy} onPress={() => void endOthers()} style={{ alignSelf: 'flex-start' }} />
          <T variant="bodySm" color={colors.textMuted}>
            {t('A device shows up here once it has connected. If you don’t recognise one, sign it out and change your password.')}
          </T>
        </>
      )}
      {!!error && (
        <T variant="bodySm" color={colors.danger}>
          {error}
        </T>
      )}
    </View>
  );
}
