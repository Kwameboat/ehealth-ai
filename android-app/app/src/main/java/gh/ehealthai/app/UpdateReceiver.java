package gh.ehealthai.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Hears from Android about app updates:
 *  - Updater.ACTION_STATUS: PackageInstaller's answer (show "Update?", success, failure).
 *  - MY_PACKAGE_REPLACED: the new version is installed; tell the person, like the Play Store.
 */
public class UpdateReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent intent) {
        String action = intent.getAction();
        if (Updater.ACTION_STATUS.equals(action)) {
            Updater.get(c).onInstallStatus(c, intent);
        } else if (Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            Updater.onUpdated(c);
            UpdateJob.schedule(c);
        } else if (Intent.ACTION_BOOT_COMPLETED.equals(action)) {
            UpdateJob.schedule(c);
        }
    }
}
