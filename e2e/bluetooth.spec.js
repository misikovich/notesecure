const { test, expect } = require('@playwright/test');

test('Windows Bluetooth picker follows the app theme even when Windows is light', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.route('**/host/picker.css', route => route.fulfill({ path: 'desktop/host/picker.css' }));
  await page.addInitScript(() => { window.ipc = { postMessage() {} }; });
  await page.addInitScript({ path: 'desktop/host/host.js' });
  await page.goto('/ui/index.html');
  await page.waitForFunction(() => document.getElementById('nc-pick-css')?.sheet);
  await page.evaluate(() => {
    App.applyTheme('dark');
    ncWin.btConnect().catch(() => {});
  });
  const picker = page.locator('.nc-pick-panel');
  await expect(picker).toBeVisible();
  for (const theme of ['dark', 'light', 'dark']) {
    await page.evaluate(value => App.applyTheme(value), theme);
    const surface = await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--surface').trim());
    const matches = await picker.evaluate((el, color) => {
      const probe = document.createElement('div');
      probe.style.backgroundColor = color;
      document.body.append(probe);
      const match = getComputedStyle(probe).backgroundColor === getComputedStyle(el).backgroundColor;
      probe.remove();
      return match;
    }, surface);
    expect(matches).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(page.locator('body')).toHaveAttribute('data-theme', 'dark');
});

test('sync unlocks controls on disconnect, error and cancellation without stale listeners', async ({ page }) => {
  await page.goto('/ui/index.html');
  await page.click('#cr-start');
  await page.click('#cr-more');
  await page.check('#cr-nopw');
  await page.click('#cr-go');
  await page.click('button[data-view=sync]');
  await page.evaluate(() => {
    NC.bridge.platform = 'win';
    NC.bridge.bt.connectCentral = async () => ({ send: () => true, close() {} });
  });
  for (const event of ['closed', 'error', 'cancel']) {
    await page.click('#sync-go');
    await expect(page.locator('#sync-cancel')).toBeVisible();
    if (event === 'cancel') await page.click('#sync-cancel');
    else await page.evaluate(t => NC.bridge._btEvent({ t }), event);
    await expect(page.locator('#sync-go')).toBeEnabled({ timeout: 2000 });
    await expect(page.locator('#sync-all')).toBeEnabled();
    await expect(page.locator('#sync-cancel')).toBeHidden();
    expect(await page.evaluate(() => NC.bridge._btHandlers.length)).toBe(0);
  }
});

test('Android waits for notification completion and releases the pending send on disconnect', async ({ page }) => {
  await page.goto('/ui/index.html');
  const result = await page.evaluate(async () => {
    const ids = [];
    NC.bridge.platform = 'android';
    NC.bridge.bt.startPeripheral = async () => ({
      send(data, id) { ids.push(id); return true; }, close() {}
    });
    const t = await NC.transport.startPeripheral();
    const sent = t.send(new Uint8Array([1])).then(() => t.send(new Uint8Array([2])));
    await Promise.resolve();
    const before = ids.length;
    NC.bridge._btEvent({ t: 'notifyDone', id: ids[0], ok: true });
    await Promise.resolve();
    NC.bridge._btEvent({ t: 'closed' });
    return [before, ids.length, await sent.then(() => 'ok', () => 'failed'), NC.bridge._btHandlers.length];
  });
  expect(result).toEqual([1, 2, 'failed', 0]);
});
