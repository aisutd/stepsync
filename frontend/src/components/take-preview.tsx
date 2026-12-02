import Ionicons from '@expo/vector-icons/Ionicons';
import { useEvent, useEventListener } from 'expo';
import { useVideoPlayer, VideoView, type VideoPlayer } from 'expo-video';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { createMirroredPreview } from '@/api/client';
import type { PickedVideo } from '@/api/types';
import { Pending } from '@/components/pending';
import { useTrackGesture } from '@/components/track-gesture';
import { playVideo, TAKE_LOADING, VideoStatus } from '@/components/video-status';
import { clampToRange, clampTrim, formatTrimTime, holdFrameMs, pastRangeEnd, playbackStartMs, stableDuration, trimProblem,
  type Trim } from '@/lib/trim';
import type { TakeEdit } from '@/state/session';
import { colors, editorial, ink, spacing, type } from '@/theme';

type Props = {
  video: PickedVideo;
  edit: TakeEdit;
  onEdit: (change: Partial<TakeEdit>) => void;
  height: number;
  /** The backend can make a flipped MP4; without it the picture is flipped in place. */
  canPrepareMirror: boolean;
  /** True while a trim handle or the scrub cursor is held, so the page doesn't scroll. */
  onDragChange?: (dragging: boolean) => void;
};

/**
 * The recorded take before evaluation: the video with its own mirror, then "Trim your attempt".
 * The original recording is never changed; the trim and mirror only shape what is evaluated.
 */
export function TakePreview({ video, edit, onEdit, height, canPrepareMirror, onDragChange }: Props) {
  const view = useRef<VideoView>(null);
  const flipInPlace = edit.mirrored && !edit.preview;
  const uri = edit.mirrored && edit.preview ? edit.preview.uri : video.uri;
  const player = useVideoPlayer(uri, (p) => {
    p.timeUpdateEventInterval = 0.05;
    p.loop = false;
  });
  const [measured, setMeasured] = useState<number | null>(null);
  const durationMs = measured ?? (video.durationMs && video.durationMs > 0 ? Math.round(video.durationMs) : null);
  const [preparing, setPreparing] = useState<number>();
  const [mirrorError, setMirrorError] = useState<string | null>(null);
  const mirrorRequest = useRef<AbortController | null>(null);
  // Where to continue after the picture switches between the original and the mirrored file.
  const resumeAt = useRef<number | null>(null);

  // The committed trim is the playback range for every route into the player (null = whole take).
  const range = edit.trim && durationMs ? clampTrim(edit.trim, durationMs) : null;
  const rangeRef = useRef(range);
  rangeRef.current = range;
  const { isPlaying } = useEvent(player, 'playingChange', { isPlaying: player.playing });
  // Each play/seek request gets a token; pausing, dragging, a new source or a newer request voids older ones.
  const playToken = useRef(0);
  const seekWait = useRef<ReturnType<typeof setInterval> | null>(null);
  const cancelPending = () => {
    playToken.current++;
    if (seekWait.current) clearInterval(seekWait.current);
    seekWait.current = null;
  };
  useEffect(() => cancelPending, [uri]);
  useEffect(() => cancelPending, []);

  // The first trustworthy duration sets the scale; later metadata refreshes keep it.
  const measure = () => {
    const seconds = player.duration;
    if (Number.isFinite(seconds) && seconds > 0) setMeasured((current) => stableDuration(current, seconds * 1000));
  };
  useEventListener(player, 'sourceLoad', measure);
  useEventListener(player, 'statusChange', ({ status }) => {
    if (status !== 'readyToPlay') return;
    measure();
    const r = rangeRef.current;
    if (resumeAt.current !== null) {
      // Mirror swap: continue at the same moment, inside the trim.
      player.currentTime = (r ? clampToRange(resumeAt.current * 1000, r) : resumeAt.current * 1000) / 1000;
      resumeAt.current = null;
    } else if (r && !player.playing) {
      // A (re)loaded source, e.g. after Retry, never shows a frame outside the trim.
      const ms = player.currentTime * 1000;
      if (ms < r.startMs || ms > holdFrameMs(r)) player.currentTime = r.startMs / 1000;
    }
  });
  useEffect(() => () => mirrorRequest.current?.abort(), []);

  // The guard: whatever started playback (button, controls, resume), it stays inside the range and
  // stops promptly on the last in-range frame.
  useEffect(() => {
    if (!isPlaying) return;
    const timer = setInterval(() => {
      const r = rangeRef.current;
      if (!r || seekWait.current) return;
      const ms = player.currentTime * 1000;
      if (pastRangeEnd(ms, r)) {
        player.pause();
        player.currentTime = holdFrameMs(r) / 1000;
      } else if (ms < r.startMs - 60) {
        player.currentTime = r.startMs / 1000;
      }
    }, 16);
    return () => clearInterval(timer);
  }, [isPlaying, player]);

  // A newly committed trim moves a paused frame that is now outside it.
  useEffect(() => {
    if (!range || player.playing || seekWait.current) return;
    const ms = player.currentTime * 1000;
    if (ms < range.startMs || ms > holdFrameMs(range)) player.currentTime = clampToRange(ms, range) / 1000;
  }, [range?.startMs, range?.endMs, player]); // eslint-disable-line react-hooks/exhaustive-deps

  function pause() {
    cancelPending();
    player.pause();
  }

  /** Play inside the range: from here when inside it, otherwise from its start once that seek has landed. */
  function playRange() {
    cancelPending();
    const r = rangeRef.current ?? (durationMs ? { startMs: 0, endMs: durationMs } : null);
    if (!r) return playVideo(player, view.current);
    const token = playToken.current;
    const position = player.currentTime * 1000;
    const from = playbackStartMs(position, r);
    if (Math.abs(position - from) < 30) return playVideo(player, view.current);
    player.currentTime = from / 1000;
    const began = Date.now();
    // Recheck the real position before playing, so the previous frame doesn't flash.
    seekWait.current = setInterval(() => {
      if (token !== playToken.current) return;
      const landed = Math.abs(player.currentTime * 1000 - from) < 80;
      if (!landed && Date.now() - began < 800) return;
      if (seekWait.current) clearInterval(seekWait.current);
      seekWait.current = null;
      playVideo(player, view.current);
    }, 16);
  }

  async function toggleMirror() {
    setMirrorError(null);
    cancelPending();
    resumeAt.current = player.currentTime;
    player.pause();
    if (edit.mirrored) return onEdit({ mirrored: false });
    if (!canPrepareMirror || edit.preview) return onEdit({ mirrored: true });
    if (mirrorRequest.current) return;
    const request = new AbortController();
    mirrorRequest.current = request;
    setPreparing(Date.now());
    try {
      const preview = await createMirroredPreview(video, request.signal);
      if (!request.signal.aborted) onEdit({ mirrored: true, preview });
    } catch (error) {
      if (!request.signal.aborted) {
        resumeAt.current = null;
        setMirrorError(error instanceof Error ? error.message : 'The recording could not be mirrored.');
      }
    } finally {
      if (mirrorRequest.current === request) mirrorRequest.current = null;
      setPreparing(undefined);
    }
  }

  return (
    <View style={styles.container}>
      <View style={[styles.frame, { height }]}>
        {/* With an active trim the bounded controls below own playback; native controls could leave the range. */}
        <VideoView ref={view} player={player} nativeControls={!flipInPlace && !range} contentFit="contain"
          style={[styles.video, flipInPlace && styles.flipped]} />
        <VideoStatus key={uri} player={player} source={uri} view={view} loader={preparing ? null : TAKE_LOADING} />
        <Pressable onPress={toggleMirror} disabled={!!preparing} accessibilityRole="switch"
          accessibilityState={{ checked: edit.mirrored, busy: !!preparing }} accessibilityLabel="Mirror my recording"
          style={[styles.mirror, edit.mirrored && styles.mirrorOn]}>
          <Ionicons name="swap-horizontal" size={20} color={colors.text} />
        </Pressable>
      </View>
      {preparing && <Pending size={88} priority={2} startedAt={preparing} label="Preparing mirrored recording…" />}
      {mirrorError && <Text accessibilityRole="alert" style={styles.error}>{mirrorError}</Text>}
      <TrimPanel player={player} durationMs={durationMs} trim={edit.trim} playing={isPlaying}
        onPlay={playRange} onPause={pause}
        onChange={(trim) => onEdit({ trim })} onDragChange={onDragChange} />
    </View>
  );
}

type Target = 'start' | 'end' | 'scrub';
const HANDLE = 18;
const GRAB_PX = 26;
const SEEK_EVERY_MS = 70;

function TrimPanel({ player, durationMs, trim, playing, onPlay, onPause, onChange, onDragChange }: {
  player: VideoPlayer;
  durationMs: number | null;
  playing: boolean;
  onPlay: () => void;
  /** Pauses and voids any pending bounded play. */
  onPause: () => void;
  trim: Trim | null;
  onChange: (trim: Trim | null) => void;
  onDragChange?: (dragging: boolean) => void;
}) {
  const problem = trimProblem(durationMs);
  const total = durationMs ?? 1;
  const committed = trim ? clampTrim(trim, total) : { startMs: 0, endMs: total };
  const [draft, setDraft] = useState<Trim | null>(null);
  const [cursorMs, setCursorMs] = useState<number | null>(null);
  const selection = draft ?? committed;
  const { currentTime } = useEvent(player, 'timeUpdate', { currentTime: 0, currentLiveTimestamp: null, currentOffsetFromLive: null, bufferedPosition: 0 });
  const [railWidth, setRailWidth] = useState(0);
  const drag = useRef({ target: null as Target | null, offsetPx: 0, lastSeek: 0, draft: committed });
  const scale = railWidth > 0 ? total / railWidth : 0;
  const toPx = (ms: number) => (railWidth ? (ms / total) * railWidth : 0);

  const seek = (ms: number, precise: boolean) => {
    const now = Date.now();
    if (!precise && now - drag.current.lastSeek < SEEK_EVERY_MS) return;
    drag.current.lastSeek = now;
    player.currentTime = Math.max(0, ms) / 1000;
  };

  // The touch area is HANDLE wider than the rail on each side so both handles sit inside it;
  // convert its x to rail coordinates.
  const gesture = useTrackGesture({
    begin(touchX) {
      const x = touchX - HANDLE;
      if (!scale) return;
      // Moving a handle or scrubbing pauses playback.
      onPause();
      const current = committed;
      const [startPx, endPx] = [toPx(current.startMs), toPx(current.endMs)];
      const nearStart = Math.abs(x - startPx);
      const nearEnd = Math.abs(x - endPx);
      const target: Target = Math.min(nearStart, nearEnd) <= GRAB_PX ? (nearStart < nearEnd || (nearStart === nearEnd && x < startPx) ? 'start' : 'end') : 'scrub';
      drag.current = { target, offsetPx: target === 'start' ? startPx - x : target === 'end' ? endPx - x : 0, lastSeek: 0, draft: current };
      onDragChange?.(true);
      if (target === 'scrub') {
        // Scrubbing stays inside the committed trim.
        const ms = clampToRange(x * scale, current);
        setCursorMs(ms);
        seek(ms, true);
      } else {
        setDraft(current);
        seek(target === 'start' ? current.startMs : holdFrameMs(current), true);
      }
    },
    move(touchX) {
      const x = touchX - HANDLE;
      const { target, offsetPx } = drag.current;
      if (!target || !scale) return;
      const ms = Math.min(total, Math.max(0, (x + offsetPx) * scale));
      if (target === 'scrub') {
        const inside = clampToRange(ms, committed);
        setCursorMs(inside);
        return seek(inside, false);
      }
      const next = clampTrim(target === 'start' ? { ...drag.current.draft, startMs: ms } : { ...drag.current.draft, endMs: ms }, total, target);
      drag.current.draft = next;
      setDraft(next);
      // The previewed frame stays inside the draft interval.
      seek(target === 'start' ? next.startMs : holdFrameMs(next), false);
    },
    end(touchX) {
      const x = touchX === null ? null : touchX - HANDLE;
      const { target, offsetPx } = drag.current;
      drag.current.target = null;
      onDragChange?.(false);
      if (!target) return;
      if (target === 'scrub') {
        const ms = x === null ? cursorMs : clampToRange((x + offsetPx) * scale, committed);
        if (ms !== null) seek(ms, true);
        setCursorMs(null);
        return;
      }
      let next = drag.current.draft;
      if (x !== null) {
        const ms = Math.min(total, Math.max(0, (x + offsetPx) * scale));
        next = clampTrim(target === 'start' ? { ...next, startMs: ms } : { ...next, endMs: ms }, total, target);
      }
      setDraft(null);
      // The precise selection is committed on release.
      onChange(next.startMs <= 0 && next.endMs >= total ? null : next);
      seek(target === 'start' ? next.startMs : holdFrameMs(next), true);
    },
  }, !problem);

  function nudge(handle: 'start' | 'end', deltaMs: number) {
    const next = clampTrim(handle === 'start' ? { ...committed, startMs: committed.startMs + deltaMs } : { ...committed, endMs: committed.endMs + deltaMs }, total, handle);
    onChange(next.startMs <= 0 && next.endMs >= total ? null : next);
    onPause();
    player.currentTime = (handle === 'start' ? next.startMs : holdFrameMs(next)) / 1000;
  }

  const cursor = cursorMs ?? Math.min(total, Math.max(0, currentTime * 1000));
  return (
    <View style={styles.panel}>
      <Text style={styles.title} accessibilityRole="header">Trim your attempt</Text>
      {problem ? <Text style={styles.help}>{problem}</Text> : (
        <>
          <Text style={styles.help}>Drag the handles to trim the start and end. Drag inside the timeline to scrub. Only the highlighted part is evaluated.</Text>
          <View style={styles.labels}>
            <Text style={type.body}>Start {formatTrimTime(selection.startMs)}</Text>
            <Text style={type.body}>End {formatTrimTime(selection.endMs)}</Text>
          </View>
          <View ref={gesture.ref} {...gesture.handlers} style={styles.touchArea} accessibilityLabel="Trim timeline"
            onLayout={gesture.onLayout}>
          <View style={styles.rail} pointerEvents="none" onLayout={(event) => setRailWidth(event.nativeEvent.layout.width)}>
            <View style={styles.track}>
              {Array.from({ length: 19 }, (_, i) => <View key={i} style={[styles.tick, { left: `${(i + 1) * 5}%` }]} />)}
            </View>
            <View pointerEvents="none" style={[styles.selection, { left: toPx(selection.startMs), width: Math.max(0, toPx(selection.endMs) - toPx(selection.startMs)) }]} />
            <View pointerEvents="none" style={[styles.cursor, { left: toPx(cursor) - 1 }]} />
            <Handle side="start" left={toPx(selection.startMs) - HANDLE} ms={selection.startMs} onNudge={(d) => nudge('start', d)} />
            <Handle side="end" left={toPx(selection.endMs)} ms={selection.endMs} onNudge={(d) => nudge('end', d)} />
          </View>
          </View>
          <View style={styles.labels}>
            <Text style={type.caption}>Selected {formatTrimTime(selection.endMs - selection.startMs)}</Text>
            <Text style={[type.caption, styles.tabular]}>{formatTrimTime(cursor)} / {formatTrimTime(total)}</Text>
          </View>
          <View style={styles.buttons}>
            <Pressable onPress={playing ? onPause : onPlay} accessibilityRole="button" style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
              <Text style={[type.label, styles.buttonText]}>{playing ? 'Pause' : 'Play selection'}</Text>
            </Pressable>
            <Pressable onPress={() => { onPause(); onChange(null); player.currentTime = 0; }} disabled={!trim}
              accessibilityRole="button" style={({ pressed }) => [styles.button, !trim && styles.disabled, pressed && styles.pressed]}>
              <Text style={[type.label, styles.buttonText]}>Reset trim</Text>
            </Pressable>
          </View>
        </>
      )}
    </View>
  );
}

function Handle({ side, left, ms, onNudge }: { side: 'start' | 'end'; left: number; ms: number; onNudge: (deltaMs: number) => void }) {
  return (
    <View accessible accessibilityRole="adjustable" accessibilityLabel={side === 'start' ? 'Trim start' : 'Trim end'}
      accessibilityValue={{ text: `${(ms / 1000).toFixed(1)} seconds` }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent }) => onNudge(nativeEvent.actionName === 'increment' ? 100 : -100)}
      pointerEvents="none" style={[styles.handle, side === 'start' ? styles.startHandle : styles.endHandle, { left }]}>
      <View style={styles.grip} />
      <View style={styles.grip} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.md },
  frame: { ...editorial, overflow: 'hidden', backgroundColor: colors.media },
  video: { width: '100%', height: '100%' },
  flipped: { transform: [{ scaleX: -1 }] },
  mirror: { ...ink, position: 'absolute', top: 10, right: 10, width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.lime },
  mirrorOn: { backgroundColor: colors.lime },
  error: { ...type.body, color: colors.bad },
  panel: { ...ink, backgroundColor: colors.surface, padding: spacing.lg, gap: spacing.sm },
  title: { ...type.body, fontSize: 24, lineHeight: 30 },
  help: { ...type.caption },
  labels: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  tabular: { fontVariant: ['tabular-nums'] },
  touchArea: { height: 56, paddingHorizontal: HANDLE },
  rail: { flex: 1, justifyContent: 'center' },
  track: { position: 'absolute', left: 0, right: 0, top: 12, bottom: 12, backgroundColor: colors.periwinkle, opacity: 0.5 },
  tick: { position: 'absolute', top: 8, bottom: 8, width: 1, backgroundColor: colors.muted },
  selection: { position: 'absolute', top: 6, bottom: 6, backgroundColor: 'rgba(220,227,255,0.9)', borderTopWidth: 2, borderBottomWidth: 2, borderColor: colors.primary },
  cursor: { position: 'absolute', top: 0, bottom: 0, width: 2, backgroundColor: colors.text },
  handle: { position: 'absolute', top: 2, bottom: 2, width: HANDLE, backgroundColor: colors.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3 },
  startHandle: { borderTopLeftRadius: 4, borderBottomLeftRadius: 4 },
  endHandle: { borderTopRightRadius: 4, borderBottomRightRadius: 4 },
  grip: { width: 2, height: 18, backgroundColor: colors.onPrimary },
  buttons: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap', marginTop: spacing.xs },
  button: { minHeight: 48, paddingHorizontal: spacing.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.xs, backgroundColor: colors.purple },
  buttonText: { color: colors.primary },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.8 },
});
