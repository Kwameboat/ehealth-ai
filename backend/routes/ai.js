const express = require('express');
const { requireUserAuth } = require('../middleware/userAuth');
const { deductPoints, PointsError } = require('../services/points');
const { flushDb } = require('../db/init');
const { ensureRouteDatabase } = require('../middleware/requestDb');
const {
  callGemini,
  resolveChatFeatureKey,
  resolveGenerationConfig,
} = require('../services/gemini');
const {
  formatSymptomGeminiResponse,
  isSymptomFeature,
} = require('../services/clinicalResponseFormat');
const { SYMPTOM_SYSTEM_INSTRUCTION } = require('../services/symptomClinicalPrompt');
const { logUsage } = require('../services/points');
const { smartChat } = require('../services/smartAssistant');

const router = express.Router();
const { getGeminiModel } = require('../services/settings');

router.use((req, res, next) => ensureRouteDatabase(req, res, next, 15_000));
router.use(requireUserAuth);
// Only this router's AI routes need consent; other /api requests pass through here too.
router.use(['/gemini', '/chat'], require('../services/privacy').requireConsent);

async function handlePointsError(res, e, userId, featureKey) {
  if (e instanceof PointsError) {
    if (userId && featureKey) await logUsage(userId, featureKey, 0, 'insufficient_points');
    return res.status(e.status).json({
      error: { message: e.message, code: e.code, pointsBalance: e.balance },
    });
  }
  return null;
}

router.post('/gemini/generateContent', async (req, res) => {
  const featureKey = req.body?.featureKey || 'symptom_text';
  try {
    const { contents, model } = req.body || {};
    if (!contents || !Array.isArray(contents)) {
      return res.status(400).json({ error: { message: 'Invalid request' } });
    }

    // The app already got a time-out message: don't charge for a reply it will never see.
    if (res.headersSent) return;
    const deduction = await deductPoints(req.userId, featureKey);
    const generationConfig = resolveGenerationConfig(featureKey);
    const symptom = isSymptomFeature(featureKey);
    const data = await callGemini(contents, model || getGeminiModel(), {
      ...(generationConfig ? { generationConfig } : {}),
      ...(symptom ? { systemInstruction: SYMPTOM_SYSTEM_INSTRUCTION } : {}),
    });
    const formatted = symptom ? formatSymptomGeminiResponse(data, contents) : data;
    res.json({
      ...formatted,
      points: { charged: deduction.charged, balance: deduction.balance },
    });
  } catch (e) {
    const handled = await handlePointsError(res, e, req.userId, featureKey);
    if (handled) return handled;
    res.status(e.status || 500).json({ error: { message: e.message } });
  }
});

router.post('/chat', async (req, res) => {
  let featureKey = 'chat_text';
  // Long enough for a photo or a web search (with one fallback) to finish; the app waits longer.
  const chatTimeout = setTimeout(() => {
    if (!res.headersSent) {
      res.status(504).json({
        error: {
          message: 'The assistant took too long to answer. Please try again.',
          code: 'CHAT_TIMEOUT',
        },
      });
    }
  }, 85_000);

  try {
    const {
      history = [],
      userText = '',
      attachment = null,
      attachments = null,
      featureKey: overrideKey,
      language = 'auto',
    } = req.body || {};
    let smart;
    try {
      smart = await smartChat(req.userId, history, userText, attachment, attachments, { language });
    } catch (chatErr) {
      console.error('[chat] smartChat failed:', chatErr?.message || chatErr);
      const text = String(userText || '').trim();
      if (
        /^(menu|help|features|options|what can you do|i need (some )?help|need (some )?help|need help|can you help( me)?|help me|please help)[!.?\s]*$/i.test(
          text
        )
      ) {
        smart = {
          reply:
            "Here's what I can help with in this app:\n\n" +
            '• Symptoms — describe how you feel\n' +
            '• NHIS — coverage in Ghana\n' +
            '• Diet — meals for diabetes & hypertension\n' +
            '• Find care — pharmacy, lab, clinic, or hospital\n' +
            '• Blood pressure — log with BP: 120/80\n' +
            '• Medicine scan, reminders & video doctors\n\n' +
            'Tap a shortcut below or ask your question.',
          meta: { intent: 'menu', phase: 'menu' },
          featureKey: 'chat_text',
          actions: [],
        };
      } else {
        // Don't disguise an AI outage as a canned reply (and don't charge for it).
        clearTimeout(chatTimeout);
        if (res.headersSent) return;
        return res.status(503).json({
          error: {
            message:
              'The AI assistant is unavailable right now. Please try again in a few minutes. If you need urgent care, call 112 or go to the nearest hospital.',
            code: 'AI_UNAVAILABLE',
          },
        });
      }
    }
    featureKey = overrideKey || smart.featureKey || resolveChatFeatureKey(attachment, attachments);

    if (!smart?.reply) {
      return res.status(500).json({ error: { message: 'No response from the assistant' } });
    }

    // The app already got a time-out message: don't charge for a reply it will never see.
    if (res.headersSent) return;
    const deduction = await deductPoints(req.userId, featureKey);
    flushDb();
    if (res.headersSent) return;
    res.setHeader('X-Chat-Engine', '2');
    res.json({
      reply: smart.reply,
      meta: smart.meta,
      actions: smart.actions || [],
      points: { charged: deduction.charged, balance: deduction.balance, featureKey },
    });
  } catch (e) {
    if (res.headersSent) return;
    const handled = await handlePointsError(res, e, req.userId, featureKey);
    if (handled) return handled;
    res.status(e.status || 500).json({ error: { message: e.message } });
  } finally {
    clearTimeout(chatTimeout);
  }
});

module.exports = router;
