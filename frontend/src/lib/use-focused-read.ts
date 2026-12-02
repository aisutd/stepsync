import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';

export function useFocusedRead<T>(
  read: (signal: AbortSignal) => Promise<T>,
  enabled = true,
  onValue?: (value: T) => void,
) {
  const active = useRef(false);
  const latest = useRef<AbortController | null>(null);
  const receive = useRef(onValue);
  receive.current = onValue;
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!enabled || !active.current) return;
    latest.current?.abort();
    const request = new AbortController();
    latest.current = request;
    setStartedAt(Date.now());
    setError(null);
    try {
      const value = await read(request.signal);
      if (latest.current === request) receive.current?.(value);
    } catch (cause) {
      if (latest.current === request) setError(cause instanceof Error ? cause.message : 'Could not load. Try again.');
    } finally {
      if (latest.current === request) {
        latest.current = null;
        setStartedAt(null);
      }
    }
  }, [enabled, read]);

  useFocusEffect(useCallback(() => {
    active.current = true;
    void reload();
    return () => {
      active.current = false;
      latest.current?.abort();
      latest.current = null;
      setStartedAt(null);
    };
  }, [reload]));

  return { reload, error, startedAt, loading: startedAt !== null };
}
