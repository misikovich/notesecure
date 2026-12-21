/* NoteClean UI — chains.js: «цепочки данных» — упорядоченные шаги расследования
 *
 * Цепочек в профиле может быть несколько (как заметок): список слева,
 * кнопка «+ Новая» создаёт ещё одну, у каждой — свои шаги и описание.
 * Шаги и заголовок хранятся в vault (шифруются и синхронизируются). */
(function (global) {
  'use strict';
  var NC = global.NC;
  var App = global.App;
  var $ = App.$;

  var openId = null;

  var STATUS_LABEL = { todo: 'в плане', done: 'сделано', lead: 'зацепка' };
  var STATUS_ORDER = ['todo', 'lead', 'done'];

  function stepsText(c) {
    var items = c.items || [];
    var done = items.filter(function (i) { return i.status === 'done'; }).length;
    return items.length + ' шагов' + (done ? ' · ' + done + ' готово' : '');
  }

  function renderList() {
    var box = $('chain-cards');
    if (!box) return;
    var list = App.store.listChains();
    var cnt = $('chains-count');
    if (cnt) cnt.textContent = list.length ? '· ' + list.length : '';
    $('chains-empty').classList.toggle('hidden', list.length > 0);
    box.innerHTML = '';
    list.forEach(function (c) {
      var el = document.createElement('div');
      el.className = 'note-card chain-card' + (openId === c.id ? ' active' : '');
      el.setAttribute('data-chain-id', c.id);
      var t = document.createElement('div');
      t.className = 't';
      t.textContent = c.title || '(без названия)';
      /* заголовок и описание цепочки — данные пользователя */
      t.setAttribute('data-nc-notr', '');
      var x = document.createElement('div');
      x.className = 'x';
      x.textContent = stepsText(c) + (c.desc ? ' · ' + c.desc : '');
      el.title = (c.title || 'Цепочка') + '\n' + stepsText(c) + (c.desc ? '\n' + c.desc : '');
      el.appendChild(t); el.appendChild(x);
      el.onclick = function () { openChain(c.id); };
      box.appendChild(el);
    });
  }

  function openChain(id) {
    if (!App.store || !App.store.getChain(id)) return;
    openId = id;
    document.body.classList.add('editing');
    renderList();
    renderDetail(true);
  }

  function refLabel(item) {
    if (!item.ref) return '';
    var r = App.store.vault.get(item.ref);
    if (!r) return '(удалённая запись)';
    var title = r.t === 'note' ? r.title : r.t === 'node' ? r.label : r.title || r.id;
    return (r.t === 'note' ? 'Заметка · ' : r.t === 'node' ? 'Узел · ' : 'Цепочка · ') + (title || r.id);
  }

  function renderItems(c) {
    var box = $('chain-items');
    box.innerHTML = '';
    (c.items || []).forEach(function (it, idx) {
      var el = document.createElement('div');
      el.className = 'chain-item';

      var row1 = document.createElement('div');
      row1.className = 'row1';

      /* порядок */
      var order = document.createElement('div');
      order.className = 'chain-order';
      var up = document.createElement('button'); up.textContent = '▲'; up.title = 'Выше';
      var down = document.createElement('button'); down.textContent = '▼'; down.title = 'Ниже';
      up.onclick = function () {
        App.store.chainMoveItem(c.id, idx, Math.max(0, idx - 1));
        App.save(true); renderList(); renderDetail(true);
      };
      down.onclick = function () {
        App.store.chainMoveItem(c.id, idx, Math.min(c.items.length - 1, idx + 1));
        App.save(true); renderList(); renderDetail(true);
      };
      order.appendChild(up); order.appendChild(down);
      row1.appendChild(order);

      /* номер + ссылка */
      var num = document.createElement('span');
      num.className = 'muted';
      num.textContent = (idx + 1) + '.';
      row1.appendChild(num);

      var ref = document.createElement('span');
      ref.className = 'ref' + (it.ref ? '' : ' muted');
      ref.textContent = refLabel(it) || 'Ссылка на заметку или узел…';
      ref.title = 'Заменить ссылку';
      ref.onclick = function () {
        pickRef(c.id, idx, it, function () {
          App.save(true); renderList(); renderDetail(true);
        });
      };
      row1.appendChild(ref);

      /* статус */
      var st = document.createElement('button');
      st.className = 'ghost status-' + it.status;
      st.textContent = STATUS_LABEL[it.status] || it.status;
      st.title = 'Сменить статус';
      st.onclick = function () {
        var next = STATUS_ORDER[(STATUS_ORDER.indexOf(it.status) + 1) % STATUS_ORDER.length];
        App.store.chainUpdateItem(c.id, idx, { status: next });
        App.save(true); renderList(); renderDetail(true);
      };
      row1.appendChild(st);

      /* удалить шаг */
      var del = document.createElement('button');
      del.className = 'icon-btn danger'; del.textContent = '✕'; del.title = 'Удалить шаг';
      del.onclick = function () {
        App.confirm('Удалить шаг?', '').then(function (ok) {
          if (ok) {
            App.store.chainRemoveItem(c.id, idx);
            App.save(true); renderList(); renderDetail(true);
          }
        });
      };
      row1.appendChild(del);
      el.appendChild(row1);

      /* комментарий */
      var ta = document.createElement('textarea');
      ta.placeholder = 'Комментарий / что сделано…';
      ta.value = it.comment || '';
      ta.setAttribute('data-step', String(idx));
      var timer = null;
      function flush() {
        if (timer) { clearTimeout(timer); timer = null; }
        App.store.chainUpdateItem(c.id, idx, { comment: ta.value });
        App.save();
      }
      ta.oninput = function () {
        if (timer) clearTimeout(timer);
        timer = setTimeout(flush, 400);
      };
      /* blur — сразу сохраняем, чтобы не потерять последние символы */
      ta.onblur = function () { if (timer) flush(); };
      el.appendChild(ta);

      box.appendChild(el);
    });
  }

  /* Перерисовка детали. force=true — перестроить шаги даже при фокусе
   * (например, после добавления шага). Пока пользователь печатает в поле
   * заголовка/описания/комментария, список шагов не пересоздаём — иначе
   * терялся бы фокус и позиция курсора (важно на Android). */
  function renderDetail(force) {
    var c = openId && App.store.getChain(openId);
    if (!c) openId = null;
    $('chain-empty').classList.toggle('hidden', !!c);
    $('chain-view').classList.toggle('hidden', !c);
    if (!c) return;

    var titleEl = $('chain-title'), descEl = $('chain-desc'), itemsBox = $('chain-items');
    if (document.activeElement !== titleEl) titleEl.value = c.title || '';
    if (document.activeElement !== descEl) descEl.value = c.desc || '';

    var ae = document.activeElement;
    var busy = !!(ae && (ae === titleEl || ae === descEl || itemsBox.contains(ae)));
    if (force || !busy) renderItems(c);
  }

  function focusLastStep() {
    var list = document.querySelectorAll('#chain-items textarea');
    var ta = list[list.length - 1];
    if (!ta) return;
    ta.focus();
    try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch (e) { /* ignore */ }
    if (ta.scrollIntoView) ta.scrollIntoView({ block: 'nearest' });
  }

  /* выбор ссылки на заметку/узел */
  function pickRef(chainId, idx, item, done) {
    var c = App.store.getChain(chainId);
    if (!c || !c.items[idx]) return;
    var body = document.createElement('div');
    var sel = document.createElement('select');
    sel.size = 8;
    var none = document.createElement('option');
    none.value = ''; none.textContent = '— без ссылки —';
    sel.appendChild(none);
    App.store.listNotes().forEach(function (n) {
      var o = document.createElement('option');
      o.value = n.id; o.textContent = 'Заметка · ' + (n.title || '(без заголовка)');
      sel.appendChild(o);
    });
    App.store.listNodes().forEach(function (n) {
      var o = document.createElement('option');
      o.value = n.id; o.textContent = 'Узел · ' + n.label;
      sel.appendChild(o);
    });
    sel.value = item.ref || '';
    body.appendChild(document.createTextNode('Ссылка на запись:'));
    body.appendChild(sel);
    App.modal({
      title: 'Шаг цепочки',
      body: body,
      actions: [
        { label: 'Отмена' },
        {
          label: 'Выбрать', primary: true, onClick: function () {
            var v = sel.value;
            var r = v ? App.store.vault.get(v) : null;
            App.store.chainUpdateItem(chainId, idx, {
              ref: v,
              refType: r ? r.t : ''
            });
            App.save(true);
            if (done) done();
          }
        }
      ]
    });
  }

  function newChain() {
    if (!App.store) return null;
    var c = App.store.createChain({ title: 'Новая цепочка' });
    openId = c.id;
    document.body.classList.add('editing');
    App.save(true);
    renderList();
    renderDetail(true);
    var t = $('chain-title');
    t.focus();
    t.select();
    return c;
  }

  function init() {
    var addBtn = $('btn-new-chain');
    if (addBtn) addBtn.onclick = newChain;
    var addEmpty = $('btn-new-chain-empty');
    if (addEmpty) addEmpty.onclick = newChain;

    $('chain-add-item').onclick = function () {
      if (!openId) return;
      App.store.chainAddItem(openId, { ref: '', refType: '', comment: '' });
      App.save(true);
      renderList();
      renderDetail(true);
      focusLastStep();
    };
    $('ch-back').onclick = function () {
      document.body.classList.remove('editing');
      openId = null;
      renderList();
      renderDetail(true);
    };
    /* Enter в названии — переход к описанию (запрос №1) */
    $('chain-title').onkeydown = function (e) {
      if (e.key === 'Enter' && !e.defaultPrevented) { e.preventDefault(); $('chain-desc').focus(); }
    };
    ['chain-title', 'chain-desc'].forEach(function (id) {
      $(id).addEventListener('input', function () {
        if (!openId) return;
        var patch = {};
        patch[id === 'chain-title' ? 'title' : 'desc'] = $(id).value;
        App.store.updateChain(openId, patch);
        App.save();
        renderList();
      });
    });
    /* удаление цепочки — кнопка рядом с названием */
    $('chain-del').onclick = function () {
      if (!openId) return;
      App.confirm('Удалить цепочку?', 'Шаги будут удалены безвозвратно.', true).then(function (ok) {
        if (!ok) return;
        App.store.deleteChain(openId);
        App.save(true);
        openId = null;
        document.body.classList.remove('editing');
        renderList();
        renderDetail(true);
      });
    };
  }

  NC.ui.register('chains', {
    render: function (force) {
      if (!App.store) return;
      if (openId && !App.store.getChain(openId)) openId = null;
      renderList();
      renderDetail(force);
    },
    onUnlock: function () {
      openId = null;
      document.body.classList.remove('editing');
    }
  });

  /* Небольшой публичный API для проб/автоматизации */
  NC.chains = {
    list: function () { return App.store ? App.store.listChains() : []; },
    create: newChain,
    open: openChain,
    openId: function () { return openId; }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof globalThis !== 'undefined' ? globalThis : this);
