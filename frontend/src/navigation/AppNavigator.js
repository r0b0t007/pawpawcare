import React from 'react';
import { View, ActivityIndicator, Platform, useWindowDimensions } from 'react-native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '../context/AuthContext';
import { ui } from '../theme';
import FitText from '../components/FitText';
import { useTranslation } from '../i18n';

import WelcomeScreen from '../screens/auth/WelcomeScreen';
import LoginScreen from '../screens/auth/LoginScreen';
import SignupScreen from '../screens/auth/SignupScreen';
import ForgotPasswordScreen from '../screens/auth/ForgotPasswordScreen';
import ReconnectScreen from '../screens/auth/ReconnectScreen';
import DashboardScreen from '../screens/main/DashboardScreen';
import PetsListScreen from '../screens/main/PetsListScreen';
import PetProfileScreen from '../screens/main/PetProfileScreen';
import AddPetScreen from '../screens/main/AddPetScreen';
import EditPetScreen from '../screens/main/EditPetScreen';
import VaccinationTrackerScreen from '../screens/main/VaccinationTrackerScreen';
import CommunityScreen from '../screens/main/CommunityScreen';
import HealthHubScreen from '../screens/main/HealthHubScreen';
import ProfileScreen from '../screens/main/ProfileScreen';
import AccountDetailsScreen from '../screens/main/AccountDetailsScreen';
import NotificationsScreen from '../screens/main/NotificationsScreen';
import RemindersScreen from '../screens/main/RemindersScreen';
import LostPetsScreen from '../screens/main/LostPetsScreen';
import InvitesScreen from '../screens/main/InvitesScreen';
import MedicalRecordsScreen from '../screens/main/MedicalRecordsScreen';
import SupportScreen from '../screens/main/SupportScreen';
import GuideScreen from '../screens/main/GuideScreen';
import ModerationScreen from '../screens/main/ModerationScreen';
import SubscriptionScreen from '../screens/main/SubscriptionScreen';
import PaywallScreen from '../screens/main/PaywallScreen';

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();

function AuthStack() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false, contentStyle: { backgroundColor: ui.background } }}>
      <Stack.Screen name="Welcome" component={WelcomeScreen} />
      <Stack.Screen name="Login" component={LoginScreen} />
      <Stack.Screen name="Signup" component={SignupScreen} />
      <Stack.Screen name="ForgotPassword" component={ForgotPasswordScreen} />
    </Stack.Navigator>
  );
}

function DashboardStack() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false, contentStyle: { backgroundColor: ui.background } }}>
      <Stack.Screen name="Home" component={DashboardScreen} />
      <Stack.Screen name="Notifications" component={NotificationsScreen} />
      <Stack.Screen name="Reminders" component={RemindersScreen} />
      <Stack.Screen name="Invites" component={InvitesScreen} />
      {/* Opened from Home's Up Next / Coming Up cards, so Back returns to Home. */}
      <Stack.Screen name="VaccinationTracker" component={VaccinationTrackerScreen} />
    </Stack.Navigator>
  );
}

function PetsStack() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false, contentStyle: { backgroundColor: ui.background } }}>
      <Stack.Screen name="PetsList" component={PetsListScreen} />
      <Stack.Screen name="PetProfile" component={PetProfileScreen} />
      <Stack.Screen name="AddPet" component={AddPetScreen} />
      <Stack.Screen name="EditPet" component={EditPetScreen} />
      <Stack.Screen name="VaccinationTracker" component={VaccinationTrackerScreen} />
      <Stack.Screen name="MedicalRecords" component={MedicalRecordsScreen} />
    </Stack.Navigator>
  );
}

// The Health hub absorbs the old Schedule lists. The per-pet tracker, medical
// records and reminders screens stay registered here so hub rows can push
// them until phase 4 folds their content in.
function HealthStack() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false, contentStyle: { backgroundColor: ui.background } }}>
      <Stack.Screen name="HealthHub" component={HealthHubScreen} />
      <Stack.Screen name="VaccinationTracker" component={VaccinationTrackerScreen} />
      <Stack.Screen name="MedicalRecords" component={MedicalRecordsScreen} />
      <Stack.Screen name="Reminders" component={RemindersScreen} />
    </Stack.Navigator>
  );
}

function CommunityStack() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false, contentStyle: { backgroundColor: ui.background } }}>
      <Stack.Screen name="CommunityFeed" component={CommunityScreen} />
      <Stack.Screen name="LostPets" component={LostPetsScreen} />
    </Stack.Navigator>
  );
}

function ProfileStack() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false, contentStyle: { backgroundColor: ui.background } }}>
      <Stack.Screen name="ProfileHome" component={ProfileScreen} />
      <Stack.Screen name="AccountDetails" component={AccountDetailsScreen} />
      <Stack.Screen name="Support" component={SupportScreen} />
      <Stack.Screen name="Guide" component={GuideScreen} />
      {/* Opened from the Reminders guide, so Back returns to the guide. */}
      <Stack.Screen name="Reminders" component={RemindersScreen} />
      <Stack.Screen name="Moderation" component={ModerationScreen} />
      <Stack.Screen name="Invites" component={InvitesScreen} />
      <Stack.Screen name="Subscription" component={SubscriptionScreen} />
    </Stack.Navigator>
  );
}

// Tab labels shrink (down to 80%) rather than truncate: "Communauté" is too
// wide for a five-tab bar at 11px. A label function skips React Navigation's
// own label styling and its iOS VoiceOver label, so both are restored here:
// the beside-icon layout of wide screens (tablets) and "Home, tab, 1 of 5"
// (translated) on iOS. Android announces the tab role itself.
const TAB_FONT = 'PlusJakartaSans_700Bold';
const TAB_COUNT = 5;
const tabLabel = (t, key, index) => {
  const text = t(key);
  return {
    tabBarAccessibilityLabel: Platform.OS === 'ios'
      ? t('nav.tabs.a11yPosition', { label: text, index: index + 1, count: TAB_COUNT })
      : undefined,
    tabBarLabel: ({ color, position }) => (
      <FitText
        maxFontSizeMultiplier={1.35}
        style={[
          position === 'beside-icon'
            ? { fontSize: 13, lineHeight: 24, marginStart: 5, marginEnd: 12 }
            : { fontSize: 11, lineHeight: 14, marginTop: 2 },
          { fontFamily: TAB_FONT, color },
        ]}
      >
        {text}
      </FitText>
    ),
  };
};

const TAB_ICONS = {
  Dashboard: { active: 'home', inactive: 'home-outline' },
  Pets: { active: 'paw', inactive: 'paw-outline' },
  Health: { active: 'heart', inactive: 'heart-outline' },
  Community: { active: 'forum', inactive: 'forum-outline' },
  Profile: { active: 'account', inactive: 'account-outline' },
};

function MainTabs() {
  // The bar grows by the device's bottom inset (home indicator, Android's
  // gesture or 3-button bar) and scales cleanly with Dynamic Type so large
  // accessibility font sizes never clip the labels.
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const bottomPad = Math.max(insets.bottom, 10);
  const barHeight = Math.round(60 * Math.min(Math.max(fontScale, 1), 1.45));
  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarStyle: {
          height: barHeight + bottomPad,
          paddingBottom: bottomPad,
          paddingTop: 6,
          backgroundColor: ui.surface,
          borderTopWidth: 1,
          borderTopColor: ui.border,
          elevation: 0,
          shadowOpacity: 0,
        },
        tabBarActiveTintColor: ui.accent,
        // ui.sub, not a lighter beige: inactive labels must still pass AA.
        tabBarInactiveTintColor: ui.sub,
        tabBarIcon: ({ focused, color }) => {
          const { active, inactive } = TAB_ICONS[route.name] || { active: 'help', inactive: 'help-circle-outline' };
          return <MaterialCommunityIcons name={focused ? active : inactive} size={24} color={color} />;
        },
      })}
    >
      <Tab.Screen name="Dashboard" component={DashboardStack} options={tabLabel(t, 'nav.tabs.home', 0)} />
      <Tab.Screen name="Pets" component={PetsStack} options={tabLabel(t, 'nav.tabs.pets', 1)} />
      <Tab.Screen name="Health" component={HealthStack} options={tabLabel(t, 'nav.tabs.health', 2)} />
      <Tab.Screen name="Community" component={CommunityStack} options={tabLabel(t, 'nav.tabs.community', 3)} />
      <Tab.Screen name="Profile" component={ProfileStack} options={tabLabel(t, 'nav.tabs.profile', 4)} />
    </Tab.Navigator>
  );
}

export default function AppNavigator() {
  const { t } = useTranslation();
  const { user, isLoading, restoreFailed } = useAuth();

  if (isLoading) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: ui.background }}>
        <ActivityIndicator size="large" color={ui.accent} accessibilityLabel={t('common.loading')} />
      </View>
    );
  }

  // Saved session, server unreachable at launch: offer a retry rather than
  // the Welcome screen.
  if (restoreFailed && !user) return <ReconnectScreen />;

  return (
    // Login/logout swaps the whole tree — crossfade instead of a hard cut.
    <Stack.Navigator screenOptions={{ headerShown: false, animation: 'fade' }}>
      {user ? (
        <>
          <Stack.Screen name="Main" component={MainTabs} />
          {/* Reachable from anywhere: navigation.navigate('Paywall', { feature }). */}
          <Stack.Screen
            name="Paywall"
            component={PaywallScreen}
            options={{ presentation: 'modal', animation: 'slide_from_bottom', contentStyle: { backgroundColor: ui.background } }}
          />
        </>
      ) : (
        <Stack.Screen name="Auth" component={AuthStack} />
      )}
    </Stack.Navigator>
  );
}
