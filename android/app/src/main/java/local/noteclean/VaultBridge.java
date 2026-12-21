package local.noteclean;

import android.util.Base64;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;

/**
 * Мост файлового IO для JavaScript (window.ncAndroid).
 * Файлы лежат в getFilesDir()/profiles (внутреннее хранилище приложения,
 * шифрование содержимого выполняется на стороне JS — AES-256-GCM).
 * Запись атомарная: tmp + rename (безопасно при обрыве питания).
 */
public class VaultBridge {

    private final MainActivity activity;
    private BleHandle handle;

    public VaultBridge(MainActivity activity) {
        this.activity = activity;
    }

    private File dir() {
        // Профили живут в отдельной папке getFilesDir()/profiles (только они).
        // Миграция со старой папки files/ — один раз, rename атомарен.
        File d = new File(activity.getFilesDir(), "profiles");
        File legacy = new File(activity.getFilesDir(), "files");
        if (!d.exists() && legacy.exists()) {
            //noinspection ResultOfMethodCallIgnored
            legacy.renameTo(d);
        }
        if (!d.exists()) {
            //noinspection ResultOfMethodCallIgnored
            d.mkdirs();
        }
        return d;
    }

    private static String safe(String name) {
        if (name == null || name.isEmpty() || name.contains("..")
                || name.matches(".*[\\\\/:*?\"<>|].*")) {
            throw new IllegalArgumentException("Недопустимое имя файла");
        }
        return name;
    }

    /* ---------- вызовы из JS ---------- */

    @android.webkit.JavascriptInterface
    public String read(String name) {
        try {
            File f = new File(dir(), safe(name));
            if (!f.exists()) return null;
            return Base64.encodeToString(readAll(f), Base64.NO_WRAP);
        } catch (Exception e) {
            return null;
        }
    }

    @android.webkit.JavascriptInterface
    public void write(String name, String b64) {
        try {
            String n = safe(name);
            byte[] data = Base64.decode(b64, Base64.DEFAULT);
            File target = new File(dir(), n);
            File tmp = new File(dir(), n + ".tmp-" + System.currentTimeMillis());
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(data);
                out.getFD().sync(); // фолбэк на диск до переименования
            }
            if (!tmp.renameTo(target)) {
                // renameTo может не сработать, если цель существует (старые API)
                //noinspection ResultOfMethodCallIgnored
                target.delete();
                if (!tmp.renameTo(target)) throw new IOException("rename failed");
            }
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new RuntimeException(e.getMessage(), e);
        }
    }

    @android.webkit.JavascriptInterface
    public String list() {
        StringBuilder sb = new StringBuilder("[");
        File[] files = dir().listFiles();
        boolean first = true;
        if (files != null) {
            for (File f : files) {
                String n = f.getName();
                if (n.contains(".tmp-")) continue;
                if (!first) sb.append(',');
                sb.append('"').append(n).append('"');
                first = false;
            }
        }
        return sb.append(']').toString();
    }

    @android.webkit.JavascriptInterface
    public void delete(String name) {
        try {
            //noinspection ResultOfMethodCallIgnored
            new File(dir(), safe(name)).delete();
        } catch (Exception ignored) {
        }
    }

    /**
     * Сохранение экспорта (txt/md/html/docx) в общий каталог Download/NoteClean.
     * Android 10+ (API 29+) — через MediaStore.Downloads без разрешений;
     * старые версии — напрямую в общий каталог Download (требуется WRITE_EXTERNAL_STORAGE).
     * Возвращает true/false — результат виден в JS.
     */
    @android.webkit.JavascriptInterface
    public boolean saveExport(String name, String b64) {
        try {
            String n = safe(name);
            byte[] data = Base64.decode(b64, Base64.DEFAULT);
            android.content.Context ctx = activity.getApplicationContext();
            if (android.os.Build.VERSION.SDK_INT >= 29) {
                android.content.ContentValues v = new android.content.ContentValues();
                v.put(android.provider.MediaStore.Downloads.DISPLAY_NAME, n);
                v.put(android.provider.MediaStore.Downloads.MIME_TYPE, mimeOf(n));
                v.put(android.provider.MediaStore.Downloads.RELATIVE_PATH,
                        android.os.Environment.DIRECTORY_DOWNLOADS + "/NoteClean");
                v.put(android.provider.MediaStore.Downloads.IS_PENDING, 1);
                android.net.Uri uri = ctx.getContentResolver().insert(
                        android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) return false;
                try (java.io.OutputStream os = ctx.getContentResolver().openOutputStream(uri)) {
                    if (os == null) return false;
                    os.write(data);
                    os.flush();
                }
                v.clear();
                v.put(android.provider.MediaStore.Downloads.IS_PENDING, 0);
                ctx.getContentResolver().update(uri, v, null, null);
                return true;
            }
            File root = android.os.Environment.getExternalStoragePublicDirectory(
                    android.os.Environment.DIRECTORY_DOWNLOADS);
            File folder = new File(root, "NoteClean");
            if (!folder.exists() && !folder.mkdirs()) return false;
            try (FileOutputStream out = new FileOutputStream(new File(folder, n))) {
                out.write(data);
                out.getFD().sync();
            }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static String mimeOf(String n) {
        String l = n.toLowerCase();
        if (l.endsWith(".txt")) return "text/plain";
        if (l.endsWith(".md")) return "text/markdown";
        if (l.endsWith(".html")) return "text/html";
        if (l.endsWith(".docx")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        return "application/octet-stream";
    }

    /* ---------- Bluetooth ---------- */

    @android.webkit.JavascriptInterface
    public boolean btAvailable() {
        return BlePeripheral.adapterExists(activity);
    }

    /** Возвращает handle немедленно; фактический старт (после разрешений)
     *  выполняет MainActivity, события уходят через pushBtEvent. */
    @android.webkit.JavascriptInterface
    public BleHandle btStart() {
        if (handle == null) handle = new BleHandle(activity);
        activity.startBleFromJs();
        return handle;
    }

    @android.webkit.JavascriptInterface
    public void btStop() {
        activity.ble().stop();
    }

    /** Скриншоты и запись экрана (запрос №10): true — разрешить (снять FLAG_SECURE). */
    @android.webkit.JavascriptInterface
    public void setCapture(boolean on) {
        activity.setCaptureAllowed(on);
    }

    /** Автоблокировка (запрос №24): секунды бездействия/фона; 0 — никогда. */
    @android.webkit.JavascriptInterface
    public void setAutolock(int sec) {
        activity.setAutolockSec(sec);
    }

    /* ---------- биометрия (запросы №22, №30, №34) ----------
     * Привязка своя на каждый профиль (profileId): WebView ищет метод
     * JavascriptInterface по имени И числу аргументов, поэтому JS обязан
     * передавать ровно столько аргументов, сколько объявлено здесь. */

    @android.webkit.JavascriptInterface
    public boolean bioAvailable() {
        BioAuth b = activity.bio();
        return b != null && b.available();
    }

    @android.webkit.JavascriptInterface
    public boolean bioHasSecret(String profileId) {
        BioAuth b = activity.bio();
        return b != null && b.hasSecret(profileId);
    }

    @android.webkit.JavascriptInterface
    public void bioEnroll(String profileId, String password) {
        activity.runOnUiThread(() -> {
            BioAuth b = activity.bio();
            if (b == null) return;
            b.enroll(profileId == null ? "" : profileId, password == null ? "" : password);
        });
    }

    @android.webkit.JavascriptInterface
    public void bioUnlock(String profileId) {
        activity.runOnUiThread(() -> {
            BioAuth b = activity.bio();
            if (b == null) return;
            b.unlock(profileId == null ? "" : profileId);
        });
    }

    @android.webkit.JavascriptInterface
    public void bioDisable(String profileId) {
        activity.runOnUiThread(() -> {
            BioAuth b = activity.bio();
            if (b != null) b.disable(profileId == null ? "" : profileId);
        });
    }

    /**
     * Орфография (запрос №13): вкл/выкл + молодёжные слова в словарь.
     * WebView не даёт API переключения проверки — это делает JS (атрибут
     * spellcheck на &lt;html&gt;, наследуется всем полям ввода). Слова кладём
     * в системный словарь пользователя: провайдер UserDictionary в AOSP открыт
     * без отдельных разрешений; на чужих прошивках может бросить исключение —
     * тогда просто молчим (слово не добавится, остальное работает).
     */
    @android.webkit.JavascriptInterface
    public void setSpellCheck(boolean on, String wordsJson) {
        if (!on) return;
        try {
            org.json.JSONArray arr = new org.json.JSONArray(wordsJson == null ? "[]" : wordsJson);
            java.util.Locale def = java.util.Locale.getDefault();
            int n = 0;
            for (int i = 0; i < arr.length() && n < 400; i++) {
                String w = arr.optString(i, "").trim().toLowerCase(java.util.Locale.ROOT);
                if (w.isEmpty() || w.length() > 64) continue;
                try {
                    android.provider.UserDictionary.Words.addWord(activity, w, 0, null, def);
                    n++;
                } catch (Throwable ignore) {
                    /* нет доступа к словарю — прекращаем, слова не критичны */
                    break;
                }
            }
        } catch (Throwable ignore) {
            /* некорректный JSON и прочие сбои не должны ломать мост */
        }
    }

    /* ---------- монотонное время (1.2.15): якорь тайм-аута входа ----------
     * SystemClock.elapsedRealtime() — мс с загрузки ОС (включая глубокий сон),
     * не зависит от перевода системных часов; переживает перезапуск
     * приложения (сбрасывается только при перезагрузке устройства). */
    @android.webkit.JavascriptInterface
    public long monoMs() {
        return android.os.SystemClock.elapsedRealtime();
    }

    /* ---------- встроенный просмотрщик ссылок ----------
     * Команды из UI (#inapp): openInApp(url) → overlay WebView в MainActivity,
     * closeInApp()/inAppBack() — закрыть/шаг назад. События (url/closed/error)
     * MainActivity присылает в NC.inapp._event(...). */

    @android.webkit.JavascriptInterface
    public void openInApp(String url) {
        activity.openInApp(url);
    }

    @android.webkit.JavascriptInterface
    public void closeInApp() {
        activity.closeInApp();
    }

    @android.webkit.JavascriptInterface
    public void inAppBack() {
        activity.inAppBack();
    }

    /* ---------- буфер обмена (Android, контекст-меню форматирования) ----------
     * navigator.clipboard в WebView может быть недоступен, а execCommand('paste')
     * запрещён — поэтому «Скопировать»/«Вырезать»/«Вставить» ходят через
     * системный ClipboardManager. Методы JavascriptInterface вызываются не в
     * UI-потоке, поэтому чтение/запись выполняем на UI-потоке (чтение — с
     * ожиданием результата не дольше 1.5 с). */

    @android.webkit.JavascriptInterface
    public String clipRead() {
        final String[] out = { "" };
        final java.util.concurrent.CountDownLatch latch = new java.util.concurrent.CountDownLatch(1);
        activity.runOnUiThread(() -> {
            try {
                android.content.ClipboardManager cm =
                        (android.content.ClipboardManager) activity.getSystemService(
                                android.content.Context.CLIPBOARD_SERVICE);
                if (cm != null && cm.hasPrimaryClip()) {
                    android.content.ClipData cd = cm.getPrimaryClip();
                    if (cd != null && cd.getItemCount() > 0) {
                        CharSequence cs = cd.getItemAt(0).coerceToText(activity);
                        if (cs != null) out[0] = cs.toString();
                    }
                }
            } catch (Throwable ignored) {
            } finally {
                latch.countDown();
            }
        });
        try {
            latch.await(1500, java.util.concurrent.TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
        }
        return out[0];
    }

    @android.webkit.JavascriptInterface
    public void clipWrite(final String text) {
        activity.runOnUiThread(() -> {
            try {
                android.content.ClipboardManager cm =
                        (android.content.ClipboardManager) activity.getSystemService(
                                android.content.Context.CLIPBOARD_SERVICE);
                if (cm != null) {
                    cm.setPrimaryClip(android.content.ClipData.newPlainText(
                            "NoteClean", text == null ? "" : text));
                }
            } catch (Throwable ignored) {
            }
        });
    }

    /* ---------- вспомогательные (вызывает MainActivity) ---------- */

    void onBleStarted(String result) {
        // состояние listening уже отправлено BlePeripheral через sink
    }

    void onBleStartDenied() {
        // ошибка уже отправлена MainActivity через pushBtEvent
    }

    private static byte[] readAll(File f) throws IOException {
        try (InputStream in = new FileInputStream(f)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }
}
