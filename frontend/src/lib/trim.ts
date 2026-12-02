// Pre-evaluation trim of a take. Pure functions, unit tested in frontend/tests.

/** Shortest part of a take that can be evaluated (the backend enforces the same). */
export const MIN_TRIM_MS = 500;
/** Selections this close to the full take are sent as the full take. */
const FULL_TAKE_TOLERANCE_MS = 30;

export type Trim = { startMs: number; endMs: number };

/** Keep a selection inside the take and at least MIN_TRIM_MS long; `moving` is the handle being dragged. */
export function clampTrim(trim: Trim, durationMs: number, moving: 'start' | 'end' | 'both' = 'both'): Trim {
  const total = Math.max(MIN_TRIM_MS, durationMs);
  let startMs = Math.min(Math.max(0, trim.startMs), total - MIN_TRIM_MS);
  let endMs = Math.max(Math.min(total, trim.endMs), MIN_TRIM_MS);
  if (endMs - startMs < MIN_TRIM_MS) {
    if (moving === 'end') endMs = Math.min(total, startMs + MIN_TRIM_MS);
    else startMs = Math.max(0, endMs - MIN_TRIM_MS);
    if (endMs - startMs < MIN_TRIM_MS) endMs = startMs + MIN_TRIM_MS;
  }
  return { startMs: Math.round(startMs), endMs: Math.round(endMs) };
}

/** The interval to send with the evaluation, or null to keep the full-take request. */
export function trimRequest(trim: Trim | null, durationMs: number | null): Trim | null {
  if (!trim || !durationMs) return null;
  const full = trim.startMs <= FULL_TAKE_TOLERANCE_MS && trim.endMs >= durationMs - FULL_TAKE_TOLERANCE_MS;
  return full ? null : clampTrim(trim, durationMs);
}

/**
 * The take's length for the trim scale. The first trustworthy value wins and is kept while the
 * decoder refreshes metadata (a browser WebM reports Infinity before it is scanned).
 */
export function stableDuration(current: number | null, measured: number | null | undefined): number | null {
  if (current !== null && current > 0) return current;
  return measured !== null && measured !== undefined && Number.isFinite(measured) && measured > 0 ? Math.round(measured) : current;
}

/** Why a take can't be trimmed, or null when it can. */
export function trimProblem(durationMs: number | null): string | null {
  if (durationMs === null) return "We couldn't read how long this recording is, so it can't be trimmed. You can still evaluate the whole take or record again.";
  if (durationMs < MIN_TRIM_MS) return 'This recording is shorter than half a second, which is too short to evaluate. Record it again.';
  return null;
}

/** 1234 -> "1.2s", 75400 -> "1:15.4" */
export function formatTrimTime(ms: number): string {
  const total = Math.max(0, ms) / 1000;
  const minutes = Math.floor(total / 60);
  const rest = (total - minutes * 60).toFixed(1);
  return minutes > 0 ? `${minutes}:${rest.padStart(4, '0')}` : `${rest}s`;
}
