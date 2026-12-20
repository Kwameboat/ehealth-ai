import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * "Remembered phone" keys: one per account that signed in on this phone. With one, "Forgot
 * password?" on this phone lets the person choose a new password without a code. The server
 * checks each key belongs to the account typed in (see backend/services/deviceKeys.js).
 * Kept after signing out on purpose: that is when people forget their password.
 */
const STORE_KEY = '@ehealth_device_reset_keys_v1';
const MAX_KEYS = 5;

export async function getDeviceKeys() {
  try {
    const list = JSON.parse((await AsyncStorage.getItem(STORE_KEY)) || '[]');
    return Array.isArray(list) ? list.filter((k) => typeof k === 'string').slice(0, MAX_KEYS) : [];
  } catch {
    return [];
  }
}

/** Saves the key the server sent (newest first; same key id replaces the old copy). */
export async function rememberDeviceKey(key) {
  if (!key || typeof key !== 'string') return;
  try {
    const id = key.split('.')[0];
    const rest = (await getDeviceKeys()).filter((k) => k.split('.')[0] !== id);
    await AsyncStorage.setItem(STORE_KEY, JSON.stringify([key, ...rest].slice(0, MAX_KEYS)));
  } catch {
    /* not critical */
  }
}

/** After a password change the old key for that account stops working: drop it. */
export async function forgetDeviceKey(key) {
  if (!key) return;
  try {
    const rest = (await getDeviceKeys()).filter((k) => k !== key);
    await AsyncStorage.setItem(STORE_KEY, JSON.stringify(rest));
  } catch {
    /* not critical */
  }
}
