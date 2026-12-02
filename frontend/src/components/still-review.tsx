import { useMemo, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { StepPracticeResult } from '@/api/types';
import { FindingCard, FindingList } from '@/components/review-findings';
import { initialMode, reviewFindings, type ReviewMode } from '@/lib/review-sync';
import { colors, ink, spacing, type } from '@/theme';

type VisualIssue = NonNullable<StepPracticeResult['visualIssues']>[number] & { annotationId?: string };

/**
 * Review without both videos: the same individually selectable findings as the player (Motion and
 * Timing, chronological rows, one card), then section guidance. A still pair is shown as evidence
 * for a finding only when the backend says which annotation it belongs to; the current stills
 * describe a whole section, so they are labelled as section guidance.
 */
export function StillReview({ result }: { result: Pick<StepPracticeResult, 'annotations' | 'coachingCues' | 'steps' | 'visualIssues' | 'timing' | 'poseTracks'> }) {
  const findings = useMemo(() => reviewFindings(result.annotations), [result.annotations]);
  const [mode, setMode] = useState<ReviewMode>(() => initialMode(findings));
  const shown = mode === 'motion' ? findings.motion : findings.timing;
  const [selectedId, setSelectedId] = useState<string | null>(() => (initialMode(findings) === 'motion' ? findings.motion : findings.timing)[0]?.id ?? null);
  const selected = shown.find((f) => f.id === selectedId) ?? null;
  const issues = [...(result.visualIssues ?? [])].sort((a, b) => a.practiceTime - b.practiceTime) as VisualIssue[];
  const linked = selected ? issues.filter((i) => i.annotationId === selected.id) : [];
  const sectionStills = issues.filter((i) => !i.annotationId);
  const [stillIndex, setStillIndex] = useState(0);
  const still = sectionStills[Math.min(stillIndex, sectionStills.length - 1)];
  const sectionFor = (id: string) => result.steps.find((s) => s.id === id);
  const weak = result.steps.filter((s) => s.feedback && s.score <= 80).slice(0, 3);
  const trackingMissing = !result.poseTracks || (!result.poseTracks.recording.frames.length && !result.poseTracks.tutorial.frames.length);
  const at = (seconds: number) => `${seconds.toFixed(1)}s`;

  function changeMode(next: ReviewMode) {
    setMode(next);
    setSelectedId((next === 'motion' ? findings.motion : findings.timing)[0]?.id ?? null);
  }

  return (
    <View testID="still-review" style={styles.section}>
      <View style={styles.tabs} accessibilityRole="tablist">
        {(['motion', 'timing'] as const).map((kind) => {
          const count = findings[kind].length;
          const label = kind === 'motion' ? 'Motion' : 'Timing';
          return (
            <Pressable key={kind} onPress={() => changeMode(kind)} accessibilityRole="tab" accessibilityState={{ selected: mode === kind }}
              accessibilityLabel={`${label}, ${count === 0 ? 'no' : count} finding${count === 1 ? '' : 's'}`}
              style={[styles.tab, mode === kind && styles.tabOn]}>
              <Text style={type.body}>{label} ({count})</Text>
            </Pressable>
          );
        })}
      </View>

      {shown.length > 0 ? (
        <>
          <FindingList testID="still-finding-list" findings={shown} selectedId={selectedId} onSelect={(f) => setSelectedId(f.id)} />
          {selected && <FindingCard finding={selected} cues={result.coachingCues} />}
          {linked.map((issue) => (
            <View key={issue.id} style={styles.section}>
              <Image source={{ uri: issue.referenceImage }} style={styles.still} resizeMode="contain" accessible accessibilityLabel={`Tutorial at ${at(issue.referenceTime)}`} />
              <Image source={{ uri: issue.practiceImage }} style={styles.still} resizeMode="contain" accessible accessibilityLabel={`Your recording at ${at(issue.practiceTime)}`} />
            </View>
          ))}
        </>
      ) : (
        <Text testID="still-empty" style={type.caption}>
          {mode === 'timing' && result.timing && result.timing.status !== 'ok'
            ? `Timing couldn't be measured for this take${result.timing.reason ? `: ${result.timing.reason}` : '.'}`
            : result.annotations === undefined
              ? 'This result has no measured findings to list.'
              : `No ${mode} differences were detected.`}
        </Text>
      )}
      {trackingMissing && <Text style={type.caption}>Pose tracking isn't available for this review, so no skeleton can be drawn.</Text>}

      {(still || (!findings.all.length && weak.length > 0)) && (
        <View testID="section-guidance" style={styles.section}>
          <Text accessibilityRole="header" style={type.bold}>Section guidance</Text>
          <Text style={type.caption}>These describe a whole section of the step, not one finding.</Text>
          {still && (
            <>
              <Image source={{ uri: still.referenceImage }} style={styles.still} resizeMode="contain" accessible
                accessibilityLabel={`Section guidance: tutorial at ${at(still.referenceTime)}`} />
              <Text style={type.label}>Tutorial · {at(still.referenceTime)}</Text>
              <Image source={{ uri: still.practiceImage }} style={styles.still} resizeMode="contain" accessible
                accessibilityLabel={`Section guidance: your recording at ${at(still.practiceTime)}`} />
              <Text style={type.label}>Your recording · {at(still.practiceTime)}</Text>
              {sectionFor(still.id)?.feedback && <Text style={type.body}>{sectionFor(still.id)!.label}: {sectionFor(still.id)!.feedback}</Text>}
              {sectionStills.length > 1 && (
                <ScrollView horizontal contentContainerStyle={styles.marks}>
                  {sectionStills.map((item, position) => (
                    <Pressable key={item.id} onPress={() => setStillIndex(position)} accessibilityRole="button"
                      accessibilityLabel={`Section still at recording ${at(item.practiceTime)}`}
                      accessibilityState={{ selected: item === still }} style={[styles.mark, item === still && styles.markOn]}>
                      <Text style={type.label}>{at(item.practiceTime)}</Text>
                    </Pressable>
                  ))}
                </ScrollView>
              )}
            </>
          )}
          {!findings.all.length && weak.map((s) => (
            <Text key={s.id} style={type.body}>{s.label} · {at(s.start)}–{at(s.end)} · {s.feedback}</Text>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.md },
  tabs: { flexDirection: 'row', gap: spacing.sm },
  tab: { flex: 1, minHeight: 44, borderRadius: 22, borderWidth: 2, borderColor: colors.text, alignItems: 'center', justifyContent: 'center' },
  tabOn: { backgroundColor: colors.lime },
  still: { width: '100%', height: 180, backgroundColor: colors.media },
  marks: { flexDirection: 'row', gap: spacing.sm },
  mark: { ...ink, minHeight: 48, paddingHorizontal: spacing.md, justifyContent: 'center', backgroundColor: colors.surface },
  markOn: { backgroundColor: colors.lime },
});
