# eHealth AI

AI-powered health assistance app (Expo + React Native) with admin dashboard, points economy, Paystack payments, and PWA support.

**Tagline:** AI Health Assistance — Not a Doctor

## Stack

- **App:** Expo SDK 53, React Native, expo-router (web + mobile)
- **API:** Node.js, Express, SQLite (`better-sqlite3`)
- **AI:** OpenRouter (any model; default Gemini 3.1 Flash Lite with Claude Haiku fallback) or Google Gemini direct. Server-side only.
- **Payments:** Paystack

## Quick start

```bash
# Install
npm install
cd backend && npm install && cd ..

# Configure (copy examples, add your keys)
cp .env.example .env
cp backend/.env.example backend/.env

# Run API
npm run backend

# Run app (separate terminal)
npx expo start --web
```

- **App:** http://localhost:8081  
- **API + Admin:** http://127.0.0.1:3001 — admin at `/admin` (default `admin` / `admin123` — change in production)

## Production

**Coolify / Docker:** see [COOLIFY.md](./COOLIFY.md). One container serves the PWA, API and admin.

See [DEPLOY.md](./DEPLOY.md) for GitHub → cPanel deployment, PWA install prompt, and smoke tests.

```bash
npm run build:web
npm run smoke-test
```

## License

Private — all rights reserved.
