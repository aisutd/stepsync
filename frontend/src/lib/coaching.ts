// What the result card and the review player say for a scored attempt (unit tested in
// frontend/tests/coaching.test.mjs). Precise cues come first; without any, the weakest sections'
// feedback is shown so a result always has guidance.
import type { AnalysisResult, CoachingCue, ScoreAnnotation } from '@/api/types';

export type CoachingItem = {
  id: string;
  title: string;
  observation: string;
  fix: string | null;
  practiceTime: number;
  referenceTime: number;
  source: 'gemini' | 'rules' | 'section';
};

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export function coachingItems(result: Pick<AnalysisResult, 'coachingCues' | 'steps'>, limit = 3): CoachingItem[] {
  const cues = (result.coachingCues ?? []).filter((c) => finite(c.practiceTime) && finite(c.referenceTime));
  if (cues.length) {
    return cues.map((c) => ({ id: c.id, title: capitalize(c.bodyPart), observation: c.observation, fix: c.drill,
      practiceTime: c.practiceTime, referenceTime: c.referenceTime, source: c.source }));
  }
  return [...(result.steps ?? [])]
    .filter((s) => s.feedback && s.score <= 80)
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .sort((a, b) => a.start - b.start)
    .map((s) => ({
      id: `section-${s.id}`, title: `Section guidance · ${s.label}`, observation: s.feedback, fix: null,
      practiceTime: finite(s.worstPracticeTime) ? s.worstPracticeTime : s.start,
      referenceTime: finite(s.worstReferenceTime) ? s.worstReferenceTime : s.referenceStart ?? 0,
      source: 'section' as const,
    }));
}

/** The cue for a timeline annotation, joined only by its annotationId. */
export function cueFor(annotation: Pick<ScoreAnnotation, 'id'>, cues: CoachingCue[] | undefined): CoachingCue | undefined {
  return annotation.id ? cues?.find((c) => typeof c.annotationId === 'string' && c.annotationId === annotation.id) : undefined;
}

/** The timeline panel's text for an annotation: its cue's observation and fix when it has one. */
export function annotationText(annotation: Pick<ScoreAnnotation, 'id' | 'message'>, cues: CoachingCue[] | undefined): string {
  const cue = cueFor(annotation, cues);
  return cue ? `${cue.observation} ${cue.drill}` : annotation.message;
}

/** Recording-overlay joints to highlight: display-side ids (they match the shown, possibly mirrored, track). */
export function recordingHighlight(annotation: Pick<ScoreAnnotation, 'joints' | 'displayJoints'>): number[] {
  return annotation.displayJoints ?? annotation.joints;
}

const MEASURES: Record<string, string> = {
  elbow_bend: 'elbow bend', knee_bend: 'knee bend', hand_height: 'hand height', knee_height: 'knee height',
  hand_width: 'hand width', knee_width: 'knee width',
};

/**
 * A short row label for a finding, e.g. "Right knee bend" or "Pace: slower". The side comes from the
 * learner's anatomical body part (the code's side is the scorer's frame, which can be mirrored).
 */
export function findingLabel(a: Pick<ScoreAnnotation, 'code' | 'category' | 'bodyPart'> & { learnerBodyPart?: string }): string {
  if (a.category === 'timing') {
    if (a.code === 'pace_slow') return 'Pace: slower than the tutorial';
    if (a.code === 'pace_fast') return 'Pace: faster than the tutorial';
    return 'Timing';
  }
  const side = (a.learnerBodyPart ?? a.bodyPart ?? '').split(' ')[0];
  const kind = (a.code ?? '').split('_').slice(1).join('_');
  const measure = MEASURES[kind];
  if (measure && (side === 'left' || side === 'right')) return capitalize(`${side} ${measure}`);
  return capitalize(a.learnerBodyPart ?? a.bodyPart ?? 'Movement');
}

export type FindingCardText = {
  label: string;
  observation: string;
  /** The actionable drill (a cue) or the annotation's own correction; null when none is available. */
  fix: string | null;
  /** gemini/rules: a coaching cue joined by annotationId; measured: the annotation alone. */
  source: 'gemini' | 'rules' | 'measured';
};

/**
 * What the card says for one finding. A cue is joined only by coachingCues[].annotationId ===
 * annotation.id (never by index, wording or time). Without one, the measured message is shown.
 */
export function findingCard(annotation: ScoreAnnotation, cues: CoachingCue[] | undefined): FindingCardText {
  const cue = cueFor(annotation, cues);
  const label = findingLabel(annotation);
  if (cue) return { label, observation: cue.observation, fix: cue.drill || null, source: cue.source };
  const correction = (annotation as ScoreAnnotation & { correction?: unknown }).correction;
  return { label, observation: annotation.message, fix: typeof correction === 'string' && correction ? correction : null,
    source: 'measured' };
}

function capitalize(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}
