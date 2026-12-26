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
    private static String title = "";
    private static boolean playing;
    private static long position, duration;
    private final Handler handler = new Handler();
    private MediaSession session;
    private boolean foreground;
    private final Runnable idle = () -> { if (!playing) stopSelf(); };

    static void detach(Context context, WebView page) {
        if (host.get() != page) return;
        host.clear();
        playing = false;
        title = "";
        context.stopService(new Intent(context,LocalPlayback.class));
    }

    static void update(Context context, WebView page, String name, boolean active, long ms, long total) {
        if (name == null || name.isEmpty()) {
            detach(context,page);
            return;
        }
        host = new WeakReference<>(page);
        title = name;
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
        manager.createNotificationChannel(new NotificationChannel(CHANNEL,"Música local",NotificationManager.IMPORTANCE_LOW));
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
        handler.removeCallbacks(idle);
        if (title.isEmpty() || host.get()==null) { stopSelf();return; }
        session.setMetadata(new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE,title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST,"DQueue")
            .putLong(MediaMetadata.METADATA_KEY_DURATION,duration).build());
        session.setPlaybackState(new PlaybackState.Builder()
            .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
                | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SEEK_TO)
            .setState(playing?PlaybackState.STATE_PLAYING:PlaybackState.STATE_PAUSED,position,playing?1f:0f).build());
        session.setActive(true);
        PendingIntent open = PendingIntent.getActivity(this,0,new Intent(this,MainActivity.class),PendingIntent.FLAG_IMMUTABLE);
        session.setSessionActivity(open);
        Notification note = new Notification.Builder(this,CHANNEL)
            .setSmallIcon(android.R.drawable.ic_media_play).setContentTitle(title).setContentText("DQueue")
            .setVisibility(Notification.VISIBILITY_PRIVATE).setOnlyAlertOnce(true).setContentIntent(open)
            .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0,1,2))
            .addAction(action(android.R.drawable.ic_media_previous,"Anterior","previous"))
            .addAction(playing?action(android.R.drawable.ic_media_pause,"Pausar","pause"):action(android.R.drawable.ic_media_play,"Reproducir","play"))
            .addAction(action(android.R.drawable.ic_media_next,"Siguiente","next")).build();
        if (playing || !foreground) {
            try { startForeground(42,note); foreground=true; }
            catch (IllegalStateException unavailable) { stopSelf();return; }
        } else getSystemService(NotificationManager.class).notify(42,note);
        if (!playing) handler.postDelayed(idle,120000);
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
        unregisterReceiver(noisy);
        session.release();
        stopForeground(STOP_FOREGROUND_REMOVE);
        service=null;
        super.onDestroy();
    }
}
