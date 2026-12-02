import { openBrowserCamera } from '@/lib/browser-camera';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';

import type { PickedVideo } from '@/api/types';
import { Pending } from '@/components/editorial';
import { captureStyles as styles } from '@/components/record-style';
import { StepClip } from '@/components/step-clip';
import { recordingKey, useSession } from '@/state/session';
import { colors } from '@/theme';

const COUNTDOWN_SECONDS = 3;
const MAX_SECONDS = 180;
const MIME_TYPES = ['video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];

type Phase = 'starting' | 'idle' | 'countdown' | 'recording' | 'saving' | 'failed';

/**
 * Browser version of the camera screen (record.tsx is the phone version): films with the computer's
 * webcam using getUserMedia and MediaRecorder. Same params and result as the phone version:
 *   ?slot=reference|practice        sets the Practice tab's reference or practice video
 *   ?step=N&key=…&clip=…            a step recording, with the step's clip shown above the camera
 * Browsers only allow the camera on localhost or HTTPS.
 */
export default function RecordScreen() {
  const router = useRouter();
  const { slot, step, key, clip, clipStart, clipEnd } = useLocalSearchParams<{
    slot?: string;
    step?: string;
    key?: string;
    clip?: string;
    clipStart?: string;
    clipEnd?: string;
  }>();
  const target = slot === 'reference' ? 'reference' : 'practice';
  const { setReference, setPractice, setStepRecording } = useSession();

  const preview = useRef<HTMLVideoElement | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const generation = useRef(0);
  const startedAt = useRef(0);
  const [phase, setPhase] = useState<Phase>('starting');
  const [count, setCount] = useState(COUNTDOWN_SECONDS);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [silent, setSilent] = useState(false);
  const [mirrored, setMirrored] = useState(true);

  const stopCamera = useCallback(() => {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
  }, []);

  const startCamera = useCallback(async () => {
    setError(null);
    const id = ++generation.current;
    setPhase('starting');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('This browser can\'t record video. Open StepSync on localhost or HTTPS in Chrome, Edge, Firefox or Safari.');
      setPhase('failed');
      return;
    }
    try {
      const media = await openBrowserCamera({ facingMode: 'user', width: 1280, height: 720 }, () => id === generation.current);
      if (!media) return;
      stream.current = media;
      setSilent(media.getAudioTracks().length === 0);
      setMirrored(media.getVideoTracks()[0]?.getSettings().facingMode !== 'environment');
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
      if (recorder.current && recorder.current.state !== 'inactive') recorder.current.stop();
      stopCamera();
    };
  }, [startCamera, stopCamera]));

  useEffect(() => {
    if (phase !== 'recording') return;
    const timer = setInterval(() => {
      const seconds = (Date.now() - startedAt.current) / 1000;
      setElapsed(seconds);
      if (seconds >= MAX_SECONDS && recorder.current?.state === 'recording') {
        setPhase('saving');
        recorder.current.stop();
      }
    }, 250);
    return () => clearInterval(timer);
  }, [phase]);

  async function startCountdown() {
    const id = generation.current;
    setPhase('countdown');
    for (let n = COUNTDOWN_SECONDS; n > 0; n--) {
      setCount(n);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (id !== generation.current) return;
    }
    record();
  }

  function record() {
    if (!stream.current) return;
    const id = generation.current;
    const chunks: Blob[] = [];
    const mimeType = MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
    const capture = new MediaRecorder(stream.current, mimeType ? { mimeType } : undefined);
    recorder.current = capture;
    capture.ondataavailable = (event) => event.data.size && chunks.push(event.data);
    capture.onerror = () => {
      if (id !== generation.current) return;
      setError('Recording failed. Please try again.');
      setPhase('idle');
    };
    capture.onstop = () => {
      if (id !== generation.current) return;
      recorder.current = null;
      const type = capture.mimeType || chunks[0]?.type || 'video/webm';
      const blob = new Blob(chunks, { type });
      if (!blob.size) {
        setError('No video was captured. Please try again.');
        setPhase('idle');
        return;
      }
      const ext = type.includes('mp4') ? 'mp4' : 'webm';
      const video: PickedVideo = {
        uri: URL.createObjectURL(blob),
        fileName: `${target}-${Date.now()}.${ext}`,
        mimeType: type.split(';')[0],
        durationMs: Date.now() - startedAt.current,
      };
      if (step && target === 'practice') setStepRecording(key || recordingKey(null, Math.max(0, Number(step) - 1)), video);
      else if (target === 'reference') setReference(video);
      else setPractice(video);
      stopCamera();
      close();
    };
    startedAt.current = Date.now();
    setElapsed(0);
    capture.start(1000);
    setPhase('recording');
  }

  function close() {
    generation.current++;
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }

  function onShutter() {
    if (phase === 'idle') startCountdown();
    else if (phase === 'recording' && recorder.current?.state === 'recording') {
      setPhase('saving');
      recorder.current.stop();
    }
  }

  return (
    <View style={styles.fill}>
      <View style={styles.topBar}>
        <Pressable onPress={close} accessibilityRole="button" accessibilityLabel="Close camera" style={styles.round}>
          <Text style={styles.roundLabel}>✕</Text>
        </Pressable>
        {phase === 'recording' ? (
          <View style={styles.timer}>
            <View style={styles.recDot} />
            <Text style={styles.timerText}>
              {Math.floor(elapsed / 60)}:{String(Math.floor(elapsed % 60)).padStart(2, '0')}
            </Text>
          </View>
        ) : (
          <Text style={styles.topTitle}>{target === 'reference' ? 'Record reference' : 'Record practice'}</Text>
        )}
        <View style={styles.balance} />
      </View>

      <View style={styles.stage}>
        {step && (clip ? (
          <StepClip
            testID="step-clip"
            source={clip}
            startMs={Number(clipStart) || 0}
            endMs={Number(clipEnd) || 0}
            muted
            style={styles.stepReference}
          />
        ) : (
          <View style={styles.stepReference}><Image source={require('../../assets/steps/grapevine.png')} resizeMode="contain" accessibilityLabel="Grapevine photo demonstration" style={styles.camera} /></View>
        ))}
        <View style={step ? styles.stepCamera : styles.camera}>
          <video
            ref={preview}
            autoPlay
            muted
            playsInline
            aria-label="Live camera preview"
            style={{ width: '100%', height: '100%', objectFit: 'cover', background: colors.media, transform: mirrored ? 'scaleX(-1)' : undefined }}
          />

          {phase === 'countdown' && <View style={styles.center}><Text accessibilityLiveRegion="assertive" style={styles.countdown}>{count}</Text></View>}
        </View>

        {(phase === 'starting' || phase === 'saving') && <Pending key={phase} overlay
          label={phase === 'starting' ? 'Starting your camera…' : 'Saving your recording…'}
          reassurance={phase === 'starting' ? 'Check your browser’s camera or microphone permission prompt.' : 'The browser is still preparing the video file.'} />}
      </View>
      <View style={styles.bottom}>
        {error ? (
          <View style={styles.cameraMessage}>
            <Text accessibilityRole="alert" style={styles.messageBody}>{error}</Text>
            {phase === 'failed' && (
              <Pressable onPress={startCamera} accessibilityRole="button" style={styles.primary}>
                <Text style={styles.primaryText}>Try again</Text>
              </Pressable>
            )}
          </View>
        ) : (
          phase === 'idle' && (
            <Text style={styles.hint}>
              Step back so your whole body is in frame.{silent ? ' Recording without sound.' : ''}
            </Text>
          )
        )}
        <Pressable
          onPress={onShutter}
          disabled={phase !== 'idle' && phase !== 'recording'}
          accessibilityRole="button"
            accessibilityLabel={phase === 'recording' ? 'Stop recording' : 'Start recording'}
          style={[styles.shutter, phase !== 'idle' && phase !== 'recording' && styles.disabled]}
        >
          <View style={phase === 'recording' ? styles.stopSquare : styles.recCircle} />
        </Pressable>
      </View>
    </View>
  );
}
