package gh.ehealthai.app;

/**
 * System broadcasts (MY_PACKAGE_REPLACED, BOOT_COMPLETED) need an exported receiver; the install
 * status callback stays on the private UpdateReceiver. Both run the same code.
 */
public class UpdateBootReceiver extends UpdateReceiver {
    @Override
    public void onReceive(android.content.Context c, android.content.Intent intent) {
        String a = intent.getAction();
        // Only the two system events: an outside app must not fake an install result here.
        if (android.content.Intent.ACTION_MY_PACKAGE_REPLACED.equals(a) || android.content.Intent.ACTION_BOOT_COMPLETED.equals(a)) {
            super.onReceive(c, intent);
        }
    }
}
