import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Bunny } from '@/components/bunny';
import { colors, editorial, spacing, type } from '@/theme';

export function usePage() {
  const { width, height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const desktop = width >= 900;
  const landscape = width >= 640 && width > height;
  const padding = width >= 640 ? spacing.xxl : 20;
  return {
    width, height, fontScale, desktop, landscape, insets,
    page: { width: '100%' as const, maxWidth: 1080, alignSelf: 'center' as const,
      paddingLeft: padding + insets.left, paddingRight: padding + insets.right },
  };
}

export function Masthead({ onBack }: { onBack?: () => void }) {
  const { top, left, right } = useSafeAreaInsets();
  return (
    <View style={[styles.masthead, { paddingTop: top, paddingLeft: left, paddingRight: right }]}>
      <View style={styles.mastheadRow}>
        {onBack && (
          <Pressable onPress={onBack} accessibilityRole="button" accessibilityLabel="Back" style={styles.back}>
            <Ionicons name="arrow-back" color={colors.mastheadText} size={23} />
          </Pressable>
        )}
        <Text style={styles.wordmark} accessibilityRole="header">StepSync</Text>
      </View>
    </View>
  );
}

export function Cover({ title, variant, compact = false }: {
  title: string;
  variant: 'moonwalk' | 'profile' | 'wave';
  compact?: boolean;
}) {
  const { width } = useWindowDimensions();
  const size = compact ? 65 : variant === 'moonwalk' && width < 640 ? 76 : 106;
  return (
    <View style={[styles.cover, compact && styles.compact, variant === 'profile' && styles.profile]}>
      <Text accessibilityRole="header" style={[styles.coverTitle, compact && styles.compactTitle]}>{title}</Text>
      <View style={styles.art}>
        <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.dots}>
          {Array.from({ length: 40 }, (_, index) => <View key={index} style={styles.dotCell}><View style={styles.dot} /></View>)}
        </View>
        <Bunny variant={variant} size={size} />
      </View>
    </View>
  );
}

export function Pending({ label, light = false }: { label: string; light?: boolean }) {
  const [stage, setStage] = useState(0);
  useEffect(() => {
    const show = setTimeout(() => setStage(1), 1000);
    const reassure = setTimeout(() => setStage(2), 5000);
    return () => {
      clearTimeout(show);
      clearTimeout(reassure);
    };
  }, []);
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={label} style={styles.pending}>
      {stage > 0 ? <Bunny variant="carrot" size={64} /> : <ActivityIndicator color={light ? colors.onPrimary : colors.primary} />}
      <Text style={[type.bold, light && styles.light]} accessibilityLiveRegion="polite">{label}</Text>
      {stage > 1 && <Text style={[type.body, light && styles.light]} accessibilityLiveRegion="polite">Still working. This can take a little while.</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  masthead: { backgroundColor: colors.masthead, borderBottomColor: colors.primary, borderBottomWidth: 3 },
  mastheadRow: { minHeight: 49, width: '100%', maxWidth: 1080, alignSelf: 'center', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 64 },
  wordmark: { ...type.display, color: colors.mastheadText, fontSize: 32, lineHeight: 38 },
  back: { position: 'absolute', left: spacing.md, width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  cover: { ...editorial, backgroundColor: colors.surfaceAlt, minHeight: 116, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, overflow: 'hidden' },
  compact: { minHeight: 76, paddingVertical: spacing.xs },
  profile: { backgroundColor: colors.periwinkle },
  coverTitle: { ...type.display, flex: 1, fontSize: 44, lineHeight: 46 },
  compactTitle: { fontSize: 32, lineHeight: 36 },
  art: { alignItems: 'center', justifyContent: 'center' },
  dots: { position: 'absolute', right: 0, bottom: 4, width: 80, flexDirection: 'row', flexWrap: 'wrap', opacity: 0.35, transform: [{ rotate: '-9deg' }] },
  dotCell: { width: 8, height: 8, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 2, height: 2, borderRadius: 1, backgroundColor: colors.blue },
  pending: { alignItems: 'center', gap: spacing.xs, padding: spacing.sm },
  light: { color: colors.onPrimary },
});
