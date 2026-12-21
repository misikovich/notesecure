/* NoteClean tests — cdp-hotkeys.js (порт 9354, запрос №7)
 * Горячие клавиши паутины: N/L/T/0/+/-/стрелки/Del/F2/Enter//?/Esc/Ctrl+F.
 * Работают только на экране паутины и не срабатывают при вводе в полях. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9354;
const PW = 'hotkeys-pass-123';
const R = makeReporter('cdp-hotkeys');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const VK = { Enter: 13, Escape: 27, Delete: 46, F1: 112, F2: 113, '0': 48, '+': 187, '-': 189,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, '/': 191, '?': 191, n: 78, l: 76, t: 84, f: 70 };
async function key(cdp, k, opts = {}) {
  const p = { type: 'keyDown', key: k, code: opts.code || (k.length === 1 ? 'Key' + k.toUpperCase() : k),
    windowsVirtualKeyCode: VK[k] || 0, nativeVirtualKeyCode: VK[k] || 0,
    modifiers: opts.ctrl ? 2 : 0 };
  if (k.length === 1 && !opts.ctrl) { p.text = k; p.unmodifiedText = k; }
  await cdp.send('Input.dispatchKeyEvent', p);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: p.code,
    windowsVirtualKeyCode: VK[k] || 0, nativeVirtualKeyCode: VK[k] || 0 });
  await sleep(220);
}

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-hotkeys-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  try {
    await sleep(2500);
    const { cdp } = await connect(PORT);
    collectErrors(cdp).forEach((e) => errs.push(e));

    await waitFor(cdp, "!document.getElementById('scr-create').classList.contains('hidden')");
    await evalJs(cdp, "document.getElementById('cr-pw1').value='" + PW + "';document.getElementById('cr-pw2').value='" + PW + "'");
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('cr-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);

    /* ---------- (1) вне паутины клавиши не работают ---------- */
    await evalJs(cdp, "App.navigate('notes')");
    await sleep(300);
    const nodesBefore = await evalJs(cdp, "App.store.listNodes().length");
    await key(cdp, 'n');
    R.check('N на экране заметок не создаёт узел',
      (await evalJs(cdp, "document.querySelectorAll('#modals .modal-back').length")) === 0);

    /* ---------- (2) N в паутине открывает «Новый узел» ---------- */
    await evalJs(cdp, "App.navigate('graph')");
    await sleep(600);
    await key(cdp, 'n');
    const t1 = await evalJs(cdp, "document.querySelector('#modals .modal') ? document.querySelector('#modals .modal').innerText : ''");
    R.check('N открывает модалку «Новый узел»', /Новый узел/.test(t1), t1.slice(0, 40));

    await evalJs(cdp, "document.getElementById('pn-label').value='Тестовый узел'");
    await nudge(cdp);
    await evalJs(cdp, `(function(){
      var b = Array.from(document.querySelectorAll('#modals .actions button')).filter(function(x){return /Создать/.test(x.textContent)})[0];
      if (b) b.click();
    })()`);
    await sleep(700);
    R.check('узел создан через N', (await evalJs(cdp, "App.store.listNodes().length")) === nodesBefore + 1,
      nodesBefore + '→' + await evalJs(cdp, "App.store.listNodes().length"));

    /* ---------- (3) T переключает вид ---------- */
    const mode0 = await evalJs(cdp, "NC.graph.mode()");
    await key(cdp, 't');
    const mode1 = await evalJs(cdp, "NC.graph.mode()");
    R.check('T переключает дерево ↔ карту', mode0 !== mode1, mode0 + '→' + mode1);
    await key(cdp, 't');
    R.check('T возвращает исходный вид', (await evalJs(cdp, "NC.graph.mode()")) === mode0);

    /* ---------- (4) зум и сдвиг ---------- */
    const s0 = await evalJs(cdp, "NC.graph.cam().scale");
    await key(cdp, '+');
    const s1 = await evalJs(cdp, "NC.graph.cam().scale");
    R.check('+ увеличивает масштаб', s1 > s0, s0.toFixed(3) + '→' + s1.toFixed(3));
    await key(cdp, '-');
    const s2 = await evalJs(cdp, "NC.graph.cam().scale");
    R.check('− уменьшает масштаб', s2 < s1, s1.toFixed(3) + '→' + s2.toFixed(3));

    const x0 = await evalJs(cdp, "NC.graph.cam().x");
    await key(cdp, 'ArrowLeft', { code: 'ArrowLeft' });
    const x1 = await evalJs(cdp, "NC.graph.cam().x");
    R.check('← сдвигает вид', Math.abs(x1 - x0) > 10, x0.toFixed(1) + '→' + x1.toFixed(1));

    const xMoved = await evalJs(cdp, "NC.graph.cam().x");
    await key(cdp, '0');
    const xFit = await evalJs(cdp, "NC.graph.cam().x");
    R.check('0 вписывает паутину (камера возвращается)', Math.abs(xFit - xMoved) > 5,
      xMoved.toFixed(1) + '→' + xFit.toFixed(1));

    /* ---------- (5) выбор узла + L / F2 / Enter / Del ---------- */
    const label = await evalJs(cdp, "NC.graph.nodes()[0].label");
    await evalJs(cdp, "var s=document.getElementById('graph-search'); s.value=" + JSON.stringify(label) + "; s.dispatchEvent(new Event('input'))");
    await sleep(400);
    await evalJs(cdp, "document.querySelector('#g-results .gr-item').click()");
    await sleep(400);
    R.check('поиск открывает инспектор узла', await evalJs(cdp, "!document.getElementById('g-inspector').classList.contains('hidden')"));

    await key(cdp, 'F2');
    R.check('F2 ставит фокус в «Название» инспектора',
      await evalJs(cdp, "document.activeElement === document.getElementById('gi-label')"),
      await evalJs(cdp, "document.activeElement && document.activeElement.id"));
    await evalJs(cdp, "document.activeElement && document.activeElement.blur()");

    await key(cdp, 'l');
    R.check('L включает режим связи', /Кликните второй узел/.test(await evalJs(cdp, "document.getElementById('g-mode').textContent")));
    await key(cdp, 'Escape', { code: 'Escape' });
    R.check('Esc отменяет режим связи', (await evalJs(cdp, "document.getElementById('g-mode').textContent")) === '');

    await key(cdp, 'Enter');
    R.check('Enter открывает инспектор выбранного узла',
      await evalJs(cdp, "!document.getElementById('g-inspector').classList.contains('hidden')"));

    await key(cdp, 'Delete');
    const t2 = await evalJs(cdp, "document.querySelector('#modals .modal') ? document.querySelector('#modals .modal').innerText : ''");
    R.check('Del спрашивает подтверждение удаления', /Удалить узел\?/.test(t2), t2.slice(0, 40));
    await evalJs(cdp, `(function(){
      var b = Array.from(document.querySelectorAll('#modals .actions button')).filter(function(x){return /^Отмена$/.test(x.textContent.trim())})[0];
      if (b) b.click();
    })()`);
    await sleep(300);

    /* ---------- (6) / и Ctrl+F — поиск, ? — подсказка ---------- */
    await evalJs(cdp, "document.activeElement && document.activeElement.blur()");
    await key(cdp, '/');
    R.check('/ фокусирует поиск', await evalJs(cdp, "document.activeElement === document.getElementById('graph-search')"));
    await evalJs(cdp, "document.activeElement.blur()");
    await key(cdp, 'f', { ctrl: true, code: 'KeyF' });
    R.check('Ctrl+F фокусирует поиск', await evalJs(cdp, "document.activeElement === document.getElementById('graph-search')"));

    await evalJs(cdp, "document.activeElement.blur()");
    await key(cdp, '?', { code: 'Slash' });
    const t3 = await evalJs(cdp, "document.querySelector('#modals .modal') ? document.querySelector('#modals .modal').innerText : ''");
    R.check('? показывает подсказку горячих клавиш', /Горячие клавиши паутины/.test(t3), t3.slice(0, 60));
    R.check('в подсказке перечислены клавиши (≥10 строк)',
      (await evalJs(cdp, "document.querySelectorAll('#modals .hotkey-list .log-row').length")) >= 10);
    await key(cdp, 'Escape', { code: 'Escape' });
    R.check('Esc закрывает подсказку', await evalJs(cdp, "document.querySelectorAll('#modals .modal-back').length === 0"));

    /* ---------- (7) ввод в поле не триггерит клавиши ---------- */
    await evalJs(cdp, "document.getElementById('graph-search').focus()");
    const beforeTyping = await evalJs(cdp, "App.store.listNodes().length");
    await key(cdp, 'n');
    R.check('N в поле поиска не создаёт узел',
      (await evalJs(cdp, "App.store.listNodes().length")) === beforeTyping &&
      (await evalJs(cdp, "document.querySelectorAll('#modals .modal-back').length")) === 0);

    /* ---------- (8) на экране синхронизации клавиши молчат ---------- */
    await evalJs(cdp, "App.navigate('sync')");
    await sleep(300);
    await key(cdp, 'n');
    R.check('N на экране синхронизации ничего не делает',
      (await evalJs(cdp, "document.querySelectorAll('#modals .modal-back').length")) === 0);

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
