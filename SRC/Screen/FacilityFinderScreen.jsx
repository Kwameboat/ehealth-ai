import { MaterialCommunityIcons } from '@expo/vector-icons';
import React, { useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Linking, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import HealthFeatureLayout, { EmptyState } from '../Components/HealthFeatureLayout';
import { useMedTheme } from '../hooks/useMedTheme';
import { getDeviceCoordinates } from '../services/deviceLocation';
import { fetchFacilitiesNearPlace, fetchNearbyFacilities } from '../services/healthApi';

const TYPES = [
  { id: 'pharmacy', label: 'Pharmacy', plural: 'pharmacies' },
  { id: 'lab', label: 'Laboratory', plural: 'laboratories' },
  { id: 'clinic', label: 'Clinic', plural: 'clinics' },
  { id: 'hospital', label: 'Hospital', plural: 'hospitals' },
];

export default function FacilityFinderScreen({ navigation, route }) {
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const [type, setType] = useState(route.params?.type || 'pharmacy');
  const [places, setPlaces] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [place, setPlace] = useState('');
  const [searchedFor, setSearchedFor] = useState(null); // { mode: 'gps' | 'place', label, type }

  const run = async (mode, nextType = type) => {
    if (busy) return;
    const typed = place.trim();
    if (mode === 'place' && !typed) {
      setError('Type your town or area, e.g. Madina or Kumasi Adum.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      let res;
      if (mode === 'gps') {
        const { latitude, longitude } = await getDeviceCoordinates();
        res = await fetchNearbyFacilities(latitude, longitude, nextType);
      } else {
        res = await fetchFacilitiesNearPlace(typed, nextType);
      }
      setPlaces(res.places || []);
      setSearchedFor({
        mode,
        type: nextType,
        label: mode === 'gps' ? 'you' : (res.origin?.label || typed).split(',').slice(0, 2).join(',').trim(),
      });
    } catch (e) {
      setError(e.message || 'Something went wrong. Please try again.');
      setPlaces([]);
      setSearchedFor(null);
    } finally {
      setBusy(false);
    }
  };

  const pickType = (id) => {
    setType(id);
    // Re-run the last search for the new type so the results always match the chip.
    if (searchedFor && !busy) run(searchedFor.mode, id);
  };

  const shown = TYPES.find((t) => t.id === (searchedFor?.type || type)) || TYPES[0];

  return (
    <HealthFeatureLayout navigation={navigation} title="Find Care Near You" subtitle="Find a pharmacy, lab, clinic or hospital near you." icon="map-marker-radius-outline">
      <View style={styles.tabs}>
        {TYPES.map((t) => (
          <TouchableOpacity
            key={t.id}
            style={[styles.tab, type === t.id && styles.tabActive]}
            onPress={() => pickType(t.id)}
            accessibilityRole="button"
            accessibilityState={{ selected: type === t.id }}
          >
            <Text style={[styles.tabText, type === t.id && styles.tabTextActive]}>{t.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <TouchableOpacity style={[styles.btn, busy && { opacity: 0.7 }]} onPress={() => run('gps')} disabled={busy} accessibilityRole="button">
        {busy ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <View style={styles.btnRow}>
            <MaterialCommunityIcons name="crosshairs-gps" size={18} color="#fff" />
            <Text style={styles.btnText}>Use my location</Text>
          </View>
        )}
      </TouchableOpacity>

      <View style={styles.orRow}>
        <View style={styles.orLine} />
        <Text style={styles.orText}>or search by town or area</Text>
        <View style={styles.orLine} />
      </View>

      <View style={styles.searchRow}>
        <MaterialCommunityIcons name="magnify" size={20} color={med.textMuted} />
        <TextInput
          style={styles.input}
          value={place}
          onChangeText={setPlace}
          placeholder="e.g. Madina or Kumasi Adum"
          placeholderTextColor={med.textMuted}
          returnKeyType="search"
          onSubmitEditing={() => run('place')}
          editable={!busy}
          accessibilityLabel="Town or area"
        />
        <TouchableOpacity style={styles.searchBtn} onPress={() => run('place')} disabled={busy} accessibilityRole="button" accessibilityLabel="Search">
          <Text style={styles.searchBtnText}>Search</Text>
        </TouchableOpacity>
      </View>

      {error ? (
        <View style={styles.errorBox}>
          <MaterialCommunityIcons name="map-marker-alert-outline" size={18} color={med.isDarkMode ? '#FCA5A5' : '#B91C1C'} />
          <Text style={styles.error}>{error}</Text>
        </View>
      ) : null}

      {searchedFor && !busy && !error ? (
        <Text style={styles.resultsFor}>
          {places.length
            ? `Nearest ${shown.plural} to ${searchedFor.label}`
            : `No ${shown.plural} found within 15 km of ${searchedFor.label} on the map. Try another type or a nearby town.`}
        </Text>
      ) : null}

      <FlatList
        data={places}
        keyExtractor={(p) => p.id}
        scrollEnabled={false}
        style={{ marginTop: 10 }}
        renderItem={({ item }) => (
          <View style={styles.card}>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{item.name}</Text>
              <Text style={styles.meta} numberOfLines={2}>
                {item.address && item.address !== item.name && item.address !== 'Address not listed' ? `${item.distance} · ${item.address}` : `${item.distance} away`}
              </Text>
            </View>
            <View style={styles.actions}>
              {item.phone ? (
                <TouchableOpacity
                  style={styles.action}
                  onPress={() => Linking.openURL(`tel:${String(item.phone).split(/[;,]/)[0].replace(/\s+/g, '')}`)}
                  accessibilityLabel={`Call ${item.name}`}
                >
                  <MaterialCommunityIcons name="phone" size={18} color={med.primary} />
                  <Text style={styles.actionText}>Call</Text>
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity
                style={styles.action}
                onPress={() => Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${item.latitude},${item.longitude}`)}
                accessibilityLabel={`Directions to ${item.name}`}
              >
                <MaterialCommunityIcons name="directions" size={18} color={med.primary} />
                <Text style={styles.actionText}>Directions</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
        ListEmptyComponent={
          !busy && !error && !searchedFor ? (
            <EmptyState icon="map-search-outline" title="Find places near you" text="Choose a type, then tap Use my location or type your town." />
          ) : null
        }
      />
    </HealthFeatureLayout>
  );
}

const createStyles = (med) =>
  StyleSheet.create({
    tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
    tab: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20, borderWidth: 1, borderColor: med.cardBorder },
    tabActive: { backgroundColor: med.primary, borderColor: med.primary },
    tabText: { color: med.text, fontSize: 13 },
    tabTextActive: { color: '#fff', fontWeight: '600' },
    btn: { backgroundColor: med.primary, borderRadius: 12, padding: 14, alignItems: 'center', justifyContent: 'center', minHeight: 48 },
    btnRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    btnText: { color: '#fff', fontWeight: '700', fontSize: 15 },
    orRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginVertical: 14 },
    orLine: { flex: 1, height: 1, backgroundColor: med.cardBorder },
    orText: { color: med.textMuted, fontSize: 12 },
    searchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: med.card,
      borderWidth: 1,
      borderColor: med.cardBorder,
      borderRadius: 12,
      paddingLeft: 12,
      paddingRight: 6,
      paddingVertical: 4,
    },
    input: { flex: 1, minWidth: 0, color: med.text, fontSize: 15, paddingVertical: 10, outlineStyle: 'none' },
    searchBtn: { backgroundColor: med.primary, borderRadius: 9, paddingHorizontal: 14, paddingVertical: 9 },
    searchBtnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
    errorBox: {
      flexDirection: 'row',
      gap: 8,
      backgroundColor: med.isDarkMode ? 'rgba(239,68,68,0.12)' : '#FEF2F2',
      borderRadius: 12,
      padding: 12,
      marginTop: 12,
      alignItems: 'flex-start',
    },
    error: { color: med.isDarkMode ? '#FCA5A5' : '#B91C1C', flex: 1, fontSize: 13, lineHeight: 19 },
    resultsFor: { color: med.textMuted, marginTop: 14, fontSize: 13 },
    card: {
      backgroundColor: med.card,
      borderRadius: 12,
      padding: 14,
      marginBottom: 8,
      borderWidth: 1,
      borderColor: med.cardBorder,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    name: { fontWeight: '700', color: med.text, fontSize: 15 },
    meta: { color: med.textMuted, marginTop: 4, fontSize: 13 },
    actions: { flexDirection: 'row', gap: 6 },
    action: {
      alignItems: 'center',
      paddingHorizontal: 8,
      paddingVertical: 6,
      borderRadius: 10,
      backgroundColor: med.isDarkMode ? 'rgba(255,255,255,0.06)' : '#EFF6FF',
    },
    actionText: { color: med.primary, fontSize: 11, fontWeight: '600', marginTop: 2 },
  });
