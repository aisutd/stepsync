import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { PanResponder, Platform, View } from 'react-native';

export type TrackHandlers = {
  /** x is in pixels from the track's left edge. */
  begin: (x: number) => void;
  move: (x: number) => void;
  /** null when the gesture was cancelled or never moved (a tap). */
  end: (x: number | null) => void;
};

/**
 * A horizontal track that owns its drags. On iOS and Android the track claims the touch before any
 * parent ScrollView and never hands it back, so dragging can't scroll the page or start a back
 * swipe. In browsers it captures the pointer, so a drag that leaves the track keeps working and
 * ends exactly where it is released.
 */
export function useTrackGesture(handlers: TrackHandlers, enabled = true) {
  const ref = useRef<ComponentRef<typeof View> | null>(null);
  // The track may mount later (e.g. after video metadata), so web listeners bind to whichever node is attached.
  const [attached, setAttached] = useState<ComponentRef<typeof View> | null>(null);
  const setRef = useCallback((value: ComponentRef<typeof View> | null) => {
    ref.current = value;
    setAttached(value);
  }, []);
  const left = useRef(0);
  const width = useRef(0);
  const current = useRef(handlers);
  current.current = handlers;
  const on = useRef(enabled);
  on.current = enabled;
  const moved = useRef(false);

  const measure = () => {
    const node = ref.current as unknown as HTMLElement | null;
    if (Platform.OS === 'web' && node?.getBoundingClientRect) {
      const box = node.getBoundingClientRect();
      left.current = box.left;
      width.current = box.width;
      return;
    }
    ref.current?.measureInWindow((x, _y, w) => {
      left.current = x;
      if (w) width.current = w;
    });
  };

  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => on.current,
    onStartShouldSetPanResponderCapture: () => on.current,
    onMoveShouldSetPanResponder: () => on.current,
    onMoveShouldSetPanResponderCapture: () => on.current,
    onPanResponderTerminationRequest: () => false,
    onShouldBlockNativeResponder: () => true,
    onPanResponderGrant: (_event, state) => {
      moved.current = false;
      current.current.begin(state.x0 - left.current);
    },
    onPanResponderMove: (_event, state) => {
      moved.current = true;
      current.current.move(state.moveX - left.current);
    },
    onPanResponderRelease: (_event, state) => current.current.end(moved.current ? state.moveX - left.current : null),
    onPanResponderTerminate: () => current.current.end(null),
  })).current;

  useEffect(() => {
    const node = attached as unknown as HTMLElement | null;
    if (Platform.OS !== 'web' || !node?.addEventListener) return;
    measure();
    let pointer: number | null = null;
    let travelled = false;
    const down = (event: PointerEvent) => {
      if (!on.current || (event.pointerType === 'mouse' && event.button !== 0)) return;
      event.preventDefault();
      measure();
      pointer = event.pointerId;
      travelled = false;
      node.setPointerCapture?.(event.pointerId);
      current.current.begin(event.clientX - left.current);
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId !== pointer) return;
      travelled = true;
      current.current.move(event.clientX - left.current);
    };
    const up = (event: PointerEvent) => {
      if (event.pointerId !== pointer) return;
      pointer = null;
      node.releasePointerCapture?.(event.pointerId);
      current.current.end(event.type === 'pointercancel' || !travelled ? null : event.clientX - left.current);
    };
    const lost = (event: PointerEvent) => {
      if (event.pointerId !== pointer) return;
      pointer = null;
      current.current.end(null);
    };
    node.style.touchAction = 'none';
    node.addEventListener('pointerdown', down);
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', up);
    node.addEventListener('pointercancel', up);
    node.addEventListener('lostpointercapture', lost);
    return () => {
      node.removeEventListener('pointerdown', down);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', up);
      node.removeEventListener('pointercancel', up);
      node.removeEventListener('lostpointercapture', lost);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attached]);

  return {
    ref: setRef,
    width,
    onLayout: measure,
    handlers: Platform.OS === 'web' ? {} : pan.panHandlers,
  };
}
