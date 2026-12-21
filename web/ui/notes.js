/* NoteClean UI — notes.js: заметки (папки, теги, поиск, Markdown, корзина) */
(function (global) {
  'use strict';
  var NC = global.NC;
  var App = global.App;
  var U = NC.util;
  var $ = App.$;

  var state = {
    folder: undefined,   /* undefined = все, '' = без папки, 'x' = папка, '__trash__' = корзина */
    tag: null,
    q: '',
    openId: null,
    preview: false,
    saveTimer: null,
    saveId: null   /* заметка, к которой относится отложенное сохранение */
  };

  /* После перетаскивания карточки браузер шлёт click — не открываем заметку */
  var suppressClickAt = 0;

  /* ============ список ============ */
  function renderFolders() {
    var store = App.store;
    if (!store) return;
    var box = $('folder-list');
    box.innerHTML = '';
    var items = [{ v: undefined, label: 'Все заметки', n: store.listNotes().length }];
    store.listFolders().forEach(function (f) {
      items.push({ v: f, label: f, n: store.listNotes({ folder: f }).length, user: true });
    });
    items.push({ v: '', label: 'Без папки', n: store.listNotes({ folder: '' }).length });
    items.forEach(function (it) {
      var el = document.createElement('div');
      el.className = 'folder-item' + (state.folder === it.v && !state.tag ? ' active' : '');
      var icon = it.v === undefined ? 'tray' : 'folder';
      el.innerHTML = '<svg class="btn-ico"><use href="#ico-' + icon + '"/></svg><span></span><span class="muted small"></span>';
      el.children[1].textContent = it.label;
      /* название папки — данные пользователя (не переводится) */
      if (it.user) el.children[1].setAttribute('data-nc-notr', '');
      el.children[2].textContent = it.n;
      el.onclick = function () {
        state.folder = it.v; state.tag = null; state.openId = null;
        App.renderView();
      };
      box.appendChild(el);
    });

    var tagBox = $('tag-list');
    tagBox.innerHTML = '';
    store.listTags().forEach(function (t) {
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
    store.listFolders().forEach(function (f) {
      items.push({ label: f, user: true, icon: 'folder', on: state.folder === f && !state.tag,
        pick: function () { state.folder = state.folder === f ? undefined : f; state.tag = null; } });
    });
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
      ' · версия ' + (n.v || 1) + (n.conf ? ' · копия при конфликте' : '');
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
    if ($('note-title').value !== n.title && document.activeElement !== $('note-title')) $('note-title').value = n.title || '';
    if (document.activeElement !== $('note-body')) $('note-body').value = n.body || '';
    if ($('note-tags') && document.activeElement !== $('note-tags')) $('note-tags').value = (n.tags || []).join(', ');
    if ($('note-folder') && document.activeElement !== $('note-folder')) $('note-folder').value = n.folder || '';
    $('note-pin').classList.toggle('primary', !!n.pinned);
    renderMeta(n, n.body || '');
    $('note-md').classList.toggle('hidden', !state.preview);
    $('note-body').classList.toggle('hidden', state.preview);
    /* в предпросмотре тулбар форматирования не нужен */
    $('note-fmt').classList.toggle('hidden', state.preview);
    if (state.preview) $('note-md').innerHTML = NC.md.render(n.body || '', n.att);
    var dl = $('dl-folders');
    dl.innerHTML = '';
    App.store.listFolders().forEach(function (f) {
      var o = document.createElement('option'); o.value = f; dl.appendChild(o);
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
    var folderEl = $('note-folder');
    var patch = {
      title: $('note-title').value,
      body: $('note-body').value,
      tags: tags,
      folder: folderEl ? folderEl.value.trim() : (n.folder || '')
    };
    var changed = patch.title !== (n.title || '') || patch.body !== (n.body || '') ||
      JSON.stringify(patch.tags) !== JSON.stringify(n.tags || []) || patch.folder !== (n.folder || '');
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
   * Картинка в textarea вставляется как `![имя · mime](nc-att:ID)`,
   * а само изображение (base64) сохраняется в n.att[ID] = {n, m, d}.
   *_LIMIT: сторона > 4096 px или dataURL > 2 МБ → сжатие canvas → JPEG 0.85–0.5.
   * Внешние URL не грузятся — только data: и nc-att: (без сети). */
  function pickImage() {
    $('note-img-file').value = '';
    $('note-img-file').click();
  }

  function insertImageFile(file) {
    if (!state.openId || !App.store) return;
    var reader = new FileReader();
    reader.onload = function () {
      var dataUrl = reader.result;
      var img = new Image();
      img.onload = function () {
        var attId = 'i' + Date.now().toString(36) + Math.floor(Math.random() * 10000).toString(36);
        var mime = file.type || 'image/jpeg';
        var dataB64 = dataUrl.split(',')[1];
        var needResize = (img.width > 4096 || img.height > 4096 || dataUrl.length > 2 * 1024 * 1024);
        var finalData = dataB64;
        var finalMime = mime;
        if (needResize) {
          var canvas = document.createElement('canvas');
          var scale = Math.min(4096 / img.width, 4096 / img.height);
          if (scale < 1) {
            canvas.width = Math.round(img.width * scale);
            canvas.height = Math.round(img.height * scale);
          } else {
            canvas.width = img.width; canvas.height = img.height;
          }
          var ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          var quality = dataUrl.length > 2 * 1024 * 1024 ? 0.5 : 0.85;
          var jpeg = canvas.toDataURL('image/jpeg', quality);
          finalData = jpeg.split(',')[1];
          finalMime = 'image/jpeg';
        }
        /* 1) вложение в n.att */
        var n = App.store.getNote(state.openId);
        var att = n.att || {};
        att[attId] = { n: file.name, m: finalMime, d: finalData };
        App.store.updateNote(state.openId, { att: att });
        /* 2) плейсхолдер в тело редактора — один раз, в позиции курсора */
        var label = String(file.name || 'image').replace(/[[\]()]/g, '');
        var md = '![' + label + ' · ' + finalMime + '](nc-att:' + attId + ')';
        var ta = $('note-body');
        var st = typeof ta.selectionStart === 'number' ? ta.selectionStart : ta.value.length;
        var en = typeof ta.selectionEnd === 'number' ? ta.selectionEnd : st;
        var before = ta.value.slice(0, st), after = ta.value.slice(en);
        var pre = before && !/[\n\s]$/.test(before) ? '\n' : '';
        var post = after && !/^[\n\s]/.test(after) ? '\n' : '';
        ta.value = before + pre + md + post + after;
        var caret = (before + pre + md).length;
        ta.selectionStart = ta.selectionEnd = caret;
        /* 3) сохранение (commit прунит att по ссылкам в теле — плейсхолдер уже есть) */
        commit(true);
        App.logAction('Вставлено изображение: ' + file.name);
        renderEditor();
      };
      img.onerror = function () { App.toast('Не удалось прочитать изображение', 'err'); };
      img.src = dataUrl;
    };
    reader.onerror = function () { App.toast('Не удалось прочитать файл', 'err'); };
    reader.readAsDataURL(file);
  }

  /* ============ действия ============ */
  function newNote() {
    var n = App.store.createNote({
      title: '',
      body: '',
      folder: state.folder !== undefined && state.folder !== '__trash__' ? state.folder : '',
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
  function importSelectedFiles(fileList) {
    if (!App.store || !fileList || !fileList.length) return;
    if (!NC.noteImport) return;
    var targetFolder = (state.folder === undefined || state.folder === '__trash__' || state.folder === '__archive__')
      ? '' : state.folder;
    NC.noteImport.importFiles(fileList, { folder: targetFolder }).then(function (res) {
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
        App.toast((er.name ? er.name + ': ' : '') + NC.noteImport.errorText(er.code), 'err');
      });
    });
  }
  App.importNoteFiles = importSelectedFiles;

  /* ============ перемещение карточек заметок (drag & drop) ============
   * Android (сетка) и Windows (список): долгое нажатие пальцем (≈420 мс)
   * или перетаскивание мышью поднимает карточку; остальные карточки
   * перестраиваются на лету; порядок сохраняется в профиле (notesOrder,
   * синхронизируется). В корзине, архиве и при активном поиске
   * перетаскивание выключено. */
  function initCardDrag() {
    var box = $('note-cards');
    if (!box) return;
    var drag = { pending: false, active: false, card: null, pointerId: null, timer: null,
                 x: 0, y: 0, x0: 0, y0: 0, before: '' };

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
      drag.pointerId = null;
    }
    function begin() {
      if (!drag.pending || drag.active || !drag.card) return;
      if (drag.timer) { clearTimeout(drag.timer); drag.timer = null; }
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
    function moveTo(x, y) {
      var card = drag.card;
      if (!card) return;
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
    function finish() {
      var wasActive = drag.active;
      var card = drag.card;
      var before = drag.before;
      clearPending();
      if (card) card.classList.remove('dragging');
      document.body.classList.remove('nc-dragging');
      if (!wasActive) return;
      var after = domOrder();
      if (!after || after === before) return;
      suppressClickAt = Date.now() + 400;
      saveOrder(after);
    }

    box.addEventListener('pointerdown', function (e) {
      if (e.button !== undefined && e.pointerType === 'mouse' && e.button !== 0) return;
      var card = e.target && e.target.closest ? e.target.closest('.note-card') : null;
      if (!card || card.parentNode !== box) return;
      if (!canReorder()) return;
      clearPending();
      drag.pending = true;
      drag.card = card;
      drag.pointerId = e.pointerId;
      drag.x = e.clientX; drag.y = e.clientY;
      drag.x0 = e.clientX; drag.y0 = e.clientY;
      if (e.pointerType === 'touch' || e.pointerType === 'pen') {
        drag.timer = setTimeout(function () { drag.timer = null; begin(); }, 420);
      }
    });
    box.addEventListener('pointermove', function (e) {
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
      }
      if (drag.active) {
        if (e.cancelable) e.preventDefault();
        moveTo(e.clientX, e.clientY);
      }
    });
    box.addEventListener('pointerup', function (e) {
      if (!drag.pending || e.pointerId !== drag.pointerId) return;
      if (drag.active) finish(); else clearPending();
    });
    box.addEventListener('pointercancel', function (e) {
      if (!drag.pending || e.pointerId !== drag.pointerId) return;
      if (drag.active) finish(); else clearPending();
    });
    document.addEventListener('pointerup', function (e) {
      if (drag.pending && !drag.active && e.pointerId === drag.pointerId) clearPending();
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
    $('btn-new-note').onclick = newNote;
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
    ['note-title', 'note-body', 'note-tags', 'note-folder'].forEach(function (id) {
      if (!$(id)) return; /* поля папки/тегов убраны из UI (просьба пользователя) */
      $(id).addEventListener('input', function () {
        scheduleSave();
        if (id === 'note-body') {
          updateChars(this.value);
          if (state.preview) {
            var nn = state.openId && App.store ? App.store.getNote(state.openId) : null;
            $('note-md').innerHTML = NC.md.render($('note-body').value, nn && nn.att);
          }
        }
      });
      $(id).addEventListener('blur', function () { commit(false); });
    });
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

    function showFmtCtx(x, y) {
      var ta = $('note-body');
      var sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
      $('fmt-ctx-title').textContent = sel.length > 40 ? sel.slice(0, 40) + '…' : sel;
      fmtCtx.classList.remove('hidden');
      /* Android: меню прижато к низу видимой области над клавиатурой
       * (см. body.android #fmt-ctx в app.css) и прокручивается внутри —
       * координаты точки касания не используем, иначе меню уезжает под клавиатуру */
      if (document.body.classList.contains('android')) {
        fmtCtx.style.left = '';
        fmtCtx.style.top = '';
        fmtCtx.scrollTop = 0;
        return;
      }
      var w = fmtCtx.offsetWidth, h = fmtCtx.offsetHeight;
      fmtCtx.style.left = Math.max(4, Math.min(x, global.innerWidth - w - 6)) + 'px';
      fmtCtx.style.top = Math.max(4, Math.min(y, global.innerHeight - h - 6)) + 'px';
    }

    /* Выделение запоминаем на правом mousedown: на некоторых платформах
     * правый клик схлопывает выделение до события contextmenu. */
    var savedSel = null;
    $('note-body').addEventListener('mousedown', function (e) {
      if (e.button === 2 && this.selectionStart !== this.selectionEnd) {
        savedSel = { s: this.selectionStart, e: this.selectionEnd };
      }
    });
    ['keydown', 'input', 'select'].forEach(function (ev) {
      $('note-body').addEventListener(ev, function () { savedSel = null; });
    });

    /* правый клик по выделению — контекст-меню форматирования;
     * без выделения не мешаем (меню орфографии рисует Electron) */
    $('note-body').addEventListener('contextmenu', function (e) {
      if (this.selectionStart === this.selectionEnd && savedSel) {
        try { this.setSelectionRange(savedSel.s, savedSel.e); } catch (err) { /* ignore */ }
      }
      if (this.selectionStart === this.selectionEnd) return;
      e.preventDefault();
      showFmtCtx(e.clientX, e.clientY);
    });

    /* клики по меню не должны снимать выделение в тексте */
    fmtCtx.addEventListener('mousedown', function (e) { e.preventDefault(); });
    fmtCtx.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button') : null;
      if (!b) return;
      var op = b.getAttribute('data-fmt');
      if (op) { applyFmt(op); hideFmtCtx(); return; }
      var act = b.getAttribute('data-act');
      var ta = $('note-body');
      if (act === 'selectall') {
        ta.focus(); ta.setSelectionRange(0, ta.value.length); hideFmtCtx(); return;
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
        hideFmtCtx(); return;
      }
      if (act === 'paste') { pasteInto(ta); hideFmtCtx(); }
      if (act === 'image') { pickImage(); hideFmtCtx(); }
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
      if (!document.body.classList.contains('android')) hideFmtCtx();
    });
    document.addEventListener('scroll', function (e) {
      /* прокрутка самого меню (на Android оно scrollable) его не закрывает */
      if (e && e.target && e.target !== document && fmtCtx.contains(e.target)) return;
      hideFmtCtx();
    }, true);
    document.addEventListener('mousedown', function (e) {
      if (!fmtCtx.classList.contains('hidden') && !fmtCtx.contains(e.target)) hideFmtCtx();
    }, true);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') hideFmtCtx();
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
