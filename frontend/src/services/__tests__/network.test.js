import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { onlineManager } from '@tanstack/react-query';
import { isStateOffline, wireQueryOnlineManager } from '../network';
import OfflineBanner from '../../components/OfflineBanner';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 20, bottom: 0, left: 0, right: 0 }),
}));

describe('network reachability & OfflineBanner', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    onlineManager.setOnline(true);
  });

  test('isStateOffline only flags explicit false, never null or unknown states', () => {
    expect(isStateOffline(null)).toBe(false);
    expect(isStateOffline(undefined)).toBe(false);
    expect(isStateOffline({})).toBe(false);
    expect(isStateOffline({ isConnected: true, isInternetReachable: null })).toBe(false);
    expect(isStateOffline({ isConnected: null, isInternetReachable: null })).toBe(false);
    expect(isStateOffline({ isConnected: true, isInternetReachable: true })).toBe(false);
    expect(isStateOffline({ isConnected: false, isInternetReachable: null })).toBe(true);
    expect(isStateOffline({ isConnected: true, isInternetReachable: false })).toBe(true);
    expect(isStateOffline({ isConnected: false, isInternetReachable: false })).toBe(true);
  });

  test('wireQueryOnlineManager updates TanStack Query onlineManager and ignores null reachability', async () => {
    let listener = null;
    const unsubscribe = jest.fn();
    NetInfo.addEventListener.mockImplementationOnce((cb) => {
      listener = cb;
      return unsubscribe;
    });
    NetInfo.fetch.mockResolvedValueOnce({ isConnected: true, isInternetReachable: null });

    const stop = wireQueryOnlineManager();
    await Promise.resolve();
    expect(onlineManager.isOnline()).toBe(true);

    listener({ isConnected: true, isInternetReachable: null });
    expect(onlineManager.isOnline()).toBe(true);

    listener({ isConnected: false, isInternetReachable: false });
    expect(onlineManager.isOnline()).toBe(false);

    listener({ isConnected: true, isInternetReachable: false });
    expect(onlineManager.isOnline()).toBe(false);

    listener({ isConnected: true, isInternetReachable: true });
    expect(onlineManager.isOnline()).toBe(true);

    stop();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  test('OfflineBanner stays hidden online or when reachability is null, and renders when offline', async () => {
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
      listener({ isConnected: true, isInternetReachable: null });
    });
    expect(tree.toJSON()).toBeNull();

    await act(async () => {
      listener({ isConnected: false, isInternetReachable: false });
    });
    const combined = tree.root.findAllByType(Text).map((n) => String(n.props.children)).join(' ');
    expect(combined).toMatch(/offline/i);

    await act(async () => {
      listener({ isConnected: true, isInternetReachable: true });
    });
    expect(tree.toJSON()).toBeNull();

    act(() => tree.unmount());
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
