package local.noteclean;

import android.util.Base64;

/**
 * Handle транспорта для JS (transport.adapt ожидает send/close).
 * send(b64, id) — отправить фрейм подключённому central-устройству
 * (уведомление на CHAR_NOTIFY). close() — остановить периферию.
 */
public class BleHandle {

    private final MainActivity activity;

    BleHandle(MainActivity activity) {
        this.activity = activity;
    }

    @android.webkit.JavascriptInterface
    public boolean send(String b64, int id) {
        try {
            byte[] data = Base64.decode(b64, Base64.DEFAULT);
            return activity.ble().send(data, id);
        } catch (Exception e) {
            return false;
        }
    }

    @android.webkit.JavascriptInterface
    public void close() {
        activity.ble().stop();
    }
}
