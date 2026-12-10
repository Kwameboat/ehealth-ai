package gh.ehealthai.app;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.ConnectivityManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * App updates that work like the Play Store's, for the APK the eHealth AI site publishes.
 *
 *  1. Check: GET https://<site>/android-app.json (version, size, SHA-256 of the APK).
 *  2. Download in the background into the app's private storage, with progress.
 *  3. Verify: the file's SHA-256 must match, and the APK must be this app, signed with the same key.
 *  4. Install with Android's PackageInstaller (the same API app stores use). The person keeps
 *     their data; nothing is uninstalled. Android shows "Update?" the first time. On Android 12+
 *     later updates install silently, because this app is then the one that installed itself.
 *
 * The site shows the state through EhNative.updateState() (see AndroidAppUpdate.jsx), and
 * UpdateJob runs the same check in the background, every few hours on Wi-Fi.
 */
final class Updater {
    static final String ACTION_STATUS = "gh.ehealthai.app.UPDATE_STATUS";
    static final String CH_UPDATES = "eh_updates_v1";
    private static final String PREFS = "eh_update";
    private static final int NOTIF_ID = 7301;
    private static final long CHECK_EVERY_MS = 60 * 60 * 1000L;

    enum State { IDLE, CHECKING, UP_TO_DATE, AVAILABLE, DOWNLOADING, READY, NEEDS_PERMISSION, INSTALLING, ERROR }

    interface Listener {
        void onChange();
    }

    private static Updater instance;

    private final Context app;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());

    private volatile State state = State.IDLE;
    private volatile int progress; // 0..100 while downloading
    private volatile String error = "";
    private volatile JSONObject latest; // android-app.json of the newest version
    private volatile long lastCheck;
    private Listener listener;

    static synchronized Updater get(Context c) {
        if (instance == null) instance = new Updater(c.getApplicationContext());
        return instance;
    }

    private Updater(Context app) {
        this.app = app;
    }

    void setListener(Listener l) {
        listener = l;
    }

    private void set(State s) {
        state = s;
        Listener l = listener;
        if (l != null) main.post(l::onChange);
    }

    private static String siteBase() {
        Uri u = Uri.parse(BuildConfig.START_URL);
        return u.getScheme() + "://" + u.getHost();
    }

    private SharedPreferences prefs() {
        return app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private File apkFile(int versionCode) {
        File dir = new File(app.getCacheDir(), "updates");
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        return new File(dir, "ehealth-ai-" + versionCode + ".apk");
    }

    // ---------------------------------------------------------------- state for the site

    String stateJson() {
        try {
            JSONObject o = new JSONObject();
            o.put("state", state.name().toLowerCase(Locale.ROOT));
            o.put("progress", progress);
            o.put("error", error);
            o.put("installedVersionCode", BuildConfig.VERSION_CODE);
            o.put("installedVersionName", BuildConfig.VERSION_NAME);
            o.put("silentInstall", Build.VERSION.SDK_INT >= 31 && isOwnInstaller());
            o.put("canInstall", canInstallPackages());
            JSONObject l = latest;
            if (l != null) {
                o.put("versionCode", l.optInt("versionCode"));
                o.put("versionName", l.optString("versionName"));
                o.put("minVersionCode", l.opt("minVersionCode"));
                o.put("size", l.optLong("size"));
                o.put("required", l.optInt("minVersionCode", 0) > BuildConfig.VERSION_CODE);
            }
            return o.toString();
        } catch (Exception e) {
            return "{\"state\":\"error\"}";
        }
    }

    /** The app came back on screen. */
    void onResumed() {
        if (state == State.NEEDS_PERMISSION) {
            if (canInstallPackages()) {
                set(State.READY);
                install(true); // allowed "Install unknown apps": carry on with the update
            } else {
                error = "To update, allow eHealth AI to install apps, then tap Update again.";
                set(State.READY);
            }
            return;
        }
        checkSoon(false);
    }

    // ---------------------------------------------------------------- 1. check

    /** Checks at most once an hour unless forced; downloads at once when on Wi-Fi or required. */
    void checkSoon(boolean force) {
        if (!force && System.currentTimeMillis() - lastCheck < CHECK_EVERY_MS) return;
        if (state == State.DOWNLOADING || state == State.INSTALLING || state == State.CHECKING) return;
        worker.execute(() -> {
            if (check()) {
                boolean required = latest.optInt("minVersionCode", 0) > BuildConfig.VERSION_CODE;
                if (required || onUnmeteredNetwork()) downloadNow();
            }
        });
    }

    /** Runs on the worker thread. True when a newer version is published. */
    private boolean check() {
        set(State.CHECKING);
        lastCheck = System.currentTimeMillis();
        try {
            JSONObject m = new JSONObject(httpGetText(siteBase() + "/android-app.json"));
            if (!m.optBoolean("available") || !BuildConfig.APPLICATION_ID.equals(m.optString("packageName", BuildConfig.APPLICATION_ID))) {
                latest = null;
                set(State.UP_TO_DATE);
                return false;
            }
            if (m.optInt("versionCode") <= BuildConfig.VERSION_CODE) {
                latest = null;
                cleanOldDownloads(-1);
                set(State.UP_TO_DATE);
                return false;
            }
            latest = m;
            File f = apkFile(m.optInt("versionCode"));
            if (f.exists() && m.optString("sha256").equalsIgnoreCase(sha256(f))) {
                set(State.READY); // downloaded earlier
                return false;
            }
            set(State.AVAILABLE);
            return true;
        } catch (Exception e) {
            error = "Could not check for updates. Check your internet connection.";
            set(latest != null ? State.AVAILABLE : State.ERROR);
            return false;
        }
    }

    // ---------------------------------------------------------------- 2-3. download and verify

    /** The person tapped "Update": download (if needed) and install. */
    void updateNow() {
        if (state == State.DOWNLOADING || state == State.INSTALLING || state == State.CHECKING) return;
        worker.execute(() -> {
            if (state != State.READY) check(); // READY if already downloaded, AVAILABLE if newer
            if (state == State.AVAILABLE || state == State.ERROR && latest != null) downloadNow();
            if (state == State.READY) main.post(() -> install(true));
        });
    }

    /** Runs on the worker thread. */
    private void downloadNow() {
        JSONObject m = latest;
        if (m == null) return;
        int vc = m.optInt("versionCode");
        String expected = m.optString("sha256", "");
        File out = apkFile(vc);
        File part = new File(out.getPath() + ".part");
        progress = 0;
        error = "";
        set(State.DOWNLOADING);
        try {
            String url = m.optString("url", "/download/android");
            if (url.startsWith("/")) url = siteBase() + url;
            if (!url.startsWith(siteBase() + "/")) throw new SecurityException("Update must come from eHealth AI");
            HttpURLConnection c = open(url);
            long total = c.getContentLengthLong() > 0 ? c.getContentLengthLong() : m.optLong("size");
            try (InputStream in = c.getInputStream(); OutputStream os = new FileOutputStream(part)) {
                byte[] buf = new byte[64 * 1024];
                long done = 0;
                int n;
                int shown = -1;
                while ((n = in.read(buf)) > 0) {
                    os.write(buf, 0, n);
                    done += n;
                    int p = total > 0 ? (int) Math.min(100, done * 100 / total) : 0;
                    if (p != shown) {
                        shown = p;
                        progress = p;
                        set(State.DOWNLOADING);
                    }
                }
            } finally {
                c.disconnect();
            }
            if (expected.isEmpty() || !expected.equalsIgnoreCase(sha256(part))) {
                //noinspection ResultOfMethodCallIgnored
                part.delete();
                throw new SecurityException("The download was damaged. Please try again.");
            }
            if (!sameAppSameKey(part)) {
                //noinspection ResultOfMethodCallIgnored
                part.delete();
                throw new SecurityException("This update is not signed by eHealth AI, so it was not installed.");
            }
            //noinspection ResultOfMethodCallIgnored
            out.delete();
            if (!part.renameTo(out)) throw new IllegalStateException("Could not save the update");
            cleanOldDownloads(vc);
            progress = 100;
            set(State.READY);
        } catch (SecurityException e) {
            error = e.getMessage();
            set(State.ERROR);
        } catch (Exception e) {
            //noinspection ResultOfMethodCallIgnored
            part.delete();
            error = "The update didn't download. Check your internet connection and try again.";
            set(State.ERROR);
        }
    }

    /** The downloaded APK is this app and carries the same signing certificate as the installed one. */
    @SuppressWarnings("deprecation")
    private boolean sameAppSameKey(File apk) {
        try {
            PackageManager pm = app.getPackageManager();
            PackageInfo next = null;
            Set<String> nextCerts = new HashSet<>();
            // Newer API first; some Android versions return no signing info for an APK file that way.
            if (Build.VERSION.SDK_INT >= 28) {
                next = pm.getPackageArchiveInfo(apk.getPath(), PackageManager.GET_SIGNING_CERTIFICATES);
                if (next != null) nextCerts = certs(next);
            }
            if (nextCerts.isEmpty()) {
                next = pm.getPackageArchiveInfo(apk.getPath(), PackageManager.GET_SIGNATURES);
                if (next != null) nextCerts = certs(next);
            }
            if (next == null || !app.getPackageName().equals(next.packageName)) return false;
            if (next.versionCode <= BuildConfig.VERSION_CODE) return false;
            int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
            Set<String> mine = certs(pm.getPackageInfo(app.getPackageName(), flags));
            return !mine.isEmpty() && mine.equals(nextCerts);
        } catch (Exception e) {
            return false;
        }
    }

    @SuppressWarnings("deprecation")
    private static Set<String> certs(PackageInfo p) throws Exception {
        Signature[] sigs = null;
        if (Build.VERSION.SDK_INT >= 28 && p.signingInfo != null) {
            // The current signer (for a single signer, the last entry of the history).
            Signature[] h = p.signingInfo.hasMultipleSigners() ? p.signingInfo.getApkContentsSigners() : p.signingInfo.getSigningCertificateHistory();
            if (h != null && h.length > 0) sigs = p.signingInfo.hasMultipleSigners() ? h : new Signature[] {h[h.length - 1]};
        }
        if (sigs == null) sigs = p.signatures;
        Set<String> out = new HashSet<>();
        if (sigs == null) return out;
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        for (Signature s : sigs) out.add(hex(md.digest(s.toByteArray())));
        return out;
    }

    private void cleanOldDownloads(int keepVersionCode) {
        File[] files = new File(app.getCacheDir(), "updates").listFiles();
        if (files == null) return;
        for (File f : files) {
            if (keepVersionCode < 0 || !f.getName().equals("ehealth-ai-" + keepVersionCode + ".apk")) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
    }

    // ---------------------------------------------------------------- 4. install

    boolean canInstallPackages() {
        return Build.VERSION.SDK_INT < 26 || app.getPackageManager().canRequestPackageInstalls();
    }

    /** Android 12+: this app installed the current version itself, so updates need no tap. */
    private boolean isOwnInstaller() {
        try {
            String installer;
            if (Build.VERSION.SDK_INT >= 30) {
                installer = app.getPackageManager().getInstallSourceInfo(app.getPackageName()).getInstallingPackageName();
            } else {
                //noinspection deprecation
                installer = app.getPackageManager().getInstallerPackageName(app.getPackageName());
            }
            return app.getPackageName().equals(installer);
        } catch (Exception e) {
            return false;
        }
    }

    /** Opens Android's "Install unknown apps" switch for this app (asked once, the first time). */
    Intent permissionIntent() {
        return new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + app.getPackageName()))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    }

    /**
     * Installs the downloaded update. fromPerson: tapped "Update" (or the app is open), so Android may
     * show its "Update?" screen. Otherwise (background job) it only installs when no tap is needed.
     */
    void install(boolean fromPerson) {
        JSONObject m = latest;
        if (m == null || state != State.READY && state != State.NEEDS_PERMISSION && state != State.ERROR) return;
        File apk = apkFile(m.optInt("versionCode"));
        if (!apk.exists()) {
            set(State.AVAILABLE);
            return;
        }
        if (!canInstallPackages()) {
            if (fromPerson) {
                set(State.NEEDS_PERMISSION);
                try {
                    app.startActivity(permissionIntent());
                } catch (Exception e) {
                    error = "Open Settings → Apps → eHealth AI → Install unknown apps, and allow it.";
                    set(State.ERROR);
                }
            } else {
                notifyReady(m);
            }
            return;
        }
        boolean silent = Build.VERSION.SDK_INT >= 31 && isOwnInstaller();
        if (!fromPerson && !silent) {
            notifyReady(m);
            return;
        }
        set(State.INSTALLING);
        worker.execute(() -> {
            try {
                PackageInstaller pi = app.getPackageManager().getPackageInstaller();
                PackageInstaller.SessionParams p = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                p.setAppPackageName(app.getPackageName());
                p.setSize(apk.length());
                if (Build.VERSION.SDK_INT >= 31) p.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
                if (Build.VERSION.SDK_INT >= 26) p.setInstallReason(android.content.pm.PackageManager.INSTALL_REASON_USER);
                int id = pi.createSession(p);
                try (PackageInstaller.Session s = pi.openSession(id)) {
                    try (InputStream in = new FileInputStream(apk); OutputStream os = s.openWrite("base.apk", 0, apk.length())) {
                        byte[] buf = new byte[64 * 1024];
                        int n;
                        while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
                        s.fsync(os);
                    }
                    Intent cb = new Intent(app, UpdateReceiver.class).setAction(ACTION_STATUS);
                    int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                    PendingIntent pi2 = PendingIntent.getBroadcast(app, id, cb, flags);
                    prefs().edit().putInt("installing", m.optInt("versionCode")).putString("installingName", m.optString("versionName")).apply();
                    s.commit(pi2.getIntentSender());
                }
            } catch (Exception e) {
                error = "The update could not be installed. Please try again.";
                set(State.ERROR);
            }
        });
    }

    /** Called by UpdateReceiver with PackageInstaller's answer. */
    void onInstallStatus(Context c, Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm;
            if (Build.VERSION.SDK_INT >= 33) confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class);
            else //noinspection deprecation
                confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) {
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try {
                    c.startActivity(confirm); // Android's "Do you want to update this app?"
                } catch (Exception e) {
                    JSONObject m = latest;
                    if (m != null) notifyReady(m);
                }
            }
            return;
        }
        if (status == PackageInstaller.STATUS_SUCCESS) return; // the app restarts as the new version
        // Cancelled by the person, or failed.
        set(State.READY);
        if (status != PackageInstaller.STATUS_FAILURE_ABORTED) {
            String msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
            error = "The update was not installed" + (msg != null && !msg.isEmpty() ? " (" + msg + ")" : "") + ". Please try again.";
            set(State.ERROR);
        }
    }

    /** After an update the app is restarted by Android: say so, like the Play Store does. */
    static void onUpdated(Context c) {
        SharedPreferences sp = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String name = sp.getString("installingName", BuildConfig.VERSION_NAME);
        sp.edit().remove("installing").remove("installingName").apply();
        File[] files = new File(c.getCacheDir(), "updates").listFiles();
        if (files != null) for (File f : files) //noinspection ResultOfMethodCallIgnored
            f.delete();
        notify(c, "eHealth AI was updated", "Version " + name + " is installed. Tap to open.");
    }

    private void notifyReady(JSONObject m) {
        notify(app, "eHealth AI update ready", "Version " + m.optString("versionName") + " is downloaded. Tap to install.");
    }

    private static void notify(Context c, String title, String text) {
        try {
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CH_UPDATES) == null) {
                android.app.NotificationChannel ch = new android.app.NotificationChannel(CH_UPDATES, "App updates", NotificationManager.IMPORTANCE_DEFAULT);
                ch.setDescription("When a new version of eHealth AI is ready or installed");
                nm.createNotificationChannel(ch);
            }
            Intent open = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP)
                    .putExtra("eh_update", true);
            PendingIntent pi = PendingIntent.getActivity(c, NOTIF_ID, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(c, CH_UPDATES) : new Notification.Builder(c);
            b.setSmallIcon(R.drawable.ic_stat_notify).setContentTitle(title).setContentText(text).setContentIntent(pi).setAutoCancel(true);
            nm.notify(NOTIF_ID, b.build());
        } catch (Exception ignored) {
            // no notification permission: the in-app banner still shows the update
        }
    }

    /** Background job: check, download on Wi-Fi, install without a tap where Android allows it. */
    void runInBackground(Runnable done) {
        worker.execute(() -> {
            try {
                if (state == State.DOWNLOADING || state == State.INSTALLING) return;
                boolean newer = check();
                if (newer && onUnmeteredNetwork()) downloadNow();
                if (state == State.READY && !MainActivity.isOnScreen()) main.post(() -> install(false));
            } finally {
                done.run();
            }
        });
    }

    // ---------------------------------------------------------------- helpers

    private boolean onUnmeteredNetwork() {
        try {
            ConnectivityManager cm = app.getSystemService(ConnectivityManager.class);
            return cm != null && !cm.isActiveNetworkMetered();
        } catch (Exception e) {
            return false;
        }
    }

    private static HttpURLConnection open(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15_000);
        c.setReadTimeout(30_000);
        c.setInstanceFollowRedirects(false);
        c.setRequestProperty("User-Agent", "eHealthAIApp/" + BuildConfig.VERSION_NAME + " (vc=" + BuildConfig.VERSION_CODE + ") updater");
        c.setRequestProperty("Cache-Control", "no-cache");
        int code = c.getResponseCode();
        if (code != 200) {
            c.disconnect();
            throw new IllegalStateException("HTTP " + code);
        }
        return c;
    }

    private static String httpGetText(String url) throws Exception {
        HttpURLConnection c = open(url);
        try (InputStream in = c.getInputStream(); java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                if (out.size() > 256 * 1024) throw new IllegalStateException("too large");
            }
            return out.toString("UTF-8");
        } finally {
            c.disconnect();
        }
    }

    private static String sha256(File f) {
        try (InputStream in = new FileInputStream(f)) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
            return hex(md.digest());
        } catch (Exception e) {
            return "";
        }
    }

    private static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder(b.length * 2);
        for (byte x : b) sb.append(String.format(Locale.ROOT, "%02x", x));
        return sb.toString();
    }
}
