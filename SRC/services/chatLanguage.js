import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';

/**
 * The language Agyenim replies in. "auto" follows whatever language the person
 * writes in; any other choice makes every reply use that language.
 * Ids are sent to the server, which holds the matching instructions.
 */
export const CHAT_LANGUAGES = [
  { id: 'auto', name: 'Auto', native: 'Match the language I write in', short: 'Auto' },
  { id: 'en', name: 'English', native: 'English', short: 'English' },
  { id: 'tw', name: 'Twi', native: 'Asante Twi', short: 'Twi' },
  { id: 'fat', name: 'Fante', native: 'Mfantse', short: 'Fante' },
  { id: 'ee', name: 'Ewe', native: 'Eʋegbe', short: 'Ewe' },
  { id: 'gaa', name: 'Ga', native: 'Gã', short: 'Ga' },
  { id: 'dag', name: 'Dagbani', native: 'Dagbanli', short: 'Dagbani' },
];

const KEY = '@chat_language';
let current = 'auto';
let loaded = false;
const listeners = new Set();

export function languageById(id) {
  return CHAT_LANGUAGES.find((l) => l.id === id) || CHAT_LANGUAGES[0];
}

export async function loadChatLanguage() {
  if (loaded) return current;
  try {
    const saved = await AsyncStorage.getItem(KEY);
    if (saved && CHAT_LANGUAGES.some((l) => l.id === saved)) current = saved;
  } catch {
    /* keep default */
  }
  loaded = true;
  return current;
}

/** Synchronous read for request bodies (call loadChatLanguage once at startup). */
export function getChatLanguage() {
  return current;
}

export async function setChatLanguage(id) {
  if (!CHAT_LANGUAGES.some((l) => l.id === id)) return;
  current = id;
  loaded = true;
  listeners.forEach((fn) => fn(id));
  try {
    await AsyncStorage.setItem(KEY, id);
  } catch {
    /* in-memory choice still applies this session */
  }
}

/** [languageId, setLanguage] that stays in sync across screens. */
export function useChatLanguage() {
  const [lang, setLang] = useState(current);
  useEffect(() => {
    let alive = true;
    loadChatLanguage().then((id) => alive && setLang(id));
    listeners.add(setLang);
    return () => {
      alive = false;
      listeners.delete(setLang);
    };
  }, []);
  return [lang, setChatLanguage];
}
