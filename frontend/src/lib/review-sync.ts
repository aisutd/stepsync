// Pure timing rules for the completed-evaluation review player, so they can be unit tested
// (frontend/tests/review-sync.test.mjs). All times are seconds on each video's own file clock.
import type { ScoreAnnotation, ScoreReviewRange } from '@/api/types';

export type ReviewBounds = { refStart: number; refEnd: number; pracStart: number; pracEnd: number };
/** Where both players sit: `tau` is the tutorial-clock position, recording = tau + offset. */
export type ReviewPosition = { tau: number; offset: number; tutorial: number; recording: number };
export type MotionGroup = { id: string; start: number; end: number; lead: ScoreAnnotation; items: ScoreAnnotation[] };
export type ReviewMode = 'motion' | 'timing';

const MIN_SPAN = 0.1;
/** Tolerance when deciding whether a recording time falls inside a diagnostic's range. */
const ACTIVE_EPS = 0.05;

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * The scored intervals, seeded from the selected saved step and the submitted take interval. The
 * scorer's review range only fills in what those don't give.
 */
export function reviewBounds(input: {
  stepStartMs: number;
  stepEndMs: number;
  evaluated?: { startMs: number; endMs: number } | null;
  review?: ScoreReviewRange | null;
  durationMs?: number | null;
}): ReviewBounds {
  const { stepStartMs, stepEndMs, evaluated, review, durationMs } = input;
  const stepValid = finite(stepStartMs) && finite(stepEndMs) && stepEndMs > stepStartMs && stepStartMs >= 0;
  const refStart = stepValid ? stepStartMs / 1000 : review?.referenceStart ?? 0;
  const refEnd = Math.max(refStart + MIN_SPAN, stepValid ? stepEndMs / 1000 : review?.referenceEnd ?? refStart);
  const evalValid = !!evaluated && finite(evaluated.startMs) && finite(evaluated.endMs) && evaluated.endMs > evaluated.startMs;
  const pracStart = evalValid ? evaluated!.startMs / 1000 : review?.practiceStart ?? 0;
  const wholeEnd = durationMs && durationMs > 0 ? durationMs / 1000 : review?.practiceEnd ?? pracStart;
  const pracEnd = Math.max(pracStart + MIN_SPAN, evalValid ? evaluated!.endMs / 1000 : wholeEnd);
  return { refStart, refEnd, pracStart, pracEnd };
}

/** "Start together": both players at the starts of their evaluated intervals, no correction offset. */
export function startPosition(b: ReviewBounds): ReviewPosition {
  return { tau: b.refStart, offset: b.pracStart - b.refStart, tutorial: b.refStart, recording: b.pracStart };
}

/** A correction tap: the tutorial at its referenceTime and the recording at its matched practiceTime. */
export function jumpPosition(a: Pick<ScoreAnnotation, 'referenceTime' | 'practiceTime'>, b: ReviewBounds): ReviewPosition {
  return {
    tau: a.referenceTime,
    offset: a.practiceTime - a.referenceTime,
    tutorial: clamp(a.referenceTime, b.refStart, b.refEnd),
    recording: clamp(a.practiceTime, b.pracStart, b.pracEnd),
  };
}

/** A diagnostic's recording range, falling back to its single moment. */
function range(a: ScoreAnnotation): [number, number] {
  const start = finite(a.practiceStart) ? a.practiceStart : a.practiceTime;
  const end = finite(a.practiceEnd) ? a.practiceEnd : a.practiceTime;
  return [Math.min(start, end, a.practiceTime), Math.max(start, end, a.practiceTime)];
}

/**
 * Separates the scorer's mixed annotations. Motion diagnostics whose recording-time evidence overlaps
 * become one numbered group (led by the most severe); timing diagnostics stay individual ranges.
 */
export function splitAnnotations(list: ScoreAnnotation[] | undefined | null): { motion: MotionGroup[]; timing: ScoreAnnotation[] } {
  const usable = (list ?? []).filter((a) => finite(a.referenceTime) && finite(a.practiceTime));
  const timing = usable.filter((a) => a.category === 'timing').sort((a, b) => range(a)[0] - range(b)[0]);
  const motion: MotionGroup[] = [];
  for (const a of usable.filter((x) => x.category !== 'timing').sort((x, y) => range(x)[0] - range(y)[0])) {
    const [start, end] = range(a);
    const last = motion[motion.length - 1];
    if (last && start <= last.end) {
      last.items.push(a);
      last.end = Math.max(last.end, end);
      if ((a.severity ?? 0) > (last.lead.severity ?? 0)) last.lead = a;
    } else {
      motion.push({ id: a.id, start, end, lead: a, items: [a] });
    }
  }
  for (const g of motion) g.items.sort((x, y) => (y.severity ?? 0) - (x.severity ?? 0));
  return { motion, timing };
}

/** The diagnostics to show for this mode at this recording time; a tapped one always counts at its moment. */
export function activeAnnotations(mode: ReviewMode, groups: MotionGroup[], timing: ScoreAnnotation[],
  recordingTime: number, selectedId: string | null): ScoreAnnotation[] {
  const inside = (start: number, end: number) => recordingTime >= start - ACTIVE_EPS && recordingTime <= end + ACTIVE_EPS;
  if (mode === 'motion') {
    const hits = groups.filter((g) => inside(g.start, g.end));
    const selected = selectedId ? groups.find((g) => g.items.some((a) => a.id === selectedId)) : undefined;
    const group = selected && hits.includes(selected) ? selected : hits[0];
    return group ? group.items : [];
  }
  const hits = timing.filter((a) => inside(...range(a)));
  const chosen = selectedId ? hits.find((a) => a.id === selectedId) : undefined;
  return chosen ? [chosen, ...hits.filter((a) => a !== chosen)] : hits;
}

/** Position on the rail (0..1) of a recording time, relative to the evaluated take start. */
export function railFraction(recordingTime: number, b: ReviewBounds): number {
  return clamp((recordingTime - b.pracStart) / Math.max(1e-3, b.pracEnd - b.pracStart), 0, 1);
}

/** A timing band clamped to the rail. */
export function bandFraction(a: ScoreAnnotation, b: ReviewBounds): { left: number; width: number } {
  const [start, end] = range(a);
  const left = railFraction(start, b);
  return { left, width: Math.max(0, railFraction(end, b) - left) };
}

/** Which marker or band a press at `x` (of `width` px) lands on, with a generous touch target. */
export function hitTarget(mode: ReviewMode, x: number, width: number, groups: MotionGroup[], timing: ScoreAnnotation[],
  b: ReviewBounds, slopPx = 22): ScoreAnnotation | null {
  if (!(width > 0)) return null;
  if (mode === 'motion') {
    let best: ScoreAnnotation | null = null;
    let distance = slopPx;
    for (const g of groups) {
      const d = Math.abs(railFraction(g.lead.practiceTime, b) * width - x);
      if (d <= distance) { distance = d; best = g.lead; }
    }
    return best;
  }
  const slop = slopPx / 2;
  return timing.find((a) => {
    const { left, width: w } = bandFraction(a, b);
    return x >= left * width - slop && x <= (left + w) * width + slop;
  }) ?? null;
}

/** 0.74 -> "0:00.7" */
export function clockLabel(seconds: number): string {
  const total = Math.max(0, seconds);
  const minutes = Math.floor(total / 60);
  return `${minutes}:${(total - minutes * 60).toFixed(1).padStart(4, '0')}`;
}

/** The pre-evaluation frame size rule for this page. */
export function reviewFrameHeight(usableHeight: number): number {
  return Math.max(168, Math.min(300, (usableHeight - 380) / 2));
}

// --- shared playback clock ----------------------------------------------------------------
// One end-of-interval rule decides whether a clip may run, which decoder owns the clock and when
// review is finished, so a finished clip is never restarted and the longer clip never stalls.

/** A clip within this of its interval end counts as finished. */
export const END_EPS = 0.03;
/** A finished clip holds this far before its end: its last in-range frame. */
export const END_HOLD = 0.04;
export type ClockOwner = 'tutorial' | 'recording' | 'wall';

export function clipRuns(time: number, from: number, to: number): boolean {
  return time >= from && time < to - END_EPS;
}

export function clipFinished(time: number, to: number): boolean {
  return time >= to - END_EPS;
}

/** Where a clip that is not running sits: its start before it begins, its last in-range frame after. */
export function heldTime(time: number, from: number, to: number): number {
  return Math.min(Math.max(from, to - END_HOLD), Math.max(from, time));
}

/** The tutorial's decoder while it runs, else the recording's while it runs, else wall time (a gap). */
export function clockOwner(tau: number, offset: number, b: ReviewBounds, hasTutorial: boolean): ClockOwner {
  if (hasTutorial && clipRuns(tau, b.refStart, b.refEnd)) return 'tutorial';
  if (clipRuns(tau + offset, b.pracStart, b.pracEnd)) return 'recording';
  return 'wall';
}

/** Review ends only once both intervals are finished. */
export function reviewFinished(tau: number, offset: number, b: ReviewBounds, hasTutorial: boolean): boolean {
  return (!hasTutorial || clipFinished(tau, b.refEnd)) && clipFinished(tau + offset, b.pracEnd);
}

/** The shared position once both are finished. */
export function reviewEnd(offset: number, b: ReviewBounds, hasTutorial: boolean): number {
  return Math.max(hasTutorial ? b.refEnd : -Infinity, b.pracEnd - offset);
}

/**
 * One clock tick. `advancing` says whether the owner's decoder moved since the last tick; when it
 * didn't (buffering), the position holds instead of advancing on wall time. The position never goes
 * backwards, so the tutorial-to-recording handoff happens once and smoothly.
 */
export function nextTau(tau: number, offset: number, b: ReviewBounds, hasTutorial: boolean,
  decoders: { tutorial: number; recording: number; advancing: boolean }, elapsed: number):
  { tau: number; owner: ClockOwner; stalled: boolean; done: boolean } {
  const owner = clockOwner(tau, offset, b, hasTutorial);
  if (owner !== 'wall' && !decoders.advancing) return { tau, owner, stalled: true, done: false };
  const candidate = owner === 'tutorial' ? decoders.tutorial : owner === 'recording' ? decoders.recording - offset : tau + elapsed;
  const next = Math.max(tau, candidate);
  if (reviewFinished(next, offset, b, hasTutorial)) return { tau: reviewEnd(offset, b, hasTutorial), owner, stalled: false, done: true };
  return { tau: next, owner, stalled: false, done: false };
}
