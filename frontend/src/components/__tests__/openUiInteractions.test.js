jest.mock('@expo/vector-icons', () => {
  const React = require('react');
  return {
    MaterialCommunityIcons: (props) => React.createElement('Icon', props),
  };
});
jest.mock('react-native-gesture-handler', () => {
  const chain = new Proxy({}, { get: () => () => chain });
  return {
    Gesture: { Pan: () => chain },
    GestureDetector: ({ children }) => children,
    GestureHandlerRootView: ({ children }) => children,
  };
});
const mockSelectionAsync = jest.fn(() => Promise.resolve());
const mockNotificationAsync = jest.fn(() => Promise.resolve());
const mockImpactAsync = jest.fn(() => Promise.resolve());
jest.mock('expo-haptics', () => ({
  selectionAsync: (...args) => mockSelectionAsync(...args),
  notificationAsync: (...args) => mockNotificationAsync(...args),
  impactAsync: (...args) => mockImpactAsync(...args),
  NotificationFeedbackType: { Success: 'success' },
  ImpactFeedbackStyle: { Medium: 'medium', Light: 'light' },
}));

import React from 'react';
import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import WeightSparkline from '../../screens/main/petProfile/WeightSparkline';
import WeightRuler, { clampWeight, rulerWindow } from '../WeightRuler';
import Button from '../Button';
import NotificationPreviewCard from '../NotificationPreviewCard';
import ConfirmDialog from '../ConfirmDialog';
import DocumentReadProgress from '../DocumentReadProgress';
import { useCompletedPulse } from '../../hooks/useCompletedPulse';
import { ui } from '../../theme';

const flat = (node) =>
  (node.children || []).map((c) => (typeof c === 'string' ? c : flat(c))).join('');
const texts = (tree) => tree.root.findAllByType(Text).map(flat);
const buttons = (tree) =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === 'button'
      && typeof n.props.onPress === 'function'
      && n.parent?.props?.onPress !== n.props.onPress,
  );

beforeEach(() => {
  jest.clearAllMocks();
});

describe('WeightSparkline interactive inspection', () => {
  const weights = [
    { id: 'w1', value: 11.4, loggedAt: '2026-08-10' },
    { id: 'w2', value: 11.8, loggedAt: '2026-09-12' },
    { id: 'w3', value: 12.1, loggedAt: '2026-10-15' },
  ];

  test('exposes each bar as an accessible button, toggles tooltip on tap, and clamps on deletion', () => {
    let tree;
    act(() => {
      tree = TestRenderer.create(<WeightSparkline weights={weights} unit="kg" />);
    });

    const barButtons = buttons(tree);
    expect(barButtons).toHaveLength(3);
    expect(barButtons[0].props.accessibilityRole).toBe('button');
    expect(barButtons[0].props.accessibilityLabel).toContain('11.4 kg');
    expect(texts(tree)).toContain('Drag or tap a bar to inspect');

    // Tap first bar -> shows formatted tooltip and commits selection.
    act(() => { barButtons[0].props.onPress(); });
    expect(mockSelectionAsync).toHaveBeenCalledTimes(1);
    expect(texts(tree).some((t) => t.includes('11.4 kg'))).toBe(true);
    expect(buttons(tree)[0].props.accessibilityState).toEqual({ selected: true });

    // Tapping the same bar again clears the inspection tooltip cleanly.
    act(() => { buttons(tree)[0].props.onPress(); });
    expect(texts(tree)).toContain('Drag or tap a bar to inspect');

    // Selecting last bar then deleting entries underneath never crashes.
    act(() => { buttons(tree)[2].props.onPress(); });
    act(() => {
      tree.update(<WeightSparkline weights={[weights[0]]} unit="kg" />);
    });
    expect(buttons(tree)).toHaveLength(1);
    act(() => tree.unmount());
  });
});

describe('WeightRuler horizontal picker', () => {
  test('clamps and windows kg and lbs weights accurately', () => {
    expect(clampWeight(0.1, 'kg')).toBe(0.5);
    expect(clampWeight(150, 'kg')).toBe(100);
    expect(clampWeight(12.34, 'kg')).toBe(12.3);
    expect(clampWeight(20.3, 'lbs')).toBe(20.4);
    const kgWin = rulerWindow(14.2, 'kg');
    expect(kgWin.start).toBeLessThanOrEqual(14.2);
    expect(kgWin.end).toBeGreaterThanOrEqual(14.2);
    const lbWin = rulerWindow(30, 'lbs');
    expect(lbWin.step).toBe(0.2);
  });

  test('stepper buttons adjust by unit step with haptics and stay accessible', () => {
    const onChange = jest.fn();
    let tree;
    act(() => {
      tree = TestRenderer.create(
        <WeightRuler value="14.2" unit="kg" seedValue={14.2} onChange={onChange} />,
      );
    });

    const stepButtons = buttons(tree);
    expect(stepButtons).toHaveLength(2);
    expect(stepButtons[0].props.accessibilityLabel).toContain('Decrease weight');
    expect(stepButtons[1].props.accessibilityLabel).toContain('Increase weight');

    act(() => { stepButtons[1].props.onPress(); });
    expect(onChange).toHaveBeenLastCalledWith('14.3');
    expect(mockSelectionAsync).toHaveBeenCalledTimes(1);

    act(() => { stepButtons[0].props.onPress(); });
    expect(onChange).toHaveBeenLastCalledWith('14.1');

    // lbs switches step to 0.2.
    act(() => {
      tree.update(<WeightRuler value="22.0" unit="lbs" seedValue={22.0} onChange={onChange} />);
    });
    act(() => { buttons(tree)[1].props.onPress(); });
    expect(onChange).toHaveBeenLastCalledWith('22.2');
    act(() => tree.unmount());
  });
});

describe('Button completed checkmark micro-feedback and useCompletedPulse', () => {
  test('completed switches Button to ui.success, disables double-taps, and fires success haptic', () => {
    const onPress = jest.fn();
    let tree;
    act(() => {
      tree = TestRenderer.create(<Button label="Log" onPress={onPress} completed={false} />);
    });
    expect(mockNotificationAsync).not.toHaveBeenCalled();

    act(() => {
      tree.update(<Button label="Given" onPress={onPress} completed />);
    });
    expect(mockNotificationAsync).toHaveBeenCalledWith('success');

    const btnNodes = tree.root.findAll((n) => n.props.accessibilityRole === 'button' && n.props.accessibilityState?.disabled === true);
    expect(btnNodes.length).toBeGreaterThan(0);
    const hasSuccessBg = btnNodes.some((n) => {
      const flatStyle = [].concat(...(Array.isArray(n.props.style) ? n.props.style : [n.props.style]).flat(3)).filter(Boolean);
      return flatStyle.some((s) => s.backgroundColor === ui.success);
    });
    expect(hasSuccessBg).toBe(true);
    act(() => tree.unmount());
  });

  test('useCompletedPulse sets and clears keys on schedule and cleans up on unmount', () => {
    jest.useFakeTimers();
    let api;
    function Harness() {
      api = useCompletedPulse(400);
      return null;
    }
    let tree;
    act(() => { tree = TestRenderer.create(<Harness />); });
    expect(api.isCompleted('m1')).toBe(false);

    act(() => { api.flash('m1'); });
    expect(api.isCompleted('m1')).toBe(true);

    act(() => { jest.advanceTimersByTime(400); });
    expect(api.isCompleted('m1')).toBe(false);

    // Trigger again and unmount before timer fires -> no post-unmount state update.
    act(() => { api.flash('m2'); });
    act(() => { tree.unmount(); });
    act(() => { jest.advanceTimersByTime(500); });
    jest.useRealTimers();
  });
});

describe('NotificationPreviewCard and ConfirmDialog children slot', () => {
  test('renders full preview by default and hides body in compact mode', () => {
    let tree;
    act(() => { tree = TestRenderer.create(<NotificationPreviewCard />); });
    expect(texts(tree)).toContain('PawPawCare');
    expect(texts(tree)).toContain('Rabies booster due in 7 days');
    expect(texts(tree).some((t) => t.includes('quiet, on-time reminders'))).toBe(true);

    act(() => { tree.update(<NotificationPreviewCard compact />); });
    expect(texts(tree)).toContain('Rabies booster due in 7 days');
    expect(texts(tree).some((t) => t.includes('quiet, on-time reminders'))).toBe(false);
    act(() => tree.unmount());
  });

  test('ConfirmDialog renders children preview inside the dialog body', () => {
    let tree;
    act(() => {
      tree = TestRenderer.create(
        <ConfirmDialog
          visible
          title="Get reminders on this phone?"
          message="We'll notify you before vaccines are due."
          onConfirm={jest.fn()}
          onCancel={jest.fn()}
        >
          <NotificationPreviewCard />
        </ConfirmDialog>,
      );
    });
    expect(texts(tree)).toContain('Rabies booster due in 7 days');
    act(() => tree.unmount());
  });
});

describe('DocumentReadProgress stepped AI reading state', () => {
  test('advances reading phases over time and cleans up timers on unmount', () => {
    jest.useFakeTimers();
    let tree;
    act(() => { tree = TestRenderer.create(<DocumentReadProgress />); });
    expect(texts(tree)).toContain('Reading vet document…');
    expect(texts(tree).some((t) => t.includes('Nothing is saved until you tap Apply'))).toBe(true);

    act(() => { jest.advanceTimersByTime(3600); });
    expect(texts(tree)).toContain('Checking vaccines, meds and weight…');

    act(() => { jest.advanceTimersByTime(4500); });
    expect(texts(tree)).toContain('Preparing items for your review…');

    act(() => { tree.unmount(); });
    act(() => { jest.advanceTimersByTime(10000); });
    jest.useRealTimers();
  });
});
