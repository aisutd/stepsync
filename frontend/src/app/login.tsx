import { StatusBar } from 'expo-status-bar';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useRef, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Cover, Pending } from '@/components/editorial';
import { PrimaryButton } from '@/components/primary-button';
import { supabase } from '@/lib/supabase';
import { setRememberMe } from '@/state/auth';
import { colors, ink, spacing, type } from '@/theme';

type Mode = 'logIn' | 'signUp';

export default function LoginScreen() {
  const insets = useSafeAreaInsets();
  const [mode, setMode] = useState<Mode>('logIn');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [busyStartedAt, setBusyStartedAt] = useState<number>();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const submitting = useRef(false);
  const signingUp = mode === 'signUp';

  async function onSubmit() {
    if (submitting.current) return;
    const trimmed = email.trim();
    setError(null);
    setNotice(null);
    if (!trimmed.includes('@')) return setError('Enter a valid email address.');
    if (password.length < 6) return setError('Password must be at least 6 characters.');

    Keyboard.dismiss();
    submitting.current = true;
    setBusyStartedAt(Date.now());
    setBusy(true);
    try {
      await setRememberMe(remember);
      if (signingUp) {
        const { data, error } = await supabase.auth.signUp({ email: trimmed, password });
        if (error) throw error;
        // With email confirmation on (the Supabase default) there is no session yet.
        if (!data.session) {
          setNotice(`Check ${trimmed} for a confirmation link, then log in here.`);
          setMode('logIn');
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email: trimmed, password });
        if (error) throw error;
      }
      // On success the auth listener updates the session and the app leaves this screen.
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function switchMode() {
    setMode(signingUp ? 'logIn' : 'signUp');
    setError(null);
    setNotice(null);
  }

  return (
    <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <StatusBar style="dark" />
      <ScrollView
        contentContainerStyle={[styles.container, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 24 }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <Cover title="StepSync" variant="auth" compact />
        <Text accessibilityRole="header" style={type.title}>{signingUp ? 'Create your account' : 'Log in'}</Text>

        <Field
          value={email}
          onChangeText={setEmail}
          placeholder="Email"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          keyboardType="email-address"
          textContentType="emailAddress"
          returnKeyType="next"
        />
        <Field
          value={password}
          onChangeText={setPassword}
          placeholder="Password"
          secureTextEntry={!showPassword}
          autoCapitalize="none"
          autoComplete={signingUp ? 'new-password' : 'current-password'}
          textContentType={signingUp ? 'newPassword' : 'password'}
          returnKeyType="go"
          onSubmitEditing={onSubmit}
          trailing={
            <Pressable
              onPress={() => setShowPassword((s) => !s)}
              style={styles.visibility}
              accessibilityRole="button"
              accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
            >
              <Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={20} color={colors.muted} />
            </Pressable>
          }
        />

        {!signingUp && (
          <View style={styles.options}>
            <Pressable onPress={() => setRemember((r) => !r)} accessibilityRole="checkbox" accessibilityState={{ checked: remember }} style={styles.remember}>
              <Ionicons name={remember ? 'checkbox' : 'square-outline'} size={18} color={colors.text} />
              <Text style={styles.optionText}>Remember me</Text>
            </Pressable>
          </View>
        )}

        {error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
        {notice && <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>}

        <PrimaryButton label={signingUp ? 'Create account' : 'Log in'} onPress={onSubmit} disabled={busy} arrow={false} />

        <Text style={styles.modeHint}>{signingUp ? 'Already have an account?' : 'Don’t have an account?'}</Text>
        <PrimaryButton
          variant="outline"
          label={signingUp ? 'Log in' : 'Create account'}
          onPress={switchMode}
          disabled={busy}
          arrow={false}
        />
      </ScrollView>
      {busy && <Pending size={96} startedAt={busyStartedAt} label={signingUp ? 'Creating your account…' : 'Signing in…'}
        long="Getting your dance space ready. Just a moment…" />}
    </KeyboardAvoidingView>
  );
}

function Field({ trailing, ...input }: TextInputProps & { trailing?: React.ReactNode }) {
  return (
    <View style={styles.fieldGroup}>
      <Text style={type.label}>{input.placeholder}</Text>
      <View style={styles.field}>
        <TextInput {...input} accessibilityLabel={input.placeholder} placeholderTextColor={colors.muted} style={styles.input} />
        {trailing}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.background },
  container: { flexGrow: 1, alignSelf: 'center', width: '100%', maxWidth: 480, paddingHorizontal: 20, gap: spacing.md },
  fieldGroup: { gap: spacing.xs },
  field: { ...ink, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 56, paddingHorizontal: spacing.md, backgroundColor: colors.surface },
  input: { ...type.body, flex: 1, minWidth: 0, minHeight: 52 },
  visibility: { minHeight: 48, minWidth: 48, alignItems: 'center', justifyContent: 'center' },
  options: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' },
  remember: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minHeight: 48 },
  optionText: type.bold,
  error: { ...type.body, color: colors.bad },
  notice: { ...type.body, color: colors.good },
  modeHint: { ...type.body, color: colors.muted },
});
