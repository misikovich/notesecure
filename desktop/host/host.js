/* NoteClean — host/host.js (Rust-хост, WebView2)
 *
 * Инициализационный скрипт (выполняется до скриптов страницы): даёт
 * странице window.ncWin / window.ncFmt поверх IPC wry (postMessage → Rust).
 *
 *   окно.ncWin:
 *     read(name) -> Promise<Uint8Array|null>   (base64 по IPC)
 *     write(name, bytes) -> Promise<true>
 *     list() -> Promise<string[]>
 *     delete(name) -> Promise<bool>
 *     openExternal(url)                        (ссылка → системный браузер)
 *     setCapture(allow) -> Promise<boolean>    (скрыть окно от скриншотов/записи экрана)
 *     spellCheck(word) -> Promise<{available, misspelled, suggestions[]}> (проверка слова)
 *     spellCheckMany(words) -> Promise<{available, flags[]}> (пакет слов для подчёркиваний)
 *     spellAdd(word) -> Promise<boolean>       (добавить слово в data/spell-user.txt)
 *     btAvailable: bool
 *     btConnect(onLog, opts) -> Promise<{send(b64), close()}>
 *     btStop()
 *   window.ncFmt: clipRead() -> Promise<string>, clipWrite(text) -> Promise<bool>
 *
 * Выбор BLE-устройства (аналог requestDevice + chooser Web Bluetooth):
 * Rust сканирует эфир (WinRT BluetoothLEAdvertisementWatcher) и присылает
 * события {t:'devices', list:[{id,name,rssi,service}]}; этот скрипт рисует
 * оверлей поверх UI (CSS с nc-хоста /host/picker.css). Выбор → btSelect,
 * отмена/Esc → btCancel → Rust отвечает ошибкой с "cancelled", которую
 * syncui.js/profilexfer.js показывают как «Устройство не выбрано».
 *
 * События от Rust приходят через window.NC_HOST._btEvent(ev):
 *   {t:'devices', list}            список найденных устройств
 *   {t:'state', s, msg}            scanning/connecting/connected
 *   {t:'connected'}                GATT готов, btConnect резолвится handle'ом
 *   {t:'frame', d:<base64>}        входящее уведомление (фрейм от Android)
 *   {t:'sendDone', id, ok, err}    результат записи в write-характеристику
 *   {t:'closed'}                   соединение закрыто
 *   {t:'error', msg}               ошибка (в т.ч. отмена выбора)
 *   {t:'log', msg}                 текст в onLog
 */
(function (global) {
  'use strict';
  if (global.ncWin && global.ncWin.__ncNative) return;

  var doc = global.document;
  var pending = {};
  var seq = 1;

  /* ---------- base64 <-> bytes ---------- */
  function b64FromBytes(bytes) {
    var s = '', CH = 0x8000, u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    for (var i = 0; i < u8.length; i += CH) {
      s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + CH)));
    }
    return btoa(s);
  }
  function bytesFromB64(b64) {
    var s = atob(b64), out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  function errText(e) { return String((e && e.message) || e || 'ошибка'); }

  /* ---------- IPC к Rust (wry): один канал запрос/ответ ---------- */
  function post(obj) {
    var s = JSON.stringify(obj);
    if (global.ipc && typeof global.ipc.postMessage === 'function') {
      global.ipc.postMessage(s);
    } else if (global.chrome && global.chrome.webview && typeof global.chrome.webview.postMessage === 'function') {
      global.chrome.webview.postMessage(s);
    } else {
      throw new Error('IPC-мост недоступен');
    }
  }
  function rpc(cmd, a) {
    return new Promise(function (resolve, reject) {
      var id = seq++;
      pending[id] = { resolve: resolve, reject: reject };
      try { post({ id: id, cmd: cmd, a: a === undefined ? null : a }); }
      catch (e) { delete pending[id]; reject(e); }
    });
  }

  global.NC_HOST = {
    /* ответ Rust: id запроса + JSON-строка {ok:true,r} | {ok:false,e} */
    _reply: function (id, json) {
      var p = pending[id];
      if (!p) return;
      delete pending[id];
      var r;
      try { r = typeof json === 'string' ? JSON.parse(json) : json; }
      catch (e) { p.reject(new Error('повреждённый ответ хоста')); return; }
      if (r && r.ok) p.resolve(r.r === undefined ? null : r.r);
      else p.reject(new Error((r && r.e) || 'ошибка хоста'));
    },
    _btEvent: function (ev) { if (ev && typeof ev === 'object') btEvent(ev); },
    rpc: rpc
  };

  function pushEvent(ev) {
    try {
      var NC = global.NC;
      if (NC && NC.bridge && typeof NC.bridge._btEvent === 'function') NC.bridge._btEvent(ev);
    } catch (e) { /* подписчиков ещё нет — не мешаем */ }
  }

  /* =================== BLE-централь (UI выбора устройства) =================== */
  var bt = {
    attempt: 0,
    frames: [],
    active: false,
    connected: false,
    phase: 'idle',        /* idle | scan | connect | connected */
    onLog: null,
    resolve: null,
    reject: null,
    sendSeq: 1,
    sendPending: {},
    timer: null,
    mtu: 0
  };
  var devices = [];
  var picker = null;
  var keyHandler = null;

  function ensurePickerCss() {
    if (!doc || !doc.head || doc.getElementById('nc-pick-css')) return;
    var link = doc.createElement('link');
    link.id = 'nc-pick-css';
    link.rel = 'stylesheet';
    link.href = '/host/picker.css';
    doc.head.appendChild(link);
  }

  // Load the themed picker before its first frame, even on a cold start.
  if (doc) {
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', ensurePickerCss, { once: true });
    else ensurePickerCss();
  }

  function mk(tag, cls, text) {
    var el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function closePickerDom() {
    if (keyHandler) {
      try { global.removeEventListener('keydown', keyHandler, true); } catch (e) { /* ignore */ }
      keyHandler = null;
    }
    if (picker && picker.back && picker.back.parentNode) picker.back.parentNode.removeChild(picker.back);
    picker = null;
  }

  function signalLabel(rssi) {
    if (typeof rssi !== 'number' || rssi <= -127) return '';
    if (rssi >= -60) return 'сильный сигнал';
    if (rssi >= -80) return 'средний сигнал';
    return 'слабый сигнал';
  }

  function renderPicker() {
    if (!picker) return;
    var list = picker.list;
    while (list.firstChild) list.removeChild(list.firstChild);
    if (!devices.length) {
      list.appendChild(mk('div', 'nc-pick-empty',
        'Устройства не найдены… Убедитесь, что на телефоне открыт раздел синхронизации, и подождите немного.'));
      return;
    }
    devices.slice().sort(function (a, b) { return (b.rssi | 0) - (a.rssi | 0); }).forEach(function (d) {
      var item = mk('button', 'nc-pick-item' + (d.service ? ' nc-pick-nc' : ''));
      item.type = 'button';
      item.setAttribute('data-id', d.id);
      var left = mk('span', 'nc-pick-left');
      left.appendChild(mk('span', 'nc-pick-name', d.name || d.id));
      left.appendChild(mk('span', 'nc-pick-sub', (d.service ? 'NoteClean · ' : '') + d.id));
      item.appendChild(left);
      var rssi = mk('span', 'nc-pick-rssi');
      rssi.appendChild(mk('span', 'nc-pick-dbm', typeof d.rssi === 'number' ? d.rssi + ' дБм' : ''));
      var sig = signalLabel(d.rssi);
      if (sig) rssi.appendChild(mk('span', 'nc-pick-sig', sig));
      item.appendChild(rssi);
      item.addEventListener('click', function () { selectDevice(d); });
      list.appendChild(item);
    });
  }

  function openPicker(all) {
    ensurePickerCss();
    closePickerDom();
    if (!doc || !doc.body) return;
    var back = mk('div', 'nc-pick-backdrop');
    back.setAttribute('role', 'dialog');
    back.setAttribute('aria-modal', 'true');
    var panel = mk('div', 'nc-pick-panel');
    var head = mk('div', 'nc-pick-head');
    head.appendChild(mk('div', 'nc-pick-title', 'Выбор Bluetooth-устройства'));
    head.appendChild(mk('div', 'nc-pick-hint', all
      ? 'Идёт поиск среди всех BLE-устройств. Выберите NoteClean в списке.'
      : 'Идёт поиск устройств NoteClean. Включите синхронизацию на телефоне и выберите его в списке.'));
    panel.appendChild(head);
    var list = mk('div', 'nc-pick-list');
    panel.appendChild(list);
    var foot = mk('div', 'nc-pick-foot');
    var cancel = mk('button', 'nc-pick-cancel', 'Отмена');
    cancel.type = 'button';
    cancel.addEventListener('click', function () { cancelPicker(); });
    foot.appendChild(cancel);
    panel.appendChild(foot);
    back.appendChild(panel);
    back.addEventListener('mousedown', function (ev) { if (ev.target === back) cancelPicker(); });
    doc.body.appendChild(back);
    picker = { back: back, list: list, cancel: cancel };
    keyHandler = function (ev) {
      if (ev.key === 'Escape' || ev.key === 'Esc' || ev.keyCode === 27) {
        ev.preventDefault();
        cancelPicker();
      }
    };
    global.addEventListener('keydown', keyHandler, true);
    renderPicker();
  }

  function selectDevice(d) {
    if (!bt.active || bt.phase !== 'scan' || !picker) return;
    bt.phase = 'connect';
    closePickerDom();
    if (typeof bt.onLog === 'function') { try { bt.onLog('найдено: ' + (d.name || d.id)); } catch (e) {} }
    rpc('btSelect', { id: d.id }).catch(function (e) { btFail(errText(e)); });
  }

  function cancelPicker() {
    if (!picker || !bt.active || bt.phase !== 'scan') { closePickerDom(); return; }
    closePickerDom();
    devices = [];
    rpc('btCancel', null).catch(function () {});
    btFail('User cancelled the requestDevice() chooser.');
  }

  function clearTimer() {
    if (bt.timer) { clearTimeout(bt.timer); bt.timer = null; }
  }

  function rejectSends(msg) {
    Object.keys(bt.sendPending).forEach(function (k) {
      var p = bt.sendPending[k];
      delete bt.sendPending[k];
      try { p.reject(new Error(msg)); } catch (e) { /* ignore */ }
    });
  }

  function btFail(msg) {
    closePickerDom();
    clearTimer();
    var was = bt.active, rej = bt.reject;
    bt.active = false;
    bt.connected = false;
    bt.phase = 'idle';
    bt.resolve = null;
    bt.reject = null;
    bt.onLog = null;
    bt.mtu = 0;
    rejectSends(msg);
    if (was && rej) { try { rej(new Error(msg)); } catch (e) { /* ignore */ } }
  }

  function btConnect(onLog, opts) {
    if (!ncWin.btAvailable) return Promise.reject(new Error('Web Bluetooth недоступен в этой системе'));
    if (bt.active) return Promise.reject(new Error('Соединение Bluetooth уже запущено или выполняется поиск устройств'));
    var log = typeof onLog === 'function' ? onLog : function () {};
    var all = !!(opts && opts.all);
    devices = [];
    var attempt = ++bt.attempt;
    bt.frames = [];
    bt.active = true;
    bt.connected = false;
    bt.phase = 'scan';
    bt.onLog = log;
    bt.sendPending = {};
    bt.sendSeq = 1;
    bt.mtu = 0;
    try { log(all ? 'поиск среди всех Bluetooth-устройств…' : 'поиск устройств NoteClean…'); } catch (e) { /* ignore */ }
    pushEvent({ t: 'state', s: 'scanning' });
    openPicker(all);
    return new Promise(function (resolve, reject) {
      bt.resolve = resolve;
      bt.reject = reject;
      bt.timer = setTimeout(function () {
        if (bt.active && bt.phase !== 'connected') {
          rpc(bt.phase === 'scan' ? 'btCancel' : 'btClose', null).catch(function () {});
          btFail('Не удалось подключиться: время ожидания истекло');
        }
      }, 120000);
      rpc('btStart', { all: all, attempt: attempt }).catch(function (e) { if (attempt === bt.attempt) btFail(errText(e)); });
    });
  }

  function stopConnection() {
    if (!bt.active) return;
    rpc('btClose', null).catch(function () {});
    btFail('Синхронизация отменена');
  }

  function btEvent(ev) {
    if (!bt.active || ev.attempt !== bt.attempt) return;
    if (ev.t === 'devices') {
      if (picker) { devices = Array.isArray(ev.list) ? ev.list : []; renderPicker(); }
      return;
    }
    if (ev.t === 'sendDone') {
      var sp = bt.sendPending[ev.id];
      if (sp) {
        delete bt.sendPending[ev.id];
        if (ev.ok) sp.resolve(true);
        else sp.reject(new Error(ev.err || 'ошибка записи GATT'));
      }
      return;
    }
    if (ev.t === 'log') {
      if (typeof bt.onLog === 'function') { try { bt.onLog(String(ev.msg || '')); } catch (e) {} }
      return;
    }
    if (ev.t === 'state') {
      var st = { t: 'state', s: String(ev.s || '') };
      if (ev.msg != null) st.msg = String(ev.msg);
      if (st.s === 'connecting') { closePickerDom(); bt.phase = 'connect'; }
      pushEvent(st);
      return;
    }
    if (ev.t === 'mtu') {
      bt.mtu = Number(ev.mtu) || 0;
      pushEvent({ t: 'mtu', mtu: bt.mtu });
      return;
    }
    if (ev.t === 'frame') {
      if (!bt.connected && bt.frames.length < 256) bt.frames.push(String(ev.d || ''));
      else pushEvent({ t: 'frame', d: String(ev.d || '') });
      return;
    }
    if (ev.t === 'connected') {
      clearTimer();
      var attempt = bt.attempt;
      bt.phase = 'connected';
      bt.connected = true;
      if (typeof bt.onLog === 'function') { try { bt.onLog('соединение установлено'); } catch (e) {} }
      var res = bt.resolve;
      bt.resolve = null;
      bt.reject = null;
      if (res) {
        res({
          frames: bt.frames,
          mtu: bt.mtu || 23,
          send: function (b64) {
            return new Promise(function (resolve, reject) {
              if (!bt.connected || attempt !== bt.attempt) { reject(new Error('Соединение закрыто')); return; }
              var id = bt.sendSeq++;
              bt.sendPending[id] = { resolve: resolve, reject: reject };
              rpc('btSend', { id: id, d: String(b64) }).catch(function (e) {
                delete bt.sendPending[id];
                reject(e);
              });
            });
          },
          close: function () {
            if (attempt === bt.attempt) stopConnection();
          }
        });
      }
      return;
    }
    if (ev.t === 'closed') {
      var wasActive = bt.active || bt.connected;
      btFail('Соединение закрыто');
      if (wasActive) pushEvent({ t: 'closed' });
      return;
    }
    if (ev.t === 'error') {
      var msg = String(ev.msg || 'неизвестная ошибка');
      pushEvent({ t: 'error', msg: msg });
      btFail(msg);
      return;
    }
  }

  /* =================== ncWin / ncFmt =================== */
  var ncWin = {
    __ncNative: true,
    read: function (name) {
      return rpc('read', { name: String(name) }).then(function (b64) {
        return b64 == null ? null : bytesFromB64(b64);
      });
    },
    write: function (name, bytes) {
      return rpc('write', { name: String(name), b64: b64FromBytes(bytes) });
    },
    list: function () { return rpc('list', null); },
    delete: function (name) { return rpc('delete', { name: String(name) }); },
    btAvailable: true,
    btConnect: btConnect,
    btStop: function () {
      if (picker) { cancelPicker(); return; }
      stopConnection();
    },
    /* сохранение экспорта напрямую в data/exports (без браузерного download-
     * механизма WebView2: иначе при нескольких сохранениях он показывает
     * запрос «Сайт http://nc.localhost хочет загрузить несколько файлов»).
     * dir (необязательно) — выбранная пользователем абсолютная папка автобэкапа;
     * без неё файл пишется в data/exports. */
    saveExport: function (name, b64, dir) {
      var a = { name: String(name), d: String(b64) };
      if (dir) a.dir = String(dir);
      return rpc('saveExport', a)
        .then(function (r) { return r !== false; });
    },
    /* реальные пути данных и экспорта для блока «Резервная копия» */
    paths: function () { return rpc('fileRoots', null); },
    /* системный диалог выбора папки (IFileOpenDialog); null — отмена */
    pickFolder: function (current, title) {
      return rpc('pickFolder', { current: String(current == null ? '' : current), title: String(title == null ? '' : title) });
    },
    /* скриншоты и запись экрана: allow=false — скрыть окно от захвата
     * (WDA_EXCLUDEFROMCAPTURE, Windows 10 2004+); true — вернуть как обычно.
     * Возвращает true, если система применила настройку. */
    setCapture: function (allow) {
      return rpc('setCapture', { allow: !!allow })
        .then(function (r) { return r !== false; })
        .catch(function () { return false; });
    },
    /* монотонное время с загрузки ОС (GetTickCount64) — якорь тайм-аута входа */
    mono: function () { return rpc('monoNow', null).catch(function () { return null; }); },
    /* орфография: системный проверщик Windows только читает словари
     * (ISpellChecker); «Добавить в словарь» пишет в портативный
     * data/spell-user.txt. При сбое/недоступности — безопасный ответ
     * (меню правки, без подчёркиваний). */
    spellCheck: function (word) {
      return rpc('spellCheck', { word: String(word == null ? '' : word) })
        .catch(function () { return { available: false, misspelled: false, suggestions: [] }; });
    },
    spellCheckMany: function (words) {
      var arr = Array.isArray(words) ? words.slice(0, 1000).map(function (w) {
        return String(w == null ? '' : w);
      }) : [];
      return rpc('spellCheckMany', { words: arr })
        .then(function (r) {
          return {
            available: !!(r && r.available),
            flags: (r && Array.isArray(r.flags)) ? r.flags : []
          };
        })
        .catch(function () { return { available: false, flags: [] }; });
    },
    spellAdd: function (word) {
      return rpc('spellAdd', { word: String(word == null ? '' : word) })
        .then(function (r) { return !!(r && r.ok); })
        .catch(function () { return false; });
    },
    /* внешняя ссылка — в системный браузер */
    openExternal: function (url) {
      return rpc('openExternal', { url: String(url == null ? '' : url) }).catch(function () { return false; });
    }
  };
  global.ncWin = ncWin;

  global.ncFmt = {
    clipRead: function () { return rpc('clipRead', null).catch(function () { return ''; }); },
    clipWrite: function (t) {
      return rpc('clipWrite', { text: String(t == null ? '' : t) }).catch(function () { return false; });
    }
  };

  /* доступность BLE-адаптера (асинхронно, к моменту клика уже известно) */
  try {
    rpc('btInfo', null).then(function (r) {
      if (r && typeof r.available === 'boolean') ncWin.btAvailable = r.available;
    }).catch(function () { /* останется оптимистичное true */ });
  } catch (e) { /* ignore */ }

  /* сигнал хосту «страница загружена» — окно показывается без мигания */
  if (doc) {
    var readySent = false;
    var sendReady = function () {
      if (readySent) return;
      readySent = true;
      rpc('ready', null).catch(function () {});
    };
    if (doc.readyState === 'complete') {
      global.setTimeout(sendReady, 0);
    } else {
      global.addEventListener('load', function () { global.setTimeout(sendReady, 0); });
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
