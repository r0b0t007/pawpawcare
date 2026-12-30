const withExpoObserveSwift5 = require('../withExpoObserveSwift5');
const { patchPodfileContents } = withExpoObserveSwift5;

const SAMPLE_PODFILE = `platform :ios, '16.4'

target 'PawPawCare' do
  use_expo_modules!

  post_install do |installer|
    react_native_post_install(
      installer,
      config[:reactNativePath],
      :mac_catalyst_enabled => false,
    )
  end
end
`;

describe('withExpoObserveSwift5', () => {
  it('sets SWIFT_VERSION = 5.0 exclusively on the ExpoObserve pod target inside post_install', () => {
    const patched = patchPodfileContents(SAMPLE_PODFILE);

    expect(patched).toContain('# @generated begin expo-observe-swift-5');
    expect(patched).toContain("next unless target.name == 'ExpoObserve'");
    expect(patched).toContain("build_config.build_settings['SWIFT_VERSION'] = '5.0'");
    expect(patched).toContain('Pod::UI.warn');
    expect(patched).toContain('# @generated end expo-observe-swift-5');

    const postInstallIdx = patched.indexOf('post_install do |installer|');
    const generatedIdx = patched.indexOf('# @generated begin expo-observe-swift-5');
    const rnPostInstallIdx = patched.indexOf('react_native_post_install(');
    expect(postInstallIdx).toBeGreaterThan(-1);
    expect(generatedIdx).toBeGreaterThan(postInstallIdx);
    expect(rnPostInstallIdx).toBeGreaterThan(generatedIdx);
  });

  it('is idempotent when applied multiple times', () => {
    const once = patchPodfileContents(SAMPLE_PODFILE);
    const twice = patchPodfileContents(once);

    expect(twice).toBe(once);
    expect(twice.match(/expo-observe-swift-5/g)).toHaveLength(2);
  });

  it('throws loudly when the Podfile has no post_install hook', () => {
    const brokenPodfile = "platform :ios, '16.4'\ntarget 'PawPawCare' do\nend\n";
    expect(() => patchPodfileContents(brokenPodfile)).toThrow();
  });

  it('registers an iOS podfile mod without touching Info.plist permissions', () => {
    const config = { name: 'PawPawCare', slug: 'r0b0t0' };
    const result = withExpoObserveSwift5(config);

    expect(result.mods?.ios?.podfile).toBeDefined();
    expect(result.ios?.infoPlist).toBeUndefined();
  });
});
