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
      /* архивные заметки не участвуют в поиске (запрос №17) */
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

  /* ============ архив заметок (запрос №17) ============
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

  Store.prototype.listFolders = function () {
    var set = new Set();
    this.vault.byType('note').forEach(function (n) {
      if (!n.del && !n.arch && n.folder) set.add(n.folder);
    });
    return Array.from(set).sort();
  };

  Store.prototype.listTags = function () {
    var set = new Set();
    this.vault.byType('note').forEach(function (n) {
      if (!n.del && !n.arch && n.tags) n.tags.forEach(function (t) { set.add(t); });
    });
    return Array.from(set).sort();
  };

  Store.prototype.renameFolder = function (from, to) {
    var self = this;
    this.vault.byType('note').forEach(function (n) {
      if (n.del || (n.folder || '') !== from) return;
      n.folder = to;
      self.vault.put(n, self.deviceId);
    });
    this.reindex();
    this._changed('notes');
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
    var cols = Math.max(1, Math.min(26, parseInt(opts.cols, 10) || 4));
    var rows = Math.max(1, Math.min(500, parseInt(opts.rows, 10) || 8));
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

  Store.prototype.createSheet = function (opts) {
    opts = opts || {};
    var g = sheetGrid(opts);
    var s = {
      id: U.id(), t: 'sheet', title: opts.title || '',
      cols: g.cols, rows: g.rows, data: g.data, created: U.now()
    };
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
