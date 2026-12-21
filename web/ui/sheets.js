/* NoteClean UI — sheets.js: раздел «Таблицы» — электронные таблицы «как в Excel»
 *
 * Таблица — самостоятельная запись профиля (t:'sheet'; шифруется и
 * синхронизируется как заметки): название, cols, rows, data[r][c].
 * Это ОТДЕЛЬНЫЙ раздел, а не заметка. Таблиц может быть несколько: список
 * слева (на телефоне — экран списка и экран таблицы), «+ Новая» создаёт ещё
 * одну. Редактор — сетка как в Excel: столбцы A, B, C…, нумерация строк,
 * Enter — к ячейке ниже (на последней строке добавляет новую), Tab — к
 * следующей ячейке. Кнопки «+ Строка», «+ Столбец», «− Строка»,
 * «− Столбец». Ячейки автосохраняются (debounce 400 мс, blur — сразу).
 *
 * Формулы (как в Excel): ячейка, начинающаяся с «=»:
 *   =A1+B1, =(A1+B1)*2, =SUM(A1:A5), =AVERAGE(A1:A5), =MIN(...), =MAX(...),
 *   =COUNT(...), =PRODUCT(...), =ROUND(A1;2), =ABS(A1), =SQRT(A1),
 *   =INT(A1), =MOD(A1;3), =POWER(A1;2), =IF(A1>10;1;0);
 *   операторы + - * / ^, сравнения = <> < > <= >=, скобки, ссылки A1,
 *   диапазоны A1:B5 в аргументах функций. В покое ячейка показывает
 *   результат, при нажатии — исходную формулу. Ошибки: #DIV/0!, #VALUE!,
 *   #NAME?, #REF!, #NUM!, #CIRC!. Хранится/синхронизируется исходный текст. */
(function (global) {
  'use strict';
  var NC = global.NC;
  var App = global.App;
  var $ = App.$;

  var openId = null;
  var saveTimer = null;

  function colLetter(c) {
    var s = '';
    c = c + 1;
    while (c > 0) {
      var r = (c - 1) % 26;
      s = String.fromCharCode(65 + r) + s;
      c = Math.floor((c - 1) / 26);
    }
    return s;
  }

  function sizeText(s) {
    return (s.rows || 0) + ' × ' + (s.cols || 0);
  }

  function cellCoord(inp) {
    var a = inp.getAttribute('data-rc').split(',');
    return { r: parseInt(a[0], 10), c: parseInt(a[1], 10) };
  }
  function cellRaw(s, r, c) {
    return (s.data && s.data[r] && s.data[r][c] != null) ? String(s.data[r][c]) : '';
  }
  function isFormula(raw) { return /^\s*=/.test(raw); }

  /* ================= формулы (как в Excel) ================= */
  function ferr(code) {
    var e = new Error(code);
    e.code = code;
    throw e;
  }
  var RE_REF = /^\$?([A-Za-z]{1,3})\$?(\d{1,5})$/;
  function isRefTok(tok) { return RE_REF.test(String(tok || '')); }
  function refCoord(tok) {
    var m = RE_REF.exec(tok);
    if (!m) ferr('#REF!');
    var s = m[1].toUpperCase(), c = 0;
    for (var i = 0; i < s.length; i++) c = c * 26 + (s.charCodeAt(i) - 64);
    return { r: parseInt(m[2], 10) - 1, c: c - 1 };
  }
  function parseNumOrNull(v) {
    v = String(v == null ? '' : v).trim();
    if (!/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(v)) return null;
    return Number(v);
  }
  function formatNum(n) {
    if (!isFinite(n)) ferr('#NUM!');
    var r = Math.round(n * 1e10) / 1e10;
    return String(r);
  }
  function safeNumStr(n) {
    try { return formatNum(n); } catch (e) { return '#NUM!'; }
  }

  function tokenize(src) {
    var out = [], i = 0, n = src.length;
    while (i < n) {
      var ch = src.charAt(i);
      if (/\s/.test(ch)) { i++; continue; }
      if (/[0-9.]/.test(ch)) {
        var m = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(src.slice(i));
        if (!m) ferr('#VALUE!');
        out.push({ t: 'num', v: parseFloat(m[0]) });
        i += m[0].length;
        continue;
      }
      if (ch === '$' || /[A-Za-z_]/.test(ch)) {
        var m2 = /^(\$?[A-Za-z]{1,3}\$?\d{1,5}|[A-Za-z_][A-Za-z0-9_]*)/.exec(src.slice(i));
        if (!m2) ferr('#VALUE!');
        out.push({ t: 'id', v: m2[0] });
        i += m2[0].length;
        continue;
      }
      if (ch === '"') {
        var j = i + 1, str = '';
        while (j < n && src.charAt(j) !== '"') { str += src.charAt(j); j++; }
        if (j >= n) ferr('#VALUE!');
        out.push({ t: 'str', v: str });
        i = j + 1;
        continue;
      }
      var two = src.slice(i, i + 2);
      if (two === '<>' || two === '<=' || two === '>=') { out.push({ t: 'op', v: two }); i += 2; continue; }
      if ('+-*/^(),;:<>='.indexOf(ch) >= 0) { out.push({ t: 'op', v: ch === ';' ? ',' : ch }); i++; continue; }
      ferr('#VALUE!');
    }
    return out;
  }

  function callFunc(name, args, ctx) {
    var fn = name.toUpperCase();
    function nums() {
      var out = [];
      args.forEach(function (a) {
        if (a.k === 'rng') {
          ctx.each(a.a, a.b, function (v) {
            if (v.k === 'e') ferr(v.v);
            if (v.k === 'n') out.push(v.v);
          });
        } else {
          if (a.k === 'e') ferr(a.v);
          if (a.k === 'n') out.push(a.v);
          else if (a.k === 'empty') out.push(0);
          else if (a.k === 's') { var x = parseNumOrNull(a.v); if (x !== null) out.push(x); }
        }
      });
      return out;
    }
    function argNum(i) {
      if (!args[i]) ferr('#VALUE!');
      var a = args[i];
      if (a.k === 'e') ferr(a.v);
      if (a.k === 'n') return a.v;
      if (a.k === 'empty') return 0;
      if (a.k === 's') { var x = parseNumOrNull(a.v); if (x !== null) return x; }
      ferr('#VALUE!');
    }
    function sum(a) { return a.reduce(function (s, x) { return s + x; }, 0); }
    switch (fn) {
      case 'SUM': return { k: 'n', v: sum(nums()) };
      case 'AVERAGE': case 'AVG': {
        var a1 = nums();
        if (!a1.length) ferr('#DIV/0!');
        return { k: 'n', v: sum(a1) / a1.length };
      }
      case 'MIN': { var a2 = nums(); return { k: 'n', v: a2.length ? Math.min.apply(null, a2) : 0 }; }
      case 'MAX': { var a3 = nums(); return { k: 'n', v: a3.length ? Math.max.apply(null, a3) : 0 }; }
      case 'COUNT': return { k: 'n', v: nums().length };
      case 'PRODUCT': { var a4 = nums(); return { k: 'n', v: a4.reduce(function (s, x) { return s * x; }, 1) }; }
      case 'ROUND': {
        var x = argNum(0), d = args.length > 1 ? Math.round(argNum(1)) : 0;
        var f = Math.pow(10, d);
        return { k: 'n', v: Math.round(x * f) / f };
      }
      case 'ABS': return { k: 'n', v: Math.abs(argNum(0)) };
      case 'SQRT': { var v = argNum(0); if (v < 0) ferr('#NUM!'); return { k: 'n', v: Math.sqrt(v) }; }
      case 'INT': return { k: 'n', v: Math.floor(argNum(0)) };
      case 'MOD': { var m1 = argNum(0), m2 = argNum(1); if (!m2) ferr('#DIV/0!'); return { k: 'n', v: m1 % m2 }; }
      case 'POWER': return { k: 'n', v: Math.pow(argNum(0), argNum(1)) };
      case 'IF': {
        if (!args[0]) ferr('#VALUE!');
        var cond = args[0];
        if (cond.k === 'e') ferr(cond.v);
        var cv;
        if (cond.k === 'n') cv = cond.v;
        else if (cond.k === 'empty') cv = 0;
        else { var cn = parseNumOrNull(cond.v); cv = cn === null ? 0 : cn; }
        return cv ? (args[1] || { k: 'n', v: 1 }) : (args[2] || { k: 'n', v: 0 });
      }
      default: ferr('#NAME?');
    }
  }

  function evalTokens(tokens, ctx) {
    var p = 0;
    function peek() { return tokens[p]; }
    function eat(v) { var x = tokens[p]; if (x && x.t === 'op' && x.v === v) { p++; return true; } return false; }
    function expect(v) { if (!eat(v)) ferr('#VALUE!'); }
    function toNum(a) {
      if (a.k === 'e') ferr(a.v);
      if (a.k === 'n') return a.v;
      if (a.k === 'empty') return 0;
      if (a.k === 's') { var x = parseNumOrNull(a.v); if (x !== null) return x; }
      ferr('#VALUE!');
    }
    function prim() {
      var tk = tokens[p];
      if (!tk) ferr('#VALUE!');
      if (tk.t === 'num') { p++; return { k: 'n', v: tk.v }; }
      if (tk.t === 'str') { p++; return { k: 's', v: tk.v }; }
      if (tk.t === 'op' && tk.v === '(') { p++; var e = cmpr(); expect(')'); return e; }
      if (tk.t === 'id') {
        p++;
        var name = tk.v;
        if (peek() && peek().t === 'op' && peek().v === '(') {
          p++;
          var args = [];
          if (!(peek() && peek().t === 'op' && peek().v === ')')) {
            for (;;) {
              var a = peek(), b = tokens[p + 1], cc = tokens[p + 2];
              if (a && a.t === 'id' && isRefTok(a.v) && b && b.t === 'op' && b.v === ':' && cc && cc.t === 'id' && isRefTok(cc.v)) {
                args.push({ k: 'rng', a: refCoord(a.v), b: refCoord(cc.v) });
                p += 3;
              } else args.push(cmpr());
              if (eat(',')) continue;
              break;
            }
          }
          expect(')');
          return callFunc(name, args, ctx);
        }
        if (isRefTok(name)) { var rc = refCoord(name); return ctx.cell(rc.r, rc.c); }
        var up = name.toUpperCase();
        if (up === 'TRUE') return { k: 'n', v: 1 };
        if (up === 'FALSE') return { k: 'n', v: 0 };
        ferr('#NAME?');
      }
      ferr('#VALUE!');
    }
    function unary() {
      if (eat('-')) return { k: 'n', v: -toNum(unary()) };
      if (eat('+')) return unary();
      return prim();
    }
    function power() {
      var a = unary();
      if (eat('^')) { var b = unary(); return { k: 'n', v: Math.pow(toNum(a), toNum(b)) }; }
      return a;
    }
    function mul() {
      var a = power();
      for (;;) {
        if (eat('*')) a = { k: 'n', v: toNum(a) * toNum(power()) };
        else if (eat('/')) { var d = toNum(power()); if (d === 0) ferr('#DIV/0!'); a = { k: 'n', v: toNum(a) / d }; }
        else break;
      }
      return a;
    }
    function add() {
      var a = mul();
      for (;;) {
        if (eat('+')) a = { k: 'n', v: toNum(a) + toNum(mul()) };
        else if (eat('-')) a = { k: 'n', v: toNum(a) - toNum(mul()) };
        else break;
      }
      return a;
    }
    function cmpr() {
      var a = add(), op = peek();
      if (op && op.t === 'op' && ['=', '<>', '<', '>', '<=', '>='].indexOf(op.v) >= 0) {
        p++;
        var b = add(), x = toNum(a), y = toNum(b), r;
        if (op.v === '=') r = x === y;
        else if (op.v === '<>') r = x !== y;
        else if (op.v === '<') r = x < y;
        else if (op.v === '>') r = x > y;
        else if (op.v === '<=') r = x <= y;
        else r = x >= y;
        return { k: 'n', v: r ? 1 : 0 };
      }
      return a;
    }
    var out = cmpr();
    if (p !== tokens.length) ferr('#VALUE!');
    return out;
  }

  /* Пересчёт всех формул листа: "r,c" → строка результата */
  function evalFormulaMap(s) {
    var rows = s.rows, cols = s.cols;
    var cache = {}, visiting = {};
    var ctx = {
      cell: function (r, c) { return getCell(r, c); },
      each: function (a, b, cb) {
        var r0 = Math.max(0, Math.min(a.r, b.r)), r1 = Math.max(a.r, b.r);
        var c0 = Math.max(0, Math.min(a.c, b.c)), c1 = Math.max(a.c, b.c);
        if (r0 > rows - 1 || c0 > cols - 1) ferr('#REF!');
        for (var r = r0; r <= Math.min(r1, rows - 1); r++) {
          for (var c = c0; c <= Math.min(c1, cols - 1); c++) cb(getCell(r, c));
        }
      }
    };
    function getCell(r, c) {
      if (r < 0 || c < 0 || r >= rows || c >= cols) ferr('#REF!');
      var key = r + ',' + c;
      if (Object.prototype.hasOwnProperty.call(cache, key)) return cache[key];
      var raw = cellRaw(s, r, c);
      if (!isFormula(raw)) {
        var v;
        if (raw === '') v = { k: 'empty' };
        else { var num = parseNumOrNull(raw); v = num !== null ? { k: 'n', v: num } : { k: 's', v: raw }; }
        cache[key] = v;
        return v;
      }
      if (visiting[key]) return { k: 'e', v: '#CIRC!' };
      visiting[key] = 1;
      var res;
      try { res = evalTokens(tokenize(raw.trim().slice(1)), ctx); }
      catch (e) { res = { k: 'e', v: (e && e.code) || '#VALUE!' }; }
      delete visiting[key];
      cache[key] = res;
      return res;
    }
    var out = {};
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var raw = cellRaw(s, r, c);
        if (!isFormula(raw)) continue;
        var v = getCell(r, c);
        out[r + ',' + c] = v.k === 'n' ? safeNumStr(v.v) : (v.k === 'e' || v.k === 's') ? v.v : '';
      }
    }
    return out;
  }

  /* ================= список и редактор ================= */
  function renderList() {
    var box = $('sheet-cards');
    if (!box) return;
    var list = App.store ? App.store.listSheets() : [];
    var cnt = $('sheets-count');
    if (cnt) cnt.textContent = list.length ? '· ' + list.length : '';
    $('sheets-empty').classList.toggle('hidden', list.length > 0);
    box.innerHTML = '';
    list.forEach(function (s) {
      var el = document.createElement('div');
      el.className = 'note-card chain-card' + (openId === s.id ? ' active' : '');
      el.setAttribute('data-sheet-id', s.id);
      var t = document.createElement('div');
      t.className = 't';
      t.textContent = s.title || '(без названия)';
      /* название таблицы — данные пользователя (не переводится) */
      t.setAttribute('data-nc-notr', '');
      var x = document.createElement('div');
      x.className = 'x';
      x.textContent = sizeText(s);
      el.title = (s.title || 'Таблица') + '\n' + sizeText(s);
      el.appendChild(t); el.appendChild(x);
      el.onclick = function () { openSheet(s.id); };
      box.appendChild(el);
    });
  }

  function openSheet(id) {
    if (!App.store || !App.store.getSheet(id)) return;
    openId = id;
    document.body.classList.add('editing');
    renderList();
    renderDetail(true);
  }

  function focusCell(r, c) {
    var inp = document.querySelector('#sheet-grid input[data-rc="' + r + ',' + c + '"]');
    if (!inp) return;
    inp.focus();
    if (inp.scrollIntoView) inp.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function saveNow() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (!openId || !App.store) return;
    var s = App.store.getSheet(openId);
    if (!s) return;
    /* данные ячеек правятся на месте (s.data) — пересохраняем запись */
    App.store.updateSheet(openId, { rows: s.rows, cols: s.cols, data: s.data });
    App.save();
  }
  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { saveTimer = null; saveNow(); }, 400);
  }

  /* обновить видимые значения ячеек с формулами (фокусную ячейку не трогаем:
   * в ней пользователь видит/правит исходную формулу) */
  function refreshDisplays() {
    var s = openId && App.store ? App.store.getSheet(openId) : null;
    var grid = $('sheet-grid');
    if (!s || !grid) return;
    var ae = document.activeElement;
    var fmap = evalFormulaMap(s);
    Array.prototype.forEach.call(grid.querySelectorAll('input[data-rc]'), function (inp) {
      if (inp === ae) return;
      var p = cellCoord(inp);
      var raw = cellRaw(s, p.r, p.c);
      var v = isFormula(raw) ? (fmap[p.r + ',' + p.c] != null ? fmap[p.r + ',' + p.c] : '') : raw;
      if (inp.value !== v) inp.value = v;
    });
  }

  function onCellInput(inp) {
    var s = openId && App.store ? App.store.getSheet(openId) : null;
    if (!s) return;
    var p = cellCoord(inp);
    if (!s.data[p.r]) s.data[p.r] = [];
    s.data[p.r][p.c] = inp.value;
    scheduleSave();
    refreshDisplays();
  }

  function onCellKey(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    var p = cellCoord(this);
    var s = openId && App.store ? App.store.getSheet(openId) : null;
    if (!s) return;
    var nr = p.r + 1;
    if (nr < s.rows) { focusCell(nr, p.c); return; }
    /* как в Excel: Enter на последней строке добавляет новую строку */
    if (s.rows >= 500) return;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    var data = s.data.map(function (row) { return row.slice(); });
    var empty = [];
    for (var i = 0; i < s.cols; i++) empty.push('');
    data.push(empty);
    App.store.updateSheet(openId, { rows: s.rows + 1, data: data });
    App.save(true);
    renderList();
    renderDetail(true);
    focusCell(nr, p.c);
  }

  function renderGrid(s, force) {
    var grid = $('sheet-grid');
    var ae = document.activeElement;
    var busy = !!(ae && grid.contains(ae));
    if (!force && busy) return;
    grid.innerHTML = '';
    grid.style.gridTemplateColumns = '40px repeat(' + s.cols + ', minmax(96px, 1fr))';
    var fmap = evalFormulaMap(s);
    var corner = document.createElement('div');
    corner.className = 'tbl-h tbl-corner';
    grid.appendChild(corner);
    for (var c = 0; c < s.cols; c++) {
      var ch = document.createElement('div');
      ch.className = 'tbl-h tbl-col';
      ch.textContent = colLetter(c);
      grid.appendChild(ch);
    }
    for (var r = 0; r < s.rows; r++) {
      var rh = document.createElement('div');
      rh.className = 'tbl-h tbl-row';
      rh.textContent = String(r + 1);
      grid.appendChild(rh);
      for (c = 0; c < s.cols; c++) {
        var inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'tbl-cell';
        inp.setAttribute('data-rc', r + ',' + c);
        inp.setAttribute('autocomplete', 'off');
        inp.setAttribute('spellcheck', 'false');
        inp.setAttribute('aria-label', colLetter(c) + (r + 1));
        var raw = cellRaw(s, r, c);
        var isF = isFormula(raw);
        inp.value = isF ? (fmap[r + ',' + c] != null ? fmap[r + ',' + c] : '') : raw;
        if (isF) inp.classList.add('is-formula');
        inp.addEventListener('focus', function () {
          var sh = openId && App.store ? App.store.getSheet(openId) : null;
          if (!sh) return;
          var p = cellCoord(this);
          var rw = cellRaw(sh, p.r, p.c);
          /* при фокусе показываем исходную формулу (как в Excel) */
          if (isFormula(rw)) this.value = rw;
        });
        inp.addEventListener('input', function () { onCellInput(this); });
        inp.addEventListener('keydown', onCellKey);
        inp.addEventListener('blur', function () {
          if (saveTimer) saveNow();
          var sh = openId && App.store ? App.store.getSheet(openId) : null;
          if (!sh) return;
          var p = cellCoord(this);
          var rw = cellRaw(sh, p.r, p.c);
          if (isFormula(rw)) {
            var fm = evalFormulaMap(sh);
            this.value = fm[p.r + ',' + p.c] != null ? fm[p.r + ',' + p.c] : '';
          } else this.value = rw;
        });
        grid.appendChild(inp);
      }
    }
  }

  function renderDetail(force) {
    var s = openId && App.store ? App.store.getSheet(openId) : null;
    if (!s) openId = null;
    $('sheet-empty').classList.toggle('hidden', !!s);
    $('sheet-view').classList.toggle('hidden', !s);
    if (!s) return;
    var titleEl = $('sheet-title');
    if (document.activeElement !== titleEl) titleEl.value = s.title || '';
    renderGrid(s, !!force);
  }

  function newSheet() {
    if (!App.store) return null;
    var en = NC.i18n && NC.i18n.lang === 'en';
    var s = App.store.createSheet({ title: en ? 'New table' : 'Новая таблица', rows: 8, cols: 4 });
    openId = s.id;
    document.body.classList.add('editing');
    App.save(true);
    renderList();
    renderDetail(true);
    var t = $('sheet-title');
    if (t) { t.focus(); t.select(); }
    return s;
  }

  /* изменение размера: +1/−1 строка или столбец (с сохранением данных) */
  function resize(kind, delta) {
    if (!openId || !App.store) return;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    var s = App.store.getSheet(openId);
    if (!s) return;
    var rows = s.rows, cols = s.cols;
    var data = s.data.map(function (row) { return row.slice(); });
    var r, c;
    if (kind === 'row') {
      var nr = rows + delta;
      if (nr < 1 || nr > 500) return;
      if (delta > 0) {
        var empty = [];
        for (c = 0; c < cols; c++) empty.push('');
        data.push(empty);
      } else data.pop();
      rows = nr;
    } else {
      var nc = cols + delta;
      if (nc < 1 || nc > 26) return;
      for (r = 0; r < rows; r++) {
        if (delta > 0) data[r].push('');
        else data[r].pop();
      }
      cols = nc;
    }
    App.store.updateSheet(openId, { rows: rows, cols: cols, data: data });
    App.save(true);
    renderList();
    renderDetail(true);
  }

  function importSelectedFiles(fileList) {
    if (!App.store || !fileList || !fileList.length) return;
    if (!NC.sheetImport) return;
    NC.sheetImport.importFiles(fileList).then(function (res) {
      if (!App.store) return;
      if (res.sheets.length) {
        App.save(true);
        if (res.sheets.length === 1) {
          openId = res.sheets[0].id;
          document.body.classList.add('editing');
        }
        renderList();
        renderDetail(true);
        App.logAction('Импорт таблиц: ' + res.sheets.length);
        App.toast(res.sheets.length === 1 ? 'Импортирована таблица'
          : ('Импортировано таблиц: ' + res.sheets.length), 'ok');
      }
      if (res.truncated) {
        App.toast('Часть таблицы обрезана до 500 строк × 26 столбцов');
      }
      res.errors.forEach(function (er) {
        var msg = NC.sheetImport.errorText(er.code);
        if (NC.i18n && NC.i18n.lang === 'en' && typeof NC.i18n.t === 'function') msg = NC.i18n.t(msg);
        App.toast((er.name ? er.name + ': ' : '') + msg, 'err');
      });
    });
  }
  App.importSheetFiles = importSelectedFiles;

  function init() {
    var addBtn = $('btn-new-sheet');
    if (addBtn) addBtn.onclick = newSheet;
    var addEmpty = $('btn-new-sheet-empty');
    if (addEmpty) addEmpty.onclick = newSheet;
    var impBtn = $('btn-import-sheets');
    var impEmpty = $('btn-import-sheets-empty');
    var impInput = $('sheet-import-file');
    function openPicker() {
      if (!impInput) return;
      impInput.value = '';
      impInput.click();
    }
    if (impBtn) impBtn.onclick = openPicker;
    if (impEmpty) impEmpty.onclick = openPicker;
    if (impInput) {
      impInput.addEventListener('change', function () {
        var picked = Array.prototype.slice.call(this.files || []);
        this.value = '';
        if (picked.length) importSelectedFiles(picked);
      });
    }
    var view = $('view-sheets');
    if (view) {
      var dragDepth = 0;
      function hasFiles(e) {
        return !!(e.dataTransfer && e.dataTransfer.types &&
          Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') >= 0);
      }
      view.addEventListener('dragenter', function (e) {
        if (!App.store || !hasFiles(e)) return;
        e.preventDefault();
        dragDepth++;
        view.classList.add('drop-active');
      });
      view.addEventListener('dragover', function (e) {
        if (!App.store || !hasFiles(e)) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        view.classList.add('drop-active');
      });
      view.addEventListener('dragleave', function (e) {
        if (!hasFiles(e)) return;
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) view.classList.remove('drop-active');
      });
      view.addEventListener('drop', function (e) {
        if (!App.store || !hasFiles(e)) return;
        e.preventDefault();
        dragDepth = 0;
        view.classList.remove('drop-active');
        var dropped = e.dataTransfer && e.dataTransfer.files;
        if (dropped && dropped.length) importSelectedFiles(dropped);
      });
    }
    if ($('sheet-add-row')) $('sheet-add-row').onclick = function () { resize('row', 1); };
    if ($('sheet-add-col')) $('sheet-add-col').onclick = function () { resize('col', 1); };
    if ($('sheet-del-row')) $('sheet-del-row').onclick = function () { resize('row', -1); };
    if ($('sheet-del-col')) $('sheet-del-col').onclick = function () { resize('col', -1); };
    $('sh-back').onclick = function () {
      saveNow();
      document.body.classList.remove('editing');
      openId = null;
      renderList();
      renderDetail(true);
    };
    $('sheet-title').addEventListener('input', function () {
      if (!openId || !App.store) return;
      App.store.updateSheet(openId, { title: this.value });
      App.save();
      renderList();
    });
    $('sheet-title').onkeydown = function (e) {
      if (e.key === 'Enter' && !e.defaultPrevented) {
        e.preventDefault();
        focusCell(0, 0);
      }
    };
    $('sheet-del').onclick = function () {
      if (!openId) return;
      App.confirm('Удалить таблицу?', 'Таблица будет удалена безвозвратно.', true).then(function (ok) {
        if (!ok) return;
        if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
        App.store.deleteSheet(openId);
        App.save(true);
        openId = null;
        document.body.classList.remove('editing');
        renderList();
        renderDetail(true);
      });
    };
  }

  NC.ui.register('sheets', {
    render: function (force) {
      if (!App.store) return;
      if (openId && !App.store.getSheet(openId)) openId = null;
      renderList();
      renderDetail(force);
    },
    onUnlock: function () {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      openId = null;
      document.body.classList.remove('editing');
    },
    handleBack: function () {
      if (document.body.classList.contains('editing') || openId) {
        saveNow();
        document.body.classList.remove('editing');
        openId = null;
        renderList();
        renderDetail(true);
        return true;
      }
      return false;
    }
  });

  /* Небольшой публичный API для проб/автоматизации */
  NC.sheets = {
    list: function () { return App.store ? App.store.listSheets() : []; },
    create: newSheet,
    open: openSheet,
    openId: function () { return openId; },
    importFiles: importSelectedFiles,
    evalMap: function (id) { var s = id ? App.store.getSheet(id) : (openId && App.store.getSheet(openId)); return s ? evalFormulaMap(s) : {}; }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof globalThis !== 'undefined' ? globalThis : this);
