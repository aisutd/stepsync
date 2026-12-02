import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Masthead, Pending, usePage } from '@/components/editorial';

import { getDance, savedVideoUrl } from '@/api/client';
import type { DanceDetail, DanceStep } from '@/api/types';
import { PrimaryButton } from '@/components/primary-button';
import { StepPlayer } from '@/components/step-player';
import { danceThumbnail, formatClock } from '@/lib/dance';
import { colors, ink, spacing, type } from '@/theme';

/** A saved dance's video and steps, with the step editor for your own dances (from the step scene). */
export default function EditDanceScreen() {
  const router = useRouter();
  const { page, insets } = usePage();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [dance, setDance] = useState<DanceDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setDance(await getDance(id));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load this dance.');
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  const back = () => (router.canGoBack() ? router.back() : router.replace('/'));

  // Practice happens step by step on the dance's step scene.
  function practice() {
    if (!dance) return;
    if (router.canGoBack()) router.back();
    else router.replace({ pathname: '/dance/[id]', params: { id: dance.id } });
  }

  const onStepsSaved = (steps: DanceStep[]) =>
    setDance((current) => (current ? { ...current, steps, step_count: steps.length } : current));

  return (
    <View style={styles.fill}>
      <Masthead onBack={back} />
      <ScrollView style={styles.fill} contentContainerStyle={[page, styles.content, { paddingBottom: insets.bottom + spacing.xl }]}>
        <Text accessibilityRole="header" style={type.title}>Step editor</Text>
        {error ? (
          <View style={styles.center}>
            <Text style={styles.error}>{error}</Text>
            <PrimaryButton label="Try again" onPress={load} arrow={false} />
          </View>
        ) : !dance ? (
          <View style={styles.center}>
            <Pending label="Loading dance…" />
          </View>
        ) : (
          <>
            <Text style={styles.kicker}>{dance.mine ? 'YOUR DANCE' : 'SHARED DANCE'}</Text>
            <Text accessibilityRole="header" style={styles.title} numberOfLines={3}>
              {dance.title}
            </Text>

            <View style={styles.stats}>
              <Stat label="Length" value={formatClock(dance.duration_ms)} />
              <Stat label="Steps" value={String(dance.steps.length)} />
              <Stat label="Visibility" value={dance.is_public ? 'Public' : 'Private'} />
            </View>

            {!dance.video_available && (
              <Text style={styles.note}>
                This video was uploaded through another teammate's backend, so it can't play here. The steps are
                still shown.
              </Text>
            )}

            <StepPlayer
              source={dance.video_available && dance.video_path ? savedVideoUrl(dance.video_path) : null}
              thumbnail={danceThumbnail(dance) ?? ''}
              steps={dance.steps}
              durationMs={dance.duration_ms}
              danceId={dance.mine ? dance.id : null}
              onStepsSaved={onStepsSaved}
            />

            <PrimaryButton label="Back to steps" onPress={practice} />
          </>
        )}
      </ScrollView>
    </View>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.background },
  content: { paddingTop: spacing.lg, gap: spacing.md },
  center: { paddingVertical: 60, alignItems: 'center', gap: 16 },
  error: { ...type.body, color: colors.bad, fontSize: 14, lineHeight: 20, textAlign: 'center' },
  kicker: { ...type.bold, color: colors.accent, fontSize: 11, letterSpacing: 1.5, marginTop: 4 },
  title: type.section,
  stats: { flexDirection: 'row', gap: 10 },
  stat: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
    paddingVertical: 12,
    ...ink,
    backgroundColor: colors.periwinkle,
  },
  statValue: { ...type.bold, color: colors.text, fontSize: 18, },
  statLabel: { ...type.body, color: colors.muted, fontSize: 12 },
  note: { ...type.body, color: colors.muted, fontSize: 13, lineHeight: 19 },
});
