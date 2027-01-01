import * as Clipboard from 'expo-clipboard';
import * as ExpoCrypto from 'expo-crypto';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, View, useWindowDimensions } from 'react-native';
import { Pressable } from '@/components/pressable';

import { Segmented, SwitchRow } from '@/components/controls';
import { ModalFrame } from '@/components/modal-frame';
import { Button, Field, Icon, T, type IconName } from '@/components/ui';
import { api, type AppSettings, type ServerUsage } from '@/lib/api';
import { setBranding } from '@/lib/brand';
import { num, t } from '@/lib/i18n';
import { useMinPasswordLength } from '@/lib/password-rule';
import { useAuth } from '@/state/auth';
import { colors, radius } from '@/theme';
import { FlockLoader } from '@/components/loader';

/** The panel's numbers refresh on their own this often (paused while the tab is in the background). */
const REFRESH_MS = 3_000;
/** CPU and memory samples kept for the little history charts (a minute and a half at 3 s). */
const HISTORY = 30;
/** Quick picks for the upload limit (Stitch "Cluster Policies"); any other value goes in the field. */
const UPLOAD_PRESETS = [100, 250, 500, 1024];

function bytes(n: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${num(v >= 100 || i === 0 ? Math.round(v) : Math.round(v * 10) / 10)} ${units[i]}`;
}

function duration(seconds: number) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d ? t('{d}d {h}h', { d: num(d), h: num(h) }) : h ? t('{h}h {m}m', { h: num(h), m: num(m) }) : t('{m}m', { m: num(m) });
}

const memoryPercent = (u: ServerUsage) => (u.memory.total ? Math.round(((u.memory.total - u.memory.free) / u.memory.total) * 1000) / 10 : 0);

/** Polls the server usage on a timer, keeps a short CPU history, and pauses while the page is hidden. */
function useLiveUsage() {
  const [usage, setUsage] = useState<ServerUsage | null>(null);
  const [cpu, setCpu] = useState<number[]>([]);
  const [mem, setMem] = useState<number[]>([]);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState(0);
  const inFlight = useRef(false);

  const load = useCallback(() => {
    if (inFlight.current) return;
    if (Platform.OS === 'web' && typeof document !== 'undefined' && document.hidden) return;
    inFlight.current = true;
    api
      .adminUsage()
      .then(
        (u) => {
          setUsage(u);
          setCpu((prev) => [...prev, u.cpu.percent].slice(-HISTORY));
          setMem((prev) => [...prev, memoryPercent(u)].slice(-HISTORY));
          setUpdatedAt(Date.now());
          setError('');
        },
        (e) => setError(e instanceof Error ? e.message : String(e)),
      )
      .finally(() => {
        inFlight.current = false;
      });
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, REFRESH_MS);
    // Coming back to the tab refreshes at once instead of waiting for the next tick.
    const onVisible = () => {
      if (typeof document !== 'undefined' && !document.hidden) load();
    };
    if (Platform.OS === 'web' && typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      if (Platform.OS === 'web' && typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  return { usage, cpu, mem, error, updatedAt };
}

/** Admin only: server-wide settings and live server telemetry (Stitch "Server Administration"). */
export default function AdminScreen() {
  const { user } = useAuth();
  const close = () => (router.canGoBack() ? router.back() : router.replace('/settings'));
  const { width } = useWindowDimensions();
  const twoColumns = width >= 1000;
  return (
    <ModalFrame title={t('Server administration')} subtitle={t('Live server status and server-wide settings')} onClose={close} maxWidth={1120}>
      {user?.isAdmin ? (
        <ScrollView contentContainerStyle={{ gap: 16, paddingBottom: 24 }}>
          <Dashboard twoColumns={twoColumns} />
        </ScrollView>
      ) : (
        <T color={colors.textMuted}>{t('Only the server admin can do this')}</T>
      )}
    </ModalFrame>
  );
}

function Dashboard({ twoColumns }: { twoColumns: boolean }) {
  const { usage, cpu, mem, error, updatedAt } = useLiveUsage();
  // Ticks once a second so "updated 2s ago" stays true between refreshes.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  if (!usage) return error ? <T color={colors.danger}>{error}</T> : <FlockLoader color={colors.amber} />;
  const c = usage.counts;
  const ago = Math.max(0, Math.round((now - updatedAt) / 1000));
  const stale = !!error || ago > (REFRESH_MS / 1000) * 3;

  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 7,
            paddingHorizontal: 12,
            paddingVertical: 5,
            borderRadius: radius.pill,
            backgroundColor: stale ? colors.dangerTint : colors.tealTint,
          }}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: stale ? colors.danger : colors.online }} />
          <T variant="label" color={stale ? colors.danger : colors.teal}>
            {stale ? t('Not updating') : t('Live')}
          </T>
        </View>
        <T variant="bodySm" color={colors.textMuted}>
          {[
            t('Updated {n}s ago', { n: num(ago) }),
            t('Up {time}', { time: duration(usage.uptime.flock) }),
            usage.version ? t('Version {v}', { v: usage.version }) : null,
          ]
            .filter(Boolean)
            .join('  ·  ')}
        </T>
      </View>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
        <Kpi icon="users" label={t('Users')} value={num(c.users)} detail={t('{n} online', { n: num(c.online) })} live={c.online > 0} />
        <Kpi icon="phone" label={t('Live calls')} value={num(c.liveCalls + c.liveRooms)} detail={t('{n} people in calls', { n: num(c.inCalls) })} live={c.inCalls > 0} />
        <Kpi icon="message-square" label={t('Messages')} value={num(c.messages)} detail={t('{n} chats', { n: num(c.conversations) })} />
        <Kpi icon="link" label={t('Open meeting links')} value={num(c.openRooms)} detail={t('{n} files kept', { n: num(c.files) })} />
      </View>

      <View style={{ flexDirection: twoColumns ? 'row' : 'column', gap: 16, alignItems: 'flex-start' }}>
        <View style={{ flex: twoColumns ? 1.4 : undefined, alignSelf: 'stretch', gap: 16 }}>
          <Resources usage={usage} cpu={cpu} mem={mem} />
          <CreateUser />
        </View>
        <View style={{ flex: twoColumns ? 1 : undefined, alignSelf: 'stretch' }}>
          <SettingsForm />
        </View>
      </View>
    </View>
  );
}

/** A card with an amber icon tile and a title, like the Settings sections. */
function Panel({ icon, title, subtitle, right, children }: { icon: IconName; title: string; subtitle?: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <View style={{ gap: 16, padding: 20, borderRadius: radius.xl, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: colors.amberTint, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name={icon} size={18} color={colors.amberText} />
        </View>
        <View style={{ flex: 1 }}>
          <T variant="headlineSm" style={{ fontSize: 18 }}>
            {title}
          </T>
          {!!subtitle && (
            <T variant="bodySm" color={colors.textMuted}>
              {subtitle}
            </T>
          )}
        </View>
        {right}
      </View>
      {children}
    </View>
  );
}

function Kpi({ icon, label, value, detail, live }: { icon: IconName; label: string; value: string; detail: string; live?: boolean }) {
  return (
    <View style={{ flexGrow: 1, flexBasis: 200, gap: 10, padding: 18, borderRadius: radius.xl, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <T variant="overline" color={colors.textMuted} style={{ flex: 1, textTransform: 'uppercase' }} numberOfLines={1}>
          {label}
        </T>
        {live ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.online }} /> : <Icon name={icon} size={16} color={colors.textMuted} />}
      </View>
      <T variant="headline" style={{ fontSize: 32, lineHeight: 38, fontVariant: ['tabular-nums'] }}>
        {value}
      </T>
      <T variant="bodySm" color={colors.textMuted}>
        {detail}
      </T>
    </View>
  );
}

function Resources({ usage, cpu, mem }: { usage: ServerUsage; cpu: number[]; mem: number[] }) {
  const memUsed = usage.memory.total - usage.memory.free;
  const diskUsed = usage.disk ? usage.disk.total - usage.disk.free : 0;
  return (
    <Panel icon="activity" title={t('Server resources')} subtitle={t('Refreshes on its own every few seconds')}>
      <ChartCard
        icon="cpu"
        label={t('CPU')}
        percent={usage.cpu.percent}
        values={cpu}
        detail={t('{n} cores · load {load}', { n: num(usage.cpu.cores), load: usage.cpu.load.map((l) => l.toFixed(2)).join(' / ') })}
      />
      <ChartCard
        icon="layers"
        label={t('Memory')}
        percent={memoryPercent(usage)}
        values={mem}
        detail={`${bytes(memUsed)} / ${bytes(usage.memory.total)} · ${t('Flock uses {size}', { size: bytes(usage.memory.flock) })}`}
      />
      {usage.disk && (
        <Meter
          icon="hard-drive"
          label={t('Disk')}
          value={`${bytes(diskUsed)} / ${bytes(usage.disk.total)}`}
          detail={t('{size} free', { size: bytes(usage.disk.free) })}
          ratio={diskUsed / usage.disk.total}
        />
      )}
      <Meter
        icon="database"
        label={t('Flock data')}
        value={bytes(usage.storage.database + usage.storage.uploads)}
        detail={t('Database {db} · files {files}', { db: bytes(usage.storage.database), files: bytes(usage.storage.uploads) })}
      />
      {usage.storage.install != null && (
        <Meter
          icon="package"
          label={t('Installed program')}
          value={bytes(usage.storage.install)}
          detail={t('Server, web app and its own Node runtime')}
        />
      )}
    </Panel>
  );
}

/** A live percentage with its recent history (CPU, memory). */
function ChartCard({ icon, label, percent, values, detail }: { icon: IconName; label: string; percent: number; values: number[]; detail: string }) {
  return (
    <View style={{ gap: 10, padding: 14, borderRadius: radius.lg, backgroundColor: colors.well, borderWidth: 1, borderColor: colors.border }}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
        <Icon name={icon} size={15} color={colors.textMuted} />
        <T variant="label" color={colors.textMuted} style={{ flex: 1 }}>
          {label}
        </T>
        <T variant="headlineSm" style={{ fontVariant: ['tabular-nums'] }}>{`${num(percent)}%`}</T>
      </View>
      <Sparkline values={values} />
      <T variant="bodySm" color={colors.textMuted}>
        {detail}
      </T>
    </View>
  );
}

/** Percentage history as thin bars, newest on the right; amber above 75%, red above 90%. */
function Sparkline({ values }: { values: number[] }) {
  const bars = [...Array(Math.max(0, HISTORY - values.length)).fill(null), ...values];
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: 44, direction: 'ltr' }}>
      {bars.map((v, i) => (
        <View
          key={i}
          style={{
            flex: 1,
            height: v === null ? 2 : Math.max(3, (Math.min(100, v) / 100) * 44),
            borderRadius: 2,
            backgroundColor: v === null ? colors.surfaceHigh : v > 90 ? colors.danger : v > 75 ? colors.amber : colors.teal,
            opacity: v === null ? 1 : 0.55 + (0.45 * i) / HISTORY,
          }}
        />
      ))}
    </View>
  );
}

function Meter({ icon, label, value, detail, ratio }: { icon: IconName; label: string; value: string; detail?: string; ratio?: number }) {
  const r = ratio === undefined ? undefined : Math.max(0, Math.min(1, ratio));
  const tone = r === undefined ? colors.amber : r > 0.9 ? colors.danger : r > 0.75 ? colors.amber : colors.teal;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Icon name={icon} size={15} color={colors.textMuted} />
        <T variant="label" color={colors.textMuted} style={{ flex: 1 }}>
          {label}
        </T>
        <T variant="labelLg" style={{ fontVariant: ['tabular-nums'] }}>
          {value}
        </T>
      </View>
      {r !== undefined && (
        <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.surfaceHighest, overflow: 'hidden', direction: 'ltr' }}>
          <View style={{ width: `${r * 100}%`, height: '100%', backgroundColor: tone, borderRadius: 3 }} />
        </View>
      )}
      {!!detail && (
        <T variant="bodySm" color={colors.textMuted}>
          {detail}
        </T>
      )}
    </View>
  );
}

function SettingsForm() {
  const [saved, setSaved] = useState<AppSettings | null>(null);
  const [draft, setDraft] = useState<AppSettings | null>(null);
  const [upload, setUpload] = useState('');
  const [retention, setRetention] = useState('');
  const [maxFiles, setMaxFiles] = useState('');
  const [gifs, setGifs] = useState('');
  const [callPeople, setCallPeople] = useState('');
  const [passwordMin, setPasswordMin] = useState('');
  const [appName, setAppName] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    api.adminSettings().then(
      (s) => {
        setSaved(s);
        setDraft(s);
        setUpload(String(s.maxUploadMb));
        setRetention(String(s.fileRetentionDays));
        setMaxFiles(String(s.maxUploadFiles));
        setGifs(String(s.gifStorageMb ?? ''));
        setCallPeople(String(s.maxCallParticipants ?? ''));
        setPasswordMin(String(s.minPasswordLength ?? ''));
        setAppName(s.appName);
      },
      (e) => setMessage({ text: e instanceof Error ? e.message : String(e), ok: false }),
    );
  }, []);

  if (!draft || !saved) return message ? <T color={colors.danger}>{message.text}</T> : null;
  const uploadMb = Number(upload);
  const retentionDays = Number(retention);
  const filesPerMessage = Number(maxFiles);
  const filesValid = maxFiles !== '' && Number.isInteger(filesPerMessage) && filesPerMessage >= 1 && filesPerMessage <= 100;
  // An older server has no such setting: the field is hidden and nothing is sent.
  const hasGifs = saved.gifStorageMb !== undefined;
  const gifMb = hasGifs ? Number(gifs) : undefined;
  const gifsValid = gifMb === undefined || (Number.isInteger(gifMb) && gifMb >= 1 && gifMb <= 1000);
  const callMax = saved.maxCallParticipants === undefined ? undefined : Number(callPeople);
  const callValid = callMax === undefined || (Number.isInteger(callMax) && callMax >= 2 && callMax <= 50);
  const minLength = saved.minPasswordLength === undefined ? undefined : Number(passwordMin);
  const lengthValid = minLength === undefined || (Number.isInteger(minLength) && minLength >= 6 && minLength <= 64);
  const name = appName.trim();
  const nameValid = name.length >= 1 && name.length <= 40;
  const valid =
    Number.isInteger(uploadMb) &&
    uploadMb >= 1 &&
    uploadMb <= 4096 &&
    Number.isInteger(retentionDays) &&
    retention !== '' &&
    retentionDays >= 0 &&
    retentionDays <= 365 &&
    filesValid &&
    gifsValid &&
    callValid &&
    lengthValid &&
    nameValid;
  const dirty =
    draft.allowRegistration !== saved.allowRegistration ||
    draft.allowGuestMeetings !== saved.allowGuestMeetings ||
    uploadMb !== saved.maxUploadMb ||
    retentionDays !== saved.fileRetentionDays ||
    filesPerMessage !== saved.maxUploadFiles ||
    gifMb !== saved.gifStorageMb ||
    callMax !== saved.maxCallParticipants ||
    minLength !== saved.minPasswordLength ||
    name !== saved.appName;

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const next = await api.updateAdminSettings({
        ...draft,
        maxUploadMb: uploadMb,
        fileRetentionDays: retentionDays,
        maxUploadFiles: filesPerMessage,
        gifStorageMb: gifMb,
        maxCallParticipants: callMax,
        minPasswordLength: minLength,
        appName: name,
      });
      setSaved(next);
      setDraft(next);
      setMaxFiles(String(next.maxUploadFiles));
      setGifs(String(next.gifStorageMb ?? ''));
      setCallPeople(String(next.maxCallParticipants ?? ''));
      setPasswordMin(String(next.minPasswordLength ?? ''));
      setAppName(next.appName);
      setMessage({ text: t('Settings saved — they apply right away'), ok: true });
      // The brand store feeds the app name/link everywhere: refresh it after a save.
      api.branding().then(setBranding, () => {});
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : String(e), ok: false });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel icon="sliders" title={t('Server settings')} subtitle={t('Apply to everyone on this server')}>
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
          <T variant="labelLg" style={{ flex: 1 }}>
            {t('Largest file people can send')}
          </T>
          <T variant="labelLg" color={colors.amberText} style={{ fontVariant: ['tabular-nums'] }}>
            {Number.isInteger(uploadMb) && uploadMb > 0 ? (uploadMb >= 1024 && uploadMb % 1024 === 0 ? `${num(uploadMb / 1024)} GB` : `${num(uploadMb)} MB`) : '—'}
          </T>
        </View>
        <Segmented
          label={t('Largest file people can send')}
          options={UPLOAD_PRESETS.map((mb) => ({ value: String(mb), label: mb >= 1024 ? `${num(mb / 1024)} GB` : `${num(mb)} MB` }))}
          value={String(uploadMb)}
          onChange={setUpload}
        />
        <Field
          label={t('Or another size (MB)')}
          icon="upload"
          keyboardType="number-pad"
          value={upload}
          onChangeText={(v) => setUpload(v.replace(/[^0-9]/g, ''))}
          maxLength={4}
          error={Number.isInteger(uploadMb) && uploadMb >= 1 && uploadMb <= 4096 ? null : t('1 to 4096')}
        />
        <T variant="bodySm" color={colors.textMuted}>
          {t('Behind Nginx, raise client_max_body_size too when going above 100 MB.')}
        </T>
      </View>

      <View style={{ gap: 8 }}>
        <Field
          label={t('Files in one message')}
          icon="layers"
          keyboardType="number-pad"
          value={maxFiles}
          onChangeText={(v) => setMaxFiles(v.replace(/[^0-9]/g, ''))}
          maxLength={3}
          error={filesValid ? null : t('1 to 100')}
        />
        <T variant="bodySm" color={colors.textMuted}>
          {t('How many photos, videos or files one message can carry. The size limit above applies to each file.')}
        </T>
      </View>

      {hasGifs && (
        <View style={{ gap: 8 }}>
          <Field
            label={t('GIF storage for each person (MB)')}
            icon="smile"
            keyboardType="number-pad"
            value={gifs}
            onChangeText={(v) => setGifs(v.replace(/[^0-9]/g, ''))}
            maxLength={4}
            error={gifsValid ? null : t('1 to 1000')}
          />
          <T variant="bodySm" color={colors.textMuted}>
            {t("All the GIFs one person keeps in the emoji panel, together. Lowering it deletes nothing; they only can't add more.")}
          </T>
        </View>
      )}

      <View style={{ gap: 8 }}>
        <Field
          label={t('Keep sent files for (days)')}
          icon="clock"
          keyboardType="number-pad"
          value={retention}
          onChangeText={(v) => setRetention(v.replace(/[^0-9]/g, ''))}
          maxLength={3}
          error={retention !== '' && Number.isInteger(retentionDays) && retentionDays >= 0 && retentionDays <= 365 ? null : t('0 to 365')}
        />
        <T variant="bodySm" color={retention !== '' && retentionDays === 0 ? colors.amberText : colors.textMuted}>
          {t('0 turns this off: files are never deleted and stay on the server for good. Applies to files sent from now on; files already sent keep their date.')}
        </T>
      </View>

      {callMax !== undefined && (
        <View style={{ gap: 8 }}>
          <Field
            label={t('Most people in one call')}
            icon="phone"
            keyboardType="number-pad"
            value={callPeople}
            onChangeText={(v) => setCallPeople(v.replace(/[^0-9]/g, ''))}
            maxLength={2}
            error={callValid ? null : t('2 to 50')}
          />
          <T variant="bodySm" color={colors.textMuted}>
            {t('In a call everyone is connected to everyone else, so more people need faster devices and internet. People already in a call stay.')}
          </T>
        </View>
      )}

      {minLength !== undefined && (
        <View style={{ gap: 8 }}>
          <Field
            label={t('Shortest password (characters)')}
            icon="lock"
            keyboardType="number-pad"
            value={passwordMin}
            onChangeText={(v) => setPasswordMin(v.replace(/[^0-9]/g, ''))}
            maxLength={2}
            error={lengthValid ? null : t('6 to 64')}
          />
          <T variant="bodySm" color={colors.textMuted}>
            {t('For new accounts and new passwords. People with a shorter one can still sign in.')}
          </T>
        </View>
      )}

      <SwitchRow
        framed
        label={t('Open sign-up')}
        description={t('Anyone who can reach this server can create an account. Turn off to keep the server to existing accounts.')}
        value={draft.allowRegistration}
        onChange={(v) => setDraft({ ...draft, allowRegistration: v })}
      />
      <SwitchRow
        framed
        label={t('Guests in meetings')}
        description={t('People without an account can join meeting links.')}
        value={draft.allowGuestMeetings}
        onChange={(v) => setDraft({ ...draft, allowGuestMeetings: v })}
      />

      <View style={{ gap: 8 }}>
        <Field
          label={t('App name')}
          icon="type"
          value={appName}
          onChangeText={setAppName}
          maxLength={40}
          placeholder={t('Flock')}
          error={nameValid ? null : t('1 to 40 characters')}
        />
        <T variant="bodySm" color={colors.textMuted}>
          {t('Every "Flock" in the app becomes this name, for everyone on this server.')}
        </T>
      </View>

      {message && (
        <T variant="body" color={message.ok ? colors.teal : colors.danger}>
          {message.text}
        </T>
      )}
      <Button title={t('Save changes')} icon="check" onPress={save} loading={busy} disabled={!dirty || !valid} />
    </Panel>
  );
}

/** A readable random password for a new account (no look-alike characters). */
function randomPassword(length: number) {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(ExpoCrypto.getRandomBytes(length), (v) => chars[v % chars.length]).join('');
}

const USERNAME_RE = /^[a-zA-Z0-9_.]{3,24}$/;

/** The admin makes an account for someone (works even with sign-up closed). */
function CreateUser() {
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [mustChange, setMustChange] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ username: string; password: string; mustChange: boolean } | null>(null);
  const [copied, setCopied] = useState(false);

  const name = username.trim();
  const usernameOk = USERNAME_RE.test(name);
  const passwordMin = useMinPasswordLength();
  const passwordOk = password.length >= passwordMin;

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.adminCreateUser({ username: name, displayName: displayName.trim(), password, mustChangePassword: mustChange });
      setCreated({ username: res.user.username, password, mustChange: res.mustChangePassword });
      setCopied(false);
      setDisplayName('');
      setUsername('');
      setPassword('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!created) return;
    await Clipboard.setStringAsync(`${t('Username')}: ${created.username}
${t('Password')}: ${created.password}`).catch(() => {});
    setCopied(true);
  };

  return (
    <Panel icon="user-plus" title={t('Create a user')} subtitle={t('Make an account for someone, even while sign-up is closed')}>
      <Field label={t('Display name')} icon="user" value={displayName} onChangeText={setDisplayName} maxLength={60} placeholder={t('Optional')} />
      <Field
        label={t('Username')}
        icon="at-sign"
        value={username}
        onChangeText={setUsername}
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={24}
        error={name && !usernameOk ? t('Username must be 3–24 letters, numbers, _ or .') : null}
      />
      <Field
        label={t('Password')}
        icon="lock"
        value={password}
        onChangeText={setPassword}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        maxLength={200}
        error={password && !passwordOk ? t('Password must be at least {n} characters', { n: num(passwordMin) }) : null}
        right={
          <Pressable onPress={() => setPassword(randomPassword(Math.max(12, passwordMin)))} hitSlop={8} accessibilityLabel={t('Generate a password')}>
            <Icon name="refresh-cw" size={17} color={colors.amberText} />
          </Pressable>
        }
      />
      <SwitchRow
        framed
        label={t('Change password after first sign-in')}
        description={t('The person has to pick their own password before they can use the app.')}
        value={mustChange}
        onChange={setMustChange}
      />
      {error && (
        <T variant="body" color={colors.danger}>
          {error}
        </T>
      )}
      {created && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: radius.lg, backgroundColor: colors.tealTint }}>
          <Icon name="check-circle" size={18} color={colors.teal} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <T variant="labelLg" color={colors.teal} numberOfLines={1}>
              {t('@{username} is ready', { username: created.username })}
            </T>
            <T variant="bodySm" color={colors.textMuted}>
              {created.mustChange ? t('Send them the username and password; they choose a new password on first sign-in.') : t('Send them the username and password.')}
            </T>
          </View>
          <Button title={copied ? t('Copied') : t('Copy')} icon={copied ? 'check' : 'copy'} variant="ghost" size="sm" onPress={copy} />
        </View>
      )}
      <Button title={t('Create user')} icon="user-plus" onPress={create} loading={busy} disabled={!usernameOk || !passwordOk} />
    </Panel>
  );
}

