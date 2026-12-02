import AsyncStorage from '@react-native-async-storage/async-storage';

import type { DanceSummary } from '@/api/types';

export { pickHomeLesson, SAMPLE } from './home-lesson';

const LIMIT = 30;
const historyKey = (user: string | null) => `stepsync.recent.${user ?? 'guest'}`;
const cacheKey = (user: string | null) => `stepsync.home.${user ?? 'guest'}`;

/** Most recently practiced first: dance ids and SAMPLE, unique, scoped to one user or the guest. */
export async function readRecent(user: string | null): Promise<string[]> {
  try {
    const value = JSON.parse((await AsyncStorage.getItem(historyKey(user))) ?? '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** A new take or a scored practice moves the dance (or the sample) to the front. */
export async function recordRecent(user: string | null, id: string): Promise<void> {
  try {
    const next = [id, ...(await readRecent(user)).filter((entry) => entry !== id)].slice(0, LIMIT);
    await AsyncStorage.setItem(historyKey(user), JSON.stringify(next));
  } catch {
    // The history only picks Home's lesson; losing it falls back to the library order.
  }
}

/** The last lesson Home showed, so the next launch can show it while the library loads. */
export async function readHomeCache(user: string | null): Promise<DanceSummary | null | undefined> {
  try {
    const raw = await AsyncStorage.getItem(cacheKey(user));
    if (raw === null) return undefined;
    const value = JSON.parse(raw);
    return value && typeof value.id === 'string' && typeof value.title === 'string' ? value as DanceSummary : null;
  } catch {
    return undefined;
  }
}

export function writeHomeCache(user: string | null, dance: DanceSummary | null): void {
  AsyncStorage.setItem(cacheKey(user), JSON.stringify(dance)).catch(() => {});
}
