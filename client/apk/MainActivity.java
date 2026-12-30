package dev.dqueue.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.Context;
import android.content.MutableContextWrapper;
import android.view.ViewGroup;
import android.net.Uri;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.os.Bundle;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.view.WindowManager;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.IOException;
import java.util.Collections;
import java.util.ArrayList;

public final class MainActivity extends Activity {
    private static final String HOME = "http://127.0.0.1:8000/";
    private WebView page;
    private PlaybackPage playback;
    // The foreground service may retain this page, never its former Activity.
    static final class PlaybackPage {
        final MutableContextWrapper context;
        final WebView view;
        final AccountVault vault;
        MainActivity screen;

        PlaybackPage(MainActivity activity) {
            context = new MutableContextWrapper(activity);
            view = new WebView(context);
            vault = new AccountVault(this);
        }

        void destroy() {
            view.destroy();
        }
    }
    private ConnectivityManager connectivity;
    private Boolean previousWifi;
    private final ConnectivityManager.NetworkCallback networkListener = new ConnectivityManager.NetworkCallback() {
        @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) { networkChanged(); }
        @Override public void onLost(Network network) { networkChanged(); }
    };
    private void networkChanged() {
        runOnUiThread(() -> {
            if (isDestroyed()) return;
            boolean wifi = onWifi(connectivity);
            if (previousWifi != null && previousWifi == wifi) return;
            previousWifi = wifi;
            page.evaluateJavascript("window.dispatchEvent(new Event('dqueue-network'))", null);
        });
    }

    private static boolean onWifi(ConnectivityManager connectivity) {
        NetworkCapabilities caps = connectivity.getNetworkCapabilities(connectivity.getActiveNetwork());
        return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
            && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
            && !caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR);
    }

    @Override protected void onDestroy() {
        connectivity.unregisterNetworkCallback(networkListener);
        if (chooser != null) chooser.onReceiveValue(null);
        page.setWebChromeClient(null);
        if (page.getParent() instanceof ViewGroup) ((ViewGroup)page.getParent()).removeView(page);
        playback.screen = null;
        playback.context.setBaseContext(getApplicationContext());
        if (!LocalPlayback.retain(playback)) {
            LocalPlayback.detach(this,page);
            playback.destroy();
        }
        super.onDestroy();
    }
    private ValueCallback<Uri[]> chooser;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        playback = LocalPlayback.takePage();
        boolean fresh = playback == null;
        if (fresh) playback = new PlaybackPage(this);
        playback.screen = this;
        playback.context.setBaseContext(this);
        page = playback.view;
        connectivity = getSystemService(ConnectivityManager.class);
        connectivity.registerDefaultNetworkCallback(networkListener);
        if (fresh) configure();
        attach();
        if (fresh) {
            receiveLogin(getIntent());
            page.loadUrl(HOME);
        } else {
            onNewIntent(getIntent());
            page.evaluateJavascript("window.dispatchEvent(new Event('dqueue-network'))",null);
        }
    }

    private void configure() {
        page.setBackgroundColor(0xff12121b);
        page.getSettings().setAllowFileAccess(false);
        page.getSettings().setAllowContentAccess(false);
        page.getSettings().setDomStorageEnabled(true);
        page.getSettings().setMediaPlaybackRequiresUserGesture(false);
        page.getSettings().setJavaScriptEnabled(true);
        page.getSettings().setUserAgentString(page.getSettings().getUserAgentString() + " DQueueAndroid/1");
        page.setWebViewClient(new AppContent(playback));
        page.addJavascriptInterface(playback.vault, "DQueueVault");
    }

    private void attach() {
        page.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> result,
                                                        FileChooserParams params) {
                if (chooser != null) chooser.onReceiveValue(null);
                chooser = result;
                Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE).setType("audio/*")
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(picker, 101);
                } catch (ActivityNotFoundException ex) {
                    chooser = null;
                    result.onReceiveValue(null);
                    Toast.makeText(MainActivity.this, "No se encontró un selector de archivos.", Toast.LENGTH_LONG).show();
                }
                return true;
            }
        });
        FrameLayout frame = new FrameLayout(this);
        frame.setBackgroundColor(0xff12121b);
        frame.addView(page);
        if (Build.VERSION.SDK_INT >= 35) {
            frame.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets bars = insets.getInsets(android.view.WindowInsets.Type.systemBars()
                    | android.view.WindowInsets.Type.displayCutout() | android.view.WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return android.view.WindowInsets.CONSUMED;
            });
        }
        setContentView(frame);
        if (Build.VERSION.SDK_INT >= 33) {
            setRecentsScreenshotEnabled(false);
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::navigateBack);
        }
    }

    @Override public void onBackPressed() { navigateBack(); }

    private void navigateBack() {
        page.evaluateJavascript("window.dqueueBack?.() === true", handled -> {
            if (!"true".equals(handled)) moveTaskToBack(true);
        });
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != 101 || chooser == null) return;
        ArrayList<Uri> files = new ArrayList<>();
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                for (int i = 0; i < data.getClipData().getItemCount(); i++)
                    addAudio(files, data.getClipData().getItemAt(i).getUri());
            } else addAudio(files, data.getData());
        }
        chooser.onReceiveValue(files.isEmpty() ? null : files.toArray(new Uri[0]));
        chooser = null;
    }

    private void addAudio(ArrayList<Uri> files, Uri uri) {
        if (uri == null || !"content".equals(uri.getScheme())) return;
        try {
            String mime = getContentResolver().getType(uri);
            if (mime != null && mime.startsWith("audio/")) files.add(uri);
        } catch (SecurityException ignored) {}
    }

    private void receiveLogin(Intent intent) {
        Uri uri = intent.getData();
        if (uri == null || !"dev.dqueue.app.spotify".equals(uri.getScheme())
                || !"callback".equals(uri.getEncodedAuthority())
                || !("".equals(uri.getPath()) || "/".equals(uri.getPath()))
                || uri.getEncodedQuery() == null || uri.getEncodedQuery().length() > 16384) return;
        playback.vault.pendingLogin.set(uri.getEncodedQuery());
        intent.setData(null);
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        receiveLogin(intent);
        if (!playback.vault.pendingLogin.get().isEmpty())
            page.evaluateJavascript("window.dispatchEvent(new Event('dqueue-login'))", null);
    }

    public static final class AccountVault {
        private final PlaybackPage playback;
        private final Context app;
        private final java.util.concurrent.atomic.AtomicReference<String> pendingLogin =
            new java.util.concurrent.atomic.AtomicReference<>("");
        private final SharedPreferences prefs;
        AccountVault(PlaybackPage playback) {
            this.playback = playback;
            app = playback.context.getApplicationContext();
            prefs = app.getSharedPreferences("account", MODE_PRIVATE);
        }
        private static final String ALIAS = "dqueue-active";


        private SecretKey key() throws Exception {
            KeyStore store = KeyStore.getInstance("AndroidKeyStore");
            store.load(null);
            if (store.containsAlias(ALIAS)) return (SecretKey)store.getKey(ALIAS, null);
            KeyGenerator generator = KeyGenerator.getInstance("AES", "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            return generator.generateKey();
        }

        @JavascriptInterface public void diagnostics(boolean visible) {
            playback.view.post(() -> {
                MainActivity screen = playback.screen;
                if (screen == null || screen.isDestroyed()) return;
                if (visible) screen.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                else screen.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            });
        }

        @JavascriptInterface public String takeLogin() { return pendingLogin.getAndSet(""); }
        @JavascriptInterface public void playback(String title, boolean playing, long position, long duration,
                                                   String artist, boolean hasNext) {
            new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
                if (playback.screen != null || LocalPlayback.owns(playback))
                    LocalPlayback.update(app,playback.view,title,playing,position,duration,artist,hasNext);
            });
        }
        @JavascriptInterface public boolean wifi() {
            return onWifi(app.getSystemService(ConnectivityManager.class));
        }

        @JavascriptInterface public synchronized String read() {
            try {
                if (!prefs.contains("data")) return "";
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                byte[] iv = Base64.decode(prefs.getString("iv",""), Base64.NO_WRAP);
                cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, iv));
                byte[] data = Base64.decode(prefs.getString("data",""), Base64.NO_WRAP);
                return new String(cipher.doFinal(data), "UTF-8");
            } catch (Exception ignored) { return ""; }
        }

        @JavascriptInterface public synchronized boolean save(String value) {
            if (value == null || value.length() > 16384) return false;
            if (value.isEmpty()) return prefs.edit().clear().commit();
            try {
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, key());
                byte[] data = cipher.doFinal(value.getBytes("UTF-8"));
                return prefs.edit().putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
                    .putString("data", Base64.encodeToString(data, Base64.NO_WRAP)).commit();
            } catch (Exception ignored) { return false; }
        }
    }

    private static final class AppContent extends WebViewClient {
        private final PlaybackPage playback;
        AppContent(PlaybackPage playback) { this.playback = playback; }
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            String host = uri.getHost();
            if (request.isForMainFrame() && "https".equals(uri.getScheme())
                    && ("accounts.spotify.com".equals(host) || "developer.spotify.com".equals(host)
                        || "open.spotify.com".equals(host) || "https://dqueue.salguerosantiago.dev/".equals(uri.toString())
                        || "https://dqueue.salguerosantiago.dev/web/".equals(uri.buildUpon().fragment(null).build().toString()))) {
                try {
                    if (playback.screen != null) playback.screen.startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE));
                } catch (ActivityNotFoundException ex) {
                    Toast.makeText(playback.context, "Instala un navegador para abrir Spotify.", Toast.LENGTH_LONG).show();
                }
            }
            return true;
        }

        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            String path = uri.getPath();
            if (uri.toString().startsWith(HOME) && path != null && !path.contains("..")) {
                String file = path.equals("/") ? "index.html" : path.substring(1);
                String mime = file.endsWith(".bin") ? "application/octet-stream"
                    : file.endsWith(".js") ? "text/javascript" : file.endsWith(".ttf")
                    ? "font/ttf" : file.endsWith(".png") ? "image/png" : file.endsWith(".webp") ? "image/webp" : "text/html";
                try {
                    return new WebResourceResponse(mime, "UTF-8", 200, "OK", Collections.singletonMap(
                        "Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                        + "img-src 'self' data:; font-src 'self' data:; media-src blob:; frame-src 'none'; "
                        + "base-uri 'none'; form-action 'none'; connect-src 'self' blob: https://api.spotify.com https://dqueue.salguerosantiago.dev"),
                        playback.context.getAssets().open(file));
                } catch (IOException ignored) {}
            }
            if (!request.isForMainFrame() && "https".equals(uri.getScheme()) &&
                    ("api.spotify.com".equals(uri.getEncodedAuthority()) ||
                    ("dqueue.salguerosantiago.dev".equals(uri.getEncodedAuthority()) && path != null &&
                     (path.equals("/version.json") || path.matches("/api/mobile/(config|events|session|logout|research|changes|feelings|queue|library)"))))) {
                return null;
            }
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null, null);
        }
    }
}
