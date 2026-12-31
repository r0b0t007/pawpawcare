import React, { useEffect, useRef, useState } from 'react';
import {
  Keyboard, Modal, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions,
} from 'react-native';
import DateTimePicker from '@expo/ui/community/datetime-picker';
import { useReducedMotion } from 'react-native-reanimated';
import { ui, type, radii } from '../theme';
import { useTranslation } from '../i18n';

// Shared native date/time picker across iOS and Android:
// - iOS wheel fires onChange on every scroll tick, so it buffers a local
//   draftDate while open; Cancel discards it, Done commits it, and onChange
//   never auto-closes the picker.
// - When rendered inside an already-open Sheet/Modal, pass `inline` so iOS
//   renders the wheel inline instead of opening a sibling Modal (which UIKit
//   silently drops).
// - Android opens the native Material3 dialog and auto-closes inside onChange;
//   for mode="datetime" it runs date → time sequentially since Android has no
//   combined datetime dialog.

const HIT = { top: 8, bottom: 8, left: 10, right: 10 };

const validDate = (d) => (d instanceof Date && !Number.isNaN(d.getTime()) ? new Date(d.getTime()) : new Date());

function DateTimePickerBody({
  value,
  mode = 'date',
  title,
  cancelLabel,
  doneLabel,
  minimumDate,
  maximumDate,
  inline = false,
  onConfirm,
  onCancel,
  onClose,
}) {
  const { t } = useTranslation();
  const { fontScale } = useWindowDimensions();
  const stackHeaderTitle = fontScale >= 1.35 && !!title;
  const reduced = useReducedMotion();
  // Snapshot whether the caller had an actual date on mount so iOS inline mode
  // can commit live on every wheel tick (preventing stale saves if the user
  // taps the parent Sheet's Save button directly) while still reverting cleanly
  // on Cancel — without inventing a date when the field started empty.
  const hadValueRef = useRef(value instanceof Date && !Number.isNaN(value.getTime()));
  const initialDateRef = useRef(validDate(value));
  const [draftDate, setDraftDate] = useState(() => validDate(value));
  const [androidStep, setAndroidStep] = useState(() => (mode === 'time' ? 'time' : 'date'));

  useEffect(() => {
    Keyboard.dismiss();
  }, []);

  if (Platform.OS === 'android') {
    if (mode === 'datetime') {
      if (androidStep === 'date') {
        return (
          <DateTimePicker
            key="date"
            value={draftDate}
            mode="date"
            display="default"
            minimumDate={minimumDate}
            maximumDate={maximumDate}
            onChange={(event, selectedDate) => {
              if (event?.type === 'dismissed' || !selectedDate) {
                onClose?.();
                return;
              }
              const next = new Date(draftDate);
              next.setFullYear(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate());
              setDraftDate(next);
              setAndroidStep('time');
            }}
          />
        );
      }

      return (
        <DateTimePicker
          key="time"
          value={draftDate}
          mode="time"
          display="default"
          onChange={(event, selectedDate) => {
            if (event?.type === 'dismissed' || !selectedDate) {
              onClose?.();
              return;
            }
            const next = new Date(draftDate);
            next.setHours(selectedDate.getHours(), selectedDate.getMinutes(), 0, 0);
            onConfirm?.(next);
            onClose?.();
          }}
        />
      );
    }

    return (
      <DateTimePicker
        value={draftDate}
        mode={mode}
        display="default"
        minimumDate={minimumDate}
        maximumDate={maximumDate}
        onChange={(event, selectedDate) => {
          onClose?.();
          if (event?.type === 'dismissed' || !selectedDate) return;
          onConfirm?.(selectedDate);
        }}
      />
    );
  }

  if (Platform.OS !== 'ios') return null;

  const cancelText = cancelLabel || t('common.cancel');
  const doneText = doneLabel || t('common.done');

  const handleIosChange = (event, selectedDate) => {
    if (event?.type === 'dismissed' || !selectedDate) return;
    setDraftDate(selectedDate);
    if (inline) onConfirm?.(selectedDate);
  };

  const handleCancel = () => {
    if (inline) {
      if (onCancel) onCancel();
      else if (hadValueRef.current) onConfirm?.(initialDateRef.current);
    }
    onClose?.();
  };

  const handleDone = () => {
    onConfirm?.(draftDate);
    onClose?.();
  };

  const body = (
    <View style={inline ? styles.inlineBox : styles.iosSheet}>
      {!inline && <View style={styles.handle} />}
      {stackHeaderTitle ? (
        <View style={styles.headerTitleRow}>
          <Text style={styles.title} numberOfLines={2}>{title}</Text>
        </View>
      ) : null}
      <View style={[styles.header, stackHeaderTitle && styles.headerWrap]}>
        <Pressable style={styles.headerBtn} accessibilityRole="button" onPress={handleCancel} hitSlop={HIT}>
          <Text style={styles.cancel}>{cancelText}</Text>
        </Pressable>
        {title && !stackHeaderTitle ? (
          <Text style={styles.title} numberOfLines={2}>{title}</Text>
        ) : (
          <View style={styles.titleSpacer} />
        )}
        <Pressable style={styles.headerBtn} accessibilityRole="button" onPress={handleDone} hitSlop={HIT}>
          <Text style={styles.done}>{doneText}</Text>
        </Pressable>
      </View>
      <DateTimePicker
        value={draftDate}
        mode={mode}
        display="spinner"
        minimumDate={minimumDate}
        maximumDate={maximumDate}
        onChange={handleIosChange}
        style={styles.picker}
      />
    </View>
  );

  if (inline) return body;

  return (
    <Modal visible transparent animationType={reduced ? 'fade' : 'slide'} onRequestClose={handleCancel}>
      <View style={styles.overlay}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={handleCancel}
          accessible={false}
          accessibilityElementsHidden
          importantForAccessibility="no"
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
        />
        {body}
      </View>
    </Modal>
  );
}

export default function DateTimePickerModal({ visible, ...props }) {
  if (!visible) return null;
  return <DateTimePickerBody {...props} />;
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: ui.overlay,
  },
  iosSheet: {
    backgroundColor: ui.surface,
    borderTopLeftRadius: radii.sheet,
    borderTopRightRadius: radii.sheet,
    borderCurve: 'continuous',
    paddingTop: 14,
    paddingBottom: 30,
  },
  inlineBox: {
    backgroundColor: ui.surface,
    borderWidth: 1,
    borderColor: ui.border,
    borderRadius: radii.card,
    borderCurve: 'continuous',
    overflow: 'hidden',
  },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: ui.controlBorder,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: ui.hairline,
  },
  headerWrap: {
    flexWrap: 'wrap',
  },
  headerTitleRow: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 2,
    alignItems: 'center',
  },
  headerBtn: {
    minHeight: 44,
    minWidth: 44,
    flexShrink: 0,
    paddingHorizontal: 6,
    justifyContent: 'center',
    alignItems: 'center',
  },
  title: {
    ...type.cardTitleSm,
    color: ui.ink,
    flexShrink: 1,
    textAlign: 'center',
  },
  titleSpacer: { flex: 1 },
  cancel: {
    fontFamily: 'PlusJakartaSans_600SemiBold',
    fontSize: 13.5,
    color: ui.sub,
  },
  done: {
    fontFamily: 'PlusJakartaSans_700Bold',
    fontSize: 13.5,
    color: ui.accent,
  },
  picker: { width: '100%', minHeight: 216 },
});
