import { VideoStatus } from '@/components/video-status';
import { useFocusedRead } from '@/lib/use-focused-read';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useRef, useState } from 'react';
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Bunny } from '@/components/bunny';
import { LessonHeader, Pending, usePage } from '@/components/editorial';

import { getDance, practiceStep, savedVideoUrl } from '@/api/client';
import type { DanceDetail, StepPracticeResult } from '@/api/types';
import { PrimaryButton } from '@/components/primary-button';
import { StepClip } from '@/components/step-clip';
import { StepVideoInput } from '@/components/step-video-input';
import { grapevineCounts, lessonStepIndex } from '@/data/lesson';
import { danceThumbnail, formatClock, stepFocus, stepPace, stepStatus } from '@/lib/dance';
import { recordingKey, useSession } from '@/state/session';
import { colors, editorial, ink, lessonColors as palette, scoreColor, spacing, type } from '@/theme';

/**
 * Practice one step: the step's clip on top, your recording below.
 * With ?danceId&stepId (a saved dance) the recording is scored; over 80 masters the step and unlocks the next.
 * Without them it's Kaitlyn's sample Grapevine lesson (no scoring).
 */
export default function StepRecordingScreen() {
  const router = useRouter();
  const { page, insets, height, landscape, desktop } = usePage();
  const columns = desktop || landscape;
  const compact = landscape && height < 520;
  const compactPrompt = height < 720;
  const availableHeight = height - insets.top - insets.bottom;
  const previewHeight = columns
    ? Math.max(112, Math.min(360, availableHeight - (compact ? 280 : 260)))
    : Math.max(160, Math.min(332, (availableHeight - 300) / 2));
  const params = useLocalSearchParams<{ step?: string; danceId?: string; stepId?: string }>();
  const danceId = params.danceId || null;
  const { stepRecordings, setStepRecording } = useSession();
  const [cameraActive, setCameraActive] = useState(false);
  // Browsers only autoplay muted video, so the web starts muted; tap the speaker for sound.
  const [mirrored, setMirrored] = useState(false);
  const [slow, setSlow] = useState(false);
  const [clipMuted, setClipMuted] = useState(Platform.OS === 'web');

  // A saved dance: load its steps and the user's progress.
  const [loadedDance, setDance] = useState<DanceDetail | null>(null);
  const dance = loadedDance?.id === danceId ? loadedDance : null;
  const read = useCallback((signal: AbortSignal) => getDance(danceId!, signal), [danceId]);
  const { error: loadError, reload, startedAt } = useFocusedRead(read, !!danceId, setDance);
  const scoreRequest = useRef(false);
  const [scoreStartedAt, setScoreStartedAt] = useState<number>();
  const [uploaded, setUploaded] = useState<number | null>(null);
  const [scoring, setScoring] = useState(false);
  const [result, setResult] = useState<StepPracticeResult | null>(null);
  const [scoreError, setScoreError] = useState<string | null>(null);

  const realIndex = dance ? dance.steps.findIndex((s) => s.id === params.stepId) : -1;
  const step = danceId ? Math.max(0, realIndex) : lessonStepIndex(params.step);
  const key = recordingKey(danceId, step);
  const video = stepRecordings[key];

  const returnToStep = () => {
    if (router.canGoBack()) router.back();
    else if (danceId) router.replace({ pathname: '/dance/[id]', params: { id: danceId } });
    else router.replace({ pathname: '/steps', params: { step: String(step + 1) } });
  };

  async function score() {
    if (!dance || !video || !params.stepId || scoreRequest.current) return;
    scoreRequest.current = true;
    setScoreStartedAt(Date.now());
    setScoring(true);
    setScoreError(null);
    setUploaded(null);
    try {
      setResult(await practiceStep(dance.id, params.stepId, video, setUploaded));
    } catch (e) {
      setScoreError(e instanceof Error ? e.message : 'Scoring failed.');
    } finally {
      scoreRequest.current = false;
      setScoring(false);
    }
  }

  function recordAgain() {
    setResult(null);
    setScoreError(null);
    setStepRecording(key, null);
  }

  // --- header text and the clip --------------------------------------------------
  let kicker: string;
  let detail: string;
  let clip: React.ReactNode;
  let clipInfo: { source: string | null; startMs: number; endMs: number } | undefined;
  if (danceId) {
    if (!dance || realIndex < 0) {
      return (
        <View style={styles.fill}>
          <LessonHeader onBack={returnToStep} />
          <View style={[styles.fill, styles.center]}>
            {loadError || dance
              ? <Text style={styles.description}>{loadError ?? "That step isn't part of this dance anymore."}</Text>
              : <Pending label="Loading step…" fill startedAt={startedAt ?? undefined} reassurance="The backend is still finding this step." />}
            {loadError && <PrimaryButton label="Try again" onPress={reload} arrow={false} />}
            {(loadError || dance) && <PrimaryButton label="Back to steps" onPress={returnToStep} arrow={false} />}
          </View>
        </View>
      );
    }
    const s = dance.steps[realIndex];
    const source = dance.video_available && dance.video_path ? savedVideoUrl(dance.video_path) : null;
    kicker = `${dance.title}, step ${realIndex + 1} of ${dance.steps.length}`;
    detail = `${stepPace(s)} · ${stepFocus(s)} · ${formatClock(s.start_ms)} to ${formatClock(s.end_ms)} of the dance`;
    clipInfo = { source, startMs: s.start_ms, endMs: s.end_ms };
    clip = (
      <View>
        <StepClip
          testID="step-clip"
          source={source}
          thumbnail={danceThumbnail(dance)}
          startMs={s.start_ms}
          endMs={s.end_ms}
          muted={clipMuted}
          playbackRate={slow ? 0.5 : 1}
          style={[styles.reference, { height: previewHeight }, mirrored && styles.mirrored]}
        />
        {source && (
          <View style={[styles.clipControls, compact && styles.horizontalControls]}>
            <Pressable onPress={() => setClipMuted((value) => !value)} accessibilityRole="button"
              accessibilityLabel={clipMuted ? 'Turn sound on' : 'Mute sound'} style={styles.soundButton}>
              <Ionicons name={clipMuted ? 'volume-mute' : 'volume-high'} size={19} color={colors.text} />
            </Pressable>
            <Pressable onPress={() => setSlow((value) => !value)} accessibilityRole="button"
              accessibilityLabel={slow ? 'Play at normal speed' : 'Play at half speed'} style={styles.soundButton}>
              <Text style={type.bold}>{slow ? '0.5×' : '1×'}</Text>
            </Pressable>
            <Pressable onPress={() => setMirrored((value) => !value)} accessibilityRole="button"
              accessibilityLabel={mirrored ? 'Show original reference' : 'Mirror reference'} style={styles.soundButton}>
              <Ionicons name="swap-horizontal" size={19} color={colors.text} />
            </Pressable>
          </View>
        )}
      </View>
    );
  } else {
    const count = grapevineCounts[step];
    kicker = `The Grapevine, step ${step + 1} of ${grapevineCounts.length}`;
    detail = `${count.action.replace('\n', ' ')} · ${count.foot}`;
    clip = (
      <Image testID="step-clip-placeholder" accessibilityLabel="Grapevine photo demonstration"
        source={require('../../assets/steps/grapevine.png')} resizeMode="contain" style={[styles.reference, { height: previewHeight }]} />
    );
  }

  const locked = dance && realIndex >= 0 && stepStatus(dance, realIndex) === 'locked';
  const total = dance?.steps.length ?? 0;
  const isLast = realIndex === total - 1;

  return (
    <View style={styles.fill}>
      <LessonHeader onBack={returnToStep} title={kicker} />
      <ScrollView style={styles.fill} contentContainerStyle={[page, styles.container, compact && styles.compactContainer, { paddingBottom: insets.bottom + spacing.xl }]}>
        <View style={[styles.content, compact && styles.compactContent]}>
          {!result && <Text style={styles.action}>{detail}</Text>}

          <View style={[styles.layout, columns && styles.columns]}>
            {!result && <View style={[styles.section, columns && styles.pane]}>
              {clip}
            </View>}

            <View style={[styles.section, columns && styles.pane]}>
              {locked ? (
                <Text style={styles.warning}>
                  This step is locked. Master step {dance!.progress.current_step + 1} first (score over 80).
                </Text>
              ) : result ? (
                <ResultCard result={result} isLast={isLast} onNext={returnToStep} onAgain={recordAgain} />
              ) : (
                <View testID="user-recording-panel" style={styles.section}>
                  <Text accessibilityRole="header" style={[styles.panelLabel, compact && styles.compactLabel]}>Your recording</Text>
                  {!cameraActive && (video ? (
                    <View style={styles.saved}>
                      <VideoPreview key={video.uri} uri={video.uri} height={previewHeight} />
                      <Text style={styles.description}>
                        {danceId ? 'Evaluate your recording to get feedback on this step.' : 'Your recording is ready to review. Scoring is available for imported dances.'}
                      </Text>
                    </View>
                  ) : (
                    <View style={[styles.preview, compactPrompt && styles.compactPreview, { minHeight: Math.min(previewHeight, compactPrompt ? 112 : 144) }]}>
                      {!compactPrompt && <View style={styles.cameraIcon}><Ionicons name="videocam-outline" size={34} color={palette.accent} /></View>}
                      <Text style={styles.previewTitle}>Record yourself dancing</Text>
                      <Text style={styles.description}>Keep your whole body in frame and record just this step.</Text>
                    </View>
                  ))}

                  {danceId && video && !cameraActive && (
                    <PrimaryButton label="Evaluate my recording" onPress={score} disabled={scoring} arrow={false} />
                  )}
                  {scoreError && <Text accessibilityRole="alert" style={styles.warning}>{scoreError}</Text>}
                  {!scoring && (
                    <StepVideoInput
                      step={step}
                      recordingKey={key}
                      clip={clipInfo}
                      hasVideo={Boolean(video)}
                      previewHeight={previewHeight}
                      onRecorded={(recorded) => setStepRecording(key, recorded)}
                      onActiveChange={setCameraActive}
                    />
                  )}
                </View>
              )}

            </View>
          </View>
        </View>
      </ScrollView>
      {scoring && <View style={[styles.blocking, { top: insets.top + 56 }]}>
        <Pending overlay startedAt={scoreStartedAt}
          label={uploaded === null ? 'Uploading your recording…' : uploaded < 1 ? `Uploading ${Math.round(uploaded * 100)}%` : 'Analyzing movement…'}
          reassurance={uploaded === 1 ? 'Your recording arrived. Movement analysis can take several minutes.' : 'Keep StepSync open while the recording uploads.'} />
      </View>}
    </View>
  );
}

function ResultCard({
  result,
  isLast,
  onNext,
  onAgain,
}: {
  result: StepPracticeResult;
  isLast: boolean;
  onNext: () => void;
  onAgain: () => void;
}) {
  const weak = result.steps.filter((s) => s.score <= 80).slice(0, 3);
  const unlocked = result.passed && !result.progress_error;
  return (
    <View testID="step-result" style={styles.section}>
      {!!result.visualIssues?.length && <PoseReview issues={result.visualIssues} />}
      <View style={styles.scoreRow}>
        <Text style={styles.panelLabel}>Your score</Text>
        <Text style={[styles.bigScore, { color: scoreColor(result.overallScore) }]}>{result.overallScore}</Text>
      </View>
      <View style={styles.subScores}>
        <SubScore label="Movement" value={result.movementScore} />
        <SubScore label={result.timingScore == null ? "Timing unavailable" : "Timing"} value={result.timingScore} />
      </View>
      {result.timingScore == null && result.timing?.reason && (
        <Text style={styles.action}>{result.timing.reason}</Text>
      )}
      <View style={[styles.passBox, unlocked ? styles.passSuccess : styles.passRetry]}>
        <View style={styles.passHeading}>
          <Text style={styles.passTitle}>{unlocked ? 'Step mastered!' : result.passed ? 'Passing score' : 'Not mastered yet'}</Text>
          {unlocked && <Bunny variant="victory" size={64} />}
        </View>
        <Text style={styles.passBody}>
          {result.passed
            ? result.progress_error
              ? 'Your score passed. Mastery could not be saved.'
              : isLast
              ? 'That was the last step. You have mastered the whole dance.'
              : `Step ${result.stepIndex + 2} is unlocked.`
            : 'You need a score over 80 to master this step and unlock the next one.'}
        </Text>
      </View>
      {result.progress_error && <Text style={styles.warning}>{result.progress_error}</Text>}
      {weak.length > 0 && (
        <View style={styles.weak}>
          <Text style={styles.panelLabel}>Work on</Text>
          {weak.map((s) => (
            <Text key={s.id} style={styles.weakText}>
              {formatClock(s.start * 1000)} · {s.feedback.split('. ')[0].replace(/\.$/, '')} ({s.score})
            </Text>
          ))}
        </View>
      )}
      {unlocked ? (
        <PrimaryButton label={isLast ? 'Back to steps' : `Go to step ${result.stepIndex + 2}`} onPress={onNext} />
      ) : (
        <PrimaryButton label="Record again" onPress={onAgain} arrow={false} />
      )}
      <Pressable onPress={unlocked ? onAgain : onNext} hitSlop={8} style={styles.linkWrap}>
        <Text style={styles.link}>{unlocked ? 'Practice this step again' : 'Back to steps'}</Text>
      </Pressable>
    </View>
  );
}

function PoseReview({ issues }: { issues: NonNullable<StepPracticeResult['visualIssues']> }) {
  const ordered = [...issues].sort((a, b) => a.practiceTime - b.practiceTime);
  const [index, setIndex] = useState(0);
  const issue = ordered[index];
  const timestamp = (seconds: number) => `${seconds.toFixed(1)}s`;

  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={type.title}>Compare your step</Text>
      <View style={styles.visualCard}>
        <Image source={{ uri: issue.referenceImage }} style={styles.visualImage} resizeMode="contain"
          accessible accessibilityLabel={`Tutorial at ${timestamp(issue.referenceTime)}`} />
        <Text style={type.bold}>Tutorial · {timestamp(issue.referenceTime)}</Text>
        <Image source={{ uri: issue.practiceImage }} style={styles.visualImage} resizeMode="contain"
          accessible accessibilityLabel={`Your recording at ${timestamp(issue.practiceTime)}`} />
        <Text style={type.bold}>Your recording · {timestamp(issue.practiceTime)}</Text>
      </View>
      <Text accessibilityRole="header" style={type.section}>Error timeline</Text>
      <Text style={styles.action}>Select a marked moment to review the aligned frames.</Text>
      <ScrollView horizontal contentContainerStyle={styles.timeline}>
        {ordered.map((item, position) => (
          <Pressable key={item.id} onPress={() => setIndex(position)} accessibilityRole="button"
            accessibilityState={{ selected: position === index }}
            accessibilityLabel={`Review moment ${position + 1} at ${timestamp(item.practiceTime)}`}
            style={[styles.timelineMark, position === index && styles.activeMark]}>
            <Text style={type.bold}>{timestamp(item.practiceTime)}</Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

function SubScore({ label, value }: { label: string; value?: number | null }) {
  return (
    <View style={styles.subScore}>
      <Text style={[styles.subValue, value != null && { color: scoreColor(value) }]}>{value ?? '–'}</Text>
      <Text style={styles.subLabel}>{label}</Text>
    </View>
  );
}

function VideoPreview({ uri, height }: { uri: string; height: number }) {
  const videoView = useRef<VideoView>(null);
  const player = useVideoPlayer(uri);
  return <View style={{ height }}>
    <VideoView ref={videoView} player={player} nativeControls contentFit="contain" style={[styles.video, { height }]} />
    <VideoStatus player={player} source={uri} view={videoView} />
  </View>;
}

const styles = StyleSheet.create({
  blocking: { ...StyleSheet.absoluteFill, top: 56, pointerEvents: 'box-none' },
  fill: { flex: 1, backgroundColor: colors.background },
  center: { alignItems: 'center', justifyContent: 'center', gap: spacing.lg, padding: spacing.xl },
  container: { paddingTop: spacing.lg },
  compactContainer: { paddingTop: spacing.sm },
  compactContent: { gap: spacing.xs },
  compactLabel: { fontSize: 20, lineHeight: 24 },
  content: { gap: spacing.sm },
  layout: { gap: spacing.lg },
  columns: { flexDirection: 'row', alignItems: 'flex-start' },
  pane: { flex: 1, minWidth: 0 },
  action: { ...type.body, color: colors.muted },
  section: { gap: spacing.md },
  panelLabel: type.section,
  reference: { ...ink, width: '100%', backgroundColor: colors.media, overflow: 'hidden' },
  clipControls: { position: 'absolute', top: 8, right: 8, gap: spacing.xs },
  horizontalControls: { flexDirection: 'row' },
  mirrored: { transform: [{ scaleX: -1 }] },
  soundButton: { ...ink, borderRadius: 24, width: 48, height: 48, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
  preview: { ...editorial, backgroundColor: colors.periwinkle, padding: spacing.lg, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  compactPreview: { padding: spacing.sm },
  cameraIcon: { ...ink, width: 56, height: 56, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
  previewTitle: { ...type.section, textAlign: 'center' },
  description: { ...type.body, textAlign: 'center', color: colors.muted },
  saved: { gap: spacing.sm },
  video: { ...ink, width: '100%', backgroundColor: colors.media },
  warning: { ...type.body, color: colors.bad },
  scoreRow: { ...editorial, backgroundColor: colors.periwinkle, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap' },
  bigScore: { ...type.display, fontSize: 56, lineHeight: 64 },
  subScores: { flexDirection: 'row', gap: spacing.sm },
  subScore: { ...ink, flex: 1, alignItems: 'center', padding: spacing.sm, backgroundColor: colors.surface },
  subValue: type.section,
  subLabel: { ...type.bold, color: colors.muted },
  passBox: { ...editorial, padding: spacing.md, gap: spacing.xs },
  passHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  passSuccess: { backgroundColor: colors.green, borderColor: colors.good },
  passRetry: { backgroundColor: colors.surfaceAlt, borderColor: colors.bad },
  passTitle: { ...type.section, flexShrink: 1 },
  passBody: type.body,
  weak: { ...editorial, gap: spacing.sm, padding: spacing.md, backgroundColor: colors.surface },
  weakText: type.body,
  linkWrap: { alignSelf: 'center', minHeight: 48, justifyContent: 'center' },
  link: { ...type.bold, color: colors.primary },
  visualCard: { gap: spacing.sm, paddingVertical: spacing.sm },
  timeline: { flexDirection: 'row', gap: spacing.sm },
  timelineMark: { ...editorial, minHeight: 48, paddingHorizontal: spacing.md, justifyContent: 'center', backgroundColor: colors.surface },
  activeMark: { backgroundColor: colors.lime },
  visualImage: { ...ink, width: '100%', height: 180, backgroundColor: colors.media },
  pressed: { opacity: 0.75 },
});
