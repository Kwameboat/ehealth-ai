/**
 * Chat history kept on this phone / browser only (never on the server, as the privacy policy says).
 *
 * Saved per signed-in user. Photos are stored as small previews: a full camera photo as a data URL
 * is several MB, and browser storage (about 5 MB in total) filled up after one or two photos, after
 * which nothing more was saved.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const LEGACY_KEY = '@ehealth_smart_chat_v2';
const KEEP_MESSAGES = 120;
const KEEP_PAST_CHATS = 15;
const MAX_INLINE_IMAGE = 160 * 1024; // characters of a data: URL kept in history

const currentKey = (uid) => `@ehealth_chat_v3:${uid || 'guest'}`;
const pastKey = (uid) => `@ehealth_chat_past_v1:${uid || 'guest'}`;

function keepUri(uri) {
  if (!uri || typeof uri !== 'string') return null;
  if (uri.startsWith('blob:')) return null; // gone after the page reloads
  if (uri.startsWith('data:') && uri.length > MAX_INLINE_IMAGE) return null;
  return uri;
}

function slimAttachment(a) {
  if (!a) return null;
  const out = { type: a.type, name: a.name };
  if (a.type === 'multi') {
    out.uris = (a.uris || []).map(keepUri).filter(Boolean);
    out.count = a.count || a.uris?.length || 0;
  } else {
    const uri = keepUri(a.uri);
    if (uri) out.uri = uri;
  }
  return out;
}

function slimMessage(m) {
  return {
    id: m.id,
    role: m.role,
    text: m.text,
    ts: m.ts?.toISOString?.() || m.ts || null,
    status: m.status === 'sending' ? 'failed' : m.status,
    lang: m.lang,
    error: m.error || undefined,
    actions: m.actions || null,
    attachment: slimAttachment(m.attachment),
  };
}

function revive(list) {
  return (Array.isArray(list) ? list : [])
    .filter((m) => m && m.id && m.role)
    .map((m) => ({ ...m, ts: m.ts ? new Date(m.ts) : new Date() }));
}

async function setWithFallback(key, list) {
  try {
    await AsyncStorage.setItem(key, JSON.stringify(list));
    return true;
  } catch {
    // Storage full: keep the text, drop the pictures, keep fewer messages.
    try {
      const lean = list.slice(-60).map((m) => (m.attachment ? { ...m, attachment: { type: m.attachment.type, name: m.attachment.name } } : m));
      await AsyncStorage.setItem(key, JSON.stringify(lean));
      return true;
    } catch {
      return false;
    }
  }
}

export async function loadChat(uid) {
  try {
    let raw = await AsyncStorage.getItem(currentKey(uid));
    if (!raw) {
      // History saved by earlier versions (one shared key): move it to this user.
      raw = await AsyncStorage.getItem(LEGACY_KEY);
      if (raw) {
        await AsyncStorage.setItem(currentKey(uid), raw).catch(() => {});
        await AsyncStorage.removeItem(LEGACY_KEY).catch(() => {});
      }
    }
    return raw ? revive(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export function saveChat(uid, messages) {
  const list = (messages || []).slice(-KEEP_MESSAGES).map(slimMessage);
  return setWithFallback(currentKey(uid), list);
}

export async function clearCurrentChat(uid) {
  await AsyncStorage.removeItem(currentKey(uid)).catch(() => {});
}

/** A conversation worth keeping has at least one message from the person. */
export function isWorthKeeping(messages) {
  return (messages || []).some((m) => m.role === 'user');
}

function chatTitle(messages) {
  const first = messages.find((m) => m.role === 'user' && m.text);
  return String(first?.text || 'Conversation').replace(/\s+/g, ' ').trim().slice(0, 80);
}

export async function loadPastChats(uid) {
  try {
    const raw = await AsyncStorage.getItem(pastKey(uid));
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function savePastChats(uid, list) {
  let keep = list.slice(0, KEEP_PAST_CHATS);
  // If storage is full, drop the oldest past chats until it fits.
  while (keep.length) {
    try {
      await AsyncStorage.setItem(pastKey(uid), JSON.stringify(keep));
      return;
    } catch {
      keep = keep.slice(0, -1);
    }
  }
  await AsyncStorage.removeItem(pastKey(uid)).catch(() => {});
}

/** Put a finished conversation in "Past chats". */
export async function archiveChat(uid, messages) {
  if (!isWorthKeeping(messages)) return;
  const slim = messages.slice(-KEEP_MESSAGES).map(slimMessage);
  const lastTs = slim[slim.length - 1]?.ts || new Date().toISOString();
  const entry = { id: `c-${Date.now()}`, title: chatTitle(slim), updatedAt: lastTs, count: slim.length, messages: slim };
  const list = await loadPastChats(uid);
  await savePastChats(uid, [entry, ...list]);
}

/** Take a past chat out of the list (to continue it). */
export async function takePastChat(uid, id) {
  const list = await loadPastChats(uid);
  const found = list.find((c) => c.id === id);
  await savePastChats(uid, list.filter((c) => c.id !== id));
  return found ? revive(found.messages) : null;
}

export async function deletePastChat(uid, id) {
  const list = await loadPastChats(uid);
  await savePastChats(uid, list.filter((c) => c.id !== id));
}
