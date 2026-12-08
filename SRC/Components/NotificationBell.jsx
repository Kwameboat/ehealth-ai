import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useMedTheme } from '../hooks/useMedTheme';
import { getNotificationState, subscribeNotifications } from '../services/notificationStore';

/** Bell with the number of unread notifications; opens the Notifications screen. */
export default function NotificationBell({ style }) {
  const med = useMedTheme();
  const navigation = useNavigation();
  const [unread, setUnread] = useState(getNotificationState().unread);
  useEffect(() => subscribeNotifications((s) => setUnread(s.unread)), []);

  return (
    <TouchableOpacity
      style={[styles.btn, { backgroundColor: med.surface, borderColor: med.cardBorder }, style]}
      onPress={() => navigation.navigate('Notifications')}
      accessibilityRole="button"
      accessibilityLabel={unread ? `Notifications, ${unread} unread` : 'Notifications'}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
    >
      <Ionicons name={unread ? 'notifications' : 'notifications-outline'} size={20} color={med.primary} />
      {unread ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{unread > 99 ? '99+' : unread}</Text>
        </View>
      ) : null}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  btn: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  badge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    backgroundColor: '#EF4444',
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: '#fff', fontSize: 10.5, fontWeight: '800' },
});
