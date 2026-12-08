import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import NotificationBell from '../Components/NotificationBell';
import ThemeToggleButton from '../Components/ThemeToggleButton';
import { useAuth } from '../Context/AuthContext';
import { useMedTheme } from '../hooks/useMedTheme';
import { declineVisit, fetchProviderProfile, fetchProviderVisits, updateVisitStatus } from '../services/providerApi';
import { resetToRoute } from '../utils/navigationHelpers';
import LogoLoader from '../Components/LogoLoader';

const STATUS_COLORS = {
  confirmed: '#3B82F6',
  on_the_way: '#6366F1',
  in_progress: '#8B5CF6',
  completed: '#22C55E',
  no_show: '#EF4444',
};

/** Next step button for each status. */
const NEXT_STEP = {
  confirmed: { status: 'on_the_way', label: 'I’m on my way', icon: 'car' },
  on_the_way: { status: 'in_progress', label: 'Arrived — start visit', icon: 'home-import-outline' },
  in_progress: { status: 'completed', label: 'Complete visit', icon: 'check-circle' },
};

function whatsappUrl(phone) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (digits.startsWith('0') && digits.length === 10) digits = `233${digits.slice(1)}`;
  return `https://wa.me/${digits}`;
}

function askReason(title, message, onSubmit) {
  if (Platform.OS === 'web') {
    if (typeof window === 'undefined') return;
    const reason = window.prompt(`${title}\n\n${message}`, '');
    if (reason !== null) onSubmit(reason);
    return;
  }
  if (Alert.prompt) {
    Alert.prompt(title, message, (text) => onSubmit(text || ''));
    return;
  }
  Alert.alert(title, message, [
    { text: 'Back', style: 'cancel' },
    { text: 'Hand back', style: 'destructive', onPress: () => onSubmit('') },
  ]);
}

export default function ProviderDashboardScreen() {
  const navigation = useNavigation();
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const { user, logout } = useAuth();

  const [scope, setScope] = useState('upcoming');
  const [profile, setProfile] = useState(null);
  const [visits, setVisits] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState('');
  const [notice, setNotice] = useState('');
  const [rowBusy, setRowBusy] = useState(null);

  // Completion sheet
  const [completing, setCompleting] = useState(null);
  const [notes, setNotes] = useState('');
  const [cashCollected, setCashCollected] = useState(true);
  const [sheetError, setSheetError] = useState('');

  const load = useCallback(
    async (which = scope) => {
      setError('');
      setErrorCode('');
      try {
        const [me, list] = await Promise.all([fetchProviderProfile(), fetchProviderVisits(which)]);
        setProfile(me);
        setVisits(list.visits || []);
      } catch (e) {
        setError(e.message);
        setErrorCode(e.code || '');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [scope]
  );

  useFocusEffect(
    useCallback(() => {
      load(scope);
    }, [load, scope])
  );

  // New or opened alerts (e.g. a visit just assigned): refresh the list straight away.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.addEventListener) return undefined;
    const refresh = () => load(scope);
    window.addEventListener('eh-notification', refresh);
    window.addEventListener('eh-notification-opened', refresh);
    return () => {
      window.removeEventListener('eh-notification', refresh);
      window.removeEventListener('eh-notification-opened', refresh);
    };
  }, [load, scope]);

  const switchScope = (next) => {
    setScope(next);
    setLoading(true);
    setVisits([]);
  };

  const signOut = async () => {
    await logout();
    resetToRoute(navigation, 'Auth');
  };

  const advance = async (v) => {
    const step = NEXT_STEP[v.status];
    if (!step) return;
    if (step.status === 'completed') {
      setCompleting(v);
      setNotes('');
      setCashCollected(v.collectOnVisit);
      setSheetError('');
      return;
    }
    setRowBusy(v.id);
    setNotice('');
    try {
      await updateVisitStatus(v.id, { status: step.status });
      setNotice(
        step.status === 'on_the_way'
          ? `${v.patientName} has been told you’re on the way.`
          : `Visit ${v.referenceCode} started.`
      );
      await load();
    } catch (e) {
      setNotice(e.message);
    } finally {
      setRowBusy(null);
    }
  };

  const submitCompletion = async () => {
    if (notes.trim().length < 5) {
      setSheetError('Write a short note for the patient (findings, advice, follow-up).');
      return;
    }
    setRowBusy(completing.id);
    setSheetError('');
    try {
      await updateVisitStatus(completing.id, {
        status: 'completed',
        visitSummary: notes.trim(),
        cashCollected: completing.collectOnVisit ? cashCollected : false,
      });
      setNotice(`Visit ${completing.referenceCode} completed. Thank you!`);
      setCompleting(null);
      await load();
    } catch (e) {
      setSheetError(e.message);
    } finally {
      setRowBusy(null);
    }
  };

  const handBack = (v) =>
    askReason('Can’t attend this visit?', 'It goes back to the admin to re-assign. Reason (optional):', async (reason) => {
      setRowBusy(v.id);
      try {
        await declineVisit(v.id, reason);
        setNotice(`Visit ${v.referenceCode} handed back to the admin.`);
        await load();
      } catch (e) {
        setNotice(e.message);
      } finally {
        setRowBusy(null);
      }
    });

  const notProvider = errorCode === 'NOT_PROVIDER' || errorCode === 'PROVIDER_INACTIVE';
  const stats = profile?.stats || {};

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.hello}>Health professional</Text>
          <Text style={styles.name} numberOfLines={1}>
            {profile?.provider?.fullName || user?.fullName || 'Dashboard'}
          </Text>
          {profile?.provider?.profession ? <Text style={styles.profession}>{profile.provider.profession}</Text> : null}
        </View>
        <NotificationBell style={{ marginRight: 8 }} />
        <ThemeToggleButton compact />
        <TouchableOpacity style={styles.signOut} onPress={signOut}>
          <MaterialCommunityIcons name="logout" size={18} color={med.text} />
          <Text style={styles.signOutText}>Sign out</Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} />}
      >
        <View style={styles.statsRow}>
          {[
            ['Today', stats.today, 'calendar-today'],
            ['Upcoming', stats.upcoming, 'calendar-clock'],
            ['Completed', stats.completed, 'check-decagram'],
          ].map(([label, value, icon]) => (
            <View key={label} style={styles.stat}>
              <MaterialCommunityIcons name={icon} size={18} color={med.primary} />
              <Text style={styles.statValue}>{value ?? '–'}</Text>
              <Text style={styles.statLabel}>{label}</Text>
            </View>
          ))}
        </View>

        <View style={styles.tabs}>
          {[
            ['upcoming', 'My visits'],
            ['completed', 'Completed'],
          ].map(([id, label]) => (
            <TouchableOpacity key={id} style={[styles.tab, scope === id && styles.tabActive]} onPress={() => switchScope(id)}>
              <Text style={[styles.tabText, scope === id && styles.tabTextActive]}>{label}</Text>
            </TouchableOpacity>
          ))}
          <TouchableOpacity style={styles.refresh} onPress={() => { setLoading(true); load(); }}>
            <MaterialCommunityIcons name="refresh" size={20} color={med.primary} />
          </TouchableOpacity>
        </View>

        {notice ? (
          <View style={styles.notice}>
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        ) : null}

        {error ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
            {notProvider ? (
              <TouchableOpacity onPress={() => resetToRoute(navigation, 'MedicalHome')}>
                <Text style={styles.link}>Go to the patient app</Text>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity onPress={() => load()}>
                <Text style={styles.link}>Try again</Text>
              </TouchableOpacity>
            )}
          </View>
        ) : null}

        {loading ? <LogoLoader size={36} style={{ marginTop: 24 }} /> : null}

        {!loading && !error && !visits.length ? (
          <View style={styles.empty}>
            <MaterialCommunityIcons name={scope === 'upcoming' ? 'calendar-blank' : 'clipboard-check-outline'} size={40} color={med.textMuted} />
            <Text style={styles.emptyText}>
              {scope === 'upcoming'
                ? 'No visits assigned to you right now. New assignments appear here (and on WhatsApp).'
                : 'No completed visits yet.'}
            </Text>
          </View>
        ) : null}

        {visits.map((v) => {
          const color = STATUS_COLORS[v.status] || med.textMuted;
          const step = NEXT_STEP[v.status];
          const busy = rowBusy === v.id;
          return (
            <View key={v.id} style={[styles.card, v.isToday && scope === 'upcoming' && styles.cardToday]}>
              <View style={styles.cardHead}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.when}>
                    {v.isToday ? 'TODAY · ' : ''}
                    {v.scheduledDateLabel} · {v.timeWindowLabel}
                  </Text>
                  <Text style={styles.service}>{v.service.name}</Text>
                </View>
                <View style={[styles.pill, { backgroundColor: `${color}22` }]}>
                  <Text style={[styles.pillText, { color }]}>{v.statusLabel}</Text>
                </View>
              </View>

              <View style={styles.row}>
                <MaterialCommunityIcons name="account" size={18} color={med.textMuted} />
                <Text style={styles.rowText}>
                  <Text style={styles.bold}>{v.patientName}</Text> · {v.patientPhone}
                </Text>
              </View>
              <View style={styles.row}>
                <MaterialCommunityIcons name="map-marker" size={18} color={med.textMuted} />
                <Text style={styles.rowText}>
                  {v.address}
                  {v.area && !String(v.address || '').toLowerCase().includes(v.area.toLowerCase()) ? `, ${v.area}` : ''}
                  {v.landmark ? `\nLandmark: ${v.landmark}` : ''}
                  {v.gpsAddress ? `\nGhanaPost GPS: ${v.gpsAddress}` : ''}
                </Text>
              </View>
              {v.reason ? (
                <View style={styles.row}>
                  <MaterialCommunityIcons name="note-text-outline" size={18} color={med.textMuted} />
                  <Text style={styles.rowText}>{v.reason}</Text>
                </View>
              ) : null}
              <View style={styles.row}>
                <MaterialCommunityIcons name="cash" size={18} color={v.collectOnVisit ? '#F59E0B' : '#22C55E'} />
                <Text style={[styles.rowText, styles.bold, { color: v.collectOnVisit ? '#F59E0B' : '#22C55E' }]}>
                  {v.collectOnVisit ? `Collect ${v.amountDisplay} (cash or MoMo)` : `Paid online · ${v.amountDisplay}`}
                </Text>
              </View>

              {scope === 'completed' && v.visitSummary ? (
                <View style={styles.summary}>
                  <Text style={styles.bold}>Your notes</Text>
                  <Text style={styles.rowText}>{v.visitSummary}</Text>
                </View>
              ) : null}

              {scope === 'upcoming' ? (
                <>
                  <View style={styles.quick}>
                    <TouchableOpacity style={styles.quickBtn} onPress={() => Linking.openURL(`tel:${v.patientPhone}`)}>
                      <MaterialCommunityIcons name="phone" size={18} color={med.primary} />
                      <Text style={styles.quickText}>Call</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.quickBtn} onPress={() => Linking.openURL(whatsappUrl(v.patientPhone))}>
                      <MaterialCommunityIcons name="whatsapp" size={18} color="#22C55E" />
                      <Text style={styles.quickText}>WhatsApp</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.quickBtn} onPress={() => Linking.openURL(v.mapUrl)}>
                      <MaterialCommunityIcons name="map-search" size={18} color={med.primary} />
                      <Text style={styles.quickText}>Directions</Text>
                    </TouchableOpacity>
                  </View>
                  {busy ? (
                    <LogoLoader size={36} style={{ marginTop: 12 }} />
                  ) : (
                    <>
                      {step ? (
                        <TouchableOpacity style={styles.primaryBtn} onPress={() => advance(v)}>
                          <MaterialCommunityIcons name={step.icon} size={18} color="#fff" />
                          <Text style={styles.primaryBtnText}>{step.label}</Text>
                        </TouchableOpacity>
                      ) : null}
                      {v.status === 'confirmed' ? (
                        <TouchableOpacity onPress={() => handBack(v)} style={{ alignItems: 'center', marginTop: 10 }}>
                          <Text style={styles.cancel}>Can’t attend this visit</Text>
                        </TouchableOpacity>
                      ) : null}
                    </>
                  )}
                </>
              ) : null}
            </View>
          );
        })}
      </ScrollView>

      <Modal visible={!!completing} transparent animationType="slide" onRequestClose={() => setCompleting(null)}>
        <View style={styles.overlay}>
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>Complete {completing?.referenceCode}</Text>
            <Text style={styles.sheetSub}>
              {completing?.service?.name} · {completing?.patientName}
            </Text>
            <Text style={styles.label}>Visit notes for the patient</Text>
            <TextInput
              style={styles.input}
              multiline
              placeholder="e.g. BP 130/85, blood sugar 7.2. Wound clean, dressing changed. Continue medication; review in 3 days."
              placeholderTextColor={med.textMuted}
              value={notes}
              onChangeText={setNotes}
            />
            {completing?.collectOnVisit ? (
              <TouchableOpacity style={styles.checkRow} onPress={() => setCashCollected((x) => !x)}>
                <MaterialCommunityIcons
                  name={cashCollected ? 'checkbox-marked' : 'checkbox-blank-outline'}
                  size={22}
                  color={med.primary}
                />
                <Text style={styles.rowText}>I collected {completing.amountDisplay} from the patient</Text>
              </TouchableOpacity>
            ) : null}
            {sheetError ? <Text style={styles.errorText}>{sheetError}</Text> : null}
            <TouchableOpacity style={styles.primaryBtn} onPress={submitCompletion} disabled={rowBusy === completing?.id}>
              {rowBusy === completing?.id ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.primaryBtnText}>Mark visit completed</Text>
              )}
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setCompleting(null)} style={{ alignItems: 'center', padding: 12 }}>
              <Text style={styles.muted}>Not yet</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const createStyles = (med) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: med.bg },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 16,
      paddingTop: 8,
      paddingBottom: 12,
      borderBottomWidth: 1,
      borderBottomColor: med.cardBorder,
    },
    hello: { color: med.primary, fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
    name: { color: med.text, fontSize: 20, fontWeight: '800', marginTop: 2 },
    profession: { color: med.textMuted, fontSize: 13 },
    signOut: { flexDirection: 'row', alignItems: 'center', gap: 4, padding: 8, borderRadius: 10, borderWidth: 1, borderColor: med.cardBorder },
    signOutText: { color: med.text, fontSize: 12, fontWeight: '600' },
    content: { padding: 16, paddingBottom: 40 },
    statsRow: { flexDirection: 'row', gap: 10, marginBottom: 14 },
    stat: { flex: 1, backgroundColor: med.card, borderRadius: 14, padding: 12, borderWidth: 1, borderColor: med.cardBorder, alignItems: 'center' },
    statValue: { color: med.text, fontSize: 22, fontWeight: '800', marginTop: 4 },
    statLabel: { color: med.textMuted, fontSize: 12 },
    tabs: { flexDirection: 'row', gap: 8, marginBottom: 12, alignItems: 'center' },
    tab: { flex: 1, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: med.cardBorder, alignItems: 'center' },
    tabActive: { backgroundColor: med.primary, borderColor: med.primary },
    tabText: { color: med.text, fontWeight: '600' },
    tabTextActive: { color: '#fff' },
    refresh: { padding: 10, borderRadius: 10, borderWidth: 1, borderColor: med.cardBorder },
    notice: { padding: 12, borderRadius: 12, backgroundColor: 'rgba(34,197,94,0.12)', marginBottom: 12 },
    noticeText: { color: med.text, lineHeight: 19 },
    errorBox: { padding: 12, borderRadius: 12, backgroundColor: 'rgba(239,68,68,0.1)', marginBottom: 12 },
    errorText: { color: '#EF4444', marginTop: 4 },
    link: { color: med.primary, fontWeight: '700', marginTop: 6 },
    empty: { alignItems: 'center', paddingVertical: 40, gap: 10 },
    emptyText: { color: med.textMuted, textAlign: 'center', lineHeight: 20, maxWidth: 300 },
    card: { backgroundColor: med.card, borderRadius: 16, padding: 14, marginBottom: 12, borderWidth: 1, borderColor: med.cardBorder },
    cardToday: { borderColor: med.primary, borderWidth: 2 },
    cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginBottom: 8 },
    when: { color: med.primary, fontSize: 12, fontWeight: '700' },
    service: { color: med.text, fontSize: 16, fontWeight: '800', marginTop: 2 },
    pill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 },
    pillText: { fontSize: 11, fontWeight: '700' },
    row: { flexDirection: 'row', gap: 8, marginTop: 6, alignItems: 'flex-start' },
    rowText: { color: med.text, flex: 1, lineHeight: 19 },
    bold: { fontWeight: '700', color: med.text },
    muted: { color: med.textMuted },
    summary: { marginTop: 10, padding: 10, borderRadius: 12, backgroundColor: med.primaryGlow },
    quick: { flexDirection: 'row', gap: 8, marginTop: 12 },
    quickBtn: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingVertical: 10,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: med.cardBorder,
    },
    quickText: { color: med.text, fontWeight: '600', fontSize: 13 },
    primaryBtn: {
      flexDirection: 'row',
      gap: 8,
      justifyContent: 'center',
      alignItems: 'center',
      marginTop: 12,
      backgroundColor: med.primary,
      borderRadius: 12,
      padding: 14,
    },
    primaryBtnText: { color: '#fff', fontWeight: '700', fontSize: 15 },
    cancel: { color: '#EF4444', fontWeight: '600' },
    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
    sheet: { backgroundColor: med.bgElevated || med.card, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20 },
    sheetTitle: { color: med.text, fontSize: 18, fontWeight: '800' },
    sheetSub: { color: med.textMuted, marginTop: 2, marginBottom: 12 },
    label: { color: med.text, fontWeight: '600', marginBottom: 6 },
    input: {
      minHeight: 100,
      textAlignVertical: 'top',
      backgroundColor: med.inputBg || med.card,
      borderWidth: 1,
      borderColor: med.cardBorder,
      borderRadius: 12,
      padding: 12,
      color: med.text,
    },
    checkRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 },
  });
