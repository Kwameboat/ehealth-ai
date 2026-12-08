import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { getDeviceInfo, getDeviceInfoDetailed, isStandalone } from '../utils/deviceInfo';

const PWA_INSTALLED_KEY = '@pwa_user_installed';
const PWA_DISMISS_KEY = '@pwa_install_dismissed_until';
// Android: "continue in browser" lasts for this visit only, so the install screen comes back next time.
const ANDROID_SKIP_KEY = 'eh_install_skip_session';
// How long to wait for the browser's install offer before showing manual steps.
const PROMPT_WAIT_MS = 6000;

function sessionSkip() {
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(ANDROID_SKIP_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Install flow for the web app:
 *  - Android: a full-screen install page with one "Install" button (the browser's own install offer).
 *    Shown on every visit in the browser until the app is installed.
 *  - iPhone / iPad: step-by-step "Add to Home Screen" instructions for the browser in use.
 *  - Computers: an install button where the browser supports it, otherwise short instructions.
 * In-app browsers (WhatsApp, Facebook, Instagram…) can't install, so they are sent to Chrome / Safari.
 */
export function usePwaInstall() {
  const promptRef = useRef(null);
  const [state, setState] = useState(() => ({
    isWeb: Platform.OS === 'web',
    device: Platform.OS === 'web' ? getDeviceInfo() : null,
    isStandalone: false,
    wasInstalled: false,
    canInstall: false,
    waitedForPrompt: false,
    declined: false,
    justInstalled: false,
    /** The Android app (APK) offered when the one-tap install isn't possible. */
    apk: null,
    visible: false,
    /** 'android' (full screen, forced) | 'sheet' (dismissable) | 'open-app' */
    mode: 'sheet',
  }));

  const isDismissed = useCallback(async () => {
    const until = await AsyncStorage.getItem(PWA_DISMISS_KEY);
    return !!until && Date.now() < Number(until);
  }, []);

  const dismiss = useCallback(async (hours = 24) => {
    await AsyncStorage.setItem(PWA_DISMISS_KEY, String(Date.now() + hours * 3600 * 1000));
    setState((s) => ({ ...s, visible: false }));
  }, []);

  /** Android: use the web version for this visit only. */
  const continueInBrowser = useCallback(async () => {
    if (state.device?.os === 'android') {
      try {
        sessionStorage.setItem(ANDROID_SKIP_KEY, '1');
      } catch {
        /* ignore */
      }
      setState((s) => ({ ...s, visible: false }));
      return;
    }
    await dismiss(12);
  }, [dismiss, state.device?.os]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return undefined;
    let cancelled = false;
    let waitTimer = null;

    const takePrompt = () => {
      if (window.__ehInstallPrompt) {
        promptRef.current = window.__ehInstallPrompt;
        setState((s) => ({ ...s, canInstall: true }));
      }
    };

    const onBeforeInstall = (event) => {
      event.preventDefault();
      window.__ehInstallPrompt = event;
      takePrompt();
    };

    const onInstalled = async () => {
      await AsyncStorage.setItem(PWA_INSTALLED_KEY, 'true');
      promptRef.current = null;
      window.__ehInstallPrompt = null;
      setState((s) => ({ ...s, canInstall: false, wasInstalled: true, justInstalled: true }));
    };

    (async () => {
      const device = await getDeviceInfoDetailed();
      const standalone = isStandalone();
      if (cancelled) return;
      if (standalone) {
        await AsyncStorage.setItem(PWA_INSTALLED_KEY, 'true');
        setState((s) => ({ ...s, device, isStandalone: true, wasInstalled: true, visible: false }));
        return;
      }
      const wasInstalled = (await AsyncStorage.getItem(PWA_INSTALLED_KEY)) === 'true';
      takePrompt();
      setState((s) => ({ ...s, device, wasInstalled }));

      if (device.os === 'android') {
        fetch('/android-app.json', { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .then((apk) => {
            if (!cancelled && apk?.available) setState((s) => ({ ...s, apk: { ...apk, url: apk.url || '/download/android' } }));
          })
          .catch(() => {});
        // Android: one-tap install screen on every browser visit until installed.
        if (sessionSkip()) return;
        if (wasInstalled) {
          if (!(await isDismissed())) setState((s) => ({ ...s, mode: 'open-app', visible: true }));
          return;
        }
        setState((s) => ({ ...s, mode: 'android', visible: true }));
        waitTimer = setTimeout(() => setState((s) => ({ ...s, waitedForPrompt: true })), PROMPT_WAIT_MS);
        return;
      }

      if (await isDismissed()) return;
      if (wasInstalled) {
        setState((s) => ({ ...s, mode: 'open-app', visible: true }));
        return;
      }
      // iPhone, iPad and computers: a dismissable sheet with the right steps, after a short pause.
      waitTimer = setTimeout(() => {
        if (!cancelled) setState((s) => ({ ...s, mode: 'sheet', visible: true, waitedForPrompt: true }));
      }, device.isAppleMobile ? 2000 : 4000);
    })();

    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('eh-install-ready', takePrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      cancelled = true;
      if (waitTimer) clearTimeout(waitTimer);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('eh-install-ready', takePrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, [isDismissed]);

  /** Shows the browser's own install dialog. Each offer can only be used once. */
  const install = useCallback(async () => {
    const prompt = promptRef.current || (typeof window !== 'undefined' ? window.__ehInstallPrompt : null);
    if (!prompt) return false;
    promptRef.current = null;
    if (typeof window !== 'undefined') window.__ehInstallPrompt = null;
    try {
      await prompt.prompt();
      const { outcome } = await prompt.userChoice;
      if (outcome === 'accepted') {
        await AsyncStorage.setItem(PWA_INSTALLED_KEY, 'true');
        setState((s) => ({ ...s, canInstall: false, wasInstalled: true, justInstalled: true }));
        return true;
      }
    } catch {
      /* fall through */
    }
    setState((s) => ({ ...s, canInstall: false, declined: true }));
    return false;
  }, []);

  return { ...state, install, dismiss, continueInBrowser };
}
