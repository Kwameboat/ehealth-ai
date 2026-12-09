/**
 * Find hospitals/clinics near coordinates via OpenStreetMap Overpass API.
 */

const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDistance(km) {
  if (km < 1) return `${Math.round(km * 1000)} m`;
  return `${km.toFixed(1)} km`;
}

function buildAddress(tags) {
  if (tags['addr:full']) return tags['addr:full'];
  const parts = [
    tags['addr:housenumber'],
    tags['addr:street'],
    tags['addr:city'] || tags['addr:town'] || tags['addr:suburb'],
    tags['addr:state'],
    tags['addr:country'],
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : tags.name || 'Address not listed';
}

function normalizeElement(el, originLat, originLon) {
  const lat = el.lat ?? el.center?.lat;
  const lon = el.lon ?? el.center?.lon;
  if (lat == null || lon == null) return null;

  const tags = el.tags || {};
  const name = tags.name || tags['name:en'] || 'Medical facility';
  const amenity = tags.amenity || 'hospital';
  const km = haversineKm(originLat, originLon, lat, lon);

  return {
    id: String(el.id),
    name,
    address: buildAddress(tags),
    latitude: lat,
    longitude: lon,
    distance: formatDistance(km),
    distanceKm: km,
    phone: tags.phone || tags['contact:phone'] || null,
    emergency: amenity === 'hospital' || tags.emergency === 'yes',
    amenity,
    waitTime: null,
  };
}

/** Each map lookup is counted on Admin → Dashboard (OpenStreetMap services are free). */
function trackMap(kind, ok, status, startedAt, detail) {
  require('./apiUsage').recordApiCall('maps', { kind, ok, status, units: 1, latencyMs: Date.now() - startedAt, detail });
}

async function fetchOverpassQuery(query) {
  const startedAt = Date.now();
  let res;
  try {
    res = await fetch(OVERPASS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `data=${encodeURIComponent(query)}`,
    });
  } catch (err) {
    trackMap('nearby search (Overpass)', false, 0, startedAt, err.message);
    throw err;
  }
  trackMap('nearby search (Overpass)', res.ok, res.status, startedAt);

  if (!res.ok) {
    throw new Error(`Map service error (${res.status})`);
  }

  const data = await res.json();
  return data.elements || [];
}

async function fetchOverpass(lat, lon, radiusMeters) {
  const query = `
[out:json][timeout:25];
(
  node["amenity"="hospital"](around:${radiusMeters},${lat},${lon});
  way["amenity"="hospital"](around:${radiusMeters},${lat},${lon});
  node["amenity"="clinic"](around:${radiusMeters},${lat},${lon});
  way["amenity"="clinic"](around:${radiusMeters},${lat},${lon});
  node["healthcare"="hospital"](around:${radiusMeters},${lat},${lon});
  way["healthcare"="hospital"](around:${radiusMeters},${lat},${lon});
);
out center tags 20;
`;
  return fetchOverpassQuery(query);
}

const FACILITY_FILTERS = {
  pharmacy: {
    label: 'Pharmacy',
    tags: [
      `node["amenity"="pharmacy"](around:{{r}},{{lat}},{{lon}});`,
      `way["amenity"="pharmacy"](around:{{r}},{{lat}},{{lon}});`,
      `node["healthcare"="pharmacy"](around:{{r}},{{lat}},{{lon}});`,
    ],
  },
  lab: {
    label: 'Laboratory',
    tags: [
      `node["healthcare"="laboratory"](around:{{r}},{{lat}},{{lon}});`,
      `way["healthcare"="laboratory"](around:{{r}},{{lat}},{{lon}});`,
      `node["amenity"="clinic"]["healthcare:speciality"~"laboratory|pathology"](around:{{r}},{{lat}},{{lon}});`,
    ],
  },
  clinic: {
    label: 'Clinic',
    tags: [
      `node["amenity"="clinic"](around:{{r}},{{lat}},{{lon}});`,
      `way["amenity"="clinic"](around:{{r}},{{lat}},{{lon}});`,
      `node["healthcare"="clinic"](around:{{r}},{{lat}},{{lon}});`,
    ],
  },
  hospital: {
    label: 'Hospital',
    tags: [
      `node["amenity"="hospital"](around:{{r}},{{lat}},{{lon}});`,
      `way["amenity"="hospital"](around:{{r}},{{lat}},{{lon}});`,
      `node["healthcare"="hospital"](around:{{r}},{{lat}},{{lon}});`,
    ],
  },
};

/**
 * Turn a typed town / area into coordinates (OpenStreetMap Nominatim), Ghana first.
 * Returns null when nothing matches.
 */
const geocodeCache = new Map();
async function geocodePlace(place) {
  const q = String(place || '').trim().slice(0, 120);
  if (!q) return null;
  const key = q.toLowerCase();
  if (geocodeCache.has(key)) return geocodeCache.get(key);

  const lookup = async (countryCodes) => {
    const params = new URLSearchParams({ q, format: 'jsonv2', limit: '1', 'accept-language': 'en' });
    if (countryCodes) params.set('countrycodes', countryCodes);
    const startedAt = Date.now();
    let res;
    try {
      res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
        headers: { 'User-Agent': 'eHealthAI-facility-finder/1.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(12000),
      });
    } catch (err) {
      trackMap('place lookup (Nominatim)', false, 0, startedAt, err.message);
      throw err;
    }
    trackMap('place lookup (Nominatim)', res.ok, res.status, startedAt);
    if (!res.ok) throw new Error(`Map search error (${res.status})`);
    const rows = await res.json();
    const r = rows?.[0];
    return r ? { latitude: Number(r.lat), longitude: Number(r.lon), label: r.display_name } : null;
  };

  const hit = (await lookup('gh')) || (await lookup(null));
  if (geocodeCache.size > 500) geocodeCache.clear();
  geocodeCache.set(key, hit);
  return hit;
}

async function findNearbyFacilities({ latitude, longitude, type = 'pharmacy', radiusMeters = 15000, limit = 8 }) {
  const filter = FACILITY_FILTERS[type] || FACILITY_FILTERS.pharmacy;
  const tagBlock = filter.tags
    .map((t) => t.replace(/\{\{r\}\}/g, String(radiusMeters)).replace(/\{\{lat\}\}/g, String(latitude)).replace(/\{\{lon\}\}/g, String(longitude)))
    .join('\n  ');

  const query = `
[out:json][timeout:25];
(
  ${tagBlock}
);
out center tags ${limit + 5};
`;

  const elements = await fetchOverpassQuery(query);
  const places = elements
    .map((el) => normalizeElement(el, latitude, longitude))
    .filter(Boolean)
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, limit);

  return {
    type,
    label: filter.label,
    places,
    source: 'openstreetmap',
    count: places.length,
  };
}

/**
 * @param {{ latitude: number, longitude: number, radiusMeters?: number }} opts
 */
async function findNearbyHospitals({ latitude, longitude, radiusMeters = 20000 }) {
  const elements = await fetchOverpass(latitude, longitude, radiusMeters);
  const places = elements
    .map((el) => normalizeElement(el, latitude, longitude))
    .filter(Boolean)
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, 15);

  return {
    hospitals: places,
    source: 'openstreetmap',
    count: places.length,
  };
}

module.exports = { geocodePlace, findNearbyHospitals, findNearbyFacilities, haversineKm, formatDistance };
