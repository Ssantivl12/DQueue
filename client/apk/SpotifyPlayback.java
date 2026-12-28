package dev.dqueue.app;

import android.app.Activity;
import android.content.Context;
import android.content.ContextWrapper;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import com.spotify.android.appremote.api.ConnectionParams;
import com.spotify.android.appremote.api.Connector;
import com.spotify.android.appremote.api.SpotifyAppRemote;
import com.spotify.android.appremote.api.error.AuthenticationFailedException;
import com.spotify.android.appremote.api.error.CouldNotFindSpotifyApp;
import com.spotify.android.appremote.api.error.NotLoggedInException;
import com.spotify.android.appremote.api.error.UserNotAuthorizedException;
import com.spotify.protocol.client.CallResult;
import com.spotify.protocol.types.Capabilities;
import com.spotify.protocol.types.Empty;
import org.json.JSONArray;
import org.json.JSONException;

public final class SpotifyPlayback {
    private final Activity activity;
    private final WebView page;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private Attempt active;

    SpotifyPlayback(Activity activity, WebView page) {
        this.activity = activity;
        this.page = page;
    }

    @JavascriptInterface public void play(String id, String clientId, String json) {
        if (id == null || !id.matches("[a-f0-9-]{36}")) return;
        if (clientId == null || !clientId.matches("[A-Za-z0-9]{32}") || json == null || json.length() > 2048) {
            ui.post(() -> reply(id, "failed"));
            return;
        }
        final String[] uris;
        try {
            JSONArray tracks = new JSONArray(json);
            if (tracks.length() == 0 || tracks.length() > 40) throw new JSONException("Track count");
            uris = new String[tracks.length()];
            for (int i = 0; i < uris.length; i++) {
                uris[i] = tracks.getString(i);
                if (!uris[i].matches("spotify:track:[A-Za-z0-9]{22}")) throw new JSONException("Track URI");
            }
        } catch (JSONException error) {
            ui.post(() -> reply(id, "failed"));
            return;
        }
        ui.post(() -> {
            if (activity.isDestroyed()) return;
            if (active != null || !activity.hasWindowFocus()) {
                reply(id, "failed");
                return;
            }
            if (!SpotifyAppRemote.isSpotifyInstalled(activity)) {
                reply(id, "install");
                return;
            }
            active = new Attempt(id, uris);
            ui.postDelayed(active.timeout, 60000);
            // Spotify's consent screen may be started by its bound service on this user action.
            Context context = new ConsentContext(activity.getApplicationContext());
            ConnectionParams params = new ConnectionParams.Builder(clientId)
                .setRedirectUri("dev.dqueue.app.spotify://callback")
                .showAuthView(true)
                .build();
            try {
                SpotifyAppRemote.connect(context, params, active);
            } catch (RuntimeException error) {
                active.fail(error);
            }
        });
    }

    @JavascriptInterface public void cancel(String id) {
        ui.post(() -> {
            if (active != null && active.id.equals(id)) active.finish(null);
        });
    }

    void close() {
        if (active != null) active.finish(null);
    }

    private void reply(String id, String status) {
        if (activity.isDestroyed()) return;
        page.evaluateJavascript("window.dispatchEvent(new CustomEvent('dqueue-spotify',{detail:{id:'"
            + id + "',status:'" + status + "'}}))", null);
    }

    private static final class ConsentContext extends ContextWrapper {
        ConsentContext(Context base) { super(base); }

        @Override public Context getApplicationContext() { return this; }

        @Override public boolean bindService(Intent intent, ServiceConnection service, int flags) {
            if (Build.VERSION.SDK_INT >= 34 && "com.spotify.music".equals(intent.getPackage())) {
                flags |= Context.BIND_ALLOW_ACTIVITY_STARTS;
            }
            return super.bindService(intent, service, flags);
        }
    }

    private final class Attempt implements Connector.ConnectionListener {
        final String id;
        final String[] uris;
        boolean started;
        final Runnable timeout = () -> finish(started ? "partial" : "timeout");
        SpotifyAppRemote remote;
        CallResult<?> pending;

        Attempt(String id, String[] uris) {
            this.id = id;
            this.uris = uris;
        }

        @Override public void onConnected(SpotifyAppRemote connection) {
            ui.post(() -> {
                if (active != this) {
                    SpotifyAppRemote.disconnect(connection);
                    return;
                }
                remote = connection;
                CallResult<Capabilities> capabilities = remote.getUserApi().getCapabilities();
                pending = capabilities;
                capabilities.setResultCallback(value -> ui.post(() -> {
                    if (active != this) return;
                    if (value.canPlayOnDemand) submit(0);
                    else finish("premium");
                })).setErrorCallback(this::onFailure);
            });
        }

        @Override public void onFailure(Throwable error) {
            ui.post(() -> fail(error));
        }

        void submit(int index) {
            if (index == uris.length) {
                finish("ok");
                return;
            }
            CallResult<Empty> command = index == 0 ? remote.getPlayerApi().play(uris[index])
                : remote.getPlayerApi().queue(uris[index]);
            pending = command;
            command.setResultCallback(result -> ui.post(() -> {
                if (active != this) return;
                started = true;
                submit(index + 1);
            })).setErrorCallback(this::onFailure);
        }

        void fail(Throwable error) {
            if (started) finish("partial");
            else if (error instanceof CouldNotFindSpotifyApp) finish("install");
            else if (error instanceof NotLoggedInException) finish("login");
            else if (error instanceof UserNotAuthorizedException) finish("authorize");
            else if (error instanceof AuthenticationFailedException) finish("registration");
            else finish("failed");
        }

        void finish(String status) {
            if (active != this) return;
            active = null;
            ui.removeCallbacks(timeout);
            if (pending != null) pending.cancel();
            if (remote != null) SpotifyAppRemote.disconnect(remote);
            if (status != null) reply(id, status);
        }
    }
}
