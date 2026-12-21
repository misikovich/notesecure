/* NoteClean core — util.js
 * Базовые утилиты: UTF-8, base64, hex, случайные байты, SHA-256,
 * канонический JSON, события. Работает в браузере (Electron renderer,
 * Android WebView) и в Node (юнит-тесты). */
(function (global) {
  'use strict';
  var NC = (global.NC = global.NC || {});
  var U = (NC.util = {});

  var te = new TextEncoder();
  var td = new TextDecoder('utf-8', { fatal: false });

  U.utf8 = function (str) { return te.encode(str); };
  U.fromUtf8 = function (bytes) { return td.decode(bytes); };

  /* ---- base64 (безусловно есть и в браузере, и в Node 22) ----
   * Быстрый путь через нативные btoa/atob: ручные побайтовые циклы на
   * больших vault (мегабайты) давали заметную задержку открытия профиля
   * на Android/Windows. Нативные вызовы в 10-20 раз быстрее; ручной
   * вариант оставлен запасным для сред без atob/btoa и для строк с
   * посторонними символами (atob их не принимает). */
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function b64encodeSlow(bytes) {
    var out = '', i, b = bytes;
    for (i = 0; i < b.length; i += 3) {
      var n = b[i] << 16 | ((i + 1 < b.length ? b[i + 1] : 0) << 8) | (i + 2 < b.length ? b[i + 2] : 0);
      out += B64[(n >>> 18) & 63] + B64[(n >>> 12) & 63] +
        (i + 1 < b.length ? B64[(n >>> 6) & 63] : '=') +
        (i + 2 < b.length ? B64[n & 63] : '=');
    }
    return out;
  }
  U.b64encode = function (bytes) {
    if (typeof global.btoa === 'function') {
      try {
        var s = '', chunk = 0x8000, i, sub;
        for (i = 0; i < bytes.length; i += chunk) {
          sub = bytes.subarray ? bytes.subarray(i, i + chunk) : bytes.slice(i, i + chunk);
          s += String.fromCharCode.apply(null, sub);
        }
        return global.btoa(s);
      } catch (e) { /* неожиданный сбой — ручной путь ниже */ }
    }
    return b64encodeSlow(bytes);
  };
  function b64decodeSlow(str) {
    str = String(str).replace(/[^A-Za-z0-9+/=]/g, '');
    var out = [], i, p = 0;
    for (i = 0; i < str.length; i += 4) {
      var a = B64.indexOf(str[i]), b = B64.indexOf(str[i + 1]);
      var c = str[i + 2] === '=' ? -1 : B64.indexOf(str[i + 2]);
      var d = str[i + 3] === '=' ? -1 : B64.indexOf(str[i + 3]);
      var n = (a << 18) | (b << 12) | ((c & 63) << 6) | (d & 63);
      out.push((n >>> 16) & 255);
      if (c >= 0) out.push((n >>> 8) & 255);
      if (d >= 0) out.push(n & 255);
    }
    return new Uint8Array(out);
  }
  U.b64decode = function (str) {
    var raw = String(str);
    if (typeof global.atob === 'function') {
      try {
        var s = global.atob(raw), out = new Uint8Array(s.length), i;
        for (i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
        return out;
      } catch (e) { /* пробелы/мусор — терпимый ручной путь ниже */ }
    }
    return b64decodeSlow(raw);
  };

  U.hex = function (bytes) {
    var s = '', i;
    for (i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return s;
  };
  U.fromHex = function (hex) {
    var out = new Uint8Array(hex.length >> 1), i;
    for (i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  };

  /* ---- случайность ---- */
  U.randomBytes = function (n) {
    var b = new Uint8Array(n);
    (global.crypto || global.msCrypto).getRandomValues(b);
    return b;
  };
  /* Короткий читаемый id записи (16 байт энтропии) */
  U.id = function () { return U.b64encode(U.randomBytes(12)).replace(/[+/=]/g, '').slice(0, 16); };
  U.now = function () { return Date.now(); };

  /* Число символов текста: кодовые точки Unicode, поэтому эмодзи и другие
   * суррогатные пары считаются за один символ, а не за два. */
  U.charCount = function (s) {
    s = String(s == null ? '' : s);
    var n = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) {
        var d = s.charCodeAt(i + 1);
        if (d >= 0xDC00 && d <= 0xDFFF) i++;
      }
      n++;
    }
    return n;
  };

  /* ---- байтовые помощники ---- */
  U.concat = function (arrs) {
    var len = 0, i, out, off = 0;
    for (i = 0; i < arrs.length; i++) len += arrs[i].length;
    out = new Uint8Array(len);
    for (i = 0; i < arrs.length; i++) { out.set(arrs[i], off); off += arrs[i].length; }
    return out;
  };
  U.toStr = function (bytes) { /* бинарная строка для btoa-совместимости */ return String.fromCharCode.apply(null, bytes); };
  U.fromStr = function (s) {
    var out = new Uint8Array(s.length), i;
    for (i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
    return out;
  };
  /* Сравнение с защитой от timing-атак (насколько это возможно в JS) */
  U.equal = function (a, b) {
    if (a.length !== b.length) return false;
    var d = 0, i;
    for (i = 0; i < a.length; i++) d |= a[i] ^ b[i];
    return d === 0;
  };

  /* ---- SHA-256 ---- */
  U.sha256 = function (bytes) {
    return global.crypto.subtle.digest('SHA-256', bytes).then(function (buf) {
      return new Uint8Array(buf);
    });
  };

  /* ---- Канонический JSON: рекурсивная сортировка ключей.
   * Нужен для детерминированных хешей записей и транскрипта handshake. ---- */
  U.canon = function (v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) {
      var parts = [], i;
      for (i = 0; i < v.length; i++) parts.push(U.canon(v[i]));
      return '[' + parts.join(',') + ']';
    }
    var keys = Object.keys(v).sort(), out = [], k;
    for (i = 0; i < keys.length; i++) {
      k = keys[i];
      if (v[k] === undefined) continue;
      out.push(JSON.stringify(k) + ':' + U.canon(v[k]));
    }
    return '{' + out.join(',') + '}';
  };
  U.canonBytes = function (v) { return U.utf8(U.canon(v)); };

  /* ---- События ---- */
  function Emitter() { this._h = {}; }
  Emitter.prototype.on = function (ev, fn) {
    (this._h[ev] = this._h[ev] || []).push(fn); return this;
  };
  Emitter.prototype.off = function (ev, fn) {
    var l = this._h[ev]; if (!l) return this;
    var i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); return this;
  };
  Emitter.prototype.emit = function (ev) {
    var l = this._h[ev]; if (!l) return this;
    var args = Array.prototype.slice.call(arguments, 1), i;
    for (i = 0; i < l.length; i++) {
      try { l[i].apply(null, args); } catch (e) { if (global.console) console.error('[NC] handler error', ev, e); }
    }
    return this;
  };
  U.Emitter = Emitter;

  /* ---- misc ---- */
  U.clamp = function (x, a, b) { return x < a ? a : x > b ? b : x; };
  U.sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  U.isBrowser = typeof document !== 'undefined';

  /* ---- Сложность пароля ----
   * Детерминированная проверка слабых паролей (без сети и словарей):
   * длина >= 8; не один повторяющийся символ (11111111); не повторяющийся
   * шаблон (12121212, abcabcabc); не монотонная последовательность
   * (12345678, abcdefgh); не длинный ряд с клавиатуры (qwertyui, asdfghjk);
   * не популярный пароль (password, qwerty123, ...). Возвращает
   * { ok, score 0..6, label для индикатора, reason — почему отклонён }. */
  U.pwStrength = function (pw) {
    pw = String(pw == null ? '' : pw);
    var res = { ok: false, score: 0, label: 'Слишком короткий: нужно минимум 8 символов', reason: '' };
    if (pw.length < 8) {
      res.reason = 'Пароль должен содержать минимум 8 символов.';
      return res;
    }
    function weak(label, reason) {
      res.ok = false; res.score = 0; res.label = label; res.reason = reason; return res;
    }
    var low = pw.toLowerCase();
    var uniq = {}, i;
    for (i = 0; i < pw.length; i++) uniq[pw[i]] = 1;
    var uniqN = Object.keys(uniq).length;
    if (/^(.)\1+$/.test(pw)) {
      return weak('Очень слабый: один повторяющийся символ',
        'Пароль из одного повторяющегося символа легко угадать — придумайте другой.');
    }
    if (uniqN <= 2) {
      return weak('Очень слабый: мало разных символов',
        'Слишком мало разных символов (меньше 3) — такой пароль легко перебрать.');
    }
    if (/^(.{1,4})\1+$/.test(pw)) {
      return weak('Очень слабый: повторяющийся шаблон',
        'Пароль состоит из повторяющегося шаблона — придумайте другой.');
    }
    var up = true, dn = true;
    for (i = 1; i < low.length; i++) {
      var d = low.charCodeAt(i) - low.charCodeAt(i - 1);
      if (d !== 1) up = false;
      if (d !== -1) dn = false;
    }
    if (up || dn) {
      return weak('Очень слабый: простая последовательность',
        'Пароль — простая последовательность символов (например, 12345678) — придумайте другой.');
    }
    var rows = ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', 'qazwsx', '1q2w3e4r', '1qaz2wsx'];
    for (i = 0; i < rows.length; i++) {
      var r = rows[i];
      for (var len = 8; len <= r.length; len++) {
        for (var st = 0; st + len <= r.length; st++) {
          var sub = r.substr(st, len);
          if (low.indexOf(sub) >= 0 || low.indexOf(sub.split('').reverse().join('')) >= 0) {
            return weak('Очень слабый: ряд клавиатуры',
              'Пароль содержит длинный ряд символов с клавиатуры — придумайте другой.');
          }
        }
      }
    }
    var common = ['password', 'password1', 'password123', 'qwerty123', '12345678', '123456789', '1234567890',
      'iloveyou', 'admin123', 'admin1234', 'letmein', 'welcome1', 'football', 'monkey123', 'dragon123',
      'sunshine', 'princess', 'abc12345', 'qwerty12', 'пароль12', 'йцукенгш'];
    if (common.indexOf(low) >= 0) {
      return weak('Очень слабый: популярный пароль',
        'Этот пароль есть в списке самых распространённых — придумайте другой.');
    }
    var score = 0;
    if (pw.length >= 8) score++;
    if (pw.length >= 12) score++;
    if (pw.length >= 16) score++;
    if (/[a-zа-яё]/i.test(pw)) score++;
    if (/\d/.test(pw)) score++;
    if (/[^A-Za-zА-Яа-яЁё0-9]/.test(pw)) score++;
    res.ok = true;
    res.score = score;
    res.label = score >= 5 ? 'Отличный пароль' : score >= 4 ? 'Хороший пароль' : score >= 3 ? 'Средний пароль' : 'Слабый пароль';
    return res;
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
