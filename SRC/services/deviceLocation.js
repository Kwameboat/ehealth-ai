import { Platform } from 'react-native';
import * as Location from 'expo-location';

/** Error with a short, user-facing message and a code: denied | unavailable | timeout | insecure. */
export class LocationError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function browserHelp() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/iPhone|iPad|iPod/i.test(ua)) {
    return 'On iPhone: Settings → Privacy & Security → Location Services → Safari Websites → "While Using", then reload this page.';
  }
  if (/Android/i.test(ua)) {
    return 'Tap the lock icon next to the web address → Permissions → Location → Allow, then try again. Also make sure your phone\'s Location is switched on.';
  }
  return 'Click the lock icon next to the web address, set Location to "Allow", then try again.';
}

function webPosition() {
  return new Promise((resolve, reject) => {
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      reject(new LocationError('insecure', 'Location only works when the app is opened over https://.'));
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new LocationError('unavailable', 'This browser can\'t share your location. Type your town or area instead.'));
      return;
    }
    const attempt = (highAccuracy, onFail) =>
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude }),
        (err) => {
          if (err.code === 1) {
            reject(new LocationError('denied', `Location is blocked for this site. ${browserHelp()} Or type your town or area below.`));
          } else if (onFail) {
            onFail();
          } else if (err.code === 3) {
            reject(new LocationError('timeout', 'Finding your location took too long. Check that Location is on, or type your town or area below.'));
          } else {
            reject(new LocationError('unavailable', 'We couldn\'t get your location. Check that Location is on, or type your town or area below.'));
          }
        },
        { enableHighAccuracy: highAccuracy, timeout: highAccuracy ? 12000 : 20000, maximumAge: 5 * 60 * 1000 }
      );
    // Quick network-based fix first, then GPS if that fails.
    attempt(false, () => attempt(true));
  });
}

/** Current coordinates on web (browser prompt) and native (expo-location). */
export async function getDeviceCoordinates() {
  if (Platform.OS === 'web') return webPosition();

  const { status, canAskAgain } = await Location.requestForegroundPermissionsAsync();
  if (status !== 'granted') {
    throw new LocationError(
      'denied',
      canAskAgain === false
        ? 'Location is turned off for eHealth AI. Turn it on in your phone Settings → Apps → eHealth AI → Location, or type your town or area below.'
        : 'Location permission is needed to find places near you. Or type your town or area below.'
    );
  }
  try {
    const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    return { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
  } catch {
    const last = await Location.getLastKnownPositionAsync().catch(() => null);
    if (last) return { latitude: last.coords.latitude, longitude: last.coords.longitude };
    throw new LocationError('unavailable', 'We couldn\'t get your location. Check that Location is on, or type your town or area below.');
  }
}
