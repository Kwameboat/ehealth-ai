import { getApiAuthHeadersAsync } from './apiAuth';
import { getApiUrl } from './appConfig';
import { readApiJson } from './apiResponse';

async function hvRequest(path, options = {}) {
  const apiBase = getApiUrl();
  if (!apiBase) throw new Error('Backend not configured');
  const headers = {
    'Content-Type': 'application/json',
    ...(await getApiAuthHeadersAsync()),
    ...(options.headers || {}),
  };
  const res = await fetch(`${apiBase}/api/home-visits${path}`, { ...options, headers });
  const data = await readApiJson(res);
  if (!res.ok) throw new Error(data?.error?.message || `Request failed (${res.status})`);
  return data;
}

export const fetchHomeCareServices = () => hvRequest('/services');
export const fetchMyHomeVisits = () => hvRequest('/mine');
export const bookHomeVisit = (payload) => hvRequest('', { method: 'POST', body: JSON.stringify(payload) });
export const cancelHomeVisit = (id, reason) =>
  hvRequest(`/${id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) });
export const payHomeVisit = (id) => hvRequest(`/${id}/pay`, { method: 'POST', body: '{}' });
export const checkHomeVisitPayment = (id) => hvRequest(`/${id}/check-payment`, { method: 'POST', body: '{}' });
