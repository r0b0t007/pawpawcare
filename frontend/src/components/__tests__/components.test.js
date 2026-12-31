// expo-font (via @expo/vector-icons) requires expo-asset, which isn't a
// dependency of this app — icons don't render in Jest anyway.
jest.mock('@expo/vector-icons', () => ({ MaterialCommunityIcons: () => null }));

import * as components from '../index';
import { ui, type, radii, PET_COLOR_PAIRS } from '../../theme';

// Smoke test: the barrel imports every component file, so a syntax error or
// bad import in any of them fails here.
describe('component kit', () => {
  it.each([
    'Card',
    'ListRow',
    'StatusRing',
    'StatusPill',
    'Chip',
    'SegmentedControl',
    'Button',
    'Sheet',
    'ConfirmDialog',
    'FormScrollView',
    'UpNextCard',
    'CareStreakCard',
    'MilestoneRow',
    'RecapCard',
    'PetCard',
    'PetFace',
    'EmptyState',
    'StepProgress',
    'ScreenHeader',
    'PetFaceStack',
    'DeleteButton',
    'Toggle',
    'PhotoBand',
    'FormError',
    'ToastHost',
    'FadeInView',
  ])('exports %s as a component', (name) => {
    expect(typeof components[name]).toBe('function');
  });

  it('exports showToast and the status map', () => {
    expect(typeof components.showToast).toBe('function');
    expect(Object.keys(components.PET_STATUS)).toEqual(['overdue', 'due', 'ok']);
  });
});

describe('redesign theme tokens', () => {
  it('defines the 16 spec tokens', () => {
    for (const key of [
      'background', 'surface', 'border', 'hairline',
      'ink', 'sub', 'subtle', 'accent', 'accentTint',
      'danger', 'dangerTint', 'warn', 'warnTint',
      'success', 'successTint', 'ringOk',
    ]) {
      expect(ui[key]).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('pairs every pet color with a readable foreground', () => {
    expect(PET_COLOR_PAIRS).toHaveLength(5);
    for (const pair of PET_COLOR_PAIRS) {
      expect(pair.bg).toMatch(/^#[0-9a-f]{6}$/);
      expect(pair.fg).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('keeps the redesign radii and type scale', () => {
    expect(radii.card).toBe(20);
    expect(radii.control).toBe(14);
    expect(type.screenTitle.fontSize).toBe(26);
    expect(type.sectionLabel.letterSpacing).toBe(1.4);
  });
});

// Regression: Reanimated's CSS engine accepts keyword strings or cubicBezier()
// objects — a 'cubic-bezier(...)' STRING passes every static check but throws
// "Invalid predefined timing function" at mount on device (crashed build
// b6c78ec0 on the login screen).
describe('motion easings', () => {
  it('CSS easings are parametrized objects the native validator accepts', () => {
    const { EASE_OUT_CSS, EASE_IN_OUT_CSS } = require('../motion');
    for (const easing of [EASE_OUT_CSS, EASE_IN_OUT_CSS]) {
      expect(typeof easing.normalize).toBe('function');
      expect(() => easing.normalize()).not.toThrow();
    }
  });

  it('no source file uses a cubic-bezier string as a CSS timing function', () => {
    const fs = require('fs');
    const path = require('path');
    const offenders = [];
    const walk = (dir) => {
      for (const name of fs.readdirSync(dir)) {
        const p = path.join(dir, name);
        if (fs.statSync(p).isDirectory()) walk(p);
        else if (name.endsWith('.js') && /TimingFunction:\s*['"`]cubic-bezier/.test(fs.readFileSync(p, 'utf8'))) {
          offenders.push(p);
        }
      }
    };
    walk(path.join(__dirname, '..', '..'));
    expect(offenders).toEqual([]);
  });
});

describe('shared form + header pieces', () => {
  it('exports TextField as a ref-forwarding component', () => {
    const { TextField } = require('../index');
    expect(TextField).toBeTruthy();
    expect(TextField.$$typeof).toBe(Symbol.for('react.forward_ref'));
  });

  it('maps reminder types to icons with a bell fallback', () => {
    const { reminderIcon, REMINDER_ICON } = require('../index');
    expect(reminderIcon('vaccination')).toBe(REMINDER_ICON.vaccination);
    expect(reminderIcon('medication')).toBe('pill');
    expect(reminderIcon('something-new')).toBe('bell-outline');
    expect(reminderIcon(undefined)).toBe('bell-outline');
  });
});

// Regression: non-hex legacy pet colors (e.g. 'Golden') previously bypassed
// petPair() and entered StatusRing's Reanimated 4 CSS borderColor transition,
// crashing Android's Dashboard into AppErrorBoundary on mount.
describe('pet color normalization in PetFace and StatusRing', () => {
  const React = require('react');
  const TestRenderer = require('react-test-renderer');
  const { act } = TestRenderer;

  it('PetFace normalizes invalid legacy pet colors through petPair()', () => {
    const { PetFace, StatusRing } = components;
    let tree;
    act(() => {
      tree = TestRenderer.create(<PetFace pet={{ name: 'Milo', type: 'dog', color: 'Golden' }} />);
    });
    const ring = tree.root.findByType(StatusRing);
    expect(ring.props.color).toBe(PET_COLOR_PAIRS[0].bg);
    expect(ring.props.textColor).toBe(PET_COLOR_PAIRS[0].fg);
    expect(ring.props.ringColor).toBe(PET_COLOR_PAIRS[0].bg);
    act(() => tree.unmount());

    act(() => {
      tree = TestRenderer.create(<PetFace pet={{ name: 'Luna', type: 'cat', color: '#C5E7FF' }} ring={false} />);
    });
    const noRing = tree.root.findByType(StatusRing);
    expect(noRing.props.color).toBe('#c5e7ff');
    expect(noRing.props.textColor).toBe('#004c6a');
    expect(noRing.props.ringColor).toBeUndefined();
    act(() => tree.unmount());
  });

  it('StatusRing falls back to valid hex colors when passed non-CSS color strings', () => {
    const { StatusRing } = components;
    const { StyleSheet } = require('react-native');
    let tree;
    act(() => {
      tree = TestRenderer.create(
        <StatusRing color="Golden" textColor="rgb(invalid)" ringColor="Tabby" initial="M" />,
      );
    });
    const styles = tree.root
      .findAll((n) => n.props && n.props.style)
      .map((n) => StyleSheet.flatten(n.props.style));
    const ringStyle = styles.find((s) => s && s.transitionProperty === 'borderColor');
    expect(ringStyle.borderColor).toBe('#ffddb8');
    const bgStyle = styles.find((s) => s && s.backgroundColor);
    expect(bgStyle.backgroundColor).toBe('#ffddb8');
    act(() => tree.unmount());
  });
});

describe('200% font-scale & Reanimated entering safety', () => {
  const React = require('react');
  const RN = require('react-native');
  const TestRenderer = require('react-test-renderer');
  const { act } = TestRenderer;

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('ListRow stacks value underneath title when fontScale >= 1.3 so long labels never collapse', () => {
    jest.spyOn(RN, 'useWindowDimensions').mockReturnValue({ width: 411, height: 914, scale: 2.625, fontScale: 2.0 });
    const { ListRow } = components;
    let tree;
    act(() => {
      tree = TestRenderer.create(
        <ListRow title="Idioma de la aplicación" value="Idioma del dispositivo" chevron onPress={() => {}} />,
      );
    });
    const texts = tree.root.findAllByType(RN.Text);
    const titleNode = texts.find((n) => n.props.children === 'Idioma de la aplicación');
    const valueNode = texts.find((n) => n.props.children === 'Idioma del dispositivo');
    // Both live inside the same left column View when stacked at 200% font scale.
    expect(titleNode.parent).toBe(valueNode.parent);
    act(() => tree.unmount());
  });

  it('ListRow with stackRight stacks right badges underneath title when fontScale >= 1.3', () => {
    const { ListRow, StatusPill } = components;
    jest.spyOn(RN, 'useWindowDimensions').mockReturnValue({ width: 375, height: 667, scale: 2, fontScale: 2.0 });
    let tree;
    act(() => {
      tree = TestRenderer.create(
        <ListRow
          title="Rabies Booster"
          subtitle="Due Dec 26, 2026"
          right={<StatusPill status="overdue" label="Overdue" />}
          stackRight
        />,
      );
    });
    const titleNode = tree.root.findAllByType(RN.Text).find((n) => n.props.children === 'Rabies Booster');
    expect(titleNode.parent.findAllByType(StatusPill)).toHaveLength(1);
    act(() => tree.unmount());

    // Normal scale keeps right badge inline (outside the left text column).
    RN.useWindowDimensions.mockReturnValue({ width: 393, height: 852, scale: 3, fontScale: 1.0 });
    act(() => {
      tree = TestRenderer.create(
        <ListRow
          title="Rabies Booster"
          subtitle="Due Dec 26, 2026"
          right={<StatusPill status="overdue" label="Overdue" />}
          stackRight
        />,
      );
    });
    const normalTitle = tree.root.findAllByType(RN.Text).find((n) => n.props.children === 'Rabies Booster');
    expect(normalTitle.parent.findAllByType(StatusPill)).toHaveLength(0);
    expect(tree.root.findAllByType(StatusPill)).toHaveLength(1);
    act(() => tree.unmount());
  });

  it('Button enforces >= 44x44pt minimum touch targets across pill and small variants', () => {
    const { Button } = components;
    for (const extraProps of [{ pill: true, small: true }, { pill: true }, { small: true }]) {
      let tree;
      act(() => {
        tree = TestRenderer.create(<Button label="Santé" onPress={() => {}} {...extraProps} />);
      });
      const pressable = tree.root.find((n) => n.props.accessibilityRole === 'button' && typeof n.props.onPress === 'function');
      const flatStyle = RN.StyleSheet.flatten(pressable.props.style);
      expect(flatStyle.minHeight).toBeGreaterThanOrEqual(44);
      expect(flatStyle.minWidth).toBeGreaterThanOrEqual(44);
      act(() => tree.unmount());
    }
  });

  it('ScreenHeader caps headerTitle at 200% and wraps subtitle at large Dynamic Type', () => {
    jest.spyOn(RN, 'useWindowDimensions').mockReturnValue({ width: 375, height: 667, scale: 2, fontScale: 2.0 });
    const { ScreenHeader } = components;
    let tree;
    act(() => {
      tree = TestRenderer.create(<ScreenHeader title="Reminders" subtitle="2 active reminders" onBack={() => {}} />);
    });
    const heading = tree.root.find((n) => n.type === RN.Text && n.props.accessibilityRole === 'header');
    expect(heading.props.maxFontSizeMultiplier).toBe(2);
    const sub = tree.root.findAllByType(RN.Text).find((n) => n.props.children === '2 active reminders');
    expect(sub.props.numberOfLines).toBe(2);
    act(() => tree.unmount());
  });

  it('NotificationPreviewCard wraps header and uncaps lines at large Dynamic Type', () => {
    jest.spyOn(RN, 'useWindowDimensions').mockReturnValue({ width: 375, height: 667, scale: 2, fontScale: 2.0 });
    const NotificationPreviewCard = require('../NotificationPreviewCard').default;
    let tree;
    act(() => {
      tree = TestRenderer.create(<NotificationPreviewCard compact />);
    });
    const textNodes = tree.root.findAllByType(RN.Text);
    expect(textNodes.every((n) => n.props.numberOfLines === undefined)).toBe(true);
    act(() => tree.unmount());
  });

  it('StatusPill uses a bounded continuous radius so multi-line badges never turn circular', () => {
    const { StatusPill } = components;
    let tree;
    act(() => {
      tree = TestRenderer.create(<StatusPill status="overdue" label="Atrasado · 5 días" />);
    });
    const pillStyle = RN.StyleSheet.flatten(tree.root.findByType(RN.View).props.style);
    expect(pillStyle.borderRadius).toBeLessThanOrEqual(16);
    const labelStyle = RN.StyleSheet.flatten(tree.root.findByType(RN.Text).props.style);
    expect(labelStyle.flexShrink).toBe(1);
    act(() => tree.unmount());
  });

  it('FadeInView mounts at opacity 1, animates on trigger swap and animateOnMount, and finishes at opacity 1', () => {
    const { getAnimatedStyle } = require('react-native-reanimated');
    jest.useFakeTimers();
    try {
      const { FadeInView } = components;
      const animatedNodeOf = (tree) =>
        tree.root.find((n) => n.props?.jestAnimatedProps || (n.props?.style && RN.StyleSheet.flatten(n.props.style).opacity !== undefined));

      // Default mount: immediately visible at opacity 1 (never starts hidden).
      let tree;
      act(() => {
        tree = TestRenderer.create(
          <FadeInView trigger="overview" duration={150}>
            <RN.Text>Visible overview</RN.Text>
          </FadeInView>,
        );
      });
      expect(getAnimatedStyle(animatedNodeOf(tree)).opacity).toBe(1);

      // Trigger swap: fades to opacity 1 cleanly after duration.
      act(() => {
        tree.update(
          <FadeInView trigger="health" duration={150}>
            <RN.Text>Visible health</RN.Text>
          </FadeInView>,
        );
      });
      act(() => {
        jest.advanceTimersByTime(250);
      });
      expect(getAnimatedStyle(animatedNodeOf(tree)).opacity).toBe(1);
      act(() => tree.unmount());

      // animateOnMount: starts hidden and reaches opacity 1 after duration.
      act(() => {
        tree = TestRenderer.create(
          <FadeInView animateOnMount duration={200}>
            <RN.Text>Mount fade</RN.Text>
          </FadeInView>,
        );
      });
      act(() => {
        jest.advanceTimersByTime(300);
      });
      expect(getAnimatedStyle(animatedNodeOf(tree)).opacity).toBe(1);
      act(() => tree.unmount());
    } finally {
      jest.useRealTimers();
    }
  });

  it('ConfirmDialog keeps its title and destructive label during exit and ignores duplicate/exit-window taps', () => {
    jest.useFakeTimers();
    try {
      const { ConfirmDialog, Button } = components;
      const onConfirm = jest.fn();
      const onCancel = jest.fn();
      let tree;
      act(() => {
        tree = TestRenderer.create(
          <ConfirmDialog
            visible
            title="Delete vaccination?"
            message="This cannot be undone."
            confirmLabel="Delete"
            destructive
            onConfirm={onConfirm}
            onCancel={onCancel}
          />,
        );
      });

      const confirmBtn = () => tree.root.findAllByType(Button).find((b) => b.props.variant === 'danger');
      expect(confirmBtn().props.label).toBe('Delete');

      // Rapid double-tap in the same frame triggers onConfirm only once.
      act(() => {
        confirmBtn().props.onPress();
        confirmBtn().props.onPress();
      });
      expect(onConfirm).toHaveBeenCalledTimes(1);

      // Caller clears props while closing: old title and Delete button stay intact during the 140ms exit window.
      act(() => {
        tree.update(
          <ConfirmDialog
            visible={false}
            title={undefined}
            message={undefined}
            confirmLabel={undefined}
            destructive={false}
            onConfirm={onConfirm}
            onCancel={onCancel}
          />,
        );
      });
      const texts = tree.root.findAllByType(RN.Text).map((n) => n.props.children);
      expect(texts).toContain('Delete vaccination?');
      expect(texts).toContain('This cannot be undone.');
      expect(confirmBtn().props.label).toBe('Delete');

      // Root container disables pointer events and buttons ignore taps during fade-out.
      const overlay = tree.root.find((n) => n.props?.pointerEvents === 'none');
      expect(overlay).toBeTruthy();
      act(() => {
        confirmBtn().props.onPress();
      });
      expect(onConfirm).toHaveBeenCalledTimes(1);

      act(() => {
        jest.advanceTimersByTime(200);
      });
      act(() => tree.unmount());
    } finally {
      jest.useRealTimers();
    }
  });
});
