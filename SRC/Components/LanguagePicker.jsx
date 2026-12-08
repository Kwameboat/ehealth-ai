import { Ionicons } from '@expo/vector-icons';
import React, { useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMedTheme } from '../hooks/useMedTheme';
import { CHAT_LANGUAGES, languageById, useChatLanguage } from '../services/chatLanguage';

/** Bottom sheet listing the reply languages. */
export function LanguageSheet({ visible, onClose, onChanged }) {
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const insets = useSafeAreaInsets();
  const [lang, setLang] = useChatLanguage();

  const pick = async (id) => {
    const changed = id !== lang;
    await setLang(id);
    onClose?.();
    if (changed) onChanged?.(id);
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close language list">
        <Pressable style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 16) }]} onPress={() => {}}>
          <View style={styles.handle} />
          <Text style={styles.title}>Reply language</Text>
          <Text style={styles.sub}>Agyenim will answer in the language you choose. You can type in any language.</Text>
          <ScrollView style={{ maxHeight: 440 }}>
            {CHAT_LANGUAGES.map((l) => {
              const active = l.id === lang;
              return (
                <TouchableOpacity
                  key={l.id}
                  style={[styles.row, active && styles.rowActive]}
                  onPress={() => pick(l.id)}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: active }}
                  accessibilityLabel={`${l.name}${l.native !== l.name ? `, ${l.native}` : ''}`}
                >
                  <View style={[styles.badge, active && styles.badgeActive]}>
                    {l.id === 'auto' ? (
                      <Ionicons name="sparkles-outline" size={16} color={active ? '#fff' : med.primary} />
                    ) : (
                      <Text style={[styles.badgeText, active && { color: '#fff' }]}>{l.name.slice(0, 2).toUpperCase()}</Text>
                    )}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.name}>{l.name}</Text>
                    {l.native !== l.name ? <Text style={styles.native}>{l.native}</Text> : null}
                  </View>
                  <Ionicons name={active ? 'radio-button-on' : 'radio-button-off'} size={22} color={active ? med.primary : med.textDim} />
                </TouchableOpacity>
              );
            })}
          </ScrollView>
          <Text style={styles.note}>Voice input understands English only for now.</Text>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/** Small pill showing the current language; opens the sheet. */
export default function LanguageButton({ style, compact = false, onChanged, prefix = '' }) {
  const med = useMedTheme();
  const styles = useMemo(() => createStyles(med), [med.isDarkMode]);
  const [lang] = useChatLanguage();
  const [open, setOpen] = useState(false);
  const l = languageById(lang);
  return (
    <>
      <TouchableOpacity
        style={[styles.pill, compact && styles.pillCompact, style]}
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`Reply language: ${l.name}. Change language`}
        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
      >
        <Ionicons name="language-outline" size={compact ? 14 : 16} color={med.primary} />
        <Text style={[styles.pillText, compact && { fontSize: 12 }]} numberOfLines={1}>
          {prefix}
          {l.short}
        </Text>
        <Ionicons name="chevron-down" size={compact ? 12 : 14} color={med.textMuted} />
      </TouchableOpacity>
      <LanguageSheet visible={open} onClose={() => setOpen(false)} onChanged={onChanged} />
    </>
  );
}

const createStyles = (med) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.5)', justifyContent: 'flex-end', alignItems: 'center' },
    sheet: {
      width: '100%',
      maxWidth: 520,
      backgroundColor: med.isDarkMode ? '#111827' : '#FFFFFF',
      borderTopLeftRadius: 24,
      borderTopRightRadius: 24,
      paddingHorizontal: 20,
      paddingTop: 10,
    },
    handle: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: med.cardBorder, marginBottom: 14 },
    title: { fontSize: 19, fontWeight: '800', color: med.text },
    sub: { fontSize: 13, lineHeight: 19, color: med.textMuted, marginTop: 4, marginBottom: 12 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, paddingHorizontal: 10, borderRadius: 14, marginBottom: 4 },
    rowActive: { backgroundColor: med.isDarkMode ? 'rgba(59,130,246,0.14)' : '#EFF6FF' },
    badge: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: med.isDarkMode ? 'rgba(255,255,255,0.06)' : '#F1F5F9' },
    badgeActive: { backgroundColor: med.primary },
    badgeText: { fontSize: 12, fontWeight: '800', color: med.primary },
    name: { fontSize: 15, fontWeight: '700', color: med.text },
    native: { fontSize: 12, color: med.textMuted, marginTop: 1 },
    note: { fontSize: 12, color: med.textDim, textAlign: 'center', marginTop: 10 },
    pill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: med.isDarkMode ? 'rgba(59,130,246,0.12)' : '#EFF6FF',
      borderWidth: 1,
      borderColor: med.isDarkMode ? 'rgba(59,130,246,0.3)' : '#DBEAFE',
      alignSelf: 'center',
    },
    pillCompact: { paddingHorizontal: 8, paddingVertical: 3 },
    pillText: { fontSize: 13, fontWeight: '700', color: med.primary },
  });
