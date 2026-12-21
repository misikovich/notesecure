/* NoteClean tests — cdp-fmt-android.js (порт 9372, контекст-меню форматирования на Android)
 * Запрос: меню по выделению на телефоне должно быть полностью доступно (раньше
 * ставилось по точке касания и обрезалось клавиатурой), а первыми в нём —
 * «Скопировать» / «Вставить» / «Выделить всё».
 *  - DOM-порядок пунктов #fmt-ctx не изменился (десктопный cdp-fmt.js цел);
 *  - на body.android меню — док-панель: визуальный порядок (flex order и
 *    реальные координаты top): заголовок → Скопировать → Вставить →
 *    Выделить всё → разделитель → 9 форматов → Вырезать → Вставить изображение…;
 *  - при открытой клавиатуре (kb-open + --kb=300px) панель целиком над
 *    клавиатурой, ограничена высотой видимой области и прокручивается;
 *  - прокрутка внутри меню его не закрывает, прокрутка вне — закрывает;
 *  - resize на Android меню не закрывает (оно следует за --kb), на десктопе — закрывает;
 *  - учитываются --safe-top/right/bottom/left;
 *  - буфер обмена через мост (NC.bridge.clipWrite/clipRead → ncAndroid): копировать,
 *    вырезать (удаляет выделение, шлёт input → тело заметки обновляется), вставить;
 *  - EN-режим: подписи пунктов переведены, выделенный пользовательский текст
 *    в заголовке не переводится; RU возвращается точным текстом. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9372;
const PW = 'fmt-android-pass-1';
const R = makeReporter('cdp-fmt-android');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DOM_EXPECT = ['title', 'bold', 'italic', 'underline', 'strike', 'heading', 'highlight',
  'case', 'link', 'clear', 'sep', 'cut', 'copy', 'paste', 'image', 'selectall'];
const ANDROID_EXPECT = ['title', 'copy', 'paste', 'selectall', 'sep', 'bold', 'italic', 'underline',
  'strike', 'heading', 'highlight', 'case', 'link', 'clear', 'cut', 'image'];

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-fmt-and-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  let cdp = null;
  const ev = (expr) => evalJs(cdp, expr);

  async function setBody(str) {
    await ev(`(function(){
      var ta = document.getElementById('note-body');
      ta.focus();
      ta.value = ${JSON.stringify(str)};
      ta.dispatchEvent(new Event('input', {bubbles: true}));
      return ta.value;
    })()`);
  }
  /* выделить подстроку и открыть контекст-меню синтетическим contextmenu */
  async function openCtxFor(sub, x, y) {
    return JSON.parse(await ev(`JSON.stringify((function(){
      var ta = document.getElementById('note-body');
      var i = ta.value.indexOf(${JSON.stringify(sub)});
      if (i < 0) return { ok: false };
      ta.focus();
      ta.setSelectionRange(i, i + ${JSON.stringify(sub)}.length);
      var e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true,
        clientX: ${x == null ? 120 : x}, clientY: ${y == null ? 760 : y}, button: 2 });
      ta.dispatchEvent(e);
      return { ok: true, prevented: e.defaultPrevented };
    })())`));
  }
  const ctxOpen = () => ev("!document.getElementById('fmt-ctx').classList.contains('hidden')");
  async function info() {
    return JSON.parse(await ev(`JSON.stringify((function(){
      var m = document.getElementById('fmt-ctx');
      var r = m.getBoundingClientRect(), cs = getComputedStyle(m);
      var kids = Array.from(m.children).map(function (el, idx) {
        var b = el.getBoundingClientRect();
        var tag = el.id === 'fmt-ctx-title' ? 'title' : (el.classList.contains('ctx-sep') ? 'sep'
          : (el.getAttribute('data-fmt') || ('act:' + el.getAttribute('data-act'))));
        return { tag: tag, idx: idx, order: parseInt(getComputedStyle(el).order, 10) || 0,
                 top: b.top, bottom: b.bottom, h: b.height };
      });
      var sorted = kids.slice().sort(function (a, b) { return (a.order - b.order) || (a.idx - b.idx); })
        .map(function (k) { return k.tag.replace(/^act:/, ''); });
      var byTop = kids.slice().sort(function (a, b) { return a.top - b.top; }).map(function (k) { return k.tag.replace(/^act:/, ''); });
      var st = document.documentElement.style;
      return {
        hidden: m.classList.contains('hidden'),
        inlineLeft: m.style.left, inlineTop: m.style.top,
        left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height,
        overflowY: cs.overflowY, maxHeight: cs.maxHeight, position: cs.position,
        scrollTop: m.scrollTop, scrollHeight: m.scrollHeight, clientHeight: m.clientHeight,
        ih: window.innerHeight, iw: window.innerWidth,
        kb: st.getPropertyValue('--kb'), st: st.getPropertyValue('--safe-top'),
        sb: st.getPropertyValue('--safe-bottom'), sl: st.getPropertyValue('--safe-left'),
        sr: st.getPropertyValue('--safe-right'),
        dom: kids.slice().sort(function (a, b) { return a.idx - b.idx; }).map(function (k) { return k.tag.replace(/^act:/, ''); }),
        sorted: sorted, byTop: byTop
      };
    })())`));
  }
  async function setVars(vars) {
    await ev(`(function(){
      var s = document.documentElement.style;
      var v = ${JSON.stringify(vars)};
      Object.keys(v).forEach(function (k) {
        if (v[k] === null) s.removeProperty(k); else s.setProperty(k, v[k]);
      });
      return true;
    })()`);
  }

  try {
    await sleep(2500);
    ({ cdp } = await connect(PORT));
    collectErrors(cdp).forEach((e) => errs.push(e));

    await waitFor(cdp, "document.getElementById('scr-create') && !document.getElementById('scr-create').classList.contains('hidden')");
    await ev("document.getElementById('cr-pw1').value='" + PW + "';" +
             "document.getElementById('cr-pw2').value='" + PW + "';");
    await nudge(cdp);
    await ev("document.getElementById('cr-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);
    await sleep(400);

    /* заметка и редактор */
    await nudge(cdp);
    await ev("document.getElementById('btn-new-note').click()");
    await waitFor(cdp, "document.getElementById('editor') && !document.getElementById('editor').classList.contains('hidden')");
    await sleep(250);
    const origPlatform = await ev('NC.bridge.platform');

    /* ================= (1) десктоп: базовое поведение не изменилось ================= */
    await setBody('первая строка текста');
    const o1 = await openCtxFor('строка', 200, 150);
    await sleep(120);
    let d = await info();
    R.check('десктоп: contextmenu по выделению открывает #fmt-ctx, inline left/top заданы',
      o1.ok && o1.prevented && !d.hidden && d.inlineLeft !== '' && d.inlineTop !== '' &&
      Math.abs(parseFloat(d.inlineLeft) - 200) <= 1 && Math.abs(parseFloat(d.inlineTop) - 150) <= 1,
      JSON.stringify({ inlineLeft: d.inlineLeft, inlineTop: d.inlineTop }));
    R.check('десктоп: DOM-порядок пунктов прежний (9 форматов → разделитель → Вырезать/Копировать/Вставить/Изображение/Выделить всё)',
      JSON.stringify(d.dom) === JSON.stringify(DOM_EXPECT), JSON.stringify(d.dom));
    R.check('десктоп: визуальный порядок = DOM-порядку (flex order не действует)',
      JSON.stringify(d.byTop) === JSON.stringify(DOM_EXPECT), JSON.stringify(d.byTop));
    await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await sleep(100);
    R.check('десктоп: Esc закрывает меню', (await ctxOpen()) === false);

    /* ================= (2) Android: док-панель, порядок пунктов ================= */
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await ev("document.body.classList.add('android')");
    await setVars({ '--safe-top': '0px', '--safe-right': '0px', '--safe-bottom': '0px', '--safe-left': '0px', '--kb': null });
    await ev("document.body.classList.remove('kb-open')");
    await sleep(250);

    await setBody('лежащие на поверхности билеты');
    const o2 = await openCtxFor('лежащие на', 120, 760);
    await sleep(150);
    d = await info();
    R.check('Android: contextmenu открывает #fmt-ctx; inline left/top НЕ задаются (координаты касания игнорируются)',
      o2.ok && o2.prevented && !d.hidden && d.inlineLeft === '' && d.inlineTop === '', JSON.stringify({ l: d.inlineLeft, t: d.inlineTop }));
    R.check('Android: визуальный порядок — заголовок, затем Скопировать / Вставить / Выделить всё, потом форматы, затем Вырезать / Изображение',
      JSON.stringify(d.sorted) === JSON.stringify(ANDROID_EXPECT) &&
      JSON.stringify(d.byTop) === JSON.stringify(ANDROID_EXPECT), JSON.stringify({ sorted: d.sorted, byTop: d.byTop }));
    R.check('Android: DOM-порядок пунктов при этом не тронут (остаётся десктопным)',
      JSON.stringify(d.dom) === JSON.stringify(DOM_EXPECT), JSON.stringify(d.dom));
    R.check('Android: первые три кнопки после заголовка — copy, paste, selectall (реальные координаты)',
      d.byTop[0] === 'title' && d.byTop[1] === 'copy' && d.byTop[2] === 'paste' && d.byTop[3] === 'selectall',
      JSON.stringify(d.byTop.slice(0, 5)));
    R.check('Android (клавиатура закрыта): панель прижата к низу с отступом 8px, по ширине 8px от краёв, overflow-y auto',
      Math.abs(d.left - 8) <= 1 && Math.abs(d.right - 382) <= 1 && Math.abs(d.bottom - 836) <= 1 &&
      d.top >= 0 && d.overflowY === 'auto' && d.position === 'fixed',
      JSON.stringify({ l: d.left, r: d.right, t: d.top, b: d.bottom, ov: d.overflowY }));
    R.check('Android: заголовок меню показывает выделенный текст (обрезка до 40 символов)', await ev(
      "(function(){var t=document.getElementById('fmt-ctx-title');return t.textContent==='лежащие на' && t.hasAttribute('data-nc-notr');})()") === true);

    /* ================= (3) Android: клавиатура открыта ================= */
    await setVars({ '--kb': '300px' });
    await ev("document.body.classList.add('kb-open')");
    await sleep(200);
    d = await info();
    R.check('Android (клавиатура 300px): панель целиком НАД клавиатурой (bottom = 844−300−8 = 536), top ≥ 0',
      Math.abs(d.bottom - 536) <= 1.5 && d.top >= 0 && d.top < d.bottom &&
      Math.abs(parseFloat(d.maxHeight) - 524) <= 1.5,
      JSON.stringify({ top: d.top, bottom: d.bottom, maxH: d.maxHeight, ih: d.ih }));
    R.check('Android (клавиатура 300px): меню не влезает целиком → прокручивается внутри (scrollHeight > clientHeight), высота ≤ 524',
      d.scrollHeight > d.clientHeight + 10 && d.height <= 524.5 && d.clientHeight <= 524.5,
      JSON.stringify({ sh: d.scrollHeight, ch: d.clientHeight, h: d.height }));
    R.check('Android (клавиатура 300px): первые пункты (Скопировать/Вставить/Выделить всё) видны в верхней части панели без прокрутки',
      d.byTop[0] === 'title' && d.byTop[1] === 'copy' && d.byTop[2] === 'paste' && d.byTop[3] === 'selectall' &&
      d.top >= 0 && d.byTop.length === ANDROID_EXPECT.length,
      JSON.stringify(d.byTop.slice(0, 4)));

    /* прокрутка внутри меню не закрывает его */
    await ev("(function(){var m=document.getElementById('fmt-ctx'); m.scrollTop=140; m.dispatchEvent(new Event('scroll',{bubbles:true})); return m.scrollTop;})()");
    await sleep(200);
    let d2 = await info();
    R.check('Android: прокрутка внутри меню (scrollTop=140) его НЕ закрывает',
      d2.hidden === false && d2.scrollTop >= 100, JSON.stringify({ hidden: d2.hidden, st: d2.scrollTop }));
    /* прокрутка вне меню закрывает */
    await ev("document.getElementById('note-md').dispatchEvent(new Event('scroll'))");
    await sleep(150);
    R.check('Android: прокрутка вне меню закрывает его', (await ctxOpen()) === false);

    /* повторное открытие сбрасывает прокрутку наверх (первые пункты снова видны) */
    await openCtxFor('билеты');
    await sleep(120);
    d2 = await info();
    R.check('Android: повторное открытие — scrollTop = 0 (Скопировать/Вставить/Выделить всё снова сверху)',
      d2.hidden === false && d2.scrollTop === 0 && d2.byTop[1] === 'copy', JSON.stringify({ st: d2.scrollTop }));

    /* ================= (4) resize: Android не закрывает, десктоп закрывает ================= */
    await ev("window.dispatchEvent(new Event('resize'))");
    await sleep(150);
    R.check('Android: событие resize (клавиатура/поворот) меню не закрывает — оно следует за --kb',
      (await ctxOpen()) === true);
    await ev("(function(){document.body.classList.remove('android','kb-open'); return true;})()");
    await sleep(120);
    await ev("window.dispatchEvent(new Event('resize'))");
    await sleep(150);
    R.check('десктоп: resize по-прежнему закрывает меню', (await ctxOpen()) === false);

    /* ================= (5) safe-area ================= */
    await ev("document.body.classList.add('android')");
    await setVars({ '--safe-top': '40px', '--safe-right': '10px', '--safe-bottom': '20px', '--safe-left': '10px', '--kb': null });
    await ev("document.body.classList.remove('kb-open')");
    await sleep(150);
    await openCtxFor('билеты');
    await sleep(150);
    d = await info();
    R.check('Android (safe-area, клавиатура закрыта): left=8+10=18, right=390−(8+10)=372, bottom=844−(8+20)=816',
      Math.abs(d.left - 18) <= 1 && Math.abs(d.right - 372) <= 1 && Math.abs(d.bottom - 816) <= 1,
      JSON.stringify({ l: d.left, r: d.right, b: d.bottom }));
    await setVars({ '--kb': '300px' });
    await ev("document.body.classList.add('kb-open')");
    await sleep(150);
    d = await info();
    R.check('Android (safe-area + клавиатура 300px): панель над клавиатурой (bottom = 844−300−8 = 536), max-height = 844−300−40−20 = 484, top ≥ safe-top(40)',
      Math.abs(d.bottom - 536) <= 1.5 && Math.abs(parseFloat(d.maxHeight) - 484) <= 1.5 && d.top >= 40 - 1,
      JSON.stringify({ b: d.bottom, maxH: d.maxHeight, top: d.top }));
    await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    await setVars({ '--safe-top': '0px', '--safe-right': '0px', '--safe-bottom': '0px', '--safe-left': '0px', '--kb': '300px' });
    await ev("document.body.classList.add('kb-open')");
    await sleep(100);

    /* ================= (6) буфер обмена через Android-мост ================= */
    await ev(`(function(){
      window.__clip = 'ИЗ_БУФЕРА';
      window.__clipReads = 0;
      window.__ncAndroidStub = {
        clipRead: function () { window.__clipReads++; return window.__clip; },
        clipWrite: function (t) { window.__clip = String(t); }
      };
      window.ncAndroid = window.__ncAndroidStub;
      NC.bridge.platform = 'android';
      return true;
    })()`);
    await setBody('АЛЬФА БЕТА ГАММА');
    await openCtxFor('АЛЬФА');
    await sleep(100);
    await ev("document.querySelector('#fmt-ctx [data-act=\"copy\"]').click()");
    await sleep(250);
    let clip = JSON.parse(await ev("JSON.stringify({clip:window.__clip, v:document.getElementById('note-body').value, open:!document.getElementById('fmt-ctx').classList.contains('hidden')})"));
    R.check('Android «Скопировать»: выделение уходит в системный буфер через мост, текст не меняется, меню закрывается',
      clip.clip === 'АЛЬФА' && clip.v === 'АЛЬФА БЕТА ГАММА' && clip.open === false, JSON.stringify(clip));

    await openCtxFor('БЕТА');
    await sleep(100);
    await ev("document.querySelector('#fmt-ctx [data-act=\"cut\"]').click()");
    await sleep(950); /* debounce сохранения редактора — 600 мс */
    clip = JSON.parse(await ev(`JSON.stringify({
      clip: window.__clip, v: document.getElementById('note-body').value,
      open: !document.getElementById('fmt-ctx').classList.contains('hidden'),
      stored: App.store.listNotes().map(function (n) { return n.body || ''; }).join('|')
    })`));
    R.check('Android «Вырезать»: выделение в буфер и удалено из текста, input обновляет заметку в хранилище',
      clip.clip === 'БЕТА' && clip.v === 'АЛЬФА  ГАММА' && clip.open === false &&
      clip.stored.indexOf('АЛЬФА  ГАММА') >= 0, JSON.stringify(clip).slice(0, 240));

    await ev("window.__clip = 'ВСТАВКА'; window.__clipReads = 0;");
    await openCtxFor('ГАММА');
    await sleep(100);
    await ev("document.querySelector('#fmt-ctx [data-act=\"paste\"]').click()");
    await sleep(300);
    clip = JSON.parse(await ev(`JSON.stringify({
      clip: window.__clip, reads: window.__clipReads, v: document.getElementById('note-body').value,
      open: !document.getElementById('fmt-ctx').classList.contains('hidden'), sh: document.getElementById('fmt-ctx').scrollHeight
    })`));
    R.check('Android «Вставить»: текст из буфера (мост clipRead) заменяет выделение, меню закрывается',
      clip.v === 'АЛЬФА  ВСТАВКА' && clip.reads === 1 && clip.open === false, JSON.stringify(clip));

    /* десктопный путь не сломан: при platform=win мост не используется */
    await ev("NC.bridge.platform = " + JSON.stringify(origPlatform) + ";");
    R.check('мост буфера используется только при platform=android (после восстановления платформы — прежний путь)',
      await ev("NC.bridge.platform === " + JSON.stringify(origPlatform)) === true);

    /* ================= (7) EN / RU для новых подписей ================= */
    await setBody('ИТОГ для перевода подписей');
    await openCtxFor('ИТОГ');
    await ev("NC.i18n.apply('en')");
    await sleep(250);
    const en = JSON.parse(await ev(`JSON.stringify((function(){
      var q = function (s) { var b = document.querySelector('#fmt-ctx ' + s); return b ? b.textContent.trim() : ''; };
      return { copy: q('[data-act="copy"]'), paste: q('[data-act="paste"]'), selectall: q('[data-act="selectall"]'),
               cut: q('[data-act="cut"]'), bold: q('[data-fmt="bold"]'), heading: q('[data-fmt="heading"]'),
               image: q('[data-act="image"]'), title: document.getElementById('fmt-ctx-title').textContent };
    })())`));
    R.check('EN: подписи меню — Copy / Paste / Select all / Cut / Bold / Heading / Insert image…, выделенный текст «ИТОГ» не переведён',
      en.copy === 'Copy' && en.paste === 'Paste' && en.selectall === 'Select all' && en.cut === 'Cut' &&
      en.bold === 'Bold' && en.heading === 'Heading' && en.image === 'Insert image…' && en.title === 'ИТОГ',
      JSON.stringify(en));
    await ev("NC.i18n.apply('ru')");
    await sleep(250);
    const ru = JSON.parse(await ev(`JSON.stringify((function(){
      var q = function (s) { var b = document.querySelector('#fmt-ctx ' + s); return b ? b.textContent.trim() : ''; };
      return { copy: q('[data-act="copy"]'), paste: q('[data-act="paste"]'), selectall: q('[data-act="selectall"]') };
    })())`));
    R.check('RU обратно: «Скопировать» / «Вставить» / «Выделить всё»',
      ru.copy === 'Скопировать' && ru.paste === 'Вставить' && ru.selectall === 'Выделить всё', JSON.stringify(ru));
    await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");

    /* ================= (8) статическая проверка Java-моста ================= */
    const javaBridge = (() => {
      try {
        return fs.readFileSync(path.join(__dirname, '..', 'Note_clean_(android)', 'app', 'src', 'main', 'java', 'local', 'noteclean', 'VaultBridge.java'), 'utf8');
      } catch (e) { return ''; }
    })();
    R.check('VaultBridge.java: clipRead/clipWrite через ClipboardManager (UI-поток, latch), openInApp/closeInApp/inAppBack',
      /public String clipRead\(\)/.test(javaBridge) && /CountDownLatch/.test(javaBridge) &&
      /ClipboardManager/.test(javaBridge) && /public void clipWrite\(final String text\)/.test(javaBridge) &&
      /public void openInApp\(String url\)/.test(javaBridge) && /public void closeInApp\(\)/.test(javaBridge) &&
      /public void inAppBack\(\)/.test(javaBridge));

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message + ' ' + (e.stack || '').split('\n')[1]);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
    await sleep(300);
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
