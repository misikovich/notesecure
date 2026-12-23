/* NoteClean UI — profilexfer.js
 * Передача профиля по Bluetooth: на новом устройстве в стартовом окне —
 * «Войти по синхронизации», на устройстве с профилем — «Передать профиль».
 * Передаётся только зашифрованный файл хранилища (AES-256-GCM); пароль
 * вводится на принимающей стороне и по Bluetooth не уходит. Для профиля
 * без пароля передаётся только флаг nopw (секрета нет); старые профили
 * с ключом auto передают его вместе с файлом для совместимости.
 * Кадры: type 3 — JSON-метаданные, type 4 — байты vault.nce.
 *
 * №28: на Windows фильтр Web Bluetooth по 128-битному UUID иногда не
 * показывает телефон (UUID приходит в scan response). Добавлен режим
 * «показать все устройства» и понятные ошибки вместо сырого
 * «User cancelled the requestDevice() chooser». */
(function (global) {
  'use strict';
  var NC = global.NC;
  var App = global.App;
  var U = NC.util;
  var $ = App.$;
  var TYPE_META = 3, TYPE_DATA = 4;
  var busy = false;

  function withTimeout(p, ms, msg) {
    return new Promise(function (res, rej) {
      var t = setTimeout(function () {
        try { NC.bridge.bt.stop(); } catch (e) { /* ignore */ }
        rej(new Error(msg));
      }, ms);
      p.then(function (v) { clearTimeout(t); res(v); },
             function (e) { clearTimeout(t); rej(e); });
    });
  }

  function connectRole(onLog, all) {
    if (NC.bridge.platform === 'win') return NC.transport.connectCentral(onLog, { all: !!all });
    if (NC.bridge.platform === 'android') return NC.transport.startPeripheral(onLog);
    return Promise.reject(new Error('Bluetooth недоступен на этой платформе'));
  }

  function stopBt() { try { NC.bridge.bt.stop(); } catch (e) { /* ignore */ } }

  /* Сырые сообщения Chrome/Android → понятный текст (№28). */
  function friendlyBtError(e) {
    var m = String((e && e.message) || e || '');
    if (/cancelled|canceled|chooser|отмен/i.test(m)) {
      return 'Устройство не выбрано. Включите «Передать профиль» на телефоне и повторите поиск — ' +
        'или нажмите «Показать все устройства».';
    }
    if (/not found|no device|не найдено/i.test(m)) {
      return 'Устройство NoteClean не найдено. Проверьте, что на телефоне открыт раздел «Синхронизация» ' +
        'и нажата кнопка «Передать профиль».';
    }
    return m;
  }

  /* ================= отправка ================= */
  function sendProfile(btn, all) {
    if (busy) return;
    if (!App.vault) { App.toast('Сначала войдите в профиль', 'err'); return; }
    busy = true;
    if (btn) btn.disabled = true;
    App.logAction('Передача профиля: старт');
    var stopped = false, sender;

    withTimeout(connectRole(function (m) { App.toast(m); }, all), (App.syncConnectMs || 45000),
      'Не удалось подключиться за ' + Math.round((App.syncConnectMs || 45000) / 1000) + ' с').then(function (t) {
      sender = t;
      return NC.bridge.read(App.vaultFile()).then(function (bytes) {
        if (!bytes || !bytes.length) throw new Error('Файл хранилища не найден');
        return U.sha256(bytes).then(function (hash) {
          var cs = t.maxChunk || 180;
          var parts = NC.sync.splitParts(bytes, cs);
          var metaObj = {
            k: 'profile', v: 1, size: bytes.length, parts: parts.length,
            sha: U.b64encode(hash), name: App.profileName()
          };
          /* профиль без пароля: новый (nopw) не передаёт никакого секрета —
           * только флаг; старый (auto) передаёт ключ вместе с файлом */
          if (App.isPasswordless()) {
            if (App.autoKey()) metaObj.auto = App.autoKey();
            else metaObj.nopw = true;
          }
          var meta = U.utf8(JSON.stringify(metaObj));
          var def = new NC.sync.Deframer();
          var ack = new Promise(function (res, rej) {
            t.onFrame(function (f) {
              var m;
              try { m = def.push(f); } catch (e) { rej(e); return; }
              if (!m || m.type !== TYPE_META) return;
              try {
                var o = JSON.parse(U.fromUtf8(m.bytes));
                if (o.k === 'profile-ok') res(o);
                else if (o.k === 'profile-err') rej(new Error(o.msg || 'Приём отклонён'));
              } catch (e) { rej(e); }
            });
          });
          /* кадры готовим по одной части, а не все сразу: профиль любого
           * размера не обязан целиком помещаться в памяти кадров */
          function sendFrames(frames) {
            var p = Promise.resolve();
            frames.forEach(function (f) { p = p.then(function () { return t.send(f); }); });
            return p;
          }
          var chain = Promise.resolve().then(function () {
            return sendFrames(NC.sync.chunk(TYPE_META, 1, meta, cs));
          });
          parts.forEach(function (part, idx) {
            var msgId = NC.sync.profilePartMsgId(idx);
            chain = chain.then(function () {
              return sendFrames(NC.sync.chunk(TYPE_DATA, msgId, part, cs));
            });
          });
          return chain.then(function () {
            var closed = new Promise(function (_, reject) { t.onClose(reject); });
            return withTimeout(Promise.race([ack, closed]), 30000, 'Принимающее устройство не подтвердило приём');
          });
        });
      }).then(function (ack) {
        stopped = true;
        App.toast('Профиль передан: ' + Math.round((ack.size || 0) / 1024) + ' КБ', 'ok');
        App.logAction('Передача профиля: готово');
      });
    }).catch(function (e) {
      if (!stopped) App.toast('Передача профиля: ' + friendlyBtError(e), 'err');
      App.logAction('Передача профиля: ошибка — ' + friendlyBtError(e), 1);
    }).then(function () {
      busy = false;
      if (sender) sender.close();
      if (btn) btn.disabled = false;
      stopBt();
    });
  }

  /* ================= приём ================= */
  function receiveProfile() {
    if (busy) return;
    if (App.vault) { App.toast('Хранилище уже открыто — приём не нужен'); return; }
    busy = true;

    var body = document.createElement('div');
    body.innerHTML = '<p class="pxfer-status">Включите передачу на устройстве с профилем:</p>' +
      '<p class="muted small">На нём откройте Настройки → Синхронизация → «Передать профиль». ' +
      'После этого нажмите «Найти устройство».</p>' +
      '<div class="pxfer-bar"><i></i></div>' +
      '<button type="button" class="primary pxfer-start">Найти устройство</button>' +
      '<button type="button" class="ghost small pxfer-all hidden">Показать все Bluetooth-устройства</button>';
    var status = body.querySelector('.pxfer-status');
    var bar = body.querySelector('.pxfer-bar i');
    var startBtn = body.querySelector('.pxfer-start');
    var allBtn = body.querySelector('.pxfer-all');
    var cancelled = false, done = false, attemptNo = 0;
    var def = new NC.sync.Deframer();
    var meta = null;
    var dataParts = [], dataGot = 0;
    var receiver, idle;
    function stopReceiver() {
      clearTimeout(idle);
      if (receiver) receiver.close();
      receiver = null;
    }
    function armIdle() {
      clearTimeout(idle);
      idle = setTimeout(function () { finish('Устройство не отвечает', true); }, 30000);
    }

    function finish(msg, err) {
      if (done) return;
      stopReceiver();
      if (!err) done = true;
      status.textContent = msg;
      status.className = 'pxfer-status ' + (err ? 'err' : 'ok');
      if (err) {
        /* №28: ошибку можно повторить, не закрывая окно */
        startBtn.classList.remove('hidden');
        startBtn.disabled = false;
        startBtn.textContent = 'Повторить поиск';
        allBtn.classList.remove('hidden');
      }
    }

    var modal = App.modal({
      title: 'Вход по синхронизации',
      body: body,
      closable: true,
      onClose: function () {
        stopReceiver();
        if (!done) { cancelled = true; stopBt(); busy = false; }
      },
      actions: [{ label: 'Отмена', onClick: function () {
        cancelled = true; stopBt(); busy = false;
      } }]
    });

    function attempt(all) {
      if (cancelled || done) return;
      var no = ++attemptNo;
      startBtn.classList.add('hidden');
      startBtn.disabled = true;
      allBtn.classList.add('hidden');
      meta = null;
      dataParts = [];
      dataGot = 0;
      def = new NC.sync.Deframer();
      status.className = 'pxfer-status';
      status.textContent = all
        ? 'Поиск среди всех Bluetooth-устройств…'
        : (NC.bridge.platform === 'win' ? 'Поиск NoteClean…' : 'Ожидание подключения…');
      stopBt();

      withTimeout(connectRole(function (m) { if (no === attemptNo) status.textContent = m; }, all),
        (App.syncConnectMs || 60000),
        'Никто не подключился за ' + Math.round((App.syncConnectMs || 60000) / 1000) +
          ' с — включите передачу на втором устройстве').then(function (t) {
        if (no !== attemptNo || cancelled) { try { t.close(); } catch (e) { /* ignore */ } return; }
        receiver = t;
        armIdle();
        t.onClose(function (err) {
          if (!cancelled && no === attemptNo && receiver === t) finish(friendlyBtError(err), true);
        });
        if (!receiver) return;
        status.textContent = 'Подключено, ждём данные…';
        t.onFrame(function (f) {
          if (cancelled || no !== attemptNo || receiver !== t) return;
          armIdle();
          var m;
          try { m = def.push(f); } catch (e) { finish('Ошибка кадра: ' + e.message, true); return; }
          if (!m) return;
          /* каждое сообщение (заголовок и каждая часть) — отдельный Deframer:
           * msgId частей могут повторяться после 65534 штук */
          def = new NC.sync.Deframer();
          if (m.type === TYPE_META) {
            try {
              var o = JSON.parse(U.fromUtf8(m.bytes));
              if (o.k !== 'profile') throw new Error('Неизвестный тип передачи');
              if (typeof o.size !== 'number' || !isFinite(o.size) || Math.floor(o.size) !== o.size || !(o.size > 0)) {
                throw new Error('Недопустимый размер профиля');
              }
              var totalParts = o.parts === undefined ? 1 : o.parts;
              if (typeof totalParts !== 'number' || !isFinite(totalParts) ||
                  Math.floor(totalParts) !== totalParts || totalParts < 1) {
                throw new Error('Недопустимый размер профиля');
              }
              if (o.auto && (typeof o.auto !== 'string' || o.auto.length > 200)) {
                throw new Error('Некорректный ключ профиля');
              }
              if (o.nopw !== undefined && o.nopw !== true && o.nopw !== 1) {
                throw new Error('Некорректный режим профиля');
              }
              meta = o;
              meta.parts = totalParts;
              dataParts = [];
              dataGot = 0;
              status.textContent = 'Получение «' + (o.name || 'профиль') + '»…';
            } catch (e) { finish(e.message, true); return; }
          } else if (m.type === TYPE_DATA) {
            if (!meta) { finish('Данные без заголовка', true); return; }
            dataParts.push(m.bytes);
            dataGot += m.bytes.length;
            if (dataParts.length > meta.parts || dataGot > meta.size) { finish('Размер не совпал', true); return; }
            if (dataParts.length < meta.parts) { armIdle(); return; }
            var payload = dataParts.length === 1 ? dataParts[0] : U.concat(dataParts);
            if (payload.length !== meta.size) { finish('Размер не совпал', true); return; }
            var curMeta = meta;
            meta = null;
            dataParts = [];
            dataGot = 0;
            clearTimeout(idle);
            t.onClose(function () {}); // The complete payload is local. Finish the atomic import.
            U.sha256(payload).then(function (hash) {
              if (U.b64encode(hash) !== curMeta.sha) throw new Error('Контрольная сумма не совпала');
              return NC.bridge.read(App.vaultFile()).then(function (exists) {
                if (exists && exists.length) throw new Error('Профиль уже существует — приём отменён');
                return NC.bridge.write(App.vaultFile(), payload);
              });
            }).then(function () {
              /* режим полученного профиля: старый auto-ключ, новый nopw-флаг
               * или обычный профиль с паролем (сбрасываем возможный старый флаг) */
              if (curMeta.auto) return App.setAutoKey(curMeta.auto);
              if (curMeta.nopw) return App.setNoPassword(true);
              if (App.isPasswordless()) return App.setNoPassword(false);
            }).then(function () {
              /* подтверждение отправителю */
              var ok = U.utf8(JSON.stringify({ k: 'profile-ok', size: curMeta.size }));
              var ackFrames = NC.sync.chunk(TYPE_META, 3, ok, t.maxChunk || 180);
              var chain = Promise.resolve();
              ackFrames.forEach(function (f) {
                chain = chain.then(function () { return t.send(f); });
              });
              return chain;
            }).then(function () {
              var noPw = !!(curMeta.auto || curMeta.nopw);
              finish(noPw
                ? (curMeta.auto ? 'Профиль получен. Пароль не нужен — вход без пароля.'
                                 : 'Профиль получен. Пароль не задан — вход без пароля.')
                : 'Профиль получен. Введите пароль от него.', false);
              App.toast(noPw ? 'Профиль получен — вход без пароля' : 'Профиль получен — введите пароль', 'ok');
              setTimeout(function () {
                try { modal.close(); } catch (e) { /* ignore */ }
                location.reload();
              }, 1600);
            }).catch(function (e) {
              finish('Ошибка приёма: ' + (e.message || e), true);
            });
          }
        });
      }).catch(function (e) {
        if (cancelled || no !== attemptNo) return;
        finish(friendlyBtError(e), true);
      });
    }

    startBtn.onclick = function () { attempt(false); };
    allBtn.onclick = function () { attempt(true); };
    /* На Android выбор устройства не нужен — сразу ждём Windows.
     * На Windows сначала просим включить передачу на телефоне, чтобы
     * окно выбора Bluetooth не открывалось впустую. */
    if (NC.bridge.platform === 'win') startBtn.classList.remove('hidden');
    else attempt(false);
  }

  function init() {
    var btn = $('cr-sync');
    if (btn) btn.onclick = function () { receiveProfile(); };
    var send = $('sync-send');
    if (send) send.onclick = function () { sendProfile(send, false); };
    var sendAll = $('sync-send-all');
    if (sendAll) {
      if (NC.bridge.platform !== 'win') sendAll.classList.add('hidden');
      sendAll.onclick = function () { sendProfile(sendAll, true); };
    }
    var syncAll = $('sync-all');
    if (syncAll && NC.bridge.platform !== 'win') syncAll.classList.add('hidden');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof globalThis !== 'undefined' ? globalThis : this);
