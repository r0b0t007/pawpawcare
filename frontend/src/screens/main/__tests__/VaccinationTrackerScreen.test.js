jest.mock('@expo/vector-icons', () => ({ MaterialCommunityIcons: () => null }));
jest.mock('@expo/ui/community/datetime-picker', () => () => null);
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
});
jest.mock('react-native-gesture-handler', () => {
  const chain = new Proxy({}, { get: () => () => chain });
  return {
    Gesture: { Pan: () => chain },
    GestureDetector: ({ children }) => children,
    GestureHandlerRootView: ({ children }) => children,
  };
});
jest.mock('../../../hooks/useToday', () => ({ useToday: () => new Date('2026-10-15T10:00:00') }));
jest.mock('../../../hooks/useNotificationsPrompt', () => ({
  useNotificationsPrompt: () => ({ maybeAsk: jest.fn(), prompt: null }),
}));
jest.mock('../../../components/Toast', () => ({ showToast: jest.fn(), ToastHost: () => null }));
jest.mock('../../../components/Sheet', () => function Sheet({ visible, title, children }) {
  const { View, Text } = require('react-native');
  return visible ? <View testID="sheet"><Text>{title}</Text>{children}</View> : null;
});
jest.mock('../../../components/ConfirmDialog', () => function ConfirmDialog() { return null; });

let mockPets = [];
const mockAddVaccination = jest.fn();
const mockRescheduleVaccination = jest.fn();
const mockMarkVaccinationComplete = jest.fn();
const mockDeleteVaccination = jest.fn();
const mockTakeFailureNote = jest.fn(() => null);

jest.mock('../../../hooks/usePetRecords', () => ({ usePetRecords: () => mockPets }));
jest.mock('../../../context/DataContext', () => ({
  useData: () => ({
    addVaccination: mockAddVaccination,
    rescheduleVaccination: mockRescheduleVaccination,
    markVaccinationComplete: mockMarkVaccinationComplete,
    deleteVaccination: mockDeleteVaccination,
    takeFailureNote: mockTakeFailureNote,
  }),
}));

import React from 'react';
import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import VaccinationTrackerScreen from '../VaccinationTrackerScreen';
import { showToast } from '../../../components/Toast';

const navigation = { goBack: jest.fn(), navigate: jest.fn(), setParams: jest.fn() };
const flat = (node) => (node.children || []).map((c) => (typeof c === 'string' ? c : flat(c))).join('');
const texts = (tree) => tree.root.findAllByType(Text).map(flat);

const BISCUIT = {
  id: 'p1',
  name: 'Biscuit',
  type: 'dog',
  color: '#ffddb8',
  vaccinations: [
    { id: 'v1', name: 'Rabies', status: 'overdue', dueDate: '2026-10-01' },
    { id: 'v2', name: 'DHPP', status: 'upcoming', dueDate: '2026-11-20' },
  ],
};

beforeEach(() => {
  jest.clearAllMocks();
  mockPets = [BISCUIT];
  mockRescheduleVaccination.mockResolvedValue({ id: 'v1', name: 'Rabies', status: 'upcoming', dueDate: '2026-11-01' });
});

test('handles pet missing -> loaded -> removed without a hooks-order crash', () => {
  mockPets = [];
  let tree;
  act(() => {
    tree = TestRenderer.create(
      <VaccinationTrackerScreen route={{ params: { petId: 'p1' } }} navigation={navigation} />,
    );
  });
  expect(tree.toJSON()).toBeNull();

  mockPets = [BISCUIT];
  act(() => tree.update(
    <VaccinationTrackerScreen route={{ params: { petId: 'p1' } }} navigation={navigation} />,
  ));
  expect(texts(tree)).toContain('Biscuit');

  mockPets = [];
  act(() => tree.update(
    <VaccinationTrackerScreen route={{ params: { petId: 'p1' } }} navigation={navigation} />,
  ));
  expect(tree.toJSON()).toBeNull();
  act(() => tree.unmount());
});

test('opens reschedule sheet from an open row and saves via rescheduleVaccination', async () => {
  let tree;
  act(() => {
    tree = TestRenderer.create(
      <VaccinationTrackerScreen route={{ params: { petId: 'p1' } }} navigation={navigation} />,
    );
  });

  const rescheduleBtn = tree.root.find(
    (n) => n.props.accessibilityLabel === 'Reschedule Rabies' && typeof n.props.onPress === 'function',
  );
  act(() => rescheduleBtn.props.onPress());

  expect(texts(tree)).toContain('Reschedule vaccine');
  const saveBtn = tree.root.find(
    (n) => n.props.label === 'Save date' && typeof n.props.onPress === 'function',
  );
  await act(async () => {
    await saveBtn.props.onPress();
  });

  expect(mockRescheduleVaccination).toHaveBeenCalledWith('p1', 'v1', {
    name: 'Rabies',
    dueDate: '2026-10-01',
  });
  expect(showToast).toHaveBeenCalledWith('Vaccination rescheduled');
  act(() => tree.unmount());
});

test('auto-opens reschedule sheet when navigated from Dashboard with rescheduleVaccinationId', async () => {
  mockRescheduleVaccination.mockResolvedValueOnce(false);
  let tree;
  act(() => {
    tree = TestRenderer.create(
      <VaccinationTrackerScreen
        route={{ params: { petId: 'p1', rescheduleVaccinationId: 'v1' } }}
        navigation={navigation}
      />,
    );
  });

  expect(texts(tree)).toContain('Reschedule vaccine');
  expect(navigation.setParams).toHaveBeenCalledWith({ rescheduleVaccinationId: undefined });
  const saveBtn = tree.root.find(
    (n) => n.props.label === 'Save date' && typeof n.props.onPress === 'function',
  );
  await act(async () => {
    await saveBtn.props.onPress();
  });

  expect(showToast).toHaveBeenCalledWith("Couldn't reschedule the vaccination. Try again.");
  // Sheet stays open for retry on failure.
  expect(texts(tree)).toContain('Reschedule vaccine');
  act(() => tree.unmount());
});

test('omits redundant right-hand relative date when a vaccine is 56+ days away', () => {
  mockPets = [{
    id: 'p1',
    name: 'Milo',
    type: 'dog',
    color: '#ffddb8',
    vaccinations: [
      { id: 'v-far', name: 'Rabies Booster', dueDate: '2029-12-25', status: 'upcoming' },
    ],
  }];
  let tree;
  act(() => {
    tree = TestRenderer.create(
      <VaccinationTrackerScreen route={{ params: { petId: 'p1' } }} navigation={navigation} />,
    );
  });

  const shown = texts(tree);
  expect(shown.some((s) => /Due.*2029/.test(s))).toBe(true);
  expect(shown.some((s) => /^on Dec 25$/i.test(s))).toBe(false);
  act(() => tree.unmount());
});
