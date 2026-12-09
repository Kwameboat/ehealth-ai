import { Linking, Platform } from 'react-native';
import { getApiAuthHeadersAsync } from './apiAuth';
import { getApiUrl } from './appConfig';

async function consultRequest(path, options = {}) {
  const apiBase = getApiUrl();
  if (!apiBase) throw new Error('Backend not configured');
  const headers = {
    'Content-Type': 'application/json',
    ...(await getApiAuthHeadersAsync()),
    ...(options.headers || {}),
  };
  const res = await fetch(`${apiBase}${path}`, { ...options, headers, body: options.body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error?.message || 'Request failed');
    err.code = data?.error?.code;
    throw err;
  }
  return data;
}

export async function fetchDoctors() {
  return consultRequest('/api/doctors');
}

export async function fetchDoctor(id) {
  return consultRequest(`/api/doctors/${id}`);
}

export async function fetchDoctorSlots(id, date) {
  const q = date ? `?date=${encodeURIComponent(date)}` : '';
  return consultRequest(`/api/doctors/${id}/slots${q}`);
}

export async function bookConsultation({ doctorId, scheduledAt, chiefComplaint }) {
  return consultRequest('/api/consultations/book', {
    method: 'POST',
    body: JSON.stringify({ doctorId, scheduledAt, chiefComplaint }),
  });
}

export async function fetchMyConsultations() {
  return consultRequest('/api/consultations/mine');
}

export async function cancelConsultation(id) {
  return consultRequest(`/api/consultations/${id}/cancel`, { method: 'POST', body: '{}' });
}

/** Opens the in-app video room (served by the backend at /call). */
export function openCallPage(callPath) {
  const url = `${getApiUrl()}${callPath}`;
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    // Same tab, so the Android app and installed web app stay inside eHealth AI.
    window.location.assign(url);
  } else {
    Linking.openURL(url);
  }
}

/** Patient: get the call link for their booking and open the video room. */
export async function joinConsultationCall(id) {
  const { callPath } = await consultRequest(`/api/consultations/${id}/call`, { method: 'POST', body: '{}' });
  openCallPage(callPath);
}

// ---- Doctor dashboard ----
export const fetchDoctorProfile = () => consultRequest('/api/doctor/me');
export const fetchDoctorConsultations = (scope = 'upcoming') => consultRequest(`/api/doctor/consultations?scope=${scope}`);
export const setDoctorConsultationStatus = (id, status, notes) =>
  consultRequest(`/api/doctor/consultations/${id}/status`, { method: 'POST', body: JSON.stringify({ status, notes }) });
export async function startDoctorCall(id) {
  const { callPath } = await consultRequest(`/api/doctor/consultations/${id}/call`, { method: 'POST', body: '{}' });
  openCallPage(callPath);
}
