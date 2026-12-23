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
 * Формулы — ячейка, начинающаяся с «=» — считает core/formula.js: функции
 * Excel (имена английские или русские), ссылки на другие листы (=Лист2!A1).
 * В покое ячейка показывает результат в формате ячейки, при нажатии —
 * исходную формулу. Хранится и синхронизируется исходный текст. */
(function (global) {
  'use strict';
  var NC = global.NC;
  var App = global.App;
  var $ = App.$;

  var openId = null;
  var saveTimer = null;
  /* что сейчас нарисовано в #sheet-grid (чтобы не пересобирать 13 000 полей
   * при каждом сохранении/потере фокуса — важно для Android) */
  var gridState = null;
  var formulaInputs = [];   /* поля ячеек с формулами: пересчитываем только их */
  var skipSyncOnce = false; /* своё сохранение уже отражено в DOM */
  var selfSaveRender = false; /* автосохранение ячейки: не трогаем DOM, пока идёт ввод */

  /* ============ масштаб таблицы (как в Excel) ============
   * Отдаление/приближение всей сетки: Ctrl+колесо (и щипок на тачпаде),
   * два пальца на экране (Android/тачскрин), кнопки «− / % / +» в панели
   * таблицы, Ctrl+−/+/0 с клавиатуры. Масштаб — от 1% до 400%, хранится
   * локально (nc.sheetZoom), общий для всех таблиц, как в окне Excel.
   * Сетка масштабируется transform: scale(z) внутри бокса с размерами
   * w*z × h*z (overflow: hidden), поэтому полосы прокрутки и область
   * прокрутки совпадают с видимым размером; липкие заголовки строк и
   * столбцов остаются на месте. */
  var ZOOM_MIN = 1, ZOOM_MAX = 400, ZOOM_DEFAULT = 100;
  var sheetZoom = ZOOM_DEFAULT;
  try {
    var zSaved = parseInt(global.localStorage.getItem('nc.sheetZoom'), 10);
    if (zSaved >= ZOOM_MIN && zSaved <= ZOOM_MAX) sheetZoom = zSaved;
  } catch (e) { /* приватный режим — 100% */ }
  var zoomRaf = 0;
  var zoomCache = null;     /* { grid, naturalW } — ширина сетки в раскладке 100% */
  var zoomSaveTimer = 0;

  function clampZoom(p) { return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(p))); }
  function invalidateZoomCache() { zoomCache = null; }
  function saveZoomNow() {
    if (zoomSaveTimer) { clearTimeout(zoomSaveTimer); zoomSaveTimer = 0; }
    try { global.localStorage.setItem('nc.sheetZoom', String(sheetZoom)); } catch (e) { /* ignore */ }
  }
  /* запись в localStorage на Android WebView синхронная — при щипке/колесе
   * откладываем её, чтобы не подтормаживать жест */
  function scheduleZoomSave() {
    if (zoomSaveTimer) return;
    zoomSaveTimer = setTimeout(function () { zoomSaveTimer = 0; saveZoomNow(); }, 120);
  }

  function applySheetZoom() {
    var grid = $('sheet-grid'), box = $('sheet-zoom-box'), wrap = $('sheet-wrap');
    var outBtn = $('sheet-zoom-out'), inBtn = $('sheet-zoom-in'), valBtn = $('sheet-zoom-val');
    if (valBtn) valBtn.textContent = sheetZoom + '%';
    if (outBtn) outBtn.disabled = sheetZoom <= ZOOM_MIN;
    if (inBtn) inBtn.disabled = sheetZoom >= ZOOM_MAX;
    if (!grid || !box || !wrap) return;
    var view = $('sheet-view');
    if (!openId || (view && view.classList.contains('hidden')) || !grid.firstChild) {
      grid.style.transform = '';
      grid.style.zoom = '';
      grid.style.width = '';
      grid.style.minWidth = '';
      zoomCache = null;
      return;
    }
    var naturalW;
    if (zoomCache && zoomCache.grid === grid) {
      naturalW = zoomCache.naturalW;
    } else {
      /* базовая раскладка «как при 100%»: ширина контейнера, но не меньше
       * ширины сетки по содержимому. Меряем один раз на перерисовку сетки,
       * а не на каждый шаг масштаба. */
      grid.style.zoom = '';
      grid.style.transform = '';
      grid.style.width = '';
      grid.style.minWidth = '';
      naturalW = grid.offsetWidth;
      if (!naturalW) return;
      zoomCache = { grid: grid, naturalW: naturalW };
    }
    var w = Math.max(wrap.clientWidth, naturalW);
    /* ширина фиксируется явно (w ≥ naturalW), поэтому min-width: max-content
     * больше не нужен, а при малом zoom он мешал бы: браузер считает
     * max-content во внутренних координатах и распирает сетку.
     * Дальше масштабируем CSS-свойством zoom: в отличие от transform: scale()
     * оно меняет раскладку — уменьшенная сетка отдаёт родителю и полосам
     * прокрутки свои реальные размеры, и прокрутка/наведение/ввод в ячейки
     * работают как при 100%. */
    grid.style.minWidth = '0px';
    grid.style.width = w + 'px';
    if (sheetZoom !== 100) grid.style.zoom = String(sheetZoom / 100);
    else if (grid.style.zoom) grid.style.zoom = '';
  }

  /* keepCenter !== false — сохранить центр видимой области (как в Excel);
   * кнопки ± передают false, чтобы таблица не «уезжала» при шагах */
  function setSheetZoom(pct, keepCenter) {
    var prev = sheetZoom;
    var next = (typeof pct === 'number' && isFinite(pct)) ? clampZoom(pct) : prev;
    if (next === prev) { applySheetZoom(); return; }
    var wrap = $('sheet-wrap');
    var cxf = 0.5, cyf = 0.5;
    if (keepCenter !== false && wrap) {
      cxf = wrap.scrollWidth > 0 ? (wrap.scrollLeft + wrap.clientWidth / 2) / wrap.scrollWidth : 0.5;
      cyf = wrap.scrollHeight > 0 ? (wrap.scrollTop + wrap.clientHeight / 2) / wrap.scrollHeight : 0.5;
    }
    sheetZoom = next;
    scheduleZoomSave();
    applySheetZoom();
    if (keepCenter !== false && wrap) {
      wrap.scrollLeft = Math.max(0, cxf * wrap.scrollWidth - wrap.clientWidth / 2);
      wrap.scrollTop = Math.max(0, cyf * wrap.scrollHeight - wrap.clientHeight / 2);
    }
  }

  /* изменить масштаб в factor раз; на малых процентах округление не даёт
   * «залипнуть» (1% → 2% → 3%…) — шаг не меньше 1% */
  function zoomBy(factor, keepCenter) {
    var z = sheetZoom;
    var t = z * factor;
    if (t > z && Math.round(t) <= z) t = z + 1;
    if (t < z && Math.round(t) >= z) t = z - 1;
    if (t !== z) setSheetZoom(t, keepCenter);
  }
  /* шаг кнопок ±: ×/÷1.25, у границ — по 1% */
  function zoomStep(dir) {
    if (dir > 0) { if (sheetZoom < ZOOM_MAX) zoomBy(1.25, false); }
    else if (sheetZoom > ZOOM_MIN) zoomBy(0.8, false);
  }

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
  function uiLang() { return NC.i18n && NC.i18n.lang === 'en' ? 'en' : 'ru'; }
  /* поиск листа по имени в формуле; ответы помним на время одного расчёта */
  function sheetResolver() {
    var memo = new Map();
    return function (name, from) {
      var m = memo.get(from);
      if (!m) memo.set(from, m = {});
      if (!(name in m)) m[name] = App.store.sheetByName(name, from);
      return m[name];
    };
  }
  function newCalc() { return NC.formula.evaluator({ resolve: sheetResolver(), lang: uiLang() }); }
  function cellRaw(s, r, c) {
    return (s.data && s.data[r] && s.data[r][c] != null) ? String(s.data[r][c]) : '';
  }
  /* формат ячейки: '@' — текст, даже если он начинается с «=» */
  function cellFormat(s, r, c) { var st = cellStyleAt(s, r, c); return (st && st.nf) || ''; }
  function isFormula(s, r, c) { return NC.formula.isFormula(cellRaw(s, r, c)) && cellFormat(s, r, c) !== '@'; }
  /* текст ячейки для правки: формула или значение; проценты — «50%», а не 0.5 */
  function editText(s, r, c) {
    var raw = cellRaw(s, r, c);
    if (/%/.test(cellFormat(s, r, c)) && /^\s*[-+]?[\d.]+\s*$/.test(raw)) return NC.numfmt.general(Number(raw) * 100) + '%';
    return raw;
  }

  /* ================= размеры и оформление из Excel ================= */
  function colWidthPx(s, c) {
    if (!s.colWidths) return 0;
    var w = s.colWidths[c];
    return (w > 0) ? w : 64;
  }
  function rowHeightPx(s, r) {
    if (!s.rowHeights) return 0;
    var h = s.rowHeights[r];
    return (h > 0) ? h : 20;
  }
  function cellStyleAt(s, r, c) {
    if (!s.styles || !s.cellStyles) return null;
    var idx = s.cellStyles[r + ',' + c];
    return (idx != null && s.styles[idx]) ? s.styles[idx] : null;
  }
  /* цвет текста на заливке, если Excel не задал цвет шрифта явно: тёмный на
   * светлой заливке, светлый на тёмной (иначе в тёмной теме светлый текст
   * сливался со светлой заливкой) */
  function contrastText(hex) {
    var m = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(hex || '');
    if (!m) return '#000000';
    var r = parseInt(m[1], 16), g = parseInt(m[2], 16), b = parseInt(m[3], 16);
    var y = (r * 299 + g * 587 + b * 114) / 1000;
    return y > 145 ? '#000000' : '#ffffff';
  }
  function applyCellStyle(inp, st, s, r, c) {
    if (!st) return;
    if (st.b) inp.style.fontWeight = '700';
    if (st.i) inp.style.fontStyle = 'italic';
    if (st.u || st.st) inp.style.textDecoration = (st.u ? 'underline' : '') + (st.st ? ' line-through' : '');
    if (st.bd) {
      /* общую сторону соседних ячеек рисуем один раз — справа или снизу */
      var up = cellStyleAt(s, r - 1, c), left = cellStyleAt(s, r, c - 1);
      for (var i = 0; i < 4; i++) {
        if (st.bd.charAt(i) === '0') continue;
        if (i === 0 && up && up.bd && up.bd.charAt(2) !== '0') continue;
        if (i === 3 && left && left.bd && left.bd.charAt(1) !== '0') continue;
        inp.classList.add('bd-' + 'trbl'.charAt(i) + st.bd.charAt(i));
      }
    }
    if (st.bg) {
      inp.style.backgroundColor = st.bg;
      inp.classList.add('has-fill');
    }
    if (st.c) inp.style.color = st.c;
    else if (st.bg) inp.style.color = contrastText(st.bg);
    if (st.fs) inp.style.fontSize = st.fs + 'px';
    if (st.al) inp.style.textAlign = st.al;
  }
  /* подпись структуры листа: если она та же, сетку не пересобираем */
  function gridSignature(s) {
    var csN = 0;
    if (s.cellStyles) for (var k in s.cellStyles) if (Object.prototype.hasOwnProperty.call(s.cellStyles, k)) csN++;
    return [s.rows, s.cols,
      s.colWidths ? s.colWidths.join(',') : '',
      s.rowHeights ? s.rowHeights.join(',') : '',
      s.styles ? s.styles.length : 0, csN, s.merges ? s.merges.join(';') : ''].join('|');
  }
  /* "r,c" верхней левой ячейки → [строк, столбцов] и карта закрытых ячеек */
  function mergeMap(s) {
    var m = { span: {}, hidden: {} };
    (s.merges || []).forEach(function (g) {
      m.span[g[0] + ',' + g[1]] = [g[2] - g[0] + 1, g[3] - g[1] + 1];
      for (var r = g[0]; r <= g[2]; r++) for (var c = g[1]; c <= g[3]; c++) if (r !== g[0] || c !== g[1]) m.hidden[r + ',' + c] = 1;
    });
    return m;
  }
  /* многострочный текст и «перенос по словам» — textarea, остальное — input */
  function isMultiline(s, r, c) {
    var st = cellStyleAt(s, r, c);
    return !!(st && st.wr) || (cellRaw(s, r, c).indexOf('\n') >= 0 && !isFormula(s, r, c));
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
    var inp = document.querySelector('#sheet-grid .tbl-cell[data-rc="' + r + ',' + c + '"]');
    if (!inp) return;
    inp.focus();
    if (inp.scrollIntoView) inp.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function saveNow() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (!openId || !App.store) return;
    var s = App.store.getSheet(openId);
    if (!s) return;
    /* данные ячеек правятся на месте (s.data) — пересохраняем запись.
     * Пока пользователь печатает длинный текст, автосохранение может
     * сработать посреди ввода: список таблиц и сетку в этот момент не
     * перерисовываем, иначе на Android/IME фокус и ввод могут сбиться. */
    skipSyncOnce = true;
    selfSaveRender = true;
    try {
      App.store.updateSheet(openId, { rows: s.rows, cols: s.cols, data: s.data });
    } finally {
      selfSaveRender = false;
    }
    App.save();
  }
  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { saveTimer = null; saveNow(); }, 400);
  }

  /* обновить видимые значения ячеек с формулами (фокусную ячейку не трогаем:
   * в ней пользователь видит/правит исходную формулу). Пересчитываем только
   * поля формул: обычный ввод текста без формул ничего не пересчитывает. */
  function refreshDisplays() {
    var s = openId && App.store ? App.store.getSheet(openId) : null;
    if (!s || !formulaInputs.length) return;
    var ae = document.activeElement;
    var calc = newCalc();
    for (var i = 0; i < formulaInputs.length; i++) {
      var fi = formulaInputs[i], inp = fi.inp;
      if (!inp || inp === ae || !inp.isConnected) continue;
      setShown(inp, calc.text(s, fi.r, fi.c));
    }
  }

  function setShown(inp, v) {
    if (inp.tagName === 'INPUT') v = v.replace(/\n/g, ' ');
    if (inp.value !== v) inp.value = v;
  }

  function onCellInput(inp) {
    var s = openId && App.store ? App.store.getSheet(openId) : null;
    if (!s) return;
    var p = cellCoord(inp);
    if (!s.data[p.r]) s.data[p.r] = [];
    s.data[p.r][p.c] = inp.value;
    if (isFormula(s, p.r, p.c) && !inp.classList.contains('is-formula')) {
      inp.classList.add('is-formula');
      formulaInputs.push({ inp: inp, r: p.r, c: p.c });
    }
    scheduleSave();
    refreshDisplays();
  }

  /* фокус: показать исходную формулу (как в Excel) */
  function onCellFocus(inp) {
    var sh = openId && App.store ? App.store.getSheet(openId) : null;
    if (!sh) return;
    var p = cellCoord(inp);
    setShown(inp, editText(sh, p.r, p.c));
  }

  /* blur: сохранить отложенную правку и показать результат формулы */
  function onCellBlur(inp) {
    if (saveTimer) saveNow();
    var sh = openId && App.store ? App.store.getSheet(openId) : null;
    if (!sh) return;
    var p = cellCoord(inp);
    setShown(inp, newCalc().text(sh, p.r, p.c));
  }

  function onCellKey(e) {
    if (e.key !== 'Enter') return;
    /* Alt+Enter — новая строка внутри ячейки (как в Excel) */
    if (e.altKey && this.tagName === 'TEXTAREA') {
      e.preventDefault();
      this.setRangeText('\n', this.selectionStart, this.selectionEnd, 'end');
      onCellInput(this);
      return;
    }
    /* Enter во время ввода IME (подсказки/составление слова на Android)
     * подтверждает слово, а не переводит фокус в другую ячейку — иначе
     * хвост длинного текста мог уехать в соседнюю строку */
    if (e.isComposing || e.keyCode === 229 || e.which === 229) return;
    e.preventDefault();
    var p = cellCoord(this);
    var s = openId && App.store ? App.store.getSheet(openId) : null;
    if (!s) return;
    var nr = p.r + 1, hidden = mergeMap(s).hidden;
    while (hidden[nr + ',' + p.c]) nr++;
    if (nr < s.rows) { focusCell(nr, p.c); return; }
    /* как в Excel: Enter на последней строке добавляет новую строку */
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    nr = s.rows;
    var data = s.data.map(function (row) { return row.slice(); });
    var empty = [];
    for (var i = 0; i < s.cols; i++) empty.push('');
    data.push(empty);
    var patch = { rows: s.rows + 1, data: data };
    resizeExtras(s, s.rows + 1, s.cols, patch);
    skipSyncOnce = true;
    App.store.updateSheet(openId, patch);
    App.save(true);
    renderList();
    renderDetail(true);
    focusCell(nr, p.c);
  }

  /* точечно обновить значения полей (внешнее изменение данных при той же
   * структуре листа): DOM не пересобираем */
  function syncGridValues(s) {
    var grid = $('sheet-grid');
    if (!grid) return;
    var ae = document.activeElement;
    var inputs = grid.querySelectorAll('.tbl-cell[data-rc]');
    var calc = newCalc();
    for (var i = 0; i < inputs.length; i++) {
      var inp = inputs[i];
      if (inp === ae) continue;
      var p = cellCoord(inp);
      setShown(inp, calc.text(s, p.r, p.c));
    }
  }

  /* Перерисовать сетку. Возвращает true, если DOM пересобран. */
  function renderGrid(s, force) {
    var grid = $('sheet-grid');
    var ae = document.activeElement;
    var busy = !!(ae && grid.contains(ae));
    var sig = gridSignature(s);
    if (!force && gridState && gridState.id === s.id && gridState.sig === sig && grid.firstChild) {
      var skip = skipSyncOnce;
      skipSyncOnce = false;
      if (!busy && !skip) syncGridValues(s);
      return false;
    }
    skipSyncOnce = false;
    var frag = document.createDocumentFragment();
    grid.innerHTML = '';
    gridState = null;
    invalidateZoomCache();
    formulaInputs = [];
    var hasSizes = !!(s.colWidths || s.rowHeights);
    grid.classList.toggle('sheet-sized', hasSizes);
    var tpl;
    if (hasSizes) {
      tpl = ['40px'];
      for (var tc = 0; tc < s.cols; tc++) tpl.push(colWidthPx(s, tc) + 'px');
      tpl = tpl.join(' ');
    } else {
      tpl = '40px repeat(' + s.cols + ', minmax(96px, 1fr))';
    }
    grid.style.gridTemplateColumns = tpl;
    var calc = newCalc();
    var mm = s.merges ? mergeMap(s) : null;
    /* с объединениями автопоток сетки не годится: место задаём явно */
    function place(el, r, c, span) {
      if (!mm) return;
      el.style.gridRow = (r + 1) + (span ? ' / span ' + span[0] : '');
      el.style.gridColumn = (c + 1) + (span ? ' / span ' + span[1] : '');
    }
    var corner = document.createElement('div');
    corner.className = 'tbl-h tbl-corner';
    place(corner, 0, 0);
    frag.appendChild(corner);
    for (var c = 0; c < s.cols; c++) {
      var ch = document.createElement('div');
      ch.className = 'tbl-h tbl-col';
      ch.textContent = colLetter(c);
      place(ch, 0, c + 1);
      frag.appendChild(ch);
    }
    for (var r = 0; r < s.rows; r++) {
      var rh = document.createElement('div');
      rh.className = 'tbl-h tbl-row';
      rh.textContent = String(r + 1);
      var rowH = s.rowHeights ? rowHeightPx(s, r) : 0;
      if (rowH) rh.style.height = rowH + 'px';
      place(rh, r + 1, 0);
      frag.appendChild(rh);
      for (c = 0; c < s.cols; c++) {
        if (mm && mm.hidden[r + ',' + c]) continue;
        var inp = document.createElement(isMultiline(s, r, c) ? 'textarea' : 'input');
        if (inp.tagName === 'INPUT') inp.type = 'text';
        else inp.rows = 1;
        inp.className = 'tbl-cell';
        inp.setAttribute('data-rc', r + ',' + c);
        inp.setAttribute('autocomplete', 'off');
        inp.setAttribute('spellcheck', 'false');
        inp.setAttribute('aria-label', colLetter(c) + (r + 1));
        setShown(inp, calc.text(s, r, c));
        if (isFormula(s, r, c)) {
          inp.classList.add('is-formula');
          formulaInputs.push({ inp: inp, r: r, c: c });
        }
        if (rowH) inp.style.height = rowH + 'px';
        var span = mm && mm.span[r + ',' + c];
        place(inp, r + 1, c + 1, span);
        if (span) {
          inp.classList.add('is-merged');
          inp.style.height = '';
        }
        if (s.styles) {
          var st = cellStyleAt(s, r, c);
          if (st) applyCellStyle(inp, st, s, r, c);
          /* число или дата с форматом Excel без явного выравнивания — вправо */
          if (st && st.nf && st.nf !== '@' && !st.al && typeof calc.value(s, r, c) === 'number') inp.style.textAlign = 'right';
        }
        frag.appendChild(inp);
      }
    }
    grid.appendChild(frag);
    gridState = { id: s.id, sig: sig };
    return true;
  }

  function renderDetail(force) {
    var s = openId && App.store ? App.store.getSheet(openId) : null;
    if (!s) openId = null;
    $('sheet-empty').classList.toggle('hidden', !!s);
    $('sheet-view').classList.toggle('hidden', !s);
    if (!s) { gridState = null; skipSyncOnce = false; formulaInputs = []; invalidateZoomCache(); return; }
    var titleEl = $('sheet-title');
    if (document.activeElement !== titleEl) titleEl.value = s.title || '';
    renderGrid(s, !!force);
    applySheetZoom();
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

  /* размеры и стили при добавлении/удалении строк и столбцов */
  function resizeExtras(s, newRows, newCols, patch) {
    if (s.colWidths) {
      var cw = s.colWidths.slice();
      while (cw.length < newCols) cw.push(cw.length ? cw[cw.length - 1] : 64);
      cw.length = newCols;
      patch.colWidths = cw;
    }
    if (s.rowHeights) {
      var rh = s.rowHeights.slice();
      while (rh.length < newRows) rh.push(rh.length ? rh[rh.length - 1] : 20);
      rh.length = newRows;
      patch.rowHeights = rh;
    }
    if (s.styles && s.cellStyles && (newRows < s.rows || newCols < s.cols)) {
      var cs = {};
      Object.keys(s.cellStyles).forEach(function (k) {
        var p = k.split(',');
        var r = parseInt(p[0], 10), c = parseInt(p[1], 10);
        if (r < newRows && c < newCols) cs[k] = s.cellStyles[k];
      });
      patch.cellStyles = cs;
    }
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
      if (nr < 1) return;
      if (delta > 0) {
        var empty = [];
        for (c = 0; c < cols; c++) empty.push('');
        data.push(empty);
      } else data.pop();
      rows = nr;
    } else {
      var nc = cols + delta;
      if (nc < 1) return;
      for (r = 0; r < rows; r++) {
        if (delta > 0) data[r].push('');
        else data[r].pop();
      }
      cols = nc;
    }
    var patch = { rows: rows, cols: cols, data: data };
    resizeExtras(s, rows, cols, patch);
    skipSyncOnce = true;
    App.store.updateSheet(openId, patch);
    App.save(true);
    renderList();
    renderDetail(true);
  }

  /* Окно пароля для шифрованного файла Excel (.xlsx с паролем на открытие).
   * Возвращает Promise<string|null>: пароль или null при отмене. */
  function askExcelPassword(file, isRetry) {
    return new Promise(function (resolve) {
      var settled = false;
      function done(v) { if (settled) return; settled = true; resolve(v); }
      var body = document.createElement('div');
      var nameEl = document.createElement('p');
      nameEl.className = 'muted small';
      var nm = document.createElement('b');
      nm.setAttribute('data-nc-notr', '');
      nm.textContent = (file && file.name) || '';
      nameEl.appendChild(nm);
      body.appendChild(nameEl);
      var why = document.createElement('p');
      why.className = 'muted small';
      why.textContent = 'Файл Excel защищён паролем. Введите пароль, чтобы расшифровать его и импортировать таблицу.';
      body.appendChild(why);
      var label = document.createElement('label');
      label.appendChild(document.createTextNode('Пароль файла '));
      var inp = document.createElement('input');
      inp.type = 'password';
      inp.id = 'sh-imp-pw';
      inp.setAttribute('autocomplete', 'off');
      inp.setAttribute('spellcheck', 'false');
      inp.setAttribute('autocapitalize', 'off');
      inp.setAttribute('autocorrect', 'off');
      label.appendChild(inp);
      body.appendChild(label);
      var err = document.createElement('div');
      err.className = 'err' + (isRetry ? '' : ' hidden');
      err.id = 'sh-imp-err';
      err.setAttribute('role', 'alert');
      if (isRetry) err.textContent = 'Неверный пароль файла. Попробуйте ещё раз.';
      body.appendChild(err);
      var m = App.modal({
        title: 'Пароль файла Excel',
        body: body,
        onClose: function () { done(null); },
        actions: [
          { label: 'Отмена' },
          {
            label: 'Открыть', primary: true, onClick: function () {
              var pw = inp.value;
              if (!pw) {
                err.textContent = 'Введите пароль файла.';
                err.classList.remove('hidden');
                inp.focus();
                return false;
              }
              done(pw);
            }
          }
        ]
      });
      inp.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        var pw = inp.value;
        if (!pw) {
          err.textContent = 'Введите пароль файла.';
          err.classList.remove('hidden');
          return;
        }
        done(pw);
        m.close();
      });
      setTimeout(function () { try { inp.focus(); } catch (e) { /* ignore */ } }, 50);
    });
  }

  function excelPasswordPrompt(file, isRetry) {
    return askExcelPassword(file, isRetry).then(function (pw) {
      if (pw) App.toast('Расшифровываем файл Excel…');
      return pw;
    });
  }

  /* ================= экспорт в Excel ================= */
  /* sheets — таблицы для файла; password — необязательный пароль на открытие.
   * → Promise: куда сохранено ('android' | …). */
  function exportXlsx(sheets, baseName, password) {
    return Promise.resolve().then(function () {
      var bytes = NC.sheetExport.build(sheets, { resolve: sheetResolver(), lang: uiLang() });
      return password ? NC.docxCrypt(bytes, password) : bytes;
    }).then(function (bytes) {
      var name = String(baseName || '').replace(/[\x00-\x1F<>:"\/\\|?*]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80);
      return App.downloadExport((name || 'NoteClean') + '.xlsx', bytes, NC.sheetExport.MIME);
    }).catch(function (e) {
      if (e && e.message === 'xlsx-limit') throw new Error('Не помещается в Excel: ' + e.sheet + ', ' + e.where);
      throw e;
    });
  }

  function exportOpenSheet() {
    if (!openId || !App.store) return;
    saveNow();
    var store = App.store, s = store.getSheet(openId);
    if (!s) return;
    /* вместе с таблицей — листы её книги (в исходном порядке) и таблицы,
     * на которые ссылаются формулы */
    var set = [s];
    if (s.xl) set = store.listSheets().filter(function (x) { return x.xl && x.xl.book === s.xl.book; })
      .sort(function (a, b) { return (a.xl.no || 0) - (b.xl.no || 0); });
    set = NC.sheetExport.withReferenced(set, sheetResolver());

    var body = document.createElement('div');
    var info = document.createElement('p');
    info.className = 'muted small';
    info.textContent = 'Без пароля файл сможет открыть любой, у кого он окажется.';
    body.appendChild(info);
    if (set.length > 1) {
      var cnt = document.createElement('p');
      cnt.className = 'muted small';
      cnt.textContent = 'Листов в файле: ' + set.length;
      var list = document.createElement('p');
      list.className = 'small';
      list.setAttribute('data-nc-notr', '');
      list.textContent = set.map(function (x) { return x.title || '—'; }).join(', ');
      body.appendChild(cnt);
      body.appendChild(list);
    }
    var label = document.createElement('label');
    label.appendChild(document.createTextNode('Пароль файла (необязательно) '));
    var inp = document.createElement('input');
    inp.type = 'password';
    inp.id = 'sh-exp-pw';
    inp.setAttribute('autocomplete', 'new-password');
    inp.setAttribute('spellcheck', 'false');
    label.appendChild(inp);
    body.appendChild(label);
    var err = document.createElement('div');
    err.className = 'err hidden';
    err.id = 'sh-exp-err';
    err.setAttribute('role', 'alert');
    body.appendChild(err);
    var busy = false, m;
    function go() {
      if (busy) return;
      busy = true;
      err.classList.add('hidden');
      exportXlsx(set, s.title, inp.value).then(function (where) {
        m.close();
        App.toast(where === 'android' ? 'Сохранено в Download/NoteClean' : 'Сохранено в data/exports', 'ok');
        App.logAction('Экспорт таблиц в Excel: ' + set.length + (inp.value ? ' (с паролем)' : ''));
      }, function (e) {
        busy = false;
        err.textContent = 'Ошибка экспорта: ' + ((e && e.message) || e);
        err.classList.remove('hidden');
      });
    }
    m = App.modal({
      title: 'Экспорт в Excel',
      body: body,
      actions: [{ label: 'Отмена' }, { label: 'Экспортировать', primary: true, onClick: function () { go(); return false; } }]
    });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  }

  /* ================= вставка из Excel ================= */
  /* Текст буфера (Excel кладёт ячейки через табуляцию) → строки ячеек */
  function parseClipboard(text) {
    var rows = [[]], i = 0, n = text.length, field = '', quoted = false;
    text = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
    n = text.length;
    for (; i < n; i++) {
      var ch = text.charAt(i);
      if (quoted) {
        if (ch === '"') { if (text.charAt(i + 1) === '"') { field += '"'; i++; } else quoted = false; } else field += ch;
      } else if (ch === '"' && field === '' && /^"(?:[^"]|"")*"(?:[\t\n]|$)/.test(text.slice(i))) quoted = true;
      else if (ch === '\t' || ch === '\n') {
        rows[rows.length - 1].push(field); field = '';
        if (ch === '\n') rows.push([]);
      } else field += ch;
    }
    rows[rows.length - 1].push(field);
    return rows;
  }

  /* числа в буфере записаны по правилам языка: «1 234,50» или «1,234.50» */
  function pastedValue(v) {
    if (uiLang() === 'en') return /^[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?%?$/.test(v) ? v.replace(/,/g, '') : v;
    return /^[-+]?(?:\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:,\d+)?|\d+,\d+)%?$/.test(v) ? v.replace(/[ \u00a0\u202f]/g, '').replace(',', '.') : v;
  }

  function onCellPaste(inp, e) {
    var text = e.clipboardData && e.clipboardData.getData('text/plain');
    /* одна ячейка или обычный текст — стандартная вставка в поле */
    if (!text || text.indexOf('\t') < 0 && (inp.tagName === 'TEXTAREA' || !/[\r\n](?=[\s\S]*\S)/.test(text))) return;
    var id = openId, s = id && App.store ? App.store.getSheet(id) : null;
    if (!s) return;
    e.preventDefault();
    saveNow();
    var cells = parseClipboard(text), p = cellCoord(inp), hidden = mergeMap(s).hidden;
    var w = cells.reduce(function (m, row) { return Math.max(m, row.length); }, 0);
    var before = { rows: s.rows, cols: s.cols, data: s.data, colWidths: s.colWidths || null, rowHeights: s.rowHeights || null };
    var rows = Math.max(s.rows, p.r + cells.length), cols = Math.max(s.cols, p.c + w);
    var data = [];
    for (var r = 0; r < rows; r++) {
      var row = (s.data[r] || []).slice();
      while (row.length < cols) row.push('');
      var src = cells[r - p.r];
      if (src) for (var c = 0; c < src.length; c++) if (!hidden[r + ',' + (p.c + c)]) row[p.c + c] = pastedValue(src[c]);
      data.push(row);
    }
    var patch = { rows: rows, cols: cols, data: data };
    resizeExtras(s, rows, cols, patch);
    applyPatch(id, patch);
    focusCell(p.r, p.c);
    var after = data;
    App.toast('Вставлено ячеек: ' + cells.length + ' × ' + w, 'ok', { label: 'Отменить', onClick: function () {
      var cur = App.store && App.store.getSheet(id);
      if (!cur) return;
      /* таблицу успели изменить — отмена стёрла бы новые правки */
      if (saveTimer || JSON.stringify(cur.data) !== JSON.stringify(after)) { App.toast('Таблица уже изменена — вставку не отменить', 'err'); return; }
      applyPatch(id, before);
    } });
  }
  function applyPatch(id, patch) {
    skipSyncOnce = true;
    App.store.updateSheet(id, patch);
    App.save(true);
    renderList();
    if (openId === id) renderDetail(true);
  }

  function importSelectedFiles(fileList) {
    if (!App.store || !fileList || !fileList.length) return;
    if (!NC.sheetImport) return;
    NC.sheetImport.importFiles(fileList, excelPasswordPrompt).then(function (res) {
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
        if (res.lost) App.toast('Формул заменено значениями: ' + res.lost);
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

    /* события ячеек — делегированием на сетку: на большом листе тысячи
     * полей, отдельные обработчики на каждое поле тормозили Android */
    var gEl = $('sheet-grid');
    if (gEl) {
      gEl.addEventListener('input', function (e) {
        var t = e.target;
        if (t && t.classList && t.classList.contains('tbl-cell')) onCellInput(t);
      });
      gEl.addEventListener('keydown', function (e) {
        var t = e.target;
        if (t && t.classList && t.classList.contains('tbl-cell')) onCellKey.call(t, e);
      });
      gEl.addEventListener('paste', function (e) {
        var t = e.target;
        if (t && t.classList && t.classList.contains('tbl-cell')) onCellPaste(t, e);
      });
      gEl.addEventListener('focusin', function (e) {
        var t = e.target;
        if (t && t.classList && t.classList.contains('tbl-cell')) onCellFocus(t);
      });
      gEl.addEventListener('focusout', function (e) {
        var t = e.target;
        if (t && t.classList && t.classList.contains('tbl-cell')) onCellBlur(t);
      });
    }

    /* масштаб таблицы: кнопки − / % / +, Ctrl+колесо, щипок двумя пальцами,
     * клавиатура Ctrl+−/+/0 */
    if ($('sheet-zoom-in')) $('sheet-zoom-in').onclick = function () { zoomStep(1); };
    if ($('sheet-zoom-out')) $('sheet-zoom-out').onclick = function () { zoomStep(-1); };
    if ($('sheet-zoom-val')) $('sheet-zoom-val').onclick = function () { setSheetZoom(ZOOM_DEFAULT); };
    var zwrap = $('sheet-wrap');
    if (zwrap) {
      zwrap.addEventListener('wheel', function (e) {
        if (!e.ctrlKey && !e.metaKey) return;
        if (!openId || document.body.getAttribute('data-view') !== 'sheets') return;
        e.preventDefault();
        var d = e.deltaY;
        if (e.deltaMode === 1) d *= 32;
        else if (e.deltaMode === 2) d *= 400;
        if (!d) return;
        var steps = Math.min(3, Math.max(1, Math.abs(d) / 100));
        /* вниз/от себя — отдалить, вверх/к себе — приблизить */
        var factor = d > 0 ? Math.pow(0.85, steps) : Math.pow(1 / 0.85, steps);
        zoomBy(factor);
      }, { passive: false });
      /* щипок двумя пальцами: расстояние между пальцами → масштаб.
       * touchmove приходит чаще кадров, поэтому применяем масштаб один раз
       * за кадр (requestAnimationFrame) — иначе Android «подвисает» на
       * пересчёте 13 000 ячеек. */
      var pinch = null, pinchRaf = 0;
      function pinchApply() {
        pinchRaf = 0;
        if (!pinch || pinch.pending == null) return;
        var v = pinch.pending;
        pinch.pending = null;
        setSheetZoom(v);
      }
      zwrap.addEventListener('touchstart', function (e) {
        if (e.touches && e.touches.length === 2) {
          var a = e.touches[0], b = e.touches[1];
          pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1, z: sheetZoom, pending: null };
          e.preventDefault();
        }
      }, { passive: false });
      zwrap.addEventListener('touchmove', function (e) {
        if (!pinch || !e.touches || e.touches.length !== 2) return;
        e.preventDefault();
        var a = e.touches[0], b = e.touches[1];
        var d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
        var ratio = d / pinch.d;
        if (Math.abs(ratio - 1) < 1e-6) return;
        var t = pinch.z * ratio;
        /* как и у колеса: на малых процентах шаг не меньше 1% */
        var cur = sheetZoom;
        if (t > cur && Math.round(t) <= cur) t = cur + 1;
        if (t < cur && Math.round(t) >= cur) t = cur - 1;
        if (clampZoom(t) === cur) return;
        pinch.pending = t;
        if (!pinchRaf) {
          pinchRaf = (global.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); })(pinchApply);
        }
      }, { passive: false });
      var endPinch = function (e) {
        if (e.touches && e.touches.length >= 2) return;
        if (pinch && pinch.pending != null) {
          var v = pinch.pending;
          pinch.pending = null;
          setSheetZoom(v);
        }
        pinch = null;
      };
      zwrap.addEventListener('touchend', endPinch);
      zwrap.addEventListener('touchcancel', endPinch);
    }
    global.addEventListener('resize', function () {
      invalidateZoomCache();
      if (zoomRaf) return;
      zoomRaf = (global.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); })(function () {
        zoomRaf = 0;
        applySheetZoom();
      });
    });
    global.addEventListener('pagehide', saveZoomNow);
    global.addEventListener('beforeunload', saveZoomNow);
    document.addEventListener('keydown', function (e) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (!openId || document.body.getAttribute('data-view') !== 'sheets') return;
      if (e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd') { e.preventDefault(); zoomStep(1); }
      else if (e.key === '-' || e.key === '_' || e.code === 'Minus' || e.code === 'NumpadSubtract') { e.preventDefault(); zoomStep(-1); }
      else if (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0') { e.preventDefault(); setSheetZoom(ZOOM_DEFAULT); }
    });
    $('sh-back').onclick = function () {
      saveNow();
      document.body.classList.remove('editing');
      openId = null;
      renderList();
      renderDetail(true);
    };
    $('sheet-title').addEventListener('input', function () {
      if (!openId || !App.store) return;
      skipSyncOnce = true;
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
    if ($('sheet-export')) $('sheet-export').onclick = exportOpenSheet;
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
      /* сработало автосохранение ячейки — DOM уже актуален, не отвлекаем
       * ввод перерисовкой списка и пересчётом масштаба */
      if (selfSaveRender) return;
      if (openId && !App.store.getSheet(openId)) openId = null;
      renderList();
      renderDetail(force);
    },
    onUnlock: function () {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      openId = null;
      gridState = null;
      skipSyncOnce = false;
      formulaInputs = [];
      invalidateZoomCache();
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
    zoom: function (pct) { if (pct !== undefined) setSheetZoom(pct); return sheetZoom; },
    evalMap: function (id) { var s = id ? App.store.getSheet(id) : (openId && App.store.getSheet(openId)); return s ? newCalc().map(s) : {}; },
    /* расчёт с видимым текстом ячеек: calc().text(лист, r, c) */
    calc: newCalc,
    exportXlsx: exportXlsx
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof globalThis !== 'undefined' ? globalThis : this);
