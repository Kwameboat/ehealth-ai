import { Ionicons } from '@expo/vector-icons';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity } from 'react-native';
import { useMedTheme } from '../hooks/useMedTheme';
import { speakReply, subscribeSpeech } from '../services/replySpeech';

/** Small "Listen" control under an assistant reply. */
export default function ListenButton({ id, text, lang, label = 'Listen' }) {
  const med = useMedTheme();
  const [s, setS] = useState({ id: null, status: 'idle' });
  useEffect(() => subscribeSpeech(setS), []);
  const mine = s.id === id;
  const loading = mine && s.status === 'loading';
  const playing = mine && s.status === 'playing';

  const error = mine && s.status === 'idle' && s.error;
  return (
    <>
    <TouchableOpacity
      onPress={() => speakReply({ id, text, lang })}
      style={[styles.btn, { borderColor: med.cardBorder, backgroundColor: playing ? med.primary : 'transparent' }]}
      accessibilityRole="button"
      accessibilityLabel={playing ? 'Stop reading' : 'Read this reply aloud'}
    >
      {loading ? (
        <ActivityIndicator size="small" color={med.primary} style={{ transform: [{ scale: 0.7 }] }} />
      ) : (
        <Ionicons name={playing ? 'stop' : 'volume-high-outline'} size={15} color={playing ? '#fff' : med.primary} />
      )}
      <Text style={[styles.text, { color: playing ? '#fff' : med.primary }]}>
        {loading ? 'Preparing voice…' : playing ? 'Stop' : label}
      </Text>
    </TouchableOpacity>
    {error ? <Text style={[styles.error, { color: med.textMuted }]}>{error}</Text> : null}
    </>
  );
}

const styles = StyleSheet.create({
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  text: { fontSize: 12, fontWeight: '600' },
  error: { fontSize: 12, marginTop: 4 },
});
