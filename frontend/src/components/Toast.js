import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Text } from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  withTiming,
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
  const progress = useSharedValue(0);
  const scale = useSharedValue(1);

  useEffect(() => {
    let hideTimer;
    let clearTimer;
    emit = (message, celebrate) => {
      clearTimeout(hideTimer);
      clearTimeout(clearTimer);
      setToast({ message, celebrate });
      if (message) AccessibilityInfo.announceForAccessibility?.(String(message));
      if (reducedRef.current) {
        progress.set(1);
        scale.set(1);
        if (celebrate) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      } else {
        progress.set(0);
        progress.set(withTiming(1, { duration: motion.duration.toast, easing: EASE_OUT }));
        if (celebrate) {
          scale.set(0.82);
          scale.set(withSpring(1, { duration: motion.duration.toast, dampingRatio: 0.78 }));
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        } else {
          scale.set(1);
        }
      }
      hideTimer = setTimeout(() => {
        if (reducedRef.current) {
          progress.set(0);
          setToast(null);
        } else {
          progress.set(withTiming(0, { duration: TOAST_EXIT_MS, easing: EASE_OUT }));
          clearTimer = setTimeout(() => setToast(null), TOAST_EXIT_MS);
        }
      }, TOAST_MS);
    };
    return () => {
      emit = null;
      clearTimeout(hideTimer);
      clearTimeout(clearTimer);
    };
  }, [progress, scale]);

  const containerStyle = useAnimatedStyle(() => ({
    opacity: progress.get(),
    transform: [{ translateY: reduced ? 0 : (1 - progress.get()) * 14 }],
  }));
  const scaleStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }));

  if (!toast) return null;

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        {
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 104,
          paddingHorizontal: 20,
          alignItems: 'center',
        },
        containerStyle,
      ]}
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
