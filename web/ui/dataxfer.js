/* NoteClean UI — dataxfer.js: экспорт и импорт выбранных данных
 *
 * Настройки → «Экспорт и импорт данных»: в файл .ncdata можно выгрузить как
 * всё сразу, так и отдельные заметки (включая архив), таблицы, цепочки и
 * паутины (список паутин, узлы, связи). Формат и проверка — в
 * Store.exportData / Store.importData (web/core/store.js).
 *
 * Файл .ncdata шифруется паролем, который задаётся при экспорте:
 * NC.crypto.sealDataxfer заворачивает JSON-полезную нагрузку в конверт v2
 * (KDF как у хранилища → AES-256-GCM). При импорте конверт расшифровывается
 * с запросом пароля (до 10 попыток); старые незашифрованные файлы v1
 * импортируются как раньше, без пароля.
 *
 * Файл сохраняется тем же путём, что и остальные экспорты: на Windows —
 * напрямую в data/exports (App.downloadExport → Rust saveExport, без
 * диалога WebView2), на Android — в Download/NoteClean, в dev —
 * blob-загрузкой. Импорт ДОБАВЛЯЕТ данные в текущий профиль (не заменяет
 * существующие) и переназначает ссылки цепочек/связи паутин на новые id.
 * Старые форматы (vault.nce, TXT/Markdown/HTML/DOCX, импорт заметок
 * TXT/MD/DOCX) не затрагиваются.
 *
 * Окно выбора записей (pickRecords) общее: его же открывают читаемые
 * экспорты из settings.js (TXT / Markdown / HTML / DOCX). */
(function (global) {
  'use strict';
  var NC = global.NC;
  var App = global.App;
  var U = NC.util;
  var $ = App.$;

  var ALL_KINDS = [
    { key: 'notes', title: 'Заметки (включая архив)' },
    { key: 'sheets', title: 'Таблицы' },
    { key: 'chains', title: 'Цепочки' },
    { key: 'webs', title: 'Паутины (узлы и связи)' }
  ];
  var KINDS = ALL_KINDS;
  var busy = false;

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function stamp() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds()) + '-' + d.getMilliseconds();
  }
  function setMsg(s) {
    var el = $('dx-msg');
    if (el) el.textContent = s;
  }
  function setPickMsg(el, s) {
    if (!el) return;
    el.textContent = s || '';
    el.classList.toggle('hidden', !s);
  }
  /* Совместимость со старым API: если в разметке остались переключатели
   * разделов (#dx-notes и т.п.), читаем их; иначе выбраны все разделы. */
  function selected() {
    var sel = {};
    KINDS.forEach(function (k) {
      var el = $('dx-' + k.key);
      sel[k.key] = !el || !!el.checked;
    });
    return sel;
  }
  function hasAny(sel) {
    if (!sel) return false;
    return KINDS.some(function (k) {
      var v = sel[k.key];
      return v === true || (Array.isArray(v) && v.length > 0);
    });
  }
  function counts(data) {
    return {
      notes: (data.notes || []).length,
      sheets: (data.sheets || []).length,
      chains: (data.chains || []).length,
      webs: (data.webs || []).length,
      nodes: (data.nodes || []).length,
      edges: (data.edges || []).length
    };
  }
  function countsText(c) {
    return 'заметки: ' + c.notes + ', таблицы: ' + c.sheets + ', цепочки: ' + c.chains +
      ', паутины: ' + c.webs + ', узлы: ' + c.nodes + ', связи: ' + c.edges;
  }
  function countsLog(c) {
    return 'заметки=' + c.notes + ', таблицы=' + c.sheets + ', цепочки=' + c.chains +
      ', паутины=' + c.webs + ', узлы=' + c.nodes + ', связи=' + c.edges;
  }

  /* Окно пароля для шифрования нового файла .ncdata: два поля и проверка
   * сложности, как у пароля профиля. → Promise<string|null>. */
  function askExportPassword() {
    return new Promise(function (resolve) {
      var settled = false;
      function done(v) { if (settled) return; settled = true; resolve(v); }
      var body = document.createElement('div');
      var why = document.createElement('p');
      why.className = 'muted small';
      why.textContent = 'Файл .ncdata будет зашифрован. Введите пароль и повторите его — без пароля импортировать файл не получится.';
      body.appendChild(why);
      function field(id, labelText) {
        var label = document.createElement('label');
        label.appendChild(document.createTextNode(labelText + ' '));
        var inp = document.createElement('input');
        inp.type = 'password';
        inp.id = id;
        inp.setAttribute('autocomplete', 'new-password');
        inp.setAttribute('spellcheck', 'false');
        inp.setAttribute('autocapitalize', 'off');
        inp.setAttribute('autocorrect', 'off');
        label.appendChild(inp);
        body.appendChild(label);
        return inp;
      }
      var p1 = field('dx-exp-pw', 'Пароль');
      var p2 = field('dx-exp-pw2', 'Повторите пароль');
      var err = document.createElement('div');
      err.className = 'err hidden';
      err.id = 'dx-exp-err';
      err.setAttribute('role', 'alert');
      body.appendChild(err);
      function showErr(msg) {
        err.textContent = msg;
        err.classList.remove('hidden');
        return false;
      }
      function submit() {
        var a = p1.value, b = p2.value;
        if (a.length < 8) return showErr('Пароль должен содержать минимум 8 символов.');
        var chk = U.pwStrength(a);
        if (!chk.ok) return showErr(chk.reason || 'Слишком простой пароль — придумайте другой.');
        if (a !== b) return showErr('Пароли не совпадают.');
        done(a);
        return true;
      }
      var m = App.modal({
        title: 'Шифрование файла .ncdata',
        body: body,
        onClose: function () { done(null); },
        actions: [
          { label: 'Отмена' },
          { label: 'Экспортировать', primary: true, onClick: submit }
        ]
      });
      [p1, p2].forEach(function (inp) {
        inp.addEventListener('input', function () { err.classList.add('hidden'); });
        inp.addEventListener('keydown', function (e) {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          if (submit() !== false) m.close();
        });
      });
      setTimeout(function () { try { p1.focus(); } catch (e) { /* ignore */ } }, 50);
    });
  }

  /* Общий экспорт для выбора из окна и для App.exportDataSelected().
   * sel — {notes, sheets, chains, webs}, где значение true (весь раздел)
   * или массив id. msgEl — необязательное поле ошибки в открытом окне.
   * password — пароль шифрования файла (обязателен). */
  async function exportSelection(sel, msgEl, password) {
    var store = App.store;
    if (!store) return false;
    if (!hasAny(sel)) {
      setMsg('Отметьте хотя бы один раздел для экспорта.');
      App.toast('Нечего экспортировать', 'err');
      return false;
    }
    if (typeof password !== 'string' || !password) {
      setMsg('Введите пароль файла.');
      App.toast('Введите пароль файла.', 'err');
      return false;
    }
    if (busy) return false;
    busy = true;
    setMsg('');
    setPickMsg(msgEl, '');
    try {
      var data = store.exportData(sel);
      var c = counts(data);
      if (!c.notes && !c.sheets && !c.chains && !c.nodes && !c.edges && !c.webs) {
        setMsg('Нет данных для экспорта.');
        App.toast('Нечего экспортировать', 'err');
        return false;
      }
      data.appVersion = App.VERSION || '';
      data.profile = App.profileName ? App.profileName() : '';
      var env = await NC.crypto.sealDataxfer(data, password);
      if (App.store !== store) return false;
      var name = 'NoteClean-data-' + stamp() + '.ncdata';
      var bytes = U.utf8(JSON.stringify(env));
      var where = await App.downloadExport(name, bytes, 'application/json;charset=utf-8');
      if (App.store !== store) return false;
      var place = where === 'android' ? 'в папку Download/NoteClean.' : 'в папку data/exports.';
      setMsg('Экспортировано (' + countsText(c) + ') ' + place);
      App.toast('Экспорт данных выполнен', 'ok');
      App.logAction('Экспорт данных: ' + countsLog(c));
      return true;
    } catch (e) {
      if (App.store !== store) return false;
      var err = 'Ошибка экспорта: ' + ((e && e.message) || e);
      setMsg(err);
      if (msgEl) setPickMsg(msgEl, err);
      App.toast(err, 'err');
      return false;
    } finally {
      busy = false;
    }
  }

  /* Экспорт из окна выбора: сначала пароль, затем шифрование и сохранение.
   * Отмена окна пароля оставляет окно выбора открытым. */
  function exportWithPrompt(sel, msgEl) {
    if (!hasAny(sel)) {
      setMsg('Отметьте хотя бы один раздел для экспорта.');
      App.toast('Нечего экспортировать', 'err');
      return Promise.resolve(false);
    }
    return askExportPassword().then(function (pw) {
      if (!pw) return false;
      return exportSelection(sel, msgEl, pw);
    });
  }

  /* Прямой экспорт всего (для старого API и e2e-проверок). С паролем —
   * шифрует сразу; без пароля — спрашивает его в окне, как кнопка. */
  function exportSelected(password) {
    var sel = selected();
    if (typeof password === 'string' && password) return exportSelection(sel, null, password);
    if (!hasAny(sel)) {
      setMsg('Отметьте хотя бы один раздел для экспорта.');
      App.toast('Нечего экспортировать', 'err');
      return Promise.resolve(false);
    }
    return askExportPassword().then(function (pw) {
      if (!pw) return false;
      return exportSelection(sel, null, pw);
    });
  }

  /* ============ окно выбора записей ============ */
  function noteTitle(n) {
    var t = String(n.title || '').trim();
    if (t) return t;
    var lines = String(n.body || '').split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var s = lines[i].replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, '').trim();
      if (s) return s.slice(0, 80);
    }
    return '(без заголовка)';
  }

  function collect(store) {
    var notes = store.listNotes().concat(store.listArchive());
    return {
      notes: notes.map(function (n) {
        return { id: n.id, label: noteTitle(n), folder: n.folder || '', arch: !!n.arch };
      }),
      sheets: store.listSheets().map(function (s) {
        return { id: s.id, label: String(s.title || '').trim() || '(без названия)' };
      }),
      chains: store.listChains().map(function (c) {
        return { id: c.id, label: String(c.title || '').trim() || 'Цепочка',
          hint: (c.items || []).length + ' шагов' };
      }),
      webs: store.listWebs().map(function (w) {
        return { id: w.id, label: String(w.name || '').trim() || 'Паутина',
          hint: 'узлов: ' + store.listNodes(w.id).length };
      })
    };
  }

  function pickHint(it) {
    var hint = document.createElement('span');
    hint.className = 'dx-pick-hint';
    if (it.folder) {
      var f = document.createElement('span');
      f.setAttribute('data-nc-notr', '');
      f.textContent = it.folder;
      hint.appendChild(f);
    }
    if (it.arch) {
      if (hint.firstChild) hint.appendChild(document.createTextNode(' · '));
      var a = document.createElement('span');
      a.textContent = 'архив';
      hint.appendChild(a);
    }
    if (it.hint) {
      if (hint.firstChild) hint.appendChild(document.createTextNode(' · '));
      hint.appendChild(document.createTextNode(it.hint));
    }
    return hint;
  }

  function pickRow(kind, it) {
    var row = document.createElement('label');
    row.className = 'check dx-pick-row';
    var inp = document.createElement('input');
    inp.type = 'checkbox';
    inp.checked = true;
    inp.setAttribute('data-kind', kind);
    inp.setAttribute('data-id', it.id);
    var text = document.createElement('span');
    text.className = 'dx-pick-text';
    var name = document.createElement('span');
    name.className = 'dx-pick-name';
    name.setAttribute('data-nc-notr', '');
    name.textContent = it.label;
    text.appendChild(name);
    var hint = pickHint(it);
    if (hint.firstChild) text.appendChild(hint);
    row.appendChild(inp);
    row.appendChild(text);
    return { row: row, input: inp };
  }

  /* Общее окно выбора записей: используется и для .ncdata (openPicker), и
   * для читаемых форматов TXT/MD/HTML/DOCX (settings.js).
   * opts: title, intro, okLabel — тексты окна;
   *       onPick(sel, msgEl) → Promise<boolean>|boolean — экспорт выбранного
   *         (true закрывает окно, false оставляет его открытым);
   *       kinds — необязательно: только эти разделы (['sheets']);
   *       onNone() — необязательно: записей нет (по умолчанию сообщение
   *         в панель .ncdata). Возвращает true, если окно открыто. */
  function pickRecords(opts) {
    opts = opts || {};
    var store = App.store;
    if (!store) return false;
    var data = collect(store);
    var KINDS = ALL_KINDS.filter(function (k) { return !opts.kinds || opts.kinds.indexOf(k.key) >= 0; });
    var total = 0;
    KINDS.forEach(function (k) { total += data[k.key].length; });
    if (!total) {
      if (opts.onNone) opts.onNone();
      else {
        setMsg('Нет данных для экспорта.');
        App.toast('Нечего экспортировать', 'err');
      }
      return false;
    }

    var body = document.createElement('div');
    body.className = 'dx-pick';
    var intro = document.createElement('p');
    intro.className = 'muted small dx-pick-intro';
    intro.textContent = opts.intro || '';
    body.appendChild(intro);

    var tools = document.createElement('div');
    tools.className = 'dx-pick-tools';
    var allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'ghost';
    allBtn.textContent = 'Выбрать всё';
    var noneBtn = document.createElement('button');
    noneBtn.type = 'button';
    noneBtn.className = 'ghost';
    noneBtn.textContent = 'Снять всё';
    var totalEl = document.createElement('span');
    totalEl.className = 'dx-pick-total';
    tools.appendChild(allBtn);
    tools.appendChild(noneBtn);
    tools.appendChild(totalEl);
    body.appendChild(tools);

    var list = document.createElement('div');
    list.className = 'dx-pick-list';
    var byKind = {};
    var secs = {};
    KINDS.forEach(function (k) {
      var items = data[k.key];
      if (!items.length) return;
      var sec = document.createElement('div');
      sec.className = 'dx-pick-sec';
      sec.setAttribute('data-kind', k.key);
      var head = document.createElement('label');
      head.className = 'check dx-pick-head';
      var hInp = document.createElement('input');
      hInp.type = 'checkbox';
      hInp.checked = true;
      hInp.className = 'dx-pick-secbox';
      hInp.setAttribute('data-kind', k.key);
      var hText = document.createElement('span');
      hText.className = 'dx-pick-text';
      var hTitle = document.createElement('span');
      hTitle.className = 'dx-pick-title';
      hTitle.textContent = k.title;
      var hCnt = document.createElement('span');
      hCnt.className = 'dx-pick-hint dx-pick-cnt';
      hText.appendChild(hTitle);
      hText.appendChild(hCnt);
      head.appendChild(hInp);
      head.appendChild(hText);
      sec.appendChild(head);

      var itemsBox = document.createElement('div');
      itemsBox.className = 'dx-pick-items';
      byKind[k.key] = [];
      items.forEach(function (it) {
        var r = pickRow(k.key, it);
        itemsBox.appendChild(r.row);
        byKind[k.key].push({ it: it, input: r.input });
      });
      sec.appendChild(itemsBox);
      list.appendChild(sec);
      secs[k.key] = { input: hInp, count: hCnt, items: items };
    });
    body.appendChild(list);

    var msg = document.createElement('div');
    msg.id = 'dx-pick-msg';
    msg.className = 'err small hidden';
    msg.setAttribute('role', 'alert');
    body.appendChild(msg);

    function sync() {
      var totalSel = 0, totalAll = 0;
      KINDS.forEach(function (k) {
        var rows = byKind[k.key];
        if (!rows) return;
        var sel = 0;
        rows.forEach(function (x) { if (x.input.checked) sel++; });
        var head = secs[k.key].input;
        head.checked = sel === rows.length;
        head.indeterminate = sel > 0 && sel < rows.length;
        secs[k.key].count.textContent = 'Выбрано: ' + sel + ' из ' + rows.length;
        totalSel += sel;
        totalAll += rows.length;
      });
      totalEl.textContent = 'Выбрано: ' + totalSel + ' из ' + totalAll;
    }

    function currentSel() {
      var sel = {};
      KINDS.forEach(function (k) {
        var rows = byKind[k.key];
        if (!rows || !rows.length) return;
        sel[k.key] = rows.filter(function (x) { return x.input.checked; })
          .map(function (x) { return x.it.id; });
      });
      return sel;
    }

    list.addEventListener('change', function (e) {
      var t = e.target;
      if (!t || t.type !== 'checkbox') return;
      var kind = t.getAttribute('data-kind');
      if (t.classList.contains('dx-pick-secbox') && byKind[kind]) {
        byKind[kind].forEach(function (x) { x.input.checked = t.checked; });
      }
      setPickMsg(msg, '');
      sync();
    });
    allBtn.onclick = function () {
      list.querySelectorAll('input[type="checkbox"]').forEach(function (el) {
        if (el.classList.contains('dx-pick-secbox')) return;
        el.checked = true;
      });
      setPickMsg(msg, '');
      sync();
    };
    noneBtn.onclick = function () {
      list.querySelectorAll('input[type="checkbox"]').forEach(function (el) { el.checked = false; });
      setPickMsg(msg, '');
      sync();
    };

    App.modal({
      title: opts.title || '',
      body: body,
      wide: true,
      actions: [
        { label: 'Отмена' },
        {
          label: opts.okLabel || 'Экспортировать', primary: true, onClick: function () {
            var sel = currentSel();
            if (!hasAny(sel)) {
              setPickMsg(msg, 'Отметьте хотя бы одну запись для экспорта.');
              return false;
            }
            return opts.onPick ? opts.onPick(sel, msg) : false;
          }
        }
      ]
    });
    sync();
    if (NC.i18n && NC.i18n.lang === 'en') {
      try { NC.i18n.apply('en'); } catch (e) { /* ignore */ }
    }
    return true;
  }

  function openPicker() {
    return pickRecords({
      title: 'Экспорт данных (.ncdata)',
      intro: 'Отметьте записи, которые нужно включить в файл .ncdata.',
      okLabel: 'Экспортировать',
      onPick: function (sel, msgEl) { return exportWithPrompt(sel, msgEl); }
    });
  }

  /* Бинарный признак таблицы: ZIP (xlsx/ods) или OLE-контейнер (xls/
   * шифрованный xlsx); csv/tsv — по расширению. */
  function looksLikeTable(bytes, name) {
    if (bytes && bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04) return true;
    if (bytes && bytes.length >= 8 && bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0) return true;
    return /\.(xlsx|xlsm|xls|csv|tsv|ods)$/i.test(String(name || ''));
  }

  /* Окно пароля для зашифрованного .ncdata при импорте. → Promise<string|null>. */
  function askImportPassword(fileName, isRetry) {
    return new Promise(function (resolve) {
      var settled = false;
      function done(v) { if (settled) return; settled = true; resolve(v); }
      var body = document.createElement('div');
      var nameEl = document.createElement('p');
      nameEl.className = 'muted small';
      var nm = document.createElement('b');
      nm.setAttribute('data-nc-notr', '');
      nm.textContent = fileName || '';
      nameEl.appendChild(nm);
      body.appendChild(nameEl);
      var why = document.createElement('p');
      why.className = 'muted small';
      why.textContent = 'Файл .ncdata зашифрован. Введите пароль, чтобы расшифровать его и импортировать данные.';
      body.appendChild(why);
      var label = document.createElement('label');
      label.appendChild(document.createTextNode('Пароль файла '));
      var inp = document.createElement('input');
      inp.type = 'password';
      inp.id = 'dx-imp-pw';
      inp.setAttribute('autocomplete', 'off');
      inp.setAttribute('spellcheck', 'false');
      inp.setAttribute('autocapitalize', 'off');
      inp.setAttribute('autocorrect', 'off');
      label.appendChild(inp);
      body.appendChild(label);
      var err = document.createElement('div');
      err.className = 'err' + (isRetry ? '' : ' hidden');
      err.id = 'dx-imp-err';
      err.setAttribute('role', 'alert');
      if (isRetry) err.textContent = 'Неверный пароль файла. Попробуйте ещё раз.';
      body.appendChild(err);
      var m = App.modal({
        title: 'Пароль файла .ncdata',
        body: body,
        onClose: function () { done(null); },
        actions: [
          { label: 'Отмена' },
          {
            label: 'Открыть', primary: true, onClick: function () {
              var pw = inp.value;
              if (!pw) {
                err.textContent = 'Введите пароль файла.';
                err.classList.remove('hidden');
                inp.focus();
                return false;
              }
              done(pw);
            }
          }
        ]
      });
      inp.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        var pw = inp.value;
        if (!pw) {
          err.textContent = 'Введите пароль файла.';
          err.classList.remove('hidden');
          return;
        }
        done(pw);
        m.close();
      });
      setTimeout(function () { try { inp.focus(); } catch (e) { /* ignore */ } }, 50);
    });
  }

  /* Расшифровка конверта v2: до 10 попыток пароля, отмена → null.
   * presetPassword — программный импорт (e2e/скрипты): без окна пароля. */
  function decryptDataxfer(env, fileName, presetPassword) {
    if (typeof presetPassword === 'string' && presetPassword) {
      return NC.crypto.openDataxfer(env, presetPassword);
    }
    var attempts = 0;
    function attempt(pw) {
      return NC.crypto.openDataxfer(env, pw).then(function (payload) {
        return payload;
      }, function (e) {
        if (!e || e.code !== 'BAD_PASSWORD') throw e;
        attempts++;
        if (attempts >= 10) throw new Error('Слишком много неверных попыток — импорт отменён.');
        return askImportPassword(fileName, true).then(function (next) {
          if (!next) return null;
          return attempt(next);
        });
      });
    }
    return askImportPassword(fileName, false).then(function (pw) {
      if (!pw) return null;
      return attempt(pw);
    });
  }

  function importFile(file, password) {
    if (!App.store || !file) return Promise.resolve(null);
    var store = App.store;
    function apply(payload) {
      if (store !== App.store) return null;
      var res = store.importData(payload);
      setMsg('Импортировано (' + countsText(res) + ').');
      App.toast('Данные импортированы', 'ok');
      App.logAction('Импорт данных: ' + countsLog(res));
      App.save(true);
      return res;
    }
    return App.readFile(file).then(function (bytes) {
      if (store !== App.store) return null;
      if (!bytes) throw new Error('Не удалось прочитать файл');
      /* Excel/ODS/CSV сюда не импортируются: это не .ncdata, а таблица —
       * подсказываем, где её импортировать, вместо «не в кодировке UTF-8» */
      if (looksLikeTable(bytes, file.name)) {
        throw new Error('Это файл таблицы, а не файл .ncdata. Таблицы из Excel и CSV импортируются в разделе «Таблицы».');
      }
      var text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (e) { throw new Error('Файл не в кодировке UTF-8'); }
      var parsed;
      try { parsed = JSON.parse(text); } catch (e) { throw new Error('Файл повреждён — это не JSON'); }
      if (NC.crypto.isEncDataxfer(parsed)) {
        return decryptDataxfer(parsed, file.name, password).then(function (payload) {
          if (!payload) {
            if (store === App.store) setMsg('Импорт отменён.');
            return null;
          }
          return apply(payload);
        });
      }
      if (parsed && typeof parsed === 'object' && parsed.app === 'NoteClean' && parsed.kind === 'dataxfer' && parsed.v === 2) {
        throw new Error('Файл .ncdata повреждён или не поддерживается');
      }
      return apply(parsed);
    }).catch(function (e) {
      var m = (e && e.message) || String(e);
      setMsg('Ошибка импорта: ' + m);
      App.toast('Импорт не удался: ' + m, 'err');
      return null;
    });
  }

  function init() {
    var exp = $('dx-export');
    if (!exp) return;
    exp.onclick = openPicker;
    var imp = $('dx-import'), inp = $('dx-import-file');
    if (imp && inp) {
      imp.onclick = function () { inp.value = ''; inp.click(); };
      inp.onchange = function () {
        var f = this.files && this.files[0];
        this.value = '';
        if (f) importFile(f);
      };
    }
    var hint = $('dx-path-hint');
    if (hint) {
      hint.textContent = NC.bridge.platform === 'android'
        ? 'Файлы сохраняются в: Download/NoteClean/'
        : 'Файлы сохраняются в: папка приложения/data/exports/';
    }
  }

  NC.dataxfer = {
    selected: selected,
    exportSelected: exportSelected,
    openPicker: openPicker,
    pickRecords: pickRecords,
    importFile: importFile
  };
  App.exportDataSelected = exportSelected;
  App.exportDataPicker = openPicker;
  App.importDataFile = importFile;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof globalThis !== 'undefined' ? globalThis : this);
