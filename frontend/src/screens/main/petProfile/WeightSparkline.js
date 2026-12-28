import React from 'react';
import { View, Text } from 'react-native';
import { ui } from '../../../theme';
import { fmtMonth, parseDay } from '../../../utils/dates';
import { useTranslation } from '../../../i18n';
import { petProfileStyles as styles } from './petProfileStyles';

const monthLabel = (iso) => (iso ? fmtMonth(parseDay(iso)) : '');

// Simple bar sparkline: past bars in tint, latest in accent, heights normalized.
export default function WeightSparkline({ weights }) {
  const { t } = useTranslation();
  const data = weights.slice(-6);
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
        {data.map((d) => (
          <Text key={d.id} style={styles.sparkLabel} numberOfLines={1}>
            {monthLabel(d.loggedAt)}
          </Text>
        ))}
      </View>
    </View>
  );
}
