import { MaterialCommunityIcons } from '@expo/vector-icons';
import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import ScreenHeaderBar from './ScreenHeaderBar';
import { useMedTheme } from '../hooks/useMedTheme';

/**
 * Shared shell for the simple tool screens: header, a short intro line with an
 * icon, and centred content (max 640px wide on tablets/desktop).
 */
export default function HealthFeatureLayout({ navigation, title, subtitle, icon, children }) {
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);

  // Fall back to Home when there is nothing to go back to (e.g. after a page reload).
  const goBack = () => {
    if (navigation?.canGoBack?.()) navigation.goBack();
    else navigation?.navigate?.('MedicalHome');
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeaderBar title={title} onBack={goBack} />
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.inner}>
          {subtitle ? (
            <View style={styles.intro}>
              {icon ? (
                <View style={styles.introIcon}>
                  <MaterialCommunityIcons name={icon} size={22} color={med.primary} />
                </View>
              ) : null}
              <Text style={styles.subtitle}>{subtitle}</Text>
            </View>
          ) : null}
          {children}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

/** Friendly empty state used by list screens. */
export function EmptyState({ icon = 'information-outline', title, text }) {
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  return (
    <View style={styles.empty}>
      <View style={styles.emptyIcon}>
        <MaterialCommunityIcons name={icon} size={28} color={med.textMuted} />
      </View>
      {title ? <Text style={styles.emptyTitle}>{title}</Text> : null}
      {text ? <Text style={styles.emptyText}>{text}</Text> : null}
    </View>
  );
}

const createStyles = (med) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: med.bg },
    scroll: { flex: 1 },
    content: { padding: 16, paddingTop: 20, paddingBottom: 48 },
    inner: { width: '100%', maxWidth: 640, alignSelf: 'center' },
    intro: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 20 },
    introIcon: {
      width: 44,
      height: 44,
      borderRadius: 14,
      backgroundColor: med.primaryGlow,
      alignItems: 'center',
      justifyContent: 'center',
    },
    subtitle: { flex: 1, color: med.textMuted, fontSize: 14, lineHeight: 20 },
    empty: {
      alignItems: 'center',
      paddingVertical: 28,
      paddingHorizontal: 20,
      marginTop: 4,
      borderRadius: 16,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: med.cardBorder,
      backgroundColor: med.card,
    },
    emptyIcon: {
      width: 52,
      height: 52,
      borderRadius: 26,
      backgroundColor: med.inputBg || med.bg,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 10,
    },
    emptyTitle: { color: med.text, fontWeight: '700', fontSize: 15, marginBottom: 4, textAlign: 'center' },
    emptyText: { color: med.textMuted, fontSize: 13, lineHeight: 19, textAlign: 'center', maxWidth: 320 },
  });
