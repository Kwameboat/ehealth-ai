const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { openDatabase } = require('./driver-sqljs');
const { resolveDatabasePath } = require('./resolveDbPath');
const { db, usePg } = require('./index');

const DB_PATH = resolveDatabasePath();

let rawDb;

function uuid() {
  return crypto.randomUUID();
}

function now() {
  return new Date().toISOString();
}

function getDb() {
  if (usePg()) throw new Error('getDb() is for the SQLite file only; use db from db/index.js');
  if (!rawDb) {
    throw new Error('Database not initialized — wait for startup or check server logs');
  }
  return rawDb;
}

async function initSchema() {

  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      full_name TEXT,
      points_balance INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admins (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS point_rules (
      id TEXT PRIMARY KEY,
      feature_key TEXT UNIQUE NOT NULL,
      feature_name TEXT NOT NULL,
      points_cost INTEGER NOT NULL DEFAULT 1,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS point_transactions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      amount INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      type TEXT NOT NULL,
      feature_key TEXT,
      note TEXT,
      admin_id TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS usage_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      feature_key TEXT NOT NULL,
      points_charged INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      metadata TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_transactions_user ON point_transactions(user_id);
    CREATE INDEX IF NOT EXISTS idx_usage_user ON usage_logs(user_id);
    CREATE INDEX IF NOT EXISTS idx_usage_created ON usage_logs(created_at);

    CREATE TABLE IF NOT EXISTS point_packages (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      points INTEGER NOT NULL,
      amount_kobo INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'NGN',
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      package_id TEXT,
      paystack_reference TEXT UNIQUE NOT NULL,
      amount_kobo INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'NGN',
      points_to_credit INTEGER NOT NULL,
      status TEXT NOT NULL,
      paystack_response TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (package_id) REFERENCES point_packages(id)
    );

    CREATE INDEX IF NOT EXISTS idx_payments_user ON payments(user_id);
    CREATE INDEX IF NOT EXISTS idx_payments_ref ON payments(paystack_reference);

    CREATE TABLE IF NOT EXISTS whatsapp_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      phone TEXT NOT NULL,
      message_type TEXT NOT NULL,
      feature_key TEXT,
      points_charged INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      payload_preview TEXT,
      response_preview TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE INDEX IF NOT EXISTS idx_whatsapp_logs_phone ON whatsapp_logs(phone);
    CREATE INDEX IF NOT EXISTS idx_whatsapp_logs_created ON whatsapp_logs(created_at);
  `);

  await migrateWhatsAppColumns();
  await migrateWhatsAppFeatureTables();
}

async function migrateWhatsAppFeatureTables() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS family_profiles (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      relationship TEXT,
      phone TEXT,
      conditions TEXT,
      notes TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (owner_user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS medication_reminders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      profile_id TEXT,
      medication_name TEXT NOT NULL,
      dosage_text TEXT NOT NULL,
      schedule_times TEXT NOT NULL,
      duration_days INTEGER,
      ends_at TEXT,
      next_fire_at TEXT,
      last_sent_at TEXT,
      adherence_count INTEGER NOT NULL DEFAULT 0,
      snooze_count INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (profile_id) REFERENCES family_profiles(id)
    );

    CREATE TABLE IF NOT EXISTS reminder_events (
      id TEXT PRIMARY KEY,
      reminder_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (reminder_id) REFERENCES medication_reminders(id),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS wa_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      phone TEXT NOT NULL,
      session_type TEXT NOT NULL,
      payload TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS health_tracker_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      profile_id TEXT,
      tracker_type TEXT NOT NULL,
      value_text TEXT NOT NULL,
      value_numeric REAL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (profile_id) REFERENCES family_profiles(id)
    );

    CREATE TABLE IF NOT EXISTS wa_delivery_orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      medication_name TEXT NOT NULL,
      amount_kobo INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'GHS',
      paystack_reference TEXT,
      paystack_url TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      delivery_address TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE INDEX IF NOT EXISTS idx_family_owner ON family_profiles(owner_user_id);
    CREATE INDEX IF NOT EXISTS idx_reminders_user ON medication_reminders(user_id);
    CREATE INDEX IF NOT EXISTS idx_reminders_next ON medication_reminders(next_fire_at);
    CREATE INDEX IF NOT EXISTS idx_wa_sessions_phone ON wa_sessions(phone);
    CREATE INDEX IF NOT EXISTS idx_tracker_user ON health_tracker_logs(user_id);
  `);

  await migrateDoctorsAndConsultations();
  await migrateUserBroadcasts();
  await migrateHomeVisits();
}

/** Home visits: patients book health personnel (nurse, doctor, lab tech…) to come to them. */
async function migrateHomeVisits() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS home_care_services (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      category TEXT NOT NULL DEFAULT 'nursing',
      icon TEXT,
      base_fee_kobo INTEGER NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'GHS',
      duration_min INTEGER NOT NULL DEFAULT 60,
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS home_care_providers (
      id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      profession TEXT NOT NULL,
      phone TEXT,
      email TEXT,
      license_number TEXT,
      service_areas TEXT,
      bio TEXT,
      photo_url TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS home_visits (
      id TEXT PRIMARY KEY,
      reference_code TEXT NOT NULL,
      user_id TEXT NOT NULL,
      service_id TEXT NOT NULL,
      provider_id TEXT,
      family_profile_id TEXT,
      patient_name TEXT NOT NULL,
      patient_phone TEXT NOT NULL,
      address TEXT NOT NULL,
      landmark TEXT,
      area TEXT,
      gps_address TEXT,
      latitude REAL,
      longitude REAL,
      scheduled_date TEXT NOT NULL,
      time_window TEXT NOT NULL,
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'requested',
      payment_method TEXT NOT NULL DEFAULT 'pay_on_visit',
      payment_status TEXT NOT NULL DEFAULT 'unpaid',
      amount_kobo INTEGER NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'GHS',
      paystack_reference TEXT,
      paystack_url TEXT,
      admin_notes TEXT,
      visit_summary TEXT,
      cancel_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (service_id) REFERENCES home_care_services(id),
      FOREIGN KEY (provider_id) REFERENCES home_care_providers(id)
    );

    CREATE INDEX IF NOT EXISTS idx_home_visits_user ON home_visits(user_id);
    CREATE INDEX IF NOT EXISTS idx_home_visits_status ON home_visits(status);
    CREATE INDEX IF NOT EXISTS idx_home_visits_date ON home_visits(scheduled_date);
    CREATE INDEX IF NOT EXISTS idx_home_visits_paystack ON home_visits(paystack_reference);
  `);
  // App login for health professionals: links a provider to a users row.
  try {
    await db.exec(`ALTER TABLE home_care_providers ADD COLUMN user_id TEXT`);
  } catch {
    /* column exists */
  }
  await db.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_providers_user ON home_care_providers(user_id) WHERE user_id IS NOT NULL`
  );
  await db.exec(`CREATE INDEX IF NOT EXISTS idx_home_visits_provider ON home_visits(provider_id)`);
}

/** Starter price list — admin edits it in Admin → Home Visits → Services. */
async function seedHomeCareServices() {
  const count = (await db.get('SELECT COUNT(*) AS c FROM home_care_services')).c;
  if (count > 0) return;
  const ts = now();
  const services = [
    ['Nurse home visit', 'Vital signs, general check-up, medication administration and health advice.', 'nursing', 'medical-bag', 15000, 60],
    ['Doctor home visit', 'A doctor examines the patient at home, diagnoses and prescribes.', 'doctor', 'stethoscope', 40000, 60],
    ['Lab sample collection', 'Blood, urine or other samples collected at home and taken to a partner lab. Lab test fees are separate.', 'lab', 'test-tube', 8000, 30],
    ['Wound care & dressing', 'Cleaning and dressing of wounds, ulcers or post-surgery sites.', 'nursing', 'bandage', 12000, 45],
    ['Injection / IV drip at home', 'Prescribed injections or IV fluids given at home. A valid prescription is required.', 'nursing', 'needle', 12000, 60],
    ['Physiotherapy session', 'Mobility, stroke rehab, joint and back pain therapy at home.', 'physio', 'human-cane', 20000, 60],
    ['Elderly care visit', 'Check-up, medication review and support for older adults.', 'elderly', 'account-heart', 15000, 90],
    ['Mother & baby check', 'Postnatal check for mother and newborn, breastfeeding and baby care support.', 'maternal', 'baby-face-outline', 15000, 60],
  ];
  const sql =
    `INSERT INTO home_care_services (id, name, description, category, icon, base_fee_kobo, currency, duration_min, is_active, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'GHS', ?, 1, ?, ?, ?)`;
  for (const [i, [name, desc, cat, icon, fee, dur]] of services.entries()) {
    await db.run(sql, uuid(), name, desc, cat, icon, fee, dur, i, ts, ts);
  }
}

async function migrateDoctorsAndConsultations() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS doctors (
      id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      specialty TEXT NOT NULL,
      bio TEXT,
      photo_url TEXT,
      license_number TEXT,
      hospital_affiliation TEXT,
      video_provider TEXT NOT NULL DEFAULT 'jitsi',
      video_room_slug TEXT,
      meet_url TEXT,
      consultation_fee_kobo INTEGER NOT NULL DEFAULT 5000,
      points_cost INTEGER NOT NULL DEFAULT 15,
      slot_duration_min INTEGER NOT NULL DEFAULT 30,
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS doctor_availability (
      id TEXT PRIMARY KEY,
      doctor_id TEXT NOT NULL,
      day_of_week INTEGER NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (doctor_id) REFERENCES doctors(id)
    );

    CREATE TABLE IF NOT EXISTS consultations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      doctor_id TEXT NOT NULL,
      scheduled_at TEXT NOT NULL,
      duration_min INTEGER NOT NULL DEFAULT 30,
      status TEXT NOT NULL DEFAULT 'pending',
      chief_complaint TEXT,
      video_url TEXT,
      meeting_id TEXT,
      points_charged INTEGER NOT NULL DEFAULT 0,
      amount_kobo INTEGER NOT NULL DEFAULT 0,
      paystack_reference TEXT,
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (doctor_id) REFERENCES doctors(id)
    );

    CREATE INDEX IF NOT EXISTS idx_doctors_active ON doctors(is_active);
    CREATE INDEX IF NOT EXISTS idx_consultations_user ON consultations(user_id);
    CREATE INDEX IF NOT EXISTS idx_consultations_doctor ON consultations(doctor_id);
    CREATE INDEX IF NOT EXISTS idx_consultations_scheduled ON consultations(scheduled_at);
  `);
  // App login for doctors (links a doctor to a users row) and in-app video call times.
  for (const sql of [
    `ALTER TABLE doctors ADD COLUMN user_id TEXT`,
    `ALTER TABLE consultations ADD COLUMN call_started_at TEXT`,
    `ALTER TABLE consultations ADD COLUMN call_ended_at TEXT`,
  ]) {
    try {
      await db.exec(sql);
    } catch {
      /* column exists */
    }
  }
  await db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_doctors_user ON doctors(user_id) WHERE user_id IS NOT NULL`);
}

async function migrateUserBroadcasts() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS health_broadcasts (
      id TEXT PRIMARY KEY,
      title TEXT,
      message TEXT NOT NULL,
      sent_by_admin_id TEXT,
      recipient_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS health_broadcast_reads (
      id TEXT PRIMARY KEY,
      broadcast_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      read_at TEXT NOT NULL,
      FOREIGN KEY (broadcast_id) REFERENCES health_broadcasts(id),
      FOREIGN KEY (user_id) REFERENCES users(id),
      UNIQUE(broadcast_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_broadcast_reads_user ON health_broadcast_reads(user_id);
  `);
}

async function migrateWhatsAppColumns() {
  try {
    await db.exec(`ALTER TABLE users ADD COLUMN phone TEXT`);
  } catch {
    /* column exists */
  }
  for (const col of ['signup_device', 'last_device']) {
    try {
      await db.exec(`ALTER TABLE users ADD COLUMN ${col} TEXT`);
    } catch {
      /* column exists */
    }
  }
  try {
    await db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone ON users(phone) WHERE phone IS NOT NULL AND phone != ''`
    );
  } catch {
    /* ignore */
  }
}

async function seedPointRules() {
  const defaults = [
    ['chat_text', 'Health Chat (text)', 2, 'Text-only health chat message'],
    ['chat_image', 'Health Chat (photo)', 8, 'Chat with image analysis'],
    ['chat_pdf', 'Health Chat (PDF)', 12, 'Chat with PDF document analysis'],
    ['symptom_text', 'Symptom analysis (text)', 3, 'Symptom screen text analysis'],
    ['symptom_image', 'Symptom analysis (photo)', 10, 'Symptom screen image analysis'],
    ['voice_consultation', 'Voice consultation', 5, 'Medical voice assistant turn'],
    ['emergency_lookup', 'Emergency lookup', 4, 'Emergency hospital lookup'],
    ['medicine_scan', 'Medicine recognition', 6, 'Medicine image scan (when enabled)'],
    ['lab_report', 'Lab results analysis', 10, 'Lab report photo or PDF interpretation'],
    ['wa_text', 'WhatsApp text chat', 1, 'WhatsApp standard text message via FOHA'],
    ['wa_audio', 'WhatsApp voice note', 2, 'WhatsApp audio/voice note analysis'],
    ['wa_image', 'WhatsApp lab/medicine image', 5, 'WhatsApp image — lab or medicine packaging'],
    ['wa_facility', 'WhatsApp facility finder', 2, 'Find nearby pharmacy, lab, or clinic via location'],
    ['wa_nhis', 'WhatsApp NHIS assistant', 1, 'NHIS coverage guidance on WhatsApp'],
    ['wa_diet', 'WhatsApp diet coaching', 1, 'Ghanaian diet & chronic disease coaching'],
    ['pwa_nhis', 'NHIS assistant (app)', 1, 'NHIS coverage guidance in PWA'],
    ['pwa_diet', 'Ghana diet coach (app)', 1, 'Diet coaching in PWA'],
    ['pwa_bp_log', 'BP tracker log', 0, 'Log blood pressure reading'],
    ['pwa_facility', 'Facility finder (app)', 2, 'Find pharmacy, lab, clinic, hospital'],
    ['pwa_delivery', 'Medicine delivery (app)', 0, 'MoMo medicine delivery order'],
    ['video_consultation', 'Video consultation booking', 15, 'Book video call with doctor'],
  ];

  const insert = `
    INSERT INTO point_rules (id, feature_key, feature_name, points_cost, description, is_active, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, ?) ON CONFLICT DO NOTHING
  `;

  const ts = now();
  for (const [key, name, cost, desc] of defaults) {
    await db.run(insert, uuid(), key, name, cost, desc, ts);
  }
}

async function seedSettings() {
  const upsert = `
    INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO NOTHING
  `;
  const ts = now();
  await db.run(upsert, 'points_enabled', 'true', ts);
  await db.run(upsert, 'signup_bonus_points', '100', ts);
  await db.run(upsert, 'app_name', 'eHealth AI', ts);
  await db.run(upsert, 'app_tagline', 'AI Health Assistance — Not a Doctor', ts);
  await db.run(upsert, 'payment_currency', 'GHS', ts);
}

async function seedWhatsAppSettings() {
  const upsert = `
    INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO NOTHING
  `;
  const ts = now();
  const defaults = [
    ['whatsapp_evolution_base_url', process.env.EVOLUTION_API_URL || ''],
    ['whatsapp_evolution_api_key', process.env.EVOLUTION_API_KEY || ''],
    ['whatsapp_instance_name', process.env.EVOLUTION_INSTANCE_NAME || ''],
    ['whatsapp_webhook_secret', process.env.WHATSAPP_WEBHOOK_SECRET || ''],
    [
      'whatsapp_system_prompt',
      'You are FOHA, the eHealth AI assistant on WhatsApp for Ghana. Give concise, caring health guidance in plain language. Use culturally relevant examples (Ghanaian foods, NHIS, local clinics). Not a doctor — advise seeing a clinician when needed. For NHIS questions, explain typical coverage patterns but remind users to confirm at their facility. For diet advice, reference local dishes (fufu, banku, kontomire, plantain, waakye) and practical substitutions.',
    ],
    [
      'pwa_system_prompt',
      'You are FOHA, the eHealth AI smart health assistant inside the eHealth mobile/web app (PWA) for Ghana. The user is ALREADY in the app chatting with you. Answer directly in this conversation. NEVER tell them to use WhatsApp or visit the website to get answers. Give concise, caring health guidance with Ghana-relevant examples. Not a doctor — advise seeing a clinician when appropriate.',
    ],
    ['whatsapp_enabled', 'false'],
  ];
  for (const [key, value] of defaults) {
    await db.run(upsert, key, value, ts);
  }
}

async function syncEnvSecrets() {
  const { syncEnvToDatabase } = require('../services/settings');
  await syncEnvToDatabase();
}

async function seedPointPackages() {
  const count = (await db.get('SELECT COUNT(*) AS c FROM point_packages')).c;
  if (count > 0) return;

  const packages = [
    ['Starter', 100, 2000, 'GHS', '100 points — GHC 20', 1],
    ['Standard', 350, 6000, 'GHS', '350 points — GHC 60', 2],
    ['Pro', 900, 15000, 'GHS', '900 points — GHC 150', 3],
  ];

  const insert = `
    INSERT INTO point_packages (id, name, points, amount_kobo, currency, description, is_active, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
  `;
  const ts = now();
  for (const [name, points, kobo, currency, desc, order] of packages) {
    await db.run(insert, uuid(), name, points, kobo, currency, desc, order, ts, ts);
  }
}

/** Admin team: roles, module permissions, status, forced password change. */
async function migrateAdminColumns() {
  const cols = [
    ['full_name', 'TEXT'],
    ['email', 'TEXT'],
    ["role", "TEXT NOT NULL DEFAULT 'owner'"],
    ['permissions', 'TEXT'],
    ['is_active', 'INTEGER NOT NULL DEFAULT 1'],
    ['must_change_password', 'INTEGER NOT NULL DEFAULT 0'],
    ['pw_changed_at', 'INTEGER NOT NULL DEFAULT 0'],
    ['last_login_at', 'TEXT'],
    ['created_by', 'TEXT'],
    ['updated_at', 'TEXT'],
  ];
  for (const [name, type] of cols) {
    try {
      await db.exec(`ALTER TABLE admins ADD COLUMN ${name} ${type}`);
    } catch {
      /* column exists */
    }
  }
}

async function seedAdmin() {
  const count = (await db.get('SELECT COUNT(*) AS c FROM admins')).c;
  if (count > 0) return;

  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD || 'admin123';
  const hash = bcrypt.hashSync(password, 10);

  await db.run(`
    INSERT INTO admins (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)
  `, uuid(), username, hash, now());

  console.log(`Admin seeded: username="${username}" (change ADMIN_PASSWORD in production)`);
}

async function seedSampleDoctors() {
  const count = (await db.get('SELECT COUNT(*) AS c FROM doctors')).c;
  if (count > 0) return;
  const ts = now();
  const doctorId = uuid();
  await db.run(`INSERT INTO doctors (id, full_name, specialty, bio, hospital_affiliation, video_room_slug,
       consultation_fee_kobo, points_cost, slot_duration_min, is_active, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`, doctorId,
      'Dr. Yaw Mensah',
      'General Practice',
      'Telehealth consultations for general health, follow-ups, and chronic disease management.',
      'Korle Bu Teaching Hospital',
      'ehealth-consult',
      5000,
      15,
      30,
      ts,
      ts);
  const days = [1, 2, 3, 4, 5];
  for (const d of days) {
    await db.run(`INSERT INTO doctor_availability (id, doctor_id, day_of_week, start_time, end_time, is_active)
         VALUES (?, ?, ?, '09:00', '17:00', 1)`, uuid(), doctorId, d);
  }
}

async function migratePackagesToGhs() {
  const row = await db.get('SELECT id, currency, amount_kobo FROM point_packages WHERE points = 100 ORDER BY sort_order LIMIT 1');
  if (row && row.currency === 'NGN' && row.amount_kobo >= 50000) {
    await db.run(`UPDATE point_packages SET amount_kobo = 2000, currency = 'GHS', description = '100 points — GHC 20', updated_at = ? WHERE id = ?`, now(), row.id);
  }
}

/** The assistant was renamed from Agyenim to FOHA: update prompts and labels already stored. */
async function migrateAssistantName() {
  await db.run(`UPDATE system_settings SET value = REPLACE(value, 'Agyenim', 'FOHA') WHERE value LIKE '%Agyenim%'`);
  await db.run(`UPDATE point_rules SET description = REPLACE(description, 'Agyenim', 'FOHA') WHERE description LIKE '%Agyenim%'`);
}

let initInFlight = null;

function resetDatabase() {
  rawDb = null;
  dbReady = false;
  initInFlight = null;
}

/**
 * A restored backup waiting at `restore-pending-<db name>` next to the database (written by
 * scripts/restore-backup.js --install) replaces the database at startup. The old file is kept
 * next to it as `before-restore-<time>-<db name>`. (Names must not start with the database file
 * name: startup cleans those up as leftovers.)
 */
function pendingRestorePath(dbPath = DB_PATH) {
  return path.join(path.dirname(dbPath), `restore-pending-${path.basename(dbPath)}`);
}

function installPendingRestore() {
  const pending = pendingRestorePath();
  try {
    if (!fs.existsSync(pending)) return;
    const head = Buffer.alloc(16);
    const fd = fs.openSync(pending, 'r');
    fs.readSync(fd, head, 0, 16, 0);
    fs.closeSync(fd);
    if (head.toString('latin1', 0, 15) !== 'SQLite format 3') {
      fs.renameSync(pending, `${pending}.invalid-${Date.now()}`);
      console.error('[restore] pending restore file is not a SQLite database — skipped');
      return;
    }
    if (fs.existsSync(DB_PATH)) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.renameSync(DB_PATH, path.join(path.dirname(DB_PATH), `before-restore-${stamp}-${path.basename(DB_PATH)}`));
    }
    fs.renameSync(pending, DB_PATH);
    console.log('[restore] Restored database installed from backup');
  } catch (err) {
    console.error('[restore] could not install the restored database:', err.message);
  }
}

let dbReady = false;

async function initDatabase() {
  if (dbReady) return;
  if (initInFlight) return initInFlight;

  initInFlight = (async () => {
    const pg = usePg();
    if (pg) {
      // PostgreSQL: one quick round trip proves the connection before anything else.
      await db.get('SELECT 1 AS ok');
      const schema = require('./index').pgSchema();
      if (schema) await db.exec(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    } else {
      installPendingRestore();
      rawDb = await openDatabase(DB_PATH);
      if (typeof rawDb.setDeferPersist === 'function') rawDb.setDeferPersist(true);
    }
    await initSchema();
    await migrateAdminColumns();
    await require('../services/adminActivity').ensureActivityTable();
    await require('../services/privacy').ensurePrivacyTables();
    await require('../services/notifications').ensureNotificationTables();
    await ensurePasswordResetTable();
    await require('../services/deviceKeys').ensureDeviceKeyTable();
    await require('../services/aiCost').ensureAiCostTable();
    await require('../services/apiUsage').ensureApiUsageTable();
    await require('../services/revenue').ensureReceiptsTable();
    if (pg) {
      // First start on PostgreSQL: bring over everything from the old database file, or
      // install a backup waiting to be restored. Before the defaults below are added.
      await require('./pgImport').importOnStartup(DB_PATH, pendingRestorePath());
    }
    await seedPointRules();
    await seedPointPackages();
    await seedSettings();
    await seedWhatsAppSettings();
    await require('../services/settings').loadSettings();
    await seedAdmin();
    const { ensureAdminUser } = require('../services/adminUser');
    await ensureAdminUser();
    await syncEnvSecrets();
    const { migrateLegacyGeminiModel } = require('../services/settings');
    await migrateLegacyGeminiModel();
    await migratePackagesToGhs();
    await migrateAssistantName();
    await seedSampleDoctors();
    await seedHomeCareServices();
    await require('../services/settings').loadSettings();
    if (!pg && typeof rawDb.setDeferPersist === 'function') {
      rawDb.setDeferPersist(false);
      await rawDb.flush();
    }
    dbReady = true;
  })();

  try {
    await initInFlight;
  } finally {
    initInFlight = null;
  }
}

/** Password reset codes (hashed), see routes/passwordReset.js. */
async function ensurePasswordResetTable() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS password_resets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      channel TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL
    )
  `);
  await db.exec(`CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id, created_at)`);
  await db.exec(`ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0`).catch(() => {});
}

function flushDb() {
  if (usePg()) return; // PostgreSQL saves each change itself
  try {
    const raw = getDb();
    if (typeof raw.flush === 'function') raw.flush();
  } catch {
    /* ignore */
  }
}

module.exports = { getDb, isDbReady: () => dbReady, initDatabase, resetDatabase, flushDb, uuid, now, DB_PATH, pendingRestorePath };
