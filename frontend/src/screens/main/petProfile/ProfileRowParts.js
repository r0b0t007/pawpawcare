import React from 'react';
import { View, Text, Pressable, useWindowDimensions } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { ui, type } from '../../../theme';
import { fmtDate, fmtTime } from '../../../utils/dates';
import { useTranslation } from '../../../i18n';
import { Button } from '../../../components';
import { petProfileStyles as styles } from './petProfileStyles';

const freqKey = (f) => (f === 'as_needed' ? 'asNeeded' : f);
const DELETE_HIT = { top: 8, bottom: 8, left: 8, right: 8 };

export function IconChip({ icon, pair }) {
  return (
    <View style={[styles.rowChip, { backgroundColor: pair?.bg ?? ui.accentTint }]}>
      <MaterialCommunityIcons name={icon} size={17} color={pair?.fg ?? ui.accent} />
    </View>
  );
}

export function AddRow({ label, onPress }) {
  return (
    <Pressable
      accessibilityRole="button"
      style={({ pressed }) => [styles.addRow, pressed && { backgroundColor: ui.pressTint }]}
      onPress={onPress}
    >
      <MaterialCommunityIcons name="plus" size={17} color={ui.accent} />
      <Text style={styles.addRowText}>{label}</Text>
    </Pressable>
  );
}

export function MedicationRow({ med, pair, streakLabel, onLog, onDelete, busy = false, completed = false }) {
  const { t } = useTranslation();
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= 1.3;
  const freqName = t(`petProfile.frequency.${freqKey(med.frequency)}`, { defaultValue: '' });
  const times = med.frequency === 'as_needed' ? [] : (med.times || []).map((time) => fmtTime(time) || time);
  const freqLabel = [freqName, times.join(', ')].filter(Boolean).join(' · ');
  const lastGiven = med.lastAdministeredAt
    ? fmtDate(new Date(med.lastAdministeredAt), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : null;

  return (
    <View style={[styles.itemRow, largeText && styles.itemRowLarge, !med.active && { opacity: 0.55 }]}>
      <View style={[styles.itemRowTop, largeText && styles.itemRowTopLarge, !largeText && { flex: 1 }]}>
        <IconChip icon="pill" pair={pair} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[type.rowTitle, { color: ui.ink }]}>{med.name}</Text>
          {med.dosage ? (
            <Text style={[type.secondary, { color: ui.sub, marginTop: 1 }]}>
              {med.dosage}
            </Text>
          ) : null}
          <Text style={[type.secondary, { color: ui.sub, marginTop: 1 }]}>{freqLabel}</Text>
          {lastGiven && (
            <Text style={[type.secondary, { color: ui.subtle, marginTop: 1 }]}>
              {t('petProfile.medication.lastGiven', { date: lastGiven })}
            </Text>
          )}
          {streakLabel && (
            <Text style={[type.secondary, { color: ui.accent, marginTop: 1, fontFamily: 'PlusJakartaSans_600SemiBold' }]}>
              {streakLabel}
            </Text>
          )}
        </View>
      </View>
      <View style={largeText ? styles.itemRowActions : styles.itemRowInlineActions}>
        <Button
          pill
          small
          label={completed ? t('petProfile.overview.given') : t('petProfile.medication.log')}
          onPress={onLog}
          disabled={busy}
          completed={completed}
        />
        <Pressable
          onPress={onDelete}
          hitSlop={DELETE_HIT}
          style={styles.iconAction}
          accessibilityRole="button"
          accessibilityLabel={t('petProfile.medication.deleteA11y', { med: med.name })}
        >
          <MaterialCommunityIcons name="close" size={17} color={ui.subtle} />
        </Pressable>
      </View>
    </View>
  );
}

export function ActivityRow({ activity, pair }) {
  const { t } = useTranslation();
  const timeIcons = { morning: 'weather-sunny', afternoon: 'weather-partly-cloudy', evening: 'weather-night' };
  const tod = activity.timeOfDay ? String(activity.timeOfDay).trim().toLowerCase() : '';
  return (
    <View style={styles.itemRow}>
      <IconChip icon={timeIcons[tod] || 'run'} pair={pair} />
      <View style={{ flex: 1 }}>
        <Text style={[type.rowTitle, { color: ui.ink }]}>{activity.name}</Text>
        <Text style={[type.secondary, { color: ui.sub, marginTop: 1 }]}>
          {t('petProfile.activity.meta', {
            duration: activity.duration,
            time: tod ? t(`petProfile.activityTime.${tod}`, { defaultValue: activity.timeOfDay }) : '',
          })}
        </Text>
      </View>
    </View>
  );
}
