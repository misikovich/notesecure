/* NoteClean UI — sheetexport.js: таблицы → книга Excel (.xlsx)
 *
 * Полностью локально, без зависимостей и DOM. В файл попадают числа, текст,
 * даты, логические значения, формулы вместе с посчитанным результатом,
 * числовые форматы, оформление, размеры и объединённые ячейки. Формула,
 * которую Excel не прочитает (опечатка, неизвестная функция), пишется
 * текстом: иначе Excel предложил бы «восстановить» всю книгу. */
(function (global) {
  'use strict';
  var NC = global.NC || (global.NC = {});
  var MAX_TEXT = 32767, MAX_FORMULA = 8192;
  var NS = 'http://schemas.openxmlformats.org/';
  var MAIN = NS + 'spreadsheetml/2006/main', REL = NS + 'officeDocument/2006/relationships', PKG = NS + 'package/2006/';
  var HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

  function esc(s) {
    return String(s).replace(/_x([0-9A-Fa-f]{4})_/g, '_x005F_x$1_')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function textNode(tag, s) { return '<' + tag + ' xml:space="preserve">' + esc(s) + '</' + tag + '>'; }

  /* имена листов Excel: до 31 знака, без []:*?/\, уникальные без учёта регистра */
  function sheetNames(sheets) {
    var used = {};
    return sheets.map(function (s) {
      var base = String((s.xl && s.xl.name) || s.title || '').replace(/[\x00-\x1F[\]:*?\/\\]/g, ' ').replace(/\s+/g, ' ')
        .replace(/^[' ]+|[' ]+$/g, '').slice(0, 31).replace(/[' ]+$/, '') || 'Таблица';
      if (base.toLowerCase() === 'history') base += '_';
      var name = base, n = 2;
      while (used[name.toLowerCase()]) { var tail = ' (' + n++ + ')'; name = base.slice(0, 31 - tail.length) + tail; }
      used[name.toLowerCase()] = 1;
      return name;
    });
  }

  /* ---------- styles.xml ---------- */
  var BUILTIN_ID = {};
  Object.keys(NC.numfmt.BUILTIN).forEach(function (id) { BUILTIN_ID[NC.numfmt.BUILTIN[id]] = Number(id); });
  /* ISO-дата показывается в Excel системным «кратким форматом даты» */
  BUILTIN_ID['yyyy-mm-dd'] = 14;
  BUILTIN_ID['yyyy-mm-dd hh:mm'] = 22;

  function styleBook() {
    var lists = { font: [], fill: [], border: [], fmt: [], xf: [] }, maps = { font: {}, fill: {}, border: {}, fmt: {}, xf: {} };
    function add(kind, xml) {
      if (maps[kind][xml] === undefined) maps[kind][xml] = lists[kind].push(xml) - 1;
      return maps[kind][xml];
    }
    function rgb(c) { return 'rgb="FF' + c.slice(1).toUpperCase() + '"'; }
    function xf(st, nf) {
      st = st || {};
      var id = 0;
      if (nf && !/^general$/i.test(nf)) id = BUILTIN_ID[nf] !== undefined ? BUILTIN_ID[nf] : 164 + add('fmt', nf);
      var font = add('font', '<font>' + (st.b ? '<b/>' : '') + (st.i ? '<i/>' : '') + (st.st ? '<strike/>' : '') + (st.u ? '<u/>' : '') +
        '<sz val="' + (st.fs ? Math.round(st.fs * 0.75 * 4) / 4 : 11) + '"/>' +
        (st.c ? '<color ' + rgb(st.c) + '/>' : '<color theme="1"/>') + '<name val="Calibri"/><family val="2"/></font>');
      var fill = st.bg ? add('fill', '<fill><patternFill patternType="solid"><fgColor ' + rgb(st.bg) + '/><bgColor indexed="64"/></patternFill></fill>') : 0;
      var border = 0;
      if (st.bd) {
        var side = function (name, i) {
          var w = ['', 'thin', 'medium', 'thick'][Number(st.bd.charAt(i))];
          return w ? '<' + name + ' style="' + w + '"><color auto="1"/></' + name + '>' : '<' + name + '/>';
        };
        border = add('border', '<border>' + side('left', 3) + side('right', 1) + side('top', 0) + side('bottom', 2) + '<diagonal/></border>');
      }
      var al = (st.al ? ' horizontal="' + st.al + '"' : '') + (st.va ? ' vertical="' + st.va + '"' : '') + (st.wr ? ' wrapText="1"' : '');
      return add('xf', '<xf numFmtId="' + id + '" fontId="' + font + '" fillId="' + fill + '" borderId="' + border + '" xfId="0"' +
        (id ? ' applyNumberFormat="1"' : '') + (font ? ' applyFont="1"' : '') + (fill ? ' applyFill="1"' : '') + (border ? ' applyBorder="1"' : '') +
        (al ? ' applyAlignment="1"><alignment' + al + '/></xf>' : '/>'));
    }
    add('fill', '<fill><patternFill patternType="none"/></fill>');
    add('fill', '<fill><patternFill patternType="gray125"/></fill>');
    add('border', '<border><left/><right/><top/><bottom/><diagonal/></border>');
    xf(null, '');
    function group(tag, arr) { return '<' + tag + ' count="' + arr.length + '">' + arr.join('') + '</' + tag + '>'; }
    return {
      xf: xf,
      xml: function () {
        return HEAD + '<styleSheet xmlns="' + MAIN + '">' +
          (lists.fmt.length ? group('numFmts', lists.fmt.map(function (c, i) { return '<numFmt numFmtId="' + (164 + i) + '" formatCode="' + esc(c) + '"/>'; })) : '') +
          group('fonts', lists.font) + group('fills', lists.fill) + group('borders', lists.border) +
          '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
          group('cellXfs', lists.xf) +
          '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
      }
    };
  }

  /* Число ли это для Excel: «007», «+7999…» и номера длиннее 15 цифр
   * (карты, счета) Excel исказил бы — такие значения остаются текстом. */
  function losesDigits(raw) {
    var t = raw.trim();
    if (!/^[-+]?[\d.]+$/.test(t)) return false;
    return t.charAt(0) === '+' || /^-?0\d/.test(t) || t.replace(/\D/g, '').replace(/^0+/, '').length > 15;
  }

  /* sheets — записи таблиц; opts.resolve(имя, лист) — поиск листа по ссылке
   * (как в сетке), opts.lang. → Uint8Array */
  function build(sheets, opts) {
    opts = opts || {};
    if (!sheets.length) throw new Error('empty');
    var N = NC.numfmt, FX = NC.formula, XErr = N.XErr;
    var names = sheetNames(sheets), styles = styleBook(), strings = [], strMap = new Map(), strCount = 0;
    var resolve = opts.resolve || function () { return null; };
    var calc = FX.evaluator({ resolve: resolve, lang: opts.lang });

    function sst(s) {
      strCount++;
      if (!strMap.has(s)) strMap.set(s, strings.push(s) - 1);
      return strMap.get(s);
    }
    function tooBig(sheet, where) {
      var e = new Error('xlsx-limit');
      e.sheet = sheet.title || ''; e.where = where;
      return e;
    }
    /* формула для файла или null, если Excel её не примет */
    function fileFormula(raw, s) {
      var info = FX.inspect(raw);
      if (!info.ok) return null;
      var map = {};
      for (var i = 0; i < info.sheets.length; i++) {
        var ix = sheets.indexOf(resolve(info.sheets[i], s));
        if (ix < 0) return '';
        map[info.sheets[i]] = names[ix];
      }
      var text = FX.print(info.ast, { file: true, rename: function (n) {
        /* имя листа в формуле могло отличаться регистром */
        return map[n] !== undefined ? map[n] : names[sheets.indexOf(resolve(n, s))];
      } });
      return text.length > MAX_FORMULA ? '' : { text: text, array: info.array };
    }

    function sheetXml(s) {
      if (s.rows > FX.MAX_ROWS || s.cols > FX.MAX_COLS) throw tooBig(s, s.rows + ' × ' + s.cols);
      var out = [HEAD, '<worksheet xmlns="' + MAIN + '"><dimension ref="A1:' + FX.colName(s.cols - 1) + s.rows + '"/>',
        '<sheetFormatPr defaultRowHeight="15"/><cols>'], c, r;
      for (c = 0; c < s.cols; c++) {
        var px = s.colWidths ? (s.colWidths[c] || 64) : 96;
        out.push('<col min="' + (c + 1) + '" max="' + (c + 1) + '" width="' + Math.round((Math.max(px, 6) - 5) / 7 * 100) / 100 + '" customWidth="1"/>');
      }
      out.push('</cols><sheetData>');
      for (r = 0; r < s.rows; r++) {
        var row = (s.data && s.data[r]) || [], cells = [], hpx = s.rowHeights && s.rowHeights[r];
        for (c = 0; c < s.cols; c++) {
          var raw = row[c] == null ? '' : String(row[c]);
          var ix = s.cellStyles ? s.cellStyles[r + ',' + c] : undefined;
          var st = ix != null && s.styles ? s.styles[ix] : null;
          if (raw === '' && !st) continue;
          var ref = FX.colName(c) + (r + 1);
          if (raw.length > MAX_TEXT) throw tooBig(s, ref);
          cells.push(cellXml(s, r, c, ref, raw, st));
        }
        var ht = hpx && hpx !== 20 ? ' ht="' + hpx * 0.75 + '" customHeight="1"' : '';
        if (cells.length || ht) out.push('<row r="' + (r + 1) + '"' + ht + '>' + cells.join('') + '</row>');
      }
      out.push('</sheetData>');
      if (s.merges && s.merges.length) {
        out.push('<mergeCells count="' + s.merges.length + '">' + s.merges.map(function (m) {
          return '<mergeCell ref="' + FX.colName(m[1]) + (m[0] + 1) + ':' + FX.colName(m[3]) + (m[2] + 1) + '"/>';
        }).join('') + '</mergeCells>');
      }
      out.push('</worksheet>');
      return out.join('');
    }

    function cellXml(s, r, c, ref, raw, st) {
      var nf = (st && st.nf) || '';
      function cell(fmt, type, inner) {
        var id = styles.xf(st, fmt);
        return '<c r="' + ref + '"' + (id ? ' s="' + id + '"' : '') + (type ? ' t="' + type + '"' : '') + (inner ? '>' + inner + '</c>' : '/>');
      }
      function str(fmt, text) { return cell(fmt, 's', '<v>' + sst(text) + '</v>'); }
      if (raw === '') return cell(nf, '', '');
      if (nf === '@') return str('@', raw);
      if (calc.isFormula(s, r, c)) {
        var f = fileFormula(raw, s), v = calc.value(s, r, c), fmt = nf || calc.numFormat(s, r, c);
        if (f === null) return str('@', raw);
        var tag = f ? '<f' + (f.array ? ' t="array" ref="' + ref + '"' : '') + '>' + esc(f.text) + '</f>' : '';
        if (v instanceof XErr) return v.code === '#CIRC!' ? (tag ? cell(fmt, '', tag) : str(nf, v.code)) : cell(fmt, 'e', tag + '<v>' + v.code + '</v>');
        if (typeof v === 'boolean') return cell(fmt, 'b', tag + '<v>' + (v ? 1 : 0) + '</v>');
        if (typeof v === 'number') return cell(fmt, '', tag + '<v>' + v + '</v>');
        return tag ? cell(fmt, 'str', tag + '<v>' + esc(v) + '</v>') : str(nf, v);
      }
      var lit = N.parseLiteral(raw);
      if (typeof lit.v === 'number') return losesDigits(raw) ? str('@', raw) : cell(nf || lit.nf, '', '<v>' + lit.v + '</v>');
      if (typeof lit.v === 'boolean') return cell(nf, 'b', '<v>' + (lit.v ? 1 : 0) + '</v>');
      if (lit.v instanceof XErr && lit.v.code !== '#CIRC!') return cell(nf, 'e', '<v>' + lit.v.code + '</v>');
      return str(nf, raw);
    }

    var files = [];
    function put(name, xml) { files.push({ name: name, data: NC.util.utf8(xml) }); }
    var sheetXmls = sheets.map(sheetXml);
    var CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
    put('[Content_Types].xml', HEAD + '<Types xmlns="' + PKG + 'content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="' + CT + 'sheet.main+xml"/>' +
      sheets.map(function (_, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="' + CT + 'worksheet+xml"/>'; }).join('') +
      '<Override PartName="/xl/styles.xml" ContentType="' + CT + 'styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="' + CT + 'sharedStrings+xml"/></Types>');
    put('_rels/.rels', HEAD + '<Relationships xmlns="' + PKG + 'relationships"><Relationship Id="rId1" Type="' + REL + '/officeDocument" Target="xl/workbook.xml"/></Relationships>');
    put('xl/workbook.xml', HEAD + '<workbook xmlns="' + MAIN + '" xmlns:r="' + REL + '"><sheets>' +
      names.map(function (n, i) { return '<sheet name="' + esc(n) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') +
      '</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>');
    put('xl/_rels/workbook.xml.rels', HEAD + '<Relationships xmlns="' + PKG + 'relationships">' +
      sheets.map(function (_, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="' + REL + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') +
      '<Relationship Id="rId' + (sheets.length + 1) + '" Type="' + REL + '/styles" Target="styles.xml"/>' +
      '<Relationship Id="rId' + (sheets.length + 2) + '" Type="' + REL + '/sharedStrings" Target="sharedStrings.xml"/></Relationships>');
    sheetXmls.forEach(function (x, i) { put('xl/worksheets/sheet' + (i + 1) + '.xml', x); });
    put('xl/styles.xml', styles.xml());
    put('xl/sharedStrings.xml', HEAD + '<sst xmlns="' + MAIN + '" count="' + strCount + '" uniqueCount="' + strings.length + '">' +
      strings.map(function (s) { return '<si>' + textNode('t', s) + '</si>'; }).join('') + '</sst>');
    return NC.zipStore(files);
  }

  /* к выбранным таблицам добавить те, на которые ссылаются их формулы */
  function withReferenced(sheets, resolve) {
    var out = sheets.slice();
    for (var i = 0; i < out.length; i++) {
      (out[i].data || []).forEach(function (row) {
        (row || []).forEach(function (v) {
          if (!NC.formula.isFormula(v) || v.indexOf('!') < 0) return;
          NC.formula.inspect(v).sheets.forEach(function (n) {
            var s = resolve(n, out[i]);
            if (s && out.indexOf(s) < 0) out.push(s);
          });
        });
      });
    }
    return out;
  }

  NC.sheetExport = {
    build: build, withReferenced: withReferenced,
    MIME: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
