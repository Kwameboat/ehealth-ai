package gh.ehealthai.app;

import androidx.annotation.NonNull;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import java.util.Map;

/** Push messages from the eHealth AI server (data messages, so the app chooses the sound). */
public class MessagingService extends FirebaseMessagingService {
    @Override
    public void onMessageReceived(@NonNull RemoteMessage message) {
        Map<String, String> d = message.getData();
        if (d == null || d.isEmpty()) return;
        String type = d.get("type");
        if ("cancel".equals(type)) {
            // Opened on another device: stop ringing here.
            Push.cancel(this, d.get("id"));
            MainActivity.deliverPush(d);
            return;
        }
        if (MainActivity.deliverPush(d)) return; // the app is open: it plays the sound and shows the alert
        Push.show(this, d);
    }

    @Override
    public void onNewToken(@NonNull String token) {
        Push.prefs(this).edit().putString("token", token).apply();
        MainActivity.deliverToken(token);
    }
}
