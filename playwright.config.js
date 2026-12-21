// End-to-end smoke tests: the web UI in its browser ("dev") mode.
// `npm run test:e2e` starts the dev server unless one is already running.
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  fullyParallel: true,
  reporter: process.env.CI ? 'line' : 'list',
  use: {
    baseURL: 'http://127.0.0.1:5173',
    locale: 'ru-RU',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node tools/dev-server.mjs',
    url: 'http://127.0.0.1:5173/ui/index.html',
    reuseExistingServer: true,
  },
});
