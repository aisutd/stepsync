import Ionicons from '@expo/vector-icons/Ionicons';
import { useEvent } from 'expo';
import { useIsFocused } from 'expo-router';
import { useVideoPlayer, VideoView, type VideoPlayer } from 'expo-video';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line } from 'react-native-svg';

import type { AnalysisResult, PoseTrack } from '@/api/types';
import { FindingCard, FindingList } from '@/components/review-findings';
import { useTrackGesture } from '@/components/track-gesture';
import { findingLabel, recordingHighlight } from '@/lib/coaching';
import { playVideo, VideoStatus } from '@/components/video-status';
import { activeFindings, clipRuns, clockLabel, clockOwner, heldTime, hitTarget, initialMode, jumpPosition,
  markerClusters, nextTau, railFraction, reviewBounds, reviewFindings, reviewFinished, startPosition, type ClockOwner,
  type Finding, type MarkerCluster, type ReviewMode, type ReviewPosition } from '@/lib/review-sync';
import { colors, spacing, type } from '@/theme';

const EDGES: [number, number][] = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24],
  [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];
/** The muted recording is corrected only when it stays further than this from the tutorial clock... */
const DRIFT_S = 0.15;
/** ...for this many consecutive ticks. */
const DRIFT_TICKS = 4;
/** The tutorial counts as stalled (and the recording waits) after its clock stops this long. */
const STALL_MS = 250;
const TICK_MS = 50;
const SKIP_S = 2;
/** Movement before a press on a marker becomes a scrub. */
const TAP_SLOP_PX = 8;

type Props = {
  result: AnalysisResult;
  tutorial: { source: string | null; thumbnail?: string | null; startMs: number; endMs: number };
  /** The take as it was evaluated: the original file, or the mirrored preview when there is one. */
  recording: { uri: string; mirroredUri?: string | null; mirrored: boolean; durationMs: number | null };
  tutorialMirrored: boolean;
  onToggleTutorialMirror: () => void;
  frameHeight: number;
  /** A coaching cue tap from the result card: seek both clips to its matched moments (a new key each tap). */
  seek?: { key: number; practiceTime: number; referenceTime: number; annotationId?: string } | null;
};

/**
 * Compare your step: the tutorial directly above your recording, playing together at the same
 * real-time rate. The tutorial's decoder is the clock inside its interval; the muted recording follows,
 * waits when the tutorial stalls and is corrected only for sustained drift. Each clip holds at its own
 * end. Scrubbing and correction taps only move playback; the evaluated interval never changes here.
 */
export function ReviewPlayer({ result, tutorial, recording, tutorialMirrored, onToggleTutorialMirror, frameHeight, seek }: Props) {
  const bounds = useMemo(() => reviewBounds({
    stepStartMs: tutorial.startMs, stepEndMs: tutorial.endMs, evaluated: result.evaluatedInterval,
    review: result.review, durationMs: recording.durationMs,
  }), [tutorial.startMs, tutorial.endMs, result.evaluatedInterval, result.review, recording.durationMs]);
  const { refStart, refEnd, pracStart, pracEnd } = bounds;
  const hasTutorial = !!tutorial.source;

  const recUri = recording.mirrored && recording.mirroredUri ? recording.mirroredUri : recording.uri;
  const recordingFlip = recording.mirrored && !recording.mirroredUri;
  const tutView = useRef<VideoView>(null);
  const recView = useRef<VideoView>(null);
  const tut = useVideoPlayer(tutorial.source, (p) => { p.loop = false; p.audioMixingMode = 'mixWithOthers'; });
  const rec = useVideoPlayer(recUri, (p) => { p.loop = false; p.muted = true; });

  const findings = useMemo(() => reviewFindings(result.annotations), [result.annotations]);
  const [mode, setMode] = useState<ReviewMode>(() => initialMode(findings));
  /** A crowded marker cluster whose members are offered one by one. */
  const [chooser, setChooser] = useState<string | null>(null);
  const [railWidth, setRailWidth] = useState(0);
  const [showText, setShowText] = useState(true);
  const tracks = result.poseTracks;
  const poseUsable = !!tracks && (tracks.tutorial.frames.length > 0 || tracks.recording.frames.length > 0);
  const [keypoints, setKeypoints] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const start = startPosition(bounds);
  const [offset, setOffset] = useState(start.offset); // recording time = tutorial time + offset
  const [tau, setTau] = useState(start.tau);
  /** What the two frames actually show, read from the players while playing. */
  const [clocks, setClocks] = useState({ tutorial: start.tutorial, recording: start.recording });
  const clock = useRef({ tau: start.tau, last: 0, offset: start.offset, drift: 0, seen: -1, owner: 'wall' as ClockOwner, stallSince: 0 });
  const lo = Math.min(refStart, pracStart - offset);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState<1 | 0.5>(1);
  const [sound, setSound] = useState(true);

  useEffect(() => { tut.playbackRate = rate; rec.playbackRate = rate; }, [rate, tut, rec]);
  useEffect(() => { tut.muted = !sound; }, [sound, tut]);

  // Both players must be able to seek before anything plays or moves.
  const tutStatus = useEvent(tut, 'statusChange', { status: tut.status }).status;
  const recStatus = useEvent(rec, 'statusChange', { status: rec.status }).status;
  const ready = recStatus === 'readyToPlay' && (!hasTutorial || tutStatus === 'readyToPlay');

  /** Put both clips where the review clock says, playing or held inside their own intervals. */
  function sync(position: number, play: boolean, precise = true, exact?: { tutorial: number; recording: number }) {
    const d = clock.current.offset;
    const place = (player: VideoPlayer, view: VideoView | null, target: number, from: number, to: number, follower: boolean) => {
      const inside = clipRuns(target, from, to);
      // Running: the target itself. Not running: its start, or its last in-range frame once finished.
      const held = inside ? target : heldTime(target, from, to);
      if (play && inside) {
        if (!player.playing) {
          player.currentTime = held;
          playVideo(player, view);
        } else if (follower) {
          // Only sustained drift is corrected; a single late tick is left alone.
          if (Math.abs(player.currentTime - held) > DRIFT_S) {
            if (++clock.current.drift >= DRIFT_TICKS) {
              clock.current.drift = 0;
              player.currentTime = held;
            }
          } else clock.current.drift = 0;
        }
      } else {
        if (player.playing) player.pause();
        if (precise || Math.abs(player.currentTime - held) > 0.04) player.currentTime = held;
      }
    };
    const follower = clockOwner(position, d, bounds, hasTutorial) === 'tutorial';
    // A paused jump lands on its exact paired times (no tau + offset rounding).
    if (hasTutorial) place(tut, tutView.current, exact?.tutorial ?? position, refStart, refEnd, false);
    place(rec, recView.current, exact?.recording ?? position + d, pracStart, pracEnd, follower);
  }

  // The clock: the tutorial decoder while it runs, then the recording's, else wall time in a gap.
  // A buffering owner holds the shared position (and the follower) instead of advancing on wall time.
  useEffect(() => {
    if (!playing) return;
    const c = clock.current;
    c.last = Date.now();
    c.seen = -1;
    c.owner = 'wall';
    c.stallSince = 0;
    c.drift = 0;
    const timer = setInterval(() => {
      const now = Date.now();
      const elapsed = ((now - c.last) / 1000) * rate;
      c.last = now;
      const d = c.offset;
      const owner = clockOwner(c.tau, d, bounds, hasTutorial);
      if (owner !== c.owner) { c.owner = owner; c.seen = -1; }
      const master = owner === 'tutorial' ? tut : owner === 'recording' ? rec : null;
      const reading = master ? master.currentTime : 0;
      const advancing = !!master && master.playing && reading !== c.seen;
      if (advancing) c.seen = reading;
      const step = nextTau(c.tau, d, bounds, hasTutorial, { tutorial: tut.currentTime, recording: rec.currentTime, advancing }, elapsed);
      if (step.stalled) {
        if (!c.stallSince) c.stallSince = now;
        // Hold the follower while the tutorial buffers; nudge a master that isn't playing yet.
        if (owner === 'tutorial' && now - c.stallSince >= STALL_MS && rec.playing) rec.pause();
        if (master && !master.playing) playVideo(master, owner === 'tutorial' ? tutView.current : recView.current);
        return;
      }
      c.stallSince = 0;
      c.tau = step.tau;
      setTau(step.tau);
      if (step.done) {
        setPlaying(false);
        sync(step.tau, false);
      } else sync(step.tau, true, false);
      setClocks({
        tutorial: clipRuns(step.tau, refStart, refEnd) && hasTutorial ? tut.currentTime : heldTime(step.tau, refStart, refEnd),
        recording: clipRuns(step.tau + d, pracStart, pracEnd) ? rec.currentTime : heldTime(step.tau + d, pracStart, pracEnd),
      });
    }, TICK_MS);
    return () => clearInterval(timer);
    // sync reads current refs and interval bounds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, rate, bounds, tut, rec, hasTutorial]);

  /** Apply a position to both players (paused), and the frame tags. */
  function apply(p: ReviewPosition) {
    clock.current.offset = p.offset;
    clock.current.tau = p.tau;
    setOffset(p.offset);
    setTau(p.tau);
    sync(p.tau, false, true, { tutorial: p.tutorial, recording: p.recording });
    setClocks({ tutorial: p.tutorial, recording: p.recording });
  }

  function seekTo(position: number, precise = true) {
    const d = clock.current.offset;
    const value = Math.min(Math.max(refEnd, pracEnd - d), Math.max(Math.min(refStart, pracStart - d), position));
    clock.current.tau = value;
    setTau(value);
    sync(value, false, precise);
    setClocks({ tutorial: clipRuns(value, refStart, refEnd) ? value : heldTime(value, refStart, refEnd),
      recording: clipRuns(value + d, pracStart, pracEnd) ? value + d : heldTime(value + d, pracStart, pracEnd) });
  }

  function pause() {
    setPlaying(false);
    tut.pause();
    rec.pause();
  }

  function togglePlay() {
    if (!ready) return;
    if (playing) return pause();
    // Playback shows whatever is active at each moment; a manual selection lasts only while paused.
    setSelectedId(null);
    setChooser(null);
    // Replay from the start once both intervals are finished.
    if (reviewFinished(clock.current.tau, clock.current.offset, bounds, hasTutorial)) seekTo(lo);
    sync(clock.current.tau, true);
    setPlaying(true);
  }

  function skip(seconds: number) {
    if (!ready) return;
    pause();
    seekTo(clock.current.tau + seconds);
  }

  /**
   * Focus one finding: pause both, the tutorial at its referenceTime and the recording at its
   * practiceTime (original clip clocks). Selection works even before the players can seek (or when
   * a video failed): the card shows at once and the seek follows when they are ready.
   */
  const pendingFocus = useRef<Finding | null>(null);
  function select(finding: Finding) {
    pause();
    setChooser(null);
    setSelectedId(finding.id);
    if (finding.kind !== mode) setMode(finding.kind);
    if (ready) apply(jumpPosition(finding.annotation, bounds));
    else pendingFocus.current = finding;
  }

  /** A marker press: one finding is focused at once; a crowded cluster offers its members. */
  function chooseCluster(cluster: MarkerCluster) {
    if (cluster.items.length === 1) return select(cluster.items[0]);
    pause();
    setChooser(cluster.key);
  }

  function startTogether() {
    pause();
    setSelectedId(null);
    setChooser(null);
    apply(startPosition(bounds));
  }

  // Once both players are ready, line them up on their evaluated starts (only once).
  const initialSeek = useRef(false);
  useEffect(() => {
    if (!ready || initialSeek.current) return;
    initialSeek.current = true;
    const focus = pendingFocus.current;
    pendingFocus.current = null;
    apply(focus ? jumpPosition(focus.annotation, bounds) : startPosition(bounds));
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // A cue tap from the result card, applied once the players can seek. jumpPosition clamps both
  // targets to the evaluated intervals, so a seek never leaves the trimmed take.
  const appliedSeek = useRef<number | null>(null);
  useEffect(() => {
    if (!seek || appliedSeek.current === seek.key) return;
    const finding = seek.annotationId ? findings.all.find((f) => f.id === seek.annotationId) : undefined;
    if (finding) {
      appliedSeek.current = seek.key;
      select(finding);
      return;
    }
    if (!ready) return;
    appliedSeek.current = seek.key;
    pause();
    setSelectedId(null);
    apply(jumpPosition(seek, bounds));
  }, [seek, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pause on blur and when the app leaves the foreground.
  const focused = useIsFocused();
  useEffect(() => { if (!focused) pause(); }, [focused]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => { if (state !== 'active') pause(); });
    return () => subscription.remove();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const recordingTime = Math.min(pracEnd, Math.max(pracStart, tau + offset));
  const shown = mode === 'motion' ? findings.motion : findings.timing;
  const selected = selectedId ? findings.all.find((f) => f.id === selectedId) ?? null : null;
  // Paused with a selection: just that finding. Otherwise each finding by its own interval or point.
  const active: Finding[] = selected && !playing ? [selected] : activeFindings(shown, recordingTime);
  const lead = active[0];
  const timingOutline = active.some((f) => f.kind === 'timing');
  const clusters = useMemo(() => markerClusters(shown, bounds, railWidth), [shown, bounds, railWidth]);
  const openCluster = chooser ? clusters.find((c) => c.key === chooser) ?? null : null;
  const trimmed = !!result.evaluatedInterval || pracStart > 0;

  // One measured timeline: a press near a marker (or on a band) selects it; dragging scrubs.
  const press = useRef<{ target: MarkerCluster | null; x: number; scrubbing: boolean }>({ target: null, x: 0, scrubbing: false });
  const timeAt = (x: number) => pracStart + (x / Math.max(1, scrub.width.current)) * (pracEnd - pracStart) - clock.current.offset;
  const scrub = useTrackGesture({
    begin(x) {
      if (!ready) return;
      const target = hitTarget(x, scrub.width.current, clusters);
      press.current = { target, x, scrubbing: !target };
      pause();
      if (!target) seekTo(timeAt(x));
    },
    move(x) {
      if (!ready) return;
      if (!press.current.scrubbing && Math.abs(x - press.current.x) < TAP_SLOP_PX) return;
      press.current.scrubbing = true;
      press.current.target = null;
      seekTo(timeAt(x), false);
    },
    end(x) {
      if (!ready) return;
      const { target, scrubbing } = press.current;
      press.current = { target: null, x: 0, scrubbing: false };
      if (target && !scrubbing) chooseCluster(target);
      else if (x !== null) seekTo(timeAt(x));
    },
  });

  const pct = (fraction: number) => `${fraction * 100}%` as const;
  const playhead = railFraction(recordingTime, bounds);
  const span = pracEnd - pracStart;
  // Both frame tags show original clip time; elapsed-in-trim is labelled as such under the rail.
  const tutorialLabel = `Tutorial · ${clockLabel(clocks.tutorial)}${tutorialMirrored ? ' (mirrored)' : ''}`;
  const recordingLabel = `Your recording · ${clockLabel(clocks.recording)}${recording.mirrored ? ' (mirrored)' : ''}`;

  return (
    <View style={styles.container}>
      <View style={styles.stack}>
        <Frame height={frameHeight} label={tutorialLabel} outlined={timingOutline}
          note={showText && lead ? `Tutorial ${clockLabel(lead.annotation.referenceTime)} · ${findingLabel(lead.annotation)}` : null}
          controls={(
            <>
              <Pressable onPress={onToggleTutorialMirror} accessibilityRole="switch" accessibilityState={{ checked: tutorialMirrored }}
                accessibilityLabel="Mirror tutorial" style={styles.round}>
                <Ionicons name="swap-horizontal" size={20} color={colors.text} />
                {!tutorialMirrored && <Slash />}
              </Pressable>
              <Pressable onPress={() => setShowText((on) => !on)} accessibilityRole="switch" accessibilityState={{ checked: showText }}
                accessibilityLabel="Show error text" style={styles.round}>
                <Ionicons name={showText ? 'close' : 'chatbubble-ellipses-outline'} size={22} color={colors.text} />
              </Pressable>
            </>
          )}>
          {hasTutorial ? <VideoView ref={tutView} player={tut} nativeControls={false} contentFit="contain"
            style={[styles.video, tutorialMirrored && styles.flipped]} /> : null}
          <VideoStatus key={tutorial.source ?? 'none'} player={tut} source={tutorial.source} thumbnail={tutorial.thumbnail} view={tutView} loader={null} />
          {tracks && keypoints && <PoseOverlay track={tracks.tutorial} time={clocks.tutorial} height={frameHeight}
            flip={tutorialMirrored !== tracks.tutorial.mirrored} highlight={active.flatMap((f) => f.annotation.referenceJoints ?? [])} />}
        </Frame>
        <Frame height={frameHeight} label={recordingLabel} outlined={timingOutline}
          note={showText && lead ? `Recording ${clockLabel(lead.annotation.practiceTime)} · ${findingLabel(lead.annotation)}` : null}>
          <VideoView ref={recView} player={rec} nativeControls={false} contentFit="contain" style={[styles.video, recordingFlip && styles.flipped]} />
          <VideoStatus key={recUri} player={rec} source={recUri} view={recView} loader={null} />
          {tracks && keypoints && <PoseOverlay track={tracks.recording} time={clocks.recording} height={frameHeight}
            flip={recording.mirrored !== tracks.recording.mirrored} highlight={active.flatMap((f) => recordingHighlight(f.annotation) ?? [])} />}
        </Frame>
      </View>

      {showText && active.length > 0 && (
        <View style={styles.panel} accessibilityLiveRegion="polite">
          <Text style={type.body} accessibilityRole="header">What to change here</Text>
          {active.map((f) => <FindingCard key={f.id} finding={f} cues={result.coachingCues} />)}
        </View>
      )}

      <View style={styles.controls}>
        <Round icon="play-back-outline" label="Back two seconds" disabled={!ready} onPress={() => skip(-SKIP_S)} />
        <Round icon={playing ? 'pause' : 'play'} label={playing ? 'Pause both' : 'Play both'} disabled={!ready} onPress={togglePlay} />
        <Round icon="play-forward-outline" label="Forward two seconds" disabled={!ready} onPress={() => skip(SKIP_S)} />
        <Round icon={sound ? 'volume-high-outline' : 'volume-mute-outline'} label={sound ? 'Mute tutorial' : 'Turn tutorial sound on'}
          onPress={() => setSound((on) => !on)} />
        <Pressable onPress={() => setRate((r) => (r === 1 ? 0.5 : 1))} accessibilityRole="button"
          accessibilityLabel={rate === 1 ? 'Play both at half speed' : 'Play both at normal speed'} style={({ pressed }) => [styles.round, pressed && styles.pressed]}>
          <Text style={styles.rate}>{rate === 1 ? '1×' : '0.5×'}</Text>
        </Pressable>
        <Pressable onPress={() => setKeypoints((on) => !on)} disabled={!poseUsable} accessibilityRole="switch"
          accessibilityState={{ checked: keypoints, disabled: !poseUsable }} accessibilityLabel="Show keypoints on both videos"
          style={({ pressed }) => [styles.round, !poseUsable && styles.disabled, pressed && styles.pressed]}>
          <Ionicons name="body-outline" size={22} color={colors.text} />
          {!keypoints && <Slash />}
        </Pressable>
      </View>
      {keypoints && <Text style={type.caption}>Green lines show tracked limbs; red points mark the current correction. Missing tracking is left blank.</Text>}

      <View style={styles.tabs} accessibilityRole="tablist">
        <Tab label="Motion" icon="body-outline" count={findings.motion.length} on={mode === 'motion'}
          onPress={() => { setMode('motion'); setSelectedId(null); setChooser(null); }} />
        <Tab label="Timing" icon="time-outline" count={findings.timing.length} on={mode === 'timing'}
          onPress={() => { setMode('timing'); setSelectedId(null); setChooser(null); }} />
      </View>

      <View ref={scrub.ref} {...scrub.handlers} style={styles.timeline}
        onLayout={(event) => { scrub.onLayout(); setRailWidth(event.nativeEvent.layout.width); }}>
        <View accessible accessibilityRole="adjustable" accessibilityLabel="Review position" pointerEvents="none"
          accessibilityValue={{ text: trimmed
            ? `Recording ${clockLabel(recordingTime)}, ${clockLabel(recordingTime - pracStart)} into the trimmed part of ${clockLabel(span)}`
            : `Recording ${clockLabel(recordingTime)} of ${clockLabel(span)}` }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={({ nativeEvent }) => skip(nativeEvent.actionName === 'increment' ? 0.5 : -0.5)}
          style={styles.a11yRail} />
        <View style={styles.rail} pointerEvents="none" />
        <View style={[styles.progress, { width: pct(playhead) }]} pointerEvents="none" />
        {clusters.filter((c) => c.kind === 'timing').map((c) => (
          <Pressable key={c.key} testID={`marker-${c.key}`} onPress={() => chooseCluster(c)} accessibilityRole="button"
            accessibilityState={{ selected: c.items.some((f) => f.id === selectedId), expanded: c.items.length > 1 ? chooser === c.key : undefined }}
            accessibilityLabel={clusterLabel(c)}
            style={[styles.band, { left: pct(c.left), width: pct(c.width) }]}>
            {c.items.length > 1 && <Text style={styles.bandCount}>{c.items.length}</Text>}
          </Pressable>
        ))}
        <View pointerEvents="none" style={[styles.playhead, { left: pct(playhead) }]} />
        <View pointerEvents="none" style={[styles.thumb, { left: pct(playhead) }]} />
        {clusters.filter((c) => c.kind === 'motion').map((c) => (
          <Pressable key={c.key} testID={`marker-${c.key}`} onPress={() => chooseCluster(c)} accessibilityRole="button"
            accessibilityState={{ selected: c.items.some((f) => f.id === selectedId), expanded: c.items.length > 1 ? chooser === c.key : undefined }}
            accessibilityLabel={clusterLabel(c)}
            style={[styles.marker, { left: pct(c.left) }]}>
            <View style={[styles.markerDot, c.items.some((f) => f.id === selectedId) && styles.markerOn]}>
              <Text style={styles.markerText}>{c.items.length > 1 ? c.items.length : shown.indexOf(c.items[0]) + 1}</Text>
            </View>
          </Pressable>
        ))}
      </View>
      <View style={styles.row}>
        <Text style={[type.caption, styles.tabular, styles.shrink]}>
          {trimmed
            ? `Recording ${clockLabel(recordingTime)} · ${clockLabel(recordingTime - pracStart)} into trim of ${clockLabel(span)}`
            : `${clockLabel(recordingTime)} / ${clockLabel(span)}`}
        </Text>
        <Pressable onPress={startTogether} disabled={!ready} accessibilityRole="button" style={[styles.link, !ready && styles.disabled]}>
          <Text style={type.body}>Start together</Text>
        </Pressable>
      </View>

      {openCluster && (
        <View testID="cluster-chooser" style={styles.chooser}>
          <Text style={type.caption}>{openCluster.items.length} findings share this spot. Choose one:</Text>
          <FindingList findings={openCluster.items} selectedId={selectedId} onSelect={select} />
        </View>
      )}

      {shown.length > 0 ? (
        <View style={styles.findings}>
          <Text style={type.caption}>{mode === 'motion' ? 'Motion' : 'Timing'} findings in recording order. Times are on your original recording.</Text>
          <FindingList testID="finding-list" findings={shown} selectedId={selectedId} onSelect={select} />
        </View>
      ) : (
        <Text testID="no-findings" style={type.caption}>{emptyText(mode, result)}</Text>
      )}
    </View>
  );
}

function clusterLabel(c: MarkerCluster): string {
  const first = c.items[0].annotation;
  if (c.items.length === 1) return `${findingLabel(first)}, recording ${clockLabel(first.practiceTime)}`;
  return `${c.items.length} findings near recording ${clockLabel(first.practiceTime)}: ${c.items.map((f) => findingLabel(f.annotation)).join(', ')}. Opens a list to choose one.`;
}

/** Distinguishes no detected findings from unavailable timing and missing tracking. */
function emptyText(mode: ReviewMode, result: AnalysisResult): string {
  if (mode === 'timing' && result.timing && result.timing.status !== 'ok') {
    return `Timing couldn't be measured for this take${result.timing.reason ? `: ${result.timing.reason}` : '.'}`;
  }
  if (mode === 'motion' && result.annotations === undefined) return 'This result has no measured motion findings to show.';
  return mode === 'motion' ? 'No motion differences were detected.' : 'No timing differences were detected.';
}

function Frame({ height, label, note, outlined, controls, children }: {
  height: number; label: string; note?: string | null; outlined: boolean; controls?: ReactNode; children: ReactNode;
}) {
  return (
    <View style={[styles.frame, { height }]}>
      {children}
      {note && <Text style={[styles.tag, styles.noteTag]} numberOfLines={3}>{note}</Text>}
      <Text style={[styles.tag, styles.labelTag]}>{label}</Text>
      {controls && <View style={styles.frameControls}>{controls}</View>}
      {outlined && <View pointerEvents="none" style={styles.outline} />}
    </View>
  );
}

function Slash() {
  return <View pointerEvents="none" style={styles.slash} />;
}

/** Tracked joints drawn over the contain-fitted picture; unreliable moments stay blank. */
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

function Round({ icon, label, onPress, disabled = false }: { icon: React.ComponentProps<typeof Ionicons>['name']; label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
      style={({ pressed }) => [styles.round, disabled && styles.disabled, pressed && styles.pressed]}>
      <Ionicons name={icon} size={22} color={colors.text} />
    </Pressable>
  );
}

function Tab({ label, icon, count, on, onPress }: { label: string; icon: React.ComponentProps<typeof Ionicons>['name']; count: number; on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="tab" accessibilityState={{ selected: on }}
      accessibilityLabel={`${label}, ${count === 0 ? 'no' : count} finding${count === 1 ? '' : 's'}`}
      style={({ pressed }) => [styles.tab, on && styles.tabOn, pressed && styles.pressed]}>
      <Ionicons name={icon} size={18} color={colors.text} />
      <Text style={type.body}>{label} ({count})</Text>
    </Pressable>
  );
}

const INK = colors.text;
const styles = StyleSheet.create({
  container: { gap: 10 },
  stack: { gap: 0 },
  frame: { overflow: 'hidden', backgroundColor: '#000000', width: '100%' },
  outline: { ...StyleSheet.absoluteFill, borderWidth: 2, borderColor: colors.blue },
  video: { width: '100%', height: '100%' },
  flipped: { transform: [{ scaleX: -1 }] },
  tag: { ...type.caption, position: 'absolute', color: colors.onPrimary, backgroundColor: 'rgba(25,23,29,0.86)', paddingHorizontal: 6, paddingVertical: 4 },
  labelTag: { left: 6, bottom: 6 },
  noteTag: { left: 6, right: 64, top: 6 },
  frameControls: { position: 'absolute', top: 8, right: 8, gap: spacing.sm },
  panel: { borderWidth: 2, borderColor: INK, backgroundColor: colors.surface, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, gap: spacing.sm },
  controls: { flexDirection: 'row', justifyContent: 'center', gap: spacing.sm },
  round: { width: 48, height: 48, borderRadius: 24, borderWidth: 2, borderColor: INK, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.lime },
  rate: { ...type.caption, color: colors.text, fontSize: 13 },
  slash: { position: 'absolute', width: 2, height: 30, borderRadius: 1, backgroundColor: INK, transform: [{ rotate: '45deg' }] },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.4 },
  tabs: { flexDirection: 'row', gap: spacing.sm },
  tab: { flex: 1, minHeight: 44, borderRadius: 22, borderWidth: 2, borderColor: INK, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, backgroundColor: 'transparent' },
  tabOn: { backgroundColor: colors.lime },
  timeline: { height: 48, justifyContent: 'center' },
  rail: { position: 'absolute', left: 0, right: 0, top: 21, height: 6, borderRadius: 3, borderWidth: 1, borderColor: colors.hairline, backgroundColor: '#ECECF2' },
  progress: { position: 'absolute', left: 0, top: 21, height: 6, borderRadius: 3, backgroundColor: colors.primary },
  band: { position: 'absolute', top: 17, height: 14, minWidth: 8, borderRadius: 4, borderWidth: 2, borderColor: INK, backgroundColor: colors.blue },
  playhead: { position: 'absolute', top: 0, bottom: 0, width: 2, marginLeft: -1, backgroundColor: colors.muted },
  thumb: { position: 'absolute', top: 17, width: 14, height: 14, marginLeft: -7, borderRadius: 7, backgroundColor: colors.primary },
  marker: { position: 'absolute', top: 0, bottom: 0, width: 44, marginLeft: -22, alignItems: 'center', justifyContent: 'center' },
  markerDot: { width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary },
  markerOn: { backgroundColor: colors.text },
  bandCount: { ...type.caption, color: colors.onPrimary, fontSize: 11, lineHeight: 12, textAlign: 'center' },
  chooser: { gap: spacing.sm },
  findings: { gap: spacing.sm },
  shrink: { flexShrink: 1 },
  markerText: { fontFamily: 'ComicNeueBold', fontSize: 11, lineHeight: 14, color: colors.onPrimary },
  a11yRail: { ...StyleSheet.absoluteFill },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  tabular: { fontVariant: ['tabular-nums'] },
  link: { minHeight: 48, justifyContent: 'center', paddingLeft: spacing.sm },
});
