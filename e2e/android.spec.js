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
  for (const view of ['notes', 'sheets', 'graph', 'sync', 'settings']) {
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

test('notes: archive chip appears and filters', async ({ page }) => {
  await openVault(page);
  await expect(page.locator('#note-chips')).toBeHidden();
  await page.click('#btn-new-note');
  await page.fill('#note-title', 'Журнал охраны');
  await page.click('#note-arch');
  const chip = page.locator('#note-chips .chip-btn', { hasText: 'Архив' });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(chip).toHaveClass(/\bon\b/);
  await expect(page.locator('.note-card', { hasText: 'Журнал охраны' })).toBeVisible();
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
