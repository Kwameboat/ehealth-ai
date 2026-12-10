package gh.ehealthai.app;

import android.app.Application;

/** Starts Firebase (if the site has set it up) before a push message is handled. */
public class EhApp extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        Push.createChannels(this);
        Push.initFromSaved(this);
        UpdateJob.schedule(this); // background update checks, like the Play Store
    }
}
