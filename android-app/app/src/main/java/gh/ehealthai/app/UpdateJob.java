package gh.ehealthai.app;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;

/**
 * Checks for app updates in the background, like the Play Store: every few hours, only on Wi-Fi
 * (unmetered), even when the app is closed. Updates download by themselves; on Android 12+ they
 * also install by themselves once this app installed the current version. Otherwise a
 * notification says the update is ready.
 */
public class UpdateJob extends JobService {
    private static final int JOB_ID = 7302;
    private static final long EVERY_MS = 6 * 60 * 60 * 1000L;

    static void schedule(Context c) {
        try {
            JobScheduler js = c.getSystemService(JobScheduler.class);
            if (js == null) return;
            for (JobInfo j : js.getAllPendingJobs()) if (j.getId() == JOB_ID) return;
            JobInfo job = new JobInfo.Builder(JOB_ID, new ComponentName(c, UpdateJob.class))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_UNMETERED)
                    .setPeriodic(EVERY_MS)
                    .setPersisted(true)
                    .build();
            js.schedule(job);
        } catch (Exception ignored) {
            // the app still checks whenever it is opened
        }
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        Updater.get(this).runInBackground(() -> jobFinished(params, false));
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true; // try again later
    }
}
