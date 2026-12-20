# Deploy eHealth AI on Coolify

One container runs everything on a single domain:

```
https://your-domain  →  PWA (Expo web build)
                     →  /api/*            REST API
                     →  /admin            Admin console
                     →  /app-config.js    runtime config (API secret + URL)
                     →  /whatsapp-webhook, /api/payments/webhook
```

The image is built from the root [`Dockerfile`](./Dockerfile). The database is **PostgreSQL** when
`DATABASE_URL` is set (recommended, and what the Docker Compose file sets up), otherwise a SQLite file
in `/app/data`. Either way `/app/data` **must** be on a persistent volume (generated secrets, backups,
and the old SQLite file).

---

## Option A: Dockerfile build pack (simplest)

1. Coolify → **Projects** → your project → **+ New** → **Resource** → **Public/Private Repository (GitHub App)** → `Kwameboat/ehealth-ai`.
2. **Branch:** the branch you deploy from (e.g. `main`).
3. **Build Pack:** `Dockerfile` · **Base Directory:** `/` · **Dockerfile location:** `/Dockerfile`.
4. **Ports Exposes:** `3000`.
5. **Domains:** e.g. `https://www.ehealthaigh.com` (Coolify issues the TLS certificate).
6. **Persistent Storage** → **+ Add** → **Volume mount**: name `ehealth-data`, destination path **`/app/data`**.
7. **Database:** in the same project, **+ New** → **Resource** → **Databases** → **PostgreSQL** (16 or newer), and start it.
   Open it and copy the **Postgres URL (internal)**: `postgres://…@<name>:5432/postgres`.
8. **Environment Variables**: set `DATABASE_URL` to that URL, plus the variables listed below.
9. **Deploy**. See **Moving to PostgreSQL** below for what happens on the first start.

### Builds on GitHub Actions (recommended on a small server)

Building the image on the server (the Expo web export) can take 25+ minutes and starve the
live site and Coolify itself. `.github/workflows/docker-image.yml` builds it on GitHub instead,
pushes `ghcr.io/kwameboat/ehealth-ai:<commit>` and `:latest`, then asks Coolify to deploy.

1. Push to `main` once so the workflow publishes the image. Then on GitHub → your profile →
   **Packages** → `ehealth-ai` → **Package settings** → **Change visibility** → **Public**
   (the repository is public, and the image holds no secrets), so the server can pull it.
2. Coolify → the app → **Configuration**:
   - **Dockerfile location:** `/Dockerfile.coolify` (it only pulls the prebuilt image).
   - **Build** → tick **Include source commit in build**, so each deploy pulls that commit's image.
   - **Advanced** → turn **Auto deploy** off (GitHub Actions triggers the deploy once the image exists).
3. Coolify → **Settings → Advanced**: enable **API Access**. Then **Keys & Tokens → API tokens**:
   create a token with the **deploy** permission.
4. GitHub → the repo → **Settings → Secrets and variables → Actions**:
   - Secret `COOLIFY_TOKEN`: the token from step 3.
   - Variables `COOLIFY_URL` (e.g. `http://77.216.159.71:8000`) and `COOLIFY_APP_UUID`
     (the id in the app's Coolify URL, after `/application/`).
   - Optional variables: `EXPO_PUBLIC_SITE_URL`, `EXPO_PUBLIC_GOOGLE_SITE_VERIFICATION`,
     `EXPO_PUBLIC_BING_SITE_VERIFICATION` (these used to be Coolify build variables).

To build on the server again, set the Dockerfile location back to `/Dockerfile` and turn
Auto deploy on.

## Option B: Docker Compose build pack

Choose **Build Pack: Docker Compose** and point it at `/docker-compose.yml`. It runs two services: the
app (`ehealth`) and its PostgreSQL database (`postgres`, not reachable from the internet). Coolify makes
the database password (`SERVICE_PASSWORD_POSTGRES`) by itself. The volumes and healthchecks are already
defined. Fill in the variables Coolify lists, set the domain on the `ehealth` service (port 3000), and deploy.

---

## Environment variables

| Variable | Required | Notes |
|----------|----------|-------|
| `APP_API_SECRET` | recommended | Long random string. Served to the PWA at runtime. If you leave it out, the server generates one and keeps it in `/app/data` (needs the volume). |
| `JWT_SECRET` | recommended | Long random string (`openssl rand -hex 32`). Generated and kept in `/app/data` if left out. |
| `ADMIN_PASSWORD` | ✅ | Admin console password. Applied on first start and whenever you change this value; in between, it can be changed in Admin → Change Password. |
| `ADMIN_USERNAME` | | Defaults to `admin`. |
| `DATABASE_URL` | recommended | PostgreSQL connection URL, e.g. `postgres://user:password@host:5432/dbname`. Set by the Compose file. Leave out to use the SQLite file (small installs only). |
| `PG_SCHEMA` | with Supabase | Keep the app's tables in this schema (e.g. `ehealth`) instead of `public`. **Required on Supabase.** |
| `PG_SSL` | | `require` for an encrypted connection to a database on another server or a cloud service. |
| `PG_POOL_MAX` | | Database connections per app copy (default 15). Keep the total under PostgreSQL's `max_connections` (100 by default). |
| `SMTP_HOST` / `SMTP_PORT` | for password reset | Mail server that sends reset codes by email, e.g. `smtp.gmail.com` and `587`. See *Password reset* below. |
| `SMTP_USER` / `SMTP_PASS` | for password reset | Login for that mail server (for Gmail: the address and an *app password*). |
| `SMTP_SECURE` | | `true` for port 465. Picked automatically from the port. |
| `RESEND_API_KEY` | | Instead of SMTP: an API key from [Resend](https://resend.com). |
| `EMAIL_FROM` | for password reset | Sender, e.g. `eHealth AI <no-reply@yourdomain.com>`. Defaults to `SMTP_USER`. |
| `SMS_PROVIDER` | for password reset | `arkesel` or `hubtel`. Can be left out: picked from whichever keys are set. |
| `ARKESEL_API_KEY` | for password reset | From your [Arkesel](https://arkesel.com) dashboard → API keys (SMS API v2). |
| `HUBTEL_CLIENT_ID` / `HUBTEL_CLIENT_SECRET` | for password reset | Hubtel SMS API keys, if you use Hubtel instead of Arkesel. |
| `SMS_SENDER_ID` | | Sender name on the text (max 11 letters), default `eHealthAI`. It must be registered/approved with your SMS provider. |
| `RATE_LIMITS` | | `off` turns off the request limits (testing only). |
| `OPENROUTER_API_KEY` | ✅ for AI | From [openrouter.ai/keys](https://openrouter.ai/keys). Powers every AI feature (chat, symptom checker, lab reports and PDFs, medicine photos, WhatsApp text, images and voice notes). |
| `OPENROUTER_MODEL` | | Defaults to `google/gemini-3.1-flash-lite,anthropic/claude-haiku-5.5`. Comma-separated: the first is used, the others are automatic fallbacks. |
| `OPENROUTER_VISION_MODEL` | | Optional model for images, PDFs and audio. Defaults to `OPENROUTER_MODEL`. It must accept those inputs (check the model page on OpenRouter). |
| `AI_PROVIDER` | | `openrouter` or `gemini`. By default OpenRouter is used whenever its key is set. |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | | Optional. Calls Google Gemini directly, used only without an OpenRouter key. |
| `PAYSTACK_SECRET_KEY` / `PAYSTACK_PUBLIC_KEY` | for payments | `sk_live_…` / `pk_live_…` |
| `PAYSTACK_CALLBACK_URL` | for payments | `https://your-domain/payment/callback.html` |
| `PUBLIC_APP_URL` | optional | Public URL, e.g. `https://www.ehealthaigh.com`. If you leave it empty, the request host is used. |
| `ALLOWED_ORIGINS` | optional | Only needed when *another* site calls this API. Same-domain requests are always allowed. |
| `HOME_VISIT_ALERT_PHONE` | optional | WhatsApp number that gets an alert for every new home-visit booking (needs WhatsApp connected). |
| `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`, `EVOLUTION_INSTANCE_NAME`, `WHATSAPP_WEBHOOK_SECRET` | optional | WhatsApp bot. |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_REGION`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `BACKUP_S3_PREFIX` | recommended | Off-server backup storage (any S3-compatible service). See **Backups** below. |
| `BACKUP_ENCRYPTION_KEY` | recommended | Passphrase that encrypts every backup (12+ characters). Keep a copy outside the server: without it backups can't be restored. |
| `BACKUP_INTERVAL_HOURS`, `BACKUP_KEEP_DAYS`, `BACKUP_LOCAL_KEEP` | optional | Defaults: every 24 h, keep off-server copies 30 days, keep 7 copies on the server. |

Already set in the image (don't change these unless you know why): `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT=3000`, `DATABASE_PATH=/app/data/medassistant.db`, `WEB_DIST_PATH=/app/dist`.

**Build-time variables** (tick "Build Variable" in Coolify, optional): `EXPO_PUBLIC_SITE_URL` (canonical URL used for SEO and the sitemap, default `https://www.ehealthaigh.com`) and `EXPO_PUBLIC_GOOGLE_SITE_VERIFICATION`.

---

## After the first deploy

```bash
curl https://your-domain/api/health      # {"status":"ok","db":true,"dbPath":"/app/data/medassistant.db",...}
curl https://your-domain/app-config.js   # apiUrl should be your domain
```

Then open `https://your-domain/admin` and log in.

Update the webhooks:

| Service | URL |
|---------|-----|
| Paystack | `https://your-domain/api/payments/webhook` |
| WhatsApp (Evolution) | `https://your-domain/whatsapp-webhook` |

### AI provider (OpenRouter)

You can also set the key and models after deploying, without a redeploy: **Admin → Settings & API Keys → OpenRouter**. Values saved there take priority over environment variables. Choose models at [openrouter.ai/models](https://openrouter.ai/models). Pick ones that accept *image* and *file* input (and *audio* if you want WhatsApp voice notes).

**AI not answering?** Open **Admin → System → Test AI now**. It sends a real request and shows the exact problem:
- *Not configured*: the server can't see the key. Check that the variable is named exactly `OPENROUTER_API_KEY` and that you **redeployed** after adding it (Coolify only applies env changes on redeploy/restart).
- *API key was rejected* (401): the key is wrong or was deleted. Create a new one at openrouter.ai/settings/keys.
- *No credits* (402): add credits at openrouter.ai/settings/credits. The default models are paid models.
- *Model problem*: the `OPENROUTER_MODEL` value isn't a valid model ID. Clear it to use the default.
- A key saved in **Admin → Settings & API Keys** wins over the Coolify variable, so an old key saved there overrides a new one in Coolify. If **AI provider** is set to *Gemini* there, set it back to *Auto*.
- The app talks to the server it was loaded from (or `PUBLIC_APP_URL` if set). If you open the app on a different domain (e.g. the old cPanel site), that server needs the key too.

The Coolify logs show `AI: openrouter (model: …)` at startup when the key is picked up.

### Home visits

Patients book a nurse, doctor, lab technician, physiotherapist or caregiver to come to their home: **Health Services → Home Visits** in the app (the AI chat also suggests it when someone asks for a home visit).

Run it from **Admin → Home Visits**:
1. **Services & prices**: edit the starter price list (8 services, GHS) or add your own.
2. **Health personnel**: add the professionals who do visits (name, profession, phone, license number, areas covered).
3. **Bookings**: open a request, assign a professional, set the status (Confirmed → On the way → In progress → Completed), adjust the price if needed, mark cash payments as paid, and add visit notes for the patient.

4. **App login for professionals**: in the *Health personnel* tab click **Set login** (or **Reset login**) and give the professional an email and password (8+ characters). They sign in on the normal app login screen and go straight to their **professional dashboard**: today's and upcoming visits with the patient's phone, address, landmark, GhanaPost GPS and a Directions button. They tap *I'm on my way → Arrived — start visit → Complete visit* (with notes for the patient and "cash collected"), or *Can't attend* to hand a visit back to you (it returns to *Requested* with their reason in the admin notes). Deactivating a professional also blocks their login.

Patients can pay online (Paystack MoMo or card) or at the visit. With WhatsApp connected, the patient and the assigned professional get updates automatically (the professional receives the address, landmark, GhanaPost GPS code and a map link).

### Moving to PostgreSQL

Set `DATABASE_URL` (the Compose file does it for you) and deploy. On the **first** start with an empty
PostgreSQL database, the app copies every table from the old SQLite file in `/app/data` into PostgreSQL:
patients, payments, points, admins, settings, activity log, everything. The log shows
`[pg-import] copied N rows from the SQLite file into PostgreSQL`. The SQLite file is left untouched as
a fallback copy, and the copy never runs again once PostgreSQL holds data.

Check it worked: `curl https://your-domain/api/health` and sign in to `/admin`: patient numbers should
be the same as before.

To go back to SQLite, remove `DATABASE_URL` and redeploy. (Changes made while on PostgreSQL are not
copied back; restore a backup instead, see below.)

Why PostgreSQL: SQLite keeps the whole database in the app's memory and rewrites the file after
changes, which is fine for a few hundred users but slows down and risks losing the last few seconds
of changes at thousands. PostgreSQL saves each change at once, handles many people at the same time,
and lets you run more than one copy of the app.

### Using Supabase as the database

Supabase is PostgreSQL with extras, so the app can use its database. **Always set `PG_SCHEMA=ehealth`**
with Supabase: Supabase's API publishes every table in the `public` schema to anyone holding its public
(anon) key. With `PG_SCHEMA=ehealth` the app keeps all its tables in an `ehealth` schema that the API
does not publish.

1. Coolify → your project → **+ New** → **Resource** → **Services** → search **Supabase** → deploy it.
2. In the Supabase service → **Settings**, turn on **Connect to Predefined Network** and redeploy it,
   so the app can reach its database container over Coolify's internal network.
3. In the Supabase service's **Environment Variables**, note the Postgres password
   (`SERVICE_PASSWORD_POSTGRES`). In its service list, note the database container's name
   (`supabase-db-<id>`).
4. In the eHealth app → **Environment Variables**:
   - `DATABASE_URL` = `postgres://postgres:<that password>@supabase-db-<id>:5432/postgres`
   - `PG_SCHEMA` = `ehealth`
5. Redeploy the app. The first start copies the old data across (see above) into the `ehealth` schema.

Connect straight to the database container as above, not through Supabase's connection pooler.
If the database is on another server or Supabase's cloud, use its direct connection URL and also set
`PG_SSL=require`. If you use the Docker Compose build pack, Supabase replaces the bundled `postgres`
service: set `DATABASE_URL` in Coolify to override it.

### Migrating the existing database (SQLite file from another server)

1. Deploy once so the volume exists, then **stop** the app in Coolify.
2. On the Coolify server, copy your old `medassistant.db` into the volume:
   ```bash
   docker volume ls | grep ehealth-data            # find the full volume name
   docker run --rm -v <volume-name>:/data -v "$PWD":/src alpine \
     cp /src/medassistant.db /data/medassistant.db
   ```
3. Start the app again.

### Password reset

Patients tap **Forgot password?** on the sign-in screen and enter their email or phone number. A
6-digit code is emailed to the address on their account, and also texted to their phone when SMS is
set up (works 15 minutes; 5 wrong tries and it stops working). Entering it with a new password signs
them in and signs the account out on every other phone.

**Remembered phone (works with no setup).** Each phone that signs in (or opens the app signed in)
is remembered for that account for 180 days. On that phone, *Forgot password?* lets the person choose a
new password straight away, without a code. Another phone cannot do this. Any password change stops
every other phone's key, so a lost phone cannot be used to take the account back. On a shared computer,
the next person could use it only if they know the account's email or phone number, so patients should
not sign in on shared computers.

**Email (recommended: every account has an email address).** Add one of these in Coolify →
Environment Variables, then redeploy:

| Service | Variables |
|---|---|
| Gmail / Google Workspace | `SMTP_HOST=smtp.gmail.com` `SMTP_PORT=587` `SMTP_USER=you@gmail.com` `SMTP_PASS=<16-letter app password>` (Google Account → Security → 2-Step Verification → App passwords) |
| Zoho Mail | `SMTP_HOST=smtp.zoho.com` `SMTP_PORT=465` `SMTP_USER=…` `SMTP_PASS=…` |
| Brevo (free 300/day) | `SMTP_HOST=smtp-relay.brevo.com` `SMTP_PORT=587` `SMTP_USER=<Brevo SMTP login>` `SMTP_PASS=<SMTP key>` `EMAIL_FROM=eHealth AI <no-reply@yourdomain.com>` |
| Resend (over HTTPS) | `RESEND_API_KEY=…` `EMAIL_FROM=eHealth AI <no-reply@yourdomain.com>` (domain verified in Resend) |

Gmail allows about 500 emails a day; for many users, use Brevo or Resend with your own domain so
emails do not land in spam. The server log shows `[password-reset] code not delivered: …` when
sending fails (wrong password, blocked port).

**SMS (optional).** Set `ARKESEL_API_KEY` (or the Hubtel keys) so codes are also texted. Without SMS,
texts go by WhatsApp if the WhatsApp bot is connected.

- When nothing is set up, or a patient cannot get the code: in **Admin → Patients**, open the
  patient and click **Password reset code**. Check it is really them first (call the number on the
  account). The 8-character code works once, for 24 hours; they enter it under *I already have a code*.
- Changing the password in Account also signs out the other phones. Suspending a patient in the admin
  dashboard takes effect within 30 seconds.

### Request limits

To stop password guessing, sign-up spam and runaway AI costs, the server limits requests:

| What | Limit |
|------|-------|
| Wrong sign-ins for one account | 10 per 15 min (then: wait, or reset the password) |
| Sign-ins from one IP address | 60 per 15 min |
| New accounts from one IP address | 20 per hour |
| Reset codes for one email/phone | 3 per hour |
| Reset code guesses | 10 per 15 min |
| AI requests (chat, scans, voice) per patient | 20 per minute |
| All API requests from one IP address | 600 per minute |

Limits on IP addresses are generous because many people in Ghana share one mobile-network address.
Too many requests get HTTP 429 with a plain message and `Retry-After`. The counts are kept in each app
copy's memory.

### Backups

The app backs up its database automatically: every 24 hours it takes a consistent copy, compresses it,
encrypts it (AES-256-GCM, key from `BACKUP_ENCRYPTION_KEY`) and uploads it to S3-compatible storage.
The newest 7 copies also stay in `/app/data/backups` for quick rollback. Copies older than
`BACKUP_KEEP_DAYS` are removed from storage, but the newest 3 are always kept.

**Set it up (once):**

1. Create a bucket used only for backups. Cloudflare R2 and Backblaze B2 both have free tiers.
   Create an access key that can only reach that bucket.
   - R2: endpoint `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, region `auto`.
   - B2: endpoint `https://s3.<region>.backblazeb2.com`, region e.g. `us-west-004`.
   - Amazon S3: leave the endpoint empty and set the region.
2. In Coolify → Environment Variables, set the `BACKUP_*` variables above. Tick "Is secret?" for
   the secret key and the passphrase.
3. **Save the passphrase in a password manager.** Nobody can open a backup without it.
4. Redeploy, open **Admin → Backups** (owners only), press **Back up now**, then **Test restore**.

You can also enter the settings on the Backups page. Environment variables are better, though: a new
server needs them to find and unlock the backups after a crash.

The Backups page shows a warning when a backup fails or none has reached storage recently. Every
automatic run is also in the Activity Log.

**Restore after a crash:**

1. Deploy the app on a new server with the same `BACKUP_*` variables.
2. Coolify → the app → **Terminal**:
   ```bash
   node backend/scripts/restore-backup.js --list                  # see what's there
   node backend/scripts/restore-backup.js --latest --install      # or: --name <file name> --install
   ```
3. Press **Restart**. On start the app swaps in the restored database. It keeps the previous file as
   `/app/data/before-restore-<time>-medassistant.db`. On PostgreSQL, the restart instead replaces
   PostgreSQL's data with the backup's (the log shows `Backup restored into PostgreSQL`).

Backups have the same format on both databases (one encrypted SQLite file): on PostgreSQL the app
builds that file from a consistent snapshot of the live data.

To restore a downloaded copy on your own computer, run this from a checkout of the repo with
`npm install` done in `backend/`:
`BACKUP_ENCRYPTION_KEY=… node backend/scripts/restore-backup.js --file <file> --out restored.db`

### Privacy and Ghana's Data Protection Act

- Patients must agree to a plain-language privacy notice and the Terms of Use before using the AI
  health features. They are at `/privacy` and `/terms`. A changed notice asks them again, and each
  agreement records which versions were accepted. Emergency help never needs consent.
- Patients can download their data and delete their account in **Account → Privacy & data**. Admins
  can do the same from **Patient Records**.
- Each request is recorded under **Admin → Privacy & Consent** with a reference code, not the
  patient's name.
- Fill in the organisation name, privacy contact and **Data Protection Commission registration
  number** on that page. Patients see them in the notice.
- Registering with the Data Protection Commission (dataprotection.org.gh) is your organisation's job;
  the app can't do it for you. Have a lawyer review the privacy notice and Terms of Use (`backend/services/terms.js`), especially the refund and responsibility sections. This guide isn't legal advice.

### Android app

On Android the site first offers a one-tap install (the browser's own). If that can't happen, it
offers the Android app file instead (`/download/android`, built from `android-app/`). The app shows
this site full screen in its own built-in browser view (no Chrome), so deploys update it automatically. See `android-app/README.md` to rebuild it
(for example when you change the domain). For Google Play, set `ANDROID_APP_SHA256` as described there.

Updates: website deploys reach the app automatically (same auto-update as the web app). When a new APK
version is deployed, installed apps offer "Update now". Set `ANDROID_APP_MIN_VERSION_CODE` to make
older apps update before they can be used. Details: android-app/README.md.

### Notifications and alert sounds

Every alert is saved in the person's Notifications list (bell icon) and sent to their devices:

- **Home visit assigned (health professionals):** rings with the eHealth ring for up to 60 seconds,
  until they open it. Opening it on one device stops the ringing on the others. Admin → Home Visits
  shows "✓ Seen" or "⏳ Not seen yet" for each assignment.
- **Everything else** (visit updates for patients, medicine reminders at their times, health alerts
  from admin): one eHealth chime.
- **Admin panel:** a chime and a note when a booking needs assigning.

How alerts reach people:

| Where | When the app is open | When it's closed |
| --- | --- | --- |
| Website / installed web app | eHealth sound + banner | Phone/browser notification (asks to "Turn on alerts") |
| Android app | eHealth sound + banner | Phone notification with the eHealth sound; assignments ring until opened (up to 60 s) |

Browsers and the web app need no setup (Web Push keys are created on first start). A closed browser
or web app can't play a custom sound: it uses the phone's notification sound, and assignments
re-alert every 15 seconds for a minute.

**The Android app needs Firebase (free), once:**

1. Go to https://console.firebase.google.com and create a project (for example "eHealth AI").
   Google Analytics isn't needed.
2. Add an app, choose **Android**, and enter the package name `gh.ehealthai.app`. Register it, then
   download `google-services.json`. You don't need to add it to the app.
3. Go to Project settings → **Service accounts** → **Generate new private key**. This downloads a
   JSON file. It is a secret: don't commit it or share it.
4. In Coolify, add two environment variables, then redeploy:
   - `FIREBASE_GOOGLE_SERVICES_JSON`: the contents of `google-services.json` (or the file base64-encoded).
   - `FIREBASE_SERVICE_ACCOUNT`: the contents of the service-account JSON (or base64). Mark it as a secret.
5. Ask people to open the Android app once (version 1.3.0 or newer). It then signs up for alerts.
   On Android 13+ it asks to allow notifications.

Optional settings:
- `PUBLIC_SITE_URL`: your site address (e.g. https://www.ehealthaigh.com), used as the Web Push contact.
- `REMINDER_SCHEDULER=off`: stops medicine reminders (they're checked every 30 seconds).

### Notes

- With SQLite, run **one** instance: it is file-based. With PostgreSQL you can run more copies; then also
  note that request limits are counted per copy, and run backups from one copy only.
- Auto-deploy: enable it in Coolify (GitHub App) so every push to the branch redeploys. The old cPanel and Railway GitHub workflows still run on pushes to `main`. Disable or delete them (`.github/workflows/`) once you've moved to Coolify.
