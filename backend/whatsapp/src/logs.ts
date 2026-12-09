import type { WhatsAppDeps } from './deps';
import { normalizePhone } from './phone';

export interface LogEntry {
  id: string;
  userId: string | null;
  phone: string;
  messageType: string;
  featureKey: string | null;
  pointsCharged: number;
  status: string;
  payloadPreview: string | null;
  responsePreview: string | null;
  createdAt: string;
}

export async function insertWhatsAppLog(
  deps: WhatsAppDeps,
  row: Omit<LogEntry, 'id' | 'createdAt'> & { id?: string; createdAt?: string }
): Promise<void> {
  const id = row.id || deps.uuid();
  const createdAt = row.createdAt || deps.now();
  (await deps.db.run(`INSERT INTO whatsapp_logs
       (id, user_id, phone, message_type, feature_key, points_charged, status, payload_preview, response_preview, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id,
      row.userId,
      row.phone,
      row.messageType,
      row.featureKey,
      row.pointsCharged,
      row.status,
      row.payloadPreview,
      row.responsePreview,
      createdAt));
}

export async function listWhatsAppLogs(deps: WhatsAppDeps, limit = 100): Promise<LogEntry[]> {
  const cap = Math.min(Math.max(limit, 1), 500);
  const rows = (await deps.db.all(`SELECT l.*, u.email, u.full_name
       FROM whatsapp_logs l
       LEFT JOIN users u ON u.id = l.user_id
       ORDER BY l.created_at DESC
       LIMIT ?`, cap)) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    userId: r.user_id ? String(r.user_id) : null,
    phone: String(r.phone),
    messageType: String(r.message_type),
    featureKey: r.feature_key ? String(r.feature_key) : null,
    pointsCharged: Number(r.points_charged) || 0,
    status: String(r.status),
    payloadPreview: r.payload_preview ? String(r.payload_preview) : null,
    responsePreview: r.response_preview ? String(r.response_preview) : null,
    createdAt: String(r.created_at),
    email: r.email ? String(r.email) : null,
    fullName: r.full_name ? String(r.full_name) : null,
  })) as LogEntry[];
}

export async function findUserByPhone(deps: WhatsAppDeps, phone: string) {
  const normalized = normalizePhone(phone);
  if (normalized.length < 9) return null;
  const users = (await deps.db.all(`SELECT * FROM users WHERE phone IS NOT NULL AND phone != ''`)) as Array<{
    id: string;
    phone: string;
    points_balance: number;
    is_active: number;
    full_name?: string;
    email?: string;
  }>;

  for (const user of users) {
    // Compare in international form (0241234567 == 233241234567); fall back to the
    // last 9 digits so a missing or different country code still matches.
    const up = normalizePhone(String(user.phone));
    if (up.length < 9) continue;
    if (up === normalized || up.slice(-9) === normalized.slice(-9)) {
      return user;
    }
  }
  return null;
}

export async function listRegisteredPhones(deps: WhatsAppDeps): Promise<string[]> {
  const rows = (await deps.db.all(`SELECT phone FROM users WHERE phone IS NOT NULL AND phone != '' AND is_active = 1`)) as Array<{ phone: string }>;
  return rows.map((r) => String(r.phone).replace(/\D/g, '')).filter(Boolean);
}

function preview(text: string, max = 180): string {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max)}…`;
}

export { preview };
