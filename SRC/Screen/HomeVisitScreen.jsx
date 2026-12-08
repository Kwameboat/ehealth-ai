import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import * as Location from 'expo-location';
import React, { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import HealthFeatureLayout from '../Components/HealthFeatureLayout';
import { getDeviceCoordinates } from '../services/deviceLocation';
import { useAuth } from '../Context/AuthContext';
import { useMedTheme } from '../hooks/useMedTheme';
import { fetchFamilyProfiles } from '../services/healthApi';
import {
  bookHomeVisit,
  cancelHomeVisit,
  checkHomeVisitPayment,
  fetchHomeCareServices,
  fetchMyHomeVisits,
  payHomeVisit,
} from '../services/homeVisitApi';
import LogoLoader from '../Components/LogoLoader';

const STATUS_COLORS = {
  requested: '#F59E0B',
  confirmed: '#3B82F6',
  on_the_way: '#6366F1',
  in_progress: '#8B5CF6',
  completed: '#22C55E',
  cancelled: '#EF4444',
  no_show: '#EF4444',
};

const PAYMENT_LABELS = {
  unpaid: 'Pay at visit',
  pending: 'Awaiting online payment',
  paid: 'Paid',
  refund_due: 'Refund in progress',
  refunded: 'Refunded',
  waived: 'No charge',
};

/** Next N days as { iso, label } — Ghana is UTC+0. */
function nextDays(todayIso, count = 14) {
  const base = new Date(`${todayIso || new Date().toISOString().slice(0, 10)}T12:00:00Z`);
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(base);
    d.setUTCDate(d.getUTCDate() + i);
    const iso = d.toISOString().slice(0, 10);
    const label =
      i === 0
        ? 'Today'
        : i === 1
          ? 'Tomorrow'
          : d.toLocaleDateString('en-GH', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
    return { iso, label };
  });
}

function confirmAction(title, message, onYes) {
  if (Platform.OS === 'web') {
    // Alert.alert has no buttons on web.
    if (typeof window !== 'undefined' && window.confirm(`${title}\n\n${message}`)) onYes();
    return;
  }
  Alert.alert(title, message, [
    { text: 'No', style: 'cancel' },
    { text: 'Yes', style: 'destructive', onPress: onYes },
  ]);
}

export default function HomeVisitScreen({ navigation, route }) {
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const { user, isAuthenticated } = useAuth();

  const [tab, setTab] = useState(route?.params?.tab === 'mine' ? 'mine' : 'book');
  const [catalog, setCatalog] = useState(null);
  const [profiles, setProfiles] = useState([]);
  const [visits, setVisits] = useState([]);
  const [loadError, setLoadError] = useState('');

  // Form
  const [serviceId, setServiceId] = useState(route?.params?.serviceId || null);
  const [forWhom, setForWhom] = useState('me');
  const [patientName, setPatientName] = useState('');
  const [patientPhone, setPatientPhone] = useState('');
  const [address, setAddress] = useState('');
  const [landmark, setLandmark] = useState('');
  const [area, setArea] = useState('');
  const [gpsAddress, setGpsAddress] = useState('');
  const [coords, setCoords] = useState(null);
  const [locating, setLocating] = useState(false);
  const [date, setDate] = useState(null);
  const [timeWindow, setTimeWindow] = useState(null);
  const [reason, setReason] = useState(route?.params?.reason || '');
  const [payOnline, setPayOnline] = useState(false);

  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [notice, setNotice] = useState('');
  const [rowBusy, setRowBusy] = useState(null);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const [cat, mine, fam] = await Promise.all([
        fetchHomeCareServices(),
        fetchMyHomeVisits(),
        fetchFamilyProfiles().catch(() => ({ profiles: [] })),
      ]);
      setCatalog(cat);
      setVisits(mine.visits || []);
      setProfiles(fam.profiles || []);
    } catch (e) {
      setLoadError(e.message);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const services = catalog?.services || [];
  const selectedService = services.find((s) => s.id === serviceId);
  const days = useMemo(() => nextDays(catalog?.today), [catalog?.today]);
  const selectedProfile = profiles.find((p) => p.id === forWhom);
  const upcoming = visits.filter((v) => ['requested', 'confirmed', 'on_the_way', 'in_progress'].includes(v.status));

  const pickForWhom = (id) => {
    setForWhom(id);
    const p = profiles.find((x) => x.id === id);
    setPatientName(p ? p.displayName : '');
    if (p?.phone) setPatientPhone(p.phone);
  };

  const useMyLocation = async () => {
    setLocating(true);
    setFormError('');
    try {
      const here = await getDeviceCoordinates().catch((e) => {
        throw new Error(e.message.replace(/type your town or area below\.?/i, 'type your address instead.'));
      });
      setCoords(here);
      try {
        if (Platform.OS === 'web') throw new Error('no reverse geocoding on web');
        const [place] = await Location.reverseGeocodeAsync(here);
        if (place) {
          const guess = [place.district || place.subregion, place.city].filter(Boolean).join(', ');
          if (guess && !area) setArea(guess);
          const street = [place.streetNumber, place.street].filter(Boolean).join(' ');
          if (street && !address) setAddress(street);
        }
      } catch {
        /* reverse geocoding is optional (not available on all platforms) */
      }
    } catch (e) {
      setFormError(e.message);
    } finally {
      setLocating(false);
    }
  };

  const resetForm = () => {
    setServiceId(null);
    setReason('');
    setDate(null);
    setTimeWindow(null);
    setPayOnline(false);
  };

  const submit = async () => {
    setFormError('');
    setNotice('');
    if (!selectedService) return setFormError('Choose the service you need.');
    if (!date || !timeWindow) return setFormError('Choose a day and a time for the visit.');
    if (address.trim().length < 5) return setFormError('Enter the address where the visit should happen.');
    const phone = (patientPhone || user?.phone || '').trim();
    if (phone.replace(/\D/g, '').length < 9) return setFormError('Enter a phone number the health professional can call.');
    const name = forWhom === 'me' ? patientName.trim() || user?.fullName || '' : selectedProfile?.displayName || patientName.trim();
    if (!name) return setFormError('Enter the patient’s name.');

    setBusy(true);
    try {
      const res = await bookHomeVisit({
        serviceId: selectedService.id,
        familyProfileId: forWhom === 'me' ? undefined : forWhom,
        patientName: name,
        patientPhone: phone,
        address: address.trim(),
        landmark: landmark.trim() || undefined,
        area: area.trim() || undefined,
        gpsAddress: gpsAddress.trim() || undefined,
        latitude: coords?.latitude,
        longitude: coords?.longitude,
        scheduledDate: date,
        timeWindow,
        reason: reason.trim() || undefined,
        paymentMethod: payOnline ? 'paystack' : 'pay_on_visit',
      });
      resetForm();
      setTab('mine');
      await load();
      if (res.payment?.authorizationUrl) {
        setNotice(`Booked ${res.visit.referenceCode}. Opening secure payment…`);
        await Linking.openURL(res.payment.authorizationUrl);
      } else if (res.payment?.error) {
        setNotice(`Booked ${res.visit.referenceCode}. Online payment could not start (${res.payment.error}) — you can pay from here later or at the visit.`);
      } else {
        setNotice(`Booked! Reference ${res.visit.referenceCode}. We’ll confirm and assign a health professional shortly.`);
      }
    } catch (e) {
      setFormError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const onPay = async (v) => {
    setRowBusy(v.id);
    setNotice('');
    try {
      const { payment } = await payHomeVisit(v.id);
      if (payment?.authorizationUrl) await Linking.openURL(payment.authorizationUrl);
    } catch (e) {
      setNotice(e.message);
    } finally {
      setRowBusy(null);
    }
  };

  const onCheckPayment = async (v) => {
    setRowBusy(v.id);
    setNotice('');
    try {
      await checkHomeVisitPayment(v.id);
      setNotice(`Payment confirmed for ${v.referenceCode}. Thank you!`);
      await load();
    } catch (e) {
      setNotice(e.message);
    } finally {
      setRowBusy(null);
    }
  };

  const onCancel = (v) =>
    confirmAction('Cancel this visit?', `${v.service.name} on ${v.scheduledDateLabel}`, async () => {
      setRowBusy(v.id);
      try {
        await cancelHomeVisit(v.id);
        setNotice(
          v.paymentStatus === 'paid'
            ? `Visit ${v.referenceCode} cancelled. Your payment will be refunded.`
            : `Visit ${v.referenceCode} cancelled.`
        );
        await load();
      } catch (e) {
        setNotice(e.message);
      } finally {
        setRowBusy(null);
      }
    });

  if (!isAuthenticated) {
    return (
      <HealthFeatureLayout navigation={navigation} title="Home Visits" subtitle="A nurse or doctor at your door">
        <Text style={styles.body}>Please sign in to book a home visit.</Text>
        <TouchableOpacity style={styles.primaryBtn} onPress={() => navigation.navigate('Auth')}>
          <Text style={styles.primaryBtnText}>Sign in</Text>
        </TouchableOpacity>
      </HealthFeatureLayout>
    );
  }

  return (
    <HealthFeatureLayout
      navigation={navigation}
      title="Home Visits"
      subtitle="Book a nurse, doctor, lab technician or therapist to come to your home"
    >
      <View style={styles.tabs}>
        {[
          ['book', 'Book a visit'],
          ['mine', `My visits${upcoming.length ? ` (${upcoming.length})` : ''}`],
        ].map(([id, label]) => (
          <TouchableOpacity key={id} style={[styles.tab, tab === id && styles.tabActive]} onPress={() => setTab(id)}>
            <Text style={[styles.tabText, tab === id && styles.tabTextActive]}>{label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {notice ? (
        <View style={styles.notice}>
          <Text style={styles.noticeText}>{notice}</Text>
        </View>
      ) : null}
      {loadError ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{loadError}</Text>
          <TouchableOpacity onPress={load}>
            <Text style={styles.link}>Try again</Text>
          </TouchableOpacity>
        </View>
      ) : null}
      {!catalog && !loadError ? <LogoLoader size={36} style={{ marginTop: 24 }} /> : null}

      {catalog && tab === 'book' ? (
        <View>
          <View style={styles.emergency}>
            <MaterialCommunityIcons name="alert-circle" size={18} color="#EF4444" />
            <Text style={styles.emergencyText}>
              Not for emergencies. For severe bleeding, chest pain, difficulty breathing or unconsciousness, call{' '}
              <Text style={styles.bold} onPress={() => Linking.openURL('tel:112')}>112</Text> now.
            </Text>
          </View>

          <Text style={styles.section}>1. What do you need?</Text>
          {services.map((s) => {
            const active = s.id === serviceId;
            return (
              <TouchableOpacity
                key={s.id}
                style={[styles.serviceCard, active && styles.serviceCardActive]}
                onPress={() => setServiceId(s.id)}
                activeOpacity={0.85}
              >
                <View style={[styles.serviceIcon, active && { backgroundColor: med.primary }]}>
                  <MaterialCommunityIcons name={s.icon || 'medical-bag'} size={22} color={active ? '#fff' : med.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.serviceName}>{s.name}</Text>
                  {s.description ? <Text style={styles.serviceDesc}>{s.description}</Text> : null}
                  <Text style={styles.serviceFee}>
                    From {s.feeDisplay} · about {s.durationMin} min
                  </Text>
                </View>
                {active ? <MaterialCommunityIcons name="check-circle" size={22} color={med.primary} /> : null}
              </TouchableOpacity>
            );
          })}

          <Text style={styles.section}>2. Who is the visit for?</Text>
          <View style={styles.chips}>
            {[{ id: 'me', displayName: 'Me' }, ...profiles].map((p) => (
              <TouchableOpacity
                key={p.id}
                style={[styles.chip, forWhom === p.id && styles.chipActive]}
                onPress={() => pickForWhom(p.id)}
              >
                <Text style={[styles.chipText, forWhom === p.id && styles.chipTextActive]}>
                  {p.displayName}
                  {p.relationship ? ` (${p.relationship})` : ''}
                </Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity style={styles.chip} onPress={() => navigation.navigate('FamilyProfiles')}>
              <Text style={styles.chipText}>+ Family member</Text>
            </TouchableOpacity>
          </View>
          {forWhom === 'me' ? (
            <TextInput
              style={styles.input}
              placeholder={user?.fullName ? `Patient name (${user.fullName})` : 'Patient full name'}
              placeholderTextColor={med.textMuted}
              value={patientName}
              onChangeText={setPatientName}
            />
          ) : null}
          <TextInput
            style={styles.input}
            placeholder={user?.phone ? `Phone (${user.phone})` : 'Phone number, e.g. 024 123 4567'}
            placeholderTextColor={med.textMuted}
            keyboardType="phone-pad"
            value={patientPhone}
            onChangeText={setPatientPhone}
          />

          <Text style={styles.section}>3. Where should we come?</Text>
          <TouchableOpacity style={styles.locBtn} onPress={useMyLocation} disabled={locating}>
            {locating ? (
              <LogoLoader size={20} ring={false} />
            ) : (
              <MaterialCommunityIcons name={coords ? 'map-marker-check' : 'crosshairs-gps'} size={18} color={med.primary} />
            )}
            <Text style={styles.locText}>
              {coords ? 'Location pinned — tap to update' : 'Use my current location (helps them find you)'}
            </Text>
          </TouchableOpacity>
          <TextInput
            style={styles.input}
            placeholder="House number & street / house description"
            placeholderTextColor={med.textMuted}
            value={address}
            onChangeText={setAddress}
          />
          <TextInput
            style={styles.input}
            placeholder="Area / town, e.g. East Legon, Accra"
            placeholderTextColor={med.textMuted}
            value={area}
            onChangeText={setArea}
          />
          <TextInput
            style={styles.input}
            placeholder="Nearest landmark, e.g. behind Shell filling station"
            placeholderTextColor={med.textMuted}
            value={landmark}
            onChangeText={setLandmark}
          />
          <TextInput
            style={styles.input}
            placeholder="GhanaPost GPS address (optional), e.g. GA-123-4567"
            placeholderTextColor={med.textMuted}
            autoCapitalize="characters"
            value={gpsAddress}
            onChangeText={setGpsAddress}
          />

          <Text style={styles.section}>4. When?</Text>
          <View style={styles.chips}>
            {days.map((d) => (
              <TouchableOpacity key={d.iso} style={[styles.chip, date === d.iso && styles.chipActive]} onPress={() => setDate(d.iso)}>
                <Text style={[styles.chipText, date === d.iso && styles.chipTextActive]}>{d.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <View style={[styles.chips, { marginTop: 8 }]}>
            {(catalog.timeWindows || []).map((w) => (
              <TouchableOpacity
                key={w.id}
                style={[styles.chip, timeWindow === w.id && styles.chipActive]}
                onPress={() => setTimeWindow(w.id)}
              >
                <Text style={[styles.chipText, timeWindow === w.id && styles.chipTextActive]}>{w.label}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={styles.section}>5. Anything they should know?</Text>
          <TextInput
            style={[styles.input, styles.multiline]}
            placeholder="Symptoms, medical conditions, medicines, mobility needs, gate instructions…"
            placeholderTextColor={med.textMuted}
            multiline
            value={reason}
            onChangeText={setReason}
          />

          <Text style={styles.section}>6. Payment</Text>
          <TouchableOpacity style={[styles.payOption, !payOnline && styles.payOptionActive]} onPress={() => setPayOnline(false)}>
            <MaterialCommunityIcons name={!payOnline ? 'radiobox-marked' : 'radiobox-blank'} size={20} color={med.primary} />
            <View style={{ flex: 1 }}>
              <Text style={styles.payTitle}>Pay at the visit</Text>
              <Text style={styles.payDesc}>Cash or MoMo to the health professional</Text>
            </View>
          </TouchableOpacity>
          {catalog.onlinePayment ? (
            <TouchableOpacity style={[styles.payOption, payOnline && styles.payOptionActive]} onPress={() => setPayOnline(true)}>
              <MaterialCommunityIcons name={payOnline ? 'radiobox-marked' : 'radiobox-blank'} size={20} color={med.primary} />
              <View style={{ flex: 1 }}>
                <Text style={styles.payTitle}>Pay now — MoMo or card</Text>
                <Text style={styles.payDesc}>Secure checkout with Paystack</Text>
              </View>
            </TouchableOpacity>
          ) : null}

          {selectedService ? (
            <View style={styles.summary}>
              <Text style={styles.summaryText}>
                {selectedService.name} · <Text style={styles.bold}>{selectedService.feeDisplay}</Text>
              </Text>
              <Text style={styles.summaryHint}>
                Final price is confirmed before the visit (e.g. for supplies or long distances).
              </Text>
            </View>
          ) : null}

          {formError ? <Text style={styles.formError}>{formError}</Text> : null}
          <TouchableOpacity style={[styles.primaryBtn, busy && { opacity: 0.7 }]} onPress={submit} disabled={busy}>
            {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>Request home visit</Text>}
          </TouchableOpacity>
        </View>
      ) : null}

      {catalog && tab === 'mine' ? (
        <View>
          {!visits.length ? (
            <View style={styles.empty}>
              <MaterialCommunityIcons name="home-heart" size={40} color={med.textMuted} />
              <Text style={styles.body}>No home visits yet.</Text>
              <TouchableOpacity style={styles.primaryBtn} onPress={() => setTab('book')}>
                <Text style={styles.primaryBtnText}>Book a visit</Text>
              </TouchableOpacity>
            </View>
          ) : null}
          {visits.map((v) => {
            const color = STATUS_COLORS[v.status] || med.textMuted;
            const working = rowBusy === v.id;
            return (
              <View key={v.id} style={styles.visitCard}>
                <View style={styles.visitHeader}>
                  <Text style={styles.serviceName}>{v.service.name}</Text>
                  <View style={[styles.statusPill, { backgroundColor: `${color}22` }]}>
                    <Text style={[styles.statusText, { color }]}>{v.statusLabel}</Text>
                  </View>
                </View>
                <Text style={styles.meta}>
                  {v.referenceCode} · {v.scheduledDateLabel}, {v.timeWindowLabel}
                </Text>
                <Text style={styles.meta}>
                  For {v.patientName} · {v.area || v.address}
                </Text>
                <Text style={styles.meta}>
                  {v.amountDisplay} · {PAYMENT_LABELS[v.paymentStatus] || v.paymentStatus}
                </Text>

                {v.provider ? (
                  <View style={styles.providerBox}>
                    <MaterialCommunityIcons name="account-heart" size={20} color={med.primary} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.payTitle}>{v.provider.name}</Text>
                      <Text style={styles.payDesc}>{v.provider.profession}</Text>
                    </View>
                    {v.provider.phone ? (
                      <TouchableOpacity style={styles.callBtn} onPress={() => Linking.openURL(`tel:${v.provider.phone}`)}>
                        <MaterialCommunityIcons name="phone" size={16} color="#fff" />
                        <Text style={styles.callText}>Call</Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                ) : v.status === 'requested' ? (
                  <Text style={styles.hint}>We’re finding an available health professional near you.</Text>
                ) : null}

                {v.visitSummary ? (
                  <View style={styles.summary}>
                    <Text style={styles.payTitle}>Visit notes</Text>
                    <Text style={styles.body}>{v.visitSummary}</Text>
                  </View>
                ) : null}

                <View style={styles.actions}>
                  {working ? <LogoLoader size={36} /> : null}
                  {!working && v.canPayOnline && catalog.onlinePayment ? (
                    <TouchableOpacity style={styles.smallBtn} onPress={() => onPay(v)}>
                      <Text style={styles.smallBtnText}>Pay {v.amountDisplay} now</Text>
                    </TouchableOpacity>
                  ) : null}
                  {!working && v.paymentStatus === 'pending' ? (
                    <TouchableOpacity onPress={() => onCheckPayment(v)}>
                      <Text style={styles.link}>I’ve paid — confirm</Text>
                    </TouchableOpacity>
                  ) : null}
                  {!working && v.canCancel ? (
                    <TouchableOpacity onPress={() => onCancel(v)}>
                      <Text style={styles.cancel}>Cancel</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              </View>
            );
          })}
        </View>
      ) : null}
    </HealthFeatureLayout>
  );
}

const createStyles = (med) =>
  StyleSheet.create({
    tabs: { flexDirection: 'row', gap: 8, marginBottom: 14 },
    tab: { flex: 1, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: med.cardBorder, alignItems: 'center' },
    tabActive: { backgroundColor: med.primary, borderColor: med.primary },
    tabText: { color: med.text, fontWeight: '600' },
    tabTextActive: { color: '#fff' },
    emergency: {
      flexDirection: 'row',
      gap: 8,
      padding: 12,
      borderRadius: 12,
      backgroundColor: 'rgba(239,68,68,0.1)',
      borderWidth: 1,
      borderColor: 'rgba(239,68,68,0.3)',
      marginBottom: 6,
    },
    emergencyText: { flex: 1, color: med.text, fontSize: 13, lineHeight: 18 },
    section: { color: med.text, fontWeight: '700', fontSize: 15, marginTop: 18, marginBottom: 10 },
    serviceCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      backgroundColor: med.card,
      borderRadius: 14,
      padding: 12,
      marginBottom: 8,
      borderWidth: 1,
      borderColor: med.cardBorder,
    },
    serviceCardActive: { borderColor: med.primary, borderWidth: 2 },
    serviceIcon: {
      width: 42,
      height: 42,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: med.primaryGlow,
    },
    serviceName: { color: med.text, fontWeight: '700', fontSize: 15, flexShrink: 1 },
    serviceDesc: { color: med.textMuted, fontSize: 12, marginTop: 2, lineHeight: 16 },
    serviceFee: { color: med.primary, fontSize: 12, fontWeight: '700', marginTop: 4 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 20, borderWidth: 1, borderColor: med.cardBorder, backgroundColor: med.card },
    chipActive: { backgroundColor: med.primary, borderColor: med.primary },
    chipText: { color: med.text, fontSize: 13 },
    chipTextActive: { color: '#fff', fontWeight: '700' },
    input: {
      backgroundColor: med.inputBg || med.card,
      borderWidth: 1,
      borderColor: med.cardBorder,
      borderRadius: 12,
      padding: 12,
      color: med.text,
      marginTop: 8,
    },
    multiline: { minHeight: 80, textAlignVertical: 'top' },
    locBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      padding: 12,
      borderRadius: 12,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: med.primary,
    },
    locText: { color: med.primary, fontWeight: '600', flex: 1 },
    payOption: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      padding: 12,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: med.cardBorder,
      backgroundColor: med.card,
      marginBottom: 8,
    },
    payOptionActive: { borderColor: med.primary },
    payTitle: { color: med.text, fontWeight: '700' },
    payDesc: { color: med.textMuted, fontSize: 12, marginTop: 2 },
    summary: { marginTop: 10, padding: 12, borderRadius: 12, backgroundColor: med.primaryGlow },
    summaryText: { color: med.text },
    summaryHint: { color: med.textMuted, fontSize: 12, marginTop: 4 },
    bold: { fontWeight: '700' },
    formError: { color: '#EF4444', marginTop: 12 },
    primaryBtn: { marginTop: 16, backgroundColor: med.primary, borderRadius: 12, padding: 15, alignItems: 'center' },
    primaryBtnText: { color: '#fff', fontWeight: '700', fontSize: 15 },
    notice: { padding: 12, borderRadius: 12, backgroundColor: 'rgba(34,197,94,0.12)', marginBottom: 12 },
    noticeText: { color: med.text, lineHeight: 19 },
    errorBox: { padding: 12, borderRadius: 12, backgroundColor: 'rgba(239,68,68,0.1)', marginBottom: 12 },
    errorText: { color: '#EF4444' },
    link: { color: med.primary, fontWeight: '700', marginTop: 4 },
    empty: { alignItems: 'center', paddingVertical: 32, gap: 8 },
    body: { color: med.text, lineHeight: 19, marginTop: 4 },
    hint: { color: med.textMuted, fontSize: 13, marginTop: 8, fontStyle: 'italic' },
    visitCard: { backgroundColor: med.card, borderRadius: 14, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: med.cardBorder },
    visitHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
    statusPill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 },
    statusText: { fontSize: 11, fontWeight: '700' },
    meta: { color: med.textMuted, fontSize: 13, marginTop: 4 },
    providerBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      marginTop: 10,
      padding: 10,
      borderRadius: 12,
      backgroundColor: med.primaryGlow,
    },
    callBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#22C55E', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
    callText: { color: '#fff', fontWeight: '700' },
    actions: { flexDirection: 'row', alignItems: 'center', gap: 16, marginTop: 12, flexWrap: 'wrap' },
    smallBtn: { backgroundColor: med.primary, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 10 },
    smallBtnText: { color: '#fff', fontWeight: '700' },
    cancel: { color: '#EF4444', fontWeight: '700' },
  });
