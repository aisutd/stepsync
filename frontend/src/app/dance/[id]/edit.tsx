import { useFocusedRead } from '@/lib/use-focused-read';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { LessonHeader, Pending, usePage } from '@/components/editorial';

import { getDance, savedVideoUrl } from '@/api/client';
import type { DanceDetail, DanceStep } from '@/api/types';
import { PrimaryButton } from '@/components/primary-button';
import { StepPlayer } from '@/components/step-player';
import { danceThumbnail } from '@/lib/dance';
import { colors, spacing, type } from '@/theme';

/** The step editor for your own saved dance: video, cut timeline, split, merge, nudge and save. */
export default function EditDanceScreen() {
  const router = useRouter();
  const { page, insets } = usePage();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [loadedDance, setDance] = useState<DanceDetail | null>(null);
  const dance = loadedDance?.id === id ? loadedDance : null;

  const read = useCallback((signal: AbortSignal) => getDance(id, signal), [id]);
  const { reload: load, error, startedAt } = useFocusedRead(read, !!id, setDance);

  const back = () => (router.canGoBack() ? router.back() : router.replace({ pathname: '/dance/[id]', params: { id } }));

  const onStepsSaved = (steps: DanceStep[]) =>
    setDance((current) => (current ? { ...current, steps, step_count: steps.length } : current));

  if (!dance) return (
    <View style={styles.fill}>
      <LessonHeader onBack={back} />
      {error ? (
        <View style={styles.center}>
          <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
          <PrimaryButton label="Try again" onPress={load} arrow={false} />
        </View>
      ) : <Pending size={96} label="Loading the step editor…" startedAt={startedAt ?? undefined} long="Getting the editor ready. Just a moment…" onCancel={back} />}
    </View>
  );

  return (
    <View style={styles.fill}>
      <LessonHeader onBack={back} />
      <ScrollView style={styles.fill} contentContainerStyle={[page, styles.content, { paddingBottom: insets.bottom + spacing.xl }]}>
        <Text accessibilityRole="header" style={type.title} numberOfLines={3}>{dance.title}</Text>
        {!dance.video_available && (
          <Text style={styles.note}>
            This video was uploaded through another teammate's backend, so it can't play here. The steps are still shown.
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
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.background },
  content: { paddingTop: spacing.md, gap: spacing.md },
  center: { paddingVertical: 60, alignItems: 'center', gap: 16 },
  error: { ...type.body, color: colors.bad, fontSize: 14, lineHeight: 20, textAlign: 'center' },
  note: { ...type.body, color: colors.muted, fontSize: 13, lineHeight: 19 },
});
