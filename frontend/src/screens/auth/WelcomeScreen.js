import React, { useEffect } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useIsFocused } from '@react-navigation/native';
import { StatusBar } from 'expo-status-bar';
import { LinearGradient } from 'expo-linear-gradient';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useObserve } from '../../services/observe';
import { useTranslation } from '../../i18n';
import { ui, type, motion, photos, scrim } from '../../theme';
import { AppImage } from '../../components';

// The brand name is never translated.
const BRAND = 'PawPawCare';

// Logged-out landing screen ("Lively & Light"): a real cat and dog sharing a
// moment carries the first second (aesthetic-usability), then one message and
// one filled button in the thumb zone. Returning users get a quiet text link,
// so there is never a 50/50 choice.
export default function WelcomeScreen({ navigation }) {
  const { t } = useTranslation();
  // TTI: entry screen for logged-out sessions — static, interactive on mount.
  const { markInteractive } = useObserve();
  useEffect(() => {
    markInteractive();
  }, [markInteractive]);

  // Light status-bar glyphs over the photo while this screen is focused. A
  // declarative <StatusBar> (not setStatusBarStyle): mounted StatusBars stack,
  // the latest wins, so App's always-rendered dark one can't override it on a
  // re-render — and unmounting it (on blur) hands control straight back.
  const isFocused = useIsFocused();

  const insets = useSafeAreaInsets();
  const { height: winHeight } = useWindowDimensions();
  // Cap hero height proportionally so compact screens (iPhone SE / 640pt Android)
  // keep the headline and primary CTA comfortably above the fold.
  const heroHeight = Math.min(460, Math.max(240, Math.round(winHeight * 0.48)));

  return (
    <View style={styles.root}>
      {isFocused && <StatusBar style="light" />}
      <ScrollView bounces={false} contentContainerStyle={{ flexGrow: 1 }} showsVerticalScrollIndicator={false}>
        <View style={[styles.hero, { height: heroHeight }]}>
          <AppImage
            source={photos.welcomeHero}
            style={styles.heroImg}
            contentFit="cover"
            priority="high"
            accessibilityIgnoresInvertColors
            accessible
            accessibilityLabel={t('auth.welcome.heroA11y')}
          />
          <LinearGradient
            colors={scrim.top}
            style={[styles.topScrim, { height: insets.top + 60 }]}
          />
        </View>

        <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 16) + 8 }]}>
          <View style={styles.brandRow}>
            <AppImage source={require('../../../assets/logo-mark.png')} style={styles.logo} contentFit="contain" />
            <View>
              <Text style={styles.brand}>{BRAND}</Text>
              <Text style={styles.brandSub}>{t('auth.welcome.brandTagline')}</Text>
            </View>
          </View>

          <Text style={styles.headline} accessibilityRole="header">
            {t('auth.welcome.headline')}
          </Text>
          <Text style={styles.tagline}>
            {t('auth.welcome.tagline')}
          </Text>

          <View style={{ flex: 1, minHeight: 12 }} />

          <Pressable
            style={({ pressed }) => [styles.primaryBtn, pressed && { opacity: motion.pressOpacitySoft }]}
            onPress={() => navigation.navigate('Signup')}
            accessibilityRole="button"
          >
            <Text style={styles.primaryBtnText}>{t('auth.welcome.getStarted')}</Text>
            <MaterialCommunityIcons name="arrow-right" size={18} color={ui.onAccent} />
          </Pressable>

          <Pressable
            style={({ pressed }) => [styles.loginLink, pressed && { opacity: motion.pressOpacity }]}
            onPress={() => navigation.navigate('Login')}
            hitSlop={{ top: 6, bottom: 6, left: 12, right: 12 }}
            accessibilityRole="link"
          >
            <Text style={styles.loginLinkText}>{t('auth.welcome.haveAccount')}</Text>
          </Pressable>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: ui.background },
  hero: { backgroundColor: ui.accentTint },
  // Explicit 100% box, not absoluteFill: react-native-web leaves an
  // absoluteFill <Image> at its natural size instead of covering.
  heroImg: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' },
  topScrim: { position: 'absolute', top: 0, left: 0, right: 0 },
  sheet: {
    flex: 1,
    marginTop: -40,
    backgroundColor: ui.background,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderCurve: 'continuous',
    paddingTop: 26,
    paddingHorizontal: 24,
    gap: 14,
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  logo: { width: 44, height: 44, borderRadius: 12 },
  brand: { fontFamily: 'PlusJakartaSans_800ExtraBold', fontSize: 15, color: ui.accent },
  brandSub: { fontFamily: 'PlusJakartaSans_400Regular', fontSize: 12, color: ui.sub },
  headline: { ...type.display, fontSize: 30, lineHeight: 36, color: ui.ink, marginTop: 6 },
  tagline: { ...type.body, fontSize: 15, lineHeight: 22, color: ui.sub, maxWidth: 330 },
  primaryBtn: {
    flexDirection: 'row',
    gap: 8,
    paddingVertical: 17,
    borderRadius: 16,
    borderCurve: 'continuous',
    backgroundColor: ui.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: { fontFamily: 'PlusJakartaSans_700Bold', fontSize: 16, color: ui.onAccent },
  loginLink: { alignItems: 'center', paddingVertical: 8 },
  loginLinkText: { fontFamily: 'PlusJakartaSans_700Bold', fontSize: 14, color: ui.accent },
});
