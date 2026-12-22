/* NoteClean — bt.rs (Rust-хост, Windows BLE central)
 *
 * Роль Windows — централь (Android — периферия). WinRT:
 *   - BluetoothLEAdvertisementWatcher (Active scan) собирает объявления;
 *     фильтр «устройства NoteClean» — реклама сервиса
 *     6e400001-b5a3-f393-e0a9-e50e24dcca9e (в основном пакете Android),
 *     имя приходит в scan response и подклеивается по адресу;
 *   - выбор устройства делает пользователь в оверлее host.js (btSelect),
 *     отмена/Esc → btCancel → ошибка с "cancelled" (как у chooser'а);
 *   - подключение: BluetoothLEDevice.FromBluetoothAddressAsync →
 *     GetGattServicesForUuid... → характеристики ...0002 (write) и
 *     ...0003 (notify) → WriteClientCharacteristicConfigurationDescriptor(Notify);
 *   - приём: ValueChanged → {t:'frame', d:base64}; отправка:
 *     WriteValueWithOptionAsync(WriteWithoutResponse); закрытие/обрыв →
 *     {t:'closed'}.
 *
 * Рабочий поток один (очередь BtIn), наружу — только JSON-события через emit.
 * Блокирующие WinRT-операции (.join) выполняются с таймаутом в helper-потоке. */

use std::collections::HashMap;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Value};
use windows::core::{RuntimeType, GUID, IInspectable, Interface};
use windows::Devices::Bluetooth::Advertisement::{
    BluetoothLEAdvertisementReceivedEventArgs, BluetoothLEAdvertisementWatcher,
    BluetoothLEScanningMode,
};
use windows::Devices::Bluetooth::GenericAttributeProfile::{
    GattCharacteristic, GattClientCharacteristicConfigurationDescriptorValue, GattCommunicationStatus,
    GattDeviceService, GattSession, GattValueChangedEventArgs, GattWriteOption,
};
use windows::Devices::Bluetooth::{BluetoothAdapter, BluetoothCacheMode, BluetoothConnectionStatus, BluetoothLEDevice};
use windows::Foundation::TypedEventHandler;
use windows::Storage::Streams::{DataReader, DataWriter};
use windows_future::IAsyncOperation;

fn service_uuid() -> GUID {
    GUID::from_u128(0x6e40_0001_b5a3_f393_e0a9_e50e_24dc_ca9e)
}
fn write_uuid() -> GUID {
    GUID::from_u128(0x6e40_0002_b5a3_f393_e0a9_e50e_24dc_ca9e)
}
fn notify_uuid() -> GUID {
    GUID::from_u128(0x6e40_0003_b5a3_f393_e0a9_e50e_24dc_ca9e)
}

pub enum BtIn {
    Start { all: bool, attempt: u64 },
    Select { id: String },
    Cancel,
    Send { id: u64, data: Vec<u8> },
    Close,
    Adv,
    InternalClosed,
}

fn emsg<E: std::fmt::Display>(e: E) -> String {
    format!("{e}")
}

fn gatt_status_text(s: GattCommunicationStatus) -> &'static str {
    match s.0 {
        0 => "успешно",
        1 => "устройство недоступно",
        2 => "ошибка протокола GATT",
        3 => "доступ запрещён",
        _ => "неизвестная ошибка",
    }
}

/// .join() WinRT-операции в отдельном потоке с ограничением ожидания.
fn join_timeout<T: RuntimeType + Send + 'static>(op: IAsyncOperation<T>, ms: u64) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    let cancel = op.clone();
    thread::spawn(move || {
        let r = op.join().map_err(emsg);
        let _ = tx.send(r);
    });
    match rx.recv_timeout(Duration::from_millis(ms)) {
        Ok(r) => r,
        Err(_) => {
            let _ = cancel.Cancel();
            Err("превышено время ожидания операции Bluetooth".to_string())
        }
    }
}

/// Есть ли BLE-адаптер (для bridge.bt.available()).
pub fn adapter_available() -> bool {
    let op = match BluetoothAdapter::GetDefaultAsync() {
        Ok(o) => o,
        Err(_) => return false,
    };
    match join_timeout(op, 4000) {
        Ok(adapter) => adapter.IsLowEnergySupported().unwrap_or(true),
        Err(_) => false,
    }
}

#[derive(Clone)]
struct DevEntry {
    addr: u64,
    name: String,
    rssi: i32,
    service: bool,
}

fn format_addr(addr: u64) -> String {
    let b = addr.to_be_bytes();
    format!(
        "{:02X}:{:02X}:{:02X}:{:02X}:{:02X}:{:02X}",
        b[2], b[3], b[4], b[5], b[6], b[7]
    )
}

fn parse_addr(id: &str) -> Option<u64> {
    let hex: String = id.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    if hex.len() != 12 {
        return None;
    }
    u64::from_str_radix(&hex, 16).ok()
}

fn devices_json(map: &HashMap<u64, DevEntry>, all: bool) -> Value {
    let mut v: Vec<&DevEntry> = map
        .values()
        .filter(|d| {
            if all {
                !d.name.is_empty() || d.service
            } else {
                d.service
            }
        })
        .collect();
    v.sort_by(|a, b| b.rssi.cmp(&a.rssi).then_with(|| a.name.cmp(&b.name)));
    let list: Vec<Value> = v
        .iter()
        .map(|d| {
            json!({
                "id": format_addr(d.addr),
                "name": d.name,
                "rssi": d.rssi,
                "service": d.service
            })
        })
        .collect();
    json!({ "t": "devices", "list": list })
}

struct ScanState {
    all: bool,
    watcher: BluetoothLEAdvertisementWatcher,
    map: Arc<Mutex<HashMap<u64, DevEntry>>>,
    last: String,
}

impl ScanState {
    fn stop(self) {
        let _ = self.watcher.Stop();
    }
}

type Emit = Arc<dyn Fn(Value) + Send + Sync>;

fn start_scan(tx: &Sender<BtIn>, _emit: &Emit, all: bool) -> Result<ScanState, String> {
    let watcher = BluetoothLEAdvertisementWatcher::new().map_err(emsg)?;
    watcher.SetScanningMode(BluetoothLEScanningMode::Active).map_err(emsg)?;
    let map: Arc<Mutex<HashMap<u64, DevEntry>>> = Arc::new(Mutex::new(HashMap::new()));
    let map_cb = map.clone();
    let tx_cb = tx.clone();
    let svc_guid = service_uuid();
    watcher
        .Received(&TypedEventHandler::<
            BluetoothLEAdvertisementWatcher,
            BluetoothLEAdvertisementReceivedEventArgs,
        >::new(move |_sender, args| {
            let Some(args) = args.as_ref() else {
                return Ok(());
            };
            let addr = args.BluetoothAddress().unwrap_or(0);
            if addr == 0 {
                return Ok(());
            }
            let rssi = args.RawSignalStrengthInDBm().unwrap_or(-127) as i32;
            let mut name = String::new();
            let mut svc = false;
            if let Ok(adv) = args.Advertisement() {
                if let Ok(n) = adv.LocalName() {
                    name = n.to_string_lossy();
                }
                if let Ok(list) = adv.ServiceUuids() {
                    let n = list.Size().unwrap_or(0);
                    for i in 0..n {
                        if let Ok(g) = list.GetAt(i) {
                            if g == svc_guid {
                                svc = true;
                                break;
                            }
                        }
                    }
                }
            }
            if let Ok(mut m) = map_cb.lock() {
                let e = m.entry(addr).or_insert(DevEntry {
                    addr,
                    name: String::new(),
                    rssi,
                    service: false,
                });
                if !name.is_empty() {
                    e.name = name;
                }
                e.rssi = rssi;
                if svc {
                    e.service = true;
                }
            }
            let _ = tx_cb.send(BtIn::Adv);
            Ok(())
        }))
        .map_err(emsg)?;
    watcher.Start().map_err(emsg)?;
    Ok(ScanState {
        all,
        watcher,
        map,
        last: String::new(),
    })
}

fn write_packet(ch: &GattCharacteristic, data: &[u8]) -> Result<(), String> {
    if data.len() > 512 {
        return Err("Слишком длинный пакет для BLE".to_string());
    }
    let writer = DataWriter::new().map_err(emsg)?;
    writer.WriteBytes(data).map_err(emsg)?;
    let buf = writer.DetachBuffer().map_err(emsg)?;
    let op = ch
        .WriteValueWithOptionAsync(&buf, GattWriteOption::WriteWithResponse)
        .map_err(emsg)?;
    let st = join_timeout(op, 8000).map_err(|e| format!("Ошибка записи GATT: {e}"))?;
    if st == GattCommunicationStatus::Success {
        Ok(())
    } else {
        Err(format!("Ошибка записи GATT: {}", gatt_status_text(st)))
    }
}

// Release WinRT resources in reverse order, including on setup errors.
struct Cleanup<F: Fn()>(F);
impl<F: Fn()> Drop for Cleanup<F> {
    fn drop(&mut self) { (self.0)(); }
}

fn check_cancel(rx: &Receiver<BtIn>) -> Result<(), String> {
    while let Ok(msg) = rx.try_recv() {
        if matches!(msg, BtIn::Close | BtIn::Cancel) {
            return Err("Синхронизация отменена".into());
        }
    }
    Ok(())
}

/// Найти GATT-сервис NoteClean обычным перечислением всех сервисов.
///
/// `GetGattServicesForUuid...` (ATT Find By Type Value) на Windows 11 и
/// Android-периферии может возвращать 0x80070016 / ERROR_BAD_COMMAND
/// («Устройство не опознает команду»), хотя сервис на месте. Перечисление
/// через Read By Group Type (без фильтра по UUID) работает надёжно, поэтому
/// и сервис, и характеристики ищем перебором.
fn find_nc_service(
    device: &BluetoothLEDevice,
    timeout_ms: u64,
) -> Result<Option<GattDeviceService>, String> {
    let op = device
        .GetGattServicesWithCacheModeAsync(BluetoothCacheMode::Uncached)
        .map_err(emsg)?;
    let res = join_timeout(op, timeout_ms)?;
    let status = res.Status().map_err(emsg)?;
    if status != GattCommunicationStatus::Success {
        return Err(gatt_status_text(status).to_string());
    }
    let services = res.Services().map_err(emsg)?;
    let n = services.Size().map_err(emsg)?;
    let want = service_uuid();
    let mut found: Option<GattDeviceService> = None;
    for i in 0..n {
        let svc = services.GetAt(i).map_err(emsg)?;
        let ours = svc.Uuid().map(|u| u == want).unwrap_or(false);
        if ours && found.is_none() {
            found = Some(svc);
        } else {
            let _ = svc.Close();
        }
    }
    Ok(found)
}

/// Проверка «на том конце ещё жив GATT-сервер NoteClean» для idle-пробы.
fn probe_nc_service(device: &BluetoothLEDevice, timeout_ms: u64) -> bool {
    match find_nc_service(device, timeout_ms) {
        Ok(Some(svc)) => {
            let _ = svc.Close();
            true
        }
        _ => false,
    }
}

/// Полный цикл подключения к выбранному устройству; блокирует рабочий поток
/// до закрытия/обрыва соединения или ошибки.
fn run_connection(
    addr: u64,
    name: &str,
    tx: &Sender<BtIn>,
    rx: &Receiver<BtIn>,
    emit: &Emit,
) -> Result<(), String> {
    let display = if name.is_empty() {
        format_addr(addr)
    } else {
        name.to_string()
    };
    emit(json!({ "t": "state", "s": "connecting", "msg": display }));

    /* Подключение как в надёжных WinRT-клиентах (bleak):
     *   1) BluetoothLEDevice.FromBluetoothAddressAsync;
     *   2) GattSession.FromDeviceIdAsync + MaintainConnection = true — Windows
     *      сам поднимает и держит BLE-соединение;
     *   3) только потом GetGattServices(Uncached).
     * Без GattSession/ MaintainConnection стек Windows 11 иногда отвечает на
     * первый же GetGattServices катастрофическим сбоем 0x8000FFFF или
     * 0x80070016. При сбое закрываем device+session, ждём и пробуем заново с
     * новым BluetoothLEDevice: «отравленный» после ошибки объект WinRT может
     * падать повторно. */
    let mut chosen: Option<(BluetoothLEDevice, Option<GattSession>, GattDeviceService)> = None;
    let mut last_err = String::new();
    let mut last_is_gatt = false;
    let mut no_service = false;
    check_cancel(rx)?;
    for attempt in 0..3u64 {
        if attempt > 0 {
            let pause = match attempt {
                1 => 400,
                2 => 900,
                _ => 1400,
            };
            thread::sleep(Duration::from_millis(pause));
        }
        if let Err(e) = check_cancel(rx) {
            return Err(e);
        }
        let op = match BluetoothLEDevice::FromBluetoothAddressAsync(addr) {
            Ok(op) => op,
            Err(e) => {
                last_err = format!("Не удалось открыть устройство {display}: {}", emsg(e));
                last_is_gatt = false;
                continue;
            }
        };
        let device = match join_timeout(op, 10000) {
            Ok(d) => d,
            Err(e) => {
                last_err = format!("Не удалось открыть устройство {display}: {e}");
                last_is_gatt = false;
                continue;
            }
        };
        if device.as_raw().is_null() {
            last_err = format!("Устройство {display} не найдено");
            last_is_gatt = false;
            continue;
        }
        let mut session: Option<GattSession> = None;
        if let Ok(dev_id) = device.BluetoothDeviceId() {
            if let Ok(op) = GattSession::FromDeviceIdAsync(&dev_id) {
                if let Ok(s) = join_timeout(op, 6000) {
                    if s.CanMaintainConnection().unwrap_or(false) {
                        let _ = s.SetMaintainConnection(true);
                        session = Some(s);
                    } else {
                        let _ = s.Close();
                    }
                }
            }
        }
        if let Err(e) = check_cancel(rx) {
            if let Some(s) = &session {
                let _ = s.SetMaintainConnection(false);
                let _ = s.Close();
            }
            let _ = device.Close();
            return Err(e);
        }
        match find_nc_service(&device, 9000) {
            Ok(Some(svc)) => {
                chosen = Some((device, session, svc));
                break;
            }
            Ok(None) => {
                no_service = true;
                if let Some(s) = &session {
                    let _ = s.SetMaintainConnection(false);
                    let _ = s.Close();
                }
                let _ = device.Close();
                break;
            }
            Err(e) => {
                last_err = e;
                last_is_gatt = true;
                if let Some(s) = &session {
                    let _ = s.SetMaintainConnection(false);
                    let _ = s.Close();
                }
                let _ = device.Close();
            }
        }
    }
    if no_service {
        return Err(
            "Это устройство не поддерживает NoteClean — выберите NoteClean в списке".to_string(),
        );
    }
    let Some((device, session, service)) = chosen else {
        return Err(if last_is_gatt {
            format!("Не удалось получить GATT-сервисы: {last_err}")
        } else {
            last_err
        });
    };

    // Порядок объявления: guard'ы срабатывают в обратном порядке —
    // сначала service.Close(), затем session, затем device.Close().
    let _device_guard = Cleanup(|| { let _ = device.Close(); });
    let _session_guard = Cleanup(|| {
        if let Some(s) = &session {
            let _ = s.SetMaintainConnection(false);
            let _ = s.Close();
        }
    });
    let _service_guard = Cleanup(|| { let _ = service.Close(); });
    let get_char = |uuid: GUID| -> Result<GattCharacteristic, String> {
        // Как и сервис, характеристики перечисляем без фильтра по UUID:
        // Find By Type Value с ненайденным UUID — тот же 0x80070016.
        check_cancel(rx)?;
        let op = service
            .GetCharacteristicsWithCacheModeAsync(BluetoothCacheMode::Uncached)
            .map_err(emsg)?;
        let result = join_timeout(op, 15000)?;
        let status = result.Status().map_err(emsg)?;
        if status != GattCommunicationStatus::Success {
            return Err(gatt_status_text(status).to_string());
        }
        let list = result.Characteristics().map_err(emsg)?;
        let n = list.Size().map_err(emsg)?;
        let mut found: Option<GattCharacteristic> = None;
        for i in 0..n {
            let ch = list.GetAt(i).map_err(emsg)?;
            let ours = ch.Uuid().map(|u| u == uuid).unwrap_or(false);
            if ours && found.is_none() {
                found = Some(ch);
            }
        }
        found.ok_or_else(|| {
            "Это устройство не поддерживает NoteClean — выберите NoteClean в списке".to_string()
        })
    };
    let notify = get_char(notify_uuid())?;
    let write = get_char(write_uuid())?;

    // входящие уведомления → фреймы
    let emit_frame = emit.clone();
    let received = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let activity = received.clone();
    let _vtok = notify
        .ValueChanged(&TypedEventHandler::<GattCharacteristic, GattValueChangedEventArgs>::new(
            move |_sender, args| {
                let Some(args) = args.as_ref() else {
                    return Ok(());
                };
                let Ok(buf) = args.CharacteristicValue() else {
                    return Ok(());
                };
                let Ok(reader) = DataReader::FromBuffer(&buf) else {
                    return Ok(());
                };
                let len = reader.UnconsumedBufferLength().unwrap_or(0) as usize;
                let mut v = vec![0u8; len];
                if len > 0 {
                    if reader.ReadBytes(&mut v).is_err() {
                        return Ok(());
                    }
                }
                let d = base64::engine::general_purpose::STANDARD.encode(&v);
                activity.store(true, std::sync::atomic::Ordering::Relaxed);
                emit_frame(json!({ "t": "frame", "d": d }));
                Ok(())
            },
        ))
        .map_err(emsg)?;

    let _notify_guard = Cleanup(|| { let _ = notify.RemoveValueChanged(_vtok); });
    // обрыв связи → сигнал рабочему циклу
    let tx_conn = tx.clone();
    let _ctok = device
        .ConnectionStatusChanged(&TypedEventHandler::<BluetoothLEDevice, IInspectable>::new(
            move |_sender, _args| {
                let _ = tx_conn.send(BtIn::InternalClosed);
                Ok(())
            },
        ))
        .map_err(emsg)?;

    let _conn_guard = Cleanup(|| { let _ = device.RemoveConnectionStatusChanged(_ctok); });
    check_cancel(rx)?;
    // подписка на уведомления (CCCD = Notify)
    let op = notify
        .WriteClientCharacteristicConfigurationDescriptorAsync(
            GattClientCharacteristicConfigurationDescriptorValue::Notify,
        )
        .map_err(emsg)?;
    let st = join_timeout(op, 10000)
        .map_err(|e| format!("Не удалось включить уведомления GATT: {e}"))?;
    if st != GattCommunicationStatus::Success {
        return Err(format!(
            "Не удалось включить уведомления GATT: {}",
            gatt_status_text(st)
        ));
    }

    /* согласованный ATT MTU (Windows поднимает его сам) — JS режет кадры под него */
    if let Some(s) = &session {
        if let Ok(pdu) = s.MaxPduSize() {
            if pdu >= 23 {
                emit(json!({ "t": "mtu", "mtu": pdu }));
            }
        }
    }

    emit(json!({ "t": "connected", "name": display }));

    loop {
        match rx.recv_timeout(Duration::from_secs(5)) {
            Err(RecvTimeoutError::Timeout) => {
                // The OS link can outlive the phone's GATT server (e.g. another
                // app is using it). Only probe after an idle interval.
                if received.swap(false, std::sync::atomic::Ordering::Relaxed) {
                    continue;
                }
                let alive = probe_nc_service(&device, 5000);
                if !alive {
                    emit(json!({ "t": "closed" }));
                    return Ok(());
                }
            }
            Ok(BtIn::Send { id, data }) => match write_packet(&write, &data) {
                Ok(()) => emit(json!({ "t": "sendDone", "id": id, "ok": true })),
                Err(e) => emit(json!({ "t": "sendDone", "id": id, "ok": false, "err": e })),
            },
            Ok(BtIn::Close) => {
                // Release the subscription even when Windows keeps the physical link open.
                if let Ok(op) = notify.WriteClientCharacteristicConfigurationDescriptorAsync(
                    GattClientCharacteristicConfigurationDescriptorValue::None,
                ) {
                    let _ = join_timeout(op, 2000);
                }
                emit(json!({ "t": "closed" }));
                return Ok(());
            }
            Ok(BtIn::InternalClosed) => {
                let connected = device
                    .ConnectionStatus()
                    .map(|s| s == BluetoothConnectionStatus::Connected)
                    .unwrap_or(false);
                if !connected {
                    emit(json!({ "t": "closed" }));
                    return Ok(());
                }
            }
            // во время соединения поиск/выбор/отмена не актуальны
            Ok(BtIn::Adv) | Ok(BtIn::Start { .. }) | Ok(BtIn::Select { .. }) | Ok(BtIn::Cancel) => {}
            Err(_) => {
                emit(json!({ "t": "closed" }));
                return Ok(());
            }
        }
    }
}

fn worker(rx: Receiver<BtIn>, tx: Sender<BtIn>, output: Emit) {
    let mut emit = output.clone();
    let mut scan: Option<ScanState> = None;

    loop {
        let msg = if scan.is_some() {
            match rx.recv_timeout(Duration::from_millis(150)) {
                Ok(m) => Some(m),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => break,
            }
        } else {
            match rx.recv() {
                Ok(m) => Some(m),
                Err(_) => break,
            }
        };

        if let Some(st) = scan.as_mut() {
            let snap = devices_json(&st.map.lock().unwrap(), st.all);
            let s = snap.to_string();
            if s != st.last {
                st.last = s;
                emit(snap);
            }
        }
        let Some(m) = msg else { continue; };

        match m {
            BtIn::Adv => {}
            BtIn::Start { all, attempt } => {
                let sink = output.clone();
                emit = Arc::new(move |mut event| {
                    event["attempt"] = json!(attempt);
                    sink(event);
                });
                if scan.is_some() {
                    emit(json!({ "t": "error", "msg": "Bluetooth: поиск или подключение уже выполняется" }));
                    continue;
                }
                match start_scan(&tx, &emit, all) {
                    Ok(st) => scan = Some(st),
                    Err(e) => {
                        let msg = if e.is_empty() { "Не удалось запустить поиск Bluetooth-устройств".to_string() } else { format!("Не удалось запустить поиск Bluetooth-устройств: {e}") };
                        emit(json!({ "t": "error", "msg": msg }));
                    }
                }
            }
            BtIn::Select { id } => {
                let Some(st) = scan.take() else {
                    emit(json!({ "t": "error", "msg": "Bluetooth: поиск устройств не запущен" }));
                    continue;
                };
                let Some(addr) = parse_addr(&id) else {
                    st.stop();
                    emit(json!({ "t": "error", "msg": "Bluetooth: некорректный идентификатор устройства" }));
                    continue;
                };
                let name = st.map.lock().ok().and_then(|m| m.get(&addr).map(|e| e.name.clone())).unwrap_or_default();
                st.stop();
                if let Err(msg) = run_connection(addr, &name, &tx, &rx, &emit) {
                    emit(json!({ "t": "error", "msg": msg }));
                }
            }
            BtIn::Cancel => {
                if let Some(st) = scan.take() {
                    st.stop();
                    emit(json!({ "t": "error", "msg": "User cancelled the requestDevice() chooser." }));
                }
            }
            BtIn::Close => {
                if let Some(st) = scan.take() {
                    st.stop();
                    emit(json!({ "t": "closed" }));
                }
                // во время соединения Close обрабатывает run_connection
            }
            BtIn::Send { .. } | BtIn::InternalClosed => {
                // вне соединения — игнорируем (устаревшие события)
            }
        }
    }
}

/// Запуск рабочего потока BLE. emit вызывается из потока-обработчика
/// (для отправки события в UI через EventLoopProxy).
pub fn spawn(emit: Emit) -> Sender<BtIn> {
    let (tx, rx) = mpsc::channel::<BtIn>();
    let tx_worker = tx.clone();
    thread::Builder::new()
        .name("nc-ble".to_string())
        .spawn(move || worker(rx, tx_worker, emit))
        .expect("не удалось запустить поток Bluetooth");
    tx
}
