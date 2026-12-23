/* NoteClean core — formula.js: формулы Excel (чистый JS, без DOM).
 *
 *   parse(src)      — разбор формулы в дерево (приоритеты операторов Excel);
 *   inspect(src)    — можем ли мы её вычислить: известные функции, число
 *                     аргументов, на какие листы ссылается, нужна ли ей
 *                     запись формулой массива;
 *   print(ast, o)   — обратно в текст: английские имена функций и «,»
 *                     (для .xlsx), переименование листов;
 *   evaluator(opts) — вычислитель листов { rows, cols, data, styles, cellStyles }.
 *
 * Имена функций понимаются английские и русские (=СУММ(A1:A5)), аргументы
 * разделяются «;» или «,». Ссылки на другие листы: =Лист2!A1, ='Мой лист'!A1:B5. */
(function (global) {
  'use strict';
  var NC = global.NC || (global.NC = {});
  var F = NC.numfmt;
  var XErr = F.XErr;
  var MAX_R = 1048576, MAX_C = 16384;
  var FN = Object.create(null);

  function fail(code) { throw new XErr(code); }
  function isErr(v) { return v instanceof XErr; }

  /* ==================== разбор ==================== */
  function colIdx(s) {
    var c = 0;
    s = s.toUpperCase();
    for (var i = 0; i < s.length; i++) c = c * 26 + s.charCodeAt(i) - 64;
    return c - 1;
  }
  function colName(c) {
    var s = '';
    for (c++; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + (c - 1) % 26) + s;
    return s;
  }

  var L = 'A-Za-z_\\u0080-\\uFFFF';
  var RE_SHEET = new RegExp("^(?:'((?:[^']|'')+)'|([" + L + '][' + L + '0-9.]*))!');
  var END = '(?![' + L + '0-9.(!])';
  var RE_CELL = new RegExp('^(\\$?)([A-Za-z]{1,3})(\\$?)([0-9]{1,7})(?:\\s*:\\s*(\\$?)([A-Za-z]{1,3})(\\$?)([0-9]{1,7}))?' + END);
  var RE_COLS = new RegExp('^(\\$?)([A-Za-z]{1,3}):(\\$?)([A-Za-z]{1,3})' + END);
  var RE_ROWS = new RegExp('^(\\$?)([0-9]{1,7}):(\\$?)([0-9]{1,7})' + END);
  var RE_NAME = new RegExp('^[' + L + '\\\\][' + L + '0-9.]*');
  var RE_ERRTOK = /^#(?:N\/A|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|NULL!)/i;

  /* ссылка в начале s → { n: узел, len } или null */
  function readRef(s) {
    var sh = null, off = 0, m = RE_SHEET.exec(s);
    if (m) {
      sh = m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2];
      off = m[0].length;
      if (/[[\]:]/.test(sh)) fail('#REF!'); /* другая книга или 3D-ссылка */
    }
    var rest = s.slice(off), n;
    if ((m = RE_CELL.exec(rest))) {
      n = { t: 'ref', sh: sh, c0: colIdx(m[2]), r0: +m[4] - 1, ac0: !!m[1], ar0: !!m[3] };
      if (m[6]) {
        n.c1 = colIdx(m[6]); n.r1 = +m[8] - 1; n.ac1 = !!m[5]; n.ar1 = !!m[7]; n.rng = 1;
      } else { n.c1 = n.c0; n.r1 = n.r0; }
      if (n.r0 < 0 || n.r1 < 0 || n.r0 >= MAX_R || n.r1 >= MAX_R || n.c0 >= MAX_C || n.c1 >= MAX_C) return null;
    } else if ((m = RE_COLS.exec(rest))) {
      n = { t: 'ref', sh: sh, c0: colIdx(m[2]), c1: colIdx(m[4]), r0: 0, r1: MAX_R - 1, ac0: !!m[1], ac1: !!m[3], rng: 1, full: 'c' };
      if (n.c0 >= MAX_C || n.c1 >= MAX_C) return null;
    } else if ((m = RE_ROWS.exec(rest))) {
      n = { t: 'ref', sh: sh, r0: +m[2] - 1, r1: +m[4] - 1, c0: 0, c1: MAX_C - 1, ar0: !!m[1], ar1: !!m[3], rng: 1, full: 'r' };
      if (n.r0 < 0 || n.r1 < 0 || n.r0 >= MAX_R || n.r1 >= MAX_R) return null;
    } else if (sh !== null) {
      if (/^#REF!/i.test(rest)) return { n: { t: 'err', v: '#REF!' }, len: off + 5 };
      fail('#REF!');
    } else return null;
    return { n: n, len: off + m[0].length };
  }

  function tokenize(src) {
    var out = [], i = 0, n = src.length, m;
    while (i < n) {
      var ch = src.charAt(i);
      if (/\s/.test(ch)) { i++; continue; }
      var rest = src.slice(i, i + 700);
      if (ch === '"') {
        var j = i + 1, str = '';
        for (;;) {
          var q = src.indexOf('"', j);
          if (q < 0) fail('#VALUE!');
          str += src.slice(j, q);
          if (src.charAt(q + 1) !== '"') { j = q + 1; break; }
          str += '"'; j = q + 2;
        }
        out.push({ t: 'str', v: str }); i = j; continue;
      }
      if (ch === '#') {
        if (!(m = RE_ERRTOK.exec(rest))) fail('#VALUE!');
        out.push({ t: 'err', v: m[0].toUpperCase() }); i += m[0].length; continue;
      }
      if (ch === "'" || ch === '$' || /[0-9]/.test(ch) || RE_NAME.test(ch)) {
        var ref = readRef(rest);
        if (ref) { out.push({ t: 'node', n: ref.n }); i += ref.len; continue; }
      }
      if ((m = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?/.exec(rest))) {
        out.push({ t: 'num', v: Number(m[0]), s: m[0] }); i += m[0].length; continue;
      }
      if ((m = RE_NAME.exec(rest))) { out.push({ t: 'id', v: m[0] }); i += m[0].length; continue; }
      var two = src.slice(i, i + 2);
      if (two === '<>' || two === '<=' || two === '>=') { out.push({ t: 'op', v: two }); i += 2; continue; }
      if ('+-*/^&%(),;<>={}'.indexOf(ch) >= 0) { out.push({ t: 'op', v: ch }); i++; continue; }
      fail('#VALUE!');
    }
    return out;
  }

  function canonical(name) {
    var up = name.toUpperCase().replace(/^(?:_XLFN\.|_XLWS\.)+/, '');
    return RU[up] || (up === 'AVG' ? 'AVERAGE' : up);
  }

  function parse(src, names) {
    var toks = tokenize(String(src).trim().replace(/^=/, '')), p = 0;
    function isOp(v) { var t = toks[p]; return !!t && t.t === 'op' && t.v === v; }
    function eat(v) { if (isOp(v)) { p++; return true; } return false; }
    function expect(v) { if (!eat(v)) fail('#VALUE!'); }
    function anyOp(list) {
      var t = toks[p];
      if (t && t.t === 'op' && list.indexOf(t.v) >= 0) { p++; return t.v; }
      return '';
    }
    function chain(next, ops) {
      return function () {
        var a = next(), o;
        while ((o = anyOp(ops))) a = { t: 'op', op: o, a: a, b: next() };
        return a;
      };
    }
    function constItem() {
      var sign = anyOp(['-', '+']), t = toks[p++];
      if (!t) fail('#VALUE!');
      if (t.t === 'num') return sign === '-' ? -t.v : t.v;
      if (sign) fail('#VALUE!');
      if (t.t === 'str') return t.v;
      if (t.t === 'err') return new XErr(t.v);
      if (t.t === 'id' && /^(TRUE|ИСТИНА)$/i.test(t.v)) return true;
      if (t.t === 'id' && /^(FALSE|ЛОЖЬ)$/i.test(t.v)) return false;
      fail('#VALUE!');
    }
    function prim() {
      var t = toks[p++];
      if (!t) fail('#VALUE!');
      if (t.t === 'num') return { t: 'num', v: t.v, s: t.s };
      if (t.t === 'str') return { t: 'str', v: t.v };
      if (t.t === 'err') return { t: 'err', v: t.v };
      if (t.t === 'node') return t.n;
      if (t.t === 'op' && t.v === '(') { var e = expr(); expect(')'); return { t: 'par', a: e }; }
      if (t.t === 'op' && t.v === '{') {
        var rows = [[]];
        for (;;) {
          rows[rows.length - 1].push(constItem());
          if (eat(',')) continue;
          if (eat(';')) { rows.push([]); continue; }
          expect('}');
          break;
        }
        rows.forEach(function (r) { if (r.length !== rows[0].length) fail('#VALUE!'); });
        return { t: 'arr', v: rows };
      }
      if (t.t !== 'id') fail('#VALUE!');
      if (eat('(')) {
        var args = [];
        if (!eat(')')) {
          for (;;) {
            args.push(isOp(',') || isOp(';') || isOp(')') ? { t: 'miss' } : expr());
            if (eat(',') || eat(';')) continue;
            expect(')');
            break;
          }
        }
        return { t: 'fn', name: canonical(t.v), args: args };
      }
      var up = t.v.toUpperCase();
      if (up === 'TRUE' || up === 'ИСТИНА') return { t: 'bool', v: true };
      if (up === 'FALSE' || up === 'ЛОЖЬ') return { t: 'bool', v: false };
      if (names && Object.prototype.hasOwnProperty.call(names, up)) return { t: 'par', a: names[up] };
      return { t: 'name', v: t.v };
    }
    function post() { var a = prim(); while (eat('%')) a = { t: 'pct', a: a }; return a; }
    /* в Excel унарный минус сильнее степени: -2^2 = 4 */
    function unary() { var o = anyOp(['-', '+']); return o ? { t: 'un', op: o, a: unary() } : post(); }
    var pow = chain(unary, ['^']), mul = chain(pow, ['*', '/']), add = chain(mul, ['+', '-']);
    var cat = chain(add, ['&']), expr = chain(cat, ['=', '<>', '<', '>', '<=', '>=']);
    var res = expr();
    if (p !== toks.length) fail('#VALUE!');
    return res;
  }

  /* ==================== обратно в текст ==================== */
  function printRef(n, rename) {
    var pre = '';
    if (n.sh !== null) pre = "'" + String(rename ? rename(n.sh) : n.sh).replace(/'/g, "''") + "'!";
    function col(c, abs) { return (abs ? '$' : '') + colName(c); }
    function row(r, abs) { return (abs ? '$' : '') + (r + 1); }
    if (n.full === 'c') return pre + col(n.c0, n.ac0) + ':' + col(n.c1, n.ac1);
    if (n.full === 'r') return pre + row(n.r0, n.ar0) + ':' + row(n.r1, n.ar1);
    return pre + col(n.c0, n.ac0) + row(n.r0, n.ar0) + (n.rng ? ':' + col(n.c1, n.ac1) + row(n.r1, n.ar1) : '');
  }
  function printConst(v) {
    if (typeof v === 'string') return '"' + v.replace(/"/g, '""') + '"';
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return isErr(v) ? v.code : String(v);
  }
  /* o.file — вид для .xlsx (новые функции с префиксом _xlfn.) */
  function print(n, o) {
    o = o || {};
    switch (n.t) {
      case 'num': return /^\.|\.$|\.e/i.test(n.s) ? String(n.v) : n.s;
      case 'str': case 'bool': return printConst(n.v);
      case 'err': case 'name': return n.v;
      case 'miss': return '';
      case 'ref': return printRef(n, o.rename);
      case 'par': return '(' + print(n.a, o) + ')';
      case 'pct': return print(n.a, o) + '%';
      case 'un': return n.op + print(n.a, o);
      case 'op': return print(n.a, o) + n.op + print(n.b, o);
      case 'arr': return '{' + n.v.map(function (r) { return r.map(printConst).join(','); }).join(';') + '}';
      default:
        return (o.file && XLFN[n.name] ? '_xlfn.' : '') + n.name + '(' +
          n.args.map(function (a) { return print(a, o); }).join(',') + ')';
    }
  }

  /* ==================== проверка ==================== */
  var ARRAY_NATIVE = { SUMPRODUCT: 1, LOOKUP: 1 };
  function multi(n) { return n.t === 'ref' && (n.r0 !== n.r1 || n.c0 !== n.c1); }
  /* узел даёт массив, если его считать поэлементно */
  function yields(n) {
    if (multi(n)) return true;
    if (n.t === 'op') return yields(n.a) || yields(n.b);
    if (n.t === 'un' || n.t === 'pct' || n.t === 'par') return yields(n.a);
    if (n.t === 'fn' && FN[n.name]) {
      if (FN[n.name].kind === 'S' || FN[n.name].each) return n.args.some(yields);
      if (n.name === 'IF') return yields(n.args[0]);
    }
    return false;
  }
  /* обычная (не «массивная») формула Excel взяла бы здесь одну ячейку из
   * диапазона, а мы считаем по всем — такие формулы пишем как t="array" */
  function needsArray(n) {
    if (n.t === 'op') return yields(n.a) || yields(n.b) || needsArray(n.a) || needsArray(n.b);
    if (n.t === 'un' || n.t === 'pct') return yields(n.a) || needsArray(n.a);
    if (n.t === 'par') return needsArray(n.a);
    if (n.t !== 'fn' || ARRAY_NATIVE[n.name]) return false;
    return (yields(n) && !!FN[n.name]) || n.args.some(needsArray);
  }

  function inspect(src, names) {
    var res = { ok: false, sheets: [], array: false, ast: null };
    try {
      var ast = parse(src, names);
      var seen = {};
      (function walk(n) {
        if (n.t === 'name') fail('#NAME?');
        if (n.t === 'ref' && n.sh !== null && !seen[n.sh.toLowerCase()]) { seen[n.sh.toLowerCase()] = 1; res.sheets.push(n.sh); }
        if (n.t === 'fn') {
          var f = FN[n.name];
          if (!f || n.args.length < f.min || n.args.length > f.max) fail('#NAME?');
          n.args.forEach(walk);
        }
        if (n.a) walk(n.a);
        if (n.b) walk(n.b);
      })(ast);
      res.ast = ast;
      res.array = multi(ast) || needsArray(ast);
      res.ok = true;
    } catch (e) { /* не наша формула */ }
    return res;
  }

  /* ==================== значения ==================== */
  /* Диапазон — «ленивая» ссылка: ячейки считаются, только когда нужны */
  function Rng(ctx, s, r0, c0, r1, c1) {
    this.ctx = ctx; this.s = s;
    this.r0 = Math.min(r0, r1); this.c0 = Math.min(c0, c1);
    this.r1 = Math.max(r0, r1); this.c1 = Math.max(c0, c1);
  }
  Rng.prototype.rows = function () { return this.r1 - this.r0 + 1; };
  Rng.prototype.cols = function () { return this.c1 - this.c0 + 1; };
  Rng.prototype.at = function (r, c) { return this.ctx.cell(this.s, this.r0 + r, this.c0 + c); };
  /* занятая часть: дальше границ листа ячейки пустые */
  Rng.prototype.each = function (cb) {
    var r1 = Math.min(this.r1, this.s.rows - 1), c1 = Math.min(this.c1, this.s.cols - 1);
    for (var r = this.r0; r <= r1; r++) for (var c = this.c0; c <= c1; c++) cb(this.ctx.cell(this.s, r, c), r - this.r0, c - this.c0, r, c);
  };
  Rng.prototype.key = function () { return [this.ctx.sheetNo(this.s), this.r0, this.c0, this.r1, this.c1].join(','); };

  function isRng(v) { return v instanceof Rng; }
  function isArr(v) { return Array.isArray(v); }
  function rowsOf(v) { return isRng(v) ? v.rows() : isArr(v) ? v.length : 1; }
  function colsOf(v) { return isRng(v) ? v.cols() : isArr(v) ? v[0].length : 1; }
  function at(v, r, c) { return isRng(v) ? v.at(r, c) : isArr(v) ? (v[r] ? v[r][c] : undefined) : v; }
  function single(v) { return (isRng(v) || isArr(v)) ? at(v, 0, 0) : v; }
  function eachOf(v, cb) {
    if (isRng(v)) v.each(cb);
    else if (isArr(v)) v.forEach(function (row, r) { row.forEach(function (x, c) { cb(x, r, c); }); });
    else cb(v, 0, 0);
  }
  /* диапазон → массив; целые столбцы обрезаются по листу */
  function toMatrix(v) {
    if (isArr(v)) return v;
    if (!isRng(v)) return [[v]];
    var R = v.rows(), C = v.cols();
    if (R >= MAX_R || R * C > 2e6) R = Math.max(1, Math.min(R, v.s.rows - v.r0));
    if (C >= MAX_C || R * C > 2e6) C = Math.max(1, Math.min(C, v.s.cols - v.c0));
    var out = [];
    for (var r = 0; r < R; r++) { var row = []; for (var c = 0; c < C; c++) row.push(v.at(r, c)); out.push(row); }
    return out;
  }
  function flat(v) { var o = []; eachOf(v, function (x) { o.push(x); }); return o; }

  function num(v) {
    if (typeof v === 'number') return v;
    if (v === null || v === undefined) return 0;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (isErr(v)) throw v;
    var x = F.parseLiteral(v).v;
    if (typeof x === 'number') return x;
    fail('#VALUE!');
  }
  function int(v) { return Math.trunc(num(v)); }
  function str(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'string') return v;
    if (isErr(v)) throw v;
    return F.format(v, '');
  }
  function bool(v) {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') {
      var x = F.parseLiteral(v).v;
      if (typeof x === 'boolean') return x;
      if (typeof x === 'number') return x !== 0;
      fail('#VALUE!');
    }
    return num(v) !== 0;
  }
  function fin(n) { if (!isFinite(n)) fail('#NUM!'); return n; }

  function rank(v) { return typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2; }
  function sameNum(a, b) {
    if (a === b) return true;
    var d = Math.abs(a - b);
    return d < Math.abs(a) * 1e-14 && Number(a.toPrecision(15)) === Number(b.toPrecision(15));
  }
  /* порядок Excel: числа < текст < логические; регистр не важен */
  function compare(a, b) {
    if (a === null || a === undefined) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0;
    if (b === null || b === undefined) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0;
    var ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 0) return sameNum(a, b) ? 0 : a < b ? -1 : 1;
    if (ra === 1) {
      a = a.toLowerCase(); b = b.toLowerCase();
      return a === b ? 0 : (a.localeCompare(b) || (a < b ? -1 : 1));
    }
    return (a ? 1 : 0) - (b ? 1 : 0);
  }

  function binary(op, a, b) {
    if (isErr(a)) throw a;
    if (isErr(b)) throw b;
    switch (op) {
      case '&': return str(a) + str(b);
      case '=': return compare(a, b) === 0;
      case '<>': return compare(a, b) !== 0;
      case '<': return compare(a, b) < 0;
      case '>': return compare(a, b) > 0;
      case '<=': return compare(a, b) <= 0;
      case '>=': return compare(a, b) >= 0;
    }
    var x = num(a), y = num(b);
    switch (op) {
      case '+': case '-': {
        var s = op === '+' ? x + y : x - y;
        /* как в Excel: хвост вычитания почти равных чисел — ноль */
        return Math.abs(s) < Math.abs(x) * 5e-16 ? 0 : fin(s);
      }
      case '*': return fin(x * y);
      case '/': if (y === 0) fail('#DIV/0!'); return fin(x / y);
      default:
        if (x === 0 && y === 0) fail('#NUM!');
        if (x === 0 && y < 0) fail('#DIV/0!');
        return fin(Math.pow(x, y));
    }
  }

  function guard(fn, args) {
    try { return fn.apply(null, args); }
    catch (e) { if (isErr(e)) return e; throw e; }
  }
  /* поэлементно: если среди аргументов есть массив, результат — массив */
  function lift(args, fn) {
    var R = 1, C = 1, i;
    for (i = 0; i < args.length; i++) {
      if (isRng(args[i]) && args[i].rows() * args[i].cols() > 1) args[i] = toMatrix(args[i]);
      if (isArr(args[i])) { R = Math.max(R, rowsOf(args[i])); C = Math.max(C, colsOf(args[i])); }
    }
    if (R === 1 && C === 1) return guard(fn, args.map(single));
    var out = [];
    for (var r = 0; r < R; r++) {
      var row = [];
      for (var c = 0; c < C; c++) {
        row.push(guard(fn, args.map(function (a) {
          if (!isArr(a)) return single(a);
          var rr = a.length === 1 ? 0 : r, cc = a[0].length === 1 ? 0 : c;
          return rr < a.length && cc < a[0].length ? a[rr][cc] : new XErr('#N/A');
        })));
      }
      out.push(row);
    }
    return out;
  }

  /* ==================== вычислитель ==================== */
  function Defer(s, r, c) { this.s = s; this.r = r; this.c = c; }
  var MAX_DEPTH = 40;

  /* opts.resolve(имя, лист) → лист или null; opts.lang; opts.now — Date */
  function evaluator(opts) {
    opts = opts || {};
    var lang = opts.lang === 'ru' ? 'ru' : 'en';
    var sheets = [], store = [], asts = {}, depth = 0, now = opts.now || new Date(), index = {};
    var ctx = { cell: cell, sheetNo: sheetNo, lang: lang, now: now, range: range, index: index };

    function sheetNo(s) {
      var i = sheets.indexOf(s);
      if (i < 0) { i = sheets.push(s) - 1; store.push({ done: new Map(), busy: new Set() }); }
      return i;
    }
    function raw(s, r, c) { var row = s.data && s.data[r]; return row && row[c] != null ? String(row[c]) : ''; }
    function styleOf(s, r, c) {
      if (!s.styles || !s.cellStyles) return null;
      var ix = s.cellStyles[r + ',' + c];
      return ix != null ? s.styles[ix] || null : null;
    }
    function nfOf(s, r, c) { var st = styleOf(s, r, c); return (st && st.nf) || ''; }
    function isFormulaAt(s, r, c) {
      var v = raw(s, r, c);
      return isFormula(v) && nfOf(s, r, c) !== '@';
    }
    function astOf(src) {
      if (!Object.prototype.hasOwnProperty.call(asts, src)) {
        try { asts[src] = parse(src); } catch (e) { asts[src] = { t: 'err', v: isErr(e) ? e.code : '#VALUE!' }; }
      }
      return asts[src];
    }

    function compute(s, r, c, st, key) {
      st.busy.add(key);
      depth++;
      var v;
      try {
        v = single(ev(astOf(raw(s, r, c)), { s: s, r: r, c: c }));
        if (v === undefined || v === null) v = 0;
        if (typeof v === 'number' && !isFinite(v)) v = new XErr('#NUM!');
      } catch (e) {
        if (e instanceof Defer) throw e;
        v = isErr(e) ? e : new XErr('#VALUE!');
      } finally {
        depth--;
        st.busy.delete(key);
      }
      st.done.set(key, v);
      return v;
    }

    function cell(s, r, c) {
      if (r < 0 || c < 0 || r >= MAX_R || c >= MAX_C) return new XErr('#REF!');
      if (r >= s.rows || c >= s.cols) return null;
      var st = store[sheetNo(s)], key = r * MAX_C + c;
      if (st.done.has(key)) return st.done.get(key);
      if (!isFormulaAt(s, r, c)) {
        var t = raw(s, r, c);
        var v = nfOf(s, r, c) === '@' ? (t === '' ? null : t) : F.parseLiteral(t).v;
        st.done.set(key, v);
        return v;
      }
      if (st.busy.has(key)) return new XErr('#CIRC!');
      if (depth >= MAX_DEPTH) throw new Defer(s, r, c);
      if (depth > 0) return compute(s, r, c, st, key);

      /* верхний уровень: длинные цепочки ссылок считаем со своим стеком,
       * чтобы не упереться в глубину рекурсии */
      var stack = [new Defer(s, r, c)], waiting = {};
      while (stack.length) {
        var top = stack[stack.length - 1], ts = store[sheetNo(top.s)], tk = top.r * MAX_C + top.c;
        var id = sheetNo(top.s) + ':' + tk;
        if (ts.done.has(tk)) { stack.pop(); delete waiting[id]; continue; }
        waiting[id] = 1;
        try { compute(top.s, top.r, top.c, ts, tk); stack.pop(); delete waiting[id]; }
        catch (e) {
          if (!(e instanceof Defer)) throw e;
          depth = 0;
          var did = sheetNo(e.s) + ':' + (e.r * MAX_C + e.c);
          if (waiting[did]) { store[sheetNo(e.s)].done.set(e.r * MAX_C + e.c, new XErr('#CIRC!')); continue; }
          stack.push(e);
        }
      }
      return st.done.get(key);
    }

    function sheetByName(name, from) {
      if (name === null) return from;
      var s = opts.resolve ? opts.resolve(name, from) : null;
      if (!s) fail('#REF!');
      return s;
    }
    function range(s, r0, c0, r1, c1) {
      if (Math.min(r0, r1, c0, c1) < 0 || Math.max(r0, r1) >= MAX_R || Math.max(c0, c1) >= MAX_C) fail('#REF!');
      return new Rng(ctx, s, r0, c0, r1, c1);
    }

    ctx.ref = function (n, env) { return range(sheetByName(n.sh, env.s), n.r0, n.c0, n.r1, n.c1); };

    function ev(n, env) {
      switch (n.t) {
        case 'num': case 'str': case 'bool': case 'arr': return n.v;
        case 'miss': return null;
        case 'err': throw new XErr(n.v);
        case 'name': return fail('#NAME?');
        case 'par': return ev(n.a, env);
        case 'ref': return ctx.ref(n, env);
        case 'pct': return lift([safe(n.a, env)], function (x) { return num(x) / 100; });
        case 'un': return lift([safe(n.a, env)], function (x) { return n.op === '-' ? 0 - num(x) : (isErr(x) ? fail(x.code) : x); });
        case 'op': return lift([safe(n.a, env), safe(n.b, env)], function (a, b) { return binary(n.op, a, b); });
      }
      var f = FN[n.name];
      if (!f) fail('#NAME?');
      if (n.args.length < f.min || n.args.length > f.max) fail('#VALUE!');
      if (f.kind === 'L') return f.fn(n.args.map(function (a) { return function () { return safe(a, env); }; }), ctx, env, n.args);
      var args = n.args.map(function (a) { return safe(a, env); });
      if (f.kind === 'S') {
        return lift(args, function () {
          for (var i = 0; i < arguments.length; i++) if (isErr(arguments[i])) throw arguments[i];
          return f.fn.apply(ctx, arguments);
        });
      }
      return f.fn(args, ctx, env);
    }
    /* ошибка Excel — обычное значение: её могут ждать IFERROR или ISNA */
    function safe(n, env) {
      try { return ev(n, env); }
      catch (e) { if (isErr(e)) return e; throw e; }
    }

    /* формат результата, если у ячейки своего нет: =A1+7, =TODAY() — даты */
    function hint(n, s, lvl) {
      if (lvl > 12) return '';
      if (n.t === 'par') return hint(n.a, s, lvl + 1);
      if (n.t === 'ref') {
        if (n.sh !== null) { try { s = sheetByName(n.sh, s); } catch (e) { return ''; } }
        return numFormat(s, n.r0, n.c0, lvl + 1);
      }
      if (n.t === 'op' && (n.op === '+' || n.op === '-')) {
        var a = hint(n.a, s, lvl + 1), b = hint(n.b, s, lvl + 1);
        if (F.dateKind(a) && F.dateKind(b)) return n.op === '-' && F.dateKind(a) !== 'time' ? '' : a;
        return F.dateKind(a) ? a : F.dateKind(b) ? b : a === b ? a : '';
      }
      if (n.t !== 'fn') return '';
      if (/^(TODAY|DATE|EDATE|EOMONTH|WORKDAY|DATEVALUE)$/.test(n.name)) return 'yyyy-mm-dd';
      if (n.name === 'NOW') return 'yyyy-mm-dd hh:mm';
      if (/^(TIME|TIMEVALUE)$/.test(n.name)) return 'hh:mm';
      var from = /^(SUM|MIN|MAX|AVERAGE|SMALL|LARGE|MEDIAN|IFERROR|ABS)$/.test(n.name) ? 0
        : /^(IF|INDEX)$/.test(n.name) ? (n.name === 'IF' ? 1 : 0) : -1;
      return from >= 0 && n.args[from] ? hint(n.args[from], s, lvl + 1) : '';
    }
    function numFormat(s, r, c, lvl) {
      var nf = nfOf(s, r, c);
      if (nf) return nf === '@' ? '' : nf;
      if (r >= s.rows || c >= s.cols) return '';
      if (isFormulaAt(s, r, c)) return hint(astOf(raw(s, r, c)), s, lvl || 0);
      return F.parseLiteral(raw(s, r, c)).nf;
    }

    /* видимый текст ячейки: результат формулы, число/дата в своём формате */
    function text(s, r, c) {
      var t = raw(s, r, c), nf = nfOf(s, r, c);
      if (isFormulaAt(s, r, c)) return F.format(cell(s, r, c), nf || numFormat(s, r, c), lang);
      if (!nf || nf === '@' || t === '') return t;
      var v = F.parseLiteral(t).v;
      return isErr(v) || typeof v === 'boolean' ? t : F.format(v, nf, lang);
    }

    return {
      value: cell,
      text: text,
      numFormat: function (s, r, c) { return numFormat(s, r, c, 0); },
      isFormula: isFormulaAt,
      /* "r,c" → видимый результат для всех формул листа */
      map: function (s) {
        var out = {};
        for (var r = 0; r < s.rows; r++) {
          var row = s.data && s.data[r];
          if (!row) continue;
          for (var c = 0; c < s.cols; c++) {
            if (row[c] != null && isFormula(row[c]) && isFormulaAt(s, r, c)) out[r + ',' + c] = text(s, r, c);
          }
        }
        return out;
      }
    };
  }
  function isFormula(v) { return typeof v === 'string' ? v.indexOf('=') >= 0 && /^\s*=/.test(v) : false; }

  /* ==================== функции ==================== */
  /* kind: S — над отдельными значениями (массив — поэлементно);
   *       R — получает диапазоны как есть; L — вычисляет аргументы сама */
  function def(names, min, max, fn, kind) {
    names.split(' ').forEach(function (n) { FN[n] = { min: min, max: max, fn: fn, kind: kind || 'S' }; });
  }

  /* числа аргументов как в SUM: из диапазонов — только числа, а прямо
   * записанные аргументы приводятся к числу */
  function numbers(args) {
    var out = [];
    args.forEach(function (a) {
      if (isRng(a) || isArr(a)) eachOf(a, function (v) { if (isErr(v)) throw v; if (typeof v === 'number') out.push(v); });
      else out.push(num(a));
    });
    return out;
  }
  function sum(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s; }
  function mean(a) { if (!a.length) fail('#DIV/0!'); return sum(a) / a.length; }
  function minOf(a) { var m = a.length ? a[0] : 0; for (var i = 1; i < a.length; i++) if (a[i] < m) m = a[i]; return m; }
  function maxOf(a) { var m = a.length ? a[0] : 0; for (var i = 1; i < a.length; i++) if (a[i] > m) m = a[i]; return m; }
  function sorted(a) { return a.slice().sort(function (x, y) { return x - y; }); }
  function variance(a, pop) {
    if (a.length < (pop ? 1 : 2)) fail('#DIV/0!');
    var m = mean(a), s = 0;
    for (var i = 0; i < a.length; i++) s += (a[i] - m) * (a[i] - m);
    return s / (a.length - (pop ? 0 : 1));
  }
  function agg(names, fn) { def(names, 1, 255, function (args) { return fin(fn(numbers(args))); }, 'R'); }

  function countNums(args) {
    var n = 0;
    args.forEach(function (a) {
      if (isRng(a) || isArr(a)) eachOf(a, function (v) { if (typeof v === 'number') n++; });
      else if (!isErr(a)) { if (typeof a !== 'string' || typeof F.parseLiteral(a).v === 'number') n++; }
    });
    return n;
  }
  function countAll(args) {
    var n = 0;
    args.forEach(function (a) { eachOf(a, function (v) { if (v !== null && v !== undefined) n++; }); if (a === null) n++; });
    return n;
  }
  var product = function (a) { return a.length ? a.reduce(function (s, x) { return s * x; }, 1) : 0; };

  agg('SUM', sum); agg('AVERAGE', mean); agg('MIN', minOf); agg('MAX', maxOf); agg('PRODUCT', product);
  agg('SUMSQ', function (a) { return sum(a.map(function (x) { return x * x; })); });
  agg('STDEV STDEV.S', function (a) { return Math.sqrt(variance(a)); });
  agg('STDEVP STDEV.P', function (a) { return Math.sqrt(variance(a, true)); });
  agg('VAR VAR.S', function (a) { return variance(a); });
  agg('VARP VAR.P', function (a) { return variance(a, true); });
  function median(a) {
    if (!a.length) fail('#NUM!');
    var s = sorted(a), h = s.length >> 1;
    return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
  }
  agg('MEDIAN', median);
  agg('MODE MODE.SNGL', function (a) {
    var seen = new Map(), best = 1, v = null;
    a.forEach(function (x) { seen.set(x, (seen.get(x) || 0) + 1); });
    seen.forEach(function (n, x) { if (n > best) { best = n; v = x; } });
    if (v === null) fail('#N/A');
    return v;
  });
  agg('GEOMEAN', function (a) {
    if (!a.length || minOf(a) <= 0) fail('#NUM!');
    return Math.exp(sum(a.map(Math.log)) / a.length);
  });
  agg('HARMEAN', function (a) {
    if (!a.length || minOf(a) <= 0) fail('#NUM!');
    return a.length / sum(a.map(function (x) { return 1 / x; }));
  });
  agg('GCD', function (a) {
    return a.map(Math.trunc).reduce(function (x, y) { if (x < 0 || y < 0) fail('#NUM!'); while (y) { var t = x % y; x = y; y = t; } return x; }, 0);
  });
  agg('LCM', function (a) {
    return a.map(Math.trunc).reduce(function (x, y) {
      if (x < 0 || y < 0) fail('#NUM!');
      if (!x || !y) return 0;
      var p = x, q = y;
      while (q) { var t = p % q; p = q; q = t; }
      return x / p * y;
    }, 1);
  });
  def('COUNT', 1, 255, countNums, 'R');
  def('COUNTA', 1, 255, countAll, 'R');
  def('COUNTBLANK', 1, 1, function (a) {
    if (!isRng(a[0])) fail('#VALUE!');
    var used = 0;
    a[0].each(function (v) { if (v !== null && v !== '') used++; });
    return a[0].rows() * a[0].cols() - used;
  }, 'R');
  def('AVERAGEA', 1, 255, function (args) {
    var o = [];
    args.forEach(function (a) { eachOf(a, function (v) { if (isErr(v)) throw v; if (v !== null) o.push(typeof v === 'string' ? 0 : Number(v)); }); });
    return mean(o);
  }, 'R');

  var SUB = {
    1: mean, 2: null, 3: null, 4: maxOf, 5: minOf, 6: product, 7: function (a) { return Math.sqrt(variance(a)); },
    8: function (a) { return Math.sqrt(variance(a, true)); }, 9: sum, 10: function (a) { return variance(a); },
    11: function (a) { return variance(a, true); }
  };
  def('SUBTOTAL', 2, 255, function (args) {
    var k = int(single(args[0])) % 100, vals = [];
    if (!(k in SUB)) fail('#VALUE!');
    args.slice(1).forEach(function (a) {
      if (!isRng(a)) fail('#VALUE!');
      a.each(function (v, r, c, ar, ac) {
        /* вложенные промежуточные итоги не считаются дважды */
        if (/^\s*=\s*(SUBTOTAL|ПРОМЕЖУТОЧНЫЕ\.ИТОГИ)\s*\(/i.test((a.s.data[ar] && a.s.data[ar][ac]) || '')) return;
        vals.push(v);
      });
    });
    if (k === 2) return countNums([[vals]]);
    if (k === 3) return vals.filter(function (v) { return v !== null; }).length;
    return fin(SUB[k](numbers([[vals]])));
  }, 'R');

  /* ---------- математика ---------- */
  function m1(name, fn) { def(name, 1, 1, function (x) { return fin(fn(num(x))); }); }
  m1('ABS', Math.abs); m1('SIGN', function (x) { return x > 0 ? 1 : x < 0 ? -1 : 0; });
  m1('INT', function (x) { return Math.floor(Number(x.toPrecision(15))); });
  m1('SQRT', function (x) { return x < 0 ? NaN : Math.sqrt(x); });
  m1('EXP', Math.exp); m1('LN', function (x) { return x <= 0 ? NaN : Math.log(x); });
  function log10(x) { return x <= 0 ? NaN : Math.log10(x); }
  m1('LOG10', log10);
  def('LOG', 1, 2, function (x, b) {
    x = num(x); b = b === undefined ? 10 : num(b);
    if (x <= 0 || b <= 0) fail('#NUM!');
    if (b === 1) fail('#DIV/0!');
    return b === 10 ? log10(x) : b === 2 ? Math.log2(x) : Math.log(x) / Math.log(b);
  });
  'SIN COS TAN ASIN ACOS ATAN SINH COSH TANH'.split(' ').forEach(function (n) { m1(n, Math[n.toLowerCase()]); });
  def('ATAN2', 2, 2, function (x, y) { x = num(x); y = num(y); if (!x && !y) fail('#DIV/0!'); return Math.atan2(y, x); });
  m1('DEGREES', function (x) { return x * 180 / Math.PI; }); m1('RADIANS', function (x) { return x * Math.PI / 180; });
  def('PI', 0, 0, function () { return Math.PI; });
  def('RAND', 0, 0, function () { return Math.random(); });
  def('RANDBETWEEN', 2, 2, function (a, b) {
    a = Math.ceil(num(a)); b = Math.floor(num(b));
    if (a > b) fail('#NUM!');
    return a + Math.floor(Math.random() * (b - a + 1));
  });
  def('MOD', 2, 2, function (a, b) {
    a = num(a); b = num(b);
    if (!b) fail('#DIV/0!');
    var r = a - b * Math.floor(Number((a / b).toPrecision(15)));
    return Math.abs(r) < Math.abs(b) * 1e-14 ? 0 : Number(r.toPrecision(15));
  });
  def('POWER', 2, 2, function (a, b) { return binary('^', a, b); });
  def('QUOTIENT', 2, 2, function (a, b) { b = num(b); if (!b) fail('#DIV/0!'); return Math.trunc(num(a) / b); });
  def('ROUND', 2, 2, function (x, d) { return F.roundTo(num(x), int(d)); });
  function roundDir(x, d, up) {
    var k = Math.pow(10, Math.abs(d)), a = Math.abs(x);
    var y = Number((d >= 0 ? a * k : a / k).toPrecision(15));
    y = up ? Math.ceil(y) : Math.floor(y);
    return (x < 0 ? -1 : 1) * (d >= 0 ? y / k : y * k);
  }
  def('ROUNDUP', 2, 2, function (x, d) { return roundDir(num(x), int(d), true); });
  def('ROUNDDOWN', 2, 2, function (x, d) { return roundDir(num(x), int(d), false); });
  def('TRUNC', 1, 2, function (x, d) { return roundDir(num(x), d === undefined ? 0 : int(d), false); });
  function step(x, s, fn) { return Number((fn(Number((x / s).toPrecision(15))) * s).toPrecision(15)); }
  def('MROUND', 2, 2, function (x, s) {
    x = num(x); s = num(s);
    if (!x || !s) return 0;
    if (x * s < 0) fail('#NUM!');
    return step(x, s, function (q) { return Math.floor(q + 0.5); });
  });
  def('CEILING', 2, 2, function (x, s) {
    x = num(x); s = num(s);
    if (!x || !s) return 0;
    if (x > 0 && s < 0) fail('#NUM!');
    return step(x, s, Math.ceil);
  });
  def('FLOOR', 2, 2, function (x, s) {
    x = num(x); s = num(s);
    if (!x) return 0;
    if (!s) fail('#DIV/0!');
    if (x > 0 && s < 0) fail('#NUM!');
    return step(x, s, Math.floor);
  });
  def('CEILING.MATH', 1, 3, function (x, s, md) {
    x = num(x); s = s === undefined ? 1 : Math.abs(num(s));
    return s ? step(x, s, x < 0 && md !== undefined && num(md) ? Math.floor : Math.ceil) : 0;
  });
  def('FLOOR.MATH', 1, 3, function (x, s, md) {
    x = num(x); s = s === undefined ? 1 : Math.abs(num(s));
    return s ? step(x, s, x < 0 && md !== undefined && num(md) ? Math.ceil : Math.floor) : 0;
  });
  function away(x, odd) {
    var a = Math.ceil(Math.abs(x));
    if (odd ? a % 2 === 0 : a % 2 === 1) a++;
    return x < 0 ? -a : a;
  }
  m1('EVEN', function (x) { return away(x, false); }); m1('ODD', function (x) { return away(x, true); });
  function fact(n) { n = Math.trunc(n); if (n < 0) return NaN; var r = 1; for (var i = 2; i <= n && r < Infinity; i++) r *= i; return r; }
  m1('FACT', fact);
  function perm(n, k) { n = int(n); k = int(k); if (n < 0 || k < 0 || k > n) fail('#NUM!'); var r = 1; for (var i = 0; i < k && r < Infinity; i++) r *= n - i; return r; }
  def('PERMUT', 2, 2, function (n, k) { return fin(perm(n, k)); });
  def('COMBIN', 2, 2, function (n, k) {
    n = int(n); k = int(k);
    if (n < 0 || k < 0 || k > n) fail('#NUM!');
    k = Math.min(k, n - k);
    var r = 1;
    for (var i = 1; i <= k && r < Infinity; i++) r = r * (n - k + i) / i;
    return Math.round(fin(r));
  });
  def('SUMPRODUCT', 1, 255, function (args) {
    var ms = args.map(function (a) { if (isErr(a)) throw a; return toMatrix(a); }), R = ms[0].length, C = ms[0][0].length, s = 0;
    ms.forEach(function (m) { if (m.length !== R || m[0].length !== C) fail('#VALUE!'); });
    for (var r = 0; r < R; r++) for (var c = 0; c < C; c++) {
      var p = 1;
      for (var i = 0; i < ms.length; i++) { var v = ms[i][r][c]; if (isErr(v)) throw v; p *= typeof v === 'number' ? v : 0; }
      s += p;
    }
    return fin(s);
  }, 'R');

  /* ---------- условия: ">10", "<>нет", "Ив*" ---------- */
  function wild(s) {
    var re = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '~' && /[*?~]/.test(s.charAt(i + 1))) { re += '\\' + s.charAt(++i); continue; }
      re += ch === '*' ? '[\\s\\S]*' : ch === '?' ? '[\\s\\S]' : ch.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
    }
    return re;
  }
  function criterion(c) {
    c = single(c);
    if (isErr(c)) return function (v) { return isErr(v) && v.code === c.code; };
    if (c === null) c = 0;
    var op = '=', x = c;
    if (typeof c === 'string') {
      var m = /^(<=|>=|<>|=|<|>)?([\s\S]*)$/.exec(c);
      op = m[1] || '=';
      x = F.parseLiteral(m[2]).v;
      if (x === null) {
        if (op === '=') return m[1] ? function (v) { return v === null; } : function (v) { return v === null || v === ''; };
        if (op === '<>') return function (v) { return v !== null; };
        return function () { return false; };
      }
      if (isErr(x)) return function (v) { return (isErr(v) && v.code === x.code) === (op === '='); };
    }
    if (op === '=' || op === '<>') {
      var hit;
      if (typeof x === 'string') {
        var re = new RegExp('^' + wild(x) + '$', 'i');
        hit = function (v) { return typeof v === 'string' && re.test(v); };
      } else if (typeof x === 'number') {
        hit = function (v) {
          if (typeof v === 'string') v = F.parseLiteral(v).v;
          return typeof v === 'number' && sameNum(v, x);
        };
      } else hit = function (v) { return v === x; };
      return op === '=' ? hit : function (v) { return !hit(v); };
    }
    return function (v) {
      if (v === null || isErr(v) || rank(v) !== rank(x)) return false;
      var d = compare(v, x);
      return op === '<' ? d < 0 : op === '>' ? d > 0 : op === '<=' ? d <= 0 : d >= 0;
    };
  }
  /* значения диапазона vals там, где выполнены все пары (диапазон, условие) */
  function pick(pairs, vals) {
    var tests = [], base = pairs[0], out = [];
    for (var i = 0; i < pairs.length; i += 2) {
      if (!isRng(pairs[i])) { if (isErr(pairs[i])) throw pairs[i]; fail('#VALUE!'); }
      if (pairs[i].rows() !== base.rows() || pairs[i].cols() !== base.cols()) fail('#VALUE!');
      tests.push([pairs[i], criterion(pairs[i + 1])]);
    }
    /* дальше занятой части всех диапазонов ячейки пустые */
    var R = 0, C = 0;
    tests.map(function (t) { return t[0]; }).concat(vals ? [vals] : []).forEach(function (g) {
      R = Math.max(R, Math.min(base.rows(), g.s.rows - g.r0)); C = Math.max(C, Math.min(base.cols(), g.s.cols - g.c0));
    });
    for (var r = 0; r < R; r++) for (var c = 0; c < C; c++) {
      for (i = 0; i < tests.length; i++) if (!tests[i][1](tests[i][0].at(r, c))) break;
      if (i === tests.length) out.push(vals ? vals.at(r, c) : 1);
    }
    /* пустые ячейки за пределами листа тоже подходят под условие «пусто» */
    out.outside = tests.every(function (t) { return t[1](null); }) ? base.rows() * base.cols() - Math.max(0, R) * Math.max(0, C) : 0;
    return out;
  }
  function onlyNums(a) { return a.filter(function (v) { if (isErr(v)) throw v; return typeof v === 'number'; }); }
  function sameShape(v, like, ctx) {
    if (!isRng(v) || !isRng(like)) fail('#VALUE!');
    return ctx.range(v.s, v.r0, v.c0, Math.min(MAX_R - 1, v.r0 + like.rows() - 1), Math.min(MAX_C - 1, v.c0 + like.cols() - 1));
  }
  function pairsOk(a) { if (a.length % 2) fail('#VALUE!'); return a; }
  def('COUNTIF', 2, 2, function (a) { var p = pick(a); return p.length + p.outside; }, 'R');
  def('COUNTIFS', 2, 254, function (a) { var p = pick(pairsOk(a)); return p.length + p.outside; }, 'R');
  def('SUMIF', 2, 3, function (a, ctx) { return sum(onlyNums(pick([a[0], a[1]], a[2] ? sameShape(a[2], a[0], ctx) : a[0]))); }, 'R');
  def('AVERAGEIF', 2, 3, function (a, ctx) { return mean(onlyNums(pick([a[0], a[1]], a[2] ? sameShape(a[2], a[0], ctx) : a[0]))); }, 'R');
  function ifs(name, fn) {
    def(name, 3, 255, function (a) {
      if (!isRng(a[0]) || a[1] && isRng(a[1]) && (a[0].rows() !== a[1].rows() || a[0].cols() !== a[1].cols())) fail('#VALUE!');
      return fn(onlyNums(pick(pairsOk(a.slice(1)), a[0])));
    }, 'R');
  }
  ifs('SUMIFS', sum); ifs('AVERAGEIFS', mean); ifs('MINIFS', minOf); ifs('MAXIFS', maxOf);

  /* ---------- статистика ---------- */
  function kth(big) {
    return function (a) {
      var s = sorted(numbers([a[0]])), k = Math.ceil(num(single(a[1])));
      if (k < 1 || k > s.length) fail('#NUM!');
      return big ? s[s.length - k] : s[k - 1];
    };
  }
  def('LARGE', 2, 2, kth(true), 'R'); def('SMALL', 2, 2, kth(false), 'R');
  function percentile(arr, p) {
    var s = sorted(arr);
    if (!s.length || p < 0 || p > 1) fail('#NUM!');
    var x = p * (s.length - 1), i = Math.floor(x);
    return i + 1 < s.length ? s[i] + (x - i) * (s[i + 1] - s[i]) : s[i];
  }
  def('PERCENTILE PERCENTILE.INC', 2, 2, function (a) { return percentile(numbers([a[0]]), num(single(a[1]))); }, 'R');
  def('QUARTILE QUARTILE.INC', 2, 2, function (a) { return percentile(numbers([a[0]]), int(single(a[1])) / 4); }, 'R');
  function rankFn(avg) {
    return function (a) {
      var x = num(single(a[0])), asc = a[2] !== undefined && num(single(a[2])) !== 0, before = 0, same = 0;
      numbers([a[1]]).forEach(function (v) { if (sameNum(v, x)) same++; else if (asc ? v < x : v > x) before++; });
      if (!same) fail('#N/A');
      return before + 1 + (avg ? (same - 1) / 2 : 0);
    };
  }
  def('RANK RANK.EQ', 2, 3, rankFn(false), 'R'); def('RANK.AVG', 2, 3, rankFn(true), 'R');
  function paired(a, b) {
    var x = flat(toMatrix(a)), y = flat(toMatrix(b)), X = [], Y = [];
    if (x.length !== y.length) fail('#N/A');
    x.forEach(function (v, i) {
      if (isErr(v)) throw v;
      if (isErr(y[i])) throw y[i];
      if (typeof v === 'number' && typeof y[i] === 'number') { X.push(v); Y.push(y[i]); }
    });
    var mx = mean(X), my = mean(Y), xy = 0, xx = 0, yy = 0;
    X.forEach(function (v, i) { xy += (v - mx) * (Y[i] - my); xx += (v - mx) * (v - mx); yy += (Y[i] - my) * (Y[i] - my); });
    return { mx: mx, my: my, xy: xy, xx: xx, yy: yy };
  }
  function div(a, b) { if (!b) fail('#DIV/0!'); return a / b; }
  def('CORREL', 2, 2, function (a) { var p = paired(a[0], a[1]); return div(p.xy, Math.sqrt(p.xx * p.yy)); }, 'R');
  def('SLOPE', 2, 2, function (a) { var p = paired(a[1], a[0]); return div(p.xy, p.xx); }, 'R');
  def('INTERCEPT', 2, 2, function (a) { var p = paired(a[1], a[0]); return p.my - div(p.xy, p.xx) * p.mx; }, 'R');
  def('FORECAST FORECAST.LINEAR', 3, 3, function (a) {
    var p = paired(a[2], a[1]);
    return p.my + div(p.xy, p.xx) * (num(single(a[0])) - p.mx);
  }, 'R');

  /* ---------- логика ---------- */
  def('IF', 2, 3, function (a) {
    var c = a[0]();
    if (isRng(c) && c.rows() * c.cols() > 1) c = toMatrix(c);
    if (isArr(c)) {
      return lift([c, a[1](), a[2] ? a[2]() : false], function (x, y, z) { return bool(x) ? y : z; });
    }
    c = single(c);
    if (isErr(c)) throw c;
    return bool(c) ? a[1]() : a[2] ? a[2]() : false;
  }, 'L');
  function onErr(test) {
    return function (a) {
      var v = a[0]();
      if (isArr(v) || (isRng(v) && v.rows() * v.cols() > 1)) {
        return lift([toMatrix(v), a[1]()], function (x, y) { return test(x) ? y : x; });
      }
      return test(single(v)) ? a[1]() : v;
    };
  }
  def('IFERROR', 2, 2, onErr(isErr), 'L');
  def('IFNA', 2, 2, onErr(function (v) { return isErr(v) && v.code === '#N/A'; }), 'L');
  FN.IFERROR.each = FN.IFNA.each = true;
  def('IFS', 2, 254, function (a) {
    if (a.length % 2) fail('#VALUE!');
    for (var i = 0; i < a.length; i += 2) { var c = single(a[i]()); if (isErr(c)) throw c; if (bool(c)) return a[i + 1](); }
    fail('#N/A');
  }, 'L');
  def('SWITCH', 3, 254, function (a) {
    var x = single(a[0]()), i;
    if (isErr(x)) throw x;
    for (i = 1; i + 1 < a.length; i += 2) {
      var y = single(a[i]());
      if (isErr(y)) throw y;
      if (compare(x, y) === 0) return a[i + 1]();
    }
    if (i < a.length) return a[i]();
    fail('#N/A');
  }, 'L');
  def('CHOOSE', 2, 254, function (a) {
    var c = single(a[0]());
    var i = int(c);
    if (i < 1 || i >= a.length) fail('#VALUE!');
    return a[i]();
  }, 'L');
  function bools(args) {
    var o = [];
    args.forEach(function (a) {
      if (isRng(a) || isArr(a)) eachOf(a, function (v) { if (isErr(v)) throw v; if (typeof v === 'number' || typeof v === 'boolean') o.push(!!v); });
      else o.push(bool(a));
    });
    if (!o.length) fail('#VALUE!');
    return o;
  }
  def('AND', 1, 255, function (a) { return bools(a).every(Boolean); }, 'R');
  def('OR', 1, 255, function (a) { return bools(a).some(Boolean); }, 'R');
  def('XOR', 1, 254, function (a) { return bools(a).filter(Boolean).length % 2 === 1; }, 'R');
  def('NOT', 1, 1, function (x) { return !bool(x); });
  def('TRUE', 0, 0, function () { return true; }); def('FALSE', 0, 0, function () { return false; });

  /* ---------- проверки ---------- */
  function is(name, fn) {
    def(name, 1, 1, function (a) {
      var v = a[0];
      return isArr(v) || (isRng(v) && v.rows() * v.cols() > 1) ? toMatrix(v).map(function (r) { return r.map(fn); }) : fn(single(v));
    }, 'R');
    FN[name].each = true;
  }
  is('ISBLANK', function (v) { return v === null || v === undefined; });
  is('ISNUMBER', function (v) { return typeof v === 'number'; });
  is('ISTEXT', function (v) { return typeof v === 'string'; });
  is('ISNONTEXT', function (v) { return typeof v !== 'string'; });
  is('ISLOGICAL', function (v) { return typeof v === 'boolean'; });
  is('ISERROR', isErr);
  is('ISERR', function (v) { return isErr(v) && v.code !== '#N/A'; });
  is('ISNA', function (v) { return isErr(v) && v.code === '#N/A'; });
  is('N', function (v) { if (isErr(v)) throw v; return typeof v === 'number' ? v : v === true ? 1 : 0; });
  is('T', function (v) { if (isErr(v)) throw v; return typeof v === 'string' ? v : ''; });
  is('TYPE', function (v) { return isErr(v) ? 16 : typeof v === 'string' ? 2 : typeof v === 'boolean' ? 4 : 1; });
  def('ISEVEN', 1, 1, function (x) { return int(x) % 2 === 0; }); def('ISODD', 1, 1, function (x) { return int(x) % 2 !== 0; });
  def('NA', 0, 0, function () { fail('#N/A'); });

  /* ---------- текст ---------- */
  def('LEN', 1, 1, function (s) { return str(s).length; });
  def('LEFT', 1, 2, function (s, n) { n = n === undefined ? 1 : int(n); if (n < 0) fail('#VALUE!'); return str(s).slice(0, n); });
  def('RIGHT', 1, 2, function (s, n) { n = n === undefined ? 1 : int(n); if (n < 0) fail('#VALUE!'); return n ? str(s).slice(-n) : ''; });
  def('MID', 3, 3, function (s, p, n) { p = int(p); n = int(n); if (p < 1 || n < 0) fail('#VALUE!'); return str(s).substr(p - 1, n); });
  def('UPPER', 1, 1, function (s) { return str(s).toUpperCase(); });
  def('LOWER', 1, 1, function (s) { return str(s).toLowerCase(); });
  def('PROPER', 1, 1, function (s) {
    return str(s).toLowerCase().replace(/(^|[^a-z\u00df-\u00ff\u0430-\u045f])([a-z\u00df-\u00ff\u0430-\u045f])/g, function (_, a, b) { return a + b.toUpperCase(); });
  });
  def('TRIM', 1, 1, function (s) { return str(s).replace(/ +/g, ' ').replace(/^ | $/g, ''); });
  def('CLEAN', 1, 1, function (s) { return str(s).replace(/[\x00-\x1F]/g, ''); });
  def('EXACT', 2, 2, function (a, b) { return str(a) === str(b); });
  def('REPT', 2, 2, function (s, n) { s = str(s); n = int(n); if (n < 0 || s.length * n > 32767) fail('#VALUE!'); return s.repeat(n); });
  def('FIND', 2, 3, function (a, b, p) {
    p = p === undefined ? 1 : int(p); b = str(b);
    if (p < 1 || p > b.length + 1) fail('#VALUE!');
    var i = b.indexOf(str(a), p - 1);
    if (i < 0) fail('#VALUE!');
    return i + 1;
  });
  def('SEARCH', 2, 3, function (a, b, p) {
    p = p === undefined ? 1 : int(p); b = str(b);
    if (p < 1 || p > b.length + 1) fail('#VALUE!');
    var m = new RegExp(wild(str(a)), 'i').exec(b.slice(p - 1));
    if (!m) fail('#VALUE!');
    return m.index + p;
  });
  def('REPLACE', 4, 4, function (s, p, n, t) {
    s = str(s); p = int(p); n = int(n);
    if (p < 1 || n < 0) fail('#VALUE!');
    return s.slice(0, p - 1) + str(t) + s.slice(p - 1 + n);
  });
  def('SUBSTITUTE', 3, 4, function (s, a, b, k) {
    s = str(s); a = str(a); b = str(b);
    if (!a) return s;
    if (k === undefined) return s.split(a).join(b);
    k = int(k);
    if (k < 1) fail('#VALUE!');
    var i = -1;
    while (k-- > 0) { i = s.indexOf(a, i < 0 ? 0 : i + a.length); if (i < 0) return s; }
    return s.slice(0, i) + b + s.slice(i + a.length);
  });
  function concat(args) { var o = ''; args.forEach(function (a) { eachOf(a, function (v) { o += str(v); }); }); if (o.length > 32767) fail('#VALUE!'); return o; }
  def('CONCAT', 1, 254, concat, 'R');
  def('CONCATENATE', 1, 255, function (a) { return concat(a.map(single)); }, 'R');
  def('TEXTJOIN', 3, 254, function (a) {
    var d = flat(a[0]).map(str), skip = bool(single(a[1])), parts = [], o = '';
    a.slice(2).forEach(function (x) { eachOf(x, function (v) { v = str(v); if (v !== '' || !skip) parts.push(v); }); });
    parts.forEach(function (v, i) { o += (i ? d[(i - 1) % d.length] : '') + v; });
    if (o.length > 32767) fail('#VALUE!');
    return o;
  }, 'R');
  def('TEXT', 2, 2, function (v, f) {
    if (typeof v === 'string') { var x = F.parseLiteral(v).v; if (typeof x === 'number') v = x; }
    return F.format(v === null ? 0 : v, str(f), this.lang);
  });
  def('VALUE', 1, 1, function (s) { return typeof s === 'boolean' ? fail('#VALUE!') : num(s); });
  def('NUMBERVALUE', 1, 3, function (s, d, g) {
    if (typeof s === 'number') return s;
    s = str(s).replace(/\s/g, '').split(g === undefined ? ',' : str(g).charAt(0)).join('').replace(d === undefined ? '.' : str(d).charAt(0), '.');
    return num(s || 0);
  });
  def('FIXED', 1, 3, function (x, d, plain) {
    d = d === undefined ? 2 : int(d);
    x = F.roundTo(num(x), d);
    return F.format(x, (plain !== undefined && bool(plain) ? '0' : '#,##0') + (d > 0 ? '.' + '0'.repeat(Math.min(d, 20)) : ''), this.lang);
  });
  def('UNICHAR', 1, 1, function (n) { n = int(n); if (n < 1 || n > 0x10FFFF) fail('#VALUE!'); return String.fromCodePoint(n); });
  def('UNICODE', 1, 1, function (s) { s = str(s); if (!s) fail('#VALUE!'); return s.codePointAt(0); });
  /* CHAR/CODE зависят от кодовой страницы Windows: берём 1251 — в ней
   * и латиница, и кириллица */
  var cp = null;
  function cp1251() {
    if (!cp) { var b = new Uint8Array(256); for (var i = 0; i < 256; i++) b[i] = i; cp = new global.TextDecoder('windows-1251').decode(b); }
    return cp;
  }
  def('CHAR', 1, 1, function (n) { n = int(n); if (n < 1 || n > 255) fail('#VALUE!'); return cp1251().charAt(n); });
  def('CODE', 1, 1, function (s) { s = str(s); if (!s) fail('#VALUE!'); var i = cp1251().indexOf(s.charAt(0)); return i < 0 ? 63 : i; });
  def('HYPERLINK', 1, 2, function (u, t) { return t === undefined ? str(u) : t; });

  /* ---------- поиск и ссылки ---------- */
  function lineOf(v) { /* строка или столбец → { n, at(i) } */
    if (isErr(v)) throw v;
    var R = rowsOf(v), C = colsOf(v);
    if (R > 1 && C > 1) fail('#N/A');
    var n = Math.max(R, C), vert = R >= C;
    if (isRng(v)) n = Math.max(0, Math.min(n, vert ? v.s.rows - v.r0 : v.s.cols - v.c0));
    return { n: n, at: function (i) { return vert ? at(v, i, 0) : at(v, 0, i); }, src: v };
  }
  /* mode: 0 — точно, 1 — ближайшее меньшее (по возрастанию),
   * -1 — ближайшее большее (по убыванию). → номер с нуля или -1 */
  function findIn(x, line, mode, ctx) {
    if (isErr(x)) throw x;
    var i, v, n = line.n, last = -1;
    if (x === null) x = 0;
    if (mode === 0) {
      if (typeof x === 'string' && /[*?~]/.test(x)) {
        var re = new RegExp('^' + wild(x) + '$', 'i');
        for (i = 0; i < n; i++) { v = line.at(i); if (typeof v === 'string' && re.test(v)) return i; }
        return -1;
      }
      var id = isRng(line.src) && n > 32 ? line.src.key() : '', map = id && ctx.index[id];
      function keyOf(q) { return typeof q === 'number' ? 'n' + Number(q.toPrecision(15)) : typeof q === 'string' ? 's' + q.toLowerCase() : 'b' + q; }
      if (id && !map) {
        map = new Map();
        for (i = 0; i < n; i++) { v = line.at(i); if (v !== null && !isErr(v) && !map.has(keyOf(v))) map.set(keyOf(v), i); }
        ctx.index[id] = map;
      }
      if (map) { var hit = map.get(keyOf(x)); return hit === undefined ? -1 : hit; }
      for (i = 0; i < n; i++) { v = line.at(i); if (v !== null && v !== undefined && !isErr(v) && rank(v) === rank(x) && compare(v, x) === 0) return i; }
      return -1;
    }
    for (i = 0; i < n; i++) {
      v = line.at(i);
      if (v === null || v === undefined || isErr(v) || rank(v) !== rank(x)) continue;
      var d = compare(v, x);
      if (mode > 0 ? d <= 0 : d >= 0) last = i; else break;
    }
    return last;
  }
  function slice(v, r, c, h, w, ctx) {
    if (isRng(v)) return ctx.range(v.s, v.r0 + r, v.c0 + c, v.r0 + r + h - 1, v.c0 + c + w - 1);
    var out = [];
    for (var i = 0; i < h; i++) out.push(v[r + i].slice(c, c + w));
    return out;
  }
  function tableLookup(horiz) {
    return function (a, ctx) {
      var t = a[1], k = int(single(a[2])), approx = a[3] === undefined || bool(single(a[3]));
      if (isErr(t)) throw t;
      if (!isRng(t)) t = toMatrix(t);
      if (k < 1) fail('#VALUE!');
      if (k > (horiz ? rowsOf(t) : colsOf(t))) fail('#REF!');
      var line = lineOf(horiz ? slice(t, 0, 0, 1, colsOf(t), ctx) : slice(t, 0, 0, rowsOf(t), 1, ctx));
      var i = findIn(single(a[0]), line, approx ? 1 : 0, ctx);
      if (i < 0) fail('#N/A');
      return horiz ? at(t, k - 1, i) : at(t, i, k - 1);
    };
  }
  def('VLOOKUP', 3, 4, tableLookup(false), 'R'); def('HLOOKUP', 3, 4, tableLookup(true), 'R');
  def('MATCH', 2, 3, function (a, ctx) {
    var i = findIn(single(a[0]), lineOf(a[1]), a[2] === undefined ? 1 : Math.sign(num(single(a[2]))), ctx);
    if (i < 0) fail('#N/A');
    return i + 1;
  }, 'R');
  def('LOOKUP', 2, 3, function (a, ctx) {
    var v = a[1], out = a[2], R = rowsOf(v), C = colsOf(v);
    if (isErr(v)) throw v;
    if (out === undefined) { /* форма с массивом: ищем в первом, берём из последнего */
      out = C > R ? slice(v, R - 1, 0, 1, C, ctx) : slice(v, 0, C - 1, R, 1, ctx);
      v = C > R ? slice(v, 0, 0, 1, C, ctx) : slice(v, 0, 0, R, 1, ctx);
    }
    /* приём LOOKUP(2;1/(условие);…): ошибки пропускаются */
    var i = findIn(single(a[0]), lineOf(v), 1, ctx);
    if (i < 0) fail('#N/A');
    return lineOf(out).at(i);
  }, 'R');
  function xfind(a, ctx, modeAt, dirAt) {
    var x = single(a[0]), line = lineOf(a[1]), i, best = -1;
    var mode = a[modeAt] === undefined || a[modeAt] === null ? 0 : int(single(a[modeAt]));
    var back = a[dirAt] !== undefined && a[dirAt] !== null && int(single(a[dirAt])) === -1;
    if (isErr(x)) throw x;
    if (x === null) x = 0;
    var re = mode === 2 && typeof x === 'string' ? new RegExp('^' + wild(x) + '$', 'i') : null;
    if (!back && mode === 0 && !(typeof x === 'string' && /[*?~]/.test(x))) return findIn(x, line, 0, ctx);
    for (var k = 0; k < line.n; k++) {
      i = back ? line.n - 1 - k : k;
      var v = line.at(i);
      if (v === null || isErr(v) || rank(v) !== rank(x)) continue;
      if (re ? re.test(v) : compare(v, x) === 0) return i;
      if (mode === -1 && compare(v, x) < 0 && (best < 0 || compare(v, line.at(best)) > 0)) best = i;
      if (mode === 1 && compare(v, x) > 0 && (best < 0 || compare(v, line.at(best)) < 0)) best = i;
    }
    return best;
  }
  def('XMATCH', 2, 4, function (a, ctx) { var i = xfind(a, ctx, 2, 3); if (i < 0) fail('#N/A'); return i + 1; }, 'R');
  def('XLOOKUP', 3, 6, function (a, ctx) {
    if (isErr(a[2])) throw a[2];
    var i = xfind(a, ctx, 4, 5);
    if (i < 0) { if (a[3] === undefined || a[3] === null) fail('#N/A'); return a[3]; }
    return rowsOf(a[1]) >= colsOf(a[1]) ? slice(a[2], i, 0, 1, colsOf(a[2]), ctx) : slice(a[2], 0, i, rowsOf(a[2]), 1, ctx);
  }, 'R');
  def('INDEX', 2, 3, function (a, ctx) {
    var v = a[0], r = int(single(a[1])), c = a[2] === undefined ? undefined : int(single(a[2]));
    if (isErr(v)) throw v;
    if (!isRng(v)) v = toMatrix(v);
    var R = rowsOf(v), C = colsOf(v);
    if (c === undefined) { if (R === 1 && C > 1) { c = r; r = 1; } else c = C === 1 ? 1 : 0; }
    if (r < 0 || c < 0) fail('#VALUE!');
    if (r > R || c > C) fail('#REF!');
    return slice(v, r ? r - 1 : 0, c ? c - 1 : 0, r ? 1 : R, c ? 1 : C, ctx);
  }, 'R');
  def('ROW', 0, 1, function (a, ctx, env) { return a.length ? (isRng(a[0]) ? a[0].r0 + 1 : fail('#VALUE!')) : env.r + 1; }, 'R');
  def('COLUMN', 0, 1, function (a, ctx, env) { return a.length ? (isRng(a[0]) ? a[0].c0 + 1 : fail('#VALUE!')) : env.c + 1; }, 'R');
  def('ROWS', 1, 1, function (a) { if (isErr(a[0])) throw a[0]; return rowsOf(a[0]); }, 'R');
  def('COLUMNS', 1, 1, function (a) { if (isErr(a[0])) throw a[0]; return colsOf(a[0]); }, 'R');
  def('OFFSET', 3, 5, function (a, ctx) {
    var v = a[0];
    if (!isRng(v)) fail('#VALUE!');
    var r = v.r0 + int(single(a[1])), c = v.c0 + int(single(a[2]));
    var h = a[3] === undefined || a[3] === null ? v.rows() : int(single(a[3])), w = a[4] === undefined || a[4] === null ? v.cols() : int(single(a[4]));
    if (!h || !w) fail('#REF!');
    return ctx.range(v.s, r, c, r + h - Math.sign(h), c + w - Math.sign(w));
  }, 'R');
  def('INDIRECT', 1, 2, function (a, ctx, env) {
    if (a[1] !== undefined && !bool(single(a[1]))) fail('#REF!'); /* стиль R1C1 */
    var s = str(single(a[0])).trim(), ref = null;
    try { ref = readRef(s); } catch (e) { fail('#REF!'); }
    if (!ref || ref.len !== s.length || ref.n.t !== 'ref') fail('#REF!');
    return ctx.ref(ref.n, env);
  }, 'R');
  def('ADDRESS', 2, 5, function (r, c, abs, a1, sh) {
    r = int(r); c = int(c); abs = abs === undefined || abs === null ? 1 : int(abs);
    if (r < 1 || c < 1 || r > MAX_R || c > MAX_C || abs < 1 || abs > 4) fail('#VALUE!');
    var out = a1 === undefined || a1 === null || bool(a1)
      ? (abs % 2 ? '$' : '') + colName(c - 1) + (abs < 3 ? '$' : '') + r
      : 'R' + (abs < 3 ? r : '[' + r + ']') + 'C' + (abs % 2 ? c : '[' + c + ']');
    if (sh === undefined) return out;
    sh = str(sh);
    return (/^[A-Za-z_\u0400-\u04FF][\w\u0400-\u04FF.]*$/.test(sh) ? sh : "'" + sh.replace(/'/g, "''") + "'") + '!' + out;
  });

  /* ---------- дата и время ---------- */
  function serial(v) { v = num(v); if (v < 0 || v > F.MAX_SERIAL + 1) fail('#NUM!'); return v; }
  function dp(v) { return F.dateParts(serial(v)); }
  function mkDate(y, m, d) { var n = F.serialFromYMD(y, m, d); if (!(n >= 0 && n <= F.MAX_SERIAL)) fail('#NUM!'); return n; }
  function localSerial(d) {
    return F.serialFromYMD(d.getFullYear(), d.getMonth() + 1, d.getDate()) + (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400;
  }
  def('TODAY', 0, 0, function () { return Math.floor(localSerial(this.now)); });
  def('NOW', 0, 0, function () { return localSerial(this.now); });
  def('DATE', 3, 3, function (y, m, d) { y = int(y); if (y < 0 || y > 9999) fail('#NUM!'); return mkDate(y < 1900 ? y + 1900 : y, int(m), int(d)); });
  def('TIME', 3, 3, function (h, m, s) { var t = (int(h) * 3600 + int(m) * 60 + int(s)) / 86400; if (t < 0) fail('#NUM!'); return t % 1; });
  def('YEAR', 1, 1, function (v) { return dp(v).y; }); def('MONTH', 1, 1, function (v) { return dp(v).m; });
  def('DAY', 1, 1, function (v) { return dp(v).d; }); def('HOUR', 1, 1, function (v) { return dp(v).h; });
  def('MINUTE', 1, 1, function (v) { return dp(v).mi; }); def('SECOND', 1, 1, function (v) { return dp(v).s; });
  def('WEEKDAY', 1, 2, function (v, t) {
    var w = dp(v).wd; t = t === undefined ? 1 : int(t);
    if (t === 1) return w + 1;
    if (t === 2) return (w + 6) % 7 + 1;
    if (t === 3) return (w + 6) % 7;
    if (t >= 11 && t <= 17) return (w - (t - 10) + 7) % 7 + 1;
    fail('#NUM!');
  });
  function isoWeek(n) {
    n = Math.floor(n);
    var th = n - (F.dateParts(n).wd + 6) % 7 + 3; /* четверг той же недели */
    return Math.floor((th - F.serialFromYMD(F.dateParts(th).y, 1, 1)) / 7) + 1;
  }
  def('ISOWEEKNUM', 1, 1, function (v) { return isoWeek(serial(v)); });
  def('WEEKNUM', 1, 2, function (v, t) {
    var n = Math.floor(serial(v)); t = t === undefined ? 1 : int(t);
    if (t === 21) return isoWeek(n);
    var first = t === 1 || t === 17 ? 0 : t === 2 || t === 11 ? 1 : t >= 12 && t <= 16 ? t - 10 : fail('#NUM!');
    var jan = F.serialFromYMD(F.dateParts(n).y, 1, 1);
    return Math.floor((n - jan + (F.dateParts(jan).wd - first + 7) % 7) / 7) + 1;
  });
  function lastDay(y, m) { return new Date(Date.UTC(2000 + ((y % 400) + 400) % 400, m, 0)).getUTCDate(); }
  function addMonths(v, k, end) {
    var p = dp(v), t = p.y * 12 + p.m - 1 + k, y = Math.floor(t / 12), m = t - y * 12 + 1;
    return mkDate(y, m, end ? lastDay(y, m) : Math.min(p.d, lastDay(y, m)));
  }
  def('EDATE', 2, 2, function (v, k) { return addMonths(v, int(k), false); });
  def('EOMONTH', 2, 2, function (v, k) { return addMonths(v, int(k), true); });
  def('DAYS', 2, 2, function (a, b) { return Math.floor(num(a)) - Math.floor(num(b)); });
  function days360(a, b, eu) {
    var p = dp(a), q = dp(b), d1 = p.d, d2 = q.d;
    if (eu) { d1 = Math.min(d1, 30); d2 = Math.min(d2, 30); }
    else {
      if (d1 === lastDay(p.y, p.m)) d1 = 30;
      if (d2 === 31 && d1 >= 30) d2 = 30;
    }
    return (q.y - p.y) * 360 + (q.m - p.m) * 30 + d2 - d1;
  }
  def('DAYS360', 2, 3, function (a, b, eu) { return days360(a, b, eu !== undefined && bool(eu)); });
  def('YEARFRAC', 2, 3, function (a, b, basis) {
    a = Math.floor(serial(a)); b = Math.floor(serial(b)); basis = basis === undefined ? 0 : int(basis);
    if (a > b) { var t = a; a = b; b = t; }
    if (basis === 0 || basis === 4) return days360(a, b, basis === 4) / 360;
    if (basis === 2) return (b - a) / 360;
    if (basis === 3) return (b - a) / 365;
    if (basis !== 1) fail('#NUM!');
    var p = dp(a), q = dp(b), yl;
    if (q.y === p.y || (q.y === p.y + 1 && (q.m < p.m || (q.m === p.m && q.d <= p.d)))) {
      var leap = false;
      for (var y = p.y; y <= q.y; y++) if (lastDay(y, 2) === 29) { var f = F.serialFromYMD(y, 2, 29); if (f >= a && f <= b || p.y === q.y) leap = true; }
      yl = leap ? 366 : 365;
    } else yl = (F.serialFromYMD(q.y + 1, 1, 1) - F.serialFromYMD(p.y, 1, 1)) / (q.y - p.y + 1);
    return (b - a) / yl;
  });
  def('DATEDIF', 3, 3, function (a, b, u) {
    a = Math.floor(serial(a)); b = Math.floor(serial(b)); u = str(u).toUpperCase();
    if (a > b) fail('#NUM!');
    var p = dp(a), q = dp(b), months = (q.y - p.y) * 12 + q.m - p.m - (q.d < p.d ? 1 : 0);
    switch (u) {
      case 'D': return b - a;
      case 'M': return months;
      case 'Y': return Math.floor(months / 12);
      case 'YM': return months % 12;
      case 'MD': return q.d >= p.d ? q.d - p.d : q.d + lastDay(q.m === 1 ? q.y - 1 : q.y, q.m === 1 ? 12 : q.m - 1) - p.d;
      case 'YD': { var s = F.serialFromYMD(q.y, p.m, p.d); return b - (s > b ? F.serialFromYMD(q.y - 1, p.m, p.d) : s); }
    }
    fail('#NUM!');
  });
  def('DATEVALUE', 1, 1, function (s) { var x = F.parseLiteral(str(s)); if (typeof x.v !== 'number' || !/y/.test(x.nf)) fail('#VALUE!'); return Math.floor(x.v); });
  def('TIMEVALUE', 1, 1, function (s) { var x = F.parseLiteral(str(s)); if (typeof x.v !== 'number' || !/h/.test(x.nf)) fail('#VALUE!'); return x.v % 1; });
  function holidays(v) { var o = {}; if (v !== undefined && v !== null) eachOf(v, function (x) { if (isErr(x)) throw x; if (x !== null) o[Math.floor(num(x))] = 1; }); return o; }
  function isWork(n, h) { var w = (n - 1) % 7; return w !== 0 && w !== 6 && !h[n]; }
  def('NETWORKDAYS', 2, 3, function (a) {
    var s = Math.floor(serial(single(a[0]))), e = Math.floor(serial(single(a[1]))), h = holidays(a[2]), k = 0, sign = 1;
    if (s > e) { var t = s; s = e; e = t; sign = -1; }
    for (var d = s; d <= e; d++) if (isWork(d, h)) k++;
    return sign * k;
  }, 'R');
  def('WORKDAY', 2, 3, function (a) {
    var d = Math.floor(serial(single(a[0]))), k = int(single(a[1])), h = holidays(a[2]), st = k < 0 ? -1 : 1;
    for (k = Math.abs(k); k > 0;) { d += st; if (d < 1 || d > F.MAX_SERIAL) fail('#NUM!'); if (isWork(d, h)) k--; }
    return d;
  }, 'R');

  /* ---------- финансы ---------- */
  function opt(v, d) { return v === undefined || v === null ? d : num(v); }
  function pmt(r, n, pv, fv, t) {
    if (!n) fail('#NUM!');
    if (!r) return -(pv + fv) / n;
    var k = Math.pow(1 + r, n);
    return -(pv * k + fv) * r / ((k - 1) * (1 + r * t));
  }
  function fvOf(r, n, p, pv, t) {
    if (!r) return -(pv + p * n);
    var k = Math.pow(1 + r, n);
    return -(pv * k + p * (1 + r * t) * (k - 1) / r);
  }
  def('PMT', 3, 5, function (r, n, pv, fv, t) { return fin(pmt(num(r), num(n), num(pv), opt(fv, 0), opt(t, 0) ? 1 : 0)); });
  def('FV', 3, 5, function (r, n, p, pv, t) { return fin(fvOf(num(r), num(n), num(p), opt(pv, 0), opt(t, 0) ? 1 : 0)); });
  def('PV', 3, 5, function (r, n, p, fv, t) {
    r = num(r); n = num(n); p = num(p); fv = opt(fv, 0); t = opt(t, 0) ? 1 : 0;
    if (!r) return -(fv + p * n);
    var k = Math.pow(1 + r, n);
    return fin(-(fv + p * (1 + r * t) * (k - 1) / r) / k);
  });
  def('NPER', 3, 5, function (r, p, pv, fv, t) {
    r = num(r); p = num(p); pv = num(pv); fv = opt(fv, 0); t = opt(t, 0) ? 1 : 0;
    if (!r) { if (!p) fail('#NUM!'); return -(pv + fv) / p; }
    var z = p * (1 + r * t) / r;
    return fin(Math.log((z - fv) / (z + pv)) / Math.log(1 + r));
  });
  function ipmt(r, k, n, pv, fv, t) {
    if (k < 1 || k > n) fail('#NUM!');
    var p = pmt(r, n, pv, fv, t);
    if (t && k === 1) return 0;
    var bal = fvOf(r, k - 1, p, pv, t);
    return bal * r / (t ? 1 + r : 1);
  }
  def('IPMT', 4, 6, function (r, k, n, pv, fv, t) { return fin(ipmt(num(r), num(k), num(n), num(pv), opt(fv, 0), opt(t, 0) ? 1 : 0)); });
  def('PPMT', 4, 6, function (r, k, n, pv, fv, t) {
    r = num(r); n = num(n); pv = num(pv); fv = opt(fv, 0); t = opt(t, 0) ? 1 : 0;
    return fin(pmt(r, n, pv, fv, t) - ipmt(r, num(k), n, pv, fv, t));
  });
  /* корень f на (-1; ∞): Ньютон, а если не сошёлся — деление пополам */
  function solve(f, guess) {
    var x = guess, i, y, d;
    for (i = 0; i < 60; i++) {
      y = f(x); d = (f(x + 1e-7) - f(x - 1e-7)) / 2e-7;
      if (!isFinite(y) || !isFinite(d) || !d) break;
      var nx = x - y / d;
      if (nx <= -1) nx = (x - 1) / 2;
      if (Math.abs(nx - x) < 1e-12) return nx;
      x = nx;
    }
    var pts = [-0.99, -0.9, -0.5, -0.2, -0.05, 0, 0.05, 0.1, 0.3, 1, 3, 10, 100];
    for (i = 0; i + 1 < pts.length; i++) {
      var a = pts[i], b = pts[i + 1], fa = f(a), fb = f(b);
      if (!isFinite(fa) || !isFinite(fb) || fa * fb > 0) continue;
      for (var k = 0; k < 200; k++) { var m = (a + b) / 2, fm = f(m); if (fa * fm <= 0) b = m; else { a = m; fa = fm; } }
      return (a + b) / 2;
    }
    fail('#NUM!');
  }
  def('RATE', 3, 6, function (n, p, pv, fv, t, g) {
    n = num(n); p = num(p); pv = num(pv); fv = opt(fv, 0); t = opt(t, 0) ? 1 : 0;
    return solve(function (r) { return Math.abs(r) < 1e-10 ? pv + p * n + fv : -fvOf(r, n, p, pv, t) + fv; }, opt(g, 0.1));
  });
  function npv(r, v) { var s = 0; for (var i = 0; i < v.length; i++) s += v[i] / Math.pow(1 + r, i + 1); return s; }
  def('NPV', 2, 255, function (a) { return fin(npv(num(single(a[0])), numbers(a.slice(1)))); }, 'R');
  def('IRR', 1, 2, function (a) {
    var v = numbers([a[0]]);
    if (!v.some(function (x) { return x > 0; }) || !v.some(function (x) { return x < 0; })) fail('#NUM!');
    return solve(function (r) { return npv(r, v); }, a[1] === undefined ? 0.1 : num(single(a[1])));
  }, 'R');
  def('SLN', 3, 3, function (c, s, l) { l = num(l); if (!l) fail('#DIV/0!'); return (num(c) - num(s)) / l; });

  /* появились после Excel 2007: в файле пишутся с префиксом _xlfn. */
  var XLFN = Object.create(null);
  ('STDEV.S STDEV.P VAR.S VAR.P MODE.SNGL PERCENTILE.INC QUARTILE.INC RANK.EQ RANK.AVG FORECAST.LINEAR CEILING.MATH FLOOR.MATH ' +
    'MINIFS MAXIFS IFS SWITCH IFNA XOR CONCAT TEXTJOIN NUMBERVALUE UNICHAR UNICODE XLOOKUP XMATCH ISOWEEKNUM DAYS')
    .split(' ').forEach(function (n) { XLFN[n] = 1; });

  /* русские имена функций Excel */
  var RU = Object.create(null);
  ('СУММ SUM СРЗНАЧ AVERAGE СРЗНАЧА AVERAGEA МИН MIN МАКС MAX СЧЁТ COUNT СЧЕТ COUNT СЧЁТЗ COUNTA СЧЕТЗ COUNTA СЧИТАТЬПУСТОТЫ COUNTBLANK ' +
    'ПРОИЗВЕД PRODUCT ОКРУГЛ ROUND ОКРУГЛВВЕРХ ROUNDUP ОКРУГЛВНИЗ ROUNDDOWN ОКРУГЛТ MROUND ОТБР TRUNC ЦЕЛОЕ INT ОСТАТ MOD ЧАСТНОЕ QUOTIENT ' +
    'СТЕПЕНЬ POWER КОРЕНЬ SQRT ЗНАК SIGN ЧЁТН EVEN ЧЕТН EVEN НЕЧЁТ ODD НЕЧЕТ ODD ОКРВВЕРХ CEILING ОКРВНИЗ FLOOR ОКРВВЕРХ.МАТ CEILING.MATH ОКРВНИЗ.МАТ FLOOR.MATH ' +
    'ПИ PI СЛЧИС RAND СЛУЧМЕЖДУ RANDBETWEEN ФАКТР FACT ЧИСЛКОМБ COMBIN ПЕРЕСТ PERMUT НОД GCD НОК LCM ГРАДУСЫ DEGREES РАДИАНЫ RADIANS ' +
    'СУММКВ SUMSQ СУММПРОИЗВ SUMPRODUCT СУММЕСЛИ SUMIF СУММЕСЛИМН SUMIFS СЧЁТЕСЛИ COUNTIF СЧЕТЕСЛИ COUNTIF СЧЁТЕСЛИМН COUNTIFS СЧЕТЕСЛИМН COUNTIFS ' +
    'СРЗНАЧЕСЛИ AVERAGEIF СРЗНАЧЕСЛИМН AVERAGEIFS МИНЕСЛИ MINIFS МАКСЕСЛИ MAXIFS ПРОМЕЖУТОЧНЫЕ.ИТОГИ SUBTOTAL ' +
    'МЕДИАНА MEDIAN МОДА MODE МОДА.ОДН MODE.SNGL СТАНДОТКЛОН STDEV СТАНДОТКЛОН.В STDEV.S СТАНДОТКЛОН.Г STDEV.P СТАНДОТКЛОНП STDEVP ' +
    'ДИСП VAR ДИСП.В VAR.S ДИСП.Г VAR.P ДИСПР VARP НАИБОЛЬШИЙ LARGE НАИМЕНЬШИЙ SMALL РАНГ RANK РАНГ.РВ RANK.EQ РАНГ.СР RANK.AVG ' +
    'ПЕРСЕНТИЛЬ PERCENTILE ПРОЦЕНТИЛЬ.ВКЛ PERCENTILE.INC КВАРТИЛЬ QUARTILE КВАРТИЛЬ.ВКЛ QUARTILE.INC СРГЕОМ GEOMEAN СРГАРМ HARMEAN КОРРЕЛ CORREL ' +
    'НАКЛОН SLOPE ОТРЕЗОК INTERCEPT ПРЕДСКАЗ FORECAST ПРЕДСКАЗ.ЛИНЕЙН FORECAST.LINEAR ' +
    'ЕСЛИ IF И AND ИЛИ OR НЕ NOT ИСКЛИЛИ XOR ЕСЛИОШИБКА IFERROR ЕСНД IFNA ЕСЛИМН IFS УСЛОВИЯ IFS ПЕРЕКЛЮЧ SWITCH ИСТИНА TRUE ЛОЖЬ FALSE ' +
    'ЕПУСТО ISBLANK ЕЧИСЛО ISNUMBER ЕТЕКСТ ISTEXT ЕНЕТЕКСТ ISNONTEXT ЕЛОГИЧ ISLOGICAL ЕОШИБКА ISERROR ЕОШ ISERR ЕНД ISNA ЕЧЁТН ISEVEN ЕЧЕТН ISEVEN ' +
    'ЕНЕЧЁТ ISODD ЕНЕЧЕТ ISODD Ч N ТИП TYPE НД NA ' +
    'ДЛСТР LEN ЛЕВСИМВ LEFT ПРАВСИМВ RIGHT ПСТР MID ПРОПИСН UPPER СТРОЧН LOWER ПРОПНАЧ PROPER СЖПРОБЕЛЫ TRIM ПЕЧСИМВ CLEAN СОВПАД EXACT ' +
    'ПОВТОР REPT НАЙТИ FIND ПОИСК SEARCH ЗАМЕНИТЬ REPLACE ПОДСТАВИТЬ SUBSTITUTE СЦЕП CONCAT СЦЕПИТЬ CONCATENATE ОБЪЕДИНИТЬ TEXTJOIN ' +
    'ТЕКСТ TEXT ЗНАЧЕН VALUE ЧЗНАЧ NUMBERVALUE ФИКСИРОВАННЫЙ FIXED СИМВОЛ CHAR КОДСИМВ CODE ЮНИСИМВ UNICHAR ГИПЕРССЫЛКА HYPERLINK ' +
    'ВПР VLOOKUP ГПР HLOOKUP ПРОСМОТР LOOKUP ПРОСМОТРX XLOOKUP ПОИСКПОЗ MATCH ПОИСКПОЗX XMATCH ИНДЕКС INDEX ВЫБОР CHOOSE СТРОКА ROW СТОЛБЕЦ COLUMN ' +
    'ЧСТРОК ROWS ЧИСЛСТОЛБ COLUMNS СМЕЩ OFFSET ДВССЫЛ INDIRECT АДРЕС ADDRESS ' +
    'СЕГОДНЯ TODAY ТДАТА NOW ДАТА DATE ВРЕМЯ TIME ГОД YEAR МЕСЯЦ MONTH ДЕНЬ DAY ЧАС HOUR МИНУТЫ MINUTE СЕКУНДЫ SECOND ДЕНЬНЕД WEEKDAY ' +
    'НОМНЕДЕЛИ WEEKNUM НОМНЕДЕЛИ.ISO ISOWEEKNUM ДАТАМЕС EDATE КОНМЕСЯЦА EOMONTH РАЗНДАТ DATEDIF ДНИ DAYS ДНЕЙ360 DAYS360 ДОЛЯГОДА YEARFRAC ' +
    'ДАТАЗНАЧ DATEVALUE ВРЕМЗНАЧ TIMEVALUE ЧИСТРАБДНИ NETWORKDAYS РАБДЕНЬ WORKDAY ' +
    'ПЛТ PMT ПС PV БС FV КПЕР NPER СТАВКА RATE ПРПЛТ IPMT ОСПЛТ PPMT ЧПС NPV ВСД IRR АПЛ SLN')
    .split(' ').forEach(function (w, i, a) { if (i % 2 === 0) RU[w] = a[i + 1]; });

  NC.formula = {
    parse: parse, print: print, inspect: inspect, evaluator: evaluator, isFormula: isFormula,
    colName: colName, colIdx: colIdx, functions: function () { return Object.keys(FN); },
    MAX_ROWS: MAX_R, MAX_COLS: MAX_C
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
