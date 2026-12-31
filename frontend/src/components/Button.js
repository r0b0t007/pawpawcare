import React, { useEffect, useState } from 'react';
import { Text, Pressable } from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSequence,
  withTiming,
  withSpring,
  useReducedMotion,
} from 'react-native-reanimated';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { ui, radii, motion } from '../theme';
import { EASE_OUT, EASE_OUT_CSS } from './motion';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

const VARIANTS = {
  primary: {
    container: { backgroundColor: ui.accent },
    text: { color: ui.onAccent, fontFamily: 'PlusJakartaSans_700Bold' },
  },
  ghost: {
    container: { borderWidth: 1.5, borderColor: ui.controlBorder },
    text: { color: ui.ink, fontFamily: 'PlusJakartaSans_600SemiBold' },
  },
  danger: {
    container: { backgroundColor: ui.danger },
    text: { color: ui.onAccent, fontFamily: 'PlusJakartaSans_700Bold' },
  },
  soft: {
    container: { backgroundColor: ui.track },
    text: { color: ui.ink, fontFamily: 'PlusJakartaSans_700Bold' },
  },
  success: {
    container: { backgroundColor: ui.success },
    text: { color: ui.onAccent, fontFamily: 'PlusJakartaSans_700Bold' },
  },
};

// One button, four variants plus a transient `completed` confirmation state
// (adapted from Open UI 1860547486 / 1183069635). `completed` turns the button
// to ui.success with a brief checkmark pulse — only set after a mutation is
// confirmed by the server, never optimistically.
export default function Button({
  label,
  onPress,
  variant = 'primary',
  icon,
  pill,
  small,
  disabled,
  completed = false,
  accessibilityLabel,
  style,
}) {
  const reduced = useReducedMotion();
  const v = completed ? VARIANTS.success : (VARIANTS[variant] ?? VARIANTS.primary);
  const shape = pill
    ? { borderRadius: 999, paddingVertical: 10, paddingHorizontal: 18 }
    : small
      ? { borderRadius: 12, paddingVertical: 12, paddingHorizontal: 14 }
      : { borderRadius: radii.control, paddingVertical: 14, paddingHorizontal: 16 };
  const fontSize = pill ? 13 : small ? 13.5 : 14;
  // Plain-array style (not a function) so the CSS transition manager on the
  // animated component sees the pressed change and eases the scale.
  const [pressed, setPressed] = useState(false);
  const checkScale = useSharedValue(1);

  useEffect(() => {
    if (!completed) {
      checkScale.set(1);
      return;
    }
    // Visual pulse only — Toast.js owns the single canonical success haptic so
    // confirmed actions never double-buzz.
    if (reduced) {
      checkScale.set(1);
    } else {
      checkScale.set(
        withSequence(
          withTiming(0.84, { duration: 70, easing: EASE_OUT }),
          withSpring(1, { duration: 220, dampingRatio: 0.72 }),
        ),
      );
    }
  }, [completed, reduced, checkScale]);

  const iconStyle = useAnimatedStyle(() => ({
    transform: [{ scale: checkScale.get() }],
  }));

  const effectiveIcon = completed ? 'check' : icon;
  const isDisabled = !!disabled || !!completed;

  return (
    <AnimatedPressable
      onPress={onPress}
      disabled={isDisabled}
      // Announced as a button (and as dimmed when disabled) by screen readers.
      accessibilityRole="button"
      accessibilityState={{ disabled: isDisabled }}
      accessibilityLabel={accessibilityLabel ?? label}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      hitSlop={pill ? 6 : undefined}
      pressRetentionOffset={16}
      style={[
        {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: 44,
          minWidth: 44,
          gap: 5,
          borderCurve: 'continuous',
          transform: [{ scale: pressed && !isDisabled ? motion.pressScale : 1 }],
          transitionProperty: 'transform',
          transitionDuration: motion.duration.press,
          transitionTimingFunction: EASE_OUT_CSS,
        },
        shape,
        v.container,
        disabled && !completed && { opacity: motion.disabledOpacity },
        pressed && !isDisabled && { opacity: motion.pressOpacitySoft },
        style,
        // Ensure caller style overrides (e.g. tinted pill backgrounds) can never
        // degrade the white-on-success contrast while `completed` is active.
        completed && VARIANTS.success.container,
      ]}
    >
      {effectiveIcon ? (
        <Animated.View style={iconStyle}>
          <MaterialCommunityIcons name={effectiveIcon} size={16} color={v.text.color} />
        </Animated.View>
      ) : null}
      <Text style={[{ fontSize, lineHeight: fontSize + 6 }, v.text]}>{label}</Text>
    </AnimatedPressable>
  );
}
