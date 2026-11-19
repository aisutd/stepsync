import { useEvent } from 'expo';
import { useFocusEffect } from 'expo-router';
import { useVideoPlayer, VideoView, type VideoPlayer } from 'expo-video';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import Svg, { Circle, Line } from 'react-native-svg';

import type { PoseIssue, PoseTrack, StepPracticeResult } from '@/api/types';
import { lessonColors as palette, radius } from '@/theme';

const EDGES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]];

export function reviewClock(seconds: number) {
  const millis = Math.round(Math.max(0, seconds) * 1000);
  return `${Math.floor(millis / 60000)}:${String(Math.floor(millis / 1000) % 60).padStart(2, '0')}.${String(millis % 1000).padStart(3, '0')}`;
}

type Props = {
  result: StepPracticeResult;
  referenceSource: string | null;
  practiceSource: string;
  referenceStart: number;
  referenceEnd: number;
};

/** Both clocks stay on their own videos; an issue seeks to the corresponding pose in each. */
export function PracticeReview({ result, referenceSource, practiceSource, referenceStart, referenceEnd }: Props) {
  const reference = useVideoPlayer(referenceSource, p => {
    p.timeUpdateEventInterval = 0.05;
    p.muted = true;
    p.audioMixingMode = 'mixWithOthers';
  });
  const practice = useVideoPlayer(practiceSource, p => {
    p.timeUpdateEventInterval = 0.05;
    p.muted = true;
    p.audioMixingMode = 'mixWithOthers';
  });
  const [showKeypoints, setShowKeypoints] = useState(false);
  const [selection, setSelection] = useState<PoseIssue | null>(null);
  const [playingTogether, setPlayingTogether] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const referenceView = useRef<VideoView>(null);
  const practiceView = useRef<VideoView>(null);
  const pendingWebStarts = useRef(new Map<HTMLVideoElement, () => void>());
  const together = useRef(false);
  const clearSelectionOnPlay = useRef(false);
  const endedPlayers = useRef(new Set<VideoPlayer>());
  // These are consumed once. Buffering may emit readyToPlay many times and must
  // never rewind either video to the selected correction again.
  const pendingReference = useRef<number | null>(referenceStart);
  const pendingPractice = useRef<number | null>(0);
  const issues = useMemo<PoseIssue[]>(() => result.poseReview?.issues ?? result.steps
    .filter(s => s.score <= 80 && s.referenceStart !== undefined)
    .map(s => ({ id: s.id, score: s.score, feedback: s.feedback, practiceTime: s.worstPracticeTime ?? s.start, referenceTime: s.worstReferenceTime ?? s.referenceStart! })), [result]);
  const referenceStatus = useEvent(reference, 'statusChange', { status: reference.status });
  const practiceStatus = useEvent(practice, 'statusChange', { status: practice.status });
  const referenceTime = useEvent(reference, 'timeUpdate', { currentTime: referenceStart, currentLiveTimestamp: null, currentOffsetFromLive: null, bufferedPosition: 0 });
  const practiceTime = useEvent(practice, 'timeUpdate', { currentTime: 0, currentLiveTimestamp: null, currentOffsetFromLive: null, bufferedPosition: 0 });
  const referencePlaying = useEvent(reference, 'playingChange', { isPlaying: false });
  const practicePlaying = useEvent(practice, 'playingChange', { isPlaying: false });
  const refTrack = result.poseReview?.reference;
  const usrTrack = result.poseReview?.practice;
  const referenceOffset = result.poseReview?.referenceOffset ?? referenceStart;
  const hasKeypoints = [refTrack, usrTrack].some(t => t && t.width > 0 && t.height > 0 && t.frames.some(f => f.points.length));

  const pauseBoth = useCallback(() => {
    together.current = false;
    clearSelectionOnPlay.current = false;
    setPlayingTogether(false);
    for (const [video, start] of pendingWebStarts.current) video.removeEventListener('seeked', start);
    pendingWebStarts.current.clear();
    reference.pause();
    practice.pause();
  }, [reference, practice]);

  const startPlayer = useCallback((player: VideoPlayer, view: { current: VideoView | null }) => {
    const failed = (error: unknown) => {
      // Browsers reject a pending play request when the user pauses/seeks, or
      // when we pause the pair for buffering. This cancellation is expected.
      if (error instanceof Error && error.name === 'AbortError') return;
      pauseBoth();
      setPlaybackError('Playback could not start. Please try Play again.');
    };
    try {
      if (Platform.OS === 'web') {
        // Expo exposes the underlying HTML video through VideoView.nativeRef.
        // Its player.play() discards the browser promise, so handle it here.
        const video = view.current?.nativeRef.current as HTMLVideoElement | undefined;
        if (video && !pendingWebStarts.current.has(video)) {
          const play = () => {
            pendingWebStarts.current.delete(video);
            void video.play().catch(failed);
          };
          // Setting currentTime is asynchronous. A readyToPlay status alone
          // does not mean the browser has decoded the requested recording frame.
          if (video.seeking) {
            pendingWebStarts.current.set(video, play);
            video.addEventListener('seeked', play, { once: true });
          } else play();
        }
      } else player.play();
    } catch (error) { failed(error); }
  }, [pauseBoth]);

  useEffect(() => {
    if (referenceStatus.status !== 'readyToPlay' || pendingReference.current === null) return;
    const target = pendingReference.current;
    pendingReference.current = null;
    reference.pause();
    reference.currentTime = Math.max(referenceStart, Math.min(referenceEnd, target));
  }, [reference, referenceStatus.status, referenceStart, referenceEnd, selection]);
  useEffect(() => {
    if (practiceStatus.status !== 'readyToPlay' || pendingPractice.current === null) return;
    const target = pendingPractice.current;
    pendingPractice.current = null;
    practice.pause();
    practice.currentTime = target;
  }, [practice, practiceStatus.status, selection]);
  useEffect(() => {
    // Read the player's current position, not an event queued before a seek.
    if (reference.currentTime >= referenceEnd && reference.playing) {
      endedPlayers.current.add(reference);
      if (together.current && endedPlayers.current.has(practice)) pauseBoth();
      else reference.pause();
      reference.currentTime = referenceEnd;
    }
  }, [reference, practice, referenceTime.currentTime, referenceEnd, pauseBoth]);
  useEffect(() => {
    const subscriptions = [reference, practice].map(player => player.addListener('playToEnd', () => {
      endedPlayers.current.add(player);
      if (together.current && endedPlayers.current.size === 2) pauseBoth();
    }));
    return () => subscriptions.forEach(subscription => subscription.remove());
  }, [reference, practice, pauseBoth]);
  useEffect(() => {
    const subscriptions = [reference, practice].map(player => player.addListener('playingChange', event => {
      if (!event.isPlaying || !clearSelectionOnPlay.current) return;
      clearSelectionOnPlay.current = false;
      // Playback consumes the selection. Do not use select() here: manual
      // deselection rewinds, while automatic deselection must leave playback alone.
      pendingReference.current = null;
      pendingPractice.current = null;
      setSelection(null);
    }));
    return () => subscriptions.forEach(subscription => subscription.remove());
  }, [reference, practice]);
  useEffect(() => {
    if (!together.current) return;
    if (referenceStatus.status === 'error' || practiceStatus.status === 'error') {
      pauseBoth();
    } else if (referenceStatus.status === 'readyToPlay' && practiceStatus.status === 'readyToPlay') {
      if (!endedPlayers.current.has(reference)) startPlayer(reference, referenceView);
      if (!endedPlayers.current.has(practice)) startPlayer(practice, practiceView);
    } else {
      // If either buffers, keep the pair paused until both can resume.
      reference.pause();
      practice.pause();
    }
  }, [reference, practice, referenceStatus.status, practiceStatus.status, playingTogether, pauseBoth, startPlayer]);
  useFocusEffect(useCallback(() => () => { pauseBoth(); }, [pauseBoth]));

  function select(issue: PoseIssue) {
    if (selection?.id === issue.id) {
      pauseBoth();
      endedPlayers.current.clear();
      pendingReference.current = referenceStart;
      pendingPractice.current = 0;
      setSelection(null);
      return;
    }
    pauseBoth();
    endedPlayers.current.clear();
    pendingReference.current = issue.referenceTime;
    pendingPractice.current = issue.practiceTime;
    setSelection(issue);
  }

  function toggleBoth() {
    setPlaybackError(null);
    if (together.current || (reference.playing && practice.playing)) {
      pauseBoth();
      return;
    }
    // Each explicit Play both starts at the chosen pair, or the full step.
    // Buffering resumes through the effect above and never reapplies this seek.
    pendingReference.current = null;
    pendingPractice.current = null;
    const referenceTarget = Math.max(referenceStart, Math.min(referenceEnd, selection?.referenceTime ?? referenceStart));
    const practiceTarget = selection?.practiceTime ?? 0;
    // Selecting already seeks to the pair. Re-seeking the same position here
    // can put native players back into buffering just as playback starts.
    if (Math.abs(reference.currentTime - referenceTarget) > 0.015) reference.currentTime = referenceTarget;
    if (Math.abs(practice.currentTime - practiceTarget) > 0.015) practice.currentTime = practiceTarget;
    endedPlayers.current.clear();
    together.current = true;
    clearSelectionOnPlay.current = Boolean(selection);
    setPlayingTogether(true);
  }

  function toggleSingle(player: VideoPlayer, start: number, end?: number) {
    setPlaybackError(null);
    const wasPlaying = player.playing;
    pauseBoth();
    if (wasPlaying) return;
    pendingReference.current = null;
    pendingPractice.current = null;
    if (endedPlayers.current.has(player) || player.currentTime < start || (end !== undefined && player.currentTime >= end - 0.05) ||
        (player.duration > 0 && player.currentTime >= player.duration - 0.05)) {
      player.currentTime = start;
      endedPlayers.current.delete(player);
    }
    clearSelectionOnPlay.current = Boolean(selection);
    startPlayer(player, player === reference ? referenceView : practiceView);
  }

  return (
    <View testID="practice-review" style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>Compare your movement</Text>
      <Text style={styles.description}>Select a correction to compare poses.</Text>
      {Boolean(result.poseReview?.unmatchedIssueCount) && <Text style={styles.description}>{result.poseReview!.unmatchedIssueCount} sections could not be matched closely in time. Record the complete step with your full body visible.</Text>}
      {selection && <Pressable accessibilityRole="button" onPress={() => select(selection)} style={styles.videoControl}><Text style={styles.controlText}>Clear correction</Text></Pressable>}
      <View style={styles.toggleRow}>
        <Text style={styles.label}>Show keypoints</Text>
        <Switch accessibilityLabel="Show keypoints on both videos" value={showKeypoints} onValueChange={setShowKeypoints} disabled={!hasKeypoints} trackColor={{ true: palette.accent }} />
      </View>
      {!hasKeypoints && <Text style={styles.description}>Keypoints are unavailable for this attempt. You can still compare the videos and timestamps.</Text>}
      {showKeypoints && <Text style={styles.description}>Green lines show detected body joints. Keypoints disappear where tracking is unreliable.</Text>}

      <View style={styles.videos}>
        <ReviewVideo label="Tutorial" player={reference} viewRef={referenceView} available={Boolean(referenceSource)} track={refTrack} time={referenceTime.currentTime} clockOffset={referenceOffset} showKeypoints={showKeypoints} playing={referencePlaying.isPlaying} onToggle={() => toggleSingle(reference, referenceStart, referenceEnd)} />
        <ReviewVideo label="Your video" player={practice} viewRef={practiceView} available={true} track={usrTrack} time={practiceTime.currentTime} showKeypoints={showKeypoints} playing={practicePlaying.isPlaying} onToggle={() => toggleSingle(practice, 0)} />
      </View>
      <Pressable accessibilityRole="button" disabled={!referenceSource || (!playingTogether && (referenceStatus.status !== 'readyToPlay' || practiceStatus.status !== 'readyToPlay'))} onPress={toggleBoth} style={styles.playBoth}>
        <Text style={styles.playBothLabel}>{playingTogether || (referencePlaying.isPlaying && practicePlaying.isPlaying) ? 'Pause both' : 'Play both'}</Text>
      </Pressable>
      {playbackError && <Text accessibilityRole="alert" style={styles.description}>{playbackError}</Text>}

      <Text accessibilityRole="header" style={styles.heading}>Moments to work on ({issues.length})</Text>
      {!issues.length && <Text style={styles.description}>No sections were flagged for correction in this attempt.</Text>}
      {issues.map((issue, index) => (
        <View key={issue.id} testID={`pose-issue-${issue.id}`} style={[styles.issue, selection?.id === issue.id && styles.selectedIssue]}>
          <Text style={styles.label}>Correction {index + 1}</Text>
          <View style={styles.timestamps}>
            <Timestamp label="Tutorial" time={issue.referenceElapsedTime ?? Math.max(0, issue.referenceTime - referenceOffset)} selected={selection?.id === issue.id} onPress={() => select(issue)} />
            <Timestamp label="Your video" time={issue.practiceTime} selected={selection?.id === issue.id} onPress={() => select(issue)} />
          </View>
          <Text style={styles.feedback}>{issue.feedback}</Text>
        </View>
      ))}
    </View>
  );
}

function Timestamp({ label, time, selected, onPress }: { label: string; time: number; selected: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={`${label} ${reviewClock(time)}: ${selected ? 'deselect correction' : 'show matching poses'}`} onPress={onPress} style={({ pressed }) => [styles.timestamp, pressed && styles.pressed]}>
    <Text style={styles.timestampLabel}>{label}</Text><Text style={styles.timestampTime}>{reviewClock(time)}</Text>
  </Pressable>;
}

function ReviewVideo({ label, player, viewRef, available, track, time, clockOffset = 0, showKeypoints, playing, onToggle }: {
  label: string; player: VideoPlayer; viewRef: React.RefObject<VideoView | null>; available: boolean; track?: PoseTrack; time: number; clockOffset?: number; showKeypoints: boolean; playing: boolean; onToggle: () => void;
}) {
  const [layout, setLayout] = useState({ width: 0, height: 0 });
  const status = useEvent(player, 'statusChange', { status: player.status });
  const points = useMemo(() => {
    const frames = track?.frames ?? [];
    // Binary search prevents rescanning a long clip on each timeUpdate event.
    let low = 0, high = frames.length;
    while (low < high) { const mid = (low + high) >>> 1; if (frames[mid].time < time) low = mid + 1; else high = mid; }
    const candidates = [frames[low - 1], frames[low]].filter(Boolean);
    const closest = candidates.reduce<(typeof frames)[number] | undefined>((best, frame) => !best || Math.abs(frame.time - time) < Math.abs(best.time - time) ? frame : best, undefined);
    return closest && Math.abs(closest.time - time) <= 0.16 ? closest.points : [];
  }, [track, time]);
  const byId = new Map(points.map(([id, x, y]) => [id, { x: x * 1000, y: y * 1000 }]));
  const scale = track && track.width > 0 && track.height > 0 ? Math.min(layout.width / track.width, layout.height / track.height) : 0;
  const width = (track?.width ?? 0) * scale, height = (track?.height ?? 0) * scale;

  return (
    <View style={styles.column}>
      <Text style={styles.label}>{label}</Text>
      <View testID={label === 'Tutorial' ? 'review-reference' : 'review-practice'} style={styles.frame} onLayout={event => setLayout(event.nativeEvent.layout)}>
        {available && <VideoView ref={viewRef} player={player} style={styles.videoFill} contentFit="contain" nativeControls={false} surfaceType="textureView" />}
        {showKeypoints && scale > 0 && points.length > 0 && (
          <View testID={label === 'Tutorial' ? 'reference-keypoints' : 'practice-keypoints'} pointerEvents="none" style={{ position: 'absolute', width, height, left: (layout.width - width) / 2, top: (layout.height - height) / 2 }}>
            <Svg width="100%" height="100%" viewBox="0 0 1000 1000" preserveAspectRatio="none">
              {EDGES.map(([a, b]) => { const p = byId.get(a), q = byId.get(b); return p && q ? <Line key={`${a}-${b}`} x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke="#4DD693" strokeWidth={8} /> : null; })}
              {points.map(([id, x, y]) => <Circle key={id} cx={x * 1000} cy={y * 1000} r={9} fill="#FFF" stroke="#185C3E" strokeWidth={3} />)}
            </Svg>
          </View>
        )}
        {(!available || status.status === 'error') && <Text style={styles.unavailable}>{available ? 'Video could not be loaded' : 'Tutorial video unavailable'}</Text>}
      </View>
      <Text style={styles.clock}>{reviewClock(time - clockOffset)}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`${playing ? 'Pause' : 'Play'} ${label.toLowerCase()}`} disabled={!available || (!playing && status.status !== 'readyToPlay')} style={styles.videoControl} onPress={onToggle}><Text style={styles.controlText}>{playing ? 'Pause' : 'Play'}</Text></Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 12 },
  heading: { color: palette.text, fontSize: 17, fontWeight: '600' },
  description: { color: palette.muted, fontSize: 13, lineHeight: 19 },
  label: { color: palette.text, fontSize: 13, fontWeight: '600' },
  toggleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  videos: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  column: { flex: 1, minWidth: 0, gap: 8 },
  frame: { height: 230, width: '100%', borderRadius: 14, overflow: 'hidden', backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' },
  videoFill: { ...StyleSheet.absoluteFill, width: '100%', height: '100%' },
  clock: { fontSize: 12, fontVariant: ['tabular-nums'], color: palette.secondary, textAlign: 'center' },
  videoControl: { borderRadius: radius.pill, borderWidth: 1, borderColor: palette.border, paddingVertical: 10, alignItems: 'center', backgroundColor: palette.surface },
  controlText: { color: palette.text, fontSize: 13 },
  playBoth: { backgroundColor: palette.text, borderRadius: radius.pill, paddingVertical: 13, alignItems: 'center' },
  playBothLabel: { color: '#FFF', fontSize: 14, fontWeight: '600' },
  issue: { padding: 14, borderRadius: 16, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surface, gap: 10 },
  selectedIssue: { borderColor: palette.accent },
  timestamps: { flexDirection: 'row', gap: 10 },
  timestamp: { flex: 1, padding: 10, gap: 4, borderRadius: 10, backgroundColor: palette.selected },
  timestampLabel: { fontSize: 11, color: palette.secondary },
  timestampTime: { fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'], color: palette.accent },
  feedback: { fontSize: 14, lineHeight: 21, color: palette.text },
  unavailable: { padding: 12, textAlign: 'center', color: '#FFF', fontSize: 13 },
  pressed: { opacity: 0.7 },
});
