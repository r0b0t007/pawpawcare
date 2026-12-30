// Network connectivity (NetInfo) → React Query onlineManager + OfflineBanner.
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

let netInfoConfigured = false;
function configureNetInfoOnce() {
  if (netInfoConfigured || !NetInfo?.configure) return;
  netInfoConfigured = true;
  // Disable NetInfo's periodic pings to clients3.google.com/generate_204 and
  // Wi-Fi SSID collection: PawPawCare never sends unconsented third-party
  // probes, and firewalls/DNS filters blocking Google must never falsely mark
  // the app offline while api.pawpawcare.app is reachable.
  NetInfo.configure({
    reachabilityShouldRun: () => false,
    shouldFetchWiFiSSID: false,
  });
}

/**
 * Only an explicit OS disconnect (`isConnected === false`) marks the app
 * offline. Unknown (`null`/`undefined`) and third-party reachability probes
 * (`isInternetReachable`) are ignored so cold-start races and DNS filters
 * never flash false banners.
 */
export function isStateOffline(state) {
  if (!state || typeof state !== 'object') return false;
  return state.isConnected === false;
}

/**
 * Connect React Query's onlineManager to NetInfo so active useQuery observers
 * automatically refetch stale or failed queries when connectivity returns.
 */
export function wireQueryOnlineManager() {
  if (!NetInfo?.addEventListener) return () => {};
  configureNetInfoOnce();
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

/** True only when NetInfo explicitly reports no active network interface. */
export function useIsOffline() {
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    if (!NetInfo?.addEventListener) return undefined;
    configureNetInfoOnce();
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

export function __resetNetworkConfigForTest() {
  netInfoConfigured = false;
}
