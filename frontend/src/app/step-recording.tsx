import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { getDance, practiceStep, savedVideoUrl, usingMockApi } from '@/api/client';
import type { DanceDetail, StepPracticeResult } from '@/api/types';
import { Bunny } from '@/components/bunny';
import { ConfirmDialog } from '@/components/dialogs';
import { LessonHeader, Pending, usePage } from '@/components/editorial';
import { PrimaryButton } from '@/components/primary-button';
import { ReviewPlayer } from '@/components/review-player';
import { StepClip, type ClipSequence } from '@/components/step-clip';
import { StepVideoInput } from '@/components/step-video-input';
import type { RecorderPhase } from '@/components/step-video-input.types';
import { TakePreview } from '@/components/take-preview';
import { grapevineCounts, lessonStepIndex } from '@/data/lesson';
import { validInterval } from '@/lib/capture';
import { danceThumbnail, formatClock, stepFocus, stepPace, stepStatus } from '@/lib/dance';
import { recordRecent } from '@/lib/recent';
import { useFocusedRead } from '@/lib/use-focused-read';
import { recordingKey, useSession, type TakeEdit } from '@/state/session';
import { colors, editorial, ink, scoreColor, spacing, type } from '@/theme';

const SPEEDS = [1, 0.5, 0.25] as const;
const GRAPEVINE_RATIO = 1;

/**
 * Practice one step: the step's tutorial on top, your take below. With ?danceId&stepId (a saved
 * dance) the take is evaluated by the existing scorer; a score over 80 masters the step. Without
 * them it's the sample Grapevine lesson: record, trim and play back, no scoring.
 */
export default function StepRecordingScreen() {
  const router = useRouter();
  const { page, insets, height, width, landscape, desktop } = usePage();
  const columns = desktop || landscape;
  const availableHeight = height - insets.top - insets.bottom;
  const previewHeight = columns
    ? Math.max(160, Math.min(380, availableHeight - 240))
    : Math.max(180, Math.min(380, (availableHeight - 280) / 2));
  const params = useLocalSearchParams<{ step?: string; danceId?: string; stepId?: string }>();
  const danceId = params.danceId || null;
  const { userId, stepRecordings, setStepRecording, takeEdit, updateTakeEdit, tutorialMirrored, setTutorialMirrored } = useSession();
  const [cameraActive, setCameraActive] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  // Browsers only autoplay muted video, so the web starts muted; tap the speaker for sound.
  const [clipMuted, setClipMuted] = useState(Platform.OS === 'web');
  const [measuredRatio, setMeasuredRatio] = useState<{ source: string; value: number } | null>(null);
  const [recorder, setRecorder] = useState<RecorderPhase>({ phase: 'idle', run: 0 });
  const [confirmStart, setConfirmStart] = useState<(() => void) | null>(null);
  const [startToken, setStartToken] = useState(0);

  // A saved dance: its steps and the user's progress. Later reads keep the last good data.
  const [loadedDance, setDance] = useState<DanceDetail | null>(null);
  const dance = loadedDance?.id === danceId ? loadedDance : null;
  const read = useCallback((signal: AbortSignal) => getDance(danceId!, signal), [danceId]);
  const { error: loadError, reload, startedAt } = useFocusedRead(read, !!danceId, setDance);

  const scoreRequest = useRef<AbortController | null>(null);
  const [scoreStartedAt, setScoreStartedAt] = useState<number>();
  const [uploaded, setUploaded] = useState<number | null>(null);
  const [scoring, setScoring] = useState(false);
  const [result, setResult] = useState<{ value: StepPracticeResult; edit: TakeEdit; key: string } | null>(null);
  const [scoreError, setScoreError] = useState<string | null>(null);
  useEffect(() => () => scoreRequest.current?.abort(), []);

  const realIndex = dance ? dance.steps.findIndex((s) => s.id === params.stepId) : -1;
  const step = danceId ? Math.max(0, realIndex) : lessonStepIndex(params.step);
  // Takes follow the stable step id, so a split or merge can't attach one to another step.
  const key = danceId ? recordingKey(danceId, params.stepId ?? '') : recordingKey(null, step);
  const video = stepRecordings[key];
  const edit = takeEdit(key);

  const returnToStep = () => {
    if (router.canGoBack()) router.back();
    else if (danceId) router.replace({ pathname: '/dance/[id]', params: { id: danceId } });
    else router.replace({ pathname: '/steps', params: { step: String(step + 1) } });
  };

  async function score() {
    if (!dance || !video || !params.stepId || scoreRequest.current) return;
    const request = new AbortController();
    scoreRequest.current = request;
    // A new attempt starts a new wait.
    setScoreStartedAt(Date.now());
    setScoring(true);
    setScoreError(null);
    setUploaded(null);
    const submitted = edit;
    try {
      const value = await practiceStep(dance.id, params.stepId, video, (fraction) => {
        if (!request.signal.aborted) setUploaded(fraction);
      }, { trim: submitted.trim, mirrored: submitted.mirrored }, request.signal);
      if (request.signal.aborted) return;
      setResult({ value, edit: submitted, key });
      void recordRecent(userId, dance.id);
    } catch (e) {
      // The trim and mirror stay as they were, ready for a retry.
      if (!request.signal.aborted) setScoreError(e instanceof Error ? e.message : 'Scoring failed.');
    } finally {
      if (scoreRequest.current === request) scoreRequest.current = null;
      setScoring(false);
    }
  }

  function cancelScore() {
    scoreRequest.current?.abort();
    scoreRequest.current = null;
    setScoring(false);
    setScoreError('Evaluation cancelled. Your take, trim and mirror are kept; evaluate again when you are ready. If the upload had finished, the backend may still save that attempt.');
  }

  /** Recording again replaces the take only once the new one is saved; confirm first. */
  function beforeStart(start: () => void) {
    if (video) setConfirmStart(() => start);
    else start();
  }

  // --- header text and the tutorial ------------------------------------------------------
  let kicker: string;
  let detail: string;
  let source: string | null = null;
  let interval = null as ReturnType<typeof validInterval>;
  let ratioHint: number | null = null;
  if (danceId) {
    if (!dance || realIndex < 0) {
      return (
        <View style={styles.fill}>
          <LessonHeader onBack={returnToStep} />
          <View style={[styles.fill, styles.center]}>
            {loadError || dance
              ? <Text accessibilityRole="alert" style={styles.description}>{loadError ?? "That step isn't part of this dance anymore. It may have been split or merged in the editor."}</Text>
              : <Pending size={96} label="Loading your practice step…" startedAt={startedAt ?? undefined} onCancel={returnToStep} />}
            {loadError && <PrimaryButton label="Try again" onPress={reload} arrow={false} />}
            {(loadError || dance) && <PrimaryButton label="Back to steps" variant="outline" onPress={returnToStep} arrow={false} />}
          </View>
        </View>
      );
    }
    const s = dance.steps[realIndex];
    source = dance.video_available && dance.video_path ? savedVideoUrl(dance.video_path) : null;
    kicker = `${dance.title}, step ${realIndex + 1} of ${dance.steps.length}`;
    detail = `${stepPace(s)} · ${stepFocus(s)} · ${formatClock(s.start_ms)} to ${formatClock(s.end_ms)} of the dance`;
    interval = validInterval(s.start_ms, s.end_ms);
    ratioHint = dance.video_width && dance.video_height ? dance.video_width / dance.video_height : null;
  } else {
    const count = grapevineCounts[step];
    kicker = `The Grapevine, step ${step + 1} of ${grapevineCounts.length}`;
    detail = `${count.action.replace('\n', ' ')} · ${count.foot}`;
  }
  // Keep the last valid ratio for this source; square until it is measured.
  const ratio = source ? (measuredRatio?.source === source ? measuredRatio.value : ratioHint) : GRAPEVINE_RATIO;

  const locked = dance && realIndex >= 0 && stepStatus(dance, realIndex) === 'locked';
  const total = dance?.steps.length ?? 0;
  const isLast = realIndex === total - 1;
  const sequence: ClipSequence = recorder.phase === 'countdown' ? 'hold' : recorder.phase === 'recording' ? 'once' : 'loop';
  const tutorialHeight = Math.min(previewHeight, (Math.min(width, 1080) - 40) / Math.max(0.4, ratio ?? 1));

  const tutorial = source ? (
    <View>
      <StepClip testID="step-clip" source={source} thumbnail={dance ? danceThumbnail(dance) : null}
        startMs={interval?.startMs ?? 0} endMs={interval?.endMs ?? 0} muted={clipMuted} playbackRate={speed}
        mirrored={tutorialMirrored} sequence={sequence} sequenceKey={recorder.run} aspectHint={ratioHint}
        onAspect={(value) => setMeasuredRatio({ source: source!, value })}
        style={[styles.reference, { height: tutorialHeight }]} />
      <View style={[styles.clipControls, columns && styles.horizontalControls]}>
        <Pressable onPress={() => setClipMuted((value) => !value)} accessibilityRole="button"
          accessibilityLabel={clipMuted ? 'Turn sound on' : 'Mute sound'} style={styles.roundButton}>
          <Ionicons name={clipMuted ? 'volume-mute' : 'volume-high'} size={19} color={colors.text} />
        </Pressable>
        <Pressable onPress={() => setSpeed((value) => SPEEDS[(SPEEDS.indexOf(value) + 1) % SPEEDS.length])} accessibilityRole="button"
          accessibilityLabel={`Tutorial speed ${speed}×`} style={styles.roundButton}>
          <Text style={type.label}>{speed}×</Text>
        </Pressable>
        <Pressable onPress={() => setTutorialMirrored(!tutorialMirrored)} accessibilityRole="switch" accessibilityState={{ checked: tutorialMirrored }}
          accessibilityLabel="Mirror tutorial" style={[styles.roundButton, tutorialMirrored && styles.roundOn]}>
          <Ionicons name="swap-horizontal" size={19} color={colors.text} />
        </Pressable>
      </View>
    </View>
  ) : danceId ? (
    <View style={[styles.reference, styles.unavailable, { height: Math.min(previewHeight, 200) }]}>
      <Text style={styles.unavailableText}>This step's video isn't available on this backend, so it can't be practiced here.</Text>
    </View>
  ) : (
    <View>
      <Image testID="step-clip-placeholder" accessibilityLabel="Grapevine photo demonstration"
        source={require('../../assets/steps/grapevine.png')} resizeMode="cover"
        style={[styles.reference, { height: tutorialHeight }, tutorialMirrored && styles.flipped]} />
      <View style={styles.clipControls}>
        <Pressable onPress={() => setTutorialMirrored(!tutorialMirrored)} accessibilityRole="switch" accessibilityState={{ checked: tutorialMirrored }}
          accessibilityLabel="Mirror photo" style={[styles.roundButton, tutorialMirrored && styles.roundOn]}>
          <Ionicons name="swap-horizontal" size={19} color={colors.text} />
        </Pressable>
      </View>
    </View>
  );

  const input = (
    <StepVideoInput
      step={step}
      recordingKey={key}
      danceId={danceId}
      clipSource={source}
      interval={interval}
      ratio={ratio}
      hasVideo={Boolean(video)}
      disabled={!!locked || (!!danceId && !source)}
      previewHeight={previewHeight}
      onBeforeStart={beforeStart}
      onRecorded={(recorded) => {
        setStepRecording(key, recorded);
        setResult(null);
        void recordRecent(userId, danceId ?? 'sample');
      }}
      onActiveChange={setCameraActive}
      onPhase={setRecorder}
      startToken={startToken}
    />
  );

  const shownResult = result?.key === key ? result : null;
  return (
    <View style={styles.fill}>
      <LessonHeader onBack={returnToStep} title={kicker} />
      <ScrollView style={styles.fill} scrollEnabled={!dragging} keyboardShouldPersistTaps="handled"
        contentContainerStyle={[page, styles.container, { paddingBottom: insets.bottom + spacing.xl }]}>
        {shownResult ? (
          <ResultView
            result={shownResult.value}
            edit={shownResult.edit}
            dance={dance}
            source={source}
            interval={interval}
            take={video}
            frameHeight={Math.max(200, Math.min(320, (availableHeight - 120) / 2.4))}
            tutorialMirrored={tutorialMirrored}
            onToggleTutorialMirror={() => setTutorialMirrored(!tutorialMirrored)}
            isLast={isLast}
            onNext={returnToStep}
            onAgain={() => beforeStart(() => { setResult(null); setStartToken((n) => n + 1); })}
          />
        ) : (
          <View style={[styles.layout, columns && styles.columns]}>
            <View style={[styles.section, columns && styles.pane]}>
              <Text style={styles.detail}>{detail}</Text>
              {tutorial}
            </View>
            <View testID="user-recording-panel" style={[styles.section, columns && styles.pane]}>
              <Text accessibilityRole="header" style={styles.panelLabel}>Your recording</Text>
              {locked ? (
                <Text style={styles.warning}>This step is locked. Master step {dance!.progress.current_step + 1} first (score over 80).</Text>
              ) : !cameraActive && (video ? (
                <TakePreview key={video.uri} video={video} edit={edit} height={previewHeight}
                  canPrepareMirror={!usingMockApi} onDragChange={setDragging}
                  onEdit={(change) => updateTakeEdit(key, change)} />
              ) : (
                <View style={[styles.prompt, { minHeight: Math.min(previewHeight, 144) }]}>
                  <View style={styles.cameraIcon}><Ionicons name="videocam-outline" size={30} color={colors.primary} /></View>
                  <Text style={styles.promptTitle}>Record yourself dancing</Text>
                  <Text style={styles.description}>Keep your whole body in frame, head to feet, and record just this step.</Text>
                </View>
              ))}
              {danceId && video && !cameraActive && !locked && (
                <PrimaryButton label={scoreError ? 'Try evaluating again' : 'Evaluate my recording'} onPress={score} disabled={scoring} arrow={false} />
              )}
              {!danceId && video && !cameraActive && (
                <Text style={styles.description}>Trim and play back your take. Scoring is available for imported dances.</Text>
              )}
              {scoreError && <Text accessibilityRole="alert" style={styles.warning}>{scoreError}</Text>}
              {!scoring && !locked && input}
            </View>
          </View>
        )}
      </ScrollView>
      {scoring && <Pending size={128} priority={3} startedAt={scoreStartedAt} label="Evaluating your practice…"
        short="Taking a closer look at your moves…" long="Still comparing your timing and movement. Take a little carrot break."
        status={uploaded === null ? 'Starting the upload…' : uploaded < 1 ? `Uploading your recording · ${Math.floor(uploaded * 100)}%` : 'Upload complete. Waiting for your score…'}
        onCancel={cancelScore} cancelLabel="Stop waiting" />}
      <ConfirmDialog
        visible={confirmStart !== null}
        title="Record a new take?"
        message="Your current take stays until the new one is saved. Its trim and mirror start fresh with the new take."
        confirmLabel="Record again"
        onConfirm={() => { const start = confirmStart; setConfirmStart(null); start?.(); }}
        onCancel={() => setConfirmStart(null)}
      />
    </View>
  );
}

function ResultView({ result, edit, dance, source, interval, take, frameHeight, tutorialMirrored, onToggleTutorialMirror, isLast, onNext, onAgain }: {
  result: StepPracticeResult;
  edit: TakeEdit;
  dance: DanceDetail | null;
  source: string | null;
  interval: ReturnType<typeof validInterval>;
  take: { uri: string; durationMs: number | null } | undefined;
  frameHeight: number;
  tutorialMirrored: boolean;
  onToggleTutorialMirror: () => void;
  isLast: boolean;
  onNext: () => void;
  onAgain: () => void;
}) {
  const unlocked = result.passed && !result.progress_error;
  const timing = result.timing;
  const timingLabel = result.timingScore != null ? 'Timing' : timing?.status === 'disabled' ? 'Timing off' : 'Timing unavailable';
  const total = dance?.steps.length ?? 0;
  const progressLine = total ? `${Math.min(result.progress.steps_completed, total)} of ${total} steps mastered` : null;
  const canReview = !!source && !!take;
  return (
    <View testID="step-result" style={styles.section}>
      <Text accessibilityRole="header" style={styles.panelLabel}>Compare your step</Text>
      <Text style={type.caption}>Both clips play at the same speed. Select a correction to compare its matched moments.</Text>
      {canReview ? (
        <ReviewPlayer
          result={result}
          tutorial={{ source, thumbnail: dance ? danceThumbnail(dance) : null, startMs: interval?.startMs ?? 0, endMs: interval?.endMs ?? 0 }}
          recording={{ uri: take!.uri, mirroredUri: edit.preview?.uri ?? null, mirrored: result.practiceMirrored ?? edit.mirrored, durationMs: take!.durationMs }}
          tutorialMirrored={tutorialMirrored}
          onToggleTutorialMirror={onToggleTutorialMirror}
          frameHeight={frameHeight}
        />
      ) : <StillReview result={result} />}

      <View style={styles.scoreRow}>
        <Text style={styles.scoreLabel}>Your score</Text>
        <Text style={[styles.bigScore, { color: scoreColor(result.overallScore) }]}>{result.overallScore}</Text>
      </View>
      <View style={styles.subScores}>
        <SubScore label="Movement" value={result.movementScore} />
        <SubScore label="Position" value={result.positionScore} />
        <SubScore label={timingLabel} value={result.timingScore} />
      </View>
      {result.timingScore == null && (
        <Text style={styles.note}>
          {timing?.reason ? `${timing.reason} ` : ''}This score is movement only. Mastery and progress come from the saved result below.
        </Text>
      )}
      <View style={[styles.passBox, unlocked ? styles.passSuccess : styles.passRetry]}>
        <View style={styles.passHeading}>
          <Text style={styles.passTitle}>{unlocked ? 'Step mastered!' : result.passed ? 'Passing score' : 'Keep practicing this step'}</Text>
          {unlocked && <Bunny variant="victory" size={56} />}
        </View>
        <Text style={type.body}>
          {result.passed
            ? result.progress_error
              ? 'Your score passed, but it could not be saved, so it does not count yet.'
              : isLast
                ? 'That was the last step. You have mastered the whole dance.'
                : `Step ${result.stepIndex + 2} is unlocked.`
            : 'You need a score over 80 to master this step and unlock the next one.'}
        </Text>
        {progressLine && <Text style={type.caption}>{progressLine}</Text>}
      </View>
      {result.progress_error && <Text style={styles.warning}>{result.progress_error}</Text>}
      {unlocked ? (
        <>
          <PrimaryButton label={isLast ? 'Back to steps' : `Go to step ${result.stepIndex + 2}`} onPress={onNext} arrow={false} />
          <PrimaryButton label="Record again" variant="outline" onPress={onAgain} arrow={false} />
        </>
      ) : (
        <>
          <PrimaryButton label="Record again" onPress={onAgain} arrow={false} />
          <PrimaryButton label="Back to steps" variant="outline" onPress={onNext} arrow={false} />
        </>
      )}
    </View>
  );
}

/** Without both videos: the annotated still pairs, then plain-text corrections. */
function StillReview({ result }: { result: StepPracticeResult }) {
  const issues = [...(result.visualIssues ?? [])].sort((a, b) => a.practiceTime - b.practiceTime);
  const [index, setIndex] = useState(0);
  const issue = issues[index];
  const weak = result.steps.filter((s) => s.score <= 80).slice(0, 3);
  const at = (seconds: number) => `${seconds.toFixed(1)}s`;
  return (
    <View style={styles.section}>
      {issue && (
        <>
          <Image source={{ uri: issue.referenceImage }} style={styles.still} resizeMode="contain" accessible accessibilityLabel={`Tutorial at ${at(issue.referenceTime)}`} />
          <Text style={type.label}>Tutorial · {at(issue.referenceTime)}</Text>
          <Image source={{ uri: issue.practiceImage }} style={styles.still} resizeMode="contain" accessible accessibilityLabel={`Your recording at ${at(issue.practiceTime)}`} />
          <Text style={type.label}>Your recording · {at(issue.practiceTime)}</Text>
          <ScrollView horizontal contentContainerStyle={styles.marks}>
            {issues.map((item, position) => (
              <Pressable key={item.id} onPress={() => setIndex(position)} accessibilityRole="button" accessibilityState={{ selected: position === index }}
                style={[styles.mark, position === index && styles.markOn]}>
                <Text style={type.label}>{at(item.practiceTime)}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </>
      )}
      {(result.annotations?.length ? result.annotations.map((a) => ({ id: a.id, text: a.message, time: a.practiceTime }))
        : weak.map((s) => ({ id: s.id, text: s.feedback, time: s.start }))).map((item) => (
        <Text key={item.id} style={type.body}>{formatClock(item.time * 1000)} · {item.text}</Text>
      ))}
    </View>
  );
}

function SubScore({ label, value }: { label: string; value?: number | null }) {
  return (
    <View style={styles.subScore}>
      <Text style={[styles.subValue, value != null && { color: scoreColor(value) }]}>{value ?? '–'}</Text>
      <Text style={type.caption}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.background },
  center: { alignItems: 'center', justifyContent: 'center', gap: spacing.lg, padding: spacing.xl },
  container: { paddingTop: spacing.md },
  layout: { gap: spacing.lg },
  columns: { flexDirection: 'row', alignItems: 'flex-start' },
  pane: { flex: 1, minWidth: 0 },
  detail: { ...type.body, color: colors.primary },
  section: { gap: spacing.md },
  panelLabel: { ...type.body, fontSize: 24, lineHeight: 30 },
  reference: { width: '100%', backgroundColor: colors.media, overflow: 'hidden' },
  flipped: { transform: [{ scaleX: -1 }] },
  unavailable: { alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
  unavailableText: { ...type.body, color: colors.onPrimary, textAlign: 'center' },
  clipControls: { position: 'absolute', top: 8, right: 8, gap: spacing.xs },
  horizontalControls: { flexDirection: 'row' },
  roundButton: { ...ink, borderRadius: 24, width: 48, height: 48, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
  roundOn: { backgroundColor: colors.surface },
  prompt: { ...editorial, backgroundColor: colors.periwinkle, padding: spacing.lg, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  cameraIcon: { ...ink, width: 52, height: 52, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
  promptTitle: { ...type.section, textAlign: 'center' },
  description: { ...type.body, textAlign: 'center', color: colors.muted },
  warning: { ...type.body, color: colors.bad },
  note: { ...type.caption },
  scoreRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginTop: spacing.md },
  scoreLabel: { ...type.label, color: colors.muted },
  bigScore: { ...type.body, fontSize: 32, lineHeight: 40 },
  subScores: { flexDirection: 'row', gap: spacing.sm },
  subScore: { flex: 1, gap: 2 },
  subValue: { ...type.bold, fontSize: 18 },
  passBox: { gap: spacing.xs, paddingVertical: spacing.sm },
  passHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  passSuccess: {},
  passRetry: {},
  passTitle: { ...type.body, fontSize: 24, lineHeight: 30, flexShrink: 1 },
  still: { width: '100%', height: 180, backgroundColor: colors.media },
  marks: { flexDirection: 'row', gap: spacing.sm },
  mark: { ...ink, minHeight: 48, paddingHorizontal: spacing.md, justifyContent: 'center', backgroundColor: colors.surface },
  markOn: { backgroundColor: colors.lime },
});
