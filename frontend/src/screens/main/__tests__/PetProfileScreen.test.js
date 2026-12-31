// The profile stays mounted while a deleted / left pet is popped, and first
// renders before pets have loaded — so `pet` goes undefined -> defined ->
// undefined across renders. Every hook must run on every render, or React
// throws "Rendered more/fewer hooks than expected" and the release app
// crashes (the memos used to sit below the `!pet` early return).

// expo-font (via @expo/vector-icons) requires expo-asset, which isn't a
// dependency of this app — icons don't render in Jest anyway.
jest.mock('@expo/vector-icons', () => ({ MaterialCommunityIcons: () => null }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
});
// The menu opens in a Sheet, which needs a gesture root.
jest.mock('react-native-gesture-handler', () => {
  const chain = new Proxy({}, { get: () => () => chain });
  return {
    Gesture: { Pan: () => chain },
    GestureDetector: ({ children }) => children,
    GestureHandlerRootView: ({ children }) => children,
  };
});
jest.mock('expo-haptics', () => ({ impactAsync: jest.fn(), ImpactFeedbackStyle: { Medium: 'medium' } }));
jest.mock('../../../hooks/useGamification', () => ({
  useGamificationSummary: () => ({ data: undefined, refetch: jest.fn(), isStale: false }),
  milestoneLabel: () => null,
}));
jest.mock('../../../hooks/useRefetchOnFocus', () => ({ useRefetchOnFocus: jest.fn() }));
let mockMyReports = [];
const mockRefetchMyReports = jest.fn();
jest.mock('../../../hooks/useLostPets', () => ({
  useMyLostReportsQuery: () => ({ data: mockMyReports, refetch: mockRefetchMyReports }),
}));
jest.mock('../../../hooks/useToday', () => ({ useToday: () => new Date('2026-10-12T10:00:00') }));
jest.mock('../../../services/analytics', () => ({ track: jest.fn() }));
jest.mock('../../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));

let mockPets = [];
jest.mock('../../../hooks/usePetRecords', () => ({ usePetRecords: () => mockPets }));
jest.mock('../../../context/DataContext', () => {
  const noop = () => Promise.resolve(null);
  return {
    useData: () => ({
      medDoseDays: {},
      ...Object.fromEntries(
        [
          'addFavoriteFood', 'removeFavoriteFood', 'addActivity', 'addMedication', 'deleteMedication',
          'logMedicationDose', 'reportPetLost', 'resolveLostPet', 'addWeight', 'deleteWeight', 'addExpense',
          'deleteExpense', 'getPetShare', 'invitePetMember', 'cancelPetInvite', 'removePetMember', 'leavePet',
          'createShareLink', 'revokeShareLinks', 'getCareProfile', 'saveCareProfile', 'createCareLink',
          'revokeCareLinks',
        ].map((k) => [k, noop]),
      ),
    }),
  };
});

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import PetProfileScreen from '../PetProfileScreen';

const LUNA = {
  id: 'p1',
  ownerId: 'u1',
  name: 'Luna',
  species: 'cat',
  breed: '',
  gender: 'male',
  colorIndex: 0,
  vaccinations: [],
  weights: [{ id: 'w1', weight: 4.2, unit: 'kg', loggedAt: '2026-10-01T00:00:00Z' }],
  weightUnit: 'kg',
  medications: [],
  activities: [],
  favoriteFoods: [],
  expenses: [],
};

const props = { route: { params: { petId: 'p1' } }, navigation: { navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn() } };
const texts = (tree) => tree.root.findAllByType(Text).map((t) => [].concat(t.props.children).join(''));

test('renders through pet missing -> loaded -> removed without a hooks-order crash', () => {
  let tree;
  mockPets = []; // first render before pets load
  act(() => {
    tree = TestRenderer.create(<PetProfileScreen {...props} />);
  });
  expect(texts(tree)).toContain('Pet not found.');

  mockPets = [LUNA]; // pets arrive
  act(() => tree.update(<PetProfileScreen {...props} />));
  expect(texts(tree)).toContain('Luna');

  mockPets = []; // pet deleted / left while the screen is still mounted
  act(() => tree.update(<PetProfileScreen {...props} />));
  expect(texts(tree)).toContain('Pet not found.');
});

// Vaccinations that didn't load are unknown, not "none due": no "All good"
// pill, and no "Add a first vaccine" invitation for records that exist.
test("doesn't call a pet all good when its vaccinations didn't load", () => {
  let tree;
  mockPets = [LUNA];
  act(() => {
    tree = TestRenderer.create(<PetProfileScreen {...props} />);
  });
  expect(texts(tree)).toContain('All good');

  mockPets = [{ ...LUNA, missing: ['vaccinations'] }];
  act(() => tree.update(<PetProfileScreen {...props} />));
  expect(texts(tree)).not.toContain('All good');
  expect(texts(tree)).not.toContain('Add a first vaccine');
  expect(texts(tree)).toContain("Couldn't load vaccines");
  act(() => tree.unmount());
});

// CHW-191: the profile's strings come from i18n. English stays exactly as it
// was; in French the chrome is translated while the pet's name (user data)
// is shown as typed.
test('renders its chrome in the app language, never translating the pet name', async () => {
  const i18n = require('../../../i18n').default;
  let tree;
  mockPets = [{ ...LUNA, type: 'cat', age: 3, microchipped: true }];
  act(() => {
    tree = TestRenderer.create(<PetProfileScreen {...props} />);
  });
  expect(texts(tree)).toEqual(expect.arrayContaining([
    'Nothing to give today', 'WEIGHT — 4.2 KG', '3 yrs · Male · Microchipped', 'Cat',
  ]));

  try {
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    expect(texts(tree)).toEqual(expect.arrayContaining([
      'Luna', "Rien à donner aujourd'hui", 'POIDS — 4,2 KG', '3 ans · Mâle · Pucé', 'Chat',
    ]));
  } finally {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    act(() => tree.unmount());
  }
});

// My lost-pet reports load on their own (useMyLostReportsQuery). Until they
// have, the menu offers neither action: "report lost" for a pet already on
// the board would overwrite its report with an empty form.
describe('the lost-pet menu action', () => {
  const menuTitles = (tree) => {
    const more = tree.root.findAll((n) => n.props.accessibilityLabel === 'More actions for Luna' && n.props.onPress);
    act(() => more[0].props.onPress());
    return tree.root.findAll((n) => n.props.chevron && typeof n.props.title === 'string').map((n) => n.props.title);
  };
  const open = () => {
    let tree;
    mockPets = [LUNA];
    act(() => { tree = TestRenderer.create(<PetProfileScreen {...props} />); });
    return tree;
  };
  afterEach(() => { mockMyReports = []; });

  // A co-owner can report the pet from another phone.
  it('re-reads my reports when the profile is focused again', () => {
    const { useRefetchOnFocus } = require('../../../hooks/useRefetchOnFocus');
    const tree = open();
    expect(useRefetchOnFocus).toHaveBeenCalledWith(mockRefetchMyReports);
    act(() => tree.unmount());
  });

  it('is held back until my reports have loaded', () => {
    mockMyReports = undefined;
    const tree = open();
    const titles = menuTitles(tree);
    expect(titles).toContain('Edit details');
    expect(titles).not.toContain('Report Luna as lost');
    expect(titles).not.toContain('Mark Luna as found');
    act(() => tree.unmount());
  });

  it('offers to report a pet that is not on the board', () => {
    const tree = open();
    expect(menuTitles(tree)).toContain('Report Luna as lost');
    act(() => tree.unmount());
  });

  it('offers to mark a lost pet found, under the lost banner', () => {
    mockMyReports = [{ id: 'r1', petId: 'p1', status: 'active' }];
    const tree = open();
    expect(texts(tree)).toContain('Luna is reported lost');
    const titles = menuTitles(tree);
    expect(titles).toContain('Mark Luna as found');
    expect(titles).not.toContain('Report Luna as lost');
    act(() => tree.unmount());
  });
});

describe('deep-linked add sheets and weight chart labels', () => {
  const { Sheet } = require('../../../components');
  const { sparklineLabels } = require('../petProfile/WeightSparkline');

  it('opens the Add medication sheet on the Health tab after the prior modal dismiss delay', () => {
    jest.useFakeTimers();
    const i18n = require('../../../i18n').default;
    let tree;
    mockPets = [LUNA];
    try {
      act(() => {
        tree = TestRenderer.create(
          <PetProfileScreen
            navigation={props.navigation}
            route={{ params: { petId: 'p1', initialSegment: 'health', openSheet: 'medication', openNonce: 1 } }}
          />,
        );
      });
      const findMedSheet = () => tree.root.findAllByType(Sheet).find((s) => s.props.title === i18n.t('petProfile.health.addMedication'));
      // Segment switches immediately while modal waits past Sheet.js's 350ms iOS dismiss window.
      expect(texts(tree)).toContain('Add medication');
      expect(findMedSheet()?.props.visible).toBe(false);
      act(() => { jest.advanceTimersByTime(400); });
      expect(findMedSheet()?.props.visible).toBe(true);
    } finally {
      act(() => tree?.unmount());
      jest.useRealTimers();
    }
  });

  it('opens the Log weight sheet after the prior modal dismiss delay', () => {
    jest.useFakeTimers();
    const i18n = require('../../../i18n').default;
    let tree;
    mockPets = [LUNA];
    try {
      act(() => {
        tree = TestRenderer.create(
          <PetProfileScreen
            navigation={props.navigation}
            route={{ params: { petId: 'p1', initialSegment: 'overview', openSheet: 'weight', openNonce: 2 } }}
          />,
        );
      });
      const findWeightSheet = () => tree.root.findAllByType(Sheet).find((s) => s.props.title === i18n.t('petProfile.weight.title', { name: 'Luna' }));
      expect(findWeightSheet()?.props.visible).toBe(false);
      act(() => { jest.advanceTimersByTime(400); });
      expect(findWeightSheet()?.props.visible).toBe(true);
    } finally {
      act(() => tree?.unmount());
      jest.useRealTimers();
    }
  });

  it('formats all WeightSparkline bars uniformly as single-line numeric dates when any month repeats', () => {
    expect(sparklineLabels([
      { loggedAt: '2026-10-29' },
      { loggedAt: '2026-11-29' },
      { loggedAt: '2026-12-26' },
      { loggedAt: '2026-12-29' },
    ])).toEqual(['10/29', '11/29', '12/26', '12/29']);

    expect(sparklineLabels([
      { loggedAt: '2026-10-29' },
      { loggedAt: '2026-11-29' },
      { loggedAt: '2026-12-26' },
    ])).toEqual(['OCT', 'NOV', 'DEC']);
  });

  it('resets segment and mounted sub-panels when switching petId in place', () => {
    const MILO = { ...LUNA, id: 'p2', name: 'Milo' };
    let tree;
    mockPets = [LUNA, MILO];
    try {
      act(() => {
        tree = TestRenderer.create(
          <PetProfileScreen
            navigation={props.navigation}
            route={{ params: { petId: 'p1', initialSegment: 'notes' } }}
          />,
        );
      });
      expect(texts(tree)).toContain('Luna');
      expect(texts(tree)).toContain('Daily routine');

      act(() => {
        tree.update(
          <PetProfileScreen
            navigation={props.navigation}
            route={{ params: { petId: 'p2' } }}
          />,
        );
      });
      expect(texts(tree)).toContain('Milo');
      // Keying by petId resets back to Overview rather than leaving Luna's Notes panel mounted.
      expect(texts(tree)).toContain('Nothing to give today');
      expect(texts(tree)).not.toContain('Daily routine');
    } finally {
      act(() => tree?.unmount());
    }
  });

  it('sorts upcoming vaccines soonest dueDate first on the Health tab', () => {
    let tree;
    mockPets = [{
      ...LUNA,
      vaccinations: [
        { id: 'v-later', name: 'Rabies Booster', status: 'due_soon', dueDate: '2027-01-14' },
        { id: 'v-sooner', name: 'DHPP Annual', status: 'due_soon', dueDate: '2027-01-10' },
      ],
    }];
    try {
      act(() => {
        tree = TestRenderer.create(
          <PetProfileScreen
            navigation={props.navigation}
            route={{ params: { petId: 'p1', initialSegment: 'health' } }}
          />,
        );
      });
      const shown = texts(tree);
      const dhppIdx = shown.indexOf('DHPP Annual');
      const rabiesIdx = shown.indexOf('Rabies Booster');
      expect(dhppIdx).toBeGreaterThan(-1);
      expect(rabiesIdx).toBeGreaterThan(dhppIdx);
    } finally {
      act(() => tree?.unmount());
    }
  });

  it('acknowledges active non-daily meds on Overview instead of prompting to add a daily med', () => {
    let tree;
    mockPets = [{
      ...LUNA,
      medications: [{ id: 'm1', name: 'Heartgard Plus', frequency: 'monthly', active: true, times: ['08:30'] }],
    }];
    try {
      act(() => {
        tree = TestRenderer.create(
          <PetProfileScreen navigation={props.navigation} route={{ params: { petId: 'p1' } }} />,
        );
      });
      const shown = texts(tree);
      expect(shown).toContain('Other meds are in Health.');
      expect(shown).not.toContain("Add a daily med and we'll nudge you on time.");
    } finally {
      act(() => tree?.unmount());
    }
  });

  it('normalizes capitalized activity timeOfDay so French routine labels translate cleanly', async () => {
    const i18n = require('../../../i18n').default;
    let tree;
    mockPets = [{
      ...LUNA,
      activities: [{ id: 'a1', name: 'Morning park walk', duration: 45, timeOfDay: 'Morning' }],
    }];
    try {
      await act(async () => {
        await i18n.changeLanguage('fr');
      });
      act(() => {
        tree = TestRenderer.create(
          <PetProfileScreen
            navigation={props.navigation}
            route={{ params: { petId: 'p1', initialSegment: 'notes' } }}
          />,
        );
      });
      const shown = texts(tree);
      expect(shown).toContain('45 min · matin');
    } finally {
      act(() => tree?.unmount());
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });
});

describe('Dynamic Type safety on Pet Profile hero, Health tab, and Weight sheet', () => {
  const RN = require('react-native');
  afterEach(() => jest.restoreAllMocks());

  it('flows the hero header bar and text in normal flex column so Back/More cannot be overlapped at large fontScale', () => {
    const i18n = require('../../../i18n').default;
    jest.spyOn(RN, 'useWindowDimensions').mockReturnValue({ width: 375, height: 667, scale: 2, fontScale: 2.35 });
    mockPets = [{ ...LUNA, type: 'dog', breed: 'Golden Retriever' }];
    let tree;
    try {
      act(() => {
        tree = TestRenderer.create(<PetProfileScreen {...props} />);
      });
      const backBtn = tree.root.find((n) => n.props.accessibilityLabel === i18n.t('petProfile.hero.back') && typeof n.props.onPress === 'function');
      const moreBtn = tree.root.find((n) => n.props.accessibilityLabel === i18n.t('petProfile.hero.moreA11y', { name: 'Luna' }) && typeof n.props.onPress === 'function');
      const heroBar = backBtn.parent;
      const heroBarStyle = StyleSheet.flatten(heroBar.props.style);
      expect(heroBarStyle.position).not.toBe('absolute');
      expect(StyleSheet.flatten(backBtn.props.style({ pressed: false })).height).toBeGreaterThanOrEqual(44);
      expect(StyleSheet.flatten(moreBtn.props.style({ pressed: false })).height).toBeGreaterThanOrEqual(44);

      // Walk up to the hero View owning minHeight.
      let heroContainer = heroBar.parent;
      while (heroContainer && !StyleSheet.flatten(heroContainer.props?.style)?.minHeight) {
        heroContainer = heroContainer.parent;
      }
      const heroContainerStyle = StyleSheet.flatten(heroContainer.props.style);
      expect(heroContainerStyle.minHeight).toBeGreaterThanOrEqual(400);
      expect(heroContainerStyle.height).toBeUndefined();
    } finally {
      act(() => tree?.unmount());
    }
  });

  it('expands the bottom photo scrim to cover wrapped hero text at large fontScale', () => {
    const { LinearGradient } = require('expo-linear-gradient');
    jest.spyOn(RN, 'useWindowDimensions').mockReturnValue({ width: 375, height: 667, scale: 2, fontScale: 2.0 });
    mockPets = [{ ...LUNA, avatarUrl: 'https://example.com/luna.jpg' }];
    let tree;
    try {
      act(() => {
        tree = TestRenderer.create(<PetProfileScreen {...props} />);
      });
      const gradients = () => tree.root.findAllByType(LinearGradient);
      const bottomScrim = () => gradients()[gradients().length - 1];
      // Before onLayout fires, largeText already lifts the scrim above the 230pt default.
      expect(StyleSheet.flatten(bottomScrim().props.style).height).toBeGreaterThan(230);

      // Measuring a tall 2-line heroText expands the scrim to cover its full height + padding + fade.
      const nameNode = tree.root.findAllByType(Text).find((n) => [].concat(n.props.children).join('') === 'Luna');
      let heroTextWrap = nameNode.parent;
      while (heroTextWrap && typeof heroTextWrap.props?.onLayout !== 'function') {
        heroTextWrap = heroTextWrap.parent;
      }
      act(() => heroTextWrap.props.onLayout({ nativeEvent: { layout: { height: 280 } } }));
      expect(StyleSheet.flatten(bottomScrim().props.style).height).toBe(412);
    } finally {
      act(() => tree?.unmount());
    }
  });

  it('stacks Health upcoming vaccine status pills and MedicationRow actions below text when fontScale >= 1.3', () => {
    jest.spyOn(RN, 'useWindowDimensions').mockReturnValue({ width: 375, height: 667, scale: 2, fontScale: 2.0 });
    const { StatusPill } = require('../../../components');
    const { MedicationRow } = require('../petProfile/ProfileRowParts');
    mockPets = [{
      ...LUNA,
      vaccinations: [{ id: 'v1', name: 'Rabies Booster', status: 'overdue', dueDate: '2026-12-26' }],
      medications: [{ id: 'm1', name: 'Heartgard Plus', dosage: '1 chewable tablet', frequency: 'monthly', active: true, times: ['08:30'] }],
    }];
    let tree;
    try {
      act(() => {
        tree = TestRenderer.create(
          <PetProfileScreen
            navigation={props.navigation}
            route={{ params: { petId: 'p1', initialSegment: 'health' } }}
          />,
        );
      });

      // Upcoming vaccine: Overdue StatusPill moves inside the left text column next to Rabies Booster.
      const vaxTitle = tree.root.findAllByType(Text).find((n) => [].concat(n.props.children).join('') === 'Rabies Booster');
      expect(vaxTitle.parent.findAllByType(StatusPill).length).toBe(1);

      // MedicationRow switches its outer row container to column stacking so dosage never squeezes.
      const medRow = tree.root.findByType(MedicationRow);
      const medOuterRow = medRow.findByType(RN.View);
      expect(StyleSheet.flatten(medOuterRow.props.style).flexDirection).toBe('column');

      // At normal fontScale, MedicationRow stays a compact single row.
      RN.useWindowDimensions.mockReturnValue({ width: 393, height: 852, scale: 3, fontScale: 1.0 });
      act(() => {
        tree.update(
          <PetProfileScreen
            navigation={props.navigation}
            route={{ params: { petId: 'p1', initialSegment: 'health' } }}
          />,
        );
      });
      expect(StyleSheet.flatten(tree.root.findByType(MedicationRow).findByType(RN.View).props.style).flexDirection).toBe('row');
    } finally {
      act(() => tree?.unmount());
    }
  });

  it('surfaces recent weight entries inside the Log weight sheet when past weights exist', () => {
    const { Sheet } = require('../../../components');
    const i18n = require('../../../i18n').default;
    mockPets = [{
      ...LUNA,
      weights: [
        { id: 'w1', weight: 28.0, unit: 'kg', loggedAt: '2026-09-01T00:00:00Z' },
        { id: 'w2', weight: 28.4, unit: 'kg', loggedAt: '2026-10-01T00:00:00Z' },
      ],
    }];
    let tree;
    try {
      act(() => {
        tree = TestRenderer.create(<PetProfileScreen {...props} />);
      });
      const weightTile = tree.root.find(
        (n) => typeof n.props.accessibilityLabel === 'string'
          && n.props.accessibilityLabel.startsWith(i18n.t('petProfile.overview.tileWeight'))
          && typeof n.props.onPress === 'function',
      );
      act(() => weightTile.props.onPress());
      const weightSheet = tree.root.findAllByType(Sheet).find((s) => s.props.title === i18n.t('petProfile.weight.title', { name: 'Luna' }));
      expect(weightSheet.props.visible).toBe(true);
      const sheetTexts = weightSheet.findAllByType(Text).map((n) => [].concat(n.props.children).join(''));
      expect(sheetTexts).toEqual(expect.arrayContaining(['28.4 kg', '28.0 kg']));
    } finally {
      act(() => tree?.unmount());
    }
  });
});
