import { NavigationContainer, NavigationIndependentTree } from '@react-navigation/native';
import { Slot } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import React, { useEffect, useState } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AndroidAppUpdate from '../SRC/Components/AndroidAppUpdate';
import PwaInstallPrompt from '../SRC/Components/PwaInstallPrompt';
import { AuthProvider } from '../SRC/Context/AuthContext';
import NotificationCenter from '../SRC/Components/NotificationCenter';
import { navigationRef } from '../SRC/Navigations/navigationRef';
import { ThemeProvider } from '../SRC/Context/ThemeContext';
import { loadAppIconFonts } from '../SRC/utils/iconFonts';
import { installWebAlert } from '../SRC/utils/webAlert';
import { installApiKeyRecovery } from '../SRC/services/apiKeyRecovery';

// Alert.alert is a no-op on react-native-web; show real dialogs instead.
installWebAlert();
// Reload the app key when it is missing or out of date (fixes "Unauthorized" on phones).
installApiKeyRecovery();

SplashScreen.preventAutoHideAsync().catch(() => {});

export default function RootLayout() {
  const [fontsReady, setFontsReady] = useState(false);

  useEffect(() => {
    loadAppIconFonts()
      .catch((err) => console.warn('Icon font preload:', err))
      .finally(() => {
        setFontsReady(true);
        SplashScreen.hideAsync().catch(() => {});
      });
  }, []);

  if (!fontsReady) {
    return null;
  }

  return (
    <SafeAreaProvider>
      <NavigationIndependentTree>
        <NavigationContainer ref={navigationRef}>
          <ThemeProvider>
            <AuthProvider>
              <Slot />
              <PwaInstallPrompt />
              <AndroidAppUpdate />
              <NotificationCenter />
            </AuthProvider>
          </ThemeProvider>
        </NavigationContainer>
      </NavigationIndependentTree>
    </SafeAreaProvider>
  );
}
