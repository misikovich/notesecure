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
  expect(errors).toEqual([]);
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
