import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, View, Text, Pressable } from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  withTiming,
  useReducedMotion,
} from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';
import * as Haptics from 'expo-haptics';
import { ui, motion } from '../../../theme';
import { fmtFull, fmtMonth, fmtShort, parseDay } from '../../../utils/dates';
import { intlLocale, useLocale, useTranslation } from '../../../i18n';
import { EASE_OUT } from '../../../components/motion';
import { formatWeightValue } from '../../../components/WeightRuler';
import { petProfileStyles as styles } from './petProfileStyles';

// Uniform axis labels across all bars: month-only ('OCT', 'NOV', 'DEC') when
// every entry falls in a distinct month; once any month has multiple entries,
// format EVERY bar consistently as a single-line short date ('OCT 31', 'DEC 1',
// 'DEC 28') so bars never mix formats or wrap across two lines.
export function sparklineLabels(entries) {
  const monthCounts = new Map();
  const parsed = entries.map((d) => {
    const date = d.loggedAt ? parseDay(d.loggedAt) : null;
    const month = date ? fmtMonth(date) : '';
    if (month) monthCounts.set(month, (monthCounts.get(month) || 0) + 1);
    return { date, month };
  });
  const hasDuplicateMonth = Array.from(monthCounts.values()).some((count) => count > 1);
  const loc = intlLocale();
  return parsed.map(({ date, month }) => {
    if (!date || !month) return '';
    if (hasDuplicateMonth) {
      return fmtShort(date).toLocaleUpperCase(loc).replace(/\s+/g, ' ').trim();
    }
    return month;
  });
}

// Interactive bar sparkline (adapted from Open UI 1715803092 / 1039069603):
// horizontal pan activates only after activeOffsetX (never hijacking plain
// taps or vertical page scrolls), while each bar stays tappable for
// VoiceOver/TalkBack and single-tap inspection. Drag preview stays silent;
// committed selection is announced once via AccessibilityInfo.
export default function WeightSparkline({ weights, unit = '' }) {
  const locale = useLocale();
  const { t } = useTranslation();
  const reduced = useReducedMotion();
  const data = useMemo(() => (weights || []).slice(-6), [weights]);
  const labels = useMemo(() => sparklineLabels(data), [data, locale]);
  const vals = data.map((d) => d.value);
  const min = vals.length ? Math.min(...vals) : 0;
  const max = vals.length ? Math.max(...vals) : 0;
  const range = max - min;

  // Separate drag preview from committed selection (keyed by entry id so
  // additions/deletions never silently shift the tooltip to another entry).
  const [previewIndex, setPreviewIndex] = useState(null);
  const [committedId, setCommittedId] = useState(null);
  const plotWidth = useSharedValue(0);
  const activeCount = useSharedValue(data.length);
  const lastScrubIdx = useSharedValue(-1);
  const gestureActivated = useSharedValue(0);
  const tooltipX = useSharedValue(0);
  const tooltipOpacity = useSharedValue(0);
  const plotWidthStateRef = useRef(0);
  const [tooltipWidth, setTooltipWidth] = useState(0);

  useEffect(() => {
    activeCount.set(data.length);
    // Clear selection if the inspected entry was deleted or scrolled out of the 6-bar window.
    setCommittedId((id) => (id !== null && !data.some((d) => d.id === id) ? null : id));
    setPreviewIndex((idx) => (idx !== null && idx >= data.length ? null : idx));
  }, [data, activeCount]);

  const committedIndex = useMemo(() => {
    if (committedId === null) return null;
    const idx = data.findIndex((d) => d.id === committedId);
    return idx >= 0 ? idx : null;
  }, [committedId, data]);
  const activeIndex = previewIndex !== null ? previewIndex : committedIndex;
  const inspected = activeIndex !== null ? data[activeIndex] : null;

  const formatEntry = useCallback(
    (entry) => {
      if (!entry) return '';
      const valText = unit ? `${formatWeightValue(entry.value)} ${unit}` : formatWeightValue(entry.value);
      const date = entry.loggedAt ? parseDay(entry.loggedAt) : null;
      const dateText = date ? fmtFull(date) : '';
      return dateText ? `${valText} · ${dateText}` : valText;
    },
    [unit],
  );

  useEffect(() => {
    if (activeIndex === null || plotWidthStateRef.current <= 0 || data.length === 0) {
      tooltipOpacity.set(reduced ? 0 : withTiming(0, { duration: 140, easing: EASE_OUT }));
      return;
    }
    const barCenter = ((activeIndex + 0.5) / data.length) * plotWidthStateRef.current;
    const halfTip = tooltipWidth > 0 ? tooltipWidth / 2 : 68;
    const clampedX = Math.max(0, Math.min(plotWidthStateRef.current - halfTip * 2, barCenter - halfTip));
    if (reduced) {
      tooltipX.set(clampedX);
      tooltipOpacity.set(1);
    } else {
      tooltipX.set(withSpring(clampedX, { duration: motion.duration.control, dampingRatio: 0.85 }));
      tooltipOpacity.set(withTiming(1, { duration: 140, easing: EASE_OUT }));
    }
  }, [activeIndex, data.length, tooltipWidth, reduced, tooltipX, tooltipOpacity]);

  const onScrubIndex = useCallback((idx) => {
    setPreviewIndex(idx);
    Haptics.selectionAsync?.()?.catch?.(() => {});
  }, []);

  const onScrubCommit = useCallback(
    (idx) => {
      setPreviewIndex(null);
      const entry = idx >= 0 && idx < data.length ? data[idx] : null;
      if (entry) {
        setCommittedId(entry.id);
        const text = formatEntry(entry);
        if (text) AccessibilityInfo.announceForAccessibility?.(text);
      }
    },
    [data, formatEntry],
  );

  const onScrubCancel = useCallback(() => {
    setPreviewIndex(null);
  }, []);

  // Only start tracking in onStart (after activeOffsetX is crossed) so plain
  // taps and vertical page scrolls never fire haptics or conflict with Pressable.
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-6, 6])
        .failOffsetY([-12, 12])
        .onStart((e) => {
          const w = plotWidth.get();
          const count = activeCount.get();
          if (w <= 0 || count <= 0) return;
          gestureActivated.set(1);
          const idx = Math.max(0, Math.min(count - 1, Math.floor((e.x / w) * count)));
          lastScrubIdx.set(idx);
          scheduleOnRN(onScrubIndex, idx);
        })
        .onUpdate((e) => {
          if (gestureActivated.get() !== 1) return;
          const w = plotWidth.get();
          const count = activeCount.get();
          if (w <= 0 || count <= 0) return;
          const idx = Math.max(0, Math.min(count - 1, Math.floor((e.x / w) * count)));
          if (idx !== lastScrubIdx.get()) {
            lastScrubIdx.set(idx);
            scheduleOnRN(onScrubIndex, idx);
          }
        })
        .onEnd((_e, success) => {
          if (gestureActivated.get() !== 1) return;
          const idx = lastScrubIdx.get();
          gestureActivated.set(0);
          lastScrubIdx.set(-1);
          if (success && idx >= 0) {
            scheduleOnRN(onScrubCommit, idx);
          } else {
            scheduleOnRN(onScrubCancel);
          }
        })
        .onFinalize(() => {
          if (gestureActivated.get() === 1) {
            gestureActivated.set(0);
            lastScrubIdx.set(-1);
            scheduleOnRN(onScrubCancel);
          }
        }),
    [plotWidth, activeCount, lastScrubIdx, gestureActivated, onScrubIndex, onScrubCommit, onScrubCancel],
  );

  const tooltipStyle = useAnimatedStyle(() => ({
    opacity: tooltipOpacity.get(),
    transform: [{ translateX: tooltipX.get() }],
  }));

  const handleBarPress = (i) => {
    const entry = data[i];
    if (!entry) return;
    Haptics.selectionAsync?.()?.catch?.(() => {});
    setPreviewIndex(null);
    const nextId = committedId === entry.id ? null : entry.id;
    setCommittedId(nextId);
    if (nextId !== null) {
      const text = formatEntry(entry);
      if (text) AccessibilityInfo.announceForAccessibility?.(text);
    }
  };

  return (
    <View
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        plotWidthStateRef.current = w;
        plotWidth.set(w);
      }}
    >
      {/* Floating snapping tooltip above the bars; keep the idle hint in layout
          (invisible while inspecting) so the bars never jump vertically on wrap. */}
      <View
        style={styles.sparkTooltipTrack}
        accessible
        accessibilityLabel={
          inspected
            ? formatEntry(inspected)
            : t('petProfile.weight.sparklineA11y', { count: data.length })
        }
      >
        {data.length > 1 ? (
          <Text
            style={[styles.sparkHint, inspected && { opacity: 0 }]}
            numberOfLines={1}
            maxFontSizeMultiplier={1.25}
          >
            {t('petProfile.weight.scrubHint')}
          </Text>
        ) : null}
        {inspected ? (
          <Animated.View
            pointerEvents="none"
            onLayout={(e) => setTooltipWidth(e.nativeEvent.layout.width)}
            style={[styles.sparkTooltip, tooltipStyle]}
          >
            <Text style={styles.sparkTooltipText} numberOfLines={1} maxFontSizeMultiplier={1.2}>
              {formatEntry(inspected)}
            </Text>
          </Animated.View>
        ) : null}
      </View>

      <GestureDetector gesture={pan}>
        <View style={styles.sparkRow}>
          {data.map((d, i) => {
            const ratio = range > 0 ? (d.value - min) / range : 0.5;
            const h = Math.round(14 + ratio * 28); // 14–42px
            const isHighlighted = activeIndex !== null ? i === activeIndex : i === data.length - 1;
            const date = d.loggedAt ? parseDay(d.loggedAt) : null;
            const barA11y = t('petProfile.weight.barA11y', {
              value: formatWeightValue(d.value),
              unit: unit || '',
              date: date ? fmtFull(date) : labels[i] || '',
            }).replace(/\s{2,}/g, ' ').trim();
            return (
              <Pressable
                key={d.id}
                onPress={() => handleBarPress(i)}
                accessibilityRole="button"
                accessibilityLabel={barA11y}
                accessibilityState={{ selected: activeIndex === i }}
                hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
                style={styles.sparkBarSlot}
              >
                <View
                  style={[
                    styles.sparkBar,
                    { height: h },
                    isHighlighted && { backgroundColor: ui.accent },
                  ]}
                />
              </Pressable>
            );
          })}
        </View>
      </GestureDetector>

      <View style={styles.sparkLabels} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {data.map((d, i) => {
          const isSelected = activeIndex === i;
          return (
            <View key={d.id} style={[styles.sparkLabelWrap, isSelected && styles.sparkLabelActive]}>
              <Text
                style={[styles.sparkLabel, isSelected && styles.sparkLabelTextActive]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.75}
                maxFontSizeMultiplier={1.2}
              >
                {labels[i]}
              </Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}
