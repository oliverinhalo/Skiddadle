package app.skiddadle;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.os.SystemClock;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.app.ActivityCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    /** Where to pick up after the page was stopped, and when that last happened. */
    private static String reopen;
    private static long stoppedAt = Long.MIN_VALUE / 2;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ShellPlugin.class);
        registerPlugin(LivePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        if (reopen != null) getBridge().getWebView().loadUrl(reopen);
        reopen = null;
        // Short of memory, Android may stop the part that shows the page, and the app would go down with it.
        // Open afresh instead, at the same game. Twice in a row means it is not going to work.
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                long now = SystemClock.elapsedRealtime();
                if (now - stoppedAt < 20_000) return false;
                stoppedAt = now;
                reopen = view.getUrl();
                recreate();
                return true;
            }
        });
        // Asking for a permission does not go through startActivityForResult below.
        ActivityCompat.setPermissionCompatDelegate(new ActivityCompat.PermissionCompatDelegate() {
            @Override
            public boolean requestPermissions(@NonNull Activity activity, @NonNull String[] permissions, int code) {
                stepOut();
                return false;
            }

            @Override
            public boolean onActivityResult(@NonNull Activity activity, int code, int result, @Nullable Intent data) {
                return false;
            }
        });
    }

    /** Everything this app opens comes through here: sharing, settings, the installer, links. */
    @Override
    public void startActivityForResult(@NonNull Intent intent, int code, @Nullable Bundle options) {
        stepOut();
        super.startActivityForResult(intent, code, options);
    }

    /** Going back out of a game is leaving too, so the map floats just as it does from Home. */
    @Override
    public boolean moveTaskToBack(boolean nonRoot) {
        LivePlugin live = live();
        return (live != null && live.shrink()) || super.moveTaskToBack(nonRoot);
    }

    private void stepOut() {
        LivePlugin live = live();
        if (live != null) live.stepOut();
    }

    @Nullable
    private LivePlugin live() {
        PluginHandle handle = getBridge() == null ? null : getBridge().getPlugin("Live");
        return handle == null ? null : (LivePlugin) handle.getInstance();
    }
}
