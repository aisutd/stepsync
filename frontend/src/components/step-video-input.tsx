import { useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';

import { PrimaryButton } from '@/components/primary-button';
import type { StepVideoInputProps } from './step-video-input.types';

// Native recording uses the full-screen camera route, carrying the step's exact interval and the
// tutorial's measured display ratio.
export function StepVideoInput({ step, hasVideo, recordingKey, danceId, clipSource, interval, ratio, disabled, onBeforeStart, startToken = 0 }: StepVideoInputProps) {
  const router = useRouter();
  const start = () => router.push({
    pathname: '/record',
    params: {
      slot: 'practice', step: String(step + 1), key: recordingKey,
      ...(danceId ? { danceId } : {}),
      ...(clipSource ? { clip: clipSource } : {}),
      ...(interval ? { clipStart: String(interval.startMs), clipEnd: String(interval.endMs) } : {}),
      ...(ratio ? { ratio: String(ratio) } : {}),
    },
  });
  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => { if (startToken > 0) startRef.current(); }, [startToken]);
  return <PrimaryButton label={hasVideo ? 'Record again' : 'Record video'} arrow={false} disabled={disabled}
    variant={hasVideo ? 'outline' : 'primary'}
    onPress={() => (onBeforeStart ? onBeforeStart(start) : start())} />;
}
