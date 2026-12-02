import 'react-native-url-polyfill/auto';

import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import { AppState, Platform } from 'react-native';

const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

/** False until both Supabase values are set in frontend/.env. */
export const supabaseConfigured = Boolean(url && key);

// Placeholders keep the app from crashing before .env is filled in;
// nothing calls Supabase while supabaseConfigured is false.
export const supabase = createClient(url || 'https://not-configured.supabase.co', key || 'not-configured', {
  global: {
    async fetch(input, init) {
      const controller = new AbortController();
      const upstream = init?.signal;
      const cancel = () => controller.abort();
      if (upstream?.aborted) cancel();
      upstream?.addEventListener('abort', cancel);
      const timer = setTimeout(cancel, 20000);
      try {
        const response = await fetch(input, { ...init, signal: controller.signal });
        if (response.headers.get('content-type')?.toLowerCase().includes('text/html')) {
          throw new Error('Sign-in reached a web page instead of Supabase. Reopen StepSync from the normal Expo server and try again.');
        }
        return response;
      } finally {
        clearTimeout(timer);
        upstream?.removeEventListener('abort', cancel);
      }
    },
  },
  auth: {
    // Keeps users signed in across app restarts. The browser uses localStorage by default.
    ...(Platform.OS !== 'web' ? { storage: AsyncStorage } : {}),
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});

// Only refresh the login token while the app is open, as Supabase recommends.
if (supabaseConfigured && Platform.OS !== 'web') {
  AppState.addEventListener('change', (state) => {
    if (state === 'active') supabase.auth.startAutoRefresh();
    else supabase.auth.stopAutoRefresh();
  });
}
