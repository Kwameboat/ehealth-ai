import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import PasswordInput from '../Components/PasswordInput';
import { useAuth } from '../Context/AuthContext';
import { useMedTheme } from '../hooks/useMedTheme';
import { exportMyData, fetchPrivacy, saveConsent } from '../services/authApi';
import { resetToRoute } from '../utils/navigationHelpers';
import { openPrivacyNotice, openTerms } from './PrivacyConsentScreen';
import LogoLoader from '../Components/LogoLoader';

function formatDate(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
  } catch {
    return iso;
  }
}

/** Account → Privacy & data: choices, download my data, delete my account. */
export default function PrivacyDataScreen() {
  const navigation = useNavigation();
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const { deleteAccount } = useAuth();
  const [info, setInfo] = useState(null);
  const [optional, setOptional] = useState({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await fetchPrivacy();
      setInfo(data);
      setOptional(data.consent?.optional || {});
    } catch (e) {
      setError(e.message || 'Could not load your privacy settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const toggle = async (key, value) => {
    const next = { ...optional, [key]: value };
    setOptional(next);
    setSaving(true);
    setMessage('');
    setError('');
    try {
      const res = await saveConsent({ accepted: true, optional: next, source: 'settings' });
      setInfo((prev) => (prev ? { ...prev, consent: res.consent } : prev));
      setMessage('Your choice is saved.');
    } catch (e) {
      setOptional(optional);
      setError(e.message || 'Could not save your choice.');
    } finally {
      setSaving(false);
    }
  };

  const download = async () => {
    setExporting(true);
    setMessage('');
    setError('');
    try {
      const data = await exportMyData();
      const json = JSON.stringify(data, null, 2);
      const name = `ehealth-my-data-${new Date().toISOString().slice(0, 10)}.json`;
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          URL.revokeObjectURL(url);
          a.remove();
        }, 1000);
        setMessage(`Downloaded ${name}. Keep it somewhere safe — it contains your health information.`);
      } else {
        await Share.share({ title: name, message: json });
      }
    } catch (e) {
      setError(e.message || 'Could not prepare your data. Try again.');
    } finally {
      setExporting(false);
    }
  };

  const confirmDelete = () => {
    if (!password) {
      setError('Enter your password first.');
      return;
    }
    Alert.alert(
      'Delete your account?',
      'Your account, health readings, reminders, family profiles and chat history on this device will be deleted. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete everything',
          style: 'destructive',
          onPress: async () => {
            setError('');
            setDeleting(true);
            try {
              await deleteAccount(password);
              resetToRoute(navigation, 'Auth');
            } catch (e) {
              setError(e.message || 'Could not delete your account.');
              setDeleting(false);
            }
          },
        },
      ]
    );
  };

  const c = info?.controller || {};
  const consent = info?.consent;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.headerBtn} accessibilityLabel="Back">
          <Ionicons name="arrow-back" size={26} color={med.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Privacy & data</Text>
        <View style={styles.headerBtn} />
      </View>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          {loading ? (
            <LogoLoader size={36} style={{ marginTop: 40 }} />
          ) : (
            <>
              <View style={styles.card}>
                <Ionicons name="shield-checkmark" size={22} color={med.success} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.cardTitle}>
                    {consent?.accepted ? 'You agreed to the privacy notice' : 'Privacy notice not yet accepted'}
                  </Text>
                  <Text style={styles.muted}>
                    {consent?.acceptedAt ? `On ${formatDate(consent.acceptedAt)} · version ${consent.acceptedVersion}` : ''}
                  </Text>
                  <TouchableOpacity onPress={openPrivacyNotice} accessibilityRole="link">
                    <Text style={styles.link}>Read the privacy notice</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={openTerms} accessibilityRole="link">
                    <Text style={[styles.link, { marginTop: 6 }]}>Read the Terms of Use</Text>
                  </TouchableOpacity>
                </View>
              </View>

              <Text style={styles.section}>YOUR CHOICES</Text>
              {(info?.optional || []).map((o) => (
                <View key={o.key} style={styles.optRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.optLabel}>{o.label}</Text>
                    <Text style={styles.muted}>{o.description}</Text>
                  </View>
                  <Switch value={Boolean(optional[o.key])} disabled={saving} onValueChange={(v) => toggle(o.key, v)} accessibilityLabel={o.label} />
                </View>
              ))}

              <Text style={styles.section}>YOUR DATA</Text>
              <View style={styles.block}>
                <Text style={styles.blockTitle}>Download my data</Text>
                <Text style={styles.muted}>
                  Get a copy of everything eHealth AI stores about you: account, health readings, reminders, family profiles,
                  visits, consultations, payments and points. Your chats are kept only on this device.
                </Text>
                <TouchableOpacity style={styles.outlineBtn} onPress={download} disabled={exporting}>
                  {exporting ? (
                    <LogoLoader size={20} ring={false} />
                  ) : (
                    <>
                      <Ionicons name="download-outline" size={20} color={med.primary} />
                      <Text style={styles.outlineText}>Download my data</Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>

              {message ? <Text style={styles.success}>{message}</Text> : null}
              {error ? <Text style={styles.error}>{error}</Text> : null}

              <View style={styles.danger}>
                <Text style={styles.dangerTitle}>Delete my account</Text>
                <Text style={styles.muted}>
                  Permanently deletes your account, health readings, reminders, family profiles, points and WhatsApp
                  history, and the chats saved on this device. Upcoming visits and consultations are cancelled.
                  Payment records are kept for accounting, without your name.
                </Text>
                <PasswordInput
                  med={med}
                  placeholder="Your password"
                  placeholderTextColor={med.textMuted}
                  value={password}
                  onChangeText={setPassword}
                />
                <TouchableOpacity style={[styles.dangerBtn, (!password || deleting) && { opacity: 0.5 }]} onPress={confirmDelete} disabled={!password || deleting}>
                  {deleting ? <ActivityIndicator color="#fff" /> : <Text style={styles.dangerBtnText}>Delete my account</Text>}
                </TouchableOpacity>
              </View>

              <Text style={[styles.muted, { marginTop: 22, textAlign: 'center' }]}>
                Questions about your data?{' '}
                {c.email ? `Email ${c.email}` : ''}
                {c.email && c.phone ? ' or call ' : ''}
                {c.phone || ''}
                {!c.email && !c.phone ? 'Contact eHealth AI support.' : '.'}
                {'\n'}You can also complain to the Data Protection Commission of Ghana.
              </Text>
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const createStyles = (med) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: med.bg },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingVertical: 12,
      borderBottomWidth: 1,
      borderBottomColor: med.cardBorder,
    },
    headerBtn: { width: 40 },
    headerTitle: { flex: 1, fontSize: 18, fontWeight: '700', color: med.text, textAlign: 'center' },
    scroll: { padding: 20, paddingBottom: 48, maxWidth: 640, width: '100%', alignSelf: 'center' },
    card: {
      flexDirection: 'row',
      gap: 12,
      padding: 16,
      borderRadius: 14,
      backgroundColor: med.surface,
      borderWidth: 1,
      borderColor: med.cardBorder,
    },
    cardTitle: { color: med.text, fontWeight: '700', fontSize: 15 },
    muted: { color: med.textMuted, fontSize: 13, lineHeight: 19, marginTop: 2 },
    link: { color: med.primary, fontWeight: '700', marginTop: 8 },
    section: { color: med.textMuted, fontSize: 11, fontWeight: '700', letterSpacing: 0.8, marginTop: 24, marginBottom: 6 },
    optRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 12,
      borderBottomWidth: 1,
      borderBottomColor: med.cardBorder,
    },
    optLabel: { color: med.text, fontSize: 15, fontWeight: '600' },
    block: { padding: 16, borderRadius: 14, backgroundColor: med.surface, borderWidth: 1, borderColor: med.cardBorder },
    blockTitle: { color: med.text, fontWeight: '700', fontSize: 15 },
    outlineBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      marginTop: 12,
      padding: 13,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: med.primary,
    },
    outlineText: { color: med.primary, fontWeight: '700', fontSize: 15 },
    danger: {
      marginTop: 24,
      padding: 16,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: 'rgba(239, 68, 68, 0.35)',
      backgroundColor: 'rgba(239, 68, 68, 0.08)',
      gap: 10,
    },
    dangerTitle: { color: med.danger, fontWeight: '700', fontSize: 16 },
    dangerBtn: { backgroundColor: med.danger, borderRadius: 10, padding: 14, alignItems: 'center' },
    dangerBtnText: { color: '#fff', fontWeight: '700' },
    success: { color: med.success, marginTop: 12 },
    error: { color: med.danger, marginTop: 12 },
  });
