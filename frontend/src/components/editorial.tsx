import { StatusBar } from 'expo-status-bar';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Svg, { Circle, Defs, Pattern, Rect } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Bunny } from '@/components/bunny';
import { colors, editorial, spacing, type } from '@/theme';

export function usePage() {
  const { width, height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const desktop = width >= 900;
  const landscape = width >= 640 && width > height;
  const padding = width >= 900 ? spacing.xxl : 20;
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

export function LessonHeader({ onBack, title = 'StepSync' }: { onBack: () => void; title?: string }) {
  const { page, insets } = usePage();
  return (
    <View style={[page, styles.lessonHeader, { paddingTop: insets.top + 4 }]}>
      <StatusBar style="dark" />
      <Pressable onPress={onBack} accessibilityRole="button" style={styles.lessonBack}>
        <Ionicons name="chevron-back" color={colors.primary} size={16} />
        <Text style={styles.backLabel}>Back</Text>
      </Pressable>
      <Text style={title === 'StepSync' ? styles.lessonMark : styles.lessonContext}>{title}</Text>
    </View>
  );
}

export function Cover({ title, variant, compact = false }: {
  title: string;
  variant: 'moonwalk' | 'profile' | 'wave' | 'auth';
  compact?: boolean;
}) {
  const size = variant === 'auth' ? 76 : variant === 'wave' ? 86 : compact ? 64 : variant === 'profile' ? 116 : 88;
  return (
    <View style={[styles.cover, compact && styles.compact, variant === 'wave' && styles.importCover, variant === 'profile' && !compact && styles.profile]}>
      {(variant === 'profile' || variant === 'moonwalk') && (
        <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
          <Svg width="100%" height="100%">
            <Defs><Pattern id="tone" width={7} height={7} patternUnits="userSpaceOnUse"><Circle cx={2} cy={2} r={0.65} fill={colors.muted} opacity={0.24} /></Pattern></Defs>
            <Rect width="100%" height="100%" fill="url(#tone)" />
          </Svg>
        </View>
      )}
      <Text accessibilityRole="header" style={[styles.coverTitle, compact && styles.compactTitle, variant === 'profile' && styles.profileTitle, variant === 'auth' && styles.authTitle]}>{title}</Text>
      <View style={styles.art}>
        <Bunny variant={variant === 'auth' ? 'wave' : variant} size={size} />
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
  mastheadRow: { minHeight: 54, width: '100%', maxWidth: 1080, alignSelf: 'center', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 64 },
  wordmark: { ...type.display, color: colors.mastheadText, fontSize: 36, lineHeight: 42 },
  back: { position: 'absolute', left: spacing.md, width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  cover: { ...editorial, backgroundColor: colors.surface, minHeight: 117, paddingHorizontal: 20, paddingVertical: spacing.sm, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, overflow: 'hidden' },
  compact: { minHeight: 80, paddingVertical: spacing.xs },
  importCover: { minHeight: 116, paddingHorizontal: 14 },
  profile: { minHeight: 156 },
  authTitle: { color: colors.primary, fontSize: 36, lineHeight: 42 },
  profileTitle: { fontSize: 40, lineHeight: 46 },
  coverTitle: { ...type.display, flex: 1, fontSize: 44, lineHeight: 46 },
  compactTitle: { fontSize: 32, lineHeight: 36 },
  art: { alignItems: 'center', justifyContent: 'center' },
  lessonHeader: { minHeight: 56, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.md, paddingBottom: 4 },
  lessonBack: { ...editorial, borderRadius: 18, borderTopRightRadius: 18, borderBottomRightRadius: 18, borderBottomLeftRadius: 18, backgroundColor: colors.surface, minHeight: 48, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center' },
  backLabel: { ...type.bold, color: colors.primary },
  lessonMark: type.section,
  lessonContext: { ...type.bold, flexShrink: 1, textAlign: 'right' },
  pending: { alignItems: 'center', gap: spacing.xs, padding: spacing.sm },
  light: { color: colors.onPrimary },
});
