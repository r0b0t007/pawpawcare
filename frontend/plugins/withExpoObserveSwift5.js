const { withPodfile } = require('expo/config-plugins');

const BEGIN_TAG = '# @generated begin expo-observe-swift-5';
const END_TAG = '# @generated end expo-observe-swift-5';
const ANCHOR = /^([ \t]*post_install do \|installer\|[ \t]*\r?\n)/m;
const EXISTING_BLOCK = new RegExp(`${BEGIN_TAG}[\\s\\S]*?${END_TAG}`);

// Xcode 26.3 (Swift 6.3) rejects expo-observe@57.x/58.x's non-Sendable emit() in
// ObserveModule.swift under Swift 6 language mode. Compiling only the
// ExpoObserve pod target in Swift 5 mode keeps both EAS iOS builds and CI
// Simulator builds working until PawPawCare upgrades to Expo SDK 59+
// (expo-observe 59.x).
const SWIFT_5_BLOCK = [
  BEGIN_TAG,
  '    expo_observe_patched = false',
  '    installer.pods_project.targets.each do |target|',
  "      next unless target.name == 'ExpoObserve'",
  '      expo_observe_patched = true',
  '      target.build_configurations.each do |build_config|',
  "        build_config.build_settings['SWIFT_VERSION'] = '5.0'",
  '      end',
  '    end',
  "    Pod::UI.warn('[withExpoObserveSwift5] ExpoObserve pod target not found; review workaround') unless expo_observe_patched",
  END_TAG,
].join('\n');

function patchPodfileContents(contents) {
  if (EXISTING_BLOCK.test(contents)) {
    return contents.replace(EXISTING_BLOCK, SWIFT_5_BLOCK);
  }
  if (!ANCHOR.test(contents)) {
    throw new Error('[withExpoObserveSwift5] Could not find `post_install do |installer|` in ios/Podfile');
  }
  return contents.replace(ANCHOR, `$1${SWIFT_5_BLOCK}\n`);
}

function withExpoObserveSwift5(config) {
  return withPodfile(config, (modConfig) => {
    modConfig.modResults.contents = patchPodfileContents(modConfig.modResults.contents);
    return modConfig;
  });
}

withExpoObserveSwift5.patchPodfileContents = patchPodfileContents;

module.exports = withExpoObserveSwift5;
