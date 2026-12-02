import { useRef, useState } from 'react';
import { useRouter } from 'expo-router';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Bunny } from '@/components/bunny';
import { DanceImage } from '@/components/dance-image';
import { Cover, Pending, usePage } from '@/components/editorial';
import { PrimaryButton } from '@/components/primary-button';
import { useDances } from '@/lib/use-dances';
import { colors, editorial, spacing, type } from '@/theme';

export default function HomeScreen() {
  const coverBottom = useRef(160);
  const [mascotShown, setMascotShown] = useState(true);
  const router = useRouter();
  const { dances, available, error, startedAt } = useDances();
  const { desktop, landscape, height, width, fontScale, page } = usePage();
  const latest = dances?.find((dance) => dance.mine) ?? dances?.[0];
  const mastered = latest?.steps_completed ?? 0;
  const total = latest?.step_count ?? 0;
  const sideBySide = desktop || landscape;
  const short = height < 740;
  const fixed = !sideBySide && height >= 550 && fontScale <= 1.15;
  const open = () => latest
    ? router.push({ pathname: '/dance/[id]', params: { id: latest.id } })
    : router.push('/steps');

  if (available && dances === null && !error) {
    return <View style={[page, styles.fill, styles.loading]}><Pending fill label="Loading your dances…" startedAt={startedAt ?? undefined} reassurance="StepSync is still checking for saved dances." /></View>;
  }

  const content = (
    <View style={[page, styles.content, fixed && styles.fill, short && styles.shortContent, landscape && styles.landscapeContent]}>
      {(!landscape || height >= 520) && <Cover title={"YOUR NEXT\nMOVE."} variant="moonwalk" shown={mascotShown} onLayout={({ nativeEvent: { layout } }) => { coverBottom.current = layout.y + layout.height; }} compact={short || width < 360} />}
      <View style={[styles.lesson, fixed && styles.fill, sideBySide && styles.columns]}>
        <Pressable onPress={open} accessibilityRole="button" accessibilityLabel={latest ? `Open ${latest.title}` : 'Open The Grapevine photo demonstration'}
          style={({ pressed }) => [styles.preview, fixed && styles.flexPreview, sideBySide && styles.columnPreview,
            sideBySide && { minHeight: landscape && height < 520 ? Math.max(180, height - 141) : Math.min(490, height - 298) }, pressed && styles.pressed]}>
          {latest ? <DanceImage dance={latest} /> : (
            <Image source={require('../../../assets/steps/grapevine.png')} style={styles.image} resizeMode="contain" accessible={false} />
          )}
        </Pressable>
        <View style={[styles.details, sideBySide && styles.columnDetails]}>
          <View style={[styles.copy, landscape && styles.landscapeCopy]}>
            {landscape && <View style={styles.landscapeBunny}><Bunny variant="moonwalk" size={44} laneWidth={72} shown={mascotShown} /></View>}
            <Text style={type.section} accessibilityRole="header">{latest?.title ?? 'The Grapevine'}</Text>
            <Text style={styles.caption}>
              {latest ? `${mastered} of ${total} ${total === 1 ? 'step' : 'steps'} mastered` : 'Sample lesson · photo demonstration'}
            </Text>
            {latest && total > 0 && (
              <View style={styles.track} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: total, now: Math.min(mastered, total) }}>
                <View style={[styles.progress, { width: `${Math.min(mastered / total, 1) * 100}%` }]} />
              </View>
            )}
          </View>
          <PrimaryButton label={latest ? 'Continue practice' : 'Start sample lesson'} onPress={open} arrow={false} style={styles.action} />
          <PrimaryButton label="Add dance" onPress={() => router.push('/youtube?from=home')} variant="lime" arrow={false} style={styles.action} />
        </View>
      </View>
    </View>
  );

  return fixed ? content : <ScrollView style={styles.fill} scrollEventThrottle={16}
    onScroll={({ nativeEvent }) => setMascotShown(nativeEvent.contentOffset.y < coverBottom.current)}>
    {content}
  </ScrollView>;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  loading: { justifyContent: 'center' },
  content: { paddingTop: 20, paddingBottom: 28, gap: spacing.lg },
  shortContent: { paddingTop: 10, paddingBottom: 10, gap: 10 },
  landscapeContent: { paddingTop: 10, paddingBottom: 10 },
  lesson: { gap: spacing.md },
  columns: { flexDirection: 'row', alignItems: 'stretch', gap: spacing.xl },
  preview: { ...editorial, minHeight: 230, overflow: 'hidden', backgroundColor: colors.media },
  flexPreview: { flex: 1, minHeight: 64 },
  columnPreview: { flex: 1, minWidth: 0 },
  image: { ...StyleSheet.absoluteFill, width: '100%', height: '100%' },
  pressed: { opacity: 0.85 },
  details: { gap: spacing.md },
  action: { ...editorial, minHeight: 56 },
  columnDetails: { width: '43%', justifyContent: 'center', alignSelf: 'stretch' },
  copy: { gap: spacing.xs },
  landscapeCopy: { paddingRight: 76 },
  landscapeBunny: { position: 'absolute', right: 0, top: 12 },
  caption: { ...type.body },
  track: { height: 8, backgroundColor: colors.hairline, overflow: 'hidden', borderRadius: 2 },
  progress: { height: '100%', backgroundColor: colors.blue },
});
