/* NoteClean UI — noteimport.js: импорт заметок из TXT / Markdown / DOCX
 *
 * Каждый выбранный файл превращается в одну заметку: первая непустая строка
 * (до 120 символов) становится заголовком, остальное — текстом. Если первая
 * строка длиннее, заголовок берётся из имени файла, а текст сохраняется
 * целиком. DOCX распаковывается встроенным ZIP-читателем (stored + deflate:
 * DecompressionStream('deflate-raw'), иначе чистый JS inflate) и разбирается
 * word/document.xml: абзацы w:p → строки, w:t → текст, w:tab → \t, w:br → \n.
 * Сеть не используется, ничего не отправляется наружу. */
(function (global) {
  'use strict';
  var NC = global.NC;
  var App = global.App;

  /* ==================== inflate (RFC 1951) ==================== */
  var LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
    35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  var LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
    3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  var DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
    257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  var DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
    7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

  function jsInflateRaw(data) {
    var pos = 0, bitBuf = 0, bitCnt = 0;
    function bits(n) {
      while (bitCnt < n) {
        if (pos >= data.length) throw new Error('deflate: unexpected end');
        bitBuf |= data[pos++] << bitCnt;
        bitCnt += 8;
      }
      var v = bitBuf & ((1 << n) - 1);
      bitBuf >>>= n;
      bitCnt -= n;
      return v;
    }
    function build(lens) {
      var max = 0, i, b;
      for (i = 0; i < lens.length; i++) if (lens[i] > max) max = lens[i];
      var count = new Array(max + 1);
      for (b = 0; b <= max; b++) count[b] = 0;
      for (i = 0; i < lens.length; i++) if (lens[i]) count[lens[i]]++;
      var next = new Array(max + 1);
      var code = 0;
      for (b = 1; b <= max; b++) { code = (code + count[b - 1]) << 1; next[b] = code; }
      var map = {};
      for (i = 0; i < lens.length; i++) {
        var l = lens[i];
        if (!l) continue;
        map[(l << 16) | next[l]++] = i;
      }
      return { map: map, max: max };
    }
    function decode(h) {
      var code = 0;
      for (var l = 1; l <= h.max; l++) {
        code = (code << 1) | bits(1);
        var v = h.map[(l << 16) | code];
        if (v !== undefined) return v;
      }
      throw new Error('deflate: bad code');
    }
    var fixedLit = null, fixedDist = null;
    function fixed() {
      if (fixedLit) return;
      var ll = [], i;
      for (i = 0; i < 144; i++) ll.push(8);
      for (i = 144; i < 256; i++) ll.push(9);
      for (i = 256; i < 280; i++) ll.push(7);
      for (i = 280; i < 288; i++) ll.push(8);
      var dl = [];
      for (i = 0; i < 32; i++) dl.push(5);
      fixedLit = build(ll);
      fixedDist = build(dl);
    }
    var MAX_INFLATE_BYTES = 64 * 1024 * 1024;
    var out = [];
    function block(lit, dist) {
      for (;;) {
        var sym = decode(lit);
        if (sym < 256) {
          if (out.length >= MAX_INFLATE_BYTES) throw new Error('deflate: output too large');
          out.push(sym);
          continue;
        }
        if (sym === 256) return;
        sym -= 257;
        if (sym >= LEN_BASE.length) throw new Error('deflate: bad length');
        var len = LEN_BASE[sym] + bits(LEN_EXTRA[sym]);
        var ds = decode(dist);
        if (ds >= DIST_BASE.length) throw new Error('deflate: bad distance');
        var d = DIST_BASE[ds] + bits(DIST_EXTRA[ds]);
        var start = out.length - d;
        if (start < 0) throw new Error('deflate: bad back-reference');
        if (out.length + len > MAX_INFLATE_BYTES) throw new Error('deflate: output too large');
        for (var k = 0; k < len; k++) out.push(out[start + k]);
      }
    }
    var last;
    do {
      last = bits(1);
      var type = bits(2);
      if (type === 0) {
        bitBuf = 0; bitCnt = 0; /* выравнивание на границу байта */
        if (pos + 4 > data.length) throw new Error('deflate: stored header');
        var slen = data[pos] | (data[pos + 1] << 8);
        pos += 4;
        if (pos + slen > data.length) throw new Error('deflate: stored data');
        if (out.length + slen > MAX_INFLATE_BYTES) throw new Error('deflate: output too large');
        for (var i = 0; i < slen; i++) out.push(data[pos++]);
      } else if (type === 1) {
        fixed();
        block(fixedLit, fixedDist);
      } else if (type === 2) {
        var hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
        var order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
        var clens = [];
        var j;
        for (j = 0; j < 19; j++) clens.push(0);
        for (j = 0; j < hclen; j++) clens[order[j]] = bits(3);
        var clh = build(clens);
        var lens = [];
        while (lens.length < hlit + hdist) {
          var s = decode(clh);
          if (s < 16) lens.push(s);
          else if (s === 16) {
            if (!lens.length) throw new Error('deflate: repeat without previous');
            var prev = lens[lens.length - 1], rep = 3 + bits(2);
            while (rep--) lens.push(prev);
          } else if (s === 17) {
            var r17 = 3 + bits(3);
            while (r17--) lens.push(0);
          } else {
            var r18 = 11 + bits(7);
            while (r18--) lens.push(0);
          }
        }
        block(build(lens.slice(0, hlit)), build(lens.slice(hlit)));
      } else {
        throw new Error('deflate: bad block type');
      }
    } while (!last);
    return new Uint8Array(out);
  }

  function inflateRaw(bytes) {
    if (typeof global.DecompressionStream === 'function' && typeof global.Blob === 'function') {
      try {
        var ds = new global.DecompressionStream('deflate-raw');
        var stream = new global.Blob([bytes]).stream().pipeThrough(ds);
        return new global.Response(stream).arrayBuffer().then(function (buf) { return new Uint8Array(buf); });
      } catch (e) { /* fallback на чистый JS */ }
    }
    try { return Promise.resolve(jsInflateRaw(bytes)); }
    catch (e) { return Promise.reject(e); }
  }

  /* ==================== ZIP ==================== */
  function u16(b, o) { return b[o] | (b[o + 1] << 8); }
  function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

  function u64(b, o) {
    return u32(b, o) + u32(b, o + 4) * 4294967296;
  }

  function normZipPath(name) {
    return String(name || '').replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '');
  }

  function findEocd(b) {
    var min = Math.max(0, b.length - 22 - 65535);
    for (var i = b.length - 22; i >= min; i--) {
      if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 0x05 && b[i + 3] === 0x06) return i;
    }
    return -1;
  }

  function zipEntries(b) {
    var e = findEocd(b);
    if (e < 0) throw new Error('bad zip');
    var count = u16(b, e + 10);
    var cdOff = u32(b, e + 16);
    if (count === 0xFFFF || cdOff === 0xFFFFFFFF) {
      var loc = e - 20;
      if (loc >= 0 && u32(b, loc) === 0x07064b50) {
        var z64Off = u64(b, loc + 8);
        if (z64Off + 56 <= b.length && u32(b, z64Off) === 0x06064b50) {
          count = u64(b, z64Off + 32);
          cdOff = u64(b, z64Off + 48);
        }
      }
    }
    var entries = {};
    var p = cdOff, i;
    for (i = 0; i < count; i++) {
      if (p + 46 > b.length || u32(b, p) !== 0x02014b50) break;
      var method = u16(b, p + 10);
      var compSize = u32(b, p + 20);
      var uncompSize = u32(b, p + 24);
      var nameLen = u16(b, p + 28);
      var extraLen = u16(b, p + 30);
      var commentLen = u16(b, p + 32);
      var localOff = u32(b, p + 42);
      if (p + 46 + nameLen + extraLen > b.length) break;
      var nameBytes = b.subarray(p + 46, p + 46 + nameLen);
      var name = '';
      try { name = new global.TextDecoder('utf-8').decode(nameBytes); } catch (err) { name = String.fromCharCode.apply(null, nameBytes); }
      name = normZipPath(name);
      if (uncompSize === 0xFFFFFFFF || compSize === 0xFFFFFFFF || localOff === 0xFFFFFFFF) {
        var ep = p + 46 + nameLen;
        var eEnd = ep + extraLen;
        while (ep + 4 <= eEnd) {
          var eid = u16(b, ep);
          var esz = u16(b, ep + 2);
          var ed = ep + 4;
          if (ed + esz > eEnd) break;
          if (eid === 0x0001) {
            var zp = ed;
            if (uncompSize === 0xFFFFFFFF && zp + 8 <= ed + esz) { uncompSize = u64(b, zp); zp += 8; }
            if (compSize === 0xFFFFFFFF && zp + 8 <= ed + esz) { compSize = u64(b, zp); zp += 8; }
            if (localOff === 0xFFFFFFFF && zp + 8 <= ed + esz) { localOff = u64(b, zp); zp += 8; }
            break;
          }
          ep = ed + esz;
        }
      }
      entries[name] = { method: method, compSize: compSize, localOff: localOff };
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  function zipRead(b, ent) {
    var lo = ent.localOff;
    if (lo + 30 > b.length || u32(b, lo) !== 0x04034b50) throw new Error('bad zip local header');
    var nl = u16(b, lo + 26), el = u16(b, lo + 28);
    var start = lo + 30 + nl + el;
    if (start + ent.compSize > b.length) throw new Error('bad zip data');
    var raw = b.subarray(start, start + ent.compSize);
    if (ent.method === 0) return Promise.resolve(raw);
    if (ent.method === 8) return inflateRaw(raw).catch(function () { throw new Error('inflate'); });
    return Promise.reject(new Error('unsupported zip method'));
  }

  /* ==================== DOCX → текст ==================== */
  function decodeXmlEntities(s) {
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

  function docxXmlToText(xml) {
    var paras = xml.match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p\s*>/g) || [];
    var lines = [];
    paras.forEach(function (p) {
      /* служебные свойства абзаца/символа выкидываем (там тоже бывают w:tab) */
      p = p.replace(/<w:pPr(?:\s[^>]*)?>[\s\S]*?<\/w:pPr\s*>/g, '')
           .replace(/<w:rPr(?:\s[^>]*)?>[\s\S]*?<\/w:rPr\s*>/g, '')
           .replace(/<w:(?:delText|instrText)(?:\s[^>]*)?>[\s\S]*?<\/w:(?:delText|instrText)\s*>/g, '');
      var out = '';
      var re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t\s*>|<w:tab(?:\s[^>]*)?\/?>|<w:(?:br|cr)(?:\s[^>]*)?\/?>/g;
      var m;
      while ((m = re.exec(p))) {
        if (m[1] !== undefined) out += decodeXmlEntities(m[1]);
        else if (m[0].indexOf('<w:tab') === 0) out += '\t';
        else out += '\n';
      }
      lines.push(out);
    });
    var text = lines.join('\n');
    /* таблицы и пустые абзацы: убираем длинные серии пустых строк */
    text = text.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').replace(/\n+$/, '').replace(/^\n+/, '');
    return text;
  }

  function parseDocx(buffer) {
    var bytes = new Uint8Array(buffer);
    var entries;
    try { entries = zipEntries(bytes); }
    catch (e) { return Promise.reject(new Error('bad-zip')); }
    var key = null;
    Object.keys(entries).forEach(function (n) {
      if (!key && /^word\/document\d*\.xml$/i.test(n)) key = n;
    });
    if (!key) return Promise.reject(new Error('no-document'));
    return zipRead(bytes, entries[key]).then(function (xmlBytes) {
      var xml;
      try { xml = new global.TextDecoder('utf-8').decode(xmlBytes); } catch (e) { xml = ''; }
      var text = docxXmlToText(xml);
      if (!text.replace(/\s+/g, '')) throw new Error('docx-empty');
      return text;
    }, function () { throw new Error('unpack-failed'); });
  }

  /* ==================== TXT → текст ==================== */
  function decodeText(buffer) {
    var b = new Uint8Array(buffer);
    if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) {
      return new global.TextDecoder('utf-16le').decode(b);
    }
    if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) {
      return new global.TextDecoder('utf-16be').decode(b);
    }
    try {
      return new global.TextDecoder('utf-8', { fatal: true }).decode(b);
    } catch (e) {
      /* старые русские .txt в Windows-1251 */
      try { return new global.TextDecoder('windows-1251').decode(b); }
      catch (e2) { return new global.TextDecoder('utf-8').decode(b); }
    }
  }

  /* ==================== общее ==================== */
  function splitTitle(text, fileName) {
    var clean = String(text || '').replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
    var lines = clean.split('\n');
    var i = 0;
    while (i < lines.length && !lines[i].trim()) i++;
    var first = i < lines.length ? lines[i].trim() : '';
    var base = String(fileName || '').replace(/\.[^.]+$/, '').trim() || 'Импорт';
    if (first && first.length <= 120) {
      var rest = lines.slice(i + 1).join('\n').replace(/^\n+/, '').replace(/\s+$/, '');
      return { title: first, body: rest };
    }
    return { title: base, body: lines.slice(i).join('\n').replace(/\s+$/, '') };
  }

  function fileKind(file) {
    var name = String(file.name || '');
    var ext = (name.match(/\.([^.]+)$/) || ['', ''])[1].toLowerCase();
    if (ext === 'docx') return 'docx';
    if (ext === 'txt' || ext === 'text' || ext === 'md' || ext === 'markdown' || ext === 'log') return 'txt';
    var mime = String(file.type || '');
    if (/wordprocessingml/.test(mime)) return 'docx';
    if (/^text\//.test(mime)) return 'txt';
    return '';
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

  /* Читает один файл и возвращает {title, body}. Ошибки — с кодом:
   * unsupported | empty | bad-zip | no-document | unpack-failed | docx-empty | read */
  function parseFile(file) {
    var kind = fileKind(file);
    if (!kind) return Promise.reject(new Error('unsupported'));
    return readBuffer(file).then(function (buf) {
      if (!buf || !buf.byteLength) throw new Error('empty');
      if (kind === 'docx') {
        return parseDocx(buf).then(function (text) { return splitTitle(text, file.name); });
      }
      var text = decodeText(buf);
      if (!String(text).replace(/\s+/g, '')) throw new Error('empty');
      return splitTitle(text, file.name);
    }, function (e) {
      if (e && /^(unsupported|empty|bad-zip|no-document|unpack-failed|docx-empty|read)$/.test(e.message)) throw e;
      throw new Error('read');
    });
  }

  function errorText(code) {
    switch (code) {
      case 'unsupported': return 'Неподдерживаемый формат файла';
      case 'empty': return 'Файл пуст';
      case 'no-document': return 'Файл не похож на DOCX (нет word/document.xml)';
      case 'unpack-failed': return 'Не удалось распаковать DOCX';
      case 'docx-empty': return 'В DOCX нет текста';
      case 'bad-zip': return 'Не удалось разобрать DOCX';
      default: return 'Не удалось прочитать текст файла';
    }
  }

  /* Импорт списка файлов в хранилище. Возвращает {notes, errors}. */
  function importFiles(files, opts) {
    opts = opts || {};
    var list = Array.prototype.slice.call(files || []);
    var created = [], errors = [];
    var seq = Promise.resolve();
    list.forEach(function (file) {
      seq = seq.then(function () {
        return parseFile(file).then(function (res) {
          if (!App.store) return;
          var note = App.store.createNote({
            title: res.title,
            body: res.body,
            folder: opts.folder || '',
            tags: []
          });
          created.push(note);
        }, function (e) {
          errors.push({ name: file && file.name || '', code: e && e.message || 'read' });
        });
      });
    });
    return seq.then(function () { return { notes: created, errors: errors }; });
  }

  NC.noteImport = {
    parseFile: parseFile,
    importFiles: importFiles,
    errorText: errorText,
    jsInflateRaw: jsInflateRaw,
    inflateRaw: inflateRaw,
    zipEntries: zipEntries,
    zipRead: zipRead,
    decodeXmlEntities: decodeXmlEntities,
    docxXmlToText: docxXmlToText,
    decodeText: decodeText
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
