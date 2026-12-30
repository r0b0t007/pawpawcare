import 'react-native-url-polyfill/auto';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, ActivityIndicator } from 'react-native';
import { useNavigationContainerRef } from '@react-navigation/native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import {
  useFonts,
  PlusJakartaSans_400Regular,
  PlusJakartaSans_500Medium,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
  PlusJakartaSans_800ExtraBold,
} from '@expo-google-fonts/plus-jakarta-sans';
import { StatusBar } from 'expo-status-bar';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { QUERY_CLIENT_DEFAULTS } from './src/services/queryRetry';
import { ObserveRoot, ObserveNavigationContainer, configureObserve } from './src/services/observe';
import { initSentry, registerNavigation, wrapRoot } from './src/services/sentry';
import { wireQueryOnlineManager } from './src/services/network';

import { AuthProvider, useAuth } from './src/context/AuthContext';
import { DataProvider } from './src/context/DataContext';
import { OfflineBanner, ToastHost } from './src/components';
import { NotificationPermissionWatcher } from './src/hooks/useNotificationPermission';
import { NotificationsRefresher } from './src/hooks/useNotifications';
import AppErrorBoundary from './src/components/AppErrorBoundary';
import { track, trackScreen } from './src/services/analytics';
import {
  addNotificationResponseListener,
  clearLastNotificationResponseAsync,
  getLastNotificationResponseAsync,
} from './src/services/notifications';
import AppNavigator from './src/navigation/AppNavigator';
import { GOOGLE_WEB_CLIENT_ID, GOOGLE_IOS_CLIENT_ID } from './src/config';
import i18n, { initI18n } from './src/i18n';
import { ui } from './src/theme';

// Hold the native splash screen until fonts and saved locale are ready so
// cold launch transitions straight into the app without a spinner flash.
// Guarded require so Jest / web / older clients without the module never throw.
let SplashScreen = null;
try {
  SplashScreen = require('expo-splash-screen');
  SplashScreen.preventAutoHideAsync().catch(() => {});
} catch (_) {
  SplashScreen = null;
}

// Must match app.json's expo-splash-screen.backgroundColor so launch handoff never flashes.
const SPLASH_BG = '#fff8f4';
// Hold the native splash only for fast session restores; on slow networks hand
// off to AppNavigator's spinner rather than looking frozen for ~32s.
const SPLASH_AUTH_HOLD_MS = 1500;
// Hard ceiling outside AppErrorBoundary so a stalled boot can never freeze splash.
const SPLASH_HARD_TIMEOUT_MS = 5000;

let splashHidden = false;
let splashHardTimer = null;
let onSplashHidden = null;

function hideSplashOnce() {
  if (splashHardTimer) {
    clearTimeout(splashHardTimer);
    splashHardTimer = null;
  }
  if (splashHidden) return;
  splashHidden = true;
  onSplashHidden?.();
  SplashScreen?.hideAsync?.()?.catch?.(() => {});
}

// Must run at module scope, before any screen mounts.
initSentry();
configureObserve({ integrations: { 'react-navigation': true } });
wireQueryOnlineManager();

// i18n: importing src/i18n already initialised it in the device language;
// this loads the saved Language setting. Started here so the pref read
// overlaps font loading, and awaited before the first real render so a user
// who picked another language never sees a flash of the device one.
const i18nReady = initI18n();

// Configure Google Sign-In once. webClientId is the audience the backend
// verifies the ID token against; iosClientId wires the native iOS flow. Skip
// when unconfigured (dev/CI) so the SDK doesn't warn — the button then no-ops.
// Guarded require (the codebase's defensive native-module pattern): a static
// import throws at bundle-eval time on any binary without the native module
// (Expo Go, dev clients built before the social-login release), which would
// crash the whole app — email login included — before anything renders.
if (GOOGLE_WEB_CLIENT_ID) {
  try {
    const { GoogleSignin } = require('@react-native-google-signin/google-signin');
    GoogleSignin.configure({
      webClientId: GOOGLE_WEB_CLIENT_ID,
      iosClientId: GOOGLE_IOS_CLIENT_ID || undefined,
    });
  } catch (_) {
    // Native module absent — SocialAuthButtons hides the Google button.
  }
}

const queryClient = new QueryClient({
  defaultOptions: QUERY_CLIENT_DEFAULTS,
});

// Module-scope dedup set so error-boundary resets or Android Activity
// recreations in the same JS process never replay an already-handled tap.
const handledNotificationIds = new Set();

// Test-only helper to isolate module-scope cold-start state between test cases.
export function __resetColdStartStateForTest() {
  handledNotificationIds.clear();
  splashHidden = false;
  onSplashHidden = null;
  if (splashHardTimer) {
    clearTimeout(splashHardTimer);
    splashHardTimer = null;
  }
}

// Hide the native splash once AuthProvider settles, or after SPLASH_AUTH_HOLD_MS
// on slow networks so AppNavigator's animated spinner takes over.
function SplashHider() {
  const { isLoading } = useAuth();
  useEffect(() => {
    if (!isLoading) {
      hideSplashOnce();
      return undefined;
    }
    const timer = setTimeout(hideSplashOnce, SPLASH_AUTH_HOLD_MS);
    return () => clearTimeout(timer);
  }, [isLoading]);
  return null;
}

// Handles both warm-start and cold-start notification taps. Cold-start taps
// arrive before AuthProvider finishes restoring the session (when Main isn't
// mounted yet), so we buffer the target screen until both navReady and user
// are settled, deduplicating across remounts and clearing the OS last-response
// cache once handled.
function NotificationTapNavigator({ navRef, navReady }) {
  const { user, isLoading, restoreFailed } = useAuth();
  const pendingScreenRef = useRef(null);
  const readyStateRef = useRef({ navReady: false, user: null, isLoading: true, restoreFailed: false });
  readyStateRef.current = { navReady, user, isLoading, restoreFailed };

  const handleResponse = useCallback((response) => {
    if (!response) return;
    const id = response?.notification?.request?.identifier;
    if (id) {
      if (handledNotificationIds.has(id)) return;
      if (handledNotificationIds.size > 50) handledNotificationIds.clear();
      handledNotificationIds.add(id);
    }
    clearLastNotificationResponseAsync();

    const data = response?.notification?.request?.content?.data ?? {};
    track('notification_opened', { kind: data.kind || 'reminder' });
    const screen = data.screen || 'Notifications';
    const {
      navReady: isNavReady,
      user: currentUser,
      isLoading: authLoading,
      restoreFailed: authRestoreFailed,
    } = readyStateRef.current;
    if (isNavReady && !authLoading && currentUser && navRef.isReady()) {
      navRef.navigate('Main', { screen: 'Dashboard', params: { screen } });
    } else if (authLoading || authRestoreFailed || currentUser) {
      // Buffer only while auth is restoring, offline-retrying, or signed in
      // awaiting navReady; drop taps received while explicitly signed out so a
      // later sign-in (possibly another account) doesn't jump to the inbox.
      pendingScreenRef.current = screen;
    }
  }, [navRef]);

  useEffect(() => {
    let alive = true;
    getLastNotificationResponseAsync().then((response) => {
      if (alive && response) handleResponse(response);
    });
    const sub = addNotificationResponseListener(handleResponse);
    return () => {
      alive = false;
      sub.remove();
    };
  }, [handleResponse]);

  useEffect(() => {
    if (!pendingScreenRef.current) return;
    if (isLoading || restoreFailed) return;
    if (!user) {
      pendingScreenRef.current = null;
      return;
    }
    if (navReady && navRef.isReady()) {
      const screen = pendingScreenRef.current;
      pendingScreenRef.current = null;
      navRef.navigate('Main', { screen: 'Dashboard', params: { screen } });
    }
  }, [navReady, navRef, user, isLoading, restoreFailed]);

  return null;
}

function App() {
  const navRef = useNavigationContainerRef();
  const routeNameRef = useRef(null);
  const [navReady, setNavReady] = useState(false);

  const [languageReady, setLanguageReady] = useState(false);
  useEffect(() => {
    let alive = true;
    i18nReady.finally(() => {
      if (alive) setLanguageReady(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  const [fontsLoaded, fontError] = useFonts({
    PlusJakartaSans_400Regular,
    PlusJakartaSans_500Medium,
    PlusJakartaSans_600SemiBold,
    PlusJakartaSans_700Bold,
    PlusJakartaSans_800ExtraBold,
  });

  // Hard safety ceiling outside AppErrorBoundary: even if fonts, i18n, or
  // error recovery stall, never strand the user behind a static native splash.
  const [splashDismissed, setSplashDismissed] = useState(splashHidden);
  useEffect(() => {
    onSplashHidden = () => setSplashDismissed(true);
    if (splashHidden) {
      setSplashDismissed(true);
      return () => {
        onSplashHidden = null;
      };
    }
    splashHardTimer = setTimeout(hideSplashOnce, SPLASH_HARD_TIMEOUT_MS);
    return () => {
      onSplashHidden = null;
      if (splashHardTimer) {
        clearTimeout(splashHardTimer);
        splashHardTimer = null;
      }
    };
  }, []);

  // Proceed if fonts fail to load rather than stranding the user on a splash.
  const appReady = (fontsLoaded || !!fontError) && languageReady;

  if (!appReady) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: SPLASH_BG }}>
        {(!SplashScreen || splashDismissed) ? (
          <ActivityIndicator size="large" color={ui.accent} accessibilityLabel={i18n.t('common.loading')} />
        ) : null}
      </View>
    );
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        {/* onError cancels App's safety timer alongside CrashFallback's own splash dismiss. */}
        <AppErrorBoundary onReset={() => queryClient.clear()} onError={hideSplashOnce}>
        <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <SplashHider />
          <DataProvider>
            <OfflineBanner />
            {/* Nested provider re-measures insets below OfflineBanner so screens
                don't apply the top status-bar/notch inset twice while offline. */}
            <SafeAreaProvider style={{ flex: 1 }}>
              <ObserveNavigationContainer
                ref={navRef}
                onReady={() => {
                  registerNavigation(navRef);
                  routeNameRef.current = navRef.getCurrentRoute()?.name;
                  trackScreen(routeNameRef.current);
                  setNavReady(true);
                }}
                onStateChange={() => {
                  // Manual screen tracking: route NAMES only, never params/content.
                  const current = navRef.getCurrentRoute()?.name;
                  if (current && current !== routeNameRef.current) trackScreen(current);
                  routeNameRef.current = current;
                }}
              >
                <StatusBar style="dark" backgroundColor="#fffaf6" />
                <AppNavigator />
                <ToastHost />
                <NotificationTapNavigator navRef={navRef} navReady={navReady} />
                {/* One AppState listener for the notification permission, and the
                    reaction to a grant wherever it happens (CHW-230). */}
                <NotificationPermissionWatcher />
                <NotificationsRefresher />
              </ObserveNavigationContainer>
            </SafeAreaProvider>
          </DataProvider>
        </AuthProvider>
        </QueryClientProvider>
        </AppErrorBoundary>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

export default wrapRoot(ObserveRoot.wrap(App));
