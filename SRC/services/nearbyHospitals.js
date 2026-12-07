import { getDeviceCoordinates } from './deviceLocation';
import { getApiAuthHeadersAsync } from './apiAuth';
import { getApiUrl } from './appConfig';

export const GHANA_EMERGENCY_NUMBERS = [
  { id: '112', label: 'National Emergency', number: '112', subtitle: 'Police, fire, ambulance' },
  { id: '193', label: 'Ambulance', number: '193', subtitle: 'Ghana National Ambulance' },
  { id: '999', label: 'Emergency (alt)', number: '999', subtitle: 'Alternative emergency line' },
];

/**
 * Get device coordinates — works on native and PWA (HTTPS required on web).
 */
export async function getCurrentCoordinates() {
  return getDeviceCoordinates();
}

export async function fetchNearbyHospitals(latitude, longitude) {
  const apiBase = getApiUrl();
  if (!apiBase) {
    throw new Error('Backend not configured');
  }

  const params = new URLSearchParams({
    lat: String(latitude),
    lon: String(longitude),
    radius: '25000',
  });

  const response = await fetch(`${apiBase}/api/emergency/nearby-hospitals?${params}`, {
    headers: await getApiAuthHeadersAsync(),
  });

  const data = await response.json();
  if (!response.ok) {
    const err = new Error(data?.error?.message || 'Failed to find hospitals');
    err.mapsSearchUrl = data.mapsSearchUrl;
    throw err;
  }

  return data;
}
