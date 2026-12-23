import { Link } from 'expo-router';
import { useRef, useState } from 'react';
import { View, type TextInputInstance } from 'react-native';
import { Pressable } from '@/components/pressable';

import { AuthCard, AuthLayout } from '@/components/auth-layout';
import { ServerField, useServerField } from '@/components/server-field';
import { Button, Field, Icon, T } from '@/components/ui';
import { isInstalledApp } from '@/lib/config';
import { useAuth } from '@/state/auth';
import { colors } from '@/theme';
import { t } from '@/lib/i18n';

export default function LoginScreen() {
  const { login } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const server = useServerField();
  const passwordRef = useRef<TextInputInstance>(null);

  const submit = async () => {
    if (!username.trim() || !password) return setError(t('Enter your username and password'));
    setBusy(true);
    setError(null);
    try {
      if (isInstalledApp) await server.apply();
      await login(username, password);
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <AuthLayout title={t('Welcome back to Flock')} subtitle={t('Sign in to pick up right where you left off')}>
      <AuthCard badge={t('FAST LOGIN')}>
        {isInstalledApp && <ServerField field={server} />}
        <Field
          label={t('Username')}
          icon="at-sign"
          placeholder={t('your.username')}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="username"
          textContentType="username"
          value={username}
          onChangeText={setUsername}
          returnKeyType="next"
          onSubmitEditing={() => passwordRef.current?.focus()}
        />
        <Field
          ref={passwordRef}
          label={t('Password')}
          icon="lock"
          placeholder={t('Enter your password')}
          secureTextEntry={!showPassword}
          autoComplete="current-password"
          textContentType="password"
          value={password}
          onChangeText={setPassword}
          returnKeyType="go"
          onSubmitEditing={submit}
          error={error}
          right={
            <Pressable onPress={() => setShowPassword((v) => !v)} hitSlop={8} accessibilityLabel={t('Toggle password visibility')}>
              <Icon name={showPassword ? 'eye-off' : 'eye'} size={18} color={colors.textMuted} />
            </Pressable>
          }
        />
        <Button title={t('Continue')} iconRight="arrow-right" size="lg" onPress={submit} loading={busy} />
      </AuthCard>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
        <View style={{ flex: 1, height: 1, backgroundColor: colors.surfaceHigh }} />
        <T variant="overline" color={colors.textMuted}>
          {t('NEW TO FLOCK?')}
        </T>
        <View style={{ flex: 1, height: 1, backgroundColor: colors.surfaceHigh }} />
      </View>

      <Link href="/register" asChild>
        <Button title={t('Create an account')} icon="user-plus" variant="ghost" size="lg" />
      </Link>
    </AuthLayout>
  );
}
