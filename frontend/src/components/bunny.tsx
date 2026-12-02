import { useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, AppState, Image, Platform, StyleSheet, View } from 'react-native';

const sheets = {
  moonwalk: { source: require('../../assets/images/bunny-moonwalk-sheet.png'), grid: 4, interval: 80 },
  wave: { source: require('../../assets/images/bunny-wave-sheet.png'), grid: 2, interval: 150 },
  profile: { source: require('../../assets/images/bunny-profile-wave-sheet.png'), grid: 2, interval: 200 },
  victory: { source: require('../../assets/images/bunny-victory-sheet.png'), grid: 2, interval: 140 },
  carrot: { source: require('../../assets/images/bunny-carrot-sheet.png'), grid: 2, interval: 280 },
  coaching: { source: require('../../assets/images/bunny-step-touch-sheet.png'), grid: 2, interval: 180 },
};

export function Bunny({ variant, size, still = false }: { variant: keyof typeof sheets; size: number; still?: boolean }) {
  const focused = useIsFocused();
  const [active, setActive] = useState(AppState.currentState !== 'background');
  const [reduce, setReduce] = useState(true);
  const [tick, setTick] = useState(0);
  const { source, grid, interval } = sheets[variant];
  const animate = !still && focused && active && !reduce;

  useEffect(() => {
    if (still) return;
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const media = window.matchMedia('(prefers-reduced-motion: reduce)');
      const sync = () => {
        setActive(!document.hidden);
        setReduce(media.matches);
      };
      sync();
      media.addEventListener('change', sync);
      document.addEventListener('visibilitychange', sync);
      return () => {
        media.removeEventListener('change', sync);
        document.removeEventListener('visibilitychange', sync);
      };
    }
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (mounted) setReduce(value);
    }).catch(() => {});
    const motion = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    const visibility = AppState.addEventListener('change', (state) => setActive(state === 'active'));
    return () => {
      mounted = false;
      motion.remove();
      visibility.remove();
    };
  }, [still]);

  useEffect(() => {
    if (!animate || (variant === 'victory' && tick >= 12)) return;
    const timer = setTimeout(() => setTick((tick + 1) % 32), interval);
    return () => clearTimeout(timer);
  }, [animate, interval, tick, variant]);

  const frame = (reduce || still ? 0 : tick) % (grid * grid);
  const glide = variant === 'moonwalk' ? size * 0.38 : 0;
  const phase = reduce ? 0 : tick % 32;
  const reverse = phase >= 16;
  const offset = glide * (reverse ? (32 - phase) / 16 : phase / 16);
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ width: size + glide, height: size }}>
      <View style={{ width: size, height: size, overflow: 'hidden', left: offset, transform: [{ scaleX: reverse ? -1 : 1 }] }}>
        <Image accessible={false} source={source} resizeMode="stretch" style={[
          styles.sheet,
          { width: size * grid, height: size * grid, left: -(frame % grid) * size, top: -Math.floor(frame / grid) * size },
        ]} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({ sheet: { position: 'absolute' } });
