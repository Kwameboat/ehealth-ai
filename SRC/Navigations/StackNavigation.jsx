import AsyncStorage from '@react-native-async-storage/async-storage';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

// Import all your screens
import OnboardingScreen from '../onboardingscreens/OnboardingScreen';
import AllergiesScreen from '../Screen/AllergiesScreen';
import BreathingProblems from '../Screen/BreathingProblems';
import ChestPainScreen from '../Screen/ChestPainScreen';
import CoughColdScreen from '../Screen/CoughColdScreen';
import DentalPainScreen from '../Screen/DentalPainScreen';
import DiarrheaConstipationScreen from '../Screen/DiarrheaConstipationScreen';
import DoctorConsultScreen from '../Screen/DoctorConsultScreen';
import EmergencyScreen from '../Screen/EmergencyScreen';
import EyeProblems from '../Screen/EyeProblems';
import FacilityFinderScreen from '../Screen/FacilityFinderScreen';
import FamilyProfilesScreen from '../Screen/FamilyProfilesScreen';
import FeverChillsScreen from '../Screen/FeverChillsScreen';
import GeneralFatigueScreen from '../Screen/GeneralFatigueScreen';
import HeadacheMigraineScreen from '../Screen/HeadacheMigraineScreen';
import HealthAlertsScreen from '../Screen/HealthAlertsScreen';
import HealthChatFeatureScreen from '../Screen/HealthChatFeatureScreen';
import HealthHubScreen from '../Screen/HealthHubScreen';
import HomeVisitScreen from '../Screen/HomeVisitScreen';
import ProviderDashboardScreen from '../Screen/ProviderDashboardScreen';
import DoctorDashboardScreen from '../Screen/DoctorDashboardScreen';
import NotificationsScreen from '../Screen/NotificationsScreen';
import JointMusclePainScreen from '../Screen/JointMusclePainScreen';
import AccountScreen from '../Screen/AccountScreen';
import AuthScreen from '../Screen/AuthScreen';
import ForgotPasswordScreen from '../Screen/ForgotPasswordScreen';
import PrivacyConsentScreen from '../Screen/PrivacyConsentScreen';
import PrivacyDataScreen from '../Screen/PrivacyDataScreen';
import BuyPointsScreen from '../Screen/BuyPointsScreen';
import BpTrackerScreen from '../Screen/BpTrackerScreen';
import MedicalHomeScreen from '../Screen/MedicalHomeScreen';
import { useAuth } from '../Context/AuthContext';
import MedicalChatScreen from '../Screen/MedicalChatScreen';
import MedicalVoiceAgentScreen from '../Screen/MedicalVoiceAgentScreen';
import LabResultsScreen from '../Screen/LabResultsScreen';
import MedicineDeliveryScreen from '../Screen/MedicineDeliveryScreen';
import MedicineRecognitionScreen from '../Screen/MedicineRecognitionScreen';
import MedicationRemindersScreen from '../Screen/MedicationRemindersScreen';
import MedicalHealth from '../Screen/MentalHealthScreen';
import PointsHistoryScreen from '../Screen/PointsHistoryScreen';
import SkinProblems from '../Screen/SkinIssuesScreen';
import StomachPain from '../Screen/StomachPain';
import VomitingNauseaScreen from '../Screen/VomitingNauseaScreen';
import LogoLoader from '../Components/LogoLoader';



const Stack = createNativeStackNavigator();

const StackNavigation = () => {
  const [initialRoute, setInitialRoute] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const { loading: authLoading, backendRequired, isAuthenticated, user } = useAuth();

  useEffect(() => {
    const resolveInitialRoute = async () => {
      try {
        const hasSeen = await AsyncStorage.getItem('hasSeenOnboarding');
        if (hasSeen !== 'true') {
          setInitialRoute('Onboarding');
        } else if (backendRequired && !isAuthenticated) {
          setInitialRoute('Auth');
        } else if (isAuthenticated && user?.role === 'provider') {
          setInitialRoute('ProviderDashboard');
        } else if (isAuthenticated && user?.role === 'doctor') {
          setInitialRoute('DoctorDashboard');
        } else {
          setInitialRoute('MedicalHome');
        }
      } catch (e) {
        console.error('Error reading onboarding status:', e);
        setInitialRoute('MedicalHome');
      } finally {
        setIsLoading(false);
      }
    };

    if (!authLoading) {
      resolveInitialRoute();
    }
  }, [authLoading, backendRequired, isAuthenticated, user?.role]);

  if (isLoading || authLoading || !initialRoute) {
    return (
      <View style={styles.loader}>
        <LogoLoader size={64} />
      </View>
    );
  }

  // Patients must accept the privacy notice (again, if it changed) before using the app.
  if (isAuthenticated && user?.consentRequired && user?.role !== 'provider' && user?.role !== 'doctor') {
    return <PrivacyConsentScreen />;
  }

  // After signing out from the consent screen the navigator mounts fresh: start at sign-in.
  const startRoute = backendRequired && !isAuthenticated && initialRoute !== 'Onboarding' ? 'Auth' : initialRoute;

  return (
    <Stack.Navigator
      initialRouteName={startRoute}
      screenOptions={{ headerShown: false }}
    >
      {/* Onboarding Screen - Only shown if hasn't been seen */}
      <Stack.Screen name="Onboarding" component={OnboardingScreen} />
      <Stack.Screen name="Auth" component={AuthScreen} />
      <Stack.Screen name="ForgotPassword" component={ForgotPasswordScreen} />
      <Stack.Screen name="Account" component={AccountScreen} />
      <Stack.Screen name="PrivacyData" component={PrivacyDataScreen} />
      <Stack.Screen name="BuyPoints" component={BuyPointsScreen} />
      {/* Main App Screens */}
      <Stack.Screen name="Allergies" component={AllergiesScreen} />
      <Stack.Screen name="HeadacheMigraine" component={HeadacheMigraineScreen} />
      <Stack.Screen name="MedicalHome" component={MedicalHomeScreen} />
      <Stack.Screen name="ChestPain" component={ChestPainScreen} />
      <Stack.Screen name="DentalPain" component={DentalPainScreen} />
      <Stack.Screen name="EyeProblems" component={EyeProblems} />
      <Stack.Screen name="SkinProblems" component={SkinProblems} />
      <Stack.Screen name="BreathingProblems" component={BreathingProblems} />
      <Stack.Screen name="FeverChills" component={FeverChillsScreen} />
      <Stack.Screen name="GeneralFatigue" component={GeneralFatigueScreen} />
      <Stack.Screen name="JointMusclePain" component={JointMusclePainScreen} />
      <Stack.Screen name="StomachProblems" component={StomachPain} />
      <Stack.Screen name="VomitingNausea" component={VomitingNauseaScreen} />
      <Stack.Screen name="DiarrheaConstipation" component={DiarrheaConstipationScreen} />
      <Stack.Screen name="CoughCold" component={CoughColdScreen} />
      <Stack.Screen name="MedicalHealth" component={MedicalHealth} />
      <Stack.Screen name="Emergency" component={EmergencyScreen} />
      <Stack.Screen name="MedicineRecognition" component={MedicineRecognitionScreen} />
      <Stack.Screen name="LabResults" component={LabResultsScreen} />
      <Stack.Screen name="MedicalVoiceAgent" component={MedicalVoiceAgentScreen} />
      <Stack.Screen name="MedicalChat" component={MedicalChatScreen} />
      <Stack.Screen name="HealthHub" component={HealthHubScreen} />
      <Stack.Screen name="HealthChatFeature" component={HealthChatFeatureScreen} />
      <Stack.Screen name="BpTracker" component={BpTrackerScreen} />
      <Stack.Screen name="FamilyProfiles" component={FamilyProfilesScreen} />
      <Stack.Screen name="MedicationReminders" component={MedicationRemindersScreen} />
      <Stack.Screen name="FacilityFinder" component={FacilityFinderScreen} />
      <Stack.Screen name="MedicineDelivery" component={MedicineDeliveryScreen} />
      <Stack.Screen name="HealthAlerts" component={HealthAlertsScreen} />
      <Stack.Screen name="PointsHistory" component={PointsHistoryScreen} />
      <Stack.Screen name="DoctorConsult" component={DoctorConsultScreen} />
      <Stack.Screen name="HomeVisit" component={HomeVisitScreen} />
      <Stack.Screen name="ProviderDashboard" component={ProviderDashboardScreen} />
      <Stack.Screen name="DoctorDashboard" component={DoctorDashboardScreen} />
      <Stack.Screen name="Notifications" component={NotificationsScreen} />

     
    </Stack.Navigator>
  );
};

const styles = StyleSheet.create({
  loader: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#fff',
  },
});

export default StackNavigation;