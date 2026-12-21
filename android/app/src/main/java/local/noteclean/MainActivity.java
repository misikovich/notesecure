package local.noteclean;

/* NoteClean Android — MainActivity (WebView-оболочка).
 * Авторы: Zентриzт, misikovich · СЕРКЕТНЫЙ ДИПСИК API */

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.util.ArrayList;
import java.util.Locale;
/**
 * NoteClean — главная (и единственная) Activity.
 *
 * - FLAG_SECURE: запрет скриншотов/выноса содержимого в recents.
 * - WebView загружает локальные assets (file:///android_asset/...); из
 *   основного WebView сеть недоступна (только локальные ассеты).
 *   http/https-ссылки по явному выбору пользователя открывает отдельный
 *   overlay WebView без моста к данным (см. openInApp/closeInApp; 2.3 —
 *   порт из нашего 1.3.1).
 * - Мост файлового IO и Bluetooth — VaultBridge (@JavascriptInterface).
 */
public class MainActivity extends Activity {

    static final int REQ_BT_PERMISSIONS = 1001;
    static final int REQ_FILE_CHOOSER = 1002;

    private WebView web;
    /** debug-сборка: без FLAG_SECURE, чтобы снимать экран при проверке UI */
    private boolean devBuild;
    private FrameLayout root;
    /* Встроенный просмотрщик ссылок (http/https, 2.3): overlay WebView поверх
     * основного, ниже панели #inapp основного UI. Без JavascriptInterface. */
    private WebView browser;
    private VaultBridge bridge;
    private BlePeripheral ble;
    private BioAuth bio;
    private Runnable pendingBleStart;
    /* запрос: вставка фото с телефона — колбэк <input type="file"> из WebView.
     * Без onShowFileChooser WebView не открывает выбор файла вообще. */
    private ValueCallback<Uri[]> filePathCallback;

    /* Блокировка после сворачивания: интервал приходит из
     * настройки «Автоблокировка» (то же значение, что и для бездействия).
     * 0 — никогда не блокировать. По умолчанию 30 с. */
    private long bgLockMs = 30_000L;
    private final Handler bgLockHandler = new Handler(Looper.getMainLooper());
    private final Runnable bgLockRunnable = () -> {
        if (web != null) {
            web.evaluateJavascript(
                    "window.App&&App.vault&&App.lock(true);'1'", null);
        }
    };

    void setAutolockSec(int sec) {
        bgLockMs = sec <= 0 ? 0L : sec * 1000L;
        runOnUiThread(() -> {
            bgLockHandler.removeCallbacks(bgLockRunnable);
            if (bgLockMs > 0 && !isFinishing() && !hasWindowFocus()) {
                bgLockHandler.postDelayed(bgLockRunnable, bgLockMs);
            }
        });
    }

    BioAuth bio() { return bio; }

    /** Результат биометрии → JS (window.NC.bridge._bioResult).
     *  profileId — к какому профилю относится привязка. */
    void bioResult(String profileId, String kind, boolean ok, String password, String error) {
        if (web == null) return;
        try {
            org.json.JSONObject o = new org.json.JSONObject();
            o.put("kind", kind);
            o.put("ok", ok);
            if (profileId != null) o.put("profile", profileId);
            if (ok && password != null) o.put("password", password);
            if (!ok) o.put("error", error == null ? "не подтверждено" : error);
            web.evaluateJavascript(
                    "window.NC&&NC.bridge&&NC.bridge._bioResult(" + o.toString() + ")", null);
        } catch (Throwable ignored) { }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // запрет скриншотов и утечки содержимого в overview.
        // Debug-сборка (local.noteclean.debug) снимается для проверки UI в эмуляторе.
        devBuild = (getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        if (!devBuild) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);

        // Edge-to-edge: контент идёт под системные полосы (статус/навигация),
        // сами полосы прозрачны — чёрных полос сверху/снизу больше нет.
        // Отступы полос отдаются в CSS (--safe-*) и добавляются к макету.
        enableEdgeToEdge();

        bridge = new VaultBridge(this);
        ble = new BlePeripheral(this, this::pushBtEvent);
        bio = new BioAuth(this);

        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.nc_surface)); // фон окна темы, пока WebView не нарисовал страницу
        root = new FrameLayout(this);
        root.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);

        attachInsets(web);
        attachKeyboardFallback(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);          // localStorage для состояния UI
        s.setAllowFileAccess(true);            // доступ к file:///android_asset
        s.setAllowContentAccess(false);
        /* asset-страница не должна читать произвольные file:// */
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        /* никакого «форс-дарка» WebView — цвета как в Windows */
        try {
            if (Build.VERSION.SDK_INT >= 33) s.setAlgorithmicDarkeningAllowed(false);
            else if (Build.VERSION.SDK_INT >= 29) s.setForceDark(WebSettings.FORCE_DARK_OFF);
        } catch (Exception e) { /* прошивка без поддержки — остаётся системная тема */ }

        web.setWebViewClient(new WebViewClient() {
            /* Мост ncAndroid существует только для локальной asset-страницы.
             * http/https-ссылки (если клик не перехватил JS) открываем во
             * встроенном overlay-просмотрщике, остальные схемы — системе. */
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url != null && url.startsWith("file:///android_asset/")) return false;
                if (isHttpUrl(url)) {
                    openInApp(url.trim());
                    return true;
                }
                openExternal(url);
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                // insets могли прийти до загрузки документа — повторяем инъекцию
                if (safeTop >= 0) {
                    injectSafeArea(view, safeTop, safeRight, safeBottom, safeLeft);
                }
                if (kbPx >= 0) injectKeyboard(view, kbPx);
            }
        });
        /* Выбор файла в WebView — по accept поля ввода:
         *  - фото (#note-img-file, accept="image/*") → выбор изображений;
         *  - всё остальное (импорт vault.nce, файл-ключ) → файловый менеджер
         *    (все файлы, SAF, видны Загрузки/Документы), а не галерея.
         * SAF (ACTION_GET_CONTENT) не требует разрешений на память/камеру;
         * выбранный content:// Uri читает сам WebView. */
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view,
                                             ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (filePathCallback != null) {
                    try { filePathCallback.onReceiveValue(null); } catch (Exception ignored) { }
                    filePathCallback = null;
                }
                filePathCallback = callback;
                try {
                    String[] accept = params != null ? params.getAcceptTypes() : null;
                    boolean wantImage = false, wantAny = false, wantNce = false, wantSheet = false;
                    if (accept != null) {
                        for (String a : accept) {
                            if (a == null) continue;
                            String l = a.trim().toLowerCase(Locale.ROOT);
                            if (l.equals("image/*") || l.startsWith("image/")) wantImage = true;
                            if (l.contains("nce")) wantNce = true;
                            if (l.contains("spreadsheet") || l.contains("excel")
                                    || l.equals(".xlsx") || l.equals(".xlsm") || l.equals(".xls")
                                    || l.equals(".csv") || l.equals(".tsv")
                                    || l.equals("text/csv") || l.equals("text/tab-separated-values")) {
                                wantSheet = true;
                            }
                            if (l.equals("*/*") || l.equals("*") || l.endsWith("/*")
                                    || l.equals("application/octet-stream") || l.contains("nce")) wantAny = true;
                        }
                    }
                    /* без accept WebView просит «любой файл» — тоже файловый менеджер */
                    boolean openFiles = wantAny || !wantImage;
                    Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType(openFiles ? "*/*" : "image/*");
                    if (params != null && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    }
                    String chooserTitle = !openFiles ? "Выберите изображение"
                            : wantSheet ? "Выберите таблицу"
                            : wantNce ? "Выберите файл (vault.nce)"
                            : "Выберите файл";
                    startActivityForResult(Intent.createChooser(intent, chooserTitle),
                            REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    if (callback != null) {
                        try { callback.onReceiveValue(null); } catch (Exception ignored) { }
                    }
                    return false;
                }
            }
        });
        web.addJavascriptInterface(bridge, "ncAndroid");

        web.loadUrl("file:///android_asset/ui/index.html");
    }

    /* Результат выбора файла (фото или vault.nce/ключ) → в JS-колбэк WebView (отмена → null). */
    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE_CHOOSER) {
            ValueCallback<Uri[]> cb = filePathCallback;
            filePathCallback = null;
            if (cb == null) {
                super.onActivityResult(requestCode, resultCode, data);
                return;
            }
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null && clip.getItemCount() > 0) {
                    ArrayList<Uri> uris = new ArrayList<>();
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        Uri u = clip.getItemAt(i).getUri();
                        if (u != null) uris.add(u);
                    }
                    if (!uris.isEmpty()) result = uris.toArray(new Uri[0]);
                } else if (data.getData() != null) {
                    result = new Uri[]{data.getData()};
                }
            }
            try { cb.onReceiveValue(result); } catch (Exception ignored) { }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    /** Последние отступы полос (в пикселях) — для повторной инъекции после load. */
    private int safeTop = -1, safeRight, safeBottom, safeLeft;
    /** Высота экранной клавиатуры (px); -1 — ещё не измеряли. */
    private int kbPx = -1;

    /**
     * Edge-to-edge: прозрачные системные полосы (статус-бар и навигация).
     * API 30+ — setDecorFitsSystemWindows(false); ниже — legacy-флаги layout.
     */
    private void enableEdgeToEdge() {
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        // без белой подложки под кнопками навигации: панель вкладок UI
        // сама заходит под системную полосу (её высота — в --safe-bottom)
        if (Build.VERSION.SDK_INT >= 29) {
            getWindow().setNavigationBarContrastEnforced(false);
            getWindow().setStatusBarContrastEnforced(false);
        }
    }

    /** Отступы системных полос → CSS-переменные --safe-* в документе. */
    private void attachInsets(final WebView w) {
        w.setOnApplyWindowInsetsListener((v, insets) -> {
            int top, bottom, left, right;
            if (Build.VERSION.SDK_INT >= 30) {
                Insets i = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                top = i.top; bottom = i.bottom; left = i.left; right = i.right;
            } else {
                top = insets.getSystemWindowInsetTop();
                bottom = insets.getSystemWindowInsetBottom();
                left = insets.getSystemWindowInsetLeft();
                right = insets.getSystemWindowInsetRight();
            }
            injectSafeArea(w, top, right, bottom, left);
            if (Build.VERSION.SDK_INT >= 30) {
                injectKeyboard(w, insets.getInsets(WindowInsets.Type.ime()).bottom);
            }
            return insets;
        });
        w.requestApplyInsets();
    }

    /** API 26–29: IME-инсеты не приходят — измеряем по видимой области. */
    private void attachKeyboardFallback(final WebView w) {
        if (Build.VERSION.SDK_INT >= 30) return;
        final float d = getResources().getDisplayMetrics().density;
        w.getViewTreeObserver().addOnGlobalLayoutListener(() -> {
            Rect r = new Rect();
            w.getWindowVisibleDisplayFrame(r);
            int occ = w.getRootView().getHeight() - r.bottom;
            int kb = occ > 120 * d ? occ : 0;
            if (kb != kbPx) injectKeyboard(w, kb);
        });
    }

    /** Высота клавиатуры → CSS --kb и класс kb-open. */
    private void injectKeyboard(WebView w, int pxH) {
        if (w == null) return;
        int kbp = Math.max(0, pxH);
        kbPx = kbp;
        float d = getResources().getDisplayMetrics().density;
        String js = "(function(){var s=document.documentElement.style;"
                + "s.setProperty('--kb','" + px(kbp, d) + "px');"
                + "if(document.body)document.body.classList.toggle('kb-open'," + (kbp > 0) + ");})()";
        w.evaluateJavascript(js, null);
    }

    /** Пиксели полос → CSS-пиксели (плотность экрана) в переменные документа. */
    private void injectSafeArea(WebView w, int top, int right, int bottom, int left) {
        if (w == null) return;
        safeTop = top; safeRight = right; safeBottom = bottom; safeLeft = left;
        /* панель встроенного просмотрщика учитывает safe-top — сдвигаем overlay */
        updateInAppBounds();
        float d = getResources().getDisplayMetrics().density;
        String js = "(function(){var s=document.documentElement.style;"
                + "s.setProperty('--safe-top','" + px(top, d) + "px');"
                + "s.setProperty('--safe-right','" + px(right, d) + "px');"
                + "s.setProperty('--safe-bottom','" + px(bottom, d) + "px');"
                + "s.setProperty('--safe-left','" + px(left, d) + "px');})()";
        w.evaluateJavascript(js, null);
    }

    private static String px(int v, float density) {
        return String.format(Locale.US, "%.1f", v / density);
    }

    /** Вызов из Java в JS: события Bluetooth (фреймы/состояния/ошибки). */
    void pushBtEvent(String json) {        runOnUiThread(() -> {
            if (web != null) {
                web.evaluateJavascript(
                        "window.NC&&NC.bridge&&NC.bridge._btEvent(" + json + ")", null);
            }
        });
    }

    WebView webView() { return web; }
    BlePeripheral ble() { return ble; }

    /** Открыть внешнюю ссылку в системном приложении (браузер, почта). */
    void openExternal(String url) {
        if (url == null) return;
        runOnUiThread(() -> {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url.trim())));
            } catch (Exception e) { /* нет приложения для ссылки */ }
        });
    }

    /* ---------- встроенный просмотрщик ссылок (overlay WebView) ----------
     * Порт из нашего 1.3.1. Страница ссылки открывается в отдельном WebView
     * поверх основного, ниже панели #inapp (52 CSS-px + safe-top). У него НЕТ
     * JavascriptInterface и доступа к file:///android_asset, поэтому он не
     * может дотянуться до данных приложения. Внутри разрешены только http/https. */

    private static boolean isHttpUrl(String u) {
        if (u == null) return false;
        String l = u.trim().toLowerCase(Locale.ROOT);
        return l.startsWith("http://") || l.startsWith("https://");
    }

    private int inAppTopPx() {
        float d = getResources().getDisplayMetrics().density;
        return Math.round(52f * d) + Math.max(0, safeTop);
    }

    private void runInAppEvent(String json) {
        if (web == null) return;
        try {
            web.evaluateJavascript("window.NC&&NC.inapp&&NC.inapp._event(" + json + ")", null);
        } catch (Throwable ignored) { }
    }

    private void pushInAppUrl() {
        if (browser == null) return;
        String u = browser.getUrl();
        if (u == null) u = "";
        runInAppEvent("{\"t\":\"url\",\"url\":" + jsonString(u)
                + ",\"canBack\":" + browser.canGoBack() + "}");
    }

    private void updateInAppBounds() {
        if (browser == null) return;
        android.view.ViewGroup.LayoutParams lp = browser.getLayoutParams();
        if (lp instanceof FrameLayout.LayoutParams) {
            int top = inAppTopPx();
            if (((FrameLayout.LayoutParams) lp).topMargin != top) {
                ((FrameLayout.LayoutParams) lp).topMargin = top;
                browser.setLayoutParams(lp);
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    void openInApp(final String url) {
        runOnUiThread(() -> {
            try {
                if (!isHttpUrl(url)) {
                    runInAppEvent("{\"t\":\"error\"}");
                    return;
                }
                if (browser == null) {
                    WebView b = new WebView(this);
                    b.setBackgroundColor(getColor(R.color.nc_surface));
                    WebSettings s = b.getSettings();
                    s.setJavaScriptEnabled(true);
                    s.setDomStorageEnabled(true);
                    s.setAllowFileAccess(false);
                    s.setAllowContentAccess(false);
                    s.setAllowFileAccessFromFileURLs(false);
                    s.setAllowUniversalAccessFromFileURLs(false);
                    s.setJavaScriptCanOpenWindowsAutomatically(false);
                    s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
                    s.setSupportZoom(true);
                    s.setBuiltInZoomControls(true);
                    s.setDisplayZoomControls(false);
                    s.setMediaPlaybackRequiresUserGesture(true);
                    s.setCacheMode(WebSettings.LOAD_DEFAULT);
                    b.setWebViewClient(new WebViewClient() {
                        @Override
                        public boolean shouldOverrideUrlLoading(WebView view, String u) {
                            /* только http/https; mailto/intent и пр. не запускаем */
                            return !isHttpUrl(u);
                        }
                        @Override
                        public void onPageStarted(WebView view, String u, android.graphics.Bitmap favicon) {
                            super.onPageStarted(view, u, favicon);
                            if (u != null && isHttpUrl(u)) {
                                runInAppEvent("{\"t\":\"url\",\"url\":" + jsonString(u)
                                        + ",\"canBack\":" + view.canGoBack() + "}");
                            }
                        }
                        @Override
                        public void onPageFinished(WebView view, String u) {
                            super.onPageFinished(view, u);
                            pushInAppUrl();
                        }
                    });
                    b.setWebChromeClient(new WebChromeClient() {
                        @Override
                        public boolean onJsAlert(WebView view, String u, String message,
                                                 android.webkit.JsResult result) {
                            result.cancel();
                            return true;
                        }
                        @Override
                        public boolean onJsConfirm(WebView view, String u, String message,
                                                   android.webkit.JsResult result) {
                            result.cancel();
                            return true;
                        }
                    });
                    browser = b;
                }
                if (browser.getParent() == null) {
                    FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT);
                    lp.topMargin = inAppTopPx();
                    root.addView(browser, lp);
                } else {
                    updateInAppBounds();
                }
                browser.setVisibility(View.VISIBLE);
                browser.loadUrl(url.trim());
            } catch (Throwable e) {
                closeInAppView();
                runInAppEvent("{\"t\":\"error\"}");
            }
        });
    }

    private void closeInAppView() {
        if (browser != null) {
            try {
                if (browser.getParent() != null) root.removeView(browser);
                browser.stopLoading();
                browser.destroy();
            } catch (Throwable ignored) { }
            browser = null;
        }
    }

    void closeInApp() {
        runOnUiThread(() -> {
            closeInAppView();
            runInAppEvent("{\"t\":\"closed\"}");
        });
    }

    void inAppBack() {
        runOnUiThread(() -> {
            if (browser == null) return;
            if (browser.canGoBack()) {
                browser.goBack();
                pushInAppUrl();
            } else {
                closeInApp();
            }
        });
    }

    /** Старт периферии BLE из VaultBridge: при нехватке разрешений — запрос. */
    void startBleFromJs() {
        String[] need = BlePeripheral.missingPermissions(this);
        if (need.length > 0) {
            pendingBleStart = () -> deliverBleStart();
            requestPermissions(need, REQ_BT_PERMISSIONS);
        } else {
            deliverBleStart();
        }
    }

    private void deliverBleStart() {
        String result;
        try {
            result = ble.start();
        } catch (Exception e) {
            pushBtEvent("{\"t\":\"error\",\"msg\":" + jsonString(e.getMessage()) + "}");
            return;
        }
        // handle возвращается в JS немедленно; события придут через pushBtEvent
        bridge.onBleStarted(result);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_BT_PERMISSIONS) return;
        boolean all = grantResults.length > 0;
        for (int r : grantResults) if (r != PackageManager.PERMISSION_GRANTED) all = false;
        if (all && pendingBleStart != null) {
            pendingBleStart.run();
        } else {
            pushBtEvent("{\"t\":\"error\",\"msg\":\"Bluetooth: разрешение не выдано\"}");
            bridge.onBleStartDenied();
        }
        pendingBleStart = null;
    }

    static String jsonString(String s) {
        if (s == null) return "null";
        StringBuilder b = new StringBuilder("\"");
        for (char c : s.toCharArray()) {
            if (c == '"' || c == '\\') b.append('\\').append(c);
            else if (c < 0x20) b.append(String.format("\\u%04x", (int) c));
            else b.append(c);
        }
        return b.append('"').toString();
    }

    @Override
    public void onBackPressed() {
        /* встроенный просмотрщик ссылок — верхний слой: назад по истории
         * страницы, а если истории нет — закрываем просмотрщик */
        if (browser != null) {
            if (browser.canGoBack()) browser.goBack();
            else closeInApp();
            return;
        }
        /* сначала спрашиваем JS — открыта заметка/модалка/раздел?
         * Если да, UI сам закрывает верхний уровень; иначе — обычное поведение. */
        if (web == null) { super.onBackPressed(); return; }
        web.evaluateJavascript(
                "(function(){try{return !!(window.App&&App.handleBack&&App.handleBack());}catch(e){return false;}})()",
                value -> {
                    if ("true".equals(value)) return;
                    if (web.canGoBack()) web.goBack();
                    else MainActivity.super.onBackPressed();
                });
    }

    @Override
    protected void onPause() {
        super.onPause();
        // сохранение данных выполняет сам JS ( автосохранение + visibilitychange )
        if (web != null) {
            web.evaluateJavascript(
                    "window.App&&App.vault&&App.save(true);'1'", null);
        }
        // сворачивание → блокировка через значение настройки
        bgLockHandler.removeCallbacks(bgLockRunnable);
        if (bgLockMs > 0) bgLockHandler.postDelayed(bgLockRunnable, bgLockMs);
    }

    @Override
    protected void onResume() {
        super.onResume();
        bgLockHandler.removeCallbacks(bgLockRunnable);
    }

    /**
     * Разрешить/запретить скриншоты и запись экрана.
     * По умолчанию FLAG_SECURE установлен — контент нельзя снять и нельзя
     * увидеть в списке недавних приложений.
     */
    void setCaptureAllowed(boolean allow) {
        runOnUiThread(() -> {
            if (allow || devBuild) getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            else getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        });
    }

    /**
     * Светлая тема: тёмные значки статус-бара и навигации. bg (#rrggbb) —
     * фон окна и WebView, чтобы при повороте и запуске не мигал чужой цвет.
     */
    void setSystemBars(boolean light, String bg) {
        runOnUiThread(() -> {
            try {
                if (bg != null && bg.matches("#[0-9a-fA-F]{6}")) {
                    int c = Color.parseColor(bg);
                    if (web != null) web.setBackgroundColor(c);
                    getWindow().getDecorView().setBackgroundColor(c);
                }
                if (Build.VERSION.SDK_INT >= 30) {
                    android.view.WindowInsetsController ic = getWindow().getInsetsController();
                    if (ic != null) {
                        int mask = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                                | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                        ic.setSystemBarsAppearance(light ? mask : 0, mask);
                    }
                } else {
                    View d = getWindow().getDecorView();
                    int f = d.getSystemUiVisibility();
                    int mask = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                    d.setSystemUiVisibility(light ? (f | mask) : (f & ~mask));
                }
            } catch (Exception ignored) { }
        });
    }

    @Override
    protected void onDestroy() {
        bgLockHandler.removeCallbacks(bgLockRunnable);
        if (filePathCallback != null) {
            try { filePathCallback.onReceiveValue(null); } catch (Exception ignored) { }
            filePathCallback = null;
        }
        if (ble != null) ble.stop();
        closeInAppView();
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
