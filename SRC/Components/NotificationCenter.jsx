import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../Context/AuthContext';
import { useMedTheme } from '../hooks/useMedTheme';
import { navigateTo } from '../Navigations/navigationRef';
import { chime, installAudioUnlock, startRing, stopRing } from '../services/alertSound';
import { acknowledgeNotification, fetchNotifications, markNotificationRead } from '../services/notificationsApi';
import { markLocalRead, setNotificationState } from '../services/notificationStore';
import { enablePush, openAppNotificationSettings, pushPermission, pushSupport } from '../services/pushRegistration';

/**
 * In-app alerts for the signed-in person (website, installed web app, Android app):
 *  - New home visit for a health professional: full-screen alert that RINGS (eHealth ring) for up to
 *    60 seconds, until they tap "View visit". Opening it stops the ringing on all their devices.
 *  - Everything else (visit updates, medicine reminders, health alerts): one eHealth chime + a banner.
 * New alerts are checked every few seconds while the app is open, and straight away when a push
 * message arrives. Also asks to turn on push alerts, so they arrive when the app is closed.
 */
const RING_MS = 60000;
const PROMPT_LATER_KEY = '@push_prompt_later';

const KIND_ICON = {
  assignment: 'medical-bag',
  visit: 'home-heart',
  reminder: 'pill',
  broadcast: 'bullhorn-outline',
  general: 'bell-outline',
};

function seenKey(userId) {
  return `@notif_seen_${userId}`;
}

function readLS(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLS(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

export default function NotificationCenter() {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  return <NotificationCenterWeb />;
}

function NotificationCenterWeb() {
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const { user, isAuthenticated } = useAuth();
  const userId = isAuthenticated ? user?.id : null;
  const isProvider = user?.role === 'provider' || user?.role === 'doctor';

  const [ringing, setRinging] = useState(null); // { item, sounding }
  const [banner, setBanner] = useState(null); // { item, more }
  const [prompt, setPrompt] = useState(null); // 'web' | 'app-off'
  const seen = useRef(null);
  const firstCheck = useRef(true);
  const clockOffset = useRef(0);
  const visibleSince = useRef(Date.now());
  const busy = useRef(false);
  const ringingRef = useRef(null);
  const bannerTimer = useRef(null);
  const pulse = useRef(new Animated.Value(0)).current;

  ringingRef.current = ringing;

  useEffect(() => {
    installAudioUnlock();
  }, []);

  const closeRing = useCallback(() => {
    stopRing();
    setRinging(null);
  }, []);

  /** Open an alert: stop ringing, tell the server, go to its screen. */
  const openItem = useCallback(
    (item) => {
      if (!item) return;
      const r = ringingRef.current;
      if (r && r.item.id === item.id) closeRing();
      setBanner((b) => (b && b.item.id === item.id ? null : b));
      markLocalRead([item.id]);
      const done = item.ring || item.kind === 'assignment' ? acknowledgeNotification(item.id) : markNotificationRead(item.id);
      done.catch(() => {});
      try {
        window.EhNative?.stopRinging?.();
      } catch {
        /* ignore */
      }
      if (item.screen) navigateTo(item.screen);
      window.dispatchEvent(new CustomEvent('eh-notification-opened', { detail: item }));
    },
    [closeRing]
  );

  const showRing = useCallback(
    async (item, { sound }) => {
      const age = Date.now() + clockOffset.current - Date.parse(item.createdAt);
      const left = RING_MS - Math.max(0, age);
      if (left <= 0) return;
      setBanner(null);
      setRinging({ item, sounding: sound });
      if (sound) {
        const played = await startRing(left);
        setRinging((r) => (r && r.item.id === item.id ? { ...r, sounding: played, blocked: !played } : r));
        setTimeout(() => setRinging((r) => (r && r.item.id === item.id ? { ...r, sounding: false, ended: true } : r)), left);
      } else {
        // Opened the app because of this alert: it has been seen, so stop it ringing elsewhere.
        acknowledgeNotification(item.id).catch(() => {});
        setRinging({ item, sounding: false, ended: true });
      }
    },
    []
  );

  const showBanner = useCallback((items) => {
    const [item, ...rest] = items;
    chime();
    setBanner({ item, more: rest.length });
    if (bannerTimer.current) clearTimeout(bannerTimer.current);
    bannerTimer.current = setTimeout(() => setBanner(null), 8000);
  }, []);

  const check = useCallback(async () => {
    if (!userId || busy.current) return;
    busy.current = true;
    try {
      const data = await fetchNotifications();
      const items = data.items || [];
      if (data.serverTime) clockOffset.current = Date.parse(data.serverTime) - Date.now();
      setNotificationState({ items, unread: data.unread || 0, loaded: true });

      // Ring out loud only if the app was already on screen when the alert came. Opening the app
      // because of the alert counts as having seen it: show it quietly (the phone already rang).
      const live =
        !firstCheck.current && document.visibilityState === 'visible' && Date.now() - visibleSince.current > 2500;
      firstCheck.current = false;
      const last = seen.current ?? readLS(seenKey(userId));
      const newest = items.reduce((m, i) => (i.createdAt > m ? i.createdAt : m), last || '');
      if (newest) {
        seen.current = newest;
        writeLS(seenKey(userId), newest);
      }

      // Stop ringing if it was opened on another device.
      const r = ringingRef.current;
      if (r) {
        const cur = items.find((i) => i.id === r.item.id);
        if (cur?.ackedAt && r.sounding) closeRing();
      }

      const fresh = items.filter((i) => !last || i.createdAt > last);
      const nowMs = Date.now() + clockOffset.current;
      const ring = fresh.find((i) => i.ring && !i.ackedAt && nowMs - Date.parse(i.createdAt) < RING_MS);
      // First visit on this device: don't sound old alerts.
      const others = last ? fresh.filter((i) => !i.ring && !i.readAt) : [];
      if (ring && !ringingRef.current) await showRing(ring, { sound: live });
      else if (others.length && live) showBanner(others);
      if (fresh.length) window.dispatchEvent(new CustomEvent('eh-notification', { detail: fresh }));
    } catch {
      /* offline: try again later */
    } finally {
      busy.current = false;
    }
  }, [userId, closeRing, showRing, showBanner]);

  // Regular checks while the app is open.
  useEffect(() => {
    if (!userId) {
      seen.current = null;
      firstCheck.current = true;
      closeRing();
      setBanner(null);
      setNotificationState({ items: [], unread: 0, loaded: false });
      return undefined;
    }
    check();
    const every = isProvider ? 10000 : 20000;
    const iv = setInterval(() => document.visibilityState !== 'hidden' && check(), every);
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      visibleSince.current = Date.now();
      check();
    };
    const onCheck = () => check();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onCheck);
    window.addEventListener('eh-notifications-check', onCheck);
    return () => {
      clearInterval(iv);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onCheck);
      window.removeEventListener('eh-notifications-check', onCheck);
    };
  }, [userId, isProvider, check, closeRing]);

  // Push messages while the app is open (service worker / Android app), and taps on notifications.
  useEffect(() => {
    if (!userId) return undefined;
    const onPush = (payload) => {
      if (!payload) return;
      if (payload.type === 'cancel') {
        const r = ringingRef.current;
        if (r && r.item.id === payload.id) closeRing();
        return;
      }
      check();
    };
    const onOpen = (d) => d?.id && openItem({ id: d.id, screen: d.screen, ring: d.ring === true || d.ring === 'true', kind: d.kind });
    const onSw = (e) => {
      if (e.data?.type === 'eh-push') onPush(e.data.payload);
      if (e.data?.type === 'eh-open') onOpen(e.data);
    };
    const onNativePush = (e) => onPush(e.detail);
    const onNativeOpen = (e) => onOpen(e.detail);
    navigator.serviceWorker?.addEventListener?.('message', onSw);
    window.addEventListener('eh-push', onNativePush);
    window.addEventListener('eh-open', onNativeOpen);

    // Opened from a notification: /?notif=<id>&screen=<Screen>
    const qs = new URLSearchParams(window.location.search);
    const id = qs.get('notif');
    if (id) {
      const screen = qs.get('screen');
      setTimeout(() => onOpen({ id, screen, kind: qs.get('kind') || '', ring: qs.get('ring') === '1' }), 600);
      ['notif', 'screen', 'kind', 'ring'].forEach((k) => qs.delete(k));
      const rest = qs.toString();
      window.history.replaceState(window.history.state, '', window.location.pathname + (rest ? `?${rest}` : '') + window.location.hash);
    }
    return () => {
      navigator.serviceWorker?.removeEventListener?.('message', onSw);
      window.removeEventListener('eh-push', onNativePush);
      window.removeEventListener('eh-open', onNativeOpen);
    };
  }, [userId, check, closeRing, openItem]);

  // Push alerts for when the app is closed.
  useEffect(() => {
    if (!userId) {
      setPrompt(null);
      return undefined;
    }
    const support = pushSupport();
    if (support === 'none') return undefined;
    const t = setTimeout(async () => {
      if (support === 'app') {
        await enablePush();
        if (pushPermission() === 'denied' && isProvider) setPrompt('app-off');
        return;
      }
      const perm = pushPermission();
      if (perm === 'granted') {
        enablePush();
        return;
      }
      if (perm === 'default') {
        const later = Number(readLS(PROMPT_LATER_KEY) || 0);
        if (Date.now() - later > (isProvider ? 4 : 72) * 3600 * 1000) setPrompt('web');
      }
    }, 3500);
    return () => clearTimeout(t);
  }, [userId, isProvider]);

  // Gentle pulse on the ringing icon.
  useEffect(() => {
    if (!ringing?.sounding) return undefined;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 500, useNativeDriver: false }),
        Animated.timing(pulse, { toValue: 0, duration: 500, useNativeDriver: false }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [ringing?.sounding, pulse]);

  if (!userId) return null;

  const turnOn = async () => {
    setPrompt(null);
    await enablePush({ ask: true });
  };
  const notNow = () => {
    writeLS(PROMPT_LATER_KEY, String(Date.now()));
    setPrompt(null);
  };

  return (
    <>
      {ringing ? (
        <View style={styles.ringBackdrop} accessibilityRole="alert" accessibilityLiveRegion="assertive">
          <View style={styles.ringCard}>
            <Animated.View
              style={[
                styles.ringIcon,
                { transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.12] }) }] },
              ]}
            >
              <MaterialCommunityIcons name="bell-ring" size={44} color="#fff" />
            </Animated.View>
            <Text style={styles.ringTitle}>{ringing.item.title}</Text>
            <Text style={styles.ringBody}>{ringing.item.body}</Text>
            {ringing.blocked ? (
              <Text style={styles.ringNote}>Sound is blocked in this browser until you tap the page once.</Text>
            ) : null}
            <Pressable style={styles.ringBtn} onPress={() => openItem(ringing.item)} accessibilityRole="button">
              <MaterialCommunityIcons name="clipboard-text-outline" size={20} color="#fff" />
              <Text style={styles.ringBtnText}>{ringing.item.kind === 'video_call' ? 'Open video call' : 'View visit'}</Text>
            </Pressable>
            {ringing.ended || ringing.blocked ? (
              <Pressable style={styles.ringLater} onPress={closeRing} accessibilityRole="button">
                <Text style={styles.ringLaterText}>Close</Text>
              </Pressable>
            ) : (
              <Text style={styles.ringHint}>Ringing until you open it (up to 1 minute)</Text>
            )}
          </View>
        </View>
      ) : null}

      {banner && !ringing ? (
        <View style={styles.bannerWrap} pointerEvents="box-none">
          <Pressable style={styles.banner} onPress={() => openItem(banner.item)} accessibilityRole="alert">
            <View style={styles.bannerIcon}>
              <MaterialCommunityIcons name={KIND_ICON[banner.item.kind] || 'bell-outline'} size={22} color="#fff" />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.bannerTitle} numberOfLines={1}>
                {banner.item.title}
              </Text>
              <Text style={styles.bannerBody} numberOfLines={2}>
                {banner.item.body}
              </Text>
              {banner.more ? <Text style={styles.bannerMore}>+{banner.more} more</Text> : null}
            </View>
            <Pressable onPress={() => setBanner(null)} hitSlop={10} accessibilityLabel="Dismiss">
              <Ionicons name="close" size={20} color={med.textMuted} />
            </Pressable>
          </Pressable>
        </View>
      ) : null}

      {prompt && !ringing && !banner ? (
        <View style={styles.bannerWrap} pointerEvents="box-none">
          <View style={[styles.banner, styles.promptCard]}>
            <View style={styles.bannerIcon}>
              <MaterialCommunityIcons name="bell-badge-outline" size={22} color="#fff" />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.bannerTitle}>
                {prompt === 'app-off' ? 'Notifications are off' : 'Turn on alerts'}
              </Text>
              <Text style={styles.bannerBody}>
                {prompt === 'app-off'
                  ? 'Turn on notifications for eHealth AI so you never miss a home visit.'
                  : isProvider
                    ? 'Get a ringing alert when a home visit is assigned to you, even when eHealth AI is closed.'
                    : 'Get visit updates and medicine reminders, even when eHealth AI is closed.'}
              </Text>
              <View style={styles.promptActions}>
                <Pressable
                  style={styles.promptBtn}
                  onPress={prompt === 'app-off' ? () => { setPrompt(null); openAppNotificationSettings(); } : turnOn}
                  accessibilityRole="button"
                >
                  <Text style={styles.promptBtnText}>{prompt === 'app-off' ? 'Open settings' : 'Turn on'}</Text>
                </Pressable>
                <Pressable style={styles.promptLater} onPress={notNow} accessibilityRole="button">
                  <Text style={styles.promptLaterText}>Not now</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </View>
      ) : null}
    </>
  );
}

function createStyles(med) {
  return StyleSheet.create({
    ringBackdrop: {
      position: 'fixed',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      zIndex: 10000,
      padding: 20,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(3,8,20,0.82)',
    },
    ringCard: {
      width: '100%',
      maxWidth: 420,
      borderRadius: 24,
      padding: 24,
      alignItems: 'center',
      backgroundColor: med.surface || med.card,
      borderWidth: 1,
      borderColor: med.cardBorder,
    },
    ringIcon: {
      width: 88,
      height: 88,
      borderRadius: 44,
      backgroundColor: med.primary,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 16,
    },
    ringTitle: { fontSize: 21, fontWeight: '800', color: med.text, textAlign: 'center' },
    ringBody: { fontSize: 15, color: med.textMuted || med.text, textAlign: 'center', marginTop: 8, lineHeight: 21 },
    ringNote: { fontSize: 13, color: '#f59e0b', textAlign: 'center', marginTop: 10 },
    ringBtn: {
      marginTop: 20,
      width: '100%',
      flexDirection: 'row',
      gap: 8,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 15,
      borderRadius: 14,
      backgroundColor: med.primary,
    },
    ringBtnText: { color: '#fff', fontSize: 17, fontWeight: '700' },
    ringHint: { marginTop: 12, fontSize: 12.5, color: med.textMuted || med.text },
    ringLater: { marginTop: 10, paddingVertical: 10, paddingHorizontal: 24 },
    ringLaterText: { color: med.text, fontSize: 15, fontWeight: '600' },
    bannerWrap: { position: 'fixed', top: 0, left: 0, right: 0, zIndex: 9997, padding: 10, alignItems: 'center' },
    banner: {
      width: '100%',
      maxWidth: 480,
      flexDirection: 'row',
      gap: 12,
      alignItems: 'center',
      padding: 12,
      borderRadius: 16,
      backgroundColor: med.surface || med.card,
      borderWidth: 1,
      borderColor: med.cardBorder,
      shadowColor: '#000',
      shadowOpacity: 0.25,
      shadowRadius: 14,
      shadowOffset: { width: 0, height: 6 },
    },
    promptCard: { alignItems: 'flex-start' },
    bannerIcon: {
      width: 40,
      height: 40,
      borderRadius: 12,
      backgroundColor: med.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    bannerTitle: { fontSize: 15, fontWeight: '700', color: med.text },
    bannerBody: { fontSize: 13.5, color: med.textMuted || med.text, marginTop: 2, lineHeight: 19 },
    bannerMore: { fontSize: 12, color: med.primary, marginTop: 3, fontWeight: '600' },
    promptActions: { flexDirection: 'row', gap: 10, marginTop: 10 },
    promptBtn: { paddingVertical: 9, paddingHorizontal: 18, borderRadius: 10, backgroundColor: med.primary },
    promptBtnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
    promptLater: { paddingVertical: 9, paddingHorizontal: 12 },
    promptLaterText: { color: med.text, fontWeight: '600', fontSize: 14 },
  });
}
