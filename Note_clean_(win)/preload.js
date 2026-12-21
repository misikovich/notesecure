/* NoteClean — preload.js (isolated world, sandbox)
 * Единственная «дырка» renderer'а во вне: файловый IO через IPC.
 * Bluetooth renderer делает сам через Web Bluetooth (navigator.bluetooth),
 * ему нужен только выданный main'ом permission 'bluetooth'.
 * Орфография (запрос №13): словари принадлежат main-процессу —
 * через ncSpell включаем проверку и засеиваем молодёжные слова. */
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

/* webFrame доступен в sandbox-preload; если нет — misspelled() вернёт null */
let webFrameRef = null;
try { webFrameRef = require('electron').webFrame; } catch (e) { /* ignore */ }

contextBridge.exposeInMainWorld('ncFile', {
  /* все данные — base64-строки (IPC безопаснее бинарных typed arrays) */
  read: (name) => ipcRenderer.invoke('nc:read', name),
  write: (name, b64) => ipcRenderer.invoke('nc:write', name, b64),
  list: () => ipcRenderer.invoke('nc:list'),
  delete: (name) => ipcRenderer.invoke('nc:delete', name)
});

contextBridge.exposeInMainWorld('ncSpell', {
  /* вкл/выкл проверки + молодёжные слова в кастомный словарь (main-процесс) */
  enable: (on, words) => ipcRenderer.invoke('nc:spell', {
    on: !!on,
    words: Array.isArray(words) ? words : []
  }),
  /* слово ошибочно? (встроенный проверяльщик Chromium; null — API недоступен) */
  misspelled: (w) => {
    try {
      return webFrameRef && typeof webFrameRef.isWordMisspelled === 'function'
        ? !!webFrameRef.isWordMisspelled(String(w))
        : null;
    } catch (e) { return null; }
  },
  /* последний контекстный клик main'а (подсказки/ошибочные слова) */
  onCtx: (cb) => {
    try { ipcRenderer.on('nc:ctx', (_e, p) => { try { cb(p); } catch (e) { /* ignore */ } }); }
    catch (e) { /* ignore */ }
  }
});

/* форматирование текста (запрос №4): буфер обмена для контекст-меню —
 * renderer в песочнице сам буфер читать не может (разрешён только bluetooth) */
contextBridge.exposeInMainWorld('ncFmt', {
  clipRead: () => ipcRenderer.invoke('nc:clip', 'read'),
  clipWrite: (t) => ipcRenderer.invoke('nc:clip', 'write', String(t == null ? '' : t))
});
