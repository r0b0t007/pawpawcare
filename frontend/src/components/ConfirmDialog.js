import React, { useEffect, useRef } from 'react';
import { View, Text, ScrollView, StyleSheet, Keyboard, useWindowDimensions } from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  useReducedMotion,
} from 'react-native-reanimated';
import * as Haptics from 'expo-haptics';
import { ui, radii } from '../theme';
import { EASE_OUT } from './motion';
import Button from './Button';
import AnimatedModal from './AnimatedModal';
import { useTranslation } from '../i18n';

// Centered confirmation dialog. Destructive confirms get the danger button —
// every delete in the app goes through this, never a bare trash icon.
// Driven by shared values rather than Reanimated's `entering` layout proxy so
// dialogs can never stall invisible on Android Fabric when system animation
// scales change mid-session or equal 0.
export default function ConfirmDialog({
  visible,
  title,
  message,
  confirmLabel,
  cancelLabel,
  destructive,
  onConfirm,
  onCancel,
  children,
}) {
  const { t } = useTranslation();
  const { fontScale, height: windowHeight } = useWindowDimensions();
  const reduced = useReducedMotion();
  const stackButtons = fontScale >= 1.3;
  const progress = useSharedValue(visible ? 1 : 0);
  // Callers often pass `title={pending?.title}` and clear `pending` to null
  // the instant the user confirms or cancels. Freeze the last open props so
  // the card keeps its title, message, and destructive button during the
  // 140ms fade-out instead of shrinking or flashing back to accent.
  const snapshotRef = useRef({ title, message, confirmLabel, cancelLabel, destructive, children });
  if (visible) {
    snapshotRef.current = { title, message, confirmLabel, cancelLabel, destructive, children };
  }
  const shown = snapshotRef.current;

  // Guard against double-taps in the same frame or during the exit window.
  const answeredRef = useRef(false);
  if (visible) {
    answeredRef.current = false;
  }

  // Opened from a screen that still has the keyboard up (taps pass through
  // FormScrollView): close it, or it covers the buttons and the toast after.
  useEffect(() => {
    if (visible) Keyboard.dismiss();
    if (reduced) {
      progress.set(visible ? 1 : 0);
    } else {
      progress.set(
        withTiming(visible ? 1 : 0, {
          duration: visible ? 180 : 120,
          easing: EASE_OUT,
        }),
      );
    }
  }, [visible, reduced, progress]);

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: progress.get(),
  }));

  const cardStyle = useAnimatedStyle(() => ({
    opacity: progress.get(),
    transform: [{ scale: reduced ? 1 : 0.96 + 0.04 * progress.get() }],
  }));

  const handleConfirm = () => {
    if (!visible || answeredRef.current) return;
    answeredRef.current = true;
    if (shown.destructive) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    onConfirm?.();
  };

  const handleCancel = () => {
    if (!visible || answeredRef.current) return;
    answeredRef.current = true;
    onCancel?.();
  };

  return (
    <AnimatedModal visible={visible} onRequestClose={handleCancel} exitDuration={reduced ? 0 : 140}>
      <View
        pointerEvents={visible ? 'auto' : 'none'}
        style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 }}
      >
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: 'rgba(36, 26, 14, 0.4)' },
            backdropStyle,
          ]}
        />
        <Animated.View
          accessibilityViewIsModal
          accessibilityRole="alert"
          style={[
            {
              width: '100%',
              maxWidth: 320,
              maxHeight: Math.round(windowHeight * 0.85),
              backgroundColor: ui.surface,
              borderRadius: radii.dialog,
              borderCurve: 'continuous',
              padding: 24,
              gap: 12,
            },
            cardStyle,
          ]}
        >
          {/* Scrollable body with pinned action buttons so 200% font scale +
              preview cards never push Confirm/Cancel off a compact screen. */}
          <ScrollView
            style={{ flexShrink: 1 }}
            contentContainerStyle={{ gap: 8 }}
            showsVerticalScrollIndicator={false}
          >
            <Text
              style={{ fontFamily: 'PlusJakartaSans_800ExtraBold', fontSize: 17, color: ui.ink }}
            >
              {shown.title}
            </Text>
            {shown.message ? (
              <Text
                style={{
                  fontFamily: 'PlusJakartaSans_400Regular',
                  fontSize: 13,
                  lineHeight: 19,
                  color: ui.sub,
                }}
              >
                {shown.message}
              </Text>
            ) : null}
            {shown.children || null}
          </ScrollView>
          <View style={{ flexDirection: stackButtons ? 'column-reverse' : 'row', gap: 10 }}>
            <Button
              small
              variant="soft"
              label={shown.cancelLabel ?? t('common.cancel')}
              onPress={handleCancel}
              style={!stackButtons && { flex: 1 }}
            />
            <Button
              small
              variant={shown.destructive ? 'danger' : 'primary'}
              label={shown.confirmLabel ?? t('common.confirm')}
              onPress={handleConfirm}
              style={!stackButtons && { flex: 1 }}
            />
          </View>
        </Animated.View>
      </View>
    </AnimatedModal>
  );
}
