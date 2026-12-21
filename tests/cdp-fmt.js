/* NoteClean tests — cdp-fmt.js (запросы №4 + №14, порт 9357)
 * Форматирование текста заметки в новом составе UI (запрос №14):
 *  - тулбар #note-fmt: РОВНО 10 кнопок в порядке
 *    Ж, К, Ч, З | H, ==, aA | ссылка, 🖼 (image), Tx;
 *  - операции: Ж → **…**, К → *…* (курсив), Ч → __…__, З → ~~…~~,
 *    H → маркер заголовка в начале строки (+ повторное нажатие снимает),
 *    == → ==…==, aA → ПРОПИСНЫЕ ↔ строчные, ссылка → [текст]() с кареткой
 *    в скобках, Tx → снимает ** / __ / ~~ / ==;
 *  - Ctrl+B и Ctrl+I — горячие клавиши в теле заметки;
 *  - контекст-меню #fmt-ctx по правому клику на выделении:
 *    9 формат-пунктов + 5 буферных (Вырезать/Копировать/Вставить/
 *    Вставить изображение…/Выделить всё), закрытие по Esc и по клику вне;
 *  - убранные из UI операции NC.fmt.ul/ol/quote/code остаются в API;
 *  - предпросмотр (#note-preview): ** → <b>/<strong>, ==…== → <mark>,
 *    __…__ → <u>, сырых ** в HTML нет;
 *  - data-fmt="image" → pickImage(): сброс value + click по #note-img-file
 *    (без реального выбора файла — click перехватывается);
 *  - применённое форматирование переживает блокировку/повторный вход;
 *  - CONSOLE_ERRORS пуст. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9357;
const PW = 'fmt-pass-12345';
const R = makeReporter('cdp-fmt');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ожидаемый состав UI (запрос №14) */
const TB_EXPECT = ['bold', 'italic', 'underline', 'strike', 'heading', 'highlight', 'case', 'link', 'image', 'clear'];
const CTX_FMT_EXPECT = ['bold', 'italic', 'underline', 'strike', 'heading', 'highlight', 'case', 'link', 'clear'];
const CTX_ACT_EXPECT = ['cut', 'copy', 'paste', 'image', 'selectall'];

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-fmt-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  let cdp = null;

  const ev = (expr) => evalJs(cdp, expr);

  /* ---------- DOM-помощники ---------- */
  async function setBody(str) {
    await ev(`(function(){
      var ta = document.getElementById('note-body');
      ta.focus();
      ta.value = ${JSON.stringify(str)};
      ta.dispatchEvent(new Event('input', {bubbles: true}));
      return ta.value;
    })()`);
  }
  async function selectText(txt) {
    return ev(`(function(){
      var ta = document.getElementById('note-body');
      var i = ta.value.indexOf(${JSON.stringify(txt)});
      ta.focus();
      if (i < 0) return -1;
      ta.setSelectionRange(i, i + ${JSON.stringify(txt)}.length);
      return i;
    })()`);
  }
  async function caret(pos) {
    await ev(`(function(){
      var ta = document.getElementById('note-body');
      ta.focus(); ta.setSelectionRange(${pos}, ${pos});
      return true;
    })()`);
  }
  async function st() {
    return JSON.parse(await ev(`JSON.stringify((function(){
      var ta = document.getElementById('note-body');
      return {v: ta.value, s: ta.selectionStart, e: ta.selectionEnd};
    })())`));
  }
  async function clickFmt(op) {
    return ev(`(function(){
      var b = document.querySelector('#note-fmt button[data-fmt="${op}"]');
      if (!b) return false;
      b.click();
      return true;
    })()`);
  }
  async function rect(sel) {
    return JSON.parse(await ev(`JSON.stringify((function(){
      var e = document.querySelector(${JSON.stringify(sel)});
      if (!e) return null;
      var r = e.getBoundingClientRect();
      return {l: r.left, t: r.top, w: r.width, h: r.height};
    })())`));
  }
  async function rclick(x, y) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'right', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'right', clickCount: 1 });
  }
  async function lclick(x, y) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }
  async function pressKey(key, code, vk, modifiers) {
    const p = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: modifiers || 0 };
    await cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, p));
    await cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, p));
  }
  const ctxOpen = () => ev("!document.getElementById('fmt-ctx').classList.contains('hidden')");

  try {
    await sleep(2500);
    ({ cdp } = await connect(PORT));
    collectErrors(cdp).forEach((e) => errs.push(e));

    /* ---------- создание хранилища (гейт humanOk → nudge, запрос №9) ---------- */
    await waitFor(cdp, "document.getElementById('scr-create') && !document.getElementById('scr-create').classList.contains('hidden')");
    await ev("document.getElementById('cr-pw1').value='" + PW + "';" +
             "document.getElementById('cr-pw2').value='" + PW + "';");
    await nudge(cdp);
    await ev("document.getElementById('cr-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);

    /* ---------- новая заметка → открытый редактор ---------- */
    await ev("document.getElementById('btn-new-note').click()");
    await waitFor(cdp, "document.querySelector('.note-card') !== null");
    await ev("document.getElementById('note-title').value='Формат-тест';" +
             "document.getElementById('note-title').dispatchEvent(new Event('input',{bubbles:true}));");
    await sleep(300);

    /* ================= 1. тулбар ================= */
    const tbInfo = JSON.parse(await ev(`JSON.stringify((function(){
      var el = document.getElementById('note-fmt');
      if (!el) return {exists: false};
      var r = el.getBoundingClientRect();
      var cs = getComputedStyle(el);
      return {
        exists: true,
        hidden: el.classList.contains('hidden'),
        vis: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0,
        editor: !document.getElementById('editor').classList.contains('hidden'),
        n: el.querySelectorAll('button').length
      };
    })())`));
    R.check('тулбар #note-fmt присутствует и видим в редакторе открытой заметки',
      tbInfo.exists === true && tbInfo.hidden === false && tbInfo.vis === true && tbInfo.editor === true,
      JSON.stringify(tbInfo));

    const tbBtns = JSON.parse(await ev("JSON.stringify(Array.prototype.map.call(" +
      "document.querySelectorAll('#note-fmt button'), function (b) { return b.getAttribute('data-fmt'); }))"));
    R.check('тулбар содержит ровно 10 кнопок', tbBtns.length === 10, 'n=' + tbBtns.length);
    R.check('порядок/набор data-fmt: Ж,К,Ч,З | H,==,aA | ссылка,🖼,Tx',
      JSON.stringify(tbBtns) === JSON.stringify(TB_EXPECT), tbBtns.join(','));

    /* ================= 2. операции тулбара ================= */
    /* Ж → **…** */
    await setBody('простой текст для жирного');
    let found = await selectText('жирного');
    const dbgSel = await st();
    const dbgClick = await clickFmt('bold');
    let s1 = await st();
    R.check('Ж (bold): выделение оборачивается в **…**',
      found >= 0 && s1.v === 'простой текст для **жирного**',
      JSON.stringify({ found, sel: dbgSel, clicked: dbgClick, after: s1 }));

    /* К → *…* (курсив) */
    await setBody('строка для курсива');
    found = await selectText('курсива');
    await clickFmt('italic');
    s1 = await st();
    R.check('К (italic): выделение оборачивается в *…* (курсив)',
      found >= 0 && s1.v === 'строка для *курсива*', JSON.stringify(s1));

    /* Ч → __…__ (подчёркнутый) */
    await setBody('строка для подчёркнутого');
    found = await selectText('подчёркнутого');
    await clickFmt('underline');
    s1 = await st();
    R.check('Ч (underline): выделение оборачивается в __…__',
      found >= 0 && s1.v === 'строка для __подчёркнутого__', JSON.stringify(s1));

    /* З → ~~…~~ (зачёркнутый) */
    await setBody('строка для зачёркнутого');
    found = await selectText('зачёркнутого');
    await clickFmt('strike');
    s1 = await st();
    R.check('З (strike): выделение оборачивается в ~~…~~',
      found >= 0 && s1.v === 'строка для ~~зачёркнутого~~', JSON.stringify(s1));

    /* H → маркер заголовка в начале строки */
    await setBody('обычная строка заголовка');
    await caret(0);
    await clickFmt('heading');
    s1 = await st();
    R.check('H (heading): в начале строки появляется Markdown-маркер заголовка',
      /^#{1,6} \S/.test(s1.v) && s1.v.indexOf('обычная строка заголовка') > 0,
      JSON.stringify(s1.v));

    /* повторное нажатие H снимает маркер (toggle линейной операции) */
    await clickFmt('heading');
    s1 = await st();
    R.check('повторное нажатие H снимает маркер заголовка',
      s1.v === 'обычная строка заголовка', JSON.stringify(s1.v));

    /* == → ==…== */
    await setBody('текст для выделения цветом');
    found = await selectText('выделения');
    await clickFmt('highlight');
    s1 = await st();
    R.check('== (highlight): выделение оборачивается в ==…==',
      found >= 0 && s1.v === 'текст для ==выделения== цветом', JSON.stringify(s1));

    /* aA → ПРОПИСНЫЕ, повторное нажатие → строчные */
    await setBody('hello world привет');
    found = await selectText('hello world');
    await clickFmt('case');
    s1 = await st();
    R.check('aA (case): строчные → ПРОПИСНЫЕ',
      found >= 0 && s1.v === 'HELLO WORLD привет', JSON.stringify(s1.v));
    await clickFmt('case');
    s1 = await st();
    R.check('aA (case): повторное нажатие возвращает строчные',
      s1.v === 'hello world привет', JSON.stringify(s1.v));

    /* ссылка → [текст]() с кареткой внутри скобок */
    await setBody('текст ссылки здесь');
    found = await selectText('ссылки');
    await clickFmt('link');
    s1 = await st();
    const linkOk = found >= 0 && /\[[^\]]*\]\(\)/.test(s1.v) &&
      s1.s === s1.e && s1.v.charAt(s1.s - 1) === '(' && s1.v.charAt(s1.s) === ')';
    R.check('ссылка: [выделение]() и каретка внутри скобок адреса',
      linkOk, JSON.stringify({ v: s1.v, s: s1.s, e: s1.e }));

    /* Tx снимает **, __, ~~, == */
    await setBody('**жирный** __подчёркнутый__ ==выделение== ~~зачёркнутый~~');
    await ev("(function(){var ta=document.getElementById('note-body');ta.focus();ta.setSelectionRange(0,ta.value.length);return true;})()");
    await clickFmt('clear');
    s1 = await st();
    const txOk = s1.v.indexOf('**') < 0 && s1.v.indexOf('__') < 0 &&
      s1.v.indexOf('~~') < 0 && s1.v.indexOf('==') < 0 &&
      s1.v === 'жирный подчёркнутый выделение зачёркнутый';
    R.check('Tx: снимает форматирование (**, __, ~~, ==)', txOk, JSON.stringify(s1.v));

    /* ================= 3. горячие клавиши ================= */
    await setBody('горячая клавиша B');
    found = await selectText('горячая');
    await pressKey('b', 'KeyB', 66, 2); /* Ctrl+B */
    s1 = await st();
    R.check('Ctrl+B применяет жирный', found >= 0 && s1.v === '**горячая** клавиша B', JSON.stringify(s1.v));

    await setBody('горячая клавиша I');
    found = await selectText('горячая');
    await pressKey('i', 'KeyI', 73, 2); /* Ctrl+I */
    s1 = await st();
    R.check('Ctrl+I применяет курсив', found >= 0 && s1.v === '*горячая* клавиша I', JSON.stringify(s1.v));

    /* ================= 4. контекст-меню ================= */
    await setBody('выделение для контекстного меню');
    found = await selectText('выделение');
    let r = await rect('#note-body');
    R.check('textarea заметки имеет размер (можно тыкнуть правой кнопкой)',
      !!r && r.w > 40 && r.h > 40, JSON.stringify(r));
    await rclick(Math.round(r.l + r.w / 2), Math.round(r.t + r.h / 2));
    await sleep(300);

    let stSel = await st();
    const menuOpen = await ctxOpen();
    R.check('правый клик по выделению открывает #fmt-ctx (выделение не потеряно)',
      menuOpen === true && stSel.s < stSel.e && stSel.v.indexOf('выделение') === 0,
      JSON.stringify({ open: menuOpen, s: stSel.s, e: stSel.e }));

    const ctxItems = JSON.parse(await ev(`JSON.stringify(Array.prototype.map.call(
      document.querySelectorAll('#fmt-ctx button'), function (b) {
        return { fmt: b.getAttribute('data-fmt'), act: b.getAttribute('data-act'), t: b.textContent.trim() };
      }))`));
    const ctxFmt = ctxItems.filter((b) => b.fmt).map((b) => b.fmt);
    const ctxAct = ctxItems.filter((b) => b.act).map((b) => b.act);
    R.check('контекст-меню: ровно 9 формат-пунктов (набор соответствует UI)',
      ctxFmt.length === 9 && JSON.stringify(ctxFmt) === JSON.stringify(CTX_FMT_EXPECT), ctxFmt.join(','));
    R.check('контекст-меню: пункты буфера (Вырезать/Копировать/Вставить/Выделить всё…)',
      ctxAct.length === 5 && JSON.stringify(ctxAct) === JSON.stringify(CTX_ACT_EXPECT), ctxAct.join(','));
    const imgItem = ctxItems.filter((b) => b.act === 'image')[0];
    R.check('пункт «Вставить изображение…» присутствует в меню',
      !!imgItem && /Вставить изображение/i.test(imgItem.t), imgItem ? imgItem.t : 'нет');

    /* Esc закрывает меню */
    await pressKey('Escape', 'Escape', 27, 0);
    await sleep(250);
    R.check('Esc закрывает контекст-меню', (await ctxOpen()) === false);

    /* клик вне меню закрывает */
    await selectText('выделение');
    await rclick(Math.round(r.l + r.w / 2), Math.round(r.t + r.h / 2));
    await sleep(300);
    const openAgain = await ctxOpen();
    const outPt = JSON.parse(await ev(`JSON.stringify((function(){
      var m = document.getElementById('fmt-ctx').getBoundingClientRect();
      var t = document.getElementById('note-body').getBoundingClientRect();
      var x = t.left + 8, y = t.top + 8;
      if (x > m.left - 8 && x < m.right + 8 && y > m.top - 8 && y < m.bottom + 8) x = m.left - 16;
      var el = document.elementFromPoint(x, y);
      return {x: Math.round(x), y: Math.round(y), tag: el ? (el.tagName + (el.id ? '#' + el.id : '')) : 'none'};
    })())`));
    await lclick(outPt.x, outPt.y);
    await sleep(300);
    R.check('клик вне меню закрывает контекст-меню',
      openAgain === true && (await ctxOpen()) === false,
      JSON.stringify({ opened: openAgain, point: outPt }));

    /* ================= 5. убранные из UI операции остаются в API ================= */
    const api = JSON.parse(await ev(`JSON.stringify({
      ul: typeof NC.fmt.ul, ol: typeof NC.fmt.ol,
      quote: typeof NC.fmt.quote, code: typeof NC.fmt.code
    })`));
    R.check('NC.fmt.ul/ol/quote/code остаются функциями (убраны только из UI)',
      api.ul === 'function' && api.ol === 'function' && api.quote === 'function' && api.code === 'function',
      JSON.stringify(api));

    /* ================= 6. предпросмотр ================= */
    await setBody('**жирный** __подчёркнутый__ ==выделение==');
    await ev("document.getElementById('note-preview').click()");
    await sleep(300);
    const pv = JSON.parse(await ev(`JSON.stringify((function(){
      var md = document.getElementById('note-md');
      return {
        html: md.innerHTML,
        hidden: md.classList.contains('hidden'),
        fmtHidden: document.getElementById('note-fmt').classList.contains('hidden')
      };
    })())`));
    const html = pv.html || '';
    R.check('предпросмотр: жирный → <b>/<strong>', /<(b|strong)>жирный<\/(b|strong)>/.test(html), html.slice(0, 200));
    R.check('предпросмотр: ==…== → <mark>', /<mark>выделение<\/mark>/.test(html), html.slice(0, 200));
    R.check('предпросмотр: __…__ → <u>', /<u>подчёркнутый<\/u>/.test(html), html.slice(0, 200));
    R.check('предпросмотр: сырых ** в HTML нет', html.indexOf('**') < 0, html.slice(0, 200));
    await ev("document.getElementById('note-preview').click()");
    await sleep(300);

    /* ================= 7. вставка изображения (без реального файла) ================= */
    await setBody('место для картинки');
    /* перехватываем click у скрытого input: без этого Electron откроет
     * модальное окно выбора файла; value тоже под наблюдением */
    await ev(`(function(){
      var inp = document.getElementById('note-img-file');
      var spy = window.__imgSpy = { clicks: 0, clickOk: false, writes: [], cur: inp.value, fmtCalls: 0 };
      Object.defineProperty(inp, 'value', {
        configurable: true,
        get: function () { return spy.cur; },
        set: function (v) { spy.writes.push(String(v)); spy.cur = String(v); }
      });
      Object.defineProperty(inp, 'click', {
        configurable: true,
        value: function () { spy.clicks++; spy.clickOk = (this === inp); }
      });
      window.__origFmtApply = NC.fmt.apply;
      NC.fmt.apply = function (ta, op) { spy.fmtCalls++; return window.__origFmtApply.call(NC.fmt, ta, op); };
      return true;
    })()`);
    await clickFmt('image');
    await sleep(200);
    const spy = JSON.parse(await ev(`JSON.stringify((function(){
      var s = window.__imgSpy;
      var inp = document.getElementById('note-img-file');
      return {
        clicks: s.clicks, clickOk: s.clickOk, writes: s.writes, cur: s.cur,
        fmtCalls: s.fmtCalls, present: !!inp,
        accept: inp ? inp.getAttribute('accept') : '',
        type: inp ? inp.getAttribute('type') : ''
      };
    })())`));
    R.check('data-fmt="image" → pickImage(): value сброшен и клик по #note-img-file',
      spy.present === true && spy.type === 'file' && spy.clicks === 1 && spy.clickOk === true &&
      spy.writes.indexOf('') >= 0 && spy.cur === '',
      JSON.stringify(spy));
    R.check('кнопка 🖼 не уходит в NC.fmt (это pickImage, а не форматирование)',
      spy.fmtCalls === 0, 'fmtCalls=' + spy.fmtCalls);
    /* вернуть оригиналы */
    await ev(`(function(){
      var inp = document.getElementById('note-img-file');
      try { delete inp.value; } catch (e) {}
      try { delete inp.click; } catch (e) {}
      if (window.__origFmtApply) NC.fmt.apply = window.__origFmtApply;
      delete window.__imgSpy; delete window.__origFmtApply;
      return document.getElementById('note-img-file').value === '';
    })()`);

    /* ================= 8. сохранение: блокировка/повторный вход ================= */
    await setBody('сохраняемый текст в заметке');
    found = await selectText('сохраняемый');
    await clickFmt('bold');
    found = await selectText('текст');
    await clickFmt('highlight');
    await sleep(1700); /* автосохранение: input → 600 мс → commit */
    await nudge(cdp);
    await ev("document.getElementById('btn-lock').click()");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden')");
    await sleep(3600); /* humanOk истекает */
    await ev("document.getElementById('lk-pw').value='" + PW + "'");
    await nudge(cdp);
    await ev("document.getElementById('lk-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);
    await ev("(function(){var c=document.querySelector('.note-card'); if (c) c.click(); return true;})()");
    await sleep(700);
    const after = JSON.parse(await ev(`JSON.stringify((function(){
      var n = App.store.listNotes()[0];
      var ta = document.getElementById('note-body');
      return { body: n ? (n.body || '') : '', ta: ta.value, editor: !document.getElementById('editor').classList.contains('hidden') };
    })())`));
    R.check('форматирование пережило блокировку/повторный вход (в хранилище и в редакторе)',
      /сохраняемый/.test(after.body) && after.body.indexOf('**сохраняемый**') >= 0 &&
      after.body.indexOf('==текст==') >= 0 && after.ta.indexOf('**сохраняемый**') >= 0 &&
      after.editor === true,
      JSON.stringify(after).slice(0, 300));

    /* ================= 9. консоль ================= */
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
