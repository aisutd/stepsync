import Ionicons from '@expo/vector-icons/Ionicons';
import { useEvent } from 'expo';
import { useVideoPlayer, VideoView, type VideoPlayer } from 'expo-video';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line } from 'react-native-svg';

import type { AnalysisResult, PoseTrack, ScoreAnnotation } from '@/api/types';
import { useTrackGesture } from '@/components/track-gesture';
import { playVideo, VideoStatus } from '@/components/video-status';
import { colors, editorial, ink, spacing, type } from '@/theme';

const EDGES: [number, number][] = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24],
  [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];
// The muted recording is corrected when it drifts further than this from the tutorial clock.
const DRIFT_S = 0.15;
const TICK_MS = 50;

type Props = {
  result: AnalysisResult;
  tutorial: { source: string | null; thumbnail?: string | null; startMs: number; endMs: number };
  /** The take as it was evaluated: the original file, or the mirrored preview when there is one. */
  recording: { uri: string; mirroredUri?: string | null; mirrored: boolean; durationMs: number | null };
  tutorialMirrored: boolean;
  onToggleTutorialMirror: () => void;
  frameHeight: number;
};

/**
 * Compare your step: the tutorial above your recording, playing together at the same real-time
 * rate. The audible tutorial is the clock; only the muted recording is nudged when it drifts. Each
 * clip stays inside its scored interval and the shorter one holds on its last frame. The review
 * scrubber and correction markers only move playback; the evaluated interval never changes here.
 */
export function ReviewPlayer({ result, tutorial, recording, tutorialMirrored, onToggleTutorialMirror, frameHeight }: Props) {
  const review = result.review;
  const refStart = review?.referenceStart ?? tutorial.startMs / 1000;
  const refEnd = Math.max(refStart + 0.1, review?.referenceEnd ?? tutorial.endMs / 1000);
  const pracStart = review?.practiceStart ?? (result.evaluatedInterval ? result.evaluatedInterval.startMs / 1000 : 0);
  const pracEnd = Math.max(pracStart + 0.1, review?.practiceEnd
    ?? (result.evaluatedInterval ? result.evaluatedInterval.endMs / 1000 : (recording.durationMs ?? 0) / 1000));

  const recUri = recording.mirrored && recording.mirroredUri ? recording.mirroredUri : recording.uri;
  const recordingFlip = recording.mirrored && !recording.mirroredUri;
  const tutView = useRef<VideoView>(null);
  const recView = useRef<VideoView>(null);
  const tut = useVideoPlayer(tutorial.source, (p) => { p.loop = false; p.audioMixingMode = 'mixWithOthers'; });
  const rec = useVideoPlayer(recUri, (p) => { p.loop = false; p.muted = true; });

  const annotations = useMemo(() => [...(result.annotations ?? [])]
    .filter((a) => Number.isFinite(a.referenceTime) && Number.isFinite(a.practiceTime))
    .sort((a, b) => a.referenceTime - b.referenceTime), [result.annotations]);
  const [offset, setOffset] = useState(pracStart - refStart); // recording time = tutorial time + offset
  const lo = Math.min(refStart, pracStart - offset);
  const hi = Math.max(refEnd, pracEnd - offset);
  const [tau, setTau] = useState(refStart);
  const clock = useRef({ tau: refStart, last: 0, offset: pracStart - refStart });
  clock.current.offset = offset;
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState<1 | 0.5>(1);
  const [sound, setSound] = useState(true);
  const [selected, setSelected] = useState<ScoreAnnotation | null>(null);
  const tracks = result.poseTracks;
  const [overlay, setOverlay] = useState({ tutorial: true, recording: true });

  useEffect(() => { tut.playbackRate = rate; rec.playbackRate = rate; }, [rate, tut, rec]);
  useEffect(() => { tut.muted = !sound; }, [sound, tut]);

  /** Put both clips where the review clock says, playing or held inside their intervals. */
  function sync(position: number, play: boolean, precise = true) {
    const d = clock.current.offset;
    const place = (player: VideoPlayer, view: VideoView | null, target: number, from: number, to: number, follower: boolean) => {
      const inside = target >= from && target < to - 0.02;
      const held = Math.min(to, Math.max(from, target));
      if (play && inside) {
        if (!player.playing) {
          player.currentTime = held;
          playVideo(player, view);
        } else if (follower && Math.abs(player.currentTime - held) > DRIFT_S) {
          player.currentTime = held;
        }
      } else {
        if (player.playing) player.pause();
        if (precise || Math.abs(player.currentTime - held) > 0.04) player.currentTime = held;
      }
    };
    const tutorialRuns = position >= refStart && position < refEnd;
    if (tutorial.source) place(tut, tutView.current, position, refStart, refEnd, false);
    place(rec, recView.current, position + d, pracStart, pracEnd, tutorialRuns && !!tutorial.source);
  }

  // The clock: the tutorial while it is inside its interval, otherwise the recording, otherwise time.
  useEffect(() => {
    if (!playing) return;
    clock.current.last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      const elapsed = ((now - clock.current.last) / 1000) * rate;
      clock.current.last = now;
      const d = clock.current.offset;
      let next = clock.current.tau;
      if (tutorial.source && tut.playing && next >= refStart && next < refEnd) next = tut.currentTime;
      else if (rec.playing) next = rec.currentTime - d;
      else next += elapsed;
      if (next >= hi - 0.02) {
        clock.current.tau = hi;
        setTau(hi);
        setPlaying(false);
        sync(hi, false);
        return;
      }
      clock.current.tau = next;
      setTau(next);
      sync(next, true, false);
    }, TICK_MS);
    return () => clearInterval(timer);
    // sync reads current refs and interval bounds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, rate, hi, refStart, refEnd, tut, rec, tutorial.source]);

  function seekTo(position: number, precise = true) {
    const value = Math.min(hi, Math.max(lo, position));
    clock.current.tau = value;
    setTau(value);
    sync(value, false, precise);
  }

  function pause() {
    setPlaying(false);
    tut.pause();
    rec.pause();
  }

  function togglePlay() {
    if (playing) return pause();
    if (clock.current.tau >= hi - 0.05) seekTo(lo);
    sync(clock.current.tau, true);
    setPlaying(true);
  }

  function jump(annotation: ScoreAnnotation) {
    pause();
    setSelected(annotation);
    const d = annotation.practiceTime - annotation.referenceTime;
    clock.current.offset = d;
    setOffset(d);
    // Tutorial to referenceTime, recording to practiceTime (= referenceTime + d).
    clock.current.tau = annotation.referenceTime;
    setTau(annotation.referenceTime);
    sync(annotation.referenceTime, false, true);
  }

  function startTogether() {
    pause();
    setSelected(null);
    const d = pracStart - refStart;
    clock.current.offset = d;
    setOffset(d);
    // Both clips back to the start of their scored intervals.
    clock.current.tau = refStart;
    setTau(refStart);
    sync(refStart, false, true);
  }

  // Line both clips up on their starts once both players can actually seek (only once).
  const tutStatus = useEvent(tut, 'statusChange', { status: tut.status }).status;
  const recStatus = useEvent(rec, 'statusChange', { status: rec.status }).status;
  const bothReady = recStatus === 'readyToPlay' && (!tutorial.source || tutStatus === 'readyToPlay');
  const initialSeek = useRef(false);
  useEffect(() => {
    if (!bothReady || initialSeek.current) return;
    initialSeek.current = true;
    seekTo(clock.current.tau);
  }, [bothReady]); // eslint-disable-line react-hooks/exhaustive-deps

  // The timeline is anchored to recording time: markers, ranges, scrubber and clock all use it.
  const span = Math.max(0.001, pracEnd - pracStart);
  const atX = (x: number) => pracStart + (x / Math.max(1, scrub.width.current)) * span - clock.current.offset;
  const scrub = useTrackGesture({
    begin(x) { pause(); seekTo(atX(x)); },
    move(x) { seekTo(atX(x), false); },
    end(x) { if (x !== null) seekTo(atX(x)); },
  });
  const percent = (value: number) => `${Math.min(100, Math.max(0, ((value - pracStart) / span) * 100))}%` as const;
  const width = (from: number, to: number) => `${Math.min(100, Math.max(0, ((Math.min(to, pracEnd) - Math.max(from, pracStart)) / span) * 100))}%` as const;
  const timingRanges = annotations.filter((a) => a.category === 'timing' && a.practiceEnd > a.practiceStart);
  const tutorialTime = Math.min(refEnd, Math.max(refStart, tau));
  const recordingTime = Math.min(pracEnd, Math.max(pracStart, tau + offset));

  return (
    <View style={styles.container}>
      <View style={styles.stack}>
      <Frame height={frameHeight} label={`Tutorial · ${clockLabel(tutorialTime)}`}
        caption={selected ? `Tutorial ${clockLabel(selected.referenceTime)} · ${selected.message}` : null}
        control={<Pressable onPress={onToggleTutorialMirror} accessibilityRole="switch" accessibilityState={{ checked: tutorialMirrored }}
          accessibilityLabel="Mirror tutorial" style={[styles.round, tutorialMirrored && styles.roundOn]}>
          <Ionicons name="swap-horizontal" size={20} color={colors.text} />
        </Pressable>}>
        {tutorial.source ? <VideoView ref={tutView} player={tut} nativeControls={false} contentFit="contain"
          style={[styles.video, tutorialMirrored && styles.flipped]} /> : null}
        <VideoStatus key={tutorial.source ?? 'none'} player={tut} source={tutorial.source} thumbnail={tutorial.thumbnail} view={tutView} loader={null} />
        {tracks && overlay.tutorial && <PoseOverlay track={tracks.tutorial} time={tutorialTime} height={frameHeight}
          flip={tutorialMirrored !== tracks.tutorial.mirrored} highlight={selected?.referenceJoints ?? []} />}
      </Frame>
      <Frame height={frameHeight} label={`Your recording · ${clockLabel(recordingTime)}`}
        caption={selected ? `${clockLabel(selected.practiceTime)} · ${selected.message}` : null}>
        <VideoView ref={recView} player={rec} nativeControls={false} contentFit="contain" style={[styles.video, recordingFlip && styles.flipped]} />
        <VideoStatus key={recUri} player={rec} source={recUri} view={recView} loader={null} />
        {tracks && overlay.recording && <PoseOverlay track={tracks.recording} time={recordingTime} height={frameHeight}
          flip={recording.mirrored !== tracks.recording.mirrored} highlight={selected?.joints ?? []} />}
      </Frame>
      </View>

      {selected && (
        <View style={styles.callout} accessibilityLiveRegion="polite">
          <Text style={type.label}>{selected.bodyPart} · {clockLabel(selected.practiceTime)}</Text>
          <Text style={type.body}>{selected.message}</Text>
        </View>
      )}

      <View style={styles.controls}>
        <Round icon="play-back" label="Back one second" onPress={() => { pause(); seekTo(clock.current.tau - 1); }} />
        <Round icon={playing ? 'pause' : 'play'} label={playing ? 'Pause' : 'Play both'} onPress={togglePlay} />
        <Round icon="play-forward" label="Forward one second" onPress={() => { pause(); seekTo(clock.current.tau + 1); }} />
        <Round icon={sound ? 'volume-high' : 'volume-mute'} label={sound ? 'Mute tutorial' : 'Turn tutorial sound on'} onPress={() => setSound((on) => !on)} />
        <Pressable onPress={() => setRate((r) => (r === 1 ? 0.5 : 1))} accessibilityRole="button"
          accessibilityLabel={rate === 1 ? 'Play both at half speed' : 'Play both at normal speed'} style={styles.round}>
          <Text style={type.label}>{rate === 1 ? '1×' : '0.5×'}</Text>
        </Pressable>
      </View>

      {tracks && (
        <View style={styles.toggles}>
          <Toggle label="Tutorial keypoints" on={overlay.tutorial} onPress={() => setOverlay((o) => ({ ...o, tutorial: !o.tutorial }))} />
          <Toggle label="Your keypoints" on={overlay.recording} onPress={() => setOverlay((o) => ({ ...o, recording: !o.recording }))} />
        </View>
      )}
      {tracks && <Text style={type.caption}>Green lines show tracked limbs; red points mark the current correction. Missing tracking is left blank.</Text>}

      <View style={styles.timelineHead}>
        <Text style={type.label} accessibilityRole="header">Error timeline</Text>
        <Text style={type.caption}>Tap a numbered spot to see the error and jump to both matched moments.</Text>
      </View>
      <View style={styles.markers}>
        {annotations.map((annotation, index) => (
          <Pressable key={annotation.id} onPress={() => jump(annotation)} accessibilityRole="button"
            accessibilityState={{ selected: selected?.id === annotation.id }}
            accessibilityLabel={`${annotation.category === 'timing' ? 'Timing' : 'Motion'} correction ${index + 1}: ${annotation.message}`}
            hitSlop={8} style={[styles.marker, { left: percent(annotation.practiceTime) }]}>
            <View style={styles.markerLine} />
            <View style={[styles.markerDot, annotation.category === 'timing' && styles.timingDot, selected?.id === annotation.id && styles.markerOn]}>
              <Text style={styles.markerText}>{index + 1}</Text>
            </View>
          </Pressable>
        ))}
      </View>
      <View ref={scrub.ref} {...scrub.handlers} onLayout={scrub.onLayout} style={styles.scrubber}
        accessible accessibilityRole="adjustable" accessibilityLabel="Review position"
        accessibilityValue={{ text: `${clockLabel(recordingTime - pracStart)} of ${clockLabel(span)}` }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={({ nativeEvent }) => { pause(); seekTo(clock.current.tau + (nativeEvent.actionName === 'increment' ? 0.5 : -0.5)); }}>
        <View style={styles.scrubTrack} />
        <View style={[styles.scrubFill, { width: percent(recordingTime) }]} />
        {timingRanges.map((a) => (
          <View key={`range-${a.id}`} pointerEvents="none" style={[styles.timingRange, selected?.id === a.id && styles.markerOn,
            { left: percent(a.practiceStart), width: width(a.practiceStart, a.practiceEnd) }]} />
        ))}
        <View style={[styles.scrubThumb, { left: percent(recordingTime) }]} />
      </View>
      <View style={styles.row}>
        <Text style={[type.caption, styles.tabular]}>{clockLabel(Math.max(0, recordingTime - pracStart))} / {clockLabel(span)}</Text>
        <Pressable onPress={startTogether} accessibilityRole="button" style={styles.link}>
          <Text style={type.body}>Start together</Text>
        </Pressable>
      </View>
      <Text style={type.caption}>{selected ? 'Showing matched moments. “Start together” restores the original timing comparison.' : 'Both clips start at the beginning of the scored interval.'}</Text>

      {annotations.length > 0 && (
        <View style={styles.corrections}>
          <Text style={styles.heading} accessibilityRole="header">Corrections</Text>
          {annotations.map((annotation) => (
            <Pressable key={annotation.id} onPress={() => jump(annotation)} accessibilityRole="button"
              style={[styles.correction, selected?.id === annotation.id && styles.correctionOn]}>
              <Text style={type.label}>{annotation.category === 'timing' ? 'Timing' : 'Motion'} · {annotation.bodyPart}</Text>
              <Text style={type.body}>{annotation.message}</Text>
              <Text style={type.caption}>Tutorial {clockLabel(annotation.referenceTime)} · Recording {clockLabel(annotation.practiceTime)}</Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

function Frame({ height, label, caption, control, children }: { height: number; label: string; caption: string | null; control?: ReactNode; children: ReactNode }) {
  return (
    <View style={[styles.frame, { height }]}>
      {children}
      {caption && <Text style={[styles.tag, styles.captionTag]} numberOfLines={2}>{caption}</Text>}
      <Text style={[styles.tag, styles.labelTag]}>{label}</Text>
      {control && <View style={styles.frameControl}>{control}</View>}
    </View>
  );
}

/** Tracked joints drawn over a letterboxed (contain-fit) video; unreliable moments stay blank. */
function PoseOverlay({ track, time, height, flip, highlight }: { track: PoseTrack; time: number; height: number; flip: boolean; highlight: number[] }) {
  const [width, setWidth] = useState(0);
  const frame = nearestFrame(track, time);
  const ratio = track.width / track.height;
  const box = width / height > ratio ? { w: height * ratio, h: height } : { w: width, h: width / ratio };
  const x0 = (width - box.w) / 2;
  const y0 = (height - box.h) / 2;
  const points = new Map<number, { x: number; y: number }>();
  for (const [joint, x, y] of frame?.points ?? []) points.set(joint, { x: x0 + (flip ? 1 - x : x) * box.w, y: y0 + y * box.h });
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {width > 0 && frame && (
        <Svg width={width} height={height}>
          {EDGES.map(([a, b]) => {
            const p = points.get(a);
            const q = points.get(b);
            return p && q ? <Line key={`${a}-${b}`} x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke="#4DD693" strokeWidth={2.5} /> : null;
          })}
          {[...points].map(([joint, p]) => highlight.includes(joint)
            ? <Circle key={joint} cx={p.x} cy={p.y} r={7} fill="#E5483B" stroke={colors.surface} strokeWidth={2} />
            : <Circle key={joint} cx={p.x} cy={p.y} r={3.5} fill={colors.surface} stroke={colors.text} strokeWidth={1} />)}
        </Svg>
      )}
    </View>
  );
}

function nearestFrame(track: PoseTrack, time: number) {
  const frames = track.frames;
  if (!frames.length) return null;
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t < time) lo = mid + 1;
    else hi = mid;
  }
  const candidates = [frames[lo], frames[lo - 1]].filter(Boolean);
  const best = candidates.reduce((a, b) => (Math.abs(a.t - time) <= Math.abs(b.t - time) ? a : b));
  return Math.abs(best.t - time) <= Math.max(0.12, track.sampleInterval * 1.5) ? best : null;
}

function Round({ icon, label, onPress }: { icon: React.ComponentProps<typeof Ionicons>['name']; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [styles.round, pressed && styles.pressed]}>
      <Ionicons name={icon} size={20} color={colors.text} />
    </Pressable>
  );
}

function Toggle({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="switch" accessibilityState={{ checked: on }} style={[styles.toggle, on && styles.toggleOn]}>
      <Ionicons name="body-outline" size={18} color={colors.text} />
      <Text style={type.label}>{on ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}</Text>
    </Pressable>
  );
}

/** 0.74 -> "0:00.7" */
export function clockLabel(seconds: number): string {
  const total = Math.max(0, seconds);
  const minutes = Math.floor(total / 60);
  return `${minutes}:${(total - minutes * 60).toFixed(1).padStart(4, '0')}`;
}

const styles = StyleSheet.create({
  container: { gap: spacing.sm },
  stack: { gap: 0 },
  frame: { overflow: 'hidden', backgroundColor: colors.media },
  video: { width: '100%', height: '100%' },
  flipped: { transform: [{ scaleX: -1 }] },
  tag: { ...type.caption, position: 'absolute', color: colors.onPrimary, backgroundColor: 'rgba(25,23,29,0.82)', paddingHorizontal: 6, paddingVertical: 2 },
  labelTag: { left: 6, bottom: 6 },
  captionTag: { left: 6, right: 64, top: 6 },
  frameControl: { position: 'absolute', top: 8, right: 8 },
  callout: { backgroundColor: colors.lime, padding: spacing.md, gap: spacing.xs },
  controls: { flexDirection: 'row', justifyContent: 'center', gap: spacing.sm, flexWrap: 'wrap', paddingVertical: spacing.xs },
  round: { ...ink, width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.lime },
  // Mirror stays lime in both states.
  roundOn: { backgroundColor: colors.lime },
  pressed: { opacity: 0.8 },
  toggles: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  toggle: { borderWidth: 1, borderColor: colors.hairline, minHeight: 48, paddingHorizontal: spacing.md, flexDirection: 'row', alignItems: 'center', gap: spacing.xs, backgroundColor: colors.surface },
  toggleOn: { borderColor: colors.text },
  timelineHead: { gap: 2, marginTop: spacing.xs },
  markers: { height: 44, marginHorizontal: 10 },
  marker: { position: 'absolute', top: 0, bottom: 0, width: 24, marginLeft: -12, alignItems: 'center' },
  markerLine: { position: 'absolute', top: 0, bottom: 0, width: 2, backgroundColor: colors.muted },
  markerDot: { marginTop: 12, width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary },
  timingDot: { backgroundColor: colors.blue },
  markerOn: { borderWidth: 2, borderColor: colors.text },
  markerText: { ...type.caption, color: colors.onPrimary, fontFamily: 'ComicNeueBold' },
  scrubber: { height: 44, justifyContent: 'center', marginHorizontal: 10 },
  scrubTrack: { position: 'absolute', left: 0, right: 0, height: 8, borderRadius: 4, borderWidth: 1, borderColor: colors.hairline, backgroundColor: colors.surface },
  scrubFill: { position: 'absolute', left: 0, height: 8, borderRadius: 4, backgroundColor: colors.primary },
  timingRange: { position: 'absolute', height: 14, borderRadius: 3, borderWidth: 2, borderColor: colors.text, backgroundColor: colors.blue },
  scrubThumb: { position: 'absolute', width: 20, height: 20, marginLeft: -10, borderRadius: 10, backgroundColor: colors.primary },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  tabular: { fontVariant: ['tabular-nums'] },
  link: { minHeight: 48, justifyContent: 'center', paddingHorizontal: spacing.sm },
  corrections: { gap: spacing.sm, marginTop: spacing.sm },
  heading: { ...type.body, fontSize: 24, lineHeight: 30 },
  correction: { ...editorial, borderWidth: 1, borderColor: colors.hairline, padding: spacing.md, gap: spacing.xs, backgroundColor: colors.surface },
  correctionOn: { borderColor: colors.primary },
});
