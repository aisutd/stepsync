import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { StyleSheet, Text, View } from 'react-native';

import { Pending } from '@/components/pending';
import { PrimaryButton } from '@/components/primary-button';
import { supabaseConfigured } from '@/lib/supabase';
import { AuthProvider, useAuth } from '@/state/auth';
import { SessionProvider } from '@/state/session';
import { colors, fontFiles, type } from '@/theme';

export default function RootLayout() {
  const [loaded, fontError] = useFonts(fontFiles);
  // Native font initialization: a plain wordmark in the system font, no loader.
  if (!loaded && !fontError) {
    return <View style={styles.launch}><StatusBar style="dark" /><Text accessibilityRole="header" style={styles.launchMark}>StepSync</Text></View>;
  }
  return (
    <AuthProvider>
      <StatusBar style="light" />
      <RootStack />
    </AuthProvider>
  );
}

function RootStack() {
  const { session, loading, restoreError, retryRestore } = useAuth();

  // Reading the saved login on launch; avoids flashing the login screen.
  if (loading) return <View style={styles.fill}>
    <StatusBar style="dark" />
    <Pending startup size={128} label="Loading StepSync…" long="Getting StepSync ready. Just a moment…" />
  </View>;
  if (restoreError) return <View style={[styles.fill, styles.restore]}>
    <StatusBar style="dark" />
    <Text accessibilityRole="alert" style={type.body}>{restoreError}</Text>
    <PrimaryButton label="Try again" onPress={retryRestore} arrow={false} />
  </View>;

  // Without Supabase keys in .env the login gate is skipped, so the app still runs.
  const signedIn = !supabaseConfigured || session !== null;

  return (
    // Keyed by user so recordings, takes and results reset when someone else signs in.
    <SessionProvider key={session?.user.id ?? 'signed-out'} userId={session?.user.id ?? null}>
      <Stack
        screenOptions={{
          animation: 'none',
          headerStyle: { backgroundColor: colors.background },
          headerTintColor: colors.text,
          headerShadowVisible: false,
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        <Stack.Protected guard={signedIn}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="steps" options={{ headerShown: false }} />
          <Stack.Screen name="dance/[id]/index" options={{ headerShown: false }} />
          {/* The timeline drag and the iOS back swipe would compete; Back stays explicit. */}
          <Stack.Screen name="dance/[id]/edit" options={{ headerShown: false, gestureEnabled: false }} />
          <Stack.Screen name="step-recording" options={{ headerShown: false, gestureEnabled: false, fullScreenGestureEnabled: false }} />
          <Stack.Screen
            name="youtube"
            options={{
              headerShown: false,
              presentation: 'transparentModal',
              animation: 'none',
              gestureEnabled: false,
              contentStyle: { backgroundColor: 'transparent' },
            }}
          />
          <Stack.Screen
            name="record"
            options={{ headerShown: false, presentation: 'fullScreenModal', animation: 'none', gestureEnabled: false }}
          />
        </Stack.Protected>

        <Stack.Protected guard={!signedIn}>
          <Stack.Screen name="login" options={{ headerShown: false }} />
        </Stack.Protected>
      </Stack>
    </SessionProvider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.background },
  launch: { flex: 1, backgroundColor: colors.background, alignItems: 'center', justifyContent: 'center' },
  launchMark: { color: colors.text, fontSize: 36, fontWeight: '800', letterSpacing: 0.5 },
  restore: { justifyContent: 'center', padding: 24, gap: 16 },
});
