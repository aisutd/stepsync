import type { PickedVideo } from '@/api/types';
import type { Interval } from '@/lib/capture';

/** What the practice tutorial should do while the inline recorder runs. */
/** `stopped`: capture ended and the take is being saved; the tutorial stays paused for that run. */
export type RecorderPhase = { phase: 'idle' | 'countdown' | 'recording' | 'stopped'; run: number };

export type StepVideoInputProps = {
  step: number;
  /** Where the take is kept in the session (see recordingKey). */
  recordingKey: string;
  danceId?: string | null;
  /** The whole dance video, shown above the camera while recording. */
  clipSource?: string | null;
  /** The selected step's exact interval; null uses the fallback recording limit. */
  interval: Interval | null;
  /** Measured tutorial display ratio (width / height); null until known. */
  ratio: number | null;
  hasVideo: boolean;
  disabled?: boolean;
  previewHeight?: number;
  /** Called with `start` when the dancer asks to record, so a replacement can be confirmed first. */
  onBeforeStart?: (start: () => void) => void;
  onRecorded: (video: PickedVideo) => void;
  onActiveChange: (active: boolean) => void;
  onPhase?: (phase: RecorderPhase) => void;
  /** Each new value starts recording at once (already confirmed by the caller). */
  startToken?: number;
};
