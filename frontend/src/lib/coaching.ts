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
      id: `section-${s.id}`, title: s.label, observation: s.feedback, fix: null,
      practiceTime: finite(s.worstPracticeTime) ? s.worstPracticeTime : s.start,
      referenceTime: finite(s.worstReferenceTime) ? s.worstReferenceTime : s.referenceStart ?? 0,
      source: 'section' as const,
    }));
}

/** The cue the result card shows for a timeline annotation, so both say the same thing. */
export function cueFor(annotation: Pick<ScoreAnnotation, 'id'>, cues: CoachingCue[] | undefined): CoachingCue | undefined {
  return cues?.find((c) => c.annotationId === annotation.id);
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

function capitalize(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}
