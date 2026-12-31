import React, { useEffect } from 'react';
import { View, Text, StyleSheet, useWindowDimensions } from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  useReducedMotion,
} from 'react-native-reanimated';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { ui, radii, type } from '../theme';
import { useTranslation } from '../i18n';
import { EASE_OUT } from './motion';

// Realistic, calm notification preview shown inside the in-context permission
// ask and banner (adapted from Open UI 1529150351 / 1088087271). Lets owners
// see what a PawPawCare reminder looks like before the OS prompt appears.
export default function NotificationPreviewCard({ compact = false, style }) {
  const { t } = useTranslation();
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= 1.3;
  const reduced = useReducedMotion();
  const progress = useSharedValue(reduced ? 1 : 0);

  useEffect(() => {
    if (reduced) {
      progress.set(1);
    } else {
      progress.set(withTiming(1, { duration: 240, easing: EASE_OUT }));
    }
  }, [reduced, progress]);

  const animStyle = useAnimatedStyle(() => ({
    opacity: progress.get(),
    transform: [{ translateY: reduced ? 0 : (1 - progress.get()) * 6 }],
  }));

  return (
    <Animated.View
      accessible
      accessibilityLabel={t('notifications.permission.previewA11y')}
      style={[styles.card, compact && styles.cardCompact, animStyle, style]}
    >
      <View style={styles.iconBox} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <MaterialCommunityIcons name="paw" size={16} color={ui.accent} />
      </View>
      <View style={styles.content}>
        <View style={[styles.topRow, largeText && styles.topRowLarge]}>
          <View style={[styles.appGroup, largeText && styles.appGroupLarge]}>
            <Text style={styles.appName} numberOfLines={largeText ? undefined : 1}>
              {t('notifications.permission.previewApp')}
            </Text>
            <View style={styles.exampleBadge}>
              <Text style={styles.exampleText} numberOfLines={largeText ? undefined : 1}>
                {t('notifications.permission.previewBadge')}
              </Text>
            </View>
          </View>
          <Text style={styles.time} numberOfLines={largeText ? undefined : 1}>
            {t('notifications.permission.previewTime')}
          </Text>
        </View>
        <Text style={styles.title} numberOfLines={largeText ? undefined : 2}>
          {t('notifications.permission.previewTitle')}
        </Text>
        {!compact ? (
          <Text style={styles.body} numberOfLines={largeText ? undefined : 2}>
            {t('notifications.permission.previewBody')}
          </Text>
        ) : null}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 12,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: ui.border,
    backgroundColor: ui.background,
    marginTop: 6,
  },
  cardCompact: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginTop: 0,
  },
  iconBox: {
    width: 30,
    height: 30,
    borderRadius: 9,
    backgroundColor: ui.accentTint,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  content: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  topRowLarge: {
    flexWrap: 'wrap',
    rowGap: 4,
  },
  appGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
    minWidth: 0,
  },
  appGroupLarge: {
    flexWrap: 'wrap',
    rowGap: 4,
  },
  appName: {
    ...type.sectionLabel,
    fontSize: 10,
    letterSpacing: 0.9,
    color: ui.subtle,
    flexShrink: 1,
  },
  exampleBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
    backgroundColor: ui.track,
  },
  exampleText: {
    fontFamily: 'PlusJakartaSans_600SemiBold',
    fontSize: 10,
    lineHeight: 13,
    color: ui.sub,
  },
  time: {
    fontFamily: 'PlusJakartaSans_600SemiBold',
    fontSize: 11,
    color: ui.sub,
  },
  title: {
    fontFamily: 'PlusJakartaSans_700Bold',
    fontSize: 13,
    lineHeight: 17,
    color: ui.ink,
  },
  body: {
    ...type.secondary,
    color: ui.sub,
  },
});
