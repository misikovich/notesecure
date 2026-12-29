/* NoteClean UI — md.js
 * Минималистичный Markdown → HTML. Экранирование HTML обязательно
 * (текст заметок — недоверенные данные, инъекции не должны пройти). */
(function (global) {
  'use strict';
  var NC = global.NC;
  var md = (NC.md = {});

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function inline(s) {
    s = esc(s);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<u>$1</u>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/==([^=]+)==/g, '<mark>$1</mark>');
    /* изображения: только локальные data-URL и вложения
     * заметки (nc-att:…) — внешние ссылки не грузим принципиально,
     * чтобы приложение никогда не ходило в сеть */
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, function (m, alt, src) {
      var url = null;
      if (/^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,[A-Za-z0-9+/=]+$/.test(src)) {
        url = src;
      } else {
        var mm = /^nc-att:([A-Za-z0-9]+)$/.exec(src);
        if (mm && curAtts) {
          var a = curAtts[mm[1]];
          if (a && a.d && /^image\//.test(a.m || '')) {
            url = 'data:' + a.m + ';base64,' + a.d;
          }
        }
      }
      if (!url) return alt; /* неизвестный источник — оставляем подпись */
      return '<img src="' + url + '" alt="' + alt + '">';
    });
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (m, t, u) {
      /* только безопасные схемы; локальное приложение — ссылки http(s)/mailto/якорь.
       * u уже экранирован выше (s = esc(s)) — повторно esc() не применяем,
       * иначе & в адресе превращается в &amp; и ссылка открывается с мусором */
      if (/^(https?:|mailto:|#)/i.test(u)) {
        return '<a href="' + u + '" rel="noreferrer noopener">' + t + '</a>';
      }
      return t + ' <span class="muted">(' + u + ')</span>';
    });
    return s;
  }

  /* вложения текущей заметки: id → { n, m, d } */
  var curAtts = null;
  md.render = function (src, atts) {
    curAtts = atts && typeof atts === 'object' ? atts : null;
    src = String(src || '');
    var lines = src.split(/\r?\n/);
    var out = [];
    var i = 0, para = [];

    function flushPara() {
      if (para.length) {
        out.push('<p>' + para.map(inline).join('<br>') + '</p>');
        para = [];
      }
    }

    while (i < lines.length) {
      var line = lines[i];

      /* блок кода */
      if (/^```/.test(line)) {
        flushPara();
        var lang = line.slice(3).trim();
        var buf = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) { buf.push(lines[i]); i++; }
        i++;
        out.push('<pre' + (lang ? ' data-lang="' + esc(lang) + '"' : '') + '><code>' +
          esc(buf.join('\n')) + '</code></pre>');
        continue;
      }

      /* заголовки */
      var h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        flushPara();
        var lvl = h[1].length;
        out.push('<h' + lvl + '>' + inline(h[2]) + '</h' + lvl + '>');
        i++; continue;
      }

      /* горизонтальная линия */
      if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        flushPara(); out.push('<hr>'); i++; continue;
      }

      /* цитата */
      if (/^>\s?/.test(line)) {
        flushPara();
        var q = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          q.push(lines[i].replace(/^>\s?/, '')); i++;
        }
        out.push('<blockquote>' + q.map(inline).join('<br>') + '</blockquote>');
        continue;
      }

      /* список */
      var li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (li) {
        flushPara();
        var ordered = /^\d/.test(li[2]);
        /* нумерация начинается с числа первого пункта: «3. …» → <ol start="3"> */
        var start = ordered ? parseInt(li[2], 10) : 1;
        var items = [];
        var baseIndent = li[1].length;
        /* пункт того же списка: тот же вид (маркированный/нумерованный) и
         * отступ не меньше отступа первого пункта */
        var listItem = function (l) {
          var mm = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(l);
          if (!mm || mm[1].length < baseIndent) return null;
          if (/^\d/.test(mm[2]) !== ordered) return null;
          return mm;
        };
        while (i < lines.length) {
          var m = listItem(lines[i]);
          if (!m) {
            /* пустые строки между пунктами — «рыхлый» список: нумерация
             * продолжается, если дальше снова пункт того же вида; иначе
             * список заканчивается (следующий начнётся со своего номера) */
            if (lines[i].trim() === '') {
              var j = i;
              while (j < lines.length && lines[j].trim() === '') j++;
              if (j < lines.length && listItem(lines[j])) { i = j; continue; }
            }
            break;
          }
          /* пункт-задача: «- [ ] …» / «- [x] …» */
          var task = /^\[([ xX])\]\s+(.*)$/.exec(m[3]);
          if (task) {
            var done = task[1] !== ' ';
            items.push('<li class="task' + (done ? ' done' : '') + '"><span class="tick" aria-hidden="true"></span>' +
              '<span class="sr">' + (done ? '[x] ' : '[ ] ') + '</span>' + inline(task[2]) + '</li>');
          } else items.push('<li>' + inline(m[3]) + '</li>');
          i++;
        }
        out.push(ordered
          ? '<ol' + (start !== 1 ? ' start="' + start + '"' : '') + '>' + items.join('') + '</ol>'
          : '<ul>' + items.join('') + '</ul>');
        continue;
      }

      /* таблица (простая) */
      if (/\|/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
        flushPara();
        function cells(l) { return l.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(function (c) { return c.trim(); }); }
        var head = cells(line);
        i += 2;
        var rows = [];
        while (i < lines.length && /\|/.test(lines[i])) { rows.push(cells(lines[i])); i++; }
        var html = '<table><thead><tr>' + head.map(function (c) { return '<th>' + inline(c) + '</th>'; }).join('') + '</tr></thead><tbody>';
        rows.forEach(function (r) {
          html += '<tr>' + r.map(function (c) { return '<td>' + inline(c) + '</td>'; }).join('') + '</tr>';
        });
        html += '</tbody></table>';
        out.push(html);
        continue;
      }

      if (line.trim() === '') { flushPara(); i++; continue; }
      para.push(line);
      i++;
    }
    flushPara();
    return out.join('\n');
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
