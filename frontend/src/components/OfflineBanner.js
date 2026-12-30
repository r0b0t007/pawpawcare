import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useIsOffline } from '../services/network';
import { useTranslation } from '../i18n';
import { ui, type } from '../theme';

// Calm top strip shown only when the device is explicitly offline. Renders
// nothing when online or while reachability is still unknown.
export default function OfflineBanner() {
  const offline = useIsOffline();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();

  if (!offline) return null;

  return (
    <View
      style={[styles.bar, { paddingTop: insets.top + 6 }]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      <MaterialCommunityIcons
        name="wifi-off"
        size={15}
        color={ui.warnText}
        importantForAccessibility="no"
      />
      <Text style={styles.text} numberOfLines={2}>
        {t('common.offlineBanner')}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 8,
    backgroundColor: ui.warnTint,
    borderBottomWidth: 1,
    borderBottomColor: ui.border,
  },
  text: {
    ...type.secondary,
    fontFamily: 'PlusJakartaSans_600SemiBold',
    color: ui.warnText,
    flexShrink: 1,
  },
});
