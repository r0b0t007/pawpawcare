import React, { useEffect, useRef } from 'react';
import { View, Text, useWindowDimensions } from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSequence,
  withTiming,
  withSpring,
  useReducedMotion,
} from 'react-native-reanimated';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { ui, type } from '../theme';
import Card from './Card';
import Button from './Button';
import StatusPill from './StatusPill';
import StatusRing from './StatusRing';
import FadeInView from './FadeInView';
import { EASE_OUT } from './motion';
import { useTranslation } from '../i18n';

// Home hero: the single most urgent item, with its two actions — the one
// elevated card on Home. Status shows once (the pill); the avatar ring is the
// pet's identity tint, so recognition comes before reading. `note` is the
// no-shame nudge ("Let's get Biscuit's booster booked"). Pass no item for the
// "All caught up" state. `busy` disables Mark done while it's saving.
//
// item: { title, subtitle, note?, status: 'overdue'|'due', statusLabel,
//         avatarColor, avatarTextColor, initial, photo }
export default function UpNextCard({ item, onDone, onReschedule, busy, completed = false, style }) {
  const { t } = useTranslation();
  const { fontScale } = useWindowDimensions();
  const reduced = useReducedMotion();
  const stackButtons = fontScale >= 1.3;
  const trigger = item ? 'task' : 'caught-up';
  const prevItemRef = useRef(item);
  const badgeScale = useSharedValue(1);

  // Subtle checkmark pulse only when transitioning from an active task -> caught-up.
  useEffect(() => {
    const justCleared = !!prevItemRef.current && !item;
    prevItemRef.current = item;
    if (!justCleared) return;
    if (reduced) {
      badgeScale.set(1);
    } else {
      badgeScale.set(
        withSequence(
          withTiming(0.84, { duration: 70, easing: EASE_OUT }),
          withSpring(1, { duration: 220, dampingRatio: 0.72 }),
        ),
      );
    }
  }, [item, reduced, badgeScale]);

  const badgeStyle = useAnimatedStyle(() => ({
    transform: [{ scale: badgeScale.get() }],
  }));

  return (
    <FadeInView trigger={trigger} duration={200}>
      {!item ? (
        <Card
          padded
          style={[
            { borderColor: ui.successBorder, flexDirection: 'row', alignItems: 'center', gap: 14 },
            style,
          ]}
        >
          <Animated.View
            style={[
              {
                width: 46,
                height: 46,
                borderRadius: 23,
                backgroundColor: ui.successTint,
                alignItems: 'center',
                justifyContent: 'center',
              },
              badgeStyle,
            ]}
          >
            <MaterialCommunityIcons name="check-circle" size={24} color={ui.success} />
          </Animated.View>
          <View style={{ flex: 1 }}>
            <Text style={[type.cardTitleSm, { color: ui.ink }]}>{t('home.upNext.caughtUpTitle')}</Text>
            <Text style={{ fontFamily: 'PlusJakartaSans_400Regular', fontSize: 13, color: ui.sub, marginTop: 2 }}>
              {t('home.upNext.caughtUpBody')}
            </Text>
          </View>
        </Card>
      ) : (
        <Card padded elevated style={[{ gap: 14, padding: 18 }, style]}>
          <StatusPill status={item.status} label={item.statusLabel} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            <StatusRing
              size={52}
              color={item.avatarColor}
              textColor={item.avatarTextColor}
              initial={item.initial}
              photo={item.photo}
              ringColor={item.avatarColor}
            />
            <View style={{ flex: 1 }}>
              <Text style={[type.cardTitle, { color: ui.ink }]}>{item.title}</Text>
              <Text style={[type.body, { color: ui.sub, marginTop: 2 }]}>{item.note || item.subtitle}</Text>
            </View>
          </View>
          <View style={{ flexDirection: stackButtons ? 'column' : 'row', gap: 10 }}>
            <Button label={t('home.upNext.markDone')} icon="check" onPress={onDone} disabled={busy} completed={completed} style={!stackButtons && { flex: 1.3 }} />
            <Button label={t('home.upNext.reschedule')} variant="ghost" onPress={onReschedule} disabled={completed} style={!stackButtons && { flex: 1 }} />
          </View>
        </Card>
      )}
    </FadeInView>
  );
}
