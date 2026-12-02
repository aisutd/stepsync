import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Session } from '@supabase/supabase-js';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

import { supabase, supabaseConfigured } from '@/lib/supabase';

const REMEMBER_KEY = 'stepsync.rememberMe';

/** Saved before signing in; read on the next launch. */
export async function setRememberMe(remember: boolean) {
  try {
    await AsyncStorage.setItem(REMEMBER_KEY, remember ? '1' : '0');
  } catch {
    // Not critical: the default is to stay signed in.
  }
}

type Auth = {
  session: Session | null;
  /** True while the saved session is being read on launch. */
  loading: boolean;
  restoreError: string | null;
  retryRestore: () => void;
};

const AuthContext = createContext<Auth>({ session: null, loading: false, restoreError: null, retryRestore: () => {} });

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(supabaseConfigured);

  const [attempt, setAttempt] = useState(0);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  function retryRestore() {
    setRestoreError(null);
    setLoading(true);
    setAttempt((value) => value + 1);
  }

  useEffect(() => {
    if (!supabaseConfigured) return;
    let active = true;
    let restored = false;
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      setRestoreError('Your session could not be restored in time. Check your connection and try again.');
      setLoading(false);
    }, 20000);
    const { data: subscription } = supabase.auth.onAuthStateChange((_event, next) => {
      if (active && restored) setSession(next);
    });

    void (async () => {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (error) throw error;
        const remember = await AsyncStorage.getItem(REMEMBER_KEY).catch(() => null);
        if (!active || expired) return;
        if (data.session && remember === '0') {
          const { error: signOutError } = await supabase.auth.signOut({ scope: 'local' });
          if (signOutError) throw signOutError;
          if (!active || expired) return;
          setSession(null);
        } else {
          setSession(data.session);
        }
        restored = true;
      } catch {
        if (active && !expired) setRestoreError('Your session could not be restored. Check your connection and try again.');
      } finally {
        clearTimeout(timer);
        if (active && !expired) setLoading(false);
      }
    })();

    return () => {
      active = false;
      clearTimeout(timer);
      subscription.subscription.unsubscribe();
    };
  }, [attempt]);

  return <AuthContext.Provider value={{ session, loading, restoreError, retryRestore }}>{children}</AuthContext.Provider>;
}

export function useAuth(): Auth {
  return useContext(AuthContext);
}
