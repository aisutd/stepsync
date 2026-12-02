import { useFocusedRead } from '@/lib/use-focused-read';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import { getDance, savedVideoUrl } from '@/api/client';
import type { DanceDetail } from '@/api/types';
import { LessonHeader, Pending } from '@/components/editorial';
import { PrimaryButton } from '@/components/primary-button';
import { StepClip } from '@/components/step-clip';
import { sceneMediaStyle, StepScene, type SceneTile } from '@/components/step-scene';
import { danceThumbnail, formatClock, formatStepLength, stepFocus, stepPace, stepStatus } from '@/lib/dance';
import { useSession } from '@/state/session';
import { lessonColors as palette, type } from '@/theme';

/**
 * The step scene for a saved dance (Kaitlyn's design). Steps unlock in order: a step is mastered with a
 * practice score over 80, which unlocks the next one. Practice Now practices the selected step, which
 * starts on the current step (the first one not mastered); tap a mastered step to practice it again.
 */
export default function DanceStepsScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [loadedDance, setDance] = useState<DanceDetail | null>(null);
  const dance = loadedDance?.id === id ? loadedDance : null;
  const [selected, setSelected] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  // Browsers only autoplay muted video, so the web starts muted; tap the speaker for sound.
  const [muted, setMuted] = useState(Platform.OS === 'web');
  const lastCurrent = useRef<{ id: string; step: number } | null>(null);
  const { tutorialMirrored } = useSession();

  // Reload whenever the screen comes back into view, so a step mastered in practice shows up.
  const read = useCallback((signal: AbortSignal) => getDance(id, signal), [id]);
  const { reload: load, error, startedAt } = useFocusedRead(read, !!id, (next) => {
    setNotice(null);
    setDance(next);
    const last = Math.max(0, next.steps.length - 1);
    const current = Math.min(next.progress.current_step, last);
    const previous = lastCurrent.current?.id === next.id ? lastCurrent.current.step : null;
    lastCurrent.current = { id: next.id, step: next.progress.current_step };
    setSelected((sel) => {
      // First load: start on the current step. After mastering the selected step, move on to the new one.
      if (previous === null) return current;
      if (next.progress.current_step > previous && sel === previous) return current;
      return Math.min(sel, last);
    });
  });

  const leave = () => (router.canGoBack() ? router.back() : router.replace('/'));

  if (!dance) {
    return (
      <View style={styles.page}>
        <LessonHeader onBack={leave} />
        <View style={styles.center}>
          {error ? (
            <>
              <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
              <PrimaryButton label="Try again" onPress={load} arrow={false} />
            </>
          ) : (
            <Pending size={96} label="Loading dance steps…" startedAt={startedAt ?? undefined} long="Getting your steps ready. Just a moment…" onCancel={leave} />
          )}
        </View>
      </View>
    );
  }

  const total = dance.steps.length;
  if (total === 0) {
    return (
      <View style={styles.page}>
        <LessonHeader onBack={leave} />
        <View style={styles.center}>
          <Text style={styles.error}>This dance has no steps yet. Upload it again to split it into steps.</Text>
        </View>
      </View>
    );
  }

  const { progress } = dance;
  const step = dance.steps[selected];
  const status = stepStatus(dance, selected);
  const best = step.id ? progress.best_scores[step.id] : undefined;
  const mastered = progress.mastered_step_ids.length;

  // Locked steps can be inspected; only their practice action is disabled.
  function select(index: number) {
    if (!dance) return;
    setNotice(stepStatus(dance, index) === 'locked'
      ? `Step ${index + 1} is locked. Master step ${progress.current_step + 1} first (score over 80).`
      : null);
    setSelected(index);
  }

  const tiles: SceneTile[] = dance.steps.map((s, index) => {
    const state = stepStatus(dance, index);
    return {
      action: stepPace(s).toUpperCase(),
      foot: state === 'locked' ? 'Locked' : stepFocus(s),
      state: index === selected ? 'active' : state === 'mastered' ? 'done' : state === 'current' ? 'current' : 'upcoming',
      locked: state === 'locked',
      accessibilityLabel: `Step ${index + 1}: ${stepPace(s)}, ${stepFocus(s)}, ${
        state === 'mastered' ? 'mastered' : state === 'current' ? 'current step' : 'locked'
      }${index === selected ? ', selected' : ''}`,
    };
  });

  const nextStep = selected + 2 <= total ? `step ${selected + 2}` : 'the end of the dance';
  const tipText = progress.completed && status === 'mastered'
    ? `You've mastered every step${best !== undefined ? `. Best on this one: ${best}` : ''}. Pick any step to practice it again.`
    : status === 'mastered'
      ? `Mastered${best !== undefined ? ` with ${best}` : ''}. Tap Practice this step to practice it again.`
      : status === 'locked'
        ? `Master step ${progress.current_step + 1} first to unlock this one.`
        : best !== undefined
          ? `Best so far: ${best}. Score over 80 to master this step and unlock ${nextStep}.`
          : `Score over 80 to master this step and unlock ${nextStep}. Record just this step.`;
  const compactTip = status === 'locked' ? 'Locked for now.' : status === 'mastered' ? 'Mastered. Practice it any time.' : 'Score over 80 to unlock it.';
  const source = dance.video_available && dance.video_path ? savedVideoUrl(dance.video_path) : null;

  return (
    <StepScene
      testID="dance-steps"
      lessonLabel={`STEP ${selected + 1} OF ${total}`}
      title={dance.title}
      cue={`Step ${selected + 1}: ${formatClock(step.start_ms)} to ${formatClock(step.end_ms)} · ${stepPace(step)} · ${stepFocus(step)}`}
      media={
        <StepClip
          source={source}
          thumbnail={danceThumbnail(dance)}
          startMs={step.start_ms}
          endMs={step.end_ms}
          muted={muted}
          mirrored={tutorialMirrored}
          style={sceneMediaStyle}
        />
      }
      badge={`Step ${selected + 1}, ${formatStepLength(step)}`}
      audio={source ? { muted, onToggle: () => setMuted((m) => !m) } : undefined}
      mirror={!!source}
      travel={{ text: status === 'mastered' ? (best !== undefined ? `Mastered · best ${best}` : 'Mastered')
        : status === 'locked' ? 'Locked' : best !== undefined ? `Current step · best ${best}` : 'Current step' }}
      sectionTitle="Steps"
      sectionMeta={`${mastered}/${total} mastered`}
      tiles={tiles}
      selected={selected}
      onTilePress={select}
      tip={{ label: status === 'mastered' ? 'Mastered' : status === 'locked' ? 'Locked step' : 'To unlock the next step', text: tipText, compact: compactTip }}
      extra={(notice || !dance.video_available) &&
        <View style={styles.extra}>
          {notice && <Text style={styles.notice}>{notice}</Text>}
          {!dance.video_available && (
            <Text style={styles.notice}>
              This video was uploaded through another teammate's backend, so it can't play or be scored here.
            </Text>
          )}
        </View>
      }
      onEdit={dance.mine && dance.video_available ? () => router.push({ pathname: '/dance/[id]/edit', params: { id: dance.id } }) : undefined}
      onBack={leave}
      practiceDisabled={!dance.video_available || !step.id || status === 'locked'}
      onPractice={() =>
        router.push({
          pathname: '/step-recording',
          params: { danceId: dance.id, stepId: step.id ?? '', step: String(selected + 1) },
        })
      }
    />
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: palette.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, padding: 24, backgroundColor: palette.background },
  error: { ...type.body, color: palette.text, fontSize: 14, lineHeight: 20, textAlign: 'center' },
  extra: { gap: 8 },
  notice: { ...type.body, color: palette.secondary, fontSize: 12, lineHeight: 17, textAlign: 'center' },
  link: { ...type.bold, color: palette.accent, fontSize: 13, fontWeight: '600' },
});
