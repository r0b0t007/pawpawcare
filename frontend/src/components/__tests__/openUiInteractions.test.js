jest.mock('@expo/vector-icons', () => {
  const React = require('react');
  return {
    MaterialCommunityIcons: (props) => React.createElement('Icon', props),
  };
});
const capturedPanHandlers = {};
jest.mock('react-native-gesture-handler', () => {
  const chain = new Proxy(
    {},
    {
      get(_target, prop) {
        return (fn) => {
          if (typeof fn === 'function') capturedPanHandlers[prop] = fn;
          return chain;
        };
      },
    },
  );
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
import { AccessibilityInfo, ScrollView, Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import WeightSparkline, { sparklineLabels } from '../../screens/main/petProfile/WeightSparkline';
import WeightRuler, { clampWeight, rulerWindow } from '../WeightRuler';
import Button from '../Button';
import NotificationPreviewCard from '../NotificationPreviewCard';
import ConfirmDialog from '../ConfirmDialog';
import DocumentReadProgress from '../DocumentReadProgress';
import { useCompletedPulse } from '../../hooks/useCompletedPulse';
import { ui, type } from '../../theme';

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
  Object.keys(capturedPanHandlers).forEach((k) => delete capturedPanHandlers[k]);
});

describe('WeightSparkline interactive inspection', () => {
  const weights = [
    { id: 'w1', value: 11.4, loggedAt: '2026-08-10' },
    { id: 'w2', value: 11.8, loggedAt: '2026-09-12' },
    { id: 'w3', value: 12.1, loggedAt: '2026-10-15' },
  ];

  test('exposes each bar as an accessible button, toggles tooltip on tap, announces commit, and clamps on deletion', () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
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
    expect(announce).toHaveBeenCalledWith(expect.stringContaining('11.4 kg'));
    expect(texts(tree).some((t) => t.includes('11.4 kg'))).toBe(true);
    expect(buttons(tree)[0].props.accessibilityState).toEqual({ selected: true });

    // Tapping the same bar again clears the inspection tooltip cleanly.
    act(() => { buttons(tree)[0].props.onPress(); });
    expect(texts(tree)).toContain('Drag or tap a bar to inspect');

    // Pan gesture registers onStart (not onBegin) so plain taps/scrolls never trigger scrub.
    expect(capturedPanHandlers.onBegin).toBeUndefined();
    expect(typeof capturedPanHandlers.onStart).toBe('function');
    expect(typeof capturedPanHandlers.onEnd).toBe('function');

    // Selecting last bar then deleting entries underneath never crashes.
    act(() => { buttons(tree)[2].props.onPress(); });
    act(() => {
      tree.update(<WeightSparkline weights={[weights[0]]} unit="kg" />);
    });
    expect(buttons(tree)).toHaveLength(1);
    announce.mockRestore();
    act(() => tree.unmount());
  });

  test('sparklineLabels uses one consistent compact single-line format across EN, FR, and ES', async () => {
    const i18n = require('../../i18n').default;
    const prev = i18n.language;
    const mixedEntries = [
      { loggedAt: '2026-10-31' },
      { loggedAt: '2026-12-01' },
      { loggedAt: '2026-12-28' },
      { loggedAt: '2026-12-31' },
    ];
    const distinctEntries = [
      { loggedAt: '2026-08-10' },
      { loggedAt: '2026-09-12' },
      { loggedAt: '2026-10-15' },
    ];
    try {
      await act(async () => { await i18n.changeLanguage('en'); });
      expect(sparklineLabels(distinctEntries)).toEqual(['AUG', 'SEP', 'OCT']);
      expect(sparklineLabels(mixedEntries)).toEqual(['10/31', '12/1', '12/28', '12/31']);

      await act(async () => { await i18n.changeLanguage('fr'); });
      const frMixed = sparklineLabels(mixedEntries);
      expect(frMixed).toEqual(['31/10', '01/12', '28/12', '31/12']);
      expect(frMixed.every((l) => !l.includes('\n') && l.length <= 5)).toBe(true);

      await act(async () => { await i18n.changeLanguage('es'); });
      const esMixed = sparklineLabels(mixedEntries);
      expect(esMixed).toEqual(['31/10', '1/12', '28/12', '31/12']);
      expect(esMixed.every((l) => !l.includes('\n') && l.length <= 5)).toBe(true);
    } finally {
      await act(async () => { await i18n.changeLanguage(prev); });
    }
  });

  test('typography scale keeps descender-safe lineHeight ratios for 200% font scaling', () => {
    const tightTokens = Object.entries(type)
      .filter(([, style]) => style.lineHeight / style.fontSize < 1.29)
      .map(([token, style]) => `${token} (${style.lineHeight}/${style.fontSize})`);
    expect(tightTokens).toEqual([]);
  });
});

describe('WeightRuler horizontal picker', () => {
  test('clamps needle range to server bounds and supports small-pet weights accurately', () => {
    expect(clampWeight(0.02, 'kg')).toBe(0.1);
    expect(clampWeight(1500, 'kg')).toBe(1000);
    expect(clampWeight(12.34, 'kg')).toBe(12.3);
    expect(clampWeight(20.3, 'lbs')).toBe(20.4);
    const kgWin = rulerWindow(14.2, 'kg');
    expect(kgWin.start).toBeLessThanOrEqual(14.2);
    expect(kgWin.end).toBeGreaterThanOrEqual(14.2);
    const lbWin = rulerWindow(30, 'lbs');
    expect(lbWin.step).toBe(0.2);
  });

  test('shows placeholder when empty and displays unclamped typed weights (small pets & heavy breeds)', () => {
    let tree;
    act(() => {
      tree = TestRenderer.create(<WeightRuler value="" unit="kg" onChange={jest.fn()} />);
    });
    expect(texts(tree)).toContain('—');

    act(() => {
      tree.update(<WeightRuler value="0.03" unit="kg" onChange={jest.fn()} />);
    });
    expect(texts(tree)).toContain('0.03');

    act(() => {
      tree.update(<WeightRuler value="120.5" unit="kg" onChange={jest.fn()} />);
    });
    expect(texts(tree)).toContain('120.5');
    act(() => tree.unmount());
  });

  test('flick momentum reports scrubbing state and commits the final resting weight under the needle', () => {
    jest.useFakeTimers();
    const onChange = jest.fn();
    const onScrubbingChange = jest.fn();
    let tree;
    act(() => {
      tree = TestRenderer.create(
        <WeightRuler
          value="14.2"
          unit="kg"
          seedValue={14.2}
          onChange={onChange}
          onScrubbingChange={onScrubbingChange}
        />,
      );
    });
    const win = rulerWindow(14.2, 'kg'); // start = 8.0, step = 0.1
    const scroll = tree.root.findByType(ScrollView);

    // Begin drag -> reports scrubbing=true, preview only, lift finger at 14.4,
    // momentum starts and coasts to 15.6 -> only 15.6 is committed on momentum end!
    act(() => { scroll.props.onScrollBeginDrag(); });
    expect(onScrubbingChange).toHaveBeenLastCalledWith(true);
    act(() => { scroll.props.onScroll({ nativeEvent: { contentOffset: { x: Math.round((14.4 - win.start) / win.step) * 10 } } }); });
    expect(onChange).not.toHaveBeenCalled();
    expect(texts(tree)).toContain('14.4');

    act(() => { scroll.props.onScrollEndDrag({ nativeEvent: { contentOffset: { x: Math.round((14.4 - win.start) / win.step) * 10 } } }); });
    act(() => { scroll.props.onMomentumScrollBegin(); });
    act(() => { jest.advanceTimersByTime(100); });
    // Drag-end fallback timer was cancelled by momentum start.
    expect(onChange).not.toHaveBeenCalled();

    const restingOffset = Math.round((15.6 - win.start) / win.step) * 10;
    act(() => { scroll.props.onScroll({ nativeEvent: { contentOffset: { x: restingOffset } } }); });
    act(() => { scroll.props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: restingOffset } } }); });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith('15.6');
    expect(onScrubbingChange).toHaveBeenLastCalledWith(false);

    // Drag without momentum commits cleanly once the settle timer elapses.
    onChange.mockClear();
    const slowOffset = Math.round((14.8 - win.start) / win.step) * 10;
    act(() => { scroll.props.onScrollBeginDrag(); });
    act(() => { scroll.props.onScroll({ nativeEvent: { contentOffset: { x: slowOffset } } }); });
    act(() => { scroll.props.onScrollEndDrag({ nativeEvent: { contentOffset: { x: slowOffset } } }); });
    act(() => { jest.advanceTimersByTime(60); });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith('14.8');
    expect(onScrubbingChange).toHaveBeenLastCalledWith(false);

    // Stepper mid-coast cancels momentum and steps from live preview so late momentum-end cannot clobber it.
    onChange.mockClear();
    act(() => { scroll.props.onScrollBeginDrag(); });
    act(() => { scroll.props.onScroll({ nativeEvent: { contentOffset: { x: Math.round((15.0 - win.start) / win.step) * 10 } } }); });
    act(() => { scroll.props.onScrollEndDrag({ nativeEvent: { contentOffset: { x: Math.round((15.0 - win.start) / win.step) * 10 } } }); });
    act(() => { scroll.props.onMomentumScrollBegin(); });
    act(() => { buttons(tree)[1].props.onPress(); });
    expect(onChange).toHaveBeenLastCalledWith('15.1');
    expect(onScrubbingChange).toHaveBeenLastCalledWith(false);
    // Late momentum-end after stepper cancellation is ignored.
    act(() => { scroll.props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: restingOffset } } }); });
    expect(onChange).toHaveBeenCalledTimes(1);

    // Catching a coasting ruler at 15.6 and releasing on that same tick commits 15.6 (not 14.2).
    onChange.mockClear();
    act(() => { scroll.props.onScrollBeginDrag(); });
    act(() => { scroll.props.onScroll({ nativeEvent: { contentOffset: { x: restingOffset } } }); });
    act(() => { scroll.props.onScrollEndDrag({ nativeEvent: { contentOffset: { x: restingOffset } } }); });
    act(() => { scroll.props.onMomentumScrollBegin(); });
    // User touches ruler mid-momentum to stop it on 15.6 and lifts finger on 15.6.
    act(() => { scroll.props.onScrollBeginDrag(); });
    act(() => { scroll.props.onScrollEndDrag({ nativeEvent: { contentOffset: { x: restingOffset } } }); });
    act(() => { jest.advanceTimersByTime(60); });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith('15.6');

    act(() => tree.unmount());
    jest.useRealTimers();
  });

  test('stepper buttons adjust real values cleanly without clamping jump on tiny or large pets', () => {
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

    // Out-of-ruler large pet (120.5 kg) nudges to 120.6, never jumps back to 100.0.
    act(() => {
      tree.update(<WeightRuler value="120.5" unit="kg" seedValue={14.2} onChange={onChange} />);
    });
    act(() => { buttons(tree)[1].props.onPress(); });
    expect(onChange).toHaveBeenLastCalledWith('120.6');

    // Tiny pet (0.03 kg) uses 0.01 fine step instead of jumping to 0.1.
    act(() => {
      tree.update(<WeightRuler value="0.03" unit="kg" onChange={onChange} />);
    });
    act(() => { buttons(tree)[0].props.onPress(); });
    expect(onChange).toHaveBeenLastCalledWith('0.02');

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
  test('completed overrides caller tinted background with ui.success, disables double-taps, and avoids double haptic', () => {
    const onPress = jest.fn();
    let tree;
    act(() => {
      tree = TestRenderer.create(
        <Button label="Done" onPress={onPress} completed={false} style={{ backgroundColor: ui.accentTint }} />,
      );
    });

    act(() => {
      tree.update(
        <Button label="Given" onPress={onPress} completed style={{ backgroundColor: ui.accentTint }} />,
      );
    });
    // Toast owns the canonical success haptic — Button stays visual-only so it never double-buzzes.
    expect(mockNotificationAsync).not.toHaveBeenCalled();

    const btnNodes = tree.root.findAll((n) => n.props.accessibilityRole === 'button' && n.props.accessibilityState?.disabled === true);
    expect(btnNodes.length).toBeGreaterThan(0);
    // Final backgroundColor in style array must be ui.success (never overridden by caller's ui.accentTint).
    const finalBgWins = btnNodes.some((n) => {
      const flatStyle = [].concat(...(Array.isArray(n.props.style) ? n.props.style : [n.props.style]).flat(3)).filter(Boolean);
      const bgs = flatStyle.map((s) => s.backgroundColor).filter(Boolean);
      return bgs[bgs.length - 1] === ui.success;
    });
    expect(finalBgWins).toBe(true);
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
  test('renders visible Example badge, full preview by default, and hides body in compact mode', () => {
    let tree;
    act(() => { tree = TestRenderer.create(<NotificationPreviewCard />); });
    expect(texts(tree)).toContain('PawPawCare');
    expect(texts(tree)).toContain('Example');
    expect(texts(tree)).toContain('Rabies booster due in 7 days');
    expect(texts(tree).some((t) => t.includes('quiet, on-time reminders'))).toBe(true);

    act(() => { tree.update(<NotificationPreviewCard compact />); });
    expect(texts(tree)).toContain('Example');
    expect(texts(tree)).toContain('Rabies booster due in 7 days');
    expect(texts(tree).some((t) => t.includes('quiet, on-time reminders'))).toBe(false);
    act(() => tree.unmount());
  });

  test('ConfirmDialog wraps body + children preview in a ScrollView with pinned actions', () => {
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
    expect(tree.root.findAllByType(ScrollView).length).toBeGreaterThan(0);
    act(() => tree.unmount());
  });
});

describe('DocumentReadProgress stepped AI reading state', () => {
  test('exposes accessible progressbar role, advances phases over time, and cleans up timers on unmount', () => {
    jest.useFakeTimers();
    let tree;
    act(() => { tree = TestRenderer.create(<DocumentReadProgress />); });
    expect(texts(tree)).toContain('Reading vet document…');
    expect(texts(tree).some((t) => t.includes('Nothing is saved until you tap Apply'))).toBe(true);
    const bars = tree.root.findAll((n) => n.props.accessible === true && n.props.accessibilityRole === 'progressbar');
    expect(bars.length).toBeGreaterThan(0);

    act(() => { jest.advanceTimersByTime(3600); });
    expect(texts(tree)).toContain('Checking vaccines, meds and weight…');

    act(() => { jest.advanceTimersByTime(4500); });
    expect(texts(tree)).toContain('Preparing items for your review…');

    act(() => { tree.unmount(); });
    act(() => { jest.advanceTimersByTime(10000); });
    jest.useRealTimers();
  });
});
