package app.skiddadle;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * What the website cannot do for itself: put a newer version of this app in place, buzz in a pattern, and talk.
 *
 * The website decides when to update. Android decides whether to allow it: an update is refused unless
 * it is this same app, signed with the same key, and newer. An app sold on Google Play may not update
 * itself, so take this and REQUEST_INSTALL_PACKAGES out before ever putting it there.
 */
@CapacitorPlugin(name = "Shell")
public class ShellPlugin extends Plugin {

    private static final String RESULT = "app.skiddadle.INSTALL_RESULT";
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private volatile PluginCall installing;
    private TextToSpeech voice;
    private boolean voiceReady;
    private String waiting;
    /** The newest line asked for, and the newest one that has begun. */
    private int asked;
    private final AtomicInteger begun = new AtomicInteger();

    private final BroadcastReceiver results = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            installResult(intent);
        }
    };

    @Override
    public void load() {
        ContextCompat.registerReceiver(getContext(), results, new IntentFilter(RESULT), ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override
    protected void handleOnDestroy() {
        getContext().unregisterReceiver(results);
        work.shutdownNow();
        if (voice != null) voice.shutdown();
    }

    @PluginMethod
    public void about(PluginCall call) {
        try {
            JSObject about = new JSObject();
            about.put("version", ownVersion());
            about.put("shell", shellId());
            about.put("allowed", allowed());
            // From Android 12, an app that may install apps can replace itself without asking each time.
            about.put("quiet", allowed() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S);
            call.resolve(about);
        } catch (Exception e) {
            call.reject("Could not read the app version.", e);
        }
    }

    /** Opens the settings page where the person allows this app to install its own updates. */
    @PluginMethod
    public void allow(PluginCall call) {
        Intent page = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
        startActivityForResult(call, page, "allowAnswered");
    }

    @ActivityCallback
    private void allowAnswered(PluginCall call, ActivityResult result) {
        if (call != null) call.resolve(new JSObject().put("allowed", allowed()));
    }

    /** Fetches a version ready for `install`. Does nothing if it is already here. */
    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url", "");
        Integer version = call.getInt("version");
        if (version == null || !url.startsWith("https://")) {
            call.reject("Needs a version and a secure address.");
            return;
        }
        work.execute(() -> {
            File file = update(version);
            try {
                if (!file.exists()) {
                    clearUpdates();
                    fetch(url, file);
                }
                call.resolve();
            } catch (Exception e) {
                call.reject("The download did not finish.", e);
            }
        });
    }

    /** Puts a downloaded version in place. If it works, Android closes the app, so this never answers. */
    @PluginMethod
    public void install(PluginCall call) {
        // The website never asks during a game. If it ever did, this would end the game for this player.
        if (LivePlugin.playing) {
            call.reject("A game is on.", "PLAYING");
            return;
        }
        Integer version = call.getInt("version");
        work.execute(() -> {
            File file = version == null ? null : update(version);
            if (file == null || !file.exists()) {
                call.reject("Nothing has been downloaded.");
                return;
            }
            PackageInstaller installer = getContext().getPackageManager().getPackageInstaller();
            int id = -1;
            try {
                PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                // Never anything but this app, whatever the file turns out to be.
                params.setAppPackageName(getContext().getPackageName());
                params.setSize(file.length());
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
                }
                id = installer.createSession(params);
                try (PackageInstaller.Session session = installer.openSession(id)) {
                    try (InputStream in = new FileInputStream(file); OutputStream out = session.openWrite("base.apk", 0, file.length())) {
                        copy(in, out, null, 0);
                        session.fsync(out);
                    }
                    installing = call;
                    session.commit(resultIntent(id).getIntentSender());
                }
            } catch (Exception e) {
                if (id != -1) installer.abandonSession(id);
                call.reject("The update could not be installed.", e);
            }
        });
    }

    private PendingIntent resultIntent(int id) {
        // The system fills in the outcome, so this one has to be mutable. It can only reach this app.
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0);
        Intent intent = new Intent(RESULT).setPackage(getContext().getPackageName());
        return PendingIntent.getBroadcast(getContext(), id, intent, flags);
    }

    @SuppressWarnings("deprecation")
    private void installResult(Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent ask = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (ask != null && getActivity() != null) getActivity().startActivity(ask);
            return;
        }
        if (status == PackageInstaller.STATUS_SUCCESS) return;
        // A file Android turned down once will be turned down again.
        if (status != PackageInstaller.STATUS_FAILURE_ABORTED) clearUpdates();
        PluginCall call = installing;
        installing = null;
        if (call != null) {
            call.reject(
                "Android did not install the update.",
                status == PackageInstaller.STATUS_FAILURE_ABORTED ? "CANCELLED" : "REFUSED",
                new Exception(intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE))
            );
        }
    }

    /** Milliseconds on, off, on, and so on. Works from a pocket, which a web page's own buzz does not. */
    @PluginMethod
    public void buzz(PluginCall call) {
        JSArray pattern = call.getArray("pattern", new JSArray());
        long[] timings = new long[pattern.length() + 1];
        for (int i = 0; i < pattern.length(); i++) timings[i + 1] = Math.max(0, Math.min(1000, pattern.optLong(i)));
        Vibrator vibrator = ContextCompat.getSystemService(getContext(), Vibrator.class);
        if (vibrator != null && timings.length > 1) {
            AudioAttributes use = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build();
            vibrator.vibrate(VibrationEffect.createWaveform(timings, -1), use);
        }
        call.resolve();
    }

    /** Reads a line out loud. `now` cuts off the one before, and no text means stop. */
    @PluginMethod
    public void speak(PluginCall call) {
        String text = call.getString("text", "");
        boolean now = Boolean.TRUE.equals(call.getBoolean("now", false));
        getBridge().executeOnMainThread(() -> {
            if (voice != null && voiceReady) say(text, now);
            else waiting = text;
            // Starting the voice takes a moment, so it waits until it is first needed.
            if (voice == null && !text.isEmpty()) voice = new TextToSpeech(getContext(), this::voiceStarted);
            call.resolve();
        });
    }

    private void voiceStarted(int status) {
        getBridge().executeOnMainThread(() -> {
            if (status != TextToSpeech.SUCCESS || voice == null) return;
            voice.setLanguage(Locale.getDefault().getLanguage().equals("en") ? Locale.getDefault() : Locale.UK);
            voice.setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            );
            voice.setOnUtteranceProgressListener(
                new UtteranceProgressListener() {
                    @Override
                    public void onStart(String line) {
                        begun.set(Integer.parseInt(line));
                    }

                    @Override
                    public void onDone(String line) {}

                    @Override
                    public void onError(String line) {
                        begun.set(Integer.parseInt(line));
                    }
                }
            );
            voiceReady = true;
            if (waiting != null) say(waiting, true);
            waiting = null;
        });
    }

    private void say(String text, boolean now) {
        if (text.isEmpty()) {
            voice.stop();
            begun.set(asked);
            return;
        }
        // With a line already waiting, this one would be old news by the time it was read.
        if (!now && asked > begun.get()) return;
        asked++;
        voice.speak(text, now ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD, null, String.valueOf(asked));
    }

    private boolean allowed() {
        return getContext().getPackageManager().canRequestPackageInstalls();
    }

    private int ownVersion() throws PackageManager.NameNotFoundException {
        return getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).versionCode;
    }

    /** Written by scripts/sync.mjs. Changes only when the app itself does, not with every new website. */
    private String shellId() {
        try (InputStream in = getContext().getAssets().open("public/shell.txt")) {
            byte[] text = new byte[64];
            int n = in.read(text);
            return n < 1 ? "" : new String(text, 0, n, StandardCharsets.UTF_8).trim();
        } catch (IOException e) {
            return "";
        }
    }

    private File update(int version) {
        return new File(getContext().getCacheDir(), "update-" + version + ".apk");
    }

    private void clearUpdates() {
        File[] old = getContext().getCacheDir().listFiles((dir, name) -> name.startsWith("update-"));
        if (old != null) for (File f : old) f.delete();
    }

    private void fetch(String address, File file) throws IOException {
        HttpURLConnection http = (HttpURLConnection) new URL(address).openConnection();
        http.setConnectTimeout(15_000);
        http.setReadTimeout(30_000);
        File part = new File(file.getPath() + ".part");
        try {
            if (http.getResponseCode() != 200) throw new IOException("The server answered " + http.getResponseCode());
            long size = http.getContentLengthLong();
            try (InputStream in = http.getInputStream(); OutputStream out = new FileOutputStream(part)) {
                long got = copy(in, out, "progress", size);
                if (size > 0 && got != size) throw new IOException("Got " + got + " of " + size + " bytes");
            }
            if (!part.renameTo(file)) throw new IOException("Could not keep the file");
        } finally {
            http.disconnect();
            part.delete();
        }
    }

    private long copy(InputStream in, OutputStream out, String event, long size) throws IOException {
        byte[] some = new byte[64 * 1024];
        long done = 0;
        int told = -1;
        for (int n; (n = in.read(some)) != -1; ) {
            out.write(some, 0, n);
            done += n;
            int percent = size > 0 ? (int) ((done * 100) / size) : 0;
            if (event != null && percent != told) {
                told = percent;
                notifyListeners(event, new JSObject().put("percent", percent));
            }
        }
        return done;
    }
}
