import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, View, Text, ScrollView, Pressable, StyleSheet } from 'react-native';
import * as Haptics from 'expo-haptics';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { ui, radii, type, motion } from '../theme';
import { formatDecimal, parseDecimal } from '../utils/numbers';
import { useTranslation } from '../i18n';

// Light-mode horizontal tick ruler for logging a pet's weight (adapted from
// Open UI 1320137824 / 1502766613). Pre-seeded near the pet's previous weight
// so a small adjustment takes one thumb flick instead of decimal typing.
// Separates live drag preview from committed form state, notifies parents while
// moving (onScrubbingChange) so submit never posts a stale weight mid-flick,
// re-anchors near window edges, and keeps ± buttons + TextInput for a11y/exact entry.
const TICK_GAP = 10;
const KG_SPEC = { step: 0.1, majorEvery: 10, halfEvery: 5, min: 0.1, max: 1000, halfSpan: 6, edgeMargin: 1.0, defaultSeed: 10 };
const LB_SPEC = { step: 0.2, majorEvery: 5, halfEvery: 5, min: 0.2, max: 1000, halfSpan: 12, edgeMargin: 2.0, defaultSeed: 22 };
const DRAG_END_SETTLE_MS = 40;
const SERVER_MIN_WEIGHT = 0.01;
const SERVER_MAX_WEIGHT = 1000;

function specFor(unit) {
  return String(unit).toLowerCase().startsWith('lb') ? LB_SPEC : KG_SPEC;
}

export function roundToStep(value, step) {
  const decimals = step < 0.1 ? 2 : 1;
  const scaled = Math.round(value / step) * step;
  return Number(scaled.toFixed(decimals));
}

export function clampWeight(value, unit) {
  const s = specFor(unit);
  return roundToStep(Math.min(s.max, Math.max(s.min, value)), s.step);
}

export function rulerWindow(anchor, unit) {
  const s = specFor(unit);
  const center = Number.isFinite(anchor) && anchor > 0 ? clampWeight(anchor, unit) : s.defaultSeed;
  const rawStart = Math.max(s.min, center - s.halfSpan);
  const start = roundToStep(rawStart <= s.min + 1 ? s.min : Math.floor(rawStart), s.step);
  const end = roundToStep(Math.min(s.max, start + s.halfSpan * 2), s.step);
  const count = Math.max(1, Math.round((end - start) / s.step) + 1);
  return { start, end, count, step: s.step, majorEvery: s.majorEvery, halfEvery: s.halfEvery, min: s.min, max: s.max, edgeMargin: s.edgeMargin };
}

export function formatWeightValue(num) {
  if (!Number.isFinite(num) || num <= 0) return '—';
  // Preserve 2 decimals for small-pet weights like 0.03 kg or 0.25 kg.
  const rounded1 = Math.round(num * 10) / 10;
  const decimals = Math.abs(num - rounded1) > 0.001 ? 2 : 1;
  return formatDecimal(num, decimals);
}

const RulerTicks = memo(function RulerTicks({ start, count, step, majorEvery, halfEvery }) {
  return Array.from({ length: count }, (_, i) => {
    const val = roundToStep(start + i * step, step);
    const tickUnits = Math.round(val / step);
    const isMajor = tickUnits % majorEvery === 0;
    const isHalf = !isMajor && halfEvery < majorEvery && tickUnits % halfEvery === 0;
    return (
      <View key={i} style={styles.tickSlot}>
        <View
          style={[
            styles.tick,
            isMajor ? styles.tickMajor : isHalf ? styles.tickHalf : styles.tickMinor,
          ]}
        />
        {isMajor ? (
          <Text style={styles.tickLabel} numberOfLines={1} maxFontSizeMultiplier={1.15}>
            {Math.round(val)}
          </Text>
        ) : (
          <View style={styles.tickLabelSpacer} />
        )}
      </View>
    );
  });
});

export default function WeightRuler({
  value,
  unit = 'kg',
  seedValue,
  onChange,
  onScrubbingChange,
  style,
}) {
  const { t } = useTranslation();
  const s = specFor(unit);
  const parsed = parseDecimal(value);
  const hasTypedValue = Number.isFinite(parsed) && parsed > 0;
  const clampedForNeedle = hasTypedValue ? clampWeight(parsed, unit) : null;
  const fallbackAnchor = Number.isFinite(seedValue) && seedValue > 0 ? clampWeight(seedValue, unit) : s.defaultSeed;

  const [anchor, setAnchor] = useState(clampedForNeedle ?? fallbackAnchor);
  const [dragPreview, setDragPreview] = useState(null);
  const [viewportWidth, setViewportWidth] = useState(0);

  const scrollRef = useRef(null);
  const isDraggingRef = useRef(false);
  const isMomentumRef = useRef(false);
  const scrubbingRef = useRef(false);
  const dragEndTimerRef = useRef(null);
  const dragStartTickRef = useRef(null);
  const lastMajorRef = useRef(null);
  const lastAlignedKeyRef = useRef(null);
  const lastExternalValueRef = useRef(value);

  const setScrubbing = useCallback(
    (next) => {
      if (scrubbingRef.current === next) return;
      scrubbingRef.current = next;
      onScrubbingChange?.(next);
    },
    [onScrubbingChange],
  );

  const cancelScrollInteraction = useCallback(() => {
    if (dragEndTimerRef.current) {
      clearTimeout(dragEndTimerRef.current);
      dragEndTimerRef.current = null;
    }
    isDraggingRef.current = false;
    isMomentumRef.current = false;
    dragStartTickRef.current = null;
    setDragPreview(null);
    setScrubbing(false);
  }, [setScrubbing]);

  useEffect(() => () => {
    if (dragEndTimerRef.current) clearTimeout(dragEndTimerRef.current);
    setScrubbing(false);
  }, [setScrubbing]);

  // If the user types into the companion TextInput while the ruler is coasting,
  // cancel momentum so a late momentum-end event cannot overwrite what they typed.
  useEffect(() => {
    if (lastExternalValueRef.current !== value) {
      lastExternalValueRef.current = value;
      if (isDraggingRef.current || isMomentumRef.current || dragEndTimerRef.current) {
        cancelScrollInteraction();
        lastAlignedKeyRef.current = null;
      }
    }
  }, [value, cancelScrollInteraction]);

  const win = useMemo(() => rulerWindow(anchor, unit), [anchor, unit]);

  // Re-center the tick window if the user switches unit or types a value outside it.
  useEffect(() => {
    if (isDraggingRef.current || isMomentumRef.current) return;
    if (clampedForNeedle !== null && (clampedForNeedle < win.start || clampedForNeedle > win.end)) {
      setAnchor(clampedForNeedle);
    }
  }, [clampedForNeedle, win.start, win.end]);

  // Reset anchor when unit changes so kg <-> lbs snaps cleanly.
  const prevUnitRef = useRef(unit);
  useEffect(() => {
    if (prevUnitRef.current !== unit) {
      prevUnitRef.current = unit;
      cancelScrollInteraction();
      lastAlignedKeyRef.current = null;
      setAnchor(clampedForNeedle ?? fallbackAnchor);
    }
  }, [unit, clampedForNeedle, fallbackAnchor, cancelScrollInteraction]);

  const needleValue = dragPreview ?? clampedForNeedle ?? fallbackAnchor;
  const activeIndex = Math.max(0, Math.min(win.count - 1, Math.round((needleValue - win.start) / win.step)));

  // Programmatically align the ruler when mounted, re-anchored, unit-switched, or edited externally.
  useEffect(() => {
    if (isDraggingRef.current || isMomentumRef.current || dragEndTimerRef.current || viewportWidth <= 0) return;
    const alignKey = `${win.start}:${win.step}:${activeIndex}:${viewportWidth}`;
    if (lastAlignedKeyRef.current === alignKey) return;
    lastAlignedKeyRef.current = alignKey;
    scrollRef.current?.scrollTo({ x: activeIndex * TICK_GAP, animated: false });
  }, [win.start, win.step, activeIndex, viewportWidth]);

  const valueFromOffset = useCallback(
    (offsetX) => {
      const idx = Math.max(0, Math.min(win.count - 1, Math.round(offsetX / TICK_GAP)));
      return roundToStep(win.start + idx * win.step, win.step);
    },
    [win.count, win.start, win.step],
  );

  const commitValue = useCallback(
    (nextVal, { announce = false, recenterNearEdge = false } = {}) => {
      const clamped = clampWeight(nextVal, unit);
      const startTick = dragStartTickRef.current;
      dragStartTickRef.current = null;
      setDragPreview(null);
      setScrubbing(false);

      // If a brush settled right back on the committed tick where the drag
      // started, keep a fine small-pet value (e.g. 0.03 kg) untouched.
      if (hasTypedValue && startTick !== null && clamped === startTick) {
        lastAlignedKeyRef.current = null;
        return;
      }

      // Re-anchor window if the settled value sits near a non-boundary edge so
      // dragging can reach any weight beyond the initial ±6 kg / ±12 lb window.
      const nearStart = clamped <= win.start + win.edgeMargin && win.start > win.min;
      const nearEnd = clamped >= win.end - win.edgeMargin && win.end < win.max;
      if (recenterNearEdge && (nearStart || nearEnd)) {
        lastAlignedKeyRef.current = null;
        setAnchor(clamped);
      } else {
        const idx = Math.max(0, Math.min(win.count - 1, Math.round((clamped - win.start) / win.step)));
        lastAlignedKeyRef.current = `${win.start}:${win.step}:${idx}:${viewportWidth}`;
      }

      const formatted = formatWeightValue(clamped);
      if (!hasTypedValue || Math.abs(parsed - clamped) > 0.001) {
        lastExternalValueRef.current = formatted;
        onChange?.(formatted);
      }
      if (announce) {
        AccessibilityInfo.announceForAccessibility?.(`${formatted} ${unit}`);
      }
    },
    [unit, win.start, win.end, win.edgeMargin, win.min, win.max, win.count, win.step, viewportWidth, hasTypedValue, parsed, onChange, setScrubbing],
  );

  const handleScrollBeginDrag = useCallback(() => {
    if (dragEndTimerRef.current) {
      clearTimeout(dragEndTimerRef.current);
      dragEndTimerRef.current = null;
    }
    isDraggingRef.current = true;
    isMomentumRef.current = false;
    // Anchor the no-op brush guard to the committed value, never dragPreview,
    // so catching a coasting flick on a new tick always commits that tick.
    dragStartTickRef.current = clampedForNeedle;
    setScrubbing(true);
    lastMajorRef.current = Math.floor(needleValue);
  }, [clampedForNeedle, needleValue, setScrubbing]);

  const handleMomentumScrollBegin = useCallback(() => {
    if (!isDraggingRef.current && !isMomentumRef.current && dragEndTimerRef.current === null) return;
    if (dragEndTimerRef.current) {
      clearTimeout(dragEndTimerRef.current);
      dragEndTimerRef.current = null;
    }
    isMomentumRef.current = true;
    setScrubbing(true);
  }, [setScrubbing]);

  const handleScroll = useCallback(
    (e) => {
      if (!isDraggingRef.current && !isMomentumRef.current) return;
      const next = valueFromOffset(e.nativeEvent.contentOffset.x);
      setDragPreview((prev) => (prev === next ? prev : next));
      const major = Math.floor(next);
      if (lastMajorRef.current !== null && lastMajorRef.current !== major) {
        Haptics.selectionAsync?.()?.catch?.(() => {});
      }
      lastMajorRef.current = major;
    },
    [valueFromOffset],
  );

  const handleScrollEndDrag = useCallback(
    (e) => {
      if (!isDraggingRef.current) return;
      isDraggingRef.current = false;
      const offsetX = e.nativeEvent.contentOffset.x;
      // Wait briefly to see if a momentum flick follows; if not, commit right here.
      if (dragEndTimerRef.current) clearTimeout(dragEndTimerRef.current);
      dragEndTimerRef.current = setTimeout(() => {
        dragEndTimerRef.current = null;
        if (!isMomentumRef.current && !isDraggingRef.current) {
          commitValue(valueFromOffset(offsetX), { announce: true, recenterNearEdge: true });
        }
      }, DRAG_END_SETTLE_MS);
    },
    [commitValue, valueFromOffset],
  );

  const handleMomentumScrollEnd = useCallback(
    (e) => {
      if (!isMomentumRef.current && !isDraggingRef.current) return;
      if (dragEndTimerRef.current) {
        clearTimeout(dragEndTimerRef.current);
        dragEndTimerRef.current = null;
      }
      isDraggingRef.current = false;
      isMomentumRef.current = false;
      commitValue(valueFromOffset(e.nativeEvent.contentOffset.x), { announce: true, recenterNearEdge: true });
    },
    [commitValue, valueFromOffset],
  );

  // Stepper buttons work on the real value across the full server range (up to
  // 1000, with 0.01 fine step for tiny pets < 0.5). Tapping ± mid-coast cancels
  // momentum and steps from the live preview so a late momentum-end never clobbers it.
  const stepBase = dragPreview !== null ? dragPreview : hasTypedValue ? parsed : fallbackAnchor;
  const stepFor = useCallback(
    (base, direction) => (base < 0.5 || (direction < 0 && base <= 0.5) ? 0.01 : s.step),
    [s.step],
  );
  const decStep = stepFor(stepBase, -1);
  const incStep = stepFor(stepBase, 1);

  const nudge = useCallback(
    (direction) => {
      const base = dragPreview !== null ? dragPreview : hasTypedValue ? parsed : fallbackAnchor;
      cancelScrollInteraction();
      const step = stepFor(base, direction);
      const decimals = step < 0.1 ? 2 : 1;
      const rawNext = base + direction * step;
      const next = Number(Math.min(SERVER_MAX_WEIGHT, Math.max(SERVER_MIN_WEIGHT, rawNext)).toFixed(decimals));
      Haptics.selectionAsync?.()?.catch?.(() => {});
      lastAlignedKeyRef.current = null;
      const needleNext = clampWeight(next, unit);
      if (needleNext < win.start || needleNext > win.end) {
        setAnchor(needleNext);
      } else {
        const idx = Math.max(0, Math.min(win.count - 1, Math.round((needleNext - win.start) / win.step)));
        scrollRef.current?.scrollTo({ x: idx * TICK_GAP, animated: false });
      }
      const formatted = formatWeightValue(next);
      lastExternalValueRef.current = formatted;
      onChange?.(formatted);
      AccessibilityInfo.announceForAccessibility?.(`${formatted} ${unit}`);
    },
    [dragPreview, hasTypedValue, parsed, fallbackAnchor, cancelScrollInteraction, stepFor, unit, win.start, win.end, win.count, win.step, onChange],
  );

  const sidePad = Math.max(0, Math.floor((viewportWidth - TICK_GAP) / 2));
  const decLabel = formatDecimal(decStep, decStep < 0.1 ? 2 : 1);
  const incLabel = formatDecimal(incStep, incStep < 0.1 ? 2 : 1);
  // Show live drag preview, or unclamped typed weight, or a quiet placeholder until entered.
  const displayNumber = dragPreview !== null ? dragPreview : hasTypedValue ? parsed : null;

  return (
    <View style={[styles.wrap, style]}>
      <View style={styles.topRow}>
        <Pressable
          onPress={() => nudge(-1)}
          accessibilityRole="button"
          accessibilityLabel={t('petProfile.weight.decreaseStepA11y', { step: decLabel, unit })}
          hitSlop={4}
          style={({ pressed }) => [styles.stepBtn, pressed && { backgroundColor: ui.pressTint, opacity: motion.pressOpacitySoft }]}
        >
          <MaterialCommunityIcons name="minus" size={18} color={ui.ink} />
        </Pressable>

        <View style={styles.readout} accessible accessibilityLabel={displayNumber !== null ? `${formatWeightValue(displayNumber)} ${unit}` : t('petProfile.weight.rulerA11y', { unit })}>
          <Text
            style={[styles.readoutValue, displayNumber === null && styles.readoutEmpty]}
            maxFontSizeMultiplier={1.4}
          >
            {formatWeightValue(displayNumber)}
          </Text>
          <Text style={styles.readoutUnit} maxFontSizeMultiplier={1.4}>
            {unit}
          </Text>
        </View>

        <Pressable
          onPress={() => nudge(1)}
          accessibilityRole="button"
          accessibilityLabel={t('petProfile.weight.increaseStepA11y', { step: incLabel, unit })}
          hitSlop={4}
          style={({ pressed }) => [styles.stepBtn, pressed && { backgroundColor: ui.pressTint, opacity: motion.pressOpacitySoft }]}
        >
          <MaterialCommunityIcons name="plus" size={18} color={ui.ink} />
        </Pressable>
      </View>

      {/* Decorative tick ruler hidden from screen-reader swipe tree; ± buttons and TextInput cover full a11y. */}
      <View
        style={styles.trackBox}
        onLayout={(e) => setViewportWidth(e.nativeEvent.layout.width)}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <View pointerEvents="none" style={styles.needle} />
        <ScrollView
          ref={scrollRef}
          horizontal
          nestedScrollEnabled
          showsHorizontalScrollIndicator={false}
          decelerationRate="fast"
          snapToInterval={TICK_GAP}
          snapToAlignment="start"
          scrollEventThrottle={16}
          onScrollBeginDrag={handleScrollBeginDrag}
          onMomentumScrollBegin={handleMomentumScrollBegin}
          onScroll={handleScroll}
          onScrollEndDrag={handleScrollEndDrag}
          onMomentumScrollEnd={handleMomentumScrollEnd}
          contentContainerStyle={{ paddingHorizontal: sidePad, alignItems: 'flex-end' }}
        >
          <RulerTicks
            start={win.start}
            count={win.count}
            step={win.step}
            majorEvery={win.majorEvery}
            halfEvery={win.halfEvery}
          />
        </ScrollView>
      </View>
      <Text style={styles.hint}>{t('petProfile.weight.rulerHint')}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 8 },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  stepBtn: {
    width: 44,
    height: 44,
    borderRadius: radii.control,
    borderWidth: 1.5,
    borderColor: ui.controlBorder,
    backgroundColor: ui.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  readout: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'center',
    gap: 5,
    flex: 1,
  },
  readoutValue: {
    fontFamily: 'PlusJakartaSans_800ExtraBold',
    fontSize: 28,
    lineHeight: 34,
    color: ui.ink,
    fontVariant: ['tabular-nums'],
  },
  readoutEmpty: {
    color: ui.sub,
  },
  readoutUnit: {
    fontFamily: 'PlusJakartaSans_700Bold',
    fontSize: 14,
    color: ui.accent,
  },
  trackBox: {
    position: 'relative',
    height: 62,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: ui.border,
    backgroundColor: ui.background,
    overflow: 'hidden',
    justifyContent: 'flex-end',
    paddingBottom: 6,
  },
  needle: {
    position: 'absolute',
    top: 6,
    bottom: 22,
    left: '50%',
    marginLeft: -1.5,
    width: 3,
    borderRadius: 2,
    backgroundColor: ui.accent,
    zIndex: 2,
  },
  tickSlot: {
    width: TICK_GAP,
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  tick: {
    width: 1.5,
    borderRadius: 1,
  },
  tickMajor: {
    height: 24,
    backgroundColor: ui.ink,
  },
  tickHalf: {
    height: 16,
    backgroundColor: ui.subtle,
  },
  tickMinor: {
    height: 10,
    backgroundColor: ui.controlBorder,
  },
  tickLabel: {
    marginTop: 4,
    width: 28,
    textAlign: 'center',
    fontFamily: 'PlusJakartaSans_600SemiBold',
    fontSize: 10,
    lineHeight: 13,
    color: ui.sub,
  },
  tickLabelSpacer: {
    height: 17,
  },
  hint: {
    ...type.secondary,
    color: ui.sub,
  },
});
