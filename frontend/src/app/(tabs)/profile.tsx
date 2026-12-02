import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { Cover, usePage } from '@/components/editorial';
import { PrimaryButton } from '@/components/primary-button';
import { supabase, supabaseConfigured } from '@/lib/supabase';
import { useAuth } from '@/state/auth';
import { colors, editorial, spacing, type } from '@/theme';

export default function ProfileScreen() {
  const { page, height } = usePage();
  const { session } = useAuth();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function signOut() {
    setBusy(true);
    setMessage(null);
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not sign out. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView>
      <View style={[page, styles.content]}>
        <Text style={type.title} accessibilityRole="header">Your profile</Text>
        <Cover title="KEEP IT MOVING." variant="profile" compact={height < 600} />
        <View style={styles.account}>
          <Text style={styles.label}>{session ? 'Signed in as' : 'Guest'}</Text>
          {session?.user.email && <Text selectable style={type.body}>{session.user.email}</Text>}
          {message && <Text accessibilityRole="alert" style={styles.error}>{message}</Text>}
          {supabaseConfigured && session && <PrimaryButton label="Sign out" arrow={false} onPress={signOut} loading={busy} style={styles.button} />}
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { gap: spacing.lg, paddingVertical: spacing.xl },
  account: { ...editorial, backgroundColor: colors.surface, padding: spacing.lg, gap: spacing.sm },
  label: { ...type.bold, color: colors.muted },
  error: { ...type.body, color: colors.bad },
  button: { alignSelf: 'flex-start', minWidth: 144 },
});
