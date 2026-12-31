/* NoteClean UI — notes.js: заметки (папки, теги, поиск, Markdown, корзина) */
(function (global) {
  'use strict';
  var NC = global.NC;
  var App = global.App;
  var U = NC.util;
  var $ = App.$;

  var state = {
    folder: undefined,   /* undefined = все заметки, 'x' = папка, '__trash__' = корзина, '__archive__' = архив */
    tag: null,
    q: '',
    openId: null,
    preview: false,
    saveTimer: null,
    saveId: null   /* заметка, к которой относится отложенное сохранение */
  };

  /* После перетаскивания карточки браузер шлёт click — не открываем заметку */
  var suppressClickAt = 0;

  /* ============ папки: создание, переименование, удаление ============
   * «Все заметки» — служебный фильтр, не папка: его нельзя переименовать
   * или удалить. Пользовательские папки — только реальные имена из
   * store.listFolders(); «Без папки» в списке папок не показывается, но
   * остаётся значением folder: '' для заметок вне папок. */
  var RESERVED_FOLDERS = ['Все заметки', 'Без папки', 'All notes', 'No folder'];
  var folderManagerRefresh = null;    /* перерисовать список в открытом окне «Папки» */

  function refreshFolderManager() {
    if (folderManagerRefresh) folderManagerRefresh();
  }

  /* папка для новой заметки: выбранная пользовательская папка, иначе без папки */
  function activeFolder() {
    if (!state.folder || state.folder === '__trash__' || state.folder === '__archive__') return '';
    return state.folder;
  }

  function folderNameError(name, except) {
    var nm = String(name == null ? '' : name).replace(/\s+/g, ' ').trim();
    if (!nm) return 'Введите название папки.';
    if (RESERVED_FOLDERS.indexOf(nm) >= 0) return 'Это название нельзя использовать для папки.';
    if (App.store.listFolders().some(function (f) { return f === nm && f !== except; })) {
      return 'Папка с таким названием уже есть.';
    }
    return '';
  }

  function showFolderError(err, msg, input) {
    if (err) { err.textContent = msg; err.classList.remove('hidden'); }
    if (input) { try { input.focus(); input.select(); } catch (e) { /* ignore */ } }
  }

  function folderNameModal(title, okLabel, initial, except, onSave) {
    var body = document.createElement('div');
    body.innerHTML =
      '<label>Название папки<input id="fm-name" maxlength="60" placeholder="Например: Работа" autocomplete="off"></label>' +
      '<div id="fm-err" class="err hidden"></div>';
    var input = body.querySelector('#fm-name');
    var err = body.querySelector('#fm-err');
    input.value = initial || '';
    App.modal({
      title: title,
      body: body,
      actions: [
        { label: 'Отмена' },
        {
          label: okLabel, primary: true, onClick: function () {
            err.classList.add('hidden');
            var msg = folderNameError(input.value, except);
            if (msg) { showFolderError(err, msg, input); return false; }
            onSave(String(input.value).replace(/\s+/g, ' ').trim());
          }
        }
      ]
    });
    setTimeout(function () {
      try { input.focus(); input.select(); } catch (e) { /* ignore */ }
    }, 40);
  }

  /* onCreated(name) — необязательный обработчик (например, перенос заметки) */
  function promptNewFolder(onCreated) {
    folderNameModal('Новая папка', 'Создать', '', null, function (name) {
      var created = App.store.addFolder(name);
      if (!created) { App.toast('Папка с таким названием уже есть.', 'err'); return; }
      /* выбранный фильтр переходит на новую папку */
      state.folder = created;
      state.tag = null;
      App.save(true);
      App.logAction('Создана папка');
      App.toast('Папка создана', 'ok');
      if (onCreated) onCreated(created);
      refreshFolderManager();
      App.renderView();
    });
  }

  function promptRenameFolder(from) {
    if (!from || from === '__trash__' || from === '__archive__') return;
    folderNameModal('Переименовать папку', 'Сохранить', from, from, function (name) {
      if (name === from) return;   /* имя не изменилось — просто закрыть */
      /* выбранный фильтр переезжает вместе с папкой */
      if (state.folder === from) state.folder = name;
      if (!App.store.renameFolder(from, name)) {
        if (state.folder === name) state.folder = from;
        App.toast('Папка с таким названием уже есть.', 'err');
        return;
      }
      App.save(true);
      App.logAction('Папка переименована');
      App.toast('Папка переименована', 'ok');
      refreshFolderManager();
    });
  }

  function promptDeleteFolder(name) {
    if (!name || name === '__trash__' || name === '__archive__') return;
    App.confirm('Удалить папку «' + name + '»?',
      'Заметки из этой папки останутся — они перейдут в «Без папки».', true).then(function (ok) {
      if (!ok || !App.store) return;
      if (!App.store.deleteFolder(name)) { refreshFolderManager(); return; }
      if (state.folder === name) state.folder = undefined;
      App.save(true);
      App.logAction('Папка удалена');
      App.toast('Папка удалена', 'ok');
      refreshFolderManager();
    });
  }

  /* Окно «Папки» для узких экранов (колонка папок там скрыта, вместо неё
   * чипы): список пользовательских папок с переименованием и удалением. */
  function openFolderManager() {
    if (!App.store) return;
    var body = document.createElement('div');
    body.className = 'folder-manager';
    var list = document.createElement('div');
    list.className = 'fm-list';
    body.appendChild(list);
    function draw() {
      list.innerHTML = '';
      var folders = App.store ? App.store.listFolders() : [];
      if (!folders.length) {
        var empty = document.createElement('p');
        empty.className = 'muted small fm-empty';
        empty.textContent = 'Папок пока нет';
        list.appendChild(empty);
        return;
      }
      folders.forEach(function (f) {
        var row = document.createElement('div');
        row.className = 'fm-row';
        row.innerHTML = '<svg class="btn-ico"><use href="#ico-folder"/></svg><span class="fm-name" data-nc-notr></span>' +
          '<button type="button" class="icon-btn" data-act="rename" title="Переименовать папку" aria-label="Переименовать папку"><svg class="btn-ico"><use href="#ico-pencil"/></svg></button>' +
          '<button type="button" class="icon-btn danger" data-act="delete" title="Удалить папку" aria-label="Удалить папку"><svg class="btn-ico"><use href="#ico-trash"/></svg></button>';
        row.querySelector('.fm-name').textContent = f;
        row.querySelector('[data-act="rename"]').onclick = function () { promptRenameFolder(f); };
        row.querySelector('[data-act="delete"]').onclick = function () { promptDeleteFolder(f); };
        list.appendChild(row);
      });
    }
    draw();
    folderManagerRefresh = draw;
    App.modal({
      title: 'Папки',
      body: body,
      onClose: function () { if (folderManagerRefresh === draw) folderManagerRefresh = null; },
      actions: [
        { label: 'Закрыть' },
        { label: 'Новая папка', primary: true, keepOpen: true, onClick: function () { promptNewFolder(function () { draw(); }); } }
      ]
    });
  }

  /* ============ список ============ */
  function renderFolders() {
    var store = App.store;
    if (!store) return;
    var box = $('folder-list');
    var folders = store.listFolders();
    /* выбранной папки больше нет (удалена/переименована/пришла по синхронизации) —
     * возвращаемся ко всем заметкам; «Без папки» отдельным фильтром не показываем */
    if (typeof state.folder === 'string' && state.folder !== '__trash__' && state.folder !== '__archive__' &&
        folders.indexOf(state.folder) < 0) {
      state.folder = undefined;
    }
    var items = [{ v: undefined, label: 'Все заметки', n: store.listNotes().length }];
    folders.forEach(function (f) {
      items.push({ v: f, label: f, n: store.listNotes({ folder: f }).length, user: true, folder: f });
    });
    /* Перерисовываем колонку только при изменении содержимого: иначе
     * сохранение заметки по blur пересоздавало бы кнопки под курсором, и
     * клик по папке/её кнопке (mousedown → blur → render) терялся. */
    var folderSig = JSON.stringify([state.folder === undefined ? null : state.folder, state.tag || null, items]);
    if (box.getAttribute('data-sig') !== folderSig) {
      box.innerHTML = '';
      items.forEach(function (it) {
        var el = document.createElement('div');
        el.className = 'folder-item' + (it.user ? ' has-acts' : '') + (state.folder === it.v && !state.tag ? ' active' : '');
        el.setAttribute('role', 'button');
        el.tabIndex = 0;
        /* цель для перетаскивания заметок: только настоящие папки */
        if (it.folder) el.setAttribute('data-folder', it.folder);
        var icon = it.v === undefined ? 'tray' : 'folder';
        el.innerHTML = '<svg class="btn-ico"><use href="#ico-' + icon + '"/></svg><span></span><span class="muted small"></span>';
        el.children[1].textContent = it.label;
        /* название папки — данные пользователя (не переводится) */
        if (it.user) el.children[1].setAttribute('data-nc-notr', '');
        el.children[2].textContent = it.n;
        if (it.user) {
          var acts = document.createElement('span');
          acts.className = 'folder-acts';
          var ren = document.createElement('button');
          ren.type = 'button';
          ren.className = 'icon-btn folder-act';
          ren.title = 'Переименовать папку';
          ren.setAttribute('aria-label', 'Переименовать папку');
          ren.innerHTML = '<svg class="btn-ico"><use href="#ico-pencil"/></svg>';
          ren.onclick = function (e) { e.stopPropagation(); promptRenameFolder(it.v); };
          var del = document.createElement('button');
          del.type = 'button';
          del.className = 'icon-btn folder-act danger';
          del.title = 'Удалить папку';
          del.setAttribute('aria-label', 'Удалить папку');
          del.innerHTML = '<svg class="btn-ico"><use href="#ico-trash"/></svg>';
          del.onclick = function (e) { e.stopPropagation(); promptDeleteFolder(it.v); };
          acts.appendChild(ren);
          acts.appendChild(del);
          el.appendChild(acts);
        }
        el.onclick = function () {
          state.folder = it.v; state.tag = null; state.openId = null;
          App.renderView();
        };
        el.onkeydown = function (e) {
          if (e.target !== el) return;
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); }
        };
        box.appendChild(el);
      });
      box.setAttribute('data-sig', folderSig);
    }

    var tagBox = $('tag-list');
    var tags = store.listTags();
    var tagSig = JSON.stringify([state.tag, tags]);
    if (tagBox.getAttribute('data-sig') !== tagSig) {
      tagBox.innerHTML = '';
      tags.forEach(function (t) {
        var el = document.createElement('div');
        el.className = 'tag-item' + (state.tag === t ? ' active' : '');
        el.innerHTML = '<svg class="btn-ico"><use href="#ico-tag"/></svg><span data-nc-notr></span>';
        el.children[1].textContent = t;
        el.onclick = function () {
          state.tag = state.tag === t ? null : t;
          state.folder = undefined;
          state.openId = null;
          App.renderView();
        };
        tagBox.appendChild(el);
      });
      tagBox.setAttribute('data-sig', tagSig);
    }

    renderChips(store);

    $('trash-count').textContent = String(store.listTrash().length || '');
    $('folder-trash').classList.toggle('primary', state.folder === '__trash__');
    $('folder-trash').classList.toggle('ghost', state.folder !== '__trash__');
    /* архив заметок */
    var ac = $('archive-count');
    if (ac) ac.textContent = String(store.listArchive().length || '');
    var fa = $('folder-archive');
    if (fa) {
      fa.classList.toggle('primary', state.folder === '__archive__');
      fa.classList.toggle('ghost', state.folder !== '__archive__');
    }
  }

  /* Narrow layouts (phones, small windows) hide the folder column, so the same
   * filters show as a row of chips above the cards. */
  function renderChips(store) {
    var row = $('note-chips');
    if (!row) return;
    var items = [{ label: 'Все заметки', on: state.folder === undefined && !state.tag, pick: function () { state.folder = undefined; state.tag = null; } }];
    var folders = store.listFolders();
    folders.forEach(function (f) {
      items.push({ label: f, user: true, icon: 'folder', folder: f, on: state.folder === f && !state.tag,
        pick: function () { state.folder = state.folder === f ? undefined : f; state.tag = null; } });
    });
    /* управление папками доступно и там, где колонка папок скрыта (телефон,
     * узкое окно): чип есть всегда, поэтому ряд фильтров не исчезает */
    items.push({ label: 'Папки', icon: 'pencil', title: 'Управление папками', pick: function () { openFolderManager(); } });
    store.listTags().forEach(function (t) {
      items.push({ label: t, user: true, icon: 'tag', on: state.tag === t,
        pick: function () { state.tag = state.tag === t ? null : t; state.folder = undefined; } });
    });
    var nArch = store.listArchive().length, nTrash = store.listTrash().length;
    if (nArch || state.folder === '__archive__') {
      items.push({ label: 'Архив', icon: 'archive', n: nArch, on: state.folder === '__archive__',
        pick: function () { state.folder = state.folder === '__archive__' ? undefined : '__archive__'; state.tag = null; } });
    }
    if (nTrash || state.folder === '__trash__') {
      items.push({ label: 'Корзина', icon: 'trash', n: nTrash, on: state.folder === '__trash__',
        pick: function () { state.folder = state.folder === '__trash__' ? undefined : '__trash__'; state.tag = null; } });
    }
    row.innerHTML = '';
    /* one chip («all notes») says nothing: the row only shows when there is a choice */
    row.classList.toggle('hidden', items.length < 2);
    items.forEach(function (it) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip-btn' + (it.on ? ' on' : '');
      b.setAttribute('aria-pressed', it.on ? 'true' : 'false');
      /* цель для перетаскивания заметок: чип настоящей папки */
      if (it.folder) b.setAttribute('data-folder', it.folder);
      if (it.title) { b.title = it.title; b.setAttribute('aria-label', it.title); }
      b.innerHTML = '<svg class="btn-ico chip-check"><use href="#ico-check"/></svg>' +
        (it.icon ? '<svg class="btn-ico chip-ico"><use href="#ico-' + it.icon + '"/></svg>' : '') +
        '<span class="chip-label"></span>' + (it.n ? '<span class="chip-n"></span>' : '');
      var lab = b.querySelector('.chip-label');
      lab.textContent = it.label;
      if (it.user) lab.setAttribute('data-nc-notr', '');
      if (it.n) b.querySelector('.chip-n').textContent = it.n;
      b.onclick = function () {
        it.pick();
        state.openId = null;
        document.body.classList.remove('editing');
        App.renderView();
      };
      row.appendChild(b);
    });
    var on = row.querySelector('.chip-btn.on');
    if (on && on.scrollIntoView && row.scrollWidth > row.clientWidth) {
      try { on.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { /* old WebView */ }
    }
  }

  function currentList() {
    var store = App.store;
    if (state.folder === '__trash__') return store.listTrash();
    if (state.folder === '__archive__') {
      var arch = store.listArchive();
      if (state.q) {
        var q = state.q.toLowerCase();
        arch = arch.filter(function (n) {
          return ((n.title || '') + ' ' + (n.body || '')).toLowerCase().indexOf(q) >= 0;
        });
      }
      return arch;
    }
    var opt = {};
    if (state.folder !== undefined) opt.folder = state.folder;
    if (state.tag) opt.tag = state.tag;
    if (state.q) opt.q = state.q;
    return store.listNotes(opt);
  }

  /* Строка Markdown как простой текст: без маркеров заголовка, списка,
   * чекбокса, цитаты, выделения; ссылки и картинки → их текст. */
  function plain(line) {
    return String(line)
      .replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*_`~|]+|==/g, '')
      .replace(/\s+/g, ' ').trim();
  }

  /* первая непустая строка заметки */
  function firstLine(body) {
    var lines = String(body || '').split(/\r?\n/), i, s;
    for (i = 0; i < lines.length; i++) {
      s = plain(lines[i]);
      if (s) return s;
    }
    return '';
  }

  /* Дата в карточке: время для сегодняшних, «12 мар» в этом году, иначе дд.мм.гг. */
  function shortDate(ms) {
    if (!ms) return '';
    var dt = new Date(ms), now = new Date();
    var loc = NC.i18n && NC.i18n.lang === 'en' ? 'en-GB' : 'ru-RU';
    if (dt.toDateString() === now.toDateString()) {
      return dt.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' });
    }
    if (dt.getFullYear() === now.getFullYear()) {
      return dt.toLocaleDateString(loc, { day: 'numeric', month: 'short' }).replace('.', '');
    }
    return dt.toLocaleDateString(loc, { day: '2-digit', month: '2-digit', year: '2-digit' });
  }

  function renderList() {
    var box = $('note-cards');
    box.innerHTML = '';
    var list = currentList();
    $('notes-empty').classList.toggle('hidden', list.length > 0);
    list.forEach(function (n) {
      var el = document.createElement('div');
      el.className = 'note-card' + (state.openId === n.id ? ' active' : '') + (n.pinned ? ' pinned' : '');
      el.setAttribute('data-id', n.id);
      var t = document.createElement('div');
      t.className = 't';
      var tt = document.createElement('span');
      tt.className = 'tt';
      var d = document.createElement('span');
      d.className = 'd';
      d.textContent = shortDate(n.ts || n.created);
      /* Запросы №26/№31: в карточке всегда есть заголовок и следующая строка.
       * Если заголовка нет, его роль играет первая строка текста (жирным),
       * а превью — строки после неё. */
      var hasTitle = !!(n.title && n.title.trim());
      var fallback = firstLine(n.body).slice(0, 60) || '(без заголовка)';
      tt.textContent = hasTitle ? n.title : fallback;
      t.appendChild(tt); t.appendChild(d);
      var x = document.createElement('div');
      x.className = 'x';
      x.textContent = hasTitle ? previewLine(n.body, n.title) : textAfterFirstLine(n.body);
      el.appendChild(t); el.appendChild(x);
      if (n.tags && n.tags.length) {
        var tg = document.createElement('div');
        tg.className = 'tags';
        n.tags.forEach(function (tag) {
          var c = document.createElement('span');
          c.className = 'chip'; c.textContent = tag;
          tg.appendChild(c);
        });
        el.appendChild(tg);
      }
      el.onclick = function () {
        if (Date.now() < suppressClickAt) return;
        if (state.folder === '__trash__') { trashActions(n); return; }
        if (state.folder === '__archive__') { archiveActions(n); return; }
        state.openId = n.id;
        document.body.classList.add('editing');
        renderEditor();
        renderList();
      };
      box.appendChild(el);
    });
  }

  /* превью: текст заметки одной строкой; первая строка, повторяющая
   * заголовок (например «# Заголовок»), пропускается */
  function previewLine(body, title) {
    var lines = String(body || '').split(/\r?\n/).map(plain).filter(Boolean);
    if (title && lines.length && lines[0].toLowerCase() === String(title).trim().toLowerCase()) lines.shift();
    return lines.join(' ').slice(0, 120);
  }

  /* Текст после первой непустой строки — превью для заметки без заголовка.
   * Первая строка уже показана жирным заголовком, поэтому её пропускаем. */
  function textAfterFirstLine(body) {
    var lines = String(body || '').split(/\r?\n/);
    var i = 0, s = '';
    while (i < lines.length) {
      s = plain(lines[i]);
      if (s) break;
      i++;
    }
    return previewLine(lines.slice(i + 1).join('\n'));
  }

  function archiveActions(n) {
    var title = (n.title && n.title.trim()) ? n.title : (previewLine(n.body).slice(0, 60) || '(без заголовка)');
    App.modal({
      title: 'Архив: ' + title,
      body: '<p class="muted">Заметка в архиве — не показывается в общем списке, но сохранена в хранилище.</p>',
      actions: [
        { label: 'Закрыть' },
        {
          label: 'Вернуть из архива', primary: true, onClick: function () {
            App.store.unarchiveNote(n.id); App.save(true);
            App.logAction('Заметка возвращена из архива');
            App.toast('Заметка возвращена', 'ok');
          }
        },
        {
          label: 'В корзину', danger: true, onClick: function () {
            App.store.unarchiveNote(n.id);
            App.store.deleteNote(n.id); App.save(true);
            App.logAction('Заметка перемещена из архива в корзину');
          }
        }
      ]
    });
  }

  /* Открыть архив (длинный свайп сверху вниз) */
  function openArchive() {
    state.folder = '__archive__'; state.tag = null; state.openId = null;
    document.body.classList.remove('editing');
    if (App.view !== 'notes') App.navigate('notes');
    App.renderView(true);
    App.toast('Архив заметок');
  }
  App.openArchive = openArchive;

  function trashActions(n) {
    App.modal({
      title: n.title || '(без заголовка)',
      body: '<p class="muted">Заметка в корзине.</p>',
      actions: [
        { label: 'Закрыть' },
        {
          label: 'Восстановить', primary: true, onClick: function () {
            App.store.restoreNote(n.id); App.save(true);
            App.logAction('Заметка восстановлена из корзины');
          }
        },
        {
          label: 'Удалить навсегда', danger: true, onClick: function () {
            App.confirm('Удалить навсегда?', 'Запись будет уничтожена безвозвратно.', true).then(function (ok) {
              if (ok) {
                App.store.purgeNote(n.id); App.save(true);
                App.logAction('Заметка удалена навсегда');
              }
            });
          }
        }
      ]
    });
  }

  /* ============ редактор ============ */
  /* Счётчик символов текста заметки (без заголовка), обновляется на лету. */
  function updateChars(value) {
    var el = $('note-chars');
    if (el) el.textContent = String(U.charCount(value));
  }

  function renderMeta(n, body) {
    var meta = $('note-meta');
    if (!meta) return;
    meta.replaceChildren();
    var main = document.createElement('span');
    main.textContent = 'Изменено: ' + new Date(n.ts || n.created).toLocaleString(NC.i18n && NC.i18n.lang === 'en' ? 'en-GB' : 'ru-RU') +
      (n.conf ? ' · копия при конфликте' : '');
    var chars = document.createElement('span');
    chars.className = 'note-chars';
    var lab = document.createElement('span');
    lab.textContent = 'Символов: ';
    var num = document.createElement('span');
    num.id = 'note-chars';
    num.textContent = String(U.charCount(body));
    chars.appendChild(lab);
    chars.appendChild(num);
    meta.appendChild(main);
    meta.appendChild(document.createTextNode(' · '));
    meta.appendChild(chars);
  }

  function renderEditor() {
    var has = state.openId && App.store.getNote(state.openId);
    $('editor-empty').classList.toggle('hidden', !!has);
    $('editor').classList.toggle('hidden', !has);
    if (!has) return;
    /* Несохранённые правки редактора (таймер автосохранения ещё не сработал):
     * store мог прислать change из-за записи в журнал (например, «Автоматический
     * резервный экспорт…» сразу после входа или «Форматирование…») — перерисовка
     * не должна затирать набранный текст. Фиксируем правки до чтения полей. */
    if (state.saveTimer) {
      clearTimeout(state.saveTimer);
      state.saveTimer = null;
      commit(true);
    }
    var n = App.store.getNote(state.openId);
    /* старые заметки: авто-токен `![имя · mime](nc-att:ID)` → компактный
     * `![](nc-att:ID)` (имя и mime уже в att); пользовательские alt не трогаем */
    var normBody = normalizeImageBody(n);
    if (normBody !== String(n.body || '')) {
      App.store.updateNote(state.openId, { body: normBody });
      n = App.store.getNote(state.openId) || n;
    }
    if ($('note-title').value !== n.title && document.activeElement !== $('note-title')) $('note-title').value = n.title || '';
    if (document.activeElement !== $('note-body')) $('note-body').value = n.body || '';
    if ($('note-tags') && document.activeElement !== $('note-tags')) $('note-tags').value = (n.tags || []).join(', ');
    $('note-pin').classList.toggle('primary', !!n.pinned);
    renderMeta(n, n.body || '');
    $('note-md').classList.toggle('hidden', !state.preview);
    $('note-body').classList.toggle('hidden', state.preview);
    if ($('note-edit')) $('note-edit').classList.toggle('hidden', state.preview);
    /* в предпросмотре тулбар форматирования не нужен */
    $('note-fmt').classList.toggle('hidden', state.preview);
    if (state.preview) $('note-md').innerHTML = NC.md.render(n.body || '', n.att);
    renderImageOverlay();
  }

  /* Перенести заметку в папку (folder '' — «Без папки»): несохранённый
   * текст редактора фиксируется в ту же заметку, затем меняется folder. */
  function applyNoteFolder(id, folder) {
    if (!App.store || !id) return;
    var n = App.store.getNote(id);
    if (!n) return;
    var before = n.folder || '';
    var next = folder || '';
    if (before === next) return;
    if (state.openId === id) {
      if (state.saveTimer) { clearTimeout(state.saveTimer); state.saveTimer = null; }
      state.saveId = id;
      commit(true);
      if (!App.store.getNote(id)) return;
    }
    App.store.updateNote(id, { folder: next });
    App.save(true);
    App.logAction('Папка заметки изменена');
    App.toast(next ? ('Заметка перемещена в папку «' + next + '»') : 'Заметка перемещена в «Без папки»', 'ok');
  }

  /* Окно «Переместить в папку» из кнопки в шапке редактора: «Без папки»,
   * пользовательские папки и «Новая папка…». Текущая папка отмечена. */
  function openMoveFolderPicker(id) {
    if (!App.store || !id) return;
    var n = App.store.getNote(id);
    if (!n) return;
    var current = n.folder || '';
    var body = document.createElement('div');
    body.className = 'folder-picker';
    var list = document.createElement('div');
    list.className = 'fm-list';
    body.appendChild(list);
    var api;
    function pick(value) {
      api.close();
      applyNoteFolder(id, value);
    }
    function addRow(value, label, icon, extra) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'fm-row fm-pick' + (extra ? ' ' + extra : '') + (value === current ? ' on' : '');
      b.innerHTML = '<svg class="btn-ico"><use href="#ico-' + icon + '"/></svg><span class="fm-name"></span>' +
        (value === current ? '<svg class="btn-ico fm-check"><use href="#ico-check"/></svg>' : '');
      b.querySelector('.fm-name').textContent = label;
      /* имя папки — данные пользователя; «Без папки» и «Новая папка…» переводятся */
      if (value) b.querySelector('.fm-name').setAttribute('data-nc-notr', '');
      return b;
    }
    var none = addRow('', 'Без папки', 'tray', '');
    none.onclick = function () { pick(''); };
    list.appendChild(none);
    App.store.listFolders().forEach(function (f) {
      var b = addRow(f, f, 'folder', '');
      b.onclick = function () { pick(f); };
      list.appendChild(b);
    });
    var add = addRow(null, 'Новая папка…', 'plus', 'ghost');
    add.onclick = function () {
      api.close();
      promptNewFolder(function (name) { applyNoteFolder(id, name); });
    };
    list.appendChild(add);
    api = App.modal({
      title: 'Переместить в папку',
      body: body,
      actions: [{ label: 'Отмена' }]
    });
  }

  function scheduleSave() {
    if (state.saveTimer) clearTimeout(state.saveTimer);
    state.saveId = state.openId;
    state.saveTimer = setTimeout(function () {
      state.saveTimer = null;
      commit(true);
    }, 600);
  }

  /* сохранить поля редактора в хранилище (silent — не перерисовывать активное поле).
   * Адресат — state.saveId: если пользователь успел переключить заметку до
   * срабатывания таймера, несохранённые правки уходят в прежнюю заметку,
   * а не затирают только что открытую. */
  function commit(silent) {
    var id = state.saveId || state.openId;
    if (!id || !App.store) return; /* после блокировки store=null, а blur успевает сработать */
    var n = App.store.getNote(id);
    if (!n) { state.saveId = null; return; }
    var tagsEl = $('note-tags');
    var tags = tagsEl ? tagsEl.value.split(',').map(function (s) { return s.trim(); }).filter(Boolean) : (n.tags || []);
    var patch = {
      title: $('note-title').value,
      body: $('note-body').value,
      tags: tags
    };
    var changed = patch.title !== (n.title || '') || patch.body !== (n.body || '') ||
      JSON.stringify(patch.tags) !== JSON.stringify(n.tags || []);
    state.saveId = null;
    if (!changed) return;
    /* прунинг осиротевших вложений: убрать из n.att ID, на которые нет ссылки nc-att:ID в теле */
    if (patch.body !== (n.body || '')) {
      var used = {};
      var re = /nc-att:([A-Za-z0-9]+)/g; var m;
      while ((m = re.exec(patch.body)) !== null) used[m[1]] = true;
      var att = n.att || {};
      Object.keys(att).forEach(function (id) { if (!used[id]) delete att[id]; });
      patch.att = att;
    }
    App.store.updateNote(id, patch);
    if (silent) { App.save(); renderList(); renderFolders(); }
  }

  /* ============ вставка фото ============
   * Картинка в textarea вставляется коротким токеном `![](nc-att:ID)`
   * (старые заметки с `![имя · mime](nc-att:ID)` нормализуются при открытии),
   * а имя, mime и само изображение (base64) сохраняются в n.att[ID] = {n, m, d}.
   * Изображение хранится в исходном виде, без уменьшения и пережатия.
   * Внешние URL не грузятся — только data: и nc-att: (без сети). */
  function pickImage() {
    $('note-img-file').value = '';
    $('note-img-file').click();
  }

  /* mime по расширению: при перетаскивании файла из Проводника он может
   * прийти с пустым type, а вложению нужен правильный mime */
  function imageMimeFromName(name) {
    var m = /\.([A-Za-z0-9]+)\s*$/.exec(String(name || ''));
    if (!m) return '';
    switch (m[1].toLowerCase()) {
      case 'png': return 'image/png';
      case 'jpg': case 'jpeg': case 'jfif': return 'image/jpeg';
      case 'gif': return 'image/gif';
      case 'webp': return 'image/webp';
      case 'bmp': return 'image/bmp';
      case 'avif': return 'image/avif';
      case 'svg': return 'image/svg+xml';
      default: return '';
    }
  }
  function isImageFile(f) {
    if (!f) return false;
    var t = String(f.type || '');
    if (/^image\//i.test(t)) return true;
    /* неизвестный тип (пустой или octet-stream) — смотрим расширение */
    if (t && t !== 'application/octet-stream') return false;
    return !!imageMimeFromName(f.name);
  }

  /* at — позиция вставки в теле (drop в точку, число); без неё — каретка /
   * выделение textarea. done(ok) — для последовательной вставки нескольких
   * файлов, брошенных за один раз. */
  function insertImageFile(file, at, done) {
    function finish(ok) { if (done) done(ok); }
    if (!state.openId || !App.store) { finish(false); return; }
    var reader = new FileReader();
    reader.onload = function () {
      var dataUrl = reader.result;
      var img = new Image();
      img.onload = function () {
        /* короткий id (6 символов base36): токен в теле `![](nc-att:ID)`
         * занимает ~140 px — ровно под компактный чип-превью, без пустоты */
        var attId = 'i' + Math.floor(Math.random() * 2176782336).toString(36);
        var finalMime = /^image\//i.test(file.type || '') ? file.type : (imageMimeFromName(file.name) || 'image/jpeg');
        var finalData = dataUrl.slice(dataUrl.indexOf(',') + 1);
        /* Сначала фиксируем несохранённый набор (таймер автосохранения):
         * иначе его commit пройдёт по старому телу и вычистит только что
         * добавленное вложение как «осиротевшее». */
        if (state.saveTimer) {
          clearTimeout(state.saveTimer);
          state.saveTimer = null;
          state.saveId = state.openId;
          commit(true);
        }
        var n = App.store.getNote(state.openId);
        if (!n) { finish(false); return; }
        while ((n.att || {})[attId]) attId = 'i' + Math.floor(Math.random() * 2176782336).toString(36);
        /* 1) плейсхолдер в тело редактора — короткий `![](nc-att:ID)`;
         * имя файла, mime и данные уже лежат в att[ID] */
        var md = '![](nc-att:' + attId + ')';
        var ta = $('note-body');
        var curLen = ta.value.length;
        var st, en;
        if (typeof at === 'number' && isFinite(at)) {
          st = en = Math.max(0, Math.min(Math.floor(at), curLen));
        } else {
          st = typeof ta.selectionStart === 'number' ? ta.selectionStart : curLen;
          en = typeof ta.selectionEnd === 'number' ? ta.selectionEnd : st;
        }
        var before = ta.value.slice(0, st), after = ta.value.slice(en);
        var pre = before && !/[\n\s]$/.test(before) ? '\n' : '';
        var post = after && !/^[\n\s]/.test(after) ? '\n' : '';
        var newBody = before + pre + md + post + after;
        var caret = (before + pre + md).length;
        /* 2) тело и вложение сохраняем одним updateNote: перерисовка от
         * store-change сразу увидит и токен, и att, а чип появится в редакторе */
        var att = {};
        var oldAtt = n.att || {};
        Object.keys(oldAtt).forEach(function (k) { att[k] = oldAtt[k]; });
        att[attId] = { n: file.name || 'image', m: finalMime, d: finalData };
        ta.value = newBody;
        try { ta.selectionStart = ta.selectionEnd = caret; } catch (e) { /* ignore */ }
        state.saveId = null;
        App.store.updateNote(state.openId, { body: newBody, att: att });
        App.save();
        updateChars(newBody);
        renderList();
        App.logAction('Вставлено изображение: ' + (file.name || 'image'));
        renderEditor();
        finish(true);
      };
      img.onerror = function () { App.toast('Не удалось прочитать изображение', 'err'); finish(false); };
      img.src = dataUrl;
    };
    reader.onerror = function () { App.toast('Не удалось прочитать файл', 'err'); finish(false); };
    reader.readAsDataURL(file);
  }

  /* несколько файлов за один drop: вставляем по очереди, чтобы порядок в
   * заметке совпадал с порядком файлов; не-картинки пропускаем с тостом */
  function insertImageFiles(files, at) {
    var imgs = [], skipped = 0;
    for (var i = 0; i < files.length; i++) {
      if (isImageFile(files[i])) imgs.push(files[i]); else skipped++;
    }
    if (skipped) App.toast('Сюда можно перетащить только изображения');
    if (!imgs.length) return;
    var idx = 0;
    function next() {
      if (idx >= imgs.length) return;
      var f = imgs[idx++];
      insertImageFile(f, idx === 1 ? at : null, next);
    }
    next();
  }

  /* ============ фото в редакторе: чипы вместо сырой разметки ============
   * В textarea картинка хранится как `![имя · mime](nc-att:ID)` — так её
   * понимают предпросмотр, экспорт и синхронизация. В самом редакторе сырой
   * токен не показываем: поверх textarea лежит невидимое зеркало с тем же
   * текстом (шрифт/отступы/переносы копируются из getComputedStyle), а на
   * месте каждого токена рисуется чип-превью — миниатюра, имя файла и
   * крестик «удалить», как вложение в чате. Координаты чипов берутся из
   * Range.getClientRects() по токену в зеркале, поэтому они совпадают с
   * текстом при любом переносе строк и прокрутке. Клик по чипу открывает
   * фото, крестик удаляет его из заметки. */
  var NB_TOKEN_RE = /!\[([^\]\n]*)\]\(nc-att:([A-Za-z0-9]+)\)/g;
  var nbRaf = 0;

  /* ---------- орфография в редакторе (Windows-хост) ----------
   * Нативный spellcheck WebView2 не знает портативный словарь, поэтому у
   * #note-body он отключён, а волнистые подчёркивания рисует зеркальный слой:
   * слова с ошибкой оборачиваются в .nb-miss. Проверка — ncWin.spellCheckMany
   * (ISpellChecker только читает системные словари + data/spell-user.txt). */
  var spellCache = {};   // слово в нижнем регистре -> есть ошибка
  var spellPending = {}; // слово в нижнем регистре -> запрос уже идёт
  var spellQueue = null; // слово в нижнем регистре -> исходное написание
  var spellTimer = 0;
  var SPELL_WORD_RE = /[A-Za-zА-Яа-яЁё]+(?:[-'\u2019][A-Za-zА-Яа-яЁё]+)*/g;

  function spellOverlayOn() {
    var host = global.ncWin;
    return !!(host && typeof host.spellCheck === 'function' &&
      document.documentElement.getAttribute('spellcheck') !== 'false');
  }

  /* слова заметки вне токенов картинок; слишком короткие/длинные не проверяем */
  function spellWordsIn(body, tokenRanges) {
    var out = [];
    SPELL_WORD_RE.lastIndex = 0;
    var m;
    while ((m = SPELL_WORD_RE.exec(body))) {
      var s = m.index, e = s + m[0].length;
      if (m[0].length < 2 || m[0].length > 64) continue;
      var inTok = false;
      for (var i = 0; i < tokenRanges.length; i++) {
        if (s < tokenRanges[i].e && e > tokenRanges[i].s) { inTok = true; break; }
      }
      if (!inTok) out.push({ s: s, e: e, word: m[0] });
    }
    return out;
  }

  function queueSpellCheck(words) {
    if (!words.length) return;
    if (!spellQueue) spellQueue = {};
    var added = 0;
    for (var i = 0; i < words.length; i++) {
      var k = words[i].word.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(spellCache, k) ||
          Object.prototype.hasOwnProperty.call(spellPending, k) ||
          Object.prototype.hasOwnProperty.call(spellQueue, k)) continue;
      spellQueue[k] = words[i].word;
      added++;
    }
    if (!added || spellTimer) return;
    spellTimer = setTimeout(function () {
      spellTimer = 0;
      flushSpellQueue();
    }, 80);
  }

  function flushSpellQueue() {
    var q = spellQueue || {};
    spellQueue = null;
    var keys = Object.keys(q);
    if (!keys.length) return;
    var host = global.ncWin;
    if (!host || typeof host.spellCheck !== 'function') return;
    var i;
    for (i = 0; i < keys.length; i++) spellPending[keys[i]] = true;
    var apply = function (miss) {
      for (var j = 0; j < keys.length; j++) {
        delete spellPending[keys[j]];
        spellCache[keys[j]] = !!miss[j];
      }
      renderImageOverlay();
    };
    if (typeof host.spellCheckMany === 'function') {
      Promise.resolve().then(function () {
        return host.spellCheckMany(keys.map(function (k) { return q[k]; }));
      }).then(function (res) {
        var flags = (res && res.available && Array.isArray(res.flags)) ? res.flags : [];
        apply(keys.map(function (k, idx) { return !!flags[idx]; }));
      }, function () {
        for (var j = 0; j < keys.length; j++) delete spellPending[keys[j]];
      });
      return;
    }
    /* мок/старый хост без пакетного вызова — по одному слову */
    Promise.all(keys.map(function (k) {
      return Promise.resolve().then(function () { return host.spellCheck(q[k]); })
        .then(function (res) {
          return !!(res && res.available !== false && res.misspelled);
        }, function () { return false; });
    })).then(apply);
  }

  function nbEsc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  /* Нормализация старых токенов: `![имя · mime](nc-att:ID)`, который раньше
   * вставляло приложение (alt = имя файла без скобок + « · » + mime), заменяем
   * на компактный `![](nc-att:ID)`. Токены с другим alt (правка пользователя)
   * и битые ссылки не трогаем. */
  function normalizeImageBody(n) {
    var body = String((n && n.body) || '');
    var att = (n && n.att && typeof n.att === 'object') ? n.att : {};
    if (body.indexOf('nc-att:') < 0) return body;
    return body.replace(/!\[([^\]\n]*)\]\(nc-att:([A-Za-z0-9]+)\)/g, function (m, alt, id) {
      var a = att[id];
      if (!a || !/^image\//.test(a.m || '')) return m;
      var legacyAlt = String(a.n || '').replace(/[[\]()]/g, '') + ' · ' + a.m;
      return alt === legacyAlt ? '![](nc-att:' + id + ')' : m;
    });
  }
  function scheduleImageOverlay() {
    if (nbRaf) return;
    nbRaf = (global.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); })(function () {
      nbRaf = 0;
      renderImageOverlay();
    });
  }

  function renderImageOverlay() {
    var ta = $('note-body'), mir = $('note-mirror');
    if (!ta || !mir) return;
    var show = !!(state.openId && App.store && !state.preview && !$('editor').classList.contains('hidden'));
    var n = show ? App.store.getNote(state.openId) : null;
    if (!n) { mir.classList.add('hidden'); mir.replaceChildren(); return; }
    var att = (n.att && typeof n.att === 'object') ? n.att : {};
    var body = ta.value;
    var toks = [], tokenRanges = [], m;
    NB_TOKEN_RE.lastIndex = 0;
    while ((m = NB_TOKEN_RE.exec(body))) {
      tokenRanges.push({ s: m.index, e: m.index + m[0].length });
      var a = att[m[2]];
      if (!a || !a.d || !/^image\//.test(a.m || '')) continue;
      var alt = String(m[1] || '');
      toks.push({
        start: m.index, len: m[0].length, raw: m[0], id: m[2],
        name: String(a.n || '').trim() || alt.split(' · ')[0].trim() || 'image',
        mime: a.m, d: a.d
      });
    }
    /* подчёркивания: слова из кэша проверки; новые слова — в очередь */
    var words = spellOverlayOn() ? spellWordsIn(body, tokenRanges) : [];
    var miss = [];
    for (var wi = 0; wi < words.length; wi++) {
      if (spellCache[words[wi].word.toLowerCase()] === true) miss.push(words[wi]);
    }
    if (words.length) queueSpellCheck(words);
    if (!toks.length && !miss.length) { mir.classList.add('hidden'); mir.replaceChildren(); return; }

    var cs = global.getComputedStyle(ta);
    var ms = mir.style;
    ms.fontFamily = cs.fontFamily; ms.fontSize = cs.fontSize; ms.fontWeight = cs.fontWeight;
    ms.fontStyle = cs.fontStyle; ms.lineHeight = cs.lineHeight; ms.letterSpacing = cs.letterSpacing;
    ms.wordSpacing = cs.wordSpacing; ms.textIndent = cs.textIndent; ms.textTransform = cs.textTransform;
    ms.textAlign = cs.textAlign;
    ms.paddingTop = cs.paddingTop; ms.paddingRight = cs.paddingRight;
    ms.paddingBottom = cs.paddingBottom; ms.paddingLeft = cs.paddingLeft;
    ms.left = (parseFloat(cs.borderLeftWidth) || 0) + 'px';
    ms.top = (parseFloat(cs.borderTopWidth) || 0) + 'px';
    ms.width = ta.clientWidth + 'px';
    ms.height = ta.clientHeight + 'px';

    /* зеркало: обычный текст + токены и слова с ошибкой в тех же местах,
     * что и в textarea (события отсортированы и не пересекаются) */
    var events = [];
    for (var k = 0; k < toks.length; k++) {
      events.push({ s: toks[k].start, e: toks[k].start + toks[k].len, tok: k });
    }
    for (var mi = 0; mi < miss.length; mi++) {
      events.push({ s: miss[mi].s, e: miss[mi].e, tok: -1 });
    }
    events.sort(function (a, b) { return a.s - b.s; });
    var html = '', last = 0, ti = 0;
    for (var ei = 0; ei < events.length; ei++) {
      var ev = events[ei];
      if (ev.s < last) continue;
      html += nbEsc(body.slice(last, ev.s));
      if (ev.tok >= 0) {
        html += '<span class="nb-tok" data-i="' + ev.tok + '">' + nbEsc(toks[ev.tok].raw) + '</span>';
      } else {
        html += '<span class="nb-miss">' + nbEsc(body.slice(ev.s, ev.e)) + '</span>';
      }
      last = ev.e;
    }
    html += nbEsc(body.slice(last));
    if (/\n$/.test(body)) html += '\u200b';
    mir.classList.remove('hidden');
    mir.innerHTML = html;
    mir.scrollTop = ta.scrollTop;
    mir.scrollLeft = ta.scrollLeft || 0;
    /* фон под маской чипов = фактический цвет фона редактора (непрозрачный
     * слой вверх по дереву: --surface в Ink/M3, --panel2 в classic и т.п.) */
    var nbBg = '';
    for (var be = ta; be && be.nodeType === 1; be = be.parentElement) {
      var bg = global.getComputedStyle(be).backgroundColor || '';
      var am = /^rgba?\(([^)]+)\)$/.exec(bg);
      if (!am) continue;
      var parts = am[1].split(',');
      var alpha = parts.length > 3 ? parseFloat(parts[3]) : 1;
      if (alpha >= 0.99) { nbBg = 'rgb(' + parts[0].trim() + ',' + parts[1].trim() + ',' + parts[2].trim() + ')'; break; }
    }
    if (!nbBg) nbBg = '#1a1b20';
    var mrect = mir.getBoundingClientRect();
    var spans = mir.querySelectorAll('.nb-tok');
    for (var si = 0; si < spans.length; si++) {
      var sp = spans[si];
      var idx = parseInt(sp.getAttribute('data-i'), 10);
      var tok = toks[idx];
      var tn = sp.firstChild;
      if (!tok || !tn) continue;
      var rects = [];
      try {
        var rng = document.createRange();
        rng.setStart(tn, 0); rng.setEnd(tn, tn.nodeValue.length);
        rects = rng.getClientRects();
      } catch (e) { rects = null; }
      var frags = [];
      if (rects) for (var ri = 0; ri < rects.length; ri++) {
        if (rects[ri].width > 0.5 && rects[ri].height > 0.5) frags.push(rects[ri]);
      }
      if (!frags.length) frags = [sp.getBoundingClientRect()];
      /* имя файла — на первом фрагменте, где оно помещается (>= 96px),
       * иначе на самом широком: при переносе короткого токена на мобильном
       * миниатюра остаётся на первой строке, имя и × — на последней */
      var nameFi = 0, bestW = -1;
      for (var nf = 0; nf < frags.length; nf++) {
        if (frags[nf].width >= 96) { nameFi = nf; break; }
        if (frags[nf].width > bestW) { bestW = frags[nf].width; nameFi = nf; }
      }
      for (var fi = 0; fi < frags.length; fi++) {
        var rc = frags[fi];
        /* маска на весь фрагмент токена: прячет сырую разметку под цветом фона
         * редактора; внутри — «пилюля» чипа той же ширины. Обычно токен
         * короткий и помещается в строку целиком; если строка перенеслась,
         * каждая часть остаётся залитой пилюлей (миниатюра/имя — на первой,
         * крестик — на последней), так что пустых «дыр» в тексте нет. */
        var isFirst = fi === 0, isLast = fi === frags.length - 1;
        var chip = document.createElement('div');
        chip.className = 'nb-chip' + (isFirst ? ' nb-chip-first' : ' nb-chip-cont');
        chip.style.left = (rc.left - mrect.left + mir.scrollLeft) + 'px';
        chip.style.top = (rc.top - mrect.top + mir.scrollTop) + 'px';
        chip.style.width = Math.max(rc.width, 22) + 'px';
        chip.style.height = Math.max(rc.height, 20) + 'px';
        chip.style.background = nbBg;
        chip.setAttribute('data-att', tok.id);
        chip.setAttribute('data-i', String(ti++));
        var pill = document.createElement('span');
        pill.className = 'nb-pill';
        pill.title = 'Открыть изображение';
        if (isFirst) {
          var im = document.createElement('img');
          im.className = 'nb-chip-img';
          im.alt = '';
          im.draggable = false;
          im.src = 'data:' + tok.mime + ';base64,' + tok.d;
          pill.appendChild(im);
        }
        if (fi === nameFi) {
          var nm = document.createElement('span');
          nm.className = 'nb-chip-name';
          nm.setAttribute('data-nc-notr', '');
          nm.textContent = tok.name;
          pill.appendChild(nm);
        }
        if (isLast) {
          var xb = document.createElement('button');
          xb.type = 'button';
          xb.className = 'nb-chip-x';
          xb.title = 'Удалить изображение';
          xb.setAttribute('aria-label', 'Удалить изображение');
          xb.innerHTML = '<svg class="btn-ico"><use href="#ico-close"/></svg>';
          pill.appendChild(xb);
        }
        (function (tk) {
          pill.addEventListener('mousedown', function (e) { e.preventDefault(); });
          /* чип — не источник перетаскивания: иначе картинка «уезжает»
           * из заметки вместе с токеном (баг из видео) */
          pill.addEventListener('dragstart', function (e) { e.preventDefault(); });
          pill.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            if (e.target && e.target.closest && e.target.closest('.nb-chip-x')) removeImageToken(tk);
            else openImagePreview(tk);
          });
        })(tok);
        chip.appendChild(pill);
        mir.appendChild(chip);
      }
    }
  }

  function removeImageToken(tok) {
    var ta = $('note-body');
    if (!ta || !tok) return;
    var v = ta.value, s = tok.start, e = s + tok.len;
    if (s < 0 || e > v.length || v.slice(s, e) !== tok.raw) { renderImageOverlay(); return; }
    var before = v.slice(0, s), after = v.slice(e), from = s, to = e;
    /* токен отдельной строкой — убираем и лишний перевод строки */
    if (before.slice(-1) === '\n' && after.charAt(0) === '\n') from = s - 1;
    else if (!before && after.charAt(0) === '\n') to = e + 1;
    else if (!after && before.slice(-1) === '\n') from = s - 1;
    ta.value = v.slice(0, from) + v.slice(to);
    try { ta.selectionStart = ta.selectionEnd = from; } catch (err) { /* ignore */ }
    updateChars(ta.value);
    commit(true);
    App.logAction('Удалено изображение');
    renderImageOverlay();
  }

  function openImagePreview(tok) {
    var body = document.createElement('div');
    body.className = 'nb-view';
    var im = document.createElement('img');
    im.alt = '';
    im.src = 'data:' + tok.mime + ';base64,' + tok.d;
    body.appendChild(im);
    var cap = document.createElement('div');
    cap.className = 'muted small nb-view-name';
    cap.setAttribute('data-nc-notr', '');
    cap.textContent = tok.name;
    body.appendChild(cap);
    App.modal({ title: 'Изображение', body: body, wide: true, actions: [{ label: 'Закрыть' }] });
  }

  /* ============ действия ============ */
  function newNote() {
    var n = App.store.createNote({
      title: '',
      body: '',
      folder: activeFolder(),
      tags: state.tag ? [state.tag] : []
    });
    App.save(true);
    state.openId = n.id;
    document.body.classList.add('editing');
    renderList(); renderEditor();
    $('note-title').focus();
    App.logAction('Создана заметка');
  }

  /* В корзину без подтверждения: действие обратимо, поэтому вместо вопроса
   * «вы уверены?» — тост с «Отменить» на несколько секунд. */
  function deleteNote() {
    if (!state.openId) return;
    commit(false);
    var id = state.openId;
    App.store.deleteNote(id);
    App.save(true);
    state.openId = null;
    document.body.classList.remove('editing');
    renderList(); renderEditor(); renderFolders();
    App.logAction('Заметка перемещена в корзину');
    App.toast('Заметка в корзине', null, { label: 'Отменить', onClick: function () {
      if (!App.store) return;
      App.store.restoreNote(id);
      App.save(true);
      openNote(id);
    } });
  }

  function openNote(id) {
    state.openId = id;
    document.body.classList.add('editing');
    renderList(); renderEditor(); renderFolders();
  }

  function closeEditor() {
    commit(false);
    document.body.classList.remove('editing');
    state.openId = null;
    renderList(); renderEditor();
  }

  function archiveCurrent() {
    if (!state.openId || !App.store) return;
    commit(false);
    var id = state.openId;
    App.store.archiveNote(id);
    App.save(true);
    document.body.classList.remove('editing');
    state.openId = null;
    renderList(); renderEditor(); renderFolders();
    App.logAction('Заметка перемещена в архив');
    App.toast('Заметка в архиве', null, { label: 'Отменить', onClick: function () {
      if (!App.store) return;
      App.store.unarchiveNote(id);
      App.save(true);
      openNote(id);
    } });
  }

  /* ============ регистрация ============ */
  NC.ui.register('notes', {
    render: function () {
      if (!App.store) return;
      renderFolders();
      renderList();
      renderEditor();
    },
    onUnlock: function () {
      state.folder = undefined; state.tag = null; state.q = '';
      state.openId = null; state.preview = false;
      state.saveId = null; state.saveTimer = null;
      document.body.classList.remove('editing');
    },
    handleBack: function () { /* «Назад» из заметки → к списку */
      if (document.body.classList.contains('editing') || state.openId) {
        closeEditor();
        return true;
      }
      if (state.folder === '__archive__' || state.folder === '__trash__' || state.tag) {
        state.folder = undefined; state.tag = null;
        App.renderView();
        return true;
      }
      return false;
    }
  });

  /* ============ импорт заметок из TXT / Markdown / DOCX ============ */
  /* Окно пароля для запароленного DOCX («Зашифровать паролем» в Word).
   * Возвращает Promise<string|null>: пароль или null при отмене. */
  function askNotePassword(file, isRetry) {
    return new Promise(function (resolve) {
      var settled = false;
      function done(v) { if (settled) return; settled = true; resolve(v); }
      var body = document.createElement('div');
      var nameEl = document.createElement('p');
      nameEl.className = 'muted small';
      var nm = document.createElement('b');
      nm.setAttribute('data-nc-notr', '');
      nm.textContent = (file && file.name) || '';
      nameEl.appendChild(nm);
      body.appendChild(nameEl);
      var why = document.createElement('p');
      why.className = 'muted small';
      why.textContent = 'Файл Word защищён паролем. Введите пароль, чтобы расшифровать его и импортировать заметку.';
      body.appendChild(why);
      var label = document.createElement('label');
      label.appendChild(document.createTextNode('Пароль файла '));
      var inp = document.createElement('input');
      inp.type = 'password';
      inp.id = 'ni-imp-pw';
      inp.setAttribute('autocomplete', 'off');
      inp.setAttribute('spellcheck', 'false');
      inp.setAttribute('autocapitalize', 'off');
      inp.setAttribute('autocorrect', 'off');
      label.appendChild(inp);
      body.appendChild(label);
      var err = document.createElement('div');
      err.className = 'err' + (isRetry ? '' : ' hidden');
      err.id = 'ni-imp-err';
      err.setAttribute('role', 'alert');
      if (isRetry) err.textContent = 'Неверный пароль файла. Попробуйте ещё раз.';
      body.appendChild(err);
      var m = App.modal({
        title: 'Пароль файла Word',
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

  function notePasswordPrompt(file, isRetry) {
    return askNotePassword(file, isRetry).then(function (pw) {
      if (pw) App.toast('Расшифровываем документ…');
      return pw;
    });
  }

  function importSelectedFiles(fileList) {
    if (!App.store || !fileList || !fileList.length) return;
    if (!NC.noteImport) return;
    var targetFolder = (state.folder === undefined || state.folder === '__trash__' || state.folder === '__archive__')
      ? '' : state.folder;
    NC.noteImport.importFiles(fileList, { folder: targetFolder, getPassword: notePasswordPrompt }).then(function (res) {
      if (!App.store) return;
      if (res.notes.length) {
        App.save(true);
        if (res.notes.length === 1) {
          state.openId = res.notes[0].id;
          document.body.classList.add('editing');
        }
        renderFolders();
        renderList();
        renderEditor();
        App.logAction('Импорт заметок: ' + res.notes.length);
        App.toast(res.notes.length === 1 ? 'Импортирована заметка'
          : ('Импортировано заметок: ' + res.notes.length), 'ok');
      }
      res.errors.forEach(function (er) {
        var msg = NC.noteImport.errorText(er.code);
        if (NC.i18n && NC.i18n.lang === 'en' && typeof NC.i18n.t === 'function') msg = NC.i18n.t(msg);
        App.toast((er.name ? er.name + ': ' : '') + msg, 'err');
      });
    });
  }
  App.importNoteFiles = importSelectedFiles;
  App.insertImageFiles = insertImageFiles;
  App.isImageFile = isImageFile;

  /* ============ новая заметка из перетащенных изображений ============ */
  /* Изображение, брошенное не в открытую заметку (в список заметок или в
   * любой другой раздел), не теряется: создаём новую заметку с ним. Файл
   * читается и проверяется как картинка до создания записи — битый файл
   * хранилище не меняет. Возвращает Promise<заметка|null>. */
  function readImageForNote(file) {
    return new Promise(function (resolve) {
      var reader = new FileReader();
      reader.onload = function () {
        var dataUrl = String(reader.result || '');
        var img = new Image();
        img.onload = function () {
          var mime = /^image\//i.test(file.type || '') ? file.type : (imageMimeFromName(file.name) || 'image/jpeg');
          resolve({ n: file.name || 'image', m: mime, d: dataUrl.slice(dataUrl.indexOf(',') + 1) });
        };
        img.onerror = function () { App.toast('Не удалось прочитать изображение', 'err'); resolve(null); };
        img.src = dataUrl;
      };
      reader.onerror = function () { App.toast('Не удалось прочитать файл', 'err'); resolve(null); };
      reader.readAsDataURL(file);
    });
  }

  function noteTitleFromFile(name) {
    return String(name || '').replace(/\.[^.]+$/, '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
  }

  function createNoteWithImages(files) {
    var list = Array.prototype.slice.call(files || []);
    var idx = 0, att = {}, tokens = [], first = null;
    function next() {
      if (idx >= list.length) return Promise.resolve(null);
      var f = list[idx++];
      return readImageForNote(f).then(function (a) {
        if (a) {
          var attId = 'i' + Math.floor(Math.random() * 2176782336).toString(36);
          while (att[attId]) attId = 'i' + Math.floor(Math.random() * 2176782336).toString(36);
          att[attId] = a;
          tokens.push('![](nc-att:' + attId + ')');
          if (!first) first = a;
        }
        return next();
      });
    }
    return next().then(function () {
      if (!App.store || !tokens.length) return null;
      /* несохранённые правки открытой заметки — в хранилище до смены openId */
      if (state.openId) {
        if (state.saveTimer) { clearTimeout(state.saveTimer); state.saveTimer = null; }
        commit(true);
      }
      var n = App.store.createNote({
        title: noteTitleFromFile(first.n),
        body: tokens.join('\n'),
        folder: activeFolder()
      });
      App.store.updateNote(n.id, { att: att });
      App.save(true);
      state.openId = n.id;
      if (App.navigate && App.view !== 'notes') App.navigate('notes');
      document.body.classList.add('editing');
      renderFolders(); renderList(); renderEditor();
      App.logAction('Создана заметка с изображением: ' + first.n);
      return App.store.getNote(n.id) || n;
    });
  }
  App.createNoteWithImages = createNoteWithImages;

  /* ============ перемещение карточек заметок (drag & drop) ============
   * Android (сетка) и Windows (список): долгое нажатие пальцем (≈420 мс)
   * или перетаскивание мышью поднимает карточку; остальные карточки
   * перестраиваются на лету; порядок сохраняется в профиле (notesOrder,
   * синхронизируется). Если под карточкой оказывается папка (колонка папок
   * или чип на узком экране), она подсвечивается, и отпускание переносит
   * заметку в эту папку. В корзине, архиве и при активном поиске
   * перетаскивание выключено. */
  function initCardDrag() {
    var box = $('note-cards');
    if (!box) return;
    var drag = { pending: false, active: false, card: null, id: '', pointerId: null, timer: null,
                 x: 0, y: 0, x0: 0, y0: 0, before: '', over: null };

    function canReorder() {
      if (!App.store) return false;
      if (state.folder === '__trash__' || state.folder === '__archive__') return false;
      if (state.q) return false;
      return true;
    }
    function domOrder() {
      return Array.prototype.map.call(box.querySelectorAll('.note-card'), function (c) {
        return c.getAttribute('data-id') || '';
      }).filter(Boolean).join(',');
    }
    function clearPending() {
      if (drag.timer) { clearTimeout(drag.timer); drag.timer = null; }
      drag.pending = false;
      drag.active = false;
      drag.card = null;
      drag.id = '';
      drag.pointerId = null;
    }
    /* после перерисовки списка (например, сохранение текста по blur)
     * карточка под пальцем могла быть пересоздана — берём актуальную */
    function liveCard() {
      var cards = box.querySelectorAll('.note-card');
      for (var i = 0; i < cards.length; i++) {
        if (cards[i].getAttribute('data-id') === drag.id) return cards[i];
      }
      return null;
    }
    function setOver(target) {
      if (drag.over === target) return;
      if (drag.over) drag.over.classList.remove('drop-target');
      drag.over = target || null;
      if (drag.over) drag.over.classList.add('drop-target');
    }
    /* под указателем: зона папок (колонка или чипы) и конкретная папка-цель.
     * Цель — только существующая пользовательская папка, не текущая папка
     * заметки; «Все заметки», теги, архив и корзина целями не являются. */
    function folderZoneAt(x, y) {
      var el = document.elementFromPoint(x, y);
      if (!el || !el.closest) return null;
      var zone = el.closest('.notes-folders, .chip-row');
      if (!zone) return null;
      var t = el.closest('.folder-item[data-folder], .chip-btn[data-folder]');
      var name = t ? (t.getAttribute('data-folder') || '') : '';
      var n = (t && App.store && drag.id) ? App.store.getNote(drag.id) : null;
      if (!n || !name || (n.folder || '') === name || App.store.listFolders().indexOf(name) < 0) t = null;
      return { zone: zone, target: t };
    }
    function begin() {
      if (!drag.pending || drag.active) return;
      if (drag.timer) { clearTimeout(drag.timer); drag.timer = null; }
      if (!drag.card || !box.contains(drag.card)) {
        drag.card = liveCard();
        if (!drag.card) { clearPending(); return; }
      }
      drag.active = true;
      drag.before = domOrder();
      drag.card.classList.add('dragging');
      document.body.classList.add('nc-dragging');
      try { drag.card.setPointerCapture(drag.pointerId); } catch (err) { /* ignore */ }
    }
    function scrollParent(el) {
      var p = el && el.parentNode;
      while (p && p.nodeType === 1) {
        if (p === document.body || p === document.documentElement) return null;
        if (/(auto|scroll)/.test(getComputedStyle(p).overflowY || '')) return p;
        p = p.parentNode;
      }
      return null;
    }
    /* прокрутка зоны папок у краёв: ряд чипов — по горизонтали, колонка — по вертикали */
    function nudgeZone(zone, x, y) {
      var r = zone.getBoundingClientRect();
      if (zone.scrollWidth > zone.clientWidth + 1) {
        if (x < r.left + 28) zone.scrollLeft -= 14;
        else if (x > r.right - 28) zone.scrollLeft += 14;
      }
      var p = scrollParent(zone);
      if (p) {
        var pr = p.getBoundingClientRect();
        if (y < pr.top + 40) p.scrollTop -= 14;
        else if (y > pr.bottom - 40) p.scrollTop += 14;
      }
    }
    function moveTo(x, y) {
      var card = drag.card;
      if (!card) return;
      var fz = folderZoneAt(x, y);
      setOver(fz ? fz.target : null);
      if (fz) {
        /* над папками список не перестраиваем: только прокручиваем зону папок */
        nudgeZone(fz.zone, x, y);
        return;
      }
      var sc = scrollParent(box);
      if (sc) {
        var sr = sc.getBoundingClientRect();
        if (y < sr.top + 46) sc.scrollTop -= 14;
        else if (y > sr.bottom - 46) sc.scrollTop += 14;
      }
      var el = document.elementFromPoint(x, y);
      var tgt = el && el.closest ? el.closest('.note-card') : null;
      if (tgt && (tgt === card || tgt.parentNode !== box)) tgt = null;
      if (tgt) {
        var r = tgt.getBoundingClientRect();
        var band = Math.min(14, r.height * 0.25);
        var midY = r.top + r.height / 2;
        var after;
        if (y > midY + band) after = true;
        else if (y < midY - band) after = false;
        else after = x > r.left + r.width / 2;
        var ref = after ? tgt.nextSibling : tgt;
        if (ref === card) return;
        if (ref === null) {
          if (box.lastElementChild !== card) box.appendChild(card);
        } else if (card.nextSibling !== ref) {
          box.insertBefore(card, ref);
        }
      } else if (el === box || (el && el.parentNode === box)) {
        /* пустое место контейнера: выше первой или ниже последней карточки */
        var first = box.firstElementChild, last = box.lastElementChild;
        if (!first || first === card) return;
        var fr = first.getBoundingClientRect();
        if (y < fr.top) {
          if (card !== first) box.insertBefore(card, first);
          return;
        }
        if (last && last !== card) {
          var lr = last.getBoundingClientRect();
          if (y > lr.bottom && box.lastElementChild !== card) box.appendChild(card);
        }
      }
    }
    function saveOrder(afterCsv) {
      if (!App.store) return;
      var ids = afterCsv.split(',').filter(Boolean);
      /* Полный порядок активных заметок: видимые (текущий фильтр) занимают
       * те же места, где стояли, но уже в новом порядке; скрытые не двигаются. */
      var all = App.store.listNotes({});
      var vis = {};
      ids.forEach(function (id) { vis[id] = 1; });
      var queue = ids.slice();
      var out = [];
      all.forEach(function (n) {
        if (vis[n.id]) {
          var nid = queue.shift();
          if (nid) out.push(nid);
        } else out.push(n.id);
      });
      App.store.setNotesOrder(out);
      App.save(true);
      renderList();
    }
    /* commit=false — отмена жестом (pointercancel): без переноса и без нового порядка */
    function finish(commit) {
      var wasActive = drag.active;
      var card = drag.card;
      var before = drag.before;
      var target = commit ? drag.over : null;
      var id = drag.id;
      if (drag.over) drag.over.classList.remove('drop-target');
      drag.over = null;
      clearPending();
      if (card) card.classList.remove('dragging');
      document.body.classList.remove('nc-dragging');
      if (!wasActive) return;
      suppressClickAt = Date.now() + 400;
      if (target && document.contains(target) && id) {
        /* папка могла исчезнуть, пока тянули (удаление/синхронизация) */
        var folder = target.getAttribute('data-folder') || '';
        if (folder && App.store && App.store.listFolders().indexOf(folder) >= 0) {
          applyNoteFolder(id, folder);
          renderList();   /* вернуть карточки в порядок хранилища */
          return;
        }
      }
      if (!commit) { renderList(); return; }
      var after = domOrder();
      if (!after || after === before) return;
      saveOrder(after);
    }

    box.addEventListener('pointerdown', function (e) {
      if (e.button !== undefined && e.pointerType === 'mouse' && e.button !== 0) return;
      var card = e.target && e.target.closest ? e.target.closest('.note-card') : null;
      if (!card || card.parentNode !== box) return;
      if (!canReorder()) return;
      clearPending();
      if (drag.over) { drag.over.classList.remove('drop-target'); drag.over = null; }
      drag.pending = true;
      drag.card = card;
      drag.id = card.getAttribute('data-id') || '';
      drag.pointerId = e.pointerId;
      drag.x = e.clientX; drag.y = e.clientY;
      drag.x0 = e.clientX; drag.y0 = e.clientY;
      if (e.pointerType === 'touch' || e.pointerType === 'pen') {
        drag.timer = setTimeout(function () { drag.timer = null; begin(); }, 420);
      }
    });
    /* Слушаем на document: при перетаскивании на папку указатель выходит
     * за пределы списка карточек, а после перерисовки списка захват
     * указателя на карточке может слететь. */
    document.addEventListener('pointermove', function (e) {
      if (!drag.pending || e.pointerId !== drag.pointerId) return;
      drag.x = e.clientX; drag.y = e.clientY;
      if (!drag.active) {
        var dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
        var dist = Math.sqrt(dx * dx + dy * dy);
        if (dist <= 8) return;
        if (e.pointerType === 'touch' || e.pointerType === 'pen') {
          /* палец поехал раньше долгого нажатия — это прокрутка списка */
          clearPending();
          return;
        }
        begin();
        if (!drag.pending) return;
      }
      if (drag.active) {
        if (e.cancelable) e.preventDefault();
        moveTo(e.clientX, e.clientY);
      }
    });
    document.addEventListener('pointerup', function (e) {
      if (!drag.pending || e.pointerId !== drag.pointerId) return;
      if (drag.active) finish(true); else clearPending();
    });
    document.addEventListener('pointercancel', function (e) {
      if (!drag.pending || e.pointerId !== drag.pointerId) return;
      if (drag.active) finish(false); else clearPending();
    });
    /* во время перетаскивания палец не должен прокручивать список */
    document.addEventListener('touchmove', function (e) {
      if (drag.active && e.cancelable) e.preventDefault();
    }, { passive: false });
    box.addEventListener('contextmenu', function (e) {
      if (e.target && e.target.closest && e.target.closest('.note-card')) e.preventDefault();
    });
  }

  function init() {
    /* Windows-хост: нативные подчёркивания WebView2 отключены у текста
     * заметки (они не знают портативный словарь); рисуем свои в зеркале. */
    var nbTa = $('note-body');
    if (nbTa && global.ncWin && typeof global.ncWin.spellCheck === 'function') {
      nbTa.setAttribute('spellcheck', 'false');
    }
    global.addEventListener('nc-spell-change', function () { renderImageOverlay(); });
    $('btn-new-note').onclick = newNote;
    var newFolderBtn = $('btn-new-folder');
    if (newFolderBtn) newFolderBtn.onclick = function () { promptNewFolder(); };
    var moveBtn = $('note-move');
    if (moveBtn) moveBtn.onclick = function () { if (state.openId) openMoveFolderPicker(state.openId); };
    initCardDrag();
    var impBtn = $('btn-import-notes'), impInput = $('note-import-file');
    if (impBtn && impInput) {
      impBtn.onclick = function () { impInput.value = ''; impInput.click(); };
      impInput.addEventListener('change', function () {
        var picked = Array.prototype.slice.call(this.files || []);
        this.value = '';
        if (picked.length) importSelectedFiles(picked);
      });
    }
    $('note-del').onclick = deleteNote;
    var archBtn = $('note-arch');
    if (archBtn) archBtn.onclick = archiveCurrent;
    var archFolder = $('folder-archive');
    if (archFolder) archFolder.onclick = function () {
      state.folder = state.folder === '__archive__' ? undefined : '__archive__';
      state.tag = null; state.openId = null;
      document.body.classList.remove('editing');
      App.renderView();
    };
    $('ed-back').onclick = function () { closeEditor(); };
    $('folder-trash').onclick = function () {
      state.folder = state.folder === '__trash__' ? undefined : '__trash__';
      state.tag = null; state.openId = null;
      document.body.classList.remove('editing');
      App.renderView();
    };
    $('notes-search').oninput = function () {
      state.q = this.value.trim();
      renderList();
    };
    /* Enter в поиске открывает первую найденную заметку */
    $('notes-search').onkeydown = function (e) {
      if (e.key !== 'Enter' || e.defaultPrevented) return;
      var first = $('note-cards').querySelector('.note-card');
      if (first) { e.preventDefault(); first.click(); }
    };
    /* Enter в заголовке — переход к тексту (в <textarea> Enter остаётся переводом строки) */
    $('note-title').onkeydown = function (e) {
      if (e.key === 'Enter' && !e.defaultPrevented) { e.preventDefault(); $('note-body').focus(); }
    };
    ['note-title', 'note-body', 'note-tags'].forEach(function (id) {
      if (!$(id)) return; /* поле тегов убрано из UI (просьба пользователя) */
      $(id).addEventListener('input', function () {
        scheduleSave();
        if (id === 'note-body') {
          updateChars(this.value);
          renderImageOverlay();
          if (state.preview) {
            var nn = state.openId && App.store ? App.store.getNote(state.openId) : null;
            $('note-md').innerHTML = NC.md.render($('note-body').value, nn && nn.att);
          }
        }
      });
      $(id).addEventListener('blur', function () { commit(false); });
    });
    /* чипы фотографий в редакторе: прокрутка и смена размеров поля/окна */
    $('note-body').addEventListener('scroll', function () {
      var mir = $('note-mirror');
      if (mir) { mir.scrollTop = this.scrollTop; mir.scrollLeft = this.scrollLeft || 0; }
    });
    global.addEventListener('resize', scheduleImageOverlay);
    if (global.ResizeObserver) {
      try { new global.ResizeObserver(function () { scheduleImageOverlay(); }).observe($('note-body')); } catch (e) { /* ignore */ }
    }
    if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
      document.fonts.ready.then(scheduleImageOverlay, function () { /* ignore */ });
    }
    $('note-pin').onclick = function () {
      if (!state.openId) return;
      var n = App.store.getNote(state.openId);
      if (!n) return;
      App.store.updateNote(state.openId, { pinned: n.pinned ? 0 : 1 });
      App.save(true);
      renderEditor(); renderList();
    };
    $('note-preview').onclick = function () {
      state.preview = !state.preview;
      commit(false);
      renderEditor();
    };

    /* ---------- форматирование текста ----------
     * Тулбар над текстом (как в Word) + контекст-меню по правому клику
     * на выделении. Операции — NC.fmt (Markdown-маркеры), после каждой
     * диспатчится 'input' → обычное автосохранение заметки. */
    var fmtCtx = $('fmt-ctx');
    var spellCtx = $('spell-ctx');
    var spellState = null;
    var ctxToken = 0;

    function applyFmt(op) {
      if (NC.fmt.apply($('note-body'), op)) App.logAction('Форматирование: ' + op);
      else App.toast('Выделите текст для форматирования');
    }
    App.applyFmt = applyFmt;

    $('note-fmt').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button[data-fmt]') : null;
      if (b) {
        if (b.getAttribute('data-fmt') === 'image') { pickImage(); return; }
        applyFmt(b.getAttribute('data-fmt'));
      }
    });

    /* вставка выбранного файла изображения */
    $('note-img-file').addEventListener('change', function () {
      var f = this.files[0];
      if (!f) return;
      insertImageFile(f);
      this.value = '';
    });

    /* Ctrl+V с картинкой в буфере (скриншот/копия изображения) — с ПК;
     * на Android тот же путь через кнопку тулбара и системный выбор фото */
    $('note-body').addEventListener('paste', function (e) {
      var cd = e.clipboardData;
      if (!cd) return;
      var items = cd.items || [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].kind === 'file' && /^image\//i.test(items[i].type || '')) {
          var f = items[i].getAsFile();
          if (f) {
            e.preventDefault();
            insertImageFile(f);
            return;
          }
        }
      }
    });

    /* Ctrl+B / Ctrl+I / Ctrl+U в теле заметки */
    $('note-body').addEventListener('keydown', function (e) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      var k = String(e.key || '').toLowerCase();
      var op = k === 'b' ? 'bold' : k === 'i' ? 'italic' : k === 'u' ? 'underline' : null;
      if (!op) return;
      e.preventDefault();
      applyFmt(op);
    });

    function hideFmtCtx() { fmtCtx.classList.add('hidden'); }
    function hideSpellCtx() { spellCtx.classList.add('hidden'); }

    function placeCtx(menu, x, y) {
      menu.classList.remove('hidden');
      /* Android: меню прижато к низу видимой области над клавиатурой
       * (см. body.android #fmt-ctx в app.css) и прокручивается внутри —
       * координаты точки касания не используем, иначе меню уезжает под клавиатуру */
      if (document.body.classList.contains('android')) {
        menu.style.left = '';
        menu.style.top = '';
        menu.scrollTop = 0;
        return;
      }
      var w = menu.offsetWidth, h = menu.offsetHeight;
      menu.style.left = Math.max(4, Math.min(x, global.innerWidth - w - 6)) + 'px';
      menu.style.top = Math.max(4, Math.min(y, global.innerHeight - h - 6)) + 'px';
    }

    function showFmtCtx(x, y) {
      var ta = $('note-body');
      var sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
      $('fmt-ctx-title').textContent = sel.length > 40 ? sel.slice(0, 40) + '…' : sel;
      hideSpellCtx();
      placeCtx(fmtCtx, x, y);
    }

    /* ---------- орфография: слово под курсором и меню слова (Windows) ---------- */
    function isWordLetter(ch) { return !!ch && /[A-Za-zА-Яа-яЁё]/.test(ch); }
    function isWordJoiner(ch) { return ch === '-' || ch === '\u2019' || ch === "'"; }

    function wordRangeAt(text, pos) {
      if (!text) return null;
      var i = pos;
      if (i < 0) i = 0;
      if (i >= text.length) i = text.length - 1;
      if (!isWordLetter(text.charAt(i))) {
        if (i > 0 && isWordLetter(text.charAt(i - 1))) i--;
        else return null;
      }
      var s = i, e = i + 1;
      while (s > 0) {
        if (isWordLetter(text.charAt(s - 1))) { s--; continue; }
        if (isWordJoiner(text.charAt(s - 1)) && s >= 2 && isWordLetter(text.charAt(s - 2))) { s--; continue; }
        break;
      }
      while (e < text.length) {
        if (isWordLetter(text.charAt(e))) { e++; continue; }
        if (isWordJoiner(text.charAt(e)) && e + 1 < text.length && isWordLetter(text.charAt(e + 1))) { e++; continue; }
        break;
      }
      return { s: s, e: e, word: text.slice(s, e) };
    }

    function singleWordRange(text, s, e) {
      if (s >= e || !isWordLetter(text.charAt(s))) return null;
      var r = wordRangeAt(text, s);
      return r && r.s === s && r.e === e ? r : null;
    }

    function caretOffsetAtPoint(ta, x, y) {
      try {
        if (document.caretPositionFromPoint) {
          var cp = document.caretPositionFromPoint(x, y);
          if (cp && cp.offsetNode === ta) return cp.offset;
        } else if (document.caretRangeFromPoint) {
          var cr = document.caretRangeFromPoint(x, y);
          if (cr && cr.startContainer === ta) return cr.startOffset;
        }
      } catch (err) { /* ignore */ }
      return null;
    }

    /* Точка (x, y) действительно над текстом поля, а не в пустом месте:
     * caretPositionFromPoint в пустоте тоже отдаёт ближайший offset, поэтому
     * сверяем точку со строками невидимого зеркала textarea (тот же шрифт,
     * padding, ширина и перенос; как в renderImageOverlay). */
    function pointInText(ta, x, y) {
      var text = ta.value;
      if (!text || !ta.parentElement) return false;
      var cs = global.getComputedStyle(ta);
      var lineH = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 15) * 1.3;
      var mir = document.createElement('div');
      var ms = mir.style;
      ms.position = 'absolute';
      ms.visibility = 'hidden';
      ms.pointerEvents = 'none';
      ms.left = (parseFloat(cs.borderLeftWidth) || 0) + 'px';
      ms.top = (parseFloat(cs.borderTopWidth) || 0) + 'px';
      ms.boxSizing = 'border-box';
      ms.width = ta.clientWidth + 'px';
      ms.height = ta.clientHeight + 'px';
      ms.overflow = 'hidden';
      ms.margin = '0';
      ms.border = '0';
      ms.background = 'transparent';
      ms.color = 'transparent';
      ms.whiteSpace = 'pre-wrap';
      ms.overflowWrap = cs.overflowWrap || 'break-word';
      ms.wordBreak = cs.wordBreak || 'normal';
      ms.direction = cs.direction;
      ms.textAlign = cs.textAlign;
      ms.textIndent = cs.textIndent;
      ms.textTransform = cs.textTransform;
      ms.letterSpacing = cs.letterSpacing;
      ms.wordSpacing = cs.wordSpacing;
      ms.fontFamily = cs.fontFamily;
      ms.fontSize = cs.fontSize;
      ms.fontWeight = cs.fontWeight;
      ms.fontStyle = cs.fontStyle;
      ms.fontVariant = cs.fontVariant;
      ms.lineHeight = cs.lineHeight;
      ms.tabSize = cs.tabSize;
      ms.paddingTop = cs.paddingTop;
      ms.paddingRight = cs.paddingRight;
      ms.paddingBottom = cs.paddingBottom;
      ms.paddingLeft = cs.paddingLeft;
      var rects = null;
      try {
        ta.parentElement.appendChild(mir);
        mir.textContent = text;
        mir.scrollTop = ta.scrollTop;
        var rng = document.createRange();
        rng.selectNodeContents(mir);
        rects = rng.getClientRects();
      } catch (err) {
        rects = null;
      }
      var inside = false;
      if (rects) {
        for (var i = 0; i < rects.length; i++) {
          var r = rects[i];
          if (r.width < 0.5 && r.height < 0.5) continue;
          var slack = Math.max(0, lineH - r.height) / 2 + 2;
          if (x >= r.left - 2 && x <= r.right + 3 &&
              y >= r.top - slack && y <= r.bottom + slack) { inside = true; break; }
        }
      }
      if (mir.parentNode) mir.parentNode.removeChild(mir);
      return inside;
    }

    function mkSpellBtn(label, act, noTranslate) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      if (act) b.setAttribute('data-sact', act);
      var span = document.createElement('span');
      span.textContent = label;
      b.appendChild(span);
      if (noTranslate) b.setAttribute('data-nc-notr', '');
      return b;
    }

    function showSpellMenu(x, y, word, s, e, sugs) {
      spellState = { word: word, s: s, e: e };
      var title = $('spell-ctx-title');
      title.textContent = word;
      title.classList.remove('hidden');
      var list = $('spell-ctx-items');
      list.innerHTML = '';
      (sugs || []).slice(0, 5).forEach(function (sg) {
        if (sg) list.appendChild(mkSpellBtn(String(sg), 'sug', true));
      });
      $('spell-ctx-sep').classList.toggle('hidden', !list.childNodes.length);
      $('spell-ctx-add').classList.remove('hidden');
      hideFmtCtx();
      placeCtx(spellCtx, x, y);
    }

    function showEditMenu(x, y) {
      var ta = $('note-body');
      spellState = null;
      var title = $('spell-ctx-title');
      title.classList.add('hidden');
      title.textContent = '';
      var list = $('spell-ctx-items');
      list.innerHTML = '';
      var hasSel = ta.selectionStart !== ta.selectionEnd;
      [['Вырезать', 'cut', !hasSel], ['Скопировать', 'copy', !hasSel],
       ['Вставить', 'paste', false], ['Выделить всё', 'selectall', false]].forEach(function (it) {
        var b = mkSpellBtn(it[0], it[1], false);
        if (it[2]) b.disabled = true;
        list.appendChild(b);
      });
      $('spell-ctx-sep').classList.add('hidden');
      $('spell-ctx-add').classList.add('hidden');
      hideFmtCtx();
      placeCtx(spellCtx, x, y);
    }

    function replaceWordWith(sug) {
      var ta = $('note-body');
      var st = spellState;
      hideSpellCtx();
      ctxToken++;
      if (!st || !sug) return;
      var s = st.s, e = st.e, v = ta.value;
      if (s < 0 || e > v.length || s >= e || v.slice(s, e) !== st.word) return;
      var repl = String(sug);
      if (/^[А-ЯЁA-Z]/.test(st.word) && /^[а-яёa-z]/.test(repl)) {
        repl = repl.charAt(0).toUpperCase() + repl.slice(1);
      }
      ta.focus();
      try { ta.setRangeText(repl, s, e, 'end'); } catch (err) { return; }
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }

    function addSpellWord() {
      var host = global.ncWin;
      var st = spellState;
      hideSpellCtx();
      ctxToken++;
      if (!st || !st.word || !host || typeof host.spellAdd !== 'function') return;
      host.spellAdd(st.word).then(function (ok) {
        if (!ok) {
          App.toast('Не удалось добавить слово в словарь', 'err');
          return;
        }
        App.toast('Слово добавлено в словарь', 'ok');
        /* Слово уже в data/spell-user.txt: убираем подчёркивание сразу */
        var key = st.word.toLowerCase();
        spellCache[key] = false;
        delete spellPending[key];
        if (spellQueue) delete spellQueue[key];
        renderImageOverlay();
      }, function () {
        App.toast('Не удалось добавить слово в словарь', 'err');
      });
    }

    /* Выделение запоминаем на правом mousedown: на некоторых платформах
     * правый клик схлопывает выделение до события contextmenu. Только если
     * клик пришёлся внутрь выделения — иначе он относится к другому слову. */
    var savedSel = null;
    $('note-body').addEventListener('mousedown', function (e) {
      if (e.button !== 2) { savedSel = null; return; }
      if (this.selectionStart !== this.selectionEnd) {
        var over = pointInText(this, e.clientX, e.clientY);
        var off = over ? caretOffsetAtPoint(this, e.clientX, e.clientY) : null;
        if (over && (off == null || (off >= this.selectionStart && off <= this.selectionEnd))) {
          savedSel = { s: this.selectionStart, e: this.selectionEnd };
        } else {
          savedSel = null;
        }
      } else {
        savedSel = null;
      }
    });
    ['keydown', 'input', 'select'].forEach(function (ev) {
      $('note-body').addEventListener(ev, function () { savedSel = null; });
    });

    /* ПКМ в тексте заметки:
     * - выделение из нескольких слов — прежнее меню форматирования;
     * - слово (выделенное или под курсором) на Windows — компактное меню
     *   слова: «Добавить в словарь» и подсказки при ошибке, иначе правка;
     * - пустое место или не-Windows — системное меню, как раньше. */
    $('note-body').addEventListener('contextmenu', function (e) {
      var ta = this;
      var prevSel = savedSel;
      savedSel = null;
      if (ta.selectionStart === ta.selectionEnd && prevSel) {
        try { ta.setSelectionRange(prevSel.s, prevSel.e); } catch (err) { /* ignore */ }
      }
      var host = global.ncWin;
      var canSpell = !!(host && typeof host.spellCheck === 'function' &&
        document.documentElement.getAttribute('spellcheck') !== 'false');
      if (!canSpell) {
        if (ta.selectionStart === ta.selectionEnd) return;
        e.preventDefault();
        showFmtCtx(e.clientX, e.clientY);
        return;
      }
      var selS = ta.selectionStart, selE = ta.selectionEnd;
      var overText = pointInText(ta, e.clientX, e.clientY);
      var off = overText ? caretOffsetAtPoint(ta, e.clientX, e.clientY) : null;
      var clickWr = off == null ? null : wordRangeAt(ta.value, off);
      var wr = null;
      var insideSel = selS !== selE && overText && (off == null || (off >= selS && off <= selE));
      if (selS !== selE && insideSel) {
        var sw = singleWordRange(ta.value, selS, selE);
        if (!sw) {
          e.preventDefault();
          ctxToken++;
          showFmtCtx(e.clientX, e.clientY);
          return;
        }
        wr = sw;
      } else {
        /* клик по слову вне старого выделения (или без выделения) — новое слово */
        wr = clickWr;
        if (!wr) {
          if (selS !== selE) {
            e.preventDefault();
            ctxToken++;
            showFmtCtx(e.clientX, e.clientY);
          }
          return;
        }
      }
      e.preventDefault();
      var token = ++ctxToken;
      hideFmtCtx();
      hideSpellCtx();
      var x = e.clientX, y = e.clientY;
      Promise.resolve().then(function () { return host.spellCheck(wr.word); }).then(function (res) {
        if (token !== ctxToken) return;
        if (res && res.available !== false) {
          var key = wr.word.toLowerCase();
          var miss = !!res.misspelled;
          if (spellCache[key] !== miss) {
            spellCache[key] = miss;
            renderImageOverlay();
          }
          if (miss) {
            ta.focus();
            try { ta.setSelectionRange(wr.s, wr.e); } catch (err) { /* ignore */ }
            showSpellMenu(x, y, wr.word, wr.s, wr.e, Array.isArray(res.suggestions) ? res.suggestions : []);
            return;
          }
        }
        showEditMenu(x, y);
      }, function () {
        if (token !== ctxToken) return;
        showEditMenu(x, y);
      });
    });

    /* общие действия меню правки: ПКМ-меню и меню форматирования */
    function editAction(act) {
      var ta = $('note-body');
      if (act === 'selectall') {
        ta.focus(); ta.setSelectionRange(0, ta.value.length); return;
      }
      if (act === 'copy' || act === 'cut') {
        var cs = ta.selectionStart, ce = ta.selectionEnd;
        var selected = ta.value.slice(cs, ce);
        var copied = false;
        /* Android: пишем выделение в системный буфер через мост (надёжнее
         * execCommand в WebView); «Вырезать» дополнительно удаляет выделение */
        if (selected && NC.bridge && NC.bridge.platform === 'android' && typeof NC.bridge.clipWrite === 'function') {
          NC.bridge.clipWrite(selected).then(function (ok) {
            if (!ok) { ta.focus(); try { document.execCommand(act); } catch (err) { /* ignore */ } }
          });
          if (act === 'cut') {
            ta.focus();
            try {
              ta.setRangeText('', cs, ce, 'end');
              ta.dispatchEvent(new Event('input', { bubbles: true }));
            } catch (err) {
              try { document.execCommand('delete'); } catch (e2) { /* ignore */ }
              ta.dispatchEvent(new Event('input', { bubbles: true }));
            }
          } else ta.focus();
          copied = true;
        }
        if (!copied) {
          ta.focus();
          try { document.execCommand(act); } catch (err) { /* ignore */ }
          if (act === 'cut') ta.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return;
      }
      if (act === 'paste') pasteInto(ta);
      if (act === 'image') pickImage();
    }

    /* клики по меню не должны снимать выделение в тексте */
    fmtCtx.addEventListener('mousedown', function (e) { e.preventDefault(); });
    fmtCtx.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button') : null;
      if (!b) return;
      var op = b.getAttribute('data-fmt');
      if (op) { applyFmt(op); hideFmtCtx(); return; }
      var act = b.getAttribute('data-act');
      if (!act) return;
      editAction(act);
      hideFmtCtx();
    });

    spellCtx.addEventListener('mousedown', function (e) { e.preventDefault(); });
    spellCtx.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button') : null;
      if (!b || b.disabled) return;
      if (b.id === 'spell-ctx-add') { addSpellWord(); return; }
      var act = b.getAttribute('data-sact');
      if (act === 'sug') { replaceWordWith(b.textContent); return; }
      if (act) { hideSpellCtx(); ctxToken++; editAction(act); }
    });

    /* вставка: Windows ncFmt (IPC) → Android мост (ClipboardManager) →
     * navigator.clipboard → предупреждение, если буфер недоступен */
    function pasteInto(ta) {
      ta.focus();
      function insert(text) {
        if (typeof text !== 'string') return;
        var s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
        ta.value = v.slice(0, s) + text + v.slice(e);
        ta.setSelectionRange(s + text.length, s + text.length);
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      }
      function fail() { App.toast('Вставка из буфера недоступна'); }
      function legacy() {
        if (navigator.clipboard && navigator.clipboard.readText) {
          navigator.clipboard.readText().then(insert).catch(fail);
        } else fail();
      }
      if (NC.bridge && NC.bridge.platform === 'android' && typeof NC.bridge.clipRead === 'function') {
        NC.bridge.clipRead().then(insert).catch(legacy);
        return;
      }
      if (global.ncFmt && typeof ncFmt.clipRead === 'function') {
        ncFmt.clipRead().then(insert).catch(legacy);
        return;
      }
      legacy();
    }

    /* закрытие контекст-меню */
    global.addEventListener('resize', function () {
      /* на Android меню доковано CSS-ом над клавиатурой и следует за --kb */
      if (!document.body.classList.contains('android')) { ctxToken++; hideFmtCtx(); hideSpellCtx(); }
    });
    document.addEventListener('scroll', function (e) {
      /* прокрутка самого меню (на Android оно scrollable) его не закрывает */
      if (e && e.target && e.target !== document && (fmtCtx.contains(e.target) || spellCtx.contains(e.target))) return;
      ctxToken++;
      hideFmtCtx(); hideSpellCtx();
    }, true);
    document.addEventListener('mousedown', function (e) {
      if (!fmtCtx.classList.contains('hidden') && !fmtCtx.contains(e.target)) hideFmtCtx();
      if (!spellCtx.classList.contains('hidden') && !spellCtx.contains(e.target)) { hideSpellCtx(); ctxToken++; }
    }, true);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { ctxToken++; hideFmtCtx(); hideSpellCtx(); }
    });

    /* ============ архив: длинный свайп сверху вниз ============
     * Старт у верхней кромки экрана (≤ 48 px + --safe-top), ведём вниз
     * ≥ 100 px не дольше 900 мс. Работает мышью и пальцем. */
    var sw = null;
    function topEdge() {
      var st = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-top')) || 0;
      return 48 + st;
    }
    document.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.clientY > topEdge()) return;
      if (e.target && e.target.closest && e.target.closest('.modal-back, #sidebar, input, textarea, select')) return;
      sw = { y: e.clientY, x: e.clientX, t: Date.now(), id: e.pointerId };
    }, true);
    document.addEventListener('pointerup', function (e) {
      if (!sw || e.pointerId !== sw.id) return;
      var dy = e.clientY - sw.y, dt = Date.now() - sw.t, dx = Math.abs(e.clientX - sw.x);
      sw = null;
      if (dy >= 100 && dt <= 900 && dx <= 80 && App.store) {
        openArchive();
        App.logAction('Открыт архив жестом');
      }
    }, true);
    document.addEventListener('pointercancel', function () { sw = null; }, true);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof globalThis !== 'undefined' ? globalThis : this);
