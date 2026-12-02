import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { PickedVideo } from '@/api/types';
import { Pending } from '@/components/pending';
import { StepClip, type ClipSequence } from '@/components/step-clip';
import { openBrowserCamera } from '@/lib/browser-camera';
import { captureSeconds, COUNTDOWN_SECONDS, fitRect, formatElapsed, FULLSCREEN_FALLBACK_SECONDS, LANDSCAPE_CAMERA,
  parseRatio, validInterval } from '@/lib/capture';
import { recordRecent, SAMPLE } from '@/lib/recent';
import { recordingKey, useSession } from '@/state/session';
import { colors, spacing, type } from '@/theme';

const SHUTTER = 78;
const SPEEDS = [1, 0.5, 0.25] as const;
const MIME_TYPES = ['video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

/** `arming`: MediaRecorder.start() was called and its start event hasn't arrived (tutorial still held). */
type Phase = 'starting' | 'idle' | 'countdown' | 'arming' | 'recording' | 'saving' | 'failed';
/** Without MediaRecorder's start event by then, recording didn't really start. */
const RECORD_START_TIMEOUT_MS = 8000;

/**
 * Browser version of the full-screen camera (record.tsx is the phone version). Same params and
 * result. The tutorial fills the top half; the webcam is contained in a tutorial-shaped frame in
 * the bottom half (16:9 without a tutorial). Capture time starts at MediaRecorder's start event and
 * a deadline, separate from the on-screen timer, stops it at the step's length plus ten seconds.
 */
export default function RecordScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{
    slot?: string; step?: string; key?: string; danceId?: string; clip?: string; clipStart?: string; clipEnd?: string; ratio?: string;
  }>();
  const practiceTake = !!params.step;
  const interval = validInterval(params.clipStart, params.clipEnd);
  const limitSeconds = captureSeconds(practiceTake ? interval : null, FULLSCREEN_FALLBACK_SECONDS);
  const target = params.slot === 'reference' ? 'reference' : 'practice';
  const { userId, setReference, setPractice, setStepRecording, tutorialMirrored, setTutorialMirrored } = useSession();

  const preview = useRef<HTMLVideoElement | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const generation = useRef(0);
  const captureStart = useRef<number | null>(null);
  const stoppedAt = useRef<number | null>(null);
  const deadline = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [phase, setPhase] = useState<Phase>('starting');
  const [startingAt, setStartingAt] = useState(Date.now);
  const [count, setCount] = useState(COUNTDOWN_SECONDS);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [selfie, setSelfie] = useState(true);
  const [ratio, setRatio] = useState(parseRatio(params.ratio) ?? 1);
  const [sequence, setSequence] = useState<ClipSequence>('loop');
  const [sequenceKey, setSequenceKey] = useState(0);
  const [muted, setMuted] = useState(true);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const [stage, setStage] = useState({ width: 0, height: 0 });

  const clearDeadline = () => {
    if (deadline.current) clearTimeout(deadline.current);
    deadline.current = null;
  };
  const phaseRef = useRef<Phase>('starting');
  phaseRef.current = phase;

  const stopCamera = useCallback(() => {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
  }, []);

  const startCamera = useCallback(async () => {
    setError(null);
    const id = ++generation.current;
    setPhase('starting');
    setStartingAt(Date.now());
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('This browser can\'t record video. Open StepSync on localhost or HTTPS in Chrome, Edge, Firefox or Safari.');
      setPhase('failed');
      return;
    }
    try {
      const media = await openBrowserCamera({ facingMode: 'user', width: 1280, height: 720 }, () => id === generation.current, false);
      if (!media) return;
      stream.current = media;
      setSelfie(media.getVideoTracks()[0]?.getSettings().facingMode !== 'environment');
      if (preview.current) preview.current.srcObject = media;
      setPhase('idle');
    } catch (e) {
      if (id !== generation.current) return;
      setError(
        e instanceof Error && e.name === 'NotAllowedError'
          ? 'Camera access was blocked. Allow the camera for this site in your browser (the camera icon in the address bar), then try again.'
          : 'Could not open your camera. Check that it is connected and not being used by another app, then try again.',
      );
      setPhase('failed');
    }
  }, []);

  useFocusEffect(useCallback(() => {
    void startCamera();
    return () => {
      generation.current++;
      clearDeadline();
      if (recorder.current && recorder.current.state !== 'inactive') recorder.current.stop();
      recorder.current = null;
      stopCamera();
    };
  }, [startCamera, stopCamera]));

  useEffect(() => {
    if (preview.current && stream.current && phase !== 'starting' && phase !== 'failed') preview.current.srcObject = stream.current;
  }, [phase, stage.width]);

  // The on-screen clock only displays; the deadline below stops capture.
  useEffect(() => {
    if (phase !== 'recording') return;
    const timer = setInterval(() => {
      if (captureStart.current !== null) setElapsed((Date.now() - captureStart.current) / 1000);
    }, 200);
    return () => clearInterval(timer);
  }, [phase]);

  // Backgrounded tab: cancel a countdown, discard a partial take.
  useEffect(() => {
    const onHidden = () => {
      if (!document.hidden) return;
      if (phase === 'countdown' || phase === 'arming' || phase === 'recording') {
        const wasRecording = phase === 'recording';
        generation.current++;
        clearDeadline();
        if (recorder.current && recorder.current.state !== 'inactive') recorder.current.stop();
        recorder.current = null;
        // A run that had started stays paused; before capture, the preview loop comes back.
        setSequence(wasRecording ? 'pause' : 'loop');
        setPhase('idle');
        if (wasRecording) setError('Recording stopped because the page was hidden. Record the step again.');
      }
    };
    document.addEventListener('visibilitychange', onHidden);
    return () => document.removeEventListener('visibilitychange', onHidden);
  }, [phase]);

  function stop() {
    const capture = recorder.current;
    if (!capture || capture.state !== 'recording') return;
    clearDeadline();
    stoppedAt.current = Date.now();
    setPhase('saving');
    // The run is over: freeze the tutorial where it is.
    setSequence('pause');
    capture.stop();
  }

  async function startCountdown() {
    if (phase !== 'idle') return;
    const id = generation.current;
    setError(null);
    setPhase('countdown');
    setSequence('hold');
    for (let n = COUNTDOWN_SECONDS; n > 0; n--) {
      setCount(n);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (id !== generation.current) return;
    }
    record(id);
  }

  function cancelCountdown() {
    // The camera stream stays open; only the countdown run is invalidated.
    generation.current++;
    setSequence('loop');
    setPhase('idle');
  }

  function record(id: number) {
    if (!stream.current) return;
    const chunks: Blob[] = [];
    const mimeType = MIME_TYPES.find((value) => MediaRecorder.isTypeSupported(value));
    let capture: MediaRecorder;
    try {
      capture = new MediaRecorder(stream.current, mimeType ? { mimeType } : undefined);
    } catch {
      setError('Your browser could not start recording. Try another browser.');
      setPhase('idle');
      return;
    }
    recorder.current = capture;
    captureStart.current = null;
    stoppedAt.current = null;
    setElapsed(0);
    capture.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    // Confirmed capture: indicator, clock and the tutorial (once, 1×, first frame) start together.
    capture.onstart = () => {
      if (id !== generation.current || recorder.current !== capture || captureStart.current !== null) return;
      clearDeadline();
      captureStart.current = Date.now();
      setElapsed(0);
      setSequenceKey(id);
      setSequence('once');
      setPhase('recording');
      deadline.current = setTimeout(() => { if (id === generation.current) stop(); }, limitSeconds * 1000);
    };
    capture.onerror = () => {
      if (id !== generation.current) return;
      clearDeadline();
      recorder.current = null;
      setError('Recording failed. Please try again.');
      setSequence('loop');
      setPhase('idle');
    };
    capture.onstop = () => {
      if (id !== generation.current) return;
      recorder.current = null;
      if (captureStart.current === null) {
        setSequence('loop');
        setPhase('idle');
        return;
      }
      const type = capture.mimeType || chunks[0]?.type || 'video/webm';
      const blob = new Blob(chunks, { type });
      if (!blob.size) {
        setError('No video was captured. Please try again.');
        setSequence('loop');
        setPhase('idle');
        return;
      }
      // Finalization time is not capture time.
      const started = captureStart.current;
      const durationMs = started === null ? null : Math.min(limitSeconds * 1000, (stoppedAt.current ?? Date.now()) - started);
      const video: PickedVideo = {
        uri: URL.createObjectURL(blob),
        fileName: `${target}-${Date.now()}.${type.includes('mp4') ? 'mp4' : 'webm'}`,
        mimeType: type.split(';')[0],
        durationMs,
      };
      if (practiceTake && target === 'practice') {
        setStepRecording(params.key || recordingKey(null, Math.max(0, Number(params.step) - 1)), video);
        void recordRecent(userId, params.danceId || SAMPLE);
      } else if (target === 'reference') setReference(video);
      else setPractice(video);
      stopCamera();
      close();
    };
    // Asked to record, not yet recording: the tutorial stays held on its first frame.
    setPhase('arming');
    deadline.current = setTimeout(() => {
      if (id !== generation.current || phaseRef.current !== 'arming') return;
      generation.current++;
      recorder.current = null;
      if (capture.state !== 'inactive') capture.stop();
      setSequence('loop');
      setPhase('idle');
      setError("Recording didn't start. Try again.");
    }, RECORD_START_TIMEOUT_MS);
    try {
      capture.start(1000);
    } catch {
      clearDeadline();
      recorder.current = null;
      setError('Your browser could not start recording. Try again.');
      setSequence('loop');
      setPhase('idle');
    }
  }

  function cancelArming() {
    generation.current++;
    clearDeadline();
    const capture = recorder.current;
    recorder.current = null;
    if (capture && capture.state !== 'inactive') capture.stop();
    setSequence('loop');
    setPhase('idle');
  }

  function close() {
    generation.current++;
    clearDeadline();
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }

  function onShutter() {
    if (phase === 'idle') void startCountdown();
    else if (phase === 'countdown') cancelCountdown();
    else if (phase === 'arming') cancelArming();
    else if (phase === 'recording') stop();
  }

  const half = stage.height / 2;
  const band = 20 + SHUTTER + 34;
  const pane = practiceTake ? { top: half, height: Math.max(0, stage.height - band - half) } : { top: 0, height: Math.max(0, stage.height - band) };
  const frame = fitRect(stage.width, pane.height, practiceTake ? ratio : LANDSCAPE_CAMERA);
  const playable = !!params.clip;

  return (
    <View style={styles.fill} onLayout={({ nativeEvent }) => setStage({ width: nativeEvent.layout.width, height: nativeEvent.layout.height })}>
      {practiceTake && stage.height > 0 && (
        <View style={[styles.tutorialPane, { height: half }]}>
          {playable ? (
            <StepClip testID="step-clip" source={params.clip ?? null} startMs={interval?.startMs ?? 0} endMs={interval?.endMs ?? 0}
              muted={muted} playbackRate={speed} mirrored={tutorialMirrored} sequence={sequence} sequenceKey={sequenceKey}
              onAspect={setRatio} style={StyleSheet.absoluteFill} />
          ) : (
            <View style={styles.placeholder}>
              <Ionicons name="film-outline" size={28} color={colors.muted} />
              <Text style={styles.placeholderText}>Step clip unavailable</Text>
            </View>
          )}
          <View style={styles.divider} />
        </View>
      )}

      {stage.width > 0 && phase !== 'failed' && (
        <View style={[styles.cameraFrame, { width: frame.width, height: frame.height, left: (stage.width - frame.width) / 2, top: pane.top + (pane.height - frame.height) / 2 }]}>
          <video ref={preview} autoPlay muted playsInline aria-label="Live camera preview"
            style={{ width: '100%', height: '100%', objectFit: 'contain', background: '#000', transform: selfie ? 'scaleX(-1)' : undefined }} />
          {phase === 'countdown' && <View style={styles.center}><Text accessibilityLiveRegion="assertive" style={styles.countdown}>{count}</Text></View>}
        </View>
      )}

      {error && (phase === 'failed' || phase === 'idle') && (
        <View style={[styles.message, { bottom: band + 12 }]}>
          <Text accessibilityRole="alert" style={styles.messageText}>{error}</Text>
          {phase === 'failed' && (
            <Pressable onPress={startCamera} accessibilityRole="button" style={styles.primary}>
              <Text style={styles.primaryText}>Try again</Text>
            </Pressable>
          )}
        </View>
      )}

      <Pressable onPress={close} accessibilityRole="button" accessibilityLabel="Back" style={[styles.round, styles.back]}>
        <Ionicons name="arrow-back" size={22} color={colors.text} />
      </Pressable>
      {practiceTake && playable && (
        <View style={styles.tutorialControls}>
          <Pressable onPress={() => setMuted((m) => !m)} accessibilityRole="button" accessibilityLabel={muted ? 'Turn tutorial sound on' : 'Mute tutorial'} style={styles.round}>
            <Ionicons name={muted ? 'volume-mute' : 'volume-high'} size={20} color={colors.text} />
          </Pressable>
          <Pressable onPress={() => setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length])} disabled={phase !== 'idle'}
            accessibilityRole="button" accessibilityLabel={`Tutorial speed ${speed}×`} style={[styles.round, phase !== 'idle' && styles.dim]}>
            <Text style={type.label}>{phase === 'idle' ? `${speed}×` : '1×'}</Text>
          </Pressable>
          <Pressable onPress={() => setTutorialMirrored(!tutorialMirrored)} accessibilityRole="switch" accessibilityState={{ checked: tutorialMirrored }}
            accessibilityLabel="Mirror tutorial" style={[styles.round, tutorialMirrored && styles.roundOn]}>
            <Ionicons name="swap-horizontal" size={20} color={colors.text} />
          </Pressable>
        </View>
      )}

      <View style={styles.bottom} pointerEvents="box-none">
        <View style={styles.status}>
          {phase === 'recording' && <><View style={styles.recDot} /><Text style={styles.timer}>{formatElapsed(elapsed)}</Text></>}
          {phase === 'saving' && <Text style={styles.hint}>Saving your recording…</Text>}
          {phase === 'idle' && !error && <Text style={styles.hint}>Step back so your whole body is in frame.</Text>}
        </View>
        <Pressable
          onPress={onShutter}
          disabled={phase === 'starting' || phase === 'saving' || phase === 'failed'}
          accessibilityRole="button"
          accessibilityLabel={phase === 'recording' ? 'Stop recording' : phase === 'countdown' ? 'Cancel countdown' : phase === 'arming' ? 'Cancel recording' : 'Start recording'}
          style={[styles.shutter, (phase === 'starting' || phase === 'saving' || phase === 'failed') && styles.dim]}
        >
          <View style={phase === 'recording' || phase === 'saving' ? styles.stopSquare : styles.recCircle} />
        </Pressable>
      </View>

      {phase === 'starting' && <Pending size={104} priority={3} startedAt={startingAt} label="Starting your camera…"
        long="Waiting for the camera. Check your browser permission prompt." onCancel={close} />}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#000000', overflow: 'hidden' },
  tutorialPane: { position: 'absolute', top: 0, left: 0, right: 0, backgroundColor: '#000000' },
  divider: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 1, backgroundColor: '#3A3840' },
  placeholder: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  placeholderText: { ...type.body, color: colors.hairline },
  cameraFrame: { position: 'absolute', overflow: 'hidden', backgroundColor: '#000000' },
  center: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  countdown: { fontFamily: 'ComicNeueBold', color: colors.onPrimary, fontSize: 96, lineHeight: 110, textAlign: 'center' },
  round: { width: 48, height: 48, borderRadius: 24, borderWidth: 2, borderColor: colors.border, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
  roundOn: { backgroundColor: colors.lime },
  back: { position: 'absolute', top: 12, left: 16 },
  tutorialControls: { position: 'absolute', top: 12, right: 16, gap: spacing.sm },
  dim: { opacity: 0.45 },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 20, alignItems: 'center', gap: spacing.sm },
  status: { minHeight: 26, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.xl },
  recDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primary },
  timer: { ...type.bold, color: colors.onPrimary, fontSize: 18, fontVariant: ['tabular-nums'] },
  hint: { ...type.caption, color: colors.onPrimary, textAlign: 'center' },
  shutter: { width: SHUTTER, height: SHUTTER, borderRadius: SHUTTER / 2, borderWidth: 4, borderColor: colors.onPrimary, alignItems: 'center', justifyContent: 'center' },
  recCircle: { width: 62, height: 62, borderRadius: 31, backgroundColor: '#B21845' },
  stopSquare: { width: 30, height: 30, borderRadius: 6, backgroundColor: '#B21845' },
  message: { position: 'absolute', left: 24, right: 24, alignItems: 'center', gap: spacing.md },
  messageText: { ...type.body, color: colors.onPrimary, textAlign: 'center', maxWidth: 420 },
  primary: { minHeight: 48, paddingHorizontal: spacing.xl, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  primaryText: { ...type.bold, color: colors.onPrimary },
});
