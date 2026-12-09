/**
 * Spoken replies in Ghanaian languages via the GhanaNLP Khaya TTS API.
 *
 * Khaya scored at or near the top for Asante Twi, Fante, Ewe, Ga and Dagbani in
 * GhanaNLP's open nsanku TTS benchmark, and is the only option that is good in
 * Ga. It is a hosted API, so it runs on a small CPU server.
 *
 * Audio is cached on disk by (language, voice, text): replaying a message costs
 * nothing.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { getDefaultDataPath } = require('../db/resolveDbPath');
const { getKhayaApiKey } = require('./settings');
const { recordApiCall } = require('./apiUsage');

/**
 * Khaya API (api.khaya.ai): POST {text, language, format, speaker_id} with
 * "Authorization: Bearer <key>". Keys look like usr_…. Replies are audio bytes.
 * The older GhanaNLP gateway (translation-api.ghananlp.org) used an
 * Ocp-Apim-Subscription-Key header; it is still used for keys that are not usr_….
 */
const API_URL = process.env.KHAYA_TTS_URL || 'https://api.khaya.ai/tts/v1/synthesize';
const LEGACY_API_URL = 'https://translation-api.ghananlp.org/tts/v2/synthesize';

/** App language id → Khaya language code. */
const KHAYA_LANGS = { tw: 'twi', fat: 'fat', ee: 'ewe', gaa: 'gaa', dag: 'dag' };
const VOICES = ['female', 'male_low', 'male_high'];
const CHUNK_CHARS = Number(process.env.KHAYA_TTS_CHUNK_CHARS) || 1800;
const MAX_TEXT_CHARS = 2400;
const CACHE_DIR = path.join(path.dirname(getDefaultDataPath()), 'tts-cache');
const CACHE_MAX_BYTES = 250 * 1024 * 1024;

const inflight = new Map();

/**
 * Khaya limits requests per minute per key: send one at a time, server-wide.
 * Speech recognition has its own line, so a person's voice note never waits
 * behind a long reply that is still being turned into audio.
 */
function makeQueue() {
  let tail = Promise.resolve();
  return (fn) => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => {});
    return run;
  };
}
const queued = makeQueue();
const asrQueued = makeQueue();
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

/**
 * Khaya's models go to sleep when nobody has used them for a while; the first
 * request after that can fail (502/503/504) or time out while they wake up.
 * Retry those patiently instead of showing an error.
 */
const WAKE_WAITS_S = [2, 5, 9];
function retryWait(status, json, attempt) {
  if (status === 429) return Math.min(20, Number(json?.detail?.retry_after_seconds) || 8);
  const est = Number(json?.estimated_time || json?.detail?.estimated_time);
  if (est > 0) return Math.min(15, Math.max(2, est));
  return WAKE_WAITS_S[Math.min(attempt, WAKE_WAITS_S.length - 1)];
}
const shouldRetry = (status) => status === 429 || status === 0 || status >= 500;

/** When each service last answered: used to wake it up ahead of time. */
const lastOk = { asr: 0, tts: 0 };
const WARM_FOR_MS = 8 * 60_000;

function isConfigured() {
  return !!getKhayaApiKey();
}

function supportedLanguages() {
  return Object.keys(KHAYA_LANGS);
}

/** What to read aloud: the reply without markdown, links, emoji or the English backup line. */
function speakableText(text) {
  let t = String(text || '');
  t = t.split(/\n\s*(?:\*\*)?In English(?:\*\*)?\s*:/i)[0];
  t = t.split(/\n\s*Sources?\s*:/i)[0];
  // Long bracketed asides are usually an English translation of what came before.
  t = t.replace(/\(([^()]{40,})\)/g, (m, inner) => (/\b(the|you|and|is|are|have|this|your|please|it)\b/i.test(inner) ? ' ' : m));
  t = t
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[*_#`>|~]+/g, ' ')
    .replace(/^\s*[-•·]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/\p{Extended_Pictographic}|️|‍/gu, ' ')
    .replace(/\s*\n+\s*/g, '. ')
    .replace(/([.!?:;,])\s*\.(?=\s|$)/g, '$1')
    .replace(/\.\s*\./g, '.')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return t.slice(0, MAX_TEXT_CHARS);
}

/** Split into pieces under the API's per-request limit, at sentence breaks where possible. */
function chunkText(text, max = CHUNK_CHARS) {
  const sentences = text.match(/[^.!?;:]+[.!?;:]*\s*/g) || [text];
  const out = [];
  let cur = '';
  const push = () => {
    if (cur.trim()) out.push(cur.trim());
    cur = '';
  };
  for (const s of sentences) {
    if (s.length > max) {
      push();
      const words = s.split(/\s+/);
      for (const w of words) {
        if ((cur + ' ' + w).length > max) push();
        cur += (cur ? ' ' : '') + w;
      }
      push();
    } else if ((cur + s).length > max) {
      push();
      cur = s;
    } else {
      cur += s;
    }
  }
  push();
  return out;
}

function sniffAudio(buf) {
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') return 'audio/wav';
  if (buf.length >= 3 && (buf.toString('ascii', 0, 3) === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0))) return 'audio/mpeg';
  if (buf.length >= 4 && buf.toString('ascii', 0, 4) === 'OggS') return 'audio/ogg';
  return null;
}

/** Join WAV files that share a format (as one voice's clips do). */
function concatWav(buffers) {
  const parsed = buffers.map((buf) => {
    let off = 12;
    let fmt = null;
    let data = null;
    while (off + 8 <= buf.length) {
      const id = buf.toString('ascii', off, off + 4);
      const size = buf.readUInt32LE(off + 4);
      const body = buf.subarray(off + 8, Math.min(buf.length, off + 8 + size));
      if (id === 'fmt ') fmt = body;
      else if (id === 'data') data = body;
      off += 8 + size + (size % 2);
    }
    return { fmt, data };
  });
  const first = parsed[0];
  if (!first?.fmt || !first?.data) return buffers[0];
  const same = parsed.filter((p) => p.fmt && p.data && p.fmt.equals(first.fmt));
  // A short pause between pieces sounds more natural.
  const byteRate = first.fmt.readUInt32LE(8);
  const blockAlign = first.fmt.readUInt16LE(12) || 2;
  const gapBytes = Math.floor((byteRate * 0.25) / blockAlign) * blockAlign;
  const parts = [];
  same.forEach((p, i) => {
    if (i) parts.push(Buffer.alloc(gapBytes));
    parts.push(p.data);
  });
  const data = Buffer.concat(parts);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + 8 + first.fmt.length + 8 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  const fmtHead = Buffer.alloc(8);
  fmtHead.write('fmt ', 0, 'ascii');
  fmtHead.writeUInt32LE(first.fmt.length, 4);
  const dataHead = Buffer.alloc(8);
  dataHead.write('data', 0, 'ascii');
  dataHead.writeUInt32LE(data.length, 4);
  return Buffer.concat([header, fmtHead, first.fmt, dataHead, data]);
}

class SpeechError extends Error {
  constructor(message, status = 502, code = 'TTS_FAILED') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function callKhaya(text, language, voice) {
  const key = getKhayaApiKey();
  if (!key) throw new SpeechError('Ghanaian speech is not set up yet.', 503, 'TTS_NOT_CONFIGURED');
  const legacy = !process.env.KHAYA_TTS_URL && !/^usr_/.test(key);
  const url = legacy ? LEGACY_API_URL : API_URL;

  const attempt = async (withVoice) => {
    const body = { text, language, format: legacy ? 'wav' : 'mp3' };
    if (withVoice && voice) body.speaker_id = voice;
    const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' };
    if (legacy) headers['Ocp-Apim-Subscription-Key'] = key;
    else headers.Authorization = `Bearer ${key}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60_000);
    const startedAt = Date.now();
    const track = (status) =>
      recordApiCall('khaya', { kind: `speech out (${language})`, ok: status === 200, status, units: text.length, latencyMs: Date.now() - startedAt, detail: `${text.length} characters` });
    try {
      const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
      const buf = Buffer.from(await res.arrayBuffer());
      track(res.status);
      return { status: res.status, buf, type: res.headers.get('content-type') || '' };
    } catch (err) {
      track(0);
      // Timed out or could not connect: treated like a 5xx and retried.
      return { status: 0, buf: Buffer.alloc(0), type: '', timedOut: err.name === 'AbortError' };
    } finally {
      clearTimeout(timer);
    }
  };
  const jsonOf = (r) => {
    try {
      return JSON.parse(r.buf.toString('utf8'));
    } catch {
      return null;
    }
  };

  return queued(async () => {
    let r = await attempt(true);
    if ((r.status === 400 || r.status === 422) && voice && /SPEAKER/i.test(r.buf.toString('utf8', 0, 400))) {
      r = await attempt(false); // voice not offered for this language
    }
    // Busy (per-minute limit) or waking up: wait and try again, up to three times.
    for (let i = 0; i < 3 && shouldRetry(r.status); i += 1) {
      await sleep(retryWait(r.status, jsonOf(r), i) * 1000);
      r = await attempt(true);
    }
    if (r.status === 0) {
      if (r.timedOut) throw new SpeechError('The voice service took too long. Please try again.', 504, 'TTS_TIMEOUT');
      throw new SpeechError('Could not reach the voice service. Please try again.', 502);
    }
    if (r.status === 401 || r.status === 403) {
      console.warn('[tts] Khaya rejected the key:', r.status, r.buf.toString('utf8', 0, 200));
      throw new SpeechError('The Ghanaian voice service rejected the key. Check it in Admin → Settings & Keys.', 503, 'TTS_KEY_REJECTED');
    }
    if (r.status === 429) throw new SpeechError('Many people are listening right now. Please try again in a minute.', 429, 'TTS_BUSY');
    if (r.status !== 200) {
      console.warn('[tts] Khaya error', r.status, r.buf.toString('utf8', 0, 300));
      throw new SpeechError('Could not create the audio. Please try again.', 502);
    }
    lastOk.tts = Date.now();
    if (/json/i.test(r.type)) {
      const j = JSON.parse(r.buf.toString('utf8'));
      const b64 = j.audio || j.audio_content || j.audioContent || j.data;
      if (typeof b64 === 'string' && b64.length > 100) return Buffer.from(b64.replace(/^data:[^,]+,/, ''), 'base64');
      throw new SpeechError('The voice service sent an unexpected reply.', 502);
    }
    return r.buf;
  });
}

/** MP3 frame length in bytes from its 4-byte header (Layer III), or 0. */
function mp3FrameLength(b, i) {
  if (i + 4 > b.length || b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return 0;
  const ver = (b[i + 1] >> 3) & 3; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
  const layer = (b[i + 1] >> 1) & 3;
  if (ver === 1 || layer !== 1) return 0;
  const brIdx = b[i + 2] >> 4;
  const srIdx = (b[i + 2] >> 2) & 3;
  const pad = (b[i + 2] >> 1) & 1;
  if (brIdx === 0 || brIdx === 15 || srIdx === 3) return 0;
  const BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const BR2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  const SR = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
  const br = (ver === 3 ? BR1 : BR2)[brIdx] * 1000;
  const sr = SR[ver][srIdx];
  return Math.floor(((ver === 3 ? 144 : 72) * br) / sr) + pad;
}

/** MP3 audio frames only: drops the ID3 tag and the Xing/Info header frame. */
function mp3Frames(buf) {
  let i = 0;
  if (buf.toString('latin1', 0, 3) === 'ID3' && buf.length > 10) {
    const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
    i = 10 + size + ((buf[5] & 0x10) ? 10 : 0);
  }
  while (i < buf.length - 4 && !mp3FrameLength(buf, i)) i += 1;
  const len = mp3FrameLength(buf, i);
  if (len) {
    const head = buf.toString('latin1', i, Math.min(buf.length, i + 64));
    if (head.includes('Xing') || head.includes('Info')) i += len;
  }
  return buf.subarray(i);
}

/** Join MP3 clips into one stream a browser plays (and times) correctly. */
function concatMp3(buffers) {
  if (buffers.length === 1) return buffers[0];
  return Buffer.concat(buffers.map(mp3Frames));
}

/** App language id → Khaya speech-recognition code. */
const ASR_LANGS = { tw: 'twi', fat: 'fat', ee: 'ewe', gaa: 'gaa', dag: 'dag' };
const ASR_URL = process.env.KHAYA_ASR_URL || 'https://api.khaya.ai/asr/v1/transcribe';
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;

function asrLanguages() {
  const key = getKhayaApiKey();
  return key && (/^usr_/.test(key) || process.env.KHAYA_ASR_URL) ? Object.keys(ASR_LANGS) : [];
}

/** Speech → text in a Ghanaian language. `audio` is the raw recording (webm, mp4, ogg, wav or mp3). */
async function transcribe(audio, mimeType, lang) {
  const language = ASR_LANGS[lang];
  if (!language) throw new SpeechError('Voice input is not available in that language yet.', 400, 'STT_LANGUAGE');
  if (!audio || audio.length < 1000) throw new SpeechError("I didn't hear anything. Please try again.", 400, 'STT_EMPTY');
  if (audio.length > MAX_AUDIO_BYTES) throw new SpeechError('That recording is too long. Please keep it under a minute.', 413, 'STT_TOO_LONG');
  const key = getKhayaApiKey();
  if (!key) throw new SpeechError('Voice input in Ghanaian languages is not set up yet.', 503, 'STT_NOT_CONFIGURED');
  const type = /^(audio|video)\//.test(mimeType || '') ? String(mimeType).split(';')[0] : 'application/octet-stream';

  const attempt = async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60_000);
    const startedAt = Date.now();
    let tracked = false;
    const track = (status) => {
      if (tracked) return; // one record per request, even if reading the reply fails later
      tracked = true;
      recordApiCall('khaya', { kind: `speech to text (${language})`, ok: status === 200, status, units: audio.length, latencyMs: Date.now() - startedAt, detail: `${Math.round(audio.length / 1024)} KB of audio` });
    };
    try {
      const res = await fetch(`${ASR_URL}?language=${encodeURIComponent(language)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': type },
        body: audio,
        signal: ctrl.signal,
      });
      track(res.status);
      const txt = await res.text();
      let json = null;
      try {
        json = JSON.parse(txt);
      } catch {
        /* not JSON */
      }
      return { status: res.status, json, txt };
    } catch (err) {
      track(0);
      return { status: 0, json: null, txt: '', timedOut: err.name === 'AbortError' };
    } finally {
      clearTimeout(timer);
    }
  };

  return asrQueued(async () => {
    let r = await attempt();
    for (let i = 0; i < 3 && shouldRetry(r.status); i += 1) {
      await sleep(retryWait(r.status, r.json, i) * 1000);
      r = await attempt();
    }
    if (r.status === 0) {
      if (r.timedOut) throw new SpeechError('Listening took too long. Please try again.', 504, 'STT_TIMEOUT');
      throw new SpeechError('Could not reach the voice service. Please try again.', 502);
    }
    if (r.status === 401 || r.status === 403) {
      console.warn('[stt] Khaya rejected the key:', r.status, r.txt.slice(0, 200));
      throw new SpeechError('The Ghanaian voice service rejected the key. Check it in Admin → Settings & Keys.', 503, 'STT_KEY_REJECTED');
    }
    if (r.status === 429) throw new SpeechError('Many people are talking to Agyenim right now. Please try again in a minute.', 429, 'STT_BUSY');
    if (r.status !== 200) {
      console.warn('[stt] Khaya error', r.status, r.txt.slice(0, 300));
      throw new SpeechError("Sorry, I couldn't understand that recording. Please try again.", 502);
    }
    lastOk.asr = Date.now();
    const text = String(r.json?.text || r.json?.transcription || '').trim();
    if (!text) throw new SpeechError("I didn't catch that. Please speak a little louder and try again.", 422, 'STT_EMPTY');
    return text;
  });
}

/** A short, quiet 16 kHz WAV clip: enough to wake the recognition model. */
function quietWav(seconds = 0.8) {
  const n = Math.round(16000 * seconds);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i += 1) data.writeInt16LE(Math.round((Math.random() - 0.5) * 60), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const warming = { asr: null, tts: null };
/**
 * Wake Khaya up while the person is still talking, so their voice note (and
 * the spoken reply) don't hit a sleeping model. Does nothing if the service
 * answered in the last few minutes. Never throws.
 */
function warmUp(lang = 'tw') {
  if (!getKhayaApiKey()) return { asr: false, tts: false };
  const now = Date.now();
  const out = { asr: false, tts: false };
  if (ASR_LANGS[lang] && asrLanguages().length && now - lastOk.asr > WARM_FOR_MS && !warming.asr) {
    out.asr = true;
    warming.asr = transcribe(quietWav(), 'audio/wav', lang)
      .catch((err) => {
        // An empty transcript still means the model answered.
        if (err?.code === 'STT_EMPTY') lastOk.asr = Date.now();
      })
      .finally(() => {
        warming.asr = null;
      });
  }
  if (KHAYA_LANGS[lang] && now - lastOk.tts > WARM_FOR_MS && !warming.tts) {
    out.tts = true;
    warming.tts = callKhaya('Yoo.', KHAYA_LANGS[lang], 'female')
      .catch(() => {})
      .finally(() => {
        warming.tts = null;
      });
  }
  return out;
}

function cacheFile(language, voice, text) {
  const h = crypto.createHash('sha256').update(`${language}|${voice}|${text}`).digest('hex').slice(0, 32);
  return path.join(CACHE_DIR, `${h}.bin`);
}

function pruneCache() {
  try {
    const files = fs
      .readdirSync(CACHE_DIR)
      .map((f) => {
        const p = path.join(CACHE_DIR, f);
        const st = fs.statSync(p);
        return { p, size: st.size, t: st.atimeMs || st.mtimeMs };
      })
      .sort((a, b) => a.t - b.t);
    let total = files.reduce((n, f) => n + f.size, 0);
    for (const f of files) {
      if (total <= CACHE_MAX_BYTES) break;
      fs.unlinkSync(f.p);
      total -= f.size;
    }
  } catch {
    /* cache is best-effort */
  }
}

/**
 * Speak `text` in `lang` (an app language id: tw, fat, ee, gaa, dag).
 * Returns { audio: Buffer, contentType, cached }.
 */
async function synthesize(text, lang, voice = 'female', { allowNew = true } = {}) {
  const language = KHAYA_LANGS[lang];
  if (!language) throw new SpeechError('That language does not have a voice yet.', 400, 'TTS_LANGUAGE');
  const v = VOICES.includes(voice) ? voice : 'female';
  const clean = speakableText(text);
  if (!clean) throw new SpeechError('Nothing to read aloud.', 400, 'TTS_EMPTY');

  const file = cacheFile(language, v, clean);
  try {
    const audio = fs.readFileSync(file);
    const now = new Date();
    fs.utimes(file, now, now, () => {});
    return { audio, contentType: sniffAudio(audio) || 'audio/wav', cached: true };
  } catch {
    /* not cached */
  }

  if (inflight.has(file)) return inflight.get(file);
  if (!allowNew) {
    throw new SpeechError('You have played a lot of audio this hour. Please try again a little later.', 429, 'TTS_LIMIT');
  }
  const job = (async () => {
    const chunks = chunkText(clean);
    const results = new Array(chunks.length);
    let next = 0;
    const worker = async () => {
      while (next < chunks.length) {
        const i = next++;
        results[i] = await callKhaya(chunks[i], language, v);
      }
    };
    await worker(); // one at a time: Khaya limits requests per minute

    const kinds = results.map(sniffAudio);
    let audio;
    if (kinds.every((k) => k === 'audio/wav')) audio = results.length > 1 ? concatWav(results) : results[0];
    else if (kinds.every((k) => k === 'audio/mpeg')) audio = concatMp3(results);
    else audio = results[0];
    const contentType = sniffAudio(audio) || 'audio/wav';

    try {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(file, audio);
      pruneCache();
    } catch (err) {
      console.warn('[tts] cache write failed:', err.message);
    }
    return { audio, contentType, cached: false };
  })();
  inflight.set(file, job);
  try {
    return await job;
  } finally {
    inflight.delete(file);
  }
}

module.exports = {
  synthesize,
  transcribe,
  warmUp,
  quietWav,
  asrLanguages,
  isConfigured,
  supportedLanguages,
  speakableText,
  chunkText,
  concatWav,
  concatMp3,
  SpeechError,
  KHAYA_LANGS,
};
