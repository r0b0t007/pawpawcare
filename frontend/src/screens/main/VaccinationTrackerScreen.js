import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Platform, View, Text, ScrollView, Pressable, StyleSheet, useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useReducedMotion } from 'react-native-reanimated';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useData } from '../../context/DataContext';
import { usePetRecords } from '../../hooks/usePetRecords';
import { ui, type, radii, petPair, photos } from '../../theme';
import { emptyPhotoFor } from '../../utils/pets';
import { Card, Button, Sheet, ConfirmDialog, EmptyState, PetFace, StatusPill, showToast, ScreenHeader, DeleteButton, TextField } from '../../components';
import DateTimePickerModal from '../../components/DateTimePickerModal';
import { useInFlight } from '../../hooks/useInFlight';
import { useNotificationsPrompt } from '../../hooks/useNotificationsPrompt';
import { useToday } from '../../hooks/useToday';
import { dayDiff, dayKey, fmtFull, overdueLabel, parseDay, relativeDay, RELATIVE_DAY_LIMIT_DAYS } from '../../utils/dates';
import { useLocale, useTranslation } from '../../i18n';

// "Lively & Light" vaccine tracker: the pet's face on its identity tint, one
// plain sentence about where things stand, then the records grouped the way
// the Health hub groups them — Needs attention / Upcoming / Done. Each open
// record shows its status exactly once (a pill, or a quiet relative date for
// records that aren't due yet). One primary action: "Add vaccine".

// 'Oct 12, 2026' (null for a missing date, so callers can fall back).
const formatDisplay = (iso) => (iso ? fmtFull(parseDay(iso)) : null);

const byDue = (a, b) => (a.dueDate || '').localeCompare(b.dueDate || '');

// Where things stand, in one sentence — never alarming, never shaming.
function summaryLine(t, needs, upcoming, done, today) {
  if (needs.length === 1) return t('vaccines.summary.oneNeedsBooking', { name: needs[0].name });
  if (needs.length > 1) return t('vaccines.summary.needBooking', { count: needs.length });
  if (upcoming.length) {
    const next = upcoming[0];
    return t('vaccines.summary.next', { name: next.name, when: relativeDay(parseDay(next.dueDate), today) });
  }
  if (done.length) return t('vaccines.summary.upToDate');
  return t('vaccines.summary.none');
}

export default function VaccinationTrackerScreen({ navigation, route }) {
  // Re-render dates and times when the app language changes: this screen
  // can stay mounted under another tab while the language is switched.
  useLocale();
  const { t } = useTranslation();
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= 1.3;
  const reduced = useReducedMotion();
  const { petId, rescheduleVaccinationId } = route.params;
  const { addVaccination, rescheduleVaccination, markVaccinationComplete, deleteVaccination, takeFailureNote } = useData();
  const pets = usePetRecords();
  const pet = pets.find((p) => p.id === petId);

  const [modal, setModal] = useState(false);
  const [editingVax, setEditingVax] = useState(null);
  const [form, setForm] = useState({ name: '', dueDate: '' });
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [savedDueDate, setSavedDueDate] = useState('');
  const [confirm, setConfirm] = useState(null);
  const handledRescheduleRef = useRef(null);
  const sheetScrollRef = useRef(null);
  const dueDateBottomRef = useRef(0);
  const pendingPickerScrollRef = useRef(false);
  const lastScrolledHeightRef = useRef(0);

  // Hooks above the early return (hook order): one add/save per tap, "today"
  // rolling over at midnight, and the post-schedule notification prompt.
  const { run, isBusy } = useInFlight();
  const today = useToday();
  const { maybeAsk, prompt: notificationsPrompt } = useNotificationsPrompt();

  const groups = useMemo(() => {
    const vaccinations = pet?.vaccinations || [];
    return {
      needs: vaccinations.filter((v) => v.status === 'overdue').sort(byDue),
      upcoming: vaccinations
        .filter((v) => v.status === 'due_soon' || v.status === 'upcoming')
        .sort(byDue),
      done: vaccinations
        .filter((v) => v.status === 'completed')
        .sort((a, b) => (b.administeredDate || b.dueDate || '').localeCompare(a.administeredDate || a.dueDate || '')),
    };
  }, [pet?.vaccinations]);

  // Dashboard's "Reschedule" CTA passes rescheduleVaccinationId so the user
  // lands straight inside the date-edit sheet for that exact vaccine. Clear
  // the param right away so cancelling and tapping Reschedule again works.
  useEffect(() => {
    if (!rescheduleVaccinationId || !pet) return;
    if (handledRescheduleRef.current === rescheduleVaccinationId) return;
    const target = (pet.vaccinations || []).find(
      (v) => String(v.id) === String(rescheduleVaccinationId) && v.status !== 'completed',
    );
    if (!target) return;
    handledRescheduleRef.current = rescheduleVaccinationId;
    navigation.setParams?.({ rescheduleVaccinationId: undefined });
    setEditingVax(target);
    setForm({ name: target.name || '', dueDate: target.dueDate ? String(target.dueDate).split('T')[0] : '' });
    setShowDatePicker(false);
    setModal(true);
  }, [rescheduleVaccinationId, pet, navigation]);

  if (!pet) return null;

  const { needs, upcoming, done } = groups;
  const hasAny = needs.length + upcoming.length + done.length > 0;
  const pair = petPair(pet.color);

  const dueDateObj = form.dueDate ? parseDay(form.dueDate) : null;

  const openAddSheet = () => {
    setEditingVax(null);
    setForm({ name: '', dueDate: '' });
    setShowDatePicker(false);
    setModal(true);
  };

  const openRescheduleSheet = (vax) => {
    setEditingVax(vax);
    setForm({ name: vax.name || '', dueDate: vax.dueDate ? String(vax.dueDate).split('T')[0] : '' });
    setShowDatePicker(false);
    setModal(true);
  };

  const openDatePicker = () => {
    if (showDatePicker) {
      if (Platform.OS === 'ios') {
        sheetScrollRef.current?.scrollTo({ y: Math.max(0, dueDateBottomRef.current), animated: !reduced });
      }
      return;
    }
    setSavedDueDate(form.dueDate);
    if (Platform.OS === 'ios') {
      lastScrolledHeightRef.current = 0;
      pendingPickerScrollRef.current = true;
    }
    setShowDatePicker(true);
  };

  const onDateConfirm = (selectedDate) => {
    const iso = dayKey(selectedDate);
    if (iso) setForm((f) => ({ ...f, dueDate: iso }));
  };

  const onDateCancel = () => {
    setForm((f) => ({ ...f, dueDate: savedDueDate }));
  };

  const closeSheet = () => {
    pendingPickerScrollRef.current = false;
    lastScrolledHeightRef.current = 0;
    setShowDatePicker(false);
    setModal(false);
    setEditingVax(null);
    setForm({ name: '', dueDate: '' });
    handledRescheduleRef.current = null;
  };

  const handleSave = () => {
    if (!form.name.trim() || !form.dueDate) return undefined;
    if (editingVax) {
      const targetId = editingVax.id;
      return run('save', async () => {
        const saved = await rescheduleVaccination(petId, targetId, {
          name: form.name.trim(),
          dueDate: form.dueDate,
        });
        if (!saved) {
          showToast(takeFailureNote() || t('vaccines.toast.rescheduleFailed'));
          return;
        }
        closeSheet();
        showToast(t('vaccines.toast.rescheduled'));
      });
    }
    return run('save', async () => {
      const saved = await addVaccination(petId, {
        name: form.name.trim(),
        dueDate: form.dueDate,
        status: 'upcoming',
        administeredDate: null,
      });
      if (!saved) {
        showToast(takeFailureNote() || t('vaccines.toast.scheduleFailed'));
        return;
      }
      closeSheet();
      showToast(t('vaccines.toast.scheduled'));
      maybeAsk();
    });
  };

  const confirmComplete = (vax) =>
    setConfirm({
      title: t('vaccines.confirmDone.title'),
      message: t('vaccines.confirmDone.message', { name: vax.name }),
      confirmLabel: t('vaccines.confirmDone.confirm'),
      action: async () => {
        const saved = await markVaccinationComplete(petId, vax.id);
        if (saved) showToast(t('vaccines.toast.done', { name: vax.name }), { celebrate: true, actionType: 'vaccination_done' });
        else showToast(t('vaccines.toast.doneFailed', { name: vax.name }));
      },
    });

  const confirmDelete = (vax) =>
    setConfirm({
      title: t('vaccines.confirmDelete.title'),
      message: t('vaccines.confirmDelete.message', { name: vax.name }),
      confirmLabel: t('vaccines.confirmDelete.confirm'),
      destructive: true,
      action: async () => {
        if (await deleteVaccination(petId, vax.id)) showToast(t('vaccines.toast.deleted'));
        else showToast(t('vaccines.toast.deleteFailed'));
      },
    });

  // An open record: name, its date in plain language, and its status once —
  // a pill when it needs attention or is due soon, a quiet relative date
  // otherwise.
  const renderOpen = (vax, i, list) => {
    const date = parseDay(vax.dueDate);
    const pill =
      vax.status === 'overdue'
        ? <StatusPill status="overdue" label={overdueLabel(vax.dueDate, today)} style={styles.rowPill} />
        : vax.status === 'due_soon'
          ? <StatusPill status="due" label={t('vaccines.dueWhen', { when: relativeDay(date, today) })} style={styles.rowPill} />
          : null;
    return (
      <View key={vax.id} style={[styles.row, largeText && styles.rowLarge, i < list.length - 1 && styles.rowDivider]}>
        <View style={[!largeText && { flex: 1 }, { minWidth: 0 }]}>
          <Text style={styles.rowTitle} numberOfLines={largeText ? undefined : 2}>{vax.name}</Text>
          <Text style={styles.rowSub}>
            {t(vax.status === 'overdue' ? 'vaccines.wasDueOn' : 'vaccines.dueOn', {
              date: formatDisplay(vax.dueDate) || vax.dueDate,
            })}
          </Text>
          {pill}
          {/* Dates past RELATIVE_DAY_LIMIT_DAYS fall back to "on Dec 25" (without year),
              which duplicates "Due Dec 25, 2027" on the left and crowds the row title. */}
          {largeText && !pill && dayDiff(date, today) < RELATIVE_DAY_LIMIT_DAYS && (
            <Text style={[styles.rowWhen, { marginTop: 4 }]}>{relativeDay(date, today)}</Text>
          )}
        </View>
        {!largeText && !pill && dayDiff(date, today) < RELATIVE_DAY_LIMIT_DAYS && (
          <Text style={styles.rowWhen}>{relativeDay(date, today)}</Text>
        )}
        <View style={[styles.rowActions, largeText && styles.rowActionsLarge]}>
          <Button small variant="soft" icon="check" label={t('vaccines.done')} accessibilityLabel={t('vaccines.markDoneA11y', { name: vax.name })} onPress={() => confirmComplete(vax)} />
          <Pressable
            onPress={() => openRescheduleSheet(vax)}
            accessibilityRole="button"
            accessibilityLabel={t('vaccines.rescheduleA11y', { name: vax.name })}
            style={({ pressed }) => [styles.rescheduleBtn, pressed && { backgroundColor: ui.pressTint }]}
          >
            <MaterialCommunityIcons name="calendar-edit" size={18} color={ui.accent} />
          </Pressable>
          <DeleteButton label={t('vaccines.deleteA11y', { name: vax.name })} onPress={() => confirmDelete(vax)} size={18} />
        </View>
      </View>
    );
  };

  const renderDone = (vax, i, list) => (
    <View key={vax.id} style={[styles.doneRow, i < list.length - 1 && styles.rowDivider]}>
      <MaterialCommunityIcons name="check-circle" size={18} color={ui.success} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.doneTitle} numberOfLines={largeText ? undefined : 1}>{vax.name}</Text>
        {largeText ? (
          <Text style={styles.doneDate}>
            {formatDisplay(vax.administeredDate?.split('T')[0]) || t('vaccines.done')}
          </Text>
        ) : null}
      </View>
      {!largeText ? (
        <Text style={styles.doneDate}>
          {formatDisplay(vax.administeredDate?.split('T')[0]) || t('vaccines.done')}
        </Text>
      ) : null}
      <DeleteButton label={t('vaccines.deleteA11y', { name: vax.name })} onPress={() => confirmDelete(vax)} size={16} />
    </View>
  );

  const section = (label, list, render) =>
    list.length > 0 && (
      <>
        <Text style={[type.sectionLabel, styles.sectionLabel]}>{label}</Text>
        <Card style={styles.sectionCard}>{list.map(render)}</Card>
      </>
    );

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scroll}>
        <ScreenHeader title={t('vaccines.title')} onBack={() => navigation.goBack()} />

        {/* The pet, recognised by face and tint, and one sentence on where
            things stand — the detail is in the groups below. */}
        <View style={[styles.petCard, { backgroundColor: pair.bg }]}>
          <PetFace pet={pet} size={56} ring={false} glyph />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[styles.petName, { color: pair.fg }]} numberOfLines={1}>{pet.name}</Text>
            <Text style={styles.petSummary}>{summaryLine(t, needs, upcoming, done, today)}</Text>
          </View>
        </View>

        {hasAny ? (
          <>
            {section(t('vaccines.sections.needs'), needs, renderOpen)}
            {section(t('vaccines.sections.upcoming'), upcoming, renderOpen)}
            {section(t('vaccines.sections.done'), done, renderDone)}
            <Button
              icon="plus"
              label={t('vaccines.add')}
              onPress={openAddSheet}
              style={styles.addBtn}
            />
          </>
        ) : (
          <EmptyState
            photo={emptyPhotoFor(pet, photos.emptyKitten)}
            title={t('vaccines.empty.title')}
            body={t('vaccines.empty.body', { name: pet.name })}
            actionLabel={t('vaccines.add')}
            actionIcon="plus"
            onAction={openAddSheet}
            style={styles.empty}
          />
        )}
      </ScrollView>

      {/* Add or reschedule vaccine sheet */}
      {(() => {
        const scrollSave = largeText || (Platform.OS === 'ios' && showDatePicker);
        const saveBtn = (
          <Button
            label={editingVax ? t('vaccines.sheet.rescheduleSave') : t('vaccines.sheet.schedule')}
            onPress={handleSave}
            disabled={!form.name.trim() || !form.dueDate || isBusy('save')}
          />
        );
        return (
      <Sheet
        visible={modal}
        onClose={closeSheet}
        title={editingVax ? t('vaccines.sheet.rescheduleTitle') : t('vaccines.sheet.title')}
        style={{ maxHeight: '88%' }}
      >
        <ScrollView
          ref={sheetScrollRef}
          style={{ flexShrink: 1 }}
          contentContainerStyle={{ gap: 14 }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator
          onScrollBeginDrag={() => {
            pendingPickerScrollRef.current = false;
          }}
          onContentSizeChange={(_w, contentHeight) => {
            if (
              Platform.OS === 'ios'
              && pendingPickerScrollRef.current
              && showDatePicker
              && contentHeight !== lastScrolledHeightRef.current
            ) {
              lastScrolledHeightRef.current = contentHeight;
              sheetScrollRef.current?.scrollTo({ y: Math.max(0, dueDateBottomRef.current), animated: !reduced });
            }
          }}
        >
        <View>
          <Text style={[type.sectionLabel, styles.fieldLabel]}>{t('vaccines.sheet.name')}</Text>
          <TextField
            placeholder={t('vaccines.sheet.namePlaceholder')}
            value={form.name}
            onChangeText={(v) => setForm((f) => ({ ...f, name: v }))}
            autoFocus={!editingVax}
            accessibilityLabel={t('vaccines.sheet.name')}
          />
        </View>

        <View onLayout={(e) => { dueDateBottomRef.current = e.nativeEvent.layout.y + e.nativeEvent.layout.height; }}>
          <Text style={[type.sectionLabel, styles.fieldLabel]}>{t('vaccines.sheet.dueDate')}</Text>
          <Pressable
            style={({ pressed }) => [styles.dateBtn, pressed && { backgroundColor: ui.pressTint }]}
            onPress={openDatePicker}
            accessibilityRole="button"
            accessibilityLabel={t('vaccines.sheet.dueDateA11y', { date: form.dueDate ? formatDisplay(form.dueDate) : t('vaccines.sheet.notSet') })}
          >
            <MaterialCommunityIcons name="calendar-blank-outline" size={18} color={ui.accent} />
            <Text style={[styles.dateText, !form.dueDate && { color: ui.subtle }]}>
              {form.dueDate ? formatDisplay(form.dueDate) : t('vaccines.sheet.selectDueDate')}
            </Text>
            <MaterialCommunityIcons name="pencil-outline" size={16} color={ui.faint} />
          </Pressable>
        </View>

        {/* Inline inside the Sheet so iOS never opens a dropped sibling Modal. */}
        <DateTimePickerModal
          visible={showDatePicker}
          value={dueDateObj}
          mode="date"
          inline
          title={t('vaccines.sheet.dueDate')}
          cancelLabel={t('vaccines.picker.cancel')}
          doneLabel={t('vaccines.picker.done')}
          onConfirm={onDateConfirm}
          onCancel={onDateCancel}
          onClose={() => {
            pendingPickerScrollRef.current = false;
            setShowDatePicker(false);
          }}
        />

        {scrollSave ? saveBtn : null}
        </ScrollView>
        {!scrollSave ? saveBtn : null}
      </Sheet>
        );
      })()}

      <ConfirmDialog
        visible={!!confirm}
        title={confirm?.title}
        message={confirm?.message}
        confirmLabel={confirm?.confirmLabel}
        destructive={confirm?.destructive}
        onCancel={() => setConfirm(null)}
        onConfirm={() => { const a = confirm?.action; setConfirm(null); a?.(); }}
      />
      {notificationsPrompt}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: ui.background },
  scroll: { paddingBottom: 32 },
  petCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginHorizontal: 16,
    marginBottom: 22,
    padding: 16,
    borderRadius: radii.card,
    borderCurve: 'continuous',
  },
  petName: { ...type.cardTitle },
  petSummary: { ...type.body, color: ui.ink, marginTop: 2 },
  sectionLabel: { marginHorizontal: 24, marginBottom: 10, marginTop: 4, color: ui.subtle },
  sectionCard: { marginHorizontal: 16, marginBottom: 18 },
  rowDivider: { borderBottomWidth: 1, borderBottomColor: ui.hairline },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 12,
    paddingLeft: 18,
    paddingRight: 8,
  },
  rowLarge: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 10,
    paddingRight: 16,
  },
  rowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  rowActionsLarge: {
    flexWrap: 'wrap',
    gap: 8,
  },
  rowTitle: { ...type.rowTitle, color: ui.ink },
  rowSub: { ...type.secondary, color: ui.sub, marginTop: 1 },
  rowPill: { marginTop: 6 },
  rowWhen: { fontFamily: 'PlusJakartaSans_600SemiBold', fontSize: 12, color: ui.sub },
  rescheduleBtn: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingLeft: 18,
    paddingRight: 8,
  },
  doneTitle: {
    fontFamily: 'PlusJakartaSans_600SemiBold',
    fontSize: 13.5,
    color: ui.ink,
  },
  doneDate: { fontFamily: 'PlusJakartaSans_400Regular', fontSize: 12, color: ui.subtle },
  addBtn: { marginHorizontal: 16, marginTop: 4 },
  empty: { paddingHorizontal: 24, paddingTop: 12 },
  fieldLabel: { color: ui.subtle, marginBottom: 8 },
  dateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1.5,
    borderColor: ui.inputBorder,
    backgroundColor: ui.background,
    borderRadius: radii.control,
    paddingVertical: 13,
    paddingHorizontal: 14,
    minHeight: 48,
  },
  dateText: {
    flex: 1,
    fontFamily: 'PlusJakartaSans_600SemiBold',
    fontSize: 14,
    color: ui.ink,
  },
});
