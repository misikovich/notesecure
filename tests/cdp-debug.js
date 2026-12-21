/* Отладка: ошибки консоли при загрузке */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, evalJs, collectErrors } = require('./cdp-lib');
const PORT = 9346;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-dbg-'));
  const app = launch({ port: PORT, dataDir });
  await sleep(4000);
  try {
    const { cdp } = await connect(PORT);
    const errs = [];
    cdp.on('Runtime.exceptionThrown', (p) => {
      errs.push('EXC: ' + (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text) +
        ' @' + (p.exceptionDetails.url || '') + ':' + p.exceptionDetails.lineNumber);
    });
    cdp.on('Log.entryAdded', (p) => {
      if (p.entry && p.entry.level === 'error') errs.push('LOG: ' + p.entry.text + ' @' + (p.entry.url || ''));
    });
    /* перезагружаем страницу, чтобы поймать ошибки именно при загрузке */
    await cdp.send('Page.reload');
    await sleep(3000);
    const state = await evalJs(cdp, `JSON.stringify({
      hasNC: typeof NC !== 'undefined',
      hasUtil: typeof NC !== 'undefined' && !!NC.util,
      hasCrypto: typeof NC !== 'undefined' && !!NC.crypto,
      hasVault: typeof NC !== 'undefined' && !!NC.vault,
      hasBridge: typeof NC !== 'undefined' && !!NC.bridge,
      hasMd: typeof NC !== 'undefined' && !!NC.md,
      hasFmt: typeof NC !== 'undefined' && !!NC.fmt,
      hasApp: typeof App !== 'undefined',
      hasTransport: typeof NC !== 'undefined' && !!NC.transport,
      scripts: Array.from(document.scripts).map(s => s.src.split('/').pop())
    })`);
    console.log('STATE', state);
    await sleep(500);
    console.log('ERRORS(' + errs.length + '):');
    errs.slice(0, 20).forEach((e) => console.log(' -', e.slice(0, 500)));
    cdp.ws.close();
  } catch (e) {
    console.log('ERR', e.message);
    console.log('OUT', app.out.join('').slice(0, 3000));
  }
  try { app.proc.kill(); } catch (e) {}
  process.exit(0);
})();
