import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useIsOffline } from '../services/network';
import { useTranslation } from '../i18n';
import { ui, type, elevation } from '../theme';

// Calm, non-blocking floating pill shown only when the OS reports no active
// network interface. Overlaid outside normal flow (mirroring ToastHost) so
// screens keep their own SafeAreaView insets without doubling the top notch.
export default function OfflineBanner() {
  const offline = useIsOffline();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();

  if (!offline) return null;

  return (
    <View
      pointerEvents="none"
      style={[styles.wrap, { top: insets.top + 6 }]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      <View style={styles.pill}>
        <MaterialCommunityIcons
          name="wifi-off"
          size={14}
          color={ui.warnText}
          importantForAccessibility="no"
        />
        <Text style={styles.text} numberOfLines={1}>
          {t('common.offlineBanner')}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 16,
    right: 16,
    alignItems: 'center',
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: '100%',
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderRadius: 999,
    backgroundColor: ui.warnTint,
    borderWidth: 1,
    borderColor: ui.border,
    boxShadow: elevation.card,
  },
  text: {
    ...type.secondary,
    fontFamily: 'PlusJakartaSans_600SemiBold',
    color: ui.warnText,
    flexShrink: 1,
  },
});
