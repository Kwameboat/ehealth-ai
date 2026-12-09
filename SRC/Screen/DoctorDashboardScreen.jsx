import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal, Platform, RefreshControl, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import LogoLoader from '../Components/LogoLoader';
import NotificationBell from '../Components/NotificationBell';
import ThemeToggleButton from '../Components/ThemeToggleButton';
import { useAuth } from '../Context/AuthContext';
import { useMedTheme } from '../hooks/useMedTheme';
import {
  fetchDoctorConsultations,
  fetchDoctorProfile,
  setDoctorConsultationStatus,
  startDoctorCall,
} from '../services/consultationApi';
import { resetToRoute } from '../utils/navigationHelpers';

const STATUS = {
  pending: ['Booked', '#3B82F6'],
  confirmed: ['Booked', '#3B82F6'],
  scheduled: ['Booked', '#3B82F6'],
  completed: ['Completed', '#22C55E'],
  no_show: ['No-show', '#EF4444'],
  cancelled: ['Cancelled', '#94A3B8'],
};

function whenLabel(iso) {
  const d = new Date(iso);
  const today = new Date();
  const tomorrow = new Date(Date.now() + 86400000);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `TODAY · ${time}`;
  if (d.toDateString() === tomorrow.toDateString()) return `TOMORROW · ${time}`;
  return `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} · ${time}`;
}

function confirmBox(title, message, onYes) {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    if (window.confirm(`${title}\n\n${message}`)) onYes();
    return;
  }
  require('react-native').Alert.alert(title, message, [
    { text: 'Back', style: 'cancel' },
    { text: 'Yes', style: 'destructive', onPress: onYes },
  ]);
}

export default function DoctorDashboardScreen() {
  const navigation = useNavigation();
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const { user, logout } = useAuth();

  const [scope, setScope] = useState('upcoming');
  const [profile, setProfile] = useState(null);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState('');
  const [notice, setNotice] = useState('');
  const [rowBusy, setRowBusy] = useState(null);
  const [, setTick] = useState(0);
  const [completing, setCompleting] = useState(null);
  const [notes, setNotes] = useState('');

  const load = useCallback(
    async (which = scope) => {
      setError('');
      setErrorCode('');
      try {
        const [me, list] = await Promise.all([fetchDoctorProfile(), fetchDoctorConsultations(which)]);
        setProfile(me);
        setItems(list.consultations || []);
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

  // Re-check every 30 s so "Start video call" appears when the room opens.
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.addEventListener) return undefined;
    const refresh = () => load(scope);
    window.addEventListener('eh-notification', refresh);
    return () => window.removeEventListener('eh-notification', refresh);
  }, [load, scope]);

  const switchScope = (next) => {
    setScope(next);
    setLoading(true);
    setItems([]);
  };

  const signOut = async () => {
    await logout();
    resetToRoute(navigation, 'Auth');
  };

  const startCall = async (c) => {
    setRowBusy(c.id);
    setNotice('');
    try {
      await startDoctorCall(c.id);
    } catch (e) {
      setNotice(e.message);
      setRowBusy(null);
    }
  };

  const markNoShow = (c) =>
    confirmBox('Mark as no-show?', `${c.patientName} did not join the call.`, async () => {
      setRowBusy(c.id);
      try {
        await setDoctorConsultationStatus(c.id, 'no_show');
        setNotice(`Marked ${c.patientName} as no-show.`);
        await load();
      } catch (e) {
        setNotice(e.message);
      } finally {
        setRowBusy(null);
      }
    });

  const submitComplete = async () => {
    setRowBusy(completing.id);
    try {
      await setDoctorConsultationStatus(completing.id, 'completed', notes.trim() || undefined);
      setNotice(`Consultation with ${completing.patientName} completed.`);
      setCompleting(null);
      await load();
    } catch (e) {
      setNotice(e.message);
    } finally {
      setRowBusy(null);
    }
  };

  const notDoctor = errorCode === 'NOT_DOCTOR' || errorCode === 'DOCTOR_INACTIVE';
  const stats = profile?.stats || {};
  const now = Date.now();

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.hello}>Doctor</Text>
          <Text style={styles.name} numberOfLines={1}>
            {profile?.doctor?.fullName || user?.fullName || 'Dashboard'}
          </Text>
          {profile?.doctor?.specialty ? <Text style={styles.sub}>{profile.doctor.specialty}</Text> : null}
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
            ['upcoming', 'Appointments'],
            ['past', 'Past'],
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
            {notDoctor ? (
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

        {!loading && !error && !items.length ? (
          <View style={styles.empty}>
            <MaterialCommunityIcons name="video-off-outline" size={40} color={med.textMuted} />
            <Text style={styles.emptyText}>
              {scope === 'upcoming' ? 'No video consultations booked yet. New bookings appear here.' : 'No past consultations yet.'}
            </Text>
          </View>
        ) : null}

        {items.map((c) => {
          const [label, color] = STATUS[c.status] || [c.status, med.textMuted];
          const open = now >= new Date(c.callOpensAt).getTime() && now <= new Date(c.callClosesAt).getTime();
          const active = ['pending', 'confirmed', 'scheduled'].includes(c.status);
          const busy = rowBusy === c.id;
          const opensIn = Math.ceil((new Date(c.callOpensAt).getTime() - now) / 60000);
          return (
            <View key={c.id} style={[styles.card, active && open && styles.cardLive]}>
              <View style={styles.cardHead}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.when}>{whenLabel(c.scheduledAt)} · {c.durationMin} min</Text>
                  <Text style={styles.patient}>{c.patientName}</Text>
                </View>
                <View style={[styles.pill, { backgroundColor: `${color}22` }]}>
                  <Text style={[styles.pillText, { color }]}>{label}</Text>
                </View>
              </View>
              {c.chiefComplaint ? (
                <View style={styles.row}>
                  <MaterialCommunityIcons name="note-text-outline" size={18} color={med.textMuted} />
                  <Text style={styles.rowText}>{c.chiefComplaint}</Text>
                </View>
              ) : null}
              {c.callStartedAt ? (
                <View style={styles.row}>
                  <MaterialCommunityIcons name="video-check-outline" size={18} color="#22C55E" />
                  <Text style={styles.rowText}>Call started {new Date(c.callStartedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>
                </View>
              ) : null}
              {c.notes ? (
                <View style={styles.row}>
                  <MaterialCommunityIcons name="clipboard-text-outline" size={18} color={med.textMuted} />
                  <Text style={styles.rowText}>{c.notes}</Text>
                </View>
              ) : null}

              {active ? (
                <>
                  <TouchableOpacity
                    style={[styles.primaryBtn, (!open || busy) && styles.btnDisabled]}
                    onPress={() => startCall(c)}
                    disabled={!open || busy}
                  >
                    <MaterialCommunityIcons name="video" size={20} color="#fff" />
                    <Text style={styles.primaryBtnText}>
                      {busy ? 'Opening…' : open ? 'Start video call' : opensIn > 0 ? `Video room opens in ${opensIn >= 120 ? `${Math.round(opensIn / 60)} h` : `${opensIn} min`}` : 'Call time has passed'}
                    </Text>
                  </TouchableOpacity>
                  <View style={styles.quick}>
                    <TouchableOpacity style={styles.quickBtn} onPress={() => { setCompleting(c); setNotes(c.notes || ''); }}>
                      <MaterialCommunityIcons name="check-circle-outline" size={18} color={med.text} />
                      <Text style={styles.quickText}>Complete</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.quickBtn} onPress={() => markNoShow(c)}>
                      <MaterialCommunityIcons name="account-cancel-outline" size={18} color={med.text} />
                      <Text style={styles.quickText}>No-show</Text>
                    </TouchableOpacity>
                  </View>
                </>
              ) : null}
            </View>
          );
        })}
      </ScrollView>

      <Modal visible={!!completing} animationType="slide" transparent onRequestClose={() => setCompleting(null)}>
        <View style={styles.overlay}>
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>Complete consultation</Text>
            <Text style={styles.sheetSub}>{completing?.patientName}</Text>
            <Text style={styles.label}>Private notes (optional, only you and admin see them)</Text>
            <TextInput
              style={styles.input}
              multiline
              value={notes}
              onChangeText={setNotes}
              placeholder="Findings, advice, follow-up"
              placeholderTextColor={med.textMuted}
            />
            <TouchableOpacity style={styles.primaryBtn} onPress={submitComplete} disabled={rowBusy === completing?.id}>
              <Text style={styles.primaryBtnText}>{rowBusy === completing?.id ? 'Saving…' : 'Mark completed'}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={{ alignItems: 'center', padding: 12 }} onPress={() => setCompleting(null)}>
              <Text style={styles.muted}>Back</Text>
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
    header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: med.cardBorder },
    hello: { color: med.primary, fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
    name: { color: med.text, fontSize: 20, fontWeight: '800', marginTop: 2 },
    sub: { color: med.textMuted, fontSize: 13 },
    signOut: { flexDirection: 'row', alignItems: 'center', gap: 4, padding: 8, borderRadius: 10, borderWidth: 1, borderColor: med.cardBorder },
    signOutText: { color: med.text, fontSize: 12, fontWeight: '600' },
    content: { padding: 16, paddingBottom: 40, width: '100%', maxWidth: 720, alignSelf: 'center' },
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
    cardLive: { borderColor: med.primary, borderWidth: 2 },
    cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginBottom: 4 },
    when: { color: med.primary, fontSize: 12, fontWeight: '700' },
    patient: { color: med.text, fontSize: 16, fontWeight: '800', marginTop: 2 },
    pill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 },
    pillText: { fontSize: 11, fontWeight: '700' },
    row: { flexDirection: 'row', gap: 8, marginTop: 6, alignItems: 'flex-start' },
    rowText: { color: med.text, flex: 1, lineHeight: 19 },
    muted: { color: med.textMuted },
    primaryBtn: { flexDirection: 'row', gap: 8, justifyContent: 'center', alignItems: 'center', marginTop: 12, backgroundColor: med.primary, borderRadius: 12, padding: 14 },
    primaryBtnText: { color: '#fff', fontWeight: '700', fontSize: 15 },
    btnDisabled: { opacity: 0.55 },
    quick: { flexDirection: 'row', gap: 8, marginTop: 10 },
    quickBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: med.cardBorder },
    quickText: { color: med.text, fontWeight: '600', fontSize: 13 },
    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
    sheet: { backgroundColor: med.bgElevated || med.card, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20 },
    sheetTitle: { color: med.text, fontSize: 18, fontWeight: '800' },
    sheetSub: { color: med.textMuted, marginTop: 2, marginBottom: 12 },
    label: { color: med.text, fontWeight: '600', marginBottom: 6 },
    input: { minHeight: 100, textAlignVertical: 'top', backgroundColor: med.bg, borderWidth: 1, borderColor: med.cardBorder, borderRadius: 12, padding: 12, color: med.text },
  });
