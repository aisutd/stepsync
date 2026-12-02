import { STEP_BUFFERING, playVideo, VideoStatus, webVideo, type BufferingLoader } from '@/components/video-status';
import { colors } from '@/theme';
import { useEvent, useEventListener } from 'expo';
import { useFocusEffect } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

/**
 * How the clip plays:
 *  - loop: the step on repeat, at the chosen rate (lesson and practice preview);
 *  - hold: paused on the step's first frame (the camera countdown);
 *  - once: the step once at 1×, from its start, then held on its last frame (the recording);
 *  - pause: frozen where it is (a stopped, saving or abandoned recording); never resumes on its own.
 */
export type ClipSequence = 'loop' | 'hold' | 'once' | 'pause';

/** Polling period for the `once` end check; the timeUpdate event is too coarse to stop on the step's end. */
const ONCE_POLL_MS = 16;
/** The last in-range frame held after a `once` run (and the margin used to stop before the next step). */
const END_HOLD_S = 0.04;

type Props = {
  /** URL of the whole dance video, or null when it can't be played here (then the thumbnail shows). */
  source: string | null;
  thumbnail?: string | null;
  startMs: number;
  endMs: number;
  muted?: boolean;
  playbackRate?: number;
  /** Display-only flip of the picture; status and retry stay readable. */
  mirrored?: boolean;
  sequence?: ClipSequence;
  /** A new key restarts a `once` sequence; the same key never replays it. */
  sequenceKey?: number;
  /** For `once`: the take had already been running this long when playback was asked to start. */
  sequenceOffsetMs?: number;
  /** Measured width / height as displayed, reported when a source's size is known. */
  onAspect?: (ratio: number) => void;
  /** Upright size known in advance (the backend applies rotation metadata); preferred on native. */
  aspectHint?: number | null;
  /** Full-screen wait while genuinely buffering; null for none. */
  loader?: BufferingLoader | null;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/**
 * Plays one step of a dance: from startMs to endMs. Pauses while its screen isn't showing, and
 * never takes over the audio session, so it doesn't fight the camera.
 */
export function StepClip({
  source, thumbnail, startMs, endMs, muted = false, playbackRate = 1, mirrored = false, sequence = 'loop',
  sequenceKey = 0, sequenceOffsetMs = 0, onAspect, aspectHint, loader = STEP_BUFFERING, style, testID,
}: Props) {
  const videoView = useRef<VideoView>(null);
  const player = useVideoPlayer(source, (p) => {
    p.timeUpdateEventInterval = 0.05;
    p.muted = muted;
    p.audioMixingMode = 'mixWithOthers';
  });
  const [focused, setFocused] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  const { currentTime } = useEvent(player, 'timeUpdate', {
    currentTime: 0,
    currentLiveTimestamp: null,
    currentOffsetFromLive: null,
    bufferedPosition: 0,
  });
  const start = startMs / 1000;
  const end = endMs / 1000;
  const loop = sequence === 'loop';
  // The `once` run that has finished; buffering, sound and focus changes never restart it.
  const finished = useRef<number | null>(null);
  const started = useRef<number | null>(null);
  // True once the current run's start seek has actually landed (the player reports a time inside the
  // step), so a stale position from the preview or an earlier run can't end it immediately.
  const armed = useRef(false);
  const { status } = useEvent(player, 'statusChange', { status: player.status });

  // --- size as displayed -------------------------------------------------------
  const report = useRef(onAspect);
  report.current = onAspect;
  useEffect(() => {
    if (aspectHint && Number.isFinite(aspectHint) && aspectHint > 0) report.current?.(aspectHint);
  }, [aspectHint, source]);
  useEventListener(player, 'sourceLoad', ({ availableVideoTracks }) => {
    if (aspectHint) return;
    const size = availableVideoTracks.find((track) => track.size?.width && track.size?.height)?.size;
    if (size) report.current?.(size.width / size.height);
  });
  useEffect(() => {
    const video = webVideo(videoView.current);
    if (!video || !source) return;
    const measure = () => {
      if (video.videoWidth && video.videoHeight) report.current?.(video.videoWidth / video.videoHeight);
    };
    measure();
    video.addEventListener('loadedmetadata', measure);
    video.addEventListener('resize', measure);
    return () => {
      video.removeEventListener('loadedmetadata', measure);
      video.removeEventListener('resize', measure);
    };
  }, [source]);

  // --- playback ------------------------------------------------------------------
  useEffect(() => {
    if (!source) return;
    if (!focused) {
      player.pause();
      return;
    }
    if (sequence === 'loop') {
      player.currentTime = start;
      playVideo(player, videoView.current);
    } else if (sequence === 'hold') {
      player.pause();
      player.currentTime = start;
      finished.current = null;
      started.current = null;
      armed.current = false;
    } else if (sequence === 'pause') {
      player.pause();
    } else if (started.current !== sequenceKey && finished.current !== sequenceKey) {
      started.current = sequenceKey;
      armed.current = false;
      player.playbackRate = 1;
      player.currentTime = Math.min(end - END_HOLD_S, start + sequenceOffsetMs / 1000);
      playVideo(player, videoView.current);
    }
    // sequenceOffsetMs is read once when a run starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player, source, start, end, focused, sequence, sequenceKey]);

  // A seek or pause issued while the source was still buffering can be dropped; re-apply it once ready.
  useEffect(() => {
    if (!source || !focused || status !== 'readyToPlay') return;
    if (sequence === 'hold') {
      player.pause();
      if (Math.abs(player.currentTime - start) > 0.02) player.currentTime = start;
    } else if (sequence === 'pause') {
      player.pause();
    } else if (sequence === 'once' && started.current === sequenceKey && finished.current !== sequenceKey && !armed.current) {
      player.playbackRate = 1;
      if (player.currentTime < start - 0.05 || player.currentTime >= end - END_HOLD_S) player.currentTime = start;
      if (!player.playing) playVideo(player, videoView.current);
    }
  }, [status, player, source, focused, sequence, sequenceKey, start, end]);

  // `once`: stop exactly at the step's own end (the file continues into later steps) and hold there.
  useEffect(() => {
    if (!source || !focused || sequence !== 'once' || finished.current === sequenceKey) return;
    const key = sequenceKey;
    const timer = setInterval(() => {
      if (started.current !== key || finished.current === key) return;
      const t = player.currentTime;
      if (!armed.current) {
        // Wait for this run's seek to land before trusting the clock.
        if (t >= start - 0.05 && t < end - END_HOLD_S) armed.current = true;
        return;
      }
      if (t >= end - END_HOLD_S) {
        finished.current = key;
        player.pause();
        player.currentTime = Math.max(start, end - END_HOLD_S);
      }
    }, ONCE_POLL_MS);
    return () => clearInterval(timer);
  }, [player, source, focused, sequence, sequenceKey, start, end]);

  useEffect(() => {
    player.playbackRate = loop ? playbackRate : 1;
  }, [playbackRate, player, loop]);

  useEffect(() => {
    player.muted = muted;
    // Turning the sound on is a tap, which also lets a browser start a video it wouldn't autoplay.
    if (loop && !muted && source && focused && !player.playing) playVideo(player, videoView.current);
  }, [player, muted, source, focused, loop]);

  useEffect(() => {
    if (!source || !focused || player.status === 'error') return;
    if (loop) {
      if (currentTime >= end || currentTime < start - 0.25) {
        player.currentTime = start;
        if (!player.playing) playVideo(player, videoView.current);
      }
    }
  }, [currentTime, player, source, start, end, focused, loop]);

  return (
    <View testID={testID} style={[styles.frame, style]}>
      {source ? (
        <VideoView
          ref={videoView}
          player={player}
          style={[styles.fill, mirrored && styles.mirrored]}
          contentFit="contain"
          nativeControls={false}
          surfaceType="textureView"
        />
      ) : null}
      <VideoStatus key={source ?? thumbnail ?? 'missing'} {...{ player, source, thumbnail, loader }} view={videoView} resume={focused && loop} />
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { backgroundColor: colors.media, overflow: 'hidden' },
  fill: { width: '100%', height: '100%' },
  mirrored: { transform: [{ scaleX: -1 }] },
});
