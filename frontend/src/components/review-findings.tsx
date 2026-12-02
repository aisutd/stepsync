import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { CoachingCue } from '@/api/types';
import { findingCard } from '@/lib/coaching';
import { clockLabel, type Finding } from '@/lib/review-sync';
import { colors, ink, spacing, type } from '@/theme';

const SOURCE_NOTE = {
  gemini: 'Drill chosen by Gemini from the measured correction',
  rules: 'Rules-based drill from the measured correction',
  measured: 'Measured finding',
} as const;

/**
 * Every finding of one category as its own row, in recording order. Each row is a separate button
 * (touch, keyboard, screen reader) with a short label and its original recording time. Rows wrap,
 * so large text on a narrow screen still fits.
 */
export function FindingList({ findings, selectedId, onSelect, testID }: {
  findings: Finding[];
  selectedId: string | null;
  onSelect: (finding: Finding) => void;
  testID?: string;
}) {
  if (!findings.length) return null;
  return (
    <View testID={testID} style={styles.list} accessibilityRole="list">
      {findings.map((f, index) => {
        const on = f.id === selectedId;
        const label = findingCard(f.annotation, undefined).label;
        const time = clockLabel(f.annotation.practiceTime);
        return (
          <Pressable key={f.id} testID={`finding-row-${f.id}`} onPress={() => onSelect(f)} accessibilityRole="button"
            accessibilityState={{ selected: on }}
            accessibilityLabel={`${index + 1} of ${findings.length}: ${label}, recording ${time}, tutorial ${clockLabel(f.annotation.referenceTime)}`}
            style={({ pressed }) => [styles.row, on && styles.rowOn, pressed && styles.pressed]}>
            <Text style={[type.caption, styles.time]}>{time}</Text>
            <Text style={[type.body, styles.rowLabel]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** One finding, said once: label, paired times, measured observation and the fix. */
export function FindingCard({ finding, cues, testID }: { finding: Finding; cues: CoachingCue[] | undefined; testID?: string }) {
  const card = findingCard(finding.annotation, cues);
  const a = finding.annotation;
  return (
    <View testID={testID ?? `finding-card-${finding.id}`} style={styles.card}>
      <Text style={type.bold} accessibilityRole="header">{card.label}</Text>
      <Text style={[type.caption, styles.time]}>Recording {clockLabel(a.practiceTime)} · Tutorial {clockLabel(a.referenceTime)}</Text>
      <Text style={type.body}>{card.observation}</Text>
      {card.fix && card.fix !== card.observation && <Text style={type.body}>{card.fix}</Text>}
      <Text style={[type.caption, styles.source]}>{SOURCE_NOTE[card.source]}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: spacing.xs },
  row: { ...ink, minHeight: 48, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.md,
    rowGap: 2, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, backgroundColor: colors.surface },
  rowOn: { backgroundColor: colors.lime },
  rowLabel: { flexShrink: 1 },
  time: { fontVariant: ['tabular-nums'] },
  pressed: { opacity: 0.8 },
  card: { borderWidth: 2, borderColor: colors.text, backgroundColor: colors.surface, paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md, gap: spacing.sm },
  source: { color: colors.muted },
});
