/* NoteClean core — store.js
 * Доменный слой над Vault: заметки, граф (паутина), цепочки, настройки, поиск.
 * Все изменения идут через put/delete → Lamport-версия + deviceId (для синка). */
(function (global) {
  'use strict';
  var NC = global.NC;
  var U = NC.util;

  function Store(vault, deviceId) {
    this.vault = vault;
    this.deviceId = deviceId;
    this.em = new U.Emitter();
    this._index = null; /* token -> Set(id); строится лениво при поиске */
  }
  Store.prototype.on = function (e, f) { this.em.on(e, f); return this; };
  Store.prototype.off = function (e, f) { this.em.off(e, f); return this; };
  Store.prototype._changed = function (scope) { this.em.emit('change', { scope: scope }); };

  /* ============ индекс и поиск ============ */

  var TOKEN_RE = /[^a-zа-яё0-9]+/i;
  function tokenize(s) {
    if (!s) return [];
    var raw = String(s).toLowerCase().split(TOKEN_RE), out = [], i, t;
    for (i = 0; i < raw.length; i++) {
      t = raw[i];
      if (t.length >= 2) out.push(t);
    }
    return out;
  }
  Store.tokenize = tokenize;

  /* reindex(): пометить индекс устаревшим. Сам индекс строится лениво
   * (при первом поиске) — открытие профиля и правка заметок не тратят
   * время на токенизацию всех тел, если поиск не используется. */
  Store.prototype.reindex = function () {
    this._index = null;
  };

  Store.prototype._buildIndex = function () {
    var idx = new Map();
    function add(id, tokens) {
      for (var i = 0; i < tokens.length; i++) {
        var t = tokens[i];
        var set = idx.get(t);
        if (!set) { set = new Set(); idx.set(t, set); }
        set.add(id);
      }
    }
    var recs = this.vault.all(), i, r;
    for (i = 0; i < recs.length; i++) {
      r = recs[i];
      if (r.del) continue;
      /* архивные заметки не участвуют в поиске */
      if (r.t === 'note' && r.arch) continue;
      if (r.t === 'note') add(r.id, tokenize(r.title + ' ' + r.body + ' ' + (r.tags || []).join(' ')));
      else if (r.t === 'node') add(r.id, tokenize(r.label + ' ' + (r.desc || '') + ' ' + (r.kind || '')));
      else if (r.t === 'chain') add(r.id, tokenize(r.title + ' ' + (r.desc || '')));
    }
    this._index = idx;
  };

  /* q -> {notes:[{id,title,score}], nodes:[...], chains:[...]} */
  Store.prototype.search = function (q) {
    var toks = tokenize(q);
    if (!toks.length) return { notes: [], nodes: [], chains: [] };
    if (!this._index) this._buildIndex();
    var hits = new Map(); /* id -> score */
    var idx = this._index, self = this;
    toks.forEach(function (t) {
      idx.forEach(function (set, token) {
        if (token.indexOf(t) !== 0) return; /* prefix-match */
        var bonus = token === t ? 2 : 1;
        set.forEach(function (id) {
          hits.set(id, (hits.get(id) || 0) + bonus);
        });
      });
    });
    var out = { notes: [], nodes: [], chains: [] };
    hits.forEach(function (score, id) {
      var r = self.vault.get(id);
      if (!r || r.del) return;
      var title = r.t === 'note' ? r.title : r.t === 'node' ? r.label : r.title || '';
      var item = { id: id, title: title, kind: r.t, score: score };
      if (r.t === 'note') out.notes.push(item);
      else if (r.t === 'node') out.nodes.push(item);
      else if (r.t === 'chain') out.chains.push(item);
    });
    ['notes', 'nodes', 'chains'].forEach(function (k) {
      out[k].sort(function (a, b) { return b.score - a.score || (a.title || '').localeCompare(b.title || ''); });
    });
    return out;
  };

  /* ============ заметки ============ */

  /* Tombstone — заметка, уничтоженная «навсегда»: payload вычищен,
   * остался только маркер удаления (он нужен синхронизации, чтобы
   * удаление дошло до другого устройства). В корзине такие записи
   * показывать нельзя — иначе «пустая заметка, которая не удаляется».
   * Помимо явного флага tomb распознаём и старые tombstone, созданные
   * до появления поля: у них у заметки нет ни title, ни body. */
  function isTomb(n) {
    return !!n.tomb || (n.t === 'note' && n.title === undefined && n.body === undefined);
  }
  Store.isTomb = isTomb;

  Store.prototype.createNote = function (opts) {
    opts = opts || {};
    var note = {
      id: U.id(), t: 'note',
      title: opts.title || '',
      body: opts.body || '',
      tags: opts.tags || [],
      folder: opts.folder || '',
      pinned: opts.pinned ? 1 : 0,
      created: U.now()
    };
    this.vault.put(note, this.deviceId);
    this.reindex();
    this._changed('notes');
    return note;
  };

  Store.prototype.getNote = function (id) {
    var n = this.vault.get(id);
    return n && n.t === 'note' && !isTomb(n) ? n : null;
  };

  Store.prototype.updateNote = function (id, patch) {
    var n = this.getNote(id);
    if (!n) return null;
    var keys = ['title', 'body', 'tags', 'folder', 'pinned', 'att', 'arch'], i, k;
    for (i = 0; i < keys.length; i++) {
      k = keys[i];
      if (patch[k] !== undefined) n[k] = patch[k];
    }
    this.vault.put(n, this.deviceId);
    this.reindex();
    this._changed('notes');
    return n;
  };

  Store.prototype.deleteNote = function (id) { /* в корзину */
    var n = this.getNote(id);
    if (!n) return false;
    n.del = 1;
    this.vault.put(n, this.deviceId);
    this.reindex();
    this._changed('notes');
    return true;
  };

  Store.prototype.restoreNote = function (id) {
    var n = this.vault.get(id);
    if (!n || !n.del || n.t !== 'note' || isTomb(n)) return false;
    delete n.del;
    this.vault.put(n, this.deviceId);
    this.reindex();
    this._changed('notes');
    return true;
  };

  Store.prototype.purgeNote = function (id) { /* окончательно: payload → минимальный tombstone */
    var n = this.vault.get(id);
    if (!n || isTomb(n)) return false;
    var t = { id: n.id, t: 'note', del: 1, tomb: 1, v: 0, d: n.d, ts: U.now() };
    this.vault.remove(id);
    this.vault.recs.push({ seq: 0, obj: t });
    this.vault.byId.set(t.id, this.vault.recs[this.vault.recs.length - 1]);
    this.vault.put(t, this.deviceId);
    this.reindex();
    this._changed('notes');
    return true;
  };

  /* Ручной порядок карточек заметок (перетаскивание). Хранится одной
   * записью-настройкой профиля (set:notesOrder), поэтому переживает
   * блокировку и синхронизируется как обычная настройка. */
  Store.prototype.setNotesOrder = function (ids) {
    this.set('notesOrder', (ids || []).slice());
  };

  Store.prototype.listTrash = function () {
    /* tombstone («удалено навсегда») в корзине не показываем —
     * иначе запись висит пустым карточком и не удаляется (баг №6) */
    return this.vault.byType('note').filter(function (n) { return n.del && !isTomb(n); })
      .sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
  };

  Store.prototype.listNotes = function (opt) {
    opt = opt || {};
    var list = this.vault.byType('note').filter(function (n) {
      if (opt.trash) return !!n.del;
      if (n.del) return false;
      if (opt.arch) { if (!n.arch) return false; }
      else if (n.arch) return false;
      if (opt.folder !== undefined && (n.folder || '') !== opt.folder) return false;
      if (opt.tag && (n.tags || []).indexOf(opt.tag) < 0) return false;
      if (opt.pinned && !n.pinned) return false;
      return true;
    });
    /* Порядок списка: закреплённые всегда сверху; внутри группы — ручной
     * порядок «перетаскиванием» (setting notesOrder, массив id), новые
     * заметки без позиции в массиве идут выше упорядоченных (сначала свежие);
     * если порядок ещё не задавали — как раньше: по времени изменения. */
    var order = this.get('notesOrder', []);
    var ordMap = null;
    if (Array.isArray(order) && order.length) {
      ordMap = {};
      for (var oi = 0; oi < order.length; oi++) ordMap[order[oi]] = oi;
    }
    list.sort(function (a, b) {
      if (!!b.pinned - !!a.pinned) return !!b.pinned - !!a.pinned;
      if (ordMap) {
        var ia = ordMap.hasOwnProperty(a.id) ? ordMap[a.id] : -1;
        var ib = ordMap.hasOwnProperty(b.id) ? ordMap[b.id] : -1;
        if (ia >= 0 && ib >= 0) return ia - ib;
        if (ia >= 0) return 1;   /* упорядоченные — ниже новых */
        if (ib >= 0) return -1;
      }
      return (b.ts || 0) - (a.ts || 0);
    });
    if (opt.q) {
      var want = {};
      this.search(opt.q).notes.forEach(function (h) { want[h.id] = h.score; });
      list = list.filter(function (n) { return want[n.id]; });
    }
    return list;
  };

  /* ============ архив заметок ============
   * Архивная заметка остаётся в хранилище и синхронизируется, но не
   * показывается в основном списке, папках, тегах и поиске. */
  Store.prototype.archiveNote = function (id) {
    var n = this.getNote(id);
    if (!n) return false;
    delete n.del;
    n.arch = 1;
    this.vault.put(n, this.deviceId);
    this.reindex();
    this._changed('notes');
    return true;
  };
  Store.prototype.unarchiveNote = function (id) {
    var n = this.getNote(id);
    if (!n || !n.arch) return false;
    delete n.arch;
    this.vault.put(n, this.deviceId);
    this.reindex();
    this._changed('notes');
    return true;
  };
  Store.prototype.listArchive = function () {
    return this.vault.byType('note').filter(function (n) {
      return n.arch && !n.del && !isTomb(n);
    }).sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
  };

  /* ============ папки заметок ============
   * Пользовательские папки хранятся явным списком в настройке профиля
   * (set:folders, шифруется и синхронизируется как обычная настройка) —
   * так существуют и пустые папки. Для совместимости со старыми
   * профилями listFolders() добавляет папки, реально встречающиеся у
   * активных заметок, даже если списка в профиле ещё нет. */
  function normFolder(name) {
    return String(name == null ? '' : name).replace(/\s+/g, ' ').trim();
  }

  /* явный список папок из настроек (без папок из заметок) */
  Store.prototype._folderList = function () {
    var stored = this.get('folders', []);
    var out = [], seen = {};
    if (Array.isArray(stored)) stored.forEach(function (f) {
      f = normFolder(f);
      if (f && !seen[f]) { seen[f] = 1; out.push(f); }
    });
    return out;
  };

  Store.prototype._saveFolderList = function (list) {
    var clean = [], seen = {};
    (list || []).forEach(function (f) {
      f = normFolder(f);
      if (f && !seen[f]) { seen[f] = 1; clean.push(f); }
    });
    clean.sort();
    this.set('folders', clean);
    return clean;
  };

  Store.prototype.listFolders = function () {
    var set = new Set();
    this._folderList().forEach(function (f) { set.add(f); });
    this.vault.byType('note').forEach(function (n) {
      if (n.del || n.arch) return;
      var f = normFolder(n.folder);
      if (f) set.add(f);
    });
    return Array.from(set).sort();
  };

  /* новая папка: возвращает нормализованное имя или null (пусто/дубль) */
  Store.prototype.addFolder = function (name) {
    var nm = normFolder(name);
    if (!nm) return null;
    if (this.listFolders().indexOf(nm) >= 0) return null;
    this._saveFolderList(this._folderList().concat([nm]));
    return nm;
  };

  Store.prototype.listTags = function () {
    var set = new Set();
    this.vault.byType('note').forEach(function (n) {
      if (!n.del && !n.arch && n.tags) n.tags.forEach(function (t) { set.add(t); });
    });
    return Array.from(set).sort();
  };

  /* переименование: обновляет и список папок, и поле folder у заметок
   * (включая архивные и лежащие в корзине, чтобы после восстановления
   * заметка не возвращала старое имя папки); tombstone не трогаем */
  Store.prototype.renameFolder = function (from, to) {
    var self = this;
    var a = normFolder(from), b = normFolder(to);
    if (!a || !b) return false;
    var all = this.listFolders();
    if (all.indexOf(a) < 0) return false;
    if (a === b) return true;
    if (all.indexOf(b) >= 0) return false;
    var list = this._folderList().filter(function (f) { return f !== a; });
    list.push(b);
    this.vault.byType('note').forEach(function (n) {
      if (isTomb(n) || normFolder(n.folder) !== a) return;
      n.folder = b;
      self.vault.put(n, self.deviceId);
    });
    this.reindex();
    this._saveFolderList(list);
    this._changed('notes');
    return true;
  };

  /* удаление папки: заметки не удаляются, а переходят в «Без папки» */
  Store.prototype.deleteFolder = function (name) {
    var self = this;
    var nm = normFolder(name);
    if (!nm) return false;
    var list = this._folderList();
    var inList = list.indexOf(nm) >= 0;
    var moved = 0;
    this.vault.byType('note').forEach(function (n) {
      if (isTomb(n) || normFolder(n.folder) !== nm) return;
      if ((n.folder || '') === '') return;
      n.folder = '';
      self.vault.put(n, self.deviceId);
      moved++;
    });
    if (moved) this.reindex();
    if (inList) this._saveFolderList(list.filter(function (f) { return f !== nm; }));
    if (moved) this._changed('notes');
    return inList || moved > 0;
  };

  /* ============ граф (паутина) ============ */

  Store.prototype.addNode = function (opts) {
    opts = opts || {};
    var n = {
      id: U.id(), t: 'node',
      web: opts.web || 'main',
      label: opts.label || 'Узел',
      kind: opts.kind || 'note',
      color: opts.color || '',
      desc: opts.desc || '',
      x: opts.x !== undefined ? opts.x : 0,
      y: opts.y !== undefined ? opts.y : 0,
      created: U.now()
    };
    this.vault.put(n, this.deviceId);
    this.reindex();
    this._changed('graph');
    return n;
  };

  Store.prototype.updateNode = function (id, patch) {
    var n = this.vault.get(id);
    if (!n || n.t !== 'node') return null;
    ['label', 'kind', 'color', 'desc', 'x', 'y'].forEach(function (k) {
      if (patch[k] !== undefined) n[k] = patch[k];
    });
    this.vault.put(n, this.deviceId);
    if (patch.label !== undefined || patch.desc !== undefined || patch.kind !== undefined) this.reindex();
    this._changed('graph');
    return n;
  };

  Store.prototype.deleteNode = function (id) {
    var n = this.vault.get(id);
    if (!n || n.t !== 'node') return false;
    var self = this;
    n.del = 1;
    this.vault.put(n, this.deviceId);
    this.vault.byType('edge').forEach(function (e) {
      if (e.del) return;
      if (e.from === id || e.to === id) {
        e.del = 1;
        self.vault.put(e, self.deviceId);
      }
    });
    this.reindex();
    this._changed('graph');
    return true;
  };

  Store.prototype.addNodeEdge = function (from, to, rel, web) {
    if (from === to) return null;
    var nf = this.getNode(from);
    var e = { id: U.id(), t: 'edge', web: web || (nf && nf.web) || 'main', from: from, to: to, rel: rel || 'связь', created: U.now() };
    this.vault.put(e, this.deviceId);
    this._changed('graph');
    return e;
  };

  Store.prototype.updateEdge = function (id, patch) {
    var e = this.vault.get(id);
    if (!e || e.t !== 'edge') return null;
    if (patch.rel !== undefined) e.rel = patch.rel;
    this.vault.put(e, this.deviceId);
    this._changed('graph');
    return e;
  };

  Store.prototype.deleteEdge = function (id) {
    var e = this.vault.get(id);
    if (!e || e.t !== 'edge') return false;
    e.del = 1;
    this.vault.put(e, this.deviceId);
    this._changed('graph');
    return true;
  };

  Store.prototype.listNodes = function (web) {
    var list = this.vault.byType('node').filter(function (n) { return !n.del; });
    if (web !== undefined && web !== null) {
      list = list.filter(function (n) { return (n.web || 'main') === web; });
    }
    return list;
  };
  Store.prototype.listEdges = function (web) {
    var list = this.vault.byType('edge').filter(function (e) { return !e.del; });
    if (web !== undefined && web !== null) {
      list = list.filter(function (e) { return (e.web || 'main') === web; });
    }
    return list;
  };

  /* ============ Паутины (несколько независимых графов) ============
   * Список паутин хранится в настройке graphWebs; принадлежность узлов и
   * связей — поле web (у старых записей без web — паутина 'main'). */
  Store.prototype.listWebs = function () {
    var list = this.get('graphWebs', null);
    if (!Array.isArray(list) || !list.length) {
      return [{ id: 'main', name: 'Основная', created: 0 }];
    }
    return list;
  };
  Store.prototype.saveWebs = function (list) {
    /* копия без служебных ссылок — уходит в vault как обычное значение */
    var clean = list.map(function (w) { return { id: w.id, name: w.name, created: w.created || 0 }; });
    this.set('graphWebs', clean);
    this._changed('graph');
    return clean;
  };
  Store.prototype.addWeb = function (name) {
    var list = this.listWebs().slice();
    var w = { id: U.id(), name: (name || '').trim() || 'Паутина', created: U.now() };
    list.push(w);
    this.saveWebs(list);
    return w;
  };
  Store.prototype.renameWeb = function (id, name) {
    var list = this.listWebs().slice();
    var w = list.filter(function (x) { return x.id === id; })[0];
    if (!w) return null;
    w.name = (name || '').trim() || w.name;
    this.saveWebs(list);
    return w;
  };
  Store.prototype.deleteWeb = function (id) {
    var list = this.listWebs().slice();
    if (list.length <= 1) return false;
    var left = list.filter(function (x) { return x.id !== id; });
    if (left.length === list.length) return false;
    var self = this;
    this.vault.byType('node').forEach(function (n) {
      if (!n.del && (n.web || 'main') === id) {
        n.del = 1;
        self.vault.put(n, self.deviceId);
      }
    });
    this.vault.byType('edge').forEach(function (e) {
      if (!e.del && (e.web || 'main') === id) {
        e.del = 1;
        self.vault.put(e, self.deviceId);
      }
    });
    this.saveWebs(left);
    this.reindex();
    return true;
  };
  Store.prototype.getNode = function (id) {
    var n = this.vault.get(id);
    return n && n.t === 'node' && !n.del ? n : null;
  };

  Store.prototype.neighbors = function (id) {
    var out = [];
    this.listEdges().forEach(function (e) {
      if (e.from === id) out.push({ edge: e, node: e.to, dir: 'out' });
      else if (e.to === id) out.push({ edge: e, node: e.from, dir: 'in' });
    });
    return out;
  };

  /* BFS-путь между узлами (для «цепочки» расследования по паутине) */
  Store.prototype.findPath = function (a, b) {
    var adj = new Map();
    this.listEdges().forEach(function (e) {
      if (!adj.has(e.from)) adj.set(e.from, []);
      if (!adj.has(e.to)) adj.set(e.to, []);
      adj.get(e.from).push({ to: e.to, edge: e });
      adj.get(e.to).push({ to: e.from, edge: e });
    });
    var prev = new Map(); prev.set(a, null);
    var q = [a];
    while (q.length) {
      var cur = q.shift();
      if (cur === b) break;
      var ns = adj.get(cur) || [];
      for (var i = 0; i < ns.length; i++) {
        if (!prev.has(ns[i].to)) { prev.set(ns[i].to, { from: cur, edge: ns[i].edge }); q.push(ns[i].to); }
      }
    }
    if (!prev.has(b)) return null;
    var path = [], cur2 = b;
    while (cur2 !== a) {
      var p = prev.get(cur2);
      if (!p) return null;
      path.unshift({ from: p.from, to: cur2, edge: p.edge });
      cur2 = p.from;
    }
    return path;
  };

  /* ============ таблицы (как в Excel) — отдельный раздел, не заметки ============ */

  function sheetGrid(opts) {
    var cols = Math.max(1, parseInt(opts.cols, 10) || 4);
    var rows = Math.max(1, parseInt(opts.rows, 10) || 8);
    var src = Array.isArray(opts.data) ? opts.data : [];
    var data = [];
    for (var r = 0; r < rows; r++) {
      var row = Array.isArray(src[r]) ? src[r] : [];
      var out = [];
      for (var c = 0; c < cols; c++) out.push(row[c] == null ? '' : String(row[c]));
      data.push(out);
    }
    return { cols: cols, rows: rows, data: data };
  }

  /* ---- оформление таблицы из Excel (необязательные поля записи) ----
   * colWidths / rowHeights — массивы ширин столбцов и высот строк в px
   * (0 — размер по умолчанию); styles — палитра стилей ячеек
   * { b, i, u, st, bg, c, fs, al, va, wr, bd, nf }, cellStyles — карта "r,c" → индекс в styles.
   * st — зачёркнутый, va — по вертикали, wr — перенос по словам, bd —
   * рамка "верх-право-низ-лево" (толщина 0..3), nf — код формата Excel
   * ('@' — текст: значение не считается числом или формулой).
   * merges — объединённые ячейки [r0, c0, r1, c1]; xl — { book, name, no }:
   * книга Excel, имя листа в ней (для ссылок =Лист2!A1) и его номер.
   * Старые записи этих полей не имеют — таблицы выглядят как раньше. */
  function sheetSizes(arr, n, min, max) {
    if (!Array.isArray(arr)) return null;
    var out = [], any = false;
    for (var i = 0; i < n; i++) {
      var v = Number(arr[i]);
      if (isFinite(v) && v > 0) { out.push(Math.max(min, Math.min(max, Math.round(v)))); any = true; }
      else out.push(0);
    }
    return any ? out : null;
  }
  function sheetStyleList(arr) {
    if (!Array.isArray(arr)) return null;
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var s = arr[i];
      if (!s || typeof s !== 'object' || Array.isArray(s)) { out.push(null); continue; }
      var o = {};
      if (s.b) o.b = 1;
      if (s.i) o.i = 1;
      if (s.u) o.u = 1;
      if (typeof s.bg === 'string' && /^#[0-9a-fA-F]{6}$/.test(s.bg)) o.bg = s.bg.toLowerCase();
      if (typeof s.c === 'string' && /^#[0-9a-fA-F]{6}$/.test(s.c)) o.c = s.c.toLowerCase();
      if (typeof s.fs === 'number' && isFinite(s.fs) && s.fs >= 6 && s.fs <= 96) o.fs = Math.round(s.fs * 10) / 10;
      if (s.al === 'left' || s.al === 'center' || s.al === 'right') o.al = s.al;
      if (s.st) o.st = 1;
      if (s.wr) o.wr = 1;
      if (s.va === 'top' || s.va === 'center') o.va = s.va;
      if (typeof s.bd === 'string' && /^[0-3]{4}$/.test(s.bd) && s.bd !== '0000') o.bd = s.bd;
      if (typeof s.nf === 'string' && s.nf && s.nf.length <= 255 && !/[\x00-\x1F]/.test(s.nf)) o.nf = s.nf;
      out.push(Object.keys(o).length ? o : null);
    }
    return out.length ? out : null;
  }
  function sheetCellStyles(map, styles, cols, rows) {
    if (!map || typeof map !== 'object' || Array.isArray(map) || !styles) return null;
    var out = {}, keys = Object.keys(map), n = 0;
    for (var i = 0; i < keys.length; i++) {
      var m = /^(\d+),(\d+)$/.exec(keys[i]);
      if (!m) continue;
      var r = parseInt(m[1], 10), c = parseInt(m[2], 10);
      if (r >= rows || c >= cols) continue;
      var idx = map[keys[i]];
      if (typeof idx === 'number' && idx >= 0 && idx < styles.length && styles[idx]) { out[r + ',' + c] = idx; n++; }
    }
    return n ? out : null;
  }
  /* объединения: внутри листа, больше одной ячейки, без пересечений */
  function sheetMerges(arr, cols, rows) {
    if (!Array.isArray(arr)) return null;
    var out = [], byRow = {};
    arr.forEach(function (m) {
      if (!Array.isArray(m) || m.length !== 4) return;
      for (var i = 0; i < 4; i++) if (typeof m[i] !== 'number' || m[i] < 0 || Math.floor(m[i]) !== m[i]) return;
      var r0 = m[0], c0 = m[1], r1 = Math.min(m[2], rows - 1), c1 = Math.min(m[3], cols - 1);
      if (r1 < r0 || c1 < c0 || (r0 === r1 && c0 === c1)) return;
      var r;
      for (r = r0; r <= r1; r++) if ((byRow[r] || []).some(function (p) { return p[0] <= c1 && p[1] >= c0; })) return;
      for (r = r0; r <= r1; r++) (byRow[r] = byRow[r] || []).push([c0, c1]);
      out.push([r0, c0, r1, c1]);
    });
    return out.length ? out : null;
  }
  function sheetExtras(dst, src, cols, rows) {
    if (!src) return dst;
    if (src.merges !== undefined) {
      var mg = sheetMerges(src.merges, cols, rows);
      if (mg) dst.merges = mg; else delete dst.merges;
    }
    if (src.xl !== undefined) {
      var xl = src.xl;
      if (xl && typeof xl.book === 'string' && xl.book && typeof xl.name === 'string' && xl.name) {
        dst.xl = { book: xl.book, name: xl.name };
        if (typeof xl.no === 'number' && xl.no >= 0) dst.xl.no = Math.floor(xl.no);
      }
      else delete dst.xl;
    }
    if (src.colWidths !== undefined) {
      var cw = sheetSizes(src.colWidths, cols, 8, 1600);
      if (cw) dst.colWidths = cw; else delete dst.colWidths;
    }
    if (src.rowHeights !== undefined) {
      var rh = sheetSizes(src.rowHeights, rows, 8, 1600);
      if (rh) dst.rowHeights = rh; else delete dst.rowHeights;
    }
    if (src.styles !== undefined || src.cellStyles !== undefined) {
      var st = src.styles !== undefined ? sheetStyleList(src.styles) : (dst.styles || null);
      var cs = sheetCellStyles(src.cellStyles, st, cols, rows);
      if (st && cs) { dst.styles = st; dst.cellStyles = cs; }
      else { delete dst.styles; delete dst.cellStyles; }
    }
    return dst;
  }

  Store.prototype.createSheet = function (opts) {
    opts = opts || {};
    var g = sheetGrid(opts);
    var s = {
      id: U.id(), t: 'sheet', title: opts.title || '',
      cols: g.cols, rows: g.rows, data: g.data, created: U.now()
    };
    sheetExtras(s, opts, g.cols, g.rows);
    this.vault.put(s, this.deviceId);
    this.reindex();
    this._changed('sheets');
    return s;
  };

  Store.prototype.getSheet = function (id) {
    var s = this.vault.get(id);
    return s && s.t === 'sheet' && !s.del ? s : null;
  };

  Store.prototype.listSheets = function () {
    /* порядок — по времени создания (как у цепочек): карточка не прыгает,
     * пока пользователь редактирует название/ячейки */
    return this.vault.byType('sheet').filter(function (s) { return !s.del; })
      .sort(function (a, b) {
        var ca = a.created || a.ts || 0, cb = b.created || b.ts || 0;
        if (cb !== ca) return cb - ca;
        return (b.ts || 0) - (a.ts || 0);
      });
  };

  /* Лист, на который указывает имя в формуле таблицы from: сначала листы той
   * же книги Excel, затем любая таблица с таким названием. */
  Store.prototype.sheetByName = function (name, from) {
    var key = String(name).trim().toLowerCase(), list = this.listSheets(), i, s;
    if (from && from.xl) {
      for (i = 0; i < list.length; i++) {
        s = list[i];
        if (s.xl && s.xl.book === from.xl.book && s.xl.name.toLowerCase() === key) return s;
      }
    }
    for (i = 0; i < list.length; i++) if (String(list[i].title || '').trim().toLowerCase() === key) return list[i];
    return null;
  };

  Store.prototype.updateSheet = function (id, patch) {
    var s = this.getSheet(id);
    if (!s) return null;
    if (patch.title !== undefined) s.title = String(patch.title);
    if (patch.cols !== undefined || patch.rows !== undefined || patch.data !== undefined) {
      var g = sheetGrid({
        cols: patch.cols !== undefined ? patch.cols : s.cols,
        rows: patch.rows !== undefined ? patch.rows : s.rows,
        data: patch.data !== undefined ? patch.data : s.data
      });
      s.cols = g.cols; s.rows = g.rows; s.data = g.data;
      if (s.merges && patch.merges === undefined) sheetExtras(s, { merges: s.merges }, s.cols, s.rows);
    }
    if (patch.merges !== undefined || patch.colWidths !== undefined || patch.rowHeights !== undefined || patch.styles !== undefined || patch.cellStyles !== undefined) {
      sheetExtras(s, patch, s.cols, s.rows);
    }
    this.vault.put(s, this.deviceId);
    this._changed('sheets');
    return s;
  };

  Store.prototype.deleteSheet = function (id) {
    var s = this.getSheet(id);
    if (!s) return false;
    s.del = 1;
    this.vault.put(s, this.deviceId);
    this.reindex();
    this._changed('sheets');
    return true;
  };

  /* ============ цепочки ============ */

  Store.prototype.createChain = function (opts) {
    opts = opts || {};
    var c = { id: U.id(), t: 'chain', title: opts.title || 'Цепочка', desc: opts.desc || '', items: [], created: U.now() };
    this.vault.put(c, this.deviceId);
    this.reindex();
    this._changed('chains');
    return c;
  };

  Store.prototype.getChain = function (id) {
    var c = this.vault.get(id);
    return c && c.t === 'chain' && !c.del ? c : null;
  };

  Store.prototype.listChains = function () {
    /* Порядок — по времени создания, а не по последнему изменению: иначе
     * карточка «прыгает» наверх, пока пользователь печатает название или
     * комментарий, и в списке нескольких цепочек теряется ориентир. */
    return this.vault.byType('chain').filter(function (c) { return !c.del; })
      .sort(function (a, b) {
        var ca = a.created || a.ts || 0, cb = b.created || b.ts || 0;
        if (cb !== ca) return cb - ca;
        return (b.ts || 0) - (a.ts || 0);
      });
  };

  Store.prototype.updateChain = function (id, patch) {
    var c = this.getChain(id);
    if (!c) return null;
    if (patch.title !== undefined) c.title = patch.title;
    if (patch.desc !== undefined) c.desc = patch.desc;
    this.vault.put(c, this.deviceId);
    this._changed('chains');
    return c;
  };

  Store.prototype.deleteChain = function (id) {
    var c = this.getChain(id);
    if (!c) return false;
    c.del = 1;
    this.vault.put(c, this.deviceId);
    this.reindex();
    this._changed('chains');
    return true;
  };

  Store.prototype.chainAddItem = function (chainId, item) {
    var c = this.getChain(chainId);
    if (!c) return null;
    var it = {
      ref: item.ref || '',         /* id заметки или узла */
      refType: item.refType || '', /* 'note' | 'node' */
      comment: item.comment || '',
      status: item.status || 'todo' /* todo | done | lead */
    };
    c.items.push(it);
    this.vault.put(c, this.deviceId);
    this._changed('chains');
    return it;
  };

  Store.prototype.chainUpdateItem = function (chainId, idx, patch) {
    var c = this.getChain(chainId);
    if (!c || !c.items[idx]) return null;
    var it = c.items[idx];
    ['comment', 'status', 'ref', 'refType'].forEach(function (k) {
      if (patch[k] !== undefined) it[k] = patch[k];
    });
    this.vault.put(c, this.deviceId);
    this._changed('chains');
    return it;
  };

  Store.prototype.chainRemoveItem = function (chainId, idx) {
    var c = this.getChain(chainId);
    if (!c || idx < 0 || idx >= c.items.length) return false;
    c.items.splice(idx, 1);
    this.vault.put(c, this.deviceId);
    this._changed('chains');
    return true;
  };

  Store.prototype.chainMoveItem = function (chainId, from, to) {
    var c = this.getChain(chainId);
    if (!c || from < 0 || from >= c.items.length || to < 0 || to >= c.items.length) return false;
    var it = c.items.splice(from, 1)[0];
    c.items.splice(to, 0, it);
    this.vault.put(c, this.deviceId);
    this._changed('chains');
    return true;
  };

  /* ============ экспорт/импорт выбранных данных (.ncdata) ============ */
  /* Формат файла обмена (обычный JSON, UTF-8):
   * { app:'NoteClean', kind:'dataxfer', v:1, exportedAt, appVersion?, profile?,
   *   notes:[...], sheets:[...], chains:[...],
   *   webs:[{id,name,created}], nodes:[...], edges:[...] }
   * Экспортируются только выбранные разделы и записи: значение true — весь
   * раздел, массив id — только эти записи (см. dxPick). notes — заметки
   * профиля, кроме корзины и tombstone (включая архив); sheets — таблицы;
   * chains — цепочки; webs — выбранные паутины + их узлы и связи (только не
   * удалённые; связь попадает в файл, если обе её вершины тоже в выборке).
   * Импорт ДОБАВЛЯЕТ записи в текущий профиль (не заменяет
   * существующие): каждой записи выдаётся новый id, ссылки шагов цепочек
   * (ref) и концы связей паутин (from/to) переназначаются на новые id.
   * Web id по возможности сохраняются (паутина с тем же id переиспользуется),
   * иначе паутина создаётся. Все поля проходят проверку типов; длина текста
   * не ограничивается и не обрезается. */

  function dxStr(v) {
    if (v == null) return '';
    return typeof v === 'string' ? v : (typeof v === 'number' && isFinite(v) ? String(v) : '');
  }
  function dxNum(v, def) {
    return (typeof v === 'number' && isFinite(v)) ? v : def;
  }
  function dxTags(v) {
    if (!Array.isArray(v)) return [];
    var out = [], i;
    for (i = 0; i < v.length; i++) {
      var t = dxStr(v[i]);
      if (t) out.push(t);
    }
    return out;
  }
  function dxAtt(src) {
    if (!src || typeof src !== 'object' || Array.isArray(src)) return null;
    var out = null, keys = Object.keys(src), i;
    for (i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (!/^[A-Za-z0-9_-]{1,60}$/.test(k) || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      var a = src[k];
      if (!a || typeof a !== 'object' || Array.isArray(a)) continue;
      var d = typeof a.d === 'string' ? a.d : '';
      if (!d) continue;
      if (!out) out = {};
      out[k] = { n: dxStr(a.n), m: dxStr(a.m), d: d };
    }
    return out;
  }
  function dxId(s) {
    return typeof s === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(s) ? s : '';
  }
  /* Выбор записей для экспорта: false/undefined — раздел не нужен;
   * true — весь раздел; массив id — только перечисленные записи. */
  function dxPick(v) {
    if (!v) return null;
    if (!Array.isArray(v)) return function () { return true; };
    var want = Object.create(null), i;
    for (i = 0; i < v.length; i++) {
      if (typeof v[i] === 'string' && v[i]) want[v[i]] = 1;
    }
    return function (id) { return want[id] === 1; };
  }

  Store.prototype.exportData = function (sel) {
    sel = sel || {};
    var out = { app: 'NoteClean', kind: 'dataxfer', v: 1, exportedAt: U.now() };
    var pickNotes = dxPick(sel.notes), pickSheets = dxPick(sel.sheets);
    var pickChains = dxPick(sel.chains), pickWebs = dxPick(sel.webs);
    if (pickNotes) {
      out.notes = this.vault.byType('note').filter(function (n) {
        return !n.del && !isTomb(n) && pickNotes(n.id);
      }).sort(function (a, b) {
        return (a.created || 0) - (b.created || 0) || (a.ts || 0) - (b.ts || 0);
      }).map(function (n) {
        var o = {
          id: n.id, title: dxStr(n.title), body: dxStr(n.body),
          tags: dxTags(n.tags), folder: dxStr(n.folder),
          pinned: n.pinned ? 1 : 0, created: n.created || 0
        };
        if (n.arch) o.arch = 1;
        if (n.att && typeof n.att === 'object') {
          o.att = dxAtt(n.att);
        }
        return o;
      });
    }
    if (pickSheets) {
      out.sheets = this.listSheets().filter(function (s) { return pickSheets(s.id); }).map(function (s) {
        var o = {
          id: s.id, title: s.title || '', cols: s.cols, rows: s.rows,
          data: s.data || [], created: s.created || 0
        };
        if (s.colWidths && s.colWidths.length) o.colWidths = s.colWidths.slice();
        if (s.rowHeights && s.rowHeights.length) o.rowHeights = s.rowHeights.slice();
        if (s.styles && s.cellStyles) { o.styles = s.styles; o.cellStyles = s.cellStyles; }
        if (s.merges) o.merges = s.merges;
        if (s.xl) o.xl = s.xl;
        return o;
      });
    }
    if (pickChains) {
      out.chains = this.listChains().filter(function (c) { return pickChains(c.id); }).map(function (c) {
        return {
          id: c.id, title: c.title || '', desc: c.desc || '',
          items: (c.items || []).map(function (it) {
            return {
              ref: it.ref || '', refType: it.refType || '',
              comment: it.comment || '', status: it.status || 'todo'
            };
          }),
          created: c.created || 0
        };
      });
    }
    if (pickWebs) {
      var webs = this.listWebs().filter(function (w) { return pickWebs(w.id); });
      var webIds = Object.create(null);
      webs.forEach(function (w) { webIds[w.id] = 1; });
      var nodes = this.vault.byType('node').filter(function (n) {
        return !n.del && webIds[n.web || 'main'];
      });
      var nodeIds = Object.create(null);
      nodes.forEach(function (n) { nodeIds[n.id] = 1; });
      out.webs = webs.map(function (w) {
        return { id: w.id, name: w.name || '', created: w.created || 0 };
      });
      out.nodes = nodes.map(function (n) {
        return {
          id: n.id, web: n.web || 'main', label: n.label || '', kind: n.kind || 'note',
          color: n.color || '', desc: n.desc || '', x: n.x || 0, y: n.y || 0,
          created: n.created || 0
        };
      });
      out.edges = this.vault.byType('edge').filter(function (e) {
        return !e.del && webIds[e.web || 'main'] && nodeIds[e.from] && nodeIds[e.to];
      }).map(function (e) {
        return {
          id: e.id, web: e.web || 'main', from: e.from, to: e.to,
          rel: e.rel || '', created: e.created || 0
        };
      });
    }
    return out;
  };

  Store.prototype.importData = function (payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('Файл не похож на экспорт данных NoteClean');
    }
    if (payload.app !== 'NoteClean' || payload.kind !== 'dataxfer' || payload.v !== 1) {
      throw new Error('Неподдерживаемый формат файла экспорта данных');
    }
    var fields = ['notes', 'sheets', 'chains', 'webs', 'nodes', 'edges'];
    var present = false, fi;
    for (fi = 0; fi < fields.length; fi++) {
      var fv = payload[fields[fi]];
      if (fv === undefined) continue;
      if (!Array.isArray(fv)) throw new Error('Неподдерживаемый формат файла экспорта данных');
      present = true;
    }
    if (!present) throw new Error('Файл не содержит данных NoteClean');

    var vault = this.vault, now = U.now();
    var res = { notes: 0, sheets: 0, chains: 0, webs: 0, nodes: 0, edges: 0 };
    var noteMap = Object.create(null), nodeMap = Object.create(null);
    var webKnown = Object.create(null), webMap = Object.create(null);
    var webList = this.listWebs().map(function (w) {
      return { id: w.id, name: w.name || 'Паутина', created: w.created || 0 };
    });
    webList.forEach(function (w) { webKnown[w.id] = 1; });
    var webChanged = false;

    function freshId() {
      var id;
      do { id = U.id(); } while (vault.get(id) || webKnown[id]); /* webKnown: не занять id паутины */
      return id;
    }
    function ensureWeb(srcId, fallbackName, created) {
      var sid = dxId(srcId);
      /* некорректный/пустой id паутины в файле — кладём в первую паутину профиля */
      if (!sid) return webList[0].id;
      if (Object.prototype.hasOwnProperty.call(webMap, sid)) return webMap[sid];
      if (webKnown[sid]) {
        webMap[sid] = sid;
        if (created !== undefined) res.webs++;
        return sid;
      }
      webList.push({ id: sid, name: dxStr(fallbackName) || 'Паутина', created: dxNum(created, now) || now });
      webKnown[sid] = 1;
      webMap[sid] = sid;
      webChanged = true;
      res.webs++;
      return sid;
    }

    /* --- паутины (список) --- */
    var i, j, arr;
    arr = payload.webs || [];
    for (i = 0; i < arr.length; i++) {
      var w = arr[i];
      if (!w || typeof w !== 'object' || Array.isArray(w)) continue;
      var wid = dxId(w.id);
      if (!wid) continue;
      if (!Object.prototype.hasOwnProperty.call(webMap, wid)) {
        if (webKnown[wid]) { webMap[wid] = wid; res.webs++; }
        else {
          webList.push({ id: wid, name: dxStr(w.name) || 'Паутина', created: dxNum(w.created, now) || now });
          webKnown[wid] = 1;
          webMap[wid] = wid;
          webChanged = true;
          res.webs++;
        }
      }
    }

    /* --- заметки --- */
    arr = payload.notes || [];
    for (i = 0; i < arr.length; i++) {
      var sn = arr[i];
      if (!sn || typeof sn !== 'object' || Array.isArray(sn)) continue;
      var note = {
        id: freshId(), t: 'note',
        title: dxStr(sn.title), body: dxStr(sn.body),
        tags: dxTags(sn.tags), folder: dxStr(sn.folder),
        pinned: (sn.pinned === 1 || sn.pinned === true) ? 1 : 0,
        created: dxNum(sn.created, now) || now
      };
      if (sn.arch === 1 || sn.arch === true) note.arch = 1;
      var att = dxAtt(sn.att);
      if (att && Object.keys(att).length) note.att = att;
      var oldNoteId = dxId(sn.id);
      vault.put(note, this.deviceId);
      if (oldNoteId) noteMap[oldNoteId] = note.id;
      res.notes++;
    }

    /* --- таблицы --- */
    arr = payload.sheets || [];
    var bookMap = Object.create(null);
    for (i = 0; i < arr.length; i++) {
      var ss = arr[i];
      if (!ss || typeof ss !== 'object' || Array.isArray(ss)) continue;
      var srcData = Array.isArray(ss.data) ? ss.data : [];
      var data = [];
      for (j = 0; j < srcData.length; j++) {
        var row = Array.isArray(srcData[j]) ? srcData[j] : [];
        var outRow = [];
        for (var k = 0; k < row.length; k++) outRow.push(dxStr(row[k]));
        data.push(outRow);
      }
      var g = sheetGrid({ cols: dxNum(ss.cols, 4), rows: dxNum(ss.rows, 8), data: data });
      var sheet = {
        id: freshId(), t: 'sheet', title: dxStr(ss.title) || 'Новая таблица',
        cols: g.cols, rows: g.rows, data: g.data, created: dxNum(ss.created, now) || now
      };
      sheetExtras(sheet, ss, g.cols, g.rows);
      /* своя «книга» у каждого импорта: ссылки ведут на импортированные копии */
      if (sheet.xl) sheet.xl.book = bookMap[sheet.xl.book] || (bookMap[sheet.xl.book] = freshId());
      vault.put(sheet, this.deviceId);
      res.sheets++;
    }

    /* --- паутина: узлы и связи --- */
    arr = payload.nodes || [];
    for (i = 0; i < arr.length; i++) {
      var snode = arr[i];
      if (!snode || typeof snode !== 'object' || Array.isArray(snode)) continue;
      var webSrc = snode.web === undefined || snode.web === null || snode.web === '' ? 'main' : snode.web;
      var targetWeb = ensureWeb(webSrc, webSrc === 'main' ? 'Основная' : 'Импортированная паутина', undefined);
      var node = {
        id: freshId(), t: 'node', web: targetWeb,
        label: dxStr(snode.label) || 'Узел',
        kind: dxStr(snode.kind) || 'note',
        color: dxStr(snode.color), desc: dxStr(snode.desc),
        x: dxNum(snode.x, 0), y: dxNum(snode.y, 0),
        created: dxNum(snode.created, now) || now
      };
      var oldNodeId = dxId(snode.id);
      vault.put(node, this.deviceId);
      if (oldNodeId) nodeMap[oldNodeId] = node.id;
      res.nodes++;
    }
    arr = payload.edges || [];
    for (i = 0; i < arr.length; i++) {
      var se = arr[i];
      if (!se || typeof se !== 'object' || Array.isArray(se)) continue;
      var fromOld = dxId(se.from), toOld = dxId(se.to);
      var fromNew = fromOld && nodeMap[fromOld], toNew = toOld && nodeMap[toOld];
      if (!fromNew || !toNew || fromNew === toNew) continue;
      var edgeWebSrc = se.web === undefined || se.web === null || se.web === '' ? 'main' : se.web;
      var edgeWeb = webMap[dxId(edgeWebSrc)] || webMap[String(edgeWebSrc)] || vault.get(fromNew).web || 'main';
      var edge = {
        id: freshId(), t: 'edge', web: edgeWeb, from: fromNew, to: toNew,
        rel: dxStr(se.rel) || 'связь', created: dxNum(se.created, now) || now
      };
      vault.put(edge, this.deviceId);
      res.edges++;
    }

    /* --- цепочки (после заметок и узлов: ссылки переназначаются) --- */
    arr = payload.chains || [];
    for (i = 0; i < arr.length; i++) {
      var sc = arr[i];
      if (!sc || typeof sc !== 'object' || Array.isArray(sc)) continue;
      var items = [];
      var srcItems = Array.isArray(sc.items) ? sc.items : [];
      for (j = 0; j < srcItems.length; j++) {
        var it = srcItems[j];
        if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
        var refOld = dxId(it.ref);
        var refNew = '', refType = '';
        if (refOld) {
          if (it.refType === 'node' && nodeMap[refOld]) { refNew = nodeMap[refOld]; refType = 'node'; }
          else if (noteMap[refOld]) { refNew = noteMap[refOld]; refType = 'note'; }
          else if (nodeMap[refOld]) { refNew = nodeMap[refOld]; refType = 'node'; }
        }
        var status = (it.status === 'done' || it.status === 'lead') ? it.status : 'todo';
        items.push({
          ref: refNew, refType: refType,
          comment: dxStr(it.comment), status: status
        });
      }
      var chain = {
        id: freshId(), t: 'chain',
        title: dxStr(sc.title) || 'Цепочка',
        desc: dxStr(sc.desc), items: items,
        created: dxNum(sc.created, now) || now
      };
      vault.put(chain, this.deviceId);
      res.chains++;
    }

    if (webChanged) {
      var rec = vault.get('set:graphWebs');
      if (!rec) { rec = { id: 'set:graphWebs', t: 'setting', k: 'graphWebs' }; }
      rec.val = webList;
      vault.put(rec, this.deviceId);
    }
    if (res.notes || res.sheets || res.chains || res.nodes || res.edges || webChanged) {
      this.reindex();
      this._changed('dataxfer');
    }
    return res;
  };


  /* ============ настройки (синхронизируются) ============ */

  Store.prototype.get = function (k, def) {
    var r = this.vault.get('set:' + k);
    return r && r.t === 'setting' ? r.val : def;
  };
  Store.prototype.set = function (k, val) {
    var r = this.vault.get('set:' + k);
    if (!r) { r = { id: 'set:' + k, t: 'setting', k: k }; }
    r.val = val;
    this.vault.put(r, this.deviceId);
    this._changed('settings');
    return val;
  };

  /* ============ конфликты (вызывает sync) ============ */
  /* Равная версия и разное содержимое: победителя по deviceId НЕТ — ключ
   * устройства пир может подобрать заранее и выигрывать конфликты. Вместо
   * этого обе версии сохраняются как конфликтные копии с детерминированными
   * id (от хеша содержимого), исходная запись удаляется. На обеих сторонах
   * получается одинаковый набор копий, ничего не теряется. Возвращает
   * {remove, copies}. */
  Store.prototype.resolveConflict = function (id, localObj, localHash, remoteObj, remoteHash) {
    function copyOf(obj, hash) {
      var c = JSON.parse(JSON.stringify(obj));
      delete c.h;
      var suffix = '~c' + U.hex(U.b64decode(hash));
      var base = String(obj.id || id);
      if (base.length + suffix.length > 120) base = base.slice(0, 120 - suffix.length);
      c.id = base + suffix;
      c.conf = 1;
      c.ts = obj.ts || 0; /* детерминированно на обеих сторонах */
      return c;
    }
    return {
      remove: id,
      copies: [copyOf(localObj, localHash), copyOf(remoteObj, remoteHash)]
    };
  };

  NC.store = Store;
})(typeof globalThis !== 'undefined' ? globalThis : this);
