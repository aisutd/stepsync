// Pure timing rules for the completed-evaluation review player, so they can be unit tested
// (frontend/tests/review-sync.test.mjs). All times are seconds on each video's own file clock.
import type { ScoreAnnotation, ScoreReviewRange } from '@/api/types';

export type ReviewBounds = { refStart: number; refEnd: number; pracStart: number; pracEnd: number };
/** Where both players sit: `tau` is the tutorial-clock position, recording = tau + offset. */
export type ReviewPosition = { tau: number; offset: number; tutorial: number; recording: number };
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
 * One measured finding, identified by the backend annotation id. A multi-sentence message is still
 * one finding; two findings with the same text at different times are two findings.
 */
export type Finding = {
  id: string;
  kind: ReviewMode;
  annotation: ScoreAnnotation;
  /** Its own recording interval (seconds on the original recording clock); equal for a point event. */
  start: number;
  end: number;
};
export type Findings = { all: Finding[]; motion: Finding[]; timing: Finding[] };

/** category "timing" is Timing; "position" (and anything older/unknown) is Motion. */
export function findingKind(a: Pick<ScoreAnnotation, 'category'>): ReviewMode {
  return a.category === 'timing' ? 'timing' : 'motion';
}

/** The scorer's annotations as distinct findings in chronological (recording) order. */
export function reviewFindings(list: ScoreAnnotation[] | undefined | null): Findings {
  const seen = new Set<string>();
  const all: Finding[] = [];
  for (const a of list ?? []) {
    if (!a || typeof a.id !== 'string' || !a.id || seen.has(a.id)) continue;
    if (!finite(a.referenceTime) || !finite(a.practiceTime)) continue;
    seen.add(a.id);
    const [start, end] = range(a);
    all.push({ id: a.id, kind: findingKind(a), annotation: a, start, end });
  }
  all.sort((x, y) => x.annotation.practiceTime - y.annotation.practiceTime || x.start - y.start
    || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  return { all, motion: all.filter((f) => f.kind === 'motion'), timing: all.filter((f) => f.kind === 'timing') };
}

/** The first nonempty category (Motion when both or neither have findings). */
export function initialMode(findings: Findings): ReviewMode {
  return findings.motion.length === 0 && findings.timing.length > 0 ? 'timing' : 'motion';
}

/** How close to a point event (no interval) the playhead must be to count it as active. */
const POINT_EPS = 0.2;

/** Findings active at this recording time, each by its own interval (or point), never by a group's. */
export function activeFindings(findings: Finding[], recordingTime: number): Finding[] {
  if (!finite(recordingTime)) return [];
  return findings.filter((f) => {
    const eps = f.end - f.start < 1e-6 ? POINT_EPS : ACTIVE_EPS;
    return recordingTime >= f.start - eps && recordingTime <= f.end + eps;
  });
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

/**
 * Markers that would overlap on screen share one visual cluster; every member stays selectable on
 * its own (the cluster opens a chooser). Motion markers sit at their practiceTime; timing bands
 * cluster when their starts are this close, so coincident bands are never hidden.
 */
export type MarkerCluster = { key: string; kind: ReviewMode; left: number; width: number; items: Finding[] };

export function markerClusters(findings: Finding[], b: ReviewBounds, widthPx: number, minGapPx = 24): MarkerCluster[] {
  const placed = findings.map((f) => f.kind === 'timing'
    ? { f, ...bandFraction(f.annotation, b) }
    : { f, left: railFraction(f.annotation.practiceTime, b), width: 0 });
  placed.sort((x, y) => x.left - y.left || x.f.annotation.practiceTime - y.f.annotation.practiceTime);
  const gap = widthPx > 0 ? minGapPx / widthPx : 1e-9;
  const clusters: MarkerCluster[] = [];
  let anchor = -Infinity;
  for (const p of placed) {
    const last = clusters[clusters.length - 1];
    if (last && p.left - anchor <= gap) {
      last.items.push(p.f);
      const right = Math.max(last.left + last.width, p.left + p.width);
      last.width = right - last.left;
    } else {
      clusters.push({ key: p.f.id, kind: p.f.kind, left: p.left, width: p.width, items: [p.f] });
      anchor = p.left;
    }
  }
  for (const c of clusters) c.key = c.items.map((f) => f.id).join('|');
  return clusters;
}

/** Which cluster a press at `x` (of `width` px) lands on, with a generous touch target. */
export function hitTarget(x: number, width: number, clusters: MarkerCluster[], slopPx = 22): MarkerCluster | null {
  if (!(width > 0)) return null;
  let best: MarkerCluster | null = null;
  let distance = Infinity;
  for (const c of clusters) {
    const band = c.kind === 'timing';
    const lo = c.left * width - (band ? slopPx / 2 : slopPx);
    const hi = (c.left + c.width) * width + (band ? slopPx / 2 : slopPx);
    if (x < lo || x > hi) continue;
    const d = band ? 0 : Math.abs(c.left * width - x);
    if (d < distance) { distance = d; best = c; }
  }
  return best;
}

/** 0.74 -> "0:00.7", 59.99 -> "1:00.0" (rounded to tenths before splitting minutes). */
export function clockLabel(seconds: number): string {
  const tenths = Math.round(Math.max(0, Number.isFinite(seconds) ? seconds : 0) * 10);
  const minutes = Math.floor(tenths / 600);
  return `${minutes}:${((tenths - minutes * 600) / 10).toFixed(1).padStart(4, '0')}`;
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
