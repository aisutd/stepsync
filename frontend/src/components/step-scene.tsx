import Ionicons from '@expo/vector-icons/Ionicons';
import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Bunny } from '@/components/bunny';
import { Masthead, usePage } from '@/components/editorial';
import { PrimaryButton } from '@/components/primary-button';
import { colors, editorial, ink, spacing, type } from '@/theme';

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
  level: string;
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
  onPrevious: () => void;
  onPractice: () => void;
  practiceDisabled?: boolean;
};

const travelIcons = { travel: 'arrow-back', check: 'checkmark-circle', lock: 'lock-closed', target: 'flag' } as const;

export function StepScene(props: Props) {
  const { page, desktop, landscape, height, width, fontScale, insets } = usePage();
  const sideBySide = desktop || landscape;
  const compact = landscape && height < 520;
  const demoHeight = sideBySide
    ? Math.max(220, Math.min(570, height - insets.top - insets.bottom - 90))
    : Math.round(Math.max(160, Math.min(340, (height - insets.top - insets.bottom) * (height < 720 ? 0.28 : 0.34))));
  const scroll = props.tiles.length > 4 || width < 360 || fontScale > 1.15 || landscape;
  const tiles = props.tiles.map((tile, index) => {
    const selected = tile.state === 'active';
    const tileStyle = [styles.count, scroll && styles.scrollCount, selected && styles.selected, tile.state === 'current' && styles.current];
    const state = tile.locked ? 'Locked' : tile.state === 'done' ? 'Mastered' : tile.state === 'current' ? 'Current step' : tile.foot;
    const contents = (
      <>
        <View style={[styles.marker, selected && styles.selectedMarker]}>
          <Text style={styles.number}>{index + 1}</Text>
        </View>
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
      <Masthead onBack={props.onBack} />
      <ScrollView style={styles.fill} contentContainerStyle={styles.canvas} keyboardShouldPersistTaps="handled">
        <View style={[page, styles.content, sideBySide && styles.columns, { paddingBottom: Math.max(spacing.lg, insets.bottom) }]}>
          <View style={[styles.demo, sideBySide && styles.mediaColumn, { height: demoHeight }]}>
            {props.media}
            <View style={styles.badge} pointerEvents="none"><Text style={styles.badgeText}>{props.badge}</Text></View>
            {props.audio && (
              <Pressable onPress={props.audio.onToggle} accessibilityRole="button"
                accessibilityLabel={props.audio.muted ? 'Turn sound on' : 'Mute sound'} style={styles.audio}>
                <Ionicons name={props.audio.muted ? 'volume-mute' : 'volume-high'} size={20} color={colors.text} />
              </Pressable>
            )}
            {props.travel && (
              <View style={styles.travel} pointerEvents="none">
                <Ionicons name={travelIcons[props.travel.icon ?? 'travel']} size={16} color={colors.onPrimary} />
                <Text style={styles.travelText}>{props.travel.text}</Text>
              </View>
            )}
          </View>
          <View style={[styles.details, sideBySide && styles.detailsColumn, compact && styles.compactDetails]}>
            <View style={styles.intro}>
              <Text style={styles.kicker}>{props.level}</Text>
              <Text style={type.title} accessibilityRole="header">{props.title}</Text>
              <Text style={type.body}>{props.cue}</Text>
            </View>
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
            <View style={[styles.tip, compact && styles.compactTip]}>
              <Bunny variant="coaching" still size={compact ? 36 : 52} />
              <View style={styles.tipCopy}>
                <Text style={styles.kicker}>{props.tip.label}</Text>
                <Text style={type.body}>{props.tip.text}</Text>
              </View>
            </View>
            {props.extra}
            <View style={styles.navigation}>
              <PrimaryButton style={styles.previous} label="Previous" variant="outline" arrow={false} onPress={props.onPrevious} />
              <PrimaryButton style={styles.practice} label="Practice this step" onPress={props.onPractice} disabled={props.practiceDisabled} />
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
  content: { paddingTop: spacing.md, gap: spacing.md },
  columns: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.xl },
  demo: { ...ink, width: '100%', overflow: 'hidden', backgroundColor: colors.media },
  mediaColumn: { flex: 1, width: undefined },
  details: { gap: spacing.sm },
  detailsColumn: { flex: 1, minWidth: 0 },
  compactDetails: { gap: spacing.xs },
  intro: { gap: spacing.xs },
  kicker: { ...type.bold, color: colors.bad, fontSize: 13, lineHeight: 16 },
  badge: { ...ink, position: 'absolute', top: 8, left: 8, maxWidth: '73%', backgroundColor: colors.periwinkle, paddingHorizontal: spacing.sm },
  badgeText: { ...type.bold, fontSize: 12, lineHeight: 20 },
  audio: { ...ink, position: 'absolute', top: 8, right: 8, width: 48, height: 48, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
  travel: { ...ink, position: 'absolute', bottom: 8, left: 8, maxWidth: '92%', backgroundColor: colors.scrim, flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.sm },
  travelText: { ...type.bold, color: colors.onPrimary, flexShrink: 1, fontSize: 13, lineHeight: 20 },
  steps: { gap: spacing.xs },
  headingRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: spacing.xs },
  meta: { ...type.bold, color: colors.muted, fontSize: 14, lineHeight: 20 },
  track: { height: 5, backgroundColor: colors.hairline, overflow: 'hidden' },
  progress: { height: '100%', backgroundColor: colors.blue },
  counts: { flexDirection: 'row', gap: spacing.xs },
  count: { ...ink, flex: 1, minWidth: 0, minHeight: 68, padding: spacing.xs, gap: spacing.xs, alignItems: 'center', backgroundColor: colors.surface },
  scrollCount: { flex: 0, flexBasis: 'auto', minWidth: 90, maxWidth: 160 },
  selected: { backgroundColor: colors.lime, borderColor: colors.primary },
  current: { backgroundColor: colors.green, borderColor: colors.primary },
  marker: { backgroundColor: colors.masthead, minWidth: 22, paddingHorizontal: spacing.xs, borderRadius: 4, alignItems: 'center' },
  selectedMarker: { backgroundColor: colors.primary },
  number: { ...type.bold, color: colors.onPrimary, fontSize: 12, lineHeight: 18 },
  action: { ...type.bold, fontSize: 12, lineHeight: 14, textAlign: 'center' },
  foot: { ...type.body, color: colors.muted, fontSize: 12, lineHeight: 14, textAlign: 'center' },
  tip: { ...editorial, backgroundColor: colors.purple, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.sm },
  compactTip: { paddingVertical: spacing.xs },
  tipCopy: { flex: 1 },
  navigation: { flexDirection: 'row', gap: spacing.sm },
  previous: { flex: 1, paddingHorizontal: spacing.sm },
  practice: { flex: 2, paddingHorizontal: spacing.sm },
});
