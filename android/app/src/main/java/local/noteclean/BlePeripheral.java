package local.noteclean;

import android.Manifest;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattServer;
import android.bluetooth.BluetoothGattServerCallback;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.AdvertiseCallback;
import android.bluetooth.le.AdvertiseData;
import android.bluetooth.le.AdvertiseSettings;
import android.bluetooth.le.BluetoothLeAdvertiser;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;

import java.util.ArrayList;
import java.util.List;
import java.util.Arrays;
import java.util.HashMap;
import java.util.UUID;

/**
 * BLE-периферия NoteClean: advertiser + GATT-сервер.
 * Роль Android в синхронизации — ПЕРИФЕРИЯ (Windows сканирует и подключается),
 * поэтому разрешение на локацию не нужно (neverForLocation).
 *
 * GATT-сервис (те же UUID, что в Note_clean_(win)/shell/win.js):
 *   service  6e400001-…  NoteClean Sync
 *   char     6e400002-…  central → peripheral (входящие фреймы, write)
 *   char     6e400003-…  peripheral → central (исходящие, notify)
 *
 * Фреймы ≤180 байт; MTU поднимается до 247 при подключении.
 */
public class BlePeripheral {

    public static final UUID SERVICE = UUID.fromString("6e400001-b5a3-f393-e0a9-e50e24dcca9e");
    public static final UUID CHAR_WRITE = UUID.fromString("6e400002-b5a3-f393-e0a9-e50e24dcca9e");
    public static final UUID CHAR_NOTIFY = UUID.fromString("6e400003-b5a3-f393-e0a9-e50e24dcca9e");
    /* Client Characteristic Configuration Descriptor (0x2902): без него
     * централь (Windows) не может подписаться на notify и синхронизация
     * обрывается на «Не удалось включить уведомления GATT». */
    public static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");

    /* Временный сервис: его добавление/удаление меняет GATT-базу и заставляет
     * стек Android отправить bonded-клиентам Service Changed Indication
     * (0x2A05). Windows сбрасывает устаревший кэш GATT и заново открывает
     * сервисы NoteClean. */
    private static final UUID REFRESH_SERVICE = UUID.fromString("6e40fff0-b5a3-f393-e0a9-e50e24dcca9e");
    private static final UUID REFRESH_CHAR = UUID.fromString("6e40fff1-b5a3-f393-e0a9-e50e24dcca9e");

    private static final int MTU_REQUEST = 247; // целимся в 247; central сам запрашивает MTU

    public interface EventSink {
        void accept(String json);
    }

    private final Context ctx;
    private final EventSink sink;

    private BluetoothGattServer server;
    private BluetoothLeAdvertiser advertiser;
    private BluetoothDevice central;
    private boolean running;
    private int mtu = 23; /* согласованный ATT MTU; 23 — минимум по спецификации */

    private AdvertiseCallback advCallback;
    private int pendingSend;
    private BluetoothGattService refreshService;
    private boolean refreshPending;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final class Advertising extends AdvertiseCallback {
        @Override
        public void onStartSuccess(AdvertiseSettings settingsInEffect) {
            if (advCallback != this) return;
            sink.accept("{\"t\":\"state\",\"s\":\"listening\",\"msg\":\"рекламируюсь, жду подключения\"}");
        }

        @Override
        public void onStartFailure(int errorCode) {
            synchronized (BlePeripheral.this) {
                if (advCallback != this) return;
                running = false;
                cleanup();
            }
            sink.accept("{\"t\":\"error\",\"msg\":\"Реклама BLE не запустилась (код " + errorCode + ")\"}");
        }
    }

    // Android reports existing BLE connections as well. Only a subscription
    // to our notification characteristic identifies the NoteClean central.
    private final HashMap<BluetoothDevice, Integer> mtus = new HashMap<>();
    private ServerCallback callback;

    private final class ServerCallback extends BluetoothGattServerCallback {
        @Override
        public void onNotificationSent(BluetoothDevice device, int status) {
            synchronized (BlePeripheral.this) {
                if (callback != this || !device.equals(central) || pendingSend == 0) return;
                int id = pendingSend;
                pendingSend = 0;
                sink.accept("{\"t\":\"notifyDone\",\"id\":" + id + ",\"ok\":" +
                        (status == BluetoothGatt.GATT_SUCCESS) + "}");
            }
        }

        @Override
        public void onServiceAdded(int status, BluetoothGattService service) {
            synchronized (BlePeripheral.this) {
                if (callback != this || !SERVICE.equals(service.getUuid())) return;
                try {
                    if (status != BluetoothGatt.GATT_SUCCESS) throw new Exception("Не удалось добавить GATT-сервис");
                    advertise();
                } catch (Exception e) {
                    cleanup();
                    sink.accept("{\"t\":\"error\",\"msg\":" + MainActivity.jsonString(e.getMessage()) + "}");
                }
            }
        }

        @Override
        public void onDescriptorReadRequest(BluetoothDevice device, int id, int offset, BluetoothGattDescriptor desc) {
            synchronized (BlePeripheral.this) {
                if (callback != this) return;
                byte[] value = device.equals(central) ? BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                        : BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE;
                boolean ok = CCCD.equals(desc.getUuid()) && offset >= 0 && offset <= value.length;
                server.sendResponse(device, id, ok ? BluetoothGatt.GATT_SUCCESS : BluetoothGatt.GATT_FAILURE,
                        offset, ok ? Arrays.copyOfRange(value, offset, value.length) : null);
            }
        }

        @Override
        public void onCharacteristicReadRequest(BluetoothDevice device, int id, int offset, BluetoothGattCharacteristic ch) {
            synchronized (BlePeripheral.this) {
                if (callback != this) return;
                if (REFRESH_CHAR.equals(ch.getUuid())) {
                    server.sendResponse(device, id, BluetoothGatt.GATT_SUCCESS, offset,
                            offset == 0 ? new byte[]{0} : null);
                    return;
                }
                server.sendResponse(device, id, BluetoothGatt.GATT_READ_NOT_PERMITTED, offset, null);
            }
        }

        @Override
        public void onConnectionStateChange(BluetoothDevice device, int status, int newState) {
            synchronized (BlePeripheral.this) {
                if (callback != this) return;
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    nudgeServiceChanged(this);
                    return;
                }
                if (newState != BluetoothProfile.STATE_DISCONNECTED) return;
                mtus.remove(device);
                if (refreshService != null && server != null) {
                    try {
                        server.removeService(refreshService);
                    } catch (Exception ignored) {
                    }
                }
                refreshService = null;
                refreshPending = false;
                if (!device.equals(central)) return;
                central = null;
                mtu = 23;
                sink.accept("{\"t\":\"closed\"}");
            }
        }

        @Override
        public void onMtuChanged(BluetoothDevice device, int newMtu) {
            synchronized (BlePeripheral.this) {
                if (callback != this || device == null) return;
                mtus.put(device, newMtu);
                if (device.equals(central)) {
                    mtu = newMtu;
                    sink.accept("{\"t\":\"mtu\",\"mtu\":" + mtu + "}");
                }
            }
        }

        @Override
        public void onCharacteristicWriteRequest(BluetoothDevice device, int requestId,
                                                 BluetoothGattCharacteristic characteristic,
                                                 boolean preparedWrite, boolean responseNeeded,
                                                 int offset, byte[] value) {
            synchronized (BlePeripheral.this) {
                if (callback != this) return;
                boolean valid = device.equals(central) && CHAR_WRITE.equals(characteristic.getUuid())
                        && !preparedWrite && offset == 0 && value != null && value.length > 0;
                if (responseNeeded) server.sendResponse(device, requestId,
                        valid ? BluetoothGatt.GATT_SUCCESS : BluetoothGatt.GATT_FAILURE, offset, null);
                if (valid) {
                    String b64 = android.util.Base64.encodeToString(value, android.util.Base64.NO_WRAP);
                    sink.accept("{\"t\":\"frame\",\"d\":\"" + b64 + "\"}");
                }
            }
        }

        @Override
        public void onDescriptorWriteRequest(BluetoothDevice device, int requestId,
                                             BluetoothGattDescriptor descriptor,
                                             boolean preparedWrite, boolean responseNeeded,
                                             int offset, byte[] value) {
            boolean isCccd = descriptor != null
                    && CCCD.equals(descriptor.getUuid())
                    && descriptor.getCharacteristic() != null
                    && CHAR_NOTIFY.equals(descriptor.getCharacteristic().getUuid());
            synchronized (BlePeripheral.this) {
                if (callback != this) return;
                boolean enable = Arrays.equals(value, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                boolean disable = Arrays.equals(value, BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE);
                boolean valid = isCccd && !preparedWrite && offset == 0 && (enable || disable)
                        && (central == null || device.equals(central));
                if (responseNeeded && !server.sendResponse(device, requestId,
                        valid ? BluetoothGatt.GATT_SUCCESS : BluetoothGatt.GATT_FAILURE, offset, null)) return;
                if (!valid) return;
                if (enable && central == null) {
                    central = device;
                    mtu = mtus.getOrDefault(device, 23);
                    sink.accept("{\"t\":\"mtu\",\"mtu\":" + mtu + "}");
                    sink.accept("{\"t\":\"state\",\"s\":\"connected\",\"msg\":"
                            + MainActivity.jsonString(device.getName()) + "}");
                } else if (disable && device.equals(central)) {
                    central = null;
                    sink.accept("{\"t\":\"closed\"}");
                }
            }
        }
    }

    public BlePeripheral(Context ctx, EventSink sink) {
        this.ctx = ctx;
        this.sink = sink;
    }

    /* ---------- разрешения ---------- */

    public static String[] missingPermissions(Context ctx) {
        if (Build.VERSION.SDK_INT < 31) return new String[0];
        List<String> need = new ArrayList<>();
        if (ctx.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED)
            need.add(Manifest.permission.BLUETOOTH_CONNECT);
        if (ctx.checkSelfPermission(Manifest.permission.BLUETOOTH_ADVERTISE) != PackageManager.PERMISSION_GRANTED)
            need.add(Manifest.permission.BLUETOOTH_ADVERTISE);
        return need.toArray(new String[0]);
    }

    static boolean adapterExists(Context ctx) {
        BluetoothManager mgr = (BluetoothManager) ctx.getSystemService(Context.BLUETOOTH_SERVICE);
        return mgr != null && mgr.getAdapter() != null;
    }

    /* ---------- жизненный цикл ---------- */

    public synchronized String start() throws Exception {
        if (running) return "already";

        BluetoothManager mgr = (BluetoothManager) ctx.getSystemService(Context.BLUETOOTH_SERVICE);
        if (mgr == null) throw new Exception("Bluetooth не поддерживается");
        BluetoothAdapter adapter = mgr.getAdapter();
        if (adapter == null) throw new Exception("Bluetooth не поддерживается");
        if (!adapter.isEnabled()) throw new Exception("Bluetooth выключен — включите его в настройках");

        callback = new ServerCallback();
        server = mgr.openGattServer(ctx, callback);
        if (server == null) throw new Exception("Не удалось открыть GATT-сервер");

        BluetoothGattService svc = new BluetoothGattService(SERVICE, BluetoothGattService.SERVICE_TYPE_PRIMARY);
        BluetoothGattCharacteristic writeChar = new BluetoothGattCharacteristic(
                CHAR_WRITE,
                BluetoothGattCharacteristic.PROPERTY_WRITE
                        | BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE,
                BluetoothGattCharacteristic.PERMISSION_WRITE);
        BluetoothGattCharacteristic notifyChar = new BluetoothGattCharacteristic(
                CHAR_NOTIFY,
                BluetoothGattCharacteristic.PROPERTY_NOTIFY
                        | BluetoothGattCharacteristic.PROPERTY_READ,
                BluetoothGattCharacteristic.PERMISSION_READ);
        BluetoothGattDescriptor cccd = new BluetoothGattDescriptor(
                CCCD,
                BluetoothGattDescriptor.PERMISSION_READ | BluetoothGattDescriptor.PERMISSION_WRITE);
        notifyChar.addDescriptor(cccd);
        svc.addCharacteristic(writeChar);
        svc.addCharacteristic(notifyChar);
        if (!server.addService(svc)) {
            cleanup();
            throw new Exception("Не удалось добавить GATT-сервис");
        }

        advertiser = adapter.getBluetoothLeAdvertiser();
        if (advertiser == null) {
            cleanup();
            throw new Exception("Реклама BLE недоступна на этом устройстве");
        }

        running = true;
        return "ok";
    }

    /* Добавление сервиса уже после подключения клиента меняет GATT-базу:
     * стек отправляет Service Changed Indication, и Windows сбрасывает кэш. */
    private void nudgeServiceChanged(ServerCallback cb) {
        if (refreshPending || refreshService != null) return;
        refreshPending = true;
        mainHandler.postDelayed(() -> {
            synchronized (BlePeripheral.this) {
                if (callback != cb) return;
                refreshPending = false;
                if (server == null || refreshService != null) return;
                BluetoothGattService svc = new BluetoothGattService(REFRESH_SERVICE,
                        BluetoothGattService.SERVICE_TYPE_PRIMARY);
                svc.addCharacteristic(new BluetoothGattCharacteristic(REFRESH_CHAR,
                        BluetoothGattCharacteristic.PROPERTY_READ,
                        BluetoothGattCharacteristic.PERMISSION_READ));
                boolean ok;
                try {
                    ok = server.addService(svc);
                } catch (Exception e) {
                    ok = false;
                }
                if (ok) refreshService = svc;
            }
        }, 300);
    }

    private void advertise() {
        advCallback = new Advertising();
        AdvertiseSettings settings = new AdvertiseSettings.Builder()
                .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
                .setConnectable(true)
                .setTimeout(0)
                .build();
        // Имя устройства уходит в scan response (в основном пакете 31 байт
        // не хватает: flags 3 + UUID 18 + имя 11 = 32).
        AdvertiseData main = new AdvertiseData.Builder()
                .setIncludeDeviceName(false)
                .addServiceUuid(new ParcelUuid(SERVICE))
                .build();
        AdvertiseData scanResp = new AdvertiseData.Builder()
                .setIncludeDeviceName(true)
                .build();
        advertiser.startAdvertising(settings, main, scanResp, advCallback);
    }

    /** Отправка фрейма central-устройству (notify). */
    public synchronized boolean send(byte[] data, int id) {
        if (pendingSend != 0 || id <= 0) return false;
        if (!enqueue(data)) return false;
        pendingSend = id;
        return true;
    }

    private boolean enqueue(byte[] data) {
        if (server == null || central == null || data == null || data.length == 0) return false;
        /* уведомление несёт не больше MTU-3 байт; больше — молча обрежется */
        if (data.length > mtu - 3) return false;
        BluetoothGattService svc = server.getService(SERVICE);
        if (svc == null) return false;
        BluetoothGattCharacteristic ch = svc.getCharacteristic(CHAR_NOTIFY);
        if (ch == null) return false;
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                // API 33+: (device, characteristic, confirmed, value) -> код статуса (0 = успех)
                int rc = server.notifyCharacteristicChanged(central, ch, false, data);
                return rc == android.bluetooth.BluetoothStatusCodes.SUCCESS;
            }
            ch.setValue(data);
            //noinspection deprecation
            return server.notifyCharacteristicChanged(central, ch, false);
        } catch (Exception e) {
            return false;
        }
    }

    public synchronized void stop() {
        if (!running && server == null && advertiser == null) return;
        running = false;
        cleanup();
    }

    private void cleanup() {
        running = false;
        pendingSend = 0;
        callback = null;
        refreshService = null;
        refreshPending = false;
        mainHandler.removeCallbacksAndMessages(null);
        mtus.clear();
        mtu = 23;
        if (advertiser != null) {
            try {
                if (advCallback != null) advertiser.stopAdvertising(advCallback);
            } catch (Exception ignored) {
            }
            advCallback = null;
            advertiser = null;
        }
        if (server != null) {
            if (central != null) {
                try {
                    server.cancelConnection(central);
                } catch (Exception ignored) {
                }
            }
            try {
                server.clearServices();
                server.close();
            } catch (Exception ignored) {
            }
            server = null;
        }
        central = null;
    }
}
