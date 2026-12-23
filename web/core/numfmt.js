/* NoteClean core — numfmt.js: значения ячеек и числовые форматы Excel.
 *
 * Чистый JS без DOM. Общий для вычислителя формул (formula.js), сетки
 * (sheets.js), импорта и экспорта .xlsx:
 *   - parseLiteral(raw): текст ячейки → число / дата / логическое / ошибка;
 *   - даты Excel (1900) ↔ год, месяц, день;
 *   - format(value, code, lang): показ значения по коду формата Excel. */
(function (global) {
  'use strict';
  var NC = global.NC || (global.NC = {});

  var MAX_SERIAL = 2958465; /* 9999-12-31 */
  var RE_NUM = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;
  var RE_ERR = /^#(?:N\/A|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|NULL!|CIRC!)$/;

  /* Ошибка Excel как значение: #N/A, #DIV/0!… */
  function XErr(code) { this.code = code; }
  XErr.prototype.toString = function () { return this.code; };

  /* ==================== даты ==================== */
  function serialFromYMD(y, m, d) {
    var dt = new Date(0);
    dt.setUTCFullYear(y, m - 1, d);
    dt.setUTCHours(0, 0, 0, 0);
    var n = Math.round(dt.getTime() / 86400000) + 25569;
    /* в Excel есть несуществующее 29.02.1900, поэтому до марта 1900 — сдвиг */
    return n < 61 ? n - 1 : n;
  }
  function isRealDate(y, m, d) {
    if (m < 1 || m > 12 || d < 1) return false;
    return d <= new Date(Date.UTC(2000 + (y % 400), m, 0)).getUTCDate();
  }
  /* серийный номер → { y, m, d, h, mi, s, wd } (wd: 0 — воскресенье) */
  function dateParts(serial) {
    var days = Math.floor(serial);
    var sec = Math.round((serial - days) * 86400);
    if (sec >= 86400) { days++; sec -= 86400; }
    var o = { h: Math.floor(sec / 3600), mi: Math.floor(sec % 3600 / 60), s: sec % 60, wd: ((days - 1) % 7 + 7) % 7 };
    if (days === 60) { o.y = 1900; o.m = 2; o.d = 29; return o; }
    if (days === 0) { o.y = 1900; o.m = 1; o.d = 0; return o; }
    var dt = new Date((days < 60 ? days + 1 : days) * 86400000 - 25569 * 86400000);
    o.y = dt.getUTCFullYear(); o.m = dt.getUTCMonth() + 1; o.d = dt.getUTCDate();
    return o;
  }

  /* ==================== значение ячейки из текста ==================== */
  /* → { v: null|number|string|boolean|XErr, nf: подсказка формата } */
  function parseLiteral(raw) {
    var s = raw == null ? '' : String(raw);
    if (s === '') return { v: null, nf: '' };
    var t = s.trim(), m;
    if (t.length > 40 || t === '') return { v: s, nf: '' };
    var c = t.charCodeAt(0);
    var numeric = (c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46;
    if (numeric) {
      if (RE_NUM.test(t)) { var n = Number(t); return isFinite(n) ? { v: n, nf: '' } : { v: s, nf: '' }; }
      if ((m = /^([-+]?(?:\d+(?:\.\d*)?|\.\d+))\s?%$/.exec(t))) {
        var dec = (m[1].split('.')[1] || '').length;
        return { v: shift(Number(m[1]), -2), nf: dec ? '0.' + new Array(dec + 1).join('0') + '%' : '0%' };
      }
      var y, mo, d, tail, iso;
      if ((m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(t))) {
        y = +m[1]; mo = +m[2]; d = +m[3]; tail = 4; iso = true;
      } else if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?: (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(t))) {
        y = +m[3]; mo = +m[2]; d = +m[1]; tail = 4; iso = false;
      }
      if (tail && y >= 1900 && isRealDate(y, mo, d)) {
        var time = 0;
        if (m[tail] !== undefined) {
          if (+m[tail] > 23 || +m[tail + 1] > 59 || +(m[tail + 2] || 0) > 59) return { v: s, nf: '' };
          time = (+m[tail] * 3600 + +m[tail + 1] * 60 + +(m[tail + 2] || 0)) / 86400;
        }
        return {
          v: serialFromYMD(y, mo, d) + time,
          nf: (iso ? 'yyyy-mm-dd' : 'dd.mm.yyyy') + (m[tail] !== undefined ? (m[tail + 2] ? ' hh:mm:ss' : ' hh:mm') : '')
        };
      }
      if ((m = /^(-?)(\d{1,4}):([0-5]\d)(?::([0-5]\d))?$/.exec(t))) {
        var v = (+m[2] * 3600 + +m[3] * 60 + +(m[4] || 0)) / 86400;
        var h = +m[2] > 23 ? '[h]' : 'hh';
        return { v: m[1] ? -v : v, nf: h + (m[4] ? ':mm:ss' : ':mm') };
      }
      return { v: s, nf: '' };
    }
    if (c === 35 && RE_ERR.test(t)) return { v: new XErr(t), nf: '' };
    if (t.length <= 6) {
      var up = t.toUpperCase();
      if (up === 'TRUE' || up === 'ИСТИНА') return { v: true, nf: '' };
      if (up === 'FALSE' || up === 'ЛОЖЬ') return { v: false, nf: '' };
    }
    return { v: s, nf: '' };
  }

  /* ==================== числа ==================== */
  /* x · 10^d через десятичную запись — без двоичного шума */
  function shift(x, d) {
    var p = String(x).split('e');
    return Number(p[0] + 'e' + ((p[1] ? Number(p[1]) : 0) + d));
  }
  /* округление «половина от нуля» по 15 значащим цифрам, как в Excel */
  function roundTo(x, d) {
    if (!isFinite(x) || x === 0) return x;
    var a = Math.abs(Number(x.toPrecision(15)));
    var r = shift(Math.round(shift(a, d)), -d);
    return x < 0 ? -r : r;
  }
  /* «Общий» формат: до 10 знаков после точки, без хвоста двоичного шума */
  function general(n) {
    if (n === 0) return '0';
    var a = Math.abs(n);
    if (a < 1e-5 || a >= 1e15) return String(Number(n.toPrecision(15))).replace('e+', 'E+').replace('e-', 'E-');
    return String(Math.round(n * 1e10) / 1e10 || Number(n.toPrecision(10)));
  }

  /* ==================== код формата ==================== */
  var CUR = { '\u0434': 'd', '\u043c': 'm', '\u0433': 'y', '\u0447': 'h', '\u0441': 's' }; /* д м г ч с */
  var cache = {}, cacheN = 0;

  /* разбор секции на лексемы: lit, dig (0 # ?), dot, comma, pct, exp, date, … */
  function parseSection(src) {
    var toks = [], i = 0, n = src.length, cond = null, lang = '', m, hasDate = false, text = false, gen = false;
    function lit(s) {
      var last = toks[toks.length - 1];
      if (last && last.t === 'lit') last.v += s; else toks.push({ t: 'lit', v: s });
    }
    while (i < n) {
      var ch = src.charAt(i);
      if (ch === '"') {
        var e = src.indexOf('"', i + 1);
        if (e < 0) e = n;
        lit(src.slice(i + 1, e)); i = e + 1; continue;
      }
      if (ch === '\\') { lit(src.charAt(i + 1)); i += 2; continue; }
      if (ch === '_') { lit(' '); i += 2; continue; }
      if (ch === '*') { i += 2; continue; }
      if (ch === '[') {
        var b = src.indexOf(']', i);
        if (b < 0) b = n;
        var inner = src.slice(i + 1, b);
        if ((m = /^\$([^-]*)(?:-([0-9A-Fa-f]+))?$/.exec(inner))) {
          if (m[1]) lit(m[1]);
          var lc = m[2] ? parseInt(m[2], 16) & 0xFFFF : 0;
          if ((lc & 0x3FF) === 0x19) lang = 'ru';
          else if ((lc & 0x3FF) === 0x09) lang = 'en';
        } else if ((m = /^(<=|>=|<>|<|>|=)\s*(-?[\d.]+)$/.exec(inner))) cond = { op: m[1], n: Number(m[2]) };
        else if (/^(h+|m+|s+|ч+|м+|с+)$/i.test(inner)) {
          var k = inner.charAt(0).toLowerCase();
          toks.push({ t: 'el', k: CUR[k] || k, w: inner.length }); hasDate = true;
        }
        i = b + 1; continue;
      }
      if (/^general/i.test(src.slice(i, i + 7))) { toks.push({ t: 'gen' }); gen = true; i += 7; continue; }
      if (/^основной/i.test(src.slice(i, i + 8))) { toks.push({ t: 'gen' }); gen = true; i += 8; continue; }
      if ((m = /^(am\/pm|a\/p)/i.exec(src.slice(i)))) { toks.push({ t: 'ap', v: m[1] }); hasDate = true; i += m[1].length; continue; }
      if ((m = /^[eE][+-](0+)/.exec(src.slice(i)))) {
        toks.push({ t: 'exp', w: m[1].length, plus: src.charAt(i + 1) === '+' }); i += m[0].length; continue;
      }
      var lo = ch.toLowerCase();
      lo = CUR[lo] || lo;
      if ('ymdhs'.indexOf(lo) >= 0) {
        var j = i;
        while (j < n) { var q = src.charAt(j).toLowerCase(); if ((CUR[q] || q) !== lo) break; j++; }
        toks.push({ t: 'date', k: lo, w: j - i }); hasDate = true; i = j; continue;
      }
      if (ch === '0' || ch === '#' || ch === '?') { toks.push({ t: 'dig', v: ch }); i++; continue; }
      if (ch === '.') { toks.push({ t: 'dot' }); i++; continue; }
      if (ch === ',') { toks.push({ t: 'comma' }); i++; continue; }
      if (ch === '%') { toks.push({ t: 'pct' }); i++; continue; }
      if (ch === '@') { toks.push({ t: 'at' }); text = true; i++; continue; }
      if (ch === '/' && toks.length && toks[toks.length - 1].t === 'dig') {
        m = /^\/([0-9#?]+)/.exec(src.slice(i));
        if (m) { toks.push({ t: 'frac', v: m[1] }); i += m[0].length; continue; }
      }
      lit(ch); i++;
    }
    return { toks: toks, cond: cond, lang: lang, date: hasDate, text: text, gen: gen };
  }

  function compile(code) {
    if (cache[code]) return cache[code];
    var parts = [], cur = '', inQ = false, inB = false;
    for (var i = 0; i < code.length; i++) {
      var ch = code.charAt(i);
      if (!inQ && !inB && ch === '\\') { cur += ch + code.charAt(i + 1); i++; continue; }
      if (ch === '"' && !inB) inQ = !inQ;
      else if (!inQ && ch === '[') inB = true;
      else if (!inQ && ch === ']') inB = false;
      if (ch === ';' && !inQ && !inB) { parts.push(cur); cur = ''; continue; }
      cur += ch;
    }
    parts.push(cur);
    var out = parts.slice(0, 4).map(parseSection);
    if (cacheN > 500) { cache = {}; cacheN = 0; }
    cache[code] = out; cacheN++;
    return out;
  }

  function condOk(c, n) {
    switch (c.op) {
      case '<': return n < c.n;
      case '>': return n > c.n;
      case '<=': return n <= c.n;
      case '>=': return n >= c.n;
      case '<>': return n !== c.n;
      default: return n === c.n;
    }
  }

  var MON = {
    ru: ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'],
    ruG: ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'],
    ruS: ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'],
    en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
  };
  var DAY = {
    ru: ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'],
    ruS: ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'],
    en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  };
  function pad(n, w) { var s = String(n); while (s.length < w) s = '0' + s; return s; }

  function formatDate(sec, n, lang) {
    lang = sec.lang || lang;
    var toks = sec.toks, elapsed = false, ap = false, hasDay = false, k, fracW = 0;
    for (k = 0; k < toks.length; k++) {
      if (toks[k].t === 'el') elapsed = true;
      if (toks[k].t === 'ap') ap = true;
      if (toks[k].t === 'date' && toks[k].k === 'd' && toks[k].w < 3) hasDay = true;
      /* доли секунды: ss.00 */
      if (toks[k].t === 'dot') { var z = k + 1; while (toks[z] && toks[z].t === 'dig') z++; fracW = Math.max(fracW, z - k - 1); }
    }
    if (n > MAX_SERIAL + 1 || (n < 0 && !elapsed)) return null;
    var neg = n < 0, unit = Math.pow(10, Math.min(fracW, 3));
    var total = Math.round(Math.abs(n) * 86400 * unit) / unit; /* секунды от начала */
    var whole = Math.floor(total + 1e-9), frac = total - whole;
    var p = dateParts(whole / 86400);
    var out = neg ? '-' : '';
    /* m — минуты, если рядом часы слева или секунды справа */
    function isMinute(ix) {
      var a, t;
      for (a = ix - 1; a >= 0; a--) { t = toks[a]; if (t.t === 'date' || t.t === 'el') { if (t.k === 'h') return true; break; } }
      for (a = ix + 1; a < toks.length; a++) { t = toks[a]; if (t.t === 'date' || t.t === 'el') return t.k === 's'; }
      return false;
    }
    for (k = 0; k < toks.length; k++) {
      var t = toks[k];
      if (t.t === 'lit') out += t.v;
      else if (t.t === 'el') out += pad(Math.floor(whole / (t.k === 'h' ? 3600 : t.k === 'm' ? 60 : 1)), t.w);
      else if (t.t === 'ap') out += t.v.length > 3 ? (p.h < 12 ? 'AM' : 'PM') : (p.h < 12 ? 'A' : 'P');
      else if (t.t === 'dot') {
        var w = 0;
        while (toks[k + 1] && toks[k + 1].t === 'dig') { w++; k++; }
        out += '.' + (w ? frac.toFixed(w).slice(2) : '');
      } else if (t.t === 'comma') out += ',';
      else if (t.t === 'dig') out += t.v === '0' ? '0' : '';
      else if (t.t === 'date') {
        if (t.k === 'y') out += t.w > 2 ? pad(p.y, 4) : pad(p.y % 100, 2);
        else if (t.k === 'd') {
          if (t.w < 3) out += pad(p.d, t.w);
          else if (t.w === 3) out += lang === 'ru' ? DAY.ruS[p.wd] : DAY.en[p.wd].slice(0, 3);
          else out += DAY[lang === 'ru' ? 'ru' : 'en'][p.wd];
        } else if (t.k === 'h') out += pad(ap ? (p.h % 12 || 12) : p.h, Math.min(t.w, 2));
        else if (t.k === 's') out += pad(p.s, Math.min(t.w, 2));
        else if (isMinute(k) && t.w < 3) out += pad(p.mi, t.w);
        else if (t.w < 3) out += pad(p.m, t.w);
        else if (t.w === 3) out += lang === 'ru' ? MON.ruS[p.m - 1] : MON.en[p.m - 1].slice(0, 3);
        else if (t.w === 5) out += MON[lang === 'ru' ? 'ru' : 'en'][p.m - 1].charAt(0).toUpperCase();
        else out += lang === 'ru' ? MON[hasDay ? 'ruG' : 'ru'][p.m - 1] : MON.en[p.m - 1];
      }
    }
    return out;
  }

  function gcd(a, b) { while (b) { var t = a % b; a = b; b = t; } return a; }

  function formatNumber(sec, x, lang) {
    var toks = sec.toks, k, t, group = lang === 'ru' ? '\u00a0' : ',';
    var ints = 0, decs = [], seenDot = false, pct = 0, thousands = false, scale = 0, exp = null, frac = null, lastDig = -1;
    for (k = 0; k < toks.length; k++) if (toks[k].t === 'dig') lastDig = k;
    for (k = 0; k < toks.length; k++) {
      t = toks[k];
      if (t.t === 'dig') { if (seenDot) decs.push(t.v); else ints++; }
      else if (t.t === 'dot') seenDot = true;
      else if (t.t === 'pct') pct++;
      else if (t.t === 'exp') exp = t;
      else if (t.t === 'frac') frac = t;
      else if (t.t === 'comma') {
        if (k > lastDig && lastDig >= 0) scale++;
        else if (ints && !seenDot) thousands = true;
      }
    }
    if (pct) x = shift(x, 2 * pct);
    if (scale) x = shift(x, -3 * scale);
    var e = 0;
    if (exp && x !== 0) {
      e = Math.floor(Math.log(x) / Math.LN10 + 1e-12);
      if (ints > 1) e = Math.floor(e / ints) * ints;
      x = shift(x, -e);
      if (roundTo(x, decs.length) >= Math.pow(10, Math.max(1, ints))) { x = x / Math.pow(10, Math.max(1, ints)); e += Math.max(1, ints); }
    }

    /* дробь: # ?/? или # ?/8 */
    if (frac) {
      var whole = Math.floor(x), rest = x - whole, num = 0, den = 1;
      if (/^[1-9]\d*$/.test(frac.v)) { den = Number(frac.v); num = Math.round(rest * den); }
      else {
        var maxDen = Math.pow(10, frac.v.length) - 1, best = Infinity;
        for (var dd = 1; dd <= maxDen && best > 1e-12; dd++) {
          var nn = Math.round(rest * dd), er = Math.abs(rest - nn / dd);
          if (er < best - 1e-12) { best = er; num = nn; den = dd; }
        }
        var g = gcd(num, den) || 1;
        num /= g; den /= g;
      }
      if (num === den) { whole++; num = 0; }
      var hasWhole = false;
      for (k = 0; k < toks.length; k++) if (toks[k].t === 'lit' && /\s/.test(toks[k].v) && k > 0) hasWhole = true;
      if (!hasWhole) return (whole * den + num) + '/' + den;
      if (!num) return String(whole);
      return (whole ? whole + ' ' : '') + num + '/' + den;
    }

    if (!sec.gen) x = roundTo(x, decs.length);
    var str = x < 1e21 ? x.toFixed(Math.min(decs.length, 20)) : String(x);
    var parts = str.split('.'), I = parts[0] === '0' ? '' : parts[0], D = parts[1] || '';
    /* незначащие нули справа под # не показываем */
    var dEnd = decs.length;
    while (dEnd > 0 && decs[dEnd - 1] !== '0' && (D.charAt(dEnd - 1) || '0') === '0') dEnd--;

    var out = '', pos = ints, di = 0, first = true;
    seenDot = false;
    /* цифра I на месте place (0 — единицы) с разделителем тысяч слева от неё */
    function digitAt(place, ph) {
      var c = I.charAt(I.length - 1 - place);
      if (!c) c = ph === '0' ? '0' : ph === '?' ? ' ' : '';
      if (c && thousands && place > 0 && place % 3 === 0) return c + (c === ' ' ? ' ' : group);
      return c;
    }
    for (k = 0; k < toks.length; k++) {
      t = toks[k];
      if (t.t === 'lit') out += t.v;
      else if (t.t === 'pct') out += '%';
      else if (t.t === 'dot') {
        if (!ints && I) out += I;
        out += (dEnd > 0 || decs.indexOf('0') >= 0 || !decs.length) ? '.' : '';
        seenDot = true;
      } else if (t.t === 'dig') {
        if (seenDot) { if (di < dEnd) out += D.charAt(di) || '0'; else if (t.v === '?') out += ' '; di++; }
        else {
          if (first) {
            for (var hi = I.length - 1; hi >= ints; hi--) out += digitAt(hi, '');
            first = false;
          }
          pos--;
          out += digitAt(pos, t.v);
        }
      } else if (t.t === 'exp') out += 'E' + (e < 0 ? '-' : t.plus ? '+' : '') + pad(Math.abs(e), t.w);
      else if (t.t === 'gen') out += general(x);
    }
    return out;
  }

  /* Показ значения v по коду формата Excel. lang — 'ru' | 'en': разделитель
   * тысяч (неразрывный пробел или запятая) и названия месяцев. Десятичный
   * разделитель всегда точка — как при вводе в ячейку. */
  function format(v, code, lang) {
    if (v === null || v === undefined) return '';
    if (v instanceof XErr) return v.code;
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    code = String(code || '');
    if (typeof v === 'string') {
      if (!code || code === '@' || code.indexOf('@') < 0) return v;
      var secs = compile(code), ts = secs[3] || (secs[secs.length - 1].text ? secs[secs.length - 1] : null);
      if (!ts) return v;
      return ts.toks.map(function (t) { return t.t === 'at' ? v : t.t === 'lit' ? t.v : ''; }).join('');
    }
    if (!isFinite(v)) return '#NUM!';
    /* «Краткий формат даты» Excel зависит от системы; у нас это ISO */
    if (code === 'm/d/yyyy') code = 'yyyy-mm-dd';
    else if (code === 'm/d/yyyy h:mm') code = 'yyyy-mm-dd hh:mm';
    if (!code || code === '@' || /^general$/i.test(code)) return general(v);
    var s = compile(code), sec, neg = v < 0, explicitNeg = false, i;
    if (s[0].cond || (s[1] && s[1].cond)) {
      for (i = 0; i < s.length && i < 3; i++) if (!s[i].cond || condOk(s[i].cond, v)) { sec = s[i]; break; }
      if (!sec) return '########';
      explicitNeg = neg && i > 0 && !!sec.cond;
    } else if (s.length === 1 || (s.length === 2 && s[1].text)) sec = s[0];
    else if (neg) { sec = s[1]; explicitNeg = true; }
    else if (v === 0 && s.length > 2) sec = s[2];
    else sec = s[0];
    if (sec.date) {
      var ds = formatDate(sec, v, lang);
      return ds === null ? general(v) : ds;
    }
    if (sec.text) return general(v);
    var out = formatNumber(sec, Math.abs(v), lang);
    return neg && !explicitNeg ? '-' + out : out;
  }

  /* '' | 'date' | 'time' | 'datetime' — вид формата */
  function dateKind(code) {
    if (!code) return '';
    var sec = compile(String(code))[0], d = false, t = false;
    if (!sec.date) return '';
    for (var i = 0; i < sec.toks.length; i++) {
      var k = sec.toks[i];
      if (k.t === 'el' || k.t === 'ap' || (k.t === 'date' && (k.k === 'h' || k.k === 's'))) t = true;
      else if (k.t === 'date' && (k.k === 'y' || k.k === 'd')) d = true;
    }
    if (!d && !t) d = true;
    return d && t ? 'datetime' : d ? 'date' : 'time';
  }

  /* встроенные форматы Excel (код по numFmtId) */
  var BUILTIN = {
    1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 5: '"$"#,##0;\\-"$"#,##0', 6: '"$"#,##0;[Red]\\-"$"#,##0',
    7: '"$"#,##0.00;\\-"$"#,##0.00', 8: '"$"#,##0.00;[Red]\\-"$"#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00',
    12: '# ?/?', 13: '# ??/??', 14: 'm/d/yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM',
    19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'm/d/yyyy h:mm', 37: '#,##0;\\-#,##0', 38: '#,##0;[Red]\\-#,##0',
    39: '#,##0.00;\\-#,##0.00', 40: '#,##0.00;[Red]\\-#,##0.00', 45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss.0',
    48: '##0.0E+0', 49: '@'
  };

  NC.numfmt = {
    XErr: XErr, parseLiteral: parseLiteral, format: format, general: general, roundTo: roundTo,
    dateParts: dateParts, serialFromYMD: serialFromYMD, dateKind: dateKind, BUILTIN: BUILTIN, MAX_SERIAL: MAX_SERIAL
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
