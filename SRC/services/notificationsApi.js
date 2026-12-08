import { getApiAuthHeadersAsync } from './apiAuth';
import { getApiUrl } from './appConfig';
import { readApiJson } from './apiResponse';

async function request(path, options = {}) {
  const apiBase = getApiUrl();
  if (!apiBase) throw new Error('Backend not configured');
  const headers = {
    'Content-Type': 'application/json',
    ...(await getApiAuthHeadersAsync()),
    ...(options.headers || {}),
  };
  const res = await fetch(`${apiBase}/api/notifications${path}`, { ...options, headers, cache: 'no-store' });
  const data = await readApiJson(res);
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export const fetchNotifications = () => request('');
export const fetchPushConfig = () => request('/config');
export const registerPushDevice = (kind, token, label) =>
  request('/devices', { method: 'POST', body: JSON.stringify({ kind, token, label }) });
export const forgetPushDevice = (token) => request('/devices', { method: 'DELETE', body: JSON.stringify({ token }) });
export const markNotificationRead = (id) => request(`/${encodeURIComponent(id)}/read`, { method: 'POST' });
export const markAllNotificationsRead = () => request('/read-all', { method: 'POST' });
/** Opened: stops ringing on all of this person's devices. */
export const acknowledgeNotification = (id) => request(`/${encodeURIComponent(id)}/ack`, { method: 'POST' });
