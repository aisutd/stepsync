import { useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Bunny } from '@/components/bunny';
import { colors, spacing, type } from '@/theme';

type Props = {
  label: string;
  reassurance?: string;
  immediate?: boolean;
  fill?: boolean;
  overlay?: boolean;
  startedAt?: number;
  startup?: boolean;
};

export function Pending(props: Props) {
  return props.startup ? <LoadingSurface {...props} /> : <FocusedPending {...props} />;
}

function FocusedPending(props: Props) {
  return useIsFocused() ? <LoadingSurface {...props} /> : null;
}

function LoadingSurface({ label, reassurance, immediate, fill, overlay, startedAt, startup }: Props) {
  const [mountedAt] = useState(Date.now);
  const start = startedAt ?? mountedAt;
  const [now, setNow] = useState(Date.now);
  const age = Math.max(0, now - start);
  useEffect(() => {
    setNow(Date.now());
    const show = setTimeout(() => setNow(Math.max(Date.now(), start + 1000)), Math.max(0, start + 1000 - Date.now()));
    const reassure = setTimeout(() => setNow(Math.max(Date.now(), start + 5000)), Math.max(0, start + 5000 - Date.now()));
    return () => {
      clearTimeout(show);
      clearTimeout(reassure);
    };
  }, [start]);

  const show = immediate || age >= 1000;
  return (
    <View pointerEvents={overlay && !show ? 'none' : 'auto'}
      style={[styles.wait, fill && styles.fill, overlay && styles.overlay, show && styles.surface]}
      accessibilityRole="progressbar" accessibilityState={{ busy: true }} accessibilityLabel={label}
      accessibilityLiveRegion="polite">
      {show && (
        <>
          <Bunny variant="carrot" size={fill || overlay ? 100 : 64} focused={startup ? true : undefined} />
          <Text style={styles.label}>{label}</Text>
          {age >= 5000 && reassurance && <Text style={styles.reassurance}>{reassurance}</Text>}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wait: { justifyContent: 'center', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg },
  fill: { flex: 1, width: '100%' },
  overlay: { ...StyleSheet.absoluteFill, zIndex: 2 },
  surface: { backgroundColor: colors.background },
  label: { ...type.bold, textAlign: 'center' },
  reassurance: { ...type.body, color: colors.muted, textAlign: 'center', maxWidth: 340 },
});
