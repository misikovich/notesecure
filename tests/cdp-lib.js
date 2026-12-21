/* NoteClean tests — cdp-lib.js
 * Общая утилита для CDP-проб: запуск Electron, подключение к отладочному
 * порту, выполнение JS в рендере, ожидание DOM, сбор ошибок консоли.
 *
 * Запуск пробы: node cdp-<имя>.js
 * Требования:
 *   - в основном инстансе нужен env NOTECLEAN_PROBE=1
 *     (без него main.js блокирует --remote-debugging-port, запрос №9);
 *   - изолированная папка данных через PORTABLE_EXECUTABLE_DIR, чтобы
 *     не трогать пользовательские файлы. */
'use strict';
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');

const WIN_DIR = path.join(__dirname, '..', 'Note_clean_(win)');
const ELECTRON = path.join(WIN_DIR, 'node_modules', 'electron', 'dist', 'electron.exe');

/* ---------- CDP-клиент (минимум поверх WebSocket-протокола) ---------- */
class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = [];
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const l of this.listeners) if (l.method === msg.method) l.cb(msg.params);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('CDP timeout: ' + method));
        }
      }, 15000);
    });
  }
  on(method, cb) { this.listeners.push({ method, cb }); }
}

/* ---------- HTTP-поиск порта отладки ---------- */
function getDebugPort(port, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    (function poll() {
      const req = http.get({ host: '127.0.0.1', port, path: '/json/version' }, (res) => {
        let b = '';
        res.on('data', (c) => b += c);
        res.on('end', () => {
          try { resolve(JSON.parse(b)); } catch (e) { reject(e); }
        });
      });
      req.on('error', () => {
        if (Date.now() - t0 > timeoutMs) reject(new Error('Electron не поднял отладочный порт ' + port));
        else setTimeout(poll, 250);
      });
    })();
  });
}

/* ---------- подключение к странице (target type=page) ---------- */
async function connect(port) {
  const info = await getPageTarget(port);
  const WS = require('ws');
  const ws = new WS(info.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  const cdp = new CDP(ws);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  return { cdp, ws, info };
}

/* ищем target страницы (не browser), иначе Page.enable недоступен */
function getPageTarget(port, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    (function poll() {
      const req = http.get({ host: '127.0.0.1', port, path: '/json/list' }, (res) => {
        let b = '';
        res.on('data', (c) => b += c);
        res.on('end', () => {
          try {
            const list = JSON.parse(b);
            const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
            if (page) return resolve(page);
          } catch (e) { /* ещё не готово */ }
          retry();
        });
      });
      req.on('error', retry);
      function retry() {
        if (Date.now() - t0 > timeoutMs) return reject(new Error('нет page-target на порту ' + port));
        setTimeout(poll, 250);
      }
    })();
  });
}

/* ---------- запуск приложения (Electron по умолчанию, Rust-exe через NOTECLEAN_EXE) ---------- */
function launch({ port, env = {}, dataDir }) {
  const rustExe = process.env.NOTECLEAN_EXE || '';
  const args = rustExe ? ['--remote-debugging-port=' + port] : ['.', '--remote-debugging-port=' + port];
  const e = Object.assign({
    NOTECLEAN_PROBE: '1',
    PORTABLE_EXECUTABLE_DIR: dataDir || path.join(__dirname, '.probe-data-' + port)
  }, env);
  const proc = spawn(rustExe || ELECTRON, args, {
    cwd: rustExe ? path.dirname(rustExe) : WIN_DIR,
    env: Object.assign({}, process.env, e)
  });
  const out = [];
  proc.stdout.on('data', (d) => out.push(d.toString()));
  proc.stderr.on('data', (d) => out.push(d.toString()));
  proc.on('exit', (code) => { proc.exitCode = code; });
  return { proc, out };
}

/* ---------- ожидание выполнения выражения в рендере ---------- */
async function waitFor(cdp, expr, timeoutMs = 15000, intervalMs = 250) {
  const t0 = Date.now();
  for (;;) {
    try {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true });
      if (r.result && r.result.value) return r.result.value;
    } catch (e) { /* страница ещё грузится */ }
    if (Date.now() - t0 > timeoutMs) throw new Error('waitFor timeout: ' + expr);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/* ---------- выполнение выражения (один раз) ---------- */
async function evalJs(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) {
    throw new Error('evaluate: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
  }
  return r.result ? r.result.value : undefined;
}

/* ---------- human-presence nudge (запрос №9): без него humanOk=false ---------- */
async function nudge(cdp) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5, button: 'none' });
  /* В WebView2 ответ CDP приходит раньше, чем событие доставлено в страницу;
   * даём рендереру обработать mousemove до следующего Runtime.evaluate. */
  await new Promise((r) => setTimeout(r, 150));
}

/* ---------- отладочные коллекторы ---------- */
function collectErrors(cdp) {
  const errs = [];
  cdp.on('Runtime.exceptionThrown', (p) => {
    errs.push('EXC: ' + (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text));
  });
  cdp.on('Log.entryAdded', (p) => {
    if (p.entry && p.entry.level === 'error') errs.push('LOG: ' + p.entry.text);
  });
  return errs;
}

/* ---------- результат пробы ---------- */
function makeReporter(name) {
  const results = [];
  return {
    check(label, ok, extra) {
      results.push({ label, ok: !!ok, extra });
      console.log((ok ? 'PASS' : 'FAIL') + '  ' + label + (extra !== undefined ? '  [' + extra + ']' : ''));
    },
    summary() {
      const failed = results.filter((r) => !r.ok).length;
      console.log('\n' + name + ': ' + (results.length - failed) + '/' + results.length + ' PASS');
      if (failed) { console.error('FAILED: ' + results.filter((r) => !r.ok).map((r) => r.label).join('; ')); }
      return failed === 0;
    },
    results
  };
}

/* ---------- генератор PNG (zlib + CRC32) без внешних библиотек ---------- */
function makePng(width, height, rgb) {
  const zlib = require('zlib');
  function crc32(buf) {
    let c, table = [];
    for (let n = 0; n < 256; n++) {
      c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function chunk(type, data) {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const t = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
    return Buffer.concat([len, t, data, crc]);
  }
  const sig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = rgb[0]; row[2 + x * 3] = rgb[1]; row[3 + x * 3] = rgb[2];
  }
  const raw = Buffer.concat(Array(height).fill(row));
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

/* ---------- ожидание завершения ---------- */
function waitExit(proc, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    if (proc.exitCode !== null) return resolve(proc.exitCode);
    const t = setTimeout(() => { try { proc.kill(); } catch (e) {} reject(new Error('process timeout')); }, timeoutMs);
    proc.on('exit', (code) => { clearTimeout(t); resolve(code); });
  });
}

module.exports = { CDP, connect, launch, waitFor, evalJs, nudge, collectErrors, makeReporter, makePng, waitExit, WIN_DIR, ELECTRON };
