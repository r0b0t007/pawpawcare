import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Text } from 'react-native';
import Animated, {
  FadeIn,
  FadeInDown,
  FadeOut,
  FadeOutDown,
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  useReducedMotion,
} from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { ui, motion } from '../theme';
import { track } from '../services/analytics';
import { noteToast } from '../services/uiActivity';
import { EASE_OUT } from './motion';

// Ink pill toast, bottom-center, auto-dismisses after 2.2s. Mount <ToastHost/>
// once (in App.js) and call showToast('Saved') from anywhere — every action
// gets feedback.
//
// Celebration variant: showToast('Dose logged', { celebrate: true, actionType })
// marks a completed care action — same single pill (no queue), but it springs
// in with a success haptic and carries a warm accent ring. Warm & Focused:
// no confetti, no emoji.
let emit = null;

// How long a toast stays up, and its exit animation.
export const TOAST_MS = 2200;
const TOAST_EXIT_MS = 200;

const TOAST_ENTER = FadeInDown.duration(motion.duration.toast).easing(EASE_OUT);
const TOAST_EXIT = FadeOutDown.duration(TOAST_EXIT_MS).easing(EASE_OUT);
const TOAST_ENTER_REDUCED = FadeIn.duration(120);
const TOAST_EXIT_REDUCED = FadeOut.duration(120);

export function showToast(message, { celebrate = false, actionType } = {}) {
  if (celebrate) track('celebration_shown', { action_type: actionType || 'unknown' });
  noteToast(TOAST_MS + TOAST_EXIT_MS);
  if (emit) emit(message, celebrate);
}

export function ToastHost() {
  const [toast, setToast] = useState(null); // { message, celebrate }
  const reduced = useReducedMotion();
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const scale = useSharedValue(1);

  useEffect(() => {
    let timer;
    emit = (message, celebrate) => {
      clearTimeout(timer);
      setToast({ message, celebrate });
      if (message) AccessibilityInfo.announceForAccessibility?.(String(message));
      if (celebrate && !reducedRef.current) {
        scale.set(0.82);
        scale.set(withSpring(1, { duration: motion.duration.toast, dampingRatio: 0.78 }));
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      } else {
        scale.set(1);
        if (celebrate) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      }
      timer = setTimeout(() => setToast(null), TOAST_MS);
    };
    return () => {
      emit = null;
      clearTimeout(timer);
    };
  }, [scale]);

  const scaleStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }));

  if (!toast) return null;

  return (
    <Animated.View
      pointerEvents="none"
      entering={reduced ? TOAST_ENTER_REDUCED : TOAST_ENTER}
      exiting={reduced ? TOAST_EXIT_REDUCED : TOAST_EXIT}
      accessibilityLiveRegion="polite"
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 104,
        paddingHorizontal: 20,
        alignItems: 'center',
      }}
    >
      <Animated.View
        style={[
          {
            backgroundColor: ui.ink,
            maxWidth: '100%',
            paddingVertical: 11,
            paddingHorizontal: 20,
            borderRadius: 999,
            boxShadow: '0 8px 24px rgba(36, 26, 14, 0.3)',
            // Celebration: a quiet accent ring instead of confetti.
            borderWidth: toast.celebrate ? 2 : 0,
            borderColor: toast.celebrate ? ui.accent : 'transparent',
          },
          scaleStyle,
        ]}
      >
        <Text
          style={{ fontFamily: 'PlusJakartaSans_600SemiBold', fontSize: 13, color: ui.background, textAlign: 'center' }}
        >
          {toast.message}
        </Text>
      </Animated.View>
    </Animated.View>
  );
}
