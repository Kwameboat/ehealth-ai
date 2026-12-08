import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '../Context/AuthContext';
import { useMedTheme } from '../hooks/useMedTheme';
import { fetchPrivacyNotice, privacyNoticeUrl, termsUrl } from '../services/authApi';

/** Shown if the server can't be reached; the server's copy is used when it loads. */
const FALLBACK = {
  requiredPoints: [
    'eHealth AI uses the health details I share (symptoms, photos, readings, medicines, family profiles) to give me health guidance and run the services I ask for.',
    'To answer me, my messages are processed by AI and voice services that may run outside Ghana. They are not given my name, email or phone number.',
    'When I book a doctor, home visit or delivery, the people providing it see the details they need.',
    'AI guidance is not a diagnosis. In an emergency I will call 112 or go to the nearest hospital.',
    'I can download my data, change these choices or delete my account at any time in Account → Privacy & data.',
  ],
  optional: [
    {
      key: 'health_tips',
      label: 'Health tips and reminders by WhatsApp or SMS',
      description: 'Occasional health tips, campaign alerts and service news. Medication reminders you set up are not affected.',
    },
    {
      key: 'improve_service',
      label: 'Help improve eHealth AI',
      description: 'Use my information, with my name and contact details removed, to measure and improve the service.',
    },
  ],
};

function openUrl(url) {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    window.open(url, '_blank', 'noopener');
    return;
  }
  Linking.openURL(url).catch(() => {});
}

export function openPrivacyNotice() {
  openUrl(privacyNoticeUrl());
}

export function openTerms() {
  openUrl(termsUrl());
}

/**
 * Consent gate: shown after sign-up, and again whenever the privacy notice
 * changes, before any health feature can be used.
 */
export default function PrivacyConsentScreen() {
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const { user, acceptConsent, logout } = useAuth();
  const [notice, setNotice] = useState(FALLBACK);
  const [agreed, setAgreed] = useState(false);
  const [optional, setOptional] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const updated = Boolean(user?.consentAcceptedBefore);

  useEffect(() => {
    let alive = true;
    fetchPrivacyNotice()
      .then((n) => {
        if (alive && n?.requiredPoints?.length) setNotice(n);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const submit = async () => {
    if (!agreed) return;
    setError('');
    setBusy(true);
    try {
      await acceptConsent(optional, 'app');
    } catch (e) {
      setError(e.message || 'Could not save. Check your connection and try again.');
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.iconWrap}>
          <Ionicons name="shield-checkmark" size={34} color={med.primary} />
        </View>
        <Text style={styles.title}>{updated ? "We've updated our privacy notice" : 'Your health information is private'}</Text>
        <Text style={styles.sub}>
          {user?.fullName ? `${user.fullName.split(' ')[0]}, before` : 'Before'} you start, please read how eHealth AI uses
          the information you share.
        </Text>

        <View style={styles.card}>
          {notice.requiredPoints.map((p) => (
            <View key={p} style={styles.point}>
              <Ionicons name="checkmark-circle" size={18} color={med.success} style={{ marginTop: 2 }} />
              <Text style={styles.pointText}>{p}</Text>
            </View>
          ))}
          <TouchableOpacity onPress={openPrivacyNotice} style={styles.linkRow} accessibilityRole="link">
            <Ionicons name="document-text-outline" size={18} color={med.primary} />
            <Text style={styles.link}>Read the full privacy notice</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={openTerms} style={styles.linkRow} accessibilityRole="link">
            <Ionicons name="reader-outline" size={18} color={med.primary} />
            <Text style={styles.link}>Read the Terms of Use</Text>
          </TouchableOpacity>
        </View>

        <Text style={styles.section}>OPTIONAL — YOU CAN CHANGE THESE LATER</Text>
        {notice.optional.map((o) => (
          <View key={o.key} style={styles.optRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.optLabel}>{o.label}</Text>
              <Text style={styles.optDesc}>{o.description}</Text>
            </View>
            <Switch
              value={Boolean(optional[o.key])}
              onValueChange={(v) => setOptional((prev) => ({ ...prev, [o.key]: v }))}
              accessibilityLabel={o.label}
            />
          </View>
        ))}

        <TouchableOpacity
          style={[styles.agreeRow, agreed && styles.agreeRowOn]}
          onPress={() => setAgreed((v) => !v)}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: agreed }}
        >
          <Ionicons name={agreed ? 'checkbox' : 'square-outline'} size={24} color={agreed ? med.primary : med.textMuted} />
          <Text style={styles.agreeText}>
            I have read the privacy notice and I agree that eHealth AI may use my health information as described. I accept
            the Terms of Use.
          </Text>
        </TouchableOpacity>

        {error ? <Text style={styles.error}>{error}</Text> : null}

        <TouchableOpacity style={[styles.primaryBtn, !agreed && styles.btnOff]} onPress={submit} disabled={!agreed || busy}>
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>Agree and continue</Text>}
        </TouchableOpacity>
        <TouchableOpacity style={styles.secondaryBtn} onPress={() => logout()} disabled={busy}>
          <Text style={styles.secondaryText}>Not now — sign out</Text>
        </TouchableOpacity>
        <Text style={styles.foot}>In an emergency, call 112 — you don't need the app for that.</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (med) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: med.bg },
    scroll: { padding: 22, paddingBottom: 40, maxWidth: 620, width: '100%', alignSelf: 'center' },
    iconWrap: {
      width: 64,
      height: 64,
      borderRadius: 20,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: med.surface,
      borderWidth: 1,
      borderColor: med.cardBorder,
      alignSelf: 'center',
      marginTop: 8,
      marginBottom: 14,
    },
    title: { color: med.text, fontSize: 22, fontWeight: '800', textAlign: 'center' },
    sub: { color: med.textMuted, fontSize: 14, lineHeight: 21, textAlign: 'center', marginTop: 8, marginBottom: 18 },
    card: {
      backgroundColor: med.surface,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: med.cardBorder,
      padding: 16,
      gap: 12,
    },
    point: { flexDirection: 'row', gap: 10 },
    pointText: { flex: 1, color: med.text, fontSize: 14, lineHeight: 21 },
    linkRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
    link: { color: med.primary, fontWeight: '700', fontSize: 14 },
    section: { color: med.textMuted, fontSize: 11, fontWeight: '700', letterSpacing: 0.8, marginTop: 22, marginBottom: 8 },
    optRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 12,
      borderBottomWidth: 1,
      borderBottomColor: med.cardBorder,
    },
    optLabel: { color: med.text, fontSize: 15, fontWeight: '600' },
    optDesc: { color: med.textMuted, fontSize: 12.5, lineHeight: 18, marginTop: 2 },
    agreeRow: {
      flexDirection: 'row',
      gap: 12,
      alignItems: 'flex-start',
      marginTop: 22,
      padding: 14,
      borderRadius: 14,
      borderWidth: 1.5,
      borderColor: med.cardBorder,
      backgroundColor: med.surface,
    },
    agreeRowOn: { borderColor: med.primary },
    agreeText: { flex: 1, color: med.text, fontSize: 14, lineHeight: 21 },
    primaryBtn: { backgroundColor: med.primary, borderRadius: 14, padding: 16, alignItems: 'center', marginTop: 16 },
    btnOff: { opacity: 0.45 },
    primaryBtnText: { color: '#fff', fontWeight: '700', fontSize: 16 },
    secondaryBtn: { padding: 14, alignItems: 'center', marginTop: 4 },
    secondaryText: { color: med.textMuted, fontWeight: '600' },
    error: { color: med.danger, marginTop: 12, textAlign: 'center' },
    foot: { color: med.textMuted, fontSize: 12, textAlign: 'center', marginTop: 8 },
  });
