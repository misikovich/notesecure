/* NoteClean UI — syncui.js
 *
 * Кнопка «Синхронизировать»: Windows = central (скан), Android = peripheral
 * (advertiser). Первое сопряжение — модалка с SAS-кодом; trusted — молча. */
(function (global) {
  'use strict';
  var NC = global.NC;
  var App = global.App;
  var $ = App.$;

  var running = false;
  var engine = null;

  /* любое ожидание связи ограничено — иначе телефон «висит»
   * в бесконечном подключении и не показывает ошибку. */
  function withTimeout(p, ms, msg) {
    return new Promise(function (res, rej) {
      var t = setTimeout(function () {
        rej(new Error(msg));
        if (engine) engine.cancel();
      }, ms);
      p.then(function (v) { clearTimeout(t); res(v); },
             function (e) { clearTimeout(t); rej(e); });
    });
  }

  /* ============ лог ============ */
  function log(el, msg) {
    var box = $(el);
    var time = new Date().toLocaleTimeString('ru-RU');
    box.textContent += '[' + time + '] ' + msg + '\n';
    box.scrollTop = box.scrollHeight;
  }

  function setStatus(text, cls) {
    var el = $('sync-status');
    el.textContent = text || '';
    el.className = 'sync-status' + (cls ? ' ' + cls : '');
  }

  /* ============ список доверенных ============ */
  function renderTrusted() {
    var box = $('trusted-list');
    box.innerHTML = '';
    var ids = Object.keys(App.trusted || {});
    $('trusted-empty').classList.toggle('hidden', ids.length > 0);
    ids.forEach(function (id) {
      var t = App.trusted[id];
      var el = document.createElement('div');
      el.className = 'trusted-item';
      var info = document.createElement('div');
      info.innerHTML = '<div class="nm"></div><div class="id"></div>';
      info.children[0].textContent = t.name || 'Устройство';
      info.children[1].textContent = id.slice(0, 44) + (id.length > 44 ? '…' : '');
      var btn = document.createElement('button');
      btn.className = 'ghost danger';
      btn.textContent = 'Забыть';
      btn.onclick = function () {
        App.confirm('Забыть устройство?', 'При следующей синхронизации потребуется заново сверить код.').then(function (ok) {
          if (!ok) return;
          delete App.trusted[id];
          App.saveLocal();
          renderTrusted();
        });
      };
      el.appendChild(info); el.appendChild(btn);
      box.appendChild(el);
    });
  }

  /* ============ общий запуск Engine ============ */
  function runEngine(opts) {
    /* opts: {side, transport, name, onLog, onDone} */
    var dismissSAS;
    var e = new NC.sync.Engine({
      side: opts.side,
      ident: App.ident,
      name: App.deviceName,
      trusted: App.trusted,
      vault: App.vault,
      store: App.store,
      transport: opts.transport,
      chunk: opts.transport.maxChunk || 180,
      onState: function (s) { opts.onLog('состояние: ' + s); },
      onNeedConfirm: function (info) {
        opts.onLog('требуется подтверждение, SAS = ' + info.sas);
        dismissSAS = showSAS(info, function (ok) {
          if (ok) { e.userConfirm(); opts.onLog('сопряжение подтверждено'); }
          else { e.userReject(); opts.onLog('сопряжение отклонено'); }
        });
      },
      onTrust: function (id, name) {
        App.trusted[id] = { name: name, added: Date.now() };
        App.saveLocal();
        renderTrusted();
        App.logAction('Сопряжено с «' + name + '»');
        opts.onLog('устройство «' + name + '» добавлено в доверенные');
      },
      onError: function (err) {
        opts.onLog('ошибка: ' + (err.message || err.code || err));
      }
    });
    engine = e;
    return e.run().then(function (stats) {
      opts.onLog('готово. отправлено: ' + stats.pushed + ', получено: ' + stats.pulled +
        ', конфликтов: ' + stats.conflicts);
      return stats;
    }).finally(function () {
      if (dismissSAS) dismissSAS();
      if (engine === e) engine = null;
      if (App.vault === e.o.vault && (e.state === 'done' || e.stats.pulled || e.stats.conflicts)) return App.save(true);
    });
  }

  function showSAS(info, cb) {
    var body = document.createElement('div');
    body.innerHTML =
      '<p>Сверьте код на <b>обоих</b> устройствах. Если коды совпадают — подтвердите.</p>' +
      '<div class="sas-box"></div>' +
      '<p class="muted small">Устройство: <b class="peer"></b></p>';
    body.querySelector('.sas-box').textContent = info.sas;
    body.querySelector('.peer').textContent = info.peer.name;
    var done = false;
    var modal = App.modal({
      onClose: function () { if (!done) cb(false); },
      title: 'Подтверждение сопряжения',
      body: body,
      closable: false,
      actions: [
        {
          label: 'Отклонить', danger: true, onClick: function () {
            done = true; cb(false);
          }
        },
        {
          label: 'Коды совпали — подтвердить', primary: true, onClick: function () {
            done = true; cb(true);
          }
        }
      ]
    });
    return function () { done = true; modal.close(); };
  }

  /* ============ кнопка «Синхронизировать» ============ */
  function btErrorText(e) {
    var m = String((e && e.message) || e || '');
    if (m === 'Синхронизация отменена') return m;
    if (/cancelled|canceled|chooser|отмен/i.test(m)) {
      return 'Устройство не выбрано. Включите синхронизацию на телефоне и повторите — ' +
        'или нажмите «Показать все Bluetooth-устройства».';
    }
    /* Windows 11 + Android: GetGattServicesForUuid иногда отвечает 0x80070016
     * (ERROR_BAD_COMMAND); начиная с 2.9.0 сервисы читаются без фильтра по
     * UUID и с повтором, но если стек всё равно сорвался — объясняем понятно. */
    if (/0x80070016|не опознает команду/i.test(m)) {
      return 'Телефон не ответил на запрос служб Bluetooth. Включите синхронизацию на телефоне заново и повторите.';
    }
    if (/0x8000FFFF|разрушительный сбой/i.test(m)) {
      return 'Bluetooth-связь с телефоном сорвалась. Включите Bluetooth на компьютере и синхронизацию на телефоне заново, затем повторите.';
    }
    return m;
  }

  function startSync(all) {
    if (running) return;
    if (!App.vault) { App.toast('Хранилище заблокировано', 'err'); return; }
    running = true;
    $('sync-go').disabled = true;
    if ($('sync-all')) $('sync-all').disabled = true;
    setStatus('Синхронизация…', 'busy');
    App.logAction('Синхронизация запущена');
    log('sync-log', '--- запуск ---');

    var isCentral = NC.bridge.platform === 'win';
    var connectMs = App.syncConnectMs || 45000;
    var connectP;
    if (NC.bridge.platform === 'dev') {
      setStatus('Bluetooth-синхронизация недоступна на этой платформе', 'err');
      log('sync-log', 'platform=dev: Bluetooth недоступен');
      running = false;
      $('sync-go').disabled = false;
      $('sync-all').disabled = false;
      return;
    }
    $('sync-cancel').classList.remove('hidden');
    if (isCentral) {
      log('sync-log', all ? 'скан всех Bluetooth-устройств…' : 'скан устройств NoteClean…');
      connectP = withTimeout(NC.transport.connectCentral(function (m) { log('sync-log', m); }, { all: !!all }),
        connectMs, 'Не удалось подключиться за ' + Math.round(connectMs / 1000) + ' с: второе устройство не найдено');
    } else {
      log('sync-log', 'рекламируюсь, жду подключения…');
      connectP = withTimeout(NC.transport.startPeripheral(function (m) { log('sync-log', m); }),
        connectMs, 'Никто не подключился за ' + Math.round(connectMs / 1000) + ' с: включите синхронизацию на втором устройстве');
    }

    connectP.then(function (transport) {
      log('sync-log', 'соединение установлено (' + (isCentral ? 'central' : 'peripheral') + ')');
      return withTimeout(runEngine({
        side: isCentral ? 'A' : 'B',
        transport: transport,
        onLog: function (m) { log('sync-log', m); }
      }), 180000, 'Синхронизация не завершилась за 3 минуты');
    }).then(function (stats) {
      setStatus('Синхронизация завершена: +' + stats.pushed + ' / +' + stats.pulled +
        (stats.conflicts ? ', конфликтов: ' + stats.conflicts : ''), 'ok');
    }).catch(function (e) {
      var msg = btErrorText(e);
      if (msg === 'Синхронизация отменена') setStatus(msg);
      else setStatus('Ошибка: ' + msg, 'err');
      log('sync-log', 'прервано: ' + msg);
    }).finally(function () {
      $('sync-cancel').classList.add('hidden');
      running = false;
      $('sync-go').disabled = false;
      if ($('sync-all')) $('sync-all').disabled = false;
      NC.bridge.bt.stop();
    });
  }

  /* ============ инициализация ============ */
  function init() {
    App.cancelSync = function () {
      if (engine) engine.cancel();
      NC.bridge.bt.stop();
    };
    $('sync-cancel').onclick = App.cancelSync;
    var go = $('sync-go');
    if (go) go.onclick = function () { startSync(false); };
    var all = $('sync-all');
    if (all) {
      /* №28: если фильтр по UUID не находит телефон — показать все устройства */
      if (NC.bridge.platform !== 'win') all.classList.add('hidden');
      all.onclick = function () { startSync(true); };
    }
  }

  NC.ui.register('sync', {
    handleBack: function () {
      if (!document.body.classList.contains('android')) return false;
      App.navigate('settings');
      return true;
    },
    render: function () {
      if (!App.store) return;
      renderTrusted();
      NC.bridge.bt.available().then(function (ok) {
        if (!ok && NC.bridge.platform !== 'dev') {
          setStatus('Bluetooth недоступен', 'err');
        } else if (!running) {
          setStatus('');
        }
      });
    },
    onUnlock: function () { renderTrusted(); }
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof globalThis !== 'undefined' ? globalThis : this);
