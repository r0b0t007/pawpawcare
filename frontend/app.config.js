// Dynamic Expo config. app.json remains the source of truth for everything
// static — it arrives here as `config` and is spread through unchanged.
//
// The only thing this file does is layer on the `e2e` build profile's needs.
// ENVIRONMENT is set per-profile in eas.json and is available when EAS
// evaluates the app config, both locally and on the builder.

const BUILD_PROPERTIES = 'expo-build-properties';

// The e2e build talks to an ephemeral Laravel API over plain HTTP:
// - Android emulator reaches the host loopback at http://10.0.2.2:8080
//   (Android blocks cleartext by default in non-debug builds).
// - iOS Simulator reaches the host loopback at http://127.0.0.1:8080
//   (ATS blocks plain HTTP unless NSAllowsLocalNetworking is set).
// Both flags are scoped strictly to ENVIRONMENT=e2e. Outside ENVIRONMENT=e2e
// this file adds no cleartext or ATS exceptions and leaves the production EAS
// runtime fingerprint unchanged.
const E2E_ANDROID = { usesCleartextTraffic: true };

// Merge into an existing expo-build-properties entry rather than appending a
// second one: two entries run the plugin twice, and the second (with only
// this flag) could reset android props app.json set, making the e2e APK
// differ natively from production.
function withE2eBuildProperties(plugins = []) {
  let merged = false;
  const next = plugins.map((plugin) => {
    const [name, options = {}] = Array.isArray(plugin) ? plugin : [plugin];
    if (name !== BUILD_PROPERTIES) return plugin;
    merged = true;
    return [name, { ...options, android: { ...options.android, ...E2E_ANDROID } }];
  });
  return merged ? next : [...next, [BUILD_PROPERTIES, { android: E2E_ANDROID }]];
}

module.exports = ({ config }) => {
  if (process.env.ENVIRONMENT !== 'e2e') return config;

  return {
    ...config,
    // Distinct name so an e2e build is never mistaken for the real app in the
    // launcher. The package/bundle id stays the same, so this still installs
    // over a preview build rather than sitting alongside it.
    name: 'PawPawCare (E2E)',
    ios: {
      ...config.ios,
      infoPlist: {
        ...config.ios?.infoPlist,
        NSAppTransportSecurity: {
          ...config.ios?.infoPlist?.NSAppTransportSecurity,
          NSAllowsLocalNetworking: true,
        },
      },
    },
    plugins: withE2eBuildProperties(config.plugins),
  };
};
