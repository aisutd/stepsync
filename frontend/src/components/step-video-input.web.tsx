import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Pending } from '@/components/pending';
import { PrimaryButton } from '@/components/primary-button';
import { openBrowserCamera } from '@/lib/browser-camera';
import { captureSeconds, COUNTDOWN_SECONDS, fitRect, formatElapsed, INLINE_FALLBACK_SECONDS, LANDSCAPE_CAMERA } from '@/lib/capture';
import { colors, ink, spacing, type } from '@/theme';
import type { StepVideoInputProps } from './step-video-input.types';

type Phase = 'idle' | 'requesting' | 'ready' | 'countdown' | 'recording' | 'saving';
const MIME_TYPES = ['video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

/**
 * The inline browser recorder on the practice page. The live frame takes the tutorial's shape inside
 * the preview slot. 3, 2, 1 (the tutorial holds its first frame), then capture runs from
 * MediaRecorder's start event for the step's length plus ten seconds (15 s without a step).
 */
export function StepVideoInput({ step, hasVideo, interval, ratio, disabled, onBeforeStart, onRecorded, onActiveChange, onPhase, previewHeight = 332, startToken = 0 }: StepVideoInputProps) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [phaseStartedAt, setPhaseStartedAt] = useState(Date.now);
  const [elapsed, setElapsed] = useState(0);
  const [count, setCount] = useState(COUNTDOWN_SECONDS);
  const limitSeconds = captureSeconds(interval, INLINE_FALLBACK_SECONDS);
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const preview = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const captureStart = useRef<number | null>(null);
  const stoppedAt = useRef<number | null>(null);
  const deadline = useRef<ReturnType<typeof setTimeout> | null>(null);
  const generation = useRef(0);
  const callbacks = useRef({ onRecorded, onActiveChange, onPhase });
  callbacks.current = { onRecorded, onActiveChange, onPhase };

  const enter = (next: Phase) => {
    setPhase(next);
    setPhaseStartedAt(Date.now());
    if (next === 'countdown' || next === 'recording') callbacks.current.onPhase?.({ phase: next, run: generation.current });
    else if (next === 'saving') callbacks.current.onPhase?.({ phase: 'stopped', run: generation.current });
    else callbacks.current.onPhase?.({ phase: 'idle', run: generation.current });
  };
  const clearDeadline = () => {
    if (deadline.current) clearTimeout(deadline.current);
    deadline.current = null;
  };

  const releaseCamera = useCallback(() => {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    if (preview.current) preview.current.srcObject = null;
  }, []);

  const discard = useCallback(() => {
    generation.current++;
    clearDeadline();
    const active = recorder.current;
    recorder.current = null;
    if (active && active.state !== 'inactive') active.stop();
    releaseCamera();
  }, [releaseCamera]);

  useFocusEffect(useCallback(() => () => {
    discard();
    setPhase('idle');
    callbacks.current.onPhase?.({ phase: 'idle', run: generation.current });
    callbacks.current.onActiveChange(false);
  }, [discard]));

  useEffect(() => {
    if ((phase === 'ready' || phase === 'countdown' || phase === 'recording') && preview.current && stream.current) preview.current.srcObject = stream.current;
  }, [phase, width]);

  useEffect(() => {
    if (phase !== 'recording') return;
    const timer = setInterval(() => {
      if (captureStart.current !== null) setElapsed((Date.now() - captureStart.current) / 1000);
    }, 200);
    return () => clearInterval(timer);
  }, [phase]);

  async function enableCamera() {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Camera recording is unavailable in this browser. Open StepSync on localhost or HTTPS in a browser that supports recording.');
      return;
    }
    const id = ++generation.current;
    enter('requesting');
    callbacks.current.onActiveChange(true);
    try {
      const media = await openBrowserCamera({ facingMode: 'user' }, () => id === generation.current);
      if (!media) return;
      stream.current = media;
      enter('ready');
    } catch (e) {
      if (id !== generation.current) return;
      releaseCamera();
      enter('idle');
      callbacks.current.onActiveChange(false);
      setError(e instanceof Error && e.name === 'NotAllowedError'
        ? 'Camera access was denied. Allow camera access in your browser, then try again.'
        : 'Could not open your camera. Check that it is connected and not being used by another app, then try again.');
    }
  }

  async function startCountdown() {
    if (!stream.current || phase !== 'ready') return;
    const id = generation.current;
    enter('countdown');
    for (let n = COUNTDOWN_SECONDS; n >= 1; n--) {
      setCount(n);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (id !== generation.current) return;
    }
    startRecording(id);
  }

  function cancelCountdown() {
    generation.current++;
    enter('ready');
  }

  function stop() {
    const capture = recorder.current;
    if (!capture || capture.state !== 'recording') return;
    clearDeadline();
    stoppedAt.current = Date.now();
    enter('saving');
    capture.stop();
  }

  function startRecording(id: number) {
    if (!stream.current) return;
    const chunks: Blob[] = [];
    try {
      const mimeType = MIME_TYPES.find((value) => MediaRecorder.isTypeSupported(value));
      const capture = new MediaRecorder(stream.current, mimeType ? { mimeType } : undefined);
      recorder.current = capture;
      captureStart.current = null;
      stoppedAt.current = null;
      setElapsed(0);
      capture.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      capture.onstart = () => {
        if (id !== generation.current || recorder.current !== capture || captureStart.current !== null) return;
        captureStart.current = Date.now();
        enter('recording');
        deadline.current = setTimeout(() => { if (id === generation.current) stop(); }, limitSeconds * 1000);
      };
      capture.onerror = () => {
        if (id !== generation.current) return;
        discard();
        setError('Recording failed. Please try again.');
        enter('idle');
        callbacks.current.onActiveChange(false);
      };
      capture.onstop = () => {
        if (id !== generation.current) return;
        const started = captureStart.current;
        const durationMs = started === null ? null : Math.min(limitSeconds * 1000, (stoppedAt.current ?? Date.now()) - started);
        const type = capture.mimeType || chunks[0]?.type || 'video/webm';
        const blob = new Blob(chunks, { type });
        recorder.current = null;
        releaseCamera();
        enter('idle');
        callbacks.current.onActiveChange(false);
        if (!blob.size) return setError('No video was captured. Please try again.');
        callbacks.current.onRecorded({
          uri: URL.createObjectURL(blob),
          fileName: `step-${step + 1}-${Date.now()}.${type.includes('mp4') ? 'mp4' : 'webm'}`,
          mimeType: type.split(';')[0],
          durationMs,
        });
      };
      capture.start(250);
    } catch {
      discard();
      enter('idle');
      callbacks.current.onActiveChange(false);
      setError('Your browser could not start recording. Please try another browser.');
    }
  }

  const enableRef = useRef(enableCamera);
  enableRef.current = enableCamera;
  useEffect(() => { if (startToken > 0) void enableRef.current(); }, [startToken]);

  const frame = fitRect(width, previewHeight, ratio ?? LANDSCAPE_CAMERA);
  const live = phase === 'ready' || phase === 'countdown' || phase === 'recording' || phase === 'saving';
  const record = () => (onBeforeStart ? onBeforeStart(() => void enableCamera()) : void enableCamera());

  return (
    <View style={styles.content} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {live && (
        <View style={[styles.slot, { height: previewHeight }]}>
          <View style={[styles.camera, { width: frame.width, height: frame.height }]}>
            <video ref={preview} autoPlay muted playsInline aria-label="Live camera preview"
              style={{ width: '100%', height: '100%', objectFit: 'contain', transform: 'scaleX(-1)', background: colors.media }} />
            {phase === 'countdown' && <View style={styles.center}><Text accessibilityLiveRegion="assertive" style={styles.countdown}>{count}</Text></View>}
          </View>
          {phase === 'recording' && <View style={styles.timerRow}><View style={styles.recDot} /><Text style={styles.timer}>{formatElapsed(elapsed)}</Text></View>}
        </View>
      )}
      {phase === 'ready' && <Text style={styles.hint}>Keep your whole body in frame. Recording stops {limitSeconds % 1 ? `${limitSeconds.toFixed(2)}` : limitSeconds} seconds after it starts.</Text>}
      {phase === 'idle' && <PrimaryButton label={error ? 'Try again' : hasVideo ? 'Record again' : 'Record video'} arrow={false} disabled={disabled}
        variant={hasVideo && !error ? 'outline' : 'primary'} onPress={record} />}
      {phase === 'ready' && <PrimaryButton label="Test my step · 3 second countdown" arrow={false} onPress={() => void startCountdown()} />}
      {phase === 'countdown' && <PrimaryButton label="Cancel countdown" variant="outline" arrow={false} onPress={cancelCountdown} />}
      {phase === 'recording' && <PrimaryButton label="Stop recording" arrow={false} onPress={stop} />}
      {(phase === 'ready' || phase === 'countdown' || phase === 'recording') && (
        <Pressable accessibilityRole="button" onPress={() => { discard(); enter('idle'); callbacks.current.onActiveChange(false); }} style={styles.cancel}>
          <Text style={styles.cancelText}>Close camera</Text>
        </Pressable>
      )}
      {error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      {phase === 'requesting' && <Pending size={104} priority={3} startedAt={phaseStartedAt} label="Opening your camera…"
        long="Waiting for camera access. Check your browser permission prompt." onCancel={() => { discard(); enter('idle'); callbacks.current.onActiveChange(false); }} />}
      {phase === 'saving' && <Pending size={104} priority={3} startedAt={phaseStartedAt} label="Saving your recording…" long="Saving your recording. Just a moment…" />}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { gap: spacing.md },
  slot: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#000000', overflow: 'hidden' },
  camera: { overflow: 'hidden' },
  center: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  countdown: { fontFamily: 'ComicNeueBold', fontSize: 80, lineHeight: 92, color: colors.onPrimary, textAlign: 'center' },
  timerRow: { position: 'absolute', bottom: 8, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: spacing.sm },
  recDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primary },
  timer: { ...type.bold, color: colors.onPrimary, fontVariant: ['tabular-nums'] },
  hint: { ...type.caption, textAlign: 'center' },
  cancel: { ...ink, minHeight: 48, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.surface },
  cancelText: { ...type.label },
  error: { ...type.body, fontSize: 14, lineHeight: 20, color: colors.bad },
});
