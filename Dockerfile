# eHealth AI — single-container image for Coolify (or any Docker host).
# Builds the Expo web PWA and runs the Express API, which also serves the PWA,
# the admin console (/admin) and a runtime /app-config.js on the same origin.

# ---------- 1. Build the Expo web app (PWA) ----------
FROM node:20-bookworm-slim AS web
WORKDIR /app
ENV CI=1 EXPO_NO_TELEMETRY=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Public, build-time values only. The API secret is NOT baked in: the server
# injects it at runtime via /app-config.js. An empty API URL = same origin.
ARG EXPO_PUBLIC_SITE_URL=https://www.ehealthaigh.com
ARG EXPO_PUBLIC_GOOGLE_SITE_VERIFICATION=
ARG EXPO_PUBLIC_BING_SITE_VERIFICATION=
ENV EXPO_PUBLIC_SITE_URL=$EXPO_PUBLIC_SITE_URL \
    EXPO_PUBLIC_GOOGLE_SITE_VERIFICATION=$EXPO_PUBLIC_GOOGLE_SITE_VERIFICATION \
    EXPO_PUBLIC_BING_SITE_VERIFICATION=$EXPO_PUBLIC_BING_SITE_VERIFICATION \
    EXPO_PUBLIC_API_URL=
RUN npm run build:web

# ---------- 2. Build the API (incl. WhatsApp TypeScript module) ----------
FROM node:20-bookworm-slim AS api
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json backend/.npmrc ./
RUN npm ci --no-audit --no-fund --ignore-scripts
COPY backend/ ./
RUN npx tsc -p whatsapp/tsconfig.json \
 && cp node_modules/sql.js/dist/sql-wasm.wasm db/sql-wasm.wasm \
 && npm prune --omit=dev --ignore-scripts

# ---------- 3. Runtime ----------
FROM node:20-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    WEB_DIST_PATH=/app/dist \
    DATABASE_PATH=/app/data/medassistant.db
COPY --from=api /app/backend ./backend
COPY --from=web /app/dist ./dist
COPY --from=web /app/public ./public
COPY assets ./assets
# SQLite lives here — mount a persistent volume at /app/data in Coolify.
RUN mkdir -p /app/data
VOLUME ["/app/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "backend/server.js"]
