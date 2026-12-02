import Ionicons from '@expo/vector-icons/Ionicons';
import { useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Bunny } from '@/components/bunny';
import { LessonHeader, usePage } from '@/components/editorial';
import { PrimaryButton } from '@/components/primary-button';
import { colors, ink, spacing, type } from '@/theme';

export type SceneTile = {
  action: string;
  foot: string;
  state: 'done' | 'active' | 'current' | 'upcoming';
  locked?: boolean;
  accessibilityLabel: string;
};

type Props = {
  testID?: string;
  lessonLabel: string;
  progress?: number;
  title: string;
  cue: string;
  media: ReactNode;
  badge: string;
  audio?: { muted: boolean; onToggle: () => void };
  travel?: { text: string; icon?: 'travel' | 'check' | 'lock' | 'target' };
  sectionTitle: string;
  sectionMeta: string;
  tiles: SceneTile[];
  onTilePress?: (index: number) => void;
  tip: { label: string; text: string };
  extra?: ReactNode;
  onBack: () => void;
  onPractice: () => void;
  practiceDisabled?: boolean;
};

export function StepScene(props: Props) {
  const { page, desktop, landscape, height, width, fontScale, insets } = usePage();
  const sideBySide = desktop || landscape;
  const compact = landscape && height < 520;
  const [mirrored, setMirrored] = useState(false);
  const photo = props.progress === undefined;
  const demoHeight = sideBySide
    ? Math.max(180, Math.min(520, height - insets.top - insets.bottom - 150))
    : photo && width >= 360 && height >= 760
      ? Math.min(400, width - 48)
      : Math.max(130, Math.min(244, Math.round(width * (photo ? 0.41 : 0.48))));
  const scroll = props.tiles.length > 4 || fontScale > 1.15;
  const tiles = props.tiles.map((tile, index) => {
    const selected = tile.state === 'active';
    const tileStyle = [styles.count, scroll && styles.scrollCount, selected && styles.selected, tile.state === 'current' && styles.current];
    const state = tile.locked ? 'Locked' : tile.state === 'done' ? 'Mastered' : tile.state === 'current' ? 'Current step' : tile.foot;
    const contents = (
      <>
        <Text style={[styles.number, selected && styles.selectedNumber]}>{index + 1}</Text>
        <Text style={styles.action}>{tile.action}</Text>
        <Text style={styles.foot}>{state}</Text>
      </>
    );
    return props.onTilePress ? (
      <Pressable key={index} onPress={() => props.onTilePress?.(index)}
        accessibilityRole="button" accessibilityState={{ selected, disabled: !!tile.locked }}
        accessibilityLabel={tile.accessibilityLabel} style={tileStyle}>
        {contents}
      </Pressable>
    ) : <View key={index} accessible accessibilityLabel={tile.accessibilityLabel} style={tileStyle}>{contents}</View>;
  });

  return (
    <View style={styles.fill} testID={props.testID}>
      <LessonHeader onBack={props.onBack} />
      <ScrollView style={styles.fill} contentContainerStyle={styles.canvas} keyboardShouldPersistTaps="handled">
        <View style={[page, styles.content, { paddingBottom: Math.max(spacing.md, insets.bottom) }]}>
          <View style={[styles.intro, photo && width >= 360 && height >= 760 && styles.roomyIntro]}>
            <Text style={type.title} accessibilityRole="header">{props.title}</Text>
            <Text style={styles.cue}>{props.cue}</Text>
          </View>
          <View style={[styles.content, sideBySide && styles.columns]}>
            <View style={[styles.mediaColumn, sideBySide && styles.column]}>
              <View style={[styles.demo, { height: demoHeight }]}>
                <View style={[StyleSheet.absoluteFill, mirrored && styles.mirrored]}>{props.media}</View>
                {(props.audio || photo) && <Pressable onPress={props.audio ? props.audio.onToggle : () => setMirrored((value) => !value)}
                  accessibilityRole="button" accessibilityState={props.audio ? undefined : { selected: mirrored }}
                  accessibilityLabel={props.audio ? (props.audio.muted ? 'Turn sound on' : 'Mute sound') : 'Mirror photo'}
                  style={styles.mediaControl}>
                  <Ionicons name={props.audio ? (props.audio.muted ? 'volume-mute' : 'volume-high') : 'swap-horizontal'} size={22} color={colors.text} />
                </Pressable>}
              </View>
              <Text style={styles.meta}>{[props.badge, props.travel?.text].filter(Boolean).join(' — ')}</Text>
            </View>
            <View style={[styles.details, sideBySide && styles.column, compact && styles.compactDetails]}>
              <View style={styles.steps}>
                <View style={styles.headingRow}>
                  <Text style={type.section} accessibilityRole="header">{props.sectionTitle}</Text>
                  <Text style={styles.meta}>{props.sectionMeta || props.lessonLabel}</Text>
                </View>
                {props.progress !== undefined && (
                  <View style={styles.track} accessibilityRole="progressbar" accessibilityLabel="Mastered steps"
                    accessibilityValue={{ min: 0, max: 100, now: Math.round(100 * Math.max(0, Math.min(1, props.progress))) }}>
                    <View style={[styles.progress, { width: `${100 * Math.max(0, Math.min(1, props.progress))}%` }]} />
                  </View>
                )}
                {scroll ? (
                  <ScrollView horizontal contentContainerStyle={styles.counts} keyboardShouldPersistTaps="handled">{tiles}</ScrollView>
                ) : <View style={styles.counts}>{tiles}</View>}
              </View>
              {props.extra}
              <View style={[styles.tip, compact && styles.compactTip]}>
                <View style={styles.tipCopy}>
                  <Text style={styles.tipLabel}>{props.tip.label}</Text>
                  <Text style={type.body}>{props.tip.text}</Text>
                </View>
                <Bunny variant="coaching" still size={compact ? 36 : 56} />
              </View>
              <PrimaryButton label="Practice this step" onPress={props.onPractice} disabled={props.practiceDisabled} arrow={false} />
            </View>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

export const sceneMediaStyle = { ...StyleSheet.absoluteFill, width: '100%', height: '100%' } as const;

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.background },
  canvas: { flexGrow: 1 },
  content: { gap: spacing.sm },
  columns: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.lg },
  demo: { width: '100%', overflow: 'hidden', backgroundColor: colors.media },
  mediaColumn: { gap: spacing.sm },
  column: { flex: 1, minWidth: 0 },
  details: { gap: spacing.md },
  compactDetails: { gap: spacing.xs },
  intro: { gap: spacing.xs, paddingTop: spacing.xs },
  roomyIntro: { gap: spacing.sm, paddingTop: spacing.sm },
  cue: { ...type.body, color: colors.muted },
  mirrored: { transform: [{ scaleX: -1 }] },
  mediaControl: { ...ink, borderRadius: 24, position: 'absolute', top: 12, right: 12, width: 48, height: 48, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.lime },
  meta: { ...type.body, color: colors.muted, fontSize: 12, lineHeight: 16 },
  steps: { gap: spacing.sm },
  headingRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', gap: spacing.xs },
  track: { height: 3, backgroundColor: colors.hairline, overflow: 'hidden' },
  progress: { height: '100%', backgroundColor: colors.blue },
  counts: { flexDirection: 'row', gap: spacing.sm },
  count: { flex: 1, minWidth: 0, minHeight: 88, borderWidth: 1, borderColor: colors.hairline, padding: 4, gap: 3, alignItems: 'center', backgroundColor: colors.surface },
  scrollCount: { flex: 0, flexBasis: 'auto', minWidth: 90, maxWidth: 160 },
  selected: { backgroundColor: colors.green, borderColor: colors.primary },
  current: { borderColor: colors.primary },
  number: { ...type.display, color: colors.muted, paddingRight: 0, fontSize: 18, lineHeight: 22 },
  selectedNumber: { color: colors.primary, textDecorationLine: 'underline' },
  action: { ...type.bold, fontSize: 12, lineHeight: 16, textAlign: 'center' },
  foot: { ...type.body, color: colors.muted, fontSize: 12, lineHeight: 14, textAlign: 'center' },
  tip: { backgroundColor: colors.purple, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.lg },
  compactTip: { paddingVertical: spacing.xs },
  tipCopy: { flex: 1, gap: spacing.sm },
  tipLabel: { ...type.bold, fontSize: 14, lineHeight: 20 },
});
