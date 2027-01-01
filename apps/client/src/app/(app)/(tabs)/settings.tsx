import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { AppState, Linking, Platform, ScrollView, TextInput, View } from 'react-native';
import { Pressable } from '@/components/pressable';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppInfoDialog } from '@/components/app-info-dialog';
import { MicTest, micTestSupported } from '@/components/mic-test';
import { Avatar } from '@/components/avatar';
import { DevicesSettings } from '@/components/devices-settings';
import { ColorPicker, ColorWheel } from '@/components/color-picker';
import { LanguagePicker } from '@/components/language-picker';
import { NoisePicker } from '@/components/noise-picker';
import { StylePicker } from '@/components/style-picker';
import { CheckList, ChoiceChip, RadioList, SwitchRow } from '@/components/controls';
import { ThemePicker } from '@/components/theme-picker';
import { MobileHeader } from '@/components/shell';
import { SidebarPane } from '@/components/sidebar-pane';
import { clearVideoThumbCache } from '@/components/video-thumb';
import { EmojiPickerModal } from '@/components/emoji-picker';
import { Button, Icon, IconButton, T, noOutline, type IconName } from '@/components/ui';
import { useIsWide } from '@/hooks/use-layout';
import { ServerField, useServerField } from '@/components/server-field';
import { useBranding } from '@/lib/brand';
import { checkServer, isInstalledApp, useServerUrl } from '@/lib/config';
import { canInstallApp, installApp } from '@/lib/pwa-install';
import { clearMediaCache, mediaCacheSizes, type CacheSelection } from '@/lib/media-cache';
import { bytesLabel } from '@/components/chat/shared';
import {
  androidPush,
  notificationsSupported,
  openBatterySettings,
  openFullScreenSettings,
  requestNotificationPermission,
  setNotifySetting,
  syncPush,
  useAndroidPushStatus,
  useNotifySettings,
} from '@/lib/notifications';
import { useAuth } from '@/state/auth';
import { useChat } from '@/state/chat-store';
import { markRemount, rememberSettingsScroll, settingsScrollToRestore, settingsRestored } from '@/lib/settings-scroll';
import { colors, controlRadius, DEFAULT_ACCENT, fonts, glassControl, isTelegram, material, radius, setAccent, tabBarRoom, TELEGRAM_DEFAULT_ACCENT, useAccent } from '@/theme';
import { t } from '@/lib/i18n';
import { FOLDER_LABEL, moveFolder, QUICK_REACTIONS, setQuickReaction, useFolderOrder, useQuickReaction, setAutoDownloadPhotos, setAutoDownloadVideos, setCallAutoHide, setFolderShown, setSwipeLoop, useAutoDownloadPhotos, useAutoDownloadVideos, useCallAutoHide, useChatFolders, useSwipeLoop } from '@/lib/chat-prefs';

function InfoRow({ icon, label, value }: { icon: IconName; label: string; value: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10 }}>
      <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: colors.surfaceHigh, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={icon} size={17} color={colors.amberText} />
      </View>
      <T variant="body" color={colors.textMuted} style={{ flex: 1 }}>
        {label}
      </T>
      <T variant="labelLg" numberOfLines={1} style={{ maxWidth: '55%' }}>
        {value}
      </T>
    </View>
  );
}

/** Tappable info row (opens a link or the app info dialog). */
function ActionRow({
  icon,
  label,
  value,
  onPress,
  strong,
}: {
  icon: IconName;
  label: string;
  value?: string;
  onPress: () => void;
  /** The row's name is what is read here, not a caption beside a value. */
  strong?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ hovered }: any) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        // The phone's list of sections fits on one screen with this.
        paddingVertical: strong ? 6 : 10,
        paddingHorizontal: 4,
        borderRadius: radius.md,
        backgroundColor: hovered ? colors.surfaceHigh : 'transparent',
        ...glassControl(hovered ? colors.surfaceHigh : 'transparent'),
      })}>
      <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: colors.surfaceHigh, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={icon} size={17} color={colors.amberText} />
      </View>
      <T variant={strong ? 'labelLg' : 'body'} color={strong ? colors.text : colors.textMuted} style={{ flex: 1 }}>
        {label}
      </T>
      {!!value && (
        <T variant="labelLg" numberOfLines={1} style={{ maxWidth: '55%' }}>
          {value}
        </T>
      )}
      <Icon name="chevron-right" size={18} color={colors.textMuted} />
    </Pressable>
  );
}

/** Installed apps only: point the app at a different Flock server. */
function ServerSettings() {
  const { changeServer } = useAuth();
  const field = useServerField();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!field.normalized) return setError(t('Enter a valid server address.'));
    setBusy(true);
    setError(null);
    try {
      await checkServer(field.normalized);
      await changeServer(field.normalized); // signs out; the login screen opens on the new server
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: 14 }}>
      <ServerField field={field} hint={t('Changing the server signs you out so you can sign in there.')} />
      {!!error && (
        <T variant="body" color={colors.danger}>
          {error}
        </T>
      )}
      <Button title={t('Switch server')} icon="refresh-cw" variant="ghost" onPress={save} loading={busy} disabled={!field.changed} />
    </View>
  );
}

const ACCENT_PRESETS: { hex: string; label: string }[] = [
  { hex: DEFAULT_ACCENT, label: 'Amber' },
  { hex: TELEGRAM_DEFAULT_ACCENT, label: 'Telegram Blue' },
  { hex: '#4EA8FF', label: 'Sky' },
  { hex: '#4EDEA3', label: 'Mint' },
  { hex: '#B07CFF', label: 'Violet' },
  { hex: '#FF7A9C', label: 'Rose' },
  { hex: '#F97316', label: 'Ember' },
  { hex: '#A3E635', label: 'Lime' },
  { hex: '#38BDF8', label: 'Cyan' },
];

const HEX_RE = /^#[0-9A-F]{6}$/i;

/** Dark text on a light color, white on a dark one (for the check mark inside a swatch). */
function contrastOn(hex: string) {
  if (!HEX_RE.test(hex)) return '#FFFFFF';
  const n = parseInt(hex.slice(1, 7), 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.55 ? '#1A1205' : '#FFFFFF';
}

/** Accent color: preset swatches, a custom #RRGGBB field and Apply. Persists in theme.ts. */
function AccentPicker() {
  const accent = useAccent();
  const current = accent.toUpperCase();
  const [hex, setHex] = useState(current);
  const trimmed = hex.trim().toUpperCase();
  const valid = HEX_RE.test(trimmed);
  // Free color: dragging only edits the field; Apply commits (applying remounts the app, so not per drag).
  const [pickerOpen, setPickerOpen] = useState(false);
  const [rowWidth, setRowWidth] = useState(320);
  const apply = () => {
    if (!valid) return;
    void markRemount().then(() => setAccent(trimmed));
  };
  const pick = (next: string) => {
    setHex(next.toUpperCase());
    void markRemount().then(() => setAccent(next));
  };

  const defaultHex = (isTelegram() ? TELEGRAM_DEFAULT_ACCENT : DEFAULT_ACCENT).toUpperCase();
  const isDefault = current === defaultHex;
  const presets = ACCENT_PRESETS.filter((p) => p.hex.toUpperCase() !== defaultHex);

  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <Pressable
          onPress={() => pick(defaultHex)}
          accessibilityRole="radio"
          accessibilityLabel={t('Default')}
          accessibilityState={{ selected: isDefault }}
          style={({ hovered }: any) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingVertical: 5,
            paddingHorizontal: 10,
            borderRadius: radius.pill,
            borderWidth: 1.5,
            borderColor: isDefault ? colors.text : hovered ? colors.surfaceHighest : colors.border,
            backgroundColor: isDefault ? colors.surfaceHigh : colors.well,
          })}>
          <View style={[{ width: 22, height: 22, borderRadius: 11, backgroundColor: defaultHex, alignItems: 'center', justifyContent: 'center' }, material('gem')]}>
            {isDefault && <Icon name="check" size={13} color={contrastOn(defaultHex)} />}
          </View>
          <T variant="label" color={isDefault ? colors.text : colors.textMuted}>
            {t('Default')}
          </T>
        </Pressable>
        <View style={{ width: 1, height: 24, backgroundColor: colors.border }} />
        {presets.map((preset) => {
          const selected = current === preset.hex.toUpperCase();
          return (
            <Pressable
              key={preset.hex}
              onPress={() => pick(preset.hex)}
              accessibilityRole="radio"
              accessibilityLabel={t(preset.label)}
              accessibilityState={{ selected }}
              style={({ hovered }: any) => ({
                padding: 4,
                borderRadius: radius.pill,
                borderWidth: 2,
                borderColor: selected ? colors.text : hovered ? colors.surfaceHighest : 'transparent',
              })}>
              <View style={[{ width: 30, height: 30, borderRadius: 15, backgroundColor: preset.hex, alignItems: 'center', justifyContent: 'center' }, material('gem')]}>
                {selected && <Icon name="check" size={16} color={contrastOn(preset.hex)} />}
              </View>
            </Pressable>
          );
        })}
      </View>
      <View
        onLayout={(e) => setRowWidth(e.nativeEvent.layout.width)}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View
          style={{
            // Grows into the room the row has (up to its old width) and gives way on a narrow card, so the
            // wheel and Apply never spill out of the box (user report).
            flex: 1,
            minWidth: 0,
            maxWidth: 200,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            height: 46,
            borderRadius: radius.lg,
            borderWidth: 1,
            borderColor: valid ? colors.surfaceHigh : colors.danger,
            backgroundColor: colors.well,
            paddingStart: 12,
            paddingEnd: 10,
          }}>
          {/* A very narrow card (small phones) drops the dot so the whole code fits; the swatch above shows the colour. */}
          {rowWidth >= 270 && <View style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: valid ? trimmed : colors.surfaceHigh, borderWidth: 1, borderColor: colors.surfaceHighest }} />}
          <TextInput
            value={hex}
            onChangeText={setHex}
            onSubmitEditing={apply}
            placeholder={DEFAULT_ACCENT}
            placeholderTextColor={colors.textMuted}
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={7}
            style={[{ flex: 1, minWidth: 0, color: colors.text, fontFamily: fonts.medium, fontSize: 16, height: '100%' }, noOutline]}
          />
        </View>
        <Pressable
          onPress={() => setPickerOpen((open) => !open)}
          accessibilityRole="button"
          accessibilityLabel={t('Custom color')}
          accessibilityState={{ expanded: pickerOpen }}
          style={{
            width: 46,
            height: 46,
            flexShrink: 0,
            borderRadius: 23,
            alignItems: 'center',
            justifyContent: 'center',
            borderWidth: 2,
            borderColor: pickerOpen ? colors.text : colors.surfaceHigh,
            ...material('lens'),
          }}>
          <ColorWheel />
        </Pressable>
        {/* As tall as the colour field and the wheel beside it, so the row lines up. */}
        <Button title={t('Apply')} size="sm" onPress={apply} disabled={!valid || trimmed === current} style={{ height: 46, flexShrink: 0, paddingHorizontal: 14 }} />
      </View>
      {pickerOpen && <ColorPicker value={valid ? trimmed : current} onChange={setHex} />}
      {!valid && (
        <T variant="bodySm" color={colors.danger}>
          {t('Use a hex color like #FFB84D')}
        </T>
      )}
    </View>
  );
}

/** Android: how notifications reach the phone while Flock is closed — the user picks the way. */
function AndroidDelivery() {
  const { settings, delivery } = useNotifySettings();
  const status = useAndroidPushStatus();
  const mode = settings.delivery;
  const fcmMissing = delivery.fcmOnServer === false;
  const noPlay = status ? !status.playServices : false;
  const options: { value: typeof mode; label: string; description: string; note?: string }[] = [
    {
      value: 'fcm',
      label: t('Google (FCM)'),
      description: t('Uses Google’s notification service, like most apps. Easy on the battery. Needs Google Play on the phone, and may arrive late or not at all on networks that block Google.'),
      note: noPlay ? t('This phone doesn’t have Google Play.') : fcmMissing ? t('Not set up on this server yet.') : undefined,
    },
    {
      value: 'direct',
      label: t('Direct connection'),
      description: t('Flock stays connected to your own server, without Google. Works wherever the server can be reached, but uses a little more battery and keeps a small “Connected” notification in the status bar.'),
    },
    { value: 'off', label: t('Off'), description: t('No notifications while Flock is closed. You see new messages when you open it.') },
  ];
  const live =
    delivery.status === 'working'
      ? t('Setting up…')
      : delivery.status === 'error'
        ? delivery.error
        : mode === 'direct' && status
          ? status.direct === 'connected'
            ? t('Connected to the server')
            : status.direct === 'rejected'
              ? t('The server didn’t accept this phone. Open Flock again later.')
              : status.direct === 'offline'
                ? t('No connection, trying again')
                : t('Connecting…')
          : mode === 'fcm' && delivery.status === 'ready'
            ? t('Ready')
            : null;
  const liveColor =
    delivery.status === 'error' || (mode === 'direct' && status?.direct === 'rejected')
      ? colors.danger
      : (mode === 'direct' && status?.direct === 'connected') || (mode === 'fcm' && delivery.status === 'ready')
        ? colors.teal
        : colors.textMuted;
  return (
    <View style={{ gap: 6, paddingBottom: 6 }}>
      <T variant="labelLg">{t('How notifications arrive')}</T>
      <T variant="bodySm" color={colors.textMuted}>
        {t('When Flock is closed, notifications reach this phone in the way you choose here.')}
      </T>
      <View style={{ marginTop: 4 }}>
        <RadioList label={t('How notifications arrive')} options={options} value={mode} onChange={(next) => setNotifySetting('delivery', next)} />
      </View>
      {settings.messages && mode !== 'off' && live ? (
        <T variant="bodySm" color={liveColor}>
          {live}
        </T>
      ) : null}
      {settings.messages && mode === 'direct' && status && !status.batteryUnrestricted && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 }}>
          <Icon name="battery" size={16} color={colors.amberText} />
          <T variant="bodySm" color={colors.textMuted} style={{ flex: 1 }}>
            {t('Android may pause Flock in the background to save battery, and messages then arrive late. Let Flock run without battery limits.')}
          </T>
          <Button title={t('Allow')} size="sm" onPress={() => void openBatterySettings()} />
        </View>
      )}
      {settings.messages && mode !== 'off' && status && status.fullScreenCalls === false && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 }}>
          <Icon name="phone-incoming" size={16} color={colors.amberText} />
          <T variant="bodySm" color={colors.textMuted} style={{ flex: 1 }}>
            {t('Android doesn’t let calls cover the lock screen. Allow it, so calls to Flock look like phone calls.')}
          </T>
          <Button title={t('Allow')} size="sm" onPress={() => void openFullScreenSettings()} />
        </View>
      )}
    </View>
  );
}

/** Message and meeting-chat notifications (web and desktop; Android also picks how they arrive). */
function NotificationSettings() {
  const { settings, permission } = useNotifySettings();
  // Android: coming back from the system settings (permission, battery) may have changed what works.
  useEffect(() => {
    if (!androidPush) return;
    void syncPush();
    const sub = AppState.addEventListener('change', (next) => next === 'active' && void syncPush());
    return () => sub.remove();
  }, []);
  const row = (key: 'messages' | 'preview' | 'meetings', label: string, description: string, disabled = false) => (
    <SwitchRow key={key} label={label} description={description} value={settings[key]} disabled={disabled} onChange={(next) => setNotifySetting(key, next)} />
  );
  return (
    <View>
      {permission !== 'granted' && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10 }}>
          <Icon name="bell-off" size={16} color={permission === 'denied' ? colors.danger : colors.amberText} />
          <T variant="bodySm" color={colors.textMuted} style={{ flex: 1 }}>
            {permission === 'denied'
              ? androidPush
                ? t('Notifications are turned off for Flock. Turn them on in the phone’s settings.')
                : t('Notifications are blocked for this site. Allow them in the browser’s site settings.')
              : t('Allow notifications so new messages reach you while the app is in the background.')}
          </T>
          {permission === 'default' && <Button title={t('Allow')} size="sm" onPress={() => void requestNotificationPermission()} />}
          {permission === 'denied' && androidPush && <Button title={t('Open settings')} size="sm" onPress={() => void Linking.openSettings()} />}
        </View>
      )}
      {androidPush && <AndroidDelivery />}
      {row('messages', t('New messages'), t('Chats you haven’t opened. Muted chats stay quiet.'))}
      {!androidPush && row('meetings', t('Call and meeting chat'), t('Messages in a call’s chat while you are in another tab or app.'))}
      {row('preview', t('Show message text'), t('Off: notifications only say who wrote.'), !settings.messages && !settings.meetings)}
    </View>
  );
}

export type SectionKey = 'theme' | 'appearance' | 'chats' | 'language' | 'audio' | 'notifications' | 'devices' | 'server' | 'admin' | 'about';

/** One settings card (Stitch): an amber icon tile, a title and a one-line description over its controls. */
function SettingsSection({
  icon,
  title,
  subtitle,
  children,
  section,
  onY,
  bare,
}: {
  icon: IconName;
  title: string;
  subtitle: string;
  children: ReactNode;
  section: SectionKey;
  onY?: (section: SectionKey, y: number) => void;
  /** On its own page the header already carries the title. */
  bare?: boolean;
}) {
  return (
    <View
      onLayout={(e) => onY?.(section, e.nativeEvent.layout.y)}
      style={[{ backgroundColor: colors.surface, borderRadius: radius.xl, borderWidth: 1, borderColor: colors.border, padding: 20, gap: 18 }, material('card')]}>
      {bare ? (
        <T variant="bodySm" color={colors.textMuted}>
          {subtitle}
        </T>
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <View style={{ width: 42, height: 42, borderRadius: 13, backgroundColor: colors.amberTint, alignItems: 'center', justifyContent: 'center' }}>
            <Icon name={icon} size={20} color={colors.amberText} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <T variant="headlineSm" style={{ fontSize: 18 }}>
              {title}
            </T>
            <T variant="bodySm" color={colors.textMuted}>
              {subtitle}
            </T>
          </View>
        </View>
      )}
      {children}
    </View>
  );
}

/** A labelled group inside a section (e.g. the accent color under Appearance). */
function SubLabel({ children }: { children: ReactNode }) {
  return (
    <T variant="overline" color={colors.textMuted} style={{ textTransform: 'uppercase', marginBottom: -6 }}>
      {children}
    </T>
  );
}

function SwipeLoopSetting() {
  const loop = useSwipeLoop();
  return (
    <SwitchRow
      framed
      label={t('Swipe between tabs in a loop')}
      description={t('Swipe left or right over the chat list to change tabs; with this on, the last tab leads back to the first.')}
      value={loop}
      onChange={(next) => void setSwipeLoop(next)}
    />
  );
}

/** Which folders the strip above the chat list shows. "All" always stays, so it is not listed (Flock Issues). */
function FolderSettings() {
  const shown = useChatFolders();
  const order = useFolderOrder().filter((folder) => folder !== 'all');
  return (
    <>
      <SubLabel>{t('Chat folders')}</SubLabel>
      <T variant="bodySm" color={colors.textMuted}>
        {t('Pick the folders shown above your chats. All is always there; with every other folder off, the row is hidden. The arrows change their order.')}
      </T>
      {order.map((folder, index) => (
        <View key={folder} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <SwitchRow framed label={t(FOLDER_LABEL[folder])} value={shown.includes(folder)} onChange={(next) => void setFolderShown(folder, next)} />
          </View>
          <IconButton name="chevron-up" label={`${t('Move up')}: ${t(FOLDER_LABEL[folder])}`} size={36} iconSize={18} rounded={controlRadius()} disabled={index === 0} onPress={() => void moveFolder(folder, -1)} />
          <IconButton name="chevron-down" label={`${t('Move down')}: ${t(FOLDER_LABEL[folder])}`} size={36} iconSize={18} rounded={controlRadius()} disabled={index === order.length - 1} onPress={() => void moveFolder(folder, 1)} />
        </View>
      ))}
    </>
  );
}

/** The emoji a double click puts on a message (Flock Issues). */
function QuickReactionSetting() {
  const chosen = useQuickReaction();
  const [picking, setPicking] = useState(false);
  const offered: string[] = (QUICK_REACTIONS as readonly string[]).includes(chosen) ? [...QUICK_REACTIONS] : [...QUICK_REACTIONS, chosen];
  return (
    <>
      <SubLabel>{t('Quick reaction')}</SubLabel>
      <T variant="bodySm" color={colors.textMuted}>
        {t('Double-click a message, or double-tap it on a phone, to react with this emoji. Doing it again takes it back.')}
      </T>
      <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        {offered.map((emoji) => (
          <ChoiceChip key={emoji} label={emoji} selected={emoji === chosen} onPress={() => void setQuickReaction(emoji)} />
        ))}
        <IconButton name="plus" label={t('Choose another emoji')} size={34} iconSize={17} bg={colors.surface} onPress={() => setPicking(true)} />
      </View>
      {picking && (
        <EmojiPickerModal
          onPick={(emoji) => {
            void setQuickReaction(emoji);
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}

function CallAutoHideSetting() {
  const on = useCallAutoHide();
  return (
    <SwitchRow
      framed
      label={t('Hide call controls automatically')}
      description={t('While a shared screen is shown, the buttons and the timer fade away after a few seconds so the screen fills the window. Tap the call to bring them back.')}
      value={on}
      onChange={(next) => void setCallAutoHide(next)}
    />
  );
}

function AutoDownloadSettings() {
  const photos = useAutoDownloadPhotos();
  const videos = useAutoDownloadVideos();
  return (
    <View style={{ gap: 10 }}>
      <SwitchRow
        framed
        label={t('Auto-download photos')}
        description={t('Load photos in chats automatically. Turn off to tap before downloading.')}
        value={photos}
        onChange={(next) => void setAutoDownloadPhotos(next)}
      />
      <SwitchRow
        framed
        label={t('Auto-download videos')}
        description={t('Load video previews in chats automatically. Turn off to tap before downloading.')}
        value={videos}
        onChange={(next) => void setAutoDownloadVideos(next)}
      />
    </View>
  );
}

const CACHE_CATEGORIES: { key: keyof CacheSelection; label: string; icon: IconName }[] = [
  { key: 'images', label: 'Photos', icon: 'image' },
  { key: 'videos', label: 'Videos', icon: 'film' },
  { key: 'voice', label: 'Voice messages', icon: 'mic' },
  { key: 'files', label: 'Files', icon: 'file' },
];

function CacheSettings() {
  const [selected, setSelected] = useState<CacheSelection>({ images: false, videos: false, voice: false, files: false });
  const [clearing, setClearing] = useState(false);
  const [done, setDone] = useState(false);
  const anySelected = CACHE_CATEGORIES.some((c) => selected[c.key]);
  const allSelected = CACHE_CATEGORIES.every((c) => selected[c.key]);
  // How much each kind takes now (Flock Issues), measured again after clearing.
  const [sizes, setSizes] = useState(() => mediaCacheSizes());

  const toggle = (key: keyof CacheSelection) => {
    setDone(false);
    setSelected((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const toggleAll = () => {
    setDone(false);
    setSelected({ images: !allSelected, videos: !allSelected, voice: !allSelected, files: !allSelected });
  };

  const clear = async () => {
    if (!anySelected || clearing) return;
    setClearing(true);
    setDone(false);
    try {
      await clearMediaCache(selected, clearVideoThumbCache);
      setSizes(mediaCacheSizes());
      setDone(true);
    } finally {
      setClearing(false);
    }
  };

  return (
    <View style={{ gap: 12, padding: 12, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.well }}>
      <View style={{ gap: 2 }}>
        <T variant="labelLg">{t('Clear media cache')}</T>
        <T variant="bodySm" color={colors.textMuted}>
          {t('Choose which cached media types to remove from this device.')}
        </T>
      </View>
      <CheckList
        label={t('Clear media cache')}
        options={CACHE_CATEGORIES.map((cat) => ({ value: cat.key, label: t(cat.label), icon: cat.icon, detail: bytesLabel(sizes[cat.key]), checked: selected[cat.key] }))}
        onToggle={toggle}
      />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <Pressable
          accessibilityRole="button"
          onPress={toggleAll}
          style={({ hovered }: any) => ({ paddingHorizontal: 6, paddingVertical: 4, borderRadius: radius.md, backgroundColor: hovered ? colors.surfaceHigh : 'transparent' })}>
          <T variant="label" color={colors.amberText}>{allSelected ? t('Clear selection') : t('Select all')}</T>
        </Pressable>
        <View style={{ flex: 1 }} />
        {done && (
          <T variant="bodySm" color={colors.teal}>
            {t('Cache cleared')}
          </T>
        )}
        <Button title={t('Clear selected cache')} icon="trash-2" variant="danger" size="sm" loading={clearing} disabled={!anySelected} onPress={() => void clear()} />
      </View>
    </View>
  );
}

/**
 * Everything in one long page on wide windows. Phones get a list of the sections' names, each opening
 * a page of its own (`only`, Flock Issues).
 */
function SettingsBody({ only }: { only?: SectionKey }) {
  const wide = useIsWide();
  const list = !wide && !only;
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const restored = useRef(false);
  const viewHeight = useRef(0);
  // Web: put the page back at its old spot before the first paint, so it never shows the top first.
  useLayoutEffect(() => {
    if (list) return;
    // Until this page is scrolled, a theme change comes back to its top, not to another page's spot.
    if (only) rememberSettingsScroll(0);
    const y = settingsScrollToRestore();
    if (y <= 0 || Platform.OS !== 'web') return;
    const node = (scrollRef.current as unknown as { getScrollableNode?: () => HTMLElement } | null)?.getScrollableNode?.();
    if (!node) return;
    node.scrollTop = y;
    if (node.scrollTop >= y - 1) {
      restored.current = true;
      settingsRestored();
      return;
    }
    // The screen can mount while still hidden (the app is on its way back to Settings), where a
    // scroll doesn't stick: keep trying each frame for up to a second.
    let frame = 0;
    const started = Date.now();
    const retry = () => {
      if (restored.current) return;
      node.scrollTop = y;
      if (node.scrollTop >= y - 1 || Date.now() - started > 1000) {
        restored.current = true;
        settingsRestored();
        return;
      }
      frame = requestAnimationFrame(retry);
    };
    frame = requestAnimationFrame(retry);
    return () => cancelAnimationFrame(frame);
  }, [list, only]);
  const { user, logout } = useAuth();
  const serverUrl = useServerUrl();
  const connected = useChat((s) => s.connected);
  const brand = useBranding();
  const [about, setAbout] = useState(false);
  // Desktop: a section menu beside the page jumps to each card (Stitch Settings).
  const offsets = useRef<Partial<Record<SectionKey, number>>>({});
  const [activeSection, setActiveSection] = useState<SectionKey>('theme');
  const recordY = (key: SectionKey, y: number) => {
    offsets.current[key] = y;
  };
  const jump = (key: SectionKey) => {
    setActiveSection(key);
    const y = offsets.current[key];
    if (y !== undefined) scrollRef.current?.scrollTo({ y: Math.max(0, y - 12), animated: true });
  };
  const sections: { key: SectionKey; icon: IconName; label: string; show: boolean }[] = [
    { key: 'theme', icon: 'layers', label: t('Theme'), show: true },
    { key: 'appearance', icon: 'droplet', label: t('Appearance'), show: true },
    { key: 'chats', icon: 'message-circle', label: t('Chats & media'), show: true },
    { key: 'language', icon: 'globe', label: t('Language'), show: true },
    { key: 'audio', icon: 'mic', label: t('Calls & audio'), show: true },
    { key: 'notifications', icon: 'bell', label: t('Notifications'), show: notificationsSupported },
    { key: 'devices', icon: 'smartphone', label: t('Devices'), show: true },
    { key: 'server', icon: 'server', label: t('Server'), show: isInstalledApp },
    { key: 'admin', icon: 'sliders', label: t('Server admin'), show: !!user?.isAdmin },
    { key: 'about', icon: 'info', label: t('About'), show: true },
  ];

  const shows = (key: SectionKey) => (wide && !only) || only === key;

  const page = (
    <ScrollView
      ref={scrollRef}
      {...(!wide && Platform.OS === 'web' ? ({ dataSet: { mobileScroll: '1' } } as object) : {})}
      scrollEventThrottle={32}
      onScroll={(event) => {
        if (!list) rememberSettingsScroll(event.nativeEvent.contentOffset.y);
      }}
      onContentSizeChange={(_w, height) => {
        // Right after a repaint-remount, return to where the page was. The page grows as its
        // sections render, so keep going until it is tall enough to reach the old spot.
        if (restored.current || list) return;
        const y = settingsScrollToRestore();
        if (y > 0) scrollRef.current?.scrollTo({ y, animated: false });
        // Web: trust only where the page really is (an early, shorter layout clamps the scroll).
        const node = Platform.OS === 'web' ? (scrollRef.current as unknown as { getScrollableNode?: () => HTMLElement } | null)?.getScrollableNode?.() : null;
        const reached = node ? node.scrollTop >= y - 1 : viewHeight.current > 0 && height - viewHeight.current >= y;
        if (y <= 0 || reached) {
          restored.current = true;
          settingsRestored();
        }
      }}
      onLayout={(event) => {
        viewHeight.current = event.nativeEvent.layout.height;
      }}
      style={wide ? { flex: 1 } : undefined}
      contentContainerStyle={{ paddingHorizontal: wide ? 20 : 14, paddingVertical: 20, gap: 16, paddingBottom: 24 + tabBarRoom(), maxWidth: 760, width: '100%', alignSelf: 'center' }}>
      {!only && (
        <Pressable
          onPress={() => router.navigate(wide ? '/profile' : '/settings/profile')}
          accessibilityRole="button"
          accessibilityLabel={t('Your profile')}
          style={({ hovered }: any) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 14,
            padding: 16,
            borderRadius: radius.xl,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: hovered ? colors.surfaceHigh : colors.surface,
            ...material('card'),
          })}>
          <Avatar user={user ? { ...user, online: connected } : null} size={56} ringBg={colors.surface} />
          <View style={{ flex: 1 }}>
            <T variant="headlineSm" numberOfLines={1}>
              {user?.displayName}
            </T>
            <T variant="bodySm" color={colors.amberText} numberOfLines={1}>
              @{user?.username}
            </T>
          </View>
          <Icon name="chevron-right" size={18} color={colors.textMuted} />
        </Pressable>
      )}

      {list && (
        <View style={[{ backgroundColor: colors.surface, borderRadius: radius.xl, borderWidth: 1, borderColor: colors.border, padding: 12 }, material('card')]}>
          {sections
            .filter((x) => x.show)
            .map((x) => (
              // The admin section is one button to its own screen: straight there.
              <ActionRow key={x.key} icon={x.icon} label={x.label} strong onPress={() => router.push(x.key === 'admin' ? '/admin' : (`/settings/${x.key}` as never))} />
            ))}
        </View>
      )}

      {shows('theme') && (
        <SettingsSection icon="layers" title={t('Theme')} subtitle={t('The look of the whole app, from its colors to its bubbles.')} section="theme" onY={recordY} bare={!!only}>
          <StylePicker />
        </SettingsSection>
      )}

      {shows('appearance') && (
        <SettingsSection
          icon="droplet"
          title={t('Appearance')}
          subtitle={t('Light or dark, and the accent color.')}
          section="appearance"
          onY={recordY}
          bare={!!only}>
          <SubLabel>{t('Mode')}</SubLabel>
          <ThemePicker />
          <SubLabel>{t('Accent color')}</SubLabel>
          <AccentPicker />
        </SettingsSection>
      )}

      {shows('chats') && (
        <SettingsSection icon="message-circle" title={t('Chats & media')} subtitle={t('Media downloads and chat behavior on this device.')} section="chats" onY={recordY} bare={!!only}>
          <AutoDownloadSettings />
          <CacheSettings />
          <QuickReactionSetting />
          <FolderSettings />
          {!wide && <SwipeLoopSetting />}
        </SettingsSection>
      )}

      {shows('language') && (
        <SettingsSection icon="globe" title={t('Language')} subtitle={t('English or Persian; Persian lays the app out right to left.')} section="language" onY={recordY} bare={!!only}>
          <LanguagePicker />
        </SettingsSection>
      )}

      {shows('audio') && (
        <SettingsSection icon="mic" title={t('Calls & audio')} subtitle={t('Default noise cancellation for your microphone in calls.')} section="audio" onY={recordY} bare={!!only}>
          <NoisePicker />
          <CallAutoHideSetting />
          {micTestSupported && <MicTest />}
        </SettingsSection>
      )}

      {shows('notifications') && notificationsSupported && (
        <SettingsSection icon="bell" title={t('Notifications')} subtitle={t('What reaches you while Flock is in the background.')} section="notifications" onY={recordY} bare={!!only}>
          <NotificationSettings />
        </SettingsSection>
      )}

      {shows('devices') && (
        <SettingsSection icon="smartphone" title={t('Devices')} subtitle={t('Where your account is signed in.')} section="devices" onY={recordY} bare={!!only}>
          <DevicesSettings />
        </SettingsSection>
      )}

      {shows('server') && isInstalledApp && (
        <SettingsSection icon="server" title={t('Server')} subtitle={t('The Flock server this app talks to.')} section="server" onY={recordY} bare={!!only}>
          <ServerSettings />
        </SettingsSection>
      )}

      {shows('admin') && user?.isAdmin && (
        <SettingsSection icon="sliders" title={t('Server admin')} subtitle={t('Users, sign-up and upload limits for everyone on this server.')} section="admin" onY={recordY} bare={!!only}>
          <Button title={t('App settings')} icon="sliders" variant="ghost" onPress={() => router.push('/admin')} />
        </SettingsSection>
      )}

      {shows('about') && (
        <SettingsSection icon="info" title={t('About')} subtitle={t('Connection, server and version.')} section="about" onY={recordY} bare={!!only}>
          <View>
            <InfoRow icon="activity" label={t('Connection')} value={connected ? t('Live') : t('Reconnecting…')} />
            <InfoRow icon="server" label={t('Server')} value={serverUrl.replace(/^https?:\/\//, '')} />
            <InfoRow icon="smartphone" label={t('Platform')} value={Platform.OS === 'web' ? t('Web / Desktop') : Platform.OS} />
            <InfoRow icon="info" label={t('Version')} value={Constants.expoConfig?.version ?? '—'} />
            <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 4 }} />
            {/* The repository link lives in the About dialog only (user request). */}
            <ActionRow icon="info" label={t('About {name}', { name: brand.appName })} onPress={() => setAbout(true)} />
            {/* In a browser tab: add the app to the home screen, also after its tip was closed (Flock Issues). */}
            {canInstallApp() && <ActionRow icon="download" label={t('Install Flock')} onPress={() => void installApp()} />}
          </View>
        </SettingsSection>
      )}

      {!only && <Button title={t('Sign out')} icon="log-out" variant="danger" onPress={logout} />}

      <AppInfoDialog visible={about} onClose={() => setAbout(false)} />
    </ScrollView>
  );

  if (!wide) return page;
  return (
    // Desktop: the section menu lives in the same side column as the chat and contact lists, against
    // the navigation rail, with the page beside it (user request: one layout for every tab).
    <View style={{ flex: 1, flexDirection: 'row' }}>
      <SidebarPane>
        <ScrollView contentContainerStyle={{ padding: 16, gap: 4 }}>
          {sections
            .filter((x) => x.show)
            .map((x) => {
              const active = x.key === activeSection;
              return (
                <Pressable
                  key={x.key}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => jump(x.key)}
                  style={({ hovered }: any) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                    paddingHorizontal: 14,
                    paddingVertical: 11,
                    borderRadius: radius.lg,
                    backgroundColor: active ? colors.amber : hovered ? colors.surfaceHigh : 'transparent',
                    ...glassControl(active ? colors.amber : hovered ? colors.surfaceHigh : 'transparent'),
                  })}>
                  <Icon name={x.icon} size={17} color={active ? colors.onAmber : colors.textMuted} />
                  <T variant="labelLg" color={active ? colors.onAmber : colors.text} numberOfLines={1}>
                    {x.label}
                  </T>
                </Pressable>
              );
            })}
        </ScrollView>
      </SidebarPane>
      {page}
    </View>
  );
}

const SECTION_TITLES: Record<SectionKey, string> = {
  theme: 'Theme',
  appearance: 'Appearance',
  chats: 'Chats & media',
  language: 'Language',
  audio: 'Calls & audio',
  notifications: 'Notifications',
  devices: 'Devices',
  server: 'Server',
  admin: 'Server admin',
  about: 'About',
};

/** Phones: one section of Settings on a page of its own, opened from the list. */
export function SettingsSectionPage({ section }: { section: string }) {
  const wide = useIsWide();
  const known = Object.hasOwn(SECTION_TITLES, section);
  const close = () => (router.canGoBack() ? router.back() : router.replace('/settings'));
  // A phone turned sideways or a widened window has the whole page beside the menu: back to that.
  useEffect(() => {
    if (wide || !known) close();
  }, [wide, known]);
  if (wide || !known) return null;
  const key = section as SectionKey;
  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.canvas }}>
      <MobileHeader title={t(SECTION_TITLES[key])} onBack={close} />
      <SettingsBody only={key} />
    </SafeAreaView>
  );
}

export default function SettingsScreen() {
  const wide = useIsWide();
  if (!wide) {
    return (
      <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.canvas }}>
        <MobileHeader title={t('Settings')} />
        <SettingsBody />
      </SafeAreaView>
    );
  }
  return (
    <View style={{ flex: 1, backgroundColor: colors.canvas }}>
      <SettingsBody />
    </View>
  );
}
