// Network reachability (NetInfo) → React Query onlineManager + OfflineBanner.
// Guarded require (PawPawCare's defensive native-module pattern): if an OTA
// lands on an older binary without NetInfo, everything stays optimistically
// online instead of crashing.
import { useEffect, useState } from 'react';
import { onlineManager } from '@tanstack/react-query';

let NetInfo = null;
try {
  // eslint-disable-next-line global-require
  const mod = require('@react-native-community/netinfo');
  NetInfo = mod?.default ?? mod ?? null;
} catch (_) {
  NetInfo = null;
}

/**
 * Only explicit `false` means offline. NetInfo frequently reports
 * `isInternetReachable: null` (unknown) on cold start or during interface
 * handoffs — treating `null` as offline would flash false banners and stall
 * React Query requests.
 */
export function isStateOffline(state) {
  if (!state || typeof state !== 'object') return false;
  return state.isConnected === false || state.isInternetReachable === false;
}

/**
 * Connect React Query's onlineManager to NetInfo so queries pause cleanly when
 * offline and automatically refetch stale data when connectivity returns.
 */
export function wireQueryOnlineManager() {
  if (!NetInfo?.addEventListener) return () => {};
  let currentCleanup = null;
  onlineManager.setEventListener((setOnline) => {
    let active = true;
    const apply = (state) => {
      if (!active) return;
      setOnline(!isStateOffline(state));
    };
    const unsubscribe = NetInfo.addEventListener(apply);
    if (typeof NetInfo.fetch === 'function') {
      NetInfo.fetch().then(apply).catch(() => {});
    }
    currentCleanup = () => {
      active = false;
      unsubscribe?.();
    };
    return currentCleanup;
  });
  return () => {
    currentCleanup?.();
    currentCleanup = null;
  };
}

/** True only when NetInfo explicitly reports no connection or no internet. */
export function useIsOffline() {
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    if (!NetInfo?.addEventListener) return undefined;
    let alive = true;
    const apply = (state) => {
      if (!alive) return;
      setOffline(isStateOffline(state));
    };
    const unsubscribe = NetInfo.addEventListener(apply);
    if (typeof NetInfo.fetch === 'function') {
      NetInfo.fetch().then(apply).catch(() => {});
    }
    return () => {
      alive = false;
      unsubscribe?.();
    };
  }, []);

  return offline;
}
