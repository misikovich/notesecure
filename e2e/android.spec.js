// The Material 3 phone skin (body.android). `?skin=android` turns it on in a
// normal browser, so these run without the APK; device checks stay manual.
const { test, expect } = require('@playwright/test');

const PW = 'Tr0ub4dor&3x-zz';

test.use({ viewport: { width: 412, height: 892 }, hasTouch: true, colorScheme: 'dark' });

async function openVault(page) {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/ui/index.html?skin=android');
  await expect(page.locator('body')).toHaveClass(/\bandroid\b/);
  await page.click('#cr-start');
  await page.fill('#cr-pw1', PW);
  await page.fill('#cr-pw2', PW);
  await page.click('#cr-go');
  await expect(page.locator('#app')).toBeVisible({ timeout: 30_000 });
  return errors;
}

const box = (loc) => loc.evaluate((el) => el.getBoundingClientRect().toJSON());

test('navigation bar: five tabs on screen, lock in the top bar', async ({ page }) => {
  const errors = await openVault(page);
  const vh = page.viewportSize().height;
  await expect(page.locator('#sidebar nav button:visible')).toHaveCount(5);
  for (const view of ['notes', 'sheets', 'graph', 'chains', 'settings']) {
    const tab = page.locator(`#sidebar nav button[data-view=${view}]`);
    const r = await box(tab);
    expect(r.bottom).toBeLessThanOrEqual(vh);
    await tab.click();
    await expect(page.locator(`#view-${view}`)).toBeVisible();
    await expect(page.locator('body')).toHaveAttribute('data-view', view);
    await expect(tab).toHaveClass(/active/);
  }
  // the label is drawn from data-short but must not be read twice
  await expect(page.getByRole('button', { name: 'Настройки', exact: true })).toHaveCount(1);
  await page.locator('#view-settings').getByRole('button', { name: 'Синхронизация', exact: true }).click();
  await expect(page.locator('#sync-go')).toBeVisible();
  await expect(page.locator('#sync-send')).toBeVisible();
  await expect(page.locator('#sidebar button[data-view=settings]')).toHaveClass(/active/);
  await page.evaluate(() => App.handleBack());
  await expect(page.locator('#view-settings')).toBeVisible();
  await page.evaluate(() => NC.i18n.apply('en'));
  const sync = page.locator('#view-settings').getByRole('button', { name: 'Sync', exact: true });
  await expect(sync).toBeInViewport();
  await expect(sync).toHaveCSS('min-height', '48px');
  const lock = await box(page.locator('#btn-lock'));
  expect(lock.top).toBeLessThan(80);
  expect(errors).toEqual([]);
});

test('notes: FAB opens the editor, back returns to the list', async ({ page }) => {
  await openVault(page);
  const fab = page.locator('#fab-dock #btn-new-note');
  await expect(fab).toBeVisible();
  await fab.click();
  await expect(page.locator('body')).toHaveClass(/\bediting\b/);
  await expect(fab).toBeHidden();
  await expect(page.locator('#sidebar nav')).not.toBeInViewport();
  await page.fill('#note-title', 'Склад №4');
  await page.fill('#note-body', 'Серый фургон у ворот');
  await page.click('#ed-back');
  await expect(page.locator('body')).not.toHaveClass(/\bediting\b/);
  await expect(page.locator('.note-card', { hasText: 'Склад №4' })).toBeVisible();
  await expect(fab).toBeVisible();
});

test('FAB stays hidden on the lock and create screens', async ({ page }) => {
  await openVault(page);
  const fab = page.locator('#fab-dock #btn-new-note');
  await expect(fab).toBeVisible();
  // scroll the list down so the FAB shrinks to its icon, then lock
  await page.evaluate(() => {
    for (let i = 0; i < 14; i++) App.store.createNote({ title: 'Заметка ' + (i + 1), body: 'Текст для прокрутки списка заметок.' });
  });
  await expect(page.locator('.note-card')).toHaveCount(14);
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('#view-notes .list, #view-notes .panel')].find((x) => x.scrollHeight > x.clientHeight + 30);
    el.scrollTop = 700;
  });
  await page.waitForTimeout(450);
  await expect(page.locator('body')).toHaveClass(/\bfab-mini\b/);
  await page.click('#btn-lock');
  await expect(page.locator('#scr-lock')).toBeVisible();
  await expect(fab).toBeHidden();
  // a new profile opens the create screen; the FAB lives in #fab-dock outside #app
  await page.click('#lk-who');
  await page.locator('.who-menu > button', { hasText: 'Новый профиль' }).click();
  await page.fill('#np-name', 'Второй');
  await page.locator('.modal button.primary').click();
  await expect(page.locator('#scr-create')).toBeVisible();
  await expect(fab).toBeHidden();
  // back to the first profile and unlock: the FAB returns on the notes list, full size
  await page.click('#cr-who');
  await page.locator('.who-menu .who-row', { hasText: 'Основное' }).locator('.who-pick').click();
  await expect(page.locator('#scr-lock')).toBeVisible();
  await page.fill('#lk-pw', PW);
  await page.click('#lk-go');
  await expect(page.locator('#app')).toBeVisible({ timeout: 30_000 });
  await expect(fab).toBeVisible();
  await expect(page.locator('body')).not.toHaveClass(/fab-mini/);
  const box = await fab.evaluate((el) => el.getBoundingClientRect().toJSON());
  expect(box.width).toBeGreaterThan(64);
});

test('notes: archive chip appears and filters', async ({ page }) => {
  await openVault(page);
  /* чип «Папки» есть всегда, поэтому ряд фильтров виден и без архива */
  await expect(page.locator('#note-chips')).toBeVisible();
  await expect(page.locator('#note-chips .chip-btn', { hasText: 'Все заметки' })).toBeVisible();
  await expect(page.locator('#note-chips .chip-btn[aria-label="Управление папками"]')).toBeVisible();
  await page.click('#btn-new-note');
  await page.fill('#note-title', 'Журнал охраны');
  await page.click('#note-arch');
  const chip = page.locator('#note-chips .chip-btn', { hasText: 'Архив' });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(chip).toHaveClass(/\bon\b/);
  await expect(page.locator('.note-card', { hasText: 'Журнал охраны' })).toBeVisible();
});

test('folders: phone chip opens the manager, creates, renames and deletes a folder', async ({ page }) => {
  await openVault(page);
  await page.locator('#note-chips .chip-btn[aria-label="Управление папками"]').click();
  const modal = page.locator('#modals .modal-back:not(.closing) .modal');
  await expect(modal.locator('h3')).toHaveText('Папки');
  await expect(modal.locator('.fm-empty')).toHaveText('Папок пока нет');
  await modal.getByRole('button', { name: 'Новая папка', exact: true }).click();

  let nameModal = page.locator('#modals .modal-back:not(.closing) .modal', { hasText: 'Новая папка' });
  await nameModal.locator('#fm-name').fill('Работа');
  await nameModal.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(modal.locator('.fm-row')).toHaveCount(1);
  await expect(modal.locator('.fm-name')).toHaveText('Работа');

  await modal.locator('.fm-row [data-act="rename"]').click();
  const renameModal = page.locator('#modals .modal-back:not(.closing) .modal', { hasText: 'Переименовать папку' });
  const nameInput = renameModal.locator('#fm-name');
  await expect(nameInput).toHaveValue('Работа');
  await nameInput.fill('Дела');
  await renameModal.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(modal.locator('.fm-name')).toHaveText('Дела');
  await expect(page.locator('#note-chips .chip-btn', { hasText: 'Дела' })).toBeVisible();

  await modal.locator('.fm-row [data-act="delete"]').click();
  const confirmModal = page.locator('#modals .modal-back:not(.closing) .modal', { hasText: 'Удалить папку «Дела»?' });
  await confirmModal.getByRole('button', { name: 'Да', exact: true }).click();
  await expect(modal.locator('.fm-empty')).toHaveText('Папок пока нет');
  await expect(page.locator('#note-chips .chip-btn', { hasText: 'Дела' })).toHaveCount(0);
});

test('notes: move-to-folder picker moves a note and creates a new folder', async ({ page }) => {
  await openVault(page);
  /* создаём папки в Store (на телефоне колонка скрыта, но Store общий) */
  await page.evaluate(() => { App.store.addFolder('Работа'); App.store.addFolder('Личное'); App.save(true); App.renderView(); });
  await page.click('#btn-new-note');
  await expect(page.locator('.note-folder-row')).toHaveCount(0);
  await page.fill('#note-title', 'План');
  const move = page.locator('#note-move');
  await expect(move).toBeVisible();

  await move.click();
  let picker = page.locator('#modals .modal-back:not(.closing) .modal', { hasText: 'Переместить в папку' });
  await expect(picker.locator('h3')).toHaveText('Переместить в папку');
  await expect(picker.locator('.fm-pick')).toHaveCount(4); // Без папки + 2 папки + Новая папка…
  await expect(picker.locator('.fm-pick.on .fm-name')).toHaveText('Без папки');
  await picker.locator('.fm-pick', { hasText: 'Работа' }).click();
  await expect(page.locator('.toast', { hasText: 'Заметка перемещена в папку «Работа»' }).last()).toBeVisible();
  expect(await page.evaluate(() => App.store.listNotes().find((n) => n.title === 'План').folder)).toBe('Работа');

  await move.click();
  picker = page.locator('#modals .modal-back:not(.closing) .modal', { hasText: 'Переместить в папку' });
  await expect(picker.locator('.fm-pick.on .fm-name')).toHaveText('Работа');
  await picker.locator('.fm-pick', { hasText: 'Без папки' }).click();
  await expect(page.locator('.toast', { hasText: 'Заметка перемещена в «Без папки»' }).last()).toBeVisible();
  expect(await page.evaluate(() => App.store.listNotes().find((n) => n.title === 'План').folder)).toBe('');

  await move.click();
  picker = page.locator('#modals .modal-back:not(.closing) .modal', { hasText: 'Переместить в папку' });
  await picker.locator('.fm-pick', { hasText: 'Новая папка…' }).click();
  const nameModal = page.locator('#modals .modal-back:not(.closing) .modal', { hasText: 'Новая папка' });
  await nameModal.locator('#fm-name').fill('Проекты');
  await nameModal.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(page.locator('.toast', { hasText: 'Заметка перемещена в папку «Проекты»' }).last()).toBeVisible();
  expect(await page.evaluate(() => App.store.listNotes().find((n) => n.title === 'План').folder)).toBe('Проекты');
});

test('folders: long-press drags a note card onto a folder chip (phone)', async ({ page }) => {
  const errors = await openVault(page);
  await page.evaluate(() => {
    App.store.addFolder('Работа');
    App.store.addFolder('Личное');
    App.store.createNote({ title: 'План', body: 'первый' });
    App.store.createNote({ title: 'Отчёт', body: 'второй' });
    App.save(true);
    App.renderView();
  });
  const card = page.locator('#note-cards .note-card', { hasText: 'План' });
  const chip = page.locator('#note-chips .chip-btn', { hasText: 'Работа' });
  await expect(chip).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  const c = await box(card);
  const t = await box(chip);
  const from = { x: c.x + c.width / 2, y: c.y + c.height / 2 };
  const to = { x: t.x + t.width / 2, y: t.y + t.height / 2 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
  await page.waitForTimeout(540); // долгое нажатие
  await expect(page.locator('body')).toHaveClass(/nc-dragging/);
  const steps = 10;
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{
        x: from.x + (to.x - from.x) * i / steps,
        y: from.y + (to.y - from.y) * i / steps,
      }],
    });
    await page.waitForTimeout(20);
  }
  await expect(chip).toHaveClass(/drop-target/);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.locator('.toast', { hasText: 'Заметка перемещена в папку «Работа»' }).last()).toBeVisible();
  expect(await page.evaluate(() => App.store.listNotes().find((n) => n.title === 'План').folder)).toBe('Работа');
  await expect(page.locator('#editor')).toBeHidden();
  await expect(page.locator('body')).not.toHaveClass(/nc-dragging/);
  await expect(chip).not.toHaveClass(/drop-target/);
  expect(errors).toEqual([]);
});

test('folders: folder chips stay reachable while dragging on a scrolled phone list', async ({ page }) => {
  await openVault(page);
  await page.evaluate(() => {
    App.store.addFolder('Работа');
    for (let i = 0; i < 14; i++) {
      App.store.createNote({ title: 'Запись ' + (i + 1), body: 'текст '.repeat(20) });
    }
    App.save(true);
    App.renderView();
  });
  await page.evaluate(() => { document.querySelector('#view-notes .notes-list').scrollTop = 100000; });
  await expect(page.locator('#note-chips')).not.toBeInViewport();
  const card = page.locator('#note-cards .note-card').last();
  const cardId = await card.getAttribute('data-id');
  const chip = page.locator('#note-chips .chip-btn', { hasText: 'Работа' });
  const c = await box(card);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: c.x + c.width / 2, y: c.y + c.height / 2 }],
  });
  await page.waitForTimeout(540);
  /* во время переноса ряд чипов закрепляется под верхней панелью */
  await expect(page.locator('body')).toHaveClass(/nc-dragging/);
  await expect(page.locator('#note-chips')).toBeInViewport();
  const t = await box(chip);
  expect(t.y).toBeGreaterThan(40);
  expect(t.y).toBeLessThan(130);
  const from = { x: c.x + c.width / 2, y: c.y + c.height / 2 };
  const to = { x: t.x + t.width / 2, y: t.y + t.height / 2 };
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{
        x: from.x + (to.x - from.x) * i / steps,
        y: from.y + (to.y - from.y) * i / steps,
      }],
    });
    await page.waitForTimeout(20);
  }
  await expect(chip).toHaveClass(/drop-target/);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.locator('.toast', { hasText: 'Заметка перемещена в папку «Работа»' }).last()).toBeVisible();
  expect(await page.evaluate((id) => {
    const n = App.store.getNote(id);
    return n ? n.folder : null;
  }, cardId)).toBe('Работа');
});

test('notes: chips keep their height when the list overflows', async ({ page }) => {
  await openVault(page);
  await page.evaluate(() => {
    for (let i = 0; i < 12; i++) App.store.createNote({ title: 'Заметка ' + i, folder: 'Дело 17', body: 'текст '.repeat(30) });
    App.save(true);
    App.renderView();
  });
  const chip = page.locator('#note-chips .chip-btn', { hasText: 'Дело 17' });
  await expect(chip).toBeVisible();
  expect((await box(page.locator('#note-chips'))).height).toBeGreaterThan(24); // it collapsed to 0 before
  // nothing sits on top of the chip
  const r = await box(chip);
  const hit = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y).closest('.chip-btn'), [r.x + r.width / 2, r.y + r.height / 2]);
  expect(hit).toBe(true);
});

test('graph: node dialog, inspector as a bottom sheet', async ({ page }) => {
  await openVault(page);
  await page.click('#sidebar nav button[data-view=graph]');
  await page.click('#fab-dock #g-add');
  await page.locator('.modal input').first().fill('Орлова');
  await page.locator('.modal button', { hasText: 'Создать' }).click();
  const sheet = page.locator('#g-inspector');
  await expect(sheet).toBeVisible();
  expect(await sheet.evaluate((el) => getComputedStyle(el).position)).toBe('fixed');
  const nav = await box(page.locator('#sidebar'));
  await expect.poll(async () => Math.abs((await box(sheet)).bottom - nav.top)).toBeLessThan(2);
  const s = await box(sheet);
  expect(s.height).toBeLessThanOrEqual(page.viewportSize().height / 2 + 1);
  await expect(page.locator('#fab-dock #g-add')).toBeHidden();
  await expect(page.locator('.graph-legend')).toBeHidden();
});

test('tables: row headers line up with the cells', async ({ page }) => {
  await openVault(page);
  await page.click('#sidebar nav button[data-view=sheets]');
  await page.click('#fab-dock #btn-new-sheet');
  const head = await box(page.locator('#sheet-grid .tbl-row').first());
  const cell = await box(page.locator('#sheet-grid .tbl-cell').first());
  expect(Math.abs(head.top - cell.top)).toBeLessThan(1);
  expect(Math.abs(head.height - cell.height)).toBeLessThan(1);
  expect(cell.width).toBeLessThan(160);
});

test('dialogs: entrance leaves no transform behind', async ({ page }) => {
  await openVault(page);
  await page.click('#sidebar nav button[data-view=graph]');
  await page.click('#fab-dock #g-add');
  const modal = page.locator('.modal');
  await expect(modal).toBeVisible();
  // a held transform skews accessibility bounds in Android WebView
  await expect.poll(() => modal.evaluate((el) => getComputedStyle(el).transform)).toBe('none');
});

function makeStoredXlsx() {
  const files = {
    'xl/worksheets/sheet1.xml': '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>Позиция</t></is></c><c r="B1" t="inlineStr"><is><t>Кол-во</t></is></c></row>' +
      '<row r="2"><c r="A2" t="inlineStr"><is><t>Болт</t></is></c><c r="B2"><v>4</v></c></row>' +
      '<row r="3"><c r="A3" t="inlineStr"><is><t>Гайка</t></is></c><c r="B3"><v>6</v></c></row>' +
      '<row r="4"><c r="A4" t="inlineStr"><is><t>Всего</t></is></c><c r="B4"><f>SUM($B$2:$B$3)</f><v>10</v></c></row>' +
      '</sheetData></worksheet>'
  };
  const locals = [], cds = [];
  let off = 0;
  const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xFFFF, 0); return b; };
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0, 0); return b; };
  for (const [name, content] of Object.entries(files)) {
    const nb = Buffer.from(name, 'utf8');
    const data = Buffer.from(content, 'utf8');
    locals.push(Buffer.concat([u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0), u32(0), u32(data.length), u32(data.length), u16(nb.length), u16(0), nb, data]));
    cds.push(Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0), u32(0), u32(data.length), u32(data.length), u16(nb.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(off), nb]));
    off += locals[locals.length - 1].length;
  }
  const cd = Buffer.concat(cds);
  const eocd = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(cds.length), u16(cds.length), u32(cd.length), u32(off), u16(0)]);
  return Buffer.concat([...locals, cd, eocd]);
}

test('tables: import button layout and xlsx import flow', async ({ page }) => {
  const errors = await openVault(page);
  await page.click('#sidebar nav button[data-view=sheets]');
  const impBtn = page.locator('#btn-import-sheets');
  const impEmpty = page.locator('#btn-import-sheets-empty');
  const lockBtn = page.locator('#btn-lock');
  await expect(impBtn).toBeVisible();
  await expect(impEmpty).toBeVisible();

  const ir = await box(impBtn);
  const lr = await box(lockBtn);
  expect(ir.right).toBeLessThanOrEqual(lr.left + 1);

  await page.setInputFiles('#sheet-import-file', {
    name: 'stock.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: makeStoredXlsx()
  });

  await expect(page.locator('body')).toHaveClass(/\bediting\b/);
  await expect(page.locator('#sheet-view')).toBeVisible();
  await expect(page.locator('#sheet-grid input[data-rc="3,1"]')).toHaveValue('10');

  const head = await box(page.locator('#sheet-grid .tbl-row').first());
  const cell = await box(page.locator('#sheet-grid .tbl-cell').first());
  expect(Math.abs(head.top - cell.top)).toBeLessThan(1);
  expect(Math.abs(head.height - cell.height)).toBeLessThan(1);

  await page.click('#sh-back');
  await expect(page.locator('body')).not.toHaveClass(/\bediting\b/);
  await expect(page.locator('#sheet-cards .note-card', { hasText: 'stock' })).toBeVisible();
  expect(errors).toEqual([]);
});
