import { useRouter } from 'expo-router';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { DanceImage } from '@/components/dance-image';
import { Cover, Pending, usePage } from '@/components/editorial';
import { PrimaryButton } from '@/components/primary-button';
import { useDances } from '@/lib/use-dances';
import { colors, editorial, ink, spacing, type } from '@/theme';

export default function HomeScreen() {
  const router = useRouter();
  const { dances, available, error } = useDances();
  const { desktop, landscape, height, width, fontScale, page } = usePage();
  const latest = dances?.find((dance) => dance.mine) ?? dances?.[0];
  const mastered = latest?.steps_completed ?? 0;
  const total = latest?.step_count ?? 0;
  const sideBySide = desktop || landscape;
  const short = height < 740;
  const fixed = !sideBySide && height >= 620 && fontScale <= 1.15;
  const open = () => latest
    ? router.push({ pathname: '/dance/[id]', params: { id: latest.id } })
    : router.push('/steps');

  if (available && dances === null && !error) {
    return <View style={[page, styles.fill, styles.loading]}><Pending label="Loading your dances…" /></View>;
  }

  const content = (
    <View style={[page, styles.content, fixed && styles.fill, short && styles.shortContent]}>
      {(!landscape || height >= 520) && <Cover title="YOUR NEXT MOVE." variant="moonwalk" compact={short || width < 360} />}
      <View style={[styles.lesson, fixed && styles.fill, sideBySide && styles.columns]}>
        <Pressable onPress={open} accessibilityRole="button" accessibilityLabel={latest ? `Open ${latest.title}` : 'Open The Grapevine photo demonstration'}
          style={({ pressed }) => [styles.preview, fixed && styles.flexPreview, sideBySide && styles.columnPreview,
            sideBySide && { minHeight: landscape && height < 520 ? 220 : Math.min(490, height - 298) }, pressed && styles.pressed]}>
          {latest ? <DanceImage dance={latest} /> : (
            <Image source={require('../../../assets/steps/grapevine.png')} style={styles.image} resizeMode="contain" accessible={false} />
          )}
        </Pressable>
        <View style={[styles.details, sideBySide && styles.columnDetails]}>
          <View style={styles.copy}>
            <Text style={type.title} accessibilityRole="header">{latest?.title ?? 'The Grapevine'}</Text>
            <Text style={styles.caption}>
              {latest ? `${mastered} of ${total} ${total === 1 ? 'step' : 'steps'} mastered` : 'Photo demonstration'}
            </Text>
            {latest && total > 0 && (
              <View style={styles.track} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: total, now: Math.min(mastered, total) }}>
                <View style={[styles.progress, { width: `${Math.min(mastered / total, 1) * 100}%` }]} />
              </View>
            )}
          </View>
          <PrimaryButton label={latest ? 'Continue practice' : 'Start sample lesson'} onPress={open} />
          <PrimaryButton label="Add dance" onPress={() => router.push('/youtube?from=home')} variant="lime" arrow={false} />
        </View>
      </View>
    </View>
  );

  return fixed ? content : <ScrollView style={styles.fill}>{content}</ScrollView>;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  loading: { justifyContent: 'center' },
  content: { paddingVertical: spacing.lg, gap: spacing.md },
  shortContent: { paddingVertical: spacing.sm, gap: spacing.sm },
  lesson: { gap: spacing.md },
  columns: { flexDirection: 'row', alignItems: 'stretch', gap: spacing.xl },
  preview: { ...ink, minHeight: 230, overflow: 'hidden', backgroundColor: colors.periwinkle },
  flexPreview: { flex: 1, minHeight: 64 },
  columnPreview: { flex: 1, minWidth: 0 },
  image: { ...StyleSheet.absoluteFill, width: '100%', height: '100%' },
  pressed: { opacity: 0.85 },
  details: { ...editorial, padding: spacing.md, gap: spacing.sm, backgroundColor: colors.surface },
  columnDetails: { width: '36%', justifyContent: 'center', alignSelf: 'stretch', padding: spacing.lg },
  copy: { gap: spacing.xs, paddingBottom: spacing.xs },
  caption: { ...type.bold, color: colors.muted },
  track: { height: 8, backgroundColor: colors.hairline, overflow: 'hidden', borderRadius: 2 },
  progress: { height: '100%', backgroundColor: colors.blue },
});
