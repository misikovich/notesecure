// Smoke tests for note folders in the web UI (desktop column and move picker).
const { test, expect } = require('@playwright/test');

const PW = 'Tr0ub4dor&3x-zz';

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

test('folders: column manages folders, note moves via picker, editor has no folder field', async ({ page }) => {
  const errors = await openVault(page);
  const folders = page.locator('#folder-list .folder-item');
  await expect(page.locator('.notes-folders')).toBeVisible();
  await expect(folders).toHaveCount(1);
  await expect(folders.first()).toContainText('Все заметки');
  await expect(folders.first().locator('.folder-acts')).toHaveCount(0);
  await expect(page.locator('#folder-list')).not.toContainText('Без папки');
  await expect(page.locator('#note-chips')).toBeHidden(); // desktop column replaces chips
  await expect(page.locator('#note-folder')).toHaveCount(0);
  await expect(page.locator('.note-folder-row')).toHaveCount(0);

  /* новая папка: пустое имя, зарезервированное имя, затем обычное */
  await page.click('#btn-new-folder');
  const nameModal = page.locator('#modals .modal-back:not(.closing) .modal', { hasText: 'Новая папка' });
  await expect(nameModal.locator('#fm-name')).toHaveAttribute('maxlength', '60');
  await nameModal.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(nameModal.locator('#fm-err')).toHaveText('Введите название папки.');
  await nameModal.locator('#fm-name').fill('Все заметки');
  await nameModal.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(nameModal.locator('#fm-err')).toHaveText('Это название нельзя использовать для папки.');
  await nameModal.locator('#fm-name').fill('  Работа   и дом ');
  await nameModal.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(page.locator('#modals .modal')).toHaveCount(0);
  await expect(folders).toHaveCount(2);
  await expect(folders.nth(1)).toContainText('Работа и дом');
  await expect(folders.nth(1).locator('.folder-acts button')).toHaveCount(2);
  await expect(folders.nth(1)).toHaveClass(/\bactive\b/);

  /* дубль отклоняется */
  await page.click('#btn-new-folder');
  const dupModal = page.locator('#modals .modal-back:not(.closing) .modal', { hasText: 'Новая папка' });
  await dupModal.locator('#fm-name').fill('Работа и дом');
  await dupModal.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(dupModal.locator('#fm-err')).toHaveText('Папка с таким названием уже есть.');
  await dupModal.getByRole('button', { name: 'Отмена', exact: true }).click();
  await expect(page.locator('#modals .modal')).toHaveCount(0);

  /* новая заметка наследует выбранную папку */
  await page.click('#btn-new-note');
  await page.fill('#note-title', 'Отчёт');
  await expect(page.locator('#editor')).toBeVisible();
  await expect(page.locator('#note-move')).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const n = App.store.listNotes().find((x) => x.title === 'Отчёт');
    return n ? n.folder : null;
  })).toBe('Работа и дом');

  /* окно «Переместить в папку»: «Без папки», папки и «Новая папка…» */
  await page.click('#note-move');
  let picker = page.locator('#modals .modal-back:not(.closing) .modal', { hasText: 'Переместить в папку' });
  await expect(picker.locator('h3')).toHaveText('Переместить в папку');
  await expect(picker.locator('.fm-pick')).toHaveCount(3);
  await expect(picker.locator('.fm-pick').nth(0)).toContainText('Без папки');
  await expect(picker.locator('.fm-pick.on .fm-name')).toHaveText('Работа и дом');

  await picker.locator('.fm-pick', { hasText: 'Без папки' }).click();
  await expect(page.locator('.toast', { hasText: 'Заметка перемещена в «Без папки»' }).last()).toBeVisible();
  expect(await page.evaluate(() => App.store.listNotes().find((n) => n.title === 'Отчёт').folder)).toBe('');
  await expect(page.locator('#editor')).toBeVisible();

  await page.click('#note-move');
  picker = page.locator('#modals .modal-back:not(.closing) .modal', { hasText: 'Переместить в папку' });
  await expect(picker.locator('.fm-pick.on .fm-name')).toHaveText('Без папки');
  await picker.locator('.fm-pick', { hasText: 'Работа и дом' }).click();
  await expect(page.locator('.toast', { hasText: 'Заметка перемещена в папку «Работа и дом»' }).last()).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const n = App.store.listNotes().find((x) => x.title === 'Отчёт');
    return n ? n.folder : null;
  })).toBe('Работа и дом');

  /* «Новая папка…» из окна переноса создаёт папку и переносит в неё заметку */
  await page.click('#note-move');
  picker = page.locator('#modals .modal-back:not(.closing) .modal', { hasText: 'Переместить в папку' });
  await picker.locator('.fm-pick', { hasText: 'Новая папка…' }).click();
  const newModal = page.locator('#modals .modal-back:not(.closing) .modal', { hasText: 'Новая папка' });
  await newModal.locator('#fm-name').fill('Личное');
  await newModal.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(page.locator('.toast', { hasText: 'Заметка перемещена в папку «Личное»' }).last()).toBeVisible();
  expect(await page.evaluate(() => App.store.listNotes().find((n) => n.title === 'Отчёт').folder)).toBe('Личное');
  await expect(folders).toHaveCount(3);
  /* список папок отсортирован по названию */
  const row = (name) => page.locator('#folder-list .folder-item', { hasText: name });
  await expect(row('Личное')).toHaveCount(1);
  await expect(row('Личное')).toHaveClass(/\bactive\b/);

  /* переименование из колонки обновляет папку у заметки */
  await row('Работа и дом').hover();
  await row('Работа и дом').locator('[title="Переименовать папку"]').click();
  const renameModal = page.locator('#modals .modal-back:not(.closing) .modal', { hasText: 'Переименовать папку' });
  await expect(renameModal.locator('#fm-name')).toHaveValue('Работа и дом');
  await renameModal.locator('#fm-name').fill('Проекты');
  await renameModal.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(row('Проекты')).toHaveCount(1);
  await expect(row('Работа и дом')).toHaveCount(0);
  expect(await page.evaluate(() => App.store.listFolders())).toEqual(['Личное', 'Проекты']);

  /* перенос заметки в «Проекты» и переименование этой папки */
  await page.click('#note-move');
  picker = page.locator('#modals .modal-back:not(.closing) .modal', { hasText: 'Переместить в папку' });
  await picker.locator('.fm-pick', { hasText: 'Проекты' }).click();
  await expect.poll(() => page.evaluate(() => {
    const n = App.store.listNotes().find((x) => x.title === 'Отчёт');
    return n ? n.folder : null;
  })).toBe('Проекты');
  await row('Проекты').hover();
  await row('Проекты').locator('[title="Переименовать папку"]').click();
  const renameModal2 = page.locator('#modals .modal-back:not(.closing) .modal', { hasText: 'Переименовать папку' });
  await renameModal2.locator('#fm-name').fill('Дела');
  await renameModal2.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(row('Дела')).toHaveCount(1);
  expect(await page.evaluate(() => App.store.listNotes().find((n) => n.title === 'Отчёт').folder)).toBe('Дела');

  /* удаление переносит заметку в «Без папки» */
  await row('Дела').hover();
  await row('Дела').locator('[title="Удалить папку"]').click();
  const confirmModal = page.locator('#modals .modal-back:not(.closing) .modal',
    { hasText: 'Удалить папку «Дела»?' });
  await expect(confirmModal).toContainText('Заметки из этой папки останутся');
  await confirmModal.getByRole('button', { name: 'Да', exact: true }).click();
  await expect(folders).toHaveCount(2);
  expect(await page.evaluate(() => App.store.listNotes().find((n) => n.title === 'Отчёт').folder)).toBe('');
  await expect(page.locator('.toast', { hasText: 'Папка удалена' }).last()).toBeVisible();

  /* удаление выбранной папки возвращает фильтр «Все заметки» */
  await row('Личное').click();
  await expect(row('Личное')).toHaveClass(/\bactive\b/);
  await row('Личное').hover();
  await row('Личное').locator('[title="Удалить папку"]').click();
  const confirmModal2 = page.locator('#modals .modal-back:not(.closing) .modal',
    { hasText: 'Удалить папку «Личное»?' });
  await confirmModal2.getByRole('button', { name: 'Да', exact: true }).click();
  await expect(folders).toHaveCount(1);
  await expect(folders.first()).toHaveClass(/\bactive\b/);
  expect(await page.evaluate(() => App.store.listFolders())).toEqual([]);
  expect(errors).toEqual([]);
});

test('folders: hovered row brightens its folder icon and action buttons stay readable', async ({ page }) => {
  const errors = await openVault(page);
  await page.evaluate(() => {
    App.store.addFolder('Работа');
    App.store.createNote({ title: 'План', body: 'текст', folder: 'Работа' });
    App.save(true);
    App.renderView();
  });
  const row = page.locator('#folder-list .folder-item', { hasText: 'Работа' });
  const colors = () => row.evaluate((el) => {
    const probe = document.createElement('span');
    document.body.appendChild(probe);
    const token = (v) => { probe.style.color = 'var(' + v + ')'; return getComputedStyle(probe).color; };
    const t = { fg: token('--fg'), fg2: token('--fg2'), muted: token('--muted'), accent: token('--accent'), err: token('--err') };
    probe.remove();
    const icon = el.querySelector(':scope > svg');
    const acts = el.querySelector('.folder-acts');
    const btn = acts.querySelector('svg');
    const cnt = el.querySelector(':scope > .small');
    return {
      row: getComputedStyle(el).color,
      icon: getComputedStyle(icon).color,
      btn: getComputedStyle(btn).color,
      dangerBtn: getComputedStyle(acts.querySelector('.icon-btn.danger svg')).color,
      actsVis: getComputedStyle(acts).visibility,
      cntOp: getComputedStyle(cnt).opacity,
      cntRect: cnt.getBoundingClientRect().toJSON(),
      rowRect: el.getBoundingClientRect().toJSON(),
      t
    };
  });
  await page.waitForTimeout(300);
  await page.evaluate(() => document.fonts.ready);
  const before = await colors();
  expect(before.icon).toBe(before.t.muted); // в покое иконка приглушена
  expect(before.cntRect.x).toBeGreaterThan(before.rowRect.x + before.rowRect.width / 2); // счётчик у правого края
  await row.hover();
  await expect.poll(async () => (await colors()).actsVis).toBe('visible');
  await page.waitForTimeout(250); // переход цвета
  const hover = await colors();
  expect(hover.row).toBe(hover.t.fg);      // текст светлеет
  expect(hover.icon).toBe(hover.t.fg);     // иконка папки — вместе с текстом, не тусклая
  expect(hover.btn).toBe(hover.t.fg2);     // кнопки переименования/удаления читаемы
  expect(hover.cntOp).toBe('0');           // счётчик уступает место кнопкам
  expect(Math.abs(hover.cntRect.x - before.cntRect.x)).toBeLessThan(0.5); // строка и счётчик не прыгают
  expect(Math.abs(hover.cntRect.y - before.cntRect.y)).toBeLessThan(0.5);
  await row.locator('[title="Удалить папку"]').hover();
  await page.waitForTimeout(200);
  const danger = await colors();
  expect(danger.dangerBtn).toBe(danger.t.err); // корзина при наведении — красная
  expect(errors).toEqual([]);
});

test('folders: note cards drag into folders (desktop, mouse)', async ({ page }) => {
  const errors = await openVault(page);
  await page.evaluate(() => {
    App.store.addFolder('Работа');
    App.store.addFolder('Личное');
    App.store.createNote({ title: 'Первая', body: 'раз' });
    App.store.createNote({ title: 'Вторая', body: 'два' });
    App.store.createNote({ title: 'Третья', body: 'три' });
    App.save(true);
    App.renderView();
  });
  const card = (title) => page.locator('#note-cards .note-card', { hasText: title });
  const row = (name) => page.locator('#folder-list .folder-item', { hasText: name });
  const noteFolder = (title) => page.evaluate((t) => {
    const n = App.store.listNotes().find((x) => x.title === t);
    return n ? (n.folder || '') : null;
  }, title);
  const targetLeft = async (loc) => {
    const b = await loc.boundingBox();
    return { x: b.x + 40, y: b.y + b.height / 2 };
  };
  const drag = async (loc, to, check) => {
    const b = await loc.boundingBox();
    const from = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x - 24, from.y, { steps: 4 });
    await expect(page.locator('body')).toHaveClass(/nc-dragging/);
    await page.mouse.move(to.x, to.y, { steps: 12 });
    if (check) await check();
    await page.mouse.up();
  };

  /* 1) зажать карточку, навести на папку (она подсвечивается), отпустить */
  await drag(card('Первая'), await targetLeft(row('Работа')), async () => {
    await expect(row('Работа')).toHaveClass(/drop-target/);
  });
  await expect(page.locator('.toast', { hasText: 'Заметка перемещена в папку «Работа»' }).last()).toBeVisible();
  await expect.poll(() => noteFolder('Первая')).toBe('Работа');
  await expect(row('Работа')).not.toHaveClass(/drop-target/);
  await expect(page.locator('body')).not.toHaveClass(/nc-dragging/);
  await expect(row('Работа').locator('.small')).toHaveText('1');
  await expect(page.locator('#editor')).toBeHidden(); // перенос не открывает заметку

  /* 2) перенос из открытой папки в другую: заметка уходит из текущего списка */
  await row('Работа').click();
  await expect(page.locator('#note-cards .note-card')).toHaveCount(1);
  await drag(card('Первая'), await targetLeft(row('Личное')));
  await expect.poll(() => noteFolder('Первая')).toBe('Личное');
  await expect(page.locator('#note-cards .note-card')).toHaveCount(0);
  await expect(page.locator('#notes-empty')).toBeVisible();
  await expect(row('Личное').locator('.small')).toHaveText('1');

  /* 3) «Все заметки» и своя же папка — не цели переноса */
  await row('Личное').click();
  await expect(page.locator('#note-cards .note-card')).toHaveCount(1);
  await drag(card('Первая'), await targetLeft(row('Все заметки')), async () => {
    await expect(row('Все заметки')).not.toHaveClass(/drop-target/);
    await expect(row('Личное')).not.toHaveClass(/drop-target/);
  });
  await expect.poll(() => noteFolder('Первая')).toBe('Личное');
  await expect(page.locator('#note-cards .note-card')).toHaveCount(1);
  await drag(card('Первая'), await targetLeft(row('Личное')), async () => {
    await expect(row('Личное')).not.toHaveClass(/drop-target/);
  });
  await expect.poll(() => noteFolder('Первая')).toBe('Личное');
  await expect(page.locator('#editor')).toBeHidden();

  /* 4) перетаскивание для порядка в списке по-прежнему работает */
  await row('Все заметки').click();
  await expect(page.locator('#note-cards .note-card')).toHaveCount(3);
  const before = await page.evaluate(() => App.store.listNotes().map((n) => n.title));
  expect(before).toHaveLength(3);
  const second = await card(before[1]).boundingBox();
  const first = await card(before[0]).boundingBox();
  await drag(card(before[1]), { x: first.x + first.width / 2, y: first.y + 3 });
  await expect.poll(() => page.evaluate(() => App.store.listNotes().map((n) => n.title)))
    .toEqual([before[1], before[0], before[2]]);
  expect(await noteFolder('Первая')).toBe('Личное'); // порядок не меняет папку
  expect(errors).toEqual([]);
});

test('folders: narrow window moves notes by dragging cards onto folder chips', async ({ page }) => {
  const errors = await openVault(page);
  await page.setViewportSize({ width: 820, height: 900 });
  await page.evaluate(() => {
    App.store.addFolder('Работа');
    App.store.createNote({ title: 'План', body: 'текст' });
    App.save(true);
    App.renderView();
  });
  await expect(page.locator('.notes-folders')).toBeHidden();
  const chip = page.locator('#note-chips .chip-btn', { hasText: 'Работа' });
  await expect(chip).toBeVisible();
  const c = await page.locator('#note-cards .note-card', { hasText: 'План' }).boundingBox();
  const t = await chip.boundingBox();
  await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
  await page.mouse.down();
  await page.mouse.move(c.x + c.width / 2 + 24, c.y + c.height / 2, { steps: 3 });
  await expect(page.locator('body')).toHaveClass(/nc-dragging/);
  await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 12 });
  await expect(page.locator('body')).toHaveClass(/nc-dragging/);
  await expect(chip).toHaveClass(/drop-target/);
  await page.mouse.up();
  await expect(page.locator('.toast', { hasText: 'Заметка перемещена в папку «Работа»' }).last()).toBeVisible();
  expect(await page.evaluate(() => App.store.listNotes().find((n) => n.title === 'План').folder)).toBe('Работа');
  await expect(page.locator('#editor')).toBeHidden();
  expect(errors).toEqual([]);
});

test('folders: drag after typing in the editor still moves the note', async ({ page }) => {
  const errors = await openVault(page);
  await page.evaluate(() => {
    App.store.addFolder('Работа');
    App.store.createNote({ title: 'Черновик', body: 'старое' });
    App.save(true);
    App.renderView();
  });
  await page.locator('#note-cards .note-card', { hasText: 'Черновик' }).click();
  await expect(page.locator('#editor')).toBeVisible();
  await page.fill('#note-body', 'новое тело');
  /* не дожидаясь автосохранения: blur при нажатии на карточку сохраняет текст
     и перерисовывает список — перенос всё равно должен подхватить карточку */
  const c = await page.locator('#note-cards .note-card', { hasText: 'Черновик' }).boundingBox();
  const r = await page.locator('#folder-list .folder-item', { hasText: 'Работа' }).boundingBox();
  await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
  await page.mouse.down();
  await page.mouse.move(c.x + c.width / 2 - 24, c.y + c.height / 2, { steps: 4 });
  await expect(page.locator('body')).toHaveClass(/nc-dragging/);
  await page.mouse.move(r.x + 40, r.y + r.height / 2, { steps: 10 });
  await expect(page.locator('#folder-list .folder-item', { hasText: 'Работа' })).toHaveClass(/drop-target/);
  await page.mouse.up();
  await expect(page.locator('.toast', { hasText: 'Заметка перемещена в папку «Работа»' }).last()).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const n = App.store.listNotes().find((x) => x.title === 'Черновик');
    return n ? [n.folder, n.body] : null;
  })).toEqual(['Работа', 'новое тело']);
  expect(errors).toEqual([]);
});
