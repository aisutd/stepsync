// What the result page says about saving and progress (unit tested in tests/attempt-status.test.mjs).
// The score and `passed` are the assessment; saving never changes them. Newly unlocked navigation is
// offered only when progress is confirmed: by the response, or by a later read of the recorded attempts.
import type { DanceProgress, StepPracticeResult } from '@/api/types';

export type AttemptOutcome = {
  title: string;
  message: string;
  /** A warning shown as an alert, or null. */
  alert: string | null;
  /** The next step can be opened (and the victory bunny shown). */
  unlocked: boolean;
  /** Progress is uncertain: offer (and auto-run once) a read-only refresh. */
  needsRefresh: boolean;
};

type Result = Pick<StepPracticeResult, 'passed' | 'attemptSaved' | 'saveStatus' | 'progressConfirmed' | 'progress'
  | 'progress_error' | 'masteryEligible' | 'assessmentReason' | 'stepId' | 'stepIndex'>;

export const PROGRESS_NOT_REFRESHED = 'Attempt saved. Progress could not be refreshed.';

/** How the save went, also for older backends that only sent attemptSaved/progress_error. */
export function saveState(result: Result): 'not_counted' | 'saved' | 'failed' | 'unconfirmed' {
  if (result.saveStatus) return result.saveStatus;
  if (result.masteryEligible === false) return 'not_counted';
  if (result.attemptSaved) return 'saved';
  return result.progress_error ? 'failed' : 'saved';
}

export function attemptOutcome(result: Result, options: { isLast: boolean; refreshed?: DanceProgress | null; refreshError?: string | null }): AttemptOutcome {
  const { isLast, refreshed, refreshError } = options;
  const state = saveState(result);
  const next = isLast ? 'That was the last step. You have mastered the whole dance.' : `Step ${result.stepIndex + 2} is unlocked.`;
  const belowThreshold = 'You need a score over 80 to master this step and unlock the next one.';

  if (state === 'not_counted') {
    return { title: 'Movement-only score', unlocked: false, needsRefresh: false, alert: null,
      message: result.assessmentReason ?? "Timing couldn't be measured, so this attempt doesn't count toward mastery." };
  }
  if (state === 'failed') {
    return { title: result.passed ? 'Passing score' : 'Keep practicing this step', unlocked: false, needsRefresh: false,
      message: result.passed ? 'Your score passed, but it could not be saved, so it does not count yet. Record again to save a new attempt.' : belowThreshold,
      alert: result.progress_error ?? 'Your score could not be saved.' };
  }

  const uncertain = state === 'unconfirmed' || result.progressConfirmed === false;
  const progress = refreshed ?? (uncertain ? null : result.progress);
  const mastered = !!progress && progress.mastered_step_ids.includes(result.stepId);

  if (refreshed) {
    if (state === 'unconfirmed' && !mastered && result.passed) {
      return { title: 'Passing score', unlocked: false, needsRefresh: false, alert: null,
        message: 'Your progress is refreshed, and this attempt did not count. Record again to save a new attempt.' };
    }
    return { title: result.passed && mastered ? 'Step mastered!' : result.passed ? 'Passing score' : 'Keep practicing this step',
      unlocked: result.passed && mastered, needsRefresh: false, alert: null,
      message: result.passed && mastered ? `Progress refreshed. ${next}` : result.passed ? 'Progress refreshed.' : `Attempt saved. ${belowThreshold}` };
  }

  if (state === 'unconfirmed') {
    return { title: result.passed ? 'Passing score' : 'Keep practicing this step', unlocked: false, needsRefresh: true,
      message: 'Your score is shown, but the save could not be confirmed. Refresh your progress to see whether it counted before recording again.',
      alert: refreshError ?? null };
  }
  if (uncertain) {
    return { title: result.passed ? 'Passing score' : 'Keep practicing this step', unlocked: false, needsRefresh: true,
      message: result.passed ? 'Refresh your progress to open the next step.' : belowThreshold,
      alert: refreshError ? `${PROGRESS_NOT_REFRESHED} ${refreshError}` : PROGRESS_NOT_REFRESHED };
  }
  // Confirmed. Older backends without `progress.mastered_step_ids` for this step still unlock on passed.
  const unlocked = result.passed && (mastered || !result.progress?.mastered_step_ids);
  return { title: unlocked ? 'Step mastered!' : result.passed ? 'Passing score' : 'Keep practicing this step', unlocked,
    needsRefresh: false, alert: null, message: unlocked ? next : result.passed ? 'Your score passed.' : belowThreshold };
}
