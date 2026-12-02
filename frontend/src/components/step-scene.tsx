import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Bunny } from '@/components/bunny';
import { LessonHeader, usePage } from '@/components/editorial';
import { PrimaryButton } from '@/components/primary-button';
import { useSession } from '@/state/session';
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
  title: string;
  cue: string;
  media: ReactNode;
  /** True for a still photo (the sample); its frame is a little taller. */
  photo?: boolean;
  badge: string;
  audio?: { muted: boolean; onToggle: () => void };
  /** Offer the shared tutorial mirror (it applies to the lesson, camera and review). */
  mirror?: boolean;
  travel?: { text: string };
  sectionTitle: string;
  sectionMeta: string;
  tiles: SceneTile[];
  selected: number;
  onTilePress?: (index: number) => void;
  tip: { label: string; text: string; compact?: string };
  extra?: ReactNode;
  /** Owner-only Edit steps action. */
  onEdit?: () => void;
  onBack: () => void;
  onPractice: () => void;
  practiceDisabled?: boolean;
};

/**
 * A lesson: compact Back + wordmark, title and cue, fitted media with its caption, a horizontal
 * numbered step strip, the coaching panel and the red practice action. On a phone the media takes
 * whatever height is left so the action stays on screen; large text scrolls instead.
 */
export function StepScene(props: Props) {
  const { page, desktop, landscape, height, width, fontScale, insets } = usePage();
  const { tutorialMirrored, setTutorialMirrored } = useSession();
  const sideBySide = desktop || landscape;
  const compact = landscape && height < 520;
  const short = height < 700;
  // Very short phones (320 x 568): tighter rows so the practice action stays on screen.
  const tight = !sideBySide && height < 640;
  const contentWidth = Math.min(1080, width) - 40 - insets.left - insets.right;
  const scaled = fontScale > 1.15;
  const strip = useRef<ComponentRef<typeof ScrollView>>(null);
  const offsets = useRef<number[]>([]);
  const [stripWidth, setStripWidth] = useState(0);
  const scroll = props.tiles.length > 4 || scaled;
  const tileWidth = scroll ? Math.max(84, (Math.min(stripWidth || contentWidth, 560) - 3 * spacing.sm) / 4) : undefined;

  // Keep the selected step in view, scrolling only when it is (partly) outside the strip.
  const stripX = useRef(0);
  useEffect(() => {
    const x = offsets.current[props.selected];
    if (!scroll || x === undefined || !stripWidth || !tileWidth) return;
    const visible = x >= stripX.current && x + tileWidth <= stripX.current + stripWidth;
    if (!visible) strip.current?.scrollTo({ x: Math.max(0, x - (stripWidth - tileWidth) / 2), animated: true });
  }, [props.selected, scroll, stripWidth, tileWidth]);

  const tiles = props.tiles.map((tile, index) => {
    const selected = tile.state === 'active';
    const state = tile.locked ? 'Locked' : tile.state === 'done' ? 'Mastered' : tile.state === 'current' ? 'Current' : tile.foot;
    return (
      <Pressable key={index} onPress={() => props.onTilePress?.(index)} disabled={!props.onTilePress}
        onLayout={({ nativeEvent }) => { offsets.current[index] = nativeEvent.layout.x; }}
        accessibilityRole="button" accessibilityState={{ selected }}
        accessibilityLabel={tile.accessibilityLabel}
        style={[styles.count, tight && styles.tightCount, scroll ? { width: tileWidth } : styles.flexCount, selected && styles.selected,
          tile.state === 'done' && !selected && styles.done, tile.locked && !selected && styles.locked]}>
        <Text style={[styles.number, selected && styles.selectedNumber]}>{index + 1}</Text>
        <Text style={styles.action} numberOfLines={2}>{tile.action}</Text>
        <View style={styles.footRow}>
          {tile.locked && <Ionicons name="lock-closed-outline" size={11} color={colors.muted} />}
          <Text style={styles.foot} numberOfLines={1}>{state}</Text>
        </View>
      </Pressable>
    );
  });

  // Phones: media fills the leftover height between these bounds.
  const minMedia = tight ? 96 : short ? 110 : 150;
  const maxMedia = Math.round(contentWidth * (props.photo ? 1 : 1.15));
  const sideHeight = Math.max(180, Math.min(520, height - insets.top - insets.bottom - 150));
  const mirrored = (props.mirror || props.photo) && tutorialMirrored;

  return (
    <View style={styles.fill} testID={props.testID}>
      <LessonHeader onBack={props.onBack} />
      <ScrollView style={styles.fill} contentContainerStyle={styles.canvas} keyboardShouldPersistTaps="handled">
        <View style={[page, styles.content, styles.grow, { paddingBottom: Math.max(spacing.md, insets.bottom + spacing.sm) }]}>
          <View style={styles.intro}>
            <Text style={type.title} accessibilityRole="header">{props.title}</Text>
            <Text style={styles.cue}>{props.cue}</Text>
          </View>
          <View style={[styles.content, styles.grow, sideBySide && styles.columns]}>
            <View style={[styles.mediaColumn, sideBySide ? styles.column : styles.grow]}>
              <View style={[styles.demo, sideBySide ? { height: sideHeight }
                : scaled ? { height: Math.min(maxMedia, 260) } : { flexGrow: 1, minHeight: minMedia, maxHeight: maxMedia }]}>
                <View style={[StyleSheet.absoluteFill, props.photo && mirrored && styles.mirrored]}>{props.media}</View>
                <View style={styles.mediaControls}>
                  {props.audio && <Pressable onPress={props.audio.onToggle} accessibilityRole="button"
                    accessibilityLabel={props.audio.muted ? 'Turn sound on' : 'Mute sound'} style={styles.mediaControl}>
                    <Ionicons name={props.audio.muted ? 'volume-mute' : 'volume-high'} size={22} color={colors.text} />
                  </Pressable>}
                  {(props.mirror || props.photo) && <Pressable onPress={() => setTutorialMirrored(!tutorialMirrored)}
                    accessibilityRole="switch" accessibilityState={{ checked: tutorialMirrored }}
                    accessibilityLabel={props.photo ? 'Mirror photo' : 'Mirror tutorial'} style={[styles.mediaControl, tutorialMirrored && styles.controlOn]}>
                    <Ionicons name="swap-horizontal" size={22} color={colors.text} />
                  </Pressable>}
                </View>
              </View>
              <Text style={styles.meta}>{[props.badge, props.travel?.text].filter(Boolean).join(' — ')}</Text>
            </View>
            <View style={[styles.details, sideBySide && styles.column, compact && styles.compactDetails]}>
              <View style={styles.steps}>
                <View style={styles.headingRow}>
                  <Text style={type.section} accessibilityRole="header">{props.sectionTitle}</Text>
                  {tight && props.onEdit ? (
                    <Pressable onPress={props.onEdit} accessibilityRole="button" style={styles.inlineEdit}>
                      <Text style={type.label}>Edit steps</Text>
                    </Pressable>
                  ) : <Text style={styles.meta}>{props.sectionMeta || props.lessonLabel}</Text>}
                </View>
                {scroll ? (
                  <ScrollView ref={strip} horizontal contentContainerStyle={styles.counts} keyboardShouldPersistTaps="handled"
                    scrollEventThrottle={32} onScroll={({ nativeEvent }) => { stripX.current = nativeEvent.contentOffset.x; }}
                    onLayout={({ nativeEvent }) => setStripWidth(nativeEvent.layout.width)}>{tiles}</ScrollView>
                ) : <View style={styles.counts}>{tiles}</View>}
              </View>
              {props.extra}
              {props.onEdit && !tight && <PrimaryButton label="Edit steps" variant="outline" arrow={false} onPress={props.onEdit} />}
              <View style={[styles.tip, (compact || short) && styles.compactTip]}>
                <View style={styles.tipCopy}>
                  <Text style={type.label}>{props.tip.label}</Text>
                  <Text style={type.body}>{short && props.tip.compact && !scaled ? props.tip.compact : props.tip.text}</Text>
                </View>
                <Bunny variant="coaching" still size={compact || short ? 40 : 56} />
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
  grow: { flexGrow: 1 },
  content: { gap: spacing.sm },
  columns: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.lg },
  demo: { width: '100%', overflow: 'hidden', backgroundColor: colors.media },
  mediaColumn: { gap: spacing.sm },
  column: { flex: 1, minWidth: 0 },
  details: { gap: spacing.md },
  compactDetails: { gap: spacing.xs },
  intro: { gap: spacing.xs, paddingTop: spacing.xs },
  cue: { ...type.body, color: colors.muted },
  mirrored: { transform: [{ scaleX: -1 }] },
  mediaControls: { position: 'absolute', top: 12, right: 12, gap: spacing.sm },
  mediaControl: { ...ink, borderRadius: 24, width: 48, height: 48, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.lime },
  controlOn: { backgroundColor: colors.surface },
  meta: type.caption,
  steps: { gap: spacing.sm },
  headingRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', gap: spacing.xs },
  counts: { flexDirection: 'row', gap: spacing.sm },
  tightCount: { minHeight: 72, paddingVertical: 2 },
  inlineEdit: { ...ink, minHeight: 44, minWidth: 48, paddingHorizontal: spacing.md, justifyContent: 'center', backgroundColor: colors.surface },
  count: { minHeight: 88, borderWidth: 1, borderColor: colors.hairline, paddingVertical: 6, paddingHorizontal: 4, gap: 2, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
  flexCount: { flex: 1, minWidth: 0 },
  selected: { backgroundColor: colors.green, borderColor: colors.primary },
  done: { borderColor: colors.good },
  locked: { backgroundColor: colors.background },
  number: { ...type.display, color: colors.muted, paddingRight: 0, fontSize: 18, lineHeight: 22 },
  selectedNumber: { color: colors.primary, textDecorationLine: 'underline' },
  action: { ...type.label, fontSize: 12, lineHeight: 16, textAlign: 'center' },
  footRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  foot: { ...type.caption, textAlign: 'center' },
  tip: { backgroundColor: colors.purple, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.lg },
  compactTip: { paddingVertical: spacing.sm },
  tipCopy: { flex: 1, gap: spacing.xs },
});
