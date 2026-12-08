/**
 * Read assistant replies aloud.
 * - Twi, Fante, Ewe, Ga, Dagbani: natural Ghanaian voices from the server (GhanaNLP Khaya).
 * - Everything else: the device's own voice (expo-speech).
 * Only one reply plays at a time.
 */
import * as Speech from 'expo-speech';
import { Platform } from 'react-native';
import { getApiAuthHeadersAsync } from './apiAuth';
import { getApiUrl } from './appConfig';

export const GHANA_VOICE_LANGS = ['tw', 'fat', 'ee', 'gaa', 'dag'];
const GHANA_PLAYBACK_RATE = 0.92;

const canPlayAudio = () => Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.Audio !== 'undefined';

let state = { id: null, status: 'idle', error: null };
const listeners = new Set();
let audio = null;
let runToken = 0;
const clipCache = new Map(); // `${lang}|${text}` -> object URL
let statusPromise = null;

function setState(next) {
  state = { ...state, ...next };
  listeners.forEach((fn) => fn(state));
}

export function subscribeSpeech(fn) {
  listeners.add(fn);
  fn(state);
  return () => listeners.delete(fn);
}

export function getSpeechState() {
  return state;
}

/** Whether the server has Ghanaian voices switched on. Cached for the session. */
export function loadGhanaVoiceStatus(force = false) {
  if (!statusPromise || force) {
    statusPromise = (async () => {
      const base = getApiUrl();
      if (!base) return { enabled: false, languages: [] };
      try {
        const res = await fetch(`${base}/api/tts/status`, { headers: { ...(await getApiAuthHeadersAsync()) } });
        if (!res.ok) return { enabled: false, languages: [] };
        return await res.json();
      } catch {
        statusPromise = null;
        return { enabled: false, languages: [] };
      }
    })();
  }
  return statusPromise;
}

export function isGhanaLang(lang) {
  return GHANA_VOICE_LANGS.includes(lang);
}

/** Text as it should be spoken by the device voice. */
function plainText(text) {
  return String(text || '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_#`>|~]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function stopSpeaking() {
  runToken += 1;
  if (audio) {
    try {
      audio.pause();
    } catch {
      /* ignore */
    }
    audio = null;
  }
  try {
    Speech.stop();
  } catch {
    /* ignore */
  }
  if (state.status !== 'idle') setState({ id: null, status: 'idle', error: null });
}

async function fetchGhanaClip(text, lang) {
  const key = `${lang}|${text}`;
  if (clipCache.has(key)) return clipCache.get(key);
  const base = getApiUrl();
  const res = await fetch(`${base}/api/tts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await getApiAuthHeadersAsync()) },
    body: JSON.stringify({ text, language: lang }),
  });
  if (!res.ok) {
    let message = 'Could not play the audio. Please try again.';
    try {
      const j = await res.json();
      if (j?.error?.message) message = j.error.message;
    } catch {
      /* not JSON */
    }
    throw new Error(message);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  clipCache.set(key, url);
  if (clipCache.size > 40) {
    const [oldKey, oldUrl] = clipCache.entries().next().value;
    clipCache.delete(oldKey);
    URL.revokeObjectURL(oldUrl);
  }
  return url;
}

/**
 * Speak one reply. Tapping the same reply again stops it.
 * Returns a promise that resolves when playback ends (or fails).
 */
export async function speakReply({ id, text, lang }) {
  if (state.id === id && state.status !== 'idle') {
    stopSpeaking();
    return;
  }
  stopSpeaking();
  const token = runToken;
  setState({ id, status: 'loading', error: null });

  if (isGhanaLang(lang)) {
    if (!canPlayAudio()) {
      setState({ id, status: 'idle', error: 'Ghanaian voices play in the web app for now.' });
      return;
    }
    let playError = null;
    try {
      const url = await fetchGhanaClip(text, lang);
      if (token !== runToken) return;
      await new Promise((resolve) => {
        const el = new window.Audio(url);
        // A touch slower than the voice's natural speed is easier to follow,
        // especially on a small phone speaker. Pitch stays the same.
        el.preservesPitch = true;
        el.playbackRate = GHANA_PLAYBACK_RATE;
        audio = el;
        el.onended = resolve;
        el.onerror = resolve;
        el.onpause = resolve;
        setState({ id, status: 'playing' });
        el.play().catch((err) => {
          playError = err?.name === 'NotAllowedError' ? 'Tap Listen again to play.' : 'Could not play the audio.';
          resolve();
        });
      });
    } catch (err) {
      if (token === runToken) setState({ id, status: 'idle', error: err.message });
      return;
    }
    if (token === runToken) {
      audio = null;
      setState(playError ? { id, status: 'idle', error: playError } : { id: null, status: 'idle' });
    }
    return;
  }

  await new Promise((resolve) => {
    setState({ id, status: 'playing' });
    Speech.speak(plainText(text), {
      rate: 0.95,
      onDone: resolve,
      onStopped: resolve,
      onError: resolve,
    });
  });
  if (token === runToken) setState({ id: null, status: 'idle' });
}
