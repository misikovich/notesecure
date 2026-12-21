/* NoteClean UI — transport.js
 *
 * Адаптер: Bluetooth-мост (bridge.js) → интерфейс транспорта Engine:
 *   { send(Uint8Array) -> Promise, onFrame(cb), close(), maxChunk }
 *
 * События моста (NC.bridge.onBtEvent):
 *   {t:'state', s:'scanning'|'connecting'|'listening'|'connected'|'closed', msg}
 *   {t:'frame', d:'<base64>'}
 *   {t:'error', msg}
 *
 * Сторона задаётся ролью: central (Windows) шлёт h1 первым, peripheral
 * (Android) ждёт. В Engine это side 'A' / 'B' соответственно. */
(function (global) {
  'use strict';
  var NC = global.NC;
  var U = NC.util;
  var T = (NC.transport = {});

  /* Размер полезной части кадра по ATT MTU: кадр = 8 байт заголовка + payload,
   * GATT notify/write несёт не больше MTU-3 байт. Windows при подключении сам
   * поднимает MTU (обычно 247/517) и присылает {t:'mtu'}; пока MTU неизвестен,
   * считаем его минимальным (23) — 12 байт payload, чтобы кадр прошёл всегда. */
  var FRAME_HDR = 8;
  var MAX_GATT_FRAME = 512;
  function chunkForMtu(mtu) {
    var n = Number(mtu);
    if (!isFinite(n) || n < 23) n = 23;
    var att = Math.min(MAX_GATT_FRAME, Math.floor(n) - 3);
    return Math.max(1, att - FRAME_HDR);
  }

  /* Общий адаптер над handle'ом моста */
  function adapt(handle, onLog) {
    var handlers = [];
    var pendingFrames = [];
    var closed = false;
    var initialMtu = (handle && handle.mtu) || NC.bridge._btMtu || 23;
    var api = {
      maxChunk: chunkForMtu(initialMtu),
      send: null,
      onFrame: null,
      close: null,
      isClosed: function () { return closed; }
    };
    var unsub = NC.bridge.onBtEvent(function (ev) {
      if (ev.t === 'frame') {
        var bytes = U.b64decode(ev.d);
        if (handlers.length) handlers.forEach(function (h) { h(bytes); });
        else if (!closed && pendingFrames.length < 256) pendingFrames.push(bytes);
      } else if (ev.t === 'mtu') {
        api.maxChunk = chunkForMtu(ev.mtu);
        if (onLog) onLog('MTU: ' + ev.mtu + ' → полезная часть кадра ' + api.maxChunk + ' Б');
      } else if (ev.t === 'state') {
        if (onLog) onLog(ev.s + (ev.msg ? ': ' + ev.msg : ''));
      } else if (ev.t === 'error') {
        if (onLog) onLog('ошибка: ' + (ev.msg || 'неизвестная'));
      } else if (ev.t === 'closed') {
        closed = true;
      }
    });
    api.send = function (bytes) {
      if (closed) return Promise.reject(new Error('Соединение закрыто'));
      var res;
      try { res = handle.send(U.b64encode(bytes)); }
      catch (e) { return Promise.reject(e); }
      /* Android BleHandle.send возвращает boolean; false = пакет не ушёл */
      if (res === false) return Promise.reject(new Error('Не удалось отправить BLE-пакет'));
      return Promise.resolve(res);
    };
    api.onFrame = function (cb) {
      handlers.push(cb);
      if (pendingFrames.length) {
        var q = pendingFrames;
        pendingFrames = [];
        q.forEach(function (b) { cb(b); });
      }
    };
    api.close = function () {
      if (closed) return;
      closed = true;
      pendingFrames = [];
      handlers = [];
      try { handle.close(); } catch (e) { /* ignore */ }
      if (unsub) { try { unsub(); } catch (e) { /* ignore */ } }
    };
    return api;
  }

  /* Windows: центральный узел — сканирует и подключается к Android */
  T.connectCentral = function (onLog, opts) {
    return NC.bridge.bt.connectCentral(onLog, opts).then(function (handle) {
      return adapt(handle, onLog);
    });
  };

  /* Android: периферия — рекламируется и принимает подключение */
  T.startPeripheral = function (onLog) {
    return NC.bridge.bt.startPeripheral(onLog).then(function (handle) {
      return adapt(handle, onLog);
    });
  };

  /* Транспорт «на лету» для симулятора: два движка соединяются напрямую */
  T.loopbackPair = function () { return NC.sync.Loopback.pair(); };
})(typeof globalThis !== 'undefined' ? globalThis : this);
