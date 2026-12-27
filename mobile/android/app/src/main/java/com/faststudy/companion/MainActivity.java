package com.faststudy.companion;

import android.content.Intent;
import android.os.Bundle;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(CompanionPlugin.class);
        // Android ends the page's own process on a crash or for its memory, and by default the app with it.
        bridgeBuilder.addWebViewListener(new WebViewListener() {
            @Override
            public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
                // Without its launch intent, whose share would come up a second time.
                setIntent(new Intent(Intent.ACTION_MAIN));
                recreate();
                return true;
            }
        });
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // Back walks the page's history (an open summary is an entry), then leaves the app.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = getBridge() == null ? null : getBridge().getWebView();
                // By steps: goBack() skips an entry the page added before any touch, as the update offer's at launch.
                if (webView != null && webView.canGoBackOrForward(-1)) {
                    webView.goBackOrForward(-1);
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    setEnabled(true);
                }
            }
        });
    }
}
