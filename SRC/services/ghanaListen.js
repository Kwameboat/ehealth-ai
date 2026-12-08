/**
 * Voice input in Ghanaian languages (Twi, Fante, Ewe, Ga, Dagbani).
 *
 * Browsers' own speech recognition has no Ghanaian languages, so we record the
 * person (MediaRecorder), stop shortly after they stop talking, and send the
 * clip to our server, which transcribes it with GhanaNLP Khaya.
 */
import { Platform } from 'react-native';
import { getApiAuthHeadersAsync } from './apiAuth';
import { getApiUrl } from './appConfig';
import { loadGhanaVoiceStatus } from './replySpeech';

const MAX_MS = 45000; // longest recording
const SILENCE_MS = 1800; // stop this long after speech ends
const NO_SPEECH_MS = 8000; // give up if nothing is said

export function canRecordInBrowser() {
  return (
    Platform.OS === 'web' &&
    typeof window !== 'undefined' &&
    typeof window.MediaRecorder !== 'undefined' &&
    !!navigator?.mediaDevices?.getUserMedia
  );
}

/** Whether the mic should use Ghanaian recognition for this app language. */
export async function usesGhanaListening(lang) {
  if (!lang || lang === 'auto' || lang === 'en' || !canRecordInBrowser()) return false;
  const st = await loadGhanaVoiceStatus();
  return Array.isArray(st?.sttLanguages) && st.sttLanguages.includes(lang);
}

function pickMimeType() {
  const options = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  for (const t of options) {
    try {
      if (window.MediaRecorder.isTypeSupported?.(t)) return t;
    } catch {
      /* ignore */
    }
  }
  return '';
}

/**
 * Start recording. Returns { stop, cancel, done } where `done` resolves to a
 * Blob (or null if cancelled / nothing recorded). Recording stops on its own
 * after the person stops talking, after MAX_MS, or when stop() is called.
 */
export async function startRecording({ onSpeech } = {}) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
    });
  } catch (err) {
    const denied = err?.name === 'NotAllowedError' || err?.name === 'SecurityError';
    throw new Error(
      denied ? 'Please allow microphone access in your browser to talk to Agyenim.' : 'Could not start the microphone.'
    );
  }

  const mimeType = pickMimeType();
  const rec = new window.MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 32000 } : undefined);
  const parts = [];
  let cancelled = false;
  let finished = false;
  let ctx = null;
  let raf = null;
  const timers = [];

  const cleanup = () => {
    timers.forEach(clearTimeout);
    if (raf) cancelAnimationFrame(raf);
    stream.getTracks().forEach((t) => t.stop());
    if (ctx) ctx.close().catch(() => {});
  };

  const done = new Promise((resolve) => {
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size) parts.push(e.data);
    };
    rec.onstop = () => {
      cleanup();
      if (cancelled || !parts.length) return resolve(null);
      resolve(new Blob(parts, { type: rec.mimeType || mimeType || 'audio/webm' }));
    };
  });

  const stop = () => {
    if (finished) return;
    finished = true;
    try {
      if (rec.state !== 'inactive') rec.stop();
    } catch {
      cleanup();
    }
  };
  const cancel = () => {
    cancelled = true;
    stop();
  };

  rec.start(250);
  timers.push(setTimeout(stop, MAX_MS));

  // Stop automatically shortly after the person stops talking.
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    src.connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    const started = Date.now();
    let heardSpeech = false;
    let lastLoud = Date.now();
    let floor = 0.01;
    const tick = () => {
      if (finished) return;
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i += 1) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      if (Date.now() - started < 400) floor = Math.max(floor, rms * 1.5); // room noise
      const loud = rms > Math.max(0.02, floor * 2);
      const now = Date.now();
      if (loud) {
        lastLoud = now;
        if (!heardSpeech) {
          heardSpeech = true;
          onSpeech?.();
        }
      }
      if (heardSpeech && now - lastLoud > SILENCE_MS) return stop();
      if (!heardSpeech && now - started > NO_SPEECH_MS) return stop();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  } catch {
    /* no auto-stop: the person taps the mic again, or MAX_MS ends it */
  }

  return { stop, cancel, done };
}

/** Send a recording to the server and get the words back. */
export async function transcribeRecording(blob, lang) {
  const base = getApiUrl();
  const res = await fetch(`${base}/api/stt?language=${encodeURIComponent(lang)}`, {
    method: 'POST',
    headers: { 'Content-Type': blob.type || 'audio/webm', ...(await getApiAuthHeadersAsync()) },
    body: blob,
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    /* not JSON */
  }
  if (!res.ok) throw new Error(data?.error?.message || "Sorry, I couldn't understand that. Please try again.");
  return String(data.text || '').trim();
}
