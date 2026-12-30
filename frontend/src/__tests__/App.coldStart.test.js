import React from 'react';
import { ActivityIndicator } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

const mockNavigate = jest.fn();
const mockGetCurrentRoute = jest.fn(() => ({ name: 'Home' }));
let mockNavReady = true;
const mockNavRef = {
  isReady: () => mockNavReady,
  navigate: mockNavigate,
  getCurrentRoute: mockGetCurrentRoute,
};
let mockFontsState = [true, null];
let mockAuthState = { user: { id: 'u1' }, isLoading: false, restoreFailed: false };
let mockLastResponse = null;
let capturedResponseListener = null;
let capturedOnReady = null;
let capturedBoundaryOnError = null;

jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: jest.fn(() => Promise.resolve()),
  hideAsync: jest.fn(() => Promise.resolve()),
}));
jest.mock('@expo-google-fonts/plus-jakarta-sans', () => ({
  useFonts: () => mockFontsState,
  PlusJakartaSans_400Regular: 'r',
  PlusJakartaSans_500Medium: 'm',
  PlusJakartaSans_600SemiBold: 'sb',
  PlusJakartaSans_700Bold: 'b',
  PlusJakartaSans_800ExtraBold: 'eb',
}));
jest.mock('@react-navigation/native', () => ({
  useNavigationContainerRef: () => mockNavRef,
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaProvider: ({ children }) => children,
}));
jest.mock('react-native-gesture-handler', () => ({
  GestureHandlerRootView: ({ children }) => children,
}));
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('../services/observe', () => ({
  ObserveRoot: { wrap: (C) => C },
  ObserveNavigationContainer: ({ children, onReady }) => {
    capturedOnReady = onReady;
    return children;
  },
  configureObserve: jest.fn(),
}));
jest.mock('../services/sentry', () => ({
  initSentry: jest.fn(),
  registerNavigation: jest.fn(),
  wrapRoot: (C) => C,
}));
jest.mock('../context/AuthContext', () => ({
  AuthProvider: ({ children }) => children,
  useAuth: () => mockAuthState,
}));
jest.mock('../context/DataContext', () => ({
  DataProvider: ({ children }) => children,
}));
jest.mock('../components', () => ({ OfflineBanner: () => null, ToastHost: () => null }));
jest.mock('../components/AppErrorBoundary', () => ({ children, onError }) => {
  capturedBoundaryOnError = onError;
  return children;
});
jest.mock('../hooks/useNotificationPermission', () => ({ NotificationPermissionWatcher: () => null }));
jest.mock('../hooks/useNotifications', () => ({ NotificationsRefresher: () => null }));
jest.mock('../navigation/AppNavigator', () => () => null);
jest.mock('../services/analytics', () => ({ track: jest.fn(), trackScreen: jest.fn() }));
jest.mock('../services/notifications', () => ({
  addNotificationResponseListener: jest.fn((cb) => {
    capturedResponseListener = cb;
    return { remove: jest.fn() };
  }),
  getLastNotificationResponseAsync: jest.fn(() => Promise.resolve(mockLastResponse)),
  clearLastNotificationResponseAsync: jest.fn(() => Promise.resolve()),
}));
jest.mock('../i18n', () => ({
  __esModule: true,
  default: { t: (key) => key },
  initI18n: () => Promise.resolve(),
}));

import App, { __resetColdStartStateForTest } from '../../App';
import { track } from '../services/analytics';
import { clearLastNotificationResponseAsync } from '../services/notifications';

const SplashScreenMock = jest.requireMock('expo-splash-screen');

let tree;
beforeEach(() => {
  jest.clearAllMocks();
  __resetColdStartStateForTest();
  mockFontsState = [true, null];
  mockAuthState = { user: { id: 'u1' }, isLoading: false, restoreFailed: false };
  mockNavReady = true;
  mockLastResponse = null;
  capturedResponseListener = null;
  capturedOnReady = null;
  capturedBoundaryOnError = null;
});

afterEach(() => {
  act(() => tree?.unmount());
  tree = undefined;
  jest.useRealTimers();
});

test('proceeds and hides splash screen even when useFonts returns a fontError once auth settles', async () => {
  mockFontsState = [false, new Error('font download failed')];
  mockAuthState = { user: null, isLoading: true, restoreFailed: false };

  await act(async () => {
    tree = TestRenderer.create(<App />);
  });
  expect(SplashScreenMock.hideAsync).not.toHaveBeenCalled();

  mockAuthState = { user: { id: 'u1' }, isLoading: false, restoreFailed: false };
  await act(async () => {
    tree.update(<App />);
  });

  expect(SplashScreenMock.hideAsync).toHaveBeenCalledTimes(1);
  expect(capturedOnReady).toBeInstanceOf(Function);
});

test('bounds native splash hold during slow session restore so AppNavigator spinner can show', async () => {
  jest.useFakeTimers();
  mockAuthState = { user: null, isLoading: true, restoreFailed: false };

  await act(async () => {
    tree = TestRenderer.create(<App />);
  });
  expect(SplashScreenMock.hideAsync).not.toHaveBeenCalled();

  await act(async () => {
    jest.advanceTimersByTime(1500);
  });
  expect(SplashScreenMock.hideAsync).toHaveBeenCalledTimes(1);

  // Finishing auth later must not call hideAsync a second time.
  mockAuthState = { user: { id: 'u1' }, isLoading: false, restoreFailed: false };
  await act(async () => {
    tree.update(<App />);
  });
  expect(SplashScreenMock.hideAsync).toHaveBeenCalledTimes(1);
});

test('dismisses native splash immediately if AppErrorBoundary catches a cold-start crash', async () => {
  mockAuthState = { user: null, isLoading: true, restoreFailed: false };

  await act(async () => {
    tree = TestRenderer.create(<App />);
  });
  expect(SplashScreenMock.hideAsync).not.toHaveBeenCalled();
  expect(capturedBoundaryOnError).toBeInstanceOf(Function);

  act(() => {
    capturedBoundaryOnError(new Error('launch crash'));
  });
  expect(SplashScreenMock.hideAsync).toHaveBeenCalledTimes(1);
});

test('shows ActivityIndicator fallback if the 5s hard splash timeout fires before fonts finish', async () => {
  jest.useFakeTimers();
  mockFontsState = [false, null];

  await act(async () => {
    tree = TestRenderer.create(<App />);
  });
  expect(SplashScreenMock.hideAsync).not.toHaveBeenCalled();
  expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(0);

  await act(async () => {
    jest.advanceTimersByTime(5000);
  });
  expect(SplashScreenMock.hideAsync).toHaveBeenCalledTimes(1);
  expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(1);
});

test('drops notification taps received while explicitly signed out so a later login does not jump to inbox', async () => {
  mockAuthState = { user: null, isLoading: false, restoreFailed: false };

  await act(async () => {
    tree = TestRenderer.create(<App />);
  });
  await act(async () => {
    capturedOnReady?.();
  });

  await act(async () => {
    capturedResponseListener?.({
      notification: {
        request: {
          identifier: 'signed-out-tap-1',
          content: { data: { kind: 'reminder', screen: 'Notifications' } },
        },
      },
    });
  });
  expect(mockNavigate).not.toHaveBeenCalled();

  // Signing in later must NOT navigate to the stale signed-out notification.
  mockAuthState = { user: { id: 'u2' }, isLoading: false, restoreFailed: false };
  await act(async () => {
    tree.update(<App />);
  });
  expect(mockNavigate).not.toHaveBeenCalled();
});

test('cold-start notification tap waits across restoreFailed, clears OS cache, and deduplicates across remounts', async () => {
  mockAuthState = { user: null, isLoading: true, restoreFailed: false };
  mockLastResponse = {
    notification: {
      request: {
        identifier: 'cold-1',
        content: { data: { kind: 'reminder', screen: 'Notifications' } },
      },
    },
  };

  await act(async () => {
    tree = TestRenderer.create(<App />);
  });
  await act(async () => {
    capturedOnReady?.();
  });

  // Still restoring auth session — must not navigate yet, but clears OS last response.
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(clearLastNotificationResponseAsync).toHaveBeenCalledTimes(1);
  expect(track).toHaveBeenCalledWith('notification_opened', { kind: 'reminder' });

  // Duplicate event with the same identifier from the live listener is ignored.
  await act(async () => {
    capturedResponseListener?.(mockLastResponse);
  });
  expect(track).toHaveBeenCalledTimes(1);

  // Offline restore failure (ReconnectScreen) preserves the buffered target.
  mockAuthState = { user: null, isLoading: false, restoreFailed: true };
  await act(async () => {
    tree.update(<App />);
  });
  expect(mockNavigate).not.toHaveBeenCalled();

  // Retry succeeds -> buffered cold-start route now navigates once.
  mockAuthState = { user: { id: 'u1' }, isLoading: false, restoreFailed: false };
  await act(async () => {
    tree.update(<App />);
  });

  expect(mockNavigate).toHaveBeenCalledTimes(1);
  expect(mockNavigate).toHaveBeenCalledWith('Main', {
    screen: 'Dashboard',
    params: { screen: 'Notifications' },
  });

  // Remounting App (e.g. AppErrorBoundary reset) does not replay the same id.
  act(() => tree.unmount());
  await act(async () => {
    tree = TestRenderer.create(<App />);
  });
  await act(async () => {
    capturedOnReady?.();
  });
  expect(mockNavigate).toHaveBeenCalledTimes(1);
  expect(track).toHaveBeenCalledTimes(1);
});
