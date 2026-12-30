package dev.dqueue.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Handler;
import android.os.IBinder;
import android.webkit.WebView;
import java.lang.ref.WeakReference;

public final class LocalPlayback extends Service {
    private static final String CHANNEL = "local-playback";
    private static WeakReference<WebView> host = new WeakReference<>(null);
    private static LocalPlayback service;
    private static String title = "", artist = "";
    private static boolean hasNext;
    private MainActivity.PlaybackPage retained;

    static boolean retain(MainActivity.PlaybackPage page) {
        if (service == null || !service.foreground || host.get()!=page.view) return false;
        service.retained = page;
        return true;
    }

    static boolean owns(MainActivity.PlaybackPage page) {
        return service != null && service.retained == page;
    }

    static MainActivity.PlaybackPage takePage() {
        if (service == null) return null;
        MainActivity.PlaybackPage page = service.retained;
        service.retained = null;
        return page;
    }
    private static boolean playing;
    private static long position, duration;
    private final Handler handler = new Handler();
    private MediaSession session;
    private boolean foreground, wasPlaying;
    private long lastPosition;
    private final Runnable idle = () -> {
        if (playing) return;
        WebView page = host.get();
        if (page != null) page.evaluateJavascript("window.dispatchEvent(new Event('dqueue-idle'))",null);
        stopSelf();
    };
    // WebView timers may be throttled while the screen is locked.
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            WebView page = host.get();
            if (page == null) return;
            if (!page.isShown() || page.getWindowVisibility()!=WebView.VISIBLE)
                page.evaluateJavascript("window.dispatchEvent(new Event('dqueue-tick'))",null);
            handler.postDelayed(this,5000);
        }
    };

    static void detach(Context context, WebView page) {
        if (host.get() != page) return;
        host.clear();
        playing = false;
        title = "";
        context.stopService(new Intent(context,LocalPlayback.class));
    }

    static void update(Context context, WebView page, String name, boolean active, long ms, long total, String by, boolean next) {
        if (name == null || name.isEmpty()) {
            detach(context,page);
            return;
        }
        host = new WeakReference<>(page);
        title = name;
        artist = by == null || by.isEmpty() ? "DQueue" : by;
        hasNext = next;
        position = Math.max(0,ms);
        duration = Math.max(0,total);
        playing = active;
        if (service != null) service.refresh();
        else if (active) {
            try { context.startForegroundService(new Intent(context,LocalPlayback.class)); }
            catch (IllegalStateException unavailable) { playing=false; }
        }
    }

    private void send(String action,long value) {
        WebView view = host.get();
        if (view != null) view.evaluateJavascript("window.dqueueMedia?.('"+action+"',"+value+")",null);
    }

    private final BroadcastReceiver noisy = new BroadcastReceiver() {
        @Override public void onReceive(Context context,Intent intent) {
            if (playing && AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction()))
                send("pause",0);
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        service = this;
        NotificationManager manager = getSystemService(NotificationManager.class);
        handler.postDelayed(tick,5000);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL,"Reproducción de DQueue",NotificationManager.IMPORTANCE_LOW));
        session = new MediaSession(this,"DQueue");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { send("play",0); }
            @Override public void onPause() { send("pause",0); }
            @Override public void onSkipToNext() { send("next",0); }
            @Override public void onSkipToPrevious() { send("previous",0); }
            @Override public void onSeekTo(long ms) { send("seek",ms); }
            @Override public void onStop() { send("pause",0); stopSelf(); }
        });
        IntentFilter filter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
        if (android.os.Build.VERSION.SDK_INT>=33) registerReceiver(noisy,filter,Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(noisy,filter);
    }

    private Notification.Action action(int icon,String text,String cmd) {
        Intent intent = new Intent(this,LocalPlayback.class).setAction(cmd);
        return new Notification.Action.Builder(icon,text,PendingIntent.getService(this,0,intent,PendingIntent.FLAG_IMMUTABLE)).build();
    }

    private void refresh() {
        if (playing || wasPlaying || !foreground || position!=lastPosition) {
            handler.removeCallbacks(idle);
            if (!playing) handler.postDelayed(idle,120000);
        }
        wasPlaying=playing;
        lastPosition=position;
        if (title.isEmpty() || host.get()==null) { stopSelf();return; }
        session.setMetadata(new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE,title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST,artist)
            .putLong(MediaMetadata.METADATA_KEY_DURATION,duration).build());
        session.setPlaybackState(new PlaybackState.Builder()
            .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
                | (hasNext ? PlaybackState.ACTION_SKIP_TO_NEXT : 0) | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                | (duration>0 ? PlaybackState.ACTION_SEEK_TO : 0))
            .setState(playing?PlaybackState.STATE_PLAYING:PlaybackState.STATE_PAUSED,position,playing?1f:0f).build());
        session.setActive(true);
        PendingIntent open = PendingIntent.getActivity(this,0,new Intent(this,MainActivity.class),PendingIntent.FLAG_IMMUTABLE);
        session.setSessionActivity(open);
        Notification.Builder builder = new Notification.Builder(this,CHANNEL)
            .setSmallIcon(android.R.drawable.ic_media_play).setContentTitle(title).setContentText(artist)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setOnlyAlertOnce(true).setContentIntent(open)
            .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(hasNext ? new int[]{0,1,2} : new int[]{0,1}))
            .addAction(action(android.R.drawable.ic_media_previous,"Anterior","previous"))
            .addAction(playing?action(android.R.drawable.ic_media_pause,"Pausar","pause"):action(android.R.drawable.ic_media_play,"Reproducir","play"));
        if (hasNext) builder.addAction(action(android.R.drawable.ic_media_next,"Siguiente","next"));
        Notification note = builder.build();
        if (playing || !foreground) {
            try { startForeground(42,note); foreground=true; }
            catch (IllegalStateException unavailable) { stopSelf();return; }
        } else getSystemService(NotificationManager.class).notify(42,note);
    }

    @Override public int onStartCommand(Intent intent,int flags,int id) {
        String cmd = intent==null ? null : intent.getAction();
        if ("play".equals(cmd) || "pause".equals(cmd) || "next".equals(cmd) || "previous".equals(cmd)) send(cmd,0);
        else refresh();
        return START_NOT_STICKY;
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onDestroy() {
        handler.removeCallbacks(idle);
        handler.removeCallbacks(tick);
        if (retained != null) {
            host.clear();
            retained.destroy();
            retained = null;
        }
        unregisterReceiver(noisy);
        session.release();
        stopForeground(STOP_FOREGROUND_REMOVE);
        service=null;
        super.onDestroy();
    }
}
