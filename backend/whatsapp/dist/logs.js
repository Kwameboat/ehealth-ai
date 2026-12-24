"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.insertWhatsAppLog = insertWhatsAppLog;
exports.listWhatsAppLogs = listWhatsAppLogs;
exports.findUserByPhone = findUserByPhone;
exports.listRegisteredPhones = listRegisteredPhones;
exports.preview = preview;
const phone_1 = require("./phone");
async function insertWhatsAppLog(deps, row) {
    const id = row.id || deps.uuid();
    const createdAt = row.createdAt || deps.now();
    (await deps.db.run(`INSERT INTO whatsapp_logs
       (id, user_id, phone, message_type, feature_key, points_charged, status, payload_preview, response_preview, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, row.userId, row.phone, row.messageType, row.featureKey, row.pointsCharged, row.status, row.payloadPreview, row.responsePreview, createdAt));
}
/** Newest first. Filters run in the database, so they cover every saved message. */
async function listWhatsAppLogs(deps, limit = 100, filters = {}) {
    const cap = Math.min(Math.max(limit || 100, 1), 1000);
    const parts = [];
    const params = [];
    const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? Date.parse(`${v}T00:00:00.000Z`) : NaN);
    const text = String(filters.q || '').trim().toLowerCase().slice(0, 100);
    if (text) {
        const like = `%${text.replace(/[!%_]/g, '!$&')}%`;
        const columns = ['l.phone', 'l.payload_preview', 'l.response_preview', 'u.full_name', 'u.email'];
        parts.push(`(${columns.map((c) => `LOWER(${c}) LIKE ? ESCAPE '!'`).join(' OR ')})`);
        params.push(...columns.map(() => like));
    }
    if (filters.type) {
        parts.push('l.message_type = ?');
        params.push(filters.type);
    }
    if (filters.status) {
        parts.push('l.status = ?');
        params.push(filters.status);
    }
    const from = day(filters.from);
    if (!Number.isNaN(from)) {
        parts.push('l.created_at >= ?');
        params.push(new Date(from).toISOString());
    }
    const to = day(filters.to);
    if (!Number.isNaN(to)) {
        parts.push('l.created_at < ?');
        params.push(new Date(to + 86400000).toISOString());
    }
    const source = `FROM whatsapp_logs l LEFT JOIN users u ON u.id = l.user_id ${parts.length ? `WHERE ${parts.join(' AND ')}` : ''}`;
    const rows = (await deps.db.all(`SELECT l.*, u.email, u.full_name ${source} ORDER BY l.created_at DESC LIMIT ?`, ...params, cap));
    const count = (await deps.db.all(`SELECT COUNT(*) AS n ${source}`, ...params));
    const types = (await deps.db.all('SELECT DISTINCT message_type AS v FROM whatsapp_logs ORDER BY message_type'));
    const statuses = (await deps.db.all('SELECT DISTINCT status AS v FROM whatsapp_logs ORDER BY status'));
    const logs = rows.map((r) => ({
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
    }));
    return {
        logs,
        total: Number(count[0]?.n) || 0,
        types: types.map((t) => t.v),
        statuses: statuses.map((t) => t.v),
    };
}
async function findUserByPhone(deps, phone) {
    const normalized = (0, phone_1.normalizePhone)(phone);
    if (normalized.length < 9)
        return null;
    const users = (await deps.db.all(`SELECT * FROM users WHERE phone IS NOT NULL AND phone != ''`));
    for (const user of users) {
        // Compare in international form (0241234567 == 233241234567); fall back to the
        // last 9 digits so a missing or different country code still matches.
        const up = (0, phone_1.normalizePhone)(String(user.phone));
        if (up.length < 9)
            continue;
        if (up === normalized || up.slice(-9) === normalized.slice(-9)) {
            return user;
        }
    }
    return null;
}
async function listRegisteredPhones(deps) {
    const rows = (await deps.db.all(`SELECT phone FROM users WHERE phone IS NOT NULL AND phone != '' AND is_active = 1`));
    return rows.map((r) => String(r.phone).replace(/\D/g, '')).filter(Boolean);
}
function preview(text, max = 180) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    return t.length <= max ? t : `${t.slice(0, max)}…`;
}
