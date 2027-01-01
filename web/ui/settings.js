/* NoteClean UI — settings.js: имя устройства, пароль/keyfile, автоблокировка,
 * экспорт/импорт, статистика */
(function (global) {
  'use strict';
  var NC = global.NC;
  var App = global.App;
  var U = NC.util;
  var $ = App.$;

  /* Текст ошибки проверки пароля: учитывает тайм-аут после серии
   * неудачных попыток (attempts.json, см. App.openVaultLimited). */
  function pwErr(e, base) {
    var msg = base || '';
    if (e && e.code === 'LOCKED_OUT') {
      return App.pwLockedText(e.waitMs || App.pwRemaining(App.profileId));
    }
    if (e && e.code === 'BAD_PASSWORD') {
      var wait = e.waitMs || 0;
      var left = (e.left != null) ? e.left : App.pwAttemptsLeft(App.profileId);
      if (wait > 0) return msg + ' ' + App.pwLockedText(wait);
      if (left > 0) return msg + ' Осталось попыток: ' + left + '.';
      return msg;
    }
    return msg + ' Ошибка: ' + ((e && e.message) ? e.message : e);
  }

  function fmtBytes(n) {
    if (n < 1024) return n + ' Б';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' КБ';
    return (n / 1048576).toFixed(2) + ' МБ';
  }

  function renderStats() {
    var box = $('st-stats');
    if (!App.vault) { box.innerHTML = ''; return; }
    var st = App.vault.stats();
    var overheadPct = st.plain ? ((st.enc - st.plain) / st.plain * 100).toFixed(1) : '0';
    box.innerHTML = '';
    [
      ['Записей', st.records, 'Всего зашифрованных кадров в файле хранилища: заметки, узлы, таблицы и настройки вместе'],
      ['Данные (чистые)', fmtBytes(st.plain), 'Сколько места занимают данные до шифрования (открытый размер)'],
      ['Файл (зашифровано)', fmtBytes(st.enc), 'Сколько занимает сам файл vault.nce на диске — уже с шифрованием'],
      ['Накладные расходы', (overheadPct > 0 ? '+' : '') + overheadPct + '%', 'Прирост размера из-за шифрования: 36 байт на каждую запись (nonce + тег + номер)'],
      ['Заметок', App.store.listNotes().length, 'Количество созданных заметок'],
      ['Узлов графа', App.store.listNodes().length, 'Узлов «паутины» — сущностей, связанных нитями'],
      ['KDF', App.vault.header.kdf.alg, 'Алгоритм выделения ключа из пароля: Argon2id (или PBKDF2, если Argon2 недоступен)']
    ].forEach(function (kv) {
      var el = document.createElement('div');
      el.className = 'stat';
      el.title = kv[2];
      el.innerHTML = '<div class="v"></div><div class="k"></div><div class="h"></div>';
      el.children[0].textContent = kv[1];
      el.children[1].textContent = kv[0];
      el.children[2].textContent = kv[2];
      box.appendChild(el);
    });
    $('st-devid').textContent = App.deviceId;
    var ver = $('st-appver');
    if (ver) ver.textContent = App.VERSION || '1.0.0';
  }

  function renderSecState() {
    var kf = !!App.vault.header.kf;
    var nopw = App.isPasswordless();
    $('st-kf-state').textContent = nopw
      ? 'Профиль без пароля. Задайте пароль, чтобы включить защиту.'
      : (kf ? 'Вход по паролю и файлу-ключу.' : '');
    var bk = $('st-backup-note');
    /* путь сохранения показывается отдельным блоком «Корень папки данных» */
    if (bk) {
      bk.textContent = nopw
        ? 'У профиля нет пароля — копию можно открыть без него.'
        : 'Копия зашифрована и открывается только вашим паролем.';
    }
    $('st-old-kf-row').classList.toggle('hidden', !kf);
    var row = $('st-old-pw-row');
    if (row) row.classList.toggle('hidden', nopw);
    var btn = $('st-apply-sec');
    if (btn) btn.textContent = nopw ? 'Установить пароль' : 'Сменить пароль';
  }

  /* Панель биометрии Android: статус и переключатель —
   * строго по ТЕКУЩЕМУ профилю. У профиля без пароля вход по биометрии
   * не нужен (и старый auto-ключ тоже: он и так открывается без пароля). */
  function renderBioPanel() {
    var panel = $('st-bio-panel');
    if (!panel) return;
    var isA = NC.bridge.platform === 'android';
    panel.classList.toggle('hidden', !isA);
    if (!isA || !NC.bridge.bio) return;
    var pid = App.profileId;
    var noLoginPw = App.isPasswordless();
    $('st-bio').disabled = noLoginPw;
    if (noLoginPw) {
      $('st-bio').checked = false;
      $('st-bio-note').textContent = 'Не требуется: профиль без пароля открывается сразу.';
      return;
    }
    NC.bridge.bio.status(pid).then(function (s) {
      if (pid !== App.profileId || !App.store) return; /* профиль уже другой */
      var on = !!(s && s.enabled);
      $('st-bio').checked = on;
      $('st-bio-note').textContent = !s || !s.available
        ? 'На этом устройстве биометрия не настроена.'
        : (on ? 'Включено: профиль можно открыть отпечатком/лицом.'
              : 'Доступно: включите, чтобы входить без пароля.');
    }).catch(function () {
      if (pid === App.profileId) $('st-bio-note').textContent = 'Биометрия недоступна.';
    });
  }

  /* ============ смена пароля / keyfile ============ */
  function updatePwStrength() {
    var el = $('st-pw-strength');
    if (!el) return;
    var v = $('st-new-pw') ? $('st-new-pw').value : '';
    if (!v) { el.textContent = ''; el.className = 'muted small'; return; }
    var s = U.pwStrength(v);
    el.textContent = s.label;
    el.className = s.ok ? 'muted small' : 'err small';
  }

  function applySecurity() {
    var err = $('st-err');
    err.classList.add('hidden');
    function fail(m) { err.textContent = m; err.classList.remove('hidden'); }

    var nopw = App.isPasswordless();
    /* у профиля без пароля текущий пароль пустой (или старый ключ auto) */
    var oldPw = nopw ? App.quickPassword() : $('st-old-pw').value;
    var newPw = $('st-new-pw').value;
    var newPw2 = $('st-new-pw2').value;
    var choice = $('st-kf-choice').value;
    if (oldPw == null || (!nopw && !oldPw)) return fail('Введите текущий пароль.');
    if (newPw.length < 8) return fail('Новый пароль — минимум 8 символов.');
    var pwChk = U.pwStrength(newPw);
    if (!pwChk.ok) return fail('Новый пароль слишком простой: ' + pwChk.reason);
    if (newPw !== newPw2) return fail('Новые пароли не совпадают.');
    if (newPw === oldPw) return fail('Новый пароль совпадает с текущим — придумайте другой.');

    var oldKfP = Promise.resolve(null);
    if (App.vault.header.kf) {
      if (!$('st-old-kf').files[0]) return fail('Выберите текущий файл-ключ.');
      oldKfP = App.readFile($('st-old-kf').files[0]);
    }
    var newKfP = Promise.resolve(null);
    var useNewKf = false;
    if (choice === 'new') {
      if (!$('st-new-kf').files[0]) return fail('Выберите новый файл-ключ.');
      useNewKf = true;
      newKfP = App.readFile($('st-new-kf').files[0]);
    }

    App.confirm('Сменить пароль?',
      'Данные будут перешифрованы новым ключом. Старый пароль перестанет работать сразу. ' +
      'Заметки, паутины, таблицы и журнал сохранятся.', false).then(function (ok) {
      if (!ok) return;

      $('st-apply-sec').disabled = true;
      oldKfP.then(function (oldKf) {
        return newKfP.then(function (newKf) {
          var targetKf;
          if (choice === 'off') targetKf = null;
          else if (useNewKf) targetKf = newKf;
          else targetKf = oldKf; /* keep */
          return NC.crypto.rewrap(
            App.vault.header, App.vault.dek,
            oldPw, oldKf,
            newPw, targetKf,
            null /* params: defaultParams() */
          );
        });
      }).then(function (newHeader) {
        App.vault.header = newHeader;
        return App.save(true);
      }).then(function () {
        /* профиль больше не «без пароля»: убираем флаг nopw и старый auto */
        return App.setNoPassword(false);
      }).then(function () {
        /* пароль профиля изменился — привязка биометрии к прежнему паролю
         * этого профиля больше не подходит: сбрасываем её.
         * Привязки других профилей не трогаем — они хранятся отдельно. */
        if (!NC.bridge.bio) return false;
        return NC.bridge.bio.status(App.profileId).then(function (st) {
          var was = !!(st && st.enabled);
          return NC.bridge.bio.disable(App.profileId).then(function () { return was; });
        }).catch(function () { return false; });
      }).then(function (bioWas) {
        if (App.store) {
          if (App.store.get('bioEnabled', 0)) App.store.set('bioEnabled', 0);
          if (bioWas) App.save(true);
        }
        $('st-old-pw').value = ''; $('st-new-pw').value = ''; $('st-new-pw2').value = '';
        $('st-old-kf').value = ''; $('st-new-kf').value = '';
        $('st-kf-choice').value = 'keep';
        $('st-new-kf-row').classList.add('hidden');
        updatePwStrength();
        renderSecState();
        renderStats();
        renderBioPanel();
        App.toast('Пароль обновлён' + (bioWas ? ' · биометрия отключена — включите её заново' : ''), 'ok');
        App.logAction('Пароль/файл-ключ обновлены' + (bioWas ? '; биометрия отключена' : ''));
      }).catch(function (e) {
        fail(e.code === 'BAD_PASSWORD' ? 'Текущий пароль или файл-ключ неверны.' : ('Ошибка: ' + e.message));
      }).then(function () {
        $('st-apply-sec').disabled = false;
      });
    });
  }

  /* ============ экспорт/импорт ============ */
  /* Резервная копия: Windows — blob-загрузка (main.js перенаправляет в data/exports),
   * Android — saveExport в публичную папку Download/NoteClean через тот же
   * мост, что и TXT/MD/HTML/DOCX (WebView без DownloadListener blob-клик
   * на Android не сохраняет — файл был бы потерян без следа). */
  function exportVault() {
    App.save(true).then(function () {
      return NC.bridge.read(App.vaultFile());
    }).then(async function (bytes) {
      var stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
      var name = 'NoteClean-backup-' + stamp + '.nce';
      var where = await download(name, bytes, 'application/octet-stream');
      var place = where === 'android'
        ? 'Download/NoteClean/' + name + ' (приложение «Файлы» → Загрузки → NoteClean)'
        : 'data/exports/' + name;
      $('st-backup-msg').textContent = 'Файл копии сохранён (' + fmtBytes(bytes.length) + ') в ' + place + '.';
      App.toast('Экспорт выполнен', 'ok');
      App.logAction('Экспорт резервной копии vault.nce');
    }).catch(function (e) {
      $('st-backup-msg').textContent = 'Ошибка экспорта: ' + e.message;
    });
  }

  /* ============ автоматический резервный экспорт (частота настраивается) ============
   * Настройки профиля: autoBackup (1 — включено по умолчанию, 0 — выключено)
   * и autoBackupFreq ('day' | 'week' | 'month', по умолчанию 'month').
   * При каждом входе в профиль (App.enterApp → App.autoBackupMaybe): если с
   * прошлого автобэкапа прошло не меньше периода (1 / 7 / 30 дней) — сохраняем
   * копию vault.nce в папку автобэкапа: NoteClean-auto-ГГГГ-ММ-ДД.nce.
   * Папка по умолчанию — data/exports на Windows и Download/NoteClean на Android;
   * только в Windows-версии пользователь может выбрать другую папку в
   * настройках (системный диалог). Выбор хранится локально на устройстве, как и
   * момент последнего автобэкапа (localStorage, ключи nc.autoBackupDir.<профиль>
   * и nc.autoBackupLast.<профиль>; у каждого устройства свои; месяц 'ГГГГ-ММ'
   * из 1.2.14 читается для совместимости). На Android и в dev папка всегда
   * одна (Download/NoteClean и data/exports соответственно). */
  var autoBackupBusy = false;
  var AUTO_BACKUP_FREQ = { day: 86400000, week: 7 * 86400000, month: 30 * 86400000 };
  var rootsInfo = null;
  var rootsSeq = 0;
  function autoBackupDirKey() {
    return 'nc.autoBackupDir.' + (App.profileId || 'default');
  }
  function getAutoBackupDest() {
    var raw = '';
    try { raw = global.localStorage.getItem(autoBackupDirKey()) || ''; } catch (e) { return null; }
    if (!raw) return null;
    try {
      var o = JSON.parse(raw);
      if (o && typeof o.dir === 'string' && o.dir && typeof o.label === 'string' && o.label) {
        return { dir: o.dir, label: o.label };
      }
    } catch (e) { /* повреждённая запись — как будто папка не выбрана */ }
    return null;
  }
  function setAutoBackupDest(dest) {
    try {
      if (dest && dest.dir && dest.label) {
        global.localStorage.setItem(autoBackupDirKey(), JSON.stringify({ dir: String(dest.dir), label: String(dest.label) }));
      } else {
        global.localStorage.removeItem(autoBackupDirKey());
      }
    } catch (e) { /* ignore */ }
  }
  /* Реальные пути от хоста (Windows — абсолютные, Android — папка приложения
   * и Download/NoteClean); в dev/старом хосте — относительные data и data/exports. */
  function ensureRoots() {
    var seq = ++rootsSeq;
    NC.bridge.roots().then(function (r) {
      if (seq !== rootsSeq) return;
      rootsInfo = r || null;
      renderBackupPaths();
    }, function () {
      if (seq !== rootsSeq) return;
      rootsInfo = null;
      renderBackupPaths();
    });
  }
  function renderBackupPaths() {
    var platform = NC.bridge.platform;
    var isWin = platform === 'win';
    var defData = 'data';
    var defExports = platform === 'android' ? 'Download/NoteClean' : 'data/exports';
    var root = (rootsInfo && rootsInfo.data) || defData;
    var exportsDir = (rootsInfo && rootsInfo.exports) || defExports;
    var rootEl = $('st-backup-root-path');
    if (rootEl) rootEl.textContent = root;
    var dirEl = $('st-backup-dir-path');
    if (dirEl) dirEl.textContent = exportsDir;
    /* выбор папки автобэкапа — только в Windows-версии; на Android всегда
     * Download/NoteClean, в dev — data/exports */
    var folderBox = $('st-auto-backup-folder');
    if (folderBox) folderBox.classList.toggle('hidden', !isWin);
    var dest = isWin ? getAutoBackupDest() : null;
    var abDir = $('st-auto-backup-dir');
    if (abDir) abDir.textContent = dest ? dest.label : exportsDir;
    var abState = $('st-auto-backup-dir-state');
    if (abState) abState.textContent = dest ? '' : 'по умолчанию';
    var reset = $('st-auto-backup-reset');
    if (reset) reset.classList.toggle('hidden', !dest);
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function autoBackupFreq() {
    var f = App.store ? String(App.store.get('autoBackupFreq', 'month')) : 'month';
    return AUTO_BACKUP_FREQ[f] ? f : 'month';
  }
  function autoBackupStamp(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function autoBackupWhenText(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function autoBackupLastKey() {
    return 'nc.autoBackupLast.' + (App.profileId || 'default');
  }
  function getAutoBackupLast() {
    var v = '';
    try { v = global.localStorage.getItem(autoBackupLastKey()) || ''; } catch (e) { return 0; }
    if (/^\d{12,14}$/.test(v)) return Number(v);
    /* совместимость с 1.2.14: там хранился месяц 'ГГГГ-ММ' */
    var mm = /^(\d{4})-(\d{2})$/.exec(v);
    if (mm) return new Date(Number(mm[1]), Number(mm[2]) - 1, 1).getTime();
    return 0;
  }
  function setAutoBackupLast(ts) {
    try { global.localStorage.setItem(autoBackupLastKey(), String(ts)); } catch (e) { /* ignore */ }
  }
  function renderAutoBackup() {
    var cb = $('st-auto-backup');
    if (!cb) return;
    var on = !App.store || !!App.store.get('autoBackup', 1);
    cb.checked = on;
    var sel = $('st-auto-backup-freq');
    if (sel) sel.value = autoBackupFreq();
    ensureRoots();
    renderBackupPaths();
    var note = $('st-auto-backup-note');
    if (note) note.textContent = on ? 'Копия сохраняется при входе, не чаще выбранного.' : '';
    var when = $('st-auto-backup-when');
    if (when) {
      var last = getAutoBackupLast();
      when.textContent = last ? autoBackupWhenText(last) : '—';
    }
  }
  function autoBackupMaybe() {
    if (autoBackupBusy) return;
    if (!App.store || !App.vault) return;
    if (!App.store.get('autoBackup', 1)) return;
    var freq = autoBackupFreq();
    var interval = AUTO_BACKUP_FREQ[freq];
    var now = Date.now();
    var last = getAutoBackupLast();
    /* ещё не прошёл период с прошлого автобэкапа — пропускаем */
    if (last && (now - last) < interval) return;
    var store = App.store;
    var dest = getAutoBackupDest();
    autoBackupBusy = true;
    App.save(true).then(function () {
      return NC.bridge.read(App.vaultFile());
    }).then(async function (bytes) {
      if (!bytes || !bytes.length) throw new Error('пустой файл хранилища');
      var stamp = autoBackupStamp(new Date());
      var name = 'NoteClean-auto-' + stamp + '.nce';
      await download(name, bytes, 'application/octet-stream', dest);
      if (App.store !== store) return;
      setAutoBackupLast(Date.now());
      App.logAction('Автоматический резервный экспорт vault.nce (' + stamp + ')');
      /* первая копия — сразу после создания хранилища: без лишнего тоста */
      if (last) App.toast('Автобэкап: копия vault.nce сохранена', 'ok');
      renderAutoBackup();
    }).catch(function (e) {
      void e;
      App.toast('Автобэкап: не удалось сохранить копию', 'err');
    }).then(function () {
      autoBackupBusy = false;
    });
  }
  App.autoBackupMaybe = autoBackupMaybe;

  App.importVaultFile = importVault;

  function importVault(file) {
    App.confirm('Импорт хранилища?',
      'Текущее хранилище будет <b>заменено</b> файлом копии. Все несохранённые данные на этом устройстве потеряются.',
      true).then(function (ok) {
        if (!ok) return;
        App.readFile(file).then(function (bytes) {
          /* проверка формата до записи (общий разбор заголовка с входом по импорту) */
          var header = App.parseVaultHeader(bytes);
          var pwless = !!header.nopw;
          return App.save(true).then(function () {
            return NC.bridge.write(App.vaultFile(), bytes);
          }).then(function () {
            /* режим профиля — по заголовку импортированного файла */
            return App.setNoPassword(pwless);
          }).then(function () {
            return App.pwForget(App.profileId);
          }).then(function () {
            /* импорт заменил хранилище — прежняя привязка биометрии к старому
             * паролю этого профиля больше не подходит */
            if (!NC.bridge.bio) return null;
            return NC.bridge.bio.disable(App.profileId).then(function () {
              if (App.store) App.store.set('bioEnabled', 0);
            });
          });
        }).then(function () {
          $('st-backup-msg').textContent = 'Импортировано. Блокировка…';
          App.toast('Хранилище импортировано', 'ok');
          /* блокировка БЕЗ сохранения: иначе App.save() в lock() перезаписал бы
           * только что записанный импортированный файл старым содержимым */
          setTimeout(function () {
            App.lock(false, true).then(function () {
              if (App.isPasswordless()) App.quickUnlock();
            });
          }, 600);
        }).catch(function (e) {
          $('st-backup-msg').textContent = 'Ошибка импорта: ' + e.message;
          App.toast('Импорт не удался: ' + e.message, 'err');
        });
      });
  }

  /* ============ автоблокировка ============ */
  function autolockLabel(sec) {
    if (!sec) return 'выключена';
    if (sec % 3600 === 0) return (sec / 3600) + ' ч';
    if (sec % 60 === 0) return (sec / 60) + ' мин';
    return sec + ' сек';
  }
  function saveAutoLock(sec) {
    App.store.set('autoLock', sec);
    App.save(true);
    App.armLock();
    App.toast('Автоблокировка: ' + autolockLabel(sec), 'ok');
    App.logAction('Автоблокировка: ' + autolockLabel(sec));
  }

  /* ============ журнал действий ============ */
  function fmtLogTime(ts) {
    var d = new Date(ts || 0);
    var p = function (x) { return x < 10 ? '0' + x : '' + x; };
    return p(d.getDate()) + '.' + p(d.getMonth() + 1) + ' ' +
      p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function renderLog() {
    var box = $('st-log-list');
    if (!box || !App.store) return;
    var cb = $('st-log-on');
    if (cb) cb.checked = !!App.store.get('actionLogOn', 1);
    var arr = App.store.get('actionLog', []);
    if (!Array.isArray(arr)) arr = [];
    box.innerHTML = '';
    arr.slice().reverse().forEach(function (e) {
      var row = document.createElement('div');
      row.className = 'log-row';
      /* записи об автоматике (warn=1) подсвечиваются красным */
      if (e && e.warn) row.className += ' log-warn';
      var t = document.createElement('span');
      t.className = 'mono';
      t.textContent = fmtLogTime(e && e.ts);
      var s = document.createElement('span');
      if (e && e.warn) s.className = 'log-warn-text';
      s.textContent = (e && e.text) || '';
      row.appendChild(t); row.appendChild(s);
      box.appendChild(row);
    });
    var c = $('st-log-count');
    if (c) c.textContent = arr.length ? 'Записей: ' + arr.length : '';
  }

  /* ============ «убрать профиль из списка» (файлы остаются на диске) ============ */
  function forgetProfileModal() {
    if (!App.forgetCurrentProfile) return;
    var body = document.createElement('div');
    var p = document.createElement('p');
    p.appendChild(document.createTextNode('Профиль '));
    var b = document.createElement('b');
    b.textContent = App.profileName();
    b.setAttribute('data-nc-notr', '');
    p.appendChild(b);
    p.appendChild(document.createTextNode(' перестанет показываться в списке: приложение его забудет и не будет спрашивать пароль. Файлы профиля останутся на диске.'));
    body.appendChild(p);
    var busy = false;
    App.modal({
      title: 'Убрать профиль из списка?',
      body: body,
      actions: [
        { label: 'Отмена' },
        {
          label: 'Убрать', danger: true,
          onClick: function (api) {
            if (busy) return false;
            busy = true;
            return App.forgetCurrentProfile().then(function (res) {
              if (!res) { busy = false; return false; }
              api.close();
              App.toast('Профиль «' + res.name + '» убран из списка', 'ok', {
                label: 'Отменить',
                onClick: function () {
                  App.restoreForgottenProfile(res.entry, res.index, res.wasActive).then(function (out) {
                    if (out && out.activeChanged) { App._vaultCache = null; App.afterProfileSwitch(); }
                  }).catch(function (e) {
                    App.toast('Ошибка: ' + ((e && e.message) || e), 'err');
                  });
                }
              });
              return true;
            }).catch(function (e) {
              busy = false;
              App.toast('Ошибка: ' + ((e && e.message) || e), 'err');
              return false;
            });
          }
        }
      ]
    });
  }

  /* ============ экспорт данных в читаемых форматах (txt/md/html/docx) ============ */
  /* Блоки читаемого экспорта собираются из выбранных записей (окно выбора
   * общее с .ncdata — NC.dataxfer.pickRecords): заметки по папкам (включая
   * архив), таблицы с вычисленными формулами, цепочки со ссылками и
   * паутины с узлами и связями. Содержимое файлов всегда на русском. */
  var NODE_KINDS = { person: 'Персона', place: 'Место', event: 'Событие', document: 'Документ', note: 'Заметка', other: 'Прочее' };
  var CHAIN_STATUS = { todo: 'в плане', done: 'сделано', lead: 'зацепка' };

  function oneLine(s) { return String(s == null ? '' : s).replace(/\s*\r?\n\s*/g, ' ').trim(); }

  function collectPack(sel) {
    var store = App.store;
    sel = sel || {};
    function want(kind) {
      var v = sel[kind];
      if (v === true) return function () { return true; };
      if (!Array.isArray(v)) return function () { return false; };
      var map = {};
      v.forEach(function (id) { if (typeof id === 'string' && id) map[id] = 1; });
      return function (id) { return map[id] === 1; };
    }
    var wantNotes = want('notes'), wantSheets = want('sheets');
    var wantChains = want('chains'), wantWebs = want('webs');

    /* заметки: обычные и архивные, по папкам (как раньше) */
    var byFolder = {};
    store.listNotes().concat(store.listArchive()).forEach(function (n) {
      if (!wantNotes(n.id)) return;
      var f = n.folder || '';
      (byFolder[f] = byFolder[f] || []).push(n);
    });
    var folders = Object.keys(byFolder).sort(function (a, b) {
      if (!a) return 1;
      if (!b) return -1;
      return a.localeCompare(b);
    });
    var notes = folders.map(function (f) {
      byFolder[f].sort(function (a, b) { return String(a.title || '').localeCompare(String(b.title || '')); });
      return { folder: f, notes: byFolder[f] };
    });

    /* таблицы: значения формул — через тот же вычислитель, что и в сетке */
    var sheets = store.listSheets().filter(function (s) { return wantSheets(s.id); }).map(function (s) {
      var raw = Array.isArray(s.data) ? s.data : [];
      var rows = s.rows || raw.length || 0, cols = s.cols || 0;
      var calc = NC.sheets && NC.sheets.calc ? NC.sheets.calc() : null;
      var grid = [];
      for (var r = 0; r < rows; r++) {
        var line = [];
        for (var c = 0; c < cols; c++) {
          var v = (raw[r] && raw[r][c] != null) ? String(raw[r][c]) : '';
          if (calc && v) v = calc.text(s, r, c);
          line.push(v.replace(/\n/g, ' '));
        }
        grid.push(line);
      }
      /* пустые строки снизу и пустые столбцы справа в файл не тащим */
      while (grid.length && grid[grid.length - 1].every(function (x) { return !x; })) grid.pop();
      var w = 0;
      grid.forEach(function (row) {
        for (var i = row.length - 1; i >= w; i--) if (row[i]) { w = i + 1; break; }
      });
      grid = grid.map(function (row) { return row.slice(0, w); });
      return {
        id: s.id, title: String(s.title || '').trim() || 'Таблица',
        rows: rows, cols: cols, changed: s.ts || 0, grid: grid
      };
    });

    var chains = store.listChains().filter(function (c) { return wantChains(c.id); }).map(function (c) {
      return {
        id: c.id, title: String(c.title || '').trim() || 'Цепочка', desc: String(c.desc || ''),
        items: (c.items || []).map(function (it) {
          return { ref: it.ref || '', comment: String(it.comment || ''), status: it.status || 'todo' };
        })
      };
    });

    var webs = store.listWebs().filter(function (w) { return wantWebs(w.id); }).map(function (w) {
      var nodes = store.listNodes(w.id);
      var byId = {};
      nodes.forEach(function (n) { byId[n.id] = n; });
      return {
        id: w.id, name: String(w.name || '').trim() || 'Паутина',
        nodes: nodes.map(function (n) {
          return {
            id: n.id, label: oneLine(n.label) || 'Узел',
            kind: n.kind || 'other', desc: oneLine(n.desc)
          };
        }),
        /* связь попадает в файл, только если оба её конца есть среди узлов */
        edges: store.listEdges(w.id).filter(function (e) { return byId[e.from] && byId[e.to]; })
          .map(function (e) { return { from: e.from, to: e.to, rel: oneLine(e.rel) }; })
      };
    });

    return { notes: notes, sheets: sheets, chains: chains, webs: webs };
  }

  function packCounts(pack) {
    var c = { notes: 0, sheets: pack.sheets.length, chains: pack.chains.length, webs: pack.webs.length };
    pack.notes.forEach(function (g) { c.notes += g.notes.length; });
    return c;
  }

  /* счётчики для итогов и журнала (EN-вариант — правила в i18n.js) */
  function readableCountsText(c) {
    return 'заметок: ' + c.notes + ', таблиц: ' + c.sheets + ', цепочек: ' + c.chains + ', паутин: ' + c.webs;
  }

  function fmtDate(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function chainRefLabel(store, item) {
    if (!item.ref) return '';
    var r = store && store.vault ? store.vault.get(item.ref) : null;
    if (!r) return '(удалённая запись)';
    var title = r.t === 'note' ? r.title : r.t === 'node' ? r.label : r.title || r.id;
    return (r.t === 'note' ? 'Заметка · ' : r.t === 'node' ? 'Узел · ' : 'Цепочка · ') + (title || r.id);
  }

  function chainStepText(store, it) {
    var text = '[' + (CHAIN_STATUS[it.status] || it.status) + ']';
    var note = oneLine(it.comment);
    if (note) text += ' ' + note;
    var ref = chainRefLabel(store, it);
    if (ref) text += ' — ' + ref;
    return text;
  }

  function webNodeText(n) { return (NODE_KINDS[n.kind] || NODE_KINDS.other) + ': ' + n.label + (n.desc ? ' — ' + n.desc : ''); }

  /* Тело заметки для текстовых форматов: фото-токены `![](nc-att:ID)` и
   * старые `![имя · mime](nc-att:ID)` → «[фото: имя]» (TXT, а также
   * DOCX-запасной вариант для не-картинок). Markdown встраивает картинки
   * как data-URL (noteMarkdownBody), HTML — через NC.md.render. */
  function noteTextBody(n) {
    return String((n && n.body) || '').replace(/!\[[^\]\n]*\]\(nc-att:([A-Za-z0-9]+)\)/g, function (m, id) {
      var a = n.att && n.att[id];
      return '[фото' + (a && a.n ? ': ' + a.n : '') + ']';
    });
  }

  /* Тело заметки для Markdown-экспорта: картинки встраиваются в файл как
   * data-URL (`![имя](data:image/png;base64,…)`), файл остаётся автономным. */
  var EMBED_IMG_RE = /^image\/(png|jpe?g|gif|bmp)$/i;
  function noteMarkdownBody(n) {
    return String((n && n.body) || '').replace(/!\[[^\]\n]*\]\(nc-att:([A-Za-z0-9]+)\)/g, function (m, id) {
      var a = n.att && n.att[id];
      if (a && a.d && EMBED_IMG_RE.test(a.m || '')) {
        var nm = String(a.n || 'image').replace(/[[\]\n]/g, '');
        return '![' + nm + '](data:' + a.m + ';base64,' + a.d + ')';
      }
      return '[фото' + (a && a.n ? ': ' + a.n : '') + ']';
    });
  }

  /* Расширение, Content-Type и сигнатура для картинок, которые умеет DOCX */
  function docxImageType(mime) {
    var m = String(mime || '').toLowerCase();
    if (m === 'image/png') return { ext: 'png', ct: 'image/png' };
    if (m === 'image/jpeg' || m === 'image/jpg') return { ext: 'jpeg', ct: 'image/jpeg' };
    if (m === 'image/gif') return { ext: 'gif', ct: 'image/gif' };
    if (m === 'image/bmp') return { ext: 'bmp', ct: 'image/bmp' };
    return null;
  }
  function imageSigOk(bytes, ext) {
    if (!bytes || bytes.length < 10) return false;
    if (ext === 'png') return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47;
    if (ext === 'jpeg') return bytes[0] === 0xFF && bytes[1] === 0xD8;
    if (ext === 'gif') return bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46;
    if (ext === 'bmp') return bytes[0] === 0x42 && bytes[1] === 0x4D;
    return false;
  }
  /* Размеры картинки в пикселях из заголовка файла (PNG/JPEG/GIF/BMP) */
  function imageDims(bytes) {
    try {
      var len = bytes.length;
      if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 && len >= 24) {
        var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        return { w: dv.getUint32(16), h: dv.getUint32(20) };
      }
      if (bytes[0] === 0xFF && bytes[1] === 0xD8) {
        var i = 2, dvm = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        while (i + 9 < len) {
          if (bytes[i] !== 0xFF) { i++; continue; }
          var mk = bytes[i + 1];
          if (mk === 0xFF) { i++; continue; }
          if (mk === 0xD8 || (mk >= 0xD0 && mk <= 0xD7) || mk === 0x01) { i += 2; continue; }
          if (mk === 0xD9 || mk === 0xDA) break;
          var ln = (bytes[i + 2] << 8) | bytes[i + 3];
          if (ln < 2) break;
          if (mk >= 0xC0 && mk <= 0xCF && mk !== 0xC4 && mk !== 0xC8 && mk !== 0xCC) {
            return { w: dvm.getUint16(i + 7), h: dvm.getUint16(i + 5) };
          }
          i += 2 + ln;
        }
      }
      if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && len >= 10) {
        return { w: bytes[6] | (bytes[7] << 8), h: bytes[8] | (bytes[9] << 8) };
      }
      if (bytes[0] === 0x42 && bytes[1] === 0x4D && len >= 26) {
        var dvb = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        return { w: Math.abs(dvb.getInt32(18, true)), h: Math.abs(dvb.getInt32(22, true)) };
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  /* Общий контур экспорта: блоки {k, t} либо {k:'table', rows} / {k:'ul'|'ol', items};
   * embed === 'md' — картинки в теле заметок встраиваются как data-URL. */
  function buildOutline(pack, embed) {
    var lines = [];
    var c = packCounts(pack);
    lines.push({ k: 'title', t: 'NoteClean — экспорт данных' });
    lines.push({ k: 'meta', t: 'Дата экспорта: ' + fmtDate(Date.now()) + ' · ' + readableCountsText(c) });

    pack.notes.forEach(function (g) {
      lines.push({ k: 'h1', t: g.folder ? ('Папка: ' + g.folder) : 'Без папки' });
      g.notes.forEach(function (n) {
        lines.push({ k: 'h2', t: n.title || 'Без названия' });
        var meta = [];
        if (n.arch) meta.push('архив');
        if (n.tags && n.tags.length) meta.push('теги: ' + n.tags.join(', '));
        if (n.ts) meta.push('изменено: ' + fmtDate(n.ts));
        if (meta.length) lines.push({ k: 'meta', t: meta.join('  ·  ') });
        (embed === 'md' ? noteMarkdownBody(n) : noteTextBody(n)).split('\n').forEach(function (ln) { lines.push({ k: 'p', t: ln }); });
        lines.push({ k: 'blank', t: '' });
      });
    });

    if (pack.sheets.length) {
      lines.push({ k: 'h1', t: 'Таблицы' });
      pack.sheets.forEach(function (s) {
        lines.push({ k: 'h2', t: s.title });
        var meta = ['размер: ' + s.rows + ' × ' + s.cols];
        if (s.changed) meta.push('изменено: ' + fmtDate(s.changed));
        lines.push({ k: 'meta', t: meta.join('  ·  ') });
        if (!s.grid.length) lines.push({ k: 'p', t: '(пустая таблица)' });
        else lines.push({ k: 'table', rows: s.grid });
        lines.push({ k: 'blank', t: '' });
      });
    }

    if (pack.chains.length) {
      lines.push({ k: 'h1', t: 'Цепочки' });
      pack.chains.forEach(function (ch) {
        lines.push({ k: 'h2', t: ch.title });
        var done = ch.items.filter(function (it) { return it.status === 'done'; }).length;
        lines.push({ k: 'meta', t: 'шагов: ' + ch.items.length + (done ? ', готово: ' + done : '') });
        if (ch.desc) String(ch.desc).split('\n').forEach(function (ln) { lines.push({ k: 'p', t: ln }); });
        if (!ch.items.length) lines.push({ k: 'p', t: '(шагов нет)' });
        else {
          lines.push({ k: 'ol', items: ch.items.map(function (it) { return chainStepText(App.store, it); }) });
        }
        lines.push({ k: 'blank', t: '' });
      });
    }

    if (pack.webs.length) {
      lines.push({ k: 'h1', t: 'Паутины' });
      pack.webs.forEach(function (w) {
        lines.push({ k: 'h2', t: w.name });
        lines.push({ k: 'meta', t: 'узлов: ' + w.nodes.length + '  ·  связей: ' + w.edges.length });
        lines.push({ k: 'p', t: 'Узлы:' });
        if (!w.nodes.length) lines.push({ k: 'p', t: '(узлов нет)' });
        else lines.push({ k: 'ul', items: w.nodes.map(webNodeText) });
        if (w.edges.length) {
          var byId = {};
          w.nodes.forEach(function (n) { byId[n.id] = n; });
          lines.push({ k: 'p', t: 'Связи:' });
          lines.push({ k: 'ul', items: w.edges.map(function (e) {
            return byId[e.from].label + ' — ' + byId[e.to].label + (e.rel ? ': ' + e.rel : '');
          }) });
        }
        lines.push({ k: 'blank', t: '' });
      });
    }
    return lines;
  }

  function buildTxt(pack) {
    var out = [];
    buildOutline(pack).forEach(function (l) {
      if (l.k === 'title') { out.push(l.t); out.push('='.repeat(Math.min(l.t.length, 60))); }
      else if (l.k === 'h1') { out.push(''); out.push(l.t); out.push('-'.repeat(Math.min(l.t.length, 60))); }
      else if (l.k === 'h2') { out.push(''); out.push(l.t); out.push('~'.repeat(Math.min(l.t.length, 60))); }
      else if (l.k === 'meta') out.push('  ' + l.t);
      else if (l.k === 'p') out.push(l.t);
      else if (l.k === 'table') l.rows.forEach(function (row) { out.push(row.join(' | ')); });
      else if (l.k === 'ul') l.items.forEach(function (t) { out.push('- ' + t); });
      else if (l.k === 'ol') l.items.forEach(function (t, i) { out.push((i + 1) + '. ' + t); });
      else out.push('');
    });
    return out.join('\r\n') + '\r\n';
  }

  function mdCell(s) {
    return String(s == null ? '' : s).replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
  }

  function buildMd(pack) {
    var out = [];
    buildOutline(pack, 'md').forEach(function (l) {
      if (l.k === 'title') out.push('# ' + l.t);
      else if (l.k === 'h1') out.push('\n## ' + l.t);
      else if (l.k === 'h2') out.push('\n### ' + l.t);
      else if (l.k === 'meta') out.push('> ' + l.t);
      else if (l.k === 'table') {
        var rows = l.rows;
        out.push('');
        out.push('| ' + rows[0].map(mdCell).join(' | ') + ' |');
        out.push('| ' + rows[0].map(function () { return '---'; }).join(' | ') + ' |');
        for (var i = 1; i < rows.length; i++) out.push('| ' + rows[i].map(mdCell).join(' | ') + ' |');
        out.push('');
      }
      else if (l.k === 'ul') {
        out.push('');
        l.items.forEach(function (t) { out.push('- ' + oneLine(t)); });
        out.push('');
      }
      else if (l.k === 'ol') {
        out.push('');
        l.items.forEach(function (t, i) { out.push((i + 1) + '. ' + oneLine(t)); });
        out.push('');
      }
      else out.push(l.t);
    });
    return out.join('\n') + '\n';
  }

  function htmlEsc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function buildHtml(pack) {
    var c = packCounts(pack);
    var body = [];
    pack.notes.forEach(function (g) {
      body.push('<h2>' + htmlEsc(g.folder ? ('Папка: ' + g.folder) : 'Без папки') + '</h2>');
      g.notes.forEach(function (n) {
        body.push('<article><h3>' + htmlEsc(n.title || 'Без названия') + '</h3>');
        var meta = [];
        if (n.arch) meta.push('архив');
        if (n.tags && n.tags.length) meta.push('теги: ' + n.tags.join(', '));
        if (n.ts) meta.push('изменено: ' + fmtDate(n.ts));
        if (meta.length) body.push('<p class="meta">' + htmlEsc(meta.join(' · ')) + '</p>');
        body.push('<div class="note-body">' + NC.md.render(String(n.body || ''), n.att) + '</div>');
        body.push('</article>');
      });
    });
    if (pack.sheets.length) {
      body.push('<h2>Таблицы</h2>');
      pack.sheets.forEach(function (s) {
        body.push('<article><h3>' + htmlEsc(s.title) + '</h3>');
        var meta = ['размер: ' + s.rows + ' × ' + s.cols];
        if (s.changed) meta.push('изменено: ' + fmtDate(s.changed));
        body.push('<p class="meta">' + htmlEsc(meta.join(' · ')) + '</p>');
        if (!s.grid.length) body.push('<p>(пустая таблица)</p>');
        else {
          body.push('<table class="grid">' + s.grid.map(function (row) {
            return '<tr>' + row.map(function (cell) { return '<td>' + htmlEsc(cell) + '</td>'; }).join('') + '</tr>';
          }).join('') + '</table>');
        }
        body.push('</article>');
      });
    }
    if (pack.chains.length) {
      body.push('<h2>Цепочки</h2>');
      pack.chains.forEach(function (ch) {
        body.push('<article><h3>' + htmlEsc(ch.title) + '</h3>');
        var done = ch.items.filter(function (it) { return it.status === 'done'; }).length;
        body.push('<p class="meta">' + htmlEsc('шагов: ' + ch.items.length + (done ? ', готово: ' + done : '')) + '</p>');
        if (ch.desc) String(ch.desc).split('\n').forEach(function (ln) { if (ln) body.push('<p>' + htmlEsc(ln) + '</p>'); });
        if (!ch.items.length) body.push('<p>(шагов нет)</p>');
        else {
          body.push('<ol class="steps">' + ch.items.map(function (it) {
            return '<li>' + htmlEsc(chainStepText(App.store, it)) + '</li>';
          }).join('') + '</ol>');
        }
        body.push('</article>');
      });
    }
    if (pack.webs.length) {
      body.push('<h2>Паутины</h2>');
      pack.webs.forEach(function (w) {
        body.push('<article><h3>' + htmlEsc(w.name) + '</h3>');
        body.push('<p class="meta">' + htmlEsc('узлов: ' + w.nodes.length + ' · связей: ' + w.edges.length) + '</p>');
        body.push('<h4>Узлы:</h4>');
        if (!w.nodes.length) body.push('<p>(узлов нет)</p>');
        else {
          body.push('<ul class="nodes">' + w.nodes.map(function (n) {
            return '<li>' + htmlEsc(webNodeText(n)) + '</li>';
          }).join('') + '</ul>');
        }
        if (w.edges.length) {
          var byId = {};
          w.nodes.forEach(function (n) { byId[n.id] = n; });
          body.push('<h4>Связи:</h4>');
          body.push('<ul class="nodes">' + w.edges.map(function (e) {
            return '<li>' + htmlEsc(byId[e.from].label + ' — ' + byId[e.to].label + (e.rel ? ': ' + e.rel : '')) + '</li>';
          }).join('') + '</ul>');
        }
        body.push('</article>');
      });
    }
    return '<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8">' +
      '<title>NoteClean — экспорт данных</title><style>' +
      'body{font:15px/1.55 "Segoe UI",system-ui,sans-serif;background:#12151C;color:#F2EDE3;margin:0;padding:32px;}' +
      'main{max-width:820px;margin:0 auto;}h1{font-size:26px;border-bottom:2px solid #F26B4F;padding-bottom:8px;}' +
      'h2{font-size:15px;text-transform:uppercase;letter-spacing:.08em;color:#8B93A7;border-bottom:1px solid #2A3140;padding-bottom:6px;margin-top:34px;}' +
      'h3{font-size:19px;margin:22px 0 4px;}h4{font-size:13px;color:#8B93A7;margin:14px 0 4px;}.meta{color:#8B93A7;font-size:12.5px;margin:0 0 8px;}' +
      'article{border:1px solid #2A3140;padding:14px 18px;margin:12px 0;background:#171B24;}' +
      '.note-body p{margin:8px 0;}.note-body code{background:#0D1016;border:1px solid #2A3140;padding:1px 5px;}' +
      '.note-body pre{background:#0D1016;border:1px solid #2A3140;padding:10px;overflow:auto;}' +
      '.note-body blockquote{border-left:3px solid #F26B4F;margin:8px 0;padding:2px 12px;color:#8B93A7;}' +
      '.note-body a{color:#F26B4F;}.note-body table{border-collapse:collapse;}' +
      '.note-body td,.note-body th{border:1px solid #2A3140;padding:5px 9px;}' +
      'table.grid{border-collapse:collapse;margin:8px 0;}table.grid td{border:1px solid #2A3140;padding:5px 9px;vertical-align:top;}' +
      '.steps,.nodes{margin:8px 0;padding-left:22px;}.steps li,.nodes li{margin:3px 0;}' +
      '</style></head><body><main><h1>NoteClean — экспорт данных</h1>' +
      '<p class="meta">Дата экспорта: ' + fmtDate(Date.now()) + ' · ' + htmlEsc(readableCountsText(c)) + '</p>' +
      body.join('\n') + '</main></body></html>';
  }

  /* ---- OOXML для .docx (ZIP — core/zip.js) ---- */

  function docxPara(text, props) {
    var rPr = props ? '<w:rPr>' + props + '</w:rPr>' : '';
    var pPr = props ? '<w:pPr>' + rPr + '</w:pPr>' : '';
    if (!text) return '<w:p>' + pPr + '</w:p>';
    return '<w:p>' + pPr + '<w:r>' + rPr +
      '<w:t xml:space="preserve">' + htmlEsc(text) + '</w:t></w:r></w:p>';
  }

  function buildDocx(pack, password) {
    var media = [];
    var body = [];
    var c = packCounts(pack);
    var DOCX_META = '<w:i/><w:sz w:val="18"/><w:color w:val="7A8296"/>';
    /* Картинка отдельным абзацем: OOXML drawing + файл в word/media/.
     * Возвращает null, если вложение не картинка Word-совместимого формата
     * (png/jpeg/gif/bmp) — тогда вызывающий пишет «[фото: имя]». */
    function docxImagePara(a) {
      if (!a || !a.d) return null;
      var it = docxImageType(a.m);
      if (!it) return null;
      var bytes;
      try { bytes = U.b64decode(String(a.d)); } catch (e) { return null; }
      if (!imageSigOk(bytes, it.ext)) return null;
      var dims = imageDims(bytes);
      var w = dims && dims.w > 0 ? dims.w : 800, h = dims && dims.h > 0 ? dims.h : 600;
      /* EMU: 9525 на пиксель (96 dpi); вписываем в 6" × 7.5" (A4 с полями 1") */
      var cx = Math.round(w * 9525), cy = Math.round(h * 9525);
      var maxW = 5486400, maxH = 6858000;
      if (cx > maxW) { cy = Math.round(cy * maxW / cx); cx = maxW; }
      if (cy > maxH) { cx = Math.round(cx * maxH / cy); cy = maxH; }
      if (cx < 190500) { cy = Math.max(1, Math.round(cy * 190500 / cx)); cx = 190500; }
      if (cy < 1) cy = 1;
      var idx = media.length + 1;
      var name = 'image' + idx + '.' + it.ext;
      var relId = 'rId' + (10 + idx - 1);
      media.push({ name: name, bytes: bytes, ext: it.ext, ct: it.ct });
      var descr = htmlEsc(String(a.n || name));
      return '<w:p><w:pPr><w:spacing w:after="120"/></w:pPr><w:r><w:drawing>' +
        '<wp:inline distT="0" distB="0" distL="0" distR="0">' +
        '<wp:extent cx="' + cx + '" cy="' + cy + '"/>' +
        '<wp:effectExtent l="0" t="0" r="0" b="0"/>' +
        '<wp:docPr id="' + (100 + idx) + '" name="Picture ' + idx + '" descr="' + descr + '"/>' +
        '<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
        '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
        '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
        '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
        '<pic:nvPicPr><pic:cNvPr id="' + idx + '" name="' + name + '"/><pic:cNvPicPr/></pic:nvPicPr>' +
        '<pic:blipFill><a:blip r:embed="' + relId + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
        '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm>' +
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
        '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
    }
    /* Строка тела заметки: текст и фото в порядке следования */
    function docxNoteLine(n, ln) {
      var buf = '', last = 0, m;
      var re = /!\[[^\]\n]*\]\(nc-att:([A-Za-z0-9]+)\)/g;
      while ((m = re.exec(ln))) {
        buf += ln.slice(last, m.index);
        var a = n.att && n.att[m[1]];
        var img = a ? docxImagePara(a) : null;
        if (img) {
          if (buf) { body.push(docxPara(buf, null)); buf = ''; }
          body.push(img);
        } else {
          buf += '[фото' + (a && a.n ? ': ' + a.n : '') + ']';
        }
        last = m.index + m[0].length;
      }
      buf += ln.slice(last);
      body.push(docxPara(buf, null));
    }

    body.push(docxPara('NoteClean — экспорт данных', '<w:b/><w:sz w:val="32"/>'));
    body.push(docxPara('Дата экспорта: ' + fmtDate(Date.now()) + ' · ' + readableCountsText(c), DOCX_META));
    pack.notes.forEach(function (g) {
      body.push(docxPara(g.folder ? ('Папка: ' + g.folder) : 'Без папки', '<w:b/><w:sz w:val="26"/>'));
      g.notes.forEach(function (n) {
        body.push(docxPara(n.title || 'Без названия', '<w:b/><w:sz w:val="24"/>'));
        var meta = [];
        if (n.arch) meta.push('архив');
        if (n.tags && n.tags.length) meta.push('теги: ' + n.tags.join(', '));
        if (n.ts) meta.push('изменено: ' + fmtDate(n.ts));
        if (meta.length) body.push(docxPara(meta.join('  ·  '), DOCX_META));
        String(n.body || '').split('\n').forEach(function (ln) { docxNoteLine(n, ln); });
        body.push(docxPara('', null));
      });
    });
    /* таблицы/цепочки/паутины — те же текстовые блоки, что и в TXT/MD */
    buildOutline({ notes: [], sheets: pack.sheets, chains: pack.chains, webs: pack.webs }).slice(2).forEach(function (l) {
      if (l.k === 'h1') body.push(docxPara(l.t, '<w:b/><w:sz w:val="26"/>'));
      else if (l.k === 'h2') body.push(docxPara(l.t, '<w:b/><w:sz w:val="24"/>'));
      else if (l.k === 'meta') body.push(docxPara(l.t, DOCX_META));
      else if (l.k === 'table') l.rows.forEach(function (row) { body.push(docxPara(row.join('  |  '), null)); });
      else if (l.k === 'ul') l.items.forEach(function (t) { body.push(docxPara('- ' + t, null)); });
      else if (l.k === 'ol') l.items.forEach(function (t, i) { body.push(docxPara((i + 1) + '. ' + t, null)); });
      else if (l.k === 'blank') body.push(docxPara('', null));
      else body.push(docxPara(l.t, null));
    });
    var doc = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
      'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>' +
      body.join('') +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
      '</w:body></w:document>';
    var ctDefs = '', seenExt = {};
    media.forEach(function (md) {
      if (seenExt[md.ext]) return;
      seenExt[md.ext] = 1;
      ctDefs += '<Default Extension="' + md.ext + '" ContentType="' + md.ct + '"/>';
    });
    var contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' + ctDefs +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>';
    var rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>';
    var files = [
      { name: '[Content_Types].xml', data: U.utf8(contentTypes) },
      { name: '_rels/.rels', data: U.utf8(rels) },
      { name: 'word/document.xml', data: U.utf8(doc) }
    ];
    if (media.length) {
      var docRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        media.map(function (md, i) {
          return '<Relationship Id="rId' + (10 + i) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/' + md.name + '"/>';
        }).join('') + '</Relationships>';
      files.push({ name: 'word/_rels/document.xml.rels', data: U.utf8(docRels) });
      media.forEach(function (md) { files.push({ name: 'word/media/' + md.name, data: md.bytes }); });
    }
    var zip = NC.zipStore(files);
    /* Запрос №27: с паролем профиля — настоящее шифрование ECMA-376 Agile
     * (Word спросит пароль при открытии). Без пароля — обычный DOCX. */
    if (!password) return Promise.resolve(zip);
    if (!NC.docxCrypt) return Promise.reject(new Error('шифрование DOCX недоступно'));
    return NC.docxCrypt(zip, password);
  }

  /* Ждём подтверждения записи от хоста. Загрузка через blob нужна только в dev.
   * dest ({ dir, label } | null) — выбранная в Windows папка автобэкапа
   * (абсолютный путь); без dest, а также на Android и в dev — как раньше,
   * в data/exports или Download/NoteClean. */
  async function download(name, bytes, mime, dest) {
    var platform = NC.bridge.platform;
    if (platform === 'android' || platform === 'win') {
      var host = platform === 'android' ? global.ncAndroid : global.ncWin;
      var encoded = bytes.toBase64 ? bytes.toBase64() : U.b64encode(bytes);
      var saved;
      if (platform === 'win' && dest && dest.dir) {
        saved = await host.saveExport(name, encoded, dest.dir);
      } else {
        saved = await host.saveExport(name, encoded);
      }
      if (!saved) throw new Error('Не удалось записать файл.');
      return platform === 'android' ? 'android' : (dest && dest.dir && platform === 'win' ? 'custom' : 'exports');
    }
    var blob = new Blob([bytes], { type: mime });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    return 'blob';
  }
  /* 2.3: тем же путём сохраняет .ncdata-экспорт (dataxfer.js, порт из 1.3.1). */
  App.downloadExport = download;

  /* Запрос №27: перед экспортом DOCX просим пароль профиля и проверяем
   * его через открытие vault.nce — чужой пароль файл не зашифрует. */
  function askDocxPassword() {
    return new Promise(function (resolve) {
      var settled = false;
      function done(v) { if (settled) return; settled = true; resolve(v); }
      var body = document.createElement('div');
      body.innerHTML = '<p class="muted small">DOCX будет зашифрован паролем профиля ' +
        '(AES-256, ECMA-376). Word запросит этот пароль при открытии файла.</p>' +
        '<label>Пароль профиля <input type="password" id="ex-docx-pw" autocomplete="current-password" spellcheck="false" autocapitalize="off" autocorrect="off"></label>' +
        '<div id="ex-docx-err" class="err hidden"></div>';
      var m = App.modal({
        title: 'Экспорт DOCX с паролем',
        body: body,
        onClose: function () { done(null); },
        actions: [
          { label: 'Отмена' },
          {
            label: 'Зашифровать и сохранить', primary: true, onClick: function (api) {
              var pw = body.querySelector('#ex-docx-pw').value;
              var err = body.querySelector('#ex-docx-err');
              if (!pw) { err.textContent = 'Введите пароль профиля.'; err.classList.remove('hidden'); return false; }
              err.classList.add('hidden');
              NC.bridge.read(App.vaultFile()).then(function (bytes) {
                if (!bytes) throw new Error('Файл хранилища не найден');
                return App.openVaultLimited(bytes, pw, null);
              }).then(function (v) {
                NC.util.zero(v.dek);
                done(pw);
                api.close();
              }).catch(function (e) {
                err.textContent = pwErr(e, 'Пароль не совпадает с паролем профиля.');
                err.classList.remove('hidden');
                var wait = (e && e.waitMs) || ((e && e.code === 'LOCKED_OUT') ? App.pwRemaining(App.profileId) : 0);
                if (wait > 0) {
                  var b = api.el.querySelector('.actions button.primary');
                  App.pwCooldownUi(b, err, App.profileId,
                    (e && e.code === 'BAD_PASSWORD') ? 'Пароль не совпадает с паролем профиля. ' : '');
                }
              });
              return false;
            }
          }
        ]
      });
      var inp = body.querySelector('#ex-docx-pw');
      if (inp) setTimeout(function () { inp.focus(); }, 50);
      void m;
    });
  }

  function reportExport(fmt, c, where) {
    var counts = readableCountsText(c);
    $('ex-msg').textContent = where === 'android'
      ? 'Экспортировано (' + fmt.toUpperCase() + ', ' + counts + ') в папку Download/NoteClean.'
      : 'Экспортировано (' + fmt.toUpperCase() + ', ' + counts + ') в папку data/exports.';
    App.toast('Экспорт ' + fmt.toUpperCase() + ' выполнен', 'ok');
    App.logAction('Экспорт данных: ' + fmt.toUpperCase() + ', ' + counts + (fmt === 'docx'
      ? (App.isPasswordless() ? ' (DOCX без пароля)' : ' (с паролем профиля)') : ''));
  }

  function setPickMsg(el, s) {
    if (!el) return;
    el.textContent = s || '';
    el.classList.toggle('hidden', !s);
  }

  /* Экспорт выбранных записей (sel из окна выбора) в читаемый формат.
   * Возвращает true при успехе — окно выбора закрывается; ошибки видны и
   * в окне выбора, и в строке #ex-msg. */
  async function exportReadable(fmt, sel, msgEl) {
    if (!App.store) return false;
    function fail(text) {
      $('ex-msg').textContent = text;
      setPickMsg(msgEl, text);
      App.toast(text, 'err');
      return false;
    }
    var pack = collectPack(sel);
    var c = packCounts(pack);
    if (!c.notes && !c.sheets && !c.chains && !c.webs) return fail('Нет данных для экспорта.');
    setPickMsg(msgEl, '');
    var stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    var base = 'NoteClean-export-' + stamp;
    try {
      if (fmt === 'txt') {
        var w1 = await App.downloadExport(base + '.txt', U.utf8(buildTxt(pack)), 'text/plain;charset=utf-8');
        reportExport('txt', c, w1);
      } else if (fmt === 'md') {
        var w2 = await App.downloadExport(base + '.md', U.utf8(buildMd(pack)), 'text/markdown;charset=utf-8');
        reportExport('md', c, w2);
      } else if (fmt === 'html') {
        var w3 = await App.downloadExport(base + '.html', U.utf8(buildHtml(pack)), 'text/html;charset=utf-8');
        reportExport('html', c, w3);
      } else if (fmt === 'docx') {
        /* Профиль без пароля: пароля, который знает человек, нет. Если
         * зашифровать случайным ключом из реестра, файл будет не открыть —
         * поэтому сохраняем обычный DOCX без шифрования. */
        var pw = null;
        if (App.isPasswordless()) {
          $('ex-msg').textContent = 'Профиль без пароля — DOCX сохраняется без шифрования (пароля у профиля нет).';
        } else {
          pw = await askDocxPassword();
          if (!pw) return false;            /* отмена — окно выбора остаётся */
          $('ex-msg').textContent = 'Шифруем DOCX паролем профиля…';
        }
        var bytes = await buildDocx(pack, pw);
        var w4 = await App.downloadExport(base + '.docx', bytes,
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
        reportExport('docx', c, w4);
      } else if (fmt === 'xlsx') {
        var picked = App.store.listSheets().filter(function (s) { return sel.sheets === true || (sel.sheets || []).indexOf(s.id) >= 0; });
        var w5 = await NC.sheets.exportXlsx(picked, base, '');
        reportExport('xlsx', c, w5);
      } else {
        return false;
      }
      return true;
    } catch (e) {
      return fail('Ошибка экспорта: ' + ((e && e.message) || e));
    }
  }

  /* Кнопки TXT / Markdown / HTML / DOCX: сначала окно выбора записей
   * (то же, что у .ncdata), затем экспорт отмеченного. */
  function exportContent(fmt) {
    if (!App.store || !NC.dataxfer || !NC.dataxfer.pickRecords) return false;
    var label = String(fmt || '').toUpperCase();
    return NC.dataxfer.pickRecords({
      kinds: fmt === 'xlsx' ? ['sheets'] : null,
      title: 'Экспорт данных (' + label + ')',
      intro: 'Отметьте записи, которые нужно включить в файл ' + label + '.',
      okLabel: 'Экспортировать',
      onNone: function () {
        $('ex-msg').textContent = 'Нет данных для экспорта.';
        App.toast('Нечего экспортировать', 'err');
      },
      onPick: function (sel, msgEl) { return exportReadable(fmt, sel, msgEl); }
    });
  }
  App.exportContent = exportContent;
  App.exportReadable = exportReadable;

  function renderLinkNote(on) {
    var el = $('st-link-note');
    if (!el) return;
    el.textContent = on
      ? 'Включено: перед открытием ссылки показывается подтверждение с её адресом.'
      : 'Выключено: ссылки открываются сразу, без подтверждения.';
  }

  /* ============ инициализация ============ */
  /* ---------- скриншоты и запись экрана ----------
   * Android: FLAG_SECURE, по умолчанию запрещено; переключатель «Разрешить…».
   * Windows: WDA_EXCLUDEFROMCAPTURE (Windows 10 2004+), по умолчанию защита
   * выключена (чтобы штатные снимки и тесты работали как обычно);
   * переключатель «Скрывать окно…»: включён — окно скрыто от захвата.
   * В vault: allowCapture 1 — захват разрешён, 0 — запрещён. */
  function capturePlatform() {
    var p = NC.bridge.platform;
    return p === 'win' ? 'win' : p === 'android' ? 'android' : '';
  }
  function captureLabelText(plat) {
    return plat === 'win' ? 'Скрывать окно на скриншотах и в записи экрана' : 'Разрешить скриншоты и запись экрана';
  }
  function captureNoteText(plat, on, failed) {
    if (plat === 'win') {
      if (failed) return 'Не удалось включить защиту: нужна Windows 10 версии 2004 или новее.';
      return on ? 'Включено: окно не попадёт на скриншоты и в запись экрана.' : 'Выключено: окно можно снимать и записывать.';
    }
    return on ? 'Разрешено: экран можно снимать и записывать.' : 'Запрещено: экран закрыт для скриншотов и записи.';
  }
  function renderCapturePanel() {
    var panel = $('st-capture-panel');
    if (!panel) return;
    var plat = capturePlatform();
    panel.classList.toggle('hidden', !plat);
    if (!plat) return;
    var lab = $('st-capture-label');
    if (lab) lab.textContent = captureLabelText(plat);
    /* по умолчанию Android — запрещено, Windows — разрешено (защита выключена) */
    var allow = !!App.store.get('allowCapture', plat === 'win' ? 1 : 0);
    var shown = plat === 'win' ? !allow : allow;
    $('st-capture').checked = shown;
    $('st-capture-note').textContent = captureNoteText(plat, shown, false);
  }

  function init() {
    $('st-name-save').onclick = function () {
      var v = $('st-name').value.trim();
      if (!v) return;
      App.deviceName = v;
      App.saveLocal().then(function () {
        App.toast('Имя сохранено', 'ok');
        App.logAction('Имя устройства изменено');
      });
    };
    $('st-kf-choice').onchange = function () {
      $('st-new-kf-row').classList.toggle('hidden', this.value !== 'new');
    };
    $('st-apply-sec').onclick = applySecurity;
    if ($('st-new-pw')) $('st-new-pw').oninput = updatePwStrength;
    if ($('st-new-pw2')) $('st-new-pw2').oninput = updatePwStrength;
    /* Enter в полях панелей нажимает «Сохранить»/«Применить» */
    function enterClick(sel, btnSel) {
      var el = $(sel);
      if (!el) return;
      el.onkeydown = function (e) {
        if (e.key !== 'Enter') return;
        var b = $(btnSel);
        if (b && !b.disabled) { e.preventDefault(); b.click(); }
      };
    }
    enterClick('st-name', 'st-name-save');
    enterClick('st-old-pw', 'st-apply-sec');
    enterClick('st-new-pw', 'st-apply-sec');
    enterClick('st-new-pw2', 'st-apply-sec');
    $('st-autolock').onchange = function () {
      var v = this.value;
      var customRow = $('st-autolock-custom-row');
      if (v === 'custom') {
        /* своё значение: ждём ввода пользователем, ничего не сохраняем */
        customRow.classList.remove('hidden');
        $('st-autolock-custom').focus();
        return;
      }
      customRow.classList.add('hidden');
      $('st-autolock-err').classList.add('hidden');
      saveAutoLock(parseInt(v, 10));
    };
    function applyCustomAutolock() {
      var min = parseInt($('st-autolock-custom').value, 10);
      var err = $('st-autolock-err');
      if (!(min >= 1 && min <= 10080)) {
        err.textContent = 'Введите значение от 1 до 10080 минут (7 дней).';
        err.classList.remove('hidden');
        return;
      }
      err.classList.add('hidden');
      saveAutoLock(min * 60);
    }
    $('st-autolock-custom').onchange = applyCustomAutolock;
    $('st-autolock-custom').onkeydown = function (e) { if (e.key === 'Enter') applyCustomAutolock(); };

    /* размер карточек заметок на Android */
    $('st-theme').onchange = function () { App.applyTheme(this.value); };
    /* дизайн интерфейса (2.3, порт из нашего 1.3.0/1.3.1): Ink / Material 3 /
     * Office — локальная настройка устройства, в профиль не пишется */
    if ($('st-design')) {
      $('st-design').onchange = function () {
        var mode = NC.theme ? NC.theme.apply(this.value) : this.value;
        if ($('st-design-note')) $('st-design-note').textContent = NC.theme ? NC.theme.note(mode) : '';
        var label = this.options[this.selectedIndex] ? this.options[this.selectedIndex].text : mode;
        App.toast('Дизайн интерфейса: ' + label, 'ok');
      };
    }
    $('st-palette').onchange = function () { if (NC.m3) NC.m3.setPalette(this.value); };
    $('st-card-size').onchange = function () {
      App.setCardSize(this.value);
      App.save(true);
      App.toast('Размер карточек: ' + this.options[this.selectedIndex].text, 'ok');
      App.logAction('Размер карточек: ' + this.value);
    };

    /* язык интерфейса RU/ENG */
    $('st-lang').onchange = function () {
      NC.i18n.apply(this.value);
      try { App.store.set('lang', this.value); App.save(); } catch (e) { /* ignore */ }
      App.toast(this.value === 'en' ? 'Язык: English' : 'Язык: русский', 'ok');
    };

    /* подтверждение перед открытием ссылок */
    $('st-link-confirm').onchange = function () {
      var on = this.checked;
      App.store.set('linkConfirm', on ? 1 : 0);
      App.save(true);
      renderLinkNote(on);
      App.toast(on ? 'Подтверждение ссылок включено' : 'Подтверждение ссылок выключено', 'ok');
    };

    /* вход по биометрии (Android): привязка своя на профиль */
    $('st-bio').onchange = function () {
      var cb = this;
      if (!NC.bridge.bio) { cb.checked = false; return; }
      var pid = App.profileId;
      /* профиль без пароля (новый nopw или старый auto): входить по биометрии
       * не нужно — пароля/секрета, который она могла бы вернуть, нет */
      if (App.isPasswordless()) {
        cb.checked = false;
        $('st-bio-note').textContent = 'Не требуется: профиль без пароля открывается сразу.';
        return;
      }
      if (!cb.checked) {
        NC.bridge.bio.disable(pid).then(function () {
          if (pid !== App.profileId || !App.store) return;
          if (App.store.get('bioEnabled', 0)) App.store.set('bioEnabled', 0);
          $('st-bio-note').textContent = 'Вход по биометрии выключен.';
          App.logAction('Биометрия выключена для профиля «' + App.profileName() + '»');
        });
        return;
      }
      var body = document.createElement('div');
      body.innerHTML = '<p class="muted small">Подтвердите пароль профиля «' + htmlEsc(App.profileName()) +
        '» — он будет зашифрован ключом Android Keystore и защищён биометрией. ' +
        'У каждого профиля своя привязка.</p>' +
        '<label>Пароль <input type="password" id="bio-pw" autocomplete="current-password" spellcheck="false" autocapitalize="off" autocorrect="off"></label>' +
        '<div id="bio-err" class="err hidden"></div>';
      var done = false;
      var m = App.modal({
        title: 'Включить вход по биометрии',
        body: body,
        onClose: function () { if (!done) cb.checked = false; },
        actions: [
          { label: 'Отмена' },
          {
            label: 'Включить', primary: true, onClick: function (api) {
              var pw = body.querySelector('#bio-pw').value;
              var err = body.querySelector('#bio-err');
              if (!pw) { err.textContent = 'Введите пароль профиля.'; err.classList.remove('hidden'); return false; }
              (pid === App.profileId ? Promise.resolve() : Promise.reject(new Error('Профиль переключён.')))
                .then(function () {
                  return NC.bridge.read(App.vaultFile()).then(function (bytes) {
                    if (!bytes) throw new Error('Файл хранилища не найден');
                    return App.openVaultLimited(bytes, pw, null, pid);
                  });
                }).then(function (v) {
                  NC.util.zero(v.dek);
                  if (pid !== App.profileId) throw new Error('Профиль переключён.');
                  return NC.bridge.bio.enroll(pid, pw);
                }).then(function (r) {
                  if (!r || !r.ok) throw new Error((r && r.error) || 'биометрия не подтверждена');
                  done = true;
                  App.store.set('bioEnabled', 1);
                  App.save(true);
                  $('st-bio-note').textContent = 'Включено: профиль можно открыть отпечатком/лицом.';
                  api.close();
                  App.toast('Вход по биометрии включён для профиля «' + App.profileName() + '»', 'ok');
                  App.logAction('Биометрия включена для профиля «' + App.profileName() + '»');
                }).catch(function (e) {
                  if (e && (e.code === 'BAD_PASSWORD' || e.code === 'LOCKED_OUT')) {
                    err.textContent = pwErr(e, 'Не удалось включить: пароль не подходит.');
                    err.classList.remove('hidden');
                    var wait = e.waitMs || ((e.code === 'LOCKED_OUT') ? App.pwRemaining(pid) : 0);
                    if (wait > 0) {
                      var b = api.el.querySelector('.actions button.primary');
                      App.pwCooldownUi(b, err, pid,
                        (e.code === 'BAD_PASSWORD') ? 'Не удалось включить: пароль не подходит. ' : '');
                    }
                    return;
                  }
                  var msg = (e && e.message) ? String(e.message) : 'не удалось подтвердить личность';
                  if (/^(null|undefined)$/i.test(msg)) msg = 'не удалось подтвердить личность';
                  err.textContent = 'Не удалось включить: ' + msg;
                  err.classList.remove('hidden');
                });
              return false;
            }
          }
        ]
      });
      void m;
    };

    /* скриншоты/запись экрана: Android — FLAG_SECURE (по умолчанию запрещено),
     * Windows — WDA_EXCLUDEFROMCAPTURE (по умолчанию выключено); см. renderCapturePanel */
    $('st-capture').onchange = function () {
      var plat = capturePlatform();
      if (!plat) return;
      var checked = this.checked;
      var allow = plat === 'win' ? !checked : checked;
      var res;
      try { res = NC.bridge.setCapture(allow); } catch (e) { res = false; }
      var self = this;
      function apply(ok) {
        if (plat === 'win' && !allow && !ok) {
          /* эта версия Windows не умеет WDA_EXCLUDEFROMCAPTURE — вернуть переключатель */
          self.checked = false;
          $('st-capture-note').textContent = captureNoteText(plat, false, true);
          App.toast('Защита от скриншотов недоступна в этой версии Windows', 'err');
          return;
        }
        App.store.set('allowCapture', allow ? 1 : 0);
        App.save(true);
        $('st-capture-note').textContent = captureNoteText(plat, checked, false);
        var msg = plat === 'win'
          ? (checked ? 'Окно скрыто от скриншотов и записи' : 'Скриншоты и запись разрешены')
          : (checked ? 'Скриншоты разрешены' : 'Скриншоты запрещены');
        App.toast(msg, 'ok');
        App.logAction(msg);
      }
      if (res && typeof res.then === 'function') res.then(apply, function () { apply(false); });
      else apply(res !== false);
    };

    /* орфография: вкл/выкл проверки (словарь — core/spell.js, см. App.applySpell) */
    $('st-spell').onchange = function () {
      var on = this.checked;
      App.store.set('spellOn', on ? 1 : 0);
      App.save(true);
      App.applySpell(on);
      $('st-spell-note').textContent = on
        ? 'Включено: подчёркиваются ошибки в русском и английском.'
        : 'Выключено: текст не проверяется.';
      App.toast(on ? 'Орфография включена' : 'Орфография выключена', 'ok');
      App.logAction(on ? 'Орфография включена' : 'Орфография выключена');
    };

    /* тактильный отклик (2.3, порт из нашего 1.3.0, только Android):
     * хранится локально на устройстве и не синхронизируется */
    if ($('st-haptic')) {
      $('st-haptic').onchange = function () {
        var on = NC.haptics.setEnabled(this.checked);
        $('st-haptic-note').textContent = on
          ? 'Включено: нажатия, переключения и перетаскивание сопровождаются короткой вибрацией.'
          : 'Выключено: приложение не вибрирует.';
        App.toast(on ? 'Вибрация включена' : 'Вибрация выключена', 'ok');
      };
    }
    $('st-export').onclick = exportVault;
    /* автобэкап раз в месяц: переключатель + немедленная попытка при включении */
    $('st-auto-backup').onchange = function () {
      var on = this.checked;
      if (!App.store) return;
      App.store.set('autoBackup', on ? 1 : 0);
      App.save(true);
      renderAutoBackup();
      App.toast(on ? 'Автобэкап включён' : 'Автобэкап выключен', 'ok');
      App.logAction(on ? 'Автобэкап включён' : 'Автобэкап выключен');
      if (on) App.autoBackupMaybe();
    };
    $('st-auto-backup-freq').onchange = function () {
      if (!App.store) return;
      var v = AUTO_BACKUP_FREQ[this.value] ? this.value : 'month';
      App.store.set('autoBackupFreq', v);
      App.save(true);
      renderAutoBackup();
      App.toast('Частота автобэкапа изменена', 'ok');
      App.logAction('Частота автобэкапа: ' + v);
      App.autoBackupMaybe();
    };
    /* папка автобэкапа: нативный выбор (Windows — диалог папок, Android — SAF) */
    var pickDir = $('st-auto-backup-pick');
    if (pickDir) pickDir.onclick = function () {
      var cur = getAutoBackupDest();
      var title = (NC.i18n && NC.i18n.t) ? NC.i18n.t('Выберите папку для автобэкапа') : 'Выберите папку для автобэкапа';
      pickDir.disabled = true;
      NC.bridge.pickFolder(cur ? cur.dir : '', title).then(function (res) {
        if (!res || !res.dir) return;
        setAutoBackupDest(res);
        renderAutoBackup();
        App.toast('Папка автобэкапа выбрана', 'ok');
        App.logAction('Папка автобэкапа: ' + (res.label || res.dir));
      }).catch(function (e) {
        App.toast('Не удалось выбрать папку: ' + ((e && e.message) ? e.message : e), 'err');
      }).then(function () {
        pickDir.disabled = false;
      });
    };
    var resetDir = $('st-auto-backup-reset');
    if (resetDir) resetDir.onclick = function () {
      setAutoBackupDest(null);
      renderAutoBackup();
      App.toast('Папка автобэкапа: по умолчанию', 'ok');
      App.logAction('Папка автобэкапа: по умолчанию');
    };
    renderBackupPaths();
    $('st-import').onclick = function () { $('st-import-file').click(); };
    $('st-import-file').onchange = function () {
      if (this.files[0]) importVault(this.files[0]);
      this.value = '';
    };
    $('st-rename-profile').onclick = function () {
      if (App.openRenameProfile) App.openRenameProfile(App.profileId);
    };
    $('st-del-profile').onclick = function () {
      forgetProfileModal();
    };

    /* журнал действий: вкл/выкл и очистка */
    $('st-log-on').onchange = function () {
      var on = this.checked;
      App.store.set('actionLogOn', on ? 1 : 0);
      App.save(true);
      App.toast(on ? 'Журнал действий включён' : 'Журнал действий выключен', 'ok');
    };
    $('st-log-clear').onclick = function () {
      var arr = App.store.get('actionLog', []);
      if (!Array.isArray(arr) || !arr.length) { App.toast('Журнал уже пуст'); return; }
      App.confirm('Очистить журнал?', 'Все записи журнала действий будут удалены.', true).then(function (ok) {
        if (!ok) return;
        App.store.set('actionLog', []);
        App.save(true);
        renderLog();
        App.toast('Журнал очищен', 'ok');
      });
    };

    /* экспорт в читаемые форматы */
    [['ex-txt', 'txt'], ['ex-md', 'md'], ['ex-html', 'html'], ['ex-docx', 'docx'], ['ex-xlsx', 'xlsx']].forEach(function (p) {
      var el = $(p[0]);
      if (el) el.onclick = function () { exportContent(p[1]); };
    });
    var hint = $('ex-path-hint');
    if (hint) {
      hint.textContent = NC.bridge.platform === 'android'
        ? 'Сохраняются в Download/NoteClean'
        : 'Сохраняются в data/exports';
    }
  }

  NC.ui.register('settings', {
    render: function (force) {
      if (!App.store) return;
      if (force || document.activeElement !== $('st-name')) $('st-name').value = App.deviceName;
      var sec = App.store.get('autoLock', 3600);
      var al = String(sec);
      var sel = $('st-autolock');
      var isPreset = [].some.call(sel.options, function (o) { return o.value === al; });
      sel.value = isPreset ? al : 'custom';
      $('st-autolock-custom-row').classList.toggle('hidden', isPreset);
      if (!isPreset) $('st-autolock-custom').value = Math.max(1, Math.round(sec / 60));
      if ($('st-card-size')) $('st-card-size').value = App.store.get('cardSize', 'medium');
      $('st-theme').value = document.body.getAttribute('data-theme') || '';
      if ($('st-design') && NC.theme) {
        $('st-design').value = NC.theme.current();
        $('st-design-note').textContent = NC.theme.note();
      }
      /* Material You: only where the system has a wallpaper palette (Android 12+) */
      var dyn = !!(NC.m3 && NC.m3.dynamicAvailable());
      $('st-palette-row').classList.toggle('hidden', !dyn);
      if (dyn) {
        var pal = 'brand';
        try { pal = global.localStorage.getItem('nc.palette') || 'brand'; } catch (e) { /* по умолчанию — NoteClean */ }
        $('st-palette').value = pal;
      }
      if ($('st-lang')) $('st-lang').value = (NC.i18n && NC.i18n.lang) || 'ru';
      if ($('st-link-confirm')) {
        var lc = !!App.store.get('linkConfirm', 1);
        $('st-link-confirm').checked = lc;
        renderLinkNote(lc);
      }
      if ($('st-bio-panel')) renderBioPanel();
      renderSecState();
      renderStats();
      renderLog();
      updatePwStrength();
      if ($('st-capture-panel')) renderCapturePanel();
      if ($('st-auto-backup')) renderAutoBackup();
      if ($('st-haptic-panel')) {
        var hap = !!(NC.haptics && NC.haptics.supported());
        $('st-haptic-panel').classList.toggle('hidden', !hap);
        if (hap) {
          var hOn = NC.haptics.isEnabled();
          $('st-haptic').checked = hOn;
          $('st-haptic-note').textContent = hOn
            ? 'Включено: нажатия, переключения и перетаскивание сопровождаются короткой вибрацией.'
            : 'Выключено: приложение не вибрирует.';
        }
      }
      if ($('st-spell')) {
        var sp = !!App.store.get('spellOn', 1);
        $('st-spell').checked = sp;
        $('st-spell-note').textContent = sp
          ? 'Включено: подчёркиваются ошибки в русском и английском.'
          : 'Выключено: текст не проверяется.';
      }
      var pn = $('st-prof-name');
      if (pn) pn.textContent = App.profileName();
    },
    onUnlock: function () { }
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof globalThis !== 'undefined' ? globalThis : this);
