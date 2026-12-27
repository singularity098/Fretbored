package io.github.singularity098.fretbored;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The whole app: one WebView showing the web app, served from the APK's assets under a secure
 * https origin (so the tuner's microphone works offline). Android's own WebView (Chromium, updated
 * through the Play Store) draws it — nothing browser-like is bundled. Page-side additions live in
 * assets/fb-android.js, which is inserted into index.html as it is served; the page reaches this
 * class through window.fbAndroid ({@link Bridge}).
 */
public class MainActivity extends Activity {
    static final String HOST = "appassets.androidplatform.net"; // reserved for apps, never on the network
    static final String ORIGIN = "https://" + HOST + "/";

    private static final int REQ_FOLDER = 1, REQ_SAVE = 2, REQ_OPEN = 3;
    private static final int PERM_MIC = 10, PERM_NOTIFY = 11;

    private WebView web;
    private FrameLayout root;
    private SharedPreferences prefs;
    private SyncFolder sync;
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    private boolean metronomeOn = false;
    private PermissionRequest pendingMic;
    private ValueCallback<Uri[]> pendingFiles;
    private String pendingSaveText;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("app", MODE_PRIVATE);
        sync = new SyncFolder(this, prefs);

        root = new FrameLayout(this);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        setContentView(root);
        setupSystemBars();
        applyBarColor(prefs.getInt("bg", 0xff0c0f14));

        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true); // chrome://inspect
        }
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true); // localStorage keeps every setting
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setTextZoom(100);
        // Keep the page's process at full priority when the app isn't visible, so the metronome
        // keeps time with the screen off (the foreground service keeps this process alive).
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        web.addJavascriptInterface(new Bridge(), "fbAndroid");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());

        MetronomeService.onStopRequest = () -> runOnUiThread(() -> js("window.FS && FS.emit('metronome:stop')"));
        MetronomeService.onStartRequest = () -> runOnUiThread(() -> {
            web.onResume(); // onStop paused it if the metronome was stopped before the app was left
            js("window.FS && FS.emit('metronome:start')");
        });
        web.loadUrl(ORIGIN + "index.html");
    }

    @Override
    protected void onStart() {
        super.onStart();
        web.onResume();
        MetronomeService.appOpened(this);
    }

    @Override
    protected void onResume() {
        super.onResume();
        // Settings saved by another device into the sync folder since we last looked (the
        // desktop app does the same on window focus).
        io.execute(() -> {
            String text = sync.readIfChanged();
            if (text != null) runOnUiThread(() -> js("window.fbAndroidSettingsChanged && fbAndroidSettingsChanged(" + JSONObject.quote(text) + ")"));
        });
    }

    @Override
    protected void onStop() {
        super.onStop();
        // Idle in the background unless the metronome is playing.
        if (!metronomeOn) web.onPause();
    }

    @Override
    protected void onDestroy() {
        MetronomeService.onStopRequest = null;
        MetronomeService.onStartRequest = null;
        stopService(new Intent(this, MetronomeService.class));
        web.destroy();
        io.shutdown();
        super.onDestroy();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        // Back closes an open dialog or menu first. With the metronome playing it only leaves the
        // app (closing it would stop the metronome).
        web.evaluateJavascript("window.fbAndroidBack ? fbAndroidBack() : false", (handled) -> {
            if ("true".equals(handled)) return;
            if (metronomeOn) moveTaskToBack(true);
            else finish();
        });
    }

    private void js(String code) {
        if (web != null) web.evaluateJavascript(code, null);
    }

    /* ------------------------------------------------------------------ System bars */

    // The page draws edge to edge; the root view is padded by the bars and the keyboard and takes
    // the theme's background colour behind them.
    private void setupSystemBars() {
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            getWindow().setStatusBarColor(Color.TRANSPARENT);
            getWindow().setNavigationBarColor(Color.TRANSPARENT);
            getWindow().setNavigationBarContrastEnforced(false);
            root.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            });
        }
    }

    @SuppressWarnings("deprecation")
    private void applyBarColor(int bg) {
        root.setBackgroundColor(bg);
        web.setBackgroundColor(bg);
        boolean light = (0.299 * Color.red(bg) + 0.587 * Color.green(bg) + 0.114 * Color.blue(bg)) > 150;
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            if (c != null) c.setSystemBarsAppearance(light ? mask : 0, mask);
        } else {
            getWindow().setStatusBarColor(bg);
            getWindow().setNavigationBarColor(bg);
            int f = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            View d = getWindow().getDecorView();
            d.setSystemUiVisibility(light ? d.getSystemUiVisibility() | f : d.getSystemUiVisibility() & ~f);
        }
    }

    /* ------------------------------------------------------------------ Metronome */

    private void setMetronome(boolean on) {
        if (on == metronomeOn) return;
        metronomeOn = on;
        // While it plays: the screen stays on (like the web app's wake lock) until the user turns
        // it off, and the foreground service keeps everything running behind the lock screen.
        if (on) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                    && !prefs.getBoolean("askedNotify", false)) {
                prefs.edit().putBoolean("askedNotify", true).apply();
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, PERM_NOTIFY);
            }
            MetronomeService.playing(this);
        } else {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            MetronomeService.stopped(this);
        }
    }

    /* ------------------------------------------------------------------ Page bridge */

    /** window.fbAndroid. Called on a WebView background thread. */
    class Bridge {
        @JavascriptInterface
        public String settingsFile() {
            return sync.read();
        }

        @JavascriptInterface
        public void settingsWrite(String text) {
            io.execute(() -> {
                if (!sync.write(text)) runOnUiThread(() -> js("window.FS && FS.toast('Couldn’t save to the sync folder — choose it again in Settings')"));
            });
        }

        @JavascriptInterface
        public String folderName() {
            return sync.name();
        }

        @JavascriptInterface
        public void chooseFolder() {
            runOnUiThread(() -> {
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                        | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                startActivityForResult(i, REQ_FOLDER);
            });
        }

        @JavascriptInterface
        public void forgetFolder() {
            sync.forget();
        }

        @JavascriptInterface
        public void metronome(boolean on) {
            runOnUiThread(() -> setMetronome(on));
        }

        @JavascriptInterface
        public void colors(int bg) {
            runOnUiThread(() -> {
                prefs.edit().putInt("bg", bg).apply();
                applyBarColor(bg);
            });
        }

        @JavascriptInterface
        public void saveFile(String name, String mime, String text) {
            runOnUiThread(() -> {
                pendingSaveText = text;
                Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType(mime);
                i.putExtra(Intent.EXTRA_TITLE, name);
                startActivityForResult(i, REQ_SAVE);
            });
        }

        @JavascriptInterface
        public String version() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (PackageManager.NameNotFoundException e) {
                return "";
            }
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        Uri uri = data != null && res == RESULT_OK ? data.getData() : null;
        if (req == REQ_OPEN) {
            if (pendingFiles != null) pendingFiles.onReceiveValue(uri != null ? new Uri[]{uri} : null);
            pendingFiles = null;
        } else if (req == REQ_SAVE) {
            String text = pendingSaveText;
            pendingSaveText = null;
            if (uri == null || text == null) return;
            io.execute(() -> {
                boolean ok;
                try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                    out.write(text.getBytes(StandardCharsets.UTF_8));
                    ok = true;
                } catch (IOException | RuntimeException e) {
                    ok = false;
                }
                String msg = ok ? "Backup saved" : "Couldn’t save the backup";
                runOnUiThread(() -> js("window.FS && FS.toast(" + JSONObject.quote(msg) + ")"));
            });
        } else if (req == REQ_FOLDER && uri != null) {
            io.execute(() -> {
                String result;
                try {
                    sync.choose(uri);
                    JSONObject o = new JSONObject();
                    o.put("name", sync.name());
                    String text = sync.read();
                    o.put("text", text == null ? JSONObject.NULL : text);
                    result = o.toString();
                } catch (Exception e) {
                    result = "{\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}";
                }
                String r = result;
                runOnUiThread(() -> js("window.fbAndroidFolderChosen && fbAndroidFolderChosen(" + r + ")"));
            });
        }
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] results) {
        if (req == PERM_MIC && pendingMic != null) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
                pendingMic.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            } else {
                pendingMic.deny();
            }
            pendingMic = null;
        }
    }

    /* ------------------------------------------------------------------ WebView clients */

    private static final Map<String, String> MIME = new HashMap<>();
    static {
        MIME.put("html", "text/html");
        MIME.put("js", "text/javascript");
        MIME.put("css", "text/css");
        MIME.put("svg", "image/svg+xml");
        MIME.put("png", "image/png");
        MIME.put("json", "application/json");
        MIME.put("webmanifest", "application/manifest+json");
        MIME.put("ico", "image/x-icon");
    }

    private class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (!HOST.equals(u.getHost())) return null;
            String path = u.getPath() == null || u.getPath().equals("/") ? "/index.html" : u.getPath();
            if (path.contains("..")) return notFound();
            // The page-side script is ours; everything else is the web app, copied in at build time.
            String asset = path.equals("/fb-android.js") ? "fb-android.js" : "web" + path;
            String ext = path.substring(path.lastIndexOf('.') + 1);
            String mime = MIME.containsKey(ext) ? MIME.get(ext) : "application/octet-stream";
            try {
                InputStream in = getAssets().open(asset);
                if (asset.equals("web/index.html")) in = injectScript(in);
                Map<String, String> headers = new HashMap<>();
                headers.put("Cache-Control", "no-cache");
                return new WebResourceResponse(mime, "utf-8", 200, "OK", headers, in);
            } catch (IOException e) {
                return notFound();
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            if (HOST.equals(req.getUrl().getHost())) return false;
            // Outside links open in the browser.
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, req.getUrl()));
            } catch (Exception e) {
                /* nothing can open it */
            }
            return true;
        }
    }

    private static WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, new ByteArrayInputStream(new byte[0]));
    }

    // Loads fb-android.js before the web app's first script.
    private static InputStream injectScript(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] b = new byte[16384];
        for (int n; (n = in.read(b)) > 0; ) buf.write(b, 0, n);
        in.close();
        String html = buf.toString("UTF-8");
        int at = html.indexOf("<script");
        if (at < 0) at = html.indexOf("</head>");
        html = html.substring(0, at) + "<script src=\"fb-android.js\"></script>\n  " + html.substring(at);
        return new ByteArrayInputStream(html.getBytes(StandardCharsets.UTF_8));
    }

    private class Chrome extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest req) {
            runOnUiThread(() -> {
                boolean audioOnly = true;
                for (String r : req.getResources()) audioOnly &= PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r);
                if (!audioOnly) {
                    req.deny();
                } else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    req.grant(req.getResources());
                } else {
                    if (pendingMic != null) pendingMic.deny();
                    pendingMic = req;
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, PERM_MIC);
                }
            });
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (pendingFiles != null) pendingFiles.onReceiveValue(null);
            pendingFiles = callback;
            // Any type: phones often label .json files as plain binary, which a json filter would hide.
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("*/*");
            try {
                startActivityForResult(i, REQ_OPEN);
            } catch (Exception e) {
                pendingFiles = null;
                return false;
            }
            return true;
        }

        // The page's confirm()/alert() as plain dialogs (WebView's own are titled with the address).
        @Override
        public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
            new AlertDialog.Builder(MainActivity.this)
                    .setMessage(message)
                    .setPositiveButton(android.R.string.ok, (d, w) -> result.confirm())
                    .setNegativeButton(android.R.string.cancel, (d, w) -> result.cancel())
                    .setOnCancelListener((d) -> result.cancel())
                    .show();
            return true;
        }

        @Override
        public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
            new AlertDialog.Builder(MainActivity.this)
                    .setMessage(message)
                    .setPositiveButton(android.R.string.ok, (d, w) -> result.confirm())
                    .setOnCancelListener((d) -> result.confirm())
                    .show();
            return true;
        }
    }
}
