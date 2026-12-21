/* NoteClean UI — sheetimport.js: импорт таблиц из Excel (.xlsx, .xlsm, .xls) и CSV/TSV
 *
 * Полностью локально, без зависимостей и сети:
 *   - .xlsx / .xlsm: ZIP-читатель из NC.noteImport + потоковый XML-разборщик
 *     (sharedStrings, inlineStr, styles/numFmts, date1904, формулы и общие
 *     формулы со сдвигом относительных ссылок, откат на кэш для неподдерживаемых
 *     формул).
 *   - .xls: OLE2/CFB + BIFF8 (BOUNDSHEET, SST + CONTINUE, LABELSST, LABEL,
 *     RSTRING, NUMBER, RK, MULRK, BOOLERR, FORMULA + STRING), а также текстовые
 *     выгрузки SpreadsheetML 2003 XML и HTML-таблицы с расширением .xls.
 *   - .csv / .tsv: RFC 4180, автоопределение разделителя (; / , / табуляция),
 *     поддержка строки sep=X и кодировок UTF-8 / UTF-16 / Windows-1251.
 *
 * Лимиты сетки NoteClean: 500 строк × 26 столбцов (A..Z). Лишние ячейки
 * аккуратно обрезаются с флагом truncated: true. */
(function (global) {
  'use strict';
  var NC = global.NC || (global.NC = {});

  var MAX_ROWS = 500;
  var MAX_COLS = 26;

  var ALLOWED_FUNCS = {
    SUM: 1, AVERAGE: 1, AVG: 1, MIN: 1, MAX: 1, COUNT: 1, PRODUCT: 1,
    ROUND: 1, ABS: 1, SQRT: 1, INT: 1, MOD: 1, POWER: 1, IF: 1
  };
  var RE_CELL_REF = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,5})$/;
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
    return String(s == null ? '' : s).replace(/\r\n|\r|\n/g, ' ');
  }

  function cleanNumber(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '';
    if (n === 0) return '0';
    if (Math.abs(n) < 1e15 && Math.floor(n) === n) return String(n);
    var r = Number(n.toPrecision(12));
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

  function firstFormatSection(code) {
    var out = '', i = 0, n = code.length, inQ = false, inB = false;
    while (i < n) {
      var ch = code.charAt(i);
      if (inQ) {
        if (ch === '"') inQ = false;
        i++; continue;
      }
      if (ch === '\\') { i += 2; continue; }
      if (ch === '"') { inQ = true; i++; continue; }
      if (ch === '[') { inB = true; out += ch; i++; continue; }
      if (ch === ']') { inB = false; out += ch; i++; continue; }
      if (ch === ';' && !inB) break;
      out += ch;
      i++;
    }
    return out;
  }

  function customDateKind(code) {
    if (!code) return '';
    var sec = firstFormatSection(String(code));
    var hasElapsed = /\[\s*(?:h+|m+|s+)\s*\]/i.test(sec);
    var stripped = sec.replace(/\[[^\]]*\]/g, '').toLowerCase().replace(/am\/pm|a\/p/g, '');
    var hasY = /y/.test(stripped);
    var hasD = /d/.test(stripped);
    var hasH = /h/.test(stripped) || hasElapsed;
    var hasS = /s/.test(stripped);
    var hasM = /m/.test(stripped);
    var isTime = hasH || hasS;
    var isDate = hasY || hasD || (!isTime && hasM);
    if (isDate && isTime) return 'datetime';
    if (isDate) return 'date';
    if (isTime) return 'time';
    return '';
  }

  function dateKindFor(fmtId, customFmts) {
    if (customFmts && Object.prototype.hasOwnProperty.call(customFmts, fmtId)) {
      return customDateKind(customFmts[fmtId]);
    }
    return builtinDateKind(fmtId);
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
      var prev = i > 0 ? src.charAt(i - 1) : '';
      if ((ch === '$' || /[A-Za-z]/.test(ch)) && !/[A-Za-z0-9_]/.test(prev)) {
        var m = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,5})/.exec(src.slice(i));
        if (m) {
          var after = src.charAt(i + m[0].length);
          if (!/[A-Za-z0-9_(]/.test(after)) {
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

  function isSupportedFormula(raw, fType) {
    if (fType === 'array' || fType === 'dataTable') return false;
    var src = String(raw || '').trim().replace(/^=/, '').trim();
    if (!src) return false;
    var i = 0, n = src.length;
    while (i < n) {
      var ch = src.charAt(i);
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === '"') {
        var j = i + 1;
        while (j < n && src.charAt(j) !== '"') j++;
        if (j >= n) return false;
        i = j + 1;
        continue;
      }
      if (ch === '!' || ch === '{' || ch === '}' || ch === '[' || ch === ']') return false;
      if (/[0-9.]/.test(ch)) {
        var nm = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(src.slice(i));
        if (!nm) return false;
        i += nm[0].length;
        continue;
      }
      if (ch === '$' || /[A-Za-z_]/.test(ch)) {
        var idm = /^(\$?[A-Za-z]{1,3}\$?\d{1,5}|[A-Za-z_][A-Za-z0-9_]*)/.exec(src.slice(i));
        if (!idm) return false;
        var tok = idm[0];
        var nextPos = i + tok.length;
        while (nextPos < n && /\s/.test(src.charAt(nextPos))) nextPos++;
        if (src.charAt(nextPos) === '(') {
          if (!ALLOWED_FUNCS[tok.toUpperCase()]) return false;
        } else {
          var rc = parseRef(tok);
          if (rc) {
            if (rc.r < 0 || rc.r >= MAX_ROWS || rc.c < 0 || rc.c >= MAX_COLS) return false;
          } else {
            var up = tok.toUpperCase();
            if (up !== 'TRUE' && up !== 'FALSE') return false;
          }
        }
        i += tok.length;
        continue;
      }
      if ('+-*/^(),;:<>='.indexOf(ch) >= 0) { i++; continue; }
      return false;
    }
    return true;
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
    var rows = [];
    var maxR = -1, maxC = -1, truncated = false;
    return {
      set: function (r, c, val) {
        if (r < 0 || c < 0) return;
        var s = sanitizeCell(val);
        if (s === '') return;
        if (r >= MAX_ROWS || c >= MAX_COLS) { truncated = true; return; }
        if (!rows[r]) rows[r] = [];
        rows[r][c] = s;
        if (r > maxR) maxR = r;
        if (c > maxC) maxC = c;
      },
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
        return { name: name || '', rows: rCount, cols: cCount, data: data, truncated: truncated };
      },
      hasTruncated: function () { return truncated; }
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

  function parseStyles(xml) {
    var customFmts = {};
    var xfKinds = [];
    if (!xml) return xfKinds;
    var inCellXfs = false;
    scanXml(xml, {
      onOpen: function (tag, attrs, selfClosing) {
        if (tag === 'numFmt') {
          var fid = parseInt(attrs.numFmtId, 10);
          if (isFinite(fid) && attrs.formatCode != null) customFmts[fid] = attrs.formatCode;
          return;
        }
        if (tag === 'cellXfs') { inCellXfs = !selfClosing; return; }
        if (inCellXfs && tag === 'xf') {
          var nf = parseInt(attrs.numFmtId, 10);
          xfKinds.push(isFinite(nf) ? dateKindFor(nf, customFmts) : '');
        }
      },
      onClose: function (tag) {
        if (tag === 'cellXfs') inCellXfs = false;
      }
    });
    return xfKinds;
  }

  function parseWorksheetXml(xml, sharedStrings, xfKinds, date1904, name) {
    var grid = createGridCollector();
    var sharedMasters = {};
    var inSheetData = false;
    var curRow = -1, curCol = -1;
    var cell = null;

    function finalizeCell(c) {
      if (!c) return;
      var cached = '';
      var hasCached = false;
      if (c.t === 's') {
        var idx = parseInt(c.v.trim(), 10);
        if (isFinite(idx) && idx >= 0 && idx < sharedStrings.length) {
          cached = sanitizeCell(sharedStrings[idx]);
          hasCached = cached !== '';
        }
      } else if (c.t === 'inlineStr') {
        cached = sanitizeCell(unescapeOoxml(c.isText));
        hasCached = cached !== '';
      } else if (c.t === 'str') {
        cached = sanitizeCell(unescapeOoxml(c.v));
        hasCached = cached !== '';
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
          if (isSupportedFormula(fExpr, c.fType)) {
            grid.set(c.r, c.c, '=' + fExpr.replace(/^=/, ''));
            return;
          }
          if (hasCached) {
            grid.set(c.r, c.c, cached);
            return;
          }
          grid.set(c.r, c.c, '=' + fExpr.replace(/^=/, ''));
          return;
        }
      }
      if (hasCached) grid.set(c.r, c.c, cached);
    }

    scanXml(xml, {
      onOpen: function (tag, attrs, selfClosing) {
        if (tag === 'sheetData') { inSheetData = !selfClosing; return; }
        if (!inSheetData) return;
        if (tag === 'row') {
          var rn = attrs.r !== undefined ? parseInt(attrs.r, 10) : NaN;
          curRow = isFinite(rn) && rn > 0 ? rn - 1 : curRow + 1;
          curCol = -1;
          return;
        }
        if (tag === 'c') {
          var r = curRow >= 0 ? curRow : 0, col = curCol + 1;
          if (attrs.r) {
            var rc = parseRef(attrs.r);
            if (rc) { r = rc.r; col = rc.c; }
          }
          curCol = col;
          cell = {
            r: r, c: col,
            t: attrs.t || '',
            s: attrs.s !== undefined ? parseInt(attrs.s, 10) : -1,
            v: '', f: '', hasF: false, fType: '', si: '',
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
    return { sheet: grid.finish(name), truncated: grid.hasTruncated() };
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
        var sheetDefs = [];
        if (wbXml) {
          scanXml(wbXml, {
            onOpen: function (tag, attrs) {
              if (tag === 'workbookPr') {
                var d = attrs.date1904;
                if (d === '1' || d === 'true') date1904 = true;
              } else if (tag === 'sheet') {
                if (attrs.state === 'veryHidden') return;
                var rid = getAttr(attrs, 'id') || attrs.id || '';
                var rel = rid && wbRels[rid];
                if (rel && rel.type && /\/(chartsheet|dialogsheet|macrosheet)$/i.test(rel.type)) return;
                var target = rel && rel.target ? resolveZipPath(wbPath, rel.target) : '';
                if (target && lookup.get(target)) {
                  sheetDefs.push({ name: attrs.name || '', path: target });
                }
              }
            }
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
        Object.keys(wbRels).forEach(function (id) {
          var r = wbRels[id];
          if (!r.target) return;
          if (/\/sharedStrings$/i.test(r.type)) ssPath = resolveZipPath(wbPath, r.target);
          else if (/\/styles$/i.test(r.type)) stPath = resolveZipPath(wbPath, r.target);
        });

        return Promise.all([
          readZipText(bytes, lookup, ssPath),
          readZipText(bytes, lookup, stPath)
        ]).then(function (meta) {
          var sharedStrings = parseSharedStrings(meta[0]);
          var xfKinds = parseStyles(meta[1]);
          var sheets = [];
          var anyTruncated = false;
          var seq = Promise.resolve();
          sheetDefs.forEach(function (def) {
            seq = seq.then(function () {
              return readZipText(bytes, lookup, def.path).then(function (wsXml) {
                if (!wsXml) return;
                var parsed = parseWorksheetXml(wsXml, sharedStrings, xfKinds, date1904, def.name);
                if (parsed.truncated) anyTruncated = true;
                if (parsed.sheet) sheets.push(parsed.sheet);
              });
            });
          });
          return seq.then(function () {
            if (!sheets.length) throw new Error('sheet-empty');
            return { sheets: sheets, truncated: anyTruncated };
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

  function parseBiff8(wb) {
    var codepage = 1252;
    var date1904 = false;
    var customFmts = {};
    var xfFmtIds = [];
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

      if (id === 0x002F) throw new Error('encrypted');
      if (id === 0x000A) break; /* конец Globals */
      if (id === 0x0042 && len >= 2) { codepage = u16(rec, 0); }
      else if (id === 0x0022 && len >= 2) { date1904 = u16(rec, 0) === 1; }
      else if (id === 0x041E && len >= 5) {
        var fmtIdx = u16(rec, 0);
        customFmts[fmtIdx] = decodeBiffStr(rec, 2, 2, codepage);
      } else if (id === 0x00E0 && len >= 4) {
        xfFmtIds.push(u16(rec, 2));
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
    var xfKinds = xfFmtIds.map(function (fid) { return dateKindFor(fid, customFmts); });
    var sst = readSst(sstChunks, codepage);

    function formatNum(val, xf) {
      var dk = (xf >= 0 && xf < xfKinds.length) ? xfKinds[xf] : '';
      return dk ? formatExcelSerial(val, dk, date1904) : cleanNumber(val);
    }

    var sheets = [];
    var anyTruncated = false;

    boundsheets.forEach(function (bs) {
      if (bs.offset + 4 > wb.length) return;
      var grid = createGridCollector();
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

        if (rid === 0x0207 && pendingFormula) {
          grid.set(pendingFormula.r, pendingFormula.c, decodeBiffStr(rdata, 0, 2, codepage));
          pendingFormula = null;
          continue;
        }
        if (rid !== 0x04BC) pendingFormula = null;

        if (rid === 0x00FD && rlen >= 10) {
          var sIdx = u32(rdata, 6);
          if (sIdx < sst.length) grid.set(u16(rdata, 0), u16(rdata, 2), sst[sIdx]);
        } else if ((rid === 0x0204 || rid === 0x00D6) && rlen >= 9) {
          grid.set(u16(rdata, 0), u16(rdata, 2), decodeBiffStr(rdata, 6, 2, codepage));
        } else if (rid === 0x0203 && rlen >= 14) {
          grid.set(u16(rdata, 0), u16(rdata, 2), formatNum(f64(rdata, 6), u16(rdata, 4)));
        } else if (rid === 0x027E && rlen >= 10) {
          grid.set(u16(rdata, 0), u16(rdata, 2), formatNum(decodeRk(i32(rdata, 6)), u16(rdata, 4)));
        } else if (rid === 0x00BD && rlen >= 12) {
          var mr = u16(rdata, 0), cFirst = u16(rdata, 2), cLast = u16(rdata, rlen - 2);
          for (var mc = cFirst; mc <= cLast; mc++) {
            var mo = 4 + (mc - cFirst) * 6;
            if (mo + 6 > rlen - 2) break;
            grid.set(mr, mc, formatNum(decodeRk(i32(rdata, mo + 2)), u16(rdata, mo)));
          }
        } else if (rid === 0x0205 && rlen >= 8) {
          var bval = rdata[6], isErr = rdata[7];
          grid.set(u16(rdata, 0), u16(rdata, 2), isErr ? (ERR_CODES[bval] || '#VALUE!') : (bval ? 'TRUE' : 'FALSE'));
        } else if (rid === 0x0006 && rlen >= 14) {
          var fr = u16(rdata, 0), fc = u16(rdata, 2), fxf = u16(rdata, 4);
          if (rdata[12] === 0xFF && rdata[13] === 0xFF) {
            if (rdata[6] === 0) pendingFormula = { r: fr, c: fc };
            else if (rdata[6] === 1) grid.set(fr, fc, rdata[8] ? 'TRUE' : 'FALSE');
            else if (rdata[6] === 2) grid.set(fr, fc, ERR_CODES[rdata[8]] || '#VALUE!');
          } else {
            grid.set(fr, fc, formatNum(f64(rdata, 6), fxf));
          }
        }
      }
      if (grid.hasTruncated()) anyTruncated = true;
      var sh = grid.finish(bs.name);
      if (sh) sheets.push(sh);
    });

    if (!sheets.length) throw new Error('sheet-empty');
    return { sheets: sheets, truncated: anyTruncated };
  }

  /* ==================== SpreadsheetML 2003 XML и HTML-таблица (.xls) ==================== */
  function parseSpreadsheetMl(text) {
    var sheets = [], anyTruncated = false;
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
          if (grid.hasTruncated()) anyTruncated = true;
          var sh = grid.finish(wsName);
          if (sh) sheets.push(sh);
          grid = null;
        }
      }
    });
    if (!sheets.length) throw new Error('sheet-empty');
    return { sheets: sheets, truncated: anyTruncated };
  }

  function parseHtmlTable(text) {
    var sheets = [], anyTruncated = false;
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
          var span = spanM ? Math.min(MAX_COLS, Math.max(1, parseInt(spanM[1] || spanM[2] || spanM[3], 10))) : 1;
          grid.set(r, c, val);
          c += span;
        }
        r++;
      }
      if (grid.hasTruncated()) anyTruncated = true;
      var sh = grid.finish(idx === 1 ? '' : 'Sheet' + idx);
      if (sh) sheets.push(sh);
    }
    if (!sheets.length) throw new Error('sheet-empty');
    return { sheets: sheets, truncated: anyTruncated };
  }

  function parseOle(bytes) {
    var cfb = parseCfb(bytes);
    if (cfb.byName.encryptioninfo || cfb.byName.encryptedpackage) {
      throw new Error('encrypted');
    }
    var wbEntry = cfb.byName.workbook;
    if (!wbEntry) {
      if (cfb.byName.book) throw new Error('xls-old');
      throw new Error('no-sheets');
    }
    var wb = cfb.readStream(wbEntry);
    return parseBiff8(wb);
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
    return { sheets: [sh], truncated: grid.hasTruncated() };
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
      return { title: title, rows: sh.rows, cols: sh.cols, data: sh.data };
    });
  }

  function parseBuffer(buf, fileName, mime) {
    var bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (!bytes.length) return Promise.reject(new Error('empty'));
    var kind = detectKind(bytes, fileName, mime);
    if (!kind) return Promise.reject(new Error('unsupported'));
    var p;
    if (kind === 'xlsx') p = parseXlsx(bytes);
    else if (kind === 'ole') p = Promise.resolve().then(function () { return parseOle(bytes); });
    else if (kind === 'xls') p = parseXls(bytes);
    else p = Promise.resolve().then(function () { return parseCsv(bytes, kind); });
    return p.then(function (res) {
      return {
        sheets: assignTitles(res.sheets, fileName),
        truncated: !!res.truncated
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

  function parseFile(file) {
    if (!file) return Promise.reject(new Error('read'));
    return readBuffer(file).then(function (buf) {
      return parseBuffer(buf, file.name, file.type);
    }, function (e) {
      if (e && /^(unsupported|empty|encrypted|bad-zip|no-sheets|unpack-failed|sheet-empty|xls-old|read)$/.test(e.message)) throw e;
      throw new Error('read');
    });
  }

  function errorText(code) {
    switch (code) {
      case 'unsupported': return 'Неподдерживаемый формат файла';
      case 'empty': return 'Файл пуст';
      case 'encrypted': return 'Файл защищён паролем';
      case 'bad-zip': return 'Не удалось разобрать файл Excel';
      case 'no-sheets': return 'В файле нет листов Excel';
      case 'unpack-failed': return 'Не удалось распаковать файл Excel';
      case 'sheet-empty': return 'В таблице нет данных';
      case 'xls-old': return 'Формат Excel 95 (.xls) не поддерживается — сохраните файл как .xlsx';
      default: return 'Не удалось прочитать файл';
    }
  }

  function importFiles(files) {
    var list = Array.prototype.slice.call(files || []);
    var created = [], errors = [], truncated = false;
    var seq = Promise.resolve();
    list.forEach(function (file) {
      seq = seq.then(function () {
        return parseFile(file).then(function (res) {
          if (res.truncated) truncated = true;
          if (!global.App || !global.App.store) return;
          res.sheets.forEach(function (sh) {
            created.push(global.App.store.createSheet({
              title: sh.title,
              rows: sh.rows,
              cols: sh.cols,
              data: sh.data
            }));
          });
        }, function (e) {
          errors.push({ name: (file && file.name) || '', code: (e && e.message) || 'read' });
        });
      });
    });
    return seq.then(function () {
      return { sheets: created, truncated: truncated, errors: errors };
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
    MAX_ROWS: MAX_ROWS,
    MAX_COLS: MAX_COLS
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
