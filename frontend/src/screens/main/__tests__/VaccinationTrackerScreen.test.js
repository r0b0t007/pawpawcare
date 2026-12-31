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
import { Platform, ScrollView, StyleSheet, Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import VaccinationTrackerScreen from '../VaccinationTrackerScreen';
import { showToast } from '../../../components/Toast';
import { TextField } from '../../../components';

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

test('reschedule sheet keeps picker and Save inside a scrollable view, avoids name autoFocus, and scrolls to the inline picker on iOS only', () => {
  const originalOS = Platform.OS;
  const setOS = (os) => Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });
  const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => {});
  let tree;
  try {
    setOS('ios');
    act(() => {
      tree = TestRenderer.create(
        <VaccinationTrackerScreen route={{ params: { petId: 'p1' } }} navigation={navigation} />,
      );
    });

    const rescheduleBtn = tree.root.find(
      (n) => n.props.accessibilityLabel === 'Reschedule Rabies' && typeof n.props.onPress === 'function',
    );
    act(() => rescheduleBtn.props.onPress());

    const sheet = tree.root.find((n) => n.props.testID === 'sheet');
    const sheetScroll = sheet.findByType(ScrollView);
    expect(sheetScroll.props.keyboardShouldPersistTaps).toBe('handled');
    // Rescheduling should not steal focus / pop the keyboard on the already-filled vaccine name.
    expect(sheet.findByType(TextField).props.autoFocus).toBe(false);

    // Measure the Due Date container and open the inline picker -> content size change scrolls to it.
    const dueDateBtn = sheetScroll.find(
      (n) => typeof n.props.accessibilityLabel === 'string' && n.props.accessibilityLabel.startsWith('Due date,'),
    );
    let dueDateWrap = dueDateBtn.parent;
    while (dueDateWrap && typeof dueDateWrap.props?.onLayout !== 'function') {
      dueDateWrap = dueDateWrap.parent;
    }
    act(() => dueDateWrap.props.onLayout({ nativeEvent: { layout: { y: 150, height: 130 } } }));
    act(() => dueDateBtn.props.onPress());
    // With the inline iOS picker open, Save moves inside the ScrollView so the picker gets full viewport room.
    expect(sheet.findByType(ScrollView).find((n) => n.props.label === 'Save date')).toBeTruthy();
    // First content size change (header + Save before SwiftUI wheel measures) scrolls; second change
    // (after wheel measures) re-scrolls cleanly, and manual drag cancels further auto-scrolling.
    act(() => sheet.findByType(ScrollView).props.onContentSizeChange(327, 460));
    act(() => sheet.findByType(ScrollView).props.onContentSizeChange(327, 680));
    expect(scrollTo).toHaveBeenCalledTimes(2);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 280, animated: true });

    scrollTo.mockClear();
    act(() => sheet.findByType(ScrollView).props.onScrollBeginDrag());
    act(() => sheet.findByType(ScrollView).props.onContentSizeChange(327, 720));
    expect(scrollTo).not.toHaveBeenCalled();
    act(() => tree.unmount());
    tree = null;

    // On Android the picker is a native modal dialog, so opening it does not trigger scrollTo.
    scrollTo.mockClear();
    setOS('android');
    act(() => {
      tree = TestRenderer.create(
        <VaccinationTrackerScreen route={{ params: { petId: 'p1' } }} navigation={navigation} />,
      );
    });
    const androidReschedule = tree.root.find(
      (n) => n.props.accessibilityLabel === 'Reschedule Rabies' && typeof n.props.onPress === 'function',
    );
    act(() => androidReschedule.props.onPress());
    const androidScroll = tree.root.find((n) => n.props.testID === 'sheet').findByType(ScrollView);
    const androidDueBtn = androidScroll.find(
      (n) => typeof n.props.accessibilityLabel === 'string' && n.props.accessibilityLabel.startsWith('Due date,'),
    );
    act(() => androidDueBtn.props.onPress());
    act(() => androidScroll.props.onContentSizeChange(327, 420));
    expect(scrollTo).not.toHaveBeenCalled();
  } finally {
    setOS(originalOS);
    act(() => tree?.unmount());
    scrollTo.mockRestore();
  }
});

test('completed vaccine row title does not stretch vertically via flex:1 so items stay centered', () => {
  mockPets = [{
    id: 'p1',
    name: 'Milo',
    type: 'dog',
    color: '#ffddb8',
    vaccinations: [
      { id: 'v-done', name: 'Bordetella', status: 'completed', administeredDate: '2026-07-01' },
    ],
  }];
  let tree;
  act(() => {
    tree = TestRenderer.create(
      <VaccinationTrackerScreen route={{ params: { petId: 'p1' } }} navigation={navigation} />,
    );
  });

  const titleNode = tree.root.findAllByType(Text).find((n) => flat(n) === 'Bordetella');
  expect(titleNode).toBeTruthy();
  const titleStyle = StyleSheet.flatten(titleNode.props.style);
  expect(titleStyle.flex).toBeUndefined();
  act(() => tree.unmount());
});
