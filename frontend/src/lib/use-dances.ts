import { useState } from 'react';

import { listDances, usingMockApi } from '@/api/client';
import type { DanceSummary } from '@/api/types';
import { useFocusedRead } from '@/lib/use-focused-read';

export function useDances() {
  const [dances, setDances] = useState<DanceSummary[] | null>(null);
  return { dances, available: !usingMockApi, ...useFocusedRead(listDances, !usingMockApi, setDances) };
}
