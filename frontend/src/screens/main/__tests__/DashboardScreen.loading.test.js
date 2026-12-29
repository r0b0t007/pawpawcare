// Home's first load: the pets row shows (read-only) as soon as the React Query
// pets list has arrived, while DataContext's full load is still running. No
// verdict ("all good", "All caught up", "Nothing scheduled") may show, and no
// pet can be opened, until that full load (dataLoaded) has landed.

jest.mock('@expo/vector-icons', () => ({ MaterialCommunityIcons: () => null }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
});
jest.mock('../../../services/observe', () => ({ useObserve: () => ({ markInteractive: jest.fn() }) }));
const mockRefetchGamification = jest.fn(() => Promise.resolve());
jest.mock('../../../hooks/useGamification', () => ({
  useGamificationSummary: () => ({ data: undefined, refetch: mockRefetchGamification, isStale: false }),
  useGamificationRecap: () => ({ data: undefined, refetch: jest.fn(), isStale: false }),
  milestoneLabel: () => null,
}));
jest.mock('../../../hooks/useRefetchOnFocus', () => ({ useRefetchOnFocus: jest.fn() }));
jest.mock('../../../hooks/useToday', () => ({ useToday: () => new Date('2026-10-15T10:00:00') }));
jest.mock('../../../services/prefs', () => ({
  getPref: jest.fn(() => Promise.resolve(null)),
  setPref: jest.fn(() => Promise.resolve()),
}));
jest.mock('../../../services/analytics', () => ({ track: jest.fn() }));
jest.mock('../../../services/storeReview', () => ({ noteGoodMoment: jest.fn() }));
jest.mock('../../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', name: 'Sam' } }) }));

let mockStore = {};
const mockWithoutPets = ({ pets, reminders, petsLoadError, ...rest }) => rest;
const mockNoReminders = [];
const mockReloadData = jest.fn(() => Promise.resolve());
jest.mock('../../../hooks/useReminders', () => ({ useReminders: () => mockStore.reminders ?? mockNoReminders, useRefreshRemindersOnFocus: jest.fn() }));
jest.mock('../../../hooks/usePetRecords', () => ({
  usePetRecords: () => mockStore.pets ?? [],
  usePetRecordsLoadError: () => mockStore.petsLoadError ?? false,
}));
jest.mock('../../../context/DataContext', () => ({
  useData: () => ({
    medDoseDays: {},
    medDoseCounts: {},
    markVaccinationComplete: jest.fn(),
    logMedicationDose: jest.fn(),
    reloadData: mockReloadData,
    ...mockWithoutPets(mockStore),
  }),
}));
let mockEarlyPets;
const mockUsePetsQuery = jest.fn(() => ({ data: mockEarlyPets }));
jest.mock('../../../hooks/usePets', () => ({
  usePetsQuery: (opts) => mockUsePetsQuery(opts),
}));
const mockRefetchUnread = jest.fn(() => Promise.resolve());
jest.mock('../../../hooks/useNotifications', () => ({
  useUnreadCount: () => ({ data: 0, isStale: false, refetch: mockRefetchUnread }),
}));
let mockPostCount = 0;
const mockRefetchFeed = jest.fn(() => Promise.resolve());
jest.mock('../../../hooks/useFeed', () => ({
  useFeedCount: () => ({ data: mockPostCount, isStale: false, refetch: mockRefetchFeed }),
}));

import React from 'react';
import { ScrollView, Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import DashboardScreen from '../DashboardScreen';
import PetCard from '../../../components/PetCard';

const BISCUIT = {
  id: 'p1',
  ownerId: 'u1',
  name: 'Biscuit',
  type: 'dog',
  breed: 'Labrador',
  colorIndex: 0,
  vaccinations: [],
  medications: [],
  activities: [],
  weights: [],
  favoriteFoods: [],
  expenses: [],
};

const navigation = { navigate: jest.fn(), addListener: jest.fn(() => jest.fn()) };
const texts = (tree) => tree.root.findAllByType(Text).map((t) => [].concat(t.props.children).join(''));
// Case-insensitive: the headline says "Biscuit is\nall good".
const VERDICTS = /all good|all caught up|nothing needs attention|nothing scheduled/i;

let tree;
async function render({ store, early }) {
  mockStore = store;
  mockEarlyPets = early;
  await act(async () => {
    tree = TestRenderer.create(<DashboardScreen navigation={navigation} />);
  });
  return texts(tree);
}

// Pin "now" to the same morning useToday returns. Coming up drops anything
// already past by the real clock, so the dated fixtures below (Oct 17, 09:00)
// started failing once that moment arrived. Only Date is faked; timers stay
// real for act().
const NOW = new Date('2026-10-15T10:00:00');
const REAL_TIMERS = [
  'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
  'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate',
  'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
];

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: NOW, doNotFake: REAL_TIMERS });
  mockPostCount = 0;
});
afterEach(() => {
  act(() => tree?.unmount());
  tree = undefined;
  jest.useRealTimers();
});

test('shows only placeholders before the pets list arrives', async () => {
  const shown = await render({ store: { dataLoaded: false, pets: [] }, early: undefined });

  expect(shown).not.toContain('Your pets');
  expect(shown.join('\n')).not.toMatch(VERDICTS);
});

test('shows the pets row from the pets list mid-load, read-only and without any verdict', async () => {
  const shown = await render({ store: { dataLoaded: false, pets: [] }, early: [BISCUIT] });

  expect(shown).toContain('Your pets');
  expect(shown).toContain('Biscuit');
  expect(shown.join('\n')).not.toMatch(VERDICTS);
  expect(shown).not.toContain('Coming up');

  // Opening a pet waits for the full record; so does adding one.
  const cards = tree.root.findAllByType(PetCard);
  expect(cards).toHaveLength(1);
  expect(cards[0].props.disabled).toBe(true);
  expect(shown).not.toContain('Add');
  // Only fetched while the first load runs.
  expect(mockUsePetsQuery).toHaveBeenCalledWith({ enabled: true });
});

test('shows the whole screen, interactive, once everything has loaded', async () => {
  const shown = await render({ store: { dataLoaded: true, pets: [BISCUIT] }, early: [BISCUIT] });

  expect(shown).toContain('Biscuit');
  expect(shown).toContain('Coming up');
  expect(shown).toContain('Add');
  expect(tree.root.findAllByType(PetCard)[0].props.disabled).toBe(false);
  expect(mockUsePetsQuery).toHaveBeenCalledWith({ enabled: false });
});

// Home stays mounted under the tab bar, so a language switch made in Profile
// must re-render it — including the Coming up rows its memo built (CHW-188).
test('switching the language re-renders Coming up dates and times at once', async () => {
  const i18n = require('../../../i18n').default;
  const reminder = {
    id: 'r1', pet_id: 'p1', title: 'Flea drops', enabled: true,
    schedule_type: 'once', fire_at: '2026-10-17T09:00:00',
  };
  const shown = await render({ store: { dataLoaded: true, pets: [BISCUIT], reminders: [reminder] }, early: [BISCUIT] });
  expect(shown).toContain('Biscuit · Oct 17, 9:00 AM');

  try {
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    expect(texts(tree)).toContain('Biscuit · 17 oct., 9:00');
    expect(texts(tree)).toContain('À venir');
  } finally {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  }
  expect(texts(tree)).toContain('Biscuit · Oct 17, 9:00 AM');
});

// The feed loads on its own, after Home: until its count is known (or if it
// failed) the teaser doesn't invite a "hi" to a community that may be busy.
describe('the community teaser', () => {
  const store = { dataLoaded: true, pets: [BISCUIT] };

  it('stays neutral until the feed has loaded', async () => {
    mockPostCount = undefined;
    const shown = await render({ store, early: [BISCUIT] });
    expect(shown).toContain('See what the community is sharing');
    expect(shown).not.toContain('Say hi to the community');
  });

  it('says hi to an empty community', async () => {
    const shown = await render({ store, early: [BISCUIT] });
    expect(shown).toContain('Say hi to the community');
  });

  it('counts the recent posts', async () => {
    mockPostCount = 3;
    const shown = await render({ store, early: [BISCUIT] });
    expect(shown).toContain('3 recent posts');
  });
});

describe('initial pet-load failure vs empty state and pull-to-refresh', () => {
  it('shows a retry error card instead of the 0-pets welcome state when initial pet load fails', async () => {
    const shown = await render({ store: { dataLoaded: true, pets: [], petsLoadError: true }, early: undefined });

    expect(shown).toContain("Couldn't load your pets");
    expect(shown).toContain('Retry');
    expect(shown).not.toContain('Add your first pet');
    expect(shown).not.toContain("Let's meet your pets");

    const retryBtn = tree.root.find((n) => n.props.label === 'Retry' && typeof n.props.onPress === 'function');
    await act(async () => { await retryBtn.props.onPress(); });
    expect(mockReloadData).toHaveBeenCalledTimes(1);
  });

  it('shows the welcome empty state only when the load succeeded with 0 pets', async () => {
    const shown = await render({ store: { dataLoaded: true, pets: [], petsLoadError: false }, early: [] });

    expect(shown).toContain('Welcome to PawPawCare, Sam');
    expect(shown).toContain('Add your first pet');
    expect(shown).not.toContain("Couldn't load your pets");
  });

  it('supports pull-to-refresh on the dashboard ScrollView', async () => {
    await render({ store: { dataLoaded: true, pets: [BISCUIT] }, early: [BISCUIT] });

    const scroll = tree.root.findAllByType(ScrollView).find((s) => s.props.refreshControl);
    expect(scroll).toBeDefined();
    await act(async () => { await scroll.props.refreshControl.props.onRefresh(); });

    expect(mockReloadData).toHaveBeenCalledTimes(1);
    expect(mockRefetchFeed).toHaveBeenCalledTimes(1);
    expect(mockRefetchUnread).toHaveBeenCalledTimes(1);
    expect(mockRefetchGamification).toHaveBeenCalledTimes(1);
  });

  it('uses warm copy instead of "0 of your 2 pets are all good" when every pet has upcoming care', async () => {
    const milo = {
      id: 'p1', name: 'Milo', type: 'dog', color: '#ffddb8',
      vaccinations: [{ id: 'v1', name: 'Rabies', status: 'overdue', dueDate: '2026-10-10' }],
    };
    const luna = {
      id: 'p2', name: 'Luna', type: 'cat', color: '#c5e7ff',
      vaccinations: [{ id: 'v2', name: 'FVRCP', status: 'due_soon', dueDate: '2026-10-25' }],
    };
    const shown = await render({ store: { dataLoaded: true, pets: [milo, luna] }, early: [milo, luna] });
    expect(shown).toContain('Both pets have care to review.');
    expect(shown).not.toContain('0 of your 2 pets are all good.');
  });

  it('omits advance vaccination reminders and paused reminders from Coming up on Home', async () => {
    const reminders = [
      { id: 'r-vax', pet_id: 'p1', type: 'vaccination', enabled: true, title: 'Vaccination due: Deworming', schedule_type: 'once', fire_at: '2026-10-17T09:00:00' },
      { id: 'r-off', pet_id: 'p1', type: 'custom', enabled: false, title: 'Paused walk', schedule_type: 'recurring', next_fire_at: '2026-10-17T10:00:00' },
      { id: 'r-ok', pet_id: 'p1', type: 'custom', enabled: true, title: 'Morning walk', schedule_type: 'recurring', next_fire_at: '2026-10-17T08:00:00' },
    ];
    const shown = await render({ store: { dataLoaded: true, pets: [BISCUIT], reminders }, early: [BISCUIT] });
    expect(shown).toContain('Morning walk');
    expect(shown).not.toContain('Vaccination due: Deworming');
    expect(shown).not.toContain('Paused walk');
  });
});
