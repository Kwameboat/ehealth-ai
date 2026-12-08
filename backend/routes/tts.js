const express = require('express');
const { requireUserAuth } = require('../middleware/userAuth');
const speech = require('../services/ghanaSpeech');

const router = express.Router();

/** New (uncached) clips per user per hour: protects the Khaya quota. */
const HOURLY_LIMIT = Number(process.env.TTS_HOURLY_LIMIT) || 40;
const usage = new Map();

function overLimit(userId) {
  const now = Date.now();
  const list = (usage.get(userId) || []).filter((t) => now - t < 3600_000);
  usage.set(userId, list);
  return list.length >= HOURLY_LIMIT;
}

router.get('/tts/status', requireUserAuth, (req, res) => {
  res.json({
    enabled: speech.isConfigured(),
    languages: speech.supportedLanguages(),
    sttLanguages: speech.asrLanguages(),
  });
});

router.post('/tts', requireUserAuth, async (req, res) => {
  const { text, language, voice } = req.body || {};
  if (!text || typeof text !== 'string') {
    return res.status(400).json({ error: { message: 'Nothing to read aloud.', code: 'TTS_EMPTY' } });
  }
  if (!speech.supportedLanguages().includes(language)) {
    return res.status(400).json({ error: { message: 'That language does not have a voice yet.', code: 'TTS_LANGUAGE' } });
  }
  if (!speech.isConfigured()) {
    return res.status(503).json({ error: { message: 'Ghanaian speech is not set up yet.', code: 'TTS_NOT_CONFIGURED' } });
  }
  try {
    const limited = overLimit(req.userId);
    const result = await speech.synthesize(text, language, voice, { allowNew: !limited });
    if (!result.cached) usage.get(req.userId).push(Date.now());
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-TTS-Cached', result.cached ? '1' : '0');
    res.send(result.audio);
  } catch (err) {
    const status = err.status || 502;
    if (status >= 500 && err.code !== 'TTS_NOT_CONFIGURED') console.warn('[tts]', err.message);
    res.status(status).json({ error: { message: err.message || 'Could not create the audio.', code: err.code || 'TTS_FAILED' } });
  }
});

/**
 * Called when someone starts a voice note in a Ghanaian language: wakes the
 * Khaya models (if they have been idle) while the person is still talking.
 */
router.post('/stt/warm', requireUserAuth, (req, res) => {
  const language = String(req.query.language || req.body?.language || '');
  if (!speech.supportedLanguages().includes(language)) return res.status(400).json({ error: { message: 'Unknown language.', code: 'STT_LANGUAGE' } });
  res.status(202).json({ warming: speech.warmUp(language) });
});

/** Recordings per user per hour sent for Ghanaian speech recognition. */
const STT_HOURLY_LIMIT = Number(process.env.STT_HOURLY_LIMIT) || 60;
const sttUsage = new Map();

router.post(
  '/stt',
  requireUserAuth,
  express.raw({ type: ['audio/*', 'video/webm', 'video/mp4', 'application/octet-stream'], limit: '9mb' }),
  async (req, res) => {
    const language = String(req.query.language || '');
    if (!speech.asrLanguages().includes(language)) {
      return res.status(400).json({ error: { message: 'Voice input is not available in that language yet.', code: 'STT_LANGUAGE' } });
    }
    const now = Date.now();
    const list = (sttUsage.get(req.userId) || []).filter((t) => now - t < 3600_000);
    if (list.length >= STT_HOURLY_LIMIT) {
      return res.status(429).json({ error: { message: 'You have used voice input a lot this hour. Please type, or try again later.', code: 'STT_LIMIT' } });
    }
    list.push(now);
    sttUsage.set(req.userId, list);
    try {
      const text = await speech.transcribe(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), req.get('content-type'), language);
      res.json({ text });
    } catch (err) {
      const status = err.status || 502;
      res.status(status).json({ error: { message: err.message || 'Could not understand the recording.', code: err.code || 'STT_FAILED' } });
    }
  }
);

module.exports = router;
