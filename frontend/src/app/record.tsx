import Ionicons from '@expo/vector-icons/Ionicons';
import { StatusBar } from 'expo-status-bar';
import { CameraView, useCameraPermissions, type CameraType } from 'expo-camera';
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { PickedVideo } from '@/api/types';
import { Pending } from '@/components/pending';
import { StepClip, type ClipSequence } from '@/components/step-clip';
import { captureSeconds, COUNTDOWN_SECONDS, formatElapsed, FULLSCREEN_FALLBACK_SECONDS, nativeCameraFrame,
  validInterval } from '@/lib/capture';
import { recordRecent, SAMPLE } from '@/lib/recent';
import { recordingKey, useSession } from '@/state/session';
import { colors, spacing, type } from '@/theme';

// If the preview hasn't started by then, say so and offer to restart the camera.
const CAMERA_START_TIMEOUT_MS = 12000;
const SHUTTER = 78;
/** Reference burgundy for the shutter. */
const SHUTTER_RED = '#B21845';
const SPEEDS = [1, 0.5, 0.25] as const;

/** `starting`: the recorder was asked to start and hasn't confirmed capture yet (tutorial still held). */
type Phase = 'idle' | 'countdown' | 'starting' | 'recording' | 'saving';
/** Without a first progress event by then, the recorder didn't really start. */
const RECORD_START_TIMEOUT_MS = 8000;

/**
 * The full-screen practice camera. For a step take the tutorial fills the top half and the live
 * camera sits in the bottom half, fitted to the tutorial's shape and then to a 9:16 portrait frame,
 * so the whole picture (head to feet) is visible and the saved take matches it. Camera only, no
 * microphone. 3, 2, 1, then capture runs for the step's exact length plus ten seconds while the
 * tutorial plays the step once at 1× and holds its last frame.
 */
export default function RecordScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{
    slot?: string; step?: string; key?: string; danceId?: string;
    /** The whole dance video and the step's part of it, shown above the camera. */
    clip?: string; clipStart?: string; clipEnd?: string;
    /** Measured width / height of the tutorial as displayed. */
    ratio?: string;
  }>();
  const practiceTake = !!params.step;
  const interval = validInterval(params.clipStart, params.clipEnd);
  const limitSeconds = captureSeconds(practiceTake ? interval : null, FULLSCREEN_FALLBACK_SECONDS);
  const target = params.slot === 'reference' ? 'reference' : 'practice';
  const { userId, setReference, setPractice, setStepRecording, tutorialMirrored, setTutorialMirrored } = useSession();

  const [permission, requestPermission] = useCameraPermissions();
  const [requesting, setRequesting] = useState(false);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const camera = useRef<CameraView>(null);

  const [facing, setFacing] = useState<CameraType>(practiceTake ? 'front' : 'back');
  const [cameraReady, setCameraReady] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const phaseRef = useRef<Phase>('idle');
  const [count, setCount] = useState(COUNTDOWN_SECONDS);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);
  const [focused, setFocused] = useState(true);
  const cameraAttempt = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [stuck, setStuck] = useState(false);
  const [startingAt, setStartingAt] = useState(Date.now);

  // One run per countdown; anything from an older run (late results included) is ignored.
  const run = useRef(0);
  const discard = useRef(false);
  const stopping = useRef(false);
  const captureStart = useRef<number | null>(null);
  /** When the clock and tutorial started together, at the end of the countdown. */
  const clockStart = useRef<number | null>(null);
  const deadline = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The run whose recorder is live; progress events from any other run are stale. */
  const recorderRun = useRef<number | null>(null);

  // Tutorial: a preview loop before recording, held during the countdown, played once while recording.
  const [sequence, setSequence] = useState<ClipSequence>('loop');
  const [sequenceKey, setSequenceKey] = useState(0);
  const [sequenceOffset, setSequenceOffset] = useState(0);
  const [muted, setMuted] = useState(true);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const [stage, setStage] = useState({ width: 0, height: 0 });

  const setPhaseBoth = (next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  };

  const navigation = useNavigation();
  useEffect(() => {
    const unsubscribe = navigation.addListener('transitionEnd' as never, () => setMounted(true));
    const fallback = setTimeout(() => setMounted(true), 400);
    return () => {
      unsubscribe();
      clearTimeout(fallback);
    };
  }, [navigation]);

  // The on-screen clock runs from confirmed capture, the same instant the tutorial starts.
  useEffect(() => {
    if (phase !== 'recording') return;
    const tick = setInterval(() => {
      if (clockStart.current !== null) setElapsed(Math.min(limitSeconds, (Date.now() - clockStart.current) / 1000));
    }, 100);
    return () => clearInterval(tick);
  }, [phase, limitSeconds]);

  const clearDeadline = () => {
    if (deadline.current) clearTimeout(deadline.current);
    deadline.current = null;
    if (startTimeout.current) clearTimeout(startTimeout.current);
    startTimeout.current = null;
  };

  /** Stop capture exactly once. */
  const stop = useCallback(() => {
    if (phaseRef.current !== 'recording' || stopping.current) return;
    stopping.current = true;
    clearDeadline();
    setPhaseBoth('saving');
    // The run is over: freeze the tutorial where it is.
    setSequence('pause');
    camera.current?.stopRecording();
  }, []);

  /** Leave without keeping anything in progress. */
  const abandon = useCallback(() => {
    const was = phaseRef.current;
    run.current++;
    recorderRun.current = null;
    discard.current = true;
    clearDeadline();
    if (was === 'starting' || was === 'recording') camera.current?.stopRecording();
    setPhaseBoth('idle');
    // A run that had started playing stays paused; before capture, the preview loop comes back.
    setSequence(was === 'recording' || was === 'saving' ? 'pause' : 'loop');
  }, []);

  useFocusEffect(useCallback(() => {
    discard.current = false;
    setFocused(true);
    return () => {
      abandon();
      cameraAttempt.current++;
      setAttempt(cameraAttempt.current);
      setCameraReady(false);
      setFocused(false);
    };
  }, [abandon]));

  // Backgrounding cancels a countdown and discards a partial take.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') return;
      if (phaseRef.current === 'countdown' || phaseRef.current === 'starting' || phaseRef.current === 'recording') {
        const wasRecording = phaseRef.current === 'recording';
        abandon();
        discard.current = false;
        if (wasRecording) setError('Recording stopped because StepSync went to the background. Record the step again.');
      }
    });
    return () => subscription.remove();
  }, [abandon]);

  const cameraAllowed = Boolean(permission?.granted);
  useEffect(() => {
    if (!focused || !mounted || !cameraAllowed || cameraReady) return;
    setStuck(false);
    setStartingAt(Date.now());
    const timer = setTimeout(() => setStuck(true), CAMERA_START_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [focused, mounted, cameraAllowed, cameraReady, attempt]);

  function restartCamera() {
    setStuck(false);
    setError(null);
    setCameraReady(false);
    cameraAttempt.current++;
    setAttempt(cameraAttempt.current);
  }

  function close() {
    abandon();
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }

  async function startCountdown() {
    if (phaseRef.current !== 'idle' || !cameraReady) return;
    const id = ++run.current;
    setError(null);
    discard.current = false;
    setPhaseBoth('countdown');
    // Pause the tutorial on the step's first frame for the whole countdown.
    setSequence('hold');
    for (let n = COUNTDOWN_SECONDS; n > 0; n--) {
      setCount(n);
      await sleep(1000);
      if (id !== run.current) return;
    }
    void record(id);
  }

  /**
   * The recorder confirmed capture `alreadyMs` ago (its first progress event for this run). The
   * capture indicator, the clock and the tutorial (once, 1×, from the step's first frame) start
   * together, and the deadline is armed for the exact capture length. Later events never restart it.
   */
  function onCaptureStart(id: number, alreadyMs: number) {
    if (id !== run.current || recorderRun.current !== id || phaseRef.current !== 'starting' || captureStart.current !== null) return;
    const now = Date.now();
    captureStart.current = now - alreadyMs;
    clockStart.current = now;
    clearDeadline();
    setElapsed(0);
    setSequenceOffset(0);
    setSequenceKey(id);
    setSequence('once');
    setPhaseBoth('recording');
    deadline.current = setTimeout(() => { if (id === run.current) stop(); }, Math.max(0, limitSeconds * 1000 - alreadyMs));
  }

  async function record(id: number) {
    // Asked to record, not yet recording: the tutorial stays held on its first frame.
    setPhaseBoth('starting');
    stopping.current = false;
    captureStart.current = null;
    clockStart.current = null;
    recorderRun.current = id;
    setElapsed(0);
    startTimeout.current = setTimeout(() => {
      if (id !== run.current || phaseRef.current !== 'starting') return;
      // Never confirmed: don't pretend it recorded.
      run.current++;
      recorderRun.current = null;
      discard.current = true;
      camera.current?.stopRecording();
      setPhaseBoth('idle');
      setSequence('loop');
      setError("The camera didn't start recording. Try again.");
    }, RECORD_START_TIMEOUT_MS);
    try {
      const video = await camera.current?.recordAsync({
        // Exact, fractional limit; the JS deadline and progress check stop it at the same moment.
        maxDuration: limitSeconds,
        progressUpdateInterval: 0.1,
        ...(Platform.OS === 'ios' ? { codec: 'avc1' as const } : {}),
      });
      clearDeadline();
      if (recorderRun.current === id) recorderRun.current = null;
      const started = captureStart.current;
      const durationMs = started === null ? null : Math.min(limitSeconds * 1000, Date.now() - started);
      if (discard.current || id !== run.current) return;
      if (!video?.uri || started === null) {
        setPhaseBoth('idle');
        setSequence('loop');
        return;
      }
      const picked = toPickedVideo(video.uri, target, durationMs);
      if (practiceTake && target === 'practice') {
        setStepRecording(params.key || recordingKey(null, Math.max(0, Number(params.step) - 1)), picked);
        void recordRecent(userId, params.danceId || SAMPLE);
      } else if (target === 'reference') setReference(picked);
      else setPractice(picked);
      run.current++;
      router.back();
    } catch (e) {
      clearDeadline();
      if (recorderRun.current === id) recorderRun.current = null;
      if (id !== run.current) return;
      setError(e instanceof Error ? e.message : 'Recording failed. Try again.');
      setPhaseBoth('idle');
      setSequence('loop');
    }
  }

  function onShutter() {
    if (phase === 'idle') void startCountdown();
    else if (phase === 'countdown') {
      run.current++;
      setPhaseBoth('idle');
      setSequence('loop');
    } else if (phase === 'starting') {
      // Cancel before capture was confirmed; nothing is kept.
      abandon();
      discard.current = false;
    } else if (phase === 'recording') stop();
  }

  // --- layout ---------------------------------------------------------------------------
  const split = practiceTake;
  const half = stage.height / 2;
  // The camera owns the whole lower half (or the whole stage); shutter and clock float over it.
  const pane = split ? { top: half, height: Math.max(0, stage.height - half) } : { top: 0, height: stage.height };
  const frame = nativeCameraFrame({ width: stage.width, height: pane.height }, null);
  const frameStyle = {
    position: 'absolute' as const, width: frame.width, height: frame.height,
    left: (stage.width - frame.width) / 2, top: pane.top + (pane.height - frame.height) / 2,
  };
  const playable = !!params.clip;

  const backButton = (
    <Pressable onPress={close} accessibilityRole="button" accessibilityLabel="Back"
      style={[styles.round, { position: 'absolute', top: insets.top + 8, left: insets.left + 12 }]}>
      <Ionicons name="arrow-back" size={22} color={colors.text} />
    </Pressable>
  );

  // Permission hook still reading.
  if (!permission) return (
    <View style={styles.fill}>
      <StatusBar style="light" />
      {backButton}
      <Pending size={112} priority={3} label="Checking camera permissions…" onCancel={close} />
    </View>
  );

  if (!permission.granted) {
    const canAsk = permission.canAskAgain;
    return (
      <View style={styles.fill}>
        <StatusBar style="light" />
        <View style={[styles.permission, { paddingTop: insets.top + 72, paddingBottom: insets.bottom + 24 }]}>
          <Ionicons name="videocam-outline" size={40} color={colors.onPrimary} />
          <Text accessibilityRole="header" style={styles.permissionTitle}>Film your step</Text>
          <Text style={styles.permissionBody}>
            {permissionError ?? (canAsk
              ? 'StepSync uses the camera to film you dancing so it can compare you with the tutorial. Only the camera is used.'
              : 'Camera access is off for StepSync. Turn it on in Settings, then come back here.')}
          </Text>
          <Pressable disabled={requesting} accessibilityRole="button" accessibilityState={{ busy: requesting }}
            onPress={async () => {
              if (!canAsk) return Linking.openSettings();
              if (requesting) return;
              setRequesting(true);
              setPermissionError(null);
              try {
                const result = await requestPermission();
                if (!result.granted) setPermissionError(result.canAskAgain
                  ? 'Camera access was not allowed. Try again when you are ready.'
                  : 'Camera access was denied. Turn it on for StepSync in Settings.');
              } catch {
                setPermissionError('Camera permission could not be requested. Try again or open Settings.');
              } finally {
                setRequesting(false);
              }
            }}
            style={({ pressed }) => [styles.primary, (pressed || requesting) && styles.pressed]}>
            <Text style={styles.primaryText}>{requesting ? 'Waiting for your answer…' : canAsk ? 'Allow camera' : 'Open Settings'}</Text>
          </Pressable>
          <Pressable onPress={close} accessibilityRole="button" style={styles.notNow}>
            <Text style={styles.notNowText}>Not now</Text>
          </Pressable>
        </View>
        {backButton}
      </View>
    );
  }

  return (
    <View style={styles.fill} onLayout={({ nativeEvent }) => setStage({ width: nativeEvent.layout.width, height: nativeEvent.layout.height })}>
      <StatusBar style="light" />
      {split && stage.height > 0 && (
        <View style={[styles.tutorialPane, { height: half }]}>
          {playable ? (
            <StepClip testID="step-clip" source={params.clip ?? null} startMs={interval?.startMs ?? 0} endMs={interval?.endMs ?? 0}
              muted={muted} playbackRate={speed} mirrored={tutorialMirrored} sequence={sequence} sequenceKey={sequenceKey}
              sequenceOffsetMs={sequenceOffset} style={StyleSheet.absoluteFill} />
          ) : (
            <View testID="step-clip-placeholder" style={styles.placeholder}>
              <Ionicons name="film-outline" size={28} color={colors.muted} />
              <Text style={styles.placeholderText}>Step clip coming soon</Text>
            </View>
          )}
          <View style={styles.divider} />
        </View>
      )}

      {mounted && focused && stage.width > 0 && (
        <View style={[frameStyle, styles.cameraFrame]}>
          <CameraView
            key={attempt}
            ref={camera}
            style={StyleSheet.absoluteFill}
            mode="video"
            facing={facing}
            videoQuality="720p"
            active={focused}
            mute
            onCameraReady={() => {
              if (attempt !== cameraAttempt.current) return;
              setCameraReady(true);
              setStuck(false);
            }}
            onRecordingProgress={({ duration }) => {
              const id = run.current;
              // Only the live recorder of the current run counts; stale or invalid events are ignored.
              if (recorderRun.current !== id || !Number.isFinite(duration) || duration < 0) return;
              if (phaseRef.current === 'starting') onCaptureStart(id, duration * 1000);
              else if (phaseRef.current === 'recording' && duration >= limitSeconds) stop();
            }}
            onMountError={(e) => { if (attempt === cameraAttempt.current) setError(`The camera couldn't start: ${e.message}`); }}
          />
          {phase === 'countdown' && (
            <View style={styles.center} pointerEvents="none">
              <Text accessibilityLiveRegion="assertive" style={styles.countdown}>{count}</Text>
            </View>
          )}
        </View>
      )}

      {(stuck || error) && phase === 'idle' && (
        <View style={[styles.message, { top: pane.top + 12, left: insets.left + 20, right: insets.right + 20 }]}>
          <Text accessibilityRole="alert" style={styles.messageText}>
            {error ?? 'The camera isn’t showing. Close other apps that use the camera, check that camera access is on in Settings, then try again.'}
          </Text>
          <Pressable onPress={restartCamera} accessibilityRole="button" style={styles.primary}>
            <Text style={styles.primaryText}>Try again</Text>
          </Pressable>
        </View>
      )}

      {backButton}
      {split && playable && (
        <View style={[styles.tutorialControls, { top: insets.top + 8, right: insets.right + 12 }]}>
          <Pressable onPress={() => setMuted((m) => !m)} accessibilityRole="button" accessibilityLabel={muted ? 'Turn tutorial sound on' : 'Mute tutorial'} style={styles.round}>
            <Ionicons name={muted ? 'volume-mute' : 'volume-high'} size={20} color={colors.text} />
          </Pressable>
          <Pressable onPress={() => setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length])} disabled={phase !== 'idle'}
            accessibilityRole="button" accessibilityLabel={`Tutorial speed ${speed}×`} style={[styles.round, phase !== 'idle' && styles.dim]}>
            <Text style={styles.speed}>{phase === 'idle' ? `${speed}×` : '1×'}</Text>
          </Pressable>
          <Pressable onPress={() => setTutorialMirrored(!tutorialMirrored)} accessibilityRole="switch" accessibilityState={{ checked: tutorialMirrored }}
            accessibilityLabel="Mirror tutorial" style={[styles.round, tutorialMirrored && styles.roundOn]}>
            <Ionicons name="swap-horizontal" size={20} color={colors.text} />
          </Pressable>
        </View>
      )}

      <View style={[styles.bottom, { bottom: insets.bottom + 20, left: insets.left, right: insets.right }]} pointerEvents="box-none">
        <View style={styles.status}>
          {phase === 'recording' || phase === 'saving' ? (
            <>
              <View style={styles.recDot} />
              <Text accessibilityLiveRegion="polite" style={styles.timer}>{formatElapsed(elapsed)}</Text>
            </>
          ) : phase === 'idle' && !error && !stuck ? (
            <Text style={styles.hint} numberOfLines={2}>Step back so your whole body is in frame.</Text>
          ) : null}
        </View>
        <View style={styles.shutterRow}>
          <Pressable
            onPress={onShutter}
            disabled={!cameraReady || phase === 'saving'}
            accessibilityRole="button"
            accessibilityLabel={phase === 'recording' ? 'Stop recording' : phase === 'countdown' ? 'Cancel countdown' : phase === 'starting' ? 'Cancel recording' : 'Start recording'}
            style={[styles.shutter, (!cameraReady || phase === 'saving') && styles.dim]}
          >
            <View style={phase === 'recording' || phase === 'saving' ? styles.stopSquare : styles.recCircle} />
          </Pressable>
          <Pressable onPress={() => { setFacing((f) => (f === 'back' ? 'front' : 'back')); restartCamera(); }} disabled={phase !== 'idle'}
            accessibilityRole="button" accessibilityLabel="Switch camera" style={[styles.round, styles.switch, phase !== 'idle' && styles.dim]}>
            <Ionicons name="camera-reverse-outline" size={22} color={colors.text} />
          </Pressable>
        </View>
      </View>

      {mounted && focused && !cameraReady && !stuck && !error && phase === 'idle' && (
        <Pending size={104} priority={3} startedAt={startingAt} label="Starting your camera…" onCancel={close} />
      )}
    </View>
  );
}

function toPickedVideo(uri: string, target: string, durationMs: number | null): PickedVideo {
  const ext = uri.split('.').pop()?.toLowerCase() ?? 'mp4';
  return {
    uri,
    fileName: `${target}-${Date.now()}.${ext}`,
    mimeType: ext === 'mov' ? 'video/quicktime' : 'video/mp4',
    durationMs,
  };
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#000000' },
  tutorialPane: { position: 'absolute', top: 0, left: 0, right: 0, backgroundColor: '#000000' },
  divider: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 1, backgroundColor: '#3A3840' },
  placeholder: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  placeholderText: { ...type.body, color: colors.hairline },
  cameraFrame: { overflow: 'hidden', backgroundColor: '#000000' },
  center: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  countdown: { fontFamily: 'ComicNeueBold', color: colors.onPrimary, fontSize: 96, lineHeight: 110, textAlign: 'center',
    textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 8 },
  round: { width: 48, height: 48, borderRadius: 24, borderWidth: 2, borderColor: colors.border, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
  // Mirror stays lime in both states; the switch state is carried by the icon and accessibilityState.
  roundOn: { backgroundColor: colors.lime },
  speed: { ...type.label },
  dim: { opacity: 0.45 },
  pressed: { opacity: 0.75 },
  tutorialControls: { position: 'absolute', gap: spacing.sm },
  bottom: { position: 'absolute', alignItems: 'center', gap: spacing.sm },
  status: { minHeight: 26, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.xl },
  recDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primary },
  timer: { ...type.bold, color: colors.onPrimary, fontSize: 18, fontVariant: ['tabular-nums'] },
  hint: { ...type.caption, color: colors.onPrimary, textAlign: 'center' },
  shutterRow: { width: '100%', height: SHUTTER, alignItems: 'center', justifyContent: 'center' },
  shutter: { width: SHUTTER, height: SHUTTER, borderRadius: SHUTTER / 2, borderWidth: 4, borderColor: colors.onPrimary, alignItems: 'center', justifyContent: 'center' },
  recCircle: { width: 62, height: 62, borderRadius: 31, backgroundColor: SHUTTER_RED },
  stopSquare: { width: 30, height: 30, borderRadius: 6, backgroundColor: SHUTTER_RED },
  switch: { position: 'absolute', left: '50%', marginLeft: SHUTTER / 2 + 28 },
  message: { position: 'absolute', alignItems: 'center', gap: spacing.md, padding: spacing.md, backgroundColor: 'rgba(0,0,0,0.75)' },
  messageText: { ...type.body, color: colors.onPrimary, textAlign: 'center' },
  primary: { minHeight: 48, paddingHorizontal: spacing.xl, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  primaryText: { ...type.bold, color: colors.onPrimary, textAlign: 'center' },
  permission: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.lg, paddingHorizontal: spacing.xl },
  permissionTitle: { ...type.title, color: colors.onPrimary, textAlign: 'center' },
  permissionBody: { ...type.body, color: colors.onPrimary, textAlign: 'center', maxWidth: 360 },
  notNow: { minHeight: 48, justifyContent: 'center', paddingHorizontal: spacing.lg },
  notNowText: { ...type.body, color: colors.onPrimary, textDecorationLine: 'underline' },
});
