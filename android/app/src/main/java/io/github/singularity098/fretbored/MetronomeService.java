package io.github.singularity098.fretbored;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/**
 * Runs while the metronome plays, so Android keeps the app (and its WebView) going with the
 * screen off or another app in front: a media-playback foreground service with a notification
 * that has a Stop button, plus a CPU wake lock. It plays nothing itself — the page's Web Audio
 * does that.
 *
 * Stopped from the notification, it stays on standby (no wake lock) and the button becomes Start:
 * without the service Android would freeze or end the app in the background, and nothing would be
 * left to start. Standby ends with Close, by swiping the notification away (Android 14+; older
 * versions don't allow that) or by opening the app. Everything here runs on the main thread.
 */
public class MetronomeService extends Service {
    private static final String PKG = "io.github.singularity098.fretbored.";
    static final String ACTION_STOP = PKG + "STOP_METRONOME";
    static final String ACTION_START = PKG + "START_METRONOME";
    static final String ACTION_CLOSE = PKG + "CLOSE_METRONOME";
    private static final String CHANNEL = "metronome";
    private static final int ID = 1;

    /** Set by MainActivity: tell the page to stop / start the metronome. */
    static volatile Runnable onStopRequest, onStartRequest;

    private static MetronomeService instance;

    private PowerManager.WakeLock lock;
    private boolean standby = false;

    /** The page started the metronome. */
    static void playing(Context c) {
        // Already running (standby): only the notification changes. Starting a foreground service
        // again from the background could be refused.
        if (instance != null) instance.setPlaying();
        else c.startForegroundService(new Intent(c, MetronomeService.class));
    }

    /** The page stopped it. After the notification's Stop the service stays, on standby. */
    static void stopped(Context c) {
        if (instance == null || !instance.standby) c.stopService(new Intent(c, MetronomeService.class));
    }

    /** The app is in front again: its own Start button is there, so standby isn't needed. */
    static void appOpened(Context c) {
        if (instance != null && instance.standby) c.stopService(new Intent(c, MetronomeService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        lock = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "fretbored:metronome");
        lock.setReferenceCounted(false);
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Metronome", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("Shown while the metronome plays");
        ch.setShowBadge(false);
        getSystemService(NotificationManager.class).createNotificationChannel(ch);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        if (ACTION_STOP.equals(action)) {
            Runnable r = onStopRequest;
            if (r == null) {
                stopSelf();
            } else if (!standby) {
                standby = true;
                if (lock.isHeld()) lock.release();
                showNotification();
                r.run();
            }
        } else if (ACTION_START.equals(action)) {
            Runnable r = onStartRequest;
            if (r == null) {
                stopSelf();
            } else if (standby) {
                lock.acquire(10_000L); // until the page answers: playing() takes it for longer
                r.run();
            }
        } else if (ACTION_CLOSE.equals(action)) {
            // A late swipe or tap must not end a metronome that is playing again.
            if (standby) stopSelf();
        } else {
            Notification n = notification();
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(ID, n);
            }
            setPlaying();
        }
        return START_NOT_STICKY;
    }

    private void setPlaying() {
        lock.acquire(4 * 60 * 60 * 1000L); // a safety limit; stopping releases it
        if (!standby) return;
        standby = false;
        showNotification();
    }

    private void showNotification() {
        getSystemService(NotificationManager.class).notify(ID, notification());
    }

    private Notification notification() {
        PendingIntent open = PendingIntent.getActivity(this, 0,
                new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_metronome)
                .setContentTitle(standby ? "Metronome stopped" : "Metronome playing")
                .setContentText("Tap to open Fretbored")
                .setContentIntent(open)
                .addAction(standby ? action("Start", ACTION_START) : action("Stop", ACTION_STOP))
                .setOngoing(!standby)
                .setShowWhen(false)
                .setCategory(Notification.CATEGORY_SERVICE)
                .setVisibility(Notification.VISIBILITY_PUBLIC);
        if (standby) b.addAction(action("Close", ACTION_CLOSE)).setDeleteIntent(intentFor(ACTION_CLOSE));
        return b.build();
    }

    private Notification.Action action(String label, String action) {
        return new Notification.Action.Builder(Icon.createWithResource(this, R.drawable.ic_stat_metronome), label, intentFor(action)).build();
    }

    private PendingIntent intentFor(String action) {
        return PendingIntent.getService(this, 1, new Intent(this, MetronomeService.class).setAction(action), PendingIntent.FLAG_IMMUTABLE);
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        stopSelf(); // swiped away from recents: the page is gone, so is the metronome
    }

    @Override
    public void onDestroy() {
        instance = null;
        if (lock.isHeld()) lock.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
