import { Platform } from 'react-native';

/**
 * Works out which phone / computer and browser the app is running on, so we can show the right
 * install steps (one-tap install on Android, Share → Add to Home Screen on iPhone, …) and tell
 * support which device a patient uses.
 */

const BRANDS = [
  [/^SM-|Galaxy|Samsung/i, 'Samsung'],
  [/^Infinix|Infinix/i, 'Infinix'],
  [/^TECNO|Tecno/i, 'Tecno'],
  [/^itel|itel/i, 'itel'],
  [/Redmi|Xiaomi|^M2\d{3}|^2\d{3}[A-Z0-9]{4,}/i, 'Xiaomi'],
  [/Pixel/i, 'Google Pixel'],
  [/Nokia/i, 'Nokia'],
  [/^CPH|OPPO/i, 'OPPO'],
  [/^RMX|realme/i, 'realme'],
  [/^V2\d{3}|vivo/i, 'vivo'],
  [/HUAWEI|^[A-Z]{3}-L\d{2}/i, 'Huawei'],
  [/Moto|motorola|^XT\d/i, 'Motorola'],
  [/OnePlus/i, 'OnePlus'],
  [/^LM-|LG-/i, 'LG'],
];

function brandOf(model) {
  if (!model) return '';
  const hit = BRANDS.find(([re]) => re.test(model));
  return hit ? hit[1] : '';
}

/** In-app browsers (WhatsApp, Facebook, Instagram, TikTok…) cannot install apps. */
function inAppBrowser(ua) {
  if (/FBAN|FBAV|FB_IAB|FBIOS/i.test(ua)) return 'Facebook';
  if (/Instagram/i.test(ua)) return 'Instagram';
  if (/WhatsApp/i.test(ua)) return 'WhatsApp';
  if (/musical_ly|Bytedance|TikTok/i.test(ua)) return 'TikTok';
  if (/Snapchat/i.test(ua)) return 'Snapchat';
  if (/Twitter/i.test(ua)) return 'X (Twitter)';
  if (/Line\//i.test(ua)) return 'LINE';
  if (/Telegram/i.test(ua)) return 'Telegram';
  if (/; wv\)/.test(ua)) return 'an app';
  return '';
}

function browserOf(ua) {
  if (/SamsungBrowser/i.test(ua)) return { key: 'samsung', name: 'Samsung Internet' };
  if (/EdgiOS|EdgA|Edg\//i.test(ua)) return { key: 'edge', name: 'Edge' };
  if (/OPR\/|Opera|OPT\//i.test(ua)) return { key: 'opera', name: 'Opera' };
  if (/FxiOS|Firefox/i.test(ua)) return { key: 'firefox', name: 'Firefox' };
  if (/HuaweiBrowser/i.test(ua)) return { key: 'huawei', name: 'Huawei Browser' };
  if (/MiuiBrowser|XiaoMi/i.test(ua)) return { key: 'miui', name: 'Mi Browser' };
  if (/PHX\//i.test(ua)) return { key: 'phoenix', name: 'Phoenix Browser' };
  if (/CriOS/i.test(ua)) return { key: 'chrome', name: 'Chrome' };
  if (/Chrome\//i.test(ua)) return { key: 'chrome', name: 'Chrome' };
  if (/Safari\//i.test(ua)) return { key: 'safari', name: 'Safari' };
  return { key: 'other', name: 'your browser' };
}

/** Running inside the eHealth AI Android app (android-app/, opens ?source=android-app)? */
export function isAndroidApp() {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return false;
  try {
    // App 1.2+ adds "eHealthAIApp/<version> (vc=<versionCode>)" to its user agent.
    const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
    const m = ua.match(/eHealthAIApp\/[\d.]+ \(vc=(\d+)\)/);
    if (m) {
      sessionStorage.setItem('eh_android_app', '1');
      sessionStorage.setItem('eh_android_app_v', m[1]);
      localStorage.setItem('@pwa_user_installed', 'true');
      return true;
    }
    if (/[?&]source=android-app\b/.test(window.location.search) || /android-app:\/\/gh\.ehealthai\.app/.test(document.referrer || '')) {
      sessionStorage.setItem('eh_android_app', '1');
      localStorage.setItem('@pwa_user_installed', 'true');
      // app_v = the installed app's versionCode (app 1.0.0 didn't send it).
      const v = parseInt(new URLSearchParams(window.location.search).get('app_v'), 10);
      sessionStorage.setItem('eh_android_app_v', String(v > 0 ? v : sessionStorage.getItem('eh_android_app_v') || 1));
    }
    return sessionStorage.getItem('eh_android_app') === '1';
  } catch {
    return false;
  }
}

/** versionCode of the installed Android app, or 0 when not inside it. */
export function androidAppVersion() {
  if (!isAndroidApp()) return 0;
  try {
    return parseInt(sessionStorage.getItem('eh_android_app_v'), 10) || 1;
  } catch {
    return 1;
  }
}

export function isStandalone() {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return false;
  if (isAndroidApp()) return true;
  try {
    if (window.matchMedia('(display-mode: standalone)').matches) return true;
    if (window.matchMedia('(display-mode: fullscreen)').matches) return true;
    if (window.matchMedia('(display-mode: minimal-ui)').matches) return true;
  } catch {
    /* ignore */
  }
  return window.navigator?.standalone === true || /android-app:\/\//.test(document.referrer || '');
}

/** Quick, synchronous detection from the user agent. */
export function getDeviceInfo() {
  if (Platform.OS !== 'web' || typeof navigator === 'undefined') {
    return { os: Platform.OS, osName: Platform.OS === 'ios' ? 'iOS' : 'Android', native: true, label: `${Platform.OS} app` };
  }
  const ua = navigator.userAgent || '';
  const touch = (navigator.maxTouchPoints || 0) > 1;
  let os = 'other';
  let osName = '';
  let osVersion = '';
  let model = '';
  let m;

  if ((m = ua.match(/Android\s*([\d.]+)?;\s*([^;)]*)/i))) {
    os = 'android';
    osName = 'Android';
    osVersion = m[1] || '';
    model = (m[2] || '').replace(/\s*Build\/.*$/i, '').trim();
    if (model === 'K' || /^Linux|^U$|^wv$/i.test(model)) model = '';
  } else if (/iPhone|iPod/i.test(ua)) {
    os = 'ios';
    osName = 'iPhone';
    model = 'iPhone';
    osVersion = ((ua.match(/OS (\d+[_\d]*)/i) || [])[1] || '').replace(/_/g, '.');
  } else if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && touch)) {
    os = 'ipados';
    osName = 'iPad';
    model = 'iPad';
    osVersion = ((ua.match(/OS (\d+[_\d]*)/i) || ua.match(/Version\/([\d.]+)/i) || [])[1] || '').replace(/_/g, '.');
  } else if (/Windows/i.test(ua)) {
    os = 'windows';
    osName = 'Windows';
  } else if (/Macintosh|Mac OS X/i.test(ua)) {
    os = 'mac';
    osName = 'Mac';
  } else if (/CrOS/i.test(ua)) {
    os = 'chromeos';
    osName = 'Chromebook';
  } else if (/Linux/i.test(ua)) {
    os = 'linux';
    osName = 'Linux';
  }

  const browser = browserOf(ua);
  const inApp = inAppBrowser(ua);
  const brand = brandOf(model);
  const info = {
    os,
    osName,
    osVersion,
    model,
    brand,
    browser: browser.key,
    browserName: browser.name,
    inApp,
    isMobile: os === 'android' || os === 'ios' || os === 'ipados',
    isAppleMobile: os === 'ios' || os === 'ipados',
    standalone: isStandalone(),
  };
  info.label = describe(info);
  return info;
}

function describe(d) {
  const phone =
    d.os === 'android'
      ? [d.brand && !String(d.model).toLowerCase().startsWith(d.brand.toLowerCase()) ? d.brand : '', d.model].filter(Boolean).join(' ') || 'Android phone'
      : d.model || d.osName || 'Device';
  const os = d.os === 'android' ? `Android ${d.osVersion}`.trim() : d.isAppleMobile ? `iOS ${d.osVersion}`.trim() : d.osName;
  const parts = [phone];
  if (os && os !== phone) parts.push(os);
  parts.push(d.inApp ? `${d.inApp} in-app browser` : d.browserName);
  return parts.filter(Boolean).join(' · ');
}

/**
 * Chrome on Android hides the phone model in the user agent; ask for it (no permission prompt).
 * Resolves to the same shape as getDeviceInfo().
 */
export async function getDeviceInfoDetailed() {
  const info = getDeviceInfo();
  try {
    const uad = typeof navigator !== 'undefined' ? navigator.userAgentData : null;
    if (uad?.getHighEntropyValues) {
      const v = await uad.getHighEntropyValues(['model', 'platformVersion']);
      if (info.os === 'android') {
        if (v.model) info.model = v.model;
        if (v.platformVersion) info.osVersion = String(v.platformVersion).split('.')[0];
        info.brand = brandOf(info.model);
        info.label = describe(info);
      }
    }
  } catch {
    /* not available */
  }
  return info;
}

let cachedLabel = null;
/** Short text sent with sign-up / sign-in, e.g. "Samsung SM-A155F · Android 14 · Chrome". */
export async function deviceLabel() {
  if (cachedLabel) return cachedLabel;
  if (Platform.OS !== 'web') return `${Platform.OS} app`;
  const info = await getDeviceInfoDetailed();
  cachedLabel = `${info.label}${isAndroidApp() ? ' · Android app' : info.standalone ? ' · installed app' : ''}`;
  return cachedLabel;
}
