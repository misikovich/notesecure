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
import android.os.ParcelUuid;

import java.util.ArrayList;
import java.util.List;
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

    private final AdvertiseCallback advCallback = new AdvertiseCallback() {
        @Override
        public void onStartSuccess(AdvertiseSettings settingsInEffect) {
            sink.accept("{\"t\":\"state\",\"s\":\"listening\",\"msg\":\"рекламируюсь, жду подключения\"}");
        }

        @Override
        public void onStartFailure(int errorCode) {
            synchronized (BlePeripheral.this) {
                running = false;
                cleanup();
            }
            sink.accept("{\"t\":\"error\",\"msg\":\"Реклама BLE не запустилась (код " + errorCode + ")\"}");
        }
    };

    private final BluetoothGattServerCallback gattCallback = new BluetoothGattServerCallback() {
        @Override
        public void onConnectionStateChange(BluetoothDevice device, int status, int newState) {
            if (newState == BluetoothProfile.STATE_CONNECTED) {
                central = device;
                mtu = 23;
                // MTU запрашивает central (Windows); периферия только отвечает
                sink.accept("{\"t\":\"state\",\"s\":\"connected\",\"msg\":"
                        + MainActivity.jsonString(device.getName()) + "}");
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                if (device.equals(central)) {
                    central = null;
                    mtu = 23;
                }
                sink.accept("{\"t\":\"closed\"}");
            }
        }

        @Override
        public void onMtuChanged(BluetoothDevice device, int newMtu) {
            if (device != null && device.equals(central)) mtu = newMtu;
            sink.accept("{\"t\":\"mtu\",\"mtu\":" + newMtu + "}");
            sink.accept("{\"t\":\"state\",\"s\":\"mtu\",\"msg\":\"" + newMtu + "\"}");
        }

        @Override
        public void onCharacteristicWriteRequest(BluetoothDevice device, int requestId,
                                                 BluetoothGattCharacteristic characteristic,
                                                 boolean preparedWrite, boolean responseNeeded,
                                                 int offset, byte[] value) {
            if (CHAR_WRITE.equals(characteristic.getUuid()) && offset == 0 && value != null && value.length > 0) {
                if (responseNeeded) server.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, 0, value);
                String b64 = android.util.Base64.encodeToString(value, android.util.Base64.NO_WRAP);
                sink.accept("{\"t\":\"frame\",\"d\":\"" + b64 + "\"}");
            } else if (responseNeeded) {
                server.sendResponse(device, requestId, BluetoothGatt.GATT_FAILURE, offset, null);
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
            if (isCccd && offset == 0 && value != null && value.length > 0) {
                descriptor.setValue(value);
                if (responseNeeded) {
                    server.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, 0, value);
                }
            } else if (responseNeeded) {
                server.sendResponse(device, requestId, BluetoothGatt.GATT_FAILURE, offset, null);
            }
        }
    };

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

        server = mgr.openGattServer(ctx, gattCallback);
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
            server.close();
            server = null;
            throw new Exception("Не удалось добавить GATT-сервис");
        }

        advertiser = adapter.getBluetoothLeAdvertiser();
        if (advertiser == null) {
            cleanup();
            throw new Exception("Реклама BLE недоступна на этом устройстве");
        }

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
        try {
            advertiser.startAdvertising(settings, main, scanResp, advCallback);
        } catch (Exception e) {
            cleanup();
            throw e;
        }
        running = true;
        return "ok";
    }

    /** Отправка фрейма central-устройству (notify). */
    public synchronized boolean send(byte[] data) {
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
        if (advertiser != null) {
            try {
                advertiser.stopAdvertising(advCallback);
            } catch (Exception ignored) {
            }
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
