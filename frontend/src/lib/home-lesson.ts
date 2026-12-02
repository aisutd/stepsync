import type { DanceSummary } from '@/api/types';

/** The sample Grapevine lesson's entry in the history. */
export const SAMPLE = 'sample';

/**
 * Home's lesson: the most recent entry that is still in the library (deleted or inaccessible ids
 * are skipped) or the sample; without history the first owned dance, then shared, then the sample.
 */
export function pickHomeLesson(recent: string[], dances: DanceSummary[]): DanceSummary | null {
  const byId = new Map(dances.map((dance) => [dance.id, dance]));
  for (const id of recent) {
    if (id === SAMPLE) return null;
    const dance = byId.get(id);
    if (dance) return dance;
  }
  return dances.find((dance) => dance.mine) ?? dances[0] ?? null;
}
