import React, { useRef, useState } from 'react';
import {
  View, Text, TextInput, Pressable, StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useData } from '../../context/DataContext';
import { usePetRecords } from '../../hooks/usePetRecords';
import { useAuth } from '../../context/AuthContext';
import { pickAndUploadImage } from '../../services/imagePicker';
import { resolveAsset } from '../../config';
import { useLocale, useTranslation } from '../../i18n';
import { breedLabel, breedValue, isPetOwner } from '../../utils/pets';
import { dayKey, fmtFull, parseDay } from '../../utils/dates';
import { formatDecimal, parseDecimal } from '../../utils/numbers';
import { ui, radii, type, PET_COLOR_PAIRS, petPair } from '../../theme';
import { AppImage, Button, ConfirmDialog, Toggle, showToast, ScreenHeader, FormScrollView } from '../../components';
import DateTimePickerModal from '../../components/DateTimePickerModal';

// Edit pet: name, type, breed, identity color and photo. Deleting the pet
// lives here — behind a danger zone + ConfirmDialog — never on the browse path.
// Only the owner can delete (the API answers co-owners with 403), so a
// co-owner gets "Leave this pet" there instead (CHW-229).

// Labels come from i18n (`pets.types.*`); the ids are what gets stored.
const PET_TYPES = [
  { id: 'dog', icon: 'dog' },
  { id: 'cat', icon: 'cat' },
  { id: 'bird', icon: 'bird' },
  { id: 'rabbit', icon: 'rabbit' },
  { id: 'other', icon: 'paw' },
];

const GENDERS = [
  { id: 'male', icon: 'gender-male' },
  { id: 'female', icon: 'gender-female' },
];

const isoDay = (value) => (value ? String(value).split('T')[0] : '');

// i18n key for a theme color pair's name ('Sky blue' -> 'skyBlue').
const colorKey = (name) => name.replace(/ (\w)/g, (_, c) => c.toUpperCase()).replace(/^\w/, (c) => c.toLowerCase());

// Stands in for the pet name in the preview sentence (see previewBefore).
const NAME_MARK = '\u0000';

const petFg = (bg) => petPair(bg).fg;

export default function EditPetScreen({ navigation, route }) {
  useLocale();
  const { t } = useTranslation();
  // Kept above the keyboard by FormScrollView (CHW-154).
  const saveRef = useRef(null);
  const { petId } = route.params;
  const { updatePet, deletePet, leavePet } = useData();
  const pets = usePetRecords();
  const { user } = useAuth();
  const pet = pets.find((p) => p.id === petId);
  const isOwner = isPetOwner(pet, user);

  const initialWeightNum = pet?.weight != null && pet.weight !== '' ? parseDecimal(pet.weight) : null;
  const initialWeight = initialWeightNum != null && Number.isFinite(initialWeightNum)
    ? formatDecimal(initialWeightNum, { min: 0, max: 2 })
    : '';
  const [form, setForm] = useState({
    name: pet?.name || '',
    type: pet?.type || 'dog',
    // A suggested breed shows in the app language; breedValue stores it back in English.
    breed: breedLabel(pet?.breed),
    birthday: isoDay(pet?.birthday),
    adoptedOn: isoDay(pet?.adoptedOn),
    weight: initialWeight,
    weightUnit: pet?.weightUnit || 'kg',
    gender: pet?.gender || null,
    microchipped: !!pet?.microchipped,
    color: petPair(pet?.color).bg,
    avatarUrl: pet?.avatarUrl || null,
  });
  const [datePickerField, setDatePickerField] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDanger, setConfirmDanger] = useState(false);
  // Local uri of a picked photo whose upload failed — keep showing the chosen
  // image (never saved as avatarUrl) so the user can just tap again to retry.
  const [localPreview, setLocalPreview] = useState(null);

  const set = (key, val) => setForm((f) => ({ ...f, [key]: val }));

  if (!pet) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
          <Text style={[type.body, { color: ui.sub }]}>{t('editPet.notFound')}</Text>
        </View>
      </SafeAreaView>
    );
  }

  const formatDate = (iso) => (iso ? fmtFull(parseDay(iso)) : null);
  const pickerValue = datePickerField && form[datePickerField]
    ? parseDay(form[datePickerField])
    : new Date();

  const onDateConfirm = (selectedDate) => {
    const field = datePickerField;
    if (!field || !selectedDate) return;
    const iso = dayKey(selectedDate);
    if (iso) set(field, iso);
  };

  const pickAvatar = async () => {
    setUploading(true);
    const res = await pickAndUploadImage({ aspect: [1, 1] });
    setUploading(false);
    if (res.url) { set('avatarUrl', res.url); setLocalPreview(null); }
    else if (res.error === 'permission') showToast(t('editPet.photoPermission'));
    else if (res.error) {
      if (res.uri) setLocalPreview(res.uri);
      showToast(t('editPet.uploadFailed'));
    }
  };

  const handleSave = async () => {
    if (!form.name.trim()) {
      showToast(t('editPet.nameRequired'));
      return;
    }
    const trimmedWeight = form.weight.trim();
    if (trimmedWeight !== '' && !(parseDecimal(trimmedWeight) > 0)) {
      showToast(t('editPet.invalidWeight'));
      return;
    }
    setSaving(true);
    try {
      const updates = {
        name: form.name.trim(),
        type: form.type,
        breed: breedValue(form.breed),
        birthday: form.birthday || null,
        adoptedOn: form.adoptedOn || null,
        weightUnit: form.weightUnit,
        gender: form.gender || null,
        microchipped: form.microchipped,
        color: form.color,
        avatarUrl: form.avatarUrl,
      };
      // Only send weight when numerically changed so saving name/breed (or
      // switching language while this screen stays mounted) never creates a
      // duplicate server-side weight log entry.
      const weightChanged = trimmedWeight === ''
        ? initialWeightNum !== null
        : initialWeightNum === null || parseDecimal(trimmedWeight) !== initialWeightNum;
      if (weightChanged) {
        updates.weight = trimmedWeight;
      }
      const saved = await updatePet(petId, updates);
      if (!saved) {
        showToast(t('editPet.saveFailed'));
        return;
      }
      showToast(t('editPet.saved'));
      navigation.goBack();
    } finally {
      setSaving(false);
    }
  };

  // The preview sentence wraps the (bold) pet name: split the translation
  // around a marker so each language keeps its own word order.
  const [previewBefore, previewAfter = ''] = t('editPet.preview', { name: NAME_MARK }).split(NAME_MARK);

  // The owner removes the pet; a co-owner can't (the API answers 403), so
  // their way out is leaving it, the same action as the profile's ••• menu.
  // Either way: navigate away first so the pet vanishing from state can't
  // flash a "Pet not found" frame; the request then completes in the
  // background, and a failure says so in a toast.
  const dangerAction = isOwner
    ? {
        hint: t('editPet.dangerHint', { name: pet.name }),
        icon: 'delete-outline',
        label: t('editPet.remove', { name: pet.name }),
        title: t('editPet.confirmTitle', { name: pet.name }),
        message: t('editPet.confirmMessage'),
        confirmLabel: t('editPet.confirmLabel'),
        run: () => {
          const name = pet.name;
          deletePet(petId).then((ok) =>
            showToast(ok ? t('editPet.removed', { name }) : t('editPet.removeFailed', { name })));
        },
      }
    : {
        hint: t('editPet.coOwnerHint', { name: pet.name }),
        icon: 'exit-to-app',
        label: t('petProfile.menu.leave'),
        title: t('petProfile.confirm.leaveTitle'),
        message: t('petProfile.confirm.leaveMessage', { name: pet.name }),
        confirmLabel: t('petProfile.confirm.leave'),
        run: () => {
          const name = pet.name;
          leavePet(petId).then((ok) => {
            if (!ok) showToast(t('petProfile.toast.leaveFailed', { name }));
          });
        },
      };

  const handleDangerConfirm = () => {
    setConfirmDanger(false);
    navigation.popToTop();
    dangerAction.run();
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <FormScrollView contentContainerStyle={styles.scroll} keepVisible={saveRef}>
        {/* Header */}
        <ScreenHeader title={t('editPet.title', { name: pet.name })} onBack={() => navigation.goBack()} flush style={{ paddingBottom: 20 }} />

        {/* Photo */}
        <View style={styles.avatarArea}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={uploading ? t('editPet.uploadingA11y') : t('editPet.changePhotoA11y', { name: pet.name })}
            accessibilityState={{ busy: uploading }}
            onPress={pickAvatar}
            disabled={uploading}
            style={styles.avatarTap}
          >
            <View style={[styles.avatar, { backgroundColor: form.color }]}>
              {uploading ? (
                <ActivityIndicator color={petFg(form.color)} />
              ) : localPreview ? (
                <AppImage source={{ uri: localPreview }} style={styles.avatarImg} contentFit="cover" />
              ) : form.avatarUrl ? (
                <AppImage source={{ uri: resolveAsset(form.avatarUrl) }} style={styles.avatarImg} contentFit="cover" />
              ) : (
                <Text style={[styles.avatarInitial, { color: petFg(form.color) }]} maxFontSizeMultiplier={1.2}>
                  {(form.name || pet.name)[0]}
                </Text>
              )}
            </View>
            <View style={styles.cameraBadge}>
              <MaterialCommunityIcons name="camera" size={14} color="#fff" />
            </View>
          </Pressable>
          <Text style={styles.avatarHint}>{form.avatarUrl ? t('editPet.tapToChange') : t('editPet.tapToAdd')}</Text>
          {(form.avatarUrl || localPreview) ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => { set('avatarUrl', null); setLocalPreview(null); }}
              hitSlop={8}
              style={({ pressed }) => [styles.removePhotoBtn, pressed && { opacity: 0.7 }]}
            >
              <Text style={styles.removePhotoText}>{t('editPet.removePhoto')}</Text>
            </Pressable>
          ) : null}
        </View>

        {/* Name */}
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>{t('editPet.name')}</Text>
          <TextInput
            style={styles.input}
            placeholder={t('editPet.namePlaceholder')}
            placeholderTextColor={ui.placeholder}
            accessibilityLabel={t('editPet.name')}
            value={form.name}
            onChangeText={(v) => set('name', v)}
          />
        </View>

        {/* Type */}
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>{t('editPet.type')}</Text>
          <View style={styles.chipWrap}>
            {PET_TYPES.map((pt) => {
              const on = form.type === pt.id;
              return (
                <Pressable
                  key={pt.id}
                  style={[styles.typeChip, on && styles.typeChipOn]}
                  onPress={() => set('type', pt.id)}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                >
                  <MaterialCommunityIcons name={pt.icon} size={16} color={on ? ui.background : ui.ink} />
                  <Text style={[styles.typeChipText, on && { color: ui.background }]}>{t(`pets.types.${pt.id}`)}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Breed */}
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>{t('editPet.breed')}</Text>
          <TextInput
            style={styles.input}
            placeholder={t('editPet.breedPlaceholder')}
            placeholderTextColor={ui.placeholder}
            accessibilityLabel={t('editPet.breed')}
            value={form.breed}
            onChangeText={(v) => set('breed', v)}
          />
        </View>

        {/* Birthday & Gotcha day */}
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>{t('addPet.birthday')}</Text>
          <View style={styles.dateRow}>
            <Pressable
              style={({ pressed }) => [styles.dateBtn, pressed && { backgroundColor: ui.pressTint }]}
              onPress={() => setDatePickerField('birthday')}
              accessibilityRole="button"
              accessibilityLabel={t('addPet.birthdayA11y', { value: form.birthday ? formatDate(form.birthday) : t('addPet.notSet') })}
            >
              <MaterialCommunityIcons name="cake-variant-outline" size={17} color={ui.accent} />
              <Text style={[styles.dateBtnText, !form.birthday && { color: ui.subtle }]} numberOfLines={1}>
                {form.birthday ? formatDate(form.birthday) : t('addPet.selectDate')}
              </Text>
            </Pressable>
            {form.birthday ? (
              <Pressable
                style={({ pressed }) => [styles.clearDateBtn, pressed && { backgroundColor: ui.pressTint }]}
                onPress={() => set('birthday', '')}
                accessibilityRole="button"
                accessibilityLabel={t('editPet.clearDateA11y', { field: t('addPet.birthday') })}
                hitSlop={6}
              >
                <MaterialCommunityIcons name="close" size={18} color={ui.sub} />
              </Pressable>
            ) : null}
          </View>
        </View>

        <View style={styles.field}>
          <Text style={styles.fieldLabel}>{t('addPet.gotchaDay')}</Text>
          <View style={styles.dateRow}>
            <Pressable
              style={({ pressed }) => [styles.dateBtn, pressed && { backgroundColor: ui.pressTint }]}
              onPress={() => setDatePickerField('adoptedOn')}
              accessibilityRole="button"
              accessibilityLabel={t('addPet.gotchaDayA11y', { value: form.adoptedOn ? formatDate(form.adoptedOn) : t('addPet.notSet') })}
            >
              <MaterialCommunityIcons name="heart-outline" size={17} color={ui.accent} />
              <Text style={[styles.dateBtnText, !form.adoptedOn && { color: ui.subtle }]} numberOfLines={1}>
                {form.adoptedOn ? formatDate(form.adoptedOn) : t('addPet.gotchaDayPlaceholder')}
              </Text>
            </Pressable>
            {form.adoptedOn ? (
              <Pressable
                style={({ pressed }) => [styles.clearDateBtn, pressed && { backgroundColor: ui.pressTint }]}
                onPress={() => set('adoptedOn', '')}
                accessibilityRole="button"
                accessibilityLabel={t('editPet.clearDateA11y', { field: t('addPet.gotchaDay') })}
                hitSlop={6}
              >
                <MaterialCommunityIcons name="close" size={18} color={ui.sub} />
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Weight & unit */}
        <View style={styles.row2}>
          <View style={[styles.field, { flex: 2 }]}>
            <Text style={styles.fieldLabel}>{t('addPet.weight')}</Text>
            <TextInput
              style={styles.input}
              placeholder={t('addPet.weightPlaceholder')}
              placeholderTextColor={ui.placeholder}
              value={form.weight}
              onChangeText={(v) => set('weight', v)}
              keyboardType="decimal-pad"
              accessibilityLabel={t('addPet.weightA11y', { unit: form.weightUnit })}
            />
          </View>
          <View style={[styles.field, { flex: 1 }]}>
            <Text style={styles.fieldLabel}>{t('addPet.unit')}</Text>
            <Pressable
              style={({ pressed }) => [styles.unitBtn, pressed && { backgroundColor: ui.pressTint }]}
              onPress={() => set('weightUnit', form.weightUnit === 'kg' ? 'lbs' : 'kg')}
              accessibilityRole="button"
              accessibilityLabel={t('addPet.unitA11y', { unit: form.weightUnit })}
            >
              <Text style={styles.unitText}>{form.weightUnit}</Text>
              <MaterialCommunityIcons name="swap-horizontal" size={15} color={ui.accent} />
            </Pressable>
          </View>
        </View>

        {/* Gender */}
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>{t('addPet.gender')}</Text>
          <View style={styles.genderRow}>
            {GENDERS.map((g) => {
              const on = form.gender === g.id;
              return (
                <Pressable
                  key={g.id}
                  style={[styles.genderChip, on && styles.typeChipOn]}
                  onPress={() => set('gender', on ? null : g.id)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                >
                  <MaterialCommunityIcons name={g.icon} size={16} color={on ? ui.background : ui.ink} />
                  <Text style={[styles.typeChipText, on && { color: ui.background }]}>{t(`pets.genders.${g.id}`)}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Microchipped */}
        <View style={styles.switchRow}>
          <View style={styles.switchInfo}>
            <View style={styles.switchIcon}>
              <MaterialCommunityIcons name="chip" size={18} color={ui.accent} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.switchLabel}>{t('addPet.microchipped')}</Text>
              <Text style={styles.switchSub}>{t('addPet.microchippedQuestion')}</Text>
            </View>
          </View>
          <Toggle
            value={form.microchipped}
            onValueChange={(v) => set('microchipped', v)}
            accessibilityLabel={t('addPet.microchipped')}
          />
        </View>

        {/* Profile color */}
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>{t('editPet.profileColor')}</Text>
          <View style={styles.swatchRow}>
            {PET_COLOR_PAIRS.map((c) => {
              const on = form.color === c.bg;
              return (
                <Pressable
                  key={c.bg}
                  style={[styles.swatchRing, on && { borderColor: ui.accent }]}
                  onPress={() => set('color', c.bg)}
                  accessibilityRole="radio"
                  accessibilityLabel={t('pets.colorA11y', { color: t(`pets.colors.${colorKey(c.name)}`, { defaultValue: c.name }) })}
                  accessibilityState={{ checked: on }}
                >
                  <View style={[styles.swatch, { backgroundColor: c.bg }]}>
                    {on && <MaterialCommunityIcons name="check" size={18} color={c.fg} />}
                  </View>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Preview */}
        <View style={styles.previewCard}>
          <View style={[styles.previewAvatar, { backgroundColor: form.color }]}>
            {form.avatarUrl ? (
              <AppImage source={{ uri: resolveAsset(form.avatarUrl) }} style={styles.avatarImg} contentFit="cover" />
            ) : (
              <Text style={[styles.previewInitial, { color: petFg(form.color) }]} maxFontSizeMultiplier={1.2}>
                {(form.name || pet.name)[0]}
              </Text>
            )}
          </View>
          <Text style={styles.previewText}>
            {previewBefore}<Text style={styles.previewName}>{form.name.trim() || pet.name}</Text>{previewAfter}
          </Text>
        </View>

        <View ref={saveRef} collapsable={false}>
          <Button
            label={saving ? t('editPet.saving') : t('editPet.saveChanges')}
            onPress={handleSave}
            disabled={saving || uploading}
          />
        </View>

        {/* Danger zone: Remove for the owner, Leave for a co-owner. */}
        <View style={styles.dangerZone}>
          <Text style={styles.dangerLabel}>{t('editPet.dangerZone')}</Text>
          <Text style={styles.dangerHint}>{dangerAction.hint}</Text>
          <Pressable accessibilityRole="button"
            style={({ pressed }) => [styles.removeBtn, pressed && { backgroundColor: ui.dangerPressTint }]}
            onPress={() => setConfirmDanger(true)}
          >
            <MaterialCommunityIcons name={dangerAction.icon} size={17} color={ui.danger} />
            <Text style={styles.removeBtnText}>{dangerAction.label}</Text>
          </Pressable>
        </View>
      </FormScrollView>

      <ConfirmDialog
        visible={confirmDanger}
        title={dangerAction.title}
        message={dangerAction.message}
        confirmLabel={dangerAction.confirmLabel}
        destructive
        onConfirm={handleDangerConfirm}
        onCancel={() => setConfirmDanger(false)}
      />

      <DateTimePickerModal
        visible={!!datePickerField}
        value={pickerValue}
        mode="date"
        title={datePickerField === 'adoptedOn' ? t('addPet.gotchaDay') : t('addPet.birthday')}
        cancelLabel={t('addPet.cancel')}
        doneLabel={t('addPet.done')}
        maximumDate={new Date()}
        onConfirm={onDateConfirm}
        onClose={() => setDatePickerField(null)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: ui.background },
  scroll: { paddingHorizontal: 24, paddingTop: 12, paddingBottom: 32 },
  // The scroll already pads the sides and top.
  avatarArea: { alignItems: 'center', marginBottom: 20 },
  avatarTap: { position: 'relative' },
  avatar: {
    width: 84,
    height: 84,
    borderRadius: 42,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarImg: { width: '100%', height: '100%' },
  avatarInitial: { fontFamily: 'PlusJakartaSans_800ExtraBold', fontSize: 34 },
  cameraBadge: {
    position: 'absolute',
    bottom: -2,
    right: -2,
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: ui.accent,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
    borderColor: ui.background,
  },
  avatarHint: { fontFamily: 'PlusJakartaSans_400Regular', fontSize: 12, color: ui.subtle, marginTop: 10 },
  removePhotoBtn: { marginTop: 6, paddingVertical: 6, paddingHorizontal: 10 },
  removePhotoText: { fontFamily: 'PlusJakartaSans_600SemiBold', fontSize: 12.5, color: ui.danger },
  field: { marginBottom: 20 },
  row2: { flexDirection: 'row', gap: 12 },
  dateRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dateBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1.5,
    borderColor: ui.inputBorder,
    backgroundColor: ui.surface,
    borderRadius: radii.control,
    paddingHorizontal: 14,
    minHeight: 48,
  },
  dateBtnText: {
    flex: 1,
    fontFamily: 'PlusJakartaSans_500Medium',
    fontSize: 14,
    color: ui.ink,
  },
  clearDateBtn: {
    width: 44,
    height: 44,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: ui.controlBorder,
    backgroundColor: ui.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderWidth: 1.5,
    borderColor: ui.controlBorder,
    backgroundColor: ui.surface,
    borderRadius: radii.control,
    minHeight: 48,
  },
  unitText: { fontFamily: 'PlusJakartaSans_700Bold', fontSize: 14, color: ui.ink },
  genderRow: { flexDirection: 'row', gap: 10 },
  genderChip: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 44,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: ui.controlBorder,
    backgroundColor: ui.surface,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    backgroundColor: ui.surface,
    borderWidth: 1,
    borderColor: ui.border,
    borderRadius: 16,
    borderCurve: 'continuous',
    padding: 14,
    marginBottom: 20,
  },
  switchInfo: { flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 },
  switchIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: ui.accentTint,
    alignItems: 'center',
    justifyContent: 'center',
  },
  switchLabel: { fontFamily: 'PlusJakartaSans_700Bold', fontSize: 14, color: ui.ink },
  switchSub: { fontFamily: 'PlusJakartaSans_400Regular', fontSize: 12, color: ui.sub, marginTop: 1 },
  fieldLabel: { ...type.sectionLabel, color: ui.subtle, marginBottom: 8 },
  input: {
    borderWidth: 1.5,
    borderColor: ui.inputBorder,
    backgroundColor: ui.surface,
    borderRadius: radii.control,
    padding: 14,
    fontFamily: 'PlusJakartaSans_500Medium',
    fontSize: 14,
    color: ui.ink,
  },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  typeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 9,
    paddingHorizontal: 16,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: ui.controlBorder,
    backgroundColor: ui.surface,
  },
  typeChipOn: { backgroundColor: ui.ink, borderColor: ui.ink },
  typeChipText: { fontFamily: 'PlusJakartaSans_600SemiBold', fontSize: 13, color: ui.ink },
  swatchRow: { flexDirection: 'row', gap: 12 },
  swatchRing: {
    borderWidth: 2,
    borderColor: 'transparent',
    borderRadius: 26,
    padding: 2,
  },
  swatch: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: ui.surface,
    borderWidth: 1,
    borderColor: ui.border,
    borderRadius: 16,
    borderCurve: 'continuous',
    padding: 14,
    marginBottom: 20,
  },
  previewAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  previewInitial: { fontFamily: 'PlusJakartaSans_800ExtraBold', fontSize: 18 },
  previewText: {
    flex: 1,
    fontFamily: 'PlusJakartaSans_400Regular',
    fontSize: 12.5,
    lineHeight: 18,
    color: ui.sub,
  },
  previewName: { fontFamily: 'PlusJakartaSans_700Bold', color: ui.ink },
  dangerZone: {
    marginTop: 28,
    borderWidth: 1,
    borderColor: '#f1d7d4',
    borderRadius: 16,
    borderCurve: 'continuous',
    padding: 16,
    gap: 10,
  },
  dangerLabel: {
    fontFamily: 'PlusJakartaSans_800ExtraBold',
    fontSize: 12,
    letterSpacing: 1.2,
    textTransform: 'uppercase',
    color: ui.danger,
  },
  dangerHint: { fontFamily: 'PlusJakartaSans_400Regular', fontSize: 12.5, lineHeight: 18, color: ui.sub },
  removeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 13,
    borderRadius: 12,
    borderCurve: 'continuous',
    backgroundColor: ui.surface,
    borderWidth: 1.5,
    borderColor: '#f1d7d4',
  },
  removeBtnText: { fontFamily: 'PlusJakartaSans_700Bold', fontSize: 13.5, color: ui.danger },
});
