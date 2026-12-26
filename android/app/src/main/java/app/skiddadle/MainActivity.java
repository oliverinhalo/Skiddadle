package app.skiddadle;

import android.os.Bundle;
import android.os.SystemClock;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    /** Where to pick up after the page was stopped, and when that last happened. */
    private static String reopen;
    private static long stoppedAt = Long.MIN_VALUE / 2;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ShellPlugin.class);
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
    }
}
