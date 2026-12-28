import React from 'react';
import { AppState } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// The full pet records live in the React Query cache (petRecordsKeys), with
// useData().pets reading them. Each write must behave as the reducer's did:
// applied to the current list, at once, and gone at logout.
jest.mock('../../services/api', () => ({
  get: jest.fn(),
  post: jest.fn(),
  patch: jest.fn(),
  put: jest.fn(),
  del: jest.fn(),
  uploadDocument: jest.fn(),
}));
jest.mock('../../services/notifications', () => ({
  scheduleLocalReminders: jest.fn(() => Promise.resolve()),
}));
jest.mock('../../services/analytics', () => ({ track: jest.fn() }));
jest.mock('../../services/prefs', () => ({
  getPref: jest.fn(() => Promise.resolve({})),
  setPref: jest.fn(() => Promise.resolve()),
}));
let mockUser = { id: 'u1' };
const mockLogout = jest.fn();
jest.mock('../AuthContext', () => ({
  useAuth: () => ({ user: mockUser, logout: mockLogout }),
}));

import { DataProvider, PET_RECORDS_URL, useData } from '../DataContext';
import { usePetRecords, usePetRecordsLoadError, usePetRecordsQuery } from '../../hooks/usePetRecords';
import { usePetsQuery } from '../../hooks/usePets';
import { get, post, patch, del } from '../../services/api';
import { gamificationKeys, petsKeys, subscriptionKeys } from '../../hooks/queryKeys';

const PET = { id: 'p1', owner_id: 'u1', name: 'Rex', type: 'dog' };
const MEDS = [
  { id: 'm1', pet_id: 'p1', name: 'Apoquel', frequency: 'daily' },
  { id: 'm2', pet_id: 'p1', name: 'Fish oil', frequency: 'daily' },
];

let data;
function Probe() {
  data = { ...useData(), pets: usePetRecords(), petsLoadError: usePetRecordsLoadError() };
  return null;
}

let tree;
let client;
let vaccinations;
const element = () => (
  <QueryClientProvider client={client}>
    <DataProvider>
      <Probe />
    </DataProvider>
  </QueryClientProvider>
);
const mount = () => act(async () => { tree = TestRenderer.create(element()); });

beforeEach(() => {
  jest.clearAllMocks();
  mockUser = { id: 'u1' };
  vaccinations = [];
  get.mockImplementation((path) => {
    if (path === PET_RECORDS_URL) return Promise.resolve([PET]);
    if (path === '/pets/p1/medications') return Promise.resolve(MEDS);
    if (path === '/pets/p1/vaccinations') return Promise.resolve(vaccinations);
    if (path === '/notifications') return Promise.resolve({ notifications: [], unread_count: 0 });
    return Promise.resolve([]);
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
});

afterEach(() => {
  act(() => tree?.unmount());
  tree = undefined;
  client.clear();
});

describe('pet records in the cache', () => {
  // Pet screens read them with usePetRecords: one way in, not two.
  it('are read through usePetRecords, not useData', async () => {
    let fromContext;
    function ContextProbe() {
      fromContext = useData();
      return null;
    }
    await act(async () => {
      tree = TestRenderer.create(
        <QueryClientProvider client={client}>
          <DataProvider>
            <ContextProbe />
            <Probe />
          </DataProvider>
        </QueryClientProvider>,
      );
    });

    expect(fromContext).not.toHaveProperty('pets');
    expect(data.pets.map((p) => p.name)).toEqual(['Rex']);
  });

  // DataContext no longer holds the records, so a pet write doesn't re-render
  // the screens that read it (feed, invites, settings...).
  it('a pet write does not re-render useData() screens', async () => {
    let renders = 0;
    function ContextProbe() {
      useData();
      renders += 1;
      return null;
    }
    await act(async () => {
      tree = TestRenderer.create(
        <QueryClientProvider client={client}>
          <DataProvider>
            <ContextProbe />
            <Probe />
          </DataProvider>
        </QueryClientProvider>,
      );
    });
    const before = renders;
    post.mockResolvedValue({ id: 'f1', pet_id: 'p1', name: 'Tuna' });

    await act(async () => { await data.addFavoriteFood('p1', 'Tuna'); });

    expect(data.pets[0].favoriteFoods.map((f) => f.name)).toEqual(['Tuna']);
    expect(renders).toBe(before);
  });

  it('holds the loaded pets where query hooks can read them', async () => {
    await mount();

    expect(data.pets.map((p) => p.name)).toEqual(['Rex']);
    expect(client.getQueryData(['petRecords', 'u1'])).toBe(data.pets);
  });

  // useData().pets reads them without a query observer: nothing may
  // garbage-collect them. A failed load says so at once, without retries.
  it('are never garbage-collected, and not retried', async () => {
    await mount();

    expect(client.getQueryCache().find({ queryKey: ['petRecords', 'u1'] }).options)
      .toEqual(expect.objectContaining({ gcTime: Infinity, retry: false }));
  });

  // Two pets added at once both land: each write applies to the current
  // list, not to the one the screen last rendered.
  it('two writes at once both land', async () => {
    await mount();
    post
      .mockResolvedValueOnce({ id: 'p2', owner_id: 'u1', name: 'Milo', type: 'cat' })
      .mockResolvedValueOnce({ id: 'p3', owner_id: 'u1', name: 'Coco', type: 'dog' });

    await act(async () => { await Promise.all([data.addPet({ name: 'Milo' }), data.addPet({ name: 'Coco' })]); });

    expect(data.pets.map((p) => p.id).sort()).toEqual(['p1', 'p2', 'p3']);
  });

  it('a logged dose is on its medication', async () => {
    await mount();
    post.mockResolvedValue({ administered_at: '2026-10-22T08:00:00Z' });

    await act(async () => { await data.logMedicationDose('p1', 'm2'); });

    expect(data.pets[0].medications.map((m) => [m.id, m.lastAdministeredAt ?? null]))
      .toEqual([['m1', null], ['m2', '2026-10-22T08:00:00Z']]);
  });

  it('a deleted pet leaves the list', async () => {
    await mount();
    del.mockResolvedValue(null);

    await act(async () => { await data.deletePet('p1'); });

    expect(data.pets).toEqual([]);
  });

  it('are dropped at logout', async () => {
    await mount();
    expect(data.pets).toHaveLength(1);
    client.setQueryData(gamificationKeys.summary('u1'), { streaks: [{ pet_id: 'p1', current_weeks: 3 }], milestones: [] });
    client.setQueryData(gamificationKeys.recap('u1'), { since: '2026-10-08', per_pet: [] });
    client.setQueryData(subscriptionKeys.offerings('u1'), { current: { identifier: 'default' } });

    mockUser = null;
    await act(async () => { tree.update(element()); });

    expect(data.pets).toEqual([]);
    expect(client.getQueryCache().findAll({ queryKey: ['petRecords'] })).toHaveLength(0);
    expect(client.getQueryCache().findAll({ queryKey: gamificationKeys.all })).toHaveLength(0);
    expect(client.getQueryCache().findAll({ queryKey: subscriptionKeys.all })).toHaveLength(0);
  });

  it('invalidates the signed-in user gamification summary on care actions', async () => {
    vaccinations = [{ id: 'v1', pet_id: 'p1', name: 'Rabies', status: 'due_soon', due_date: '2026-10-20' }];
    await mount();
    client.setQueryData(gamificationKeys.summary('u1'), { streaks: [], milestones: [] });
    const invalidateSpy = jest.spyOn(client, 'invalidateQueries');
    patch.mockResolvedValue({ id: 'v1', pet_id: 'p1', name: 'Rabies', status: 'completed', due_date: '2026-10-20', administered_date: '2026-10-15' });

    await act(async () => { await data.markVaccinationComplete('p1', 'v1'); });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: gamificationKeys.summary('u1') });
  });

  it('reports petsLoadError on failed first load and clears it once reloadData succeeds', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    get.mockImplementation((path) => (path === PET_RECORDS_URL ? Promise.reject(new Error('Network error')) : Promise.resolve([])));
    await mount();
    expect(data.dataLoaded).toBe(true);
    expect(data.pets).toEqual([]);
    expect(data.petsLoadError).toBe(true);

    get.mockImplementation((path) => (path === PET_RECORDS_URL ? Promise.resolve([PET]) : Promise.resolve([])));
    await act(async () => { await data.reloadData(); });

    expect(data.petsLoadError).toBe(false);
    expect(data.pets.map((p) => p.id)).toEqual(['p1']);
    console.warn.mockRestore();
  });
});

// The records are a query: the sign-in load and a screen's hook share it.
describe('the records query', () => {
  const calls = (path) => get.mock.calls.filter(([p]) => p === path).length;
  function PetsTab() {
    usePetRecordsQuery();
    return null;
  }

  // The Pets tab mounts with Home at sign-in: one 1 + 6N load between them,
  // and Home's early names come from that load's own /pets answer.
  it('runs one load at sign-in, whoever asks first', async () => {
    let early;
    function Home() {
      ({ data: early } = usePetsQuery());
      return null;
    }
    await act(async () => {
      tree = TestRenderer.create(
        <QueryClientProvider client={client}>
          <DataProvider>
            <PetsTab />
            <Home />
            <Probe />
          </DataProvider>
        </QueryClientProvider>,
      );
    });

    expect(calls('/pets/p1/vaccinations')).toBe(1);
    expect(calls('/pets/p1/medications')).toBe(1);
    expect(calls(PET_RECORDS_URL)).toBe(1);
    // A query observer gets the cache's answer on a setTimeout(0) tick.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(early.map((p) => p.name)).toEqual(['Rex']);
    expect(data.pets.map((p) => p.id)).toEqual(['p1']);
  });

  // Accepting a shared pet reloads everything, even records loaded moments ago.
  it('a full reload re-reads records that are still fresh', async () => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: 5 * 60 * 1000 } } });
    await mount();
    expect(calls('/pets/p1/medications')).toBe(1);
    post.mockResolvedValue({});

    await act(async () => { await data.acceptInvite('i1'); });

    expect(calls('/pets/p1/medications')).toBe(2);
  });

  // A reload after a change the server just made (accepting a shared pet)
  // must not take the answer of a fetch that started before it.
  it('a reload does not join a fetch that predates it', async () => {
    let refetchTab;
    function Tab() {
      ({ refetch: refetchTab } = usePetRecordsQuery());
      return null;
    }
    await act(async () => {
      tree = TestRenderer.create(
        <QueryClientProvider client={client}>
          <DataProvider>
            <Tab />
            <Probe />
          </DataProvider>
        </QueryClientProvider>,
      );
    });
    // A focus re-read starts, and its pets list predates the shared pet.
    let answerOld;
    get.mockImplementation((path) => {
      if (path === PET_RECORDS_URL && !answerOld) return new Promise((resolve) => { answerOld = () => resolve([PET]); });
      if (path === PET_RECORDS_URL) return Promise.resolve([PET, { id: 'p2', owner_id: 'u2', name: 'Milo', type: 'cat' }]);
      if (path === '/notifications') return Promise.resolve({ notifications: [], unread_count: 0 });
      return Promise.resolve([]);
    });
    await act(async () => { refetchTab(); });
    post.mockResolvedValue({});

    let accepting;
    await act(async () => { accepting = data.acceptInvite('i1'); });
    await act(async () => { answerOld(); await accepting; });

    expect(data.pets.map((p) => p.id)).toEqual(['p1', 'p2']);
  });

  // A screen's re-read during a full reload replaces the reload's fetch:
  // React Query hands the reload the new answer, and the reload still
  // reports a partial load.
  it('a reload whose fetch a screen replaced still reports', async () => {
    let refetchTab;
    function Tab() {
      ({ refetch: refetchTab } = usePetRecordsQuery());
      return null;
    }
    await act(async () => {
      tree = TestRenderer.create(
        <QueryClientProvider client={client}>
          <DataProvider>
            <Tab />
            <Probe />
          </DataProvider>
        </QueryClientProvider>,
      );
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    let held = false;
    get.mockImplementation((path) => {
      if (path === '/pets/p1/weights' && !held) { held = true; return new Promise(() => {}); }
      if (path === '/pets/p1/weights') return Promise.reject(new Error('Network error'));
      if (path === PET_RECORDS_URL) return Promise.resolve([PET]);
      if (path === '/notifications') return Promise.resolve({ notifications: [], unread_count: 0 });
      return Promise.resolve([]);
    });
    post.mockResolvedValue({});

    let accepting;
    await act(async () => { accepting = data.acceptInvite('i1'); });
    // The reload's own fetch is running (its weights request held) before the
    // screen re-reads.
    for (let i = 0; i < 20 && !held; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    }
    expect(held).toBe(true);
    await act(async () => { refetchTab(); });
    await act(async () => { await accepting; });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('1/2 domains failed'));
    warn.mockRestore();
  });

  // Two shared pets accepted back to back: the second reload cancels the
  // first's fetch, which (records being cached) settles with the records it
  // replaced instead of failing. The first reload must not carry on with
  // those — hydrating doses from them, or reporting a load that never
  // happened — but answer with the newer reload's outcome (#183).
  it('a reload replaced by a newer one reports the newer outcome, not the old records', async () => {
    const { getPref } = jest.requireMock('../../services/prefs');
    await mount();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    let holdPets = true;
    get.mockImplementation((path) => {
      if (path === PET_RECORDS_URL && holdPets) { holdPets = false; return new Promise(() => {}); }
      if (path === PET_RECORDS_URL) return Promise.resolve([PET]);
      if (path === '/pets/p1/medications') return Promise.resolve([{ id: 'm3', pet_id: 'p1', name: 'Bravecto', frequency: 'monthly' }]);
      if (path === '/pets/p1/weights') return Promise.reject(new Error('Network error'));
      if (path === '/notifications') return Promise.resolve({ notifications: [], unread_count: 0 });
      return Promise.resolve([]);
    });
    post.mockResolvedValue({});
    getPref.mockClear();

    let first;
    await act(async () => { first = data.acceptInvite('i1'); });
    for (let i = 0; i < 20 && holdPets; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    }
    expect(holdPets).toBe(false);
    await act(async () => { await Promise.all([first, data.acceptInvite('i2')]); });

    // One hydrate, from the newer records; both reloads report its failure.
    const hydrates = getPref.mock.calls.filter(([key]) => key === 'medDoseDays');
    expect(hydrates).toHaveLength(1);
    expect(data.pets[0].medications.map((m) => m.id)).toEqual(['m3']);
    expect(warn.mock.calls.filter(([msg]) => String(msg).includes('1/2 domains failed'))).toHaveLength(2);
    warn.mockRestore();
  });

  // The first reload's fetch keeps running after the second cancels it; its
  // older pets list must not replace the newer one Home's early row shows.
  it('a replaced fetch answering late leaves the newer early names', async () => {
    await mount();
    const MILO = { id: 'p2', owner_id: 'u2', name: 'Milo', type: 'cat' };
    let answerOld;
    get.mockImplementation((path) => {
      if (path === PET_RECORDS_URL && !answerOld) return new Promise((resolve) => { answerOld = () => resolve([PET]); });
      if (path === PET_RECORDS_URL) return Promise.resolve([PET, MILO]);
      if (path === '/notifications') return Promise.resolve({ notifications: [], unread_count: 0 });
      return Promise.resolve([]);
    });
    post.mockResolvedValue({});

    let first;
    await act(async () => { first = data.acceptInvite('i1'); });
    for (let i = 0; i < 20 && !answerOld; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    }
    expect(answerOld).toBeDefined();
    await act(async () => { await data.acceptInvite('i2'); });
    await act(async () => { answerOld(); await first; });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(client.getQueryData(petsKeys.all).map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(data.pets.map((p) => p.id)).toEqual(['p1', 'p2']);
  });

  // A change made while a screen's re-read runs must not be undone by it.
  it('a change during a screen\'s re-read survives it', async () => {
    let refetchTab;
    function Tab() {
      ({ refetch: refetchTab } = usePetRecordsQuery());
      return null;
    }
    await act(async () => {
      tree = TestRenderer.create(
        <QueryClientProvider client={client}>
          <DataProvider>
            <Tab />
            <Probe />
          </DataProvider>
        </QueryClientProvider>,
      );
    });
    const newW = { id: 'w1', pet_id: 'p1', weight: 21, unit: 'kg', logged_at: '2026-10-22T08:00:00Z' };
    let answerOld;
    let saved = false;
    get.mockImplementation((path) => {
      if (path === '/pets/p1/weights' && !answerOld) return new Promise((resolve) => { answerOld = () => resolve([]); });
      if (path === '/pets/p1/weights') return Promise.resolve(saved ? [newW] : []);
      if (path === PET_RECORDS_URL) return Promise.resolve([PET]);
      if (path === '/notifications') return Promise.resolve({ notifications: [], unread_count: 0 });
      return Promise.resolve([]);
    });
    await act(async () => { refetchTab(); });
    post.mockImplementation(() => { saved = true; return Promise.resolve(newW); });

    await act(async () => { await data.addWeight('p1', { weight: '21' }); });
    await act(async () => { answerOld(); await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(data.pets[0].weights.map((w) => w.id)).toEqual(['w1']);
  });

  // The records query and the sign-in load both meet the expired session.
  it('an expired session signs out once', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    get.mockImplementation((path) => (path === PET_RECORDS_URL
      ? Promise.reject(new Error('SESSION_EXPIRED'))
      : Promise.resolve([])));
    await act(async () => {
      tree = TestRenderer.create(
        <QueryClientProvider client={client}>
          <DataProvider>
            <PetsTab />
            <Probe />
          </DataProvider>
        </QueryClientProvider>,
      );
    });

    expect(mockLogout).toHaveBeenCalledTimes(1);
    console.warn.mockRestore();
  });
});

// Each change to one pet applies to that pet as it is in the cache now, not
// as the screen last rendered it.
// A sign-out that failed must not leave every later expired request ignored.
describe('an expired session', () => {
  it('a sign-out that failed is tried again by the next expired request', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockLogout.mockImplementationOnce(() => Promise.reject(new Error('offline')));
    get.mockImplementation((path) => (path === PET_RECORDS_URL ? Promise.reject(new Error('SESSION_EXPIRED')) : Promise.resolve([])));
    await mount();
    // The query met the expiry first and its sign-out failed; the sign-in
    // load, meeting the same expiry, tries again.
    expect(mockLogout).toHaveBeenCalledTimes(2);
    console.warn.mockRestore();
  });
});

describe('changes to one pet', () => {
  it('a new pet with a weight shows the log the server created', async () => {
    await mount();
    post.mockResolvedValue({ id: 'p2', owner_id: 'u1', name: 'Milo', type: 'cat', weight: 4 });
    get.mockImplementation((path) => (path === '/pets/p2/weights'
      ? Promise.resolve([{ id: 'w1', pet_id: 'p2', weight: 4, unit: 'kg', logged_at: '2026-10-22T08:00:00Z' }])
      : Promise.resolve([])));

    await act(async () => { await data.addPet({ name: 'Milo', weight: '4' }); });

    expect(data.pets.find((p) => p.id === 'p2').weights.map((w) => w.id)).toEqual(['w1']);
  });

  it('two weights logged at once both land', async () => {
    await mount();
    post
      .mockResolvedValueOnce({ id: 'w1', pet_id: 'p1', weight: 20, unit: 'kg', logged_at: '2026-10-21T08:00:00Z' })
      .mockResolvedValueOnce({ id: 'w2', pet_id: 'p1', weight: 21, unit: 'kg', logged_at: '2026-10-22T08:00:00Z' });

    await act(async () => { await Promise.all([data.addWeight('p1', { weight: '20' }), data.addWeight('p1', { weight: '21' })]); });

    expect(data.pets[0].weights.map((w) => w.id)).toEqual(['w1', 'w2']);
    expect(data.pets[0].weight).toBe('21');
  });

  // A medication added from the same render must not undo a dose just logged.
  it('a logged dose survives a medication added after it', async () => {
    await mount();
    post
      .mockResolvedValueOnce({ administered_at: '2026-10-22T08:00:00Z' })
      .mockResolvedValueOnce({ id: 'm3', pet_id: 'p1', name: 'Vitamins', frequency: 'daily' });

    await act(async () => {
      await data.logMedicationDose('p1', 'm1');
      await data.addMedication('p1', { name: 'Vitamins', frequency: 'daily' });
    });

    const meds = data.pets[0].medications;
    expect(meds.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(meds[0].lastAdministeredAt).toBe('2026-10-22T08:00:00Z');
  });

  // The weight re-read after an edit must not put the old name back.
  it('an edit survives the weight re-read it starts', async () => {
    await mount();
    patch.mockResolvedValue({ ...PET, name: 'Max', weight: 10 });
    get.mockImplementation((path) => (path === '/pets/p1/weights'
      ? Promise.resolve([{ id: 'w1', pet_id: 'p1', weight: 10, unit: 'kg', logged_at: '2026-10-22T08:00:00Z' }])
      : Promise.resolve([])));

    await act(async () => { await data.updatePet('p1', { name: 'Max', weight: '10' }); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(data.pets[0].name).toBe('Max');
    expect(data.pets[0].weights.map((w) => w.id)).toEqual(['w1']);
  });

  // Regression: updatePet must preserve all six already-mapped client
  // sub-resources verbatim (not wipe expenses or reset activities[].timeOfDay
  // by round-tripping client arrays through toPet/toAct/toVax).
  it('updatePet preserves expenses, activities.timeOfDay, vaccinations.administeredDate, foods, meds, and weights', async () => {
    get.mockImplementation((path) => {
      if (path === PET_RECORDS_URL) return Promise.resolve([PET]);
      if (path === '/pets/p1/vaccinations') {
        return Promise.resolve([
          { id: 'v1', pet_id: 'p1', name: 'Rabies', due_date: '2026-09-01', status: 'completed', administered_date: '2026-08-30', notes: '3-year' },
        ]);
      }
      if (path === '/pets/p1/activities') {
        return Promise.resolve([
          { id: 'a1', pet_id: 'p1', name: 'Evening walk', duration: 45, time_of_day: 'evening', icon: 'walk' },
        ]);
      }
      if (path === '/pets/p1/foods') return Promise.resolve([{ id: 'f1', pet_id: 'p1', name: 'Salmon' }]);
      if (path === '/pets/p1/medications') return Promise.resolve(MEDS);
      if (path === '/pets/p1/weights') {
        return Promise.resolve([{ id: 'w1', pet_id: 'p1', weight: 22.5, unit: 'kg', logged_at: '2026-10-10T08:00:00Z', notes: 'Vet scale' }]);
      }
      if (path === '/pets/p1/expenses') {
        return Promise.resolve([{ id: 'e1', pet_id: 'p1', category: 'vet', amount: 120, incurred_on: '2026-10-12', notes: 'Annual exam' }]);
      }
      if (path === '/notifications') return Promise.resolve({ notifications: [], unread_count: 0 });
      return Promise.resolve([]);
    });
    await mount();
    patch.mockResolvedValue({ ...PET, name: 'Rexy', breed: 'Husky' });

    await act(async () => { await data.updatePet('p1', { name: 'Rexy', breed: 'Husky' }); });

    const updated = data.pets[0];
    expect(updated.name).toBe('Rexy');
    expect(updated.breed).toBe('Husky');
    expect(updated.expenses).toEqual([
      { id: 'e1', category: 'vet', amount: 120, incurredOn: '2026-10-12', notes: 'Annual exam' },
    ]);
    expect(updated.activities).toEqual([
      { id: 'a1', name: 'Evening walk', duration: 45, timeOfDay: 'evening', icon: 'walk' },
    ]);
    expect(updated.vaccinations[0]).toEqual(expect.objectContaining({
      id: 'v1', name: 'Rabies', dueDate: '2026-09-01', status: 'completed', administeredDate: '2026-08-30', notes: '3-year',
    }));
    expect(updated.favoriteFoods).toEqual([{ id: 'f1', name: 'Salmon' }]);
    expect(updated.medications.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(updated.weights).toEqual([
      { id: 'w1', weight: 22.5, unit: 'kg', loggedAt: '2026-10-10T08:00:00Z', notes: 'Vet scale' },
    ]);
  });

  // Saved on the server: no "couldn't save" because the pet isn't listed.
  it('a change to a pet no longer listed still counts as saved', async () => {
    await mount();
    post.mockResolvedValue({ id: 'f1', pet_id: 'p9', name: 'Tuna' });

    let ok;
    await act(async () => { ok = await data.addFavoriteFood('p9', 'Tuna'); });

    expect(ok).toBe(true);
    expect(data.pets.map((p) => p.id)).toEqual(['p1']);
  });
});

// Logout removes the records; nothing that answers late may bring them back.
describe('after logout', () => {
  const records = () => client.getQueryCache().findAll({ queryKey: ['petRecords'] });

  it('a sign-in load that finishes late writes nothing', async () => {
    let answerPets;
    get.mockImplementation((path) => {
      if (path === PET_RECORDS_URL) return new Promise((resolve) => { answerPets = () => resolve([PET]); });
      if (path === '/notifications') return Promise.resolve({ notifications: [], unread_count: 0 });
      return Promise.resolve([]);
    });
    await mount();
    // Watching from before the logout: removing the query cancels the load.
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockUser = null;
    await act(async () => { tree.update(element()); });

    await act(async () => { answerPets(); });

    expect(records()).toHaveLength(0);
    expect(data.pets).toEqual([]);
    // Nothing to report: the load was for an account no longer signed in.
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  // A reload running at logout, with records cached: removing the query
  // cancels its fetch (silently — unlike a fresh reload's cancel, it doesn't
  // fall back to the cached records). Nothing is hydrated or reported.
  it('a reload running at logout hydrates nothing', async () => {
    const { getPref } = jest.requireMock('../../services/prefs');
    await mount();
    let holdPets = true;
    get.mockImplementation((path) => {
      if (path === PET_RECORDS_URL && holdPets) { holdPets = false; return new Promise(() => {}); }
      if (path === '/notifications') return Promise.resolve({ notifications: [], unread_count: 0 });
      return Promise.resolve([]);
    });
    post.mockResolvedValue({});
    let accepting;
    await act(async () => { accepting = data.acceptInvite('i1'); });
    for (let i = 0; i < 20 && holdPets; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    }
    expect(holdPets).toBe(false);
    getPref.mockClear();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    mockUser = null;
    await act(async () => { tree.update(element()); });
    await act(async () => { await accepting; });

    expect(getPref.mock.calls.filter(([key]) => key === 'medDoseDays')).toHaveLength(0);
    expect(records()).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
    // Logout reset these; the next account's load sets them.
    expect(data.dataLoaded).toBe(false);
    expect(data.lastSyncedAt).toBeNull();
    warn.mockRestore();
  });

  // An accept that answers after logout, with the next account signed in:
  // its reload must not bring back the old account's records, nor take over
  // the new account's sign-in load (which must still hydrate its doses).
  it('a reload asked for after logout loads nothing and leaves the next sign-in alone', async () => {
    const { getPref } = jest.requireMock('../../services/prefs');
    await mount();
    let answerAccept;
    post.mockImplementation(() => new Promise((resolve) => { answerAccept = () => resolve({}); }));
    let accepting;
    await act(async () => { accepting = data.acceptInvite('i1'); });

    mockUser = null;
    await act(async () => { tree.update(element()); });
    let answerPets;
    get.mockImplementation((path) => {
      if (path === PET_RECORDS_URL) return new Promise((resolve) => { answerPets = () => resolve([{ ...PET, id: 'p9', owner_id: 'u2' }]); });
      if (path === '/notifications') return Promise.resolve({ notifications: [], unread_count: 0 });
      return Promise.resolve([]);
    });
    mockUser = { id: 'u2' };
    await act(async () => { tree.update(element()); });
    getPref.mockClear();

    await act(async () => { answerAccept(); await accepting; });
    await act(async () => { answerPets(); });
    for (let i = 0; i < 5; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    }

    expect(records().map((q) => q.queryKey)).toEqual([['petRecords', 'u2']]);
    expect(data.pets.map((p) => p.id)).toEqual(['p9']);
    expect(getPref.mock.calls.filter(([key]) => key === 'medDoseDays')).toHaveLength(1);
    expect(data.dataLoaded).toBe(true);
  });

  it('a mutation that answers late writes nothing', async () => {
    await mount();
    let answerAdd;
    post.mockImplementation(() => new Promise((resolve) => { answerAdd = resolve; }));
    let adding;
    await act(async () => { adding = data.addPet({ name: 'Milo' }); });
    mockUser = null;
    await act(async () => { tree.update(element()); });

    await act(async () => { answerAdd({ id: 'p2', owner_id: 'u1', name: 'Milo', type: 'cat' }); await adding; });

    expect(records()).toHaveLength(0);
  });

  // Not the same as "no list yet": a failed first load still shows a pet
  // added afterwards, as before.
  it('a failed first load still shows a pet added afterwards', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    get.mockImplementation((path) => (path === PET_RECORDS_URL ? Promise.reject(new Error('Network error')) : Promise.resolve([])));
    await mount();
    expect(data.pets).toEqual([]);
    post.mockResolvedValue({ id: 'p2', owner_id: 'u1', name: 'Milo', type: 'cat' });

    await act(async () => { await data.addPet({ name: 'Milo' }); });

    expect(data.pets.map((p) => p.id)).toEqual(['p2']);
    console.warn.mockRestore();
  });
});

// A vaccination due tomorrow is "due soon" today, and must read "overdue" once
// the day rolls over while the app stays open — without a reload.
describe('the day rolling over', () => {
  const REAL_TIMERS = [
    'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
    'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate',
    'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
  ];
  let original;
  let handlers;
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-10-15T10:00:00'), doNotFake: REAL_TIMERS });
    // Swapped by hand: the preset's AppState mock must come back intact.
    original = AppState.addEventListener;
    handlers = [];
    AppState.addEventListener = (_, handler) => {
      handlers.push(handler);
      return { remove: jest.fn() };
    };
  });
  afterEach(() => {
    AppState.addEventListener = original;
    jest.useRealTimers();
  });

  it('re-derives vaccination statuses on coming back to the app', async () => {
    vaccinations = [{ id: 'v1', pet_id: 'p1', name: 'Rabies', status: 'upcoming', due_date: '2026-10-16' }];
    await mount();
    expect(data.pets[0].vaccinations[0].status).toBe('due_soon');
    const before = data.pets;

    jest.setSystemTime(new Date('2026-10-17T09:00:00'));
    await act(async () => { handlers.forEach((h) => h('active')); });

    expect(data.pets[0].vaccinations[0].status).toBe('overdue');
    expect(data.pets).not.toBe(before);
  });

  it('leaves the list as it is when no status changes', async () => {
    vaccinations = [{ id: 'v1', pet_id: 'p1', name: 'Rabies', status: 'completed', due_date: '2026-10-16' }];
    await mount();
    const before = data.pets;

    jest.setSystemTime(new Date('2026-10-17T09:00:00'));
    await act(async () => { handlers.forEach((h) => h('active')); });

    expect(data.pets).toBe(before);
  });
});

describe('Phase 2 Track 2 architecture upgrades', () => {
  it('bulk-hydrates all six sub-resources from one GET /pets?include=... request', async () => {
    get.mockImplementation((path) => {
      if (path === PET_RECORDS_URL) {
        return Promise.resolve([{
          ...PET,
          vaccinations: [{ id: 'v1', pet_id: 'p1', name: 'Rabies', due_date: '2099-05-01', status: 'upcoming' }],
          activities: [{ id: 'a1', pet_id: 'p1', name: 'Walk', duration: '30', time_of_day: 'evening', icon: 'walk' }],
          foods: [{ id: 'f1', pet_id: 'p1', name: 'Salmon' }],
          medications: MEDS,
          weights: [{ id: 'w1', pet_id: 'p1', weight: 22.5, unit: 'kg', logged_at: '2026-10-01' }],
          expenses: [{ id: 'e1', pet_id: 'p1', category: 'vet', amount: 90, incurred_on: '2026-10-01' }],
        }]);
      }
      if (path === '/notifications') return Promise.resolve({ notifications: [], unread_count: 0 });
      return Promise.resolve([]);
    });

    await mount();

    const petSubCalls = get.mock.calls.filter(([p]) => p.startsWith('/pets/p1/'));
    expect(petSubCalls).toHaveLength(0);
    expect(data.pets).toHaveLength(1);
    expect(data.pets[0].vaccinations[0].name).toBe('Rabies');
    expect(data.pets[0].activities[0].timeOfDay).toBe('evening');
    expect(data.pets[0].favoriteFoods[0].name).toBe('Salmon');
    expect(data.pets[0].medications).toHaveLength(2);
    expect(data.pets[0].weights[0].weight).toBe(22.5);
    expect(data.pets[0].expenses[0].amount).toBe(90);
    expect(data.pets[0].missing).toBeUndefined();
  });

  it('rescheduleVaccination PATCHes the shot, updates cache, and refetches reminders', async () => {
    vaccinations = [{ id: 'v1', pet_id: 'p1', name: 'Rabies', due_date: '2026-01-01', status: 'overdue', notes: 'old' }];
    await mount();
    const remindersBefore = get.mock.calls.filter(([p]) => p === '/reminders').length;
    patch.mockResolvedValue({
      id: 'v1', pet_id: 'p1', name: 'Rabies Booster', due_date: '2099-06-15', status: 'upcoming', notes: 'rescheduled',
    });

    let updated;
    await act(async () => {
      updated = await data.rescheduleVaccination('p1', 'v1', {
        dueDate: '2099-06-15', name: 'Rabies Booster', notes: 'rescheduled',
      });
    });

    expect(patch).toHaveBeenCalledWith('/pets/p1/vaccinations/v1', {
      due_date: '2099-06-15', name: 'Rabies Booster', notes: 'rescheduled',
    });
    expect(updated).toEqual(expect.objectContaining({ id: 'v1', name: 'Rabies Booster', dueDate: '2099-06-15', status: 'upcoming' }));
    expect(data.pets[0].vaccinations[0].dueDate).toBe('2099-06-15');
    expect(get.mock.calls.filter(([p]) => p === '/reminders').length).toBeGreaterThan(remindersBefore);
  });

  it('deleteWeight clears pet.weight to null when the final entry is removed', async () => {
    get.mockImplementation((path) => {
      if (path === PET_RECORDS_URL) {
        return Promise.resolve([{
          ...PET,
          weight: 14.5,
          vaccinations: [], activities: [], foods: [], medications: [], expenses: [],
          weights: [{ id: 'w1', pet_id: 'p1', weight: 14.5, unit: 'kg', logged_at: '2026-10-01' }],
        }]);
      }
      return Promise.resolve([]);
    });
    await mount();
    del.mockResolvedValue(null);

    await act(async () => { await data.deleteWeight('p1', 'w1'); });

    expect(data.pets[0].weights).toEqual([]);
    expect(data.pets[0].weight).toBeNull();
  });

  it('throwing mutations trigger logout on SESSION_EXPIRED while still rejecting', async () => {
    await mount();
    post.mockRejectedValueOnce(new Error('SESSION_EXPIRED'));

    await act(async () => {
      await expect(data.addClinic('p1', { name: 'Happy Paws' })).rejects.toThrow('SESSION_EXPIRED');
    });

    expect(mockLogout).toHaveBeenCalledTimes(1);
  });

  it('keeps useData() context value memoized across unrelated parent re-renders', async () => {
    const snapshots = [];
    function MemoProbe() {
      snapshots.push(useData());
      return null;
    }
    await act(async () => {
      tree = TestRenderer.create(
        <QueryClientProvider client={client}>
          <DataProvider>
            <MemoProbe />
          </DataProvider>
        </QueryClientProvider>,
      );
    });
    const afterMount = snapshots[snapshots.length - 1];
    await act(async () => {
      tree.update(
        <QueryClientProvider client={client}>
          <DataProvider>
            <MemoProbe />
          </DataProvider>
        </QueryClientProvider>,
      );
    });

    expect(snapshots[snapshots.length - 1]).toBe(afterMount);
  });
});
