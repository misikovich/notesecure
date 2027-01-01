/* NoteClean UI — bridge.js
 *
 * Абстракция над платформой: файловый IO и Bluetooth-транспорт.
 * Реализации подставляет оболочка:
 *   Windows (Electron preload): window.ncWin  = { read, write, list, delete, bt* }
 *   Android (MainActivity):    window.ncAndroid = { read, write, list, delete, bt* }
 *   Dev/браузер:               fallback на localStorage (для разработки UI).
 *
 * Все методы принимают/возвращают Uint8Array или строки — мосты кодируют
 * в base64 сами (JavascriptInterface работает только со строками/числами). */
(function (global) {
  'use strict';
  var NC = global.NC;
  var U = NC.util;
  var B = (NC.bridge = {});

  var impl = null;

  /* ---------- fallback: localStorage (dev) ---------- */
  var LS = {
    prefix: 'nc.',
    read: function (name) {
      var v = global.localStorage.getItem(LS.prefix + name);
      return v == null ? null : U.b64decode(v);
    },
    write: function (name, bytes) { global.localStorage.setItem(LS.prefix + name, U.b64encode(bytes)); },
    list: function () {
      var out = [], i;
      for (i = 0; i < global.localStorage.length; i++) {
        var k = global.localStorage.key(i);
        if (k.indexOf(LS.prefix) === 0) out.push(k.slice(LS.prefix.length));
      }
      return out;
    },
    remove: function (name) { global.localStorage.removeItem(LS.prefix + name); }
  };

  function detect() {
    if (global.ncWin && typeof global.ncWin.read === 'function') return 'win';
    if (global.ncAndroid && typeof global.ncAndroid.read === 'function') return 'android';
    return 'dev';
  }

  B.platform = 'dev';

  B.init = function () {
    B.platform = detect();
    /* Класс платформы на <body>: точка крепления CSS-оверрайдов
     * (на Android действует оформление в духе Google Keep). */
    if (global.document && global.document.body) {
      /* dev: ?skin=android shows the phone layout (Material 3) in a normal browser */
      var skin = B.platform === 'android';
      if (B.platform === 'dev') {
        try { skin = /[?&]skin=android\b/.test(global.location.search); } catch (e) { /* ignore */ }
      }
      global.document.body.classList.toggle('android', skin);
    }
    if (B.platform === 'win') {
      impl = {
        read: function (n) { return Promise.resolve(global.ncWin.read(n)); },
        /* контракт ncWin.write(name, bytes): принимает БАЙТЫ (сам кодирует
         * в base64 для IPC). Раньше здесь был лишний b64encode → двойное
         * кодирование и порча файла хранилища. */
        write: function (n, b) { return Promise.resolve(global.ncWin.write(n, b)); },
        list: function () { return Promise.resolve(global.ncWin.list()); },
        remove: function (n) { return Promise.resolve(global.ncWin.delete(n)); }
      };
    } else if (B.platform === 'android') {
      impl = {
        read: function (n) {
          var b64 = global.ncAndroid.read(n);
          return Promise.resolve(b64 ? U.b64decode(b64) : null);
        },
        write: function (n, b) { global.ncAndroid.write(n, U.b64encode(b)); return Promise.resolve(); },
        list: function () { return Promise.resolve(JSON.parse(global.ncAndroid.list() || '[]')); },
        remove: function (n) { global.ncAndroid.delete(n); return Promise.resolve(); }
      };
    } else {
      impl = {
        read: function (n) { return Promise.resolve(LS.read(n)); },
        write: function (n, b) { LS.write(n, b); return Promise.resolve(); },
        list: function () { return Promise.resolve(LS.list()); },
        remove: function (n) { LS.remove(n); return Promise.resolve(); }
      };
    }
    return B.platform;
  };

  /* ---------- файловый IO ---------- */
  B.read = function (name) { return impl.read(name); };
  B.write = function (name, bytes) { return impl.write(name, bytes); };
  B.list = function () { return impl.list(); };
  B.remove = function (name) { return impl.remove(name); };

  /* ---------- корень данных и папка сохранения ----------
   * roots() -> Promise<{ data, exports }>: реальные пути (Windows — абсолютные
   * пути в data/ и data/exports, Android — папка приложения и Download/NoteClean,
   * dev — относительные data и data/exports).
   * pickFolder(current, title) -> Promise<{ dir, label } | null>: выбор папки
   * автобэкапа только в Windows-версии (системный диалог, dir === label ===
   * путь); null — пользователь отменил. На Android и в dev отклоняется. */
  function cleanRoots(r) {
    if (!r || typeof r !== 'object') return null;
    return {
      data: r.data ? String(r.data) : '',
      exports: r.exports ? String(r.exports) : ''
    };
  }
  B.roots = function () {
    var fallback = {
      data: 'data',
      exports: B.platform === 'android' ? 'Download/NoteClean' : 'data/exports'
    };
    function done(r) {
      var out = cleanRoots(r);
      if (!out || (!out.data && !out.exports)) out = fallback;
      else {
        out.data = out.data || fallback.data;
        out.exports = out.exports || fallback.exports;
      }
      return out;
    }
    try {
      if (B.platform === 'win' && global.ncWin && typeof global.ncWin.paths === 'function') {
        return Promise.resolve(global.ncWin.paths()).then(done, function () { return done(null); });
      }
      if (B.platform === 'android' && global.ncAndroid && typeof global.ncAndroid.paths === 'function') {
        return Promise.resolve(done(JSON.parse(global.ncAndroid.paths() || 'null')));
      }
    } catch (e) { /* старый хост — относительные пути */ }
    return Promise.resolve(done(null));
  };

  B.pickFolder = function (current, title) {
    return new Promise(function (resolve, reject) {
      try {
        if (B.platform === 'win' && global.ncWin && typeof global.ncWin.pickFolder === 'function') {
          Promise.resolve(global.ncWin.pickFolder(String(current == null ? '' : current), String(title == null ? '' : title)))
            .then(function (r) {
              if (!r) { resolve(null); return; }
              resolve({ dir: String(r), label: String(r) });
            }, reject);
          return;
        }
      } catch (e) { reject(e); return; }
      reject(new Error('Выбор папки доступен только в Windows-версии.'));
    });
  };

  /* Разрешить/запретить скриншоты и запись экрана.
   * Android: FLAG_SECURE (по умолчанию запрещено — снимается по решению пользователя).
   * Windows: WDA_EXCLUDEFROMCAPTURE (по умолчанию защита выключена).
   * Возвращает boolean или Promise<boolean> — применилось ли. */
  B.setCapture = function (allow) {
    if (B.platform === 'android' && global.ncAndroid && global.ncAndroid.setCapture) {
      global.ncAndroid.setCapture(!!allow);
      return true;
    }
    if (B.platform === 'win' && global.ncWin && typeof global.ncWin.setCapture === 'function') {
      try { return global.ncWin.setCapture(!!allow); } catch (e) { return Promise.resolve(false); }
    }
    return false;
  };

  /* Цвет значков системных полос (Android): тёмные значки на светлой теме. */
  B.setSystemBars = function (light, bg) {
    if (B.platform === 'android' && global.ncAndroid && typeof global.ncAndroid.setSystemBars === 'function') {
      try { global.ncAndroid.setSystemBars(!!light, String(bg || '')); } catch (e) { /* старая оболочка */ }
    }
  };

  /* Палитра обоев Material You (Android 12+): JSON с тонами или null. */
  B.systemPalette = function () {
    if (B.platform !== 'android' || !global.ncAndroid || typeof global.ncAndroid.systemPalette !== 'function') return null;
    try {
      var p = JSON.parse(global.ncAndroid.systemPalette() || 'null');
      return p && p.a1 ? p : null;
    } catch (e) { return null; }
  };

  /* Автоблокировка: одно значение управляет и бездействием,
   * и блокировкой после сворачивания на Android. */
  B.setAutolock = function (sec) {
    if (B.platform === 'android' && global.ncAndroid && global.ncAndroid.setAutolock) {
      try { global.ncAndroid.setAutolock(sec | 0); } catch (e) { /* ignore */ }
    }
  };

  /* ============ Биометрия (только Android) ============
   * Java шифрует пароль профиля ключом Android Keystore (user-auth bound)
   * и расшифровывает его после успешного отпечатка/лица. Привязка — СВОЯ
   * на каждый профиль (profileId): у нескольких профилей они не перетирают
   * друг друга, и вход по биометрии открывает именно выбранный профиль. */
  var bioPending = null;
  function bioPid(id) {
    return (id === undefined || id === null || id === '') ? 'default' : String(id);
  }
  B._bioResult = function (json) {
    var r = json;
    try { if (typeof json === 'string') r = JSON.parse(json); } catch (e) { r = { ok: false, error: 'плохой ответ' }; }
    if (!r || typeof r !== 'object') r = { ok: false, error: 'пустой ответ биометрии' };
    /* Java иногда возвращает error: "null" (исключение без сообщения) —
     * показываем понятный текст вместо «Биометрия: null» */
    if (!r.ok) {
      var t = (r.error == null) ? '' : String(r.error).trim();
      if (!t || /^(null|undefined)$/i.test(t)) t = 'не удалось подтвердить личность';
      r.error = t;
    }
    var p = bioPending;
    bioPending = null;
    if (!p) return;
    /* ответ пришёл для другого профиля (успели переключиться) — не путаем привязки */
    if (r.profile != null && r.profile !== '' && String(r.profile) !== p.profile) {
      p.resolve({ ok: false, error: 'ответ биометрии относится к другому профилю' });
      return;
    }
    p.resolve(r);
  };
  function bioCall(method, profileId, arg, withArg) {
    return new Promise(function (res, rej) {
      if (B.platform !== 'android' || !global.ncAndroid || typeof global.ncAndroid[method] !== 'function') {
        rej(new Error('биометрия доступна только на Android'));
        return;
      }
      var pid = bioPid(profileId);
      bioPending = { resolve: res, reject: rej, profile: pid };
      try {
        /* Запросы №30/№34: WebView ищет Java-метод по имени И числу аргументов,
         * поэтому аргументов ровно столько, сколько объявлено в VaultBridge:
         * bioUnlock(String)/bioDisable(String) — 1, bioEnroll(String,String) — 2.
         * Никаких undefined в вызовах. */
        if (withArg) global.ncAndroid[method](pid, String(arg == null ? '' : arg));
        else global.ncAndroid[method](pid);
      } catch (e) { bioPending = null; rej(e); }
    });
  }
  B.bio = {
    /* статус привязки КОНКРЕТНОГО профиля */
    status: function (profileId) {
      if (B.platform !== 'android' || !global.ncAndroid) {
        return Promise.resolve({ available: false, enabled: false });
      }
      try {
        var pid = bioPid(profileId);
        return Promise.resolve({
          available: !!global.ncAndroid.bioAvailable(),
          enabled: !!global.ncAndroid.bioHasSecret(pid),
          profile: pid
        });
      } catch (e) { return Promise.resolve({ available: false, enabled: false }); }
    },
    enroll: function (profileId, password) {
      /* возвращаем весь ответ: при ошибке Java присылает понятный текст
       * («привязка устарела…»), а не только false */
      return bioCall('bioEnroll', profileId, password, true);
    },
    unlock: function (profileId) { return bioCall('bioUnlock', profileId, null, false); },
    disable: function (profileId) {
      if (B.platform === 'android' && global.ncAndroid && typeof global.ncAndroid.bioDisable === 'function') {
        return bioCall('bioDisable', profileId, null, false).then(function (r) { return r; },
          function () { return null; });
      }
      return Promise.resolve(null);
    }
  };

  /* ---------- Монотонное время с загрузки ОС (1.2.15) ----------
   * Android: SystemClock.elapsedRealtime() синхронно через ncAndroid.monoMs().
   * Windows: rpc ncWin.mono() → GetTickCount64(). Нет моста — null. */
  B.mono = function () {
    try {
      if (B.platform === 'android' && global.ncAndroid && typeof global.ncAndroid.monoMs === 'function') {
        var m = Number(global.ncAndroid.monoMs());
        if (isFinite(m)) return Promise.resolve(m);
      }
      if (B.platform === 'win' && global.ncWin && typeof global.ncWin.mono === 'function') {
        return Promise.resolve(global.ncWin.mono()).then(function (v) {
          return (typeof v === 'number' && isFinite(v)) ? v : null;
        }).catch(function () { return null; });
      }
    } catch (e) { /* ignore */ }
    return Promise.resolve(null);
  };

  /* Орфография (из нашего 1.3.1): вкл/выкл проверки + молодёжные и
   * интернет-слова из core/spell.js — в системный словарь Android
   * (UserDictionary). Windows — атрибут spellcheck на <html>. */
  B.setSpellCheck = function (on, words) {
    var arr = Array.isArray(words) ? words : [];
    try {
      if (B.platform === 'win' && global.ncWin && typeof global.ncWin.spell === 'function') {
        global.ncWin.spell(!!on, arr);
        return true;
      }
      if (B.platform === 'android' && global.ncAndroid && global.ncAndroid.setSpellCheck) {
        global.ncAndroid.setSpellCheck(!!on, JSON.stringify(arr));
        return true;
      }
    } catch (e) { /* мост недоступен — проверка работает без кастомного словаря */ }
    return false;
  };

  /* ---------- Буфер обмена (Android): Java ClipboardManager ----------
   * Нужен для контекст-меню форматирования на телефоне: navigator.clipboard
   * в WebView может быть недоступен, а document.execCommand('paste') запрещён.
   * На Windows остаётся прежний путь ncFmt (IPC clipRead/clipWrite). */
  B.clipRead = function () {
    if (B.platform === 'android' && global.ncAndroid && typeof global.ncAndroid.clipRead === 'function') {
      try {
        var s = global.ncAndroid.clipRead();
        return Promise.resolve(s == null ? '' : String(s));
      } catch (e) { return Promise.reject(e); }
    }
    return Promise.reject(new Error('буфер обмена недоступен'));
  };
  B.clipWrite = function (text) {
    if (B.platform === 'android' && global.ncAndroid && typeof global.ncAndroid.clipWrite === 'function') {
      try {
        global.ncAndroid.clipWrite(String(text == null ? '' : text));
        return Promise.resolve(true);
      } catch (e) { return Promise.resolve(false); }
    }
    return Promise.resolve(false);
  };

  /* ---------- Внешние ссылки → системный браузер ----------
   * Основной WebView никогда не уходит в сеть: http/https/mailto из заметок
   * отдаём оболочке (Windows — ShellExecute, Android — Intent.ACTION_VIEW). */
  B.openExternal = function (url) {
    url = String(url == null ? '' : url).trim();
    if (!/^(https?:\/\/|mailto:)/i.test(url)) return false;
    try {
      if (B.platform === 'win' && global.ncWin && global.ncWin.openExternal) global.ncWin.openExternal(url);
      else if (B.platform === 'android' && global.ncAndroid && global.ncAndroid.openExternal) global.ncAndroid.openExternal(url);
      else global.open(url, '_blank', 'noopener,noreferrer');
      return true;
    } catch (e) { return false; }
  };

  /* ---------- Bluetooth ----------
   * Роли: Windows = central (сканер), Android = периферия (advertiser+GATT).
   * Транспорт Engine: { send(Uint8Array)->Promise, onFrame(cb), close(), maxChunk }
   * Примечание: в Android JS-колбэки в Java не передаются — логи/фреймы
   * приходят через NC.bridge._btEvent(...) из Java (evaluateJavascript). */
  var cancelPeripheral;
  B.bt = {
    available: function () {
      if (B.platform === 'win') return Promise.resolve(!!(global.ncWin && global.ncWin.btAvailable));
      if (B.platform === 'android') {
        // Java-мост: btAvailable — функция (@JavascriptInterface), а не свойство
        try {
          return Promise.resolve(!!(global.ncAndroid && global.ncAndroid.btAvailable()));
        } catch (e) { return Promise.resolve(false); }
      }
      return Promise.resolve(false);
    },
    /* central: сканирует, находит устройство с сервисом NoteClean, подключается */
    connectCentral: function (onLog, opts) {
      if (B.platform !== 'win') return Promise.reject(new Error('Скан доступен только на Windows'));
      return Promise.resolve(global.ncWin.btConnect(onLog || function () {}, opts));
    },
    /* peripheral: стартует advertiser + GATT-сервер, ждёт подключения.
     * Промис резолвится handle'ом только после реального подключения central
     * (событие state:connected), иначе Android начинал передачу в никуда. */
    startPeripheral: function () {
      if (B.platform !== 'android') return Promise.reject(new Error('Роль периферии — на Android'));
      return new Promise(function (resolve, reject) {
        if (cancelPeripheral) return reject(new Error('Соединение Bluetooth уже запущено или выполняется поиск устройств'));
        var handle;
        try {
          if (!global.ncAndroid || !global.ncAndroid.btStart) throw new Error('Bluetooth-мост Android недоступен');
          handle = global.ncAndroid.btStart();
        } catch (e) { reject(e); return; }
        function finish(error) {
          unsub();
          cancelPeripheral = null;
          if (error) reject(error);
          else resolve(handle);
        }
        var unsub = B.onBtEvent(function (ev) {
          if (ev.t === 'state' && ev.s === 'connected') finish();
          else if (ev.t === 'error' || ev.t === 'closed') finish(new Error(ev.msg || 'Соединение закрыто'));
        });
        cancelPeripheral = function () { finish(new Error('Синхронизация отменена')); };
      });
    },
    /* остановка/закрытие с любой стороны */
    stop: function () {
      if (cancelPeripheral) cancelPeripheral();
      try {
        if (B.platform === 'win' && global.ncWin && global.ncWin.btStop) global.ncWin.btStop();
        if (B.platform === 'android' && global.ncAndroid && global.ncAndroid.btStop) global.ncAndroid.btStop();
      } catch (e) { /* ignore */ }
    }
  };

  /* Мосты Android принимают колбэки событий посредством регистрации имён:
   * ncAndroid.onBtEvent = fn(evtJson). На Windows preload вызывает колбэки напрямую.
   * Нормализуем: оболочка зовёт NC.bridge._btEvent(json). */
  B._btHandlers = [];
  B._btMtu = 0;
  B.onBtEvent = function (fn) {
    B._btHandlers.push(fn);
    return function () {
      var i = B._btHandlers.indexOf(fn);
      if (i >= 0) B._btHandlers.splice(i, 1);
    };
  };
  B._btEvent = function (json) {
    var ev = typeof json === 'string' ? JSON.parse(json) : json;
    if (ev && ev.t === 'mtu' && ev.mtu) B._btMtu = ev.mtu;
    if (ev && (ev.t === 'closed' || ev.t === 'error')) B._btMtu = 0;
    B._btHandlers.slice().forEach(function (f) { f(ev); });
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
