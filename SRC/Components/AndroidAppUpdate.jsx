import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useMedTheme } from '../hooks/useMedTheme';
import { androidAppVersion } from '../utils/deviceInfo';

/**
 * Inside the Android app: the screens come from the live website, so website updates arrive by
 * themselves (same auto-update as the PWA). This handles the rarer update of the app itself: when a
 * newer APK is published it offers "Update", and when ANDROID_APP_MIN_VERSION_CODE says the
 * installed app is too old it asks before continuing.
 */
const LATER_KEY = '@android_app_update_later';
const LATER_MS = 24 * 60 * 60 * 1000;
const CHECK_MS = 30 * 60 * 1000;

function snoozed(versionCode) {
  try {
    const v = JSON.parse(localStorage.getItem(LATER_KEY) || 'null');
    return !!(v && v.versionCode === versionCode && Date.now() - v.at < LATER_MS);
  } catch {
    return false;
  }
}

export default function AndroidAppUpdate() {
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const [installed] = useState(() => (Platform.OS === 'web' ? androidAppVersion() : 0));
  const [latest, setLatest] = useState(null);
  const [hidden, setHidden] = useState(false);
  const [started, setStarted] = useState(false);

  const check = useCallback(() => {
    if (!installed || typeof fetch === 'undefined') return;
    fetch('/android-app.json', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((m) => {
        if (m?.available && m.versionCode > installed) setLatest(m);
      })
      .catch(() => {});
  }, [installed]);

  useEffect(() => {
    if (!installed) return undefined;
    const t = setTimeout(check, 3000);
    const iv = setInterval(() => document.visibilityState !== 'hidden' && check(), CHECK_MS);
    const onVis = () => document.visibilityState === 'visible' && check();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearTimeout(t);
      clearInterval(iv);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [installed, check]);

  if (!installed || !latest) return null;
  const required = !!(latest.minVersionCode && installed < latest.minVersionCode);
  if (!required && (hidden || snoozed(latest.versionCode))) return null;

  const later = () => {
    try {
      localStorage.setItem(LATER_KEY, JSON.stringify({ versionCode: latest.versionCode, at: Date.now() }));
    } catch {
      /* ignore */
    }
    setHidden(true);
  };

  const card = (
    <View style={styles.card} accessibilityRole="alert">
      <View style={styles.row}>
        <View style={styles.icon}>
          <Ionicons name="arrow-up-circle" size={26} color="#fff" />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.title}>{required ? 'Please update the eHealth AI app' : 'App update available'}</Text>
          <Text style={styles.body}>
            {required
              ? 'This version of the app is no longer supported. Update to keep using eHealth AI.'
              : `Version ${latest.versionName || latest.versionCode} is ready. Your account and data stay as they are.`}
          </Text>
        </View>
      </View>
      {started ? (
        <View style={styles.steps}>
          {(typeof window !== 'undefined' && window.EhNative
            ? [
                'Wait for the download to finish — the installer opens by itself',
                'If asked, allow eHealth AI to install apps (“Allow from this source”), then go back',
                'Tap “Update”. If Play Protect asks, tap “More details” → “Install anyway”',
              ]
            : [
                'Tap “Open” on the download message (or open eHealth-AI in Downloads)',
                'Tap “Update” (or “Install”). If Play Protect asks, tap “More details” → “Install anyway”',
                'Open eHealth AI again',
              ]
          ).map((s, i) => (
            <Text key={i} style={styles.step}>
              {i + 1}. {s}
            </Text>
          ))}
        </View>
      ) : null}
      <View style={styles.actions}>
        {!required ? (
          <Pressable onPress={later} style={styles.laterBtn} accessibilityRole="button">
            <Text style={styles.laterText}>Later</Text>
          </Pressable>
        ) : null}
        <a href={latest.url || '/download/android'} download onClick={() => setStarted(true)} style={{ textDecoration: 'none', flex: 1 }}>
          <View style={styles.updateBtn}>
            <Ionicons name="download-outline" size={18} color="#fff" />
            <Text style={styles.updateText}>{started ? 'Download again' : 'Update now'}</Text>
          </View>
        </a>
      </View>
    </View>
  );

  return required ? <View style={styles.blocker}>{card}</View> : <View style={styles.banner} pointerEvents="box-none">{card}</View>;
}

function createStyles(med) {
  return StyleSheet.create({
    banner: { position: 'fixed', left: 0, right: 0, bottom: 0, padding: 12, zIndex: 9998, alignItems: 'center' },
    blocker: {
      position: 'fixed',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      zIndex: 9999,
      padding: 16,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: 'rgba(5,10,20,0.75)',
    },
    card: {
      width: '100%',
      maxWidth: 480,
      borderRadius: 18,
      padding: 14,
      backgroundColor: med.surface || med.card,
      borderWidth: 1,
      borderColor: med.cardBorder,
      shadowColor: '#000',
      shadowOpacity: 0.25,
      shadowRadius: 16,
      shadowOffset: { width: 0, height: 6 },
    },
    row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    icon: { width: 44, height: 44, borderRadius: 12, backgroundColor: med.primary, alignItems: 'center', justifyContent: 'center' },
    title: { fontSize: 16, fontWeight: '700', color: med.text },
    body: { fontSize: 13.5, color: med.textMuted || med.text, marginTop: 2, lineHeight: 19 },
    steps: { marginTop: 10, padding: 10, borderRadius: 12, backgroundColor: med.isDarkMode ? 'rgba(255,255,255,0.05)' : 'rgba(0,82,212,0.06)' },
    step: { fontSize: 13, color: med.text, lineHeight: 19, marginBottom: 3 },
    actions: { flexDirection: 'row', gap: 10, marginTop: 12, alignItems: 'center' },
    laterBtn: { paddingVertical: 11, paddingHorizontal: 18, borderRadius: 12, borderWidth: 1, borderColor: med.cardBorder },
    laterText: { color: med.text, fontWeight: '600', fontSize: 14.5 },
    updateBtn: {
      flexDirection: 'row',
      gap: 8,
      justifyContent: 'center',
      alignItems: 'center',
      paddingVertical: 12,
      borderRadius: 12,
      backgroundColor: med.primary,
    },
    updateText: { color: '#fff', fontWeight: '700', fontSize: 15 },
  });
}
