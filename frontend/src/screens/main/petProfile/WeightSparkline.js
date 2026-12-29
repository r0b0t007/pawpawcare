import React from 'react';
import { View, Text } from 'react-native';
import { ui } from '../../../theme';
import { fmtMonth, fmtShort, parseDay } from '../../../utils/dates';
import { intlLocale, useTranslation } from '../../../i18n';
import { petProfileStyles as styles } from './petProfileStyles';

// Month label when distinct across bars ('OCT', 'NOV'); when multiple logs fall
// in the same month, include the day ('DEC 26', 'DEC 29') so bars stay unique.
export function sparklineLabels(entries) {
  const monthCounts = new Map();
  const parsed = entries.map((d) => {
    const date = d.loggedAt ? parseDay(d.loggedAt) : null;
    const month = date ? fmtMonth(date) : '';
    if (month) monthCounts.set(month, (monthCounts.get(month) || 0) + 1);
    return { date, month };
  });
  const loc = intlLocale();
  return parsed.map(({ date, month }) => {
    if (!date || !month) return '';
    if ((monthCounts.get(month) || 0) > 1) {
      // Stack month and day onto two lines so 6-bar charts never clip on 360dp phones.
      return fmtShort(date).toLocaleUpperCase(loc).replace(/\s+/, '\n');
    }
    return month;
  });
}

// Simple bar sparkline: past bars in tint, latest in accent, heights normalized.
export default function WeightSparkline({ weights }) {
  const { t } = useTranslation();
  const data = weights.slice(-6);
  const labels = sparklineLabels(data);
  const vals = data.map((d) => d.value);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const range = max - min;

  return (
    <View
      accessible
      accessibilityLabel={t('petProfile.weight.sparklineA11y', { count: data.length })}
    >
      <View style={styles.sparkRow}>
        {data.map((d, i) => {
          const ratio = range > 0 ? (d.value - min) / range : 0.5;
          const h = Math.round(14 + ratio * 28); // 14–42px
          return (
            <View
              key={d.id}
              style={[styles.sparkBar, { height: h }, i === data.length - 1 && { backgroundColor: ui.accent }]}
            />
          );
        })}
      </View>
      <View style={styles.sparkLabels}>
        {data.map((d, i) => (
          <Text key={d.id} style={styles.sparkLabel} numberOfLines={2} maxFontSizeMultiplier={1.2}>
            {labels[i]}
          </Text>
        ))}
      </View>
    </View>
  );
}
