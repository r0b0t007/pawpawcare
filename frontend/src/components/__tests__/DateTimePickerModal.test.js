import React from 'react';
import { Keyboard, Modal, Platform, Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

const mockNativePicker = jest.fn(() => null);
jest.mock('@expo/ui/community/datetime-picker', () => (props) => mockNativePicker(props));

import DateTimePickerModal from '../DateTimePickerModal';
import { dayKey, monthKey } from '../../utils/dates';

const ORIGINAL_OS = Platform.OS;
const setOS = (os) => {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });
};

const pressByText = (tree, label) => {
  const textNode = tree.root.findAllByType(Text).find((n) => n.props.children === label);
  let cur = textNode?.parent;
  while (cur && typeof cur.props?.onPress !== 'function') cur = cur.parent;
  return cur;
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
});

afterEach(() => {
  setOS(ORIGINAL_OS);
  jest.restoreAllMocks();
});

describe('DateTimePickerModal on iOS', () => {
  beforeEach(() => setOS('ios'));

  it('does not auto-dismiss on scroll ticks and reverts draft date on Cancel', () => {
    const initial = new Date(2026, 9, 15, 9, 0, 0);
    const scrolled = new Date(2026, 9, 20, 9, 0, 0);
    const onConfirm = jest.fn();
    const onClose = jest.fn();

    let tree;
    act(() => {
      tree = TestRenderer.create(
        <DateTimePickerModal
          visible
          value={initial}
          mode="date"
          title="Birthday"
          onConfirm={onConfirm}
          onClose={onClose}
        />,
      );
    });

    // Scroll the wheel: updates internal draftDate only, never closes or commits.
    const firstProps = mockNativePicker.mock.calls.at(-1)[0];
    expect(firstProps.value.getTime()).toBe(initial.getTime());
    expect(firstProps.display).toBe('spinner');
    act(() => {
      firstProps.onChange({ type: 'set' }, scrolled);
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(mockNativePicker.mock.calls.at(-1)[0].value.getTime()).toBe(scrolled.getTime());

    // Tapping Cancel discards the draft and never calls onConfirm.
    act(() => {
      pressByText(tree, 'Cancel').props.onPress();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();

    // Closing and reopening starts fresh from `initial`, never the cancelled draft.
    act(() => {
      tree.update(
        <DateTimePickerModal visible={false} value={initial} mode="date" onConfirm={onConfirm} onClose={onClose} />,
      );
    });
    act(() => {
      tree.update(
        <DateTimePickerModal visible value={initial} mode="date" onConfirm={onConfirm} onClose={onClose} />,
      );
    });
    expect(mockNativePicker.mock.calls.at(-1)[0].value.getTime()).toBe(initial.getTime());
    act(() => tree.unmount());
  });

  it('commits the buffered draft date when Done is tapped', () => {
    const initial = new Date(2026, 9, 15, 9, 0, 0);
    const scrolled = new Date(2026, 9, 22, 14, 30, 0);
    const onConfirm = jest.fn();
    const onClose = jest.fn();

    let tree;
    act(() => {
      tree = TestRenderer.create(
        <DateTimePickerModal
          visible
          value={initial}
          mode="datetime"
          onConfirm={onConfirm}
          onClose={onClose}
        />,
      );
    });

    const pickerProps = mockNativePicker.mock.calls.at(-1)[0];
    expect(pickerProps.mode).toBe('datetime');
    act(() => {
      pickerProps.onChange({ type: 'set' }, scrolled);
    });
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      pressByText(tree, 'Done').props.onPress();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0].getTime()).toBe(scrolled.getTime());
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => tree.unmount());
  });

  it('renders inline without a sibling Modal when inline={true}, commits live on scroll, and reverts to snapshot on Cancel', () => {
    const initial = new Date(2026, 9, 15, 9, 0, 0);
    const scrolled = new Date(2026, 9, 28, 9, 0, 0);
    const onConfirm = jest.fn();
    const onClose = jest.fn();
    let inlineTree;
    act(() => {
      inlineTree = TestRenderer.create(
        <DateTimePickerModal visible value={initial} mode="date" inline onConfirm={onConfirm} onClose={onClose} />,
      );
    });
    expect(inlineTree.root.findAllByType(Modal)).toHaveLength(0);
    expect(mockNativePicker).toHaveBeenCalled();

    // Scrolling in inline mode commits immediately so tapping parent Save uses the new date.
    const pickerProps = mockNativePicker.mock.calls.at(-1)[0];
    act(() => {
      pickerProps.onChange({ type: 'set' }, scrolled);
    });
    expect(onConfirm).toHaveBeenLastCalledWith(scrolled);
    expect(onClose).not.toHaveBeenCalled();

    // Cancel reverts back to the initial snapshot and closes.
    act(() => {
      pressByText(inlineTree, 'Cancel').props.onPress();
    });
    expect(onConfirm.mock.calls.at(-1)[0].getTime()).toBe(initial.getTime());
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => inlineTree.unmount());

    // Opening with an empty value (null): Cancel calls onCancel without writing today;
    // Done without scrolling commits the default displayed date.
    const emptyConfirm = jest.fn();
    const emptyCancel = jest.fn();
    const emptyClose = jest.fn();
    let emptyTree;
    act(() => {
      emptyTree = TestRenderer.create(
        <DateTimePickerModal
          visible
          value={null}
          mode="date"
          inline
          onConfirm={emptyConfirm}
          onCancel={emptyCancel}
          onClose={emptyClose}
        />,
      );
    });
    act(() => {
      pressByText(emptyTree, 'Cancel').props.onPress();
    });
    expect(emptyCancel).toHaveBeenCalledTimes(1);
    expect(emptyConfirm).not.toHaveBeenCalled();
    expect(emptyClose).toHaveBeenCalledTimes(1);
    act(() => emptyTree.unmount());

    const doneConfirm = jest.fn();
    const doneClose = jest.fn();
    let doneTree;
    act(() => {
      doneTree = TestRenderer.create(
        <DateTimePickerModal visible value={null} mode="date" inline onConfirm={doneConfirm} onClose={doneClose} />,
      );
    });
    act(() => {
      pressByText(doneTree, 'Done').props.onPress();
    });
    expect(doneConfirm).toHaveBeenCalledTimes(1);
    expect(doneConfirm.mock.calls[0][0]).toBeInstanceOf(Date);
    expect(doneClose).toHaveBeenCalledTimes(1);
    act(() => doneTree.unmount());

    let modalTree;
    act(() => {
      modalTree = TestRenderer.create(
        <DateTimePickerModal visible value={initial} mode="date" onConfirm={jest.fn()} onClose={jest.fn()} />,
      );
    });
    expect(modalTree.root.findAllByType(Modal)).toHaveLength(1);
    act(() => modalTree.unmount());
  });

  it('stacks the picker title above Cancel/Done at large Dynamic Type without capping button scaling', () => {
    const RN = require('react-native');
    jest.spyOn(RN, 'useWindowDimensions').mockReturnValue({ width: 375, height: 667, scale: 2, fontScale: 2.0 });
    const initial = new Date(2026, 9, 15, 9, 0, 0);
    let tree;
    act(() => {
      tree = TestRenderer.create(
        <DateTimePickerModal visible value={initial} mode="date" inline title="Due date" onConfirm={jest.fn()} onClose={jest.fn()} />,
      );
    });
    const textNodes = tree.root.findAllByType(Text);
    const titleNode = textNodes.find((n) => n.props.children === 'Due date');
    const cancelNode = textNodes.find((n) => n.props.children === 'Cancel');
    const doneNode = textNodes.find((n) => n.props.children === 'Done');
    expect(cancelNode.props.maxFontSizeMultiplier).toBeUndefined();
    expect(doneNode.props.maxFontSizeMultiplier).toBeUndefined();
    // Title sits in its own stacked row, not sharing the Cancel/Done parent row.
    expect(titleNode.parent).not.toBe(cancelNode.parent.parent);
    act(() => tree.unmount());
  });
});

describe('DateTimePickerModal on Android', () => {
  beforeEach(() => setOS('android'));

  it('auto-dismisses and commits on set in date mode, and dismisses cleanly on cancel', () => {
    const initial = new Date(2026, 9, 15, 9, 0, 0);
    const picked = new Date(2026, 9, 25, 9, 0, 0);
    const onConfirm = jest.fn();
    const onClose = jest.fn();

    let tree;
    act(() => {
      tree = TestRenderer.create(
        <DateTimePickerModal visible value={initial} mode="date" onConfirm={onConfirm} onClose={onClose} />,
      );
    });

    const props = mockNativePicker.mock.calls.at(-1)[0];
    expect(props.mode).toBe('date');
    expect(props.display).toBe('default');
    act(() => {
      props.onChange({ type: 'set' }, picked);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith(picked);

    onConfirm.mockClear();
    onClose.mockClear();
    act(() => {
      props.onChange({ type: 'dismissed' }, initial);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it('chains date then time dialogs in datetime mode and commits merged date+time', () => {
    const initial = new Date(2026, 9, 15, 9, 0, 0);
    const pickedDate = new Date(2026, 10, 3, 0, 0, 0);
    const pickedTime = new Date(2026, 9, 15, 16, 45, 0);
    const onConfirm = jest.fn();
    const onClose = jest.fn();

    let tree;
    act(() => {
      tree = TestRenderer.create(
        <DateTimePickerModal visible value={initial} mode="datetime" onConfirm={onConfirm} onClose={onClose} />,
      );
    });

    // Step 1: date dialog
    const dateProps = mockNativePicker.mock.calls.at(-1)[0];
    expect(dateProps.mode).toBe('date');
    act(() => {
      dateProps.onChange({ type: 'set' }, pickedDate);
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();

    // Step 2: time dialog
    const timeProps = mockNativePicker.mock.calls.at(-1)[0];
    expect(timeProps.mode).toBe('time');
    act(() => {
      timeProps.onChange({ type: 'set' }, pickedTime);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    const committed = onConfirm.mock.calls[0][0];
    expect(committed.getFullYear()).toBe(2026);
    expect(committed.getMonth()).toBe(10);
    expect(committed.getDate()).toBe(3);
    expect(committed.getHours()).toBe(16);
    expect(committed.getMinutes()).toBe(45);
    act(() => tree.unmount());
  });
});

describe('local calendar serialization does not shift across UTC boundaries', () => {
  it('uses local calendar components rather than toISOString() UTC date', () => {
    // Simulate a local Date right after midnight in a positive UTC offset
    // (local: 2026-11-01 00:15, while toISOString() is 2026-10-31T22:15:00.000Z).
    const localMidnight = new Date(2026, 10, 1, 0, 15, 0);
    jest.spyOn(localMidnight, 'toISOString').mockReturnValue('2026-10-31T22:15:00.000Z');

    expect(dayKey(localMidnight)).toBe('2026-11-01');
    expect(monthKey(localMidnight)).toBe('2026-11');
  });
});
