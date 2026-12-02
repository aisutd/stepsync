import { useIsFocused } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { Bunny } from '@/components/bunny';
import { colors, ink, spacing, type } from '@/theme';

export const LONG_WAIT = 'Still working. Hang tight for the next round.';
const REVEAL_MS = 1000;
const LONG_MS = 5000;

type Props = {
  /** Main line, ending in "…". */
  label: string;
  /** Shown as soon as the bunny appears (import, evaluation). */
  short?: string;
  /** Replaces `short` five seconds after the operation started. */
  long?: string;
  /** Live secondary status, such as the measured upload percentage. */
  status?: string;
  /** Rendered sprite size, capped at 128. */
  size?: number;
  /** Show at once instead of after one second (Library's first read). */
  immediate?: boolean;
  /** When the operation actually started; the timer keeps running across phases. */
  startedAt?: number;
  /** Rendered outside any route (fonts, session restore). */
  startup?: boolean;
  /** Higher wins when two waits overlap (the camera outranks tutorial buffering). */
  priority?: number;
  /** Offered after a long wait, and on Android's back button, so a stuck wait is never a dead end. */
  onCancel?: () => void;
  cancelLabel?: string;
};

/**
 * The full-screen loading surface: the carrot bunny and Comic Neue copy, centered on the light
 * canvas, covering the masthead, tabs, players and sheets underneath. Quiet for the first second
 * so fast work never flashes. Only one surface shows at a time: the focused route's highest
 * priority wait. Unmount it (or let its route lose focus) to dismiss it.
 */
export function Pending(props: Props) {
  return props.startup ? <Surface {...props} /> : <FocusedPending {...props} />;
}

function FocusedPending(props: Props) {
  return useIsFocused() ? <Surface {...props} /> : null;
}

// --- one surface at a time ----------------------------------------------------------

type Claim = { id: string; priority: number; order: number };
let claims: Claim[] = [];
let order = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const winner = () => claims.reduce<Claim | null>((best, claim) =>
  !best || claim.priority > best.priority || (claim.priority === best.priority && claim.order < best.order) ? claim : best, null)?.id ?? null;

function useClaim(id: string, priority: number) {
  useEffect(() => {
    claims = [...claims.filter((claim) => claim.id !== id), { id, priority, order: order++ }];
    emit();
    return () => {
      claims = claims.filter((claim) => claim.id !== id);
      emit();
    };
  }, [id, priority]);
  return useSyncExternalStore(subscribe, winner, winner) === id;
}

/** Elapsed time of an operation, re-rendering at the reveal and long-wait thresholds. */
export function useWaitAge(startedAt?: number) {
  const [mountedAt] = useState(Date.now);
  const start = startedAt ?? mountedAt;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const timers = [REVEAL_MS, LONG_MS].map((at) =>
      setTimeout(() => setNow(Math.max(Date.now(), start + at)), Math.max(0, start + at - Date.now())));
    return () => timers.forEach(clearTimeout);
  }, [start]);
  return Math.max(0, now - start);
}

function Surface({ label, short, long = LONG_WAIT, status, size = 96, immediate, startedAt, priority = 1, onCancel, cancelLabel = 'Go back' }: Props) {
  const id = useId();
  const first = useClaim(id, priority);
  const age = useWaitAge(startedAt);
  const show = first && (immediate || age >= REVEAL_MS);
  if (!show) return null;
  const isLong = age >= LONG_MS;
  const reassurance = isLong ? long : short;
  const spoken = [label, status, reassurance].filter(Boolean).join('. ');
  return (
    <Modal visible transparent={false} animationType="none" statusBarTranslucent navigationBarTranslucent
      supportedOrientations={['portrait', 'landscape']} onRequestClose={onCancel ?? (() => {})}>
      <StatusBar style="dark" />
      <View style={styles.surface}>
        <View accessible accessibilityRole="progressbar" accessibilityLabel={spoken} accessibilityState={{ busy: true }}
          accessibilityLiveRegion="polite" aria-busy style={styles.group}>
          <Bunny variant="carrot" size={Math.min(128, size)} focused />
          <Text style={styles.label}>{label}</Text>
          {!!status && <Text style={styles.status}>{status}</Text>}
          {!!reassurance && <Text style={styles.reassurance}>{reassurance}</Text>}
        </View>
        {onCancel && isLong && (
          <Pressable onPress={onCancel} accessibilityRole="button" style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}>
            <Text style={type.label}>{cancelLabel}</Text>
          </Pressable>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  surface: { flex: 1, backgroundColor: colors.background, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  group: { alignItems: 'center', gap: spacing.sm },
  label: { ...type.body, textAlign: 'center' },
  status: { ...type.label, fontFamily: 'ComicNeue', textAlign: 'center', fontVariant: ['tabular-nums'] },
  reassurance: { ...type.caption, textAlign: 'center', maxWidth: 280 },
  cancel: { ...ink, marginTop: spacing.xl, minHeight: 48, paddingHorizontal: spacing.lg, justifyContent: 'center', backgroundColor: colors.surface },
  pressed: { opacity: 0.8 },
});
