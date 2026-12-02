import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { Image } from 'react-native';

import { sceneMediaStyle, StepScene } from '@/components/step-scene';
import { grapevineCounts as counts, lessonStepIndex } from '@/data/lesson';

/** The sample Grapevine lesson (still photo, fixed counts, no scoring). Real dances use /dance/[id]. */
export default function StepsScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ step?: string }>();
  const [step, setStep] = useState(() => lessonStepIndex(params.step));
  const leave = () => router.canGoBack() ? router.back() : router.replace('/');

  return (
    <StepScene
      testID="grapevine-lesson"
      lessonLabel={`Count ${step + 1} of ${counts.length}`}
      title="The Grapevine"
      cue="Step, cross behind, step, tap."
      photo
      media={<Image testID="grapevine-demo-image" source={require('../../assets/steps/grapevine.png')} accessibilityLabel="Grapevine demonstration: dancer crossing one foot behind the other in a studio" style={sceneMediaStyle} resizeMode="cover" />}
      badge="Photo demonstration"
      travel={{ text: 'Travel to your left' }}
      sectionTitle="Four-count footwork"
      sectionMeta="92 BPM"
      selected={step}
      tiles={counts.map((count, index) => ({
        action: count.action.toLowerCase().replace(/^./, (letter) => letter.toUpperCase()),
        foot: count.foot,
        state: index === step ? 'active' : 'upcoming',
        accessibilityLabel: `Count ${index + 1}: ${count.action.replace('\n', ' ')}, ${count.foot}${index === step ? ', selected' : ''}`,
      }))}
      onTilePress={setStep}
      tip={{ label: 'Coaching tip', text: 'Keep your hips forward as the right foot crosses behind.', compact: 'Hips forward as the right foot crosses.' }}
      onBack={leave}
      onPractice={() => router.push({ pathname: '/step-recording', params: { step: String(step + 1) } })}
    />
  );
}
