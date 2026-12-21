/* NoteClean UI — graph.js
 * Паутина на canvas в стиле OSINT Framework:
 *  — вид «Дерево» (по умолчанию): колоночный иерархический расклад от корня
 *    слева вправо, полые кружки-узлы, подписи слева от кружка, плавные
 *    дуги-безье, ⊕-сворачивание веток, поиск подсвечивает совпадения;
 *  — вид «Карта»: свободное force-directed расположение (как раньше).
 * Общее: зум-кнопки, поиск с выпадающими результатами, контекстное меню
 * (правый клик), перетаскивание (в виде «Карта»), выбор, инспектор,
 * режим «соединить», BFS-путь. */
(function (global) {
  'use strict';
  var NC = global.NC;
  var App = global.App;
  var $ = App.$;

  var KIND_NAMES = {
    person: 'Персона', place: 'Место', event: 'Событие',
    document: 'Документ', note: 'Заметка', other: 'Прочее'
  };

  var cv, ctx, dpr = 1;
  var FONT = '"Plex Sans", "Segoe UI", system-ui, sans-serif';
  var cam = { x: 0, y: 0, scale: 1 };
  var nodes = [], edges = [];   /*рабочие копии с физикой */
  var byId = {};
  var selected = null;          /* id узла */
  var linkFrom = null;          /* id: режим «соединить» */
  var pathMode = false;         /* ждём второй узел для поиска пути */
  var pathEdges = new Set();    /* id рёбер на найденном пути */
  var dragNode = null, panning = false, lastX = 0, lastY = 0, moved = false;
  var pendingSelect = null;     /* id: клик по узлу в виде «Дерево» */
  var hover = null;
  var raf = null, needTick = true;
  var searchQ = '';
  var layoutMode = 'tree';      /* 'tree' — как в OSINT Framework, 'free' — карта */
  var collapsed = new Set();
  var activeWeb = 'main';       /* текущая паутина (независимый граф) */
  var webSig = '';              /* подпись списка паутин для перерисовки select */

  /* ============ данные ============ */
  function load() {
    if (!App.store) return;
    ensureActiveWeb();
    var ns = App.store.listNodes(activeWeb);
    var es = App.store.listEdges(activeWeb);
    var old = {};
    nodes.forEach(function (n) { old[n.id] = n; });
    byId = {};
    nodes = ns.map(function (n) {
      var p = old[n.id];
      var x, y;
      if (p) { x = p.x; y = p.y; }            /* физика между перерисовками */
      else if (n.x || n.y) { x = n.x; y = n.y; } /* сохранённые координаты */
      else { x = null; y = null; }             /* новые — разместить ниже */
      var node = { id: n.id, label: n.label, kind: n.kind, color: n.color, x: x, y: y, vx: 0, vy: 0, ref: n };
      byId[n.id] = node;
      return node;
    });
    edges = es.map(function (e) {
      return { id: e.id, from: e.from, to: e.to, rel: e.rel, ref: e };
    }).filter(function (e) { return byId[e.from] && byId[e.to]; });
    /* размещение узлов без координат — детерминированно (по id), чтобы
     * расположение не «прыгало» при каждой перерисовке */
    var unplaced = nodes.filter(function (n) { return n.x === null; });
    if (unplaced.length) {
      var R = 120 + nodes.length * 14;
      unplaced.forEach(function (n, i) {
        var h = 0, s = n.id;
        for (var k = 0; k < s.length; k++) h = (h * 31 + s.charCodeAt(k)) >>> 0;
        var a = (i / unplaced.length) * Math.PI * 2 + (h % 360) * Math.PI / 180;
        n.x = Math.cos(a) * R;
        n.y = Math.sin(a) * R;
      });
    }
    needTick = true;
    if (layoutMode === 'tree') layoutTree();
  }

  /* ============ расклад «Дерево» (в стиле OSINT Framework) ============
   * Колонки по глубине: корень слева, дети справа. По вертикали листья
   * идут шагом ROW, родитель центрируется между детьми. Ширина колонки —
   * по самой длинной подписи уровня, чтобы подписи не наезжали. */
  var TREE_R = 5.5;      /* радиус кружка узла */
  var TREE_ROW = 27;     /* шаг строк */
  var TREE_GAP = 40;     /* мин. зазор между колонками (под дугу) */

  function labelW(n) {
    if (!ctx) return (n.label || '').length * 7;
    ctx.font = '12px ' + FONT;
    return ctx.measureText(n.label || '').width;
  }

  /* ============ паутины (несколько независимых графов) ============ */
  function ensureActiveWeb() {
    var ws = App.store.listWebs();
    if (!ws.some(function (w) { return w.id === activeWeb; })) activeWeb = ws[0].id;
    return activeWeb;
  }

  function renderWebSelect() {
    var sel = $('g-web');
    if (!sel || !App.store) return;
    var ws = App.store.listWebs();
    ensureActiveWeb();
    var sig = ws.map(function (w) { return w.id + '\u0001' + w.name; }).join('\u0002');
    if (sig !== webSig) {
      webSig = sig;
      sel.innerHTML = '';
      ws.forEach(function (w) {
        var o = document.createElement('option');
        o.value = w.id;
        o.textContent = w.name;
        if (w.name !== 'Основная' && w.name !== 'Паутина') o.setAttribute('data-nc-notr', '');
        sel.appendChild(o);
      });
    }
    sel.value = activeWeb;
  }

  function switchWeb(id) {
    if (!id || (id === activeWeb && App.store.listWebs().some(function (w) { return w.id === id; }))) {
      renderWebSelect();
      return;
    }
    if (!App.store.listWebs().some(function (w) { return w.id === id; })) return;
    activeWeb = id;
    selected = null; linkFrom = null; pathMode = false; pathEdges.clear();
    collapsed.clear(); searchQ = '';
    $('g-mode').textContent = '';
    var si = $('graph-search'); if (si) si.value = '';
    var res = $('g-results'); if (res) { res.innerHTML = ''; res.classList.add('hidden'); }
    $('g-inspector').classList.add('hidden');
    App.store.set('graphActiveWeb', activeWeb);
    App.save();
    renderWebSelect();
    load();
    fit();
  }

  function promptNewWeb() {
    var body = document.createElement('div');
    body.innerHTML =
      '<label>Название паутины<input id="gw-name" maxlength="60" placeholder="Например: Проект X"></label>' +
      '<p class="muted small">У каждой паутины свои узлы и связи — они не смешиваются. Заметки общие для профиля.</p>';
    App.modal({
      title: 'Новая паутина',
      body: body,
      actions: [
        { label: 'Отмена' },
        {
          label: 'Создать', primary: true, onClick: function (api) {
            var el = body.querySelector('#gw-name');
            var name = (el.value || '').trim();
            if (!name) { el.focus(); return false; }
            var w = App.store.addWeb(name);
            App.save(true);
            api.close();
            switchWeb(w.id);
            App.toast('Создана паутина «' + name + '»', 'ok');
          }
        }
      ]
    });
    setTimeout(function () { var el = document.getElementById('gw-name'); if (el) el.focus(); }, 30);
  }

  function promptRenameWeb() {
    var ws = App.store.listWebs();
    var cur = ws.filter(function (w) { return w.id === activeWeb; })[0] || ws[0];
    if (!cur) return;
    var body = document.createElement('div');
    body.innerHTML = '<label>Название паутины<input id="gw-rename" maxlength="60"></label>';
    body.querySelector('#gw-rename').value = cur.name;
    App.modal({
      title: 'Переименовать паутину',
      body: body,
      actions: [
        { label: 'Отмена' },
        {
          label: 'Сохранить', primary: true, onClick: function () {
            var el = body.querySelector('#gw-rename');
            var name = (el.value || '').trim();
            if (!name) { el.focus(); return false; }
            App.store.renameWeb(activeWeb, name);
            App.save(true);
            renderWebSelect();
            App.toast('Паутина переименована', 'ok');
          }
        }
      ]
    });
    setTimeout(function () { var el = document.getElementById('gw-rename'); if (el) { el.focus(); el.select(); } }, 30);
  }

  function promptDeleteWeb() {
    var ws = App.store.listWebs();
    if (ws.length <= 1) { App.toast('Нельзя удалить единственную паутину', 'err'); return; }
    var cur = ws.filter(function (w) { return w.id === activeWeb; })[0] || ws[0];
    if (!cur) return;
    App.confirm('Удалить паутину «' + cur.name + '»?',
      'Все её узлы и связи будут удалены. Заметки не затрагиваются.', true).then(function (ok) {
      if (!ok) return;
      App.store.deleteWeb(activeWeb);
      var left = App.store.listWebs();
      activeWeb = left[0].id;
      App.store.set('graphActiveWeb', activeWeb);
      App.save(true);
      renderWebSelect();
      selected = null; linkFrom = null; pathMode = false; pathEdges.clear();
      $('g-inspector').classList.add('hidden');
      load(); fit();
      App.toast('Паутина удалена', 'ok');
    });
  }

  function layoutTree() {
    if (!ctx || !nodes.length) return;
    /* дети по направлению ребра from → to */
    var kids = {};
    edges.forEach(function (e) { (kids[e.from] = kids[e.from] || []).push(e.to); });
    var hasIn = {};
    edges.forEach(function (e) { hasIn[e.to] = 1; });

    var pos = {};          /* id → {d, y} */
    var hidden = {};       /* id → внутри свёрнутой ветки */
    var maxW = {};         /* глубина → макс. ширина подписи */
    var row = 0;
    var guard = 0;

    /* пометить всё поддерево скрытым (для свёрнутых веток) */
    function markHidden(id) {
      hidden[id] = 1;
      (kids[id] || []).forEach(markHidden);
    }

    function walk(id, depth, chain) {
      if (pos[id] || chain[id] || guard > 5000) return null;
      chain[id] = 1;
      guard++;
      var n = byId[id];
      if (!n) return null;
      var ys = [];
      if (collapsed.has(id)) {
        (kids[id] || []).forEach(markHidden);
      } else {
        (kids[id] || []).forEach(function (cid) {
          var y = walk(cid, depth + 1, chain);
          if (y !== null) ys.push(y);
        });
      }
      var y;
      if (ys.length) y = (ys[0] + ys[ys.length - 1]) / 2;
      else { y = row; row += TREE_ROW; }
      pos[id] = { d: depth, y: y };
      var w = labelW(n);
      if (w > (maxW[depth] || 0)) maxW[depth] = w;
      return y;
    }

    /* корни: узлы без входящих рёбер; недостижимые/петли — отдельным лесом */
    nodes.forEach(function (n) { if (!hasIn[n.id]) walk(n.id, 0, {}); });
    nodes.forEach(function (n) { if (!pos[n.id] && !hidden[n.id]) walk(n.id, 0, {}); });

    /* позиции по колонкам */
    var colX = [0];
    var maxDepth = 0;
    Object.keys(pos).forEach(function (id) {
      if (pos[id].d > maxDepth) maxDepth = pos[id].d;
    });
    for (var d = 1; d <= maxDepth; d++) {
      colX[d] = colX[d - 1] + TREE_R * 2 + TREE_GAP + (maxW[d] || 60);
    }
    nodes.forEach(function (n) {
      var p = pos[n.id];
      if (!p) { n._hidden = true; return; }   /* внутри свёрнутой ветки */
      n._hidden = false;
      n.x = colX[p.d] || 0;
      n.y = p.y;
      n._d = p.d;
    });
  }

  function toggleCollapse(id) {
    if (collapsed.has(id)) collapsed.delete(id);
    else collapsed.add(id);
    layoutTree();
    draw();
  }

  /* есть ли у узла ветка (для ⊕) */
  function hasKids(id) {
    for (var i = 0; i < edges.length; i++) if (edges[i].from === id) return true;
    return false;
  }

  /* ============ физика ============ */
  function tick() {
    var i, j, a, b;
    var nCount = nodes.length;
    /* отталкивание */
    for (i = 0; i < nCount; i++) {
      a = nodes[i];
      for (j = i + 1; j < nCount; j++) {
        b = nodes[j];
        var dx = b.x - a.x, dy = b.y - a.y;
        var d2 = dx * dx + dy * dy || 1;
        if (d2 > 160000) continue;
        var f = 2400 / d2;
        var d = Math.sqrt(d2);
        var fx = (dx / d) * f, fy = (dy / d) * f;
        a.vx -= fx; a.vy -= fy; b.vx += fx; b.vy += fy;
      }
    }
    /* пружины рёбер */
    edges.forEach(function (e) {
      var na = byId[e.from], nb = byId[e.to];
      if (!na || !nb) return;
      var dx = nb.x - na.x, dy = nb.y - na.y;
      var d = Math.sqrt(dx * dx + dy * dy) || 1;
      var target = 130;
      var f = (d - target) * 0.015;
      var fx = (dx / d) * f, fy = (dy / d) * f;
      na.vx += fx; na.vy += fy; nb.vx -= fx; nb.vy -= fy;
    });
    /* гравитация + интегрирование */
    for (i = 0; i < nCount; i++) {
      a = nodes[i];
      a.vx -= a.x * 0.002; a.vy -= a.y * 0.002;
      a.vx *= 0.85; a.vy *= 0.85;
      if (a === dragNode) { a.vx = 0; a.vy = 0; continue; }
      a.x += a.vx; a.y += a.vy;
    }
  }

  function loop() {
    raf = null;
    if (needTick && layoutMode !== 'tree') {
      for (var k = 0; k < 3; k++) tick();
      needTick = false;
    }
    draw();
    if (document.getElementById('view-graph').classList.contains('hidden')) return;
    raf = requestAnimationFrame(loop);
  }

  function kick() { needTick = true; if (!raf) raf = requestAnimationFrame(loop); }

  /* ============ отрисовка ============ */
  function resize() {
    var r = cv.getBoundingClientRect();
    dpr = global.devicePixelRatio || 1;
    cv.width = Math.max(1, Math.round(r.width * dpr));
    cv.height = Math.max(1, Math.round(r.height * dpr));
  }

  function toWorld(px, py) {
    return { x: (px - cam.x) / cam.scale, y: (py - cam.y) / cam.scale };
  }

  /* радиус узла в мировых координатах (единый для отрисовки и hit-test) */
  function nodeR(n) {
    return 11 + Math.min(9, degree(n.id) * 1.4);
  }

  /* Палитра из CSS: фон, нити, подписи, акцент (выделение и найденный путь)
   * и цвет каждого типа узла. Перечитывается при смене темы/платформы. */
  var P = null, Pkey = null;
  var KINDS = ['person', 'place', 'event', 'document', 'note', 'other'];
  function readPalette() {
    var b = document.body;
    var key = (b && (b.className + '|' + (b.getAttribute('data-theme') || '') +
      '|' + (b.getAttribute('data-design') || ''))) +
      '|' + (global.matchMedia && global.matchMedia('(prefers-color-scheme: light)').matches);
    if (P && key === Pkey) return;
    Pkey = key;
    var cs = getComputedStyle(b);
    function v(name, def) { return (cs.getPropertyValue(name) || '').trim() || def; }
    P = {
      bg: v('--graph-bg', '#111216'),
      line: v('--graph-line', '#3b3e47'),
      label: v('--graph-label', '#c9c7c1'),
      muted: v('--muted', '#84868e'),
      fg: v('--fg', '#ece9e2'),
      accent: v('--accent', '#f26b4f'),
      plate: v('--graph-bg', '#111216'),
      kind: {}
    };
    KINDS.forEach(function (k) { P.kind[k] = v('--kind-' + k, P.muted); });
  }
  function kindColor(n) { return P.kind[n.kind] || P.kind.other; }
  function alpha(hex, a) {
    var m = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!m) return hex;
    var x = parseInt(m[1], 16);
    return 'rgba(' + (x >> 16 & 255) + ',' + (x >> 8 & 255) + ',' + (x & 255) + ',' + a + ')';
  }

  function draw() {
    if (!ctx) return;
    var w = cv.width / dpr, h = cv.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    readPalette();
    var empty = $('g-empty');
    if (empty) empty.classList.toggle('hidden', nodes.length > 0);
    var legend = document.querySelector('.graph-legend');
    if (legend) legend.classList.toggle('hidden', !nodes.length);
    ctx.fillStyle = P.bg;
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.translate(cam.x, cam.y);
    ctx.scale(cam.scale, cam.scale);
    var inv = 1 / cam.scale;
    var q = searchQ.trim().toLowerCase();
    if (layoutMode === 'tree') drawTree(inv, q);
    else drawFree(inv, q, w);
    ctx.restore();
  }

  /* ---- вид «Дерево»: колонки, дуги-безье, подписи слева, ⊕ ---- */
  function drawTree(inv, q) {
    /* рёбра: безье от правого края родителя к левому краю ребёнка */
    edges.forEach(function (e) {
      var a = byId[e.from], b = byId[e.to];
      if (!a || !b || a._hidden || b._hidden) return;
      if (collapsed.has(e.from)) return;
      var onPath = pathEdges.has(e.id);
      var dim = q && !((a.label || '').toLowerCase().indexOf(q) >= 0 ||
                       (b.label || '').toLowerCase().indexOf(q) >= 0);
      var x1 = a.x + TREE_R, y1 = a.y;
      var x2 = b.x - TREE_R, y2 = b.y;
      var dx = Math.max(24, (x2 - x1) * 0.55);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.bezierCurveTo(x1 + dx, y1, x2 - dx, y2, x2, y2);
      ctx.lineWidth = (onPath ? 2.4 : 1.2) * inv;
      ctx.globalAlpha = dim ? 0.15 : 1;
      ctx.strokeStyle = onPath ? P.accent : P.line;
      ctx.stroke();
      ctx.globalAlpha = 1;
      /* подпись связи — только у выделенного/найденного пути (как в референсе
       * в обычном состоянии нет подписей на нитях) */
      var hot = onPath || selected === e.from || selected === e.to;
      if (e.rel && hot) {
        var mx = (x1 + 3 * (x1 + dx) + 3 * (x2 - dx) + x2) / 8;
        var my = (y1 + 3 * y1 + 3 * y2 + y2) / 8;
        ctx.font = (10.5 * inv) + 'px ' + FONT;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        var tw = ctx.measureText(e.rel).width;
        ctx.fillStyle = P.plate;
        ctx.fillRect(mx - tw / 2 - 3 * inv, my - 7 * inv, tw + 6 * inv, 13 * inv);
        ctx.fillStyle = onPath ? P.accent : P.muted;
        ctx.fillText(e.rel, mx, my);
      }
    });

    /* узлы: полые кружки, подпись слева (как в OSINT Framework) */
    nodes.forEach(function (n) {
      if (n._hidden) return;
      var isSel = selected === n.id, isLink = linkFrom === n.id;
      var isHover = hover === n.id;
      var matched = q && (n.label || '').toLowerCase().indexOf(q) >= 0;
      var dim = q && !matched;

      /* кольцо выделения */
      if (isSel || isLink || matched) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, TREE_R + 4.5 * inv, 0, Math.PI * 2);
        ctx.fillStyle = isSel || isLink ? alpha(P.accent, 0.22) : alpha(P.fg, 0.10);
        ctx.fill();
      }
      ctx.globalAlpha = dim ? 0.22 : 1;
      /* тело: тёмная заливка + тонкое нейтральное кольцо (единый вид,
       * цвет появляется только у выделенного/наведённого) */
      ctx.beginPath();
      ctx.arc(n.x, n.y, TREE_R, 0, Math.PI * 2);
      ctx.fillStyle = kindColor(n);
      ctx.fill();
      if (isSel || isLink || isHover) {
        ctx.lineWidth = 2 * inv;
        ctx.strokeStyle = isSel || isLink ? P.accent : P.fg;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      /* подпись слева от кружка */
      if (cam.scale > 0.3 || isSel || isHover || matched) {
        ctx.font = (isSel || isHover ? '600 ' : '') + '12px ' + FONT;
        ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
        var lx = n.x - TREE_R - 7 * inv;
        ctx.fillStyle = dim ? alpha(P.muted, 0.5) : isSel || isHover || matched ? P.fg : P.label;
        ctx.fillText(n.label || '', lx, n.y);
      }

      /* ⊕ / ⊖ — свернуть/развернуть ветку */
      if (hasKids(n.id)) {
        var tx = n.x + TREE_R + 10 * inv, ty = n.y;
        var tr = 4.6 * inv;
        ctx.beginPath();
        ctx.arc(tx, ty, tr, 0, Math.PI * 2);
        ctx.fillStyle = P.bg;
        ctx.fill();
        ctx.lineWidth = 1.3 * inv;
        ctx.strokeStyle = isHover || isSel ? P.fg : P.muted;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(tx - tr * 0.55, ty); ctx.lineTo(tx + tr * 0.55, ty);
        if (!collapsed.has(n.id)) { ctx.moveTo(tx, ty - tr * 0.55); ctx.lineTo(tx, ty + tr * 0.55); }
        ctx.stroke();
      }
    });
  }

  /* ---- вид «Карта»: свободное расположение (force-directed) ---- */
  function drawFree(inv, q, w) {

    /* рёбра: плавные дуги с лёгким изгибом (как в OSINT Framework) */
    edges.forEach(function (e) {
      var a = byId[e.from], b = byId[e.to];
      if (!a || !b) return;
      var onPath = pathEdges.has(e.id);
      var dim = q && !((a.label || '').toLowerCase().indexOf(q) >= 0 ||
                       (b.label || '').toLowerCase().indexOf(q) >= 0);
      var dx = b.x - a.x, dy = b.y - a.y;
      var len = Math.sqrt(dx * dx + dy * dy) || 1;
      var bow = Math.min(len * 0.16, 70 * inv);
      var cx = (a.x + b.x) / 2 - dy / len * bow;
      var cy = (a.y + b.y) / 2 + dx / len * bow;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(cx, cy, b.x, b.y);
      var touch = selected && (e.from === selected || e.to === selected);
      ctx.lineWidth = (onPath ? 2.6 : touch ? 1.8 : 1.3) * inv;
      ctx.globalAlpha = dim ? 0.15 : 1;
      ctx.strokeStyle = onPath || touch ? P.accent : P.line;
      ctx.stroke();
      ctx.globalAlpha = 1;
      /* подпись связи — только у выделенного/найденного пути */
      var hot = onPath || selected === e.from || selected === e.to;
      if (e.rel && hot) {
        /* точка на кривой при t=0.5 */
        var mx = 0.25 * a.x + 0.5 * cx + 0.25 * b.x;
        var my = 0.25 * a.y + 0.5 * cy + 0.25 * b.y;
        ctx.font = (11 * inv) + 'px ' + FONT;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        var tw = ctx.measureText(e.rel).width;
        ctx.fillStyle = P.plate;
        ctx.fillRect(mx - tw / 2 - 3 * inv, my - 8 * inv, tw + 6 * inv, 14 * inv);
        ctx.fillStyle = onPath ? P.accent : P.muted;
        ctx.fillText(e.rel, mx, my);
      }
    });

    /* узлы: полые кружки с цветным кольцом и точкой типа */
    nodes.forEach(function (n) {
      var r = nodeR(n);
      var isSel = selected === n.id, isLink = linkFrom === n.id;
      var isHover = hover === n.id;
      var matched = q && (n.label || '').toLowerCase().indexOf(q) >= 0;
      var dim = q && !matched;

      /* выделение: внешнее кольцо */
      if (matched || isSel || isLink) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 6 * inv, 0, Math.PI * 2);
        ctx.fillStyle = isSel || isLink ? alpha(P.accent, 0.2) : alpha(P.fg, 0.10);
        ctx.fill();
      }
      ctx.globalAlpha = dim ? 0.25 : 1;
      /* тело: заливка цветом типа на фоне холста, кольцо и ядро того же цвета */
      var kc = kindColor(n);
      ctx.beginPath();
      ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
      ctx.fillStyle = P.bg;
      ctx.fill();
      ctx.fillStyle = alpha(kc, 0.16);
      ctx.fill();
      ctx.lineWidth = (isSel || isLink ? 2.4 : isHover ? 2 : 1.5) * inv;
      ctx.strokeStyle = isSel || isLink ? P.accent : kc;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(n.x, n.y, Math.max(2.5, r * 0.32), 0, Math.PI * 2);
      ctx.fillStyle = kc;
      ctx.fill();
      ctx.globalAlpha = 1;

      /* подпись справа от узла */
      if (cam.scale > 0.4 || isSel || isHover || matched) {
        var size = Math.max(10, 11.5 * Math.min(cam.scale, 1.4));
        ctx.font = (isSel || isHover ? '600 ' : '') + size + 'px ' + FONT;
        ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        var lx = n.x + r + 6 * inv;
        var ly = n.y;
        var label = n.label || '';
        var maxW = 190 * inv;
        if (ctx.measureText(label).width > maxW) {
          while (label.length > 3 && ctx.measureText(label + '…').width > maxW) label = label.slice(0, -1);
          label += '…';
        }
        var tw = ctx.measureText(label).width;
        if (lx + tw > (w - cam.x) / cam.scale) { ctx.textAlign = 'right'; lx = n.x - r - 6 * inv; }
        if (cam.scale < 0.85) {  /* подложка, чтобы читалось на любой плотности */
          ctx.fillStyle = alpha(P.bg, 0.8);
          var pad = 3 * inv;
          if (ctx.textAlign === 'left') ctx.fillRect(lx - pad, ly - 8 * inv, tw + pad * 2, 16 * inv);
          else ctx.fillRect(lx - tw - pad, ly - 8 * inv, tw + pad * 2, 16 * inv);
        }
        ctx.fillStyle = dim ? alpha(P.muted, 0.5) : isSel || isHover || matched ? P.fg : P.label;
        ctx.fillText(label, lx, ly);
      }
    });
  }

  function degree(id) {
    var d = 0;
    edges.forEach(function (e) { if (e.from === id || e.to === id) d++; });
    return d;
  }

  /* ============ попадания ============ */
  function pick(px, py) {
    var w = toWorld(px, py);
    var pad = layoutMode === 'tree'
      ? TREE_R + Math.max(5, 7 / cam.scale)
      : 0;
    for (var i = nodes.length - 1; i >= 0; i--) {
      var n = nodes[i];
      if (n._hidden) continue;
      var r = layoutMode === 'tree' ? pad : nodeR(n) + 6;
      var dx = w.x - n.x, dy = w.y - n.y;
      if (dx * dx + dy * dy <= r * r) return n;
    }
    return null;
  }

  /* попадание по ⊕-переключателю ветки (только вид «Дерево») */
  function pickToggle(px, py) {
    if (layoutMode !== 'tree') return null;
    var w = toWorld(px, py);
    var r = Math.max(7, 9 / cam.scale);
    for (var i = nodes.length - 1; i >= 0; i--) {
      var n = nodes[i];
      if (n._hidden || !hasKids(n.id)) continue;
      var dx = w.x - (n.x + TREE_R + 10 / cam.scale), dy = w.y - n.y;
      if (dx * dx + dy * dy <= r * r) return n;
    }
    return null;
  }

  /* ============ инспектор ============ */
  function openInspector(id) {
    selected = id;
    var n = App.store.getNode(id);
    if (!n) { closeInspector(); return; }
    $('g-inspector').classList.remove('hidden');
    $('gi-label').value = n.label || '';
    $('gi-kind').value = n.kind || 'other';
    $('gi-desc').value = n.desc || '';
    var pill = $('gi-pill');
    if (pill) pill.textContent = KIND_NAMES[n.kind] || 'Узел';
    renderNeighbors(id);
    draw();
    revealAboveSheet(byId[id]);
  }

  /* На телефоне инспектор — нижний лист поверх холста: сдвигаем камеру,
   * чтобы выбранный узел остался в видимой полосе над листом. */
  var revealRaf = 0;
  function revealAboveSheet(n) {
    var sheet = $('g-inspector');
    if (!n || !sheet || getComputedStyle(sheet).position !== 'fixed') return;
    var visible = cv.clientHeight - sheet.offsetHeight;
    if (visible < 80) return;
    var y = n.y * cam.scale + cam.y;
    var x = n.x * cam.scale + cam.x;
    var margin = 48;
    if (y > margin && y < visible - margin && x > margin && x < cv.clientWidth - margin) return;
    var fromX = cam.x, fromY = cam.y;
    var toX = x > margin && x < cv.clientWidth - margin ? fromX : cv.clientWidth / 2 - n.x * cam.scale;
    var toY = visible / 2 - n.y * cam.scale;
    cancelAnimationFrame(revealRaf);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { cam.x = toX; cam.y = toY; draw(); return; }
    var t0 = performance.now(), dur = 380;
    (function step(now) {
      var t = Math.min(1, (now - t0) / dur), k = 1 - Math.pow(1 - t, 3);
      cam.x = fromX + (toX - fromX) * k;
      cam.y = fromY + (toY - fromY) * k;
      draw();
      if (t < 1) revealRaf = requestAnimationFrame(step);
    })(t0);
  }

  function closeInspector() {
    selected = null; pathMode = false; pathEdges.clear();
    $('g-inspector').classList.add('hidden');
    $('g-mode').textContent = '';
    draw();
  }

  function renderNeighbors(id) {
    var box = $('gi-neighbors');
    box.innerHTML = '';
    var list = App.store.neighbors(id);
    if (!list.length) {
      box.innerHTML = '<span class="muted small">Связей нет</span>';
      return;
    }
    list.forEach(function (nb) {
      var node = App.store.getNode(nb.node);
      if (!node) return;
      var el = document.createElement('div');
      el.className = 'neighbor';
      var txt = document.createElement('span');
      txt.innerHTML = '<b></b><br><span class="rel"></span>';
      txt.children[0].textContent = node.label;
      txt.children[0].setAttribute('data-nc-notr', '');
      txt.children[1].textContent = (nb.dir === 'out' ? '→ ' : '← ') + (nb.edge.rel || '');
      txt.children[1].setAttribute('data-nc-notr', '');
      var go = document.createElement('button');
      go.innerHTML = '<svg class="btn-ico"><use href="#ico-arrow"/></svg>';
      go.className = 'icon-btn';
      go.title = 'Открыть узел';
      go.setAttribute('aria-label', 'Открыть узел');
      go.onclick = function () { openInspector(nb.node); };
      var del = document.createElement('button');
      del.innerHTML = '<svg class="btn-ico"><use href="#ico-close"/></svg>';
      del.title = 'Удалить связь';
      del.setAttribute('aria-label', 'Удалить связь');
      del.className = 'icon-btn danger';
      del.onclick = function () {
        App.store.deleteEdge(nb.edge.id);
        App.save(true);
        renderNeighbors(id);
        load(); draw();
      };
      el.appendChild(txt); el.appendChild(go); el.appendChild(del);
      box.appendChild(el);
    });
  }

  /* ============ события канваса ============ */
  function initCanvas() {
    cv = $('graph-canvas');
    ctx = cv.getContext('2d');
    resize();
    if (global.ResizeObserver) new ResizeObserver(function () { resize(); draw(); }).observe(cv);

    cv.addEventListener('pointerdown', function (e) {
      cv.setPointerCapture(e.pointerId);
      var rect = cv.getBoundingClientRect();
      var px = e.clientX - rect.left, py = e.clientY - rect.top;
      lastX = px; lastY = py; moved = false;
      var n = pick(px, py);
      if (layoutMode === 'tree') {
        /* ⊕-переключатель ветки важнее клика по узлу */
        var tg = pickToggle(px, py);
        if (tg) { toggleCollapse(tg.id); return; }
        if (n) {
          if (linkFrom && linkFrom !== n.id) { finishLink(n.id); return; }
          if (pathMode && pathMode !== n.id) { findPath(pathMode, n.id); return; }
          pendingSelect = n.id;
        }
        panning = true;   /* в дереве узлы не перетаскиваются — только панорама */
        return;
      }
      if (n) {
        /* режим соединения */
        if (linkFrom && linkFrom !== n.id) { finishLink(n.id); return; }
        if (pathMode && pathMode !== n.id) { findPath(pathMode, n.id); return; }
        dragNode = n;
      } else {
        panning = true;
      }
    });

    cv.addEventListener('pointermove', function (e) {
      var rect = cv.getBoundingClientRect();
      var px = e.clientX - rect.left, py = e.clientY - rect.top;
      var dx = px - lastX, dy = py - lastY;
      if (Math.abs(dx) + Math.abs(dy) > 2) moved = true;
      if (dragNode) {
        dragNode.x += dx / cam.scale;
        dragNode.y += dy / cam.scale;
        dragNode.vx = 0; dragNode.vy = 0;
        kick();
      } else if (panning) {
        cam.x += dx; cam.y += dy;
        draw();
      } else {
        var n = pick(px, py);
        var id = n ? n.id : null;
        if (id !== hover) { hover = id; cv.style.cursor = n ? 'pointer' : 'grab'; draw(); }
      }
      lastX = px; lastY = py;
    });

    cv.addEventListener('pointerup', function (e) {
      var rect = cv.getBoundingClientRect();
      var px = e.clientX - rect.left, py = e.clientY - rect.top;
      if (dragNode) {
        if (!moved) {
          if (linkFrom === dragNode.id) { linkFrom = null; $('g-mode').textContent = ''; draw(); }
          else if (pathMode === dragNode.id) { pathMode = null; $('g-mode').textContent = ''; draw(); }
          else openInspector(dragNode.id);
        } else {
          /* сохранить координаты */
          App.store.updateNode(dragNode.id, { x: Math.round(dragNode.x), y: Math.round(dragNode.y) });
          App.save();
        }
        dragNode = null;
      } else if (panning && !moved) {
        if (pendingSelect) {
          /* клик по узлу в виде «Дерево» */
          openInspector(pendingSelect);
        } else {
          /* клик по пустому месту */
          if (linkFrom) { linkFrom = null; $('g-mode').textContent = ''; }
          if (pathMode) { pathMode = null; $('g-mode').textContent = ''; }
          closeInspector();
        }
      }
      pendingSelect = null;
      panning = false;
    });

    cv.addEventListener('wheel', function (e) {
      e.preventDefault();
      var rect = cv.getBoundingClientRect();
      var px = e.clientX - rect.left, py = e.clientY - rect.top;
      var f = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      var ns = Math.min(3, Math.max(0.15, cam.scale * f));
      cam.x = px - (px - cam.x) * (ns / cam.scale);
      cam.y = py - (py - cam.y) * (ns / cam.scale);
      cam.scale = ns;
      draw();
    }, { passive: false });

    cv.addEventListener('dblclick', function (e) {
      var rect = cv.getBoundingClientRect();
      var px = e.clientX - rect.left, py = e.clientY - rect.top;
      if (layoutMode === 'tree' && (pick(px, py) || pickToggle(px, py))) return;
      var w = toWorld(px, py);
      promptNode(w.x, w.y);
    });

    /* контекстное меню: правый клик по узлу или по пустому месту */
    cv.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      var rect = cv.getBoundingClientRect();
      var px = e.clientX - rect.left, py = e.clientY - rect.top;
      showCtx(px, py, pick(px, py));
    });
  }

  function promptNode(x, y) {
    var body = document.createElement('div');
    body.innerHTML =
      '<label>Название <input id="pn-label"></label>' +
      '<label>Тип <select id="pn-kind">' +
      '<option value="person">Персона</option><option value="place">Место</option>' +
      '<option value="event">Событие</option><option value="document">Документ</option>' +
      '<option value="note">Заметка</option><option value="other" selected>Прочее</option>' +
      '</select></label>';
    App.modal({
      title: 'Новый узел',
      body: body,
      actions: [
        { label: 'Отмена' },
        {
          label: 'Создать', primary: true, onClick: function (m) {
            var label = m.el.querySelector('#pn-label').value.trim();
            if (!label) return false;
            var kind = m.el.querySelector('#pn-kind').value;
            var n = App.store.addNode({ label: label, kind: kind, x: Math.round(x), y: Math.round(y), web: activeWeb });
            App.save(true);
            load(); draw();
            openInspector(n.id);
          }
        }
      ]
    });
    setTimeout(function () { var el = document.getElementById('pn-label'); if (el) el.focus(); }, 30);
  }

  function finishLink(toId) {
    var from = linkFrom;
    linkFrom = null;
    $('g-mode').textContent = '';
    var body = document.createElement('div');
    body.innerHTML = '<label>Тип связи <input id="fl-rel" value="связан с"></label>';
    App.modal({
      title: 'Новая связь',
      body: body,
      actions: [
        { label: 'Отмена' },
        {
          label: 'Соединить', primary: true, onClick: function (m) {
            var rel = m.el.querySelector('#fl-rel').value.trim() || 'связан с';
            App.store.addNodeEdge(from, toId, rel, activeWeb);
            App.save(true);
            load(); draw();
            if (selected) renderNeighbors(selected);
          }
        }
      ]
    });
  }

  function findPath(a, b) {
    pathMode = false;
    $('g-mode').textContent = '';
    var p = App.store.findPath(a, b);
    pathEdges.clear();
    if (!p) {
      App.toast('Пути нет', 'err');
      draw();
      return;
    }
    p.forEach(function (step) { pathEdges.add(step.edge.id); });
    App.toast('Путь: ' + p.length + ' ' + plural(p.length, ['связь', 'связи', 'связей']), 'ok');
    draw();
  }

  function plural(n, forms) {
    var n10 = n % 10, n100 = n % 100;
    if (n10 === 1 && n100 !== 11) return forms[0];
    if (n10 >= 2 && n10 <= 4 && (n100 < 10 || n100 >= 20)) return forms[1];
    return forms[2];
  }

  function fit() {
    if (!nodes.length) { cam = { x: cv.clientWidth / 2, y: cv.clientHeight / 2, scale: 1 }; draw(); return; }
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    nodes.forEach(function (n) {
      minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x);
      minY = Math.min(minY, n.y); maxY = Math.max(maxY, n.y);
    });
    /* поля в экранных пикселях: по горизонтали хватает на самую длинную подпись */
    ctx.font = '12px ' + FONT;
    var lw = 0;
    nodes.forEach(function (n) { lw = Math.max(lw, ctx.measureText(n.label || '').width); });
    var cw = cv.clientWidth, ch = cv.clientHeight, padY = 64, scale = 1;
    for (var i = 0; i < 2; i++) {  /* подписи масштабируются вместе с холстом */
      var padX = Math.min(cw / 3, Math.max(64, lw * scale + 32));
      var sx = (cw - padX * 2) / Math.max(1, maxX - minX), sy = (ch - padY * 2) / Math.max(1, maxY - minY);
      scale = Math.min(1.5, Math.max(0.15, Math.min(sx, sy)));
    }
    cam.scale = scale;
    cam.x = cw / 2 - ((minX + maxX) / 2) * cam.scale;
    cam.y = ch / 2 - ((minY + maxY) / 2) * cam.scale;
    draw();
  }

  /* ============ контекстное меню ============ */
  function showCtx(px, py, node) {
    var menu = $('g-ctx');
    menu.innerHTML = '';
    var title = document.createElement('div');
    title.className = 'ctx-title';
    title.textContent = node ? node.label : 'Паутина';
    if (node) title.setAttribute('data-nc-notr', '');
    menu.appendChild(title);

    function mkItem(label, danger, fn) {
      var b = document.createElement('button');
      b.textContent = label;
      if (danger) b.className = 'danger';
      b.onclick = function () { hideCtx(); fn(); };
      menu.appendChild(b);
    }

    if (node) {
      mkItem('Открыть узел', false, function () { openInspector(node.id); });
      mkItem('Новая связь отсюда', false, function () {
        linkFrom = node.id;
        $('g-mode').textContent = 'Кликните второй узел для связи (Esc — отмена)';
        draw();
      });
      mkItem('Новый узел рядом', false, function () {
        promptNode(node.x + 120 + (Math.random() - 0.5) * 40, node.y + (Math.random() - 0.5) * 40);
      });
      mkItem('Удалить узел', true, function () {
        App.confirm('Удалить узел?', 'Вместе с ним удалятся все его связи.').then(function (ok) {
          if (!ok) return;
          App.store.deleteNode(node.id);
          App.save(true);
          if (selected === node.id) closeInspector();
          load(); fit();
        });
      });
    } else {
      mkItem('Новый узел здесь', false, function () {
        var w = toWorld(px, py);
        promptNode(w.x, w.y);
      });
      mkItem('Вписать целиком', false, fit);
    }
    menu.classList.remove('hidden');
    /* не вылезать за края */
    var host = menu.parentElement.getBoundingClientRect();
    var mw = menu.offsetWidth, mh = menu.offsetHeight;
    var lx = Math.min(px, host.width - mw - 8);
    var ly = Math.min(py, host.height - mh - 8);
    menu.style.left = Math.max(8, lx) + 'px';
    menu.style.top = Math.max(8, ly) + 'px';
  }
  function hideCtx() { $('g-ctx').classList.add('hidden'); }

  /* ============ поиск с выпадающими результатами ============ */
  function renderResults(q) {
    var box = $('g-results');
    if (!box) return;
    if (!q) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    var lq = q.toLowerCase();
    var m = nodes.filter(function (n) {
      return (n.label || '').toLowerCase().indexOf(lq) >= 0;
    }).slice(0, 12);
    box.innerHTML = '';
    if (!m.length) {
      var em = document.createElement('div');
      em.className = 'gr-empty';
      em.textContent = 'Ничего не найдено';
      box.appendChild(em);
    }
    m.forEach(function (n) {
      var it = document.createElement('div');
      it.className = 'gr-item';
      var lb = document.createElement('span');
      lb.textContent = n.label;
      var kd = document.createElement('span');
      kd.className = 'gr-kind';
      kd.textContent = KIND_NAMES[n.kind] || 'Прочее';
      it.appendChild(lb); it.appendChild(kd);
      it.onclick = function () {
        box.classList.add('hidden');
        centerOn(n);
        openInspector(n.id);
      };
      box.appendChild(it);
    });
    box.classList.remove('hidden');
  }

  function centerOn(n) {
    cam.x = cv.clientWidth / 2 - n.x * cam.scale;
    cam.y = cv.clientHeight / 2 - n.y * cam.scale;
    draw();
  }

  /* ============ панель инструментов ============ */
  function updateLayoutBtn() {
    var b = $('g-layout');
    if (!b) return;
    var tree = layoutMode === 'tree';
    b.innerHTML = '<svg class="btn-ico"><use href="#ico-' + (tree ? 'tree' : 'web') + '"/></svg><span class="lbl"></span>';
    b.lastChild.textContent = tree ? 'Дерево' : 'Карта';
    b.title = 'Вид паутины: ' + (layoutMode === 'tree'
      ? 'дерево (как в OSINT Framework)'
      : 'свободная карта с физикой') + '. Нажмите, чтобы переключить.';
  }

  function initToolbar() {
    updateLayoutBtn();
    renderWebSelect();
    var webSel = $('g-web');
    if (webSel) webSel.onchange = function () { switchWeb(this.value); };
    var webNew = $('g-web-new');
    if (webNew) webNew.onclick = promptNewWeb;
    var webRen = $('g-web-rename');
    if (webRen) webRen.onclick = promptRenameWeb;
    var webDel = $('g-web-del');
    if (webDel) webDel.onclick = promptDeleteWeb;
    $('g-layout').onclick = function () {
      layoutMode = layoutMode === 'tree' ? 'free' : 'tree';
      if (layoutMode === 'tree') {
        layoutTree();
        draw();
      } else {
        needTick = true;
        kick();
        fit();
      }
      updateLayoutBtn();
    };
    $('g-add').onclick = function () {
      var cx = toWorld(cv.clientWidth / 2, cv.clientHeight / 2);
      promptNode(cx.x + (Math.random() - 0.5) * 60, cx.y + (Math.random() - 0.5) * 60);
    };
    $('g-link').onclick = function () {
      if (linkFrom) { linkFrom = null; $('g-mode').textContent = ''; draw(); return; }
      if (!selected) { App.toast('Сначала выберите узел (клик по нему)', 'err'); return; }
      linkFrom = selected;
      $('g-mode').textContent = 'Кликните второй узел для связи (Esc — отмена)';
      draw();
    };
    $('g-fit').onclick = fit;
    $('g-empty-add').onclick = function () { $('g-add').click(); };
    $('graph-search').oninput = function () {
      searchQ = this.value.trim();
      renderResults(searchQ);
      draw();
      if (searchQ) {
        var m = nodes.filter(function (n) { return (n.label || '').toLowerCase().indexOf(searchQ.toLowerCase()) >= 0; });
        if (m.length === 1) centerOn(m[0]);
      }
    };
    $('graph-search').onkeydown = function (e) {
      if (e.key === 'Enter') {
        var first = $('g-results').querySelector('.gr-item');
        if (first) first.click();
      } else if (e.key === 'Escape') {
        this.value = ''; searchQ = '';
        $('g-results').classList.add('hidden');
        draw();
      }
      e.stopPropagation();
    };
    /* закрытие выпадашки и контекстного меню по клику мимо */
    document.addEventListener('pointerdown', function (e) {
      var t = e.target;
      var inside = t && typeof t.closest === 'function';
      if (!inside || !t.closest('.graph-search-wrap')) $('g-results').classList.add('hidden');
      if (!inside || !t.closest('#g-ctx')) hideCtx();
    });
    $('gi-close').onclick = closeInspector;
    /* Enter в «Название» сохраняет узел */
    $('gi-label').onkeydown = function (e) {
      if (e.key === 'Enter' && !e.defaultPrevented) { e.preventDefault(); $('gi-save').click(); }
    };
    $('gi-save').onclick = function () {
      if (!selected) return;
      App.store.updateNode(selected, {
        label: $('gi-label').value.trim() || 'Узел',
        kind: $('gi-kind').value,
        desc: $('gi-desc').value
      });
      App.save(true);
      load(); draw();
      openInspector(selected);
      var pill = $('gi-pill');
      if (pill) pill.textContent = KIND_NAMES[$('gi-kind').value] || 'Узел';
      App.toast('Узел сохранён', 'ok');
    };
    $('gi-del').onclick = function () {
      if (!selected) return;
      App.confirm('Удалить узел?', 'Вместе с ним удалятся все его связи.').then(function (ok) {
        if (!ok) return;
        App.store.deleteNode(selected);
        App.save(true);
        closeInspector();
        load(); fit();
      });
    };
    $('gi-path').onclick = function () {
      if (!selected) return;
      pathMode = selected;
      $('g-mode').textContent = 'Кликните узел-цель для поиска пути (Esc — отмена)';
    };
    /* ============ горячие клавиши паутины ============ */
    function typingTarget(e) {
      var t = e.target;
      if (!t) return true;
      var tag = String(t.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' ||
          tag === 'BUTTON' || tag === 'A') return true;
      return !!t.isContentEditable;
    }
    function graphActive() {
      return App.view === 'graph' && !!App.store &&
        !$('view-graph').classList.contains('hidden') &&
        !document.querySelector('#modals .modal-back:not(.closing)');
    }
    function zoomBy(f) {
      var px = cv.clientWidth / 2, py = cv.clientHeight / 2;
      var ns = Math.min(3, Math.max(0.15, cam.scale * f));
      cam.x = px - (px - cam.x) * (ns / cam.scale);
      cam.y = py - (py - cam.y) * (ns / cam.scale);
      cam.scale = ns;
      draw();
    }
    function focusSearch() {
      var s = $('graph-search');
      if (s) { s.focus(); s.select(); }
    }
    function deleteSelectedNode() {
      if (!selected) return;
      App.confirm('Удалить узел?', 'Вместе с ним удалятся все его связи.').then(function (ok) {
        if (!ok) return;
        App.store.deleteNode(selected);
        App.save(true);
        closeInspector();
        load(); fit();
      });
    }
    function showHotkeys() {
      var rows = [
        ['N', 'новый узел в центре'],
        ['F2', 'переименовать: инспектор, фокус в «Название»'],
        ['Enter', 'открыть выбранный узел'],
        ['Del', 'удалить выбранный узел (с подтверждением)'],
        ['L', 'связь от выбранного узла'],
        ['T', 'вид: дерево ↔ карта'],
        ['0', 'вписать паутину целиком'],
        ['+ / −', 'масштаб'],
        ['← ↑ → ↓', 'сдвиг вида'],
        ['/  или  Ctrl+F', 'поиск узла'],
        ['Esc', 'отмена режима связи/пути, закрыть меню'],
        ['?  или  F1', 'эта подсказка']
      ];
      var html = '<div class="hotkey-list">' + rows.map(function (r) {
        return '<div class="log-row"><span class="mono hk">' + r[0] + '</span><span>' + r[1] + '</span></div>';
      }).join('') + '</div>';
      App.modal({
        title: 'Горячие клавиши паутины',
        body: html,
        actions: [{ label: 'Понятно', primary: true }]
      });
    }

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (linkFrom || pathMode) {
          linkFrom = null; pathMode = null;
          $('g-mode').textContent = '';
          draw();
        }
        hideCtx();
        return;
      }
      if (!graphActive() || typingTarget(e)) return;
      /* модификаторы: только Ctrl+F (поиск), остальное не трогаем */
      if (e.ctrlKey || e.metaKey) {
        if (e.key === 'f' || e.key === 'F') { e.preventDefault(); focusSearch(); }
        return;
      }
      if (e.altKey) return;
      var k = String(e.key || '').toLowerCase();
      var handled = true;
      switch (k) {
        case 'n': case 'ц':            /* N */
          $('g-add').click(); break;
        case 'l': case 'д':            /* L */
          $('g-link').click(); break;
        case 't': case 'е':            /* T */
          $('g-layout').click(); break;
        case '0':
          fit(); break;
        case '+': case '=':
          zoomBy(1.15); break;
        case '-': case '_':
          zoomBy(1 / 1.15); break;
        case 'arrowleft': cam.x += 60; draw(); break;
        case 'arrowright': cam.x -= 60; draw(); break;
        case 'arrowup': cam.y += 60; draw(); break;
        case 'arrowdown': cam.y -= 60; draw(); break;
        case 'delete': case 'backspace':
          deleteSelectedNode(); break;
        case 'f2':
          if (selected) {
            openInspector(selected);
            setTimeout(function () {
              var l = $('gi-label');
              if (l) { l.focus(); l.select(); }
            }, 30);
          } else handled = false;
          break;
        case 'enter':
          if (selected) openInspector(selected); else handled = false;
          break;
        case '/':
          focusSearch(); break;
        case '?': case 'f1':
          showHotkeys(); break;
        default:
          handled = false;
      }
      if (handled) e.preventDefault();
    });
    /* кнопка «?» в панели инструментов — та же подсказка */
    $('g-help').onclick = showHotkeys;
  }

  /* ============ регистрация ============ */
  NC.ui.register('graph', {
    render: function (force) {
      if (!App.store) return;
      renderWebSelect();
      load();
      resize();
      if (!raf) raf = requestAnimationFrame(loop);
      if (selected && !App.store.getNode(selected)) closeInspector();
      /* камера сбрасывается только при навигации (force), не при каждом
       * изменении данных — иначе зум/панорама теряются при сохранении */
      if (force) fit(); else draw();
    },
    onUnlock: function () {
      selected = null; linkFrom = null; pathMode = null; pathEdges.clear();
      searchQ = '';
      layoutMode = 'tree';
      collapsed.clear();
      activeWeb = App.store ? App.store.get('graphActiveWeb', 'main') : 'main';
      ensureActiveWeb();
      renderWebSelect();
      updateLayoutBtn();
      var si = $('graph-search'); if (si) si.value = '';
      var res = $('g-results'); if (res) res.classList.add('hidden');
      hideCtx();
      cam = { x: 0, y: 0, scale: 1 };
      nodes = []; edges = [];
      closeInspector();
    }
  });

  function init() {
    initCanvas();
    initToolbar();
  }

  /* отладочный доступ для CDP-проб (локальное приложение, секретов нет) */
  NC.graph = {
    nodes: function () { return nodes; },
    cam: function () { return cam; },
    mode: function () { return layoutMode; },
    collapsed: function () { return collapsed; },
    toggle: toggleCollapse,
    layout: layoutTree,
    webs: function () { return App.store ? App.store.listWebs() : []; },
    activeWeb: function () { return activeWeb; },
    switchWeb: switchWeb,
    redraw: function () { P = null; Pkey = null; draw(); },
    toScreen: function (x, y) {
      var r = cv.getBoundingClientRect();
      return { x: r.left + x * cam.scale + cam.x, y: r.top + y * cam.scale + cam.y };
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof globalThis !== 'undefined' ? globalThis : this);
