import { getApiAuthHeaders, getApiAuthHeadersAsync } from './apiAuth';
import { getApiUrl, getAppApiSecret } from './appConfig';
import { deviceLabel } from '../utils/deviceInfo';
import { getDeviceKeys } from './deviceResetKeys';

function getApiBase() {
  return getApiUrl();
}

export function isBackendConfigured() {
  return !!getApiBase() && !!getAppApiSecret();
}

async function request(path, options = {}) {
  const apiBase = getApiBase();
  if (!apiBase) throw new Error('Backend not configured');

  const authHeaders = options.useUserAuth ? await getApiAuthHeadersAsync() : getApiAuthHeaders();

  let response;
  try {
    response = await fetch(`${apiBase}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
        ...(options.headers || {}),
      },
      body: options.body,
    });
  } catch (err) {
    if (!getAppApiSecret()) {
      throw new Error(
        'App API key missing. Redeploy the site or ask admin to set APP_API_SECRET in cPanel and restart Node.'
      );
    }
    throw new Error(
      `Cannot reach API at ${apiBase}. Check /api/health in the browser, then restart the Node app in cPanel.`
    );
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data?.error?.message || 'Request failed');
    err.code = data?.error?.code;
    err.status = response.status;
    throw err;
  }
  return data;
}

async function safeDeviceLabel() {
  try {
    return await deviceLabel();
  } catch {
    return undefined;
  }
}

export async function registerUser({ email, password, fullName, phone }) {
  const device = await safeDeviceLabel();
  const deviceKeys = await getDeviceKeys();
  return request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ email, password, fullName, phone, device, deviceKeys }),
  });
}

export async function loginUser({ email, password }) {
  const device = await safeDeviceLabel();
  const deviceKeys = await getDeviceKeys();
  return request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password, device, deviceKeys }),
  });
}

/** Forgot password, step 1: a code goes to the account's phone (same answer if no account). */
export async function requestPasswordReset(identifier) {
  return request('/api/auth/password/forgot', {
    method: 'POST',
    body: JSON.stringify({ identifier }),
  });
}

/** Step 2: the code and a new password. Signs in on success ({ token, user }). */
export async function resetPasswordWithCode({ identifier, code, newPassword }) {
  const deviceKeys = await getDeviceKeys();
  return request('/api/auth/password/reset', {
    method: 'POST',
    body: JSON.stringify({ identifier, code, newPassword, deviceKeys, device: await safeDeviceLabel() }),
  });
}

/** Remembered phone: can this phone reset that account's password without a code? */
export async function checkDeviceReset(identifier) {
  const deviceKeys = await getDeviceKeys();
  if (!deviceKeys.length) return { remembered: false };
  return request('/api/auth/password/device-check', {
    method: 'POST',
    body: JSON.stringify({ identifier, deviceKeys }),
  });
}

/** Remembered phone: new password with no code. Signs in on success ({ token, user, deviceKey }). */
export async function resetPasswordOnDevice({ identifier, newPassword }) {
  const deviceKeys = await getDeviceKeys();
  return request('/api/auth/password/device-reset', {
    method: 'POST',
    body: JSON.stringify({ identifier, newPassword, deviceKeys, device: await safeDeviceLabel() }),
  });
}

/** Signed in: keep this phone remembered for the account (or remember it now). */
export async function refreshDeviceKey() {
  const deviceKeys = await getDeviceKeys();
  return request('/api/auth/device-key', {
    method: 'POST',
    useUserAuth: true,
    body: JSON.stringify({ deviceKeys, device: await safeDeviceLabel() }),
  });
}

export async function fetchMe() {
  return request('/api/me', {
    method: 'GET',
    useUserAuth: true,
  });
}

export async function updateMe({ fullName, email, phone, password, currentPassword }) {
  return request('/api/me', {
    method: 'PATCH',
    useUserAuth: true,
    body: JSON.stringify({
      fullName,
      email,
      phone,
      password,
      currentPassword,
      deviceKeys: password ? await getDeviceKeys() : undefined,
    }),
  });
}

export async function deleteMe({ password }) {
  return request('/api/me', {
    method: 'DELETE',
    useUserAuth: true,
    body: JSON.stringify({ password }),
  });
}

// ---- Privacy & data ----

/** Public privacy notice text and choices (no sign-in needed). */
export async function fetchPrivacyNotice() {
  return request('/api/privacy/notice', { method: 'GET' });
}

export async function fetchPrivacy() {
  return request('/api/privacy', { method: 'GET', useUserAuth: true });
}

export async function saveConsent({ accepted, optional, source }) {
  return request('/api/privacy/consent', {
    method: 'PUT',
    useUserAuth: true,
    body: JSON.stringify({ accepted, optional, source }),
  });
}

/** Everything the server stores about the signed-in patient. */
export async function exportMyData() {
  return request('/api/privacy/export', { method: 'GET', useUserAuth: true });
}

/** Full privacy notice web page. */
export function privacyNoticeUrl() {
  return `${getApiBase() || ''}/privacy`;
}

/** Terms of Use web page. */
export function termsUrl() {
  return `${getApiBase() || ''}/terms`;
}
