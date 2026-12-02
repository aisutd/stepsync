// The one place backend review payloads are normalized to the shapes in types.ts.
// The backend sends poseTracks as { tutorial, recording } with frames { t, points }; older payloads
// used { reference, practice } and { time, points }. Both are accepted; the app only sees the first.
import type { AnalysisResult, PoseTrack } from './types';

type LooseFrame = { t?: unknown; time?: unknown; points?: unknown };
type LooseTrack = Omit<Partial<PoseTrack>, 'frames'> & { frames?: LooseFrame[] };

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function track(raw: unknown): PoseTrack | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as LooseTrack;
  if (!finite(t.width) || !finite(t.height) || !Array.isArray(t.frames)) return null;
  const frames = t.frames
    .map((f) => ({ t: finite(f?.t) ? f.t : finite(f?.time) ? f.time : NaN, points: Array.isArray(f?.points) ? f.points : [] }))
    .filter((f) => Number.isFinite(f.t)) as PoseTrack['frames'];
  return {
    width: t.width,
    height: t.height,
    sampleInterval: finite(t.sampleInterval) ? t.sampleInterval : 1 / 15,
    mirrored: !!t.mirrored,
    joints: Array.isArray(t.joints) ? t.joints : [],
    frames,
  };
}

/** Normalize a POST /analyze or saved-step practice response. Unknown fields pass through. */
export function normalizeAnalysis<T extends AnalysisResult>(raw: T): T {
  const tracks = (raw as { poseTracks?: Record<string, unknown> }).poseTracks;
  let poseTracks: AnalysisResult['poseTracks'];
  if (tracks && typeof tracks === 'object') {
    const tutorial = track(tracks.tutorial ?? tracks.reference);
    const recording = track(tracks.recording ?? tracks.practice);
    poseTracks = tutorial && recording ? { tutorial, recording } : undefined;
  }
  const coachingCues = Array.isArray(raw.coachingCues)
    ? raw.coachingCues.filter((c) => c && finite(c.practiceTime) && finite(c.referenceTime) && typeof c.observation === 'string')
    : undefined;
  return { ...raw, poseTracks, coachingCues };
}
