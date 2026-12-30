import React from 'react';
import { Image as RNImage } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

// Guarded require (PawPawCare's defensive native-module pattern): if an OTA
// bundle ever runs on an older binary or Expo Go build without expo-image,
// fall back cleanly to React Native's Image instead of crashing at load time.
let ExpoImage = null;
try {
  // eslint-disable-next-line global-require
  ExpoImage = require('expo-image')?.Image ?? null;
} catch (_) {
  ExpoImage = null;
}

const RESIZE_TO_FIT = {
  cover: 'cover',
  contain: 'contain',
  stretch: 'fill',
  repeat: 'cover',
  center: 'none',
};

const FIT_TO_RESIZE = {
  cover: 'cover',
  contain: 'contain',
  fill: 'stretch',
  'scale-down': 'contain',
  none: 'center',
};

const LOCAL_URI_RE = /^(file|content|data|blob|ph|assets-library):/i;

function isLocalSource(source) {
  if (typeof source === 'number') return true;
  if (source && typeof source === 'object' && typeof source.uri === 'string') {
    return LOCAL_URI_RE.test(source.uri);
  }
  return false;
}

/**
 * Shared image component backed by expo-image (memory + disk caching, smooth
 * crossfades, list recycling) with automatic fallback to RN Image.
 * Local/bundled assets skip fade transitions and disk caching.
 */
export default function AppImage({
  source,
  style,
  contentFit,
  resizeMode,
  cachePolicy,
  transition = 150,
  priority,
  recyclingKey,
  placeholder,
  ...rest
}) {
  const reducedMotion = useReducedMotion();
  const local = isLocalSource(source);

  if (ExpoImage) {
    const resolvedFit = contentFit ?? (resizeMode ? RESIZE_TO_FIT[resizeMode] || 'cover' : 'cover');
    const resolvedPolicy = cachePolicy ?? (local ? 'none' : 'memory-disk');
    const resolvedTransition = local || reducedMotion ? 0 : transition;

    return (
      <ExpoImage
        source={source}
        style={style}
        contentFit={resolvedFit}
        cachePolicy={resolvedPolicy}
        transition={resolvedTransition}
        priority={priority}
        recyclingKey={recyclingKey}
        placeholder={placeholder}
        {...rest}
      />
    );
  }

  const fallbackResizeMode = resizeMode ?? (contentFit ? FIT_TO_RESIZE[contentFit] || 'cover' : 'cover');
  return <RNImage source={source} style={style} resizeMode={fallbackResizeMode} {...rest} />;
}

/**
 * Wipe cached images from disk and memory on sign-out, account deletion, or
 * session expiry so private pet photos don't linger on a shared device.
 * Never throws.
 */
export async function clearImageCache() {
  if (!ExpoImage) return;
  await Promise.all([
    Promise.resolve().then(() => ExpoImage.clearDiskCache?.()).catch(() => {}),
    Promise.resolve().then(() => ExpoImage.clearMemoryCache?.()).catch(() => {}),
  ]);
}
