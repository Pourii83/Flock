import { Redirect, router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, ScrollView, View, type TextInputInstance } from 'react-native';
import { Pressable } from '@/components/pressable';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Avatar } from '@/components/avatar';
import { MobileHeader, PaneBrand } from '@/components/shell';
import { Button, Card, Field, Icon, SectionLabel, T } from '@/components/ui';
import { useIsWide } from '@/hooks/use-layout';
import { pickAvatar } from '@/lib/avatar-upload';
import { confirm } from '@/lib/confirm';
import { num, t } from '@/lib/i18n';
import { minPasswordLength, useMinPasswordLength } from '@/lib/password-rule';
import { useAuth } from '@/state/auth';
import { chatStore } from '@/state/chat-store';
import { colors, material, radius, tabBarRoom } from '@/theme';

const BIO_MAX = 128;
const USERNAME_RE = /^[a-zA-Z0-9_.]{3,24}$/;

/** Profile photo with tap-to-change and remove. */
function ProfilePhoto() {
  const { user, setAvatar } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e: any) {
      setError(e.message || t('Could not update photo'));
    } finally {
      setBusy(false);
    }
  };

  const change = () =>
    run(async () => {
      const base64 = await pickAvatar();
      if (base64) await setAvatar(base64);
    });

  return (
    <View style={{ alignItems: 'center', gap: 8 }}>
      <Pressable onPress={change} disabled={busy} accessibilityRole="button" accessibilityLabel={t('Change profile photo')}>
        {/* No online dot: it sat exactly under the camera button and showed through its glass (Flock Issues). */}
        <Avatar user={user} size={96} showPresence={false} />
        <View
          style={{
            position: 'absolute',
            end: -2,
            bottom: -2,
            width: 34,
            height: 34,
            borderRadius: 17,
            backgroundColor: colors.amber,
            ...material('tint'),
            // The tint's accent glow made a halo round the button on the photo (Flock Issues): the rim and
            // highlight stay, the outer glow goes.
            ...(Platform.OS === 'web'
              ? ({ boxShadow: 'inset 1px 1px 0 rgba(255, 255, 255, 0.7), inset -1px -1px 0 rgba(255, 255, 255, 0.22), inset 0 -3px 8px rgba(0, 0, 0, 0.14)' } as object)
              : null),
            borderWidth: 3,
            borderColor: colors.surface,
            // The glass and its highlight stay inside the ring: painted under a see-through border (Liquid
            // Glass) they made a muddled edge (Flock Issues).
            ...(Platform.OS === 'web' ? ({ backgroundClip: 'padding-box', backgroundOrigin: 'padding-box' } as object) : null),
            alignItems: 'center',
            justifyContent: 'center',
          }}>
          {busy ? <ActivityIndicator size="small" color={colors.onAmber} /> : <Icon name="camera" size={15} color={colors.onAmber} />}
        </View>
      </Pressable>
      {!!user?.avatarUrl && !busy && (
        <Pressable onPress={() => run(() => setAvatar(null))} hitSlop={6}>
          <T variant="label" color={colors.textMuted}>
            {t('Remove photo')}
          </T>
        </Pressable>
      )}
      {!!error && (
        <T variant="bodySm" color={colors.danger}>
          {error}
        </T>
      )}
    </View>
  );
}

/** Row that opens the user's own "Saved Messages" conversation. */
function SavedMessagesRow() {
  const wide = useIsWide();
  const open = async () => {
    const id = await chatStore.openSavedMessages().catch(() => null);
    if (!id) return;
    if (wide) router.navigate({ pathname: '/', params: { c: id } });
    else router.push(`/chat/${id}`);
  };
  return (
    <Pressable
      onPress={open}
      accessibilityRole="button"
      style={({ hovered }: any) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        padding: 16,
        borderRadius: radius.lg,
        borderWidth: 1,
        borderColor: colors.surfaceHigh,
        backgroundColor: hovered ? colors.surfaceHigh : colors.surface,
        ...material('card'),
      })}>
      <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: colors.amberTint, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="bookmark" size={17} color={colors.amberText} />
      </View>
      <T variant="labelLg" style={{ flex: 1 }}>
        {t('Saved Messages')}
      </T>
      <Icon name="chevron-right" size={18} color={colors.textMuted} />
    </Pressable>
  );
}

function ProfileBody() {
  const { user, updateProfile } = useAuth();
  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [username, setUsername] = useState(user?.username ?? '');
  const [title, setTitle] = useState(user?.title ?? '');
  const [bio, setBio] = useState(user?.bio ?? '');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  useFocusEffect(
    useCallback(() => {
      return () => setMessage(null);
    }, []),
  );

  useEffect(() => {
    if (!message?.ok) return;
    const id = setTimeout(() => setMessage(null), 3500);
    return () => clearTimeout(id);
  }, [message]);

  const clearSaved = () => {
    if (message?.ok) setMessage(null);
  };

  const usernameChanged = username !== user?.username;
  const usernameError = usernameChanged && !USERNAME_RE.test(username) ? t('3–24 letters, numbers, _ or .') : null;
  const dirty = displayName !== user?.displayName || usernameChanged || title !== user?.title || bio !== user?.bio;

  const save = async () => {
    if (!displayName.trim()) return setMessage({ text: t('Name cannot be empty'), ok: false });
    if (usernameError) return setMessage({ text: t('Pick a valid username'), ok: false });
    // A new username is also the new sign-in name: say so before it changes.
    if (
      usernameChanged &&
      !(await confirm(
        t('Change username'),
        t('From now on you sign in with @{username}. The old username will no longer work.', { username }),
        t('Change'),
        t('Cancel'),
      ))
    )
      return;
    setSaving(true);
    setMessage(null);
    try {
      await updateProfile({ displayName: displayName.trim(), title: title.trim(), ...(bio !== user?.bio ? { bio: bio.trim() } : {}), ...(usernameChanged ? { username } : {}) });
      setMessage({ text: t('Profile saved'), ok: true });
    } catch (e: any) {
      setMessage({ text: e.message, ok: false });
    } finally {
      setSaving(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 20, paddingBottom: 24 + tabBarRoom(), maxWidth: 720, width: '100%', alignSelf: 'center' }}>
      <Card style={{ alignItems: 'center', gap: 6, paddingVertical: 28, borderRadius: radius.xl }}>
        <ProfilePhoto />
        <T variant="headline" style={{ marginTop: 10, fontSize: 26 }}>
          {user?.displayName}
        </T>
        <T variant="labelLg" color={colors.amberText}>
          @{user?.username}
        </T>
        {!!user?.title && (
          <View style={{ backgroundColor: colors.surfaceHigh, borderRadius: radius.pill, paddingHorizontal: 14, paddingVertical: 5, marginTop: 4 }}>
            <T variant="labelLg">{user.title}</T>
          </View>
        )}
      </Card>

      {/* Right under the profile card, before the form (Flock Issues). */}
      <SavedMessagesRow />

      <SectionLabel>{t('Profile')}</SectionLabel>
      <Card style={{ gap: 18, padding: 20 }}>
        <Field label={t('Display name')} icon="user" value={displayName} onChangeText={(v) => { clearSaved(); setDisplayName(v); }} maxLength={60} />
        <Field
          label={t('Username')}
          icon="at-sign"
          value={username}
          onChangeText={(v) => { clearSaved(); setUsername(v.replace(/^@/, '').trim()); }}
          maxLength={24}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="username"
          error={usernameError}
        />
        <Field label={t('Role / title')} icon="briefcase" placeholder={t('Creative Technologist')} value={title} onChangeText={(v) => { clearSaved(); setTitle(v); }} maxLength={60} />
        {/* Several lines with a counter, like a channel's description (Flock Issues). */}
        <View style={{ gap: 4 }}>
          <Field label={t('Bio')} icon="edit-3" placeholder={t('A few words about you')} value={bio} onChangeText={(v) => { clearSaved(); setBio(v); }} maxLength={BIO_MAX} multiline />
          <T variant="bodySm" color={colors.textDim} style={{ alignSelf: 'flex-end', fontVariant: ['tabular-nums'] }}>
            {`${num(bio.length)} / ${num(BIO_MAX)}`}
          </T>
        </View>
        {message && (
          <T variant="body" color={message.ok ? colors.teal : colors.danger}>
            {message.text}
          </T>
        )}
        <Button title={t('Save changes')} icon="check" onPress={save} loading={saving} disabled={!dirty} />
      </Card>

      <ChangePasswordSection />
    </ScrollView>
  );
}

/** Lets a signed-in user change their password (uses POST /api/me/password). */
function ChangePasswordSection() {
  const { changePassword } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; ok: boolean } | null>(null);
  const nextRef = useRef<TextInputInstance>(null);
  const repeatRef = useRef<TextInputInstance>(null);
  const minLength = useMinPasswordLength();

  useFocusEffect(
    useCallback(() => {
      return () => setStatus(null);
    }, []),
  );

  useEffect(() => {
    if (!status?.ok) return;
    const id = setTimeout(() => setStatus(null), 4000);
    return () => clearTimeout(id);
  }, [status]);

  const submit = async () => {
    if (!current || !next) return setStatus({ text: t('Fill in both passwords'), ok: false });
    if (next !== repeat) return setStatus({ text: t('The new passwords don’t match'), ok: false });
    setBusy(true);
    setStatus(null);
    const min = await minPasswordLength();
    if (next.length < min) {
      setStatus({ text: t('Password must be at least {n} characters', { n: num(min) }), ok: false });
      setBusy(false);
      return;
    }
    try {
      await changePassword(current, next);
      setCurrent('');
      setNext('');
      setRepeat('');
      setStatus({ text: t('Password updated. Other devices were signed out.'), ok: true });
    } catch (e: any) {
      setStatus({ text: e?.message || t('Something went wrong'), ok: false });
    } finally {
      setBusy(false);
    }
  };

  const eye = (
    <Pressable onPress={() => setShow((v) => !v)} hitSlop={8} accessibilityLabel={t('Toggle password visibility')}>
      <Icon name={show ? 'eye-off' : 'eye'} size={18} color={colors.textMuted} />
    </Pressable>
  );

  return (
    <>
      <SectionLabel>{t('Password')}</SectionLabel>
      <Card style={{ gap: 18, padding: 20 }}>
        <Field
          label={t('Current password')}
          icon="key"
          placeholder={t('Enter your password')}
          secureTextEntry={!show}
          autoComplete="current-password"
          textContentType="password"
          value={current}
          onChangeText={(v) => { setStatus(null); setCurrent(v); }}
          returnKeyType="next"
          onSubmitEditing={() => nextRef.current?.focus()}
          right={eye}
        />
        <Field
          ref={nextRef}
          label={t('New password')}
          icon="lock"
          placeholder={t('At least {n} characters', { n: num(minLength) })}
          secureTextEntry={!show}
          autoComplete="new-password"
          textContentType="newPassword"
          value={next}
          onChangeText={(v) => { setStatus(null); setNext(v); }}
          returnKeyType="next"
          onSubmitEditing={() => repeatRef.current?.focus()}
        />
        <Field
          ref={repeatRef}
          label={t('Repeat new password')}
          icon="lock"
          placeholder={t('Repeat your password')}
          secureTextEntry={!show}
          autoComplete="new-password"
          textContentType="newPassword"
          value={repeat}
          onChangeText={(v) => { setStatus(null); setRepeat(v); }}
          returnKeyType="go"
          onSubmitEditing={() => void submit()}
        />
        {status && (
          <T variant="body" color={status.ok ? colors.teal : colors.danger}>
            {status.text}
          </T>
        )}
        <Button title={t('Change password')} icon="shield" onPress={() => void submit()} loading={busy} disabled={!current || !next || !repeat} />
      </Card>
    </>
  );
}

/** Phones: the profile on a page of its own, like a section of Settings: a back arrow and no tab bar (Flock Issues). */
export function ProfilePage() {
  const wide = useIsWide();
  // A phone turned sideways or a widened window has the profile as a page beside the rail.
  useEffect(() => {
    if (wide) router.dismissTo('/profile');
  }, [wide]);
  if (wide) return null;
  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.canvas }}>
      <MobileHeader title={t('Profile')} onBack={() => (router.canGoBack() ? router.back() : router.replace('/settings'))} />
      <ProfileBody />
    </SafeAreaView>
  );
}

export default function ProfileScreen() {
  const wide = useIsWide();
  // Only acts while this hidden tab is the one in view (Redirect waits for the focus).
  if (!wide) return <Redirect href="/settings/profile" />;
  return (
    <View style={{ flex: 1, backgroundColor: colors.canvas }}>
      <PaneBrand style={{ paddingHorizontal: 24 }} />
      <ProfileBody />
    </View>
  );
}
