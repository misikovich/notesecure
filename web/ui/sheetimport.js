/* NoteClean UI — sheetimport.js: импорт таблиц из Excel (.xlsx, .xlsm, .xls) и CSV/TSV
 *
 * Полностью локально, без зависимостей и сети:
 *   - .xlsx / .xlsm: ZIP-читатель из NC.noteImport + потоковый XML-разборщик
 *     (sharedStrings, inlineStr, styles/numFmts, date1904, объединённые ячейки,
 *     именованные диапазоны, формулы и общие формулы со сдвигом относительных
 *     ссылок; формула, которую formula.js не вычислит, заменяется своим
 *     последним значением из файла).
 *   - .xls: OLE2/CFB + BIFF8 (BOUNDSHEET, SST + CONTINUE, LABELSST, LABEL,
 *     RSTRING, NUMBER, RK, MULRK, BOOLERR, FORMULA + STRING), а также текстовые
 *     выгрузки SpreadsheetML 2003 XML и HTML-таблицы с расширением .xls.
 *   - .csv / .tsv: RFC 4180, автоопределение разделителя (; / , / табуляция),
 *     поддержка строки sep=X и кодировок UTF-8 / UTF-16 / Windows-1251.
 *   - пароль на открытие: .xlsx/.xlsm — ECMA-376 Agile Encryption (Excel
 *     2010+) и Standard Encryption (Excel 2007); .xls (BIFF8) — FILEPASS
 *     RC4 (Office 97) и RC4 CryptoAPI (Office 2003+). Расшифровка локально
 *     по паролю (parseFile/parseBuffer с password, importFiles с функцией-
 *     поставщиком пароля); неверный пароль → 'wrong-password', редкие
 *     неподдерживаемые схемы (Extensible, XOR) → 'encrypted-old'.
 *
 * Размер сетки NoteClean не ограничен: импортируются все строки и столбцы
 * листа (столбцы нумеруются A..Z, AA.. и далее). */
(function (global) {
  'use strict';
  var NC = global.NC || (global.NC = {});

  var RE_CELL_REF = /^(\$?)([A-Za-z]+)(\$?)(\d+)$/;
  var RE_GENERIC_SHEET = /^(sheet|лист|таблица|table)\s*\d*$/i;
  var ERR_CODES = {
    0x00: '#NULL!', 0x07: '#DIV/0!', 0x0F: '#VALUE!',
    0x17: '#REF!', 0x1D: '#NAME?', 0x24: '#NUM!', 0x2A: '#N/A'
  };

  /* ==================== общие утилиты ==================== */
  function u16(b, o) { return b[o] | (b[o + 1] << 8); }
  function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }
  function i32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) | 0; }
  function f64(b, o) {
    return new DataView(b.buffer, b.byteOffset + o, 8).getFloat64(0, true);
  }
  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function decodeXmlEntities(s) {
    if (NC.noteImport && typeof NC.noteImport.decodeXmlEntities === 'function') {
      return NC.noteImport.decodeXmlEntities(s);
    }
    return String(s).replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, function (m, g) {
      if (g === 'amp') return '&';
      if (g === 'lt') return '<';
      if (g === 'gt') return '>';
      if (g === 'quot') return '"';
      if (g === 'apos') return "'";
      if (g.charAt(1) === 'x' || g.charAt(1) === 'X') {
        var cp = parseInt(g.slice(2), 16);
        return isFinite(cp) ? String.fromCodePoint(cp) : m;
      }
      var d = parseInt(g.slice(1), 10);
      return isFinite(d) ? String.fromCodePoint(d) : m;
    });
  }

  function decodeText(bytes, codepage) {
    if (codepage && typeof global.TextDecoder === 'function') {
      var enc = '';
      if (codepage === 1251) enc = 'windows-1251';
      else if (codepage === 1252) enc = 'windows-1252';
      else if (codepage === 1200) enc = 'utf-16le';
      else if (codepage === 65001) enc = 'utf-8';
      if (enc) {
        try { return new global.TextDecoder(enc).decode(bytes); } catch (e) { /* fallback */ }
      }
    }
    if (NC.noteImport && typeof NC.noteImport.decodeText === 'function') {
      return NC.noteImport.decodeText(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    }
    if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
      return new global.TextDecoder('utf-16le').decode(bytes);
    }
    if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
      return new global.TextDecoder('utf-16be').decode(bytes);
    }
    try { return new global.TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (e) {
      try { return new global.TextDecoder('windows-1251').decode(bytes); }
      catch (e2) { return new global.TextDecoder('utf-8').decode(bytes); }
    }
  }

  function decodeUtf8(bytes) {
    try { return new global.TextDecoder('utf-8').decode(bytes); }
    catch (e) { return decodeText(bytes); }
  }

  function decodeLatin1(bytes) {
    try { return new global.TextDecoder('windows-1252').decode(bytes); }
    catch (e) {
      var s = '';
      for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
      return s;
    }
  }

  function unescapeOoxml(s) {
    return String(s).replace(/_x([0-9A-Fa-f]{4})_/g, function (_, h) {
      return String.fromCharCode(parseInt(h, 16));
    });
  }

  function sanitizeCell(s) {
    return String(s == null ? '' : s).replace(/\r\n?/g, '\n');
  }

  function cleanNumber(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '';
    if (n === 0) return '0';
    if (Math.abs(n) < 1e15 && Math.floor(n) === n) return String(n);
    var r = Number(n.toPrecision(15));
    return r === 0 ? '0' : String(r);
  }

  /* ==================== ссылки, даты, формулы ==================== */
  function colToIdx(s) {
    var up = String(s).toUpperCase(), c = 0;
    for (var i = 0; i < up.length; i++) c = c * 26 + (up.charCodeAt(i) - 64);
    return c - 1;
  }

  function idxToCol(c) {
    var s = '';
    c = c + 1;
    while (c > 0) {
      var r = (c - 1) % 26;
      s = String.fromCharCode(65 + r) + s;
      c = Math.floor((c - 1) / 26);
    }
    return s;
  }

  function parseRef(tok) {
    var m = RE_CELL_REF.exec(String(tok || ''));
    if (!m) return null;
    return {
      absC: !!m[1],
      c: colToIdx(m[2]),
      absR: !!m[3],
      r: parseInt(m[4], 10) - 1
    };
  }

  function builtinDateKind(id) {
    id = id | 0;
    if ((id >= 14 && id <= 17) || (id >= 27 && id <= 36) || (id >= 50 && id <= 58)) return 'date';
    if ((id >= 18 && id <= 21) || (id >= 45 && id <= 47)) return 'time';
    if (id === 22) return 'datetime';
    return '';
  }

  function dateKindFor(fmtId, customFmts) {
    if (customFmts && Object.prototype.hasOwnProperty.call(customFmts, fmtId)) {
      return NC.numfmt.dateKind(customFmts[fmtId]);
    }
    return builtinDateKind(fmtId);
  }

  /* код формата по numFmtId; '' — «Общий» */
  function formatCodeFor(fmtId, customFmts) {
    var code = customFmts && Object.prototype.hasOwnProperty.call(customFmts, fmtId)
      ? String(customFmts[fmtId]) : (NC.numfmt.BUILTIN[fmtId] || (builtinDateKind(fmtId) ? 'm/d/yyyy' : ''));
    return /^general$/i.test(code) || code.length > 255 ? '' : code;
  }

  /* палитра оформления листа: cell(стиль XF, формат) → индекс. Формат '@'
   * помечает текст, который иначе прочёлся бы как число, дата или формула. */
  function stylePicker(info) {
    var palette = ((info && info.palette) || []).slice(), variants = {};
    return {
      palette: palette,
      pick: function (base, nf) {
        if (!nf) return base;
        var key = base + '|' + nf;
        if (variants[key] === undefined) {
          var st = {}, src = base >= 0 ? palette[base] : null;
          if (src) Object.keys(src).forEach(function (k) { st[k] = src[k]; });
          st.nf = nf;
          variants[key] = palette.push(st) - 1;
        }
        return variants[key];
      }
    };
  }
  /* текст, который без пометки '@' сетка приняла бы за что-то другое */
  function looksTyped(s) {
    return s !== '' && (NC.formula.isFormula(s) || typeof NC.numfmt.parseLiteral(s).v !== 'string');
  }
  /* формат числа в ячейке; системные форматы даты показываем как ISO */
  function valueFormat(nf, isFormulaCell) {
    if (!nf || nf === '@') return '';
    if (!isFormulaCell && (nf === 'm/d/yyyy' || nf === 'm/d/yyyy h:mm')) return '';
    return nf;
  }

  function formatExcelSerial(val, kind, date1904) {
    if (typeof val !== 'number' || !isFinite(val)) return '';
    if (kind === 'time') {
      var neg = val < 0;
      var totalSec = Math.round(Math.abs(val) * 86400);
      var h = Math.floor(totalSec / 3600);
      var m = Math.floor((totalSec % 3600) / 60);
      var s = totalSec % 60;
      return (neg ? '-' : '') + pad2(h) + ':' + pad2(m) + (s ? ':' + pad2(s) : '');
    }
    if (val < 0) return cleanNumber(val);
    var wholeDays = Math.floor(val);
    var fracSec = Math.round((val - wholeDays) * 86400);
    if (fracSec >= 86400) { wholeDays += 1; fracSec -= 86400; }
    var epoch = date1904
      ? Date.UTC(1904, 0, 1)
      : (wholeDays >= 60 ? Date.UTC(1899, 11, 30) : Date.UTC(1899, 11, 31));
    var dt = new Date(epoch + wholeDays * 86400000);
    var ds = dt.getUTCFullYear() + '-' + pad2(dt.getUTCMonth() + 1) + '-' + pad2(dt.getUTCDate());
    if (kind === 'date') return ds;
    var hh = Math.floor(fracSec / 3600);
    var mm = Math.floor((fracSec % 3600) / 60);
    var ss = fracSec % 60;
    return ds + ' ' + pad2(hh) + ':' + pad2(mm) + (ss ? ':' + pad2(ss) : '');
  }

  function formatIsoDate(raw) {
    var s = sanitizeCell(raw).trim();
    var m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::(\d{2}))?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(s);
    if (!m) return s;
    if (!m[2]) return m[1];
    if (m[2] === '00:00' && (!m[3] || m[3] === '00')) return m[1];
    return m[1] + ' ' + m[2] + (m[3] && m[3] !== '00' ? ':' + m[3] : '');
  }

  function shiftFormula(formula, dc, dr) {
    var src = String(formula || '');
    var out = '', i = 0, n = src.length;
    while (i < n) {
      var ch = src.charAt(i);
      if (ch === '"') {
        var j = i + 1;
        while (j < n) {
          if (src.charAt(j) === '"') {
            if (j + 1 < n && src.charAt(j + 1) === '"') { j += 2; continue; }
            j++; break;
          }
          j++;
        }
        out += src.slice(i, j);
        i = j;
        continue;
      }
      if (ch === "'") { /* 'Имя листа'! */
        var qe = i + 1;
        while (qe < n && (src.charAt(qe) !== "'" || src.charAt(qe + 1) === "'")) qe += src.charAt(qe) === "'" ? 2 : 1;
        out += src.slice(i, qe + 1);
        i = qe + 1;
        continue;
      }
      var prev = i > 0 ? src.charAt(i - 1) : '';
      if ((ch === '$' || /[A-Za-z]/.test(ch)) && !/[A-Za-z0-9_.\u0080-\uFFFF]/.test(prev)) {
        var m = /^(\$?)([A-Za-z]+)(\$?)(\d+)/.exec(src.slice(i));
        if (m) {
          var after = src.charAt(i + m[0].length);
          if (!/[A-Za-z0-9_(!.\u0080-\uFFFF]/.test(after)) {
            var absC = !!m[1], absR = !!m[3];
            var nc = colToIdx(m[2]) + (absC ? 0 : dc);
            var nr = parseInt(m[4], 10) - 1 + (absR ? 0 : dr);
            if (nc < 0 || nr < 0) return null;
            out += (absC ? '$' : '') + idxToCol(nc) + (absR ? '$' : '') + (nr + 1);
            i += m[0].length;
            continue;
          }
        }
      }
      out += ch;
      i++;
    }
    return out;
  }

  /* Формула файла → наша запись: { text, sheets } или null, если вычислить её
   * нельзя (тогда берём значение, посчитанное Excel). names — именованные
   * диапазоны; own — формула массива ровно на эту ячейку. */
  function localFormula(src, names, own) {
    var text = String(src).replace(/^=/, '').replace(/_xl(?:fn|ws)\./gi, '');
    var info = NC.formula.inspect(text);
    if (!info.ok && names) {
      info = NC.formula.inspect(text, names);
      if (info.ok) text = NC.formula.print(info.ast);
    }
    if (!info.ok || (info.array && !own)) return null;
    return { text: '=' + text, sheets: info.sheets };
  }

  /* ==================== потоковый XML-разборщик ==================== */
  function localTag(name) {
    var idx = name.indexOf(':');
    return idx >= 0 ? name.slice(idx + 1) : name;
  }

  function parseAttrs(str) {
    var attrs = {};
    var re = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    var m;
    while ((m = re.exec(str))) {
      var val = m[2] !== undefined ? m[2] : m[3];
      attrs[m[1]] = decodeXmlEntities(val);
    }
    return attrs;
  }

  function getAttr(attrs, name) {
    if (Object.prototype.hasOwnProperty.call(attrs, name)) return attrs[name];
    var suffix = ':' + name;
    var keys = Object.keys(attrs);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k.length > suffix.length && k.slice(-suffix.length) === suffix) return attrs[k];
    }
    return undefined;
  }

  function findTagEnd(xml, start) {
    var i = start, n = xml.length, quote = '';
    while (i < n) {
      var ch = xml.charAt(i);
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        return i;
      }
      i++;
    }
    return -1;
  }

  function scanXml(xml, handlers) {
    var i = 0, n = xml.length;
    while (i < n) {
      var lt = xml.indexOf('<', i);
      if (lt < 0) {
        if (i < n && handlers.onText) handlers.onText(decodeXmlEntities(xml.slice(i)));
        break;
      }
      if (lt > i && handlers.onText) {
        handlers.onText(decodeXmlEntities(xml.slice(i, lt)));
      }
      if (xml.slice(lt, lt + 4) === '<!--') {
        var ce = xml.indexOf('-->', lt + 4);
        i = ce < 0 ? n : ce + 3;
        continue;
      }
      if (xml.slice(lt, lt + 9) === '<![CDATA[') {
        var cd = xml.indexOf(']]>', lt + 9);
        var cEnd = cd < 0 ? n : cd;
        if (handlers.onText) handlers.onText(xml.slice(lt + 9, cEnd));
        i = cd < 0 ? n : cd + 3;
        continue;
      }
      if (xml.charAt(lt + 1) === '?') {
        var pi = xml.indexOf('?>', lt + 2);
        i = pi < 0 ? n : pi + 2;
        continue;
      }
      if (xml.charAt(lt + 1) === '!') {
        var di = lt + 2, bracket = 0;
        while (di < n) {
          var dc = xml.charAt(di);
          if (dc === '[') bracket++;
          else if (dc === ']' && bracket > 0) bracket--;
          else if (dc === '>' && bracket === 0) break;
          di++;
        }
        i = di >= n ? n : di + 1;
        continue;
      }
      var gt = findTagEnd(xml, lt + 1);
      if (gt < 0) break;
      var inner = xml.slice(lt + 1, gt);
      if (inner.charAt(0) === '/') {
        var cRaw = inner.slice(1).trim().split(/\s/)[0];
        if (handlers.onClose && cRaw) handlers.onClose(localTag(cRaw), cRaw);
      } else {
        var trimmed = inner.trim();
        var selfClosing = trimmed.charAt(trimmed.length - 1) === '/';
        if (selfClosing) trimmed = trimmed.slice(0, -1).trim();
        var sp = trimmed.search(/[\s]/);
        var rawName = sp < 0 ? trimmed : trimmed.slice(0, sp);
        var attrStr = sp < 0 ? '' : trimmed.slice(sp + 1);
        var loc = localTag(rawName);
        if (handlers.onOpen && rawName) {
          handlers.onOpen(loc, attrStr ? parseAttrs(attrStr) : {}, selfClosing, rawName);
        }
      }
      i = gt + 1;
    }
  }

  /* ==================== сборщик сетки ==================== */
  function createGridCollector() {
    var rows = [], merges = [];
    var maxR = -1, maxC = -1;
    return {
      set: function (r, c, val) {
        if (r < 0 || c < 0) return;
        var s = sanitizeCell(val);
        if (s === '') return;
        if (!rows[r]) rows[r] = [];
        rows[r][c] = s;
        if (r > maxR) maxR = r;
        if (c > maxC) maxC = c;
      },
      /* учесть габарит ячейки без значения (например, пустая ячейка с заливкой) */
      touch: function (r, c) {
        if (r < 0 || c < 0) return;
        if (r > maxR) maxR = r;
        if (c > maxC) maxC = c;
      },
      merge: function (r0, c0, r1, c1) { merges.push([r0, c0, r1, c1]); },
      finish: function (name) {
        if (maxR < 0 || maxC < 0) return null;
        var rCount = maxR + 1, cCount = maxC + 1;
        var data = new Array(rCount);
        for (var r = 0; r < rCount; r++) {
          var src = rows[r];
          var out = new Array(cCount);
          for (var c = 0; c < cCount; c++) out[c] = (src && src[c] != null) ? src[c] : '';
          data[r] = out;
        }
        var sheet = { name: name || '', rows: rCount, cols: cCount, data: data };
        merges = merges.filter(function (m) { return m[0] < rCount && m[1] < cCount; });
        if (merges.length) sheet.merges = merges;
        return sheet;
      }
    };
  }

  /* ==================== .xlsx / .xlsm ==================== */
  function normZipPath(p) {
    return String(p || '').replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '');
  }

  function resolveZipPath(baseFile, target) {
    var t = String(target || '').replace(/\\/g, '/');
    if (t.charAt(0) === '/') return normZipPath(t);
    var dir = baseFile.indexOf('/') >= 0 ? baseFile.slice(0, baseFile.lastIndexOf('/')) : '';
    var parts = (dir ? dir + '/' + t : t).split('/');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var seg = parts[i];
      if (!seg || seg === '.') continue;
      if (seg === '..') out.pop();
      else out.push(seg);
    }
    return out.join('/');
  }

  function buildZipLookup(entries) {
    var map = {};
    Object.keys(entries).forEach(function (k) {
      var nk = normZipPath(k);
      map[nk.toLowerCase()] = { name: k, ent: entries[k] };
    });
    return {
      get: function (p) { return map[normZipPath(p).toLowerCase()] || null; },
      keys: function () { return Object.keys(entries); }
    };
  }

  function readZipText(bytes, lookup, path) {
    var hit = lookup.get(path);
    if (!hit) return Promise.resolve(null);
    return NC.noteImport.zipRead(bytes, hit.ent).then(function (buf) {
      return decodeUtf8(buf);
    });
  }

  function parseRels(xml) {
    var out = {};
    if (!xml) return out;
    scanXml(xml, {
      onOpen: function (tag, attrs) {
        if (tag !== 'Relationship') return;
        var id = attrs.Id || getAttr(attrs, 'Id');
        if (!id) return;
        out[id] = {
          type: attrs.Type || '',
          target: attrs.Target || '',
          targetMode: attrs.TargetMode || ''
        };
      }
    });
    return out;
  }

  function parseSharedStrings(xml) {
    var list = [];
    if (!xml) return list;
    var inSi = false, inT = false, rPhDepth = 0, buf = '';
    scanXml(xml, {
      onOpen: function (tag, _attrs, selfClosing) {
        if (tag === 'si') { inSi = true; buf = ''; rPhDepth = 0; if (selfClosing) { list.push(''); inSi = false; } return; }
        if (!inSi) return;
        if (tag === 'rPh') { if (!selfClosing) rPhDepth++; return; }
        if (tag === 't' && rPhDepth === 0 && !selfClosing) inT = true;
      },
      onText: function (t) {
        if (inSi && inT && rPhDepth === 0) buf += t;
      },
      onClose: function (tag) {
        if (tag === 't') inT = false;
        else if (tag === 'rPh') { if (rPhDepth > 0) rPhDepth--; }
        else if (tag === 'si' && inSi) {
          list.push(unescapeOoxml(buf));
          inSi = false; inT = false; rPhDepth = 0; buf = '';
        }
      }
    });
    return list;
  }

  /* ---- цвета: rgb/theme/indexed, tint (осветление/затемнение как в Excel) ---- */
  function normHexColor(v) {
    var s = String(v == null ? '' : v).trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{8}$/.test(s)) s = s.slice(2);
    if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
    return '#' + s.toLowerCase();
  }
  function applyTint(hex, tint) {
    if (!tint || !isFinite(tint) || !/^#[0-9a-f]{6}$/i.test(hex)) return hex;
    var r = parseInt(hex.slice(1, 3), 16) / 255;
    var g = parseInt(hex.slice(3, 5), 16) / 255;
    var b = parseInt(hex.slice(5, 7), 16) / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var l = (max + min) / 2, h = 0, s = 0;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h /= 6;
    }
    l = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint;
    l = Math.max(0, Math.min(1, l));
    function hue(p, q, t) {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    var r2, g2, b2;
    if (s === 0) { r2 = g2 = b2 = l; }
    else {
      var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      var p = 2 * l - q;
      r2 = hue(p, q, h + 1 / 3); g2 = hue(p, q, h); b2 = hue(p, q, h - 1 / 3);
    }
    function h2(x) { var n = Math.round(x * 255); return (n < 16 ? '0' : '') + n.toString(16); }
    return '#' + h2(r2) + h2(g2) + h2(b2);
  }
  /* тема Office по умолчанию: 0=lt1 (фон 1), 1=dk1 (текст 1), 2=lt2, 3=dk2,
   * 4..9=accent1..6, 10=hlink, 11=folHlink */
  var DEFAULT_THEME = ['#ffffff', '#000000', '#e7e6e6', '#44546a', '#4472c4', '#ed7d31',
    '#a5a5a5', '#ffc000', '#5b9bd5', '#70ad47', '#0563c1', '#954f72'];
  function parseTheme(xml) {
    var theme = DEFAULT_THEME.slice();
    if (!xml) return theme;
    var scheme = {}, slot = null, inScheme = false;
    scanXml(xml, {
      onOpen: function (tag, attrs, selfClosing) {
        if (tag === 'clrScheme') { inScheme = !selfClosing; return; }
        if (!inScheme) return;
        if (/^(dk1|lt1|dk2|lt2|accent[1-6]|hlink|folHlink)$/.test(tag)) { if (!selfClosing) slot = tag; return; }
        if (slot && (tag === 'srgbClr' || tag === 'sysClr')) {
          var h = normHexColor(tag === 'srgbClr' ? attrs.val : (attrs.lastClr || attrs.val));
          if (h) { scheme[slot] = h; slot = null; }
        }
      },
      onClose: function (tag) {
        if (tag === 'clrScheme') { inScheme = false; slot = null; return; }
        if (tag === slot) slot = null;
      }
    });
    var order = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
    for (var i = 0; i < order.length; i++) if (scheme[order[i]]) theme[i] = scheme[order[i]];
    return theme;
  }
  /* палитра по умолчанию BIFF8 (Excel 97–2003) и indexed-цветов OOXML: 0..63,
   * 64 — системный текст (чёрный), 65 — системный фон (белый) */
  var XLS_PALETTE = ('000000 ffffff ff0000 00ff00 0000ff ffff00 ff00ff 00ffff ' +
    '000000 ffffff ff0000 00ff00 0000ff ffff00 ff00ff 00ffff ' +
    '800000 008000 000080 808000 800080 008080 c0c0c0 808080 ' +
    '9999ff 993366 ffffcc ccffff 660066 ff8080 0066cc ccccff ' +
    '000080 ff00ff ffff00 00ffff 800080 800000 008080 0000ff ' +
    '00ccff ccffff ccffcc ffff99 99ccff ff99cc cc99ff ffcc99 ' +
    '3366ff 33cccc 99cc00 ffcc00 ff9900 ff6600 666699 969696 ' +
    '003366 339966 003300 333300 993300 993366 333399 333333').split(' ').map(function (h) { return '#' + h; });
  function indexedColor(i) {
    if (i === 64) return '#000000';
    if (i === 65) return '#ffffff';
    return (i >= 0 && i < XLS_PALETTE.length) ? XLS_PALETTE[i] : null;
  }
  function excelColor(attrs, theme) {
    if (!attrs) return null;
    if (attrs.auto === '1' || attrs.auto === 'true') return null;
    var tint = attrs.tint !== undefined ? parseFloat(attrs.tint) : 0;
    if (!isFinite(tint)) tint = 0;
    if (attrs.rgb) {
      var h = normHexColor(attrs.rgb);
      if (h) return applyTint(h, tint);
    }
    if (attrs.theme !== undefined) {
      var ti = parseInt(attrs.theme, 10);
      if (isFinite(ti) && theme && theme[ti]) return applyTint(theme[ti], tint);
    }
    if (attrs.indexed !== undefined) {
      var ii = parseInt(attrs.indexed, 10);
      var ih = indexedColor(ii);
      if (ih) return applyTint(ih, tint);
    }
    return null;
  }

  /* Разбор styles.xml: форматы чисел (даты) + палитра визуальных стилей
   * ячеек (жирный/курсив/подчёркивание, цвет текста и заливки, размер
   * шрифта, выравнивание). Возвращает { kinds, palette, xfPalette }:
   * kinds[стиль] — вид даты, xfPalette[стиль] — индекс в palette или -1. */
  function parseStyles(xml, theme) {
    var customFmts = {};
    var result = { kinds: [], palette: [], xfPalette: [], formats: [] };
    if (!xml) return result;
    theme = theme || DEFAULT_THEME;
    var fonts = [], fills = [], paletteMap = {};
    var borders = [], border = null, inBorders = false;
    var inFonts = false, inFills = false, inCellXfs = false;
    var font = null, fill = null, fillType = '', xf = null;

    function endFont() {
      if (!font) return;
      fonts.push({ b: font.b, i: font.i, u: font.u, st: font.st, sz: font.sz, c: font.c || '#000000' });
      font = null;
    }
    function endFill() {
      /* пустой <patternFill/> тоже занимает номер в списке заливок */
      fills.push(fillType === 'solid' ? (fill || null) : null);
      fill = null; fillType = '';
    }
    function endXf() {
      if (!xf) return;
      var cur = xf; xf = null;
      var nf = cur.numFmtId;
      result.kinds.push(isFinite(nf) ? dateKindFor(nf, customFmts) : '');
      result.formats.push(isFinite(nf) ? formatCodeFor(nf, customFmts) : '');
      var defF = fonts[0] || { b: false, i: false, u: false, sz: 11, c: '#000000' };
      var f = (cur.applyFont !== '0' && cur.fontId >= 0 && fonts[cur.fontId]) ? fonts[cur.fontId] : null;
      var st = {};
      if (f) {
        if (f.b && !defF.b) st.b = 1;
        if (f.i && !defF.i) st.i = 1;
        if (f.u && !defF.u) st.u = 1;
        if (f.c && f.c !== (defF.c || '#000000')) st.c = f.c;
        if (f.sz && (!defF.sz || Math.abs(f.sz - defF.sz) > 0.05)) {
          var px = Math.round(f.sz * 4 / 3 * 10) / 10;
          if (px >= 6 && px <= 96) st.fs = px;
        }
      }
      if (cur.applyFill !== '0' && cur.fillId >= 0 && cur.fillId < fills.length && fills[cur.fillId]) st.bg = fills[cur.fillId];
      if (cur.al) st.al = cur.al;
      if (f && f.st) st.st = 1;
      if (cur.wr) st.wr = 1;
      if (cur.va) st.va = cur.va;
      if (cur.applyBorder !== '0' && borders[cur.borderId]) st.bd = borders[cur.borderId];
      if (Object.keys(st).length) {
        var key = JSON.stringify(st);
        if (paletteMap[key] === undefined) {
          paletteMap[key] = result.palette.length;
          result.palette.push(st);
        }
        result.xfPalette.push(paletteMap[key]);
      } else result.xfPalette.push(-1);
    }

    scanXml(xml, {
      onOpen: function (tag, attrs, selfClosing) {
        if (tag === 'numFmt') {
          var fid = parseInt(attrs.numFmtId, 10);
          if (isFinite(fid) && attrs.formatCode != null) customFmts[fid] = attrs.formatCode;
          return;
        }
        if (tag === 'fonts') { inFonts = !selfClosing; return; }
        if (tag === 'fills') { inFills = !selfClosing; return; }
        if (tag === 'borders') { inBorders = !selfClosing; return; }
        if (tag === 'cellXfs') { inCellXfs = !selfClosing; return; }
        if (inBorders) {
          if (tag === 'border') { border = [0, 0, 0, 0]; if (selfClosing) { borders.push(''); border = null; } return; }
          var side = { top: 0, right: 1, end: 1, bottom: 2, left: 3, start: 3 }[tag];
          if (border && side !== undefined && attrs.style && attrs.style !== 'none') {
            border[side] = /^(thick|double)$/.test(attrs.style) ? 3 : /^(medium|slant)/.test(attrs.style) ? 2 : 1;
          }
          return;
        }
        if (inFonts) {
          if (tag === 'font') {
            font = { b: false, i: false, u: false, st: false, sz: null, c: null };
            if (selfClosing) endFont();
            return;
          }
          if (!font) return;
          if (tag === 'b') font.b = attrs.val !== '0' && attrs.val !== 'false';
          else if (tag === 'i') font.i = attrs.val !== '0' && attrs.val !== 'false';
          else if (tag === 'u') font.u = attrs.val !== 'none' && attrs.val !== '0' && attrs.val !== 'false';
          else if (tag === 'strike') font.st = attrs.val !== '0' && attrs.val !== 'false';
          else if (tag === 'sz') { var sz = parseFloat(attrs.val); if (isFinite(sz) && sz > 0) font.sz = sz; }
          else if (tag === 'color') { var fc = excelColor(attrs, theme); if (fc) font.c = fc; }
          return;
        }
        if (inFills) {
          if (tag === 'fill') { fill = null; fillType = ''; if (selfClosing) endFill(); return; }
          if (tag === 'patternFill') { fillType = attrs.patternType || ''; return; }
          if (tag === 'fgColor' && fillType === 'solid') {
            var bg = excelColor(attrs, theme);
            if (bg) fill = bg;
          }
          return;
        }
        if (inCellXfs) {
          if (tag === 'xf') {
            xf = {
              numFmtId: attrs.numFmtId !== undefined ? parseInt(attrs.numFmtId, 10) : 0,
              fontId: attrs.fontId !== undefined ? parseInt(attrs.fontId, 10) : 0,
              fillId: attrs.fillId !== undefined ? parseInt(attrs.fillId, 10) : 0,
              borderId: attrs.borderId !== undefined ? parseInt(attrs.borderId, 10) : 0,
              applyFont: attrs.applyFont, applyFill: attrs.applyFill, applyBorder: attrs.applyBorder,
              al: '', va: '', wr: false
            };
            if (selfClosing) endXf();
          } else if (tag === 'alignment' && xf) {
            var h = attrs.horizontal || '';
            if (h === 'center' || h === 'centerContinuous') xf.al = 'center';
            else if (h === 'right') xf.al = 'right';
            else if (h === 'left' || h === 'justify') xf.al = 'left';
            if (attrs.vertical === 'top' || attrs.vertical === 'center') xf.va = attrs.vertical;
            xf.wr = attrs.wrapText === '1' || attrs.wrapText === 'true';
          }
        }
      },
      onClose: function (tag) {
        if (tag === 'fonts') { if (font) endFont(); inFonts = false; }
        else if (tag === 'fills') inFills = false;
        else if (tag === 'borders') inBorders = false;
        else if (tag === 'border' && border) { var bd = border.join(''); borders.push(bd === '0000' ? '' : bd); border = null; }
        else if (tag === 'font' && inFonts) endFont();
        else if (tag === 'fill' && inFills) endFill();
        else if (tag === 'xf' && inCellXfs) endXf();
        else if (tag === 'cellXfs') inCellXfs = false;
      }
    });
    return result;
  }

  /* Собрать поля размеров/стилей для готового листа (общее для .xlsx и .xls).
   * colTmp/rowTmp — карты 0-based индексов в px; значение 0 = по умолчанию. */
  function finishSheetStyle(sheet, colTmp, rowTmp, defColPx, defRowPx, styleCells, palette) {
    if (!sheet) return;
    var cols = sheet.cols, rows = sheet.rows, r, c;
    var colW = new Array(cols), rowH = new Array(rows);
    for (c = 0; c < cols; c++) colW[c] = colTmp[c] || defColPx;
    for (r = 0; r < rows; r++) rowH[r] = rowTmp[r] || defRowPx;
    sheet.colWidths = colW;
    sheet.rowHeights = rowH;
    if (!palette || !palette.length || !styleCells) return;
    var out = {}, keys = Object.keys(styleCells), n = 0, used = {};
    for (var i = 0; i < keys.length; i++) {
      var m = /^(\d+),(\d+)$/.exec(keys[i]);
      if (!m) continue;
      r = parseInt(m[1], 10); c = parseInt(m[2], 10);
      if (r >= rows || c >= cols) continue;
      var idx = styleCells[keys[i]];
      if (!palette[idx]) continue;
      out[r + ',' + c] = idx;
      used[idx] = 1;
      n++;
    }
    if (!n) return;
    /* оставить в палитре только реально использованные стили */
    var remap = {}, pal = [];
    Object.keys(used).forEach(function (k) {
      remap[k] = pal.length;
      pal.push(palette[k]);
    });
    Object.keys(out).forEach(function (k) { out[k] = remap[out[k]]; });
    sheet.styles = pal;
    sheet.cellStyles = out;
  }

  function parseWorksheetXml(xml, sharedStrings, styleInfo, date1904, name, names) {
    var grid = createGridCollector();
    var sharedMasters = {};
    var inSheetData = false;
    var curRow = -1, curCol = -1;
    var cell = null;
    var xfKinds = (styleInfo && styleInfo.kinds) || [];
    var xfPalette = (styleInfo && styleInfo.xfPalette) || [];
    var xfFormats = (styleInfo && styleInfo.formats) || [];
    var picker = stylePicker(styleInfo);
    var links = [], lost = 0; /* формулы со ссылками на листы; заменённые значением */
    var colTmp = {}, rowTmp = {}, styleCells = {};
    var defColChars = 8.43, defRowPt = 15;
    var colDefs = [];

    function styleAt(r, c, st) {
      if (st == null || st < 0) return;
      if (r < 0 || c < 0) return;
      styleCells[r + ',' + c] = st;
      grid.touch(r, c);
    }

    function finalizeCell(c) {
      if (!c) return;
      if (c.st >= 0) styleAt(c.r, c.c, c.st);
      var cached = '', isNum = false, isTxt = false;
      var fmt = (c.s >= 0 && xfFormats[c.s]) || '';
      function setStyle(nf) { if (nf) styleAt(c.r, c.c, picker.pick(c.st, nf)); }
      function setCached() {
        grid.set(c.r, c.c, cached);
        if (isTxt && looksTyped(cached)) setStyle('@');
        else if (isNum) setStyle(valueFormat(fmt, false));
      }
      var hasCached = false;
      if (c.t === 's') {
        var idx = parseInt(c.v.trim(), 10);
        if (isFinite(idx) && idx >= 0 && idx < sharedStrings.length) {
          cached = sanitizeCell(sharedStrings[idx]);
          hasCached = isTxt = cached !== '';
        }
      } else if (c.t === 'inlineStr') {
        cached = sanitizeCell(unescapeOoxml(c.isText));
        hasCached = isTxt = cached !== '';
      } else if (c.t === 'str') {
        cached = sanitizeCell(unescapeOoxml(c.v));
        hasCached = isTxt = cached !== '';
      } else if (c.t === 'b') {
        var bv = c.v.trim().toLowerCase();
        if (bv !== '') { cached = (bv === '1' || bv === 'true') ? 'TRUE' : 'FALSE'; hasCached = true; }
      } else if (c.t === 'e') {
        cached = sanitizeCell(c.v.trim());
        hasCached = cached !== '';
      } else if (c.t === 'd') {
        cached = formatIsoDate(c.v);
        hasCached = cached !== '';
      } else if (c.v.trim() !== '') {
        var num = Number(c.v.trim());
        var dk = (c.s >= 0 && c.s < xfKinds.length) ? xfKinds[c.s] : '';
        if (isFinite(num)) {
          isNum = true;
          cached = dk ? formatExcelSerial(num, dk, date1904) : cleanNumber(num);
        } else {
          cached = sanitizeCell(c.v);
        }
        hasCached = cached !== '';
      }

      if (c.hasF) {
        var fExpr = c.f.trim();
        if (c.fType === 'shared' && c.si !== '') {
          if (fExpr) {
            sharedMasters[c.si] = { r: c.r, c: c.c, formula: fExpr };
          } else if (Object.prototype.hasOwnProperty.call(sharedMasters, c.si)) {
            var m = sharedMasters[c.si];
            var shifted = shiftFormula(m.formula, c.c - m.c, c.r - m.r);
            if (shifted !== null) fExpr = shifted;
          }
        }
        if (fExpr) {
          var own = c.fType === 'array' && !!c.fRef && c.fRef.replace(/\$/g, '').split(':')
            .every(function (x) { var p = parseRef(x); return p && p.r === c.r && p.c === c.c; });
          var local = c.fType === 'dataTable' || (c.fType === 'array' && !own) ? null : localFormula(fExpr, names, own);
          if (local) {
            grid.set(c.r, c.c, local.text);
            var wasStyle = c.st;
            setStyle(valueFormat(fmt, true));
            if (local.sheets.length) {
              links.push({ sheets: local.sheets, undo: function (sheet) {
                sheet.data[c.r][c.c] = hasCached ? cached : '';
                var nf = isTxt && looksTyped(cached) ? '@' : isNum ? valueFormat(fmt, false) : '';
                var ix = picker.pick(wasStyle, nf);
                if (ix >= 0) styleCells[c.r + ',' + c.c] = ix; else delete styleCells[c.r + ',' + c.c];
              } });
            }
            return;
          }
          lost++;
          if (hasCached) { setCached(); return; }
          grid.set(c.r, c.c, '=' + fExpr.replace(/^=/, ''));
          return;
        }
      }
      if (hasCached) setCached();
    }

    scanXml(xml, {
      onOpen: function (tag, attrs, selfClosing) {
        if (tag === 'sheetFormatPr') {
          var dc = parseFloat(attrs.defaultColWidth);
          if (isFinite(dc) && dc > 0) defColChars = dc;
          var dr = parseFloat(attrs.defaultRowHeight);
          if (isFinite(dr) && dr > 0) defRowPt = dr;
          return;
        }
        if (tag === 'col') {
          var cmn = parseInt(attrs.min, 10), cmx = parseInt(attrs.max, 10), cw = parseFloat(attrs.width);
          if (isFinite(cmn) && isFinite(cmx) && cmn >= 1 && cmx >= cmn) {
            colDefs.push({
              min: cmn, max: cmx,
              px: (isFinite(cw) && cw > 0) ? Math.round(cw * 7 + 5) : 0,
              hidden: attrs.hidden === '1' || attrs.hidden === 'true'
            });
          }
          return;
        }
        if (tag === 'sheetData') { inSheetData = !selfClosing; return; }
        if (tag === 'mergeCell' && attrs.ref) {
          var mm = String(attrs.ref).split(':').map(parseRef);
          if (mm.length === 2 && mm[0] && mm[1]) grid.merge(mm[0].r, mm[0].c, mm[1].r, mm[1].c);
          return;
        }
        if (!inSheetData) return;
        if (tag === 'row') {
          var rn = attrs.r !== undefined ? parseInt(attrs.r, 10) : NaN;
          curRow = isFinite(rn) && rn > 0 ? rn - 1 : curRow + 1;
          curCol = -1;
          if (attrs.ht !== undefined && curRow >= 0) {
            var ht = parseFloat(attrs.ht);
            if (isFinite(ht) && ht > 0) rowTmp[curRow] = Math.round(ht * 96 / 72);
          }
          return;
        }
        if (tag === 'c') {
          var r = curRow >= 0 ? curRow : 0, col = curCol + 1;
          if (attrs.r) {
            var rc = parseRef(attrs.r);
            if (rc) { r = rc.r; col = rc.c; }
          }
          curCol = col;
          var sIdx = attrs.s !== undefined ? parseInt(attrs.s, 10) : -1;
          var stIdx = (isFinite(sIdx) && sIdx >= 0 && sIdx < xfPalette.length) ? xfPalette[sIdx] : -1;
          cell = {
            r: r, c: col,
            t: attrs.t || '',
            s: isFinite(sIdx) ? sIdx : -1,
            st: stIdx,
            v: '', f: '', hasF: false, fType: '', fRef: '', si: '',
            isText: '', inV: false, inF: false, inIs: false, inT: false, rPhDepth: 0
          };
          if (selfClosing) { finalizeCell(cell); cell = null; }
          return;
        }
        if (!cell) return;
        if (tag === 'v') { cell.inV = !selfClosing; return; }
        if (tag === 'f') {
          cell.hasF = true;
          cell.fType = attrs.t || '';
          cell.fRef = attrs.ref || '';
          cell.si = attrs.si !== undefined ? String(attrs.si) : '';
          cell.inF = !selfClosing;
          return;
        }
        if (tag === 'is') { cell.inIs = !selfClosing; cell.rPhDepth = 0; return; }
        if (cell.inIs && tag === 'rPh') { if (!selfClosing) cell.rPhDepth++; return; }
        if (cell.inIs && tag === 't' && cell.rPhDepth === 0) { cell.inT = !selfClosing; }
      },
      onText: function (t) {
        if (!cell) return;
        if (cell.inV) cell.v += t;
        else if (cell.inF) cell.f += t;
        else if (cell.inIs && cell.inT && cell.rPhDepth === 0) cell.isText += t;
      },
      onClose: function (tag) {
        if (tag === 'sheetData') { inSheetData = false; return; }
        if (!cell) return;
        if (tag === 'v') cell.inV = false;
        else if (tag === 'f') cell.inF = false;
        else if (tag === 't') cell.inT = false;
        else if (tag === 'rPh') { if (cell.rPhDepth > 0) cell.rPhDepth--; }
        else if (tag === 'is') { cell.inIs = false; cell.inT = false; cell.rPhDepth = 0; }
        else if (tag === 'c') { finalizeCell(cell); cell = null; }
      }
    });
    var sheet = grid.finish(name);
    if (sheet) {
      var defColPx = Math.max(8, Math.min(1600, Math.round(defColChars * 7 + 5)));
      var defRowPx = Math.max(8, Math.min(1600, Math.round(defRowPt * 96 / 72)));
      colDefs.forEach(function (cd) {
        if (cd.hidden || !cd.px) return;
        var px = Math.max(8, Math.min(1600, cd.px));
        for (var ci = cd.min - 1; ci <= cd.max - 1 && ci < sheet.cols; ci++) {
          if (ci >= 0) colTmp[ci] = px;
        }
      });
      for (var rk in rowTmp) {
        if (Object.prototype.hasOwnProperty.call(rowTmp, rk)) {
          rowTmp[rk] = Math.max(8, Math.min(1600, rowTmp[rk]));
        }
      }
    }
    return {
      sheet: sheet, name: name, lost: lost,
      /* known — имена импортированных листов: формула со ссылкой на пустой,
       * скрытый или чужой лист остаётся своим последним значением */
      finish: function (known) {
        if (!sheet) return 0;
        links.forEach(function (l) {
          if (l.sheets.every(function (n) { return known[n.toLowerCase()]; })) return;
          l.undo(sheet);
          lost++;
        });
        finishSheetStyle(sheet, colTmp, rowTmp, defColPx, defRowPx, styleCells, picker.palette);
        return lost;
      }
    };
  }

  /* именованные диапазоны и константы, видимые листу № no: ИМЯ → дерево.
   * Относительные ссылки в именах зависят от ячейки — их не подставляем. */
  function namesFor(defined, no) {
    var out = null;
    [false, true].forEach(function (own) {
      defined.forEach(function (d) {
        if (own ? Number(d.local) !== no || d.local === undefined : d.local !== undefined) return;
        var info = NC.formula.inspect(d.text), n = info.ast;
        if (!info.ok || !d.name) return;
        var abs = n.t === 'ref' && n.sh !== null &&
          (n.full === 'r' || (n.ac0 && (!n.rng || n.ac1))) && (n.full === 'c' || (n.ar0 && (!n.rng || n.ar1)));
        if (!abs && !/^(num|str|bool)$/.test(n.t)) return;
        (out = out || {})[d.name.toUpperCase()] = n;
      });
    });
    return out;
  }

  function parseXlsx(bytes) {
    if (!NC.noteImport || typeof NC.noteImport.zipEntries !== 'function') {
      return Promise.reject(new Error('unpack-failed'));
    }
    var entries;
    try { entries = NC.noteImport.zipEntries(bytes); }
    catch (e) { return Promise.reject(new Error('bad-zip')); }
    var lookup = buildZipLookup(entries);

    return readZipText(bytes, lookup, '_rels/.rels').then(function (rootRelsXml) {
      var wbPath = 'xl/workbook.xml';
      var rootRels = parseRels(rootRelsXml);
      Object.keys(rootRels).forEach(function (id) {
        var r = rootRels[id];
        if (r.target && /\/officeDocument$/i.test(r.type)) wbPath = normZipPath(r.target);
      });
      if (!lookup.get(wbPath)) wbPath = 'xl/workbook.xml';
      var wbSlash = wbPath.lastIndexOf('/');
      var wbDir = wbSlash >= 0 ? wbPath.slice(0, wbSlash) : '';
      var wbFile = wbSlash >= 0 ? wbPath.slice(wbSlash + 1) : wbPath;
      var wbRelsPath = (wbDir ? wbDir + '/' : '') + '_rels/' + wbFile + '.rels';

      return Promise.all([
        readZipText(bytes, lookup, wbPath),
        readZipText(bytes, lookup, wbRelsPath)
      ]).then(function (res) {
        var wbXml = res[0];
        var wbRels = parseRels(res[1]);
        var date1904 = false;
        var sheetDefs = [], sheetNo = -1, defined = [], curName = null;
        if (wbXml) {
          scanXml(wbXml, {
            onOpen: function (tag, attrs) {
              if (tag === 'workbookPr') {
                var d = attrs.date1904;
                if (d === '1' || d === 'true') date1904 = true;
              } else if (tag === 'definedName') {
                curName = { name: attrs.name || '', local: attrs.localSheetId, text: '' };
              } else if (tag === 'sheet') {
                sheetNo++;
                if (attrs.state === 'veryHidden') return;
                var rid = getAttr(attrs, 'id') || attrs.id || '';
                var rel = rid && wbRels[rid];
                if (rel && rel.type && /\/(chartsheet|dialogsheet|macrosheet)$/i.test(rel.type)) return;
                var target = rel && rel.target ? resolveZipPath(wbPath, rel.target) : '';
                if (target && lookup.get(target)) {
                  sheetDefs.push({ name: attrs.name || '', path: target, no: sheetNo });
                }
              }
            },
            onText: function (t) { if (curName) curName.text += t; },
            onClose: function (tag) { if (tag === 'definedName' && curName) { defined.push(curName); curName = null; } }
          });
        }
        if (!sheetDefs.length) {
          var fallback = lookup.keys().filter(function (k) {
            return /^xl\/worksheets\/sheet\d+\.xml$/i.test(normZipPath(k));
          }).sort(function (a, b) {
            var na = parseInt((/sheet(\d+)/i.exec(a) || [0, 0])[1], 10);
            var nb = parseInt((/sheet(\d+)/i.exec(b) || [0, 0])[1], 10);
            return na - nb;
          });
          fallback.forEach(function (k, idx) {
            sheetDefs.push({ name: 'Sheet' + (idx + 1), path: k });
          });
        }
        if (!sheetDefs.length) throw new Error('no-sheets');

        var ssPath = (wbDir ? wbDir + '/' : '') + 'sharedStrings.xml';
        var stPath = (wbDir ? wbDir + '/' : '') + 'styles.xml';
        var thPath = (wbDir ? wbDir + '/' : '') + 'theme/theme1.xml';
        Object.keys(wbRels).forEach(function (id) {
          var r = wbRels[id];
          if (!r.target) return;
          if (/\/sharedStrings$/i.test(r.type)) ssPath = resolveZipPath(wbPath, r.target);
          else if (/\/styles$/i.test(r.type)) stPath = resolveZipPath(wbPath, r.target);
          else if (/\/theme$/i.test(r.type)) thPath = resolveZipPath(wbPath, r.target);
        });

        return Promise.all([
          readZipText(bytes, lookup, ssPath),
          readZipText(bytes, lookup, stPath),
          readZipText(bytes, lookup, thPath)
        ]).then(function (meta) {
          var sharedStrings = parseSharedStrings(meta[0]);
          var styleInfo = parseStyles(meta[1], parseTheme(meta[2]));
          var parsedAll = [];
          var seq = Promise.resolve();
          sheetDefs.forEach(function (def) {
            seq = seq.then(function () {
              return readZipText(bytes, lookup, def.path).then(function (wsXml) {
                if (!wsXml) return;
                var parsed = parseWorksheetXml(wsXml, sharedStrings, styleInfo, date1904, def.name, namesFor(defined, def.no));
                if (parsed.sheet) parsedAll.push(parsed);
              });
            });
          });
          return seq.then(function () {
            if (!parsedAll.length) throw new Error('sheet-empty');
            var known = {}, lost = 0;
            parsedAll.forEach(function (p) { known[p.name.toLowerCase()] = 1; });
            parsedAll.forEach(function (p) { lost += p.finish(known); });
            return { sheets: parsedAll.map(function (p) { return p.sheet; }), lost: lost, book: true };
          });
        });
      });
    }, function (e) {
      if (e && /^(bad-zip|no-sheets|sheet-empty|encrypted)$/.test(e.message)) throw e;
      throw new Error('unpack-failed');
    });
  }

  /* ==================== OLE2/CFB читатель (.xls и шифрованный .xlsx) ==================== */
  var FREESECT = 0xFFFFFFFF, ENDOFCHAIN = 0xFFFFFFFE;

  function parseCfb(bytes) {
    if (bytes.length < 512) throw new Error('bad-zip');
    var sig = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
    for (var si = 0; si < 8; si++) if (bytes[si] !== sig[si]) throw new Error('bad-zip');
    var sectorShift = u16(bytes, 30);
    if (sectorShift !== 9 && sectorShift !== 12) throw new Error('bad-zip');
    var sectorSize = 1 << sectorShift;
    var miniShift = u16(bytes, 32);
    if (miniShift < 4 || miniShift > 12) throw new Error('bad-zip');
    var miniSize = 1 << miniShift;
    var totalSectors = Math.floor((bytes.length - 512) / sectorSize);
    if (sectorSize === 4096) totalSectors = Math.floor((bytes.length - sectorSize) / sectorSize);
    var hdrSize = sectorSize;
    var numFat = u32(bytes, 44);
    var firstDir = u32(bytes, 48);
    var miniCutoff = u32(bytes, 56) || 4096;
    var firstMiniFat = u32(bytes, 60);
    var numMiniFat = u32(bytes, 64);
    var firstDifat = u32(bytes, 68);
    var numDifat = u32(bytes, 72);

    function secOffset(sec) { return hdrSize + sec * sectorSize; }

    var difat = [];
    for (var i = 0; i < 109 && difat.length < numFat; i++) {
      var ds = u32(bytes, 76 + i * 4);
      if (ds < totalSectors) difat.push(ds);
    }
    var curDifat = firstDifat;
    var seenDifat = {};
    var entriesPerDifat = (sectorSize >>> 2) - 1;
    for (var dStep = 0; dStep < numDifat && curDifat < totalSectors && difat.length < numFat; dStep++) {
      if (seenDifat[curDifat]) break;
      seenDifat[curDifat] = 1;
      var doff = secOffset(curDifat);
      if (doff + sectorSize > bytes.length) break;
      for (var j = 0; j < entriesPerDifat && difat.length < numFat; j++) {
        var fs = u32(bytes, doff + j * 4);
        if (fs < totalSectors) difat.push(fs);
      }
      curDifat = u32(bytes, doff + entriesPerDifat * 4);
    }

    var fat = [];
    for (i = 0; i < difat.length; i++) {
      var foff = secOffset(difat[i]);
      if (foff + sectorSize > bytes.length) break;
      for (j = 0; j < (sectorSize >>> 2); j++) fat.push(u32(bytes, foff + j * 4));
    }

    function readChain(startSec, maxBytes) {
      var out = [], seen = {}, cur = startSec, total = 0, limit = maxBytes > 0 ? maxBytes : bytes.length;
      while (cur < totalSectors && cur !== ENDOFCHAIN && cur !== FREESECT) {
        if (seen[cur] || total >= limit) break;
        seen[cur] = 1;
        var off = secOffset(cur);
        if (off + sectorSize > bytes.length) break;
        var take = Math.min(sectorSize, limit - total);
        out.push(bytes.subarray(off, off + take));
        total += take;
        cur = cur < fat.length ? fat[cur] : ENDOFCHAIN;
      }
      var res = new Uint8Array(total), pos = 0;
      for (var k = 0; k < out.length; k++) { res.set(out[k], pos); pos += out[k].length; }
      return res;
    }

    var dirBytes = readChain(firstDir, 0);
    var dirs = [];
    for (var p = 0; p + 128 <= dirBytes.length; p += 128) {
      var nlen = u16(dirBytes, p + 64);
      var type = dirBytes[p + 66];
      if (type === 0) continue;
      var nameBytesLen = nlen >= 2 ? Math.min(nlen - 2, 64) : 0;
      var name = '';
      for (var ni = 0; ni < nameBytesLen; ni += 2) {
        name += String.fromCharCode(u16(dirBytes, p + ni));
      }
      var szLo = u32(dirBytes, p + 120);
      var szHi = sectorShift === 12 ? u32(dirBytes, p + 124) : 0;
      dirs.push({
        name: name,
        type: type,
        start: u32(dirBytes, p + 116),
        size: szLo + szHi * 4294967296
      });
    }

    var root = null;
    for (i = 0; i < dirs.length; i++) if (dirs[i].type === 5) { root = dirs[i]; break; }
    var miniStream = root && root.size > 0 ? readChain(root.start, root.size) : new Uint8Array(0);
    var miniFatBytes = (firstMiniFat < totalSectors && numMiniFat > 0) ? readChain(firstMiniFat, numMiniFat * sectorSize) : new Uint8Array(0);
    var miniFat = [];
    for (i = 0; i + 4 <= miniFatBytes.length; i += 4) miniFat.push(u32(miniFatBytes, i));

    function readStream(entry) {
      if (!entry || entry.size <= 0) return new Uint8Array(0);
      if (entry.type === 2 && entry.size < miniCutoff && miniStream.length > 0 && miniFat.length > 0) {
        var maxMini = Math.floor(miniStream.length / miniSize);
        var out = [], seen = {}, cur = entry.start, total = 0;
        while (cur < maxMini && cur !== ENDOFCHAIN && cur !== FREESECT && total < entry.size) {
          if (seen[cur]) break;
          seen[cur] = 1;
          var off = cur * miniSize;
          var take = Math.min(miniSize, entry.size - total);
          out.push(miniStream.subarray(off, off + take));
          total += take;
          cur = cur < miniFat.length ? miniFat[cur] : ENDOFCHAIN;
        }
        var res = new Uint8Array(total), pos = 0;
        for (var k = 0; k < out.length; k++) { res.set(out[k], pos); pos += out[k].length; }
        return res;
      }
      return readChain(entry.start, entry.size);
    }

    var byName = {};
    dirs.forEach(function (d) {
      if (d.type === 2) byName[d.name.toLowerCase()] = d;
    });
    return { dirs: dirs, byName: byName, readStream: readStream };
  }

  /* ==================== BIFF8 (.xls) ==================== */
  function decodeBiffShortStr(bytes, off, cch, isWide, codepage) {
    if (cch <= 0) return '';
    if (isWide) {
      var s = '';
      for (var i = 0; i < cch && off + i * 2 + 1 < bytes.length; i++) {
        s += String.fromCharCode(u16(bytes, off + i * 2));
      }
      return s;
    }
    var slice = bytes.subarray(off, Math.min(bytes.length, off + cch));
    return codepage === 1251 ? decodeText(slice, 1251) : decodeLatin1(slice);
  }

  function decodeBiffStr(bytes, off, lenBytes, codepage) {
    if (off + lenBytes + 1 > bytes.length) return '';
    var cch = lenBytes === 1 ? bytes[off] : u16(bytes, off);
    var grbit = bytes[off + lenBytes];
    var start = off + lenBytes + 1;
    if (lenBytes === 2) {
      if (grbit & 0x08) start += 2; /* cRun (rich-text formatting runs) */
      if (grbit & 0x04) start += 4; /* cbExtRst (phonetic / extended string data) */
    }
    if (start > bytes.length) return '';
    return decodeBiffShortStr(bytes, start, cch, !!(grbit & 0x01), codepage);
  }

  function decodeRk(rk) {
    var isInt = !!(rk & 0x02);
    var div100 = !!(rk & 0x01);
    var v;
    if (isInt) {
      v = (rk >> 2);
    } else {
      var buf = new ArrayBuffer(8);
      var u8 = new Uint8Array(buf);
      u8[4] = rk & 0xFC;
      u8[5] = (rk >>> 8) & 0xFF;
      u8[6] = (rk >>> 16) & 0xFF;
      u8[7] = (rk >>> 24) & 0xFF;
      v = new DataView(buf).getFloat64(0, true);
    }
    return div100 ? v / 100 : v;
  }

  function readSst(chunks, codepage) {
    if (!chunks.length || chunks[0].length < 8) return [];
    var totalUnique = u32(chunks[0], 4);
    var ci = 0, pos = 8;

    function ensure() {
      while (ci < chunks.length && pos >= chunks[ci].length) { ci++; pos = 0; }
      return ci < chunks.length;
    }
    function readU8() { return ensure() ? chunks[ci][pos++] : 0; }
    function readU16() { return readU8() | (readU8() << 8); }
    function readU32() { return (readU8() | (readU8() << 8) | (readU8() << 16) | (readU8() << 24)) >>> 0; }
    function skip(n) {
      while (n > 0 && ensure()) {
        var avail = chunks[ci].length - pos;
        var take = Math.min(avail, n);
        pos += take;
        n -= take;
      }
    }

    var out = [];
    for (var sIdx = 0; sIdx < totalUnique && ci < chunks.length; sIdx++) {
      if (!ensure()) break;
      var cch = readU16();
      var grbit = readU8();
      var isWide = !!(grbit & 0x01);
      var hasExt = !!(grbit & 0x04);
      var hasRich = !!(grbit & 0x08);
      var rtRuns = hasRich ? readU16() : 0;
      var extSize = hasExt ? readU32() : 0;

      var str = '', rem = cch;
      while (rem > 0) {
        if (!ensure()) break;
        var availBytes = chunks[ci].length - pos;
        var step = isWide ? Math.min(rem, Math.floor(availBytes / 2)) : Math.min(rem, availBytes);
        if (step <= 0) {
          /* переход на CONTINUE с новым флагом сжатия */
          ci++; pos = 0;
          if (!ensure()) break;
          isWide = !!(chunks[ci][pos++] & 0x01);
          continue;
        }
        str += decodeBiffShortStr(chunks[ci], pos, step, isWide, codepage);
        pos += isWide ? step * 2 : step;
        rem -= step;
        if (rem > 0 && pos >= chunks[ci].length) {
          ci++; pos = 0;
          if (ensure()) isWide = !!(chunks[ci][pos++] & 0x01);
        }
      }
      if (rtRuns) skip(rtRuns * 4);
      if (extSize) skip(extSize);
      out.push(str);
    }
    return out;
  }

  /* Палитра стилей BIFF8 (.xls): шрифты (1-based индекс в XF), XF (шрифт,
   * заливка, выравнивание). Формат — тот же { kinds, palette, xfPalette }. */
  function buildXlsStyles(fonts, xfs, kinds) {
    var result = { kinds: kinds || [], palette: [], xfPalette: [], formats: [] };
    var defF = fonts[0] || { b: false, i: false, u: false, sz: 11, c: '#000000' };
    var map = {};
    for (var i = 0; i < xfs.length; i++) {
      var x = xfs[i];
      var f = x.fontIdx > 0 ? fonts[x.fontIdx - 1] : defF;
      var st = {};
      if (f) {
        if (f.b && !defF.b) st.b = 1;
        if (f.i && !defF.i) st.i = 1;
        if (f.u && !defF.u) st.u = 1;
        if (f.c && f.c !== (defF.c || '#000000')) st.c = f.c;
        if (f.sz && (!defF.sz || Math.abs(f.sz - defF.sz) > 0.05)) {
          var px = Math.round(f.sz * 4 / 3 * 10) / 10;
          if (px >= 6 && px <= 96) st.fs = px;
        }
      }
      if ((x.used & 0x40) && (x.fillPat & 0x3E) === 0x06) {
        var fc = indexedColor(x.fillColor & 0x3F);
        if (fc) st.bg = fc;
      }
      var h = x.align & 0x07;
      if (h === 1 || h === 5) st.al = 'left';
      else if (h === 2 || h === 6) st.al = 'center';
      else if (h === 3) st.al = 'right';
      if (f && f.st) st.st = 1;
      if (x.align & 0x08) st.wr = 1;
      if (Object.keys(st).length) {
        var key = JSON.stringify(st);
        if (map[key] === undefined) { map[key] = result.palette.length; result.palette.push(st); }
        result.xfPalette.push(map[key]);
      } else result.xfPalette.push(-1);
    }
    return result;
  }

  function parseBiff8(wb) {
    var codepage = 1252;
    var date1904 = false;
    var customFmts = {};
    var xlsFonts = [];
    var xlsXfs = [];
    var stdColPx = 64, defRowPx = 20;
    var boundsheets = [];
    var sstChunks = [];
    var collectingSst = false;

    var off = 0;
    while (off + 4 <= wb.length) {
      var id = u16(wb, off);
      var len = u16(wb, off + 2);
      var pOff = off + 4;
      if (pOff + len > wb.length) break;
      var rec = wb.subarray(pOff, pOff + len);
      off = pOff + len;

      if (collectingSst && id === 0x003C) { sstChunks.push(rec); continue; }
      collectingSst = false;

      if (id === 0x002F) continue; /* FilePass: учтён в parseOle (пароль/расшифровка) */
      if (id === 0x000A) break; /* конец Globals */
      if (id === 0x0042 && len >= 2) { codepage = u16(rec, 0); }
      else if (id === 0x0022 && len >= 2) { date1904 = u16(rec, 0) === 1; }
      else if (id === 0x041E && len >= 5) {
        var fmtIdx = u16(rec, 0);
        customFmts[fmtIdx] = decodeBiffStr(rec, 2, 2, codepage);
      } else if (id === 0x0031 && len >= 14) {
        var dy = u16(rec, 0), fgr = u16(rec, 2), ficv = u16(rec, 4), uls = rec[10];
        var fcol = indexedColor(ficv);
        xlsFonts.push({
          b: !!(fgr & 1), i: !!(fgr & 2), u: !!(fgr & 4) || uls > 0, st: !!(fgr & 8),
          sz: dy / 20, c: fcol || '#000000'
        });
      } else if (id === 0x00E0 && len >= 4) {
        xlsXfs.push({
          fontIdx: u16(rec, 0), fmtId: u16(rec, 2),
          align: len > 6 ? rec[6] : 0, used: len > 9 ? rec[9] : 0,
          fillPat: len > 17 ? rec[17] : 0, fillColor: len > 18 ? rec[18] : 0
        });
      } else if (id === 0x0099 && len >= 2) {
        var sw = u16(rec, 0);
        if (sw > 0) stdColPx = Math.round(sw / 256 * 7 + 5);
      } else if (id === 0x0025 && len >= 4) {
        if ((u16(rec, 0) & 1) && u16(rec, 2) > 0) defRowPx = Math.round(u16(rec, 2) / 15);
      } else if (id === 0x0085 && len >= 8) {
        var bsOff = u32(rec, 0);
        var vis = rec[4];
        var bsType = rec[5];
        if (bsType === 0 && vis !== 2) {
          boundsheets.push({ offset: bsOff, name: decodeBiffStr(rec, 6, 1, codepage) });
        }
      } else if (id === 0x00FC) {
        sstChunks = [rec];
        collectingSst = true;
      }
    }

    if (!boundsheets.length) throw new Error('no-sheets');
    var xfKinds = xlsXfs.map(function (x) { return dateKindFor(x.fmtId, customFmts); });
    var xlsStyleInfo = buildXlsStyles(xlsFonts, xlsXfs, xfKinds);
    var xlsFormats = xlsXfs.map(function (x) { return formatCodeFor(x.fmtId, customFmts); });
    var lost = 0;
    var sst = readSst(sstChunks, codepage);

    function formatNum(val, xf) {
      var dk = (xf >= 0 && xf < xfKinds.length) ? xfKinds[xf] : '';
      return dk ? formatExcelSerial(val, dk, date1904) : cleanNumber(val);
    }

    var sheets = [];

    boundsheets.forEach(function (bs) {
      if (bs.offset + 4 > wb.length) return;
      var grid = createGridCollector();
      var colTmp = {}, rowTmp = {}, styleCells = {}, picker = stylePicker(xlsStyleInfo);
      /* значение с пометкой формата: число — форматом ячейки, текст,
       * похожий на число или формулу, — '@' */
      function put(r, c, xfIdx, val, isNum) {
        grid.set(r, c, val);
        var nf = isNum ? valueFormat(xlsFormats[xfIdx], false) : looksTyped(sanitizeCell(val)) ? '@' : '';
        if (!nf) return;
        styleCells[r + ',' + c] = picker.pick(xlsStyleInfo.xfPalette[xfIdx] >= 0 ? xlsStyleInfo.xfPalette[xfIdx] : -1, nf);
      }
      function styleCell(r, c, xfIdx) {
        if (r < 0 || c < 0) return;
        if (xfIdx < 0 || xfIdx >= xlsStyleInfo.xfPalette.length) return;
        var st = xlsStyleInfo.xfPalette[xfIdx];
        if (st < 0) return;
        styleCells[r + ',' + c] = st;
        grid.touch(r, c);
      }
      var p = bs.offset, depth = 0, pendingFormula = null;
      while (p + 4 <= wb.length) {
        var rid = u16(wb, p);
        var rlen = u16(wb, p + 2);
        var roff = p + 4;
        if (roff + rlen > wb.length) break;
        var rdata = wb.subarray(roff, roff + rlen);
        p = roff + rlen;

        if (rid === 0x0809) { depth++; continue; }
        if (rid === 0x000A) { depth--; if (depth <= 0) break; continue; }
        if (depth !== 1) continue;

        if (rid === 0x007D && rlen >= 10) { /* COLINFO: ширина столбца в 1/256 символа */
          var cf = u16(rdata, 0), cl = u16(rdata, 2), cdx = u16(rdata, 4), cgr = u16(rdata, 8);
          if (!(cgr & 1) && cdx > 0) {
            var cpx = Math.round(cdx / 256 * 7 + 5);
            for (var cc = cf; cc <= cl; cc++) if (cc >= 0) colTmp[cc] = cpx;
          }
          continue;
        }
        if (rid === 0x0208 && rlen >= 8) { /* ROW: высота строки в twips (1/20 pt) */
          var rrw = u16(rdata, 0), rht = u16(rdata, 6);
          if (rht > 0) rowTmp[rrw] = Math.round(rht / 15);
          continue;
        }
        if (rid === 0x0207 && pendingFormula) {
          put(pendingFormula.r, pendingFormula.c, pendingFormula.xf, decodeBiffStr(rdata, 0, 2, codepage), false);
          pendingFormula = null;
          continue;
        }
        if (rid !== 0x04BC) pendingFormula = null;

        if (rid === 0x0201 && rlen >= 6) { /* BLANK: пустая ячейка с оформлением */
          styleCell(u16(rdata, 0), u16(rdata, 2), u16(rdata, 4));
        } else if (rid === 0x00BE && rlen >= 6) { /* MULBLANK */
          var br = u16(rdata, 0), bc0 = u16(rdata, 2), bc1 = u16(rdata, rlen - 2);
          for (var bcc = bc0; bcc <= bc1; bcc++) {
            var bo = 4 + (bcc - bc0) * 2;
            if (bo + 2 > rlen - 2) break;
            styleCell(br, bcc, u16(rdata, bo));
          }
        } else if (rid === 0x00FD && rlen >= 10) {
          var sr = u16(rdata, 0), sc = u16(rdata, 2);
          styleCell(sr, sc, u16(rdata, 4));
          var sIdx = u32(rdata, 6);
          if (sIdx < sst.length) put(sr, sc, u16(rdata, 4), sst[sIdx], false);
        } else if (rid === 0x00E5 && rlen >= 2) { /* MERGEDCELLS */
          for (var mi = 0, mn = u16(rdata, 0); mi < mn && 10 + mi * 8 <= rlen; mi++) {
            var mp = 2 + mi * 8;
            grid.merge(u16(rdata, mp), u16(rdata, mp + 4), u16(rdata, mp + 2), u16(rdata, mp + 6));
          }
        } else if ((rid === 0x0204 || rid === 0x00D6) && rlen >= 9) {
          styleCell(u16(rdata, 0), u16(rdata, 2), u16(rdata, 4));
          put(u16(rdata, 0), u16(rdata, 2), u16(rdata, 4), decodeBiffStr(rdata, 6, 2, codepage), false);
        } else if (rid === 0x0203 && rlen >= 14) {
          styleCell(u16(rdata, 0), u16(rdata, 2), u16(rdata, 4));
          put(u16(rdata, 0), u16(rdata, 2), u16(rdata, 4), formatNum(f64(rdata, 6), u16(rdata, 4)), true);
        } else if (rid === 0x027E && rlen >= 10) {
          styleCell(u16(rdata, 0), u16(rdata, 2), u16(rdata, 4));
          put(u16(rdata, 0), u16(rdata, 2), u16(rdata, 4), formatNum(decodeRk(i32(rdata, 6)), u16(rdata, 4)), true);
        } else if (rid === 0x00BD && rlen >= 12) {
          var mr = u16(rdata, 0), cFirst = u16(rdata, 2), cLast = u16(rdata, rlen - 2);
          for (var mc = cFirst; mc <= cLast; mc++) {
            var mo = 4 + (mc - cFirst) * 6;
            if (mo + 6 > rlen - 2) break;
            styleCell(mr, mc, u16(rdata, mo));
            put(mr, mc, u16(rdata, mo), formatNum(decodeRk(i32(rdata, mo + 2)), u16(rdata, mo)), true);
          }
        } else if (rid === 0x0205 && rlen >= 8) {
          var bval = rdata[6], isErr = rdata[7];
          styleCell(u16(rdata, 0), u16(rdata, 2), u16(rdata, 4));
          grid.set(u16(rdata, 0), u16(rdata, 2), isErr ? (ERR_CODES[bval] || '#VALUE!') : (bval ? 'TRUE' : 'FALSE'));
        } else if (rid === 0x0006 && rlen >= 14) {
          var fr = u16(rdata, 0), fc = u16(rdata, 2), fxf = u16(rdata, 4);
          styleCell(fr, fc, fxf);
          lost++; /* формулы .xls хранятся байт-кодом: берём посчитанное значение */
          if (rdata[12] === 0xFF && rdata[13] === 0xFF) {
            if (rdata[6] === 0) pendingFormula = { r: fr, c: fc, xf: fxf };
            else if (rdata[6] === 1) grid.set(fr, fc, rdata[8] ? 'TRUE' : 'FALSE');
            else if (rdata[6] === 2) grid.set(fr, fc, ERR_CODES[rdata[8]] || '#VALUE!');
          } else {
            put(fr, fc, fxf, formatNum(f64(rdata, 6), fxf), true);
          }
        }
      }
      var sh = grid.finish(bs.name);
      if (sh) {
        for (var ck in colTmp) if (colTmp[ck]) colTmp[ck] = Math.max(8, Math.min(1600, colTmp[ck]));
        for (var rk2 in rowTmp) if (rowTmp[rk2]) rowTmp[rk2] = Math.max(8, Math.min(1600, rowTmp[rk2]));
        finishSheetStyle(sh, colTmp, rowTmp,
          Math.max(8, Math.min(1600, stdColPx)), Math.max(8, Math.min(1600, defRowPx)),
          styleCells, picker.palette);
        sheets.push(sh);
      }
    });

    if (!sheets.length) throw new Error('sheet-empty');
    return { sheets: sheets, lost: lost, book: true };
  }

  /* ==================== SpreadsheetML 2003 XML и HTML-таблица (.xls) ==================== */
  function parseSpreadsheetMl(text) {
    var sheets = [];
    var grid = null, wsName = '';
    var rowIdx = -1, colIdx = -1;
    var inCell = false, inData = false, dataType = '', cellBuf = '', cellR = 0, cellC = 0;

    scanXml(text, {
      onOpen: function (tag, attrs, selfClosing) {
        var lt = tag.toLowerCase();
        if (lt === 'worksheet') {
          grid = createGridCollector();
          wsName = getAttr(attrs, 'Name') || attrs.name || '';
          rowIdx = -1;
        } else if (grid && lt === 'row') {
          var ri = getAttr(attrs, 'Index');
          rowIdx = ri !== undefined ? (parseInt(ri, 10) - 1) : (rowIdx + 1);
          colIdx = -1;
        } else if (grid && lt === 'cell') {
          var ci = getAttr(attrs, 'Index');
          colIdx = ci !== undefined ? (parseInt(ci, 10) - 1) : (colIdx + 1);
          cellR = rowIdx >= 0 ? rowIdx : 0;
          cellC = colIdx >= 0 ? colIdx : 0;
          inCell = !selfClosing;
          cellBuf = '';
        } else if (inCell && lt === 'data') {
          dataType = (getAttr(attrs, 'Type') || '').toLowerCase();
          inData = !selfClosing;
          cellBuf = '';
        }
      },
      onText: function (t) {
        if (inData) cellBuf += t;
      },
      onClose: function (tag) {
        var lt = tag.toLowerCase();
        if (lt === 'data' && inData) {
          inData = false;
          var val = cellBuf;
          if (dataType === 'number') {
            var num = Number(val.trim());
            val = isFinite(num) ? cleanNumber(num) : sanitizeCell(val);
          } else if (dataType === 'datetime') {
            val = formatIsoDate(val);
          } else if (dataType === 'boolean') {
            var bv = val.trim().toLowerCase();
            val = (bv === '1' || bv === 'true') ? 'TRUE' : 'FALSE';
          } else {
            val = sanitizeCell(val);
          }
          grid.set(cellR, cellC, val);
        } else if (lt === 'cell') {
          inCell = false; inData = false;
        } else if (lt === 'worksheet' && grid) {
          var sh = grid.finish(wsName);
          if (sh) sheets.push(sh);
          grid = null;
        }
      }
    });
    if (!sheets.length) throw new Error('sheet-empty');
    return { sheets: sheets };
  }

  function parseHtmlTable(text) {
    var sheets = [];
    var tableRe = /<table\b[^>]*>([\s\S]*?)<\/table\s*>/gi;
    var tm, idx = 0;
    while ((tm = tableRe.exec(text))) {
      idx++;
      var grid = createGridCollector();
      var trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi;
      var rm, r = 0;
      while ((rm = trRe.exec(tm[1]))) {
        var tdRe = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi;
        var cm, c = 0;
        while ((cm = tdRe.exec(rm[1]))) {
          var raw = cm[3]
            .replace(/<br\s*\/?>/gi, ' ')
            .replace(/<[^>]+>/g, '');
          var val = sanitizeCell(decodeXmlEntities(raw)).trim();
          var spanM = /\bcolspan\s*=\s*(?:"(\d+)"|'(\d+)'|(\d+))/i.exec(cm[2]);
          var span = spanM ? Math.max(1, parseInt(spanM[1] || spanM[2] || spanM[3], 10)) : 1;
          grid.set(r, c, val);
          c += span;
        }
        r++;
      }
      var sh = grid.finish(idx === 1 ? '' : 'Sheet' + idx);
      if (sh) sheets.push(sh);
    }
    if (!sheets.length) throw new Error('sheet-empty');
    return { sheets: sheets };
  }

  /* ==================== шифрованный .xlsx: ECMA-376 Agile Encryption ==================== */
  /* Excel 2010+ («Зашифровать паролем»: AES-256 + SHA-512, 100000 итераций;
   * бывают SHA-1/SHA-256/AES-128/192) заворачивает книгу .xlsx в OLE-контейнер
   * с потоками EncryptionInfo и EncryptedPackage. Расшифровка по паролю —
   * [MS-OFFCRYPTO] 2.3.4: ключи и проверка пароля через WebCrypto
   * (SHA-1/256/384/512 + HMAC), сегменты по 4 КБ — AES-CBC без PKCS#7.
   * WebCrypto не умеет CBC без padding, поэтому AES-расшифровка — небольшой
   * чистый JS (только decrypt, ключи 128/192/256). Standard Encryption
   * (Excel 2007) — ниже, standardDecrypt. */

  var agileAes = (function () {
    var SBOX = new Uint8Array(256), ISBOX = new Uint8Array(256);
    function rotl8(x, s) { return ((x << s) | (x >> (8 - s))) & 255; }
    function gmul(a, b) {
      var p = 0;
      for (var i = 0; i < 8; i++) {
        if (b & 1) p ^= a;
        var hi = a & 0x80;
        a = (a << 1) & 255;
        if (hi) a ^= 0x1b;
        b >>= 1;
      }
      return p;
    }
    (function () {
      for (var x = 0; x < 256; x++) {
        var inv = 0;
        if (x) {
          inv = 1;
          var base = x, e = 254;
          while (e) {
            if (e & 1) inv = gmul(inv, base);
            base = gmul(base, base);
            e >>= 1;
          }
        }
        var s = inv ^ rotl8(inv, 1) ^ rotl8(inv, 2) ^ rotl8(inv, 3) ^ rotl8(inv, 4) ^ 0x63;
        SBOX[x] = s; ISBOX[s] = x;
      }
    })();
    function expand(key) {
      var nk = key.length >>> 2, nr = nk + 6;
      var w = new Uint8Array(16 * (nr + 1));
      w.set(key, 0);
      var rcon = 1;
      for (var i = nk; i < 4 * (nr + 1); i++) {
        var a = w[(i - 1) * 4], b = w[(i - 1) * 4 + 1], c = w[(i - 1) * 4 + 2], d = w[(i - 1) * 4 + 3];
        if (i % nk === 0) {
          var t = a;
          a = SBOX[b] ^ rcon; b = SBOX[c]; c = SBOX[d]; d = SBOX[t];
          rcon = gmul(rcon, 2);
        } else if (nk > 6 && i % nk === 4) {
          a = SBOX[a]; b = SBOX[b]; c = SBOX[c]; d = SBOX[d];
        }
        w[i * 4] = w[(i - nk) * 4] ^ a;
        w[i * 4 + 1] = w[(i - nk) * 4 + 1] ^ b;
        w[i * 4 + 2] = w[(i - nk) * 4 + 2] ^ c;
        w[i * 4 + 3] = w[(i - nk) * 4 + 3] ^ d;
      }
      return { w: w, nr: nr };
    }
    function decryptBlock(inp, off, out, o, ks) {
      var s = new Uint8Array(16), t = new Uint8Array(16), r, c, i;
      for (i = 0; i < 16; i++) s[i] = inp[off + i] ^ ks.w[ks.nr * 16 + i];
      for (r = ks.nr - 1; r >= 0; r--) {
        for (c = 0; c < 4; c++) for (i = 0; i < 4; i++) t[((c + i) & 3) * 4 + i] = s[c * 4 + i];
        for (i = 0; i < 16; i++) s[i] = ISBOX[t[i]] ^ ks.w[r * 16 + i];
        if (r > 0) {
          for (c = 0; c < 4; c++) {
            var a0 = s[c * 4], a1 = s[c * 4 + 1], a2 = s[c * 4 + 2], a3 = s[c * 4 + 3];
            s[c * 4] = gmul(a0, 14) ^ gmul(a1, 11) ^ gmul(a2, 13) ^ gmul(a3, 9);
            s[c * 4 + 1] = gmul(a0, 9) ^ gmul(a1, 14) ^ gmul(a2, 11) ^ gmul(a3, 13);
            s[c * 4 + 2] = gmul(a0, 13) ^ gmul(a1, 9) ^ gmul(a2, 14) ^ gmul(a3, 11);
            s[c * 4 + 3] = gmul(a0, 11) ^ gmul(a1, 13) ^ gmul(a2, 9) ^ gmul(a3, 14);
          }
        }
      }
      for (i = 0; i < 16; i++) out[o + i] = s[i];
    }
    var cache = {};
    function hexKey(key) {
      var s = '';
      for (var i = 0; i < key.length; i++) s += (key[i] < 16 ? '0' : '') + key[i].toString(16);
      return s;
    }
    /* AES-CBC без снятия padding: data.length кратен 16, iv — blockSize байт */
    function cbcDecryptRaw(key, iv, data, blockSize) {
      var bs = blockSize || 16;
      var id = bs + ':' + hexKey(key);
      var ks = cache[id] || (cache[id] = expand(key));
      var out = new Uint8Array(data.length);
      var prev = new Uint8Array(16);
      prev.set(iv.subarray(0, Math.min(16, iv.length)));
      for (var off = 0; off + 16 <= data.length; off += 16) {
        decryptBlock(data, off, out, off, ks);
        for (var i = 0; i < 16; i++) out[off + i] ^= prev[i];
        for (i = 0; i < 16; i++) prev[i] = data[off + i];
      }
      return out;
    }
    /* AES-ECB (только расшифровка): Standard Encryption Excel 2007 */
    function decryptEcb(key, data) {
      var ks = expand(key);
      var out = new Uint8Array(data.length - (data.length % 16));
      for (var off = 0; off + 16 <= data.length; off += 16) decryptBlock(data, off, out, off, ks);
      return out;
    }
    return { cbcDecryptRaw: cbcDecryptRaw, decryptEcb: decryptEcb };
  })();

  var AGILE_BLK = {
    verifierInput: [0xFE, 0xA7, 0xD2, 0x76, 0x3B, 0x4B, 0x9E, 0x79],
    verifierHash: [0xD7, 0xAA, 0x0F, 0x6D, 0x30, 0x61, 0x34, 0x4E],
    keyValue: [0x14, 0x6E, 0x0B, 0xE7, 0xAB, 0xAC, 0xD0, 0xD6],
    integrityKey: [0x5F, 0xB2, 0xAD, 0x01, 0x0C, 0xB9, 0xE1, 0xF6],
    integrityVal: [0xA0, 0x67, 0x7F, 0x02, 0xB2, 0x2C, 0x84, 0x33]
  };

  function agileBytes(s) {
    if (NC.util && typeof NC.util.b64decode === 'function') return NC.util.b64decode(String(s || ''));
    var bin = global.atob(String(s || '')), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function agileUtf16le(s) {
    var b = new Uint8Array(s.length * 2);
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      b[i * 2] = c & 255; b[i * 2 + 1] = (c >>> 8) & 255;
    }
    return b;
  }
  function agileJoin(parts) {
    var n = 0, i;
    for (i = 0; i < parts.length; i++) n += parts[i].length;
    var out = new Uint8Array(n), off = 0;
    for (i = 0; i < parts.length; i++) { out.set(parts[i], off); off += parts[i].length; }
    return out;
  }
  function agileHash(hashName, parts) {
    return global.crypto.subtle.digest(hashName, agileJoin(parts)).then(function (b) { return new Uint8Array(b); });
  }
  function agileAttrs(s) {
    var o = {}, re = /([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g, m;
    while ((m = re.exec(String(s || '')))) o[m[1]] = m[2];
    return o;
  }
  function agileTag(xml, name) {
    var m = new RegExp('<(?:[A-Za-z_][\\w.-]*:)?' + name + '\\b([^>]*)>').exec(xml);
    return m ? agileAttrs(m[1]) : null;
  }
  function agileHashName(attrs, fallback) {
    var h = String((attrs && attrs.hashAlgorithm) || fallback || 'SHA512').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (h === 'SHA1') return 'SHA-1';
    if (h === 'SHA256') return 'SHA-256';
    if (h === 'SHA384') return 'SHA-384';
    if (h === 'SHA512') return 'SHA-512';
    return '';
  }
  function agileHashSize(name) { return name === 'SHA-1' ? 20 : name === 'SHA-256' ? 32 : name === 'SHA-384' ? 48 : 64; }
  function agilePadBlock(bytes, blockSize) {
    if (bytes.length >= blockSize) return bytes.subarray(0, blockSize);
    var out = new Uint8Array(blockSize); out.set(bytes); return out;
  }
  function agileLe32(n) { return new Uint8Array([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]); }
  function agileIsCfbStream(cfb) {
    return !!(cfb.byName.encryptioninfo || cfb.byName.encryptedpackage);
  }
  function agileDecrypt(cfb, password) {
    return Promise.resolve().then(function () {
      if (!global.crypto || !global.crypto.subtle) throw new Error('bad-decrypt');
      var infoBytes = cfb.readStream(cfb.byName.encryptioninfo);
      var pkg = cfb.readStream(cfb.byName.encryptedpackage);
      if (!infoBytes || infoBytes.length < 8 || !pkg || pkg.length <= 8) throw new Error('encrypted-old');
      if (!(u32(infoBytes, 4) & 0x40)) throw new Error('encrypted-old');
      var xml = new global.TextDecoder('utf-8').decode(infoBytes.subarray(8))
        .replace(/^\uFEFF/, '').replace(/\u0000+$/, '');
      var keyData = agileTag(xml, 'keyData');
      var encKey = agileTag(xml, 'encryptedKey');
      var integrity = agileTag(xml, 'dataIntegrity');
      if (!keyData || !encKey) throw new Error('encrypted-old');
      var cipher = String(encKey.cipherAlgorithm || keyData.cipherAlgorithm || 'AES');
      var chain = String(encKey.cipherChaining || keyData.cipherChaining || 'ChainingModeCBC');
      if (!/^AES$/i.test(cipher) || !/^ChainingModeCBC$/i.test(chain)) throw new Error('encrypted-old');
      var pwHash = agileHashName(encKey, keyData.hashAlgorithm);
      var dataHash = agileHashName(keyData) || pwHash;
      if (!pwHash || !dataHash) throw new Error('encrypted-old');
      var blockSize = parseInt(encKey.blockSize || keyData.blockSize || '16', 10) || 16;
      if (blockSize !== 16 && blockSize !== 8) throw new Error('encrypted-old');
      var keyBits = parseInt(encKey.keyBits || keyData.keyBits || '256', 10) || 256;
      if ([128, 192, 256].indexOf(keyBits) < 0) throw new Error('encrypted-old');
      var dataKeyBits = parseInt(keyData.keyBits || String(keyBits), 10) || keyBits;
      if ([128, 192, 256].indexOf(dataKeyBits) < 0) throw new Error('encrypted-old');
      var spin = Math.max(0, Math.min(parseInt(encKey.spinCount || '0', 10) || 0, 5000000));
      var pwSalt = agileBytes(encKey.saltValue);
      var keySalt = agileBytes(keyData.saltValue);
      var encVInput = agileBytes(encKey.encryptedVerifierHashInput);
      var encVHash = agileBytes(encKey.encryptedVerifierHashValue);
      var encKeyVal = agileBytes(encKey.encryptedKeyValue);
      if (!pwSalt.length || !keySalt.length || !encVInput.length || !encVHash.length || !encKeyVal.length) throw new Error('encrypted-old');
      if (encVInput.length % blockSize || encVHash.length % blockSize || encKeyVal.length % blockSize) throw new Error('bad-decrypt');
      var pwSaltIv = agilePadBlock(pwSalt, blockSize);

      function spinHash(pw) {
        var buf;
        return agileHash(pwHash, [pwSalt, agileUtf16le(String(pw))]).then(function (h0) {
          buf = new Uint8Array(4 + h0.length);
          var h = h0, i = 0;
          function next() {
            if (i >= spin) return h;
            buf[0] = i & 255; buf[1] = (i >>> 8) & 255; buf[2] = (i >>> 16) & 255; buf[3] = (i >>> 24) & 255;
            buf.set(h, 4);
            i++;
            return global.crypto.subtle.digest(pwHash, buf).then(function (b) { h = new Uint8Array(b); return next(); });
          }
          return next();
        });
      }
      function deriveKey(h, blockKey, bits) {
        return agileHash(pwHash, [h, new Uint8Array(blockKey)]).then(function (full) {
          var need = Math.max(16, bits >> 3);
          if (full.length >= need) return full.slice(0, need);
          var out = new Uint8Array(need); out.set(full); out.fill(0x36, full.length);
          return out;
        });
      }

      var keys = null;
      return spinHash(password).then(function (h) {
        return Promise.all([
          deriveKey(h, AGILE_BLK.verifierInput, keyBits),
          deriveKey(h, AGILE_BLK.verifierHash, keyBits),
          deriveKey(h, AGILE_BLK.keyValue, keyBits)
        ]);
      }).then(function (ks) {
        keys = ks;
        var vInput = agileAes.cbcDecryptRaw(keys[0], pwSaltIv, encVInput, blockSize);
        var vHash = agileAes.cbcDecryptRaw(keys[1], pwSaltIv, encVHash, blockSize);
        var verifier = vInput.subarray(0, 16);
        return agileHash(pwHash, [verifier]).then(function (calc) {
          var hs = agileHashSize(pwHash), ok = true;
          for (var i = 0; i < hs; i++) if (calc[i] !== vHash[i]) { ok = false; break; }
          if (!ok) throw new Error('wrong-password');
        });
      }).then(function () {
        var secretAll = agileAes.cbcDecryptRaw(keys[2], pwSaltIv, encKeyVal, blockSize);
        var secret = secretAll.slice(0, Math.max(16, dataKeyBits >> 3));
        var sizeLo = u32(pkg, 0), sizeHi = u32(pkg, 4);
        var total = sizeHi * 4294967296 + sizeLo;
        if (!(total > 0)) throw new Error('bad-decrypt');
        var out = new Uint8Array(total);
        var outPos = 0, encPos = 8, segIdx = 0;
        function nextSeg() {
          if (outPos >= total || encPos >= pkg.length) return null;
          var take = Math.min(4096, pkg.length - encPos);
          take -= take % blockSize;
          if (take <= 0) return null;
          var encSeg = pkg.subarray(encPos, encPos + take);
          encPos += take;
          var idx = segIdx++;
          return agileHash(dataHash, [keySalt, agileLe32(idx)]).then(function (ivFull) {
            var iv = ivFull.subarray(0, blockSize);
            var plain = agileAes.cbcDecryptRaw(secret, iv, encSeg, blockSize);
            var n = Math.min(plain.length, total - outPos);
            out.set(plain.subarray(0, n), outPos);
            outPos += n;
            return nextSeg();
          });
        }
        return Promise.resolve().then(nextSeg).then(function () {
          if (outPos < total) throw new Error('bad-decrypt');
          /* проверка целостности HMAC (если есть в EncryptionInfo) */
          if (integrity && integrity.encryptedHmacKey && integrity.encryptedHmacValue) {
            var encHk = agileBytes(integrity.encryptedHmacKey);
            var encHv = agileBytes(integrity.encryptedHmacValue);
            var dhs = agileHashSize(dataHash);
            if (encHk.length >= blockSize && encHk.length % blockSize === 0 && encHv.length >= blockSize && encHv.length % blockSize === 0) {
              return Promise.all([
                agileHash(dataHash, [keySalt, new Uint8Array(AGILE_BLK.integrityKey)]),
                agileHash(dataHash, [keySalt, new Uint8Array(AGILE_BLK.integrityVal)])
              ]).then(function (ivs) {
                var hmacKey = agileAes.cbcDecryptRaw(secret, ivs[0].subarray(0, blockSize), encHk, blockSize).slice(0, dhs);
                var expected = agileAes.cbcDecryptRaw(secret, ivs[1].subarray(0, blockSize), encHv, blockSize).slice(0, dhs);
                return global.crypto.subtle.importKey('raw', hmacKey, { name: 'HMAC', hash: dataHash }, false, ['sign'])
                  .then(function (k) { return global.crypto.subtle.sign('HMAC', k, pkg); })
                  .then(function (sig) {
                    var got = new Uint8Array(sig), ok = got.length >= dhs;
                    for (var i = 0; ok && i < dhs; i++) if (got[i] !== expected[i]) ok = false;
                    if (!ok) throw new Error('bad-decrypt');
                  });
              });
            }
          }
        }).then(function () { return out; });
      });
    });
  }

  /* ==================== OOXML Standard Encryption (Excel 2007) ==================== */
  /* ECMA-376 v1: бинарный заголовок EncryptionInfo (версия 2.2/3.2/4.2),
   * AES-128/192/256-ECB, ключ из пароля: SHA-1(salt + UTF-16LE(pw)) и 50000
   * итераций SHA-1(LE32(i) || H), затем хеш-блоки 0x36/0x5c. */
  function standardKey(password, salt, keyBits) {
    var pw = agileUtf16le(String(password));
    return agileHash('SHA-1', [salt, pw]).then(function (h0) {
      var h = h0, i = 0, buf = new Uint8Array(4 + h.length);
      function next() {
        if (i >= 50000) return h;
        buf[0] = i & 255; buf[1] = (i >>> 8) & 255; buf[2] = (i >>> 16) & 255; buf[3] = (i >>> 24) & 255;
        buf.set(h, 4);
        i++;
        return global.crypto.subtle.digest('SHA-1', buf).then(function (b) { h = new Uint8Array(b); return next(); });
      }
      return next();
    }).then(function (h) {
      return agileHash('SHA-1', [h, new Uint8Array(4)]); /* block 0 */
    }).then(function (hf) {
      var b1 = new Uint8Array(64), b2 = new Uint8Array(64);
      b1.fill(0x36); b2.fill(0x5c);
      for (var i = 0; i < 20; i++) { b1[i] ^= hf[i]; b2[i] ^= hf[i]; }
      return Promise.all([agileHash('SHA-1', [b1]), agileHash('SHA-1', [b2])]);
    }).then(function (x) {
      return agileJoin([x[0], x[1]]).slice(0, Math.max(16, keyBits >> 3));
    });
  }

  function standardDecrypt(cfb, password) {
    return Promise.resolve().then(function () {
      if (!global.crypto || !global.crypto.subtle) throw new Error('bad-decrypt');
      var info = cfb.readStream(cfb.byName.encryptioninfo);
      var pkg = cfb.readStream(cfb.byName.encryptedpackage);
      if (!info || info.length < 8 || !pkg || pkg.length <= 8) throw new Error('encrypted-old');
      var verMajor = u16(info, 0), verMinor = u16(info, 2), flags = u32(info, 4);
      /* не Agile (0x40) и не Standard (2.2/3.2/4.2) — например, Extensible */
      if ((flags & 0x40) || !((verMajor === 2 || verMajor === 3 || verMajor === 4) && verMinor === 2)) throw new Error('encrypted-old');
      /* [0..3] версия, [4..7] flags, [8..11] размер EncryptionHeader, [12..] заголовок */
      var hdrSize = u32(info, 8);
      var off = 12;
      if (hdrSize < 32 || off + hdrSize > info.length) throw new Error('encrypted-old');
      var algId = u32(info, off + 8), algIdHash = u32(info, off + 12), keyBits = u32(info, off + 16);
      off += hdrSize;
      if (algId !== 0x660E && algId !== 0x660F && algId !== 0x6610) throw new Error('encrypted-old'); /* AES-128/192/256 */
      if (algIdHash !== 0x8004) throw new Error('encrypted-old'); /* SHA-1 */
      if (!keyBits) keyBits = algId === 0x660E ? 128 : algId === 0x660F ? 192 : 256;
      if ([128, 192, 256].indexOf(keyBits) < 0) throw new Error('encrypted-old');
      if (off + 4 > info.length) throw new Error('encrypted-old');
      var saltSize = u32(info, off); off += 4;
      if (saltSize < 16 || off + saltSize + 16 + 4 + 32 > info.length) throw new Error('encrypted-old');
      var salt = info.subarray(off, off + 16); off += saltSize;
      var encVerifier = info.subarray(off, off + 16); off += 16;
      var hashSize = u32(info, off); off += 4;
      if (hashSize !== 20) throw new Error('encrypted-old');
      var encVerifierHash = info.subarray(off, off + 32);
      return standardKey(password, salt, keyBits).then(function (key) {
        var verifier = agileAes.decryptEcb(key, encVerifier);
        var want = agileAes.decryptEcb(key, encVerifierHash).subarray(0, 20);
        return agileHash('SHA-1', [verifier]).then(function (calc) {
          var ok = true;
          for (var i = 0; i < 20; i++) if (calc[i] !== want[i]) ok = false;
          if (!ok) throw new Error('wrong-password');
          var total = u32(pkg, 0) + u32(pkg, 4) * 4294967296;
          var encLen = pkg.length - 8;
          if (!(total > 0) || encLen % 16 || encLen < total) throw new Error('bad-decrypt');
          var dec = agileAes.decryptEcb(key, pkg.subarray(8));
          if (dec.length < total) throw new Error('bad-decrypt');
          return dec.slice(0, total);
        });
      });
    });
  }

  /* ==================== .xls (BIFF8) с паролем: FILEPASS ==================== */
  /* RC4 (Office 97, v1.1): MD5-деривация ключа; RC4 CryptoAPI (Office
   * 2003+, v2.2/3.2/4.2): SHA-1-деривация, ключ 40..128 бит. Поток Workbook
   * шифруется RC4 блоками по 1024 байта (свой ключ на блок); заголовки
   * записей и BOF / FilePass / UsrExcl / FileLock / InterfaceHdr / RRDInfo /
   * RRDHead не шифруются, у BoundSheet8 не шифруются первые 4 байта
   * (lbPlyPos), но позиции потока в keystream сохраняются. */
  var md5 = (function () {
    var S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
      5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
      6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
    var K = new Int32Array(64);
    for (var i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
    function add(a, b) { return (a + b) | 0; }
    function rotl(x, c) { return ((x << c) | (x >>> (32 - c))) | 0; }
    return function (bytes) {
      var len = bytes.length, blocks = ((len + 8) >>> 6) + 1, total = blocks * 64;
      var msg = new Uint8Array(total);
      msg.set(bytes);
      msg[len] = 0x80;
      var dv = new DataView(msg.buffer);
      var bitLen = len * 8;
      dv.setUint32(total - 8, bitLen >>> 0, true);
      dv.setUint32(total - 4, Math.floor(bitLen / 4294967296), true);
      var a0 = 0x67452301 | 0, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476 | 0;
      var M = new Int32Array(16);
      for (var off = 0; off < total; off += 64) {
        for (var j = 0; j < 16; j++) M[j] = dv.getInt32(off + j * 4, true);
        var A = a0, B = b0, C = c0, D = d0;
        for (var k = 0; k < 64; k++) {
          var F, g;
          if (k < 16) { F = (B & C) | (~B & D); g = k; }
          else if (k < 32) { F = (D & B) | (~D & C); g = (5 * k + 1) & 15; }
          else if (k < 48) { F = B ^ C ^ D; g = (3 * k + 5) & 15; }
          else { F = C ^ (B | ~D); g = (7 * k) & 15; }
          var tmp = D; D = C; C = B;
          B = add(B, rotl(add(add(A, F), add(K[k], M[g])), S[k]));
          A = tmp;
        }
        a0 = add(a0, A); b0 = add(b0, B); c0 = add(c0, C); d0 = add(d0, D);
      }
      var out = new Uint8Array(16), odv = new DataView(out.buffer);
      odv.setInt32(0, a0, true); odv.setInt32(4, b0, true); odv.setInt32(8, c0, true); odv.setInt32(12, d0, true);
      return out;
    };
  })();

  function rc4(key, data) {
    var S = new Uint8Array(256), i, j = 0, t;
    for (i = 0; i < 256; i++) S[i] = i;
    for (i = 0; i < 256; i++) {
      j = (j + S[i] + key[i % key.length]) & 255;
      t = S[i]; S[i] = S[j]; S[j] = t;
    }
    var out = new Uint8Array(data.length);
    i = 0; j = 0;
    for (var k = 0; k < data.length; k++) {
      i = (i + 1) & 255;
      j = (j + S[i]) & 255;
      t = S[i]; S[i] = S[j]; S[j] = t;
      out[k] = data[k] ^ S[(S[i] + S[j]) & 255];
    }
    return out;
  }

  function rc4KeyOffice97(password, salt, block) {
    var pw = agileUtf16le(String(password));
    var t0 = md5(pw).subarray(0, 5);
    var buf = new Uint8Array(21 * 16);
    for (var i = 0; i < 16; i++) { buf.set(t0, i * 21); buf.set(salt, i * 21 + 5); }
    var t1 = md5(buf).subarray(0, 5);
    var blk = new Uint8Array(9);
    blk.set(t1, 0); blk.set(agileLe32(block), 5);
    return md5(blk);
  }
  function rc4KeyCryptoApi(password, salt, keySize, block) {
    var pw = agileUtf16le(String(password));
    return agileHash('SHA-1', [salt, pw]).then(function (h0) {
      return agileHash('SHA-1', [h0, agileLe32(block)]);
    }).then(function (hf) {
      if (keySize === 40) {
        var k = new Uint8Array(16);
        k.set(hf.subarray(0, 5));
        return k;
      }
      return hf.slice(0, keySize >> 3);
    });
  }

  var XLS_PLAIN_RECORDS = {
    0x0809: 1, /* BOF */
    0x002F: 1, /* FilePass */
    0x0194: 1, /* UsrExcl */
    0x0195: 1, /* FileLock */
    0x00E1: 1, /* InterfaceHdr */
    0x0196: 1, /* RRDInfo */
    0x0138: 1  /* RRDHead */
  };

  function findFilePass(wb) {
    if (wb.length < 4 || u16(wb, 0) !== 0x0809) return null;
    var off = 0;
    while (off + 4 <= wb.length) {
      var id = u16(wb, off), len = u16(wb, off + 2), pOff = off + 4;
      if (pOff + len > wb.length) break;
      if (id === 0x002F) return wb.subarray(pOff, pOff + len);
      if (id === 0x000A) break; /* конец Globals */
      off = pOff + len;
    }
    return null;
  }

  function parseFilePass(p) {
    if (!p || p.length < 6 || u16(p, 0) !== 0x0001) return { type: 'old' }; /* XOR и неизвестное */
    var vMaj = u16(p, 2), vMin = u16(p, 4);
    if (vMaj === 0x0001 && vMin === 0x0001) {
      if (p.length < 6 + 48) return { type: 'old' };
      return {
        type: 'rc4', salt: p.subarray(6, 22),
        encVerifier: p.subarray(22, 38), encVerifierHash: p.subarray(38, 54)
      };
    }
    if ((vMaj === 2 || vMaj === 3 || vMaj === 4) && vMin === 2) {
      var o = 6;
      if (p.length < o + 8) return { type: 'old' };
      var hdrSize = u32(p, o + 4); o += 8;
      if (hdrSize < 32 || o + hdrSize > p.length) return { type: 'old' };
      var algId = u32(p, o + 8), algIdHash = u32(p, o + 12), keySize = u32(p, o + 16);
      o += hdrSize;
      if (algId !== 0x6801 || algIdHash !== 0x8004) return { type: 'old' }; /* RC4 CryptoAPI + SHA-1 */
      if (keySize === 0) keySize = 40;
      if (keySize < 40 || keySize > 128 || keySize % 8) return { type: 'old' };
      if (o + 4 > p.length) return { type: 'old' };
      var saltSize = u32(p, o); o += 4;
      if (saltSize < 16 || o + saltSize + 16 + 4 + 20 > p.length) return { type: 'old' };
      var salt = p.subarray(o, o + 16); o += saltSize;
      var encVerifier = p.subarray(o, o + 16); o += 16;
      var hashSize = u32(p, o); o += 4;
      if (hashSize !== 20) return { type: 'old' };
      return { type: 'cryptoapi', keySize: keySize, salt: salt, encVerifier: encVerifier, encVerifierHash: p.subarray(o, o + 20) };
    }
    return { type: 'old' };
  }

  function biffDecryptStream(wb, spec, password) {
    return Promise.resolve().then(function () {
      if (spec.type === 'rc4') {
        var key0 = rc4KeyOffice97(password, spec.salt, 0);
        var plainV = rc4(key0, agileJoin([spec.encVerifier, spec.encVerifierHash]));
        var v = plainV.subarray(0, 16), h = plainV.subarray(16, 32);
        var calc = md5(v), ok = true;
        for (var i = 0; i < 16; i++) if (calc[i] !== h[i]) ok = false;
        if (!ok) throw new Error('wrong-password');
        return function (block) { return Promise.resolve(rc4KeyOffice97(password, spec.salt, block)); };
      }
      /* RC4 CryptoAPI */
      return rc4KeyCryptoApi(password, spec.salt, spec.keySize, 0).then(function (key0) {
        var plainV = rc4(key0, agileJoin([spec.encVerifier, spec.encVerifierHash]));
        var h = plainV.subarray(16, 36);
        return agileHash('SHA-1', [plainV.subarray(0, 16)]).then(function (calc) {
          var ok = true;
          for (var i = 0; i < 20; i++) if (calc[i] !== h[i]) ok = false;
          if (!ok) throw new Error('wrong-password');
          return function (block) { return rc4KeyCryptoApi(password, spec.salt, spec.keySize, block); };
        });
      });
    }).then(function (keyFor) {
      /* позиции зашифрованных payload'ов; остальные байты — нули и тоже
       * расходуют keystream (RC4 — потоковый шифр, смещения не сдвигаются) */
      var enc = new Uint8Array(wb.length);
      var ranges = [];
      var off = 0;
      while (off + 4 <= wb.length) {
        var id = u16(wb, off), len = u16(wb, off + 2), pOff = off + 4, pEnd = pOff + len;
        if (pEnd > wb.length) break;
        if (!XLS_PLAIN_RECORDS[id] && id !== 0x002F) {
          var start = id === 0x0085 ? pOff + 4 : pOff; /* lbPlyPos не шифруется */
          if (start < pEnd) { enc.set(wb.subarray(start, pEnd), start); ranges.push([id, start, pEnd]); }
        }
        off = pEnd;
      }
      var BLOCK = 1024, total = wb.length, blocks = Math.ceil(total / BLOCK);
      var dec = new Uint8Array(total);
      var seq = Promise.resolve();
      for (var b = 0; b < blocks; b++) {
        (function (bi) {
          seq = seq.then(function () { return keyFor(bi); }).then(function (key) {
            var from = bi * BLOCK, to = Math.min(total, from + BLOCK);
            dec.set(rc4(key, enc.subarray(from, to)), from);
          });
        })(b);
      }
      return seq.then(function () {
        var out = wb.slice();
        for (var r = 0; r < ranges.length; r++) out.set(dec.subarray(ranges[r][1], ranges[r][2]), ranges[r][1]);
        var fp = findFilePass(wb);
        if (fp) {
          /* FilePass остаётся на месте (длины не меняются), payload обнуляем */
          var o2 = 0;
          while (o2 + 4 <= out.length) {
            var rid = u16(out, o2), rlen = u16(out, o2 + 2), pO = o2 + 4, pE = pO + rlen;
            if (pE > out.length) break;
            if (rid === 0x002F) out.fill(0, pO, pE);
            o2 = pE;
          }
        }
        return out;
      });
    });
  }

  function parseOle(bytes, password) {
    var cfb = parseCfb(bytes);
    if (agileIsCfbStream(cfb)) {
      if (!password) throw new Error('encrypted');
      var info = cfb.readStream(cfb.byName.encryptioninfo);
      var agile = !!(info && info.length >= 8 && (u32(info, 4) & 0x40));
      return (agile ? agileDecrypt(cfb, password) : standardDecrypt(cfb, password))
        .then(function (zip) { return parseXlsx(zip); });
    }
    var wbEntry = cfb.byName.workbook;
    if (!wbEntry) {
      if (cfb.byName.book) throw new Error('xls-old');
      throw new Error('no-sheets');
    }
    var wb = cfb.readStream(wbEntry);
    var fp = findFilePass(wb);
    if (!fp) return parseBiff8(wb);
    if (!password) throw new Error('encrypted');
    var spec = parseFilePass(fp);
    if (spec.type === 'old') throw new Error('encrypted-old');
    return biffDecryptStream(wb, spec, password).then(function (plain) { return parseBiff8(plain); });
  }

  function parseXls(bytes) {
    if (bytes.length >= 8 && bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0) {
      return Promise.resolve().then(function () { return parseOle(bytes); });
    }
    var text = decodeText(bytes).replace(/^\uFEFF/, '');
    var head = text.trimStart().slice(0, 512);
    if (/^<(?:\?xml[^>]*\?>\s*)?(?:<!DOCTYPE[^>]*>\s*)?(?:\w+:)?Workbook[\s>]/i.test(head) ||
        /<(?:\w+:)?Workbook[\s>]/i.test(text.slice(0, 2048))) {
      return Promise.resolve().then(function () { return parseSpreadsheetMl(text); });
    }
    if (/^<!doctype\s+html|<html[\s>]|<table[\s>]/i.test(head) || /<table[\s>]/i.test(text.slice(0, 4096))) {
      return Promise.resolve().then(function () { return parseHtmlTable(text); });
    }
    return Promise.reject(new Error('bad-zip'));
  }

  /* ==================== CSV / TSV ==================== */
  function countDelimiterInLine(line, delim) {
    var count = 0, inQ = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line.charAt(i);
      if (ch === '"') {
        if (inQ && line.charAt(i + 1) === '"') { i++; continue; }
        inQ = !inQ;
      } else if (!inQ && ch === delim) {
        count++;
      }
    }
    return count;
  }

  function detectDelimiter(text) {
    var lines = text.replace(/\r\n?/g, '\n').split('\n');
    var sample = [];
    for (var i = 0; i < lines.length && sample.length < 10; i++) {
      if (lines[i].trim()) sample.push(lines[i]);
    }
    if (!sample.length) return ',';
    var cands = [';', ',', '\t'];
    var best = ',', bestScore = -1;
    cands.forEach(function (d) {
      var sum = 0, pos = 0;
      sample.forEach(function (l) {
        var cnt = countDelimiterInLine(l, d);
        sum += cnt;
        if (cnt > 0) pos++;
      });
      var score = pos > 0 ? (pos * 1000 + sum) : 0;
      if (score > bestScore) { bestScore = score; best = d; }
    });
    return bestScore > 0 ? best : ',';
  }

  function parseCsv(bytes, ext) {
    var text = decodeText(bytes).replace(/^\uFEFF/, '');
    var delim = '';
    var sepM = /^sep=(.)\r?\n/i.exec(text);
    if (sepM) {
      delim = sepM[1];
      text = text.slice(sepM[0].length);
    } else if (ext === 'tsv') {
      delim = '\t';
    } else {
      delim = detectDelimiter(text);
    }

    var grid = createGridCollector();
    var r = 0, c = 0, field = '', inQ = false;
    var i = 0, n = text.length;
    function commitField() {
      grid.set(r, c, field);
      field = '';
      c++;
    }
    while (i < n) {
      var ch = text.charAt(i);
      if (inQ) {
        if (ch === '"') {
          if (i + 1 < n && text.charAt(i + 1) === '"') { field += '"'; i += 2; continue; }
          inQ = false; i++; continue;
        }
        field += ch; i++; continue;
      }
      if (ch === '"' && field === '') { inQ = true; i++; continue; }
      if (ch === delim) { commitField(); i++; continue; }
      if (ch === '\r') {
        commitField();
        r++; c = 0;
        i += (i + 1 < n && text.charAt(i + 1) === '\n') ? 2 : 1;
        continue;
      }
      if (ch === '\n') {
        commitField();
        r++; c = 0; i++; continue;
      }
      field += ch; i++;
    }
    if (field !== '' || c > 0) commitField();

    var sh = grid.finish('');
    if (!sh) throw new Error('sheet-empty');
    return { sheets: [sh] };
  }

  /* ==================== определение формата и заголовки ==================== */
  function fileExt(fileName) {
    var m = /\.([^.]+)$/.exec(String(fileName || ''));
    return m ? m[1].toLowerCase() : '';
  }

  function detectKind(bytes, fileName, mime) {
    if (bytes && bytes.length >= 4 &&
        bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04) {
      return 'xlsx';
    }
    if (bytes && bytes.length >= 8 &&
        bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0 &&
        bytes[4] === 0xA1 && bytes[5] === 0xB1 && bytes[6] === 0x1A && bytes[7] === 0xE1) {
      return 'ole';
    }
    var ext = fileExt(fileName);
    if (ext === 'xlsx' || ext === 'xlsm') return 'xlsx';
    if (ext === 'xls') return 'xls';
    if (ext === 'csv') return 'csv';
    if (ext === 'tsv') return 'tsv';
    var mt = String(mime || '').toLowerCase();
    if (/spreadsheetml/.test(mt) || /sheet\.macroenabled/.test(mt)) return 'xlsx';
    if (/ms-excel/.test(mt)) return 'xls';
    if (/tab-separated-values/.test(mt)) return 'tsv';
    if (/csv/.test(mt)) return 'csv';
    return '';
  }

  function assignTitles(sheets, fileName) {
    var base = String(fileName || '').replace(/\.[^.]+$/, '').trim() || 'Таблица';
    var multi = sheets.length > 1;
    return sheets.map(function (sh) {
      var sname = String(sh.name || '').trim();
      var title;
      if (multi) {
        title = sname ? (base ? base + ' — ' + sname : sname) : base;
      } else if (!sname || sname.toLowerCase() === base.toLowerCase() || RE_GENERIC_SHEET.test(sname)) {
        title = base;
      } else {
        title = base + ' — ' + sname;
      }
      var o = { title: title, rows: sh.rows, cols: sh.cols, data: sh.data };
      if (sname) o.name = sname;
      if (sh.merges) o.merges = sh.merges;
      if (sh.colWidths) o.colWidths = sh.colWidths;
      if (sh.rowHeights) o.rowHeights = sh.rowHeights;
      if (sh.styles && sh.cellStyles) { o.styles = sh.styles; o.cellStyles = sh.cellStyles; }
      return o;
    });
  }

  /* password — необязательный пароль шифрованного .xlsx (Agile Encryption);
   * без него такой файл отклоняется с ошибкой 'encrypted' (нужен пароль). */
  function parseBuffer(buf, fileName, mime, password) {
    var bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (!bytes.length) return Promise.reject(new Error('empty'));
    var kind = detectKind(bytes, fileName, mime);
    if (!kind) return Promise.reject(new Error('unsupported'));
    var p;
    if (kind === 'xlsx') p = parseXlsx(bytes);
    else if (kind === 'ole') p = Promise.resolve().then(function () { return parseOle(bytes, password); });
    else if (kind === 'xls') p = parseXls(bytes);
    else p = Promise.resolve().then(function () { return parseCsv(bytes, kind); });
    return p.then(function (res) {
      return {
        sheets: assignTitles(res.sheets, fileName),
        book: !!res.book,
        lost: res.lost || 0
      };
    });
  }

  function readBuffer(file) {
    if (file && typeof file.arrayBuffer === 'function') return file.arrayBuffer();
    return new Promise(function (res, rej) {
      var r = new global.FileReader();
      r.onload = function () { res(r.result); };
      r.onerror = function () { rej(r.error || new Error('read')); };
      r.readAsArrayBuffer(file);
    });
  }

  function parseFile(file, password) {
    if (!file) return Promise.reject(new Error('read'));
    return readBuffer(file).then(function (buf) {
      return parseBuffer(buf, file.name, file.type, password);
    }, function (e) {
      if (e && /^(unsupported|empty|encrypted|encrypted-old|encrypted-xls|wrong-password|bad-decrypt|bad-zip|no-sheets|unpack-failed|sheet-empty|xls-old|read)$/.test(e.message)) throw e;
      throw new Error('read');
    });
  }

  function errorText(code) {
    switch (code) {
      case 'unsupported': return 'Неподдерживаемый формат файла';
      case 'empty': return 'Файл пуст';
      case 'encrypted': return 'Файл защищён паролем';
      case 'wrong-password': return 'Неверный пароль файла Excel';
      case 'encrypted-old': return 'Этот тип шифрования Excel не поддерживается — пересохраните файл в новом Excel или снимите пароль';
      case 'bad-decrypt': return 'Не удалось расшифровать файл Excel';
      case 'bad-zip': return 'Не удалось разобрать файл Excel';
      case 'no-sheets': return 'В файле нет листов Excel';
      case 'unpack-failed': return 'Не удалось распаковать файл Excel';
      case 'sheet-empty': return 'В таблице нет данных';
      case 'xls-old': return 'Формат Excel 95 (.xls) не поддерживается — сохраните файл как .xlsx';
      default: return 'Не удалось прочитать файл';
    }
  }

  /* getPassword(file, isRetry) → Promise<string|null> — необязательный
   * источник пароля для шифрованных .xlsx: вызывается, когда файл защищён
   * паролем; isRetry=true — предыдущий пароль не подошёл. null — отмена
   * (файл пропускается без тоста об ошибке). */
  function importFiles(files, getPassword) {
    var list = Array.prototype.slice.call(files || []);
    var created = [], errors = [], lost = 0;
    var seq = Promise.resolve();
    var canAsk = typeof getPassword === 'function';
    list.forEach(function (file) {
      seq = seq.then(function () {
        function accept(res) {
          if (!global.App || !global.App.store) return;
          /* листы одной книги помнят друг друга: =Лист2!A1 */
          var book = res.book && NC.util ? NC.util.id() : '';
          lost += res.lost;
          res.sheets.forEach(function (sh, no) {
            created.push(global.App.store.createSheet({
              title: sh.title,
              rows: sh.rows,
              cols: sh.cols,
              data: sh.data,
              colWidths: sh.colWidths,
              rowHeights: sh.rowHeights,
              styles: sh.styles,
              cellStyles: sh.cellStyles,
              merges: sh.merges,
              xl: book && sh.name ? { book: book, name: sh.name, no: no } : undefined
            }));
          });
        }
        return parseFile(file).then(accept, function (e) {
          var code = (e && e.message) || 'read';
          if (code !== 'encrypted' || !canAsk) {
            errors.push({ name: (file && file.name) || '', code: code });
            return;
          }
          var attempts = 0;
          function ask(again) {
            return Promise.resolve().then(function () { return getPassword(file, again); }).then(function (pw) {
              if (pw == null || pw === '') return null; /* отмена — без ошибки */
              return parseFile(file, String(pw)).then(function (res) { accept(res); return null; }, function (e2) {
                var c2 = (e2 && e2.message) || 'read';
                if (c2 === 'wrong-password' && attempts < 10) { attempts++; return ask(true); }
                return c2;
              });
            });
          }
          return ask(false).then(function (bad) {
            if (bad) errors.push({ name: (file && file.name) || '', code: bad });
          });
        });
      });
    });
    return seq.then(function () {
      return { sheets: created, errors: errors, lost: lost };
    });
  }

  /* Для проб/автоматизации: расшифровать OLE-контейнер (Agile или Standard)
   * и вернуть байты ZIP пакета (без разбора листов). */
  function decryptOle(bytes, password) {
    return Promise.resolve().then(function () {
      var cfb = parseCfb(bytes);
      if (!agileIsCfbStream(cfb)) throw new Error('not-encrypted');
      var info = cfb.readStream(cfb.byName.encryptioninfo);
      return (info && info.length >= 8 && (u32(info, 4) & 0x40))
        ? agileDecrypt(cfb, password) : standardDecrypt(cfb, password);
    });
  }

  NC.sheetImport = {
    parseFile: parseFile,
    parseBuffer: parseBuffer,
    importFiles: importFiles,
    errorText: errorText,
    parseXlsx: parseXlsx,
    parseXls: parseXls,
    parseCsv: parseCsv,
    _decryptOle: decryptOle
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
