# eHealth AI — Android app

A small Android app (about 1 MB) that opens the eHealth AI website full screen. It uses Chrome's
**Trusted Web Activity**: the app *is* the website, so every deploy updates it — you only rebuild
the APK to change its name, icon, domain or version.

- No Chrome on the phone? It falls back to a built-in WebView.
- Links to the site (WhatsApp, SMS) open in the app.
- The website's install screen offers this APK on Android when the one-tap install can't run
  (browser can't install, the patient cancelled, or another browser like Phoenix/Opera Mini).

## Files

| File | What it is |
| --- | --- |
| `twa.properties` | App name, package id, **domain**, colours, version. Edit this. |
| `app/` | Android project (manifest, icons, splash). |
| `scripts/build-apk.sh` | Builds, signs and copies the APK to `backend/downloads/`. |
| `keys/` | **Signing key — never committed.** Keep a safe copy outside the server. |

The server (`backend/services/androidApp.js`) serves:
- `/download/android` — the APK
- `/android-app.json` — version and size, read by the install screen
- `/.well-known/assetlinks.json` — tells Chrome the app belongs to this site, so there is no address bar

## Changing the domain

The app opens `hostName` from `twa.properties` (currently the sslip.io address). When you move to
your own domain (e.g. `www.ehealthaigh.com`), set `hostName`, raise `versionCode` and `versionName`,
rebuild, and deploy. Domains in `additionalHosts` also open without an address bar.

## Rebuilding

Needs JDK 17+, the Android SDK (platform 36, build-tools 36) and the signing key:

```bash
export ANDROID_HOME=/path/to/android-sdk
export EHEALTH_KEYSTORE=/path/to/ehealth-ai-release.jks      # default: android-app/keys/
export EHEALTH_KEYSTORE_PASSWORD='…'                          # or keys/keystore-password.txt
android-app/scripts/build-apk.sh
git add backend/downloads && git commit -m "Android app vX" && git push
```

**Always sign with the same key.** With a different key, phones refuse to update the app and the
address bar comes back (assetlinks no longer matches).

## Publishing on Google Play later

Build an app bundle with `./gradlew bundleRelease`. If you use Play App Signing, add Google's
signing-key SHA-256 (Play Console → App integrity) to the server's `ANDROID_APP_SHA256` environment
variable (comma separated) so `assetlinks.json` trusts both keys.
