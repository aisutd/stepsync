// The contract between the app and the FastAPI backend.
// Change it here first, then mirror it in the backend's response model.

export type PickedVideo = {
  uri: string;
  fileName: string;
  mimeType: string;
  durationMs: number | null;
  /** Set when the video came from a YouTube link instead of the phone. */
  youtube?: YouTubeSource;
};

export type YouTubeSource = {
  url: string;
  videoId: string;
  isShort: boolean;
  title: string;
  /** Name the backend saved it under; null in mock mode (nothing was downloaded). */
  serverFilename: string | null;
  /** Set when the video saved but Kaitlyn's pose extraction failed on it. */
  poseWarning?: string;
  /** Learnable steps the backend found in the dance. */
  steps?: DanceStep[];
};

/** One learnable step found by backend/app/segmentation.py. */
export type DanceStep = {
  /** Supabase steps.id; set on steps read from a saved dance. */
  id?: string;
  step_index: number;
  label: string;
  start_ms: number;
  end_ms: number;
  intensity: 'slow' | 'medium' | 'fast';
  /** Body parts moving more than usual in this step. */
  focus: ('arms' | 'legs' | 'head' | 'torso')[];
};

/** A dance saved in Supabase, as GET /dances lists it. */
export type DanceSummary = {
  /** Steps mastered in a row from the first one (user_dance_progress.steps_completed). */
  steps_completed?: number;
  id: string;
  title: string;
  source_url: string | null;
  /** Filename on the backend that saved it (GET /videos/{video_path}). */
  video_path: string | null;
  /** False when another teammate's backend saved it, so this backend can't play it. */
  video_available: boolean;
  duration_ms: number | null;
  status: 'processing' | 'ready' | 'failed';
  is_public: boolean;
  /** True for the signed-in user's own dances (only those can be edited). */
  mine: boolean;
  step_count: number;
  created_at: string | null;
};

/** GET /dances/{id}: a dance with its steps. */
export type DanceDetail = DanceSummary & {
  steps: DanceStep[];
  progress: DanceProgress;
  /** Upright size of the dance video (rotation applied), when this backend can read it. */
  video_width?: number | null;
  video_height?: number | null;
  /** Only with getDance(id, { repairProgress: true }): whether the progress summary was rewritten. */
  progressSummarySaved?: boolean;
};

/** The part of a take to score, in milliseconds on the take's own clock. */
export type PracticeTrim = { startMs: number; endMs: number };

/** Optional fields of a saved-step practice request. Omit both to score the whole, unmirrored take. */
export type PracticeOptions = { trim?: PracticeTrim | null; mirrored?: boolean };

/** Overlay points for one clip of the review player, on that clip's own timeline. */
export type PoseTrack = {
  width: number;
  height: number;
  /** Seconds between samples (at most 15 a second). */
  sampleInterval: number;
  /** True when coordinates and left/right labels are already flipped to match a mirrored take. */
  mirrored: boolean;
  joints: number[];
  /** Missing stretches are unreliable tracking and stay blank. Points are [joint id, x, y], normalized. */
  frames: { t: number; points: [number, number, number][] }[];
};

/** The signed-in user's mastery of a dance. A step is mastered with a score over 80. */
export type DanceProgress = {
  mastered_step_ids: string[];
  /** Best score per step id, for steps practiced at least once. */
  best_scores: Record<string, number>;
  /** Index of the step to practice next (first one not mastered); equals the step count when done. */
  current_step: number;
  steps_completed: number;
  completed: boolean;
};

/** POST /dances/{id}/steps/{step_id}/practice: a scored attempt at one step. */
export type StepPracticeResult = AnalysisResult & {
  /** DTW-aligned annotated snapshots of the lowest-scoring movements. */
  visualIssues?: { id: string; practiceTime: number; referenceTime: number; joints: number[]; referenceImage: string; practiceImage: string }[];
  stepId: string;
  stepIndex: number;
  /** False for a movement-only result (masteryEligible=false), which is shown but never counts. */
  passed: boolean;
  /** True once the attempt insert is confirmed, even if the progress refresh after it failed. */
  attemptSaved?: boolean;
  /**
   * saved: insert confirmed. failed: not saved. unconfirmed: the insert's answer was lost, so it may
   * have counted. not_counted: a movement-only result, never saved. Absent on older backends.
   */
  saveStatus?: 'saved' | 'failed' | 'unconfirmed' | 'not_counted';
  /** False when `progress` couldn't be re-read/saved after the attempt; refresh it with getDance. */
  progressConfirmed?: boolean;
  progress: DanceProgress;
  /** Set when saving the attempt or refreshing progress failed; says which. */
  progress_error?: string;
};

/** Response of POST /reference-videos (Rodrigo's YouTube intake). */
export type YouTubeImportResponse = {
  status: 'uploaded' | 'processing' | 'completed' | 'failed';
  source_url: string;
  filename: string;
  size_bytes: number;
  metadata: { duration_seconds: number; width: number; height: number; fps: number };
  pose_processing: string;
  persisted: boolean;
  pose_error?: string | null;
  /** Whether the keypoints and motion features reached Supabase. */
  supabase_status: 'saved' | 'not_configured' | 'skipped' | 'failed';
  supabase_dance_id?: string | null;
  supabase_error?: string | null;
  frames_saved?: number | null;
  steps?: DanceStep[];
};

export type StepFeedback = {
  id: string;
  label: string;
  /** Seconds into the practice video. */
  start: number;
  end: number;
  /** Similarity to the reference, 0 to 100. */
  score: number;
  feedback: string;
  /** Seconds into the reference video this section covers. */
  referenceStart?: number;
  referenceEnd?: number;
  movementScore?: number;
  timingScore?: number | null;
  worstReferenceTime?: number;
  worstPracticeTime?: number;
};

export type ScoreReviewRange = {
  referenceStart: number;
  referenceEnd: number;
  practiceStart: number;
  practiceEnd: number;
};

export type ScoreAnnotation = ScoreReviewRange & {
  id: string;
  code: string;
  category: 'position' | 'timing';
  message: string;
  bodyPart: string;
  referenceBodyPart: string;
  joints: number[];
  referenceJoints: number[];
  referenceTime: number;
  practiceTime: number;
  severity: number;
  /** The dancer's anatomical side and joints in the raw recording (same for a mirrored or unmirrored take). */
  learnerBodyPart?: string;
  learnerJoints?: number[];
  /** Joint ids on the recording overlay as shown (equal to `joints`). */
  displayJoints?: number[];
};

/**
 * One coaching cue. The backend authors every fact (side, direction, times, numbers); `source` says
 * whether Gemini chose the rehearsal technique ("gemini") or the rules did ("rules").
 */
export type CoachingCue = {
  id: string;
  /** Seconds on the recording's own clock and on the tutorial's. */
  practiceTime: number;
  referenceTime: number;
  bodyPart: string;
  observation: string;
  drill: string;
  source: 'gemini' | 'rules';
  /** The annotations[].id this cue coaches. Its own `id` (cue-1...) only names the provider selection. */
  annotationId?: string;
  technique?: string;
  correction?: string;
  practiceStart?: number;
  practiceEnd?: number;
  referenceStart?: number;
  referenceEnd?: number;
  displayJoints?: number[];
  referenceJoints?: number[];
};

/** POST /analyze and step evaluation. Diagnostic fields are absent in the local mock response. */
export type AnalysisResult = {
  /** Set by the backend so a result can be looked up later. */
  sessionId?: string;
  /** 0 to 100. When timing is unavailable the score is movement-only. */
  overallScore: number;
  movementScore?: number;
  timingScore?: number | null;
  /** Practice duration divided by the reference's: above 1 means slower than the tutorial. */
  tempoRatio?: number | null;
  scoringFrames?: 'all_smoothed';
  scoringVersion?: string;
  scoreBasis?: 'movement_and_timing' | 'movement_only';
  masteryEligible?: boolean;
  assessmentStatus?: string;
  assessmentReason?: string | null;
  positionScore?: number;
  movement?: {
    dtwScore: number;
    travelScore: number;
    normalizedDtwCost: number;
    practiceTravel: number;
    referenceTravel: number;
    travelRatio: number;
    quality: number;
    method: string;
    poseAgreement: number;
    placementAgreement: number;
  };
  timing?: {
    method: string;
    status: 'disabled' | 'unavailable' | 'ok';
    score: number | null;
    reason?: string;
    matchedCoverage?: number;
    paceRatio?: number;
    anchors: {
      referenceTime: number;
      practiceTime: number;
      referenceRange: [number, number];
      practiceRange: [number, number];
    }[];
    substeps: (ScoreReviewRange & {
      classification: 'longer' | 'shorter' | 'unresolved';
      durationRatio: number;
      score: number;
    })[];
    takeaway: (ScoreReviewRange & { text: string; scope: 'overall' | 'span' | 'local' }) | null;
  };
  annotations?: ScoreAnnotation[];
  /** At most three ranked cues; absent from older backends, empty when nothing precise was measured. */
  coachingCues?: CoachingCue[];
  review?: ScoreReviewRange;
  steps: StepFeedback[];
  /** Review overlays; absent on older results or when they couldn't be prepared. */
  poseTracks?: { tutorial: PoseTrack; recording: PoseTrack };
  /** Whether the take was explicitly mirrored before scoring. */
  practiceMirrored?: boolean;
  /** The trimmed part of the take that was scored; null for the whole take. */
  evaluatedInterval?: { startMs: number; endMs: number } | null;
};
