import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useMedTheme } from '../hooks/useMedTheme';
import { usePwaInstall } from '../hooks/usePwaInstall';

const ANDROID_STEPS = {
  chrome: ['Tap ⋮ at the top right of Chrome', 'Tap “Install app” (or “Add to Home screen”)', 'Tap “Install”'],
  samsung: ['Tap ≡ at the bottom right', 'Tap “Add page to”, then “Home screen”', 'Tap “Add”'],
  edge: ['Tap ··· at the bottom of the screen', 'Tap “Add to phone”', 'Tap “Install”'],
  firefox: ['Tap ⋮ (top or bottom right)', 'Tap “Install” (or “Add to Home screen”)', 'Tap “Add”'],
  opera: ['Tap ⋮ at the top right', 'Tap “Add to” then “Home screen”', 'Tap “Add”'],
};

function chromeIntentUrl() {
  const { host, pathname, search } = window.location;
  return `intent://${host}${pathname}${search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(window.location.href)};end`;
}

function copyLink(setCopied) {
  const url = typeof window !== 'undefined' ? window.location.origin + '/' : '';
  const done = () => {
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };
  try {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).then(done, done);
      return;
    }
  } catch {
    /* fall through */
  }
  done();
}

function BouncingArrow({ color }) {
  const y = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(y, { toValue: 10, duration: 550, useNativeDriver: Platform.OS !== 'web' }),
        Animated.timing(y, { toValue: 0, duration: 550, useNativeDriver: Platform.OS !== 'web' }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [y]);
  return (
    <Animated.View style={{ transform: [{ translateY: y }], alignItems: 'center' }} pointerEvents="none">
      <Ionicons name="arrow-down" size={34} color={color} />
    </Animated.View>
  );
}

export default function PwaInstallPrompt() {
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const pwa = usePwaInstall();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [apkStarted, setApkStarted] = useState(false);

  if (!pwa.isWeb || !pwa.visible || Platform.OS !== 'web' || !pwa.device) return null;
  const d = pwa.device;

  const deviceLine = (
    <View style={styles.deviceRow}>
      <Ionicons name={d.isMobile ? 'phone-portrait-outline' : 'laptop-outline'} size={16} color={med.textMuted} />
      <Text style={styles.deviceText} numberOfLines={2}>
        {d.isMobile ? 'Your phone: ' : 'Your device: '}
        {d.label}
      </Text>
    </View>
  );

  const steps = (list, icons = []) => (
    <View style={styles.steps}>
      {list.map((t, i) => (
        <View key={t} style={styles.step}>
          <View style={styles.stepNum}>
            <Text style={styles.stepNumText}>{i + 1}</Text>
          </View>
          <Text style={styles.stepText}>{t}</Text>
          {icons[i] ? <Ionicons name={icons[i]} size={22} color={med.primary} /> : null}
        </View>
      ))}
    </View>
  );

  const copyButton = (
    <TouchableOpacity style={styles.outlineBtn} onPress={() => copyLink(setCopied)}>
      <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={18} color={med.primary} />
      <Text style={styles.outlineBtnText}>{copied ? 'Link copied' : 'Copy link'}</Text>
    </TouchableOpacity>
  );

  const doInstall = async () => {
    setBusy(true);
    try {
      await pwa.install();
    } finally {
      setBusy(false);
    }
  };

  const apkSize = !pwa.apk?.size
    ? ''
    : pwa.apk.size < 1024 * 1024
      ? `${Math.round(pwa.apk.size / 1024)} KB`
      : `${(pwa.apk.size / 1024 / 1024).toFixed(1)} MB`;
  const apkOption = (variant) => (
    <>
      {variant === 'primary' ? (
        <a href={pwa.apk.url} download onClick={() => setApkStarted(true)} style={{ textDecoration: 'none' }}>
          <View style={styles.primaryBtn}>
            <Ionicons name="logo-android" size={22} color="#fff" />
            <Text style={styles.primaryBtnText}>Download the Android app</Text>
          </View>
        </a>
      ) : (
        <a href={pwa.apk.url} download onClick={() => setApkStarted(true)} style={{ textDecoration: 'none' }}>
          <View style={styles.outlineBtn}>
            <Ionicons name="logo-android" size={18} color={med.primary} />
            <Text style={styles.outlineBtnText}>Or download the Android app</Text>
          </View>
        </a>
      )}
      <Text style={styles.small}>
        eHealth AI {pwa.apk.versionName ? `v${pwa.apk.versionName}` : ''}{apkSize ? ` · ${apkSize}` : ''} · free, from this website
      </Text>
      {apkStarted || variant === 'primary' ? (
        <View style={[styles.apkBox, apkStarted && styles.apkBoxOn]}>
          <Text style={styles.apkBoxTitle}>{apkStarted ? 'Downloading… then:' : 'After it downloads:'}</Text>
          {steps([
            'Tap “Open” on the download message (or find eHealth-AI.apk in Downloads / Files)',
            'If asked, tap “Settings”, turn on “Allow from this source”, then go back',
            'Tap “Install”. If Play Protect warns that it doesn’t know the app, tap “More details” → “Install anyway”',
            'Open eHealth AI from your home screen',
          ])}
        </View>
      ) : null}
    </>
  );

  // ---------- Android: full-screen, one-tap install ----------
  if (pwa.mode === 'android') {
    let body;
    if (pwa.justInstalled) {
      body = (
        <>
          <View style={[styles.bigIcon, { backgroundColor: 'rgba(34,197,94,0.15)' }]}>
            <Ionicons name="checkmark-circle" size={52} color={med.success || '#22c55e'} />
          </View>
          <Text style={styles.titleBig}>eHealth AI is installed</Text>
          <Text style={styles.bodyCenter}>
            Open it from your home screen or apps list — look for the eHealth AI icon. You can close this browser tab.
          </Text>
          <TouchableOpacity style={styles.linkBtn} onPress={pwa.continueInBrowser}>
            <Text style={styles.linkBtnText}>Continue in the browser for now</Text>
          </TouchableOpacity>
        </>
      );
    } else if (d.inApp) {
      body = (
        <>
          <Text style={styles.titleBig}>Open in Chrome to install</Text>
          <Text style={styles.bodyCenter}>
            You opened this link inside {d.inApp}. Apps can’t be installed from there — open it in Chrome and you’ll get a one-tap
            install button.
          </Text>
          <TouchableOpacity style={styles.primaryBtn} onPress={() => (window.location.href = chromeIntentUrl())}>
            <MaterialCommunityIcons name="google-chrome" size={22} color="#fff" />
            <Text style={styles.primaryBtnText}>Open in Chrome</Text>
          </TouchableOpacity>
          <Text style={styles.small}>If nothing happens: tap ⋮ at the top right, then “Open in Chrome” or “Open in browser”.</Text>
          {pwa.apk ? apkOption('outline') : copyButton}
          <TouchableOpacity style={styles.linkBtn} onPress={pwa.continueInBrowser}>
            <Text style={styles.linkBtnText}>Continue here without installing</Text>
          </TouchableOpacity>
        </>
      );
    } else if (pwa.canInstall) {
      body = (
        <>
          <Text style={styles.titleBig}>Install eHealth AI</Text>
          <Text style={styles.bodyCenter}>One tap puts eHealth AI on your phone like any other app.</Text>
          <View style={styles.benefits}>
            {[
              ['flash-outline', 'Opens instantly from your home screen'],
              ['wifi-outline', 'Works better on slow or patchy internet'],
              ['notifications-outline', 'Visit, delivery and reminder updates'],
              ['shield-checkmark-outline', 'Free, safe — no Play Store needed'],
            ].map(([icon, t]) => (
              <View key={t} style={styles.benefit}>
                <Ionicons name={icon} size={20} color={med.primary} />
                <Text style={styles.benefitText}>{t}</Text>
              </View>
            ))}
          </View>
          <TouchableOpacity style={styles.primaryBtn} onPress={doInstall} disabled={busy} accessibilityLabel="Install eHealth AI">
            {busy ? <ActivityIndicator color="#fff" /> : <Ionicons name="download-outline" size={22} color="#fff" />}
            <Text style={styles.primaryBtnText}>Install app</Text>
          </TouchableOpacity>
          <Text style={styles.small}>Takes a few seconds. Then open eHealth AI from your home screen.</Text>
        </>
      );
    } else if (!pwa.waitedForPrompt && !pwa.declined) {
      body = (
        <>
          <Text style={styles.titleBig}>Install eHealth AI</Text>
          <Text style={styles.bodyCenter}>Getting the app ready for your phone…</Text>
          <View style={[styles.primaryBtn, styles.btnOff]}>
            <ActivityIndicator color="#fff" />
            <Text style={styles.primaryBtnText}>Preparing install</Text>
          </View>
        </>
      );
    } else if (pwa.apk) {
      // The one-tap install didn't happen (browser can't, or it was cancelled): offer the Android app file.
      const list = ANDROID_STEPS[d.browser];
      body = (
        <>
          <Text style={styles.titleBig}>Get the eHealth AI app</Text>
          <Text style={styles.bodyCenter}>
            {pwa.declined
              ? 'No problem — you can install the eHealth AI app for Android instead.'
              : `${d.browserName} couldn’t install the app directly. Download the eHealth AI app for Android instead:`}
          </Text>
          {apkOption('primary')}
          {list ? (
            <>
              <Text style={[styles.small, { marginTop: 6 }]}>Or add it from the {d.browserName} menu:</Text>
              {steps(list)}
            </>
          ) : null}
          <Text style={styles.small}>Already installed? Open eHealth AI from your home screen or apps list.</Text>
          <TouchableOpacity style={styles.linkBtn} onPress={pwa.continueInBrowser}>
            <Text style={styles.linkBtnText}>Continue in the browser this time</Text>
          </TouchableOpacity>
        </>
      );
    } else {
      const list = ANDROID_STEPS[d.browser];
      body = (
        <>
          <Text style={styles.titleBig}>{pwa.declined ? 'Install it any time' : 'Install eHealth AI'}</Text>
          <Text style={styles.bodyCenter}>
            {pwa.declined
              ? 'You can still add eHealth AI to your home screen from the browser menu:'
              : `Add eHealth AI to your home screen from the ${d.browserName} menu:`}
          </Text>
          {list ? (
            steps(list)
          ) : (
            <>
              <Text style={styles.bodyCenter}>{d.browserName} can’t install apps. Open this page in Chrome to install with one tap.</Text>
              <TouchableOpacity style={styles.primaryBtn} onPress={() => (window.location.href = chromeIntentUrl())}>
                <MaterialCommunityIcons name="google-chrome" size={22} color="#fff" />
                <Text style={styles.primaryBtnText}>Open in Chrome</Text>
              </TouchableOpacity>
            </>
          )}
          <Text style={styles.small}>Already installed? Open eHealth AI from your home screen or apps list.</Text>
          <TouchableOpacity style={styles.linkBtn} onPress={pwa.continueInBrowser}>
            <Text style={styles.linkBtnText}>Continue in the browser this time</Text>
          </TouchableOpacity>
        </>
      );
    }
    return (
      <Modal visible animationType="fade" onRequestClose={() => {}}>
        <View style={styles.fullScreen}>
          <ScrollView contentContainerStyle={styles.fullInner}>
            {!pwa.justInstalled && (
              <View style={styles.bigIcon}>
                <MaterialCommunityIcons name="medical-bag" size={44} color={med.primary} />
              </View>
            )}
            {body}
            {deviceLine}
            <TouchableOpacity onPress={() => Linking.openURL('tel:112')} style={styles.emergency}>
              <Ionicons name="call" size={14} color="#ef4444" />
              <Text style={styles.emergencyText}>Emergency? Call 112 now — you don’t need the app.</Text>
            </TouchableOpacity>
          </ScrollView>
        </View>
      </Modal>
    );
  }

  // ---------- Installed before, opened in the browser ----------
  if (pwa.mode === 'open-app') {
    return (
      <Modal visible transparent animationType="slide" onRequestClose={() => pwa.dismiss(48)}>
        <Pressable style={styles.overlay} onPress={() => pwa.dismiss(48)}>
          <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.title}>Open eHealth AI from your home screen</Text>
            <Text style={styles.body}>
              eHealth AI is already installed on this {d.isMobile ? 'phone' : 'device'}. Open it from your home screen
              {d.isMobile ? ' or apps list' : ''} for the best experience.
            </Text>
            <TouchableOpacity style={styles.primaryBtn} onPress={() => pwa.dismiss(48)}>
              <Text style={styles.primaryBtnText}>Got it</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.linkBtn} onPress={pwa.continueInBrowser}>
              <Text style={styles.linkBtnText}>Continue in browser</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
      </Modal>
    );
  }

  // ---------- iPhone / iPad / computers: instructions sheet ----------
  let title = 'Install eHealth AI';
  let content;
  let doneLabel = 'Done — I added it';
  const iphoneSafari = d.os === 'ios' && d.browser === 'safari' && !d.inApp;

  if (d.isAppleMobile && d.inApp) {
    title = 'Open in Safari to install';
    content = (
      <>
        <Text style={styles.body}>
          You opened this link inside {d.inApp}. To add eHealth AI to your home screen, open it in Safari first.
        </Text>
        {steps(['Tap ••• or the compass icon (usually top or bottom right)', 'Tap “Open in Safari” (or “Open in browser”)', 'Follow the steps that appear in Safari'], ['ellipsis-horizontal', 'compass-outline'])}
        {copyButton}
        <Text style={styles.small}>Or copy the link and paste it into Safari’s address bar.</Text>
      </>
    );
    doneLabel = 'OK';
  } else if (d.isAppleMobile && d.browser === 'safari') {
    content = (
      <>
        <Text style={styles.body}>Add eHealth AI to your home screen — it opens full screen like an app. It takes 10 seconds:</Text>
        {steps(
          [
            d.os === 'ipados'
              ? 'Tap the Share button at the top right of Safari'
              : 'Tap the Share button at the bottom of Safari (if you don’t see it, tap ••• first)',
            'Scroll down and tap “Add to Home Screen”',
            'Tap “Add” at the top right',
            'Open eHealth AI from your home screen',
          ],
          ['share-outline', 'add-circle-outline', null, 'apps-outline']
        )}
      </>
    );
  } else if (d.isAppleMobile) {
    content = (
      <>
        <Text style={styles.body}>Add eHealth AI to your home screen from {d.browserName}:</Text>
        {steps(
          [
            d.browser === 'firefox'
              ? 'Tap ≡ (bottom right), then “Share”'
              : 'Tap the Share button in the address bar (top right)',
            'Tap “Add to Home Screen”',
            'Tap “Add”',
          ],
          ['share-outline', 'add-circle-outline']
        )}
        <Text style={styles.small}>Don’t see “Add to Home Screen”? Your iOS may be older — open this page in Safari instead.</Text>
        {copyButton}
      </>
    );
  } else if (pwa.canInstall) {
    content = (
      <>
        <Text style={styles.body}>Install eHealth AI on this {d.isMobile ? 'phone' : 'computer'} for quick access in its own window.</Text>
        <TouchableOpacity style={styles.primaryBtn} onPress={doInstall} disabled={busy}>
          {busy ? <ActivityIndicator color="#fff" /> : <Ionicons name="download-outline" size={20} color="#fff" />}
          <Text style={styles.primaryBtnText}>Install app</Text>
        </TouchableOpacity>
      </>
    );
    doneLabel = null;
  } else {
    const desktop = {
      chrome: ['Click the install icon at the right of the address bar', 'Or open the ⋮ menu → “Cast, save and share” → “Install page as app”'],
      edge: ['Click the install icon at the right of the address bar', 'Or open the ··· menu → “Apps” → “Install this site as an app”'],
      safari: ['In the menu bar, click File → “Add to Dock”', 'Click “Add”'],
      firefox: ['Firefox can’t install web apps. Open this page in Chrome or Edge to install it', 'Or bookmark it with Ctrl+D (⌘D on Mac)'],
    }[d.browser] || ['Open this page in Chrome or Edge', 'Click the install icon in the address bar'];
    content = (
      <>
        <Text style={styles.body}>Use eHealth AI in its own window, like a normal program:</Text>
        {steps(desktop)}
      </>
    );
  }

  return (
    <Modal visible transparent animationType="slide" onRequestClose={() => pwa.dismiss(24)}>
      <Pressable style={styles.overlay} onPress={() => pwa.dismiss(24)}>
        <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
          <View style={styles.headRow}>
            <View style={styles.iconWrap}>
              <MaterialCommunityIcons name="medical-bag" size={28} color={med.primary} />
            </View>
            <Text style={[styles.title, { flex: 1 }]}>{title}</Text>
          </View>
          {content}
          {deviceLine}
          {doneLabel ? (
            <TouchableOpacity style={styles.primaryBtn} onPress={() => pwa.dismiss(24 * 30)}>
              <Text style={styles.primaryBtnText}>{doneLabel}</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity style={styles.linkBtn} onPress={() => pwa.dismiss(d.isMobile ? 72 : 24 * 7)}>
            <Text style={styles.linkBtnText}>Not now</Text>
          </TouchableOpacity>
          {iphoneSafari ? <BouncingArrow color={med.primary} /> : null}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const createStyles = (med) =>
  StyleSheet.create({
    fullScreen: { flex: 1, backgroundColor: med.bg },
    fullInner: { flexGrow: 1, justifyContent: 'center', padding: 28, maxWidth: 460, width: '100%', alignSelf: 'center' },
    bigIcon: {
      width: 88,
      height: 88,
      borderRadius: 24,
      backgroundColor: 'rgba(59,130,246,0.14)',
      alignItems: 'center',
      justifyContent: 'center',
      alignSelf: 'center',
      marginBottom: 20,
    },
    titleBig: { fontSize: 26, fontWeight: '800', color: med.text, textAlign: 'center', marginBottom: 10 },
    bodyCenter: { fontSize: 15.5, lineHeight: 23, color: med.textMuted, textAlign: 'center', marginBottom: 18 },
    benefits: {
      backgroundColor: med.card,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: med.cardBorder,
      padding: 16,
      gap: 12,
      marginBottom: 22,
    },
    benefit: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    benefitText: { flex: 1, color: med.text, fontSize: 14.5 },
    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
    sheet: {
      backgroundColor: med.bgElevated,
      borderTopLeftRadius: 24,
      borderTopRightRadius: 24,
      paddingHorizontal: 22,
      paddingTop: 20,
      paddingBottom: 18,
      borderTopWidth: 1,
      borderColor: med.cardBorder,
      maxWidth: 560,
      width: '100%',
      alignSelf: 'center',
    },
    headRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 12 },
    iconWrap: {
      width: 48,
      height: 48,
      borderRadius: 14,
      backgroundColor: 'rgba(59,130,246,0.15)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    title: { fontSize: 20, fontWeight: '700', color: med.text },
    body: { fontSize: 15, lineHeight: 22, color: med.textMuted, marginBottom: 12 },
    steps: { gap: 10, marginBottom: 14 },
    step: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      backgroundColor: med.surface || med.card,
      borderWidth: 1,
      borderColor: med.cardBorder,
      borderRadius: 12,
      padding: 12,
    },
    stepNum: { width: 26, height: 26, borderRadius: 13, backgroundColor: med.primary, alignItems: 'center', justifyContent: 'center' },
    stepNumText: { color: '#fff', fontWeight: '800', fontSize: 13 },
    stepText: { flex: 1, color: med.text, fontSize: 14.5, lineHeight: 20 },
    deviceRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 8, marginBottom: 10 },
    deviceText: { color: med.textMuted, fontSize: 12.5, textAlign: 'center', flexShrink: 1 },
    small: { color: med.textMuted, fontSize: 12.5, lineHeight: 18, textAlign: 'center', marginBottom: 12 },
    primaryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 10,
      backgroundColor: med.primary,
      paddingVertical: 17,
      borderRadius: 14,
      marginBottom: 12,
    },
    btnOff: { opacity: 0.6 },
    primaryBtnText: { color: '#fff', fontSize: 17, fontWeight: '800' },
    outlineBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      borderWidth: 1.5,
      borderColor: med.primary,
      paddingVertical: 12,
      borderRadius: 12,
      marginBottom: 10,
    },
    outlineBtnText: { color: med.primary, fontSize: 15, fontWeight: '700' },
    linkBtn: { paddingVertical: 12, alignItems: 'center' },
    linkBtnText: { color: med.textMuted, fontSize: 14.5, fontWeight: '500', textDecorationLine: 'underline' },
    apkBox: { borderRadius: 14, padding: 12, marginBottom: 8, backgroundColor: med.card, borderWidth: 1, borderColor: med.cardBorder },
    apkBoxOn: { borderColor: med.primary },
    apkBoxTitle: { color: med.text, fontWeight: '700', fontSize: 14, marginBottom: 8 },
    emergency: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 6, paddingVertical: 8, outlineStyle: 'none' },
    emergencyText: { color: '#ef4444', fontSize: 12.5, fontWeight: '600' },
  });
