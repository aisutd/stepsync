import { useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { Cover, usePage } from '@/components/editorial';
import { PrimaryButton } from '@/components/primary-button';
import { supabase, supabaseConfigured } from '@/lib/supabase';
import { useAuth } from '@/state/auth';
import { colors, spacing, type } from '@/theme';

export default function ProfileScreen() {
  const coverBottom = useRef(260);
  const [mascotShown, setMascotShown] = useState(true);
  const { page, height } = usePage();
  const { session } = useAuth();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function signOut() {
    if (busy) return;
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
    <ScrollView scrollEventThrottle={16} onScroll={({ nativeEvent }) => setMascotShown(nativeEvent.contentOffset.y < coverBottom.current)}>
      <View style={[page, styles.content]}>
        <Text style={styles.title} accessibilityRole="header">Your profile</Text>
        <Cover title={"KEEP IT\nMOVING."} variant="profile" shown={mascotShown} onLayout={({ nativeEvent: { layout } }) => { coverBottom.current = layout.y + layout.height; }} compact={height < 600} />
        <View style={styles.account}>
          <Text selectable={!!session} style={styles.label}>{session ? session.user.email ?? 'Signed in' : 'Guest'}</Text>
          <Text style={styles.guest}>{session ? 'You’re signed in. Your dances and progress are saved to this account.' : 'You’re browsing as a guest.'}</Text>
          {message && <Text accessibilityRole="alert" style={styles.error}>{message}</Text>}
          {supabaseConfigured && session && <PrimaryButton label="Sign out" arrow={false} onPress={signOut} loading={busy} style={styles.button} />}
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { gap: spacing.xl, paddingVertical: 20 },
  title: { ...type.title, fontSize: 42, lineHeight: 50 },
  account: { gap: spacing.sm },
  guest: { ...type.body, color: colors.muted },
  label: type.body,
  error: { ...type.body, color: colors.bad },
  button: { alignSelf: 'flex-start', minWidth: 160, marginTop: spacing.sm },
});
