/**
 * In-app video consultations.
 *
 * Video and audio go directly between the doctor's and patient's devices (WebRTC). This server
 * only introduces them to each other over a WebSocket at /ws/call ("signalling") and hands out
 * the STUN/TURN servers they use to find a route. Nothing of the call passes through or is
 * stored here, except when a TURN relay is configured, which forwards encrypted media it cannot read.
 *
 * Settings (all optional):
 *   STUN_URLS        comma-separated, default Google's public STUN servers
 *   TURN_URLS        comma-separated, e.g. turn:turn.example.com:3478,turns:turn.example.com:5349
 *   TURN_SECRET      coturn "static-auth-secret": short-lived credentials are made per call
 *   TURN_USERNAME / TURN_CREDENTIAL   fixed credentials, if the TURN server doesn't use a secret
 */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { WebSocketServer } = require('ws');
const { db } = require('../db');
const { now } = require('../db/init');
const { JWT_SECRET } = require('../middleware/userAuth');

const OPEN_BEFORE_MIN = Number(process.env.CALL_OPEN_BEFORE_MIN) || 15;
const OPEN_AFTER_MIN = Number(process.env.CALL_OPEN_AFTER_MIN) || 120;
const TOKEN_TTL_SEC = 4 * 3600;
const JOINABLE = new Set(['pending', 'confirmed', 'scheduled']);

function httpError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

function list(v) {
  return String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
}

function iceServers(consultationId) {
  const stun = list(process.env.STUN_URLS);
  const servers = [{ urls: stun.length ? stun : ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  const turn = list(process.env.TURN_URLS);
  if (turn.length) {
    if (process.env.TURN_SECRET) {
      const username = `${Math.floor(Date.now() / 1000) + TOKEN_TTL_SEC}:${String(consultationId).slice(0, 8)}`;
      const credential = crypto.createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64');
      servers.push({ urls: turn, username, credential });
    } else if (process.env.TURN_USERNAME) {
      servers.push({ urls: turn, username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL || '' });
    }
  }
  return servers;
}

function hasTurn() {
  return list(process.env.TURN_URLS).length > 0 && !!(process.env.TURN_SECRET || process.env.TURN_USERNAME);
}

/** When the call can be joined: from a little before the slot until a while after it ends. */
function callWindow(c) {
  const start = new Date(c.scheduled_at).getTime();
  const end = start + (Number(c.duration_min) || 30) * 60000;
  return { opensAt: start - OPEN_BEFORE_MIN * 60000, closesAt: end + OPEN_AFTER_MIN * 60000 };
}

async function loadConsultation(id) {
  return db.get(
    `SELECT c.*, d.full_name AS doctor_name, d.user_id AS doctor_user_id, d.specialty,
            u.full_name AS patient_name, u.email AS patient_email
       FROM consultations c
       JOIN doctors d ON d.id = c.doctor_id
       JOIN users u ON u.id = c.user_id
      WHERE c.id = ?`,
    id
  );
}

function checkJoinable(c) {
  if (!c) throw httpError(404, 'Consultation not found');
  if (!JOINABLE.has(c.status)) {
    throw httpError(400, c.status === 'completed' ? 'This consultation has ended.' : `This consultation is ${c.status}.`, 'NOT_JOINABLE');
  }
  const { opensAt, closesAt } = callWindow(c);
  const t = Date.now();
  if (t < opensAt) {
    const mins = Math.ceil((opensAt - t) / 60000);
    const when = mins >= 120 ? `in about ${Math.round(mins / 60)} hours` : `in ${mins} minute${mins === 1 ? '' : 's'}`;
    throw httpError(400, `The video room opens ${OPEN_BEFORE_MIN} minutes before your appointment (${when}).`, 'TOO_EARLY');
  }
  if (t > closesAt) throw httpError(400, 'The time for this video call has passed.', 'TOO_LATE');
}

/**
 * Returns the in-app call link for the patient (role "patient") or the doctor (role "doctor").
 * The link carries a signed token for this one consultation in the #fragment, so it never
 * reaches server logs.
 */
async function createCallLink(consultationId, { userId, role }) {
  const c = await loadConsultation(consultationId);
  if (!c) throw httpError(404, 'Consultation not found');
  if (role === 'patient' && c.user_id !== userId) throw httpError(404, 'Consultation not found');
  if (role === 'doctor' && c.doctor_user_id !== userId) throw httpError(404, 'Consultation not found');
  checkJoinable(c);
  const token = jwt.sign({ type: 'call', cid: c.id, role, sub: userId }, JWT_SECRET, { expiresIn: TOKEN_TTL_SEC });
  return { callPath: `/call/#t=${token}`, token };
}

// ---------------------------------------------------------------------------
// Signalling
// ---------------------------------------------------------------------------

/** consultationId -> { patient?: ws, doctor?: ws, notifiedAt?: number } */
const rooms = new Map();

function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function other(role) {
  return role === 'doctor' ? 'patient' : 'doctor';
}

async function markStarted(cid) {
  await db.run(`UPDATE consultations SET call_started_at = COALESCE(call_started_at, ?), updated_at = ? WHERE id = ?`, now(), now(), cid);
}

async function ringPatient(c, room) {
  if (room.notifiedAt && Date.now() - room.notifiedAt < 2 * 60000) return;
  room.notifiedAt = Date.now();
  try {
    await require('./notifications').notifyUser(c.user_id, {
      kind: 'video_call',
      title: `${c.doctor_name} is ready for your video call`,
      body: 'Open eHealth AI → Video Consultation → My bookings and tap Join video call.',
      screen: 'DoctorConsult',
      refId: c.id,
      ring: true,
    });
  } catch (e) {
    console.warn('[call] could not notify patient:', e.message);
  }
}

async function handleJoin(ws, token) {
  let payload;
  try {
    payload = jwt.verify(String(token || ''), JWT_SECRET);
    if (payload.type !== 'call') throw new Error('bad token');
  } catch {
    send(ws, { type: 'error', code: 'BAD_TOKEN', message: 'This call link has expired. Go back and tap Join again.' });
    return ws.close(4001, 'bad token');
  }
  const c = await loadConsultation(payload.cid);
  try {
    checkJoinable(c);
  } catch (e) {
    send(ws, { type: 'error', code: e.code || 'NOT_JOINABLE', message: e.message });
    return ws.close(4002, 'not joinable');
  }

  const { cid, role } = payload;
  ws.call = { cid, role };
  const room = rooms.get(cid) || {};
  rooms.set(cid, room);
  const previous = room[role];
  if (previous && previous !== ws) {
    send(previous, { type: 'replaced', message: 'You joined this call on another screen.' });
    previous.call = null;
    previous.close(4003, 'replaced');
  }
  room[role] = ws;

  const peer = room[other(role)];
  const names = { doctor: c.doctor_name, patient: c.patient_name || 'Patient' };
  send(ws, {
    type: 'joined',
    role,
    selfName: names[role],
    peerName: names[other(role)],
    peerPresent: !!peer,
    iceServers: iceServers(cid),
    consultation: {
      id: c.id,
      doctorName: c.doctor_name,
      specialty: c.specialty,
      patientName: names.patient,
      scheduledAt: c.scheduled_at,
      durationMin: c.duration_min,
      chiefComplaint: role === 'doctor' ? c.chief_complaint : undefined,
    },
  });
  if (peer) {
    send(peer, { type: 'peer-joined', name: names[role] });
    markStarted(cid).catch(() => {});
  } else if (role === 'doctor') {
    ringPatient(c, room);
  }
}

function handleLeave(ws, { ended = false } = {}) {
  const info = ws.call;
  if (!info) return;
  ws.call = null;
  const room = rooms.get(info.cid);
  if (!room || room[info.role] !== ws) return;
  delete room[info.role];
  const peer = room[other(info.role)];
  send(peer, { type: ended ? 'ended' : 'peer-left', by: info.role });
  if (!room.doctor && !room.patient) rooms.delete(info.cid);
}

async function endConsultation(ws) {
  const info = ws.call;
  if (!info || info.role !== 'doctor') return;
  const ts = now();
  await db.run(
    `UPDATE consultations SET status = 'completed', call_ended_at = ?, updated_at = ? WHERE id = ? AND status IN ('pending','confirmed','scheduled')`,
    ts, ts, info.cid
  );
  handleLeave(ws, { ended: true });
}

function attach(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    const path = (req.url || '').split('?')[0];
    if (path !== '/ws/call') return;
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    // The first message must be "join" within 15 s.
    const joinTimer = setTimeout(() => { if (!ws.call) ws.close(4000, 'join timeout'); }, 15000);

    ws.on('message', async (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      try {
        if (msg.type === 'join') {
          clearTimeout(joinTimer);
          await handleJoin(ws, msg.token);
          return;
        }
        if (!ws.call) return;
        const room = rooms.get(ws.call.cid);
        const peer = room && room[other(ws.call.role)];
        if (msg.type === 'signal' || msg.type === 'media' || msg.type === 'chat') {
          send(peer, { type: msg.type, data: msg.data });
        } else if (msg.type === 'leave') {
          handleLeave(ws);
        } else if (msg.type === 'end') {
          await endConsultation(ws);
        } else if (msg.type === 'ping') {
          send(ws, { type: 'pong' });
        }
      } catch (e) {
        console.error('[call]', e);
      }
    });

    ws.on('close', () => {
      clearTimeout(joinTimer);
      handleLeave(ws);
    });
    ws.on('error', () => {});
  });

  // Keep connections open through proxies, and drop dead ones.
  const beat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        /* closing */
      }
    }
  }, 25000);
  beat.unref?.();
  wss.on('close', () => clearInterval(beat));
  console.log(`[call] video signalling ready on /ws/call${hasTurn() ? ' (TURN relay configured)' : ' (no TURN relay set)'}`);
  return wss;
}

module.exports = { attach, createCallLink, callWindow, checkJoinable, iceServers, hasTurn, httpError };
