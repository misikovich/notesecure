/* Smoke упакованного NoteClean.exe (1.2.15): старт, окно создания, версия, консоль. */
'use strict';
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { connect, waitFor, evalJs, collectErrors } = require('./cdp-lib');

const PORT = 9361;
const EXE = process.argv[2] || path.join(__dirname, '..', 'Note_clean_(win)', 'NoteClean', 'NoteClean.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-smoke-'));
  const proc = spawn(EXE, ['--remote-debugging-port=' + PORT], {
    cwd: path.dirname(EXE),
    env: Object.assign({}, process.env, {
      NOTECLEAN_PROBE: '1',
      PORTABLE_EXECUTABLE_DIR: dataDir
    })
  });
  const out = [];
  proc.stdout.on('data', (d) => out.push(d.toString()));
  proc.stderr.on('data', (d) => out.push(d.toString()));
  let ok = false, msg = '';
  try {
    await sleep(Number(process.env.SMOKE_WAIT || 3000));
    const { cdp } = await connect(PORT);
    const errs = collectErrors(cdp);
    await waitFor(cdp, "!!document.getElementById('scr-create') && !document.getElementById('scr-create').classList.contains('hidden')", 20000);
    const ver = await evalJs(cdp, "App.VERSION");
    const title = await evalJs(cdp, "document.title");
    const hasBtn = await evalJs(cdp, "!!document.getElementById('cr-go')");
    await sleep(800);
    ok = ver === '1.2.15' && hasBtn && errs.length === 0;
    msg = 'version=' + ver + ' title=' + title + ' btn=' + hasBtn + ' console=' + JSON.stringify(errs);
    cdp.ws.close();
  } catch (e) {
    msg = 'ERR ' + e.message + ' | ' + out.join('').slice(0, 600);
  } finally {
    try { proc.kill(); } catch (e) { /* ignore */ }
  }
  console.log((ok ? 'SMOKE OK  ' : 'SMOKE FAIL  ') + msg);
  process.exit(ok ? 0 : 1);
})();

