import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, ScrollView, Pressable, StyleSheet } from 'react-native';
import * as Haptics from 'expo-haptics';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { ui, radii, type, motion } from '../theme';
import { formatDecimal, parseDecimal } from '../utils/numbers';
import { useTranslation } from '../i18n';

// Light-mode horizontal tick ruler for logging a pet's weight (adapted from
// Open UI 1320137824 / 1502766613). Pre-seeded near the pet's previous weight
// so a 0.2 kg adjustment takes one thumb flick instead of decimal typing.
// Separate preview vs committed state: dragging updates live, release commits,
// and ±step buttons + companion TextInput keep keyboard/screen-reader parity.
const TICK_GAP = 10;
const KG_SPEC = { step: 0.1, majorEvery: 10, halfEvery: 5, min: 0.5, max: 100, halfSpan: 6, defaultSeed: 10 };
const LB_SPEC = { step: 0.2, majorEvery: 5, halfEvery: 5, min: 1.0, max: 220, halfSpan: 12, defaultSeed: 22 };

function specFor(unit) {
  return String(unit).toLowerCase().startsWith('lb') ? LB_SPEC : KG_SPEC;
}

export function roundToStep(value, step) {
  const scaled = Math.round(value / step) * step;
  return Number(scaled.toFixed(1));
}

export function clampWeight(value, unit) {
  const s = specFor(unit);
  return roundToStep(Math.min(s.max, Math.max(s.min, value)), s.step);
}

export function rulerWindow(anchor, unit) {
  const s = specFor(unit);
  const center = Number.isFinite(anchor) && anchor > 0 ? clampWeight(anchor, unit) : s.defaultSeed;
  const rawStart = Math.max(s.min, center - s.halfSpan);
  const start = roundToStep(Math.floor(rawStart), s.step);
  const end = roundToStep(Math.min(s.max, start + s.halfSpan * 2), s.step);
  const count = Math.max(1, Math.round((end - start) / s.step) + 1);
  return { start, end, count, step: s.step, majorEvery: s.majorEvery, halfEvery: s.halfEvery };
}

export default function WeightRuler({
  value,
  unit = 'kg',
  seedValue,
  onChange,
  style,
}) {
  const { t } = useTranslation();
  const s = specFor(unit);
  const parsed = parseDecimal(value);
  const numeric = Number.isFinite(parsed) && parsed > 0 ? clampWeight(parsed, unit) : null;
  const initialAnchor = numeric ?? (Number.isFinite(seedValue) && seedValue > 0 ? clampWeight(seedValue, unit) : s.defaultSeed);

  const [anchor, setAnchor] = useState(initialAnchor);
  const [viewportWidth, setViewportWidth] = useState(0);
  const scrollRef = useRef(null);
  const draggingRef = useRef(false);
  const lastMajorRef = useRef(null);
  const lastEmittedRef = useRef(null);

  // Re-center the tick window if the user switches unit or types a value outside it.
  const win = useMemo(() => rulerWindow(anchor, unit), [anchor, unit]);
  useEffect(() => {
    if (numeric !== null && (numeric < win.start || numeric > win.end)) {
      setAnchor(numeric);
    }
  }, [numeric, win.start, win.end]);

  // Reset anchor when unit changes so kg <-> lbs snaps cleanly.
  const prevUnitRef = useRef(unit);
  useEffect(() => {
    if (prevUnitRef.current !== unit) {
      prevUnitRef.current = unit;
      const next = numeric ?? (Number.isFinite(seedValue) && seedValue > 0 ? clampWeight(seedValue, unit) : s.defaultSeed);
      setAnchor(next);
    }
  }, [unit, numeric, seedValue, s.defaultSeed]);

  const activeValue = numeric ?? clampWeight(initialAnchor, unit);
  const activeIndex = Math.max(0, Math.min(win.count - 1, Math.round((activeValue - win.start) / win.step)));

  // Programmatically align the ruler when mounted or when the user types into TextInput.
  useEffect(() => {
    if (draggingRef.current || viewportWidth <= 0) return;
    const x = activeIndex * TICK_GAP;
    if (lastEmittedRef.current === activeValue) return;
    scrollRef.current?.scrollTo({ x, animated: false });
  }, [activeIndex, activeValue, viewportWidth]);

  const emitValue = useCallback(
    (nextVal, { hapticMajor = false } = {}) => {
      const clamped = clampWeight(nextVal, unit);
      if (clamped === lastEmittedRef.current && String(value) === formatDecimal(clamped, 1)) return;
      if (hapticMajor) {
        const major = Math.floor(clamped);
        if (lastMajorRef.current !== null && lastMajorRef.current !== major) {
          Haptics.selectionAsync?.()?.catch?.(() => {});
        }
        lastMajorRef.current = major;
      }
      lastEmittedRef.current = clamped;
      // Store canonical dot decimal string so parseDecimal() works in every locale.
      onChange?.(clamped.toFixed(1));
    },
    [onChange, unit, value],
  );

  const valueFromOffset = useCallback(
    (offsetX) => {
      const idx = Math.max(0, Math.min(win.count - 1, Math.round(offsetX / TICK_GAP)));
      return roundToStep(win.start + idx * win.step, win.step);
    },
    [win.count, win.start, win.step],
  );

  const handleScroll = useCallback(
    (e) => {
      if (!draggingRef.current) return;
      const x = e.nativeEvent.contentOffset.x;
      emitValue(valueFromOffset(x), { hapticMajor: true });
    },
    [emitValue, valueFromOffset],
  );

  const handleScrollBeginDrag = useCallback(() => {
    draggingRef.current = true;
    lastMajorRef.current = Math.floor(activeValue);
  }, [activeValue]);

  const handleScrollEnd = useCallback(
    (e) => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      const next = valueFromOffset(e.nativeEvent.contentOffset.x);
      emitValue(next, { hapticMajor: false });
    },
    [emitValue, valueFromOffset],
  );

  const nudge = useCallback(
    (delta) => {
      const base = numeric ?? clampWeight(initialAnchor, unit);
      const next = clampWeight(base + delta, unit);
      Haptics.selectionAsync?.()?.catch?.(() => {});
      if (next < win.start || next > win.end) setAnchor(next);
      lastEmittedRef.current = null; // allow scroll alignment after nudge
      onChange?.(next.toFixed(1));
    },
    [numeric, initialAnchor, unit, win.start, win.end, onChange],
  );

  const sidePad = Math.max(0, Math.floor((viewportWidth - TICK_GAP) / 2));
  const stepLabel = formatDecimal(s.step, 1);

  return (
    <View style={[styles.wrap, style]}>
      <View style={styles.topRow}>
        <Pressable
          onPress={() => nudge(-s.step)}
          accessibilityRole="button"
          accessibilityLabel={t('petProfile.weight.decreaseStepA11y', { step: stepLabel, unit })}
          hitSlop={4}
          style={({ pressed }) => [styles.stepBtn, pressed && { backgroundColor: ui.pressTint, opacity: motion.pressOpacitySoft }]}
        >
          <MaterialCommunityIcons name="minus" size={18} color={ui.ink} />
        </Pressable>

        <View style={styles.readout} accessible accessibilityLiveRegion="polite">
          <Text style={styles.readoutValue} maxFontSizeMultiplier={1.4}>
            {formatDecimal(activeValue, 1)}
          </Text>
          <Text style={styles.readoutUnit} maxFontSizeMultiplier={1.4}>
            {unit}
          </Text>
        </View>

        <Pressable
          onPress={() => nudge(s.step)}
          accessibilityRole="button"
          accessibilityLabel={t('petProfile.weight.increaseStepA11y', { step: stepLabel, unit })}
          hitSlop={4}
          style={({ pressed }) => [styles.stepBtn, pressed && { backgroundColor: ui.pressTint, opacity: motion.pressOpacitySoft }]}
        >
          <MaterialCommunityIcons name="plus" size={18} color={ui.ink} />
        </Pressable>
      </View>

      <View
        style={styles.trackBox}
        onLayout={(e) => setViewportWidth(e.nativeEvent.layout.width)}
        accessibilityLabel={t('petProfile.weight.rulerA11y', { unit })}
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
          onScroll={handleScroll}
          onScrollEndDrag={handleScrollEnd}
          onMomentumScrollEnd={handleScrollEnd}
          contentContainerStyle={{ paddingHorizontal: sidePad, alignItems: 'flex-end' }}
        >
          {Array.from({ length: win.count }, (_, i) => {
            const val = roundToStep(win.start + i * win.step, win.step);
            const tickUnits = Math.round(val / win.step);
            const isMajor = tickUnits % win.majorEvery === 0;
            const isHalf = !isMajor && win.halfEvery < win.majorEvery && tickUnits % win.halfEvery === 0;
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
          })}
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
