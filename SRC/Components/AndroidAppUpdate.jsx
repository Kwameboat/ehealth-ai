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

/** App 1.6+ has its own updater (Updater.java): downloads in the background and installs in place. */
function nativeUpdater() {
  return typeof window !== 'undefined' && window.EhNative && typeof window.EhNative.updateState === 'function' ? window.EhNative : null;
}

function readNative(n) {
  try {
    return JSON.parse(n.updateState());
  } catch {
    return null;
  }
}

export default function AndroidAppUpdate() {
  return nativeUpdater() ? <NativeAppUpdate /> : <LinkAppUpdate />;
}

/**
 * Like the Play Store: the app checks and downloads by itself (on Wi-Fi), then offers "Restart to
 * update". Android keeps the person's data; nothing is uninstalled. On Android 12+ later updates
 * install without any tap.
 */
function NativeAppUpdate() {
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const n = nativeUpdater();
  const [s, setS] = useState(() => readNative(n));
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    window.__ehUpdate = (next) => setS(next);
    const t = setTimeout(() => n.updateCheck(), 2500);
    const iv = setInterval(() => document.visibilityState !== 'hidden' && n.updateCheck(), CHECK_MS);
    return () => {
      clearTimeout(t);
      clearInterval(iv);
      if (window.__ehUpdate) delete window.__ehUpdate;
    };
  }, [n]);

  if (!s || !s.versionCode) return null;
  const st = s.state;
  const required = !!s.required;
  const showStates = ['available', 'downloading', 'ready', 'needs_permission', 'installing', 'error'];
  if (!showStates.includes(st)) return null;
  // "Later" hides an optional update for a day; one being installed always shows.
  if (!required && (hidden || snoozed(s.versionCode)) && st !== 'installing') return null;

  const version = s.versionName || s.versionCode;
  const later = () => {
    try {
      localStorage.setItem(LATER_KEY, JSON.stringify({ versionCode: s.versionCode, at: Date.now() }));
    } catch {
      /* ignore */
    }
    setHidden(true);
  };
  const mb = s.size ? ` (${(s.size / 1048576).toFixed(1)} MB)` : '';

  let title = required ? 'Please update the eHealth AI app' : 'App update available';
  let body = required
    ? 'This version of the app is no longer supported. Update to keep using eHealth AI.'
    : `Version ${version}${mb} is ready to download. Your account and data stay as they are.`;
  let action = 'Update now';
  if (st === 'downloading') {
    title = `Downloading version ${version}…`;
    body = 'You can keep using the app. We will let you know when it is ready.';
  } else if (st === 'ready') {
    title = `Version ${version} is ready`;
    body = s.silentInstall
      ? 'Restart to update. eHealth AI closes for a moment and opens again as the new version.'
      : 'Tap “Restart to update”, then “Update” on the next screen. Your account and data stay as they are.';
    action = 'Restart to update';
  } else if (st === 'needs_permission') {
    title = 'One quick step (only once)';
    body = 'Turn on “Allow from this source” for eHealth AI, then come back. The update carries on by itself.';
    action = 'Open setting';
  } else if (st === 'installing') {
    title = `Installing version ${version}…`;
    body = 'eHealth AI will close and open again as the new version.';
  } else if (st === 'error') {
    title = 'Update not finished';
    body = s.error || 'Something went wrong. Please try again.';
    action = 'Try again';
  }
  const busy = st === 'downloading' || st === 'installing';

  const card = (
    <View style={styles.card} accessibilityRole="alert">
      <View style={styles.row}>
        <View style={styles.icon}>
          <Ionicons name={st === 'ready' ? 'refresh-circle' : 'arrow-up-circle'} size={26} color="#fff" />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.body}>{body}</Text>
        </View>
      </View>
      {busy ? (
        <View style={styles.track} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: s.progress || 0 }}>
          <View style={[styles.fill, { width: `${st === 'installing' ? 100 : Math.max(3, s.progress || 0)}%` }]} />
        </View>
      ) : null}
      {busy ? (
        <Text style={styles.step}>{st === 'downloading' ? `${s.progress || 0}%` : 'Almost done…'}</Text>
      ) : (
        <View style={styles.actions}>
          {!required ? (
            <Pressable onPress={later} style={styles.laterBtn} accessibilityRole="button">
              <Text style={styles.laterText}>Later</Text>
            </Pressable>
          ) : null}
          <Pressable onPress={() => n.updateNow()} style={[styles.updateBtn, { flex: 1 }]} accessibilityRole="button">
            <Ionicons name={st === 'ready' ? 'refresh' : 'download-outline'} size={18} color="#fff" />
            <Text style={styles.updateText}>{action}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );

  return required ? <View style={styles.blocker}>{card}</View> : <View style={styles.banner} pointerEvents="box-none">{card}</View>;
}

/** Older app versions (before 1.6): download the APK and open Android's installer. */
function LinkAppUpdate() {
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
    track: { height: 8, borderRadius: 4, marginTop: 12, overflow: 'hidden', backgroundColor: med.isDarkMode ? 'rgba(255,255,255,0.1)' : 'rgba(0,82,212,0.12)' },
    fill: { height: 8, borderRadius: 4, backgroundColor: med.primary },
  });
}
