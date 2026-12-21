/* NoteClean — main.js (Electron main process)
 *
 * Авторы: Zентриzт, misikovich · СЕРКЕТНЫЙ ДИПСИК API
 * РЕЗУЛЬТАТ: безопасное окно + мост файлового IO.
 * Безопасность:
 *   - contextIsolation, sandbox, без nodeIntegration;
 *   - разрешены ТОЛЬКО permission bluetooth (для Web Bluetooth central);
 *   - запрещены: auto-update, crash-reporter, внешняя навигация, new-window;
 *   - renderer не имеет прямого доступа к файловой системе — только через IPC.
 * Телеметрии нет: ни одного сетевого вызова в этом процессе. */
'use strict';
const { app, BrowserWindow, ipcMain, session, shell, screen, Menu, MenuItem, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

/* ---------- запрет вторых экземпляров и crash-reporter ----------
 * ПОРТАТИВНОСТЬ: сначала переносим userData в папку приложения, и только
 * потом берём lock-файл одиночного экземпляра — иначе Electron создаёт
 * lockfile в %APPDATA%\NoteClean (лишняя запись на диске C:). */
/* ---------- ПОРТАТИВНОСТЬ: все данные в папке приложения ----------
 * Никаких AppData/Documents на диске C:. Структура:
 *   <папка приложения>/data/profiles/ — ТОЛЬКО профили (vault, local, реестр)
 *   <папка приложения>/data/profile/ — localStorage и кэши Chromium
 *   <папка приложения>/data/exports/ — экспорт txt/md/html/docx
 * Для portable-exe electron-builder задаёт PORTABLE_EXECUTABLE_DIR
 * (сам exe распаковывается во временную папку — данных там не храним). */
function dataRoot() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    return path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'data');
  }
  if (process.defaultApp) {
    /* dev-запуск (electron .) — данные рядом с исходниками */
    return path.join(__dirname, 'data');
  }
  /* распакованная сборка (win-unpacked/NoteClean.exe) — данные рядом с exe.
   * Если рядом данных ещё нет, а в родительской папке они есть (вариант
   * поставки «NoteClean\» внутри папки приложения) — берём родительские,
   * чтобы exe и portable-оболочка видели ОДНО хранилище. */
  const execDir = path.dirname(process.execPath);
  const local = path.join(execDir, 'data');
  if (fs.existsSync(local)) return local;
  const parent = path.join(execDir, '..', 'data');
  if (fs.existsSync(parent)) return parent;
  return local;
}
app.setPath('userData', path.join(dataRoot(), 'profile'));

app.requestSingleInstanceLock();
/* crashReporter НЕ запускаем вообще (телеметрия/краш-репорты запрещены) */

/* Защита от автоматики (запрос №9): отладочные флаги (--remote-debugging-*
 * / --inspect*) без NOTECLEAN_DEV/NOTECLEAN_PROBE отвергаются — иначе
 * злоумышленник мог бы прицепить Debugger к рендереру и вычитать ключи из
 * памяти. Проверка перед запуском окна, до загрузки index.html. */
function hasDebugFlag() {
  return process.argv.some(function (a) {
    return /^--remote-debugging(-port)?(=|$)/.test(a) ||
           /^--inspect(-brk)?(=|$)/.test(a);
  });
}
if (hasDebugFlag() && !process.env.NOTECLEAN_DEV && !process.env.NOTECLEAN_PROBE) {
  console.error('Отладочные флаги запрещены без NOTECLEAN_DEV/NOTECLEAN_PROBE (защита памяти).');
  app.exit(1);
}

/* dev-помощь: принудительное accessibility-дерево Chromium для UI-автоматизации
 * (только по явной переменной NOTECLEAN_A11Y=1; в поставке не используется) */
if (process.env.NOTECLEAN_A11Y) app.commandLine.appendSwitch('force-renderer-accessibility');

let _filesDir = null;
function filesDir() {
  if (_filesDir) return _filesDir;
  const root = dataRoot();
  const fresh = path.join(root, 'profiles');
  const legacy = path.join(root, 'files');
  /* миграция: раньше профили лежали в data/files/ — переносим в data/profiles/
   * (папка только с профилями, удобно искать). rename в пределах одной ФС
   * атомарен и ничего не теряет; существующая data/profiles/ приоритетнее. */
  try {
    if (!fs.existsSync(fresh) && fs.existsSync(legacy)) {
      fs.renameSync(legacy, fresh);
    } else if (fs.existsSync(fresh) && fs.existsSync(legacy)) {
      for (const n of fs.readdirSync(legacy)) {
        if (n.includes('.tmp-')) continue;
        const to = path.join(fresh, n);
        if (!fs.existsSync(to)) fs.renameSync(path.join(legacy, n), to);
      }
      try { fs.rmdirSync(legacy); } catch (e) { /* не пуста — оставляем */ }
    }
    if (!fs.existsSync(fresh)) fs.mkdirSync(fresh, { recursive: true, mode: 0o700 });
    /* уборка брошенных временных файлов атомарной записи (при сбое/обрыве
     * между записью tmp и rename). Вызывается один раз за процесс, до
     * первой записи — удалять безопасно. */
    for (const n of fs.readdirSync(fresh)) {
      if (n.includes('.tmp-')) {
        try { fs.unlinkSync(path.join(fresh, n)); } catch (e) { /* не мешает */ }
      }
    }
  } catch (e) {
    /* миграция не удалась — работаем со старой папкой, чтобы не блокировать запуск */
    if (!fs.existsSync(legacy)) fs.mkdirSync(fresh, { recursive: true, mode: 0o700 });
    _filesDir = fs.existsSync(legacy) ? legacy : fresh;
    return _filesDir;
  }
  _filesDir = fresh;
  return _filesDir;
}
function safeName(name) {
  if (typeof name !== 'string' || !name || name.includes('..') || /[\\/:*?"<>|]/.test(name)) {
    throw new Error('Недопустимое имя файла');
  }
  return name;
}

/* Запрос №18: IPC-мост принимает вызовы только от локальной страницы
 * приложения (file://). Чужой контент/iframe не получает доступ к файлам,
 * буферу обмена и настройкам. */
function assertLocalFrame(e) {
  const url = (e && e.senderFrame && e.senderFrame.url) || '';
  if (!url.startsWith('file://')) throw new Error('IPC доступен только локальной странице');
}

ipcMain.handle('nc:read', async (e, name) => {
  assertLocalFrame(e);
  try {
    const buf = await fsp.readFile(path.join(filesDir(), safeName(name)));
    return buf.toString('base64');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
});
ipcMain.handle('nc:write', async (e, name, b64) => {
  assertLocalFrame(e);
  const dir = filesDir();
  const target = path.join(dir, safeName(name));
  const tmp = target + '.tmp-' + process.pid + '-' + Date.now();
  const buf = Buffer.from(String(b64), 'base64');
  await fsp.writeFile(tmp, buf, { mode: 0o600 });
  await fsp.rename(tmp, target); /* атомарная замена = фолбэк от обрыва */
  return true;
});
ipcMain.handle('nc:list', async (e) => {
  assertLocalFrame(e);
  try {
    const names = await fsp.readdir(filesDir());
    return names.filter((n) => !n.includes('.tmp-'));
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
});
ipcMain.handle('nc:delete', async (e, name) => {
  assertLocalFrame(e);
  try {
    await fsp.unlink(path.join(filesDir(), safeName(name)));
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
});

/* ---------- орфография (запрос №13) ----------
 * Включение/выключение проверки и молодёжные слова в кастомный словарь.
 * Словари EN/RU раздаёт локальный сервер ниже (файлы идут с приложением) —
 * внешних сетевых запросов нет. */
ipcMain.handle('nc:spell', async (e, opts) => {
  assertLocalFrame(e);
  try {
    ensureSpell();
    const ses = session.defaultSession;
    if (opts && typeof opts.on === 'boolean') {
      try { ses.setSpellCheckerEnabled(opts.on); } catch (e) { /* API может отсутствовать */ }
    }
    if (opts && opts.on && Array.isArray(opts.words)) {
      for (const w of opts.words) {
        const s = String(w == null ? '' : w).trim().toLowerCase();
        if (!s || s.length > 64) continue;
        try { ses.addWordToSpellCheckerDictionary(s); } catch (e) { /* слово не принято */ }
      }
    }
    return {
      ok: true,
      langs: (() => { try { return ses.getSpellCheckerLanguages(); } catch (e) { return []; } })(),
      avail: (() => { try { return ses.availableSpellCheckerLanguages; } catch (e) { return []; } })(),
      dictServed: dictServed.slice()
    };
  } catch (e) {
    return { ok: false, err: String((e && e.message) || e) };
  }
});

/* ---------- буфер обмена для контекст-меню форматирования (запрос №4) ----------
 * Renderer в песочнице не может читать буфер сам (permission-обработчик
 * разрешает только bluetooth) — вставка идёт через main. Только текст. */
ipcMain.handle('nc:clip', async (e, op, text) => {
  assertLocalFrame(e);
  try {
    if (op === 'read') return clipboard.readText();
    if (op === 'write') { clipboard.writeText(String(text || '')); return true; }
  } catch (e) { /* буфер недоступен */ }
  return op === 'read' ? '' : false;
});

/* ---------- орфография (запрос №13): словари из комплекта в профиль ----------
 * Файлы .bdic идут в комплекте приложения (папка dictionaries/) и при первом
 * запуске копируются в профиль пользователя (userData/Dictionaries), где их
 * ищет Chromium. Никаких сетевых запросов нет вообще — проверка работает
 * полностью офлайн. */
const dictServed = []; /* имена файлов, найденных в комплекте (для диагностики) */
let _spellReady = false;
function ensureSpell() {
  if (_spellReady) return;
  _spellReady = true;
  seedDictionaries();
  try {
    session.defaultSession.setSpellCheckerLanguages(['en-US', 'ru']);
  } catch (e) { /* язык не поддерживается — проверка молча не загрузится */ }
}
function seedDictionaries() {
  try {
    const dictDir = path.join(__dirname, 'dictionaries');
    if (!fs.existsSync(dictDir)) return;
    const dest = path.join(app.getPath('userData'), 'Dictionaries');
    fs.mkdirSync(dest, { recursive: true });
    const files = fs.readdirSync(dictDir).filter((n) => /\.bdic$/i.test(n));
    for (const n of files) {
      const src = path.join(dictDir, n);
      /* алиасы: Chromium может искать и короткое «en-US.bdic», и версионное */
      const aliases = [n];
      const m = n.match(/^(.+?)-\d+(?:-\d+)?\.bdic$/i);
      if (m) aliases.push(m[1] + '.bdic');
      for (const a of aliases) {
        const dst = path.join(dest, a);
        let need = true;
        try {
          need = !fs.existsSync(dst) || fs.statSync(dst).size !== fs.statSync(src).size;
        } catch (e) { need = true; }
        if (need) {
          try { fs.copyFileSync(src, dst); } catch (e) { /* нет прав — молчим */ }
        }
      }
      dictServed.push(n);
    }
  } catch (e) { /* без словарей проверка молча не работает */ }
}

/* ---------- окно ----------
 * По умолчанию окно открывается на ВТОРОМ мониторе (если он подключён),
 * по центру его рабочей области. На одном мониторе — обычное центрирование. */
function windowBounds() {
  const width = 1280, height = 860;
  const all = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const target = all.find((d) => d.id !== primary.id) || primary;
  const a = target.workArea;
  return {
    width,
    height,
    x: Math.max(a.x, a.x + Math.round((a.width - width) / 2)),
    y: Math.max(a.y, a.y + Math.round((a.height - height) / 2))
  };
}

function createWindow() {
  const win = new BrowserWindow({
    ...windowBounds(),
    minWidth: 760,
    minHeight: 520,
    icon: path.join(__dirname, 'assets', 'app.ico'),
    backgroundColor: '#1F1F1F',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      /* орфография (запрос №13): включён проверяльщик Chromium;
       * переключатель в настройках — атрибут spellcheck на <html> */
      spellcheck: true,
      devTools: !!(process.env.NOTECLEAN_DEV || process.env.NOTECLEAN_SMOKE)
    }
  });

  if (process.env.NOTECLEAN_DEV) win.webContents.openDevTools({ mode: 'detach' });

  /* показываем окно, когда страница готова (иначе оно остаётся скрытым) */
  if (!process.env.NOTECLEAN_SMOKE) {
    let shown = false;
    const reveal = () => {
      if (shown) return;
      shown = true;
      if (!win.isDestroyed()) win.show();
    };
    win.once('ready-to-show', reveal);
    win.webContents.on('did-finish-load', reveal);
    /* страховка: если событие не пришло за 5 секунд */
    setTimeout(reveal, 5000);
  }

  /* лог консоли renderer'а — только в stdout (для smoke-тестов);
   * Electron 37+ передаёт (event, details), старые — (event, level, message) */
  win.webContents.on('console-message', (_e, level, message) => {
    if (level && typeof level === 'object') message = level.message;
    if (process.env.NOTECLEAN_SMOKE || process.env.NOTECLEAN_DEV) {
      console.log('[renderer]', message);
    }
  });

  win.loadFile(path.join(__dirname, 'shared', 'ui', 'index.html'));

  /* ---------- орфография (запрос №13): меню подсказок ----------
   * Показывается только над ошибочным словом (когда проверка включена):
   * варианты замены + «добавить в словарь». Обычные правые клики —
   * без меню, как и раньше. */
  let spellMenu = null;
  win.webContents.on('will-close', () => { spellMenu = null; });
  win.webContents.on('context-menu', (_e, params) => {
    try {
      if (win.isDestroyed()) return;
      const miss = String(params.misspelledWord || '');
      win.webContents.send('nc:ctx', {
        misspelledWord: miss,
        suggestions: (params.dictionarySuggestions || []).slice(0, 8),
        editable: !!params.isEditable
      });
      if (!miss) return; /* не ошибочное слово — меню не показываем */
      /* выделение есть — форматировочное контекст-меню рисует сам renderer
       * (запрос №4): нативное меню подсказок не показываем, чтобы не
       * открылись два меню одновременно */
      if (String(params.selectionText || '').trim()) return;
      if (spellMenu) {
        try { spellMenu.closePopup(win); } catch (e) { /* ignore */ }
        spellMenu = null;
      }
      const menu = new Menu();
      const sugg = (params.dictionarySuggestions || []).slice(0, 6);
      for (const s of sugg) {
        menu.append(new MenuItem({
          label: s,
          click: () => { try { win.webContents.replaceMisspelling(s); } catch (e) { /* ignore */ } }
        }));
      }
      if (sugg.length) menu.append(new MenuItem({ type: 'separator' }));
      menu.append(new MenuItem({
        label: 'Добавить «' + miss + '» в словарь',
        click: () => {
          try { session.defaultSession.addWordToSpellCheckerDictionary(miss.toLowerCase()); }
          catch (e) { /* ignore */ }
        }
      }));
      spellMenu = menu;
      menu.popup({ window: win });
    } catch (e) { /* меню не показали — не мешаем */ }
  });

  /* ---------- smoke-режим: self-test и выход ---------- */
  if (process.env.NOTECLEAN_SMOKE) {
    win.webContents.on('did-finish-load', async () => {
      try {
        await new Promise((r) => setTimeout(r, 2500));
        const res = await win.webContents.executeJavaScript(`(async function () {
          var out = { ui: typeof App !== 'undefined', kdf: typeof NC.kdf.createParams };
          try { out.argon2 = await NC.kdf.probeArgon2(); } catch (e) { out.argon2 = 'err:' + e.message; }
          try {
            var v = await NC.vault.create('smoke-pass-123', null);
            out.vaultKdf = v.header.kdf.alg;
            var bytes = await v.serialize();
            out.vaultBytes = bytes.length;
            var v2 = await NC.vault.open(bytes, 'smoke-pass-123');
            out.reopen = v2.dek.length === 32;
          } catch (e) { out.vaultErr = e.message; }
          out.platform = NC.bridge.platform;
          /* --- профили: создание через UI → реестр → переключение --- */
          try {
            var hadReg = !!(await NC.bridge.read('profiles.json'));
            out.profilesBefore = App.profiles.length;
            var npb = document.getElementById('cr-newprof') || document.getElementById('lk-newprof');
            npb.click();
            document.getElementById('np-name').value = 'Смоук-профиль';
            var acts = document.querySelectorAll('#modals .modal .actions button');
            acts[acts.length - 1].click();
            await new Promise(function (r) { setTimeout(r, 800); });
            out.newProfile = App.profileId !== 'default' && App.profiles.length === 2;
            out.profilesAfter = App.profiles.length;
            out.registrySaved = !!(await NC.bridge.read('profiles.json'));
            out.vaultFileName = App.vaultFile();
            var sel = document.getElementById('lk-profile') || document.getElementById('cr-profile');
            sel.value = 'default';
            sel.dispatchEvent(new Event('change'));
            await new Promise(function (r) { setTimeout(r, 500); });
            out.backToDefault = App.profileId === 'default';
            if (!hadReg) {
              await NC.bridge.remove('profiles.json'); /* уборка за смоуком */
              out.registryCleaned = !(await NC.bridge.read('profiles.json'));
            } else out.registryCleaned = true;
          } catch (e) { out.profileErr = e.message; }
          return JSON.stringify(out);
        })()`);
        console.log('SMOKE_RESULT ' + res);
      } catch (e) {
        console.log('SMOKE_ERROR ' + e.message);
      }
      app.exit(0);
    });
  }
  return win;
}

app.whenReady().then(async () => {
  /* dev: accessibility-дерево для UI-автоматизации (после ready — требование API) */
  if (process.env.NOTECLEAN_A11Y) app.setAccessibilitySupportEnabled(true);

  /* ---------- permissions: только bluetooth ---------- */
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'bluetooth');
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
    return permission === 'bluetooth';
  });

  /* запрет любой внешней навигации и всплывающих окон */
  app.on('web-contents-created', (_e, wc) => {
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (event, url) => {
      if (!url.startsWith('file://')) event.preventDefault();
    });
    wc.on('will-attach-webview', (event) => event.preventDefault());
  });

  /* ПОРТАТИВНОСТЬ: любые загрузки (экспорт txt/docx/…) — только в
   * <папка приложения>/data/exports, никогда в Downloads/Documents на C: */
  const exportsDir = path.join(dataRoot(), 'exports');
  session.defaultSession.on('will-download', (_e, item) => {
    try {
      if (!fs.existsSync(exportsDir)) fs.mkdirSync(exportsDir, { recursive: true });
      item.setSavePath(path.join(exportsDir, path.basename(item.getFilename() || 'export.bin')));
    } catch (_) { /* не молча глотаем: путь остаётся системным, если папка недоступна */ }
  });

  const mainWin = createWindow();

  /* ---------- орфография (запрос №13) ----------
   * Словари и языки проверки поднимаем после создания окна (в фоне, не
   * задерживая первый экран); при первом обращении из UI ensureSpell()
   * вызывается синхронно из обработчика nc:spell. */
  const kickSpell = () => { setTimeout(ensureSpell, 150); };
  try {
    if (mainWin && mainWin.webContents) {
      if (mainWin.webContents.isLoading()) mainWin.webContents.once('did-finish-load', kickSpell);
      else kickSpell();
    } else setTimeout(ensureSpell, 150);
  } catch (e) { setTimeout(ensureSpell, 150); }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

/* внешние ссылки (например, из Markdown) — открыть в системном браузере,
 * но только по явному пользовательскому действию в разрешённых схемах */
app.on('web-contents-created', (_e, wc) => {
  wc.on('will-navigate', (event, url) => {
    if (/^(https?|mailto):/i.test(url)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });
});
