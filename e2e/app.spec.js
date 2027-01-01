// Smoke tests for the shared web UI (browser/dev bridge, localStorage vault).
const { test, expect } = require('@playwright/test');

const PW = 'Tr0ub4dor&3x-zz';

/** Fresh page with an unlocked vault; collects console errors. */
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

test('create a vault and visit every view without errors', async ({ page }) => {
  const errors = await openVault(page);
  for (const view of ['notes', 'sheets', 'graph', 'sync', 'settings']) {
    await page.click(`nav button[data-view=${view}]`);
    await expect(page.locator(`#view-${view}`)).toBeVisible();
  }
  await expect(page.locator('#sb-status')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('design switch keeps the nav highlight on the active item', async ({ page }) => {
  await openVault(page);
  await page.click('nav button[data-view=settings]');
  await expect(page.locator('#view-settings')).toBeVisible();
  for (const mode of ['classic', 'm3', 'ink']) {
    await page.selectOption('#st-design', mode);
    await expect(page.locator('html')).toHaveAttribute('data-design', mode);
    await page.waitForTimeout(60);
    const gap = await page.evaluate(() => {
      const act = document.querySelector('#sidebar nav button.active').getBoundingClientRect();
      const pill = document.querySelector('#sidebar .nav-pill').getBoundingClientRect();
      return Math.max(Math.abs(act.left - pill.left), Math.abs(act.top - pill.top), Math.abs(act.width - pill.width), Math.abs(act.height - pill.height));
    });
    expect(gap).toBeLessThan(1);
  }
});

test('note: create, edit, trash with undo', async ({ page }) => {
  await openVault(page);
  await page.click('#btn-new-note');
  await page.fill('#note-title', 'Склад №4');
  await page.fill('#note-body', 'Серый фургон у ворот');
  await expect(page.locator('.note-card', { hasText: 'Склад №4' })).toBeVisible();

  await page.click('#note-del');
  await expect(page.locator('.note-card', { hasText: 'Склад №4' })).toHaveCount(0);
  await page.locator('.toast button', { hasText: 'Отменить' }).click();
  await expect(page.locator('.note-card', { hasText: 'Склад №4' })).toBeVisible();
  await expect(page.locator('#note-body')).toHaveValue('Серый фургон у ворот');
});

test('note: archive with undo', async ({ page }) => {
  await openVault(page);
  await page.click('#btn-new-note');
  await page.fill('#note-title', 'Журнал охраны');
  await page.click('#note-arch');
  await expect(page.locator('.note-card', { hasText: 'Журнал охраны' })).toHaveCount(0);
  await page.locator('.toast button', { hasText: 'Отменить' }).click();
  await expect(page.locator('.note-card', { hasText: 'Журнал охраны' })).toBeVisible();
});

test('lock and unlock keeps notes', async ({ page }) => {
  await openVault(page);
  await page.click('#btn-new-note');
  await page.fill('#note-title', 'Звонок от Орловой');
  await page.click('#btn-lock');
  await expect(page.locator('#scr-lock')).toBeVisible();
  await page.fill('#lk-pw', 'wrong-password');
  await page.click('#lk-go');
  await expect(page.locator('#scr-lock')).toBeVisible();
  await page.fill('#lk-pw', PW);
  await page.click('#lk-go');
  await expect(page.locator('#app')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.note-card', { hasText: 'Звонок от Орловой' })).toBeVisible();
});

test('graph: empty state, first node', async ({ page }) => {
  await openVault(page);
  await page.click('nav button[data-view=graph]');
  await expect(page.locator('#g-empty')).toBeVisible();
  await page.click('#g-empty-add');
  await page.fill('#pn-label', 'Лидия Орлова');
  await page.selectOption('#pn-kind', 'person');
  await page.locator('.modal button', { hasText: 'Создать' }).click();
  await expect(page.locator('#g-empty')).toBeHidden();
  expect(await page.evaluate(() => App.store.listNodes().map((n) => n.label))).toContain('Лидия Орлова');
});

test('settings: English and light theme', async ({ page }) => {
  await openVault(page);
  await page.click('nav button[data-view=settings]');
  await page.selectOption('#st-lang', 'en');
  await expect(page.locator('nav button[data-view=notes]')).toContainText('Notes');
  await page.selectOption('#st-theme', 'light');
  await expect(page.locator('body')).toHaveAttribute('data-theme', 'light');
});

test('start: welcome → password, Enter submits, wrong password is cleared', async ({ page }) => {
  await page.goto('/ui/index.html');
  await expect(page.locator('#cr-step-welcome')).toBeVisible();
  await page.click('#cr-start');
  await page.fill('#cr-pw1', PW);
  await page.fill('#cr-pw2', PW);
  await page.press('#cr-pw2', 'Enter');
  await expect(page.locator('#app')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#start')).toBeHidden();

  await page.click('#btn-lock');
  await page.fill('#lk-pw', 'wrong-password');
  await page.press('#lk-pw', 'Enter');
  await expect(page.locator('#lk-err')).toBeVisible();
  await expect(page.locator('#lk-pw')).toHaveValue('');
  await page.fill('#lk-pw', PW);
  await page.press('#lk-pw', 'Enter');
  await expect(page.locator('#app')).toBeVisible({ timeout: 30_000 });
});

test('start: profile menu creates a second profile', async ({ page }) => {
  await openVault(page);
  await page.click('#btn-lock');
  await page.click('#lk-who');
  await expect(page.locator('.who-menu')).toBeVisible();
  await page.locator('.who-menu button', { hasText: 'Новый профиль' }).click();
  await page.fill('#np-name', 'Работа');
  await page.locator('.modal button.primary').click();
  await expect(page.locator('#scr-create')).toBeVisible();
  await expect(page.locator('#cr-who')).toContainText('Работа');
  await page.click('#cr-who');
  await page.locator('.who-menu button', { hasText: 'Основное' }).click();
  await expect(page.locator('#scr-lock')).toBeVisible();
  await expect(page.locator('#lk-who')).toContainText('Основное');
});

test('start: profile menu renames and deletes profiles', async ({ page }) => {
  await openVault(page);
  await page.click('#btn-lock');
  await page.click('#lk-who');
  await page.locator('.who-menu button', { hasText: 'Новый профиль' }).click();
  await page.fill('#np-name', 'Работа');
  const modal = page.locator('#modals .modal-back:not(.closing) .modal');
  await modal.locator('button.primary').click();
  await expect(page.locator('#scr-create')).toBeVisible();
  await expect(page.locator('#cr-who')).toContainText('Работа');

  // rename the new (empty) profile from the profile menu
  await page.click('#cr-who');
  await page.locator('.who-menu .who-row', { hasText: 'Работа' }).locator('.who-act').first().click();
  await expect(modal.locator('h3')).toHaveText('Переименовать профиль');
  await page.fill('#rn-name', 'Личное');
  await modal.locator('button.primary').click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator('#cr-who')).toContainText('Личное');

  // remove it from the list: no password modal, the profile is only forgotten
  await page.click('#cr-who');
  await page.locator('.who-menu .who-row', { hasText: 'Личное' }).locator('.who-act.danger').click();
  await expect(page.locator('#modals .modal-back:not(.closing)')).toHaveCount(0);
  await expect(page.locator('#scr-lock')).toBeVisible();
  await expect(page.locator('#lk-who')).toContainText('Основное');
  await expect(page.locator('#toasts')).toContainText('Профиль «Личное» убран из списка');
  expect(await page.evaluate(() => App.profiles.length)).toBe(1);
});

test('start: passwordless vault opens with one button', async ({ page }) => {
  await page.goto('/ui/index.html');
  await page.click('#cr-start');
  await page.click('#cr-more');
  await page.locator('#cr-nopw').check();
  await expect(page.locator('#cr-pw-group')).toBeHidden();
  await page.click('#cr-go');
  await expect(page.locator('#app')).toBeVisible({ timeout: 30_000 });
  await page.click('#btn-lock');
  await expect(page.locator('#lk-nopw')).toBeVisible();
  await expect(page.locator('#lk-pw-row')).toBeHidden();
  await page.click('#lk-nopw');
  await expect(page.locator('#app')).toBeVisible({ timeout: 30_000 });
});

/* Helper to build a minimal stored ZIP (.xlsx) for E2E tests. */
function makeZip(files) {
  const locals = [], cds = [];
  let off = 0;
  const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xFFFF, 0); return b; };
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0, 0); return b; };
  for (const [name, content] of Object.entries(files)) {
    const nb = Buffer.from(name, 'utf8');
    const data = Buffer.from(content, 'utf8');
    const local = Buffer.concat([u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0), u32(0), u32(data.length), u32(data.length), u16(nb.length), u16(0), nb, data]);
    locals.push(local);
    cds.push(Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0), u32(0), u32(data.length), u32(data.length), u16(nb.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(off), nb]));
    off += local.length;
  }
  const cd = Buffer.concat(cds);
  const eocd = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(cds.length), u16(cds.length), u32(cd.length), u32(off), u16(0)]);
  return Buffer.concat([...locals, cd, eocd]);
}

test('sheets: import xlsx with date, formula and cached fallback, persists across lock/unlock', async ({ page }) => {
  const errors = await openVault(page);
  await page.click('nav button[data-view=sheets]');
  await expect(page.locator('#btn-import-sheets')).toBeVisible();
  await expect(page.locator('#btn-import-sheets-empty')).toBeVisible();

  const xlsx = makeZip({
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Смета" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    'xl/styles.xml': '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>Сумма</t></is></c><c r="B1" t="inlineStr"><is><t>Дата</t></is></c><c r="C1" t="inlineStr"><is><t>Заметка</t></is></c></row>' +
      '<row r="2"><c r="A2"><v>120</v></c><c r="B2" s="1"><v>45658</v></c><c r="C2"><f>CUBEVALUE(A2)</f><v>ок-кэш</v></c></row>' +
      '<row r="3"><c r="A3"><v>80</v></c><c r="B3" s="1"><v>45659</v></c></row>' +
      '<row r="4"><c r="A4"><f>SUM($A$2:$A$3)</f><v>200</v></c></row>' +
      '</sheetData></worksheet>'
  });

  await page.setInputFiles('#sheet-import-file', {
    name: 'expenses.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: xlsx
  });

  await expect(page.locator('#sheet-view')).toBeVisible();
  await expect(page.locator('#sheet-title')).toHaveValue('expenses — Смета');
  await expect(page.locator('#sheet-grid input[data-rc="1,1"]')).toHaveValue('2025-01-01');
  await expect(page.locator('#sheet-grid input[data-rc="1,2"]')).toHaveValue('ок-кэш');
  await expect(page.locator('#sheet-grid input[data-rc="3,0"]')).toHaveValue('200');

  await page.click('#btn-lock');
  await page.fill('#lk-pw', PW);
  await page.click('#lk-go');
  await expect(page.locator('#app')).toBeVisible({ timeout: 30_000 });
  await page.click('nav button[data-view=sheets]');
  await expect(page.locator('#sheet-cards .note-card', { hasText: 'expenses — Смета' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('sheets: import multi-sheet xlsx and semicolon csv, English UI translates import controls', async ({ page }) => {
  await openVault(page);
  await page.click('nav button[data-view=sheets]');

  const multi = makeZip({
    'xl/workbook.xml': '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Янв" sheetId="1" r:id="rId1"/><sheet name="Фев" sheetId="2" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1"><v>2</v></c></row></sheetData></worksheet>'
  });
  const csv = Buffer.from('\uFEFFИмя;Балл\nАлиса;95\n', 'utf8');

  await page.setInputFiles('#sheet-import-file', [
    { name: 'report.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: multi },
    { name: 'scores.csv', mimeType: 'text/csv', buffer: csv }
  ]);

  await expect(page.locator('#sheet-cards .note-card', { hasText: 'report — Янв' })).toBeVisible();
  await expect(page.locator('#sheet-cards .note-card', { hasText: 'report — Фев' })).toBeVisible();
  await expect(page.locator('#sheet-cards .note-card', { hasText: 'scores' })).toBeVisible();

  await page.click('nav button[data-view=settings]');
  await page.selectOption('#st-lang', 'en');
  await page.click('nav button[data-view=sheets]');
  await expect(page.locator('#btn-import-sheets')).toHaveAttribute('title', 'Import tables from Excel or CSV');
});

test('sheets: password-protected xlsx asks for the password, retries on a wrong one and decrypts', async ({ page }) => {
  await openVault(page);
  await page.click('nav button[data-view=sheets]');
  const xlsx = makeZip({
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Смета" sheetId="1" r:id="rId1"/><sheet name="Дата" sheetId="2" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Хлеб</t></is></c><c r="B1"><v>40</v></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>'
  });
  // docxcrypt пишет тот же Agile-контейнер OLE, что и Excel («Зашифровать паролем»)
  await page.evaluate(async (b64) => {
    const enc = await NC.docxCrypt(NC.util.b64decode(b64), 'ExcelPass#42', { spin: 200 });
    const dt = new DataTransfer();
    dt.items.add(new File([enc], '322(книга).xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    const inp = document.getElementById('sheet-import-file');
    inp.files = dt.files;
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  }, xlsx.toString('base64'));

  const modal = page.locator('#modals .modal-back:not(.closing) .modal');
  await expect(modal.locator('h3')).toHaveText('Пароль файла Excel');
  await expect(modal.locator('p b')).toHaveText('322(книга).xlsx');
  await expect(modal.locator('#sh-imp-pw')).toHaveAttribute('type', 'password');
  await modal.locator('.actions button.primary').click();
  await expect(modal.locator('#sh-imp-err')).toHaveText('Введите пароль файла.');
  await modal.locator('#sh-imp-pw').fill('wrong-pass');
  await modal.locator('.actions button.primary').click();
  await expect(modal.locator('#sh-imp-err')).toHaveText('Неверный пароль файла. Попробуйте ещё раз.', { timeout: 20_000 });
  await expect(page.locator('#sheet-cards .note-card')).toHaveCount(0);
  await modal.locator('#sh-imp-pw').fill('ExcelPass#42');
  await modal.locator('.actions button.primary').click();
  await expect(page.locator('#sheet-cards .note-card', { hasText: '322(книга) — Смета' })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#sheet-cards .note-card', { hasText: '322(книга) — Дата' })).toBeVisible();
  await expect(page.locator('#modals .modal')).toHaveCount(0);
});

test('sheets: merged and wrapped cells, number formats, export back to xlsx with a password', async ({ page }) => {
  const errors = await openVault(page);
  await page.click('nav button[data-view=sheets]');
  await page.evaluate(() => {
    const st = App.store;
    const a = st.createSheet({ title: 'Продажи', rows: 4, cols: 3, xl: { book: 'b', name: 'Продажи', no: 0 },
      data: [['Отчёт', '', ''], ['Хлеб', '1234.5', '0.25'], ['две\nстроки', '100', '=B2*C2'], ['Итог', '=СУММ(B2:B3)', "='Курс'!A1*2"]],
      merges: [[0, 0, 0, 2]], styles: [{ nf: '#,##0.00' }, { nf: '0%' }, { b: 1, al: 'center', bd: '1111' }], cellStyles: { '0,0': 2, '1,1': 0, '1,2': 1, '3,1': 0 } });
    st.createSheet({ title: 'Курс', rows: 1, cols: 1, data: [['45']], xl: { book: 'b', name: 'Курс', no: 1 } });
    NC.sheets.open(a.id);
    window.__saved = null;
    App.downloadExport = async (name, bytes) => { window.__saved = { name, bytes }; return 'dev'; };
  });
  const cell = (rc) => page.locator(`#sheet-grid .tbl-cell[data-rc="${rc}"]`);
  await expect(cell('1,1')).toHaveValue('1\u00a0234.50');
  await expect(cell('1,2')).toHaveValue('25%');
  await expect(cell('3,1')).toHaveValue('1\u00a0334.50');
  await expect(cell('3,2')).toHaveValue('90');
  await expect(cell('0,1')).toHaveCount(0);
  const b = async (l) => l.boundingBox();
  expect((await b(cell('0,0'))).width).toBeGreaterThan((await b(cell('1,0'))).width * 2.9);
  expect(await cell('2,0').evaluate((el) => el.tagName)).toBe('TEXTAREA');

  // focus shows what is stored, blur without edits changes nothing
  await cell('1,2').click();
  await expect(cell('1,2')).toHaveValue('25%');
  await cell('1,1').click();
  await expect(cell('1,1')).toHaveValue('1234.5');
  await cell('1,2').fill('50%');
  await cell('1,1').click();
  await expect(cell('2,2')).toHaveValue('617.25');

  await page.click('#sheet-export');
  const modal = page.locator('#modals .modal-back:not(.closing) .modal');
  await expect(modal.locator('h3')).toHaveText('Экспорт в Excel');
  await expect(modal).toContainText('Листов в файле: 2');
  await modal.locator('#sh-exp-pw').fill('Секрет-1');
  await modal.locator('.actions button.primary').click();
  await expect(modal).toHaveCount(0, { timeout: 30_000 });
  const back = await page.evaluate(async () => {
    const { name, bytes } = window.__saved;
    let locked = '';
    try { await NC.sheetImport.parseBuffer(bytes, name); } catch (e) { locked = e.message; }
    const r = await NC.sheetImport.parseBuffer(bytes, name, '', 'Секрет-1');
    return { name, locked, names: r.sheets.map((s) => s.name), data: r.sheets[0].data, merges: r.sheets[0].merges };
  });
  expect(back.name).toBe('Продажи.xlsx');
  expect(back.locked).toBe('encrypted');
  expect(back.names).toEqual(['Продажи', 'Курс']);
  expect(back.data[2]).toEqual(['две\nстроки', '100', '=B2*C2']);
  expect(back.data[3]).toEqual(['Итог', '=SUM(B2:B3)', "='Курс'!A1*2"]);
  expect(back.merges).toEqual([[0, 0, 0, 2]]);
  expect(errors).toEqual([]);
});

test('sheets: pasting a range from Excel fills cells, grows the table and can be undone', async ({ page }) => {
  const errors = await openVault(page);
  await page.click('nav button[data-view=sheets]');
  await page.evaluate(() => {
    const s = App.store.createSheet({ title: 'Вставка', rows: 2, cols: 2, data: [['a', 'b'], ['c', 'd']] });
    NC.sheets.open(s.id);
  });
  const paste = (text) => page.evaluate((t) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', t);
    const el = document.querySelector('#sheet-grid .tbl-cell[data-rc="1,1"]');
    el.focus();
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
  const data = () => page.evaluate(() => App.store.getSheet(NC.sheets.openId()).data);
  await paste('1 234,5\t"две\nстроки"\r\n007\t=B2*2\r\n');
  expect(await data()).toEqual([['a', 'b', ''], ['c', '1234.5', 'две\nстроки'], ['', '007', '=B2*2']]);
  await expect(page.locator('#sheet-grid .tbl-cell[data-rc="2,2"]')).toHaveValue('2469');
  await page.locator('#toasts button', { hasText: 'Отменить' }).click();
  expect(await data()).toEqual([['a', 'b'], ['c', 'd']]);
  expect(errors).toEqual([]);
});

test('notes: password-protected docx asks for the password, retries on a wrong one, imports and can be cancelled', async ({ page }) => {
  await openVault(page);
  const docx = makeZip({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>',
    'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:r><w:t>Секретный заголовок</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Текст под паролем</w:t></w:r></w:p>' +
      '</w:body></w:document>'
  });
  // docxcrypt пишет тот же Agile-контейнер OLE, что и Word («Зашифровать паролем»)
  const sendDocx = async (name, b64, password) => {
    await page.evaluate(async ({ b64, name, password }) => {
      const enc = await NC.docxCrypt(NC.util.b64decode(b64), password, { spin: 200 });
      const dt = new DataTransfer();
      dt.items.add(new File([enc], name, { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));
      const inp = document.getElementById('note-import-file');
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    }, { b64, name, password });
  };
  await sendDocx('секрет.docx', docx.toString('base64'), 'DocPass#42');

  const modal = page.locator('#modals .modal-back:not(.closing) .modal');
  await expect(modal.locator('h3')).toHaveText('Пароль файла Word');
  await expect(modal.locator('p b').first()).toHaveText('секрет.docx');
  await expect(modal.locator('#ni-imp-pw')).toHaveAttribute('type', 'password');
  await modal.locator('.actions button.primary').click();
  await expect(modal.locator('#ni-imp-err')).toHaveText('Введите пароль файла.');
  await modal.locator('#ni-imp-pw').fill('wrong-pass');
  await modal.locator('.actions button.primary').click();
  await expect(page.locator('#modals .modal-back:not(.closing) .modal #ni-imp-err'))
    .toHaveText('Неверный пароль файла. Попробуйте ещё раз.', { timeout: 20_000 });
  await expect(page.locator('#note-cards .note-card')).toHaveCount(0);
  await modal.locator('#ni-imp-pw').fill('DocPass#42');
  await modal.locator('.actions button.primary').click();
  await expect(page.locator('#note-title')).toHaveValue('Секретный заголовок', { timeout: 20_000 });
  await expect(page.locator('#note-body')).toHaveValue('Текст под паролем');
  await expect(page.locator('#note-cards .note-card', { hasText: 'Секретный заголовок' })).toBeVisible();
  await expect(page.locator('#modals .modal-back:not(.closing) .modal')).toHaveCount(0);

  // отмена окна пароля: вторая заметка не создаётся, виден тост, первая на месте
  await sendDocx('второй.docx', docx.toString('base64'), 'DocPass#42');
  const modal2 = page.locator('#modals .modal-back:not(.closing) .modal');
  await expect(modal2.locator('h3')).toHaveText('Пароль файла Word');
  await modal2.getByRole('button', { name: 'Отмена', exact: true }).click();
  await expect(page.locator('#modals .modal-back:not(.closing) .modal')).toHaveCount(0);
  await expect(page.locator('.toast', { hasText: 'второй.docx: Файл защищён паролем — импорт отменён' }).last()).toBeVisible();
  await expect(page.locator('#note-cards .note-card')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => App.store.listNotes().length)).toBe(1);
});

test('sheets: zoom out/in like Excel via toolbar buttons and Ctrl+wheel', async ({ page }) => {
  await openVault(page);
  await page.click('nav button[data-view=sheets]');
  await page.click('#btn-new-sheet');
  await expect(page.locator('#sheet-view')).toBeVisible();
  await expect(page.locator('#sheet-zoom-val')).toHaveText('100%');
  await page.click('#sheet-zoom-out');
  await expect(page.locator('#sheet-zoom-val')).toHaveText('80%');
  expect(await page.evaluate(() => document.getElementById('sheet-grid').style.zoom)).toBe('0.8');
  await page.evaluate(() => {
    NC.sheets.zoom(1);
  });
  await expect(page.locator('#sheet-zoom-val')).toHaveText('1%');
  await expect(page.locator('#sheet-zoom-out')).toBeDisabled();
  await page.click('#sheet-zoom-in');
  await expect(page.locator('#sheet-zoom-val')).toHaveText('2%');
  await page.evaluate(() => {
    const wrap = document.getElementById('sheet-wrap');
    wrap.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }));
  });
  await expect(page.locator('#sheet-zoom-val')).toHaveText('3%');
  await page.click('#sheet-zoom-val');
  await expect(page.locator('#sheet-zoom-val')).toHaveText('100%');
  expect(await page.evaluate(() => document.getElementById('sheet-grid').style.zoom)).toBe('');
});

test('lock clears chain details and dismisses the reference picker', async ({ page }) => {
  const errors = await openVault(page);
  await page.click('nav button[data-view=chains]');
  await page.evaluate(() => {
    const n = App.store.createNote({ title: 'Private reference' });
    const c = App.store.createChain({ title: 'Private chain', desc: 'Private description' });
    App.store.chainAddItem(c.id, { ref: n.id, refType: 'note' });
    NC.chains.open(c.id);
  });
  await page.fill('#chain-items textarea', 'Last edit');
  await page.click('#chain-items .ref');
  await expect(page.locator('#modals')).toContainText('Private reference');
  await page.evaluate(() => App.lock(true));
  await expect(page.locator('#scr-lock')).toBeVisible();
  for (const id of ['chain-cards', 'chain-items', 'modals']) {
    await expect(page.locator('#' + id)).toBeEmpty();
  }
  await page.fill('#lk-pw', PW);
  await page.click('#lk-go');
  await page.click('nav button[data-view=chains]');
  await page.click('#chain-cards .chain-card');
  await expect(page.locator('#chain-items textarea')).toHaveValue('Last edit');
  expect(errors).toEqual([]);
});

test('links go to the external handler after confirmation, including mailto', async ({ page }) => {
  await openVault(page);
  await page.evaluate(() => {
    window.opened = [];
    NC.bridge.platform = 'win';
    window.ncWin = { openExternal: url => window.opened.push(url) };
  });
  const urls = ['https://example.org', 'http://example.org', 'mailto:test@example.org'];
  for (const url of urls) {
    await page.evaluate(url => NC.links.open(url), url);
    await expect(page.locator('.link-confirm-url')).toHaveText(url);
    await page.click('#modals .modal-back:not(.closing) button.primary');
    await expect(page.locator('.link-confirm-url')).toHaveCount(0);
  }
  expect(await page.evaluate(() => window.opened)).toEqual(urls);
});

test('ncdata reports success only after the native write succeeds', async ({ page }) => {
  await openVault(page);
  const result = await page.evaluate(async () => {
    App.store.createNote({ title: 'Export' });
    const messages = [];
    App.toast = (text, kind) => messages.push(kind);
    NC.bridge.platform = 'win';
    const pw = 'test-password-1';
    let finish;
    let started;
    const startedP = new Promise(resolve => { started = resolve; });
    window.ncWin = { saveExport: () => new Promise(resolve => { finish = resolve; started(); }) };
    const pending = App.exportDataSelected(pw);
    await startedP;
    const before = messages.slice();
    finish(true);
    await pending;
    window.ncWin.saveExport = () => Promise.reject(new Error('disk full'));
    await App.exportDataSelected(pw);
    const failed = document.querySelector('#dx-msg').textContent;
    NC.bridge.platform = 'android';
    window.ncAndroid = { saveExport: () => false };
    await App.exportDataSelected(pw);
    return { before, messages, failed };
  });
  expect(result.before).toEqual([]);
  expect(result.messages).toEqual(['ok', 'err', 'err']);
  expect(result.failed).toContain('disk full');
});

test('ncdata round-trips files over 64 MiB without a size limit', async ({ page }) => {
  await openVault(page);
  const result = await page.evaluate(async () => {
    // Keep the real JSON and FileReader path, bypass the dev localStorage quota.
    App.save = async () => {};
    App.logAction = () => {};
    const n = App.store.createNote({ title: 'Large-секрет' });
    const size = 65 * 1024 * 1024;
    App.store.updateNote(n.id, { att: { pic: { d: 'A'.repeat(size) } } });
    let file, writes = 0;
    App.downloadExport = (name, bytes) => {
      writes++;
      file = new File([bytes], name);
      return 'exports';
    };
    const pw = 'test-password-1';
    await App.exportDataSelected(pw);
    const raw = await file.text();
    const encrypted = JSON.parse(raw);
    const imported = await App.importDataFile(file, pw);
    const copy = App.store.listNotes().find(note => note.id !== n.id);
    const length = copy ? copy.att.pic.d.length : -1;
    // Кириллица: 33M символов = 66 МБ в UTF-8 (прежний предел 64 МБ по байтам).
    App.store.exportData = () => ({ app: 'NoteClean', kind: 'dataxfer', v: 1, notes: [{ title: 'Длинный', body: 'я'.repeat(33 * 1024 * 1024) }] });
    await App.exportDataSelected(pw);
    const cyrImport = await App.importDataFile(file, pw);
    const cyr = App.store.listNotes().find(note => note.title === 'Длинный');
    return {
      writes, imported: imported.notes, length, cyrImport: cyrImport.notes,
      cyrLen: cyr ? cyr.body.length : -1,
      encVersion: encrypted.v, encAlg: encrypted.enc, plain: raw.includes('секрет') || raw.includes('Large-')
    };
  });
  expect(result.writes).toBe(2);
  expect(result.imported).toBe(1);
  expect(result.length).toBe(65 * 1024 * 1024);
  expect(result.cyrImport).toBe(1);
  expect(result.cyrLen).toBe(33 * 1024 * 1024);
  expect(result.encVersion).toBe(2);
  expect(result.encAlg).toBe('A256GCM');
  expect(result.plain).toBe(false);
});

test('ncdata picker exports only the ticked notes, tables, chains and webs', async ({ page }) => {
  await openVault(page);
  const ids = await page.evaluate(() => {
    const s = App.store;
    const n1 = s.createNote({ title: 'Первая' });
    s.createNote({ title: 'Вторая' });
    const sh = s.createSheet({ title: 'Нужный лист' });
    s.createSheet({ title: 'Лишний лист' });
    const ch = s.createChain({ title: 'Нужная цепочка' });
    s.createChain({ title: 'Лишняя цепочка' });
    const w = s.addWeb('Нужная паутина');
    s.addWeb('Лишняя паутина');
    const a = s.addNode({ label: 'A', web: w.id });
    const b = s.addNode({ label: 'B', web: w.id });
    s.addNodeEdge(a.id, b.id, 'связь', w.id);
    window.__exp = null;
    App.downloadExport = async (name, bytes) => { window.__exp = JSON.parse(new TextDecoder().decode(bytes)); return 'exports'; };
    return { n1: n1.id, sh: sh.id, ch: ch.id, w: w.id };
  });
  await page.click('nav button[data-view=settings]');
  await page.click('#dx-export');
  const modal = page.locator('#modals .modal-wide');
  await expect(modal).toBeVisible();
  // 2 notes + 2 sheets + 2 chains + 3 webs (main + two added)
  await expect(modal.locator('.dx-pick-total')).toHaveText('Выбрано: 9 из 9');
  await modal.locator('.dx-pick-tools button', { hasText: 'Снять всё' }).click();
  await expect(modal.locator('.dx-pick-total')).toHaveText('Выбрано: 0 из 9');
  await modal.locator(`.dx-pick-row input[data-kind="notes"][data-id="${ids.n1}"]`).check();
  await modal.locator(`.dx-pick-row input[data-kind="sheets"][data-id="${ids.sh}"]`).check();
  await modal.locator(`.dx-pick-row input[data-kind="chains"][data-id="${ids.ch}"]`).check();
  await modal.locator(`.dx-pick-row input[data-kind="webs"][data-id="${ids.w}"]`).check();
  await expect(modal.locator('.dx-pick-total')).toHaveText('Выбрано: 4 из 9');
  await modal.locator('.actions button.primary').click();
  // Поверх окна выбора открывается окно пароля файла
  const pwModal = page.locator('#modals .modal-back:not(.closing) .modal:not(.modal-wide)');
  await expect(pwModal.locator('h3')).toHaveText('Шифрование файла .ncdata');
  // Слишком короткий пароль / несовпадение — окно не закрывается
  await pwModal.locator('#dx-exp-pw').fill('short');
  await pwModal.locator('#dx-exp-pw2').fill('short');
  await pwModal.locator('.actions button.primary').click();
  await expect(pwModal.locator('#dx-exp-err')).toContainText('минимум 8 символов');
  await pwModal.locator('#dx-exp-pw').fill('test-password-1');
  await pwModal.locator('#dx-exp-pw2').fill('test-password-2');
  await pwModal.locator('.actions button.primary').click();
  await expect(pwModal.locator('#dx-exp-err')).toContainText('не совпадают');
  await pwModal.locator('#dx-exp-pw2').fill('test-password-1');
  await pwModal.locator('.actions button.primary').click();
  await expect(page.locator('#modals .modal-back:not(.closing)')).toHaveCount(0);
  await expect(modal).toBeHidden();
  const res = await page.evaluate(async () => {
    const env = window.__exp;
    const raw = JSON.stringify(env);
    return {
      v: env.v, enc: env.enc, kdf: env.kdf && env.kdf.alg,
      plain: raw.includes('Первая') || raw.includes('Нужный лист'),
      exp: await NC.crypto.openDataxfer(env, 'test-password-1')
    };
  });
  expect(res.v).toBe(2);
  expect(res.enc).toBe('A256GCM');
  expect(res.plain).toBe(false);
  const exp = res.exp;
  expect(exp.notes.map((x) => x.title)).toEqual(['Первая']);
  expect(exp.sheets.map((x) => x.title)).toEqual(['Нужный лист']);
  expect(exp.chains.map((x) => x.title)).toEqual(['Нужная цепочка']);
  expect(exp.webs.map((x) => x.name)).toEqual(['Нужная паутина']);
  expect(exp.nodes.map((x) => x.label).sort()).toEqual(['A', 'B']);
  expect(exp.edges).toHaveLength(1);
});

test('ncdata import: encrypted file asks for password, wrong password keeps vault, old plain v1 still imports', async ({ page }) => {
  await openVault(page);
  const env = await page.evaluate(async () => {
    App.save = async () => {};
    const s = App.store;
    const n = s.createNote({ title: 'Секрет', body: 'зашифрованное тело' });
    const data = s.exportData({ notes: true, sheets: true, chains: true, webs: true });
    data.appVersion = App.VERSION;
    data.profile = 'Тест';
    return NC.crypto.sealDataxfer(data, 'test-password-1', { alg: 'pbkdf2-sha512', it: 1000, dkLen: 32 });
  });
  const raw = JSON.stringify(env);
  expect(raw).not.toContain('Секрет');
  expect(raw).not.toContain('зашифрованное тело');
  const bytes = Array.from(Buffer.from(raw, 'utf8'));
  const titles = () => page.evaluate(() => App.store.listNotes().map((n) => n.title));
  const live = page.locator('#modals .modal-back:not(.closing) .modal');
  const before = (await titles()).length;

  // Отмена в окне пароля: импорт отменён, vault не меняется
  let p = page.evaluate(([b]) => App.importDataFile(new File([new Uint8Array(b)], 'records.ncdata')), [bytes]);
  await expect(live.locator('h3')).toHaveText('Пароль файла .ncdata');
  await live.locator('.actions button', { hasText: 'Отмена' }).click();
  expect(await p).toBe(null);
  await expect(page.locator('#dx-msg')).toHaveText('Импорт отменён.');
  expect((await titles()).length).toBe(before);

  // Неверный пароль → повторный запрос с ошибкой, vault не меняется
  p = page.evaluate(([b]) => App.importDataFile(new File([new Uint8Array(b)], 'records.ncdata')), [bytes]);
  await expect(live.locator('h3')).toHaveText('Пароль файла .ncdata');
  await live.locator('#dx-imp-pw').fill('wrong-password');
  await live.locator('.actions button.primary').click();
  await expect(live.locator('#dx-imp-err')).toHaveText('Неверный пароль файла. Попробуйте ещё раз.');
  expect((await titles()).length).toBe(before);
  // Верный пароль (Enter) → расшифровка и импорт
  await live.locator('#dx-imp-pw').fill('test-password-1');
  await live.locator('#dx-imp-pw').press('Enter');
  const res = await p;
  expect(res.notes).toBe(1);
  const list = await titles();
  expect(list.length).toBe(before + 1);
  expect(list).toContain('Секрет');
  await expect(page.locator('#modals .modal-back:not(.closing)')).toHaveCount(0);

  // Старый открытый .ncdata (v1) по-прежнему импортируется без пароля
  const legacy = JSON.stringify({ app: 'NoteClean', kind: 'dataxfer', v: 1, notes: [{ title: 'Старый файл', body: 'открытый' }] });
  const legacyRes = await page.evaluate(([s]) => App.importDataFile(new File([new TextEncoder().encode(s)], 'old.ncdata')), [legacy]);
  expect(legacyRes.notes).toBe(1);
  await expect(live).toHaveCount(0);
  expect(await titles()).toContain('Старый файл');
});

test('readable export picker exports only the ticked notes, tables, chains and webs', async ({ page }) => {
  await openVault(page);
  const ids = await page.evaluate(() => {
    const s = App.store;
    const n1 = s.createNote({ title: 'Нужная заметка', body: 'Текст заметки', tags: ['тег'], folder: 'Папка' });
    s.createNote({ title: 'Лишняя заметка', body: 'Скрытый текст' });
    const arch = s.createNote({ title: 'Архивная заметка', body: 'Из архива' });
    s.updateNote(arch.id, { arch: 1 });
    const sh = s.createSheet({ title: 'Нужный лист', cols: 2, rows: 3, data: [['2', '3'], ['=A1*B1', ''], ['', '']] });
    s.createSheet({ title: 'Лишний лист', cols: 1, rows: 1, data: [['скрыто']] });
    const ch = s.createChain({ title: 'Нужная цепочка', desc: 'Цель' });
    s.chainAddItem(ch.id, { comment: 'Первый шаг', status: 'lead', ref: n1.id, refType: 'note' });
    s.createChain({ title: 'Лишняя цепочка' });
    const w = s.addWeb('Нужная паутина');
    s.addWeb('Лишняя паутина');
    const a = s.addNode({ label: 'Алиса', kind: 'person', web: w.id });
    const b = s.addNode({ label: 'Москва', kind: 'place', web: w.id });
    s.addNodeEdge(a.id, b.id, 'живёт', w.id);
    window.__exp = [];
    App.downloadExport = async (name, bytes) => {
      window.__exp.push({ name, text: new TextDecoder().decode(bytes) });
      return 'exports';
    };
    return { n1: n1.id, arch: arch.id, sh: sh.id, ch: ch.id, w: w.id };
  });
  await page.click('nav button[data-view=settings]');
  await page.click('#ex-txt');
  const modal = page.locator('#modals .modal-wide');
  await expect(modal).toBeVisible();
  await expect(modal.locator('h3')).toHaveText('Экспорт данных (TXT)');
  await expect(modal.locator('.dx-pick-intro')).toHaveText('Отметьте записи, которые нужно включить в файл TXT.');
  // 2 notes + 1 archived + 2 sheets + 2 chains + 3 webs
  await expect(modal.locator('.dx-pick-total')).toHaveText('Выбрано: 10 из 10');
  await modal.locator('.dx-pick-tools button', { hasText: 'Снять всё' }).click();
  await modal.locator(`.dx-pick-row input[data-kind="notes"][data-id="${ids.n1}"]`).check();
  await modal.locator(`.dx-pick-row input[data-kind="notes"][data-id="${ids.arch}"]`).check();
  await modal.locator(`.dx-pick-row input[data-kind="sheets"][data-id="${ids.sh}"]`).check();
  await modal.locator(`.dx-pick-row input[data-kind="chains"][data-id="${ids.ch}"]`).check();
  await modal.locator(`.dx-pick-row input[data-kind="webs"][data-id="${ids.w}"]`).check();
  await expect(modal.locator('.dx-pick-total')).toHaveText('Выбрано: 5 из 10');
  await modal.locator('.actions button.primary').click();
  await expect(modal).toBeHidden();
  const res = await page.evaluate(async (ids) => {
    const sel = { notes: [ids.n1, ids.arch], sheets: [ids.sh], chains: [ids.ch], webs: [ids.w] };
    await App.exportReadable('md', sel, null);
    await App.exportReadable('html', sel, null);
    return { exp: window.__exp, exMsg: document.querySelector('#ex-msg').textContent };
  }, ids);
  const [txt, md, html] = res.exp;
  expect(res.exp.map((x) => x.name.replace(/.*\./, ''))).toEqual(['txt', 'md', 'html']);
  expect(txt.name).toMatch(/^NoteClean-export-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}\.txt$/);
  expect(txt.text).toContain('NoteClean — экспорт данных');
  expect(txt.text).toContain('Нужная заметка');
  expect(txt.text).toContain('Архивная заметка');
  expect(txt.text).toContain('архив');
  expect(txt.text).toContain('Нужный лист');
  expect(txt.text).toContain('2 | 3');
  expect(txt.text).toContain('6');
  expect(txt.text).not.toContain('=A1*B1');
  expect(txt.text).toContain('1. [зацепка] Первый шаг — Заметка · Нужная заметка');
  expect(txt.text).toContain('Персона: Алиса');
  expect(txt.text).toContain('Место: Москва');
  expect(txt.text).toContain('- Алиса — Москва: живёт');
  for (const hidden of ['Лишняя заметка', 'Скрытый текст', 'Лишний лист', 'Лишняя цепочка', 'Лишняя паутина']) {
    expect(txt.text).not.toContain(hidden);
    expect(md.text).not.toContain(hidden);
    expect(html.text).not.toContain(hidden);
  }
  expect(md.text).toContain('| 2 | 3 |');
  expect(md.text).toContain('| 6 |  |');
  expect(md.text).toContain('1. [зацепка] Первый шаг — Заметка · Нужная заметка');
  expect(md.text).toContain('- Алиса — Москва: живёт');
  expect(html.text).toContain('<table class="grid">');
  expect(html.text).toContain('<td>6</td>');
  expect(html.text).toContain('<ol class="steps">');
  expect(html.text).toContain('<li>Персона: Алиса</li>');
  expect(res.exMsg).toContain('Экспортировано (HTML, заметок: 2, таблиц: 1, цепочек: 1, паутин: 1)');
});

test('notes: an inserted photo is shown as an inline chip in the editor and removed by its ×', async ({ page }) => {
  await openVault(page);
  await page.click('#btn-new-note');
  await expect(page.locator('#editor')).toBeVisible();
  await page.fill('#note-title', 'Фото');
  await page.fill('#note-body', 'До фото ');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await page.setInputFiles('#note-img-file', { name: 'photo.png', mimeType: 'image/png', buffer: png });
  const chip = page.locator('#note-mirror .nb-chip');
  await expect(chip).toBeVisible();
  await expect(chip.locator('.nb-chip-name')).toHaveText('photo.png');
  await expect(chip.locator('.nb-chip-img')).toHaveAttribute('src', /^data:image\/png;base64,/);
  await expect(page.locator('#note-body')).toHaveValue(/!\[\]\(nc-att:[A-Za-z0-9]+\)/);
  await chip.locator('.nb-chip-img').click();
  await expect(page.locator('#modals .modal h3')).toHaveText('Изображение');
  await expect(page.locator('#modals .modal .nb-view img')).toBeVisible();
  await page.click('#modals .modal .actions button');
  await expect(page.locator('#modals .modal-back')).toHaveCount(0);
  await chip.locator('.nb-chip-x').click();
  await expect(page.locator('#note-mirror .nb-chip')).toHaveCount(0);
  await expect(page.locator('#note-body')).toHaveValue('До фото ');
  await expect.poll(() => page.evaluate(() => Object.keys(App.store.listNotes()[0].att || {}).length)).toBe(0);
});

test('note shows a live character count and no version number in the metadata', async ({ page }) => {
  await openVault(page);
  await page.click('#btn-new-note');
  await page.fill('#note-title', 'Счётчик');
  await page.fill('#note-body', 'Привет, мир!');
  await expect(page.locator('#note-chars')).toHaveText('12');
  await expect(page.locator('#note-meta')).toContainText('Символов: 12');
  await expect(page.locator('#note-meta')).not.toContainText('версия');
  await page.fill('#note-body', 'Привет, мир! 😀');
  await expect(page.locator('#note-chars')).toHaveText('14');
  await page.evaluate(() => NC.i18n.apply('en'));
  await expect(page.locator('#note-meta')).toContainText('Characters: 14');
  await expect(page.locator('#note-meta')).not.toContainText('version');
  await page.evaluate(() => NC.i18n.apply('ru'));
});

/** Mock desktop spell host (ISpellChecker IPC) for browser tests. */
async function installSpellHost(page) {
  await page.addInitScript(() => {
    const dict = {
      'Превет': { misspelled: true, suggestions: ['Привет', 'Приветик'] },
      'mispelled': { misspelled: true, suggestions: ['misspelled'] },
    };
    window.__spell = { calls: [], added: [], batch: [] };
    window.ncWin = {
      spellCheck(word) {
        window.__spell.calls.push(word);
        const e = dict[word];
        return Promise.resolve(e
          ? { available: true, misspelled: e.misspelled, suggestions: e.suggestions.slice() }
          : { available: true, misspelled: false, suggestions: [] });
      },
      spellCheckMany(words) {
        window.__spell.batch.push(...words);
        return Promise.resolve({
          available: true,
          flags: words.map((w) => !!(dict[w] && dict[w].misspelled)),
        });
      },
      spellAdd(word) {
        window.__spell.added.push(word);
        dict[word] = { misspelled: false, suggestions: [] };
        return Promise.resolve(true);
      },
    };
  });
}

/** Real right-click on the first occurrence of a word in #note-body. */
async function rightClickOnWord(page, word) {
  const pt = await page.evaluate((w) => {
    const ta = document.getElementById('note-body');
    const r = ta.getBoundingClientRect();
    const idx = ta.value.indexOf(w);
    if (idx < 0) return null;
    const end = idx + w.length;
    const y = r.top + 24;
    for (let dx = 4; dx < Math.min(r.width - 4, 420); dx += 2) {
      const x = r.left + dx;
      const cp = document.caretPositionFromPoint(x, y);
      if (!cp || cp.offsetNode !== ta) continue;
      if (cp.offset > idx && cp.offset < end) return { x, y };
    }
    return null;
  }, word);
  expect(pt).not.toBeNull();
  await page.mouse.click(pt.x, pt.y, { button: 'right' });
}

test('notes: right-click on a misspelled word opens a short spell menu, adds to dictionary and falls back to compact edit menu', async ({ page }) => {
  await installSpellHost(page);
  const errors = await openVault(page);
  await page.click('#btn-new-note');
  await page.fill('#note-title', 'Диктант');
  await page.fill('#note-body', 'Превет марок mispelled');
  // portable spell check: native WebView underline is off, our mirror draws wavy marks
  await expect(page.locator('#note-body')).toHaveAttribute('spellcheck', 'false');
  await expect(page.locator('#note-mirror .nb-miss')).toHaveText(['Превет', 'mispelled']);
  // turning the setting off removes the wavy marks, turning it on brings them back
  await page.evaluate(() => App.applySpell(false));
  await expect(page.locator('#note-mirror .nb-miss')).toHaveCount(0);
  await page.evaluate(() => App.applySpell(true));
  await expect(page.locator('#note-mirror .nb-miss')).toHaveText(['Превет', 'mispelled']);

  await rightClickOnWord(page, 'Превет');
  await expect(page.locator('#spell-ctx')).toBeVisible();
  await expect(page.locator('#fmt-ctx')).toBeHidden();
  await expect(page.locator('#spell-ctx-title')).toHaveText('Превет');
  await expect(page.locator('#spell-ctx-items button')).toHaveText(['Привет', 'Приветик']);
  await expect(page.locator('#spell-ctx-add')).toBeVisible();
  await expect(page.locator('#spell-ctx-add')).toHaveText('Добавить в словарь');
  expect(await page.evaluate(() => {
    const ta = document.getElementById('note-body');
    return [ta.selectionStart, ta.selectionEnd];
  })).toEqual([0, 6]);

  // a suggestion replaces the misspelled word
  await page.locator('#spell-ctx-items button', { hasText: 'Привет' }).first().click();
  await expect(page.locator('#note-body')).toHaveValue('Привет марок mispelled');
  await expect(page.locator('#spell-ctx')).toBeHidden();

  // add the word to the dictionary
  await page.fill('#note-body', 'Превет марок mispelled');
  await rightClickOnWord(page, 'Превет');
  await expect(page.locator('#spell-ctx')).toBeVisible();
  await page.click('#spell-ctx-add');
  await expect(page.locator('#spell-ctx')).toBeHidden();
  await expect(page.locator('#toasts .toast', { hasText: 'Слово добавлено в словарь' })).toBeVisible();
  expect(await page.evaluate(() => window.__spell.added)).toEqual(['Превет']);
  await expect(page.locator('#note-body')).toHaveValue('Превет марок mispelled');
  await expect(page.locator('#note-mirror .nb-miss')).toHaveText(['mispelled']);

  // the same word is now accepted: compact edit menu, no formatting menu
  await rightClickOnWord(page, 'Превет');
  await expect(page.locator('#spell-ctx')).toBeVisible();
  await expect(page.locator('#spell-ctx-title')).toBeHidden();
  await expect(page.locator('#spell-ctx-add')).toBeHidden();
  await expect(page.locator('#spell-ctx-items button')).toHaveText(['Вырезать', 'Скопировать', 'Вставить', 'Выделить всё']);
  await expect(page.locator('#fmt-ctx')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.locator('#spell-ctx')).toBeHidden();

  // English UI translates the menu
  await page.evaluate(() => NC.i18n.apply('en'));
  await rightClickOnWord(page, 'mispelled');
  await expect(page.locator('#spell-ctx')).toBeVisible();
  await expect(page.locator('#spell-ctx-add')).toHaveText('Add to dictionary');
  await expect(page.locator('#spell-ctx-items button').first()).toHaveText('misspelled');

  // right-click on empty space below the text keeps the system menu (no custom menu)
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const ta = document.getElementById('note-body');
    ta.focus(); ta.setSelectionRange(0, 0);
  });
  await page.evaluate(() => {
    window.__ctx = [];
    document.getElementById('note-body').addEventListener('contextmenu', (e) => {
      window.__ctx.push(e.defaultPrevented);
    });
  });
  const box = await page.locator('#note-body').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 20, { button: 'right' });
  await expect(page.locator('#spell-ctx')).toBeHidden();
  await expect(page.locator('#fmt-ctx')).toBeHidden();
  expect(await page.evaluate(() => window.__ctx)).toEqual([false]);
  expect(errors).toEqual([]);
});

test('notes: right-click on a multi-word selection keeps the formatting menu (spell host is not asked)', async ({ page }) => {
  await installSpellHost(page);
  await openVault(page);
  await page.click('#btn-new-note');
  await page.fill('#note-title', 'Выделение');
  await page.fill('#note-body', 'Превет марок mispelled');
  await page.evaluate(() => {
    const ta = document.getElementById('note-body');
    ta.focus(); ta.setSelectionRange(0, 12);
    const r = ta.getBoundingClientRect();
    ta.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 24 }));
  });
  await expect(page.locator('#fmt-ctx')).toBeVisible();
  await expect(page.locator('#spell-ctx')).toBeHidden();
  await expect(page.locator('#fmt-ctx-title')).toHaveText('Превет марок');
  expect(await page.evaluate(() => window.__spell.calls)).toEqual([]);
});

test('notes: without the spell host a selected word keeps the formatting menu', async ({ page }) => {
  await openVault(page);
  await page.click('#btn-new-note');
  await page.fill('#note-title', 'Без моста');
  await page.fill('#note-body', 'Превет марок');
  await page.evaluate(() => {
    const ta = document.getElementById('note-body');
    ta.focus(); ta.setSelectionRange(0, 6);
    const r = ta.getBoundingClientRect();
    ta.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 24 }));
  });
  await expect(page.locator('#fmt-ctx')).toBeVisible();
  await expect(page.locator('#spell-ctx')).toBeHidden();
});

test('backup panel shows the data root and lets the user choose the auto backup folder', async ({ page }) => {
  const errors = await openVault(page);
  const pid = await page.evaluate(() => App.profileId || 'default');
  // первый автобэкап при входе в новый профиль завершается до подмены моста
  await expect.poll(() => page.evaluate(id => !!localStorage.getItem('nc.autoBackupLast.' + id), pid)).toBe(true);
  await page.evaluate(() => {
    const id = App.profileId || 'default';
    localStorage.removeItem('nc.autoBackupDir.' + id);
    localStorage.removeItem('nc.autoBackupLast.' + id);
    // хост: реальные пути, системный выбор папки и запись копии
    NC.bridge.roots = async () => ({ data: 'C:\\NoteClean\\data', exports: 'C:\\NoteClean\\data\\exports' });
    window.__chosen = [];
    NC.bridge.pickFolder = async (current, title) => {
      window.__chosen.push({ current, title });
      return { dir: 'D:\\Backups\\NoteClean', label: 'D:\\Backups\\NoteClean' };
    };
    NC.bridge.platform = 'win';
    window.__saves = [];
    window.ncWin = {
      saveExport: (name, b64, dir) => {
        window.__saves.push({ name, dir, size: b64.length });
        return Promise.resolve(true);
      }
    };
    return id;
  });
  await page.click('nav button[data-view=settings]');
  await expect(page.locator('#view-settings')).toBeVisible();
  await expect(page.locator('#st-backup-root-path')).toHaveText('C:\\NoteClean\\data');
  await expect(page.locator('#st-backup-dir-path')).toHaveText('C:\\NoteClean\\data\\exports');
  await expect(page.locator('#st-auto-backup-dir')).toHaveText('C:\\NoteClean\\data\\exports');
  await expect(page.locator('#st-auto-backup-dir-state')).toHaveText('по умолчанию');
  await expect(page.locator('#st-auto-backup-reset')).toBeHidden();

  await page.click('#st-auto-backup-pick');
  await expect(page.locator('#st-auto-backup-dir')).toHaveText('D:\\Backups\\NoteClean');
  await expect(page.locator('#st-auto-backup-dir-state')).toHaveText('');
  await expect(page.locator('#st-auto-backup-reset')).toBeVisible();
  expect(await page.evaluate(() => window.__chosen)).toEqual([
    { current: '', title: 'Выберите папку для автобэкапа' }
  ]);
  expect(await page.evaluate(id => JSON.parse(localStorage.getItem('nc.autoBackupDir.' + id)), pid))
    .toEqual({ dir: 'D:\\Backups\\NoteClean', label: 'D:\\Backups\\NoteClean' });

  // автобэкап пишет копию в выбранную папку
  await page.evaluate(() => { App.autoBackupMaybe(); });
  await expect.poll(() => page.evaluate(() => window.__saves.length)).toBe(1);
  const save = await page.evaluate(() => window.__saves[0]);
  expect(save.dir).toBe('D:\\Backups\\NoteClean');
  expect(save.name).toMatch(/^NoteClean-auto-\d{4}-\d{2}-\d{2}\.nce$/);
  expect(save.size).toBeGreaterThan(0);

  await page.click('#st-auto-backup-reset');
  await expect(page.locator('#st-auto-backup-dir')).toHaveText('C:\\NoteClean\\data\\exports');
  await expect(page.locator('#st-auto-backup-dir-state')).toHaveText('по умолчанию');
  await expect(page.locator('#st-auto-backup-reset')).toBeHidden();
  expect(await page.evaluate(id => localStorage.getItem('nc.autoBackupDir.' + id), pid)).toBeNull();

  await page.evaluate(() => NC.i18n.apply('en'));
  await expect(page.locator('#st-backup-root .save-root-label')).toHaveText('Data folder root');
  await expect(page.locator('#st-auto-backup-dir-state')).toHaveText('default');
  await expect(page.locator('#st-auto-backup-pick')).toContainText('Choose folder');
  expect(errors).toEqual([]);
});

test('Android keeps the default auto backup folder and offers no folder picker', async ({ page }) => {
  const errors = await openVault(page);
  const pid = await page.evaluate(() => App.profileId || 'default');
  await expect.poll(() => page.evaluate(id => !!localStorage.getItem('nc.autoBackupLast.' + id), pid)).toBe(true);
  const result = await page.evaluate(async () => {
    const id = App.profileId || 'default';
    // даже сохранённый ранее пользовательский путь на Android игнорируется
    localStorage.setItem('nc.autoBackupDir.' + id, JSON.stringify({ dir: 'content://stale/tree', label: 'Stale' }));
    localStorage.removeItem('nc.autoBackupLast.' + id);
    NC.bridge.platform = 'android';
    window.__saves = [];
    window.ncAndroid = {
      paths: () => JSON.stringify({ data: '/data/user/0/local.noteclean/files', exports: 'Download/NoteClean' }),
      saveExport: function (name, b64) {
        window.__saves.push({ name: name, size: b64.length, argc: arguments.length });
        return true;
      }
    };
    const roots = await NC.bridge.roots();
    let pickErr = null;
    try { await NC.bridge.pickFolder('', 'title'); } catch (e) { pickErr = e.message; }
    App.autoBackupMaybe();
    return { roots, pickErr };
  });
  expect(result.roots).toEqual({ data: '/data/user/0/local.noteclean/files', exports: 'Download/NoteClean' });
  expect(result.pickErr).toBe('Выбор папки доступен только в Windows-версии.');
  await expect.poll(() => page.evaluate(() => window.__saves.length)).toBe(1);
  const save = await page.evaluate(() => window.__saves[0]);
  expect(save.name).toMatch(/^NoteClean-auto-\d{4}-\d{2}-\d{2}\.nce$/);
  expect(save.size).toBeGreaterThan(0);
  expect(save.argc).toBe(2);
  // экран настроек показывает путь Android и не предлагает выбор папки
  await page.click('nav button[data-view=settings]');
  await expect(page.locator('#st-backup-root-path')).toHaveText('/data/user/0/local.noteclean/files');
  await expect(page.locator('#st-backup-dir-path')).toHaveText('Download/NoteClean');
  await expect(page.locator('#st-auto-backup-folder')).toBeHidden();
  expect(errors).toEqual([]);
});