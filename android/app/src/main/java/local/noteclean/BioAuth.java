package local.noteclean;

/* NoteClean Android — BioAuth (запросы №22, №30, №34: вход по биометрии).
 *
 * Пароль профиля шифруется AES-256-GCM ключом Android Keystore, который
 * требует биометрической аутентификации на каждое использование. После
 * успешного отпечатка/лица пароль расшифровывается и уходит в JS
 * (window.NC.bridge._bioResult). Никакие данные не покидают устройство.
 *
 * Запрос №34: привязка хранится ОТДЕЛЬНО НА КАЖДЫЙ ПРОФИЛЬ
 * (iv_<profileId>/ct_<profileId>). Раньше был один общий секрет: включение
 * биометрии на другом профиле перезаписывало пароль первого, и вход по
 * биометрии вводил пароль чужого профиля. Старая одиночная привязка (iv/ct)
 * при обновлении переносится на профиль «default».
 *
 * API 28+ — платформенный BiometricPrompt (лицо/отпечаток);
 * API 26–27 — FingerprintManager с CryptoObject.
 * Зависимостей нет: только Android SDK. */

import android.app.KeyguardManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.hardware.fingerprint.FingerprintManager;
import android.os.Build;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.concurrent.Executor;

import javax.crypto.Cipher;
import javax.crypto.IllegalBlockSizeException;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public class BioAuth {

    private static final String ALIAS = "noteclean_bio_v1";
    private static final String PREFS = "nc_bio";
    /* старые (до 1.2.9) одиночные ключи — одна привязка на всё приложение */
    private static final String LEGACY_IV = "iv";
    private static final String LEGACY_CT = "ct";
    /* на каждый профиль — своя пара iv_<id> / ct_<id> (запрос №34) */
    private static final String PREFIX_IV = "iv_";
    private static final String PREFIX_CT = "ct_";
    private static final String DEFAULT_PROFILE = "default";

    private final MainActivity activity;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private String pendingKind;      /* enroll | unlock */
    private String pendingProfile;   /* профиль, чей пароль шифруем/расшифровываем */
    private String pendingPassword;  /* только на время enroll */
    private Cipher pendingCipher;
    private CancellationSignal cancel;

    BioAuth(MainActivity activity) {
        this.activity = activity;
        migrateLegacy();
    }

    private SharedPreferences prefs() {
        return activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** Нормализация id профиля: пустой/неизвестный — профиль по умолчанию. */
    static String normProfile(String profileId) {
        if (profileId == null) return DEFAULT_PROFILE;
        String s = profileId.trim();
        return s.isEmpty() ? DEFAULT_PROFILE : s;
    }

    /** Старая одиночная привязка (iv/ct) — переносим на профиль «default». */
    private void migrateLegacy() {
        try {
            SharedPreferences p = prefs();
            if (!p.contains(LEGACY_IV) && !p.contains(LEGACY_CT)) return;
            String iv = p.getString(LEGACY_IV, "");
            String ct = p.getString(LEGACY_CT, "");
            SharedPreferences.Editor e = p.edit();
            if (!p.contains(PREFIX_IV + DEFAULT_PROFILE) && !p.contains(PREFIX_CT + DEFAULT_PROFILE)
                    && iv != null && !iv.isEmpty() && ct != null && !ct.isEmpty()) {
                e.putString(PREFIX_IV + DEFAULT_PROFILE, iv);
                e.putString(PREFIX_CT + DEFAULT_PROFILE, ct);
            }
            e.remove(LEGACY_IV).remove(LEGACY_CT).apply();
        } catch (Throwable ignored) { }
    }

    private boolean fingerprintReady() {
        try {
            FingerprintManager fm = (FingerprintManager) activity.getSystemService(Context.FINGERPRINT_SERVICE);
            return fm != null && fm.isHardwareDetected() && fm.hasEnrolledFingerprints();
        } catch (Throwable e) {
            return false;
        }
    }

    boolean available() {
        if (Build.VERSION.SDK_INT >= 30) {
            try {
                BiometricManager bm = activity.getSystemService(BiometricManager.class);
                return bm != null && bm.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                        == BiometricManager.BIOMETRIC_SUCCESS;
            } catch (Throwable e) { return fingerprintReady(); }
        }
        if (Build.VERSION.SDK_INT >= 29) {
            try {
                BiometricManager bm = activity.getSystemService(BiometricManager.class);
                return bm != null && bm.canAuthenticate() == BiometricManager.BIOMETRIC_SUCCESS;
            } catch (Throwable e) { return fingerprintReady(); }
        }
        return fingerprintReady();
    }

    /** Есть ли корректная (непустая) привязка у указанного профиля. */
    private boolean hasSecretFor(String pid) {
        SharedPreferences p = prefs();
        String ivS = p.getString(PREFIX_IV + pid, null);
        String ctS = p.getString(PREFIX_CT + pid, null);
        if (ivS == null || ctS == null) return false;
        try {
            byte[] iv = Base64.decode(ivS, Base64.NO_WRAP);
            byte[] ct = Base64.decode(ctS, Base64.NO_WRAP);
            /* GCM: 16 байт тега + хотя бы 1 байт пароля. Пустой шифртекст —
             * это старая битая привязка (до исправления doFinal) — не считаем. */
            return iv.length > 0 && ct.length > 16;
        } catch (Throwable e) {
            return false;
        }
    }

    boolean hasSecret(String profileId) {
        return hasSecretFor(normProfile(profileId));
    }

    private boolean anySecret() {
        try {
            for (String k : prefs().getAll().keySet()) {
                if (k != null && k.startsWith(PREFIX_IV)) {
                    String pid = k.substring(PREFIX_IV.length());
                    if (hasSecretFor(pid)) return true;
                }
            }
        } catch (Throwable ignored) { }
        return false;
    }

    private void deleteKeystoreKey() {
        try {
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (ks.containsAlias(ALIAS)) ks.deleteEntry(ALIAS);
        } catch (Throwable ignored) { }
    }

    /** Стереть привязку ТОЛЬКО указанного профиля (остальные не трогаем). */
    private void clearSecret(String profileId) {
        String pid = normProfile(profileId);
        try {
            prefs().edit().remove(PREFIX_IV + pid).remove(PREFIX_CT + pid).apply();
        } catch (Throwable ignored) { }
        /* ключ Keystore нужен, пока жива хоть одна привязка */
        if (!anySecret()) deleteKeystoreKey();
    }

    /** Ключ Keystore умер (новые отпечатки/смена блокировки) — все привязки недействительны. */
    private void clearAllSecrets() {
        try {
            SharedPreferences.Editor e = prefs().edit();
            for (String k : prefs().getAll().keySet()) {
                if (k != null && (k.startsWith(PREFIX_IV) || k.startsWith(PREFIX_CT)
                        || LEGACY_IV.equals(k) || LEGACY_CT.equals(k))) {
                    e.remove(k);
                }
            }
            e.apply();
        } catch (Throwable ignored) { }
        deleteKeystoreKey();
    }

    void disable(String profileId) {
        final String pid = normProfile(profileId);
        clearSecret(pid);
        finish(pid, "disable", true, null, null);
    }

    /** Ключ больше нельзя использовать (новые отпечатки, смена блокировки). */
    private static boolean keyDead(Throwable e) {
        return e instanceof KeyPermanentlyInvalidatedException
                || e instanceof java.security.UnrecoverableKeyException;
    }

    /** Испорчен/устарел шифртекст конкретного профиля. */
    private static boolean badSecret(Throwable e) {
        return e instanceof javax.crypto.AEADBadTagException
                || e instanceof IllegalBlockSizeException;
    }

    private static boolean staleKey(Throwable e) {
        return keyDead(e) || badSecret(e);
    }

    /** Понятный текст вместо «null» из getMessage() (запрос: «Биометрия: null»). */
    private static String errText(Throwable e) {
        if (e instanceof KeyPermanentlyInvalidatedException) {
            return "привязка устарела (изменились отпечатки или блокировка экрана) — включите вход по биометрии заново в настройках";
        }
        if (staleKey(e)) {
            return "ключ устарел — включите вход по биометрии заново в настройках";
        }
        String m = e.getMessage();
        if (m == null || m.trim().isEmpty() || "null".equalsIgnoreCase(m.trim())) {
            m = "ошибка биометрии (" + e.getClass().getSimpleName() + ")";
        }
        return m;
    }

    private SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(ALIAS)) return (SecretKey) ks.getKey(ALIAS, null);
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        KeyGenParameterSpec.Builder b = new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(true)
                .setInvalidatedByBiometricEnrollment(true);
        if (Build.VERSION.SDK_INT >= 30) {
            b.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG);
        }
        kg.init(b.build());
        return kg.generateKey();
    }

    /* ---------- включение: зашифровать пароль профиля после биометрии ---------- */
    void enroll(String profileId, String password) {
        final String pid = normProfile(profileId);
        if (pendingKind != null) { finish(pid, "enroll", false, null, "уже выполняется"); return; }
        if (password == null || password.isEmpty()) {
            finish(pid, "enroll", false, null, "у профиля нет пароля — биометрия не требуется");
            return;
        }
        if (!available()) { finish(pid, "enroll", false, null, "биометрия не настроена"); return; }
        pendingKind = "enroll";
        pendingProfile = pid;
        pendingPassword = password;
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, key());
            pendingCipher = c;
            prompt(c);
        } catch (Throwable e) {
            clearPending();
            if (keyDead(e)) clearAllSecrets();
            finish(pid, "enroll", false, null, errText(e));
        }
    }

    /* ---------- вход: расшифровать пароль ИМЕННО этого профиля ---------- */
    void unlock(String profileId) {
        final String pid = normProfile(profileId);
        if (pendingKind != null) { finish(pid, "unlock", false, null, "уже выполняется"); return; }
        if (!hasSecretFor(pid)) {
            finish(pid, "unlock", false, null, "вход по биометрии для этого профиля не включён");
            return;
        }
        pendingKind = "unlock";
        pendingProfile = pid;
        try {
            SharedPreferences p = prefs();
            byte[] iv = Base64.decode(p.getString(PREFIX_IV + pid, ""), Base64.NO_WRAP);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, iv));
            pendingCipher = c;
            prompt(c);
        } catch (Throwable e) {
            clearPending();
            if (keyDead(e)) clearAllSecrets();
            else if (badSecret(e)) clearSecret(pid);
            finish(pid, "unlock", false, null, errText(e));
        }
    }

    /* ---------- запуск системного диалога ---------- */
    private void prompt(final Cipher cipher) {
        if (Build.VERSION.SDK_INT >= 28) {
            final BiometricPrompt prompt = new BiometricPrompt.Builder(activity)
                    .setTitle("NoteClean")
                    .setSubtitle("Подтвердите личность, чтобы открыть профиль")
                    .setNegativeButton("Отмена", activity.getMainExecutor(),
                            (dialog, which) -> cancelCurrent("отменено"))
                    .build();
            prompt.authenticate(new BiometricPrompt.CryptoObject(cipher),
                    new CancellationSignal(), activity.getMainExecutor(),
                    new BiometricPrompt.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                            finishCipher();
                        }

                        @Override
                        public void onAuthenticationError(int code, CharSequence msg) {
                            cancelCurrent(String.valueOf(msg));
                        }
                    });
        } else {
            FingerprintManager fm = (FingerprintManager) activity.getSystemService(Context.FINGERPRINT_SERVICE);
            if (fm == null) { cancelCurrent("датчик отпечатка недоступен"); return; }
            cancel = new CancellationSignal();
            fm.authenticate(new FingerprintManager.CryptoObject(cipher), cancel, 0,
                    new FingerprintManager.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(FingerprintManager.AuthenticationResult result) {
                            finishCipher();
                        }

                        @Override
                        public void onAuthenticationError(int code, CharSequence msg) {
                            if (code != FingerprintManager.FINGERPRINT_ERROR_CANCELED) {
                                cancelCurrent(String.valueOf(msg));
                            }
                        }
                    }, handler);
        }
    }

    private void cancelCurrent(String why) {
        String kind = pendingKind;
        String pid = normProfile(pendingProfile);
        clearPending();
        if (kind != null) finish(pid, kind, false, null, why == null ? "отменено" : why);
    }

    private void finishCipher() {
        final String kind = pendingKind;
        final String pid = normProfile(pendingProfile);
        if (kind == null) return;
        try {
            if ("enroll".equals(kind)) {
                /* «Биометрия: ошибка биометрии (IllegalBlockSizeException)»:
                 * doFinal() без данных шифровал пустой пароль, а в unlock
                 * расшифровывал пустой буфер — Keystore отвечал ISE.
                 * Пароль и шифртекст обязаны передаваться в doFinal явно. */
                byte[] plain = (pendingPassword == null ? "" : pendingPassword)
                        .getBytes(StandardCharsets.UTF_8);
                byte[] iv = pendingCipher.getIV();
                byte[] out = pendingCipher.doFinal(plain);
                SharedPreferences.Editor e = prefs().edit();
                e.putString(PREFIX_IV + pid, Base64.encodeToString(iv, Base64.NO_WRAP));
                e.putString(PREFIX_CT + pid, Base64.encodeToString(out, Base64.NO_WRAP));
                e.apply();
                clearPending();
                finish(pid, "enroll", true, null, null);
            } else {
                SharedPreferences p = prefs();
                byte[] ct = Base64.decode(p.getString(PREFIX_CT + pid, ""), Base64.NO_WRAP);
                byte[] out = pendingCipher.doFinal(ct);
                String password = new String(out, StandardCharsets.UTF_8);
                clearPending();
                if (password.isEmpty()) {
                    /* старая привязка: в шифртексте был пустой пароль */
                    clearSecret(pid);
                    finish(pid, "unlock", false, null,
                            "привязка недействительна — включите вход по биометрии заново в настройках");
                } else {
                    finish(pid, "unlock", true, password, null);
                }
            }
        } catch (Throwable e) {
            clearPending();
            if (keyDead(e)) clearAllSecrets();
            else if (badSecret(e)) clearSecret(pid);
            finish(pid, "unlock", false, null, errText(e));
        }
    }

    private void clearPending() {
        pendingKind = null;
        pendingProfile = null;
        pendingPassword = null;
        pendingCipher = null;
        if (cancel != null) { try { cancel.cancel(); } catch (Throwable ignored) { } cancel = null; }
    }

    private void finish(String profileId, String kind, boolean ok, String password, String error) {
        final String pid = normProfile(profileId);
        handler.post(() -> activity.bioResult(pid, kind, ok, password, error));
    }
}
