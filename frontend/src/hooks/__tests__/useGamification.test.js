import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// milestoneLabel is pure, while the query hooks read useAuth() + services/api.
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(() => Promise.resolve(null)),
  setItem: jest.fn(() => Promise.resolve()),
  removeItem: jest.fn(() => Promise.resolve()),
}));
let mockUser = { id: 'user-a' };
jest.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: mockUser }),
}));
jest.mock('../../services/api', () => ({
  get: jest.fn(),
}));

import { get } from '../../services/api';
import { gamificationKeys } from '../queryKeys';
import { milestoneLabel, useGamificationRecap, useGamificationSummary } from '../useGamification';

describe('milestoneLabel', () => {
  it('labels known milestone keys', () => {
    expect(milestoneLabel('first_record')).toBe('First health record');
    expect(milestoneLabel('records_100')).toBe('100 health records');
    expect(milestoneLabel('weights_5')).toBe('5 weight entries');
    expect(milestoneLabel('vax_complete')).toBe('Vaccinations all caught up');
  });

  it('labels anniversaries with correct pluralization', () => {
    expect(milestoneLabel('anniversary_1')).toBe('1 year together');
    expect(milestoneLabel('anniversary_7')).toBe('7 years together');
  });

  it('returns null for unknown keys — a newer server must never render raw identifiers', () => {
    expect(milestoneLabel('records_500')).toBeNull();
    expect(milestoneLabel('anniversary_x')).toBeNull();
    expect(milestoneLabel('')).toBeNull();
    expect(milestoneLabel(null)).toBeNull();
    expect(milestoneLabel(undefined)).toBeNull();
  });
});

describe('cross-account gamification cache isolation', () => {
  let client;
  let tree;
  let latest;

  function Probe() {
    // React Query tracks properties read during render, so destructure `data`.
    const { data: summary } = useGamificationSummary();
    const { data: recap } = useGamificationRecap(true);
    latest = { summary, recap };
    return null;
  }

  const element = () => (
    <QueryClientProvider client={client}>
      <Probe />
    </QueryClientProvider>
  );

  async function settle(step) {
    await act(async () => { await step?.(); });
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    }
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockUser = { id: 'user-a' };
    latest = undefined;
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  });

  afterEach(() => {
    act(() => tree?.unmount());
    tree = undefined;
    client.clear();
  });

  it('does not fetch when signed out', async () => {
    mockUser = null;
    await settle(() => { tree = TestRenderer.create(element()); });

    expect(get).not.toHaveBeenCalled();
    expect(latest.summary).toBeUndefined();
    expect(latest.recap).toBeUndefined();
  });

  it('never serves User A cached summary or recap to User B after switching accounts', async () => {
    const userASummary = { streaks: [{ pet_id: 'pet-a', current_weeks: 6 }], milestones: [{ id: 'm-a', pet_id: 'pet-a', key: 'first_record' }] };
    const userARecap = { since: '2026-10-08', per_pet: [{ pet_id: 'pet-a', doses: 7, weights: 1, activities: 4, vax_current: true }] };
    const userBSummary = { streaks: [{ pet_id: 'pet-b', current_weeks: 1 }], milestones: [] };
    const userBRecap = { since: '2026-10-08', per_pet: [{ pet_id: 'pet-b', doses: 1, weights: 0, activities: 0, vax_current: false }] };

    let resolveUserBSummary;
    let resolveUserBRecap;
    get.mockImplementation((path) => {
      if (mockUser?.id === 'user-a') {
        return Promise.resolve(path === '/gamification/summary' ? userASummary : userARecap);
      }
      if (path === '/gamification/summary') {
        return new Promise((resolve) => { resolveUserBSummary = resolve; });
      }
      return new Promise((resolve) => { resolveUserBRecap = resolve; });
    });

    await settle(() => { tree = TestRenderer.create(element()); });
    expect(latest.summary).toEqual(userASummary);
    expect(latest.recap).toEqual(userARecap);
    expect(client.getQueryData(gamificationKeys.summary('user-a'))).toEqual(userASummary);
    expect(client.getQueryData(gamificationKeys.recap('user-a'))).toEqual(userARecap);

    // Switch directly to User B while User B's requests are in flight:
    // User B must NOT see User A's cached data even before logout cleanup runs.
    mockUser = { id: 'user-b' };
    await settle(() => { tree.update(element()); });
    expect(latest.summary).toBeUndefined();
    expect(latest.recap).toBeUndefined();

    // Now resolve User B's in-flight requests.
    await settle(() => {
      resolveUserBSummary(userBSummary);
      resolveUserBRecap(userBRecap);
    });
    expect(latest.summary).toEqual(userBSummary);
    expect(latest.recap).toEqual(userBRecap);
  });
});
