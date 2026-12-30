import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { AccessibilityInfo, Text } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { QueryClient, QueryClientProvider, onlineManager, useQuery } from '@tanstack/react-query';
import {
  __resetNetworkConfigForTest,
  isStateOffline,
  wireQueryOnlineManager,
} from '../network';
import { QUERY_CLIENT_DEFAULTS } from '../queryRetry';
import OfflineBanner from '../../components/OfflineBanner';

jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => ({ top: 20, bottom: 0, left: 0, right: 0 }),
  };
});

describe('network connectivity & OfflineBanner', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    __resetNetworkConfigForTest();
    onlineManager.setOnline(true);
  });

  test('isStateOffline only flags explicit OS disconnect (isConnected === false)', () => {
    expect(isStateOffline(null)).toBe(false);
    expect(isStateOffline(undefined)).toBe(false);
    expect(isStateOffline({})).toBe(false);
    expect(isStateOffline({ isConnected: true, isInternetReachable: null })).toBe(false);
    expect(isStateOffline({ isConnected: null, isInternetReachable: null })).toBe(false);
    expect(isStateOffline({ isConnected: true, isInternetReachable: true })).toBe(false);
    // Blocked Google reachability probe must NOT mark PawPawCare offline.
    expect(isStateOffline({ isConnected: true, isInternetReachable: false })).toBe(false);
    expect(isStateOffline({ isConnected: false, isInternetReachable: null })).toBe(true);
    expect(isStateOffline({ isConnected: false, isInternetReachable: false })).toBe(true);
  });

  test('wireQueryOnlineManager disables third-party Google reachability probes and tracks OS connectivity', async () => {
    let listener = null;
    const unsubscribe = jest.fn();
    NetInfo.addEventListener.mockImplementationOnce((cb) => {
      listener = cb;
      return unsubscribe;
    });
    NetInfo.fetch.mockResolvedValueOnce({ isConnected: true, isInternetReachable: null });

    const stop = wireQueryOnlineManager();
    await Promise.resolve();

    expect(NetInfo.configure).toHaveBeenCalledTimes(1);
    const configArg = NetInfo.configure.mock.calls[0][0];
    expect(configArg.shouldFetchWiFiSSID).toBe(false);
    expect(configArg.reachabilityShouldRun()).toBe(false);
    expect(onlineManager.isOnline()).toBe(true);

    // Blocked Google reachability probe keeps onlineManager online.
    listener({ isConnected: true, isInternetReachable: false });
    expect(onlineManager.isOnline()).toBe(true);

    listener({ isConnected: false, isInternetReachable: false });
    expect(onlineManager.isOnline()).toBe(false);

    listener({ isConnected: true, isInternetReachable: null });
    expect(onlineManager.isOnline()).toBe(true);

    stop();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  test('OfflineBanner shows when disconnected, announces for VoiceOver, and stays hidden when connected', async () => {
    const announceSpy = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    let listener = null;
    NetInfo.addEventListener.mockImplementationOnce((cb) => {
      listener = cb;
      return jest.fn();
    });
    NetInfo.fetch.mockResolvedValueOnce({ isConnected: true, isInternetReachable: null });

    let tree;
    await act(async () => {
      tree = TestRenderer.create(<OfflineBanner />);
    });
    expect(tree.toJSON()).toBeNull();

    await act(async () => {
      listener({ isConnected: true, isInternetReachable: false });
    });
    expect(tree.toJSON()).toBeNull();

    await act(async () => {
      listener({ isConnected: false, isInternetReachable: false });
    });
    const combined = tree.root.findAllByType(Text).map((n) => String(n.props.children)).join(' ');
    expect(combined).toMatch(/offline/i);
    expect(announceSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      listener({ isConnected: true, isInternetReachable: true });
    });
    expect(tree.toJSON()).toBeNull();

    act(() => tree.unmount());
    announceSpy.mockRestore();
  });

  test('QUERY_CLIENT_DEFAULTS fails offline queries instead of pausing (no false empty Pets tab) and refetches on reconnect', async () => {
    const flush = () => new Promise((resolve) => setTimeout(resolve, 20));
    onlineManager.setOnline(false);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          ...QUERY_CLIENT_DEFAULTS.queries,
          retry: false, // immediate failure in unit test
          gcTime: 0,
        },
      },
    });

    let call = 0;
    const fetchPets = jest.fn(() => {
      call += 1;
      if (call === 1) return Promise.reject(new Error('Network request failed'));
      return Promise.resolve([{ id: 'p1', name: 'Luna', type: 'cat', color: '#ffddb8', vaccinations: [] }]);
    });

    let latestState = null;
    function PetsOfflineProbe() {
      const q = useQuery({ queryKey: ['pets', 'u1'], queryFn: fetchPets });
      latestState = { status: q.status, fetchStatus: q.fetchStatus, isLoading: q.isLoading, isError: q.isError, data: q.data };
      if (q.isError && !q.data) return <Text>Couldn&apos;t load your pets.</Text>;
      if (!q.data || q.data.length === 0) return <Text>Add your first pet</Text>;
      return <Text>{q.data[0].name}</Text>;
    }

    let tree;
    try {
      await act(async () => {
        tree = TestRenderer.create(
          <QueryClientProvider client={queryClient}>
            <PetsOfflineProbe />
          </QueryClientProvider>,
        );
      });
      await act(async () => {
        await flush();
      });

      // Must fail into the error state rather than pausing in pending (which would render "Add your first pet").
      expect(latestState.fetchStatus).not.toBe('paused');
      expect(latestState.isError).toBe(true);
      expect(tree.root.findByType(Text).props.children).toBe("Couldn't load your pets.");

      // Reconnecting automatically refetches because refetchOnReconnect: true is explicitly set.
      await act(async () => {
        onlineManager.setOnline(true);
        await flush();
      });

      expect(fetchPets).toHaveBeenCalledTimes(2);
      expect(tree.root.findByType(Text).props.children).toBe('Luna');
    } finally {
      if (tree) act(() => tree.unmount());
      queryClient.clear();
    }
  });

  test('degrades cleanly to online when NetInfo native module is unavailable', async () => {
    const missingFactory = jest.fn(() => {
      throw new Error('Cannot find native module RNCNetInfo');
    });
    jest.resetModules();
    let isolatedReact;
    let IsolatedRenderer;
    let isolatedWire;
    let IsolatedBanner;

    jest.isolateModules(() => {
      jest.doMock('@react-native-community/netinfo', missingFactory);
      isolatedReact = require('react');
      IsolatedRenderer = require('react-test-renderer');
      ({ wireQueryOnlineManager: isolatedWire } = require('../network'));
      IsolatedBanner = require('../../components/OfflineBanner').default;
    });

    expect(missingFactory).toHaveBeenCalledTimes(1);
    expect(() => isolatedWire()).not.toThrow();
    let tree;
    await IsolatedRenderer.act(async () => {
      tree = IsolatedRenderer.create(isolatedReact.createElement(IsolatedBanner));
    });
    expect(tree.toJSON()).toBeNull();
    IsolatedRenderer.act(() => tree.unmount());
  });
});
