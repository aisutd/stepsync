// Timing and framing rules shared by the native camera, the full-screen web camera and the inline
// web recorder. Pure functions, so they can be unit tested (frontend/tests).

export const COUNTDOWN_SECONDS = 3;
/** Recording continues this long after the step's interval, to finish the move and settle. */
export const EXTRA_CAPTURE_SECONDS = 10;
/** Without a valid step interval: the full-screen cameras record up to 180 s, the inline web one 15 s. */
export const FULLSCREEN_FALLBACK_SECONDS = 180;
export const INLINE_FALLBACK_SECONDS = 15;
/** Portrait camera frame (720p held upright). */
export const PORTRAIT_CAMERA = 9 / 16;
/** Browser camera-only fallback frame. */
export const LANDSCAPE_CAMERA = 16 / 9;

export type Interval = { startMs: number; endMs: number };
export type Size = { width: number; height: number };

/** A step interval is valid when both ends are finite, the start is nonnegative and the end later. */
export function validInterval(start: unknown, end: unknown): Interval | null {
  const startMs = typeof start === 'string' && start.trim() !== '' ? Number(start) : typeof start === 'number' ? start : NaN;
  const endMs = typeof end === 'string' && end.trim() !== '' ? Number(end) : typeof end === 'number' ? end : NaN;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs <= startMs) return null;
  return { startMs, endMs };
}

/** Capture allowance in seconds, counted from capture start (the countdown is not included). */
export function captureSeconds(interval: Interval | null, fallbackSeconds: number): number {
  return interval ? (interval.endMs - interval.startMs) / 1000 + EXTRA_CAPTURE_SECONDS : fallbackSeconds;
}

/** The largest box with width/height `ratio` that fits in `width` x `height`. */
export function fitRect(width: number, height: number, ratio: number): Size {
  if (!(width > 0) || !(height > 0) || !(ratio > 0) || !Number.isFinite(ratio)) return { width: 0, height: 0 };
  const fitted = Math.min(width, height * ratio);
  return { width: fitted, height: fitted / ratio };
}

/**
 * Native practice framing: a tutorial-shaped box centered in the lower pane, then the 9:16 portrait
 * camera centered inside that box. Without a tutorial layout the camera fits 9:16 in the whole stage.
 */
export function nativeCameraFrame(pane: Size, tutorialRatio: number | null): Size {
  if (tutorialRatio === null) return fitRect(pane.width, pane.height, PORTRAIT_CAMERA);
  const box = fitRect(pane.width, pane.height, tutorialRatio);
  return fitRect(box.width, box.height, PORTRAIT_CAMERA);
}

/** A display ratio from a route parameter, or null when missing or unusable. */
export function parseRatio(value: unknown): number | null {
  const ratio = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN;
  return Number.isFinite(ratio) && ratio > 0.1 && ratio < 10 ? ratio : null;
}

/** 0 -> "0:00", 75.4 -> "1:15" */
export function formatElapsed(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
