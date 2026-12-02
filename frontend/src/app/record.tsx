import { StatusBar } from 'expo-status-bar';
import {
  CameraView,
  useCameraPermissions,
  useMicrophonePermissions,
  type CameraType,
} from 'expo-camera';
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { PickedVideo } from '@/api/types';
import { Masthead, Pending } from '@/components/editorial';
import { PrimaryButton } from '@/components/primary-button';
import { captureStyles } from '@/components/record-style';
import { StepClip } from '@/components/step-clip';
import { recordingKey, useSession } from '@/state/session';
import { colors, editorial, spacing, type } from '@/theme';

const COUNTDOWN_SECONDS = 3;
// If the preview hasn't started by then, say so and offer to restart the camera.
const CAMERA_START_TIMEOUT_MS = 12000;
const MAX_SECONDS = 180;

type Phase = 'idle' | 'countdown' | 'recording' | 'saving';

export default function RecordScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { slot, step, key, clip, clipStart, clipEnd } = useLocalSearchParams<{
    slot?: string;
    step?: string;
    /** Session key for a step recording (see recordingKey). */
    key?: string;
    /** The step's part of the tutorial video, shown above the camera. */
    clip?: string;
    clipStart?: string;
    clipEnd?: string;
  }>();
  const clipDuration = (Number(clipEnd) - Number(clipStart)) / 1000;
  const recordingLimit = step && clipDuration > 0
    ? Math.min(MAX_SECONDS, Math.max(2, Math.ceil(clipDuration)))
    : MAX_SECONDS;
  const target = slot === 'reference' ? 'reference' : 'practice';
  const { setReference, setPractice, setStepRecording } = useSession();

  const [cameraPermission, requestCamera] = useCameraPermissions();
  const [micPermission, requestMic] = useMicrophonePermissions();

  const lifecycle = useRef(0);
  const requesting = useRef(false);
  const [permissionWait, setPermissionWait] = useState(false);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const camera = useRef<CameraView>(null);
  const cancelCountdown = useRef(false);
  const discardRecording = useRef(false);
  const startedAt = useRef(0);

  const [facing, setFacing] = useState<CameraType>(step ? 'front' : 'back');
  const [cameraReady, setCameraReady] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [count, setCount] = useState(COUNTDOWN_SECONDS);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // The camera is mounted once the screen has finished sliding in (on iOS a camera started mid-animation
  // can stay black), runs only while this screen is showing, and is remounted by "Try again".
  const [mounted, setMounted] = useState(false);
  const [focused, setFocused] = useState(true);
  const cameraAttempt = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [stuck, setStuck] = useState(false);

  const navigation = useNavigation();
  useEffect(() => {
    const unsubscribe = navigation.addListener('transitionEnd' as never, () => setMounted(true));
    const fallback = setTimeout(() => setMounted(true), 600);
    return () => {
      unsubscribe();
      clearTimeout(fallback);
    };
  }, [navigation]);

  useFocusEffect(
    useCallback(() => {
      discardRecording.current = false;
      setFocused(true);
      return () => {
        lifecycle.current++;
        requesting.current = false;
        discardRecording.current = true;
        cancelCountdown.current = true;
        camera.current?.stopRecording();
        cameraAttempt.current++;
        setAttempt(cameraAttempt.current);
        setPermissionWait(false);
        setCameraReady(false);
        setFocused(false);
      };
    }, []),
  );

  const cameraAllowed = Boolean(cameraPermission?.granted);
  useEffect(() => {
    if (!focused || !mounted || !cameraAllowed || cameraReady || Platform.OS === 'web') return;
    setStuck(false);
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

  // Tick the on-screen timer while recording.
  useEffect(() => {
    if (phase !== 'recording') return;
    const id = setInterval(() => setElapsed((Date.now() - startedAt.current) / 1000), 250);
    return () => clearInterval(id);
  }, [phase]);

  // (The browser uses record.web.tsx instead of this screen.)

  // Permission hooks are still loading.
  if (!cameraPermission || !micPermission) return (
    <View style={styles.permissionScreen}>
      <Masthead onBack={() => router.back()} />
      <Pending fill label="Checking camera permissions…" reassurance="StepSync is still checking access to the camera." />
    </View>
  );

  if (!cameraPermission.granted || permissionWait) {
    const canAsk = cameraPermission.canAskAgain;
    return (
      <Message
        title="Camera access"
        body={permissionError ?? (canAsk ? 'Allow camera access to film your step. Microphone access is optional.' : 'Camera access is blocked. Allow it for StepSync in Settings, then return here.')}
        action={canAsk ? (permissionError ? 'Try again' : 'Allow camera') : 'Open Settings'}
        waiting={permissionWait}
        onAction={async () => {
          if (!canAsk) return Linking.openSettings();
          if (requesting.current) return;
          const id = ++lifecycle.current;
          requesting.current = true;
          setPermissionError(null);
          setPermissionWait(true);
          try {
            const result = await requestCamera();
            if (id !== lifecycle.current) return;
            if (!result.granted) setPermissionError('Camera access was denied. Allow it in Settings or try again.');
            else if (!micPermission.granted && micPermission.canAskAgain) {
              await requestMic().catch(() => {}); // Allow silent recording.
            }
          } catch {
            if (id === lifecycle.current) setPermissionError('Camera permission could not be requested. Try again or open Settings.');
          } finally {
            if (id === lifecycle.current) {
              requesting.current = false;
              setPermissionWait(false);
            }
          }
        }}
        onCancel={() => { lifecycle.current++; router.back(); }}
      />
    );
  }

  async function startCountdown() {
    setError(null);
    cancelCountdown.current = false;
    discardRecording.current = false;
    setPhase('countdown');
    for (let n = COUNTDOWN_SECONDS; n > 0; n--) {
      setCount(n);
      await sleep(1000);
      if (cancelCountdown.current) return setPhase('idle');
    }
    await record();
  }

  async function record() {
    const id = lifecycle.current;
    setPhase('recording');
    setElapsed(0);
    startedAt.current = Date.now();
    try {
      const video = await camera.current?.recordAsync({
        maxDuration: recordingLimit,
        ...(Platform.OS === 'ios' ? { codec: 'avc1' as const } : {}),
      });
      const durationMs = Date.now() - startedAt.current;
      if (discardRecording.current || id !== lifecycle.current) return;
      if (!video?.uri) return setPhase('idle');

      const picked = toPickedVideo(video.uri, target, durationMs);
      if (step && target === 'practice') setStepRecording(key || recordingKey(null, Math.max(0, Number(step) - 1)), picked);
      else if (target === 'reference') setReference(picked);
      else setPractice(picked);
      router.back();
    } catch (e) {
      if (id !== lifecycle.current) return;
      setError(e instanceof Error ? e.message : 'Recording failed.');
      setPhase('idle');
    }
  }

  function onShutter() {
    if (phase === 'idle') startCountdown();
    else if (phase === 'countdown') cancelCountdown.current = true;
    else if (phase === 'recording') {
      setPhase('saving');
      camera.current?.stopRecording();
    }
  }

  return (
    <View style={styles.fill}>
      <StatusBar style="light" />
      <View style={[styles.topBar, { paddingTop: insets.top + 4, paddingLeft: insets.left + spacing.lg, paddingRight: insets.right + spacing.lg }]}>
        <RoundButton
          label="✕"
          accessibilityLabel="Close camera"
          onPress={() => {
            discardRecording.current = true;
            cancelCountdown.current = true;
            camera.current?.stopRecording();
            router.back();
          }}
        />
        {phase === 'recording' ? (
          <View style={styles.timer}>
            <View style={styles.recDot} />
            <Text style={styles.timerText}>{formatClock(elapsed)}</Text>
          </View>
        ) : (
          <Text style={styles.topTitle}>
            {target === 'reference' ? 'Record reference' : 'Record practice'}
          </Text>
        )}
        <View style={styles.balance} />
      </View>

      <View style={styles.stage}>
        {mounted && focused && (
          <CameraView
            key={attempt}
            ref={camera}
            style={step ? styles.stepCamera : StyleSheet.absoluteFill}
            mode="video"
            facing={facing}
            videoQuality="720p"
            active={focused}
            mute={!micPermission.granted}
            onCameraReady={() => {
              if (attempt !== cameraAttempt.current) return;
              setCameraReady(true);
              setStuck(false);
            }}
            onMountError={(e) => { if (attempt === cameraAttempt.current) setError(`The camera couldn't start: ${e.message}`); }}
          />
        )}

        {(stuck || error) && !cameraReady && phase === 'idle' && (
          <View style={[styles.center, step ? { top: '45%' } : undefined]} pointerEvents="box-none">
              <View style={styles.cameraMessage}>
                <Text style={styles.messageTitle}>The camera isn't showing</Text>
                <Text style={styles.messageBody}>
                  Close other apps that use the camera (FaceTime, Camera, video calls), and check Settings › Expo Go ›
                  Camera is on. Then try again.
                </Text>
                <Pressable onPress={restartCamera} style={styles.primary} accessibilityLabel="Restart the camera">
                  <Text style={styles.primaryText}>Try again</Text>
                </Pressable>
              </View>
          </View>
        )}

        {step && (clip ? (
          <StepClip testID="step-clip" source={clip} startMs={Number(clipStart) || 0} endMs={Number(clipEnd) || 0} muted style={styles.stepReference} />
        ) : (
          <View testID="step-clip-placeholder" style={styles.stepReference}><Image source={require('../../assets/steps/grapevine.png')} resizeMode="contain" accessibilityLabel="Grapevine photo demonstration" style={styles.camera} /></View>
        ))}

        {!cameraReady && !stuck && !error && phase === 'idle' && <Pending overlay label="Starting your camera…"
          reassurance="The camera preview is still starting. Check camera access if this continues." />}
        {phase === 'saving' && <Pending overlay label="Saving your recording…" reassurance="The camera is still finishing the video file." />}
        {phase === 'countdown' && (
          <View style={[styles.center, step ? { top: '45%' } : undefined]} pointerEvents="none">
            <Text style={styles.countdown}>{count}</Text>
          </View>
        )}

      </View>
      <View style={[styles.bottom, { paddingBottom: Math.max(spacing.sm, insets.bottom), paddingLeft: insets.left + spacing.lg, paddingRight: insets.right + spacing.lg }]}>
        {error ? (
          <Text style={styles.error}>{error}</Text>
        ) : (
          phase === 'idle' && (
            <Text style={styles.hint}>
              Prop the phone up so your whole body stays in frame.
              {step && clipDuration > 0 && ` Recording stops after ${recordingLimit} seconds.`}
              {!micPermission.granted && ' Recording without sound.'}
            </Text>
          )
        )}
        <View style={styles.controls}>
          <View style={styles.spacer} />
          <Pressable
            onPress={onShutter}
            disabled={!cameraReady || phase === 'saving'}
            accessibilityRole="button"
            accessibilityLabel={phase === 'recording' ? 'Stop recording' : phase === 'countdown' ? 'Cancel countdown' : 'Start recording'}
            style={[styles.shutter, !cameraReady && styles.disabled]}
          >
            <View style={phase === 'recording' ? styles.stopSquare : styles.recCircle} />
          </Pressable>
          <View style={styles.spacer}>
            <RoundButton
              label="⟲"
              accessibilityLabel="Switch camera"
              disabled={phase !== 'idle'}
              onPress={() => {
                setFacing((f) => (f === 'back' ? 'front' : 'back'));
                restartCamera();
              }}
            />
          </View>
        </View>
      </View>
    </View>
  );
}

function toPickedVideo(uri: string, target: string, durationMs: number): PickedVideo {
  const ext = uri.split('.').pop()?.toLowerCase() ?? 'mp4';
  return {
    uri,
    fileName: `${target}-${Date.now()}.${ext}`,
    mimeType: ext === 'mov' ? 'video/quicktime' : 'video/mp4',
    durationMs,
  };
}

function RoundButton(props: { accessibilityLabel: string; label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      disabled={props.disabled}
      style={({ pressed }) => [
        styles.round,
        props.disabled && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      <Text style={styles.roundLabel}>{props.label}</Text>
    </Pressable>
  );
}

function Message(props: {
  title: string;
  body: string;
  action: string;
  onAction: () => void;
  onCancel?: () => void;
  waiting?: boolean;
}) {
  return (
    <View style={styles.permissionScreen}>
      <StatusBar style="light" />
      <Masthead onBack={props.onCancel} />
      {props.waiting ? <Pending fill label="Waiting for camera access…" reassurance="Check the system permission prompt to continue." /> : <ScrollView contentContainerStyle={styles.permissionLayout}>
        <View style={styles.permissionPanel}>
          <Text accessibilityRole="header" style={type.title}>{props.title}</Text>
          <Text style={type.body}>{props.body}</Text>
          <PrimaryButton label={props.action} onPress={props.onAction} arrow={false} />
          {props.onCancel && <PrimaryButton label="Cancel" variant="outline" onPress={props.onCancel} arrow={false} />}
        </View>
      </ScrollView>}
    </View>
  );
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatClock(seconds: number): string {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

const styles = StyleSheet.create({
  ...captureStyles,
  permissionScreen: { flex: 1, backgroundColor: colors.background },
  permissionLayout: { flexGrow: 1, justifyContent: 'center', padding: spacing.xl },
  permissionPanel: { ...editorial, alignSelf: 'center', width: '100%', maxWidth: 480, backgroundColor: colors.surfaceAlt, gap: spacing.md, padding: spacing.lg },
});
