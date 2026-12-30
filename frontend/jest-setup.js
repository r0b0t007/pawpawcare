// Worklets 0.13 + RNGH 3 + Reanimated 4.7 Jest mocks: register worklets'
// official mock before loading Reanimated/RNGH so RNGH 3's UI runtime binding
// hook doesn't throw on the web fallback of react-native-worklets.
jest.mock('react-native-worklets', () => require('react-native-worklets/lib/module/mock'));
require('react-native-gesture-handler/jestSetup');
require('react-native-reanimated').setUpTests();

// AsyncStorage has no native module under Jest; use the package's official
// in-memory mock (tests that need specific behaviour still jest.mock it).
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

// Tests run in English unless they switch language themselves: pin the
// device locale so the i18n module (src/i18n) starts in 'en' on any machine.
jest.mock('expo-localization', () => ({
  getLocales: () => [{ languageCode: 'en', languageTag: 'en-US', regionCode: 'US' }],
  getCalendars: () => [{ timeZone: 'UTC', uses24hourClock: false, firstWeekday: 1 }],
}));

// Silence expo-notifications' Expo Go SDK 53+ import-time push warning across
// unrelated suites; notification-specific tests override this mock per file.
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  AndroidImportance: { HIGH: 4 },
  SchedulableTriggerInputTypes: { DATE: 'date' },
  setNotificationChannelAsync: jest.fn(() => Promise.resolve()),
  getNotificationChannelAsync: jest.fn(() => Promise.resolve(null)),
  getPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'undetermined', canAskAgain: true })),
  requestPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'undetermined', canAskAgain: true })),
  getExpoPushTokenAsync: jest.fn(() => Promise.resolve({ data: 'ExponentPushToken[test]' })),
  scheduleNotificationAsync: jest.fn(() => Promise.resolve('id')),
  cancelAllScheduledNotificationsAsync: jest.fn(() => Promise.resolve()),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  getLastNotificationResponseAsync: jest.fn(() => Promise.resolve(null)),
  clearLastNotificationResponseAsync: jest.fn(() => Promise.resolve()),
}));

// expo-image has no native view under Jest; delegate to React Native's Image
// so existing component tests keep querying <Image> and firing onError, while
// exposing cache-clearing spies for auth logout/deletion privacy tests.
jest.mock('expo-image', () => {
  const React = require('react');
  const { Image: RNImage } = require('react-native');
  const FIT_TO_RESIZE = {
    cover: 'cover',
    contain: 'contain',
    fill: 'stretch',
    'scale-down': 'contain',
    none: 'center',
  };
  const MockImage = React.forwardRef(
    ({ contentFit, cachePolicy, transition, priority, recyclingKey, placeholder, ...props }, ref) =>
      React.createElement(RNImage, {
        ...props,
        ref,
        resizeMode: props.resizeMode ?? (contentFit ? FIT_TO_RESIZE[contentFit] || 'cover' : undefined),
      }),
  );
  MockImage.displayName = 'ExpoImage';
  MockImage.clearDiskCache = jest.fn(() => Promise.resolve(true));
  MockImage.clearMemoryCache = jest.fn(() => Promise.resolve(true));
  MockImage.prefetch = jest.fn(() => Promise.resolve(true));
  return { Image: MockImage };
});

// NetInfo has no native module under Jest; default to online so queries and
// OfflineBanner stay in their normal connected state unless a test overrides it.
jest.mock('@react-native-community/netinfo', () => ({
  configure: jest.fn(),
  addEventListener: jest.fn(() => jest.fn()),
  fetch: jest.fn(() => Promise.resolve({ isConnected: true, isInternetReachable: true })),
}));

// expo-document-picker has no native module under Jest; default to canceled.
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn(() => Promise.resolve({ canceled: true, assets: null })),
}));
