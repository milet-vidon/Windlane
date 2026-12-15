package app.windlane.mobile;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.WindowInsets;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.util.Collections;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** One app window, backed by a loopback server running in this process. */
public final class MainActivity extends Activity {
    private static final int TANGERINE = 0xffe54812;
    private static final int GOLD = 0xffffeb92;
    private static final Pattern SESSION = Pattern.compile(
            "(http://127[.]0[.]0[.]1:([1-9][0-9]{0,4})/)\n([a-fA-F0-9]{64})");
    private static native String nativeStart(String directory);

    private FrameLayout container;
    private WebView browser;
    private int generation;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        container = new FrameLayout(this);
        container.setBackgroundColor(TANGERINE);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            container.setOnApplyWindowInsetsListener((view, insets) -> {
                int masks = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()
                        | WindowInsets.Type.ime();
                Insets edges = insets.getInsets(masks);
                view.setPadding(edges.left, edges.top, edges.right, edges.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::back);
        }
        setContentView(container);
        start();
    }

    private void start() {
        int attempt = ++generation;
        releaseBrowser();
        status("正在打开逐风…", false);
        new Thread(() -> {
            String session = connect();
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed() || generation != attempt) return;
                Matcher result = SESSION.matcher(session == null ? "" : session);
                if (!result.matches() || Integer.parseInt(result.group(2)) > 65535) {
                    status("本机服务启动失败，请重试。", true);
                    return;
                }
                try {
                    open(result.group(1), result.group(3));
                } catch (RuntimeException | LinkageError error) {
                    releaseBrowser();
                    status("无法打开页面。请检查系统 WebView 是否已安装并启用。", true);
                }
            });
        }, "windlane-start").start();
    }

    private String connect() {
        try {
            System.loadLibrary("windlane");
            File base = getNoBackupFilesDir();
            if (base == null) return null;
            File data = new File(base, "profile");
            if (!data.mkdirs() && !data.isDirectory()) return null;
            return nativeStart(data.getAbsolutePath());
        } catch (LinkageError | RuntimeException error) {
            // Native startup details may include installation paths. Never log the session.
            return null;
        }
    }

    private void status(String text, boolean retry) {
        container.removeAllViews();
        LinearLayout panel = new LinearLayout(this);
        panel.setGravity(Gravity.CENTER);
        panel.setOrientation(LinearLayout.VERTICAL);
        TextView message = new TextView(this);
        message.setTextColor(Color.WHITE);
        message.setTextSize(17);
        message.setGravity(Gravity.CENTER);
        message.setPadding(48, 32, 48, 32);
        message.setText(text);
        panel.addView(message);
        if (retry) {
            Button button = new Button(this);
            button.setText("重新打开");
            button.setTextColor(0xff432007);
            button.setBackgroundColor(GOLD);
            button.setOnClickListener(view -> start());
            panel.addView(button);
        }
        container.addView(panel);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void open(String address, String token) {
        WebView.setWebContentsDebuggingEnabled(false);
        WebView web = new WebView(this);
        browser = web;
        web.setSaveEnabled(false);
        web.setBackgroundColor(TANGERINE);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setUseWideViewPort(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setGeolocationEnabled(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setDownloadListener((url, agent, disposition, type, length) -> {});
        web.setWebViewClient(new LocalClient(Uri.parse(address).getEncodedAuthority()));
        // The standard Chrome client displays alert, confirm and prompt without a JS bridge.
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage message) { return true; }
        });
        container.removeAllViews();
        container.addView(web);
        web.loadUrl(address, Collections.singletonMap("X-Pace-Token", token));
    }

    private final class LocalClient extends WebViewClient {
        private final String authority;
        LocalClient(String authority) { this.authority = authority; }

        private boolean local(Uri uri) {
            return "http".equals(uri.getScheme()) && authority.equals(uri.getEncodedAuthority());
        }

        private boolean home(Uri uri) {
            return local(uri) && "/".equals(uri.getEncodedPath()) && uri.getQuery() == null;
        }

        @Override public boolean shouldOverrideUrlLoading(WebView web, WebResourceRequest request) {
            return !request.isForMainFrame() || !home(request.getUrl());
        }

        @Override public WebResourceResponse shouldInterceptRequest(WebView web,
                                                                     WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (request.isForMainFrame() ? home(uri) : local(uri)) return null;
            String host = uri.getEncodedAuthority();
            // External subresources are limited to the eight HTTPS hosts used for map tiles.
            if (!request.isForMainFrame() && "GET".equals(request.getMethod())
                    && "https".equals(uri.getScheme()) && host != null
                    && host.matches("web(rd|st)0[1-4][.]is[.]autonavi[.]com")
                    && "/appmaptile".equals(uri.getEncodedPath())
                    && request.getRequestHeaders().keySet().stream()
                              .noneMatch("X-Pace-Token"::equalsIgnoreCase)) {
                return null;
            }
            return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden",
                    Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
        }

        @Override public void onReceivedError(WebView web, WebResourceRequest request,
                                              WebResourceError error) {
            if (request.isForMainFrame()) unavailable(web);
        }

        @Override public void onReceivedHttpError(WebView web, WebResourceRequest request,
                                                  WebResourceResponse response) {
            if (request.isForMainFrame()) unavailable(web);
        }

        @Override public boolean onRenderProcessGone(WebView web, RenderProcessGoneDetail detail) {
            unavailable(web);
            return true;
        }
    }

    private void unavailable(WebView web) {
        if (web != browser) return;
        releaseBrowser();
        status("页面暂时不可用，请重试。", true);
    }

    private void releaseBrowser() {
        if (browser == null) return;
        WebView old = browser;
        browser = null;
        container.removeView(old);
        old.destroy();
    }

    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() { back(); }

    private void back() {
        WebView web = browser;
        if (web == null) {
            finish();
            return;
        }
        // Let the local UI close dialogs or the expanded map before hiding the task.
        web.evaluateJavascript("(() => {"
                + "const d=document.querySelector('dialog[open]');"
                + "if(d){d.close();return true;}"
                + "if(document.querySelector('#atlasCard.expanded')){"
                + "document.getElementById('expandMap').click();return true;}"
                + "if(document.querySelector('[data-workspace=records][aria-pressed=true]')){"
                + "document.querySelector('[data-workspace=plan]').click();return true;}"
                + "return false;})()", consumed -> {
            if (browser == web && !"true".equals(consumed)) moveTaskToBack(true);
        });
    }

    @Override protected void onPause() {
        if (browser != null) browser.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        if (browser != null) browser.onResume();
    }

    @Override protected void onDestroy() {
        ++generation;
        releaseBrowser();
        super.onDestroy();
    }
}
