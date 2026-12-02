import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { DanceSummary } from '@/api/types';
import { Bunny } from '@/components/bunny';
import { DanceImage } from '@/components/dance-image';
import { Cover, usePage } from '@/components/editorial';
import { PrimaryButton } from '@/components/primary-button';
import { pickHomeLesson, readHomeCache, readRecent, writeHomeCache } from '@/lib/recent';
import { useDances } from '@/lib/use-dances';
import { useSession } from '@/state/session';
import { colors, editorial, spacing, type } from '@/theme';

/**
 * Your next move: the dance (or the sample lesson) you practiced most recently. Home stays usable
 * while the library loads, showing the last lesson it showed or The Grapevine.
 */
export default function HomeScreen() {
  const coverBottom = useRef(160);
  const [mascotShown, setMascotShown] = useState(true);
  const router = useRouter();
  const { userId } = useSession();
  const { dances } = useDances();
  const [recent, setRecent] = useState<string[] | null>(null);
  // undefined: not read yet; null: the sample.
  const [cached, setCached] = useState<DanceSummary | null | undefined>(undefined);
  const { desktop, landscape, height, width, fontScale, page } = usePage();

  useEffect(() => {
    let active = true;
    readHomeCache(userId).then((value) => { if (active) setCached((current) => current === undefined ? value ?? null : current); });
    return () => { active = false; };
  }, [userId]);
  useFocusEffect(useCallback(() => {
    let active = true;
    readRecent(userId).then((value) => { if (active) setRecent(value); });
    return () => { active = false; };
  }, [userId]));

  const resolved = dances !== null && recent !== null;
  const latest = resolved ? pickHomeLesson(recent, dances) : cached ?? null;
  useEffect(() => {
    if (resolved) writeHomeCache(userId, latest);
  }, [resolved, latest, userId]);

  const mastered = latest?.steps_completed ?? 0;
  const total = latest?.step_count ?? 0;
  const sideBySide = desktop || landscape;
  const short = height < 740;
  // A fixed phone layout when it fits; larger text scrolls instead of clipping the actions.
  const fixed = !sideBySide && height >= 550 && fontScale <= 1.15;
  const open = () => latest
    ? router.push({ pathname: '/dance/[id]', params: { id: latest.id } })
    : router.push('/steps');

  const content = (
    <View style={[page, styles.content, fixed && styles.fill, short && styles.shortContent, landscape && styles.landscapeContent]}>
      {(!landscape || height >= 520) && <Cover title={"YOUR NEXT\nMOVE."} variant="moonwalk" shown={mascotShown} onLayout={({ nativeEvent: { layout } }) => { coverBottom.current = layout.y + layout.height; }} compact={short || width < 360} />}
      <View style={[styles.lesson, fixed && styles.fill, sideBySide && styles.columns]}>
        <View accessible accessibilityRole="image" accessibilityLabel={latest ? `${latest.title} thumbnail` : 'The Grapevine photo demonstration'}
          style={[styles.preview, fixed && styles.flexPreview, sideBySide && styles.columnPreview,
            sideBySide && { minHeight: landscape && height < 520 ? Math.max(180, height - 141) : Math.min(490, height - 298) }]}>
          {latest ? <DanceImage dance={latest} /> : (
            <Image source={require('../../../assets/steps/grapevine.png')} style={styles.image} resizeMode="cover" accessible={false} />
          )}
        </View>
        <View style={[styles.details, sideBySide && styles.columnDetails]}>
          <View style={[styles.copy, landscape && styles.landscapeCopy]}>
            {landscape && <View style={styles.landscapeBunny}><Bunny variant="moonwalk" size={44} laneWidth={72} shown={mascotShown} /></View>}
            <Text style={type.section} accessibilityRole="header" numberOfLines={2}>{latest?.title ?? 'The Grapevine'}</Text>
            <Text style={type.body}>
              {latest ? `${mastered} of ${total} ${total === 1 ? 'step' : 'steps'} mastered` : 'Sample lesson · photo demonstration'}
            </Text>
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
  content: { paddingTop: 20, paddingBottom: 20, gap: spacing.lg },
  shortContent: { paddingTop: 12, paddingBottom: 12, gap: spacing.md },
  landscapeContent: { paddingTop: 10, paddingBottom: 10 },
  lesson: { gap: spacing.md },
  columns: { flexDirection: 'row', alignItems: 'stretch', gap: spacing.xl },
  preview: { ...editorial, minHeight: 230, overflow: 'hidden', backgroundColor: colors.media },
  flexPreview: { flex: 1, minHeight: 64 },
  columnPreview: { flex: 1, minWidth: 0 },
  image: { ...StyleSheet.absoluteFill, width: '100%', height: '100%' },
  details: { gap: spacing.md },
  action: { ...editorial, minHeight: 56 },
  columnDetails: { width: '43%', justifyContent: 'center', alignSelf: 'stretch' },
  copy: { gap: spacing.xs },
  landscapeCopy: { paddingRight: 76 },
  landscapeBunny: { position: 'absolute', right: 0, top: 12 },
});
