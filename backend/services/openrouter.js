/**
 * OpenRouter (https://openrouter.ai) adapter.
 *
 * The app's AI features speak Gemini's request/response shape
 * ({ contents, systemInstruction, generationConfig } → { candidates[0].content.parts }).
 * This module translates that shape to OpenRouter's OpenAI-compatible
 * chat completions API and back, so every caller works unchanged.
 */
const { postJson } = require('./httpsJson');
const { costFromResponse, recordAiCost } = require('./aiCost');

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

function dataUrl(mimeType, data) {
  return `data:${mimeType};base64,${data}`;
}

const AUDIO_FORMATS = {
  'audio/ogg': 'ogg',
  'audio/opus': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/aac': 'aac',
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/flac': 'flac',
  'audio/webm': 'webm',
};

/** Gemini part → OpenAI content part. */
function toContentPart(part) {
  if (part == null) return null;
  if (typeof part.text === 'string') return { type: 'text', text: part.text };
  const inline = part.inline_data || part.inlineData;
  if (!inline?.data) return null;
  const mime = (inline.mime_type || inline.mimeType || 'application/octet-stream').toLowerCase();
  if (mime.startsWith('image/')) {
    return { type: 'image_url', image_url: { url: dataUrl(mime, inline.data) } };
  }
  if (mime.startsWith('audio/')) {
    const base = mime.split(';')[0];
    return {
      type: 'input_audio',
      input_audio: { data: inline.data, format: AUDIO_FORMATS[base] || base.split('/')[1] || 'ogg' },
    };
  }
  const ext = mime === 'application/pdf' ? 'pdf' : mime.split('/')[1] || 'bin';
  return { type: 'file', file: { filename: `attachment.${ext}`, file_data: dataUrl(mime, inline.data) } };
}

function hasMedia(contents) {
  return (contents || []).some((c) =>
    (c?.parts || []).some((p) => p && (p.inline_data || p.inlineData))
  );
}

/** Gemini contents + systemInstruction → OpenAI messages. */
function toMessages(contents, systemInstruction) {
  const messages = [];
  if (systemInstruction) {
    const text =
      typeof systemInstruction === 'string'
        ? systemInstruction
        : (systemInstruction.parts || []).map((p) => p.text || '').join('\n');
    if (text.trim()) messages.push({ role: 'system', content: text });
  }
  for (const c of contents || []) {
    const role = c?.role === 'model' || c?.role === 'assistant' ? 'assistant' : 'user';
    const parts = (c?.parts || []).map(toContentPart).filter(Boolean);
    if (!parts.length) continue;
    const textOnly = parts.every((p) => p.type === 'text');
    // Assistant turns must be plain strings for some providers.
    messages.push({
      role,
      content: textOnly || role === 'assistant' ? parts.map((p) => p.text || '').join('\n') : parts,
    });
  }
  return messages;
}

function toRequestOptions(generationConfig = {}) {
  const out = {};
  if (generationConfig.maxOutputTokens) out.max_tokens = generationConfig.maxOutputTokens;
  if (generationConfig.temperature !== undefined) out.temperature = generationConfig.temperature;
  if (generationConfig.topP !== undefined) out.top_p = generationConfig.topP;
  if (generationConfig.responseMimeType === 'application/json') {
    out.response_format = { type: 'json_object' };
  }
  return out;
}

const FINISH_REASONS = { length: 'MAX_TOKENS', stop: 'STOP', content_filter: 'SAFETY' };

/** OpenAI response → Gemini-shaped response. */
function toGeminiResponse(data) {
  const choice = data?.choices?.[0] || {};
  const content = choice.message?.content;
  const text = Array.isArray(content)
    ? content.map((p) => p?.text || '').join('')
    : String(content || '');
  const citations = [];
  for (const a of choice.message?.annotations || []) {
    const c = a?.url_citation || (a?.type === 'url_citation' ? a : null);
    if (c?.url && !citations.some((x) => x.url === c.url)) citations.push({ url: c.url, title: c.title || '' });
  }
  return {
    candidates: [
      {
        content: { role: 'model', parts: [{ text }] },
        finishReason: FINISH_REASONS[choice.finish_reason] || choice.finish_reason || 'STOP',
      },
    ],
    usageMetadata: data?.usage
      ? {
          promptTokenCount: data.usage.prompt_tokens,
          candidatesTokenCount: data.usage.completion_tokens,
          totalTokenCount: data.usage.total_tokens,
        }
      : undefined,
    modelVersion: data?.model,
    provider: 'openrouter',
    citations,
  };
}

/** Turn OpenRouter's terse errors into something an admin can act on. */
function explainOpenRouterError(code, detail, models) {
  if (code === 401) {
    return `the API key was rejected (${detail}). Check OPENROUTER_API_KEY in Coolify (no quotes or spaces) or in Admin → Settings & Keys, then redeploy/restart.`;
  }
  if (code === 402) {
    return `the OpenRouter account has no credits left (${detail}). Add credits at openrouter.ai/settings/credits.`;
  }
  if (code === 403) return `access denied (${detail}). The key may be disabled or limited — check it at openrouter.ai/settings/keys.`;
  if ((code === 400 || code === 404) && /model/i.test(detail)) {
    return `model problem (${detail}). Models in use: ${models.join(', ')}. Fix OPENROUTER_MODEL or clear it to use the default.`;
  }
  if (code === 429) return `rate limited (${detail}). Try again shortly or add credits/raise the key limit.`;
  return detail;
}

/** Comma-separated list → primary model + fallbacks (OpenRouter `models` routing). */
function parseModels(value) {
  return String(value || '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
}

/**
 * @param {object[]} contents Gemini-style contents
 * @param {object} opts { apiKey, model, visionModel, systemInstruction, generationConfig, timeoutMs }
 */
async function callOpenRouter(contents, opts = {}) {
  const { apiKey } = opts;
  if (!apiKey) {
    const err = new Error('OpenRouter API key is not configured. Add it in Admin → Settings & Keys.');
    err.status = 500;
    throw err;
  }
  const media = hasMedia(contents);
  const models = parseModels(media && opts.visionModel ? opts.visionModel : opts.model);
  if (!models.length) models.push('google/gemini-3.1-flash-lite');

  const payload = {
    model: models[0],
    ...(models.length > 1 ? { models } : {}),
    messages: toMessages(contents, opts.systemInstruction),
    ...toRequestOptions(opts.generationConfig),
    // Live web results for questions about current facts (OpenRouter web plugin).
    ...(opts.webSearch ? { plugins: [{ id: 'web', max_results: 5 }] } : {}),
  };

  const headers = {
    Authorization: `Bearer ${apiKey}`,
    'HTTP-Referer': process.env.PUBLIC_APP_URL || 'https://www.ehealthaigh.com',
    'X-Title': 'eHealth AI',
  };

  let res;
  const startedAt = Date.now();
  try {
    res = await postJson(OPENROUTER_URL, payload, opts.timeoutMs || 30_000, headers);
  } catch (err) {
    if (err.status === 504) err.message = 'AI response timed out — please try again in a moment.';
    throw err;
  }
  const { status, data } = res;
  if (status < 200 || status >= 300 || data?.error) {
    const raw = data?.error?.metadata?.raw;
    const code = status >= 400 ? status : Number(data?.error?.code) || 502;
    const detail = data?.error?.message
      ? `${data.error.message}${raw ? ` (${String(raw).slice(0, 200)})` : ''}`
      : `request failed (${status})`;
    const err = new Error(`OpenRouter: ${explainOpenRouterError(code, detail, models)}`);
    err.status = code;
    err.aiConfigError = [401, 402, 403].includes(code) || (code === 400 && /model/i.test(detail));
    throw err;
  }
  // The exact amount OpenRouter charged for this request (usage.cost, USD), for Admin → Dashboard.
  const cost = costFromResponse(data);
  if (cost) {
    recordAiCost({
      ...cost,
      kind: media ? 'vision' : opts.webSearch ? 'web' : 'chat',
      latencyMs: Date.now() - startedAt,
    });
  }
  return toGeminiResponse(data);
}

module.exports = { callOpenRouter, toMessages, toGeminiResponse, hasMedia, parseModels };
