import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import HealthFeatureLayout, { EmptyState } from '../Components/HealthFeatureLayout';
import { useMedTheme } from '../hooks/useMedTheme';
import { acknowledgeNotification, markAllNotificationsRead, markNotificationRead } from '../services/notificationsApi';
import {
  getNotificationState,
  markLocalRead,
  requestNotificationCheck,
  subscribeNotifications,
} from '../services/notificationStore';
import { enablePush, pushPermission, pushSupport } from '../services/pushRegistration';

const KIND_ICON = {
  assignment: 'medical-bag',
  visit: 'home-heart',
  reminder: 'pill',
  broadcast: 'bullhorn-outline',
  general: 'bell-outline',
};

function when(iso) {
  const d = new Date(iso);
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)} h ago`;
  return d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

/** All of the person's notifications: visit updates, medicine reminders, health alerts. */
export default function NotificationsScreen({ navigation }) {
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const [state, setState] = useState(getNotificationState());
  const [perm, setPerm] = useState(pushPermission());
  useEffect(() => subscribeNotifications(setState), []);
  useFocusEffect(useCallback(() => requestNotificationCheck(), []));

  const open = (item) => {
    markLocalRead([item.id]);
    (item.kind === 'assignment' ? acknowledgeNotification(item.id) : markNotificationRead(item.id)).catch(() => {});
    if (item.screen) navigation.navigate(item.screen);
  };

  const readAll = async () => {
    markLocalRead(state.items.map((i) => i.id));
    await markAllNotificationsRead().catch(() => {});
    requestNotificationCheck();
  };

  const turnOn = async () => {
    await enablePush({ ask: true });
    setPerm(pushPermission());
  };

  return (
    <HealthFeatureLayout
      navigation={navigation}
      title="Notifications"
      subtitle="Home visit updates, medicine reminders and health alerts."
      icon="bell-outline"
    >
      {pushSupport() === 'web' && perm === 'default' ? (
        <TouchableOpacity style={styles.turnOn} onPress={turnOn} accessibilityRole="button">
          <MaterialCommunityIcons name="bell-badge-outline" size={20} color="#fff" />
          <Text style={styles.turnOnText}>Turn on alerts on this device</Text>
        </TouchableOpacity>
      ) : null}
      {perm === 'denied' ? (
        <Text style={styles.note}>
          Alerts are blocked on this device. Allow notifications for eHealth AI in your phone or browser settings so
          you don’t miss anything.
        </Text>
      ) : null}
      {state.unread ? (
        <TouchableOpacity onPress={readAll} style={styles.readAll}>
          <Text style={styles.readAllText}>Mark all as read</Text>
        </TouchableOpacity>
      ) : null}
      <FlatList
        data={state.items}
        keyExtractor={(i) => i.id}
        scrollEnabled={false}
        renderItem={({ item }) => (
          <TouchableOpacity style={[styles.card, !item.readAt && styles.unread]} onPress={() => open(item)}>
            <View style={styles.icon}>
              <MaterialCommunityIcons name={KIND_ICON[item.kind] || 'bell-outline'} size={20} color={med.primary} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.title}>{item.title}</Text>
              {item.body ? <Text style={styles.body}>{item.body}</Text> : null}
              <Text style={styles.date}>{when(item.createdAt)}</Text>
            </View>
            {!item.readAt ? <View style={styles.dot} /> : null}
          </TouchableOpacity>
        )}
        ListEmptyComponent={
          state.loaded ? (
            <EmptyState icon="bell-outline" title="You're all caught up" text="New notifications will appear here." />
          ) : null
        }
      />
    </HealthFeatureLayout>
  );
}

const createStyles = (med) =>
  StyleSheet.create({
    card: {
      flexDirection: 'row',
      gap: 12,
      backgroundColor: med.card,
      borderRadius: 14,
      padding: 14,
      marginBottom: 10,
      borderWidth: 1,
      borderColor: med.cardBorder,
    },
    unread: { borderColor: med.primary },
    icon: {
      width: 38,
      height: 38,
      borderRadius: 19,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: med.isDarkMode ? 'rgba(0,82,212,0.25)' : 'rgba(0,82,212,0.1)',
    },
    title: { fontWeight: '700', color: med.text, fontSize: 15 },
    body: { color: med.text, lineHeight: 20, marginTop: 3 },
    date: { color: med.textMuted, fontSize: 11.5, marginTop: 6 },
    dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: med.primary, marginTop: 4 },
    readAll: { alignSelf: 'flex-end', paddingVertical: 6, marginBottom: 6 },
    readAllText: { color: med.primary, fontWeight: '600' },
    turnOn: {
      flexDirection: 'row',
      gap: 8,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: med.primary,
      paddingVertical: 12,
      borderRadius: 12,
      marginBottom: 12,
    },
    turnOnText: { color: '#fff', fontWeight: '700', fontSize: 15 },
    note: { color: '#f59e0b', marginBottom: 12, lineHeight: 20 },
  });
