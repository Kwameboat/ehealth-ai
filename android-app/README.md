# eHealth AI — Android app

A small Android app (about 300 KB) that shows the eHealth AI website full screen in its own
built-in browser view (Android WebView). There is no Chrome, no address bar and no
"Running in Chrome" notice. The app *is* the website, so every deploy updates it. You only
rebuild the APK to change its name, icon, domain or version.

What the app adds to the website (`app/src/main/java/.../MainActivity.java` and
`app/src/main/assets/bridge.js`):

- Microphone and location permission prompts (voice, nearby pharmacies, home visits).
- Voice typing through the phone's speech service, and reading answers aloud through the phone's
  voice. Android's built-in browser view has neither, so `bridge.js` provides them to the page.
- Photo and file uploads, with a "take a photo" option.
- Downloads. "Download my data" is saved to Downloads, and app updates open the installer when
  they finish.
- Notifications. Visit updates, reminders and health alerts play the eHealth chime. A new home
  visit for a health professional rings (the eHealth ring, repeating) until it's opened, or for up
  to 60 seconds. Opening the app stops the ringing. Needs the Firebase settings described in
  COOLIFY.md ("Notifications and alert sounds"). The app gets them from the server, so no rebuild
  is needed. The sounds are made by `scripts/sounds/make-sounds.py`.
- The back button goes back in the app. "You're offline" shows with a Try again button.
- Links to the site (WhatsApp, SMS) open in the app. Other sites, phone numbers, maps and WhatsApp
  links open in their own apps.
- The website's install screen offers this APK on Android when the one-tap install can't run
  (the browser can't install, the patient cancelled, or another browser such as Phoenix or
  Opera Mini).

## Files

| File | What it is |
| --- | --- |
| `app.properties` | App name, package id, **domain**, colours, version. Edit this. |
| `app/` | Android project (screen, bridge, icons). |
| `scripts/build-apk.sh` | Builds, signs and copies the APK to `backend/downloads/`. |
| `keys/` | **Signing key, never committed.** Keep a safe copy outside the server. |

The server (`backend/services/androidApp.js`) serves:
- `/download/android`: the APK
- `/android-app.json`: version and size, read by the install screen and the in-app update prompt
- `/.well-known/assetlinks.json`: proves the site trusts the app, so site links open in the app

## Changing the domain

The app opens `hostName` from `app.properties` (currently the sslip.io address). When you move to
your own domain (e.g. `www.ehealthaigh.com`):

1. Set `hostName`.
2. Raise `versionCode` and `versionName`.
3. Rebuild and deploy.

Domains in `additionalHosts` also stay inside the app.

## Rebuilding

Needs JDK 17+, the Android SDK (platform 36, build-tools 36) and the signing key:

```bash
export ANDROID_HOME=/path/to/android-sdk
export EHEALTH_KEYSTORE=/path/to/ehealth-ai-release.jks      # default: android-app/keys/
export EHEALTH_KEYSTORE_PASSWORD='…'                          # or keys/keystore-password.txt
android-app/scripts/build-apk.sh
git add backend/downloads && git commit -m "Android app vX" && git push
```

**Always sign with the same key.** With a different key, phones refuse to update the app.

## Publishing on Google Play later

1. Build an app bundle with `./gradlew bundleRelease`.
2. If you use Play App Signing, find Google's signing-key SHA-256 in Play Console → App integrity.
3. Add it to the server's `ANDROID_APP_SHA256` environment variable (comma separated) so
   `assetlinks.json` lists both keys.

## Updates

- **Website changes reach the app by themselves.** The app shows the live website and runs the same
  auto-update as the installed web app. After a deploy, open apps pick up the new version on their own.
- **New app versions are rare.** You only need one when something in this folder changes (icon,
  name, domain or the app's own code):
  1. Raise `versionCode` (and `versionName`) in `app.properties`.
  2. Run `scripts/build-apk.sh` with the same key.
  3. Commit and deploy.

  Installed apps then show "App update available" (Update now / Later). Update now downloads the
  file and opens the installer, which updates the app in place.
- **Making an update required:** set `ANDROID_APP_MIN_VERSION_CODE` on the server (e.g. `3`).
  Older apps then show "Please update the eHealth AI app" and can't be used until they update.
- Version 1.2.0 replaced the Chrome-based app (1.0/1.1) with the built-in browser view. People
  updating from 1.0/1.1 sign in once more: Chrome's saved login isn't shared with the app.
