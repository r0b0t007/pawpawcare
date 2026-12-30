import React, { useEffect, useRef } from 'react';
import { AccessibilityInfo, View, Text, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useIsOffline } from '../services/network';
import { useTranslation } from '../i18n';
import { ui, type } from '../theme';

// Calm top strip shown only when the OS reports no active network interface.
// Mounted above a nested SafeAreaProvider in App.js so reserving top space here
// never doubles SafeAreaView insets or covers ScreenHeader titles below.
export default function OfflineBanner() {
  const offline = useIsOffline();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const wasOffline = useRef(false);

  useEffect(() => {
    if (offline && !wasOffline.current) {
      // accessibilityLiveRegion is Android-only; announce explicitly for iOS VoiceOver.
      AccessibilityInfo.announceForAccessibility?.(t('common.offlineBanner'));
    }
    wasOffline.current = offline;
  }, [offline, t]);

  if (!offline) return null;

  return (
    <View
      style={[styles.bar, { paddingTop: insets.top + 6 }]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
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
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingBottom: 7,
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
