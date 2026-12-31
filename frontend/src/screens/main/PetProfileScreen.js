import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View, Text, Pressable,
  TextInput, Platform, KeyboardAvoidingView, useWindowDimensions,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  Extrapolation, FadeOut, interpolate,
  useAnimatedScrollHandler, useAnimatedStyle, useSharedValue,
} from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useData } from '../../context/DataContext';
import { usePetRecords } from '../../hooks/usePetRecords';
import { useAuth } from '../../context/AuthContext';
import { breedLabel, petPhoto, isPetOwner } from '../../utils/pets';
import { dosesPerDay, dosesTakenOn } from '../../utils/doses';
import { convertWeight, weightInsight } from '../../utils/weight';
import { medicationStreak, medicationStreakLabel, dayKey } from '../../utils/streaks';
import { fmtFull, fmtShort, fmtTime, parseDay } from '../../utils/dates';
import { useLocale, useTranslation } from '../../i18n';
import { useGamificationSummary, milestoneLabel } from '../../hooks/useGamification';
import { useRefetchOnFocus } from '../../hooks/useRefetchOnFocus';
import { useToday } from '../../hooks/useToday';
import { useInFlight } from '../../hooks/useInFlight';
import { useCompletedPulse } from '../../hooks/useCompletedPulse';
import { useNotificationsPrompt } from '../../hooks/useNotificationsPrompt';
import { useMyLostReportsQuery } from '../../hooks/useLostPets';
import { formatDecimal, parseDecimal, pluralCount } from '../../utils/numbers';
import { track } from '../../services/analytics';
import { ui, type, motion, petPair, scrim } from '../../theme';
import {
  AppImage, Card, ListRow, StatusPill, Chip, SegmentedControl, StepProgress,
  Button, Sheet, ConfirmDialog, MilestoneRow, FadeInView, WeightRuler, showToast, speciesIcon, petHealthStatus,
} from '../../components';
import { petProfileStyles as styles } from './petProfile/petProfileStyles';
import { formatWeightValue } from '../../components/WeightRuler';
import WeightSparkline from './petProfile/WeightSparkline';
import { MedicationRow, ActivityRow, IconChip, AddRow } from './petProfile/ProfileRowParts';
import VetShareSheet from './petProfile/VetShareSheet';
import CareNotesPanel from './petProfile/CareNotesPanel';
import CareTeamSheet from './petProfile/CareTeamSheet';

// "Lively & Light" profile: a full-bleed photo hero (or the pet's identity
// tint + species glyph when there's no photo — never stock imagery), then a
// cream sheet with Today's care first and four summary tiles that open the
// detail (progressive disclosure). Destructive and rarely-used actions live
// in the ••• menu. Every data action from the old screen is preserved —
// weight add/delete, medications, foods, activities, expenses, sharing
// (co-owners, vet links, caretaker handoff), lost-pet reporting.

// Motion builders live at module scope — rebuilt-in-render builders cost
// every re-render.
const ROW_OUT = FadeOut.duration(150);
// No `layout` transition on rows (CHW-236): on Android a row's layout
// animation could stall mid-way when a row was inserted while its Card grew,
// leaving two rows drawn on top of each other until the screen remounted.
// Rows still fade out on delete; the others simply settle into place.

// Every string on this screen comes from i18n (src/i18n/*.json,
// `petProfile.*`, plus `pets.types` / `pets.genders`); pet names, med names,
// notes and other user-entered data are interpolated as typed. Labels below
// are i18n keys; the ids are what the API stores.
const EXPENSE_CATEGORIES = [
  { id: 'vet', icon: 'medical-bag' },
  { id: 'food', icon: 'food-drumstick' },
  { id: 'grooming', icon: 'content-cut' },
  { id: 'medication', icon: 'pill' },
  { id: 'supplies', icon: 'package-variant' },
  { id: 'insurance', icon: 'shield-check' },
  { id: 'other', icon: 'tag-outline' },
];
const catMeta = (id) => EXPENSE_CATEGORIES.find((c) => c.id === id) || EXPENSE_CATEGORIES[EXPENSE_CATEGORIES.length - 1];

const SEGMENT_IDS = ['overview', 'health', 'notes'];

// Medication frequency ids -> i18n keys under petProfile.frequency.
const freqKey = (f) => (f === 'as_needed' ? 'asNeeded' : f);

// Pet type and gender are free text server-side: an unknown one is the
// owner's own words, shown as stored (capitalised), never translated.
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');

// '' for a missing date (callers supply their own fallback text).
const shortDate = (iso) => (iso ? fmtShort(parseDay(iso)) : '');
const fullDate = (iso) => (iso ? fmtFull(parseDay(iso)) : '');

const HERO_HEIGHT = 400;

// `key` is under petProfile.vaxStatus.
const vaxPill = (v) => (v.status === 'overdue'
  ? { status: 'overdue', key: 'overdue' }
  : v.status === 'due_soon'
    ? { status: 'due', key: 'dueSoon' }
    : { status: 'ok', key: 'scheduled' });

// Stable fallback so the weight memos don't recompute for pets with no entries.
const NO_WEIGHTS = [];

// Sheet.js keeps its native <Modal> mounted for motion.duration.sheet + 50ms
// (350ms) while closing; wait past that before opening a second iOS <Modal>.
const SHEET_SWITCH_DELAY_MS = 400;

export default function PetProfileScreen(props) {
  // Keying by petId resets all local drafts and child panels (CareNotesPanel,
  // VetShareSheet, CareTeamSheet) when switching pets in place on the Pets tab.
  return <PetProfileScreenBody key={String(props.route?.params?.petId ?? '')} {...props} />;
}

function PetProfileScreenBody({ navigation, route }) {
  // Re-render dates and times when the app language changes: this screen
  // can stay mounted under another tab while the language is switched.
  const locale = useLocale();
  const { t } = useTranslation();
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= 1.3;
  const { petId, initialSegment, openSheet, openNonce } = route.params;
  const {
    medDoseDays, medDoseCounts, addFavoriteFood, removeFavoriteFood, addActivity,
    addMedication, deleteMedication, logMedicationDose, reportPetLost, resolveLostPet,
    addWeight, deleteWeight, addExpense, deleteExpense,
    getPetShare, invitePetMember, cancelPetInvite, removePetMember, leavePet,
    createShareLink, revokeShareLinks,
    getCareProfile, saveCareProfile, createCareLink, revokeCareLinks, takeFailureNote,
  } = useData();
  const pets = usePetRecords();
  const { user } = useAuth();
  const pet = pets.find((p) => p.id === petId);
  // Until my reports load, whether the pet is lost is unknown: the menu
  // offers neither "report lost" nor "mark found" rather than the wrong one.
  // A co-owner's report changes it from another phone: re-read on focus.
  const { data: myReports, refetch: refetchMyReports } = useMyLostReportsQuery();
  useRefetchOnFocus(refetchMyReports);
  const activeReport = myReports?.find((r) => r.petId === petId && r.status === 'active');
  const isOwner = isPetOwner(pet, user);

  const [segment, setSegment] = useState(() =>
    SEGMENT_IDS.includes(initialSegment) ? initialSegment : 'overview',
  );
  const insets = useSafeAreaInsets();
  // A scheduled medication sets up dose reminders: the moment to offer
  // notifications (CHW-230).
  const { maybeAsk, prompt: notificationsPrompt } = useNotificationsPrompt();

  // This pet's weekly care streak + earned milestones (nightly-computed).
  const { data: gamification, refetch: refetchGamification, isStale: gamificationStale } = useGamificationSummary();
  useRefetchOnFocus(refetchGamification, { isStale: gamificationStale });
  const careStreak = (gamification?.streaks || []).find((s) => s.pet_id === petId);
  const petMilestones = (gamification?.milestones || [])
    .filter((m) => m.pet_id === petId && milestoneLabel(m.key))
    .sort((a, b) => (b.earned_at || '').localeCompare(a.earned_at || ''));

  // Streak visibility, bucketed — never exact counts or med names (no PII).
  useEffect(() => {
    if (segment !== 'health' || !pet) return;
    const best = Math.max(0, ...(pet.medications || []).map(
      (m) => medicationStreak(medDoseDays?.[m.id], m)?.current || 0,
    ));
    if (best > 0) {
      const bucket = best <= 3 ? '1-3' : best <= 7 ? '4-7' : best <= 30 ? '8-30' : '30+';
      track('med_streak_viewed', { streak_bucket: bucket });
    }
  }, [segment]);

  const [foodSheet, setFoodSheet] = useState(false);
  const [activitySheet, setActivitySheet] = useState(false);
  const [medSheet, setMedSheet] = useState(false);
  const [lostSheet, setLostSheet] = useState(false);
  const [weightSheet, setWeightSheet] = useState(false);
  const [expenseSheet, setExpenseSheet] = useState(false);
  const [teamSheet, setTeamSheet] = useState(false);
  const [vetSheet, setVetSheet] = useState(false);
  const [menuSheet, setMenuSheet] = useState(false);

  // Honor deep-link intents from Health Hub ("Add record -> Medication / Weight").
  useEffect(() => {
    if (openSheet === 'medication') {
      setSegment('health');
      const timer = setTimeout(() => setMedSheet(true), SHEET_SWITCH_DELAY_MS);
      return () => clearTimeout(timer);
    }
    if (openSheet === 'weight') {
      setSegment('overview');
      const timer = setTimeout(() => setWeightSheet(true), SHEET_SWITCH_DELAY_MS);
      return () => clearTimeout(timer);
    }
    if (SEGMENT_IDS.includes(initialSegment)) {
      setSegment(initialSegment);
    }
    return undefined;
  }, [petId, initialSegment, openSheet, openNonce]);

  const [newFood, setNewFood] = useState('');
  const [newActivity, setNewActivity] = useState({ name: '', duration: '', timeOfDay: 'morning', icon: 'run' });
  const [newMed, setNewMed] = useState({ name: '', dosage: '', frequency: 'daily', times: ['08:00'], notes: '' });
  const [lostForm, setLostForm] = useState({ lastSeenLocation: '', description: '', contactPhone: '' });
  const [newWeight, setNewWeight] = useState({ value: '' });
  const [weightScrubbing, setWeightScrubbing] = useState(false);
  const [newExpense, setNewExpense] = useState({ category: 'vet', amount: '', notes: '' });
  const [share, setShare] = useState(null); // { owner, members, invites }
  const [shareStatus, setShareStatus] = useState('loading'); // 'loading' | 'loaded' | 'error'
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteError, setInviteError] = useState(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [photoError, setPhotoError] = useState(false);
  const [heroTextHeight, setHeroTextHeight] = useState(0);
  const menuTimerRef = useRef(null);

  // Screen-level confirm (for actions triggered outside any sheet). Sheets
  // render their own nested ConfirmDialog so iOS doesn't drop the modal.
  const [confirm, setConfirm] = useState(null);
  const [teamConfirm, setTeamConfirm] = useState(null);
  // "Today" rolls over at midnight / on refocus (the profile can stay open in
  // the stack), and doses in flight (see handleLogDose) — both declared above
  // the early return.
  const today = useToday();
  // Status-bar backdrop: once the photo hero scrolls away, content would slide
  // under the clock and icons — fade in a cream strip behind the status bar
  // (UI-thread scroll handler, no re-render per frame).
  const scrollY = useSharedValue(0);
  const heroHeight = useSharedValue(HERO_HEIGHT);
  const onScroll = useAnimatedScrollHandler((e) => {
    scrollY.value = e.contentOffset.y;
  });
  const hasHeroPhoto = !photoError && !!(pet && petPhoto(pet));
  const statusBackdropStyle = useAnimatedStyle(() => {
    const h = heroHeight.value;
    const fadeStart = hasHeroPhoto ? h - 130 : h - 72;
    return {
      opacity: interpolate(scrollY.value, [fadeStart, h - 28], [0, 1], Extrapolation.CLAMP),
    };
  }, [hasHeroPhoto]);
  const { run, isBusy } = useInFlight();
  const { flash: flashDone, isCompleted: isDone } = useCompletedPulse();
  const askConfirm = (cfg) => setConfirm(cfg);

  // Pre-seed the Log weight sheet with the pet's latest weight when opened so
  // logging an unchanged weight or a ±0.1 nudge works right away.
  const latestWeightSeed = useMemo(() => {
    const entries = pet?.weights || [];
    if (!entries.length) return null;
    const unit = pet?.weightUnit || 'kg';
    const sorted = [...entries].sort((a, b) => (a.loggedAt || '').localeCompare(b.loggedAt || ''));
    const last = sorted[sorted.length - 1];
    const v = convertWeight(last.weight, last.unit, unit);
    return Number.isFinite(v) && v > 0 ? v : null;
  }, [pet?.weights, pet?.weightUnit]);

  // Re-seed ONLY when the sheet opens (false -> true) or when the pet's weight
  // unit changes while open, so a background reload never clobbers what the user
  // is typing, and the sheet never shrinks or clears mid-exit.
  const petWeightUnit = pet?.weightUnit || 'kg';
  const latestWeightSeedRef = useRef(latestWeightSeed);
  latestWeightSeedRef.current = latestWeightSeed;
  const prevWeightOpenRef = useRef(false);
  const prevWeightUnitRef = useRef(petWeightUnit);
  useEffect(() => {
    const justOpened = weightSheet && !prevWeightOpenRef.current;
    const unitChanged = prevWeightUnitRef.current !== petWeightUnit;
    prevWeightOpenRef.current = weightSheet;
    prevWeightUnitRef.current = petWeightUnit;
    if (justOpened || (weightSheet && unitChanged)) {
      setWeightScrubbing(false);
      const seed = latestWeightSeedRef.current;
      setNewWeight({ value: seed !== null ? formatWeightValue(seed) : '' });
    } else if (!weightSheet) {
      setWeightScrubbing(false);
    }
  }, [weightSheet, petWeightUnit]);

  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);

  const loadShare = useCallback(async () => {
    setShareStatus('loading');
    try {
      const data = await getPetShare(petId);
      if (!mountedRef.current) return;
      if (data) {
        setShare(data);
        setShareStatus('loaded');
      } else {
        setShareStatus('error');
      }
    } catch (_) {
      if (mountedRef.current) setShareStatus('error');
    }
  }, [getPetShare, petId]);

  useEffect(() => { loadShare(); }, [loadShare]);

  const rawPhotoUri = pet ? (petPhoto(pet) || null) : null;
  useEffect(() => { setPhotoError(false); }, [rawPhotoUri]);
  useEffect(() => () => {
    if (menuTimerRef.current) clearTimeout(menuTimerRef.current);
  }, []);

  // Hooks must run on every render, so these sit above the `!pet` early
  // return: the profile stays mounted while a deleted/left pet is popped, and
  // first renders before pets load — a conditional hook count crashes React.
  const weights = pet?.weights ?? NO_WEIGHTS;
  const wUnit = pet?.weightUnit || 'kg';
  // Normalize every entry to the pet's current unit before charting/trend.
  const normWeights = useMemo(
    () => weights.map((w) => ({ id: w.id, loggedAt: w.loggedAt, value: convertWeight(w.weight, w.unit, wUnit) })),
    [weights, wUnit],
  );
  // The summary sentence is built in the app language: rebuild it on a switch.
  const wInsight = useMemo(() => weightInsight(normWeights, wUnit), [normWeights, wUnit, locale]);

  if (!pet) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
          <Text style={[type.body, { color: ui.sub }]}>{t('petProfile.notFound')}</Text>
        </View>
      </SafeAreaView>
    );
  }

  // ── Handlers ──

  const catLabel = (id) => t(`petProfile.expenseCategories.${catMeta(id).id}`);
  const segments = SEGMENT_IDS.map((value) => ({ value, label: t(`petProfile.segments.${value}`) }));

  // Every save goes through here: one request per tap (useInFlight — a
  // double tap never saves twice), and the success copy (plus clearing the
  // form / closing the sheet) only for what the server actually saved. On a
  // failure the form stays as typed and the user gets a retry message.
  const save = (key, request, { ok, okOptions, fail, then }) =>
    run(key, async () => {
      if (await request()) {
        then?.();
        if (ok) showToast(ok, okOptions);
      } else {
        // The server's own reason when it gave one (a per-pet limit).
        showToast(takeFailureNote() || fail);
      }
    });

  const handleAddFood = () => {
    if (!newFood.trim()) return undefined;
    return save('food', () => addFavoriteFood(petId, newFood.trim()), {
      ok: t('petProfile.toast.foodAdded'),
      fail: t('petProfile.toast.foodAddFailed'),
      then: () => setNewFood(''),
    });
  };

  // Deletes only behind a confirm, like every other × on this screen.
  const handleRemoveFood = (food) => askConfirm({
    title: t('petProfile.confirm.removeFoodTitle'),
    message: t('petProfile.confirm.removeFoodMessage', { food: food.name, name: pet.name }),
    confirmLabel: t('petProfile.confirm.remove'),
    destructive: true,
    action: () => save(`food-${food.id}`, () => removeFavoriteFood(petId, food.id), {
      ok: t('petProfile.toast.foodRemoved'),
      fail: t('petProfile.toast.foodRemoveFailed'),
    }),
  });

  const handleAddActivity = () => {
    if (!newActivity.name.trim()) return undefined;
    return save('activity', () => addActivity(petId, {
      name: newActivity.name.trim(),
      duration: parseInt(newActivity.duration) || 30,
      timeOfDay: newActivity.timeOfDay,
      icon: newActivity.icon,
    }), {
      ok: t('petProfile.toast.activityAdded'),
      fail: t('petProfile.toast.activityAddFailed'),
      then: () => {
        setNewActivity({ name: '', duration: '', timeOfDay: 'morning', icon: 'run' });
        setActivitySheet(false);
      },
    });
  };

  const handleAddMedication = () => {
    if (!newMed.name.trim()) return undefined;
    const asNeeded = newMed.frequency === 'as_needed';
    return save('medication', () => addMedication(petId, {
      name: newMed.name.trim(),
      dosage: newMed.dosage.trim() || null,
      frequency: newMed.frequency,
      times: asNeeded ? [] : (newMed.times.length ? [...newMed.times].sort() : ['08:00']),
      notes: newMed.notes.trim() || null,
    }), {
      ok: t('petProfile.toast.medAdded'),
      fail: t('petProfile.toast.medAddFailed'),
      then: () => {
        setNewMed({ name: '', dosage: '', frequency: 'daily', times: ['08:00'], notes: '' });
        setMedSheet(false);
        if (!asNeeded) maybeAsk(); // "as needed" has no reminders
      },
    });
  };

  const toggleMedTime = (time) => {
    setNewMed((m) => ({
      ...m,
      times: m.times.includes(time) ? m.times.filter((x) => x !== time) : [...m.times, time],
    }));
  };

  // One tap, one dose: the button is disabled while its dose is in flight,
  // and the celebration only follows a dose the server actually saved.
  const handleLogDose = (med) =>
    run(med.id, async () => {
      const saved = await logMedicationDose(petId, med.id);
      if (saved) {
        flashDone(med.id);
        showToast(t('petProfile.toast.doseLogged'), { celebrate: true, actionType: 'dose_logged' });
      } else {
        showToast(t('petProfile.toast.doseLogFailed', { med: med.name }));
      }
    });

  const handleDeleteMedication = (med) => askConfirm({
    title: t('petProfile.confirm.removeMedTitle'),
    message: t('petProfile.confirm.removeMedMessage', { med: med.name, name: pet.name }),
    confirmLabel: t('petProfile.confirm.remove'),
    destructive: true,
    action: () => save(`med-del-${med.id}`, () => deleteMedication(petId, med.id), {
      ok: t('petProfile.toast.medRemoved'),
      fail: t('petProfile.toast.medRemoveFailed'),
    }),
  });

  // A double tap here would post two public reports — the guard matters most.
  const handleReportLost = () =>
    save('report-lost', () => reportPetLost(petId, lostForm), {
      ok: t('petProfile.toast.reportedLost', { name: pet.name }),
      fail: t('petProfile.toast.reportLostFailed', { name: pet.name }),
      then: () => {
        setLostForm({ lastSeenLocation: '', description: '', contactPhone: '' });
        setLostSheet(false);
      },
    });

  const handleMarkFound = () => {
    if (!activeReport) return;
    askConfirm({
      title: t('petProfile.confirm.markFoundTitle'),
      message: t('petProfile.confirm.markFoundMessage', { name: pet.name }),
      confirmLabel: t('petProfile.confirm.markFoundConfirm'),
      action: () => save('found', () => resolveLostPet(activeReport.id), {
        ok: t('petProfile.toast.welcomeHome'),
        okOptions: { celebrate: true, actionType: 'lost_pet_found' },
        fail: t('petProfile.toast.markFoundFailed'),
      }),
    });
  };

  const handleAddWeight = () => {
    const v = parseDecimal(newWeight.value);
    if (!v || v <= 0) return undefined;
    // Unit is locked to the pet's unit server-side.
    return save('weight', () => addWeight(petId, { weight: v }), {
      ok: t('petProfile.toast.weightLogged'),
      okOptions: { celebrate: true, actionType: 'weight_logged' },
      fail: t('petProfile.toast.weightLogFailed'),
      then: () => {
        setNewWeight({ value: '' });
        setWeightSheet(false);
      },
    });
  };

  const handleDeleteWeight = (w) => askConfirm({
    title: t('petProfile.confirm.deleteEntryTitle'),
    message: t('petProfile.confirm.deleteEntryMessage', { value: formatDecimal(w.value, 1), unit: wUnit }),
    confirmLabel: t('petProfile.confirm.delete'),
    destructive: true,
    action: () => save(`weight-del-${w.id}`, () => deleteWeight(petId, w.id), {
      ok: t('petProfile.toast.entryDeleted'),
      fail: t('petProfile.toast.entryDeleteFailed'),
    }),
  });

  const handleAddExpense = () => {
    const amt = parseDecimal(newExpense.amount);
    if (!amt || amt <= 0) return undefined;
    return save('expense', () => addExpense(petId, { category: newExpense.category, amount: amt, notes: newExpense.notes.trim() || null }), {
      ok: t('petProfile.toast.expenseAdded'),
      fail: t('petProfile.toast.expenseAddFailed'),
      then: () => {
        setNewExpense({ category: 'vet', amount: '', notes: '' });
        setExpenseSheet(false);
      },
    });
  };

  const handleDeleteExpense = (e) => askConfirm({
    title: t('petProfile.confirm.deleteExpenseTitle'),
    message: t('petProfile.confirm.deleteExpenseMessage', { category: catLabel(e.category).toLowerCase() }),
    confirmLabel: t('petProfile.confirm.delete'),
    destructive: true,
    action: () => save(`expense-del-${e.id}`, () => deleteExpense(petId, e.id), {
      ok: t('petProfile.toast.expenseDeleted'),
      fail: t('petProfile.toast.expenseDeleteFailed'),
    }),
  });

  const handleInvite = async () => {
    const email = inviteEmail.trim();
    if (!email) return;
    setInviteBusy(true);
    setInviteError(null);
    try {
      await invitePetMember(petId, email);
      setInviteEmail('');
      await loadShare();
      showToast(t('petProfile.toast.inviteSent'));
    } catch (err) {
      // Surface the server message (already a member, invalid email, …).
      setInviteError(err.message || t('petProfile.toast.inviteFailed'));
    } finally {
      setInviteBusy(false);
    }
  };

  const handleRemoveMember = (member) => setTeamConfirm({
    title: t('petProfile.confirm.removeMemberTitle'),
    message: t('petProfile.confirm.removeMemberMessage', { member: member.name, name: pet.name }),
    confirmLabel: t('petProfile.confirm.remove'),
    destructive: true,
    action: () => save(`member-${member.id}`, () => removePetMember(petId, member.id), {
      ok: t('petProfile.toast.memberRemoved'),
      fail: t('petProfile.toast.memberRemoveFailed', { member: member.name }),
      then: loadShare,
    }),
  });

  const handleCancelInvite = (invite) => setTeamConfirm({
    title: t('petProfile.confirm.cancelInviteTitle'),
    message: t('petProfile.confirm.cancelInviteMessage', { email: invite.email }),
    confirmLabel: t('petProfile.confirm.withdraw'),
    destructive: true,
    action: () => save(`invite-${invite.id}`, () => cancelPetInvite(petId, invite.id), {
      ok: t('petProfile.toast.inviteWithdrawn'),
      fail: t('petProfile.toast.inviteWithdrawFailed'),
      then: loadShare,
    }),
  });

  const leaveConfig = () => ({
    title: t('petProfile.confirm.leaveTitle'),
    message: t('petProfile.confirm.leaveMessage', { name: pet.name }),
    confirmLabel: t('petProfile.confirm.leave'),
    destructive: true,
    // Navigate away first so the pet vanishing from state can't flash a
    // "Pet not found" frame; the detach then completes in the background,
    // and a failure says so (the user is already back on the list).
    action: () => {
      const name = pet.name;
      setTeamSheet(false);
      navigation.goBack();
      leavePet(petId).then((ok) => {
        if (!ok) showToast(t('petProfile.toast.leaveFailed', { name }));
      });
    },
  });
  const handleLeave = () => setTeamConfirm(leaveConfig());

  // Close the ••• menu before presenting the next modal — iOS drops a modal
  // presented while another is still dismissing (Sheet exits in 350ms).
  const fromMenu = (fn) => {
    setMenuSheet(false);
    if (menuTimerRef.current) clearTimeout(menuTimerRef.current);
    menuTimerRef.current = setTimeout(() => {
      menuTimerRef.current = null;
      fn();
    }, SHEET_SWITCH_DELAY_MS);
  };

  // ── Derived data ──

  const vaccinations = pet.vaccinations || [];
  const upcoming = vaccinations
    .filter((v) => v.status !== 'completed')
    .sort((a, b) => (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31'));
  const completedVax = vaccinations.filter((v) => v.status === 'completed');
  const { status, label: statusLabel } = petHealthStatus(vaccinations);
  // Vaccinations that didn't load (DataContext's pet.missing) have no status:
  // no "All good" pill, and the tile says so instead of "Add a first vaccine".
  const vaxUnknown = pet.missing?.includes('vaccinations');
  // The Health tile names the earliest open vaccine, neutrally — the status
  // itself is shown once, in the hero pill.
  const nextVax = upcoming.find((v) => v.dueDate);
  const healthTileValue = vaxUnknown
    ? t('petProfile.overview.couldntLoadVaccines')
    : nextVax
    ? `${nextVax.name} · ${fmtShort(parseDay(nextVax.dueDate))}`
    : completedVax.length
      ? t('petProfile.overview.vaccinesOnRecord', { count: completedVax.length })
      : t('petProfile.overview.addFirstVaccine');

  const latestWeight = normWeights[normWeights.length - 1];

  const expenses = pet.expenses || [];
  const monthPrefix = dayKey(today).slice(0, 7); // local YYYY-MM
  const thisMonthSpend = expenses
    .filter((e) => (e.incurredOn || '').startsWith(monthPrefix))
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);

  const foods = pet.favoriteFoods || [];
  const pair = petPair(pet.color);
  const photoUri = !photoError ? rawPhotoUri : null;
  const heroFg = photoUri ? ui.onAccent : ui.ink;
  const speciesLabel = [
    pet.type ? t(`pets.types.${pet.type}`, { defaultValue: cap(pet.type) }) : t('petProfile.hero.pet'),
    pet.breed ? breedLabel(pet.breed) : null,
  ].filter(Boolean).join(' · ');
  const heroMeta = [
    pet.age ? t('petProfile.hero.age', { count: pluralCount(Number(pet.age)), age: formatDecimal(pet.age, { min: 0, max: 1 }) }) : null,
    pet.gender ? t(`pets.genders.${pet.gender}`, { defaultValue: cap(pet.gender) }) : null,
    pet.microchipped ? t('petProfile.hero.microchipped') : null,
  ].filter(Boolean).join(' · ');

  // Today: active daily meds, done = a dose logged on today's local date.
  // Counted in doses, one per scheduled time: a twice-daily med is "1 of 2"
  // after breakfast, never done.
  const todayKey = dayKey(today);
  const dailyMeds = (pet.medications || []).filter((m) => m.active && m.frequency === 'daily');
  const hasOtherActiveMeds = (pet.medications || []).some((m) => m.active && m.frequency !== 'daily');
  const takenToday = (m) => dosesTakenOn(m, { doseCounts: medDoseCounts, doseDays: medDoseDays }, todayKey);
  const dosesTotal = dailyMeds.reduce((sum, m) => sum + dosesPerDay(m), 0);
  const dailyDone = dailyMeds.reduce((sum, m) => sum + takenToday(m), 0);
  const activities = pet.activities || [];

  const memberCount = (share?.members || []).length;
  const teamSummary = !share
    ? shareStatus === 'error'
      ? t('petProfile.team.loadFailed')
      : t('petProfile.team.loading')
    : isOwner
      ? memberCount > 0
        ? t('petProfile.team.youPlus', { count: memberCount })
        : t('petProfile.team.justYou')
      : share.owner
        ? t('petProfile.team.sharedWithYouBy', { owner: share.owner.name })
        : t('petProfile.team.sharedWithYou');

  const trendText = wInsight
    ? wInsight.direction === 'stable'
      ? t('petProfile.trend.steady')
      : t(wInsight.direction === 'up' ? 'petProfile.trend.up' : 'petProfile.trend.down', {
        value: formatDecimal(Math.abs(wInsight.changeAbs), 1), unit: wUnit,
      })
    : null;
  const trendColor = wInsight && wInsight.direction === 'up' ? ui.subtle : ui.success;

  // ── Segments ──

  const renderOverview = () => (
    <View>
      {activeReport && (
        <Pressable accessibilityRole="button" style={({ pressed }) => [styles.lostBanner, pressed && { backgroundColor: ui.dangerPressTint }]} onPress={handleMarkFound}>
          <MaterialCommunityIcons name="map-marker-alert" size={20} color={ui.danger} />
          <View style={{ flex: 1 }}>
            <Text style={styles.lostTitle}>{t('petProfile.overview.lostTitle', { name: pet.name })}</Text>
            <Text style={styles.lostSub}>{t('petProfile.overview.lostSub')}</Text>
          </View>
          <MaterialCommunityIcons name="check-circle-outline" size={20} color={ui.success} />
        </Pressable>
      )}

      {/* Today — the most frequent task first; the one elevated card here. */}
      {dailyMeds.length > 0 ? (
        <Card padded elevated style={[styles.block, { padding: 18, gap: 12 }]}>
          <View style={styles.rowBetween}>
            <Text style={styles.cardLabel}>{t('petProfile.overview.todayFor', { name: pet.name })}</Text>
            <Text style={styles.todayCount}>{t('petProfile.overview.dosesDone', { done: dailyDone, total: dosesTotal })}</Text>
          </View>
          <StepProgress done={dailyDone} total={dosesTotal} tone="success" />
          <View>
            {dailyMeds.map((med) => {
              const expected = dosesPerDay(med);
              const taken = takenToday(med);
              const done = taken >= expected;
              return (
                <View key={med.id} style={[styles.todayRow, largeText && styles.todayRowLarge]}>
                  <View style={[styles.todayRowMain, !largeText && { flex: 1 }]}>
                    <MaterialCommunityIcons
                      name={done ? 'check-circle' : 'checkbox-blank-circle-outline'}
                      size={24}
                      color={done ? ui.success : ui.subtle}
                    />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={[type.rowTitle, { color: done ? ui.sub : ui.ink }]} numberOfLines={largeText ? undefined : 1}>
                        {med.name}{med.dosage ? ` · ${med.dosage}` : ''}
                      </Text>
                      {med.times?.length ? (
                        <Text style={[type.secondary, { color: ui.sub }]}>
                          {med.times.map((time) => fmtTime(time) || time).join(', ')}
                          {expected > 1 && !done ? ` · ${t('petProfile.overview.dosesGiven', { taken, expected })}` : ''}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                  {done && !isDone(med.id) ? (
                    <Text style={[type.secondary, { color: ui.success, fontFamily: 'PlusJakartaSans_600SemiBold' }]}>{t('petProfile.overview.given')}</Text>
                  ) : (
                    <Button
                      small
                      variant="soft"
                      label={isDone(med.id) ? t('petProfile.overview.given') : t('petProfile.overview.done')}
                      accessibilityLabel={isDone(med.id) ? t('petProfile.overview.given') : t('petProfile.overview.markDoneA11y', { med: med.name })}
                      onPress={() => handleLogDose(med)}
                      disabled={isBusy(med.id)}
                      completed={isDone(med.id)}
                      style={[styles.doneBtn, largeText && { alignSelf: 'flex-start' }]}
                    />
                  )}
                </View>
              );
            })}
          </View>
        </Card>
      ) : (
        <Card padded elevated style={[styles.block, styles.todayEmpty, largeText && styles.todayEmptyLarge]}>
          <View style={[styles.todayEmptyTop, !largeText && { flex: 1 }]}>
            <View style={[styles.tileChip, { backgroundColor: pair.bg }]}>
              <MaterialCommunityIcons name="pill" size={20} color={pair.fg} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[type.rowTitle, { color: ui.ink }]}>{t('petProfile.overview.nothingToday')}</Text>
              <Text style={[type.secondary, { color: ui.sub }]}>
                {hasOtherActiveMeds ? t('petProfile.overview.scheduledMedsInHealth') : t('petProfile.overview.nothingTodaySub')}
              </Text>
            </View>
          </View>
          {hasOtherActiveMeds ? (
            <Button pill small label={t('petProfile.segments.health')} variant="soft" onPress={() => setSegment('health')} style={largeText && { alignSelf: 'flex-start' }} />
          ) : (
            <Button pill small label={t('petProfile.overview.add')} icon="plus" variant="soft" onPress={() => setMedSheet(true)} style={largeText && { alignSelf: 'flex-start' }} />
          )}
        </Card>
      )}

      {/* Four summaries, one number deep — the detail is one tap away. */}
      <View style={styles.tileGrid}>
        {[
          [
            {
              icon: 'needle', title: t('petProfile.overview.tileHealth'), value: healthTileValue,
              onPress: () => setSegment('health'),
            },
            {
              icon: 'run', title: t('petProfile.overview.tileRoutine'),
              value: activities.length
                ? t('petProfile.overview.dailyActivities', { count: activities.length })
                : t('petProfile.overview.notSetUp'),
              onPress: () => setSegment('notes'),
            },
          ],
          [
            {
              icon: 'scale-bathroom', title: t('petProfile.overview.tileWeight'),
              value: latestWeight
                ? `${formatDecimal(latestWeight.value, 1)} ${wUnit}${trendText ? ` · ${trendText.toLowerCase()}` : ''}`
                : t('petProfile.overview.logFirstWeight'),
              onPress: () => setWeightSheet(true),
            },
            {
              icon: 'note-text-outline', title: t('petProfile.overview.tileNotes'), value: t('petProfile.overview.notesValue'),
              onPress: () => setSegment('notes'),
            },
          ],
        ].map((row, ri) => (
          <View key={ri} style={[styles.tileRow, largeText && styles.tileRowLarge]}>
            {row.map((tile) => (
              <Pressable
                key={tile.title}
                accessibilityRole="button"
                accessibilityLabel={t('petProfile.overview.tileA11y', { title: tile.title, value: tile.value })}
                onPress={tile.onPress}
                style={({ pressed }) => [styles.tile, largeText && styles.tileLarge, pressed && { backgroundColor: ui.pressTint }]}
              >
                <View style={[styles.tileChip, { backgroundColor: pair.bg }]}>
                  <MaterialCommunityIcons name={tile.icon} size={20} color={pair.fg} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.tileTitle}>{tile.title}</Text>
                  <Text
                    numberOfLines={largeText ? undefined : 2}
                    style={styles.tileValue}
                  >
                    {tile.value}
                  </Text>
                </View>
              </Pressable>
            ))}
          </View>
        ))}
      </View>

      {/* Weight */}
      <Card padded style={[styles.block, { padding: 18, gap: 13 }]}>
        <View style={styles.rowBetween}>
          <Text style={styles.cardLabel}>
            {latestWeight
              ? t('petProfile.overview.weightLabelValue', { value: formatDecimal(latestWeight.value, 1), unit: wUnit.toUpperCase() })
              : t('petProfile.overview.weightLabel')}
          </Text>
          {trendText && <Text style={[styles.trendText, { color: trendColor }]}>{trendText}</Text>}
        </View>
        {normWeights.length > 0 ? (
          <>
            <WeightSparkline weights={normWeights} unit={wUnit} />
            {wInsight && <Text style={styles.insightText}>{wInsight.summary}</Text>}
            {wInsight?.notable && (
              <View style={styles.notableFlag}>
                <MaterialCommunityIcons name="alert-circle-outline" size={14} color={ui.warnText} />
                <Text style={styles.notableText}>{t('petProfile.overview.notable')}</Text>
              </View>
            )}
            <View>
              {[...normWeights].reverse().slice(0, 4).map((w, i, arr) => (
                <View key={w.id} style={[styles.weightRow, i === arr.length - 1 && { borderBottomWidth: 0 }]}>
                  <Text style={styles.weightRowVal}>{formatDecimal(w.value, 1)} {wUnit}</Text>
                  <Text style={styles.weightRowDate}>{fullDate(w.loggedAt)}</Text>
                  <Pressable
                    onPress={() => handleDeleteWeight(w)}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    style={styles.iconAction}
                    accessibilityRole="button"
                    accessibilityLabel={t('petProfile.overview.deleteWeightA11y', { date: fullDate(w.loggedAt) })}
                  >
                    <MaterialCommunityIcons name="close" size={16} color={ui.subtle} />
                  </Pressable>
                </View>
              ))}
            </View>
          </>
        ) : (
          <Text style={styles.emptyText}>{t('petProfile.overview.noWeights')}</Text>
        )}
        <Button variant="ghost" small icon="scale" label={t('petProfile.overview.logWeight')} onPress={() => setWeightSheet(true)} />
      </Card>

      {/* Details */}
      <Card style={styles.block}>
        <ListRow
          icon="chip"
          title={t('petProfile.overview.microchip')}
          value={pet.microchipped ? t('petProfile.overview.registered') : t('petProfile.overview.notRecorded')}
          valueStyle={styles.mono}
        />
        <ListRow
          icon="cake-variant-outline"
          title={t('petProfile.overview.birthday')}
          value={pet.birthday ? fullDate(pet.birthday) : t('petProfile.overview.notSet')}
        />
        <ListRow
          icon="food-drumstick-outline"
          title={t('petProfile.overview.favoriteFoods')}
          value={foods.length ? foods.map((f) => f.name).join(', ').slice(0, 28) : t('petProfile.overview.noneYet')}
          chevron
          onPress={() => setFoodSheet(true)}
          last
        />
      </Card>

      {/* Care team & sharing */}
      <Card style={styles.block}>
        <ListRow
          icon="account-group-outline"
          title={t('petProfile.overview.careTeam')}
          subtitle={teamSummary}
          chevron
          onPress={() => {
            setInviteError(null);
            if (shareStatus === 'error') loadShare();
            setTeamSheet(true);
          }}
        />
        <ListRow
          icon="share-variant-outline"
          title={t('petProfile.overview.shareWithVet')}
          subtitle={t('petProfile.overview.shareWithVetSub', { name: pet.name })}
          chevron
          onPress={() => setVetSheet(true)}
        />
        <ListRow
          icon="home-heart"
          title={t('petProfile.overview.caretakerHandoff')}
          subtitle={t('petProfile.overview.caretakerHandoffSub')}
          chevron
          onPress={() => setSegment('notes')}
          last
        />
      </Card>

      {/* Expenses */}
      <Text style={styles.sectionLabel}>{t('petProfile.overview.expenses')}</Text>
      <Card style={styles.block}>
        <View style={styles.spendRow}>
          <Text style={[type.rowTitle, { color: ui.ink, flex: 1 }]}>{t('petProfile.overview.thisMonth')}</Text>
          <Text style={styles.spendValue}>{formatDecimal(thisMonthSpend, 2)}</Text>
        </View>
        {expenses.slice(0, 5).map((e) => {
          const m = catMeta(e.category);
          return (
            <View key={e.id} style={[styles.itemRow, largeText && styles.itemRowLarge]}>
              <View style={[styles.itemRowTop, largeText && styles.itemRowTopLarge, !largeText && { flex: 1 }]}>
                <IconChip icon={m.icon} pair={pair} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[type.rowTitle, { color: ui.ink }]}>
                    {catLabel(e.category)}{e.notes ? <Text style={[type.secondary, { color: ui.sub }]}>  ·  {e.notes}</Text> : null}
                  </Text>
                  <Text style={[type.secondary, { color: ui.sub, marginTop: 1 }]}>{fullDate(e.incurredOn)}</Text>
                </View>
              </View>
              <View style={largeText ? styles.itemRowActions : styles.itemRowInlineActions}>
                <Text style={styles.expenseAmount}>{formatDecimal(e.amount, 2)}</Text>
                <Pressable
                  onPress={() => handleDeleteExpense(e)}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  style={styles.iconAction}
                  accessibilityRole="button"
                  accessibilityLabel={t('petProfile.overview.deleteExpenseA11y', { category: catLabel(e.category), date: fullDate(e.incurredOn) })}
                >
                  <MaterialCommunityIcons name="close" size={15} color={ui.subtle} />
                </Pressable>
              </View>
            </View>
          );
        })}
        <AddRow label={t('petProfile.overview.addExpense')} onPress={() => setExpenseSheet(true)} />
      </Card>
      {/* Report lost moved to the ••• menu — out of the browse path. */}
    </View>
  );

  const renderHealth = () => (
    <View>
      <Text style={styles.sectionLabel}>{t('petProfile.health.upcoming')}</Text>
      <Card style={styles.block}>
        {upcoming.length === 0 && (
          <Text style={styles.emptyRowText}>{t('petProfile.health.nothingScheduled')}</Text>
        )}
        {upcoming.map((v) => {
          const p = vaxPill(v);
          return (
            <Animated.View key={v.id} exiting={ROW_OUT}>
              <ListRow
                title={v.name}
                subtitle={t('petProfile.health.dueOn', { date: fullDate(v.dueDate) || '—' })}
                right={<StatusPill status={p.status} label={t(`petProfile.vaxStatus.${p.key}`)} />}
                stackRight
                onPress={() => navigation.navigate('VaccinationTracker', { petId })}
              />
            </Animated.View>
          );
        })}
        <ListRow
          icon="needle"
          title={t('petProfile.health.vaccinationTracker')}
          subtitle={t('petProfile.health.vaccinationTrackerSub')}
          chevron
          onPress={() => navigation.navigate('VaccinationTracker', { petId })}
          last
        />
      </Card>

      <Text style={styles.sectionLabel}>{t('petProfile.health.medications')}</Text>
      <Card style={styles.block}>
        {(pet.medications || []).length === 0 && (
          <Text style={styles.emptyRowText}>{t('petProfile.health.noMedications')}</Text>
        )}
        {(pet.medications || []).map((med) => (
          <Animated.View key={med.id} exiting={ROW_OUT}>
            <MedicationRow
              med={med}
              pair={pair}
              streakLabel={medicationStreakLabel(medicationStreak(medDoseDays?.[med.id], med))}
              onLog={() => handleLogDose(med)}
              onDelete={() => handleDeleteMedication(med)}
              busy={isBusy(med.id)}
              completed={isDone(med.id)}
            />
          </Animated.View>
        ))}
        <AddRow label={t('petProfile.health.addMedication')} onPress={() => setMedSheet(true)} />
      </Card>

      {completedVax.length > 0 && (
        <>
          <Text style={styles.sectionLabel}>{t('petProfile.health.history')}</Text>
          <Card style={styles.block}>
            {completedVax.slice(0, 6).map((v, i, arr) => {
              const dateText = v.administeredDate ? shortDate(v.administeredDate) : shortDate(v.dueDate);
              return (
                <View key={v.id} style={[styles.historyRow, i === arr.length - 1 && { borderBottomWidth: 0 }]}>
                  <MaterialCommunityIcons name="check-circle" size={18} color={ui.ringOk} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.historyTitle}>{v.name}</Text>
                    {largeText && dateText ? <Text style={styles.historyDate}>{dateText}</Text> : null}
                  </View>
                  {!largeText ? <Text style={styles.historyDate}>{dateText}</Text> : null}
                </View>
              );
            })}
          </Card>
        </>
      )}

      {petMilestones.length > 0 && (
        <>
          <Text style={styles.sectionLabel}>{t('petProfile.health.milestones')}</Text>
          {careStreak?.current_weeks > 0 && (
            <Text style={[type.secondary, { color: ui.accent, marginBottom: 8, fontFamily: 'PlusJakartaSans_600SemiBold' }]}>
              {t('petProfile.health.streakWeeks', { count: careStreak.current_weeks })}
            </Text>
          )}
          <Card style={styles.block}>
            {petMilestones.map((m, i, arr) => (
              <MilestoneRow
                key={m.id}
                label={milestoneLabel(m.key)}
                earnedAt={m.earned_at}
                last={i === arr.length - 1}
              />
            ))}
          </Card>
        </>
      )}

      <Card style={styles.block}>
        <ListRow
          icon="folder-heart-outline"
          title={t('petProfile.health.medicalRecords')}
          subtitle={t('petProfile.health.medicalRecordsSub')}
          chevron
          onPress={() => navigation.navigate('MedicalRecords', { petId, petName: pet.name })}
          last
        />
      </Card>
    </View>
  );

  const renderNotes = () => (
    <View>
      <Text style={styles.sectionLabel}>{t('petProfile.notes.dailyRoutine')}</Text>
      <Card style={styles.block}>
        {(pet.activities || []).length === 0 && (
          <Text style={styles.emptyRowText}>{t('petProfile.notes.noActivities')}</Text>
        )}
        {(pet.activities || []).map((act) => (
          <ActivityRow key={act.id} activity={act} pair={pair} />
        ))}
        <AddRow label={t('petProfile.notes.addActivity')} onPress={() => setActivitySheet(true)} />
      </Card>

      <Text style={styles.sectionLabel}>{t('petProfile.notes.caretakerNotes')}</Text>
      <CareNotesPanel
        petName={pet.name}
        onLoad={() => getCareProfile(petId)}
        onSaveNotes={(data) => saveCareProfile(petId, data)}
        onCreate={(expiresIn) => createCareLink(petId, expiresIn)}
        onRevoke={() => revokeCareLinks(petId)}
      />
    </View>
  );

  const menuItems = [
    { icon: 'pencil-outline', title: t('petProfile.menu.editDetails'), onPress: () => { setMenuSheet(false); navigation.navigate('EditPet', { petId }); } },
    { icon: 'share-variant-outline', title: t('petProfile.menu.shareWithVet'), onPress: () => fromMenu(() => setVetSheet(true)) },
    { icon: 'account-group-outline', title: t('petProfile.menu.careTeam'), onPress: () => fromMenu(() => { setInviteError(null); setTeamSheet(true); }) },
    myReports && (activeReport
      ? { icon: 'home-heart', title: t('petProfile.menu.markFound', { name: pet.name }), onPress: () => fromMenu(handleMarkFound) }
      : { icon: 'map-marker-alert-outline', title: t('petProfile.menu.reportLost', { name: pet.name }), danger: true, onPress: () => fromMenu(() => setLostSheet(true)) }),
    !isOwner && { icon: 'exit-to-app', title: t('petProfile.menu.leave'), danger: true, onPress: () => fromMenu(() => askConfirm(leaveConfig())) },
  ].filter(Boolean);

  return (
    <KeyboardAvoidingView style={styles.safe} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <Animated.ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
      >
        {/* Hero — the pet's photo, or its identity tint + species glyph.
            Normal flex flow (minHeight + space-between) guarantees Back/More
            buttons never collide with the breed chip or clip past the status
            bar when Dynamic Type expands the hero copy. */}
        <View
          style={[
            styles.hero,
            {
              minHeight: HERO_HEIGHT + insets.top,
              paddingTop: insets.top + 8,
              paddingBottom: 52,
              backgroundColor: pair.bg,
            },
          ]}
          onLayout={(e) => {
            const measured = e.nativeEvent.layout.height - insets.top;
            if (measured > 0) heroHeight.set(Math.max(HERO_HEIGHT, measured));
          }}
        >
          {photoUri ? (
            <>
              <AppImage
                source={{ uri: photoUri }}
                style={styles.heroImg}
                contentFit="cover"
                priority="high"
                recyclingKey={photoUri}
                onError={() => setPhotoError(true)}
                accessibilityLabel={t('petProfile.hero.photoA11y', { name: pet.name })}
              />
              {/* Light top scrim keeps the dark status bar legible. */}
              <LinearGradient
                colors={scrim.cream}
                style={[styles.scrimTop, { height: insets.top + 90 }]}
                pointerEvents="none"
              />
              <LinearGradient
                colors={scrim.bottom}
                style={[
                  styles.scrimBottom,
                  { height: Math.max(230, heroTextHeight > 0 ? heroTextHeight + 132 : (largeText ? 340 : 230)) },
                ]}
                pointerEvents="none"
              />
            </>
          ) : (
            <MaterialCommunityIcons
              name={speciesIcon(pet.type)}
              size={190}
              color={pair.fg}
              style={styles.heroGlyph}
            />
          )}

          <View style={styles.heroBar}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('petProfile.hero.back')}
              style={({ pressed }) => [styles.heroBtn, pressed && { opacity: motion.pressOpacity }]}
              onPress={() => navigation.goBack()}
              hitSlop={4}
            >
              <MaterialCommunityIcons name="arrow-left" size={21} color={ui.ink} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('petProfile.hero.moreA11y', { name: pet.name })}
              style={({ pressed }) => [styles.heroBtn, pressed && { opacity: motion.pressOpacity }]}
              onPress={() => setMenuSheet(true)}
              hitSlop={4}
            >
              <MaterialCommunityIcons name="dots-horizontal" size={22} color={ui.ink} />
            </Pressable>
          </View>

          <View
            style={styles.heroText}
            onLayout={(e) => {
              const measured = Math.ceil(e.nativeEvent.layout.height);
              if (measured > 0) setHeroTextHeight((prev) => (prev === measured ? prev : measured));
            }}
          >
            <View style={styles.heroPills}>
              <View style={[styles.speciesPill, { backgroundColor: photoUri ? pair.bg : ui.surface }]}>
                <MaterialCommunityIcons name={speciesIcon(pet.type)} size={14} color={pair.fg} />
                <Text style={[styles.speciesPillText, { color: pair.fg }]} numberOfLines={largeText ? 2 : 1}>{speciesLabel}</Text>
              </View>
              {/* Status shown exactly once on this screen. */}
              {!vaxUnknown && <StatusPill status={status} label={statusLabel} style={{ alignSelf: 'auto' }} />}
            </View>
            <Text style={[type.display, { color: heroFg }]} numberOfLines={largeText ? 2 : 1}>{pet.name}</Text>
            {heroMeta ? <Text style={[styles.heroMeta, { color: heroFg }]}>{heroMeta}</Text> : null}
          </View>
        </View>

        {/* Cream sheet sliding up over the hero. */}
        <View style={styles.sheet}>
          <SegmentedControl
            segments={segments}
            value={segment}
            onChange={setSegment}
            style={styles.segmented}
          />

          {/* Fade only on segment switch — tabs are peers, no slide. */}
          <FadeInView trigger={segment} duration={150}>
            {segment === 'overview' && renderOverview()}
            {segment === 'health' && renderHealth()}
            {segment === 'notes' && renderNotes()}
          </FadeInView>
        </View>
      </Animated.ScrollView>
      {!photoUri && insets.top > 0 && (
        <View
          pointerEvents="none"
          style={[styles.statusBackdrop, { height: insets.top, backgroundColor: pair.bg }]}
        />
      )}
      <Animated.View
        pointerEvents="none"
        style={[styles.statusBackdrop, { height: insets.top }, statusBackdropStyle]}
      />

      {/* ••• menu — rarely-used and destructive actions, off the browse path. */}
      <Sheet scrollable visible={menuSheet} onClose={() => setMenuSheet(false)} title={pet.name}>
        <Card>
          {menuItems.map((m, i) => (
            <ListRow
              key={m.title}
              icon={m.icon}
              title={m.title}
              chevron
              danger={m.danger}
              onPress={m.onPress}
              last={i === menuItems.length - 1}
            />
          ))}
        </Card>
      </Sheet>

      {/* ── Sheets ── */}

      {/* Favorite foods */}
      <Sheet scrollable visible={foodSheet} onClose={() => { setFoodSheet(false); setNewFood(''); }} title={t('petProfile.foods.title')}>
        {foods.length > 0 && (
          <View style={styles.foodWrap}>
            {foods.map((food) => (
              <View key={food.id} style={styles.foodChip}>
                <MaterialCommunityIcons name="food-drumstick-outline" size={13} color={ui.accent} />
                <Text style={styles.foodChipText}>{food.name}</Text>
                <Pressable
                  onPress={() => handleRemoveFood(food)}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel={t('petProfile.foods.removeA11y', { food: food.name })}
                >
                  <MaterialCommunityIcons name="close" size={13} color={ui.subtle} />
                </Pressable>
              </View>
            ))}
          </View>
        )}
        <View style={styles.inlineAddRow}>
          <TextInput
            style={[styles.input, { flex: 1 }]}
            placeholder={t('petProfile.foods.placeholder')}
            placeholderTextColor={ui.placeholder}
            accessibilityLabel={t('petProfile.foods.title')}
            value={newFood}
            onChangeText={setNewFood}
          />
          <Pressable
            style={styles.inlineAddBtn}
            onPress={handleAddFood}
            disabled={isBusy('food')}
            accessibilityRole="button"
            accessibilityLabel={t('petProfile.foods.addA11y')}
          >
            <MaterialCommunityIcons name="plus" size={20} color={ui.onAccent} />
          </Pressable>
        </View>
      </Sheet>

      {/* Add activity */}
      <Sheet scrollable visible={activitySheet} onClose={() => setActivitySheet(false)} title={t('petProfile.activity.title')}>
        <TextInput
          style={styles.input}
          placeholder={t('petProfile.activity.namePlaceholder')}
          placeholderTextColor={ui.placeholder}
          accessibilityLabel={t('petProfile.activity.namePlaceholder')}
          value={newActivity.name}
          onChangeText={(v) => setNewActivity({ ...newActivity, name: v })}
        />
        <TextInput
          style={styles.input}
          placeholder={t('petProfile.activity.durationPlaceholder')}
          placeholderTextColor={ui.placeholder}
          accessibilityLabel={t('petProfile.activity.durationPlaceholder')}
          value={newActivity.duration}
          onChangeText={(v) => setNewActivity({ ...newActivity, duration: v })}
          keyboardType="number-pad"
        />
        <View style={styles.chipWrap}>
          {['morning', 'afternoon', 'evening'].map((tod) => (
            <Chip
              accessibilityRole="radio"
              key={tod}
              label={t(`petProfile.timesOfDay.${tod}`)}
              active={newActivity.timeOfDay === tod}
              onPress={() => setNewActivity({ ...newActivity, timeOfDay: tod })}
            />
          ))}
        </View>
        <Button label={t('petProfile.activity.submit')} onPress={handleAddActivity} disabled={!newActivity.name.trim() || isBusy('activity')} />
      </Sheet>

      {/* Add medication */}
      <Sheet scrollable visible={medSheet} onClose={() => setMedSheet(false)} title={t('petProfile.medication.title')}>
        <TextInput
          style={styles.input}
          placeholder={t('petProfile.medication.namePlaceholder')}
          placeholderTextColor={ui.placeholder}
          accessibilityLabel={t('petProfile.medication.namePlaceholder')}
          value={newMed.name}
          onChangeText={(v) => setNewMed({ ...newMed, name: v })}
        />
        <TextInput
          style={styles.input}
          placeholder={t('petProfile.medication.dosagePlaceholder')}
          placeholderTextColor={ui.placeholder}
          accessibilityLabel={t('petProfile.medication.dosagePlaceholder')}
          value={newMed.dosage}
          onChangeText={(v) => setNewMed({ ...newMed, dosage: v })}
        />
        <View>
          <Text style={styles.fieldLabel}>{t('petProfile.medication.frequency')}</Text>
          <View style={styles.chipWrap}>
            {['daily', 'weekly', 'monthly', 'as_needed'].map((f) => (
              <Chip
                accessibilityRole="radio"
                key={f}
                label={t(`petProfile.frequency.${freqKey(f)}`)}
                active={newMed.frequency === f}
                onPress={() => setNewMed({ ...newMed, frequency: f })}
              />
            ))}
          </View>
        </View>
        {newMed.frequency !== 'as_needed' && (
          <View>
            <Text style={styles.fieldLabel}>{t('petProfile.medication.doseTimes')}</Text>
            <View style={styles.chipWrap}>
              {[['morning', '08:00'], ['noon', '12:00'], ['evening', '18:00'], ['night', '22:00']].map(([key, time]) => (
                <Chip key={time} label={t(`petProfile.doseTimes.${key}`)} active={newMed.times.includes(time)} onPress={() => toggleMedTime(time)} />
              ))}
            </View>
          </View>
        )}
        <Button label={t('petProfile.medication.submit')} onPress={handleAddMedication} disabled={!newMed.name.trim() || isBusy('medication')} />
      </Sheet>

      {/* Report lost */}
      <Sheet scrollable visible={lostSheet} onClose={() => setLostSheet(false)} title={t('petProfile.lost.title', { name: pet.name })}>
        <Text style={styles.sheetHint}>{t('petProfile.lost.hint')}</Text>
        <TextInput
          style={styles.input}
          placeholder={t('petProfile.lost.locationPlaceholder')}
          placeholderTextColor={ui.placeholder}
          accessibilityLabel={t('petProfile.lost.locationPlaceholder')}
          value={lostForm.lastSeenLocation}
          onChangeText={(v) => setLostForm({ ...lostForm, lastSeenLocation: v })}
        />
        <TextInput
          style={[styles.input, styles.inputArea]}
          placeholder={t('petProfile.lost.detailsPlaceholder')}
          placeholderTextColor={ui.placeholder}
          accessibilityLabel={t('petProfile.lost.detailsPlaceholder')}
          value={lostForm.description}
          onChangeText={(v) => setLostForm({ ...lostForm, description: v })}
          multiline
        />
        <TextInput
          style={styles.input}
          placeholder={t('petProfile.lost.phonePlaceholder')}
          placeholderTextColor={ui.placeholder}
          accessibilityLabel={t('petProfile.lost.phonePlaceholder')}
          value={lostForm.contactPhone}
          onChangeText={(v) => setLostForm({ ...lostForm, contactPhone: v })}
          keyboardType="phone-pad"
        />
        <Button variant="danger" label={t('petProfile.lost.submit')} onPress={handleReportLost} disabled={isBusy('report-lost')} />
      </Sheet>

      {/* Log weight */}
      <Sheet scrollable visible={weightSheet} onClose={() => setWeightSheet(false)} title={t('petProfile.weight.title', { name: pet.name })}>
        <WeightRuler
          value={newWeight.value}
          unit={wUnit}
          seedValue={latestWeight?.value}
          onChange={(v) => setNewWeight({ value: v })}
          onScrubbingChange={setWeightScrubbing}
        />
        <View style={styles.inlineAddRow}>
          <TextInput
            style={[styles.input, { flex: 1 }]}
            placeholder={t('petProfile.weight.placeholder')}
            placeholderTextColor={ui.placeholder}
            accessibilityLabel={t('petProfile.weight.placeholder')}
            value={newWeight.value}
            onChangeText={(v) => setNewWeight({ value: v })}
            keyboardType="decimal-pad"
            selectTextOnFocus
          />
          <View style={styles.unitBox}>
            <Text style={styles.unitText}>{wUnit}</Text>
          </View>
        </View>
        <Text style={styles.sheetHint}>{t('petProfile.weight.hint', { unit: wUnit })}</Text>
        <Button label={t('petProfile.weight.submit')} onPress={handleAddWeight} disabled={weightScrubbing || !(parseDecimal(newWeight.value) > 0) || isBusy('weight')} />
        {normWeights.length > 0 && (
          <View style={styles.sheetHistory}>
            <Text style={styles.fieldLabel}>{t('petProfile.health.history')}</Text>
            {[...normWeights].reverse().slice(0, 4).map((w, i, arr) => (
              <View key={w.id} style={[styles.weightRow, i === arr.length - 1 && { borderBottomWidth: 0 }]}>
                <Text style={styles.weightRowVal}>{formatDecimal(w.value, 1)} {wUnit}</Text>
                <Text style={styles.weightRowDate}>{fullDate(w.loggedAt)}</Text>
              </View>
            ))}
          </View>
        )}
      </Sheet>

      {/* Add expense */}
      <Sheet scrollable visible={expenseSheet} onClose={() => setExpenseSheet(false)} title={t('petProfile.expense.title', { name: pet.name })}>
        <View>
          <Text style={styles.fieldLabel}>{t('petProfile.expense.category')}</Text>
          <View style={styles.chipWrap}>
            {EXPENSE_CATEGORIES.map((c) => (
              <Chip
                accessibilityRole="radio"
                key={c.id}
                label={catLabel(c.id)}
                active={newExpense.category === c.id}
                onPress={() => setNewExpense({ ...newExpense, category: c.id })}
              />
            ))}
          </View>
        </View>
        <TextInput
          style={styles.input}
          placeholder={t('petProfile.expense.amountPlaceholder')}
          placeholderTextColor={ui.placeholder}
          accessibilityLabel={t('petProfile.expense.amountPlaceholder')}
          value={newExpense.amount}
          onChangeText={(v) => setNewExpense({ ...newExpense, amount: v })}
          keyboardType="decimal-pad"
        />
        <TextInput
          style={styles.input}
          placeholder={t('petProfile.expense.notePlaceholder')}
          placeholderTextColor={ui.placeholder}
          accessibilityLabel={t('petProfile.expense.notePlaceholder')}
          value={newExpense.notes}
          onChangeText={(v) => setNewExpense({ ...newExpense, notes: v })}
        />
        <Button label={t('petProfile.expense.submit')} onPress={handleAddExpense} disabled={!(parseDecimal(newExpense.amount) > 0) || isBusy('expense')} />
      </Sheet>

      <CareTeamSheet
        visible={teamSheet}
        onClose={() => { setTeamSheet(false); setInviteEmail(''); setInviteError(null); }}
        petName={pet.name}
        user={user}
        isOwner={isOwner}
        share={share}
        shareStatus={shareStatus}
        onRetry={loadShare}
        inviteEmail={inviteEmail}
        onChangeInviteEmail={(v) => { setInviteEmail(v); setInviteError(null); }}
        inviteError={inviteError}
        inviteBusy={inviteBusy}
        onInvite={handleInvite}
        onRemoveMember={handleRemoveMember}
        onCancelInvite={handleCancelInvite}
        onLeave={handleLeave}
        teamConfirm={teamConfirm}
        onCancelConfirm={() => setTeamConfirm(null)}
        onAcceptConfirm={() => { const a = teamConfirm?.action; setTeamConfirm(null); a?.(); }}
      />

      <VetShareSheet
        visible={vetSheet}
        petName={pet.name}
        onClose={() => setVetSheet(false)}
        onCreate={(expiresIn) => createShareLink(petId, expiresIn)}
        onRevoke={() => revokeShareLinks(petId)}
      />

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
    </KeyboardAvoidingView>
  );
}

