// Smoke tests for dragging files into NoteClean: photos into a note and files
// into every section (HTML5 file drop, OS-level drag through CDP and synthetic
// DragEvent for every MIME/extension combination).
const { test, expect } = require('@playwright/test');
const fs = require('fs');

const PW = 'Tr0ub4dor&3x-zz';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function openVault(page) {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/ui/index.html');
  await page.click('#cr-start');
  await page.fill('#cr-pw1', PW);
  await page.fill('#cr-pw2', PW);
  await page.click('#cr-go');
  await expect(page.locator('#app')).toBeVisible({ timeout: 30_000 });
  return errors;
}

/* OS-level drag from Explorer: CDP Input.dispatchDragEvent with real file paths.
 * CDP has no single "drag file and drop" call, so a gesture is: dragStart ->
 * (assert the highlight) -> dragDrop. */
function dragStart(page, cdp, files, x, y) {
  const data = { items: [], files, dragOperationsMask: 1 };
  return cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x, y, data })
    .then(() => cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x, y, data }));
}
function dragMove(page, cdp, files, x, y) {
  const data = { items: [], files, dragOperationsMask: 1 };
  return cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x, y, data });
}
function dragDrop(page, cdp, files, x, y) {
  const data = { items: [], files, dragOperationsMask: 1 };
  return cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x, y, data })
    .then(() => cdp.send('Input.dispatchDragEvent', { type: 'drop', x, y, data }));
}
async function dropFiles(page, cdp, files, x, y) {
  await dragStart(page, cdp, files, x, y);
  await dragDrop(page, cdp, files, x, y);
}

/* Synthetic file drag with exact names/MIME types (Explorer may send an empty
 * type, CDP cannot express a custom MIME per file): dragenter+dragover first,
 * the hint can be asserted, then drop through the same DataTransfer. */
function fileOf(name, type, buf) {
  return { name, type, b64: Buffer.from(buf).toString('base64') };
}
async function synthStart(page, selector, files) {
  await page.evaluate(({ selector, files }) => {
    const dt = new DataTransfer();
    for (const f of files) {
      const bin = atob(f.b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      dt.items.add(new File([bytes], f.name, { type: f.type || '' }));
    }
    const target = document.querySelector(selector);
    const r = target.getBoundingClientRect();
    const x = Math.round(r.left + Math.min(r.width / 2, 60));
    const y = Math.round(r.top + Math.min(r.height / 2, 40));
    window.__ncDrop = { dt, selector, x, y };
    for (const type of ['dragenter', 'dragover']) {
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    }
  }, { selector, files });
}
async function synthDrop(page) {
  await page.evaluate(() => {
    const d = window.__ncDrop;
    const target = document.querySelector(d.selector);
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: d.x, clientY: d.y, dataTransfer: d.dt }));
    window.__ncDrop = null;
  });
}
async function synthTextStart(page, selector, text) {
  await page.evaluate(({ selector, text }) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    const target = document.querySelector(selector);
    const r = target.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2);
    const y = Math.round(r.top + r.height / 2);
    window.__ncDrop = { dt, selector, x, y };
    for (const type of ['dragenter', 'dragover']) {
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    }
  }, { selector, text });
}
const notes = (page) => page.evaluate(() => App.store.listNotes().map((n) => ({ title: n.title, body: n.body, att: n.att || {} })));

test('notes: dropping an image file from the OS inserts a photo chip at the drop point', async ({ page, context }, testInfo) => {
  const errors = await openVault(page);
  const cdp = await context.newCDPSession(page);
  const pngPath = testInfo.outputPath('drop-photo.png');
  fs.writeFileSync(pngPath, PNG);

  await page.click('#btn-new-note');
  await page.fill('#note-title', 'Фото');
  await page.fill('#note-body', 'Первая строка\nВторая строка');
  /* каретка в начале текста: картинка должна встать в точку drop, а не по каретке */
  await page.evaluate(() => {
    const ta = document.getElementById('note-body');
    ta.focus();
    ta.setSelectionRange(0, 0);
    ta.blur();
  });
  await expect(page.locator('#note-body')).toHaveValue('Первая строка\nВторая строка');

  const box = await page.locator('#note-body').boundingBox();
  const x = Math.round(box.x + 55);
  const y = Math.round(box.y + 16 + 26 + 13);

  /* во время перетаскивания видна подсказка и подсветка панели */
  await dragStart(page, cdp, [pngPath], x, y);
  await expect(page.locator('.notes-editor')).toHaveClass(/drop-active/);
  await expect(page.locator('#editor-drop')).toBeVisible();
  await expect(page.locator('#editor-drop')).toHaveText('Отпустите, чтобы вставить изображение');

  await dragDrop(page, cdp, [pngPath], x, y);
  await expect(page.locator('.notes-editor')).not.toHaveClass(/drop-active/);
  await expect(page.locator('#editor-drop')).toBeHidden();

  /* вставлено в точку drop — в середину второй строки — и показано чипом */
  const body = await page.locator('#note-body').inputValue();
  const idx = body.indexOf('![](nc-att:');
  expect(idx).toBeGreaterThan('Первая строка\n'.length + 3);
  const before = body.slice(0, idx).replace(/\n+$/, '');
  const after = body.slice(idx).replace(/^!\[\]\(nc-att:[A-Za-z0-9]+\)\n?/, '');
  expect(before + after).toBe('Первая строка\nВторая строка');
  expect(after.length).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.getElementById('note-body').selectionStart)).toBeGreaterThan(20);
  const chip = page.locator('#note-mirror .nb-chip');
  await expect(chip).toHaveCount(1);
  await expect(chip.locator('.nb-chip-name')).toHaveText('drop-photo.png');
  await expect(chip.locator('.nb-chip-img')).toBeVisible();
  await expect(chip.locator('.nb-chip-img')).toHaveAttribute('src', /^data:image\/png;base64,/);
  const att = await page.evaluate(() => {
    const n = App.store.listNotes()[0];
    return Object.keys(n.att || {}).map((k) => ({ n: n.att[k].n, m: n.att[k].m, len: (n.att[k].d || '').length }));
  });
  expect(att).toEqual([{ n: 'drop-photo.png', m: 'image/png', len: expect.any(Number) }]);
  expect(att[0].len).toBeGreaterThan(20);

  /* чип нельзя утащить (dragstart гасится), чтобы картинка не пропала из заметки */
  const drag = await page.evaluate(() => {
    const img = document.querySelector('#note-mirror .nb-chip-img');
    const ev = new DragEvent('dragstart', { bubbles: true, cancelable: true });
    img.dispatchEvent(ev);
    return { draggable: img.draggable, prevented: ev.defaultPrevented };
  });
  expect(drag).toEqual({ draggable: false, prevented: true });
  await expect(chip).toHaveCount(1);

  /* чип открывает просмотр, как и после вставки из буфера */
  await chip.locator('.nb-chip-img').click();
  await expect(page.locator('#modals .modal h3')).toHaveText('Изображение');
  await page.click('#modals .modal .actions button');
  await expect(page.locator('#note-body')).toHaveValue(body);

  expect(errors).toEqual([]);
});

test('notes: several dropped images are inserted in order; other files are skipped with a toast', async ({ page, context }, testInfo) => {
  await openVault(page);
  const cdp = await context.newCDPSession(page);
  const first = testInfo.outputPath('first.png');
  const second = testInfo.outputPath('second.jpg');
  const junk = testInfo.outputPath('archive.bin');
  fs.writeFileSync(first, PNG);
  fs.writeFileSync(second, PNG);
  fs.writeFileSync(junk, 'не картинка и не заметка');

  await page.click('#btn-new-note');
  await page.fill('#note-body', 'Список:');
  await page.locator('#note-body').blur();
  const box = await page.locator('#note-body').boundingBox();
  const x = Math.round(box.x + box.width - 24);
  const y = Math.round(box.y + 24);

  /* два изображения + неподходящий файл за один drop */
  await dropFiles(page, cdp, [junk, first, second], x, y);
  await expect(page.locator('#note-mirror .nb-chip')).toHaveCount(2);
  await expect(page.locator('#note-mirror .nb-chip-name')).toHaveText(['first.png', 'second.jpg']);
  const body = await page.locator('#note-body').inputValue();
  expect(body).toMatch(/^Список:\n!\[\]\(nc-att:[A-Za-z0-9]+\)\n!\[\]\(nc-att:[A-Za-z0-9]+\)$/);
  const atts = await page.evaluate(() => {
    const n = App.store.listNotes()[0];
    return Object.keys(n.att || {}).map((k) => ({ n: n.att[k].n, m: n.att[k].m }));
  });
  expect(atts).toEqual([{ n: 'first.png', m: 'image/png' }, { n: 'second.jpg', m: 'image/jpeg' }]);
  await expect(page.locator('.toast', { hasText: 'Сюда можно перетащить изображения, TXT, MD или DOCX' })).toBeVisible();
  expect((await notes(page)).length).toBe(1);

  /* только неподходящий файл: заметка не меняется, показывается тост */
  await page.waitForTimeout(500);
  await dropFiles(page, cdp, [junk], x, y);
  await expect(page.locator('#note-mirror .nb-chip')).toHaveCount(2);
  await expect(page.locator('#note-body')).toHaveValue(body);
  await expect(page.locator('.toast', { hasText: 'Сюда можно перетащить изображения, TXT, MD или DOCX' }).last()).toBeVisible();
  expect((await notes(page)).length).toBe(1);

  /* файл с пустым mime определяется по расширению (некоторые файлы из
   * Проводника приходят без type) */
  await page.fill('#note-body', '');
  await page.locator('#note-body').blur();
  await page.evaluate(({ x, y, b64 }) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const file = new File([bytes], 'scan.png', { type: '' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const target = document.getElementById('note-body');
    for (const type of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    }
  }, { x, y, b64: PNG.toString('base64') });
  await expect(page.locator('#note-mirror .nb-chip')).toHaveCount(1);
  await expect(page.locator('#note-mirror .nb-chip-name')).toHaveText(['scan.png']);
  await expect(page.locator('#note-mirror .nb-chip-img')).toHaveAttribute('src', /^data:image\/png;base64,/);
});

test('notes: dropping files in the notes section creates a note with a photo, imports TXT and rejects junk', async ({ page, context }, testInfo) => {
  const errors = await openVault(page);
  const cdp = await context.newCDPSession(page);
  const url = page.url();

  /* без открытой заметки бросок картинки на пустую панель редактора создаёт заметку с фото */
  await synthStart(page, '.notes-editor', [fileOf('scan.png', 'image/png', PNG)]);
  await expect(page.locator('#view-notes')).toHaveClass(/drop-active/);
  await expect(page.locator('#view-drop-notes')).toBeVisible();
  await expect(page.locator('#view-drop-notes')).toHaveText('Отпустите, чтобы создать заметку с изображением');
  await synthDrop(page);
  await expect(page.locator('#view-drop-notes')).toBeHidden();
  await expect(page.locator('#view-notes')).not.toHaveClass(/drop-active/);
  await expect(page).toHaveURL(url);
  await expect(page.locator('#editor')).toBeVisible();
  await expect(page.locator('#note-title')).toHaveValue('scan');
  await expect(page.locator('#note-mirror .nb-chip')).toHaveCount(1);
  await expect(page.locator('#note-mirror .nb-chip-name')).toHaveText('scan.png');
  await expect(page.locator('.toast', { hasText: 'Создана заметка с изображением' })).toBeVisible();
  let list = await notes(page);
  expect(list.length).toBe(1);
  expect(list[0].body).toMatch(/^!\[\]\(nc-att:[A-Za-z0-9]+\)$/);
  expect(Object.values(list[0].att).map((a) => a.n)).toEqual(['scan.png']);

  /* TXT, брошенный на список, импортируется заметкой (и открывается) */
  const txt = 'Заголовок из файла\n\nТекст заметки';
  await synthStart(page, '#note-cards', [fileOf('Список.txt', 'text/plain', Buffer.from(txt, 'utf8'))]);
  await expect(page.locator('#view-drop-notes span')).toHaveText('Отпустите, чтобы импортировать заметки');
  await synthDrop(page);
  await expect(page.locator('#note-cards .note-card')).toHaveCount(2);
  await expect(page.locator('#note-title')).toHaveValue('Заголовок из файла');
  await expect(page.locator('#note-body')).toHaveValue('Текст заметки');
  await expect(page.locator('.toast', { hasText: 'Импортирована заметка' })).toBeVisible();
  list = await notes(page);
  expect(list.length).toBe(2);

  /* неподходящий файл: тост, ничего не меняется, окно не уходит на file:// */
  await synthStart(page, '#note-cards', [fileOf('archive.zip', 'application/zip', Buffer.from('PK\u0003\u0004junk'))]);
  await expect(page.locator('#view-drop-notes span')).toHaveText('Сюда можно перетащить изображения, TXT, MD или DOCX');
  await synthDrop(page);
  await expect(page.locator('.toast', { hasText: 'Сюда можно перетащить изображения, TXT, MD или DOCX' })).toBeVisible();
  expect((await notes(page)).length).toBe(2);
  await expect(page).toHaveURL(url);

  /* подсказка редактора и уход курсора за пределы разделов (реальный файл через CDP) */
  const file = testInfo.outputPath('photo.png');
  fs.writeFileSync(file, PNG);
  await page.click('#btn-new-note');
  await page.fill('#note-body', 'Текст');
  await page.locator('#note-body').blur();
  const box = await page.locator('#note-body').boundingBox();
  const bx = Math.round(box.x + 40), by = Math.round(box.y + 20);
  await dragStart(page, cdp, [file], bx, by);
  await expect(page.locator('#editor-drop')).toBeVisible();
  await expect(page.locator('#editor-drop')).toHaveText('Отпустите, чтобы вставить изображение');
  await dragMove(page, cdp, [file], 4, 4);
  await expect(page.locator('#editor-drop')).toBeHidden();
  await expect(page.locator('.notes-editor')).not.toHaveClass(/drop-active/);
  await dragDrop(page, cdp, [file], 4, 4);
  await expect(page).toHaveURL(url);
  await expect(page.locator('#note-body')).toHaveValue('Текст');

  /* подсказка переводится (EN) */
  await page.evaluate(() => NC.i18n.apply('en'));
  await dragStart(page, cdp, [file], bx, by);
  await expect(page.locator('#editor-drop')).toHaveText('Drop to insert the image');
  await dragMove(page, cdp, [file], 4, 4);
  await dragDrop(page, cdp, [file], 4, 4);
  await expect(page.locator('#editor-drop')).toBeHidden();
  await expect(page).toHaveURL(url);
  await expect(page.locator('#note-body')).toHaveValue('Текст');
  expect(errors).toEqual([]);
});

test('graph, chains and sync: dropped images create a note with the photo, other files are rejected', async ({ page }) => {
  const errors = await openVault(page);

  /* не-картинка в «Паутине»: тост, раздел не меняется */
  await page.click('nav button[data-view=graph]');
  await expect(page.locator('#view-graph')).toBeVisible();
  await synthStart(page, '#view-graph', [fileOf('report.pdf', 'application/pdf', Buffer.from('%PDF-1.4'))]);
  await expect(page.locator('#view-graph')).toHaveClass(/drop-active/);
  await expect(page.locator('#view-drop-graph')).toBeVisible();
  await expect(page.locator('#view-drop-graph')).toHaveText('Сюда можно перетащить только изображения');
  await synthDrop(page);
  await expect(page.locator('#view-drop-graph')).toBeHidden();
  await expect(page.locator('.toast', { hasText: 'Сюда можно перетащить только изображения' })).toBeVisible();
  expect(await page.evaluate(() => App.view)).toBe('graph');
  expect((await notes(page)).length).toBe(0);

  let expected = 0;
  for (const name of ['graph', 'chains', 'sync']) {
    await page.click(`nav button[data-view=${name}]`);
    await expect(page.locator(`#view-${name}`)).toBeVisible();
    await synthStart(page, `#view-${name}`, [fileOf(`pic-${name}.png`, 'image/png', PNG)]);
    await expect(page.locator(`#view-${name}`)).toHaveClass(/drop-active/);
    await expect(page.locator(`#view-drop-${name}`)).toBeVisible();
    await expect(page.locator(`#view-drop-${name}`)).toHaveText('Отпустите, чтобы создать заметку с изображением');
    await synthDrop(page);
    expected++;
    await expect(page.locator(`#view-${name}`)).not.toHaveClass(/drop-active/);
    await expect(page.locator(`#view-drop-${name}`)).toBeHidden();
    /* создана заметка с фото и открыт раздел «Заметки» */
    await expect(page.locator('#view-notes')).toBeVisible();
    await expect(page.locator('#editor')).toBeVisible();
    expect(await page.evaluate(() => App.view)).toBe('notes');
    await expect(page.locator('#note-title')).toHaveValue(`pic-${name}`);
    await expect(page.locator('#note-mirror .nb-chip')).toHaveCount(1);
    await expect(page.locator('#note-mirror .nb-chip-name')).toHaveText(`pic-${name}.png`);
    await expect(page.locator('.toast', { hasText: 'Создана заметка с изображением' }).last()).toBeVisible();
    const list = await notes(page);
    expect(list.length).toBe(expected);
    expect(Object.values(list[0].att).map((a) => a.n)).toEqual([`pic-${name}.png`]);
  }
  expect(errors).toEqual([]);
});

test('sheets: spreadsheets import by drop, a dropped Excel range fills cells, images create a note', async ({ page }) => {
  const errors = await openVault(page);
  await page.click('nav button[data-view=sheets]');
  await expect(page.locator('#view-sheets')).toBeVisible();

  /* CSV из Проводника импортируется таблицей */
  const csv = Buffer.from('Имя;Балл\nАлиса;95\n', 'utf8');
  await synthStart(page, '#view-sheets', [fileOf('scores.csv', 'text/csv', csv)]);
  await expect(page.locator('#view-sheets')).toHaveClass(/drop-active/);
  await expect(page.locator('#view-drop-sheets')).toBeVisible();
  await expect(page.locator('#view-drop-sheets')).toHaveText('Отпустите, чтобы импортировать таблицу');
  await synthDrop(page);
  await expect(page.locator('#view-drop-sheets')).toBeHidden();
  await expect(page.locator('#view-sheets')).not.toHaveClass(/drop-active/);
  await expect(page.locator('#sheet-cards .note-card')).toHaveCount(1);
  await expect(page.locator('#sheet-cards .note-card')).toContainText('scores');
  await expect(page.locator('.toast', { hasText: 'Импортирована таблица' })).toBeVisible();
  expect(await page.evaluate(() => App.store.listSheets().length)).toBe(1);

  /* картинка, брошенная в «Таблицы», создаёт заметку с фото */
  await synthStart(page, '#view-sheets', [fileOf('cell-photo.png', 'image/png', PNG)]);
  await expect(page.locator('#view-drop-sheets')).toHaveText('Отпустите, чтобы создать заметку с изображением');
  await synthDrop(page);
  await expect(page.locator('#view-notes')).toBeVisible();
  expect(await page.evaluate(() => App.view)).toBe('notes');
  await expect(page.locator('#note-title')).toHaveValue('cell-photo');
  await expect(page.locator('#note-mirror .nb-chip-name')).toHaveText('cell-photo.png');
  expect((await notes(page)).length).toBe(1);

  /* диапазон из Excel, брошенный на ячейку, вставляется как Ctrl+V */
  await page.click('nav button[data-view=sheets]');
  await page.click('#sheet-cards .note-card');
  await expect(page.locator('#sheet-view')).toBeVisible();
  await expect(page.locator('#sheet-grid .tbl-cell[data-rc="1,1"]')).toBeVisible();
  await synthTextStart(page, '#sheet-grid .tbl-cell[data-rc="1,1"]', '1\t2\n3\t=2*4');
  await expect(page.locator('#view-drop-sheets')).toBeVisible();
  await expect(page.locator('#view-drop-sheets')).toHaveText('Отпустите, чтобы вставить ячейки');
  await synthDrop(page);
  await expect(page.locator('#view-drop-sheets')).toBeHidden();
  const data = await page.evaluate(() => App.store.getSheet(NC.sheets.openId()).data);
  expect(data[1].slice(1, 3)).toEqual(['1', '2']);
  expect(data[2].slice(1, 3)).toEqual(['3', '=2*4']);
  await expect(page.locator('#sheet-grid .tbl-cell[data-rc="2,2"]')).toHaveValue('8');
  await expect(page.locator('.toast', { hasText: 'Вставлено ячеек: 2 × 2' })).toBeVisible();

  /* документ Word в «Таблицах» не импортируется: понятный тост */
  const docx = Buffer.from('PK\u0003\u0004junk', 'latin1');
  await synthStart(page, '#view-sheets', [fileOf('notes.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', docx)]);
  await expect(page.locator('#view-drop-sheets')).toHaveText('Сюда можно перетащить таблицы (XLSX, XLS, CSV, TSV) или изображение');
  await synthDrop(page);
  await expect(page.locator('#view-sheets')).toBeVisible();
  expect(await page.evaluate(() => App.store.listSheets().length)).toBe(1);
  expect((await notes(page)).length).toBe(1);
  await expect(page.locator('.toast', { hasText: 'Сюда можно перетащить таблицы (XLSX, XLS, CSV, TSV) или изображение' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('settings: vault.nce asks for confirmation, .ncdata imports data, an image creates a note', async ({ page }) => {
  const errors = await openVault(page);
  await page.click('nav button[data-view=settings]');
  await expect(page.locator('#view-settings')).toBeVisible();

  /* vault.nce: тот же confirm, что и у кнопки импорта; отмена ничего не меняет */
  await synthStart(page, '#view-settings', [fileOf('backup.nce', '', Buffer.from('NCE1'))]);
  await expect(page.locator('#view-settings')).toHaveClass(/drop-active/);
  await expect(page.locator('#view-drop-settings')).toBeVisible();
  await expect(page.locator('#view-drop-settings')).toHaveText('Отпустите, чтобы импортировать хранилище');
  await synthDrop(page);
  await expect(page.locator('#view-drop-settings')).toBeHidden();
  const modal = page.locator('#modals .modal-back:not(.closing) .modal');
  await expect(modal.locator('h3')).toHaveText('Импорт хранилища?');
  await modal.locator('.actions button', { hasText: 'Отмена' }).click();
  await expect(page.locator('#modals .modal-back:not(.closing) .modal')).toHaveCount(0);
  await expect(page.locator('#view-settings')).toBeVisible();
  expect(await page.evaluate(() => !!App.store)).toBe(true);

  /* .ncdata импортирует данные (аддитивно, без подтверждения) */
  const payload = { app: 'NoteClean', kind: 'dataxfer', v: 1, notes: [{ title: 'Из файла', body: 'привет' }] };
  await synthStart(page, '#view-settings', [fileOf('records.ncdata', 'application/json', Buffer.from(JSON.stringify(payload), 'utf8'))]);
  await expect(page.locator('#view-drop-settings')).toHaveText('Отпустите, чтобы импортировать данные');
  await synthDrop(page);
  await expect(page.locator('.toast', { hasText: 'Данные импортированы' })).toBeVisible();
  const list = await notes(page);
  expect(list.length).toBe(1);
  expect(list[0].title).toBe('Из файла');
  expect(list[0].body).toBe('привет');
  expect(await page.evaluate(() => App.view)).toBe('settings');

  /* картинка в «Настройках» создаёт заметку с фото и открывает её */
  await synthStart(page, '#view-settings', [fileOf('photo.png', 'image/png', PNG)]);
  await expect(page.locator('#view-drop-settings')).toHaveText('Отпустите, чтобы создать заметку с изображением');
  await synthDrop(page);
  await expect(page.locator('#view-notes')).toBeVisible();
  expect(await page.evaluate(() => App.view)).toBe('notes');
  await expect(page.locator('#note-title')).toHaveValue('photo');
  await expect(page.locator('#note-mirror .nb-chip')).toHaveCount(1);
  expect((await notes(page)).length).toBe(2);

  /* неподходящий файл в «Настройках»: тост и ничего не меняется */
  await page.click('nav button[data-view=settings]');
  await synthStart(page, '#view-settings', [fileOf('files.zip', 'application/zip', Buffer.from('PK\u0003\u0004junk'))]);
  await expect(page.locator('#view-drop-settings')).toHaveText('Сюда можно перетащить изображение, vault.nce или .ncdata');
  await synthDrop(page);
  await expect(page.locator('.toast', { hasText: 'Сюда можно перетащить изображение, vault.nce или .ncdata' })).toBeVisible();
  expect(await page.evaluate(() => App.view)).toBe('settings');
  expect((await notes(page)).length).toBe(2);
  expect(errors).toEqual([]);
});
