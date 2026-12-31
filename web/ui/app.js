/* NoteClean UI — app.js
 *
 * Авторы: Zентриzт, misikovich · СЕРКЕТНЫЙ ДИПСИК API
 * Загрузка приложения: выбор экрана (создание/блокировка), разблокировка,
 * автосохранение, автоблокировка, навигация, модалки/тосты, общий контекст
 * (App.vault / App.store / App.ident / App.trusted). */
(function (global) {
  'use strict';
  var NC = global.NC;
  var U = NC.util;
  var C = NC.crypto;

  /* Имена файлов зависят от активного профиля (см. раздел «Профили»):
   *   профиль по умолчанию → vault.nce / local.nce (совместимость со старыми данными)
   *   остальные профили    → vault.<id>.nce / local.<id>.nce
   * Реестр профилей — profiles.json (паролей не хранит; для профиля «без
   * пароля» там только флаг nopw — сам пароль пустой и нигде не хранится;
   * старые профили с полем auto — случайный ключ — поддерживаются). */
  var PROFILES_FILE = 'profiles.json';

  var App = global.App = {
    VERSION: '2.13.1',    /* версия приложения — меняется с каждым апдейтом */
    vault: null,
    store: null,
    ident: null,
    trusted: {},          /* {idB64: {name, added}} */
    deviceName: '',
    deviceId: '',
    view: 'notes',
    profileId: 'default',
    profiles: [{ id: 'default', name: 'Основное', created: 0 }],
    forgottenProfiles: [], /* «убраны из списка»: файлы остаются, id не восстанавливаем */
    _saveTimer: null,
    _lockTimer: null,
    _dirtyLock: false,
    _vaultCache: null,    /* {file, bytes} — зашифрованные байты с экрана входа */
    _inEnter: false,      /* вход в приложение: лог входа не должен слать лишний render */
    _attempts: null,      /* счётчики неудачных попыток входа (attempts.json) */
    _attemptsP: null,
    _lkBusy: false,       /* идёт проверка пароля на экране блокировки */
    _pwTimer: null        /* таймер обратного отсчёта тайм-аута */
  };

  function vaultFileFor(id) {
    return id === 'default' ? 'vault.nce' : 'vault.' + id + '.nce';
  }
  function localFileFor(id) {
    return id === 'default' ? 'local.nce' : 'local.' + id + '.nce';
  }
  function vaultFile() { return vaultFileFor(App.profileId); }
  function localFile() { return localFileFor(App.profileId); }
  App.vaultFile = vaultFile;

  /* ============ Защита от перебора пароля ============
   * Счётчик неудачных попыток ведётся отдельно по каждому профилю и
   * сохраняется в attempts.json рядом с vault (data/profiles/attempts.json;
   * на Android — во внутренней папке profiles). Первые PW_FREE ошибки
   * показывают «Неверный пароль» без паузы, дальше включается тайм-аут:
   * 5 с, 10 с, 20 с, 40 с, 80 с, 160 с, 300 с (максимум 5 минут).
   * Успешный вход сбрасывает счётчик. Это защита от перебора с экрана
   * (в т.ч. после перезапуска приложения), а не от офлайн-перебора
   * скопированного файла — там работает Argon2id (64 МиБ, t=3). */
  var ATTEMPTS_FILE = 'attempts.json';
  var PW_FREE = 3;        /* первые 3 ошибки — без паузы */
  var PW_BASE_MS = 5000;  /* 3-я ошибка → 5 с, далее ×2 */
  var PW_MAX_MS = 300000; /* максимум — 5 минут */

  function fmtWait(ms) {
    var s = Math.max(1, Math.ceil(ms / 1000));
    if (s >= 60) {
      var m = Math.floor(s / 60), r = s % 60;
      return r ? (m + ' мин ' + r + ' с') : (m + ' мин');
    }
    return s + ' с';
  }
  App.fmtWait = fmtWait;

  /* Монотонное время (1.2.15): защита тайм-аута от перевода системных часов.
   * Android — SystemClock.elapsedRealtime() (синхронно через мост);
   * Windows — GetTickCount64() через rpc ncWin.mono() (кэш обновляется
   * асинхронно, между обновлениями — оценка с поправкой не больше 2 с).
   * Если монотонного времени нет (dev/старая оболочка) — работает прежний
   * отсчёт по часам. */
  App._mono = { wall: 0, mono: null };
  App._monoBusy = false;
  App.monoPrime = function () {
    if (App._monoBusy) return;
    if (!NC.bridge || typeof NC.bridge.mono !== 'function') return;
    App._monoBusy = true;
    Promise.resolve().then(function () { return NC.bridge.mono(); }).then(function (v) {
      if (typeof v === 'number' && isFinite(v)) App._mono = { wall: Date.now(), mono: v };
    }).catch(function () { /* ignore */ }).then(function () { App._monoBusy = false; });
  };
  function monoNow() {
    try {
      if (NC.bridge && NC.bridge.platform === 'android' && global.ncAndroid && typeof global.ncAndroid.monoMs === 'function') {
        var m = Number(global.ncAndroid.monoMs());
        if (isFinite(m)) return m;
      }
    } catch (e) { /* ignore */ }
    if (App._mono && typeof App._mono.mono === 'number') {
      var d = Date.now() - App._mono.wall;
      if (d < 0) d = 0; else if (d > 2000) d = 2000;
      return App._mono.mono + d;
    }
    return null;
  }
  App.monoNow = monoNow;

  function attemptsData() {
    if (!App._attempts || typeof App._attempts !== 'object') App._attempts = { v: 1, profiles: {} };
    if (!App._attempts.profiles || typeof App._attempts.profiles !== 'object') App._attempts.profiles = {};
    return App._attempts;
  }
  function attemptsKey(id) {
    return (id === undefined || id === null || id === '') ? 'default' : String(id);
  }
  App.pwLoad = function () {
    if (App._attemptsP) return App._attemptsP;
    App._attemptsP = Promise.resolve().then(function () {
      return NC.bridge.read(ATTEMPTS_FILE);
    }).then(function (bytes) {
      var d = null;
      if (bytes) { try { d = JSON.parse(U.fromUtf8(bytes)); } catch (e) { d = null; } }
      if (d && typeof d === 'object') App._attempts = d;
      else attemptsData();
      App.monoPrime();
      return attemptsData();
    }).catch(function () { attemptsData(); return App._attempts; });
    return App._attemptsP;
  };
  function attemptsSave() {
    var data = attemptsData();
    return NC.bridge.write(ATTEMPTS_FILE, U.utf8(JSON.stringify(data))).catch(function () {
      /* не блокируем вход из-за сбоя записи счётчика */
    });
  }
  App.pwCooldownMs = function (fails) {
    if (!(fails >= PW_FREE)) return 0;
    return Math.min(PW_MAX_MS, PW_BASE_MS * Math.pow(2, fails - PW_FREE));
  };
  /* Остаток тайм-аута. С 1.2.15: если есть монотонный якорь (r.mAt, r.wait —
   * с того же запуска ОС, mono >= mAt), истёкшее время = min(по часам, по
   * монотонному): перевод часов вперёд тайм-аут не сокращает, назад — не
   * удлиняет сверх wait. После перезагрузки (монотонное меньше mAt) или для
   * старых записей — отсчёт по часам, но не больше wait. */
  App.pwRemaining = function (id) {
    var r = attemptsData().profiles[attemptsKey(id)];
    if (!r || !r.until) return 0;
    var now = Date.now();
    var wait = (typeof r.wait === 'number' && r.wait > 0 && r.wait <= PW_MAX_MS)
      ? r.wait : Math.max(0, r.until - (r.last || 0));
    if (!(wait > 0)) return Math.max(0, r.until - now);
    var wEl = Math.max(0, now - (r.last || now));
    var mono = monoNow();
    if (mono != null && typeof r.mAt === 'number' && mono >= r.mAt) {
      var mEl = mono - r.mAt;
      var el = Math.min(wEl, mEl);
      return Math.max(0, wait - el);
    }
    return Math.max(0, Math.min(wait, r.until - now));
  };
  App.pwAttemptsLeft = function (id) {
    var r = attemptsData().profiles[attemptsKey(id)];
    var fails = (r && r.fails) || 0;
    return Math.max(0, PW_FREE - fails);
  };
  /* зафиксировать неудачную попытку: вернёт {fails, waitMs, until, left} */
  App.pwFail = function (id) {
    return App.pwLoad().then(function () {
      var a = attemptsData(), k = attemptsKey(id);
      var r = a.profiles[k] || { fails: 0, until: 0 };
      var now = Date.now();
      r.fails = (r.fails || 0) + 1;
      r.last = now;
      var wait = App.pwCooldownMs(r.fails);
      r.wait = wait || 0;
      r.until = wait > 0 ? now + wait : 0;
      var mono = (wait > 0) ? monoNow() : null;
      if (mono != null) r.mAt = mono; else delete r.mAt;
      App.monoPrime();
      a.profiles[k] = r;
      return attemptsSave().then(function () {
        return { fails: r.fails, waitMs: wait, until: r.until, left: App.pwAttemptsLeft(k) };
      });
    });
  };
  /* успешный вход — сбросить счётчик профиля */
  App.pwOk = function (id) {
    return App.pwLoad().then(function () {
      var a = attemptsData(), k = attemptsKey(id);
      if (a.profiles[k]) { delete a.profiles[k]; return attemptsSave(); }
    });
  };
  /* профиль удалён — убрать и его счётчик */
  App.pwForget = function (id) {
    return App.pwLoad().then(function () {
      var a = attemptsData(), k = attemptsKey(id);
      if (a.profiles[k]) { delete a.profiles[k]; return attemptsSave(); }
    });
  };
  App.pwLockedText = function (rem) {
    return 'Слишком много неудачных попыток входа. Повторите через ' + fmtWait(rem) + '.';
  };
  /* Проверка пароля с общим для всех мест (вход, DOCX, биометрия, удаление
   * профиля) счётчиком и тайм-аутом. Успех сбрасывает счётчик, BAD_PASSWORD
   * увеличивает его и приходит с полями waitMs/until/left/fails;
   * при активном тайм-ауте NC.vault.open вообще не вызывается (LOCKED_OUT). */
  App.openVaultLimited = function (bytes, pw, kf, id) {
    var pid = (id === undefined || id === null) ? App.profileId : id;
    return App.pwLoad().then(function () {
      var rem = App.pwRemaining(pid);
      if (rem > 0) {
        var le = new Error(App.pwLockedText(rem));
        le.code = 'LOCKED_OUT'; le.waitMs = rem; le.until = Date.now() + rem;
        throw le;
      }
      return NC.vault.open(bytes, pw, kf || null).then(function (v) {
        return App.pwOk(pid).then(function () { return v; });
      }, function (e) {
        if (e && e.code === 'BAD_PASSWORD') {
          return App.pwFail(pid).then(function (r) {
            e.waitMs = r.waitMs; e.until = r.until; e.fails = r.fails; e.left = r.left;
            throw e;
          });
        }
        throw e;
      });
    });
  };
  /* Тайм-аут в модалке: блокирует кнопку и обновляет обратный отсчёт.
   * Самостоятельно останавливается, когда модалка закрыта. */
  App.pwCooldownUi = function (btn, msgEl, pid, prefix) {
    var t = null;
    function tick() {
      if (btn && !btn.isConnected) {
        if (t) { clearInterval(t); t = null; }
        return;
      }
      var rem = App.pwRemaining(pid);
      if (rem > 0) {
        App.monoPrime();
        if (btn) btn.disabled = true;
        if (msgEl) {
          msgEl.textContent = (prefix || '') + App.pwLockedText(rem);
          msgEl.classList.remove('hidden');
        }
        if (!t) t = setInterval(tick, 250);
      } else {
        if (t) { clearInterval(t); t = null; }
        if (btn) btn.disabled = false;
      }
    }
    tick();
    return function stop() { if (t) { clearInterval(t); t = null; } };
  };

  /* Реестр UI-модулей: каждый модуль регистрируется через NC.ui.register */
  var UI = NC.ui = {
    mods: {},
    register: function (name, mod) { UI.mods[name] = mod; },
    render: function (view, force) {
      var m = UI.mods[view];
      if (m && m.render) { try { m.render(force); } catch (e) { console.error('[NC] render', view, e); } }
    },
    onUnlock: function () {
      Object.keys(UI.mods).forEach(function (k) {
        var m = UI.mods[k];
        if (m.onUnlock) { try { m.onUnlock(); } catch (e) { console.error('[NC] onUnlock', k, e); } }
      });
    }
  };

  /* ============ DOM-помощники ============ */
  function $(id) { return document.getElementById(id); }
  App.$ = $;
  App.qs = function (sel) { return document.querySelector(sel); };

  /* Тост: kind — 'ok' | 'err'; action — {label, onClick} (например «Отменить»).
   * Ошибки и тосты с действием живут дольше; наведение мыши задерживает уход. */
  App.toast = function (msg, kind, action) {
    var box = $('toasts');
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.setAttribute('role', kind === 'err' ? 'alert' : 'status');
    var text = document.createElement('span');
    text.className = 'toast-msg';
    text.textContent = msg;
    el.appendChild(text);
    var life = kind === 'err' ? 6000 : action ? 6000 : 3200;
    var timer = null;
    function leave() {
      el.classList.add('leaving');
      setTimeout(function () { el.remove(); }, 220);
    }
    function arm() { clearTimeout(timer); timer = setTimeout(leave, life); }
    if (action) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = action.label;
      b.onclick = function () { clearTimeout(timer); leave(); action.onClick(); };
      el.appendChild(b);
    }
    el.addEventListener('pointerenter', function () { clearTimeout(timer); });
    el.addEventListener('pointerleave', arm);
    box.appendChild(el);
    arm();
    return el;
  };

  /* ============ Журнал действий ============
   * Пишется в профиль (vault: шифруется и синхронизируется вместе с ним).
   * Только тип действия и время — содержимое заметок не попадает.
   * Выключается галкой в настройках (actionLogOn = 0). */
  App.logAction = function (text, warn) {
    if (!App.store || !text) return false;
    if (!App.store.get('actionLogOn', 1)) return false;
    var arr = App.store.get('actionLog', []);
    if (!Array.isArray(arr)) arr = [];
    /* warn=1 — предупреждение (например, об автоматике): подсвечивается красным */
    arr.push({ ts: Date.now(), text: String(text), warn: warn ? 1 : 0 });
    /* журнал без лимита истории: все записи шифруются вместе
     * с профилем (AES-256-GCM, ключ из пароля через Argon2id), сетевых
     * выгрузок нет — журнал не покидает устройство. */
    /* set() → событие change → автосохранение + перерисовка текущего view */
    App.store.set('actionLog', arr);
    return true;
  };

  /* Орфография: атрибут spellcheck на <html> наследуют все поля ввода;
   * молодёжный словарь из core/spell.js уходит в системный словарь
   * Android (UserDictionary) через NC.bridge.setSpellCheck (порт из нашего 1.3.1). */
  App.applySpell = function (on) {
    try {
      document.documentElement.setAttribute('spellcheck', on ? 'true' : 'false');
      /* редактор заметки перерисовывает свои подчёркивания (notes.js) */
      if (global.dispatchEvent && typeof global.Event === 'function') {
        global.dispatchEvent(new global.Event('nc-spell-change'));
      }
      var words = (typeof NC_SPELL !== 'undefined' && NC_SPELL && NC_SPELL.words)
        ? NC_SPELL.words : [];
      NC.bridge.setSpellCheck(!!on, words);
    } catch (e) { /* мост недоступен — проверка работает «как есть» */ }
  };

  /* Модалка: opts {title, body(DOM|string), actions:[{label, primary, danger, onClick}], closable, wide}
   * onClick может вернуть false (не закрывать) или Promise: кнопка ждёт его,
   * модалка закрывается, если Promise завершится не с false. */
  App.modal = function (opts) {
    var back = document.createElement('div');
    back.className = 'modal-back';
    var m = document.createElement('div');
    m.className = 'modal' + (opts.wide ? ' modal-wide' : '');
    if (opts.title) {
      var h = document.createElement('h3'); h.textContent = opts.title; m.appendChild(h);
    }
    if (opts.body) {
      if (typeof opts.body === 'string') {
        var p = document.createElement('div'); p.innerHTML = opts.body; m.appendChild(p);
      } else m.appendChild(opts.body);
    }
    var actions = document.createElement('div');
    actions.className = 'actions';
    var closed = false;
    var api = {
      close: function () {
        if (closed) return;
        closed = true;
        back.classList.add('closing');
        back.style.pointerEvents = 'none';
        setTimeout(function () { back.remove(); }, 160);
        document.removeEventListener('keydown', onKey);
        if (opts.onClose) opts.onClose();
      },
      el: m
    };
    back._ncClose = api.close; /* для системной кнопки «Назад» (Android, №23) */
    /* Esc закрывает верхнюю модалку (клавиатура должна работать везде) */
    function onKey(e) {
      if (e.key !== 'Escape' || opts.closable === false) return;
      var open = $('modals').querySelectorAll('.modal-back:not(.closing)');
      if (open[open.length - 1] !== back) return;
      e.preventDefault();
      api.close();
    }
    document.addEventListener('keydown', onKey);
    (opts.actions || [{ label: 'Закрыть' }]).forEach(function (a) {
      var b = document.createElement('button');
      b.textContent = a.label;
      if (a.primary) b.className = 'primary';
      if (a.danger) b.className = 'danger';
      b.onclick = function () {
        if (b.disabled) return;
        var r = a.onClick ? a.onClick(api) : undefined;
        if (r === false) return;
        if (r && typeof r.then === 'function') {
          b.disabled = true;
          r.then(function (v) {
            if (v !== false && !a.keepOpen) api.close();
          }, function () { /* ошибку показывает сам обработчик */ }).then(function () {
            if (b.isConnected) b.disabled = false;
          });
          return;
        }
        if (a.keepOpen) return;
        api.close();
      };
      actions.appendChild(b);
    });
    m.appendChild(actions);
    back.appendChild(m);
    if (opts.closable !== false) {
      back.addEventListener('click', function (e) { if (e.target === back) api.close(); });
    }
    $('modals').appendChild(back);
    if (global.NC && NC.i18n && NC.i18n.lang === 'en') {
      try { NC.i18n.apply('en'); } catch (e) { /* ignore */ }
    }
    return api;
  };

  App.confirm = function (title, text, danger) {
    return new Promise(function (res) {
      var m = App.modal({
        title: title,
        body: '<p>' + text + '</p>',
        onClose: function () { res(false); },
        actions: [
          { label: 'Отмена', onClick: function () { res(false); } },
          { label: 'Да', primary: !danger, danger: !!danger, onClick: function () { res(true); } }
        ]
      });
      void m;
    });
  };

  /* ============ Сохранение ============ */
  App.save = function (immediate) {
    if (!App.vault) return Promise.resolve();
    if (App._saveTimer) { clearTimeout(App._saveTimer); App._saveTimer = null; }
    var doSave = function () {
      return App.vault.serialize().then(function (bytes) {
        App._vaultCache = null;
        return NC.bridge.write(vaultFile(), bytes);
      }).catch(function (e) {
        App.toast('Ошибка сохранения: ' + e.message, 'err');
      });
    };
    if (immediate) return doSave();
    App._saveTimer = setTimeout(function () { App._saveTimer = null; doSave(); }, 500);
    return Promise.resolve();
  };

  /* Локальный файл: identity + trusted (шифруется DEK) */
  App.saveLocal = function () {
    if (!App.vault) return Promise.resolve();
    var obj = {
      v: 1,
      ident: C.exportIdentity(App.ident),
      trusted: App.trusted,
      name: App.deviceName
    };
    return C.sealLocal(App.vault.dek, obj).then(function (bytes) {
      return NC.bridge.write(localFile(), bytes);
    });
  };

  function loadLocalBytes(dek, bytes) {
    if (!bytes) return Promise.resolve(null);
    return C.openLocal(dek, bytes).catch(function () { return null; });
  }
  function loadLocal(dek) {
    return NC.bridge.read(localFile()).then(function (bytes) {
      return loadLocalBytes(dek, bytes);
    });
  }

  /* ============ Автоблокировка ============
   * Один параметр autoLock управляет и бездействием в приложении, и
   * блокировкой после сворачивания на Android (значение передаётся в Java). */
  App.armLock = function () {
    if (App._lockTimer) { clearTimeout(App._lockTimer); App._lockTimer = null; }
    var sec = App.store ? App.store.get('autoLock', 3600) : 3600;
    App.autoLockSec = sec;
    try { if (NC.bridge.setAutolock) NC.bridge.setAutolock(sec); } catch (e) { /* не Android */ }
    if (!sec) return; /* 0 = никогда */
    App._lockTimer = setTimeout(function () { App.lock(true); }, sec * 1000);
  };
  App.resetLock = function () {
    if (!App.vault) return;
    App.armLock();
  };

  /* Очистка расшифрованного содержимого из DOM при блокировке.
   * Рендереры после разблокировки перестраивают view заново (renderView(true)),
   * поэтому безопасно удалять всё динамическое. Статический скелет (панели,
   * кнопки, инструменты) не трогаем — только значения полей, холст паутины
   * и контейнеры, куда рендереры пишут данные. */
  function wipeSensitiveDom() {
    var app = $('app');
    if (!app) return;
    /* значения полей: текст заметки, заголовки, поиск, введённые пароли */
    app.querySelectorAll('input, textarea').forEach(function (el) {
      var t = (el.type || '').toLowerCase();
      if (t === 'checkbox' || t === 'radio' || t === 'file' || t === 'button' || t === 'submit') return;
      el.value = '';
    });
    // Диалог выбора ссылки содержит названия записей и расположен вне #app.
    document.querySelectorAll('#modals .modal-back').forEach(function (back) {
      if (back._ncClose) back._ncClose();
      back.remove();
    });
    /* пиксели холста — на нём рисуется расшифрованная паутина */
    app.querySelectorAll('canvas').forEach(function (c) {
      var ctx = c.getContext && c.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, c.width, c.height);
    });
    /* контейнеры с расшифрованным содержимым */
    ['folder-list', 'note-cards', 'note-md', 'note-meta', 'gi-neighbors',
      'chain-cards', 'chain-items', 'chains-count', 'dx-msg',
      'sheet-cards', 'trusted-list', 'st-stats', 'trash-count',
      'st-log-list'
    ].forEach(function (id) {
      var el = $(id);
      if (el) el.innerHTML = '';
    });
  }

  App.lock = function (auto, skipSave) {
    if (!App.vault) return Promise.resolve();
    if (App.cancelSync) App.cancelSync();
    /* журнал — до обнуления store (иначе писать некуда) */
    App.logAction(auto ? 'Автоблокировка' : 'Блокировка вручную');
    /* skipSave: не перезаписывать файл — нужно после импорта, когда на диске
     * уже лежит чужое хранилище, а в памяти ещё старое */
    var ready = skipSave ? Promise.resolve() : App.save(true);
    return ready.then(function () {
      /* затираем ключи и открытый текст ДО потери ссылок (GC может
       * пережить их недолго, но осознанно оставлять не должны) */
      U.zero(App.vault && App.vault.dek);
      if (App.vault && App.vault.recs) {
        for (var i = 0; i < App.vault.recs.length; i++) App.vault.recs[i].obj = null;
        App.vault.recs.length = 0;
      }
      if (App.vault && App.vault.byId) App.vault.byId.clear();
      App.vault = null; App.store = null;
      U.zero(App.ident && App.ident.signPrivBytes);
      U.zero(App.ident && App.ident.ecdhPrivBytes);
      App.ident = null;
      /* метаданные на время блокировки не держим — при разблокировке
       * загружаются заново из локального файла */
      App.trusted = {}; App.deviceName = ''; App.deviceId = '';
      App._vaultCache = null;
      wipeSensitiveDom();
      $('app').classList.add('hidden');
      showLock();
      if (auto) App.toast('Хранилище заблокировано (бездействие)');
    });
  };

  /* ============ Экраны ============ */
  /* Экраны: старт (#start с панелями create/lock) и приложение.
   * Вход: старт растворяется поверх приложения, приложение «подъезжает»;
   * панели старта прячутся только после анимации. */
  var showTimer = null;
  function reducedMotion() {
    try { return global.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; }
  }
  function show(name) {
    var start = $('start'), app = $('app');
    clearTimeout(showTimer);
    start.classList.remove('leaving');
    app.classList.remove('arriving');
    if (name === 'app') {
      var fromStart = !start.classList.contains('hidden');
      app.classList.remove('hidden');
      var done = function () {
        start.classList.add('hidden');
        start.classList.remove('leaving');
        app.classList.remove('arriving');
        $('scr-create').classList.add('hidden');
        $('scr-lock').classList.add('hidden');
      };
      if (fromStart && !reducedMotion()) {
        start.classList.add('leaving');
        app.classList.add('arriving');
        showTimer = setTimeout(done, 460);
      } else done();
      requestAnimationFrame(App.moveNavPill);
      return;
    }
    var wasHidden = start.classList.contains('hidden');
    $('scr-create').classList.toggle('hidden', name !== 'create');
    $('scr-lock').classList.toggle('hidden', name !== 'lock');
    app.classList.add('hidden');
    /* свёрнутая кнопка «+» (после прокрутки списка) не должна оставаться
     * свёрнутой при следующем входе и висеть над экраном входа */
    document.body.classList.remove('fab-mini');
    start.classList.remove('hidden');
    if (wasHidden) {
      start.classList.remove('entering');
      void start.offsetWidth;
      start.classList.add('entering');
    }
  }

  /* короткая «тряска» поля при ошибке, как в окне входа macOS */
  function shake(el) {
    if (!el) return;
    el.classList.remove('shake');
    void el.offsetWidth;
    el.classList.add('shake');
  }
  App.shake = shake;

  /* Вид экрана блокировки по текущему профилю: «без пароля» — только кнопка
   * «Войти без пароля» и честная подсказка; обычный — поле пароля/ключа. */
  function refreshLockMode(header, autoBio) {
    var nopw = App.isPasswordless();
    $('lk-pw-row').classList.toggle('hidden', nopw);
    $('lk-go').classList.toggle('hidden', nopw);
    $('lk-nopw').classList.toggle('hidden', !nopw);
    if (header) $('lk-kf-row').classList.toggle('hidden', !header.kf || nopw);
    else if (nopw) $('lk-kf-row').classList.add('hidden');
    if (nopw) $('lk-bio').classList.add('hidden');
    else if (App.refreshBioButton) App.refreshBioButton(!!autoBio);
    return nopw;
  }

  /* Тайм-аут на экране блокировки после серии неудачных попыток:
   * блокирует поле и кнопку «Войти», показывает обратный отсчёт; когда
   * время вышло — снимает блокировку и возвращает фокус в поле пароля. */
  function applyLockout(id, badPw) {
    var pid = (id === undefined || id === null) ? App.profileId : id;
    var err = $('lk-err');
    if ($('scr-lock').classList.contains('hidden')) {
      if (App._pwTimer) { clearInterval(App._pwTimer); App._pwTimer = null; }
      return;
    }
    var rem = App.pwRemaining(pid);
    if (rem > 0) {
      App.monoPrime();
      var hadBad = !!(err.textContent && (err.textContent.indexOf('Неверный пароль') === 0 || err.textContent.indexOf('Wrong password') === 0));
      if (!App._lkBusy) {
        $('lk-go').disabled = true;
        $('lk-pw').disabled = true;
      }
      err.textContent = ((badPw || hadBad) ? 'Неверный пароль или файл-ключ. ' : '') + App.pwLockedText(rem);
      err.classList.remove('hidden');
      if (!App._pwTimer) {
        App._pwTimer = setInterval(function () { applyLockout(App.profileId); }, 250);
      }
    } else {
      if (App._pwTimer) { clearInterval(App._pwTimer); App._pwTimer = null; }
      if (!App._lkBusy) {
        $('lk-go').disabled = false;
        $('lk-pw').disabled = false;
      }
      if (err.textContent && (/Слишком много неудачных попыток/.test(err.textContent) || /Too many failed sign-in attempts/.test(err.textContent))) {
        err.classList.add('hidden');
        if (!App._lkBusy && !$('lk-pw-row').classList.contains('hidden')) {
          try { $('lk-pw').focus(); } catch (e) { /* ignore */ }
        }
      }
    }
  }

  function showLock() {
    show('lock');
    $('lk-err').classList.add('hidden');
    $('lk-pw').value = '';
    resetFilePick($('lk-kf'));
    /* автопредложение биометрии (№29) — один раз, до/независимо от чтения
     * заголовка; после чтения только обновляем видимость без повторного клика */
    refreshLockMode(null, true);
    applyLockout(App.profileId);
    /* показать поле файла-ключа, если хранилище с keyfile, и сверить
     * фактический режим «без пароля» с заголовком файла: после импорта,
     * переноса или ручной замены vault.nce реестр мог разойтись с файлом */
    var lkFile = vaultFile();
    NC.bridge.read(lkFile).then(function (bytes) {
      if (!bytes) { App._vaultCache = null; showCreate(); return; }
      /* зашифрованные байты уже прочитаны — сохраним для разблокировки,
       * чтобы не читать и не декодировать файл второй раз после пароля */
      if (lkFile === vaultFile()) App._vaultCache = { file: lkFile, bytes: bytes };
      var header = null;
      var nl = bytes.indexOf(10);
      try { header = JSON.parse(U.fromUtf8(bytes.subarray(0, nl))); } catch (e) { /* битый заголовок */ }
      if (header) {
        var headerNopw = !!header.nopw;
        var p = App.profiles.filter(function (x) { return x.id === App.profileId; })[0];
        if (p) {
          var flaggedNopw = !!p.nopw, flaggedAuto = !!p.auto;
          if (headerNopw && !flaggedNopw) {
            p.nopw = 1; delete p.auto;
            writeProfiles();
          } else if (!headerNopw && flaggedNopw && !flaggedAuto) {
            delete p.nopw;
            writeProfiles();
          }
        }
      }
      var nopw = refreshLockMode(header, false);
      applyLockout(App.profileId);
      if (nopw) {
        setTimeout(function () {
          if ($('scr-lock').classList.contains('hidden')) return;
          $('lk-nopw').focus();
        }, 50);
      } else {
        setTimeout(function () { $('lk-pw').focus(); }, 50);
      }
    });
  }

  function showCreate() {
    show('create');
    App._vaultCache = null;
    $('cr-err').classList.add('hidden');
    crStep('welcome');
  }

  /* Шаги экрана создания: приветствие → пароль */
  function crStep(name, back) {
    var w = $('cr-step-welcome'), p = $('cr-step-pw');
    var on = name === 'pw' ? p : w, off = name === 'pw' ? w : p;
    off.classList.add('hidden');
    on.classList.remove('hidden', 'in-fwd', 'in-back');
    void on.offsetWidth;
    on.classList.add(back ? 'in-back' : 'in-fwd');
    $('cr-err').classList.add('hidden');
    setTimeout(function () {
      if (on.classList.contains('hidden')) return;
      /* фокус только в поле ввода: кнопкам кольцо фокуса без клавиатуры ни к чему */
      if (name !== 'pw' || $('cr-nopw').checked) return;
      try { $('cr-pw1').focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }, 80);
  }

  /* ============ Создание ============ */
  function initCreate() {
    $('cr-start').onclick = function () { crStep('pw'); };
    $('cr-back').onclick = function () { crStep('welcome', true); };
    $('cr-more').onclick = function () {
      var box = $('cr-options');
      var open = box.classList.contains('hidden');
      box.classList.toggle('hidden', !open);
      this.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    $('cr-kf-use').onchange = function () {
      $('cr-kf-row').classList.toggle('hidden', !this.checked || $('cr-nopw').checked);
    };
    function applyNoPw() {
      var nopw = $('cr-nopw').checked;
      ['cr-pw-group', 'cr-meter', 'cr-pw-strength', 'cr-kf-use-row'].forEach(function (id) {
        $(id).classList.toggle('hidden', nopw);
      });
      $('cr-pw-title').textContent = nopw ? 'Без пароля' : 'Придумайте пароль';
      $('cr-pw-lede').textContent = nopw
        ? 'Заметки откроет любой, у кого есть доступ к файлам приложения. Пароль можно задать позже.'
        : 'Он шифрует заметки. Восстановить его нельзя.';
      $('cr-kf-row').classList.toggle('hidden', nopw || !$('cr-kf-use').checked);
    }
    $('cr-nopw').onchange = applyNoPw;
    /* индикатор сложности пароля: полоска + короткая подпись (U.pwStrength) */
    var crPw1 = $('cr-pw1');
    var crStrength = $('cr-pw-strength');
    var crMeter = $('cr-meter');
    function updateCrStrength() {
      var v = crPw1.value;
      if (!v) {
        crStrength.textContent = '';
        crStrength.className = 'field-note';
        crMeter.removeAttribute('data-level');
        if (!$('cr-nopw').checked) crMeter.classList.add('idle');
        return;
      }
      crMeter.classList.remove('idle');
      var s = U.pwStrength(v);
      var level = !s.ok ? 0 : s.score >= 5 ? 4 : s.score >= 4 ? 3 : s.score >= 3 ? 2 : 1;
      crMeter.setAttribute('data-level', String(level));
      crStrength.textContent = s.label;
      crStrength.className = 'field-note' + (s.ok ? '' : ' bad');
    }
    crPw1.addEventListener('input', updateCrStrength);
    updateCrStrength();
    $('cr-go').onclick = function () {
      var err = $('cr-err');
      function fail(msg) {
        err.textContent = msg;
        err.classList.remove('hidden');
        shake($('cr-nopw').checked ? err : $('cr-pw-group'));
      }
      var noPw = $('cr-nopw').checked;
      /* без пароля: пароль не задаётся вообще (пустой) — никакого секрета
       * рядом с файлом не хранится, хранилище открывается без пароля */
      var p1 = noPw ? '' : $('cr-pw1').value;
      var p2 = noPw ? '' : $('cr-pw2').value;
      if (!noPw) {
        if (p1.length < 8) return fail('Пароль должен содержать минимум 8 символов.');
        /* проверка сложности: повторяющиеся цифры/символы, 12345678,
         * qwertyui, популярные пароли и т.п. отклоняются (U.pwStrength) */
        var chk = U.pwStrength(p1);
        if (!chk.ok) return fail(chk.reason || 'Слишком простой пароль — придумайте другой.');
        if (p1 !== p2) return fail('Пароли не совпадают.');
      }
      var kfPromise = Promise.resolve(null);
      if (!noPw && $('cr-kf-use').checked && $('cr-kf').files[0]) {
        kfPromise = readFile($('cr-kf').files[0]);
      } else if (!noPw && $('cr-kf-use').checked) {
        return fail('Выберите файл-ключ или снимите галку.');
      }
      $('cr-go').disabled = true;
      kfPromise.then(function (kf) {
        return NC.vault.create(p1, kf);
      }).then(function (vault) {
        /* маркер «без пароля» в заголовке: по нему режим восстанавливается
         * после импорта, переноса и ручной замены vault.nce */
        if (noPw) vault.header.nopw = 1;
        App.vault = vault;
        return Promise.all([vault.serialize(), C.genIdentity()]);
      }).then(function (r) {
        var bytes = r[0];
        App.ident = r[1];
        App.deviceId = App.ident.id.slice(0, 16);
        App.deviceName = defaultDeviceName();
        App.trusted = {};
        return Promise.all([NC.bridge.write(vaultFile(), bytes), App.saveLocal()]);
      }).then(function () {
        return App.setNoPassword(noPw);
      }).then(function () {
        $('cr-pw1').value = ''; $('cr-pw2').value = '';
        $('cr-nopw').checked = false;
        $('cr-kf-use').checked = false;
        resetFilePick($('cr-kf'));
        applyNoPw();
        updateCrStrength();
        $('cr-options').classList.add('hidden');
        $('cr-more').setAttribute('aria-expanded', 'false');
        /* store создаём только после записи файлов и перед enterApp: иначе
         * UI успевал показать App.store !== null до сброса/отрисовки модулей,
         * и ранний клик по «Новой заметке» затирался onUnlock() */
        App.store = new NC.store(App.vault, App.deviceId);
        watchStore();
        App.logAction(noPw ? 'Хранилище создано (без пароля)' : 'Хранилище создано');
        enterApp();
        if (noPw) App.toast('Хранилище создано: пароль не задан — вход без пароля', 'ok');
      }).catch(function (e) {
        fail('Не удалось создать хранилище: ' + e.message);
      }).then(function () {
        $('cr-go').disabled = false;
      });
    };
  }

  function readFile(file) {
    return new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onload = function () { res(new Uint8Array(fr.result)); };
      fr.onerror = function () { rej(new Error('Не удалось прочитать файл')); };
      fr.readAsArrayBuffer(file);
    });
  }
  App.readFile = readFile;

  /* ============ Вход по импорту (vault.nce) ============
   * Резервная копия vault.nce восстанавливается в НОВЫЙ профиль на экране
   * создания (чистое устройство или «+ Новый» на экране входа): файл
   * проверяется по заголовку, записывается в vault-файл выбранного профиля,
   * режим «без пароля» берётся из заголовка (маркер nopw), затем открывается
   * экран входа — пароль от копии вводится здесь и никуда не передаётся.
   * Копия без пароля открывается сразу. Привязка биометрии и счётчик
   * неудачных попыток старого хранилища сбрасываются. На экране блокировки
   * кнопки импорта нет: импорт — это способ добавить/восстановить профиль,
   * а не войти в уже существующий. */
  function parseVaultHeader(bytes) {
    if (!bytes || bytes.length < 32) throw new Error('Файл слишком мал — это не хранилище NoteClean');
    var nl = bytes.indexOf(10);
    if (nl < 0 || nl > 4096) throw new Error('Не файл хранилища NoteClean (нет заголовка)');
    var header;
    try { header = JSON.parse(U.fromUtf8(bytes.subarray(0, nl))); }
    catch (e) { throw new Error('Не файл хранилища NoteClean (заголовок повреждён)'); }
    if (!header || header.fmt !== 'NoteCleanVault') throw new Error('Не файл хранилища NoteClean');
    if (!header.kdf || !header.wrap) throw new Error('В файле нет параметров шифрования NoteClean');
    return header;
  }
  App.parseVaultHeader = parseVaultHeader;

  var importSource = null;   /* 'create' — выбор файла открыт с экрана создания */
  function visibleStartScreen() {
    if ($('scr-lock') && !$('scr-lock').classList.contains('hidden')) return 'lock';
    return 'create';
  }
  function importErr(msg) {
    var el = $('cr-err');
    if (el) { el.textContent = msg; el.classList.remove('hidden'); }
    else App.toast(msg, 'err');
  }
  App.importVaultIntoProfile = function (bytes) {
    var header = parseVaultHeader(bytes);
    var pwless = !!header.nopw;
    var pid = App.profileId;
    var vf = vaultFileFor(pid);
    return NC.bridge.write(vf, bytes).then(function () {
      /* прежняя привязка биометрии к старому паролю этого профиля
       * больше не подходит — выключаем её */
      if (NC.bridge.bio) {
        try { return Promise.resolve(NC.bridge.bio.disable(pid)).catch(function () { return null; }); }
        catch (e) { return null; }
      }
      return null;
    }).then(function () {
      /* старые неудачные попытки относились к другому файлу */
      return App.pwForget(pid);
    }).then(function () {
      return App.setNoPassword(pwless);
    }).then(function () {
      App._vaultCache = { file: vf, bytes: bytes };
      showLock();
      if (pwless) setTimeout(function () { if (!App.vault) App.quickUnlock(); }, 30);
      App.toast(pwless
        ? 'Хранилище импортировано — вход без пароля'
        : 'Хранилище импортировано — введите пароль', 'ok');
    });
  };
  function initImport() {
    var input = $('start-import-file');
    if (!input) return;
    var crBtn = $('cr-import');
    function setBusy(on) { if (crBtn) crBtn.disabled = !!on; }
    function pick() {
      if (App.vault) { App.toast('Сначала заблокируйте хранилище', 'err'); return; }
      importSource = 'create';
      try { input.value = ''; } catch (e) { /* ignore */ }
      try { input.click(); } catch (e) { App.toast('Не удалось открыть выбор файла: ' + e.message, 'err'); }
    }
    if (crBtn) crBtn.onclick = pick;
    input.onchange = function () {
      var f = this.files && this.files[0];
      var which = importSource || visibleStartScreen();
      importSource = null;
      if (!f) return;
      if (which !== 'create') { try { input.value = ''; } catch (e) { /* ignore */ } return; }
      var errEl = $('cr-err');
      if (errEl) errEl.classList.add('hidden');
      setBusy(true);
      function done() { setBusy(false); try { input.value = ''; } catch (e) { /* ignore */ } }
      App.readFile(f).then(function (bytes) {
        parseVaultHeader(bytes); /* проверка формата до записи */
        /* на экране создания у текущего профиля обычно ещё нет хранилища;
         * если файл всё же есть (например, экран устарел) — переспросим */
        return NC.bridge.read(vaultFileFor(App.profileId)).then(function (existing) {
          if (!existing || !existing.length) return App.importVaultIntoProfile(bytes);
          return new Promise(function (resolve, reject) {
            App.confirm('Импортировать vault.nce?',
              'Хранилище профиля «' + App.profileName() + '» будет заменено файлом копии.', true)
              .then(function (ok) { if (ok) resolve(); else reject({ cancelled: true }); });
          }).then(function () { return App.importVaultIntoProfile(bytes); });
        });
      }).catch(function (e) {
        if (e && e.cancelled) return;
        importErr('Не удалось импортировать: ' + ((e && e.message) || e));
      }).then(done);
    };
  }

  function defaultDeviceName() {
    if (NC.bridge.platform === 'win') return 'Windows-ПК';
    if (NC.bridge.platform === 'android') return 'Android';
    return 'Устройство';
  }

  /* ============ Разблокировка ============ */
  function initLock() {
    function unlock(pwOverride, quick, viaBio) {
      /* quick — вход без пароля (кнопка на экране блокировки или автозапуск):
       * пароля нет, поэтому гейт «человеческий ввод» не применяем.
       * viaBio — пароль пришёл из биометрии: если он не подходит
       * к этому профилю, привязку профиля надо сбросить, а не путать с «неверным паролем». */
      var pw = pwOverride != null ? pwOverride : $('lk-pw').value;
      var attemptId = App.profileId;
      var err = $('lk-err');
      /* gated — обычный ввод пароля человеком: считаем неудачные попытки
       * и соблюдаем тайм-аут (quick — профиль без пароля, viaBio — пароль
       * вернула биометрия, её ошибка обрабатывается отдельно). */
      var gated = !quick && !viaBio;
      if (gated) {
        var rem0 = App.pwRemaining(attemptId);
        if (rem0 > 0) {
          applyLockout(attemptId);
          return Promise.resolve(false);
        }
      }
      err.classList.add('hidden');
      App._lkBusy = true;
      $('lk-go').disabled = true;
      var kfP = Promise.resolve(null);
      if (!$('lk-kf-row').classList.contains('hidden') && $('lk-kf').files[0]) {
        kfP = readFile($('lk-kf').files[0]);
      }
      /* читаем vault (из кэша экрана входа) и local параллельно с вводом
       * пароля/ключом: после вывода ключа сразу идёт расшифровка */
      var vfile = vaultFileFor(attemptId), lfile = localFileFor(attemptId);
      var cache = (App._vaultCache && App._vaultCache.file === vfile) ? App._vaultCache.bytes : null;
      var bytesP = cache ? Promise.resolve(cache) : NC.bridge.read(vfile);
      var localP = NC.bridge.read(lfile).catch(function () { return null; });
      return Promise.all([kfP, bytesP, localP]).then(function (r) {
        var kf = r[0], bytes = r[1], localBytes = r[2];
        if (!bytes) throw new Error('Файл хранилища не найден');
        if (gated) {
          return App.openVaultLimited(bytes, pw, kf, attemptId).then(function (vault) {
            App._vaultCache = null;
            return { vault: vault, localBytes: localBytes };
          });
        }
        return NC.vault.open(bytes, pw, kf).then(function (vault) {
          App._vaultCache = null;
          if (!viaBio) return { vault: vault, localBytes: localBytes };
          return App.pwOk(attemptId).then(function () { return { vault: vault, localBytes: localBytes }; });
        });
      }).then(function (opened) {
        if (attemptId !== App.profileId) {
          U.zero(opened.vault.dek);
          throw new Error('Профиль переключён во время входа.');
        }
        App.vault = opened.vault;
        return loadLocalBytes(opened.vault.dek, opened.localBytes);
      }).then(function (local) {
        if (!local || !local.ident) {
          /* локального файла нет — генерируем идентичность заново */
          return C.genIdentity().then(function (id) {
            App.ident = id;
            App.deviceId = App.ident.id.slice(0, 16);
            App.deviceName = (local && local.name) || defaultDeviceName();
            App.trusted = (local && local.trusted) || {};
            return App.saveLocal();
          });
        }
        App.ident = C.importIdentity(local.ident);
        App.deviceId = App.ident.id.slice(0, 16);
        App.deviceName = local.name || defaultDeviceName();
        App.trusted = local.trusted || {};
      }).then(function () {
        App.store = new NC.store(App.vault, App.deviceId);
        watchStore();
        $('lk-pw').value = '';
        enterApp();
        return true;
      }).catch(function (e) {
        var badPw = e && e.code === 'BAD_PASSWORD';
        var lockedOut = e && e.code === 'LOCKED_OUT';
        if (viaBio && badPw) {
          /* Биометрия вернула пароль, но он не подошёл к ЭТОМУ профилю
           * (привязка от другого профиля или пароль профиля сменили):
           * стираем привязку этого профиля в Java и просим включить заново. */
          try { NC.bridge.bio.disable(attemptId); } catch (err2) { /* ignore */ }
          if (attemptId === App.profileId) {
            $('lk-bio').classList.add('hidden');
            err.textContent = 'Биометрия: сохранённый пароль не подходит к профилю «' +
              App.profileName() + '». Включите вход по биометрии заново в настройках этого профиля.';
            err.classList.remove('hidden');
            App.toast('Биометрия: привязка не подходит к этому профилю — включите её заново в настройках', 'err');
          }
        } else if (gated && badPw) {
          /* неверный пароль: счётчик и (после PW_FREE ошибок) тайм-аут */
          if (attemptId === App.profileId) {
            var left = (e.left != null) ? e.left : App.pwAttemptsLeft(attemptId);
            var wait = e.waitMs || 0;
            var msg = 'Неверный пароль или файл-ключ.';
            if (wait > 0) msg += ' ' + App.pwLockedText(wait);
            else if (left > 0) msg += ' Осталось попыток: ' + left + '.';
            err.textContent = msg;
            err.classList.remove('hidden');
            shake($('lk-pw-row'));
            $('lk-pw').value = '';
            applyLockout(attemptId, true);
            if (!$('lk-pw').disabled) { try { $('lk-pw').focus(); } catch (e2) { /* ignore */ } }
          }
        } else if (lockedOut) {
          if (attemptId === App.profileId) applyLockout(attemptId);
        } else if (e && e.code === 'CORRUPT') {
          /* целостность файла нарушена: манифест не сошёлся (удаление,
           * перестановка или подмена записи) либо кадр повреждён */
          if (attemptId === App.profileId) {
            err.textContent = 'Целостность хранилища нарушена: ' + ((e && e.message) || 'файл повреждён или изменён') + '.';
            err.classList.remove('hidden');
          }
        } else {
          var msg2 = badPw ? 'Неверный пароль или файл-ключ.' : ('Ошибка: ' + (e && e.message));
          if (attemptId === App.profileId) { err.textContent = msg2; err.classList.remove('hidden'); }
        }
        return false;
      }).then(function (ok) {
        App._lkBusy = false;
        /* вернуть актуальное состояние кнопки/поля: при активном тайм-ауте
         * они остаются заблокированными, иначе — снова доступны */
        applyLockout(App.profileId);
        return ok;
      });
    }
    $('lk-go').onclick = function () { unlock(); };
    /* Enter обрабатывает общий обработчик initEnter() */

    /* вход по биометрии (только Android): Java расшифровывает
     * пароль ТЕКУЩЕГО профиля ключом Android Keystore и возвращает его сюда */
    App.unlockWithPassword = function (pw, viaBio) {
      $('lk-pw').value = pw;
      return unlock(pw, false, !!viaBio);
    };
    /* Вход без пароля: новый профиль — пустой пароль, старый — ключ auto. */
    App.quickUnlock = function () {
      var pw = App.quickPassword();
      if (pw == null) return Promise.resolve(false);
      return unlock(pw, true);
    };
    var nopwBtn = $('lk-nopw');
    if (nopwBtn) nopwBtn.onclick = function () { App.quickUnlock(); };
    var bioBtn = $('lk-bio');
    App.refreshBioButton = function (auto) {
      if (!bioBtn) return Promise.resolve();
      if (!NC.bridge.bio) { bioBtn.classList.add('hidden'); return Promise.resolve(); }
      /* профиль без пароля — биометрия не нужна и не может вернуть ключ */
      if (App.isPasswordless()) { bioBtn.classList.add('hidden'); return Promise.resolve(); }
      var pid = App.profileId;
      /* статус привязки — строго по текущему профилю */
      return NC.bridge.bio.status(pid).then(function (s) {
        if (pid !== App.profileId) return; /* профиль уже переключили */
        var on = !!(s && s.enabled && s.available);
        bioBtn.classList.toggle('hidden', !on);
        /* Запрос №29: при появлении экрана входа сами предлагаем биометрию
         * (системный диалог всё равно требует касания/отпечатка). */
        if (on && auto) {
          setTimeout(function () {
            if (App.profileId !== pid || App.vault) return;
            if ($('scr-lock').classList.contains('hidden')) return;
            if (bioBtn.disabled || bioBtn.classList.contains('hidden')) return;
            bioBtn.click();
          }, 350);
        }
      }).catch(function () { if (pid === App.profileId) bioBtn.classList.add('hidden'); });
    };
    if (bioBtn) bioBtn.onclick = function () {
      if (!NC.bridge.bio || bioBtn.disabled) return;
      var pid = App.profileId;
      bioBtn.disabled = true;
      NC.bridge.bio.unlock(pid).then(function (res) {
        bioBtn.disabled = false;
        if (pid !== App.profileId) return; /* пришёл ответ для старого профиля */
        if (res && res.ok && res.password) { App.unlockWithPassword(res.password, true); return; }
        var msg = (res && res.error) ? String(res.error) : 'не удалось подтвердить личность';
        if (/^(null|undefined)$/i.test(msg)) msg = 'не удалось подтвердить личность';
        App.toast('Биометрия: ' + msg, 'err');
        /* устаревшая привязка стирается в Java — прячем кнопку до повторного включения */
        App.refreshBioButton(false);
      }).catch(function (e) {
        bioBtn.disabled = false;
        var m = (e && e.message) ? String(e.message) : 'не удалось открыть диалог';
        if (/^(null|undefined)$/i.test(m)) m = 'не удалось открыть диалог';
        App.toast('Биометрия недоступна: ' + m, 'err');
      });
    };
  }

  /* ============ Вход в приложение ============ */
  function watchStore() {
    App.store.on('change', function () {
      App.save();
      App.resetLock();
      /* при входе enterApp сам отрисует экран; лог входа не должен
       * вызывать вторую полную перерисовку списка (важно на Android) */
      if (!App._inEnter) renderView();
    });
  }

  function enterApp() {
    show('app');
    applyLockout(App.profileId); /* остановить таймер экрана блокировки, если шёл */
    App._inEnter = true;
    try {
      App.armLock();
      /* настройка «скриншоты и запись экрана» переживает перезапуск:
       * Android — по умолчанию запрещено (FLAG_SECURE), Windows — по
       * умолчанию разрешено (защита окна выключена, штатные снимки работают) */
      if (NC.bridge.platform === 'android') NC.bridge.setCapture(!!App.store.get('allowCapture', 0));
      else if (NC.bridge.platform === 'win') NC.bridge.setCapture(!!App.store.get('allowCapture', 1));
      /* настройка «орфография» переживает перезапуск */
      App.applySpell(!!App.store.get('spellOn', 1));
      /* старое хранилище (без манифеста) после обновления обёртки DEK
       * сразу пересохраняем в новом формате — с аутентифицированным манифестом */
      if (App.vault && App.vault.needsUpgrade) {
        App.vault.needsUpgrade = false;
        App.save(true);
      }
      /* 2.3: раздел «Цепочки» возвращён из нашего 1.3.1 — старые цепочки
       * больше не мигрируют в заметки, а открываются как цепочки. */
      /* размер карточек заметок на Android */
      App.setCardSize(App.store.get('cardSize', 'medium'));
      /* ширины колонок разделов из профиля */
      applySplitSizes();
      /* язык интерфейса из профиля: RU/ENG хранится в vault */
      var vl = App.store.get('lang', null);
      if (vl && NC.i18n && NC.i18n.lang !== vl) {
        try { NC.i18n.apply(vl); } catch (e) { /* ignore */ }
      }
      /* сначала сброс состояний модулей, потом отрисовка */
      if (NC.ui && NC.ui.onUnlock) NC.ui.onUnlock();
      renderView(true);
      App.logAction('Вход в профиль «' + App.profileName() + '»');
      /* автоматический резервный экспорт vault.nce раз в месяц (настройка
       * autoBackup, по умолчанию включена; отключается в Настройках →
       * «Резервная копия»). Проверка — после входа, с небольшой задержкой,
       * чтобы интерфейс успел отрисоваться. */
      if (App.autoBackupMaybe) {
        setTimeout(function () {
          try { App.autoBackupMaybe(); } catch (e) { /* ignore */ }
        }, 700);
      }
    } finally {
      App._inEnter = false;
    }
  }

  /* ============ Навигация ============ */
  function renderView(force) {
    var v = App.view;
    /* the phone layout (android.css) picks the floating button by view */
    document.body.setAttribute('data-view', v);
    ['notes', 'sheets', 'graph', 'chains', 'sync', 'settings'].forEach(function (name) {
      var el = $('view-' + name);
      if (el) el.classList.toggle('hidden', name !== v);
    });
    if (NC.ui && NC.ui.render) NC.ui.render(v, force);
    /* после перерисовки переводим новые подписи */
    if (NC.i18n && NC.i18n.lang === 'en') {
      try { NC.i18n.apply('en'); } catch (e) { /* ignore */ }
    }
  }
  App.renderView = renderView;

  /* Подложка активного пункта навигации переезжает к нему.
   * instant=true — переставить без анимации (смена дизайна/раскладки:
   * высота и отступы пунктов меняются, старая подложка «уезжала» от кнопки). */
  App.moveNavPill = function (instant) {
    var pill = document.querySelector('#sidebar .nav-pill');
    var act = document.querySelector('#sidebar nav button.active');
    if (!pill || !act || !act.offsetParent) return;
    var snap = instant === true;
    if (snap) pill.style.transition = 'none';
    pill.style.width = act.offsetWidth + 'px';
    pill.style.height = act.offsetHeight + 'px';
    pill.style.transform = 'translate(' + act.offsetLeft + 'px,' + act.offsetTop + 'px)';
    pill.classList.add('ready');
    if (snap) {
      void pill.offsetWidth; /* сбросить кадр, пока переход выключен */
      pill.style.transition = '';
    }
  };

  App.navigate = function (view) {
    if (App.view === view) return;
    App.view = view;
    var tab = view === 'sync' && document.body.classList.contains('android') ? 'settings' : view;
    document.querySelectorAll('#sidebar nav button').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-view') === tab);
    });
    App.moveNavPill();
    document.body.classList.remove('editing');
    renderView(true);
    App.resetLock();
  };

  /* ============ Размер карточек заметок ============ */
  /* Запрос №25 + «средние и крупные не отличаются»: мало менять min-ширину —
   * на телефоне обе настройки давали 2 колонки одинаковой ширины. Значения
   * подобраны так, чтобы менялось число колонок (3/2/1 на 390 px) и кегль. */
  var CARD_SIZES = { small: 108, medium: 160, large: 240 };
  App.setCardSize = function (v) {
    if (!CARD_SIZES[v]) v = 'medium';
    document.body.style.setProperty('--card-min', CARD_SIZES[v] + 'px');
    document.body.setAttribute('data-card-size', v);
    if (App.store && App.store.get('cardSize') !== v) App.store.set('cardSize', v);
  };

  /* ============ Системная кнопка «Назад» ============
   * Порядок: верхняя модалка → контекст-меню → открытая заметка →
   * другой раздел → только потом выход из приложения (см. MainActivity). */
  App.handleBack = function () {
    if (closeProfileMenu()) return true;
    var box = $('modals');
    var open = box ? box.querySelectorAll('.modal-back:not(.closing)') : [];
    var top = open.length ? open[open.length - 1] : null;
    if (top && typeof top._ncClose === 'function') {
      top._ncClose();
      return true;
    }
    var ctx = $('fmt-ctx');
    if (ctx && !ctx.classList.contains('hidden')) {
      ctx.classList.add('hidden');
      return true;
    }
    var sctx = $('spell-ctx');
    if (sctx && !sctx.classList.contains('hidden')) {
      sctx.classList.add('hidden');
      return true;
    }
    var cur = NC.ui && NC.ui.mods && NC.ui.mods[App.view];
    if (cur && typeof cur.handleBack === 'function' && cur.handleBack()) return true;
    if (App.view !== 'notes') {
      App.navigate('notes');
      return true;
    }
    return false;
  };

  /* ============ Профили ============
   * Профиль = отдельное хранилище со своим паролем, идентичностью и списком
   * доверенных устройств. Данные профилей не смешиваются: у каждого свой
   * vault/local. Реестр (profiles.json) хранит имена и активный id; для
   * профиля без пароля — только флаг nopw (старого — поле auto с ключом). */
  function loadProfiles() {
    return Promise.all([
      NC.bridge.read(PROFILES_FILE),
      /* null = список файлов недоступен: без него ничего не фильтруем,
       * чтобы сбой чтения не стёр имена профилей из реестра */
      NC.bridge.list().then(function (f) { return f || []; }, function () { return null; }),
      /* счётчики неудачных попыток входа — до первого showLock */
      App.pwLoad()
    ]).then(function (r) {
      var bytes = r[0];
      var files = r[1];
      var changed = false;
      App.forgottenProfiles = [];
      if (bytes) {
        try {
          var d = JSON.parse(U.fromUtf8(bytes));
          if (d && Array.isArray(d.profiles)) {
            var good = d.profiles.filter(function (p) { return p && typeof p.id === 'string' && p.id; });
            if (good.length) {
              App.profiles = good;
              App.profileId = d.active || good[0].id || App.profileId;
            }
          }
          if (d && Array.isArray(d.forgotten)) {
            App.forgottenProfiles = d.forgotten.filter(function (x) {
              return x && typeof x.id === 'string' && x.id;
            });
          }
        } catch (e) { /* битый реестр — оставляем профиль по умолчанию */ }
      }
      /* Профили без файла хранилища не показываем: запись в реестре появляется
       * сразу, а vault.<id>.nce — только после задания пароля. Если файл потом
       * удалили вручную, профиль тоже не отображаем (данные не трогаем). */
      if (files) {
        var n0 = App.profiles.length;
        App.profiles = App.profiles.filter(function (p) {
          if (files.indexOf(vaultFileFor(p.id)) < 0) return false;
          /* заготовка «Основное» получила хранилище — это уже настоящий профиль */
          if (p.temp) { delete p.temp; changed = true; }
          return true;
        });
        if (App.profiles.length !== n0) changed = true;
        if (!App.profiles.length) {
          App.profiles = [placeholderProfile()];
          changed = true;
        }
      } else if (!App.profiles.length) {
        App.profiles = [placeholderProfile()];
      }
      /* Восстановление: реестр потерян/битый или к нему добавили файлы
       * вручную — находим хранилища vault.<id>.nce и включаем их в список,
       * чтобы не переустанавливать приложение ради доступа к профилям.
       * Забытые («убраны из списка») профили не восстанавливаем: их файлы
       * лежат на диске, но приложение их больше не показывает. */
      var recovered = [];
      var forgotten = Object.create(null);
      App.forgottenProfiles.forEach(function (x) { forgotten[x.id] = 1; });
      if (files) files.forEach(function (f) {
        var m = /^vault\.(.+)\.nce$/.exec(f);
        if (m && !forgotten[m[1]] && !App.profiles.some(function (p) { return p.id === m[1]; })) {
          recovered.push(m[1]);
          App.profiles.push({ id: m[1], name: 'Профиль ' + m[1], created: 0, recovered: true });
        }
      });
      if (!App.profiles.some(function (p) { return p.id === App.profileId; })) {
        App.profileId = App.profiles[0].id;
      }
      /* Кнопка «Скрыть профиль» убрана: ранее скрытые профили показываем снова
       * и вычищаем флаг из реестра, чтобы данные не потерялись без кнопки возврата. */
      App.profiles.forEach(function (p) {
        if (p.hidden) { delete p.hidden; changed = true; }
      });
      if (recovered.length || changed) return writeProfiles().then(function () { return files; });
      return files;
    });
  }

  function writeProfiles() {
    var data = { v: 1, active: App.profileId, profiles: App.profiles };
    if (App.forgottenProfiles.length) data.forgotten = App.forgottenProfiles;
    return NC.bridge.write(PROFILES_FILE, U.utf8(JSON.stringify(data)));
  }

  /* Пустая заготовка «Основное» для случая, когда в списке не осталось
   * профилей. Исторический id 'default' (vault.nce) берём, только если он не
   * забыт; иначе новый id, чтобы не подхватить оставшийся на диске vault.nce. */
  function placeholderProfile() {
    if (!App.forgottenProfiles.some(function (x) { return x.id === 'default'; })) {
      return { id: 'default', name: 'Основное', created: 0 };
    }
    var id;
    do {
      id = U.id();
    } while (profileById(id) || App.forgottenProfiles.some(function (x) { return x.id === id; }));
    return { id: id, name: 'Основное', created: 0, temp: 1 };
  }

  App.profileName = function () {
    var p = App.profiles.filter(function (x) { return x.id === App.profileId; })[0];
    return p ? p.name : 'Профиль';
  };

  function profileById(id) {
    return App.profiles.filter(function (x) { return x.id === id; })[0] || null;
  }
  function profileQuickPassword(p, header) {
    if (header && header.nopw) return '';
    if (p && p.nopw) return '';
    if (p && p.auto) return String(p.auto);
    return null;
  }

  /* Переименование профиля: меняется только имя в реестре profiles.json;
   * id, файлы хранилища, пароль и ключи остаются прежними. */
  App.renameProfile = function (id, name) {
    var p = profileById(id);
    if (!p) return Promise.reject(new Error('Профиль не найден.'));
    var nm = String(name == null ? '' : name).trim();
    if (!nm) return Promise.reject(new Error('Введите название профиля.'));
    if (App.profiles.some(function (x) { return x.id !== id && x.name === nm; })) {
      return Promise.reject(new Error('Профиль с таким именем уже существует.'));
    }
    if (p.name === nm) return Promise.resolve(p);
    p.name = nm;
    return writeProfiles().then(function () {
      renderProfileSelects();
      return p;
    });
  };

  function renameProfileModal(id) {
    var p = profileById(id);
    if (!p) return null;
    var body = document.createElement('div');
    body.innerHTML =
      '<label>Название профиля<input id="rn-name" placeholder="Например: Работа" autocomplete="off"></label>' +
      '<div id="rn-err" class="err hidden"></div>';
    var input = body.querySelector('#rn-name');
    input.value = p.name;
    var modal = App.modal({
      title: 'Переименовать профиль',
      body: body,
      actions: [
        { label: 'Отмена' },
        {
          label: 'Сохранить', primary: true,
          onClick: function () {
            var errEl = body.querySelector('#rn-err');
            errEl.classList.add('hidden');
            return App.renameProfile(id, input.value).then(function () {
              App.toast('Профиль переименован', 'ok');
              App.logAction('Профиль переименован');
              return true;
            }).catch(function (e) {
              errEl.textContent = (e && e.message) || String(e);
              errEl.classList.remove('hidden');
              return false;
            });
          }
        }
      ]
    });
    setTimeout(function () {
      try { input.focus(); input.select(); } catch (e) { /* ignore */ }
    }, 40);
    return modal;
  }
  App.openRenameProfile = renameProfileModal;

  /* ============ Профиль без пароля ============
   * «Без пароля» — пароль не задаётся вообще: хранилище создаётся с пустым
   * паролем и маркером nopw в заголовке. Оно открывается без ввода пароля,
   * а рядом с файлом не лежит никакого секрета (только флаг nopw в
   * profiles.json). Защита — лишь от того, у кого нет доступа к папке data/.
   * Старые профили с полем auto (случайный ключ np1-…) продолжают
   * открываться прежним ключом; установка пароля убирает оба поля. */
  App.autoKey = function () {
    var p = App.profiles.filter(function (x) { return x.id === App.profileId; })[0];
    return (p && p.auto) ? String(p.auto) : '';
  };
  /* Пароль для автоматического входа: '' — новый профиль без пароля,
   * строка np1-… — старый профиль с ключом auto, null — обычный профиль. */
  App.quickPassword = function () {
    var p = App.profiles.filter(function (x) { return x.id === App.profileId; })[0];
    if (p && p.nopw) return '';
    if (p && p.auto) return String(p.auto);
    if (App.vault && App.vault.header && App.vault.header.nopw) return '';
    return null;
  };
  App.isPasswordless = function () { return App.quickPassword() !== null; };
  App.setNoPassword = function (on) {
    var p = App.profiles.filter(function (x) { return x.id === App.profileId; })[0];
    if (!p) return Promise.resolve();
    if (p.temp) delete p.temp;
    if (on) { p.nopw = 1; delete p.auto; }
    else { delete p.nopw; delete p.auto; }
    return writeProfiles();
  };
  /* совместимость со старыми профилями/переносом: поле auto (ключ np1-…) */
  App.setAutoKey = function (key) {
    var p = App.profiles.filter(function (x) { return x.id === App.profileId; })[0];
    if (!p) return Promise.resolve();
    if (key) { p.auto = String(key); delete p.nopw; }
    else delete p.auto;
    return writeProfiles();
  };

  /* Профиль на стартовом экране — кнопка с именем (как имя пользователя
   * в окне входа macOS); по нажатию — меню профилей и «Новый профиль…».
   * На экране создания кнопка видна, только если профилей больше одного. */
  function renderProfileSelects() {
    var name = App.profileName();
    ['lk-who', 'cr-who'].forEach(function (id) {
      var b = $(id);
      if (!b) return;
      var span = b.querySelector('.who-name');
      span.textContent = name;
      /* имя профиля — данные пользователя; переводим только стандартное */
      if (name === 'Основное') span.removeAttribute('data-nc-notr');
      else span.setAttribute('data-nc-notr', '');
    });
    var cw = $('cr-who');
    if (cw) cw.classList.toggle('hidden', App.profiles.length < 2);
    var pn = $('st-prof-name');
    if (pn) pn.textContent = name;
    if (global.NC && NC.i18n && NC.i18n.lang === 'en') {
      try { NC.i18n.apply('en'); } catch (e) { /* ignore */ }
    }
  }

  var whoMenu = null;
  function closeProfileMenu() {
    if (!whoMenu) return false;
    var m = whoMenu;
    whoMenu = null;
    document.removeEventListener('pointerdown', m._onDown, true);
    document.removeEventListener('keydown', m._onKey, true);
    if (m._anchor) m._anchor.setAttribute('aria-expanded', 'false');
    m.classList.add('closing');
    setTimeout(function () { m.remove(); }, 140);
    return true;
  }
  App.closeProfileMenu = closeProfileMenu;

  function openProfileMenu(anchor) {
    if (closeProfileMenu()) return;
    if (App.vault) return;
    var m = document.createElement('div');
    m.className = 'ctx-menu who-menu';
    m.setAttribute('role', 'menu');
    function item(icon, label, notr, onClick, checked) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', checked == null ? 'menuitem' : 'menuitemradio');
      if (checked != null) b.setAttribute('aria-checked', checked ? 'true' : 'false');
      b.innerHTML = '<svg class="btn-ico"><use href="#ico-' + icon + '"/></svg><span></span>';
      b.children[1].textContent = label;
      if (notr) b.children[1].setAttribute('data-nc-notr', '');
      b.onclick = function () { closeProfileMenu(); onClick(); };
      m.appendChild(b);
      return b;
    }
    function actionButton(icon, title, cls, onClick) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'who-act' + (cls ? ' ' + cls : '');
      b.setAttribute('role', 'menuitem');
      b.title = title;
      b.setAttribute('aria-label', title);
      b.innerHTML = '<svg class="btn-ico"><use href="#ico-' + icon + '"/></svg>';
      b.onclick = function (e) {
        if (e && e.stopPropagation) e.stopPropagation();
        closeProfileMenu();
        onClick();
      };
      return b;
    }
    App.profiles.forEach(function (p) {
      var row = document.createElement('div');
      row.className = 'who-row';
      row.setAttribute('role', 'none');
      var pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'who-pick';
      pick.setAttribute('role', 'menuitemradio');
      pick.setAttribute('aria-checked', p.id === App.profileId ? 'true' : 'false');
      pick.innerHTML = '<svg class="btn-ico"><use href="#ico-check"/></svg><span></span>';
      pick.children[1].textContent = p.name;
      if (p.name !== 'Основное') pick.children[1].setAttribute('data-nc-notr', '');
      pick.onclick = function () { closeProfileMenu(); switchProfile(p.id); };
      row.appendChild(pick);
      row.appendChild(actionButton('pencil', 'Переименовать профиль', '', function () { renameProfileModal(p.id); }));
      row.appendChild(actionButton('trash', 'Убрать профиль из списка', 'danger', function () { forgetProfileFromMenu(p); }));
      m.appendChild(row);
    });
    var sep = document.createElement('div');
    sep.className = 'ctx-sep';
    m.appendChild(sep);
    item('plus', 'Новый профиль…', false, newProfile);
    document.body.appendChild(m);
    if (global.NC && NC.i18n && NC.i18n.lang === 'en') {
      try { NC.i18n.apply('en'); } catch (e) { /* ignore */ }
    }
    var r = anchor.getBoundingClientRect();
    var w = m.offsetWidth;
    var left = Math.max(8, Math.min(global.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
    m.style.left = left + 'px';
    m.style.top = (r.bottom + 8) + 'px';
    m._anchor = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    m._onDown = function (e) {
      if (m.contains(e.target) || anchor.contains(e.target)) return;
      closeProfileMenu();
    };
    m._onKey = function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeProfileMenu(); anchor.focus(); return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      var items = Array.prototype.slice.call(m.querySelectorAll('button'));
      var i = items.indexOf(document.activeElement);
      i = e.key === 'ArrowDown' ? (i + 1) % items.length : (i <= 0 ? items.length - 1 : i - 1);
      items[i].focus();
    };
    document.addEventListener('pointerdown', m._onDown, true);
    document.addEventListener('keydown', m._onKey, true);
    whoMenu = m;
    var cur = m.querySelector('[aria-checked="true"]') || m.querySelector('button');
    try { cur.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }

  function afterProfileSwitch() {
    renderProfileSelects();
    NC.bridge.read(vaultFile()).then(function (bytes) {
      if (bytes) {
        showLock();
        /* профиль без пароля — открываем сразу, без экрана ожидания */
        if (App.isPasswordless()) setTimeout(function () { if (!App.vault) App.quickUnlock(); }, 30);
      } else showCreate();
    }).catch(function () { showCreate(); });
  }
  App.afterProfileSwitch = afterProfileSwitch;

  function switchProfile(id) {
    if (!id || id === App.profileId) return;
    if (App.vault) { App.toast('Сначала заблокируйте хранилище', 'err'); return; }
    App.profileId = id;
    writeProfiles().then(afterProfileSwitch);
  }

  function newProfile() {
    var body = document.createElement('div');
    body.innerHTML =
      '<p class="muted small">Отдельное хранилище со своим паролем.</p>' +
      '<label>Название профиля<input id="np-name" placeholder="Например: Работа"></label>' +
      '<div id="np-err" class="err hidden"></div>';
    App.modal({
      title: 'Новый профиль',
      body: body,
      actions: [
        { label: 'Отмена' },
        {
          label: 'Создать', primary: true,
          onClick: function (api) {
            var nameEl = body.querySelector('#np-name');
            var errEl = body.querySelector('#np-err');
            var name = (nameEl.value || '').trim();
            function fail(msg) { errEl.textContent = msg; errEl.classList.remove('hidden'); }
            if (!name) return fail('Введите название профиля.'), false;
            if (App.profiles.some(function (p) { return p.name === name; })) {
              return fail('Профиль с таким именем уже существует.'), false;
            }
            var id = U.id();
            App.profiles.push({ id: id, name: name, created: Date.now() });
            App.profileId = id;
            writeProfiles().then(function () {
              api.close();
              afterProfileSwitch();
              App.toast('Создан профиль «' + name + '»', 'ok');
            });
            return false;
          }
        }
      ]
    });
  }

  /* ============ «Забыть профиль» (файлы остаются на диске) ============
   * Кнопка-корзина в меню профилей и «Убрать профиль из списка…» в настройках
   * НЕ удаляют профиль с диска: приложение просто убирает запись из
   * profiles.json (раздел forgotten), больше не показывает профиль в списке
   * и не спрашивает его пароль. Файлы vault/local/attempts и привязка
   * биометрии остаются на месте; loadProfiles не «воскрешает» забытые id
   * при восстановлении по файлам. */
  function copyProfile(p) {
    var out = {};
    Object.keys(p).forEach(function (k) { out[k] = p[k]; });
    return out;
  }

  /* Убрать профиль id из списка. Активным становится следующий оставшийся
   * профиль (или пустая заготовка «Основное», если других нет). Файлы не
   * трогаем. Возвращает {name, wasActive, index, profileId}. */
  App.forgetProfile = function (id) {
    var p = profileById(id);
    if (!p) return Promise.resolve(null);
    var idx = App.profiles.indexOf(p);
    var entry = copyProfile(p);
    var wasActive = id === App.profileId;
    App.profiles = App.profiles.filter(function (x) { return x.id !== id; });
    if (!entry.temp && !App.forgottenProfiles.some(function (x) { return x.id === id; })) {
      App.forgottenProfiles.push(entry);
    }
    if (!App.profiles.length) App.profiles = [placeholderProfile()];
    if (wasActive || !profileById(App.profileId)) {
      App.profileId = App.profiles[Math.min(idx < 0 ? 0 : idx, App.profiles.length - 1)].id;
    }
    return writeProfiles().then(function () {
      return { name: entry.name, wasActive: wasActive, index: idx, profileId: App.profileId, entry: entry };
    });
  };

  /* Вернуть забытый профиль в список (кнопка «Отменить» в уведомлении).
   * at — прежняя позиция; makeActive — сделать активным (если убирали
   * активный профиль). Пустая заготовка «Основное» без файла убирается. */
  App.restoreForgottenProfile = function (rec, at, makeActive) {
    if (!rec || !rec.id || profileById(rec.id)) return Promise.resolve(null);
    var tempWasActive = false;
    App.profiles = App.profiles.filter(function (x) {
      if (!x.temp) return true;
      if (x.id === App.profileId) tempWasActive = true;
      return false;
    });
    App.forgottenProfiles = App.forgottenProfiles.filter(function (x) { return x.id !== rec.id; });
    var pos = Math.max(0, Math.min(at == null ? App.profiles.length : at, App.profiles.length));
    App.profiles.splice(pos, 0, copyProfile(rec));
    var activeChanged = false;
    if (makeActive || tempWasActive || !profileById(App.profileId)) {
      App.profileId = rec.id;
      activeChanged = true;
    }
    return writeProfiles().then(function () { return { activeChanged: activeChanged }; });
  };

  /* Сброс открытого хранилища в памяти (при «забыть» активного профиля). */
  function wipeOpenVault() {
    U.zero(App.vault && App.vault.dek);
    if (App.vault && App.vault.recs) {
      for (var i = 0; i < App.vault.recs.length; i++) App.vault.recs[i].obj = null;
      App.vault.recs.length = 0;
    }
    if (App.vault && App.vault.byId) App.vault.byId.clear();
    if (App.vault) {
      U.zero(App.ident && App.ident.signPrivBytes);
      U.zero(App.ident && App.ident.ecdhPrivBytes);
    }
    App.vault = null; App.store = null; App.ident = null;
    App.trusted = {}; App.deviceName = ''; App.deviceId = '';
    App._vaultCache = null;
    if (App._saveTimer) { clearTimeout(App._saveTimer); App._saveTimer = null; }
    if (App._lockTimer) { clearTimeout(App._lockTimer); App._lockTimer = null; }
    wipeSensitiveDom();
    $('app').classList.add('hidden');
  }

  /* «Забыть» ТЕКУЩИЙ (открытый) профиль из настроек: файлы остаются на
   * диске, приложение переключается на следующий профиль / экран создания. */
  App.forgetCurrentProfile = function () {
    return App.forgetProfile(App.profileId).then(function (res) {
      if (!res) return null;
      if (App.vault) wipeOpenVault();
      afterProfileSwitch();
      return res;
    });
  };

  function forgetProfileFromMenu(p) {
    App.forgetProfile(p.id).then(function (res) {
      if (!res) return;
      App.toast('Профиль «' + res.name + '» убран из списка', 'ok', {
        label: 'Отменить',
        onClick: function () {
          App.restoreForgottenProfile(res.entry, res.index, res.wasActive).then(function (out) {
            if (!out) return;
            if (out.activeChanged && !App.vault) { App._vaultCache = null; afterProfileSwitch(); }
            else renderProfileSelects();
          }).catch(function (e) {
            App.toast('Ошибка: ' + ((e && e.message) || e), 'err');
          });
        }
      });
      if (res.wasActive) { App._vaultCache = null; afterProfileSwitch(); }
      else renderProfileSelects();
    }).catch(function (e) {
      App.toast('Ошибка: ' + ((e && e.message) || e), 'err');
    });
  }

  function initProfiles() {
    ['lk-who', 'cr-who'].forEach(function (id) {
      var b = $(id);
      if (b) b.onclick = function () { openProfileMenu(b); };
    });
  }

  /* Выбор файла: подпись-кнопка, после выбора — имя файла */
  function resetFilePick(input) {
    if (!input) return;
    try { input.value = ''; } catch (e) { /* ignore */ }
    syncFilePick(input);
  }
  App.resetFilePick = resetFilePick;
  function syncFilePick(input) {
    var label = input.closest('.file-pick');
    if (!label) return;
    var f = input.files && input.files[0];
    var nameEl = label.querySelector('.fp-file');
    if (!nameEl) {
      nameEl = document.createElement('span');
      nameEl.className = 'fp-file';
      nameEl.setAttribute('data-nc-notr', '');
      label.appendChild(nameEl);
    }
    nameEl.textContent = f ? f.name : '';
    label.classList.toggle('chosen', !!f);
  }
  function initFilePicks() {
    document.querySelectorAll('.file-pick input[type="file"]').forEach(function (inp) {
      inp.addEventListener('change', function () { syncFilePick(inp); });
    });
  }

  /* ============ Enter ============
   * Enter в поле ввода нажимает основную кнопку формы:
   *  - экраны входа/создания → большая primary-кнопка («Войти», «Создать хранилище»);
   *  - модалки → primary-кнопка действий («Создать», «Сохранить», «Да»…).
   * Опасные действия (только danger, без primary) по Enter НЕ подтверждаются. */
  function initEnter() {
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.defaultPrevented) return;
      var t = e.target;
      if (!t || typeof t.closest !== 'function') return;
      var tag = String(t.tagName || '').toUpperCase();
      if (tag !== 'INPUT' && tag !== 'SELECT') return;
      var type = String(t.type || '').toLowerCase();
      if (type === 'checkbox' || type === 'radio' || type === 'file' ||
          type === 'button' || type === 'submit' || type === 'image') return;

      var btn = null;
      var modal = t.closest('.modal-back');
      if (modal) {
        btn = modal.querySelector('.actions button.primary');
      } else {
        var scr = t.closest('.screen');
        if (scr && !scr.classList.contains('hidden')) {
          btn = Array.prototype.filter.call(scr.querySelectorAll('[data-enter]'), function (b) {
            return b.offsetParent !== null;
          })[0] || null;
        }
      }
      if (!btn || btn.disabled) return;
      e.preventDefault();
      btn.click();
    }, false);
  }

  /* ============ Сплиттеры разделов =
   * Ручка между колонками: тянешь — меняется ширина соседней колонки.
   * Сторона 'prev' — ручка ресайзит колонку слева от себя (тащешь вправо —
   * шире), 'next' — колонку справа (инспектор паутины: тянешь вправо —
   * инспектор уже). Ширины пишутся в профиль (splitSizes) и применяются
   * при каждом входе; на узких экранах (≤900px) инлайн-ширины снимаются,
   * чтобы не спорить с мобильной раскладкой. */
  var SPLIT_CFG = {
    'notes-folders':   { sel: '.notes-folders', side: 'prev', min: 140, max: 380 },
    'notes-list':      { sel: '.notes-list',    side: 'prev', min: 200, max: 520 },
    'sheets-list':     { sel: '.sheets-list',   side: 'prev', min: 200, max: 520 },
    'graph-inspector': { sel: '#g-inspector',   side: 'next', min: 220, max: 480 }
  };

  function applySplitSizes() {
    var sizes = (App.store && App.store.get('splitSizes', null)) || {};
    var narrow = global.innerWidth <= 900;
    document.querySelectorAll('.splitter').forEach(function (sp) {
      var cfg = SPLIT_CFG[sp.getAttribute('data-split')];
      if (!cfg) return;
      var el = document.querySelector(cfg.sel);
      if (!el) return;
      var w = sizes[sp.getAttribute('data-split')];
      if (narrow || typeof w !== 'number' || !(w > 0)) el.style.width = '';
      else el.style.width = Math.round(w) + 'px';
    });
  }
  App.applySplitSizes = applySplitSizes;

  function initSplitters() {
    document.querySelectorAll('.splitter').forEach(function (sp) {
      var key = sp.getAttribute('data-split');
      var cfg = SPLIT_CFG[key];
      if (!cfg) return;
      sp.addEventListener('pointerdown', function (e) {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        var el = document.querySelector(cfg.sel);
        /* на узком экране колонки идут в одну — ресайсить нечего */
        if (!el || global.innerWidth <= 900) return;
        e.preventDefault();
        var x0 = e.clientX;
        var w0 = el.getBoundingClientRect().width;
        sp.classList.add('active');
        document.body.classList.add('splitting');
        try { sp.setPointerCapture(e.pointerId); } catch (err) { /* без захвата — тоже работает */ }
        var move = function (ev) {
          var dx = ev.clientX - x0;
          var w = cfg.side === 'next' ? w0 - dx : w0 + dx;
          if (w < cfg.min) w = cfg.min;
          if (w > cfg.max) w = cfg.max;
          el.style.width = Math.round(w) + 'px';
        };
        var up = function () {
          sp.removeEventListener('pointermove', move);
          sp.removeEventListener('pointerup', up);
          sp.removeEventListener('pointercancel', up);
          sp.classList.remove('active');
          document.body.classList.remove('splitting');
          /* размер — в профиль (store.set → автосохранение) */
          var sizes = App.store.get('splitSizes', null) || {};
          sizes[key] = Math.round(el.getBoundingClientRect().width);
          App.store.set('splitSizes', sizes);
        };
        sp.addEventListener('pointermove', move);
        sp.addEventListener('pointerup', up);
        sp.addEventListener('pointercancel', up);
      });
      /* двойной клик — вернуть ширину по умолчанию (как в CSS) */
      sp.addEventListener('dblclick', function () {
        var el = document.querySelector(cfg.sel);
        if (!el) return;
        el.style.width = '';
        var sizes = App.store.get('splitSizes', null) || {};
        if (sizes[key] !== undefined) {
          delete sizes[key];
          App.store.set('splitSizes', sizes);
        }
        App.toast('Ширина раздела сброшена');
      });
    });
    global.addEventListener('resize', applySplitSizes);
  }

  /* ============ Инициализация ============ */
  /* Тема — настройка устройства (не профиля): нужна уже на экране входа. */
  App.applyTheme = function (v) {
    if (v === 'dark' || v === 'light') document.body.setAttribute('data-theme', v);
    else document.body.removeAttribute('data-theme');
    try { global.localStorage.setItem('nc.theme', v || ''); } catch (e) { /* без localStorage — только на сеанс */ }
  };

  function boot() {
    NC.bridge.init();
    if (NC.theme) NC.theme.init();
    if (NC.haptics) NC.haptics.init();
    var theme = '';
    try { theme = global.localStorage.getItem('nc.theme') || ''; } catch (e) { /* по умолчанию — как в системе */ }
    App.applyTheme(theme);
    initEnter();
    initSplitters();
    /* Argon2-wasm: если не загрузился — defaultParams сам возьмёт PBKDF2 */
    initCreate();
    initLock();
    initProfiles();
    initImport();
    initFilePicks();
    global.addEventListener('resize', function () { App.moveNavPill(true); });
    /* смена дизайна/шрифтов/ширины сайдбара меняет геометрию пунктов —
     * подложка активного пункта всегда следует за кнопкой */
    if (global.ResizeObserver) {
      var navEl = document.querySelector('#sidebar nav');
      if (navEl) new ResizeObserver(function () { App.moveNavPill(true); }).observe(navEl);
    }

    document.querySelectorAll('#sidebar nav button').forEach(function (b) {
      b.onclick = function () { App.navigate(b.getAttribute('data-view')); };
    });
    $('btn-lock').onclick = function () { App.lock(false); };

    /* активность сбрасывает автоблокировку */
    ['pointerdown', 'keydown', 'wheel'].forEach(function (ev) {
      document.addEventListener(ev, function () { App.resetLock(); }, { passive: true });
    });

    /* файл, брошенный мимо зоны приёма (редактор заметки, таблицы), не
     * должен уводить WebView на file://…: свои зоны сами вызывают
     * preventDefault на dragover/drop, остальное гасим здесь */
    function droppedFiles(e) {
      var dt = e.dataTransfer;
      return !!(dt && dt.types && Array.prototype.indexOf.call(dt.types, 'Files') >= 0);
    }
    document.addEventListener('dragover', function (e) {
      if (!droppedFiles(e) || e.defaultPrevented) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
    });
    document.addEventListener('drop', function (e) {
      if (!droppedFiles(e) || e.defaultPrevented) return;
      e.preventDefault();
    });

    /* сохранение перед уходом */
    global.addEventListener('beforeunload', function () { if (App.vault) App.save(true); });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden && App.vault) App.save(true);
    });

    /* первый экран: профили → наличие хранилища активного профиля */
    loadProfiles().then(function (files) {
      renderProfileSelects();
      return files || NC.bridge.list();
    }).then(function (files) {
      if (files && files.indexOf(vaultFile()) >= 0) {
        showLock();
        /* вход без пароля: при запуске сразу открываем профиль */
        if (App.isPasswordless()) setTimeout(function () { if (!App.vault) App.quickUnlock(); }, 30);
      } else showCreate();
    }).catch(function (e) {
      App.toast('Ошибка доступа к файлам: ' + e.message, 'err');
      showCreate();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(typeof globalThis !== 'undefined' ? globalThis : this);
