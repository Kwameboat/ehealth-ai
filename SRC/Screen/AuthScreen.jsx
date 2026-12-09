import { MaterialCommunityIcons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AppLogo from '../Components/AppLogo';
import PasswordInput from '../Components/PasswordInput';
import ThemeToggleButton from '../Components/ThemeToggleButton';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useMedTheme } from '../hooks/useMedTheme';
import { openPrivacyNotice, openTerms } from './PrivacyConsentScreen';
import { useAuth } from '../Context/AuthContext';
import { resetToRoute } from '../utils/navigationHelpers';

const AuthScreen = () => {
  const navigation = useNavigation();
  const route = useRoute();
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const { login, register } = useAuth();
  const [mode, setMode] = useState(route?.params?.mode === 'register' ? 'register' : 'login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setError('');
    setBusy(true);
    try {
      let signedIn;
      if (mode === 'login') {
        signedIn = await login(email.trim(), password);
      } else {
        const digits = phone.replace(/\D/g, '');
        if (digits.length < 9) {
          throw new Error('Enter your phone number, e.g. 024 123 4567');
        }
        signedIn = await register(email.trim(), password, fullName.trim() || undefined, phone.trim());
      }
      // New patients see the privacy notice first (the app shows it in place of the screens).
      if (signedIn?.consentRequired && !['provider', 'doctor'].includes(signedIn?.role)) return;
      // Health professionals go straight to their dashboard; patients to the normal home.
      resetToRoute(navigation, { provider: 'ProviderDashboard', doctor: 'DoctorDashboard' }[signedIn?.role] || 'MedicalHome');
    } catch (e) {
      setError(e.message || 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <LinearGradient colors={[med.bg, med.bgGradientEnd, med.bg]} style={StyleSheet.absoluteFill} />
      <View style={styles.themeRow}>
        <ThemeToggleButton compact />
      </View>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.flex}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <AppLogo size="medium" showTagline />
          <Text style={styles.heading}>{mode === 'login' ? 'Welcome back' : 'Create your account'}</Text>
          <Text style={styles.subtitle}>
            {mode === 'login' ? 'Sign in to chat with Agyenim and use all health features.' : 'Free to join — you get welcome points to start.'}
          </Text>

          {mode === 'register' && (
            <>
              <TextInput
                style={styles.input}
                placeholder="Full name"
                placeholderTextColor={med.textMuted}
                value={fullName}
                onChangeText={setFullName}
                autoCapitalize="words"
                autoComplete="name"
                textContentType="name"
              />
              <View style={styles.phoneRow}>
                <View style={styles.phonePrefix}>
                  <Text style={styles.phoneFlag}>🇬🇭</Text>
                  <Text style={styles.phonePrefixText}>+233</Text>
                </View>
                <TextInput
                  style={[styles.input, styles.phoneInput]}
                  placeholder="Phone number, e.g. 024 123 4567"
                  placeholderTextColor={med.textMuted}
                  value={phone}
                  onChangeText={(t) => setPhone(t.replace(/[^\d+\s-]/g, ''))}
                  keyboardType="phone-pad"
                  autoComplete="tel"
                  textContentType="telephoneNumber"
                  maxLength={18}
                  accessibilityLabel="Phone number"
                />
              </View>
              <Text style={styles.fieldHint}>For visit and delivery updates, and to reach you about your care. Numbers from other countries: start with +.</Text>
            </>
          )}
          <TextInput
            style={styles.input}
            placeholder="Email"
            placeholderTextColor={med.textMuted}
            autoCapitalize="none"
            keyboardType="email-address"
            value={email}
            onChangeText={setEmail}
          />
          <PasswordInput
            med={med}
            placeholder="Password (min 6 characters)"
            placeholderTextColor={med.textMuted}
            value={password}
            onChangeText={setPassword}
          />

          {mode === 'login' ? (
            <TouchableOpacity
              onPress={() => navigation.navigate('ForgotPassword', { identifier: email.trim() })}
              style={styles.forgotBtn}
              accessibilityRole="link"
            >
              <Text style={styles.forgot}>Forgot password?</Text>
            </TouchableOpacity>
          ) : null}

          {error ? <Text style={styles.error}>{error}</Text> : null}

          <TouchableOpacity style={styles.primaryBtn} onPress={submit} disabled={busy}>
            {busy ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.primaryBtnText}>{mode === 'login' ? 'Sign in' : 'Create account'}</Text>
            )}
          </TouchableOpacity>

          <TouchableOpacity onPress={() => setMode(mode === 'login' ? 'register' : 'login')}>
            <Text style={styles.switch}>
              {mode === 'login' ? "Don't have an account? Register" : 'Already have an account? Sign in'}
            </Text>
          </TouchableOpacity>

          {mode === 'login' ? (
            <View style={styles.proHint}>
              <MaterialCommunityIcons name="stethoscope" size={18} color={med.primary} />
              <Text style={styles.proHintText}>
                Health professional? Use the login your eHealth AI admin gave you — you'll go straight to your dashboard.
              </Text>
            </View>
          ) : (
            <Text style={[styles.switch, { fontSize: 12.5, opacity: 0.8, marginTop: 4 }]}>
              Your health information stays private. After you sign up we'll ask you to agree to our{' '}
              <Text onPress={openPrivacyNotice} style={{ textDecorationLine: 'underline' }} accessibilityRole="link">
                privacy notice
              </Text>{' '}
              and{' '}
              <Text onPress={openTerms} style={{ textDecorationLine: 'underline' }} accessibilityRole="link">
                Terms of Use
              </Text>
              .
            </Text>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};

const createStyles = (med) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: med.bg },
  flex: { flex: 1 },
  themeRow: { position: 'absolute', top: 12, right: 16, zIndex: 10 },
  scroll: { flexGrow: 1, justifyContent: 'center', padding: 28, maxWidth: 420, alignSelf: 'center', width: '100%' },
  heading: { color: med.text, fontSize: 24, fontWeight: '800', textAlign: 'center', marginTop: 8 },
  subtitle: { color: med.textMuted, marginTop: 6, marginBottom: 24, lineHeight: 21, textAlign: 'center' },
  proHint: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'flex-start',
    marginTop: 28,
    padding: 14,
    borderRadius: 14,
    backgroundColor: med.card,
    borderWidth: 1,
    borderColor: med.cardBorder,
  },
  proHintText: { flex: 1, color: med.textMuted, fontSize: 12, lineHeight: 18 },
  input: {
    backgroundColor: med.inputBg,
    borderWidth: 1,
    borderColor: med.cardBorder,
    borderRadius: 12,
    padding: 14,
    color: med.text,
    marginBottom: 12,
    fontSize: 16,
  },
  error: { color: '#f87171', marginBottom: 12 },
  forgotBtn: { alignSelf: 'flex-end', marginTop: -4, marginBottom: 12, paddingVertical: 4 },
  forgot: { color: med.primary, fontSize: 13.5, fontWeight: '600' },
  phoneRow: { flexDirection: 'row', alignItems: 'stretch', gap: 8, width: '100%' },
  phonePrefix: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: med.cardBorder,
    backgroundColor: med.inputBg,
    marginBottom: 12,
  },
  phoneFlag: { fontSize: 18 },
  phonePrefixText: { color: med.text, fontSize: 16, fontWeight: '600' },
  phoneInput: { flex: 1, minWidth: 0, width: '100%' },
  fieldHint: { color: med.textMuted, fontSize: 12, lineHeight: 17, marginTop: -6, marginBottom: 12, paddingHorizontal: 4 },
  primaryBtn: {
    backgroundColor: med.primary,
    borderRadius: 12,
    padding: 16,
    alignItems: 'center',
    marginTop: 8,
  },
  primaryBtnText: { color: '#fff', fontWeight: '700', fontSize: 16 },
  switch: { color: med.primary, textAlign: 'center', marginTop: 20 },
  hint: { color: med.textMuted, fontSize: 12, textAlign: 'center', marginTop: 24, lineHeight: 18 },
  disclaimer: {
    color: med.textDim,
    fontSize: 11,
    textAlign: 'center',
    marginBottom: 20,
    fontStyle: 'italic',
  },
});

export default AuthScreen;
