import React, { useLayoutEffect, useRef } from 'react';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  useReducedMotion,
} from 'react-native-reanimated';
import { EASE_OUT } from './motion';

// Safe fade-in wrapper for content panels (UpNextCard, PetProfile segments,
// AddPet steps). Avoids Reanimated 4.7's native `entering` Fabric
// layout-animation proxy, which mounts views at opacity 0 via
// cloneViewWithoutOpacity and can leave them permanently invisible on Android
// when system animation scales are 0 or layouts are tall (200% font scale).
//
// - Initial mount defaults to opacity 1 so primary content is never hidden.
// - Subsequent `trigger` changes reset to 0 synchronously in useLayoutEffect
//   (avoiding a 1-frame flash) and fade 0 -> 1 unless reduced motion is on.
export default function FadeInView({
  trigger,
  duration = 180,
  animateOnMount = false,
  style,
  children,
}) {
  const reduced = useReducedMotion();
  const mountedRef = useRef(false);
  const prevTriggerRef = useRef(trigger);
  const opacity = useSharedValue(animateOnMount && !reduced ? 0 : 1);

  useLayoutEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      if (animateOnMount && !reduced) {
        opacity.set(withTiming(1, { duration, easing: EASE_OUT }));
      } else {
        opacity.set(1);
      }
      return;
    }
    if (prevTriggerRef.current !== trigger) {
      prevTriggerRef.current = trigger;
      if (reduced) {
        opacity.set(1);
      } else {
        opacity.set(0);
        opacity.set(withTiming(1, { duration, easing: EASE_OUT }));
      }
    } else if (reduced) {
      opacity.set(1);
    }
  }, [trigger, duration, animateOnMount, reduced, opacity]);

  const animStyle = useAnimatedStyle(() => ({ opacity: opacity.get() }));

  return <Animated.View style={[animStyle, style]}>{children}</Animated.View>;
}
