package gh.ehealthai.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.service.notification.StatusBarNotification;

import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import com.google.firebase.messaging.FirebaseMessaging;

import org.json.JSONObject;

import java.util.Map;

/**
 * Phone notifications for the eHealth AI app.
 *  - "eHealth alerts" channel: the eHealth chime, once (visit updates, medicine reminders, health alerts).
 *  - "Home visit assignments" channel: the eHealth ring, repeating (FLAG_INSISTENT) until the
 *    professional opens it or 60 seconds pass.
 * Firebase is set up with settings the website sends (pushSetup), so changing Firebase needs no app update.
 */
final class Push {
    static final String CH_ALERTS = "eh_alerts_v1";
    static final String CH_RING = "eh_ring_v1";
    static final String TAG_RING = "eh_ring";
    static final String TAG_ALERT = "eh_alert";
    static final long RING_MS = 60_000L;

    private static final String PREFS = "eh_push";

    private Push() {
    }

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static Uri sound(Context c, int raw) {
        return Uri.parse(ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + c.getPackageName() + "/" + raw);
    }

    static void createChannels(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return;

        NotificationChannel alerts = new NotificationChannel(CH_ALERTS, "eHealth alerts", NotificationManager.IMPORTANCE_HIGH);
        alerts.setDescription("Visit updates, medicine reminders and health alerts");
        alerts.setSound(sound(c, R.raw.eh_chime), new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build());
        alerts.enableVibration(true);
        alerts.setVibrationPattern(new long[]{0, 180, 90, 180});
        alerts.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(alerts);

        NotificationChannel ring = new NotificationChannel(CH_RING, "Home visit assignments", NotificationManager.IMPORTANCE_HIGH);
        ring.setDescription("Rings for up to a minute when a home visit is assigned to you");
        ring.setSound(sound(c, R.raw.eh_ring), new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build());
        ring.enableVibration(true);
        ring.setVibrationPattern(new long[]{0, 800, 400, 800, 400, 800});
        ring.enableLights(true);
        ring.setLightColor(0xFF0052D4);
        ring.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(ring);
    }

    // ------------------------------------------------------------ Firebase

    static boolean init(Context c, JSONObject cfg) {
        try {
            if (!FirebaseApp.getApps(c).isEmpty()) return true;
            FirebaseOptions.Builder b = new FirebaseOptions.Builder()
                    .setApiKey(cfg.getString("apiKey"))
                    .setApplicationId(cfg.getString("appId"))
                    .setProjectId(cfg.getString("projectId"))
                    .setGcmSenderId(cfg.optString("senderId", ""));
            String bucket = cfg.optString("storageBucket", "");
            if (!bucket.isEmpty()) b.setStorageBucket(bucket);
            FirebaseApp.initializeApp(c, b.build());
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    static void initFromSaved(Context c) {
        String saved = prefs(c).getString("config", null);
        if (saved == null) return;
        try {
            init(c, new JSONObject(saved));
        } catch (Exception ignored) {
        }
    }

    /** Called from the page (pushSetup). Saves the settings and asks Firebase for this phone's token. */
    static void setup(Context c, String configJson, TokenCallback cb) {
        try {
            JSONObject cfg = new JSONObject(configJson);
            if (!init(c, cfg)) return;
            prefs(c).edit().putString("config", cfg.toString()).apply();
            FirebaseMessaging.getInstance().getToken().addOnCompleteListener(t -> {
                if (t.isSuccessful() && t.getResult() != null) {
                    prefs(c).edit().putString("token", t.getResult()).apply();
                    cb.onToken(t.getResult());
                }
            });
        } catch (Exception ignored) {
        }
    }

    interface TokenCallback {
        void onToken(String token);
    }

    // ------------------------------------------------------------ showing

    static int idFor(String notifId) {
        return notifId == null ? 1 : (notifId.hashCode() & 0x7fffffff);
    }

    static Intent openIntent(Context c, Map<String, String> d) {
        Intent i = new Intent(c, MainActivity.class);
        i.setAction("gh.ehealthai.app.OPEN_NOTIFICATION");
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        i.putExtra("eh_notif", d.get("id"));
        i.putExtra("eh_screen", d.get("screen"));
        i.putExtra("eh_kind", d.get("kind"));
        i.putExtra("eh_ring", "true".equals(d.get("ring")));
        return i;
    }

    @SuppressWarnings("deprecation")
    static void show(Context c, Map<String, String> d) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        boolean ring = "true".equals(d.get("ring"));
        String id = d.get("id");
        String title = d.get("title") == null || d.get("title").isEmpty() ? "eHealth AI" : d.get("title");
        String body = d.get("body") == null ? "" : d.get("body");

        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent open = PendingIntent.getActivity(c, idFor(id), openIntent(c, d), flags);

        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(c, ring ? CH_RING : CH_ALERTS)
                : new Notification.Builder(c);
        b.setSmallIcon(R.drawable.ic_stat_notify)
                .setColor(0xFF0052D4)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setContentIntent(open)
                .setAutoCancel(true)
                .setShowWhen(true)
                .setVisibility(Notification.VISIBILITY_PUBLIC);
        if (ring) {
            b.setCategory(Notification.CATEGORY_CALL)
                    .setOngoing(true)
                    .addAction(new Notification.Action.Builder(null, "View visit", open).build());
            if (Build.VERSION.SDK_INT >= 26) b.setTimeoutAfter(RING_MS);
        } else {
            b.setCategory("reminder".equals(d.get("kind")) ? Notification.CATEGORY_REMINDER : Notification.CATEGORY_MESSAGE);
        }
        if (Build.VERSION.SDK_INT < 26) {
            // Older Android: no channels, so sound, vibration and priority go on the notification.
            b.setPriority(Notification.PRIORITY_MAX)
                    .setSound(sound(c, ring ? R.raw.eh_ring : R.raw.eh_chime), ring ? AudioManager.STREAM_RING : AudioManager.STREAM_NOTIFICATION)
                    .setVibrate(ring ? new long[]{0, 800, 400, 800, 400, 800} : new long[]{0, 180, 90, 180});
        }
        Notification n = b.build();
        if (ring) n.flags |= Notification.FLAG_INSISTENT; // keep repeating the sound until opened
        nm.notify(ring ? TAG_RING : TAG_ALERT, idFor(id), n);

        if (ring) {
            // Stop after 60 s (Android 7 and older have no timeout; newer ones also get this backup).
            new Handler(Looper.getMainLooper()).postDelayed(() -> stopRingSound(c, id), RING_MS);
        }
    }

    /** 60 seconds passed without opening it: stop the ringing (it stays in the app's Notifications list). */
    private static void stopRingSound(Context c, String id) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        boolean stillThere = false;
        for (StatusBarNotification s : nm.getActiveNotifications()) {
            if (TAG_RING.equals(s.getTag()) && s.getId() == idFor(id)) stillThere = true;
        }
        if (stillThere) nm.cancel(TAG_RING, idFor(id));
    }

    static void cancel(Context c, String id) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        nm.cancel(TAG_RING, idFor(id));
    }

    /** Opening the app stops any ringing. */
    static void cancelRinging(Context c) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        for (StatusBarNotification s : nm.getActiveNotifications()) {
            if (TAG_RING.equals(s.getTag())) nm.cancel(s.getTag(), s.getId());
        }
    }

    static boolean enabled(Context c) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        return nm == null || Build.VERSION.SDK_INT < 24 || nm.areNotificationsEnabled();
    }
}
