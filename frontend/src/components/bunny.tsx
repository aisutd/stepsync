import { useIsFocused } from 'expo-router';
import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, Animated, AppState, Easing, Image, Platform, StyleSheet, View } from 'react-native';

const sheets = {
  moonwalk: { source: require('../../assets/images/bunny-moonwalk-sheet.png'), grid: 4, interval: 80 },
  wave: { source: require('../../assets/images/bunny-wave-sheet.png'), grid: 2, interval: 150 },
  profile: { source: require('../../assets/images/bunny-profile-wave-sheet.png'), grid: 2, interval: 200 },
  victory: { source: require('../../assets/images/bunny-victory-sheet.png'), grid: 2, interval: 140 },
  carrot: { source: require('../../assets/images/bunny-carrot-sheet.png'), grid: 2, interval: 280 },
  coaching: { source: require('../../assets/images/bunny-step-touch-sheet.png'), grid: 2, interval: 180 },
};

type Props = { variant: keyof typeof sheets; size: number; still?: boolean; laneWidth?: number; repeat?: number; focused?: boolean; shown?: boolean };

export function Bunny(props: Props) {
  return props.focused === undefined ? <FocusedBunny {...props} /> : <Sprite {...props} focused={props.focused} />;
}

function FocusedBunny(props: Props) {
  const focused = useIsFocused();
  return <Sprite {...props} focused={focused} />;
}

function Sprite({ variant, size, still = false, laneWidth, repeat, focused, shown = true }: Props) {
  const [active, setActive] = useState(AppState.currentState == null || AppState.currentState === 'active');
  const [reduce, setReduce] = useState(true);
  const [tick, setTick] = useState(0);
  const { source, grid, interval } = sheets[variant];
  const view = useRef<ComponentRef<typeof View>>(null);
  const [visible, setVisible] = useState(Platform.OS !== 'web');
  const position = useRef(new Animated.Value(1)).current;
  const [reverse, setReverse] = useState(false);
  const moonwalk = variant === 'moonwalk';
  const width = laneWidth ?? size * (moonwalk ? 1.8 : 1);
  const travel = moonwalk ? Math.max(0, Math.min(size * 0.8, width - size)) : 0;
  const animate = !still && focused && active && !reduce && visible && shown;
  const frames = grid * grid;
  const repeats = repeat ?? (variant === 'victory' ? 3 : undefined);

  useEffect(() => {
    if (still || Platform.OS !== 'web') return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    if (view.current) observer.observe(view.current as unknown as Element);
    return () => observer.disconnect();
  }, [still]);

  useEffect(() => {
    if (!animate || !moonwalk || !travel) return;
    let stopped = false;
    position.stopAnimation((current) => {
      if (stopped) return;
      const toValue = reverse ? 1 : 0;
      Animated.timing(position, {
        toValue, duration: Math.round(frames * interval * Math.abs(toValue - current)),
        easing: Easing.linear, useNativeDriver: Platform.OS !== 'web', isInteraction: false,
      }).start(({ finished }) => {
        if (finished && !stopped) setReverse(!reverse);
      });
    });
    return () => {
      stopped = true;
      position.stopAnimation();
    };
  }, [animate, frames, interval, moonwalk, position, reverse, travel]);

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
    if (!animate || (repeats !== undefined && tick >= frames * repeats - 1)) return;
    const timer = setTimeout(() => setTick((value) => repeats === undefined ? (value + 1) % frames : value + 1), interval);
    return () => clearTimeout(timer);
  }, [animate, frames, interval, repeats, tick]);

  const frame = (reduce || still ? 0 : tick) % frames;
  const glide = useMemo(() => position.interpolate({ inputRange: [0, 1], outputRange: [0, travel] }), [position, travel]);
  const translateX = reduce || still ? travel : glide;
  return (
    <View ref={view} collapsable={false} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ width, height: size, overflow: 'hidden', alignItems: 'center' }}>
      <Animated.View testID={moonwalk ? "moonwalk-glide" : undefined} style={{ width: size, height: size, alignSelf: moonwalk ? 'flex-start' : 'center', transform: [{ translateX }] }}>
        <View testID={moonwalk ? "moonwalk-frame" : undefined} style={{ width: size, height: size, overflow: 'hidden', transform: [{ scaleX: reverse && !reduce && !still ? -1 : 1 }] }}>
          <Image accessible={false} source={source} resizeMode="stretch" style={[
            styles.sheet,
            { width: size * grid, height: size * grid, left: -(frame % grid) * size, top: -Math.floor(frame / grid) * size },
          ]} />
        </View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({ sheet: { position: 'absolute' } });
