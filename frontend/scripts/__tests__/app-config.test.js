const appConfig = require('../../app.config');
const { expo: baseConfig } = require('../../app.json');

describe('app.config.js', () => {
  const prevEnv = process.env.ENVIRONMENT;

  afterEach(() => {
    if (prevEnv === undefined) {
      delete process.env.ENVIRONMENT;
    } else {
      process.env.ENVIRONMENT = prevEnv;
    }
  });

  test('returns base config untouched when ENVIRONMENT is unset or production', () => {
    delete process.env.ENVIRONMENT;
    expect(appConfig({ config: baseConfig })).toBe(baseConfig);

    process.env.ENVIRONMENT = 'production';
    const prod = appConfig({ config: baseConfig });
    expect(prod).toBe(baseConfig);
    expect(prod.ios?.infoPlist?.NSAppTransportSecurity).toBeUndefined();
  });

  test('enables Android cleartext and iOS local networking only for ENVIRONMENT=e2e', () => {
    process.env.ENVIRONMENT = 'e2e';
    const e2e = appConfig({ config: baseConfig });

    expect(e2e.name).toBe('PawPawCare (E2E)');
    expect(e2e.ios.bundleIdentifier).toBe(baseConfig.ios.bundleIdentifier);
    expect(e2e.ios.infoPlist.NSAppTransportSecurity).toEqual({
      NSAllowsLocalNetworking: true,
    });
    expect(e2e.plugins).toContainEqual([
      'expo-build-properties',
      { android: { usesCleartextTraffic: true } },
    ]);
  });

  test('preserves existing ios infoPlist and expo-build-properties entries in e2e mode', () => {
    process.env.ENVIRONMENT = 'e2e';
    const custom = {
      ...baseConfig,
      ios: {
        ...baseConfig.ios,
        infoPlist: {
          NSCameraUsageDescription: 'Take pet photos',
          NSAppTransportSecurity: { NSAllowsArbitraryLoadsInWebContent: false },
        },
      },
      plugins: [
        ...baseConfig.plugins,
        ['expo-build-properties', { android: { compileSdkVersion: 35 }, ios: { deploymentTarget: '15.1' } }],
      ],
    };

    const e2e = appConfig({ config: custom });
    expect(e2e.ios.infoPlist).toEqual({
      NSCameraUsageDescription: 'Take pet photos',
      NSAppTransportSecurity: {
        NSAllowsArbitraryLoadsInWebContent: false,
        NSAllowsLocalNetworking: true,
      },
    });
    const bpEntries = e2e.plugins.filter(
      (p) => (Array.isArray(p) ? p[0] : p) === 'expo-build-properties',
    );
    expect(bpEntries).toHaveLength(1);
    expect(bpEntries[0][1]).toEqual({
      android: { compileSdkVersion: 35, usesCleartextTraffic: true },
      ios: { deploymentTarget: '15.1' },
    });
  });
});
