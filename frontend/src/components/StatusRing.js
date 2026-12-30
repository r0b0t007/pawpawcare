import React, { useEffect, useState } from 'react';
import { View, Text } from 'react-native';
import Animated from 'react-native-reanimated';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { motion, PET_COLOR_PAIRS } from '../theme';
import AppImage from './AppImage';
import { EASE_OUT_CSS } from './motion';
import { PET_STATUS } from './petStatus';

// Pet avatar (photo or initial on the pet's identity color) with a 3px ring
// separated by a 3px gap. With `status` the ring is the pet's health status —
// the ONLY place status is rendered next to an avatar. Without a status,
// `ringColor` draws a quiet identity ring (the pet's own tint) instead.
// `icon` (a MaterialCommunityIcons name) replaces the initial when there's no
// photo — e.g. the species glyph.
// Reanimated 4's CSS borderColor processor throws on invalid color strings
// (e.g. legacy color names like 'Golden'). Guard every color prop here as
// defense in depth alongside petPair() normalization at call sites.
const HEX_OR_TRANSPARENT_RE = /^(#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|transparent)$/i;
const DEFAULT_PAIR = PET_COLOR_PAIRS[0];
const safeColor = (value, fallback) =>
  typeof value === 'string' && HEX_OR_TRANSPARENT_RE.test(value.trim()) ? value.trim() : fallback;

export default function StatusRing({
  size = 56,
  color = DEFAULT_PAIR.bg,
  textColor = DEFAULT_PAIR.fg,
  initial,
  icon,
  photo,
  status, // 'overdue' | 'due' | 'ok' | undefined (no status ring)
  ringColor, // identity ring when there is no status
  style,
}) {
  const safeBg = safeColor(color, DEFAULT_PAIR.bg);
  const safeText = safeColor(textColor, DEFAULT_PAIR.fg);
  const rawRing = status ? PET_STATUS[status]?.ring : ringColor || null;
  const ring = rawRing ? safeColor(rawRing, DEFAULT_PAIR.bg) : null;
  const [imgError, setImgError] = useState(false);
  useEffect(() => { setImgError(false); }, [photo]);
  const showPhoto = !!photo && !imgError;

  const avatar = (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: safeBg,
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
      }}
    >
      {showPhoto ? (
        <AppImage
          source={{ uri: photo }}
          recyclingKey={photo}
          style={{ width: '100%', height: '100%' }}
          onError={() => setImgError(true)}
        />
      ) : icon ? (
        <MaterialCommunityIcons name={icon} size={Math.round(size * 0.54)} color={safeText} />
      ) : (
        <Text
          maxFontSizeMultiplier={1.2}
          style={{
            fontFamily: 'PlusJakartaSans_800ExtraBold',
            fontSize: Math.round(size * 0.39),
            color: safeText,
          }}
        >
          {initial}
        </Text>
      )}
    </View>
  );

  if (!ring) return <View style={style}>{avatar}</View>;

  // The ring color easing over (overdue -> ok after "Mark done") is the app's
  // most meaningful state change — never an instant swap.
  return (
    <Animated.View
      style={[
        {
          borderWidth: 3,
          borderColor: ring,
          borderRadius: 999,
          padding: 3,
          transitionProperty: 'borderColor',
          transitionDuration: motion.duration.control,
          transitionTimingFunction: EASE_OUT_CSS,
        },
        style,
      ]}
    >
      {avatar}
    </Animated.View>
  );
}
