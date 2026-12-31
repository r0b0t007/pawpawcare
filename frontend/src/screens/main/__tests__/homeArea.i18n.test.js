// The home area (CHW-191) reads its strings from src/i18n: English stays
// exactly as before, and switching the app to French re-renders each screen
// in French. User data (pet names, record titles) is interpolated, never
// translated.

jest.mock('@expo/vector-icons', () => ({ MaterialCommunityIcons: () => null }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
});
jest.mock('../../../hooks/useToday', () => ({ useToday: () => new Date('2026-10-15T10:00:00') }));
jest.mock('../../../services/analytics', () => ({ track: jest.fn() }));
jest.mock('../../../services/imagePicker', () => ({ pickRecordImage: jest.fn() }));

let mockStore = {};
// The reminder screens show the CHW-230 notifications banner, which reads the
// signed-in user; allowed here, so it stays hidden.
jest.mock('../../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, registerPushDevice: jest.fn() }) }));
jest.mock('../../../services/notifications', () => ({
  ...jest.requireActual('../../../services/notifications'),
  getNotificationPermission: jest.fn(() => Promise.resolve({ status: 'granted', canAskAgain: true })),
}));
const mockWithoutPets = ({ pets, reminders, ...rest }) => rest;
jest.mock('../../../hooks/useReminders', () => ({ useReminders: () => mockStore.reminders, useRefreshRemindersOnFocus: jest.fn() }));
jest.mock('../../../hooks/usePetRecords', () => ({ usePetRecords: () => mockStore.pets }));
jest.mock('../../../context/DataContext', () => ({
  useData: () => mockWithoutPets(mockStore),
}));

import React from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import i18n from '../../../i18n';
import HealthHubScreen from '../HealthHubScreen';
import VaccinationTrackerScreen from '../VaccinationTrackerScreen';
import RemindersScreen from '../RemindersScreen';
import NotificationsScreen from '../NotificationsScreen';
import MedicalRecordsScreen from '../MedicalRecordsScreen';
import { milestoneLabel } from '../../../hooks/useGamification';
import { resetNotificationPermissionForTests } from '../../../hooks/useNotificationPermission';
import { getNotificationPermission } from '../../../services/notifications';
import { setPref } from '../../../services/prefs';
import { petHealthStatus } from '../../../components/petStatus';
import { medicationStreakLabel } from '../../../utils/streaks';

jest.mock('../../../hooks/useRefetchOnFocus', () => ({ useRefetchOnFocus: jest.fn() }));
// The delete confirmation opens a dialog, which needs a gesture root.
jest.mock('react-native-gesture-handler', () => {
  const chain = new Proxy({}, { get: () => () => chain });
  return {
    Gesture: { Pan: () => chain },
    GestureDetector: ({ children }) => children,
    GestureHandlerRootView: ({ children }) => children,
  };
});
const mockNotificationsQuery = jest.fn();
jest.mock('../../../hooks/useNotifications', () => ({
  useNotificationsQuery: () => mockNotificationsQuery(),
  useUnreadCount: () => ({ data: 0, isStale: false, refetch: jest.fn() }),
}));
jest.mock('../../../components/Toast', () => ({ showToast: jest.fn(), ToastHost: () => null }));
const mockVaultQuery = jest.fn();
jest.mock('../../../hooks/useVault', () => ({ useVaultQuery: () => mockVaultQuery() }));
const EMPTY_VAULT = { clinics: [], appointments: [], documents: [] };
const noop = () => Promise.resolve(true);
const BISCUIT = {
  id: 'p1', name: 'Biscuit', type: 'dog', colorIndex: 0,
  vaccinations: [{ id: 'v1', name: 'Rabies', status: 'overdue', dueDate: '2026-10-01' }],
  medications: [],
};
const navigation = { navigate: jest.fn(), goBack: jest.fn(), addListener: jest.fn(() => jest.fn()) };
const texts = (tree) => tree.root.findAllByType(Text).map((t) => [].concat(t.props.children).join(''));

let tree;
async function render(element) {
  await act(async () => {
    tree = TestRenderer.create(element);
  });
  return texts(tree);
}

async function inFrench(fn) {
  await act(async () => {
    await i18n.changeLanguage('fr');
  });
  try {
    await fn();
  } finally {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  }
}

beforeEach(async () => {
  resetNotificationPermissionForTests();
  getNotificationPermission.mockResolvedValue({ status: 'granted', canAskAgain: true });
  await setPref('careReminders', true);
  mockVaultQuery.mockReturnValue({ data: EMPTY_VAULT, isError: false, isFetching: false, refetch: jest.fn() });
  mockNotificationsQuery.mockReturnValue({
    data: { notifications: [], unreadCount: 0 }, isLoading: false, isError: false, isFetching: false, refetch: jest.fn(),
  });
  mockStore = {
    pets: [BISCUIT],
    reminders: [],
    lastSyncedAt: null,
    addVaccination: noop,
    markVaccinationComplete: noop,
    deleteVaccination: noop,
    addReminder: noop,
    updateReminder: noop,
    deleteReminder: noop,
    markNotificationRead: noop,
    snoozeNotification: noop,
    dismissNotification: noop,
    addClinic: noop, deleteClinic: noop, addAppointment: noop, deleteAppointment: noop,
    addDocument: noop, deleteDocument: noop, getDocumentUrl: noop, extractDocument: noop, applyExtraction: noop,
  };
});
afterEach(() => {
  act(() => tree?.unmount());
  tree = undefined;
});

test('Health', async () => {
  const shown = await render(<HealthHubScreen navigation={navigation} />);
  expect(shown).toContain('Health');
  expect(shown).toContain('Biscuit · was due Thu, Oct 1');
  await inFrench(async () => {
    expect(texts(tree)).toContain('Santé');
    expect(texts(tree)).toContain('Coffre médical de Biscuit');
  });
});

test('Health Add record -> Medication / Weight passes deep-link sheet intent to PetProfile', async () => {
  navigation.navigate.mockClear();
  await render(<HealthHubScreen navigation={navigation} />);

  const addBtn = tree.root.find((n) => n.props.label === 'Add record' && typeof n.props.onPress === 'function');
  await act(async () => { addBtn.props.onPress(); });

  const medChip = tree.root.find((n) => n.props.accessibilityRole === 'radio' && n.props.label === 'Medication');
  await act(async () => { medChip.props.onPress(); });

  const contBtn = tree.root.find((n) => n.props.label === 'Continue' && typeof n.props.onPress === 'function');
  await act(async () => { contBtn.props.onPress(); });

  expect(navigation.navigate).toHaveBeenCalledWith('Pets', {
    screen: 'PetProfile',
    initial: false,
    params: expect.objectContaining({
      petId: 'p1',
      initialSegment: 'health',
      openSheet: 'medication',
      openNonce: expect.any(Number),
    }),
  });
});

test('Health pet filter shows reminders for the selected pet', async () => {
  const MILO = { id: 'p2', name: 'Milo', type: 'cat', colorIndex: 1, vaccinations: [], medications: [] };
  mockStore.pets = [BISCUIT, MILO];
  mockStore.reminders = [
    { id: 'r1', pet_id: 'p1', title: 'Biscuit flea drops', enabled: true, type: 'medication', schedule_type: 'recurring', next_fire_at: '2026-10-16T09:00:00' },
    { id: 'r2', pet_id: 'p2', title: 'Milo ear drops', enabled: true, type: 'medication', schedule_type: 'recurring', next_fire_at: '2026-10-16T10:00:00' },
    { id: 'r3', pet_id: null, title: 'Order pet food', enabled: true, type: 'custom', schedule_type: 'recurring', next_fire_at: '2026-10-16T11:00:00' },
  ];
  const shownAll = await render(<HealthHubScreen navigation={navigation} />);
  expect(shownAll).toEqual(expect.arrayContaining(['Biscuit flea drops', 'Milo ear drops', 'Order pet food']));

  const miloChip = tree.root.find((n) => n.props.accessibilityRole === 'radio' && n.props.accessibilityLabel === 'Milo');
  await act(async () => { miloChip.props.onPress(); });

  const shownMilo = texts(tree);
  expect(shownMilo).toContain('Milo ear drops');
  expect(shownMilo).not.toContain('Biscuit flea drops');
  expect(shownMilo).not.toContain('Order pet food');
});

test('Health keeps calendar date visible on far-off one-off reminders while omitting duplicate date on vaccines', async () => {
  mockStore.pets = [{
    ...BISCUIT,
    vaccinations: [{ id: 'v-far', name: 'Annual Rabies', dueDate: '2027-12-25', status: 'upcoming' }],
  }];
  mockStore.reminders = [
    { id: 'r-far', pet_id: 'p1', title: 'Dental checkup reminder', enabled: true, type: 'custom', schedule_type: 'once', next_fire_at: '2027-03-12T09:00:00' },
  ];
  const shown = await render(<HealthHubScreen navigation={navigation} />);
  expect(shown).toContain('Dental checkup reminder');
  expect(shown.some((s) => /Mar 12, 2027/.test(s))).toBe(true);
  expect(shown.some((s) => /Dec 25, 2027/.test(s))).toBe(true);
  expect(shown.some((s) => /^on Dec 25$/i.test(s))).toBe(false);
});

test('Vaccines', async () => {
  const shown = await render(<VaccinationTrackerScreen navigation={navigation} route={{ params: { petId: 'p1' } }} />);
  expect(shown).toContain('Rabies needs booking');
  expect(shown).toContain('Was due Oct 1, 2026');
  await inFrench(async () => {
    expect(texts(tree)).toContain('Rendez-vous à prendre : Rabies');
  });
});

test('Reminders', async () => {
  mockStore.reminders = [
    { id: 'r1', title: 'Flea drops', enabled: true, schedule_type: 'recurring', recurrence: 'weekly', time_of_day: '09:00', pet_id: 'p1' },
  ];
  const shown = await render(<RemindersScreen navigation={navigation} />);
  expect(shown).toContain('Biscuit · Weekly at 9:00 AM');
  await inFrench(async () => {
    // The server's title is shown as-is; only the app's words change.
    expect(texts(tree)).toContain('Flea drops');
    expect(texts(tree)).toContain('Biscuit · Toutes les semaines à 9:00');
  });
});

test('Notifications', async () => {
  const shown = await render(<NotificationsScreen navigation={navigation} />);
  expect(shown).toContain("You're all caught up");
  await inFrench(async () => {
    expect(texts(tree)).toContain('Vous êtes à jour');
  });
});

// The list loads on its own now: never "all caught up" before it has.
test('Notifications show they are loading, then a retry if the load failed', async () => {
  mockNotificationsQuery.mockReturnValue({ data: undefined, isLoading: true, isError: false, isFetching: true, refetch: jest.fn() });
  let shown = await render(<NotificationsScreen navigation={navigation} />);
  const spinner = () => tree.root.findAllByType(ActivityIndicator).some((n) => n.props.accessibilityLabel === 'Loading…');
  expect(spinner()).toBe(true);
  expect(shown).not.toContain("You're all caught up");

  const refetch = jest.fn();
  mockNotificationsQuery.mockReturnValue({ data: undefined, isLoading: false, isError: true, isFetching: false, refetch });
  await act(async () => tree.update(<NotificationsScreen navigation={navigation} />));
  shown = texts(tree);
  expect(shown).toContain("Couldn't load your notifications.");
  expect(shown).not.toContain("You're all caught up");
  const retry = tree.root.findAll((n) => n.props.label === 'Retry' && typeof n.props.onPress === 'function')[0];
  await act(async () => retry.props.onPress());
  expect(refetch).toHaveBeenCalled();

  // Retrying: loading again, not the same error.
  mockNotificationsQuery.mockReturnValue({ data: undefined, isLoading: false, isError: true, isFetching: true, refetch });
  await act(async () => tree.update(<NotificationsScreen navigation={navigation} />));
  expect(spinner()).toBe(true);
  expect(texts(tree)).not.toContain("Couldn't load your notifications.");
});

// A background re-read that fails keeps the list it has, even an empty one.
test('Notifications keep a loaded empty list when a re-read fails', async () => {
  mockNotificationsQuery.mockReturnValue({
    data: { notifications: [], unreadCount: 0 }, isLoading: false, isError: true, isFetching: false, refetch: jest.fn(),
  });
  const shown = await render(<NotificationsScreen navigation={navigation} />);
  expect(shown).toContain("You're all caught up");
  expect(shown).not.toContain("Couldn't load your notifications.");
});

test('Medical records', async () => {
  const shown = await render(
    <MedicalRecordsScreen navigation={navigation} route={{ params: { petId: 'p1', petName: 'Biscuit' } }} />,
  );
  expect(shown).toContain("Start Biscuit's vault");
  await inFrench(async () => {
    expect(texts(tree)).toContain('Créez le coffre de Biscuit');
  });
});

// The vault loads when the screen opens: placeholders first, a retry if the
// first load failed (placeholders again while it runs), and a failed re-read
// keeps what is shown.
test('Medical records show loading, a retry, then the records', async () => {
  const records = () => <MedicalRecordsScreen navigation={navigation} route={{ params: { petId: 'p1', petName: 'Biscuit' } }} />;
  const placeholders = () => tree.root.findAll((n) => n.props.accessibilityLabel === 'Loading records' && n.props.children).length > 0;

  mockVaultQuery.mockReturnValue({ data: undefined, isError: false, isFetching: true, refetch: jest.fn() });
  await render(records());
  expect(placeholders()).toBe(true);

  const refetch = jest.fn(() => Promise.resolve({ isError: false }));
  mockVaultQuery.mockReturnValue({ data: undefined, isError: true, isFetching: false, refetch });
  await act(async () => tree.update(records()));
  expect(texts(tree)).toContain("We couldn't open the vault");
  const retry = tree.root.findAll((n) => n.props.label === 'Try again' && typeof n.props.onPress === 'function')[0];
  await act(async () => retry.props.onPress());
  expect(refetch).toHaveBeenCalled();

  mockVaultQuery.mockReturnValue({ data: undefined, isError: true, isFetching: true, refetch });
  await act(async () => tree.update(records()));
  expect(placeholders()).toBe(true);
  expect(texts(tree)).not.toContain("We couldn't open the vault");

  mockVaultQuery.mockReturnValue({
    data: { ...EMPTY_VAULT, documents: [{ id: 'd1', petId: 'p1', title: 'Bloodwork', category: 'lab', extractionStatus: 'none' }] },
    isError: true, isFetching: false, refetch,
  });
  await act(async () => tree.update(records()));
  expect(texts(tree)).toContain('Bloodwork');
  expect(texts(tree)).not.toContain("We couldn't open the vault");
});

// Opening re-reads the vault: if that fails over records from the cache, the
// screen says so rather than passing them off as current.
test('Medical records say when a re-read fails over cached records', async () => {
  const { showToast } = require('../../../components/Toast');
  showToast.mockClear();
  const shown = { ...EMPTY_VAULT, documents: [{ id: 'd1', petId: 'p1', title: 'Bloodwork', category: 'lab', extractionStatus: 'none' }] };
  const records = () => <MedicalRecordsScreen navigation={navigation} route={{ params: { petId: 'p1', petName: 'Biscuit' } }} />;
  mockVaultQuery.mockReturnValue({ data: shown, isError: false, isFetching: true, errorUpdatedAt: 0, refetch: jest.fn() });
  await render(records());
  expect(showToast).not.toHaveBeenCalled();

  mockVaultQuery.mockReturnValue({ data: shown, isError: true, isFetching: false, errorUpdatedAt: 1000, refetch: jest.fn() });
  await act(async () => tree.update(records()));
  expect(showToast).toHaveBeenCalledWith("Couldn't refresh the vault. Showing what was already here.");
  expect(texts(tree)).toContain('Bloodwork');
});

// The screen can stay mounted under a tab: a focus re-read only once stale.
test('Medical records re-read on focus only once the vault is stale', async () => {
  const { useRefetchOnFocus } = require('../../../hooks/useRefetchOnFocus');
  const refetch = jest.fn();
  mockVaultQuery.mockReturnValue({ data: EMPTY_VAULT, isError: false, isFetching: false, isStale: false, refetch });
  await render(<MedicalRecordsScreen navigation={navigation} route={{ params: { petId: 'p1', petName: 'Biscuit' } }} />);

  expect(useRefetchOnFocus).toHaveBeenCalledWith(refetch, { isStale: false });
});

// DataContext takes the row out of the vault; the screen only confirms.
test('Medical records delete through DataContext and say so', async () => {
  const deleteDocument = jest.fn(() => Promise.resolve(true));
  mockStore.deleteDocument = deleteDocument;
  mockVaultQuery.mockReturnValue({
    data: { ...EMPTY_VAULT, documents: [{ id: 'd1', petId: 'p1', title: 'Bloodwork', category: 'lab', extractionStatus: 'none' }] },
    isError: false, isFetching: false, refetch: jest.fn(),
  });
  await render(<MedicalRecordsScreen navigation={navigation} route={{ params: { petId: 'p1', petName: 'Biscuit' } }} />);

  const remove = tree.root.findAll((n) => n.props.accessibilityLabel === 'Delete Bloodwork' && typeof n.props.onPress === 'function')[0];
  await act(async () => remove.props.onPress());
  const dialog = tree.root.findAll((n) => typeof n.props.onConfirm === 'function' && n.props.visible)[0];
  await act(async () => dialog.props.onConfirm());

  expect(deleteDocument).toHaveBeenCalledWith('p1', 'd1');
});

test('Health gates scheduled reminder badges on OS notification permission and refreshes careReminders on focus', async () => {
  mockStore.reminders = [
    { id: 'r1', pet_id: 'p1', title: 'Morning walk', enabled: true, type: 'custom', schedule_type: 'recurring', next_fire_at: '2026-10-16T08:00:00' },
  ];

  // OS permission undetermined: never claim "Scheduled on this device".
  getNotificationPermission.mockResolvedValue({ status: 'undetermined', canAskAgain: true });
  let shown = await render(<HealthHubScreen navigation={navigation} />);
  expect(shown).toContain('Notifications off');
  expect(shown).not.toContain('Scheduled on this device');
  expect(shown.some((s) => s.startsWith('Scheduled ·'))).toBe(false);
  act(() => tree.unmount());
  tree = undefined;

  // OS permission granted + careReminders pref on: shows scheduled caption & pill.
  resetNotificationPermissionForTests();
  getNotificationPermission.mockResolvedValue({ status: 'granted', canAskAgain: true });
  let focusCb;
  const focusNav = {
    ...navigation,
    addListener: jest.fn((event, cb) => {
      if (event === 'focus') focusCb = cb;
      return jest.fn();
    }),
  };
  shown = await render(<HealthHubScreen navigation={focusNav} />);
  expect(shown).toContain('Scheduled on this device');
  expect(shown.some((s) => s.startsWith('Scheduled ·'))).toBe(true);
  expect(shown).not.toContain('Notifications off');

  // User turns Care reminders off on Profile and returns to Health: focus refreshes the pill.
  await setPref('careReminders', false);
  await act(async () => {
    focusCb?.();
    await Promise.resolve();
  });
  expect(texts(tree)).toContain('Notifications off');
  expect(texts(tree)).not.toContain('Scheduled on this device');
});

test('shared labels: status, milestones, streaks', async () => {
  expect(petHealthStatus(BISCUIT.vaccinations).label).toBe('Vaccine overdue');
  expect(milestoneLabel('anniversary_2')).toBe('2 years together');
  expect(medicationStreakLabel({ current: 3, longest: 3, coveredToday: true })).toBe('3-day streak');
  await inFrench(async () => {
    expect(petHealthStatus(BISCUIT.vaccinations).label).toBe('Vaccin en retard');
    expect(milestoneLabel('anniversary_2')).toBe('2 ans ensemble');
    expect(medicationStreakLabel({ current: 3, longest: 3, coveredToday: true })).toBe('Série de 3 jours');
  });
});

test('touch targets >= 44pt on Notifications "Manage" link and Medical Records "+ Add" / call buttons', async () => {
  await render(<NotificationsScreen navigation={navigation} />);
  const manageBtn = tree.root.find((n) => n.props.accessibilityRole === 'link' && typeof n.props.onPress === 'function');
  const manageStyle = StyleSheet.flatten(manageBtn.props.style({ pressed: false }));
  expect(manageStyle.minHeight).toBeGreaterThanOrEqual(44);
  expect(manageStyle.minWidth).toBeGreaterThanOrEqual(44);
  act(() => tree.unmount());
  tree = undefined;

  mockVaultQuery.mockReturnValue({
    data: {
      documents: [],
      appointments: [{ id: 'a1', title: 'Spring Wellness Exam', scheduledAt: '2027-01-07T10:30:00Z', status: 'scheduled' }],
      clinics: [{ id: 'c1', name: 'Sunny Paws Vet Clinic', vetName: 'Dr. Claire Martin', phone: '+1-555-0142' }],
    },
    isError: false, isFetching: false, refetch: jest.fn(),
  });
  await render(<MedicalRecordsScreen navigation={navigation} route={{ params: { petId: 'p1', petName: 'Biscuit' } }} />);

  const addVisitBtn = tree.root.find((n) => n.props.accessibilityLabel === 'Log a vet visit' && typeof n.props.onPress === 'function');
  const addVisitStyle = StyleSheet.flatten(addVisitBtn.props.style({ pressed: false }));
  expect(addVisitStyle.minHeight).toBeGreaterThanOrEqual(44);
  expect(addVisitStyle.minWidth).toBeGreaterThanOrEqual(44);

  const callBtn = tree.root.find((n) => n.props.accessibilityLabel === 'Call Sunny Paws Vet Clinic' && typeof n.props.onPress === 'function');
  const callStyle = StyleSheet.flatten(callBtn.props.style);
  expect(callStyle.width).toBeGreaterThanOrEqual(44);
  expect(callStyle.height).toBeGreaterThanOrEqual(44);

  // At large Dynamic Type, clinic title/phone unwrap cleanly rather than truncating to 1 line.
  const RN = require('react-native');
  jest.spyOn(RN, 'useWindowDimensions').mockReturnValue({ width: 375, height: 667, scale: 2, fontScale: 2.0 });
  try {
    await render(<MedicalRecordsScreen navigation={navigation} route={{ params: { petId: 'p1', petName: 'Biscuit' } }} />);
    const clinicTitle = tree.root.findAllByType(Text).find((n) => [].concat(n.props.children).join('') === 'Sunny Paws Vet Clinic');
    expect(clinicTitle.props.numberOfLines).toBeUndefined();
  } finally {
    jest.restoreAllMocks();
  }
});

test('Reminders places its ScreenHeader inside ScrollView so the header scrolls away on small screens', async () => {
  await render(<RemindersScreen navigation={navigation} />);
  const scrollView = tree.root.findByType(ScrollView);
  const heading = scrollView.find((n) => n.type === Text && n.props.accessibilityRole === 'header');
  expect([].concat(heading.props.children).join('')).toBe('Reminders');
});
