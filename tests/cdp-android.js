/* NoteClean tests — cdp-android.js (партия адаптации под телефон, порт 9351)
 * Запрос №16: цвета APK и EXE одинаковые, отличаются только раскладкой:
 *  - экран 390×844 через Emulation.setDeviceMetricsOverride;
 *  - класс android навешивается вручную — Electron на Windows сообщает win;
 *  - нижняя панель навигации, короткие подписи data-short, синий акцент Office,
 *    сетка карточек, прозрачные контейнеры .panel, круглый FAB;
 *  - edge-to-edge инсеты --safe-* (панель 76 px, #main 24/3/76/11,
 *    тосты 86 px, экран входа 44 px);
 *  - фон канваса паутины #171717 и на Android, и на десктопе;
 *  - настройки: карточки r=8, primary светлый текст по синему фону;
 *  - размер карточек меняется настройкой cardSize (запрос №25);
 *  - обратный откат на десктоп после снятия класса android. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9351;
const PW = 'android-pass-123';
const R = makeReporter('cdp-android');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-android-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  let cdp = null;
  try {
    await sleep(2500);
    const conn = await connect(PORT);
    cdp = conn.cdp;
    collectErrors(cdp).forEach((e) => errs.push(e));

    /* выражение → объект (все выражения возвращают JSON.stringify) */
    const q = (expr) => evalJs(cdp, expr).then((s) => JSON.parse(s));

    /* ---------- создание хранилища (nudge → humanOk, запрос №9) ---------- */
    await waitFor(cdp, "document.getElementById('scr-create') && !document.getElementById('scr-create').classList.contains('hidden')");
    await evalJs(cdp, "document.getElementById('cr-pw1').value='" + PW + "';" +
                      "document.getElementById('cr-pw2').value='" + PW + "';");
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('cr-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);

    /* ---------- экран 390×844 + класс android ---------- */
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 844, deviceScaleFactor: 1, mobile: false
    });
    await evalJs(cdp, "document.body.classList.add('android')");
    await sleep(400);

    /* ---------- две заметки (иначе карточек нет — см. журнал Сессии 16) ---------- */
    async function newNote(title) {
      await nudge(cdp);
      await evalJs(cdp, "document.getElementById('btn-new-note').click()");
      await waitFor(cdp, "document.getElementById('editor') && !document.getElementById('editor').classList.contains('hidden')");
      await evalJs(cdp, "(function(){var t=document.getElementById('note-title');" +
        "t.value=" + JSON.stringify(title) + ";" +
        "t.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await sleep(300);
      await evalJs(cdp, "document.getElementById('ed-back').click()");
      await sleep(300);
    }
    await newNote('Андроид-1');
    await newNote('Андроид-2');

    /* ================= (1) нижняя панель и навигация ================= */
    const sb = await q(`JSON.stringify((function () {
      var cs = getComputedStyle(document.getElementById('sidebar'));
      return { pos: cs.position, bottom: cs.bottom, height: cs.height };
    })())`);
    R.check('#sidebar position: fixed', sb.pos === 'fixed', sb.pos);
    R.check('#sidebar bottom: 0', sb.bottom === '0px', sb.bottom);
    R.check('#sidebar высота 56px (без safe-bottom)', sb.height === '56px', sb.height);

    const nav = await q(`JSON.stringify((function () {
      var cs = getComputedStyle(document.querySelector('#sidebar nav'));
      return { display: cs.display, dir: cs.flexDirection };
    })())`);
    R.check('nav — display: flex', nav.display === 'flex', nav.display);
    R.check('nav — flex-direction: row', nav.dir === 'row', nav.dir);

    const mainPb = await q("JSON.stringify({pb: getComputedStyle(document.getElementById('main')).paddingBottom})");
    R.check('#main padding-bottom ≈ 76px', Math.abs(parseFloat(mainPb.pb) - 76) < 0.5, mainPb.pb);

    /* ================= (2) короткие подписи и акцент ================= */
    const lab = await q(`JSON.stringify((function () {
      var b = document.querySelector('#sidebar nav button.active');
      var l = b && b.querySelector('.nav-label');
      if (!l) return null;
      var a = getComputedStyle(l, '::after');
      return {
        afterFs: a.fontSize, ownFs: getComputedStyle(l).fontSize,
        afterText: (a.content || '').replace(/"/g, ''),
        short: l.getAttribute('data-short'),
        color: getComputedStyle(b).color
      };
    })())`);
    R.check('активный пункт: подпись data-short, шрифт ::after не 0 (исходный 0px)',
      !!lab && lab.afterFs !== '0px' && lab.afterFs !== '' && lab.ownFs === '0px',
      lab && ('after=' + lab.afterFs + ' own=' + lab.ownFs));
    R.check('текст подписи совпадает с data-short',
      !!lab && lab.afterText === lab.short, lab && (lab.afterText + ' ≠ ' + lab.short));
    R.check('активный пункт — rgb(15,108,189) (акцент Office, как в EXE)',
      !!lab && lab.color === 'rgb(15, 108, 189)', lab && lab.color);

    const accent = await q(`JSON.stringify((function () {
      var d = document.createElement('div');
      d.style.setProperty('color', 'var(--accent)');
      document.body.appendChild(d);
      var c = getComputedStyle(d).color;
      d.parentNode.removeChild(d);
      return { c: c };
    })())`);
    R.check('CSS-переменная --accent = rgb(15,108,189)', accent.c === 'rgb(15, 108, 189)', accent.c);

    /* ================= (3) карточки и панели ================= */
    const cards = await q(`JSON.stringify((function () {
      var el = document.getElementById('note-cards');
      var cs = getComputedStyle(el);
      return { display: cs.display, cols: cs.gridTemplateColumns, n: el.children.length,
               editing: document.body.classList.contains('editing') };
    })())`);
    R.check('.cards — display: grid', cards.display === 'grid', cards.display);
    const nCols = String(cards.cols || '').split(' ').filter((s) => s.length).length;
    R.check('.cards — 2 колонки (390 px)', nCols === 2 && !cards.editing && cards.n >= 2,
      'cols=' + cards.cols + ' cards=' + cards.n + ' editing=' + cards.editing);

    const card = await q(`JSON.stringify((function () {
      var c = document.querySelector('#note-cards .note-card:not(.active)');
      if (!c) return null;
      return { bg: getComputedStyle(c).backgroundColor };
    })())`);
    R.check('фон карточки заметки rgb(51,51,51) — как в EXE',
      !!card && card.bg === 'rgb(51, 51, 51)', card && card.bg);

    const panel = await q("JSON.stringify({bg: getComputedStyle(document.querySelector('.notes-list.panel')).backgroundColor})");
    R.check('контейнер .panel прозрачен rgba(0,0,0,0)',
      panel.bg === 'rgba(0, 0, 0, 0)', panel.bg);

    /* ================= (4) FAB ================= */
    const fab = await q(`JSON.stringify((function () {
      var b = document.getElementById('btn-new-note');
      var cs = getComputedStyle(b);
      var r = b.getBoundingClientRect();
      return {
        pos: cs.position, radius: cs.borderRadius, w: r.width, h: r.height,
        bg: cs.backgroundColor, color: cs.color, display: cs.display,
        vis: cs.visibility, hidden: b.classList.contains('hidden'),
        top: r.top, bottom: r.bottom, left: r.left, right: r.right,
        iw: window.innerWidth, ih: window.innerHeight
      };
    })())`);
    R.check('#btn-new-note position: fixed', fab.pos === 'fixed', fab.pos);
    R.check('#btn-new-note border-radius: 50%', fab.radius === '50%', fab.radius);
    R.check('#btn-new-note 56×56', fab.w === 56 && fab.h === 56, fab.w + '×' + fab.h);
    R.check('#btn-new-note фон rgb(15,108,189)', fab.bg === 'rgb(15, 108, 189)', fab.bg);
    R.check('#btn-new-note «+» светлый rgb(255,255,255)', fab.color === 'rgb(255, 255, 255)', fab.color);
    R.check('#btn-new-note виден на экране',
      !fab.hidden && fab.display !== 'none' && fab.vis !== 'hidden' && fab.w > 0 &&
      fab.top >= -1 && fab.left >= -1 && fab.bottom <= fab.ih + 1 && fab.right <= fab.iw + 1,
      JSON.stringify(fab));

    /* ================= (5) edge-to-edge инсеты ================= */
    await evalJs(cdp, `(function () {
      var s = document.documentElement.style;
      s.setProperty('--safe-top', '24px');
      s.setProperty('--safe-right', '3px');
      s.setProperty('--safe-bottom', '20px');
      s.setProperty('--safe-left', '11px');
    })()`);
    await sleep(400);

    const ins = await q(`JSON.stringify((function () {
      var m = getComputedStyle(document.getElementById('main'));
      var t = getComputedStyle(document.getElementById('toasts'));
      var c = getComputedStyle(document.getElementById('scr-create'));
      return {
        sbh: getComputedStyle(document.getElementById('sidebar')).height,
        top: m.paddingTop, right: m.paddingRight, bottom: m.paddingBottom, left: m.paddingLeft,
        toasts: t.bottom, screen: c.paddingTop
      };
    })())`);
    R.check('инсеты: нижняя панель 56+20 = 76px', ins.sbh === '76px', ins.sbh);
    R.check('инсеты: #main padding 24/3/96/11',
      ins.top === '24px' && ins.right === '3px' && ins.bottom === '96px' && ins.left === '11px',
      [ins.top, ins.right, ins.bottom, ins.left].join('/'));
    R.check('инсеты: #toasts bottom ≈ 86px', Math.abs(parseFloat(ins.toasts) - 86) < 0.5, ins.toasts);
    R.check('инсеты: экран входа padding-top ≈ 44px',
      Math.abs(parseFloat(ins.screen) - 44) < 0.5, ins.screen);

    /* ================= (6) настройки: карточки и primary ================= */
    await evalJs(cdp, "App.navigate('settings')");
    await waitFor(cdp, "!document.getElementById('view-settings').classList.contains('hidden')");
    await sleep(300);
    const st = await q(`JSON.stringify((function () {
      var p = document.querySelector('.settings-col > .panel');
      var b = document.getElementById('st-apply-sec');
      return {
        radius: p ? getComputedStyle(p).borderTopLeftRadius : '',
        btnColor: b ? getComputedStyle(b).color : '',
        btnBg: b ? getComputedStyle(b).backgroundColor : ''
      };
    })())`);
    R.check('настройки: секция-карточка border-radius 8px',
      st.radius === '8px', st.radius);
    R.check('настройки: primary — светлый текст по синему фону',
      st.btnColor === 'rgb(255, 255, 255)' && st.btnBg === 'rgb(15, 108, 189)',
      st.btnColor + ' / ' + st.btnBg);

    /* ================= (7) фон канваса паутины ================= */
    async function canvasPx() {
      return q(`JSON.stringify((function () {
        var cv = document.getElementById('graph-canvas');
        if (!cv || !cv.width || !cv.height) return null;
        var ctx = cv.getContext('2d');
        var pts = [[1, 1], [cv.width - 2, 1], [1, cv.height - 2], [cv.width - 2, cv.height - 2]];
        return pts.map(function (p) {
          var d = ctx.getImageData(p[0], p[1], 1, 1).data;
          return [d[0], d[1], d[2], d[3]];
        });
      })())`);
    }
    function samePx(px, rgb) {
      return Array.isArray(px) && px.length === 4 &&
        px.every((p) => p[0] === rgb[0] && p[1] === rgb[1] && p[2] === rgb[2] && p[3] === 255);
    }
    await evalJs(cdp, "App.navigate('graph')");
    await waitFor(cdp, `(function(){
      var cv = document.getElementById('graph-canvas');
      if (!cv || !cv.width) return false;
      var d = cv.getContext('2d').getImageData(1, 1, 1, 1).data;
      return d[3] === 255;
    })()`, 20000);
    await sleep(300);
    const pxAndroid = await canvasPx();
    R.check('канвас паутины на android — rgb(23,23,23)', samePx(pxAndroid, [23, 23, 23]),
      JSON.stringify(pxAndroid));

    /* ================= (8) обратный откат на десктоп ================= */
    await evalJs(cdp, "document.body.classList.remove('android'); NC.ui.render('graph', true);");
    await sleep(400);
    const pxDesk = await canvasPx();
    R.check('канвас без класса android — тоже rgb(23,23,23)', samePx(pxDesk, [23, 23, 23]),
      JSON.stringify(pxDesk));

    /* запрос №25: размер карточек регулируется настройкой cardSize */
    const cardSizes = JSON.parse(await evalJs(cdp, `JSON.stringify((function(){
      document.body.classList.add('android');
      App.navigate('notes');
      function cols(v){
        App.setCardSize(v);
        var cs = getComputedStyle(document.getElementById('note-cards'));
        var card = document.querySelector('#note-cards .note-card');
        return { v: v, cols: cs.gridTemplateColumns,
                 min: getComputedStyle(document.body).getPropertyValue('--card-min').trim(),
                 w: card ? Math.round(card.getBoundingClientRect().width) : 0,
                 fw: card ? getComputedStyle(card.querySelector('.t')).fontSize : '' };
      }
      var out = [cols('small'), cols('medium'), cols('large')];
      App.setCardSize('medium');
      document.body.classList.remove('android');
      return out;
    })())`));
    R.check('cardSize меняет ширину карточек (small/medium/large)',
      cardSizes[0].min !== cardSizes[1].min && cardSizes[1].min !== cardSizes[2].min,
      JSON.stringify(cardSizes.map((c) => c.min)));
    R.check('средние и крупные карточки заметно отличаются по ширине и кеглю',
      cardSizes[0].w < cardSizes[1].w && cardSizes[1].w + 20 < cardSizes[2].w &&
      cardSizes[0].fw !== cardSizes[2].fw,
      JSON.stringify(cardSizes.map((c) => ({ w: c.w, fw: c.fw }))));
    await sleep(200);

    /* ---------- (8) редактор: до низа и под клавиатуру (№32) ---------- */
    await evalJs(cdp, "document.body.classList.add('android'); App.navigate('notes')");
    await waitFor(cdp, "!document.getElementById('view-notes').classList.contains('hidden')");
    await sleep(300);
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('btn-new-note').click()");
    await waitFor(cdp, "!document.getElementById('editor').classList.contains('hidden')");
    await sleep(300);
    const edFill = await q(`JSON.stringify((function(){
      var panel = document.querySelector('.notes-editor');
      var cs = getComputedStyle(panel);
      var contentH = panel.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      var ed = document.getElementById('editor');
      var body = document.getElementById('note-body');
      var br = body.getBoundingClientRect(), pr = panel.getBoundingClientRect();
      return { edH: ed.getBoundingClientRect().height, contentH: contentH,
               bodyH: br.height, bodyBottom: br.bottom, panelContentBottom: pr.bottom - parseFloat(cs.paddingBottom) };
    })())`);
    R.check('№32: редактор занимает всю высоту панели',
      Math.abs(edFill.edH - edFill.contentH) < 2 && edFill.bodyH > 250,
      JSON.stringify(edFill));

    /* строка «Изменено…» полностью над нижней навигацией (фикс обрезки) */
    const edMeta = await q(`JSON.stringify((function(){
      var main = getComputedStyle(document.getElementById('main'));
      var sb = document.getElementById('sidebar').getBoundingClientRect();
      var meta = document.getElementById('note-meta').getBoundingClientRect();
      var body = document.getElementById('note-body').getBoundingClientRect();
      return { pb: main.paddingBottom, navTop: sb.top, navH: sb.height,
               metaTop: meta.top, metaBottom: meta.bottom, bodyBottom: body.bottom,
               ih: window.innerHeight };
    })())`);
    R.check('Android: строка «Изменено…» и низ поля целиком над нижней навигацией (не обрезаются)',
      parseFloat(edMeta.pb) >= 76 && edMeta.metaBottom <= edMeta.navTop + 0.5 &&
      edMeta.bodyBottom <= edMeta.metaTop + 0.5 && edMeta.metaBottom <= edMeta.ih + 0.5,
      JSON.stringify(edMeta));

    await evalJs(cdp, `(function(){
      document.documentElement.style.setProperty('--kb', '300px');
      document.body.classList.add('kb-open');
    })()`);
    await sleep(300);
    const edKb = await q(`JSON.stringify((function(){
      var main = getComputedStyle(document.getElementById('main'));
      var sb = getComputedStyle(document.getElementById('sidebar'));
      var body = document.getElementById('note-body').getBoundingClientRect();
      return { pb: main.paddingBottom, sb: sb.display, bodyBottom: body.bottom,
               bodyH: body.height, ih: window.innerHeight };
    })())`);
    R.check('№32: при клавиатуре поле подгоняется и заканчивается над ней',
      Math.abs(parseFloat(edKb.pb) - 300) < 0.5 && edKb.sb === 'none' &&
      edKb.bodyH < edFill.bodyH && edKb.bodyBottom <= (edKb.ih - 300 + 1) &&
      edKb.bodyBottom > (edKb.ih - 300 - 150),
      JSON.stringify(edKb));
    /* ---------- модалки подстраиваются под клавиатуру ---------- */
    await evalJs(cdp, `(function(){
      var body = document.createElement('div');
      body.innerHTML = '<p>Подтвердите пароль профиля — он будет зашифрован ключом Android Keystore.</p>' +
        '<label>Пароль<input id="test-modal-pw" type="password"></label>';
      window.__kbModal = App.modal({ title: 'Включить вход по биометрии', body: body,
        actions: [{ label: 'Отмена' }, { label: 'Включить', primary: true }] });
      return true;
    })()`);
    await sleep(250);
    const modalKb = await q(`JSON.stringify((function(){
      var back = document.querySelector('#modals .modal-back');
      var m = back.querySelector('.modal');
      var btns = m.querySelectorAll('.actions button');
      var br = back.getBoundingClientRect(), mr = m.getBoundingClientRect();
      var okr = btns[btns.length - 1].getBoundingClientRect();
      return { backBottom: br.bottom, mTop: mr.top, mBottom: mr.bottom, mH: mr.height,
               okTop: okr.top, okBottom: okr.bottom, ih: window.innerHeight, kb: 300,
               scrollable: m.scrollHeight > m.clientHeight };
    })())`);
    R.check('окно с полем ввода под клавиатурой: низ над клавиатурой, кнопка видна',
      Math.abs(modalKb.backBottom - (modalKb.ih - modalKb.kb)) < 1 &&
      modalKb.mTop >= 0 && modalKb.mBottom <= modalKb.ih - modalKb.kb + 1 &&
      modalKb.okTop >= 0 && modalKb.okBottom <= modalKb.ih - modalKb.kb + 1,
      JSON.stringify(modalKb));

    await evalJs(cdp, `(function(){
      window.__kbModal2 = App.modal({ title: 'Длинное окно', body: '<p>Строка</p>'.repeat(40) });
      return true;
    })()`);
    await sleep(250);
    const modalTall = await q(`JSON.stringify((function(){
      var m = document.querySelector('#modals .modal-back:last-child .modal');
      var mr = m.getBoundingClientRect();
      return { mTop: mr.top, mBottom: mr.bottom, mH: mr.height, sh: m.scrollHeight,
               ch: m.clientHeight, ih: window.innerHeight, kb: 300 };
    })())`);
    R.check('длинное окно при клавиатуре целиком над ней и прокручивается внутри',
      modalTall.mTop >= 0 && modalTall.mBottom <= modalTall.ih - modalTall.kb + 1 &&
      modalTall.mH <= modalTall.ih - modalTall.kb && modalTall.sh > modalTall.ch,
      JSON.stringify(modalTall));
    await evalJs(cdp, "window.__kbModal2.close(); window.__kbModal.close(); true");
    await sleep(150);

    await evalJs(cdp, `(function(){
      document.body.classList.remove('kb-open');
      document.documentElement.style.removeProperty('--kb');
      document.getElementById('ed-back').click();
      document.body.classList.remove('android');
    })()`);
    await sleep(300);

    await evalJs(cdp, `(function () {
      var s = document.documentElement.style;
      s.setProperty('--safe-top', '0px');
      s.setProperty('--safe-right', '0px');
      s.setProperty('--safe-bottom', '0px');
      s.setProperty('--safe-left', '0px');
    })()`);
    await evalJs(cdp, "App.navigate('notes')");
    await waitFor(cdp, "!document.getElementById('view-notes').classList.contains('hidden')");
    await sleep(300);

    const back = await q(`JSON.stringify((function () {
      var sbCs = getComputedStyle(document.getElementById('sidebar'));
      var cardsCs = getComputedStyle(document.getElementById('note-cards'));
      var d = document.createElement('div');
      d.style.setProperty('color', 'var(--accent)');
      document.body.appendChild(d);
      var accent = getComputedStyle(d).color;
      d.parentNode.removeChild(d);
      var l = document.querySelector('#sidebar nav button.active .nav-label');
      return {
        sbPos: sbCs.position, cards: cardsCs.display, accent: accent,
        labelFs: l ? getComputedStyle(l).fontSize : '',
        fabPos: getComputedStyle(document.getElementById('btn-new-note')).position
      };
    })())`);
    R.check('откат: sidebar position static', back.sbPos === 'static', back.sbPos);
    R.check('откат: .cards display flex', back.cards === 'flex', back.cards);
    R.check('откат: --accent = rgb(15,108,189)', back.accent === 'rgb(15, 108, 189)', back.accent);
    R.check('откат: подписи полные, font-size 13px', back.labelFs === '13px', back.labelFs);
    R.check('откат: #btn-new-note снова static', back.fabPos === 'static', back.fabPos);

    /* ================= (8b) экран входа под клавиатурой (Android) ================= */
    await evalJs(cdp, "document.body.classList.add('android')");
    await evalJs(cdp, "App.lock(false)");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden') && App.vault === null", 20000);
    await sleep(400);
    await evalJs(cdp, `(function () {
      document.documentElement.style.setProperty('--kb', '300px');
      document.body.classList.add('kb-open');
      var p = document.getElementById('lk-pw');
      if (p) p.focus();
      return true;
    })()`);
    await sleep(400);
    const lockKb = await q(`JSON.stringify((function () {
      var scr = document.getElementById('scr-lock');
      var card = scr.querySelector('.card');
      var pw = document.getElementById('lk-pw');
      var go = document.getElementById('lk-go');
      var cr = card.getBoundingClientRect(), pr = pw.getBoundingClientRect(), gr = go.getBoundingClientRect();
      var scs = getComputedStyle(scr);
      return { top: cr.top, bottom: cr.bottom, cardH: cr.height, pwTop: pr.top, pwBottom: pr.bottom,
               goTop: gr.top, goBottom: gr.bottom, ih: window.innerHeight, kb: 300,
               padBottom: scs.paddingBottom, overflow: scs.overflowY, sh: scr.scrollHeight, ch: scr.clientHeight,
               scrollTop: scr.scrollTop, pwDisplay: getComputedStyle(pw).display };
    })())`);
    R.check('экран входа (Android): при клавиатуре карточка, поле пароля и кнопка «Войти» над клавиатурой',
      lockKb.pwDisplay !== 'none' && lockKb.pwTop >= 0 && lockKb.pwBottom <= lockKb.ih - lockKb.kb + 1 &&
      lockKb.goTop >= 0 && lockKb.goBottom <= lockKb.ih - lockKb.kb + 1 &&
      lockKb.top >= -1 && lockKb.bottom <= lockKb.ih - lockKb.kb + 1 &&
      parseFloat(lockKb.padBottom) >= lockKb.kb + 10 - 0.5,
      JSON.stringify(lockKb));
    R.check('экран входа (Android): контейнер входа прокручивается (overflow auto)',
      lockKb.overflow === 'auto', JSON.stringify({ overflow: lockKb.overflow, sh: lockKb.sh, ch: lockKb.ch }));
    await evalJs(cdp, `(function () {
      document.body.classList.remove('kb-open');
      document.documentElement.style.removeProperty('--kb');
      return true;
    })()`);
    await sleep(200);

    /* ================= (8c) выбор файла: фото vs файлы (импорт vault.nce) ================= */
    const mainSrc = (() => {
      try {
        return fs.readFileSync(path.join(__dirname, '..', 'Note_clean_(android)', 'app', 'src', 'main', 'java', 'local', 'noteclean', 'MainActivity.java'), 'utf8');
      } catch (e) { return ''; }
    })();
    R.check('Android выбор файла: onShowFileChooser учитывает accept (фото → галерея, vault.nce/ключ → файлы)',
      mainSrc.indexOf('getAcceptTypes') >= 0 && mainSrc.indexOf('"*/*"') >= 0 && mainSrc.indexOf('vault.nce') >= 0);

    /* ================= (9) консоль ================= */
    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
  }

  const pass = R.summary();
  process.exit(pass ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
