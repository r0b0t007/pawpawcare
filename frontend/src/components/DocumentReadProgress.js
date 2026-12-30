import React, { useEffect, useState } from 'react';
import { AccessibilityInfo, Platform, View, Text, StyleSheet } from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withRepeat,
  withTiming,
  cancelAnimation,
  useReducedMotion,
} from 'react-native-reanimated';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { ui, radii, type } from '../theme';
import { useTranslation } from '../i18n';
import { EASE_IN_OUT } from './motion';

// Inline progress panel shown directly below a vet document while AI reads it
// (adapted from Open UI 1014960105 / 1595844694). Keeps the document row
// visually anchored, advances plain-language phases over realistic LLM latency,
// and switches to a static bar under reduced motion.
const PHASE_2_MS = 3500;
const PHASE_3_MS = 8000;
const TRACK_BAR_RATIO = 0.42;

export default function DocumentReadProgress({ style }) {
  const { t } = useTranslation();
  const reduced = useReducedMotion();
  const [phase, setPhase] = useState(1);
  const [trackWidth, setTrackWidth] = useState(0);
  const sweep = useSharedValue(0);

  useEffect(() => {
    const t2 = setTimeout(() => setPhase(2), PHASE_2_MS);
    const t3 = setTimeout(() => setPhase(3), PHASE_3_MS);
    return () => {
      clearTimeout(t2);
      clearTimeout(t3);
    };
  }, []);

  useEffect(() => {
    if (reduced) {
      cancelAnimation(sweep);
      sweep.set(0);
      return undefined;
    }
    sweep.set(0);
    sweep.set(withRepeat(withTiming(1, { duration: 1300, easing: EASE_IN_OUT }), -1, true));
    return () => cancelAnimation(sweep);
  }, [reduced, sweep]);

  const barWidth = Math.max(48, Math.round(trackWidth * TRACK_BAR_RATIO));
  const maxTravel = Math.max(0, trackWidth - barWidth);

  const barStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: reduced ? 0 : sweep.get() * maxTravel }],
  }), [reduced, maxTravel]);

  const phaseText = phase === 1
    ? t('records.doc.readingPhase1')
    : phase === 2
      ? t('records.doc.readingPhase2')
      : t('records.doc.readingPhase3');

  // accessibilityLiveRegion is Android-only; announce phase transitions on iOS VoiceOver too.
  useEffect(() => {
    if (Platform.OS === 'ios') {
      AccessibilityInfo.announceForAccessibility?.(phaseText);
    }
  }, [phaseText]);

  return (
    <View style={[styles.wrap, style]}>
      <View style={styles.header}>
        <MaterialCommunityIcons name="creation" size={14} color={ui.accent} />
        <Text style={styles.phase} accessibilityLiveRegion="polite">
          {phaseText}
        </Text>
      </View>
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={phaseText}
        style={styles.track}
        onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}
      >
        <Animated.View style={[styles.bar, { width: barWidth }, barStyle]} />
      </View>
      <Text style={styles.hint}>{t('records.doc.readingHint')}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginHorizontal: 14,
    marginBottom: 14,
    padding: 12,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: ui.border,
    backgroundColor: ui.background,
    gap: 8,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  phase: {
    fontFamily: 'PlusJakartaSans_600SemiBold',
    fontSize: 12.5,
    lineHeight: 17,
    color: ui.ink,
    flex: 1,
  },
  track: {
    height: 5,
    borderRadius: 999,
    backgroundColor: ui.track,
    overflow: 'hidden',
  },
  bar: {
    height: '100%',
    borderRadius: 999,
    backgroundColor: ui.accent,
  },
  hint: {
    ...type.secondary,
    color: ui.sub,
  },
});
