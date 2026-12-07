import { getApiAuthHeadersAsync } from './apiAuth';
import { getApiUrl } from './appConfig';
import { readApiJson } from './apiResponse';

async function providerRequest(path, options = {}) {
  const apiBase = getApiUrl();
  if (!apiBase) throw new Error('Backend not configured');
  const headers = {
    'Content-Type': 'application/json',
    ...(await getApiAuthHeadersAsync()),
    ...(options.headers || {}),
  };
  const res = await fetch(`${apiBase}/api/provider${path}`, { ...options, headers });
  const data = await readApiJson(res);
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Request failed (${res.status})`);
    err.code = data?.error?.code;
    throw err;
  }
  return data;
}

export const fetchProviderProfile = () => providerRequest('/me');
export const fetchProviderVisits = (scope = 'upcoming') => providerRequest(`/visits?scope=${scope}`);
export const updateVisitStatus = (id, payload) =>
  providerRequest(`/visits/${id}/status`, { method: 'POST', body: JSON.stringify(payload) });
export const declineVisit = (id, reason) =>
  providerRequest(`/visits/${id}/decline`, { method: 'POST', body: JSON.stringify({ reason }) });
