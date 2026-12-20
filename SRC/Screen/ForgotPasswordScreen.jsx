import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import React, { useEffect, useMemo, useState } from 'react';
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
import { useNavigation, useRoute } from '@react-navigation/native';
import AppLogo from '../Components/AppLogo';
import PasswordInput from '../Components/PasswordInput';
import { useMedTheme } from '../hooks/useMedTheme';
import { useAuth } from '../Context/AuthContext';
import { checkDeviceReset, requestPasswordReset } from '../services/authApi';
import { resetToRoute } from '../utils/navigationHelpers';

const RESEND_SECONDS = 60;

/**
 * Forgot password:
 * - On a phone that signed in to the account before ("remembered"): a new password straight away.
 * - Otherwise: 1) email or phone → a code by email (and SMS when set up); 2) code + new password → signed in.
 * People who get no code can get one from support ("I have a code").
 */
const ForgotPasswordScreen = () => {
  const navigation = useNavigation();
  const route = useRoute();
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const { resetPassword, resetPasswordHere } = useAuth();

  const [step, setStep] = useState('ask'); // ask | device | code
  const [identifier, setIdentifier] = useState(route?.params?.identifier || '');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [info, setInfo] = useState('');
  const [canSend, setCanSend] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return undefined;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const sendCode = async () => {
    setError('');
    const id = identifier.trim();
    if (!id) {
      setError('Enter the email or phone number on your account.');
      return;
    }
    setBusy(true);
    try {
      const r = await requestPasswordReset(id);
      setCanSend(r.canSend !== false);
      setInfo(r.message || 'If an account matches, a code has been sent to its email address.');
      setStep('code');
      setWait(RESEND_SECONDS);
    } catch (e) {
      setError(e.status === 429 ? 'Too many requests. Please wait a while and try again.' : e.message || 'Could not send a code');
    } finally {
      setBusy(false);
    }
  };

  /** "Continue": a remembered phone skips the code; anything else asks for one. */
  const startReset = async () => {
    setError('');
    const id = identifier.trim();
    if (!id) {
      setError('Enter the email or phone number on your account.');
      return;
    }
    setBusy(true);
    let remembered = false;
    try {
      remembered = !!(await checkDeviceReset(id)).remembered;
    } catch (e) {
      if (e.status === 429) {
        setBusy(false);
        setError('Too many tries. Please wait a while and try again.');
        return;
      }
    }
    setBusy(false);
    if (remembered) {
      setStep('device');
      return;
    }
    await sendCode();
  };

  const submitHere = async () => {
    setError('');
    if (password.length < 6) return setError('The new password must be at least 6 characters.');
    if (password !== password2) return setError('The two passwords are not the same.');
    setBusy(true);
    try {
      const user = await resetPasswordHere(identifier.trim(), password);
      if (user?.consentRequired && !['provider', 'doctor'].includes(user?.role)) return;
      resetToRoute(navigation, { provider: 'ProviderDashboard', doctor: 'DoctorDashboard' }[user?.role] || 'MedicalHome');
    } catch (e) {
      if (e.code === 'DEVICE_NOT_REMEMBERED') {
        setStep('ask');
        setError('This phone is no longer remembered for that account. Tap Continue to get a code instead.');
      } else {
        setError(e.status === 429 ? 'Too many tries. Please wait a while and try again.' : e.message || 'Could not reset the password');
      }
    } finally {
      setBusy(false);
    }
  };

  const haveCode = () => {
    setError('');
    if (!identifier.trim()) {
      setError('Enter the email or phone number on your account first.');
      return;
    }
    setInfo('Enter the code you were given and choose a new password.');
    setStep('code');
  };

  const submit = async () => {
    setError('');
    if (!code.trim()) return setError('Enter the code.');
    if (password.length < 6) return setError('The new password must be at least 6 characters.');
    if (password !== password2) return setError('The two passwords are not the same.');
    setBusy(true);
    try {
      const user = await resetPassword(identifier.trim(), code.trim(), password);
      if (user?.consentRequired && !['provider', 'doctor'].includes(user?.role)) return;
      resetToRoute(navigation, { provider: 'ProviderDashboard', doctor: 'DoctorDashboard' }[user?.role] || 'MedicalHome');
    } catch (e) {
      setError(e.status === 429 && e.code !== 'TOO_MANY_ATTEMPTS' ? 'Too many tries. Please wait a while and try again.' : e.message || 'Could not reset the password');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <LinearGradient colors={[med.bg, med.bgGradientEnd, med.bg]} style={StyleSheet.absoluteFill} />
      <TouchableOpacity
        style={styles.back}
        onPress={() => (step !== 'ask' ? setStep('ask') : navigation.canGoBack() ? navigation.goBack() : resetToRoute(navigation, 'Auth'))}
        accessibilityLabel="Back"
      >
        <Ionicons name="chevron-back" size={24} color={med.text} />
      </TouchableOpacity>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.flex}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <AppLogo size="small" />
          <Text style={styles.heading}>{step === 'ask' ? 'Forgot your password?' : 'Choose a new password'}</Text>

          {step === 'ask' ? (
            <>
              <Text style={styles.subtitle}>
                Enter the email or phone number on your account. On a phone you have signed in on before, you can choose a new
                password straight away. Otherwise we'll send you a 6-digit code.
              </Text>
              <TextInput
                style={styles.input}
                placeholder="Email or phone, e.g. 024 123 4567"
                placeholderTextColor={med.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                value={identifier}
                onChangeText={setIdentifier}
                accessibilityLabel="Email or phone number"
              />
              {error ? <Text style={styles.error}>{error}</Text> : null}
              <TouchableOpacity style={styles.primaryBtn} onPress={startReset} disabled={busy}>
                {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>Continue</Text>}
              </TouchableOpacity>
              <TouchableOpacity onPress={haveCode}>
                <Text style={styles.link}>I already have a code</Text>
              </TouchableOpacity>
              <View style={styles.note}>
                <MaterialCommunityIcons name="lifebuoy" size={18} color={med.primary} />
                <Text style={styles.noteText}>
                  No code after a few minutes? Look in your email's spam or junk folder. Still nothing? Contact eHealth AI support. After checking it is
                  you, they can give you a one-time code to enter here.
                </Text>
              </View>
            </>
          ) : step === 'device' ? (
            <>
              <View style={[styles.infoBox, styles.infoOk]}>
                <MaterialCommunityIcons name="cellphone-check" size={22} color={med.primary} />
                <Text style={[styles.infoText, styles.infoTextRow]}>
                  This phone is remembered for this account, so you don't need a code. Choose a new password.
                </Text>
              </View>
              <PasswordInput
                med={med}
                placeholder="New password (min 6 characters)"
                placeholderTextColor={med.textMuted}
                value={password}
                onChangeText={setPassword}
                autoComplete="new-password"
              />
              <PasswordInput
                med={med}
                placeholder="New password again"
                placeholderTextColor={med.textMuted}
                value={password2}
                onChangeText={setPassword2}
                autoComplete="new-password"
              />
              {error ? <Text style={styles.error}>{error}</Text> : null}
              <TouchableOpacity style={styles.primaryBtn} onPress={submitHere} disabled={busy}>
                {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>Save password and sign in</Text>}
              </TouchableOpacity>
              <TouchableOpacity onPress={sendCode} disabled={busy}>
                <Text style={[styles.link, busy && styles.linkOff]}>Send me a code instead</Text>
              </TouchableOpacity>
              <Text style={styles.small}>
                Changing your password signs you out on your other phones and computers.
              </Text>
            </>
          ) : (
            <>
              <View style={[styles.infoBox, !canSend && styles.infoWarn]}>
                <Text style={styles.infoText}>{info}</Text>
              </View>
              <TextInput
                style={[styles.input, styles.codeInput]}
                placeholder="Code"
                placeholderTextColor={med.textMuted}
                autoCapitalize="characters"
                autoCorrect={false}
                keyboardType={Platform.OS === 'web' ? 'default' : 'visible-password'}
                autoComplete="one-time-code"
                textContentType="oneTimeCode"
                value={code}
                onChangeText={(t) => setCode(t.replace(/[^0-9A-Za-z-\s]/g, '').slice(0, 12))}
                accessibilityLabel="Reset code"
              />
              <PasswordInput
                med={med}
                placeholder="New password (min 6 characters)"
                placeholderTextColor={med.textMuted}
                value={password}
                onChangeText={setPassword}
                autoComplete="new-password"
              />
              <PasswordInput
                med={med}
                placeholder="New password again"
                placeholderTextColor={med.textMuted}
                value={password2}
                onChangeText={setPassword2}
                autoComplete="new-password"
              />
              {error ? <Text style={styles.error}>{error}</Text> : null}
              <TouchableOpacity style={styles.primaryBtn} onPress={submit} disabled={busy}>
                {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>Save password and sign in</Text>}
              </TouchableOpacity>
              <TouchableOpacity onPress={sendCode} disabled={busy || wait > 0}>
                <Text style={[styles.link, (busy || wait > 0) && styles.linkOff]}>
                  {wait > 0 ? `Send a new code in ${wait}s` : 'Send a new code'}
                </Text>
              </TouchableOpacity>
              <Text style={styles.small}>
                Changing your password signs you out on your other phones and computers.
              </Text>
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};

const createStyles = (med) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: med.bg },
    flex: { flex: 1 },
    back: { position: 'absolute', top: 12, left: 12, zIndex: 10, padding: 8 },
    scroll: { flexGrow: 1, justifyContent: 'center', padding: 28, maxWidth: 420, alignSelf: 'center', width: '100%' },
    heading: { color: med.text, fontSize: 22, fontWeight: '800', textAlign: 'center', marginTop: 8 },
    subtitle: { color: med.textMuted, marginTop: 6, marginBottom: 22, lineHeight: 21, textAlign: 'center' },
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
    codeInput: { fontSize: 22, letterSpacing: 4, textAlign: 'center', fontWeight: '700' },
    error: { color: '#f87171', marginBottom: 12 },
    primaryBtn: { backgroundColor: med.primary, borderRadius: 12, padding: 16, alignItems: 'center', marginTop: 8 },
    primaryBtnText: { color: '#fff', fontWeight: '700', fontSize: 16 },
    link: { color: med.primary, textAlign: 'center', marginTop: 18, fontWeight: '600' },
    linkOff: { opacity: 0.5 },
    infoBox: {
      marginTop: 14,
      marginBottom: 16,
      padding: 14,
      borderRadius: 12,
      backgroundColor: med.card,
      borderWidth: 1,
      borderColor: med.cardBorder,
    },
    infoWarn: { borderColor: '#f59e0b' },
    infoOk: { flexDirection: 'row', alignItems: 'center', gap: 10, borderColor: med.primary },
    infoTextRow: { flex: 1 },
    infoText: { color: med.text, lineHeight: 20, fontSize: 14 },
    note: {
      flexDirection: 'row',
      gap: 10,
      alignItems: 'flex-start',
      marginTop: 26,
      padding: 14,
      borderRadius: 14,
      backgroundColor: med.card,
      borderWidth: 1,
      borderColor: med.cardBorder,
    },
    noteText: { flex: 1, color: med.textMuted, fontSize: 12.5, lineHeight: 18 },
    small: { color: med.textMuted, fontSize: 12, textAlign: 'center', marginTop: 16, lineHeight: 17 },
  });

export default ForgotPasswordScreen;
