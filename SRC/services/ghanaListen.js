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
const SILENCE_MS = 2300; // stop this long after speech ends (people pause between phrases)
const NO_SPEECH_MS = 10000; // give up if nothing is said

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
export async function startRecording({ onSpeech, lang } = {}) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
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
  if (lang) warmVoiceService(lang);

  // Stop automatically shortly after the person stops talking.
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    // Some phones (and the Android app) start it paused: a paused one hears
    // nothing, and the recording would stop after NO_SPEECH_MS mid-sentence.
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    src.connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    const started = Date.now();
    let heardSpeech = false;
    let lastLoud = Date.now();
    let floor = null; // background noise level, follows the quietest moments
    let alive = false; // the analyser is actually getting sound
    const tick = () => {
      if (finished) return;
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i += 1) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      if (rms > 0) alive = true;
      floor = floor == null ? rms : rms < floor ? rms : floor + (rms - floor) * 0.002;
      const loud = rms > Math.max(0.012, floor * 3);
      const now = Date.now();
      if (!alive && now - started > 1500) return; // no level reading here: the person taps stop, or MAX_MS ends it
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

/**
 * Wake the Ghanaian speech service while the person is still talking (it can
 * be slow or fail on the first request after it has been idle).
 */
export async function warmVoiceService(lang) {
  try {
    const base = getApiUrl();
    if (!base) return;
    fetch(`${base}/api/stt/warm?language=${encodeURIComponent(lang)}`, {
      method: 'POST',
      headers: { ...(await getApiAuthHeadersAsync()) },
    }).catch(() => {});
  } catch {
    /* best effort */
  }
}

/** 16-bit mono PCM WAV from float samples. */
function encodeWav(samples, rate) {
  const out = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const str = (o, t) => {
    for (let i = 0; i < t.length; i += 1) out.setUint8(o + i, t.charCodeAt(i));
  };
  str(0, 'RIFF');
  out.setUint32(4, 36 + samples.length * 2, true);
  str(8, 'WAVEfmt ');
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, rate, true);
  out.setUint32(28, rate * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  str(36, 'data');
  out.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    out.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return new Blob([out.buffer], { type: 'audio/wav' });
}

/**
 * Turn the browser's recording (webm/opus, or mp4 on iPhone) into the 16 kHz
 * mono WAV the Twi/Ga/Ewe recognisers were trained on, with the volume
 * evened out. Every phone then sends the same, well-supported format.
 * Falls back to the original recording if the browser can't decode it.
 */
export async function toSpeechWav(blob) {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!AC || !OAC) return blob;
    const bytes = await blob.arrayBuffer();
    const ctx = new AC();
    let decoded;
    try {
      decoded = await new Promise((ok, fail) => {
        const p = ctx.decodeAudioData(bytes, ok, fail);
        if (p && p.then) p.then(ok, fail);
      });
    } finally {
      ctx.close?.().catch?.(() => {});
    }
    const RATE = 16000;
    const length = Math.max(1, Math.ceil(decoded.duration * RATE));
    const off = new OAC(1, length, RATE);
    const src = off.createBufferSource();
    src.buffer = decoded; // mixed down to mono by the 1-channel context
    src.connect(off.destination);
    src.start();
    const rendered = await off.startRendering();
    const pcm = rendered.getChannelData(0);
    // Trim leading/trailing silence (keeps a little margin) and normalise.
    let peak = 0;
    for (let i = 0; i < pcm.length; i += 1) peak = Math.max(peak, Math.abs(pcm[i]));
    if (peak < 0.003) return blob; // practically silent: let the server say so
    const gate = peak * 0.06;
    let a = 0;
    let b = pcm.length - 1;
    while (a < b && Math.abs(pcm[a]) < gate) a += 1;
    while (b > a && Math.abs(pcm[b]) < gate) b -= 1;
    a = Math.max(0, a - RATE * 0.3);
    b = Math.min(pcm.length - 1, b + RATE * 0.4);
    const gain = Math.min(8, 0.9 / peak);
    const out = new Float32Array(b - a + 1);
    for (let i = 0; i < out.length; i += 1) out[i] = pcm[a + i] * gain;
    return encodeWav(out, RATE);
  } catch {
    return blob;
  }
}

async function postRecording(blob, lang) {
  const base = getApiUrl();
  let res;
  try {
    res = await fetch(`${base}/api/stt?language=${encodeURIComponent(lang)}`, {
      method: 'POST',
      headers: { 'Content-Type': blob.type || 'audio/webm', ...(await getApiAuthHeadersAsync()) },
      body: blob,
    });
  } catch {
    return { ok: false, status: 0, data: { error: { message: 'No connection. Please check your internet and try again.' } } };
  }
  let data = {};
  try {
    data = await res.json();
  } catch {
    /* not JSON */
  }
  return { ok: res.ok, status: res.status, data };
}

/** Send a recording to the server and get the words back. */
export async function transcribeRecording(blob, lang) {
  const audio = await toSpeechWav(blob);
  let r = await postRecording(audio, lang);
  // A dropped connection or the service waking up: try once more by itself.
  if (!r.ok && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
    await new Promise((ok) => setTimeout(ok, 1500));
    r = await postRecording(audio, lang);
  }
  if (!r.ok) throw new Error(r.data?.error?.message || "Sorry, I couldn't understand that. Please try again.");
  return String(r.data.text || '').trim();
}
