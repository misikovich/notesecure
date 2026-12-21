/* NoteClean — shell/win.js (страница Electron, main world)
 *
 * Собирает window.ncWin, который ищет bridge.js:
 *   - файловый IO — через preload-мост window.ncFile (IPC, base64);
 *   - Bluetooth — Web Bluetooth central (navigator.bluetooth): скан →
 *     подключение к устройству, рекламирующему сервис NoteClean → GATT-фреймы.
 *
 * GATT-сервис (те же UUID на Android-периферии):
 *   service  6e400001-…  NoteClean Sync
 *   char     6e400002-…  central → peripheral (запись фреймов)
 *   char     6e400003-…  peripheral → central (уведомления: входящие фреймы)
 *
 * Ничего не делает, если страница запущена не в Electron (dev-браузер). */
(function (global) {
  'use strict';
  if (!global.ncFile) return; /* не Electron */

  var SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
  var CHAR_WRITE = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
  var CHAR_NOTIFY = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

  /* ---- base64 <-> bytes (без зависимостей от порядка загрузки) ---- */
  function b64FromBytes(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }
  function bytesFromB64(b64) {
    var s = atob(b64);
    var out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  function pushEvent(ev) {
    var NC = global.NC;
    if (NC && NC.bridge && NC.bridge._btEvent) NC.bridge._btEvent(ev);
  }

  /* ---- текущее соединение (для btStop) ---- */
  var current = null; /* {device} */

  var btAvailable = typeof navigator !== 'undefined' && !!navigator.bluetooth;

  global.ncWin = {
    /* ===== файловый IO (bytes on the boundary) ===== */
    read: function (name) {
      return global.ncFile.read(name).then(function (b64) {
        return b64 == null ? null : bytesFromB64(b64);
      });
    },
    write: function (name, bytes) {
      return global.ncFile.write(name, b64FromBytes(bytes));
    },
    list: function () {
      return global.ncFile.list();
    },
    delete: function (name) {
      return global.ncFile.delete(name);
    },

    /* ===== Bluetooth central ===== */
    btAvailable: btAvailable,

    btConnect: function (onLog, opts) {
      if (!btAvailable) {
        return Promise.reject(new Error('Web Bluetooth недоступен в этой системе'));
      }
      var log = onLog || function () {};
      var all = !!(opts && opts.all);
      log(all ? 'поиск среди всех Bluetooth-устройств…' : 'поиск устройств NoteClean…');
      pushEvent({ t: 'state', s: 'scanning' });
      /* Запрос №28: фильтр по 128-битному UUID в scan response на Windows
       * иногда не срабатывает — тогда список пуст. acceptAllDevices показывает
       * все BLE-устройства, пользователь выбирает NoteClean по имени. */
      var request = all
        ? navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: [SERVICE] })
        : navigator.bluetooth.requestDevice({
            filters: [{ services: [SERVICE] }],
            optionalServices: [SERVICE]
          });
      return request.then(function (device) {
        log('найдено: ' + (device.name || device.id));
        pushEvent({ t: 'state', s: 'connecting', msg: device.name || device.id });
        device.addEventListener('gattserverdisconnected', function () {
          if (current && current.device === device) current = null;
          pushEvent({ t: 'closed' });
        });
        return device.gatt.connect().then(function (server) {
          return server.getPrimaryService(SERVICE).catch(function () {
            try { device.gatt.disconnect(); } catch (e) { /* ignore */ }
            throw new Error('Это устройство не поддерживает NoteClean — выберите NoteClean в списке');
          });
        }).then(function (service) {
          return Promise.all([
            service.getCharacteristic(CHAR_NOTIFY),
            service.getCharacteristic(CHAR_WRITE)
          ]);
        }).then(function (chars) {
          var notifyChar = chars[0], writeChar = chars[1];
          return notifyChar.startNotifications().then(function () {
            notifyChar.addEventListener('characteristicvaluechanged', function (ev) {
              var v = ev.target.value; /* DataView */
              var bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
              pushEvent({ t: 'frame', d: b64FromBytes(bytes) });
            });
            current = { device: device };
            pushEvent({ t: 'state', s: 'connected', msg: device.name || device.id });
            log('соединение установлено');
            return {
              send: function (b64) {
                /* writeValueWithoutResponse — без ACK, быстрее; фрейм ≤180 Б
                 * укладывается в ATT MTU после negotiate на обеих сторонах */
                return writeChar.writeValueWithoutResponse(bytesFromB64(b64));
              },
              close: function () {
                try { device.gatt.disconnect(); } catch (e) { /* ignore */ }
                if (current && current.device === device) current = null;
              }
            };
          });
        });
      }).catch(function (e) {
        pushEvent({ t: 'error', msg: e.message || String(e) });
        throw e;
      });
    },

    btStop: function () {
      if (current) {
        try { current.device.gatt.disconnect(); } catch (e) { /* ignore */ }
        current = null;
      }
    }
  };

  /* Орфография (запрос №13): словари принадлежат main-процессу Electron —
   * сюда прокидываем включение и молодёжные слова через preload-мост ncSpell. */
  if (global.ncSpell && typeof global.ncSpell.enable === 'function') {
    global.ncWin.spell = function (on, words) {
      try {
        return Promise.resolve(global.ncSpell.enable(!!on, words || []));
      } catch (e) { return Promise.resolve(null); }
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
