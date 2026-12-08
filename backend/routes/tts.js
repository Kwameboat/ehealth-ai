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
  res.json({ enabled: speech.isConfigured(), languages: speech.supportedLanguages() });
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

module.exports = router;
