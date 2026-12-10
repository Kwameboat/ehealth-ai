package gh.ehealthai.app;

import android.Manifest;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.ColorFilter;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.media.ExifInterface;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.provider.MediaStore;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * The eHealth AI app: shows the live website full screen in Android's built-in browser view
 * (no Chrome, no address bar). Website updates arrive by themselves, as in the installed web app.
 * Adds what the built-in view lacks: microphone/location permission prompts, voice typing and
 * reading aloud (bridge.js), photo/file uploads with the camera, downloads, and installing app
 * updates.
 */
public class MainActivity extends Activity {
    private static final int REQ_MIC = 11, REQ_LOCATION = 12, REQ_FILES = 13, REQ_STORAGE = 14, REQ_NOTIFICATIONS = 15, REQ_PHOTO = 16, REQ_MEDIA = 17;

    private final Handler main = new Handler(Looper.getMainLooper());
    private Set<String> hosts;
    private String bridgeJs = "";

    private FrameLayout root;
    private WebView web;
    private View splash;
    private View errorView;
    private boolean mainFrameFailed;
    private int topInset;

    // Permissions waiting for the person's answer
    private PermissionRequest pendingWebPermission;
    private String geoOrigin;
    private GeolocationPermissions.Callback geoCallback;
    private Runnable afterMicGranted;
    private Runnable afterMicDenied;
    private Runnable afterMediaAsk;
    private Runnable afterStorage;

    // File uploads
    private ValueCallback<Uri[]> fileCallback;
    private Uri cameraUri;

    // Photos taken for the chat (EhNative.takePhoto)
    private static final int PHOTO_MAX_PX = 1600;
    private static final String PHOTO_PREFS = "eh_photo";

    // Downloads
    private long apkDownloadId = -1;
    private BroadcastReceiver downloadReceiver;

    // Voice typing
    private SpeechRecognizer recognizer;
    private int speechId;
    private boolean speechContinuous, speechInterim, speechStopping, speechStarted;
    private String speechLang = "";

    // Reading aloud
    private TextToSpeech tts;
    private boolean ttsReady;
    private final List<Runnable> ttsQueue = new ArrayList<>();

    private Object backCallback;

    // The open app (for push messages that arrive while it's on screen)
    private static volatile MainActivity active;
    private boolean onScreen;
    private boolean askedNotifications;

    // ---------------------------------------------------------------- lifecycle

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        hosts = new HashSet<>(Arrays.asList(BuildConfig.APP_HOSTS.toLowerCase(Locale.ROOT).split(",")));
        bridgeJs = readAsset("bridge.js");

        root = new FrameLayout(this);
        final int bar = getColor(R.color.colorPrimary);
        final int nav = getColor(R.color.navigationColor);
        root.setBackground(new BarsBackground(bar, nav));
        setContentView(root);
        edgeToEdge();

        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setUpWebView();

        splash = buildSplash();
        root.addView(splash, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        main.postDelayed(this::hideSplash, 10000);

        registerDownloads();
        setUpBack();
        // App updates: the site's banner (AndroidAppUpdate.jsx) follows every change.
        Updater.get(this).setListener(this::sendUpdateState);

        active = this;
        if (savedInstanceState != null && web.restoreState(savedInstanceState) != null) {
            hideSplash();
        } else {
            web.loadUrl(startUrlFor(getIntent()));
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent.getBooleanExtra("eh_update", false)) {
            // Tapped "update ready": install it now (Android asks "Update?" if it needs to).
            Updater.get(this).updateNow();
            return;
        }
        if (intent.hasExtra("eh_notif")) {
            // Tapped a notification while the app was already open: show that alert.
            Push.cancelRinging(this);
            String js = "window.dispatchEvent(new CustomEvent('eh-open',{detail:" + notifJson(intent) + "}))";
            web.evaluateJavascript(js, null);
            return;
        }
        Uri data = intent.getData();
        if (data != null && inApp(data)) web.loadUrl(data.toString());
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (web != null) web.saveState(outState);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
        onScreen = true;
        Push.cancelRinging(this); // opening the app stops any ringing
        Updater u = Updater.get(this);
        if (getIntent() != null && getIntent().getBooleanExtra("eh_update", false)) {
            getIntent().removeExtra("eh_update");
            u.updateNow(); // opened from the "update ready" notification
        } else {
            u.onResumed(); // back from "Install unknown apps" → carry on; otherwise check (hourly)
        }
    }

    /** True while the app is on screen: background updates wait so they don't close it mid-use. */
    static boolean isOnScreen() {
        MainActivity a = active;
        return a != null && a.onScreen;
    }

    private void sendUpdateState() {
        if (web == null) return;
        web.evaluateJavascript("window.__ehUpdate&&window.__ehUpdate(" + Updater.get(this).stateJson() + ")", null);
    }

    @Override
    protected void onPause() {
        super.onPause();
        onScreen = false;
        CookieManager.getInstance().flush();
        if (web != null) web.onPause();
        stopListening(true);
        if (tts != null) tts.stop();
    }

    @Override
    protected void onDestroy() {
        if (active == this) active = null;
        if (downloadReceiver != null) {
            try {
                unregisterReceiver(downloadReceiver);
            } catch (Exception ignored) {
            }
        }
        if (recognizer != null) recognizer.destroy();
        if (tts != null) tts.shutdown();
        if (web != null) {
            root.removeView(web);
            web.destroy();
        }
        super.onDestroy();
    }

    // ---------------------------------------------------------------- layout

    private void edgeToEdge() {
        if (Build.VERSION.SDK_INT < 30) return; // older phones: the system keeps the page clear of the bars
        getWindow().setDecorFitsSystemWindows(false);
        getWindow().setStatusBarColor(0);
        getWindow().setNavigationBarColor(0);
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
            topInset = i.top;
            v.setPadding(i.left, i.top, i.right, i.bottom);
            v.invalidate();
            return WindowInsets.CONSUMED;
        });
    }

    /** Theme colour behind the status bar, dark colour behind the navigation bar. */
    private class BarsBackground extends Drawable {
        private final Paint top = new Paint(), bottom = new Paint();

        BarsBackground(int topColor, int bottomColor) {
            top.setColor(topColor);
            bottom.setColor(bottomColor);
        }

        @Override
        public void draw(Canvas c) {
            c.drawRect(getBounds(), bottom);
            c.drawRect(0, 0, getBounds().width(), topInset, top);
        }

        @Override
        public void setAlpha(int alpha) {
        }

        @Override
        public void setColorFilter(ColorFilter cf) {
        }

        @Override
        public int getOpacity() {
            return PixelFormat.OPAQUE;
        }
    }

    private View buildSplash() {
        FrameLayout s = new FrameLayout(this);
        s.setBackgroundColor(getColor(R.color.backgroundColor));
        ImageView logo = new ImageView(this);
        logo.setImageResource(R.mipmap.ic_launcher);
        int size = dp(112);
        s.addView(logo, new FrameLayout.LayoutParams(size, size, Gravity.CENTER));
        s.setClickable(true);
        return s;
    }

    private void hideSplash() {
        if (splash == null) return;
        final View s = splash;
        splash = null;
        s.animate().alpha(0f).setDuration(250).withEndAction(() -> root.removeView(s)).start();
    }

    private void showError() {
        if (errorView == null) {
            LinearLayout box = new LinearLayout(this);
            box.setOrientation(LinearLayout.VERTICAL);
            box.setGravity(Gravity.CENTER);
            box.setPadding(dp(32), dp(32), dp(32), dp(32));
            box.setBackgroundColor(getColor(R.color.backgroundColor));
            box.setClickable(true);

            ImageView logo = new ImageView(this);
            logo.setImageResource(R.mipmap.ic_launcher);
            box.addView(logo, new LinearLayout.LayoutParams(dp(80), dp(80)));

            TextView title = new TextView(this);
            title.setText("You're offline");
            title.setTextColor(0xFFF8FAFC);
            title.setTextSize(22);
            title.setTypeface(Typeface.DEFAULT_BOLD);
            title.setGravity(Gravity.CENTER);
            title.setPadding(0, dp(20), 0, dp(8));
            box.addView(title);

            TextView body = new TextView(this);
            body.setText("eHealth AI needs the internet. Check your data or Wi-Fi, then try again.");
            body.setTextColor(0xFF94A3B8);
            body.setTextSize(15);
            body.setGravity(Gravity.CENTER);
            box.addView(body);

            Button retry = new Button(this);
            retry.setText("Try again");
            retry.setAllCaps(false);
            retry.setTextColor(0xFFFFFFFF);
            retry.setTextSize(16);
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(getColor(R.color.colorPrimary));
            bg.setCornerRadius(dp(12));
            retry.setBackground(bg);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(200), dp(50));
            lp.topMargin = dp(24);
            box.addView(retry, lp);
            retry.setOnClickListener(v -> {
                errorView.setVisibility(View.GONE);
                String url = web.getUrl();
                if (url == null || url.startsWith("about:") || url.startsWith("data:")) web.loadUrl(BuildConfig.START_URL);
                else web.reload();
            });
            errorView = box;
            root.addView(box, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        }
        errorView.setVisibility(View.VISIBLE);
        errorView.bringToFront();
        hideSplash();
    }

    // ---------------------------------------------------------------- web view

    private void setUpWebView() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setGeolocationEnabled(true);
        s.setSupportMultipleWindows(true);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        // Lets the website know it runs inside this app, and which version.
        s.setUserAgentString(s.getUserAgentString() + " eHealthAIApp/" + BuildConfig.VERSION_NAME + " (vc=" + BuildConfig.VERSION_CODE + ")");

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, true);

        web.setBackgroundColor(getColor(R.color.backgroundColor));
        web.addJavascriptInterface(new Bridge(), "EhNative");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        web.setDownloadListener(this::onDownload);
    }

    private String startUrlFor(Intent intent) {
        if (intent != null && intent.hasExtra("eh_notif")) {
            // Opened from a notification: the page shows that alert (?notif=…).
            return BuildConfig.START_URL + "&notif=" + Uri.encode(intent.getStringExtra("eh_notif"))
                    + "&screen=" + Uri.encode(String.valueOf(intent.getStringExtra("eh_screen")))
                    + "&kind=" + Uri.encode(String.valueOf(intent.getStringExtra("eh_kind")))
                    + "&ring=" + (intent.getBooleanExtra("eh_ring", false) ? "1" : "0");
        }
        Uri data = intent != null ? intent.getData() : null;
        if (data != null && inApp(data)) return data.toString();
        return BuildConfig.START_URL;
    }

    private boolean inApp(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        String host = uri.getHost();
        return "https".equalsIgnoreCase(scheme) && host != null && hosts.contains(host.toLowerCase(Locale.ROOT));
    }

    private boolean onSiteNow() {
        String url = web != null ? web.getUrl() : null;
        return url != null && inApp(Uri.parse(url));
    }

    private void inject() {
        if (!bridgeJs.isEmpty()) web.evaluateJavascript(bridgeJs, null);
    }

    /** true = handled here (opened elsewhere); false = load inside the app. */
    private boolean route(Uri uri) {
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (inApp(uri)) return false;
        if (scheme.equals("about") || scheme.equals("blob") || scheme.equals("data") || scheme.equals("javascript")) return false;
        if (scheme.equals("intent")) {
            try {
                Intent i = Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME);
                i.addCategory(Intent.CATEGORY_BROWSABLE);
                i.setComponent(null);
                i.setSelector(null);
                try {
                    startActivity(i);
                } catch (ActivityNotFoundException e) {
                    String fallback = i.getStringExtra("browser_fallback_url");
                    if (fallback != null) openOutside(Uri.parse(fallback));
                }
            } catch (Exception ignored) {
            }
            return true;
        }
        openOutside(uri);
        return true;
    }

    private void openOutside(Uri uri) {
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, uri);
            i.addCategory(Intent.CATEGORY_BROWSABLE);
            startActivity(i);
        } catch (Exception e) {
            toast("No app on this phone can open this link.");
        }
    }

    private class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return route(request.getUrl());
        }

        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            mainFrameFailed = false;
            inject();
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            inject();
            if (!mainFrameFailed) hideSplash();
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            inject();
            CookieManager.getInstance().flush();
            if (!mainFrameFailed) {
                if (errorView != null) errorView.setVisibility(View.GONE);
                hideSplash();
            }
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) {
                mainFrameFailed = true;
                showError();
            }
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            recreate();
            return true;
        }
    }

    private class Chrome extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest request) {
            main.post(() -> handleWebPermission(request));
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            if (pendingWebPermission == request) pendingWebPermission = null;
        }

        @Override
        public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
            if (!inApp(Uri.parse(origin))) {
                callback.invoke(origin, false, false);
                return;
            }
            if (has(Manifest.permission.ACCESS_FINE_LOCATION) || has(Manifest.permission.ACCESS_COARSE_LOCATION)) {
                callback.invoke(origin, true, false);
                return;
            }
            geoOrigin = origin;
            geoCallback = callback;
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOCATION);
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            return openFileChooser(callback, params);
        }

        @Override
        public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
            // window.open / target=_blank: site pages open here, everything else in the browser or its app.
            WebView popup = new WebView(MainActivity.this);
            popup.setWebViewClient(new WebViewClient() {
                private boolean done;

                private void take(Uri uri) {
                    if (done || uri == null || "about".equals(uri.getScheme())) return;
                    done = true;
                    if (!route(uri)) web.loadUrl(uri.toString());
                    main.post(popup::destroy);
                }

                @Override
                public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                    take(r.getUrl());
                    return true;
                }

                @Override
                public void onPageStarted(WebView v, String url, android.graphics.Bitmap f) {
                    take(Uri.parse(url));
                }
            });
            WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
            transport.setWebView(popup);
            resultMsg.sendToTarget();
            return true;
        }
    }

    // ---------------------------------------------------------------- permissions

    private boolean has(String permission) {
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    private void handleWebPermission(PermissionRequest request) {
        if (!inApp(request.getOrigin())) {
            request.deny();
            return;
        }
        boolean wantsAudio = false, wantsVideo = false;
        for (String r : request.getResources()) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) wantsAudio = true;
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) wantsVideo = true;
        }
        if (!wantsAudio && !wantsVideo) {
            request.deny();
            return;
        }
        final boolean audio = wantsAudio, video = wantsVideo;
        java.util.List<String> missing = new java.util.ArrayList<>();
        if (audio && !has(Manifest.permission.RECORD_AUDIO)) missing.add(Manifest.permission.RECORD_AUDIO);
        if (video && !has(Manifest.permission.CAMERA)) missing.add(Manifest.permission.CAMERA);
        if (missing.isEmpty()) {
            grantMedia(request, audio, video);
            return;
        }
        if (pendingWebPermission != null) pendingWebPermission.deny();
        pendingWebPermission = request;
        askMedia(missing.toArray(new String[0]), () -> {
            PermissionRequest r = pendingWebPermission;
            pendingWebPermission = null;
            if (r != null) grantMedia(r, audio, video);
        });
    }

    /** Grants what Android allowed: a video call still works as a voice call without the camera. */
    private void grantMedia(PermissionRequest request, boolean audio, boolean video) {
        java.util.List<String> ok = new java.util.ArrayList<>();
        if (audio && has(Manifest.permission.RECORD_AUDIO)) ok.add(PermissionRequest.RESOURCE_AUDIO_CAPTURE);
        if (video && has(Manifest.permission.CAMERA)) ok.add(PermissionRequest.RESOURCE_VIDEO_CAPTURE);
        if (ok.isEmpty()) {
            request.deny();
            toast(video ? "Allow the camera and microphone for eHealth AI in Settings to make video calls."
                    : "Allow the microphone for eHealth AI in Settings to use voice.");
        } else {
            request.grant(ok.toArray(new String[0]));
        }
    }

    /** Asks Android for the permissions, then runs next whatever the answer (callers check has()). */
    private void askMedia(String[] permissions, Runnable next) {
        if (afterMediaAsk != null) afterMediaAsk.run();
        afterMediaAsk = next;
        requestPermissions(permissions, REQ_MEDIA);
    }

    private void askMic(Runnable granted, Runnable denied) {
        if (has(Manifest.permission.RECORD_AUDIO)) {
            granted.run();
            return;
        }
        if (afterMicDenied != null) afterMicDenied.run();
        afterMicGranted = granted;
        afterMicDenied = denied;
        requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        boolean ok = false;
        for (int r : results) if (r == PackageManager.PERMISSION_GRANTED) ok = true;
        if (requestCode == REQ_MIC) {
            Runnable next = ok ? afterMicGranted : afterMicDenied;
            afterMicGranted = null;
            afterMicDenied = null;
            if (next != null) next.run();
            if (!ok) toast("Allow the microphone for eHealth AI in Settings to use voice.");
        } else if (requestCode == REQ_MEDIA) {
            Runnable next = afterMediaAsk;
            afterMediaAsk = null;
            if (next != null) next.run();
        } else if (requestCode == REQ_LOCATION) {
            if (geoCallback != null) geoCallback.invoke(geoOrigin, ok, false);
            geoCallback = null;
        } else if (requestCode == REQ_STORAGE) {
            Runnable next = afterStorage;
            afterStorage = null;
            if (next != null) next.run();
        }
    }

    // ---------------------------------------------------------------- uploads

    private boolean openFileChooser(ValueCallback<Uri[]> callback, WebChromeClient.FileChooserParams params) {
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        fileCallback = callback;
        cameraUri = null;
        boolean images = false;
        for (String t : params.getAcceptTypes()) {
            String a = t == null ? "" : t.toLowerCase(Locale.ROOT);
            if (a.isEmpty() || a.contains("image") || a.contains(".jpg") || a.contains(".png")) images = true;
        }
        // The app declares CAMERA (video calls), so Android only lets it start the camera app once
        // that permission is granted. Ask first; without it, offer files only.
        if (images && Build.VERSION.SDK_INT >= 29 && getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)
                && !has(Manifest.permission.CAMERA)) {
            askMedia(new String[]{Manifest.permission.CAMERA}, () -> showFileChooser(params));
            return true;
        }
        return showFileChooser(params);
    }

    private boolean showFileChooser(WebChromeClient.FileChooserParams params) {
        if (fileCallback == null) return false;

        Intent pick;
        try {
            pick = params.createIntent();
        } catch (Exception e) {
            pick = new Intent(Intent.ACTION_GET_CONTENT).setType("*/*");
        }
        pick.addCategory(Intent.CATEGORY_OPENABLE);
        if (params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
            pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }

        boolean images = false;
        for (String t : params.getAcceptTypes()) {
            String a = t == null ? "" : t.toLowerCase(Locale.ROOT);
            if (a.isEmpty() || a.contains("image") || a.contains(".jpg") || a.contains(".png")) images = true;
        }

        Intent chooser = Intent.createChooser(pick, "Choose a photo or file");
        if (images && Build.VERSION.SDK_INT >= 29 && getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)
                && has(Manifest.permission.CAMERA)) {
            try {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Images.Media.DISPLAY_NAME, "eHealth-" + System.currentTimeMillis() + ".jpg");
                v.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                v.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/eHealth AI");
                cameraUri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
                if (cameraUri != null) {
                    Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    camera.putExtra(MediaStore.EXTRA_OUTPUT, cameraUri);
                    camera.setClipData(ClipData.newRawUri("photo", cameraUri));
                    camera.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{camera});
                }
            } catch (Exception e) {
                cameraUri = null;
            }
        }
        try {
            startActivityForResult(chooser, REQ_FILES);
            return true;
        } catch (Exception e) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = null;
            dropCameraFile();
            toast("No app on this phone can pick files.");
            return false;
        }
    }

    private void dropCameraFile() {
        if (cameraUri != null) {
            try {
                getContentResolver().delete(cameraUri, null, null);
            } catch (Exception ignored) {
            }
        }
        cameraUri = null;
    }

    /** True when the file has data. (MediaStore's SIZE can still read 0 right after the camera saves.) */
    private boolean hasContent(Uri uri) {
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            return in != null && in.read() != -1;
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_PHOTO) {
            onPhotoResult(resultCode, data);
            return;
        }
        if (requestCode != REQ_FILES || fileCallback == null) return;
        Uri[] result = null;
        if (resultCode == RESULT_OK) {
            if (data != null && data.getClipData() != null && data.getData() == null && data.getClipData().getItemCount() > 0
                    && !(cameraUri != null && cameraUri.equals(data.getClipData().getItemAt(0).getUri()))) {
                ClipData clip = data.getClipData();
                result = new Uri[clip.getItemCount()];
                for (int i = 0; i < clip.getItemCount(); i++) result[i] = clip.getItemAt(i).getUri();
            } else if (data != null && data.getData() != null && !data.getData().equals(cameraUri)) {
                result = new Uri[]{data.getData()};
            } else if (cameraUri != null && hasContent(cameraUri)) {
                // The camera saved the photo (some cameras also return its address as the result).
                result = new Uri[]{cameraUri};
                cameraUri = null; // keep the photo
            }
        }
        dropCameraFile();
        fileCallback.onReceiveValue(result);
        fileCallback = null;
    }

    // ---------------------------------------------------------------- camera for the chat

    /**
     * Opens the camera straight away (no file chooser), then shrinks the photo, turns it upright and
     * hands it to the page as a JPEG data URL through window.__ehPhoto(id, dataUrl, error).
     * If Android closes the app while the camera is open, the photo is kept and the page picks it
     * up with EhNative.takePendingPhoto() when it opens again.
     */
    private void startPhoto(int id) {
        if (!has(Manifest.permission.CAMERA)) {
            askMedia(new String[]{Manifest.permission.CAMERA}, () -> {
                if (has(Manifest.permission.CAMERA)) startPhoto(id);
                else sendPhoto(id, null, "Allow the camera for eHealth AI in Settings to take photos.");
            });
            return;
        }
        try {
            File dir = PhotoProvider.dir(this);
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IllegalStateException("no folder");
            File[] old = dir.listFiles();
            if (old != null) {
                long dayAgo = System.currentTimeMillis() - 24L * 3600_000L;
                for (File f : old) if (f.lastModified() < dayAgo) f.delete();
            }
            File out = new File(dir, "eh-" + System.currentTimeMillis() + ".jpg");
            Uri uri = PhotoProvider.uriFor(this, out);
            Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            camera.putExtra(MediaStore.EXTRA_OUTPUT, uri);
            camera.setClipData(ClipData.newRawUri("photo", uri));
            camera.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getSharedPreferences(PHOTO_PREFS, MODE_PRIVATE).edit()
                    .putString("path", out.getAbsolutePath()).putInt("id", id).remove("ready").commit();
            startActivityForResult(camera, REQ_PHOTO);
        } catch (ActivityNotFoundException e) {
            sendPhoto(id, null, "No camera app was found on this phone.");
        } catch (Exception e) {
            sendPhoto(id, null, "The camera could not be opened.");
        }
    }

    private void onPhotoResult(int resultCode, Intent data) {
        android.content.SharedPreferences prefs = getSharedPreferences(PHOTO_PREFS, MODE_PRIVATE);
        final String path = prefs.getString("path", null);
        final int id = prefs.getInt("id", 0);
        prefs.edit().remove("path").remove("id").commit();
        final Bitmap thumb = (resultCode == RESULT_OK && data != null && data.getExtras() != null
                && data.getExtras().get("data") instanceof Bitmap) ? (Bitmap) data.getExtras().get("data") : null;
        if (resultCode != RESULT_OK) {
            if (path != null) new File(path).delete();
            sendPhoto(id, null, null); // cancelled
            return;
        }
        new Thread(() -> {
            String dataUrl = null;
            try {
                File f = path != null ? new File(path) : null;
                Bitmap bmp = (f != null && f.length() > 0) ? loadPhoto(f) : thumb;
                if (bmp != null) dataUrl = toDataUrl(bmp);
                if (f != null) f.delete();
            } catch (Throwable ignored) {
            }
            final String result = dataUrl;
            if (result != null) {
                // Kept until the page confirms it has it (the page may still be loading).
                writePendingPhoto(id, result);
            }
            main.post(() -> sendPhoto(id, result, result == null ? "The photo could not be read. Please try again." : null));
        }, "eh-photo").start();
    }

    private Bitmap loadPhoto(File f) throws Exception {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(f.getAbsolutePath(), bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null;
        int sample = 1;
        while (Math.max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= PHOTO_MAX_PX) sample *= 2;
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = sample;
        Bitmap bmp = BitmapFactory.decodeFile(f.getAbsolutePath(), opts);
        if (bmp == null) return null;

        int rotate = 0;
        try {
            int o = new ExifInterface(f.getAbsolutePath()).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
            if (o == ExifInterface.ORIENTATION_ROTATE_90) rotate = 90;
            else if (o == ExifInterface.ORIENTATION_ROTATE_180) rotate = 180;
            else if (o == ExifInterface.ORIENTATION_ROTATE_270) rotate = 270;
        } catch (Exception ignored) {
        }
        float scale = Math.min(1f, PHOTO_MAX_PX / (float) Math.max(bmp.getWidth(), bmp.getHeight()));
        if (rotate == 0 && scale >= 0.999f) return bmp;
        Matrix m = new Matrix();
        m.postScale(scale, scale);
        if (rotate != 0) m.postRotate(rotate);
        Bitmap out = Bitmap.createBitmap(bmp, 0, 0, bmp.getWidth(), bmp.getHeight(), m, true);
        if (out != bmp) bmp.recycle();
        return out;
    }

    private static String toDataUrl(Bitmap bmp) {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        bmp.compress(Bitmap.CompressFormat.JPEG, 85, bytes);
        return "data:image/jpeg;base64," + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP);
    }

    private File pendingPhotoFile() {
        return new File(getCacheDir(), "pending-photo.txt");
    }

    private void writePendingPhoto(int id, String dataUrl) {
        try (OutputStream o = new FileOutputStream(pendingPhotoFile())) {
            o.write((id + "\n" + dataUrl).getBytes(StandardCharsets.UTF_8));
        } catch (Exception ignored) {
        }
    }

    /** Returns "id\ndataUrl" for a photo the page has not received yet, or "". */
    private String readPendingPhoto() {
        File f = pendingPhotoFile();
        if (!f.isFile()) return "";
        if (System.currentTimeMillis() - f.lastModified() > 2L * 3600_000L) {
            f.delete();
            return "";
        }
        try (InputStream in = new FileInputStream(f)) {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
            return b.toString("UTF-8");
        } catch (Exception e) {
            return "";
        }
    }

    private void sendPhoto(int id, String dataUrl, String error) {
        if (web == null) return;
        String js = "window.__ehPhoto&&window.__ehPhoto(" + id + "," + (dataUrl == null ? "null" : JSONObject.quote(dataUrl))
                + "," + (error == null ? "null" : JSONObject.quote(error)) + ")";
        web.evaluateJavascript(js, null);
    }

    // ---------------------------------------------------------------- downloads

    private void registerDownloads() {
        downloadReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                long id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1);
                if (id != -1 && id == apkDownloadId) {
                    apkDownloadId = -1;
                    installDownloadedApk(id);
                }
            }
        };
        IntentFilter f = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(downloadReceiver, f, Context.RECEIVER_EXPORTED);
        else registerReceiver(downloadReceiver, f);
    }

    private void onDownload(String url, String userAgent, String contentDisposition, String mimeType, long length) {
        if (url.startsWith("blob:") || url.startsWith("data:")) {
            String name = URLUtil.guessFileName(url, contentDisposition, mimeType);
            web.evaluateJavascript("window.__ehSave && window.__ehSave(" + JSONObject.quote(url) + "," + JSONObject.quote(name) + ")", null);
            return;
        }
        Uri uri = Uri.parse(url);
        if (!"https".equalsIgnoreCase(uri.getScheme())) return;
        String name = URLUtil.guessFileName(url, contentDisposition, mimeType);
        boolean apk = name.toLowerCase(Locale.ROOT).endsWith(".apk") || "application/vnd.android.package-archive".equals(mimeType);
        if (apk && !inApp(uri)) {
            toast("For your safety, app updates only come from eHealth AI.");
            return;
        }
        if (apk) {
            // The app's own update: download, verify and install in the app (Updater.java).
            Updater.get(this).updateNow();
            return;
        }
        try {
            DownloadManager.Request r = new DownloadManager.Request(uri);
            String cookie = CookieManager.getInstance().getCookie(url);
            if (cookie != null) r.addRequestHeader("Cookie", cookie);
            r.addRequestHeader("User-Agent", userAgent);
            if (mimeType != null) r.setMimeType(apk ? "application/vnd.android.package-archive" : mimeType);
            r.setTitle(name);
            r.setDescription(apk ? "eHealth AI update" : "eHealth AI download");
            r.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            if (Build.VERSION.SDK_INT >= 29 || has(Manifest.permission.WRITE_EXTERNAL_STORAGE)) {
                r.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
            } else {
                r.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, name);
            }
            DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            long id = dm.enqueue(r);
            if (apk) {
                apkDownloadId = id;
                toast("Downloading the update… the installer opens when it's done.");
            } else {
                toast("Downloading " + name + "…");
            }
        } catch (Exception e) {
            openOutside(uri);
        }
    }

    private void installDownloadedApk(long id) {
        DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
        try (Cursor c = dm.query(new DownloadManager.Query().setFilterById(id))) {
            if (c == null || !c.moveToFirst()
                    || c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)) != DownloadManager.STATUS_SUCCESSFUL) {
                toast("The update didn't download. Please try again.");
                return;
            }
        } catch (Exception e) {
            return;
        }
        Uri file = dm.getUriForDownloadedFile(id);
        if (file == null) return;
        try {
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(file, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
        } catch (Exception e) {
            toast("Open the eHealth AI update from your Downloads to install it.");
        }
    }

    /** Saves a file made by the page ("Download my data") into Downloads. */
    private void saveFile(String name, String mime, byte[] bytes) {
        String safe = name.replaceAll("[\\\\/:*?\"<>|]", "_");
        if (safe.isEmpty()) safe = "download";
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, safe);
                v.put(MediaStore.Downloads.MIME_TYPE, mime);
                v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) throw new Exception("no uri");
                try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                    out.write(bytes);
                }
                toast("Saved to Downloads: " + safe);
                return;
            }
            final String fileName = safe;
            if (!has(Manifest.permission.WRITE_EXTERNAL_STORAGE)) {
                afterStorage = () -> saveFileLegacy(fileName, mime, bytes);
                requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE);
                return;
            }
            saveFileLegacy(fileName, mime, bytes);
        } catch (Exception e) {
            toast("Could not save the file.");
        }
    }

    @SuppressWarnings("deprecation")
    private void saveFileLegacy(String name, String mime, byte[] bytes) {
        File dir = has(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                ? Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                : getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        try {
            if (dir == null) throw new Exception("no folder");
            dir.mkdirs();
            File f = new File(dir, name);
            try (FileOutputStream out = new FileOutputStream(f)) {
                out.write(bytes);
            }
            MediaScannerConnection.scanFile(this, new String[]{f.getAbsolutePath()}, new String[]{mime}, null);
            toast("Saved: " + f.getAbsolutePath());
        } catch (Exception e) {
            toast("Could not save the file.");
        }
    }

    // ---------------------------------------------------------------- voice typing

    private void speechEvent(int id, String type, String text, float confidence, boolean isFinal, String error) {
        String js = "window.__ehSpeech&&window.__ehSpeech(" + id + "," + JSONObject.quote(type) + ","
                + JSONObject.quote(text == null ? "" : text) + "," + confidence + "," + isFinal + ","
                + JSONObject.quote(error == null ? "" : error) + ")";
        main.post(() -> {
            if (web != null) web.evaluateJavascript(js, null);
        });
    }

    private Intent recognizerIntent() {
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        if (!speechLang.isEmpty()) i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, speechLang);
        i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        i.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getPackageName());
        return i;
    }

    private void startListening(int id, String lang, boolean interim, boolean continuous) {
        stopListening(true);
        speechId = id;
        speechLang = lang == null ? "" : lang;
        speechInterim = interim;
        speechContinuous = continuous;
        speechStopping = false;
        speechStarted = false;
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            speechEvent(id, "error", null, 0, false, "service-not-allowed");
            speechEvent(id, "end", null, 0, false, null);
            toast("Voice typing needs the Google app (or another speech service) on this phone.");
            return;
        }
        askMic(() -> {
            if (speechId != id) return;
            recognizer = SpeechRecognizer.createSpeechRecognizer(this);
            recognizer.setRecognitionListener(new Listener(id));
            recognizer.startListening(recognizerIntent());
        }, () -> {
            speechEvent(id, "error", null, 0, false, "not-allowed");
            speechEvent(id, "end", null, 0, false, null);
        });
    }

    /** Ends the current session; `quiet` ends it without waiting for the last words. */
    private void stopListening(boolean quiet) {
        if (recognizer == null) return;
        int id = speechId;
        if (quiet) {
            SpeechRecognizer r = recognizer;
            recognizer = null;
            speechId = 0;
            r.cancel();
            r.destroy();
            speechEvent(id, "end", null, 0, false, null);
        } else {
            speechStopping = true;
            recognizer.stopListening();
        }
    }

    private void finishListening(int id) {
        if (recognizer != null && speechId == id) {
            SpeechRecognizer r = recognizer;
            recognizer = null;
            speechId = 0;
            r.destroy();
        }
        speechEvent(id, "end", null, 0, false, null);
    }

    private class Listener implements RecognitionListener {
        private final int id;

        Listener(int id) {
            this.id = id;
        }

        private boolean current() {
            return recognizer != null && speechId == id;
        }

        @Override
        public void onReadyForSpeech(Bundle params) {
            if (!current() || speechStarted) return;
            speechStarted = true;
            speechEvent(id, "start", null, 0, false, null);
            speechEvent(id, "audiostart", null, 0, false, null);
        }

        @Override
        public void onBeginningOfSpeech() {
            if (current()) speechEvent(id, "speechstart", null, 0, false, null);
        }

        @Override
        public void onRmsChanged(float rmsdB) {
        }

        @Override
        public void onBufferReceived(byte[] buffer) {
        }

        @Override
        public void onEndOfSpeech() {
            if (current()) speechEvent(id, "speechend", null, 0, false, null);
        }

        @Override
        public void onError(int error) {
            if (!current()) return;
            boolean noSpeech = error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT;
            if (noSpeech && speechContinuous && !speechStopping) {
                recognizer.startListening(recognizerIntent()); // keep listening, as continuous mode does in Chrome
                return;
            }
            String e;
            switch (error) {
                case SpeechRecognizer.ERROR_NO_MATCH:
                case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                    e = "no-speech";
                    break;
                case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                    e = "not-allowed";
                    break;
                case SpeechRecognizer.ERROR_NETWORK:
                case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
                case SpeechRecognizer.ERROR_SERVER:
                    e = "network";
                    break;
                case SpeechRecognizer.ERROR_AUDIO:
                    e = "audio-capture";
                    break;
                default:
                    e = "aborted";
            }
            if (!(speechStopping && noSpeech)) speechEvent(id, "error", null, 0, false, e);
            finishListening(id);
        }

        @Override
        public void onResults(Bundle results) {
            if (!current()) return;
            ArrayList<String> texts = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            float[] scores = results.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES);
            if (texts != null && !texts.isEmpty() && !texts.get(0).isEmpty()) {
                speechEvent(id, "result", texts.get(0), scores != null && scores.length > 0 ? scores[0] : 0.9f, true, null);
            }
            if (speechContinuous && !speechStopping) {
                recognizer.startListening(recognizerIntent());
            } else {
                finishListening(id);
            }
        }

        @Override
        public void onPartialResults(Bundle partial) {
            if (!current() || !speechInterim) return;
            ArrayList<String> texts = partial.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            if (texts != null && !texts.isEmpty() && !texts.get(0).isEmpty()) {
                speechEvent(id, "result", texts.get(0), 0, false, null);
            }
        }

        @Override
        public void onEvent(int eventType, Bundle params) {
        }
    }

    // ---------------------------------------------------------------- reading aloud

    private void withTts(Runnable r) {
        if (ttsReady) {
            r.run();
            return;
        }
        ttsQueue.add(r);
        if (tts != null) return;
        tts = new TextToSpeech(this, status -> main.post(() -> {
            if (status != TextToSpeech.SUCCESS) {
                ttsQueue.clear();
                toast("Reading aloud isn't available on this phone.");
                return;
            }
            ttsReady = true;
            tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override
                public void onStart(String utteranceId) {
                    if (utteranceId.endsWith("#0")) ttsEvent(utteranceId, "start");
                }

                @Override
                public void onDone(String utteranceId) {
                    if (utteranceId.contains("#last")) ttsEvent(utteranceId, "end");
                }

                @Override
                @SuppressWarnings("deprecation")
                public void onError(String utteranceId) {
                    ttsEvent(utteranceId, "error");
                }
            });
            if (web != null) web.evaluateJavascript("window.__ehTtsVoicesChanged&&window.__ehTtsVoicesChanged()", null);
            List<Runnable> q = new ArrayList<>(ttsQueue);
            ttsQueue.clear();
            for (Runnable x : q) x.run();
        }));
    }

    private void ttsEvent(String utteranceId, String type) {
        String id = utteranceId.substring(0, utteranceId.indexOf('#'));
        String js = "window.__ehTts&&window.__ehTts(" + JSONObject.quote(id) + "," + JSONObject.quote(type) + ")";
        main.post(() -> {
            if (web != null) web.evaluateJavascript(js, null);
        });
    }

    private void speak(String id, String text, String lang, float rate, float pitch, String voiceName) {
        withTts(() -> {
            Voice chosen = null;
            if (voiceName != null && !voiceName.isEmpty()) {
                try {
                    for (Voice v : tts.getVoices()) if (v.getName().equals(voiceName)) chosen = v;
                } catch (Exception ignored) {
                }
            }
            if (chosen != null) {
                tts.setVoice(chosen);
            } else if (lang != null && !lang.isEmpty()) {
                int r = tts.setLanguage(Locale.forLanguageTag(lang.replace('_', '-')));
                if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) tts.setLanguage(Locale.getDefault());
            }
            tts.setSpeechRate(Math.max(0.1f, Math.min(rate, 4f)));
            tts.setPitch(Math.max(0.1f, Math.min(pitch, 2f)));

            List<String> parts = chunks(text, Math.max(200, TextToSpeech.getMaxSpeechInputLength() - 100));
            if (parts.isEmpty()) parts.add(" ");
            for (int i = 0; i < parts.size(); i++) {
                String uid = id + "#" + i + (i == parts.size() - 1 ? "#last" : "");
                tts.speak(parts.get(i), TextToSpeech.QUEUE_ADD, null, uid);
            }
        });
    }

    private static List<String> chunks(String text, int max) {
        List<String> out = new ArrayList<>();
        String t = text == null ? "" : text.trim();
        while (t.length() > max) {
            int cut = Math.max(t.lastIndexOf(". ", max), Math.max(t.lastIndexOf("\n", max), t.lastIndexOf(", ", max)));
            if (cut < max / 2) cut = t.lastIndexOf(' ', max);
            if (cut < max / 2) cut = max;
            out.add(t.substring(0, cut + 1));
            t = t.substring(cut + 1).trim();
        }
        if (!t.isEmpty()) out.add(t);
        return out;
    }

    private String voicesJson() {
        JSONArray a = new JSONArray();
        if (!ttsReady) {
            main.post(() -> withTts(() -> {
            }));
            return "[]";
        }
        try {
            Voice def = tts.getDefaultVoice();
            for (Voice v : tts.getVoices()) {
                if (v.getFeatures() != null && v.getFeatures().contains("notInstalled")) continue;
                JSONObject o = new JSONObject();
                o.put("name", v.getName());
                o.put("voiceURI", v.getName());
                o.put("lang", v.getLocale().toLanguageTag());
                o.put("localService", !v.isNetworkConnectionRequired());
                o.put("default", def != null && def.getName().equals(v.getName()));
                a.put(o);
            }
        } catch (Exception ignored) {
        }
        return a.toString();
    }

    // ---------------------------------------------------------------- push notifications

    private static String notifJson(Intent i) {
        try {
            JSONObject o = new JSONObject();
            o.put("id", i.getStringExtra("eh_notif"));
            o.put("screen", i.getStringExtra("eh_screen"));
            o.put("kind", i.getStringExtra("eh_kind"));
            o.put("ring", i.getBooleanExtra("eh_ring", false));
            return o.toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    /** A push message arrived: if the app is on screen, hand it to the page (it plays the sound). */
    static boolean deliverPush(java.util.Map<String, String> data) {
        MainActivity a = active;
        if (a == null || !a.onScreen) return false;
        JSONObject o = new JSONObject();
        try {
            for (java.util.Map.Entry<String, String> e : data.entrySet()) {
                if ("ring".equals(e.getKey())) o.put("ring", "true".equals(e.getValue()));
                else o.put(e.getKey(), e.getValue());
            }
        } catch (Exception ignored) {
        }
        String js = "window.dispatchEvent(new CustomEvent('eh-push',{detail:" + o + "}))";
        a.main.post(() -> {
            if (a.web != null) a.web.evaluateJavascript(js, null);
        });
        return true;
    }

    static void deliverToken(String token) {
        MainActivity a = active;
        if (a == null) return;
        String js = "window.__ehPushToken&&window.__ehPushToken(" + JSONObject.quote(token) + ")";
        a.main.post(() -> {
            if (a.web != null) a.web.evaluateJavascript(js, null);
        });
    }

    private void setUpPush(String configJson) {
        if (Build.VERSION.SDK_INT >= 33 && !askedNotifications && !has(Manifest.permission.POST_NOTIFICATIONS)) {
            askedNotifications = true;
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFICATIONS);
        }
        Push.setup(getApplicationContext(), configJson, MainActivity::deliverToken);
        String saved = Push.prefs(this).getString("token", null);
        if (saved != null) deliverToken(saved);
    }

    private void openNotificationSettings() {
        try {
            Intent i;
            if (Build.VERSION.SDK_INT >= 26) {
                i = new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                i.putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getPackageName());
            } else {
                i = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()));
            }
            startActivity(i);
        } catch (Exception e) {
            toast("Open Settings → Apps → eHealth AI → Notifications.");
        }
    }

    // ---------------------------------------------------------------- bridge for bridge.js

    private class Bridge {
        @JavascriptInterface
        public void speechStart(int id, String lang, boolean interim, boolean continuous) {
            main.post(() -> {
                if (onSiteNow()) startListening(id, lang, interim, continuous);
            });
        }

        @JavascriptInterface
        public void speechStop(int id) {
            main.post(() -> {
                if (speechId == id) stopListening(false);
            });
        }

        @JavascriptInterface
        public void speechAbort(int id) {
            main.post(() -> {
                if (speechId == id) stopListening(true);
            });
        }

        @JavascriptInterface
        public void ttsSpeak(String id, String text, String lang, double rate, double pitch, String voice) {
            main.post(() -> {
                if (onSiteNow()) speak(id, text, lang, (float) rate, (float) pitch, voice);
            });
        }

        @JavascriptInterface
        public void ttsStop() {
            main.post(() -> {
                if (tts != null) tts.stop();
            });
        }

        @JavascriptInterface
        public String ttsVoices() {
            return voicesJson();
        }

        @JavascriptInterface
        public void saveFile(String name, String mime, String base64) {
            final byte[] bytes;
            try {
                bytes = Base64.decode(base64, Base64.DEFAULT);
            } catch (Exception e) {
                return;
            }
            main.post(() -> {
                if (onSiteNow()) MainActivity.this.saveFile(name, mime, bytes);
            });
        }

        @JavascriptInterface
        public void toast(String message) {
            main.post(() -> MainActivity.this.toast(message));
        }

        @JavascriptInterface
        public void pushSetup(String configJson) {
            main.post(() -> {
                if (onSiteNow()) setUpPush(configJson);
            });
        }

        @JavascriptInterface
        public boolean notificationsEnabled() {
            return Push.enabled(MainActivity.this);
        }

        @JavascriptInterface
        public void openNotificationSettings() {
            main.post(MainActivity.this::openNotificationSettings);
        }

        @JavascriptInterface
        public void stopRinging() {
            main.post(() -> Push.cancelRinging(MainActivity.this));
        }

        @JavascriptInterface
        public void takePhoto(int id) {
            main.post(() -> {
                if (onSiteNow()) startPhoto(id);
            });
        }

        @JavascriptInterface
        public String takePendingPhoto() {
            return readPendingPhoto();
        }

        @JavascriptInterface
        public void photoReceived(int id) {
            File f = pendingPhotoFile();
            String head = readPendingPhoto();
            if (head.isEmpty() || head.startsWith(id + "\n")) f.delete();
        }

        /** App updates (Updater.java): current state as JSON, see AndroidAppUpdate.jsx. */
        @JavascriptInterface
        public String updateState() {
            return Updater.get(MainActivity.this).stateJson();
        }

        @JavascriptInterface
        public void updateCheck() {
            main.post(() -> {
                if (onSiteNow()) Updater.get(MainActivity.this).checkSoon(true);
            });
        }

        @JavascriptInterface
        public void updateNow() {
            main.post(() -> {
                if (onSiteNow()) Updater.get(MainActivity.this).updateNow();
            });
        }

        @JavascriptInterface
        public String appInfo() {
            return "{\"versionName\":" + JSONObject.quote(BuildConfig.VERSION_NAME) + ",\"versionCode\":" + BuildConfig.VERSION_CODE + "}";
        }
    }

    // ---------------------------------------------------------------- back button

    private void goBack() {
        if (errorView != null && errorView.getVisibility() == View.VISIBLE) {
            moveTaskToBack(true);
        } else if (web != null && web.canGoBack()) {
            web.goBack();
        } else {
            moveTaskToBack(true); // like leaving an installed app: it stays where it was
        }
    }

    private void setUpBack() {
        if (Build.VERSION.SDK_INT >= 33) {
            OnBackInvokedCallback cb = this::goBack;
            backCallback = cb;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, cb);
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        goBack();
    }

    // ---------------------------------------------------------------- helpers

    private void toast(String s) {
        Toast.makeText(this, s, Toast.LENGTH_LONG).show();
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private String readAsset(String name) {
        try (InputStream in = getAssets().open(name); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        } catch (Exception e) {
            return "";
        }
    }
}
