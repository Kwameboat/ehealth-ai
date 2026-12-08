/**
 * Signs this device up for push alerts, so notifications arrive even when eHealth AI is closed.
 *  - Android app: Firebase (through window.EhNative); the app plays the eHealth sounds itself.
 *  - Browsers / installed web app: Web Push through the service worker (public/sw.js).
 */
import { Platform } from 'react-native';
import { deviceLabel } from '../utils/deviceInfo';
import { fetchPushConfig, forgetPushDevice, registerPushDevice } from './notificationsApi';

const ENDPOINT_KEY = '@push_endpoint';
const FCM_KEY = '@push_fcm_token';

function store(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

function read(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

async function label() {
  try {
    return String((await deviceLabel()) || '');
  } catch {
    return '';
  }
}

export function inAndroidApp() {
  return Platform.OS === 'web' && typeof window !== 'undefined' && !!window.EhNative?.pushSetup;
}

/** 'app' | 'web' | 'none' */
export function pushSupport() {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return 'none';
  if (inAndroidApp()) return 'app';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'none';
  return 'web';
}

/** 'granted' | 'denied' | 'default' | 'unsupported' */
export function pushPermission() {
  const s = pushSupport();
  if (s === 'app') {
    try {
      return window.EhNative.notificationsEnabled?.() === false ? 'denied' : 'granted';
    } catch {
      return 'granted';
    }
  }
  if (s === 'web') return Notification.permission;
  return 'unsupported';
}

function keyBytes(base64) {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function sameKey(buffer, base64) {
  if (!buffer) return true;
  const a = new Uint8Array(buffer);
  const b = keyBytes(base64);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

async function enableWebPush(ask) {
  if (Notification.permission === 'default') {
    if (!ask) return false;
    const p = await Notification.requestPermission();
    if (p !== 'granted') return false;
  }
  if (Notification.permission !== 'granted') return false;
  const cfg = await fetchPushConfig();
  if (!cfg?.vapidPublicKey) return false;
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options?.applicationServerKey, cfg.vapidPublicKey)) {
    await sub.unsubscribe().catch(() => {});
    sub = null;
  }
  if (!sub) {
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(cfg.vapidPublicKey) });
  }
  await registerPushDevice('webpush', sub.toJSON(), await label());
  store(ENDPOINT_KEY, sub.endpoint);
  return true;
}

async function enableAppPush() {
  const cfg = await fetchPushConfig();
  if (!cfg?.fcm) return false; // Firebase not set up on the server yet
  window.__ehPushToken = (token) => {
    if (!token) return;
    store(FCM_KEY, token);
    label()
      .then((l) => registerPushDevice('fcm', token, l))
      .catch(() => {});
  };
  window.EhNative.pushSetup(JSON.stringify(cfg.fcm));
  return true;
}

/**
 * Turn on push alerts for this device. `ask`: may show the browser's permission question
 * (only call with ask=true right after the person tapped a button).
 */
export async function enablePush({ ask = false } = {}) {
  try {
    const s = pushSupport();
    if (s === 'app') return await enableAppPush();
    if (s === 'web') return await enableWebPush(ask);
  } catch (err) {
    console.warn('Push sign-up failed:', err?.message || err);
  }
  return false;
}

/** On sign-out: stop sending this person's alerts to this device. */
export async function forgetThisDevice() {
  const tokens = [read(ENDPOINT_KEY), read(FCM_KEY)].filter(Boolean);
  await Promise.allSettled(tokens.map((t) => forgetPushDevice(t)));
  store(ENDPOINT_KEY, null);
  store(FCM_KEY, null);
}

export function openAppNotificationSettings() {
  try {
    window.EhNative?.openNotificationSettings?.();
  } catch {
    /* ignore */
  }
}
