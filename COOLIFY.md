# Deploy eHealth AI on Coolify

One container runs everything on a single domain:

```
https://your-domain  →  PWA (Expo web build)
                     →  /api/*            REST API
                     →  /admin            Admin console
                     →  /app-config.js    runtime config (API secret + URL)
                     →  /whatsapp-webhook, /api/payments/webhook
```

The image is built from the root [`Dockerfile`](./Dockerfile). The SQLite database lives in `/app/data`, so that path **must** be on a persistent volume.

---

## Option A: Dockerfile build pack (simplest)

1. Coolify → **Projects** → your project → **+ New** → **Resource** → **Public/Private Repository (GitHub App)** → `Kwameboat/ehealth-ai`.
2. **Branch:** the branch you deploy from (e.g. `main`).
3. **Build Pack:** `Dockerfile` · **Base Directory:** `/` · **Dockerfile location:** `/Dockerfile`.
4. **Ports Exposes:** `3000`.
5. **Domains:** e.g. `https://www.ehealthaigh.com` (Coolify issues the TLS certificate).
6. **Persistent Storage** → **+ Add** → **Volume mount**: name `ehealth-data`, destination path **`/app/data`**.
7. **Environment Variables**: add the variables listed below.
8. **Deploy**.

## Option B: Docker Compose build pack

Choose **Build Pack: Docker Compose** and point it at `/docker-compose.yml`. The volume and healthcheck are already defined. Fill in the variables Coolify lists, set the domain on the `ehealth` service (port 3000), and deploy.

---

## Environment variables

| Variable | Required | Notes |
|----------|----------|-------|
| `APP_API_SECRET` | recommended | Long random string. Served to the PWA at runtime. If you leave it out, the server generates one and keeps it in `/app/data` (needs the volume). |
| `JWT_SECRET` | recommended | Long random string (`openssl rand -hex 32`). Generated and kept in `/app/data` if left out. |
| `ADMIN_PASSWORD` | ✅ | Admin console password. Applied on first start and whenever you change this value; in between, it can be changed in Admin → Change Password. |
| `ADMIN_USERNAME` | | Defaults to `admin`. |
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

### Migrating the existing database

1. Deploy once so the volume exists, then **stop** the app in Coolify.
2. On the Coolify server, copy your old `medassistant.db` into the volume:
   ```bash
   docker volume ls | grep ehealth-data            # find the full volume name
   docker run --rm -v <volume-name>:/data -v "$PWD":/src alpine \
     cp /src/medassistant.db /data/medassistant.db
   ```
3. Start the app again.

### Notes

- Run **one** instance. SQLite is file-based, so don't scale the service to more than one replica.
- Auto-deploy: enable it in Coolify (GitHub App) so every push to the branch redeploys. The old cPanel and Railway GitHub workflows still run on pushes to `main`. Disable or delete them (`.github/workflows/`) once you've moved to Coolify.
