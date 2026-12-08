#!/usr/bin/env bash
# Build the signed eHealth AI Android app and put it where the server offers it for download.
#
# Needs: JDK 17+, Gradle 8.13+, Android SDK (platform 36, build-tools 36) in ANDROID_HOME,
# and the signing key: android-app/keys/ehealth-ai-release.jks (or EHEALTH_KEYSTORE=/path)
# with its password in EHEALTH_KEYSTORE_PASSWORD (or android-app/keys/keystore-password.txt).
#
# IMPORTANT: always sign with the SAME key. A different key means phones can't update the app,
# and /.well-known/assetlinks.json stops matching (the app then shows a browser address bar).
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
OUT="$ROOT/../backend/downloads"

export ANDROID_HOME="${ANDROID_HOME:-/opt/android-sdk}"
KEYSTORE="${EHEALTH_KEYSTORE:-$ROOT/keys/ehealth-ai-release.jks}"
if [ -z "${EHEALTH_KEYSTORE_PASSWORD:-}" ] && [ -f "$ROOT/keys/keystore-password.txt" ]; then
  EHEALTH_KEYSTORE_PASSWORD="$(cat "$ROOT/keys/keystore-password.txt")"
fi
export EHEALTH_KEYSTORE="$KEYSTORE" EHEALTH_KEYSTORE_PASSWORD
[ -f "$KEYSTORE" ] || { echo "Signing key not found: $KEYSTORE" >&2; exit 1; }
[ -n "${EHEALTH_KEYSTORE_PASSWORD:-}" ] || { echo "Set EHEALTH_KEYSTORE_PASSWORD" >&2; exit 1; }

echo "sdk.dir=$ANDROID_HOME" > local.properties
GRADLE="gradle"; [ -x ./gradlew ] && GRADLE="./gradlew"
$GRADLE --no-daemon -q assembleRelease

APK="$ROOT/app/build/outputs/apk/release/app-release.apk"
BT="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)"
"$BT/apksigner" verify "$APK" >/dev/null 2>&1 || { echo "APK signature check failed" >&2; exit 1; }

mkdir -p "$OUT"
cp "$APK" "$OUT/ehealth-ai.apk"

prop() { grep -E "^$1=" twa.properties | head -1 | cut -d= -f2-; }
CERT_SHA="$("$BT/apksigner" verify --print-certs "$APK" | grep -m1 'certificate SHA-256 digest' | awk '{print toupper($NF)}' | sed 's/../&:/g; s/:$//')"
APK_SHA="$(sha256sum "$OUT/ehealth-ai.apk" | awk '{print $1}')"
SIZE="$(stat -c %s "$OUT/ehealth-ai.apk")"
cat > "$OUT/android-app.json" <<JSON
{
  "packageName": "$(prop applicationId)",
  "versionName": "$(prop versionName)",
  "versionCode": $(prop versionCode),
  "hostName": "$(prop hostName)",
  "sha256CertFingerprints": ["$CERT_SHA"],
  "apkSha256": "$APK_SHA",
  "size": $SIZE,
  "builtAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
JSON
echo "Built $(prop appName) $(prop versionName) ($((SIZE / 1024)) KB) → backend/downloads/ehealth-ai.apk"
echo "Signing key SHA-256: $CERT_SHA"
