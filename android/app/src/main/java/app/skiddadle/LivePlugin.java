package app.skiddadle;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.PictureInPictureParams;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Rect;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;
import android.text.format.DateFormat;
import android.util.Rational;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebSettings;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Date;

/**
 * The game while the app is not in front: a notification that counts down on the lock screen and in the status
 * bar, and a small floating map when the app is left. The website decides what they say. See live.ts.
 */
@CapacitorPlugin(name = "Live")
public class LivePlugin extends Plugin {

    /**
     * The number the background-location plugin gives its own notification. Android asks for that one, so that
     * nobody is followed without knowing. Using its number puts the game in its place, so there is only ever one,
     * and it goes when the app does. A test checks that the plugin still uses this number.
     */
    private static final int SLOT = 28351;
    private static final String CHANNEL = "game";
    /** What version 1.0.6 used. It was of low importance, and an app can never raise that. */
    private static final String OLD_CHANNEL = "live";
    private static final String DISMISSED = "app.skiddadle.LIVE_DISMISSED";

    /** Without the location service, a notification outlives the app. So it lasts this long, and is renewed. */
    private static final long LASTS = 3 * 60_000;
    private static final long RENEW = 30_000;
    /** Something always happens when a clock runs out. If nothing has by now, the page has stopped. */
    private static final long LATE = 5 * 60_000;

    private static final int WIDE = 3, TALL = 4;

    /** Whether there is a game on, for ShellPlugin. */
    static volatile boolean playing;

    private final Handler main = new Handler(Looper.getMainLooper());
    private NotificationManager notifications;
    private JSObject view;
    private long postedAt;
    private boolean dismissed;
    /** Whether the website wants a floating map, and whether this app is opening something of its own just now. */
    private boolean floats;
    private boolean steppingOut;
    private boolean mini;
    private int textZoom = 100;
    private boolean wasAwake;

    private final BroadcastReceiver dismissals = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            // Swiped away, so it stays away until the next game. Running out of time looks the same, but is not.
            if (SystemClock.elapsedRealtime() - postedAt < LASTS) dismissed = true;
        }
    };

    @Override
    public void load() {
        notifications = ContextCompat.getSystemService(getContext(), NotificationManager.class);
        // Anything still here is from before the app was closed.
        notifications.cancel(SLOT);
        notifications.deleteNotificationChannel(OLD_CHANNEL);
        // It is there to be looked at, and never makes a sound. Newer phones keep anything of low importance off
        // the lock screen, so it is of normal importance with the sound and the buzz taken out.
        NotificationChannel channel = new NotificationChannel(CHANNEL, "Live game", NotificationManager.IMPORTANCE_DEFAULT);
        channel.setSound(null, null);
        channel.enableVibration(false);
        channel.setDescription("The clock and the nearest player, on the lock screen and in the status bar.");
        channel.setShowBadge(false);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        notifications.createNotificationChannel(channel);
        ContextCompat.registerReceiver(getContext(), dismissals, new IntentFilter(DISMISSED), ContextCompat.RECEIVER_NOT_EXPORTED);

        getActivity().addOnUserLeaveHintListener(this::left);
        getActivity().addOnPictureInPictureModeChangedListener((info) -> shrunk(info.isInPictureInPictureMode()));
    }

    @Override
    protected void handleOnDestroy() {
        getContext().unregisterReceiver(dismissals);
        clear();
    }

    // ---- the notification ----------------------------------------------------------------

    @PluginMethod
    public void show(PluginCall call) {
        main.post(() -> {
            view = call.getData();
            playing = true;
            renew.run();
            call.resolve();
        });
    }

    @PluginMethod
    public void end(PluginCall call) {
        main.post(() -> {
            clear();
            call.resolve();
        });
    }

    private final Runnable renew = new Runnable() {
        @Override
        public void run() {
            main.removeCallbacks(this);
            if (view == null) return;
            if (view.optLong("pausedAt") == 0 && System.currentTimeMillis() > view.optLong("endsAt") + LATE) {
                clear();
                return;
            }
            if (!dismissed) {
                postedAt = SystemClock.elapsedRealtime();
                notifications.notify(SLOT, build());
            }
            main.postDelayed(this, RENEW);
        }
    };

    private void clear() {
        main.removeCallbacks(renew);
        boolean shown = view != null;
        view = null;
        playing = dismissed = false;
        if (!shown) return;
        notifications.cancel(SLOT);
        // Android will not let go of it while the location service runs, so then it has to say something true.
        for (StatusBarNotification n : notifications.getActiveNotifications()) {
            if (n.getId() == SLOT && (n.getNotification().flags & Notification.FLAG_FOREGROUND_SERVICE) != 0) {
                notifications.notify(
                    SLOT,
                    start("Skiddadle is open", "No game is running, so your location is not being shared.").setShowWhen(false).build()
                );
            }
        }
    }

    private NotificationCompat.Builder start(String title, String text) {
        Intent open = getContext().getPackageManager().getLaunchIntentForPackage(getContext().getPackageName());
        Intent gone = new Intent(DISMISSED).setPackage(getContext().getPackageName());
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        return new NotificationCompat.Builder(getContext(), CHANNEL)
            .setSmallIcon(R.drawable.ic_game)
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(PendingIntent.getActivity(getContext(), SLOT, open, flags))
            .setDeleteIntent(PendingIntent.getBroadcast(getContext(), SLOT, gone, flags))
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setTimeoutAfter(LASTS);
    }

    private Notification build() {
        long now = System.currentTimeMillis();
        long startedAt = view.optLong("startedAt"), endsAt = view.optLong("endsAt"), pingAt = view.optLong("pingAt"), pausedAt = view.optLong("pausedAt");
        boolean paused = pausedAt > 0;
        String detail = view.optString("detail");
        int colour = colour();

        NotificationCompat.Builder n = start(view.optString("title"), detail).setColor(colour);
        // It is what the phone counts for itself, so the seconds are right even when the page is asleep.
        boolean counting = !paused && endsAt > now;
        n.setWhen(endsAt).setShowWhen(counting).setUsesChronometer(counting).setChronometerCountDown(true);
        n.setSubText(paused ? "Paused with " + clock(endsAt - pausedAt) + " left" : view.optString("clock"));
        if (paused) n.setShortCriticalText("Paused");

        // Folded up, the two lines run on, so the first needs its full stop.
        String more = !paused && pingAt > now ? detail + ".\nNext ping at " + DateFormat.getTimeFormat(getContext()).format(new Date(pingAt)) : detail;
        int length = (int) (endsAt - startedAt);
        if (Build.VERSION.SDK_INT >= 36 && startedAt > 0 && length > 0) {
            // A bar for the whole game, with a mark where the next ping falls.
            NotificationCompat.ProgressStyle bar = new NotificationCompat.ProgressStyle()
                .addProgressSegment(new NotificationCompat.ProgressStyle.Segment(length).setColor(colour))
                .setProgress((int) Math.max(0, Math.min(length, (paused ? pausedAt : now) - startedAt)));
            if (pingAt > startedAt && pingAt < endsAt) {
                bar.addProgressPoint(new NotificationCompat.ProgressStyle.Point((int) (pingAt - startedAt)).setColor(0xFFFFD23F));
            }
            n.setStyle(bar).setContentText(more);
        } else {
            n.setStyle(new NotificationCompat.BigTextStyle().bigText(more));
        }
        // From Android 16 this keeps it at the top, and puts the clock beside the time.
        return n.setRequestPromotedOngoing(true).build();
    }

    private int colour() {
        if (view.optBoolean("urgent")) return 0xFFC4007A;
        String side = view.optString("side");
        return "hunter".equals(side) ? 0xFFFF5A1F : "runner".equals(side) ? 0xFF111111 : 0xFF666666;
    }

    private static String clock(long ms) {
        return android.text.format.DateUtils.formatElapsedTime(Math.max(0, (ms + 999) / 1000));
    }

    // ---- the floating map ----------------------------------------------------------------

    @PluginMethod
    public void floating(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on"));
        main.post(() -> {
            floats = on && getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
            offer();
            // A page that has only just opened may be in the small window already.
            tell();
            call.resolve();
        });
    }

    /** From Android 12, it shrinks by itself when the person goes home, if it has said so beforehand. */
    private void offer() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) getActivity().setPictureInPictureParams(shape());
    }

    private PictureInPictureParams shape() {
        PictureInPictureParams.Builder shape = new PictureInPictureParams.Builder().setAspectRatio(new Rational(WIDE, TALL));
        // The middle of the map is what the small window will show, so shrink towards that.
        View page = getBridge().getWebView();
        int wide = page.getWidth(), tall = page.getHeight(), part = wide * TALL / WIDE;
        if (!mini && wide > 0 && part < tall) shape.setSourceRectHint(new Rect(0, (tall - part) / 2, wide, (tall + part) / 2));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) shape.setAutoEnterEnabled(floats && !steppingOut).setSeamlessResizeEnabled(false);
        return shape.build();
    }

    /** Called when the person goes home or to another app, and also when this app opens a screen of its own. */
    private void left() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S && !steppingOut) shrink();
    }

    /** Shrinks to the floating map now, if it is wanted and allowed. */
    boolean shrink() {
        Activity activity = getActivity();
        if (!floats || activity.isInPictureInPictureMode()) return false;
        try {
            return activity.enterPictureInPictureMode(shape());
        } catch (IllegalStateException e) {
            return false; // Some phones do not have it, whatever they say.
        }
    }

    /** This app is about to open something: sharing, a permission, the installer. That is not leaving the game. */
    void stepOut() {
        steppingOut = true;
        offer();
    }

    @Override
    protected void handleOnResume() {
        steppingOut = false;
        offer();
    }

    private void shrunk(boolean on) {
        if (mini == on) return;
        mini = on;
        // Large text is for reading at full size. In here it would leave no room for the map.
        WebSettings page = getBridge().getWebView().getSettings();
        if (on) textZoom = page.getTextZoom();
        page.setTextZoom(on ? 100 : textZoom);
        // Beside another app, the screen may go off when that app would let it.
        Window window = getActivity().getWindow();
        if (on) wasAwake = (window.getAttributes().flags & WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) != 0;
        if (on) window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else if (wasAwake) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        tell();
    }

    private void tell() {
        notifyListeners("mini", new JSObject().put("on", mini));
    }
}
