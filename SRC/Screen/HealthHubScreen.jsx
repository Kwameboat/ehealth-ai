import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import ScreenHeaderBar from '../Components/ScreenHeaderBar';
import { useMedTheme } from '../hooks/useMedTheme';

const SECTIONS = [
  {
    title: 'Care for you',
    items: [
      { id: 'homevisit', title: 'Home Visits', desc: 'Nurse, doctor or lab at your door', icon: 'home-heart', screen: 'HomeVisit', color: '#14B8A6' },
      { id: 'doctors', title: 'Video Consultation', desc: 'Talk to a doctor by video', icon: 'video', screen: 'DoctorConsult', color: '#6366F1' },
      { id: 'facilities', title: 'Find Care Near You', desc: 'Pharmacy, lab, clinic, hospital', icon: 'map-marker-radius', screen: 'FacilityFinder', color: '#06B6D4' },
      { id: 'delivery', title: 'Medicine Delivery', desc: 'Pay with MoMo, get it delivered', icon: 'truck-delivery', screen: 'MedicineDelivery', color: '#22C55E' },
    ],
  },
  {
    title: 'Track your health',
    items: [
      { id: 'bp', title: 'BP Tracker', desc: 'Log blood pressure', icon: 'heart-pulse', screen: 'BpTracker', color: '#EF4444' },
      { id: 'reminders', title: 'Medication Reminders', desc: 'Daily dose times', icon: 'alarm', screen: 'MedicationReminders', color: '#3B82F6' },
      { id: 'family', title: 'Family Profiles', desc: 'Care for loved ones', icon: 'account-group', screen: 'FamilyProfiles', color: '#8B5CF6' },
      { id: 'scan', title: 'Medicine Scanner', desc: 'Identify pills & packs', icon: 'pill', screen: 'MedicineRecognition', color: '#EC4899' },
    ],
  },
  {
    title: 'Ask & learn',
    items: [
      { id: 'nhis', title: 'NHIS Assistant', desc: 'Coverage & benefits', icon: 'card-account-details', screen: 'HealthChatFeature', params: { mode: 'nhis' }, color: '#10B981' },
      { id: 'diet', title: 'Ghana Diet Coach', desc: 'Meals for diabetes & BP', icon: 'food-apple', screen: 'HealthChatFeature', params: { mode: 'diet' }, color: '#F59E0B' },
      { id: 'alerts', title: 'Health Alerts', desc: 'Notices & tips', icon: 'bell-alert', screen: 'HealthAlerts', color: '#F97316' },
      { id: 'points', title: 'Points History', desc: 'Usage & top-ups', icon: 'history', screen: 'PointsHistory', color: '#64748B' },
    ],
  },
];

export default function HealthHubScreen({ navigation }) {
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('MedicalHome'));

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeaderBar title="Health Services" onBack={goBack} />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.inner}>
          <Text style={styles.subtitle}>Everything beyond the chat — care at home, tracking and guidance.</Text>
          {SECTIONS.map((section) => (
            <View key={section.title} style={styles.section}>
              <Text style={styles.sectionTitle}>{section.title}</Text>
              <View style={styles.grid}>
                {section.items.map((f) => (
                  <TouchableOpacity
                    key={f.id}
                    style={styles.card}
                    activeOpacity={0.85}
                    onPress={() => navigation.navigate(f.screen, f.params || {})}
                    accessibilityRole="button"
                    accessibilityLabel={f.title}
                  >
                    <View style={[styles.iconWrap, { backgroundColor: `${f.color}1F` }]}>
                      <MaterialCommunityIcons name={f.icon} size={24} color={f.color} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.cardTitle} numberOfLines={2}>{f.title}</Text>
                      <Text style={styles.cardDesc} numberOfLines={2}>{f.desc}</Text>
                    </View>
                    <Ionicons name="chevron-forward" size={16} color={med.textMuted} />
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          ))}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (med) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: med.bg },
    content: { padding: 16, paddingTop: 20, paddingBottom: 40 },
    inner: { width: '100%', maxWidth: 720, alignSelf: 'center' },
    subtitle: { color: med.textMuted, fontSize: 14, lineHeight: 20, marginBottom: 8 },
    section: { marginTop: 16 },
    sectionTitle: {
      color: med.textMuted,
      fontSize: 12,
      fontWeight: '700',
      letterSpacing: 0.6,
      textTransform: 'uppercase',
      marginBottom: 10,
    },
    grid: { gap: 10 },
    card: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      backgroundColor: med.card,
      borderRadius: 16,
      paddingVertical: 12,
      paddingHorizontal: 14,
      borderWidth: 1,
      borderColor: med.cardBorder,
    },
    iconWrap: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
    cardTitle: { fontSize: 15, fontWeight: '700', color: med.text },
    cardDesc: { fontSize: 12, color: med.textMuted, marginTop: 2 },
  });
