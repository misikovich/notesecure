/* NoteClean UI — dataxfer.js (1.2.16): экспорт и импорт выбранных данных
 *
 * Настройки → «Экспорт и импорт данных»: можно выгрузить в один файл
 * .ncdata (обычный JSON, UTF-8) заметки (включая архив), таблицы, цепочки
 * и паутины (список паутин, узлы, связи). Формат и проверка — в
 * Store.exportData / Store.importData (shared/core/store.js).
 *
 * Файл сохраняется тем же путём, что и остальные экспорты: на Windows —
 * напрямую в data/exports (App.downloadExport → Rust saveExport, без
 * диалога WebView2), на Android — в Download/NoteClean, в Electron/dev —
 * blob-загрузкой. Импорт ДОБАВЛЯЕТ данные в текущий профиль (не заменяет
 * существующие) и переназначает ссылки цепочек/связи паутин на новые id.
 * Старые форматы (vault.nce, TXT/Markdown/HTML/DOCX, импорт заметок
 * TXT/MD/DOCX) не затрагиваются. */
(function (global) {
  'use strict';
  var NC = global.NC;
  var App = global.App;
  var U = NC.util;
  var $ = App.$;

  // JSON, импорт в память и base64 в нативном мосте требуют нескольких копий файла.
  var MAX_FILE = 64 * 1024 * 1024;
  var TOO_LARGE = 'Размер файла превышает 64 МБ. Экспортируйте разделы по отдельности.';
  var TYPES = [['dx-notes', 'notes'], ['dx-sheets', 'sheets'], ['dx-chains', 'chains'], ['dx-webs', 'webs']];

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function stamp() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds()) + '-' + d.getMilliseconds();
  }
  function setMsg(s) {
    var el = $('dx-msg');
    if (el) el.textContent = s;
  }
  function selected() {
    var sel = {};
    TYPES.forEach(function (t) {
      var el = $(t[0]);
      sel[t[1]] = !el || !!el.checked;
    });
    return sel;
  }
  function counts(data) {
    return {
      notes: (data.notes || []).length,
      sheets: (data.sheets || []).length,
      chains: (data.chains || []).length,
      webs: (data.webs || []).length,
      nodes: (data.nodes || []).length,
      edges: (data.edges || []).length
    };
  }
  function countsText(c) {
    return 'заметки: ' + c.notes + ', таблицы: ' + c.sheets + ', цепочки: ' + c.chains +
      ', паутины: ' + c.webs + ', узлы: ' + c.nodes + ', связи: ' + c.edges;
  }
  function countsLog(c) {
    return 'заметки=' + c.notes + ', таблицы=' + c.sheets + ', цепочки=' + c.chains +
      ', паутины=' + c.webs + ', узлы=' + c.nodes + ', связи=' + c.edges;
  }

  async function exportSelected() {
    var store = App.store;
    if (!App.store) return;
    var sel = selected();
    if (!sel.notes && !sel.sheets && !sel.chains && !sel.webs) {
      setMsg('Отметьте хотя бы один раздел для экспорта.');
      App.toast('Нечего экспортировать', 'err');
      return;
    }
    var button = $('dx-export');
    if (button.disabled) return;
    button.disabled = true;
    setMsg('');
    try {
      var data = store.exportData(sel);
      var c = counts(data);
      if (!c.notes && !c.sheets && !c.chains && !c.nodes && !c.webs) {
        setMsg('Нет данных для экспорта.');
        App.toast('Нечего экспортировать', 'err');
        return;
      }
      data.appVersion = App.VERSION || '';
      data.profile = App.profileName ? App.profileName() : '';
      var name = 'NoteClean-data-' + stamp() + '.ncdata';
      var json = JSON.stringify(data);
      if (json.length > MAX_FILE) throw new Error(TOO_LARGE);
      var bytes = U.utf8(json);
      if (bytes.length > MAX_FILE) throw new Error(TOO_LARGE);
      var where = await App.downloadExport(name, bytes, 'application/json;charset=utf-8');
      if (App.store !== store) return;
      var place = where === 'android' ? 'в папку Download/NoteClean.' : 'в папку data/exports.';
      setMsg('Экспортировано (' + countsText(c) + ') ' + place);
      App.toast('Экспорт данных выполнен', 'ok');
      App.logAction('Экспорт данных: ' + countsLog(c));
    } catch (e) {
      if (App.store !== store) return;
      setMsg('Ошибка экспорта: ' + ((e && e.message) || e));
      App.toast('Ошибка экспорта: ' + ((e && e.message) || e), 'err');
    } finally {
      button.disabled = false;
    }
  }

  function importFile(file) {
    if (!App.store || !file) return Promise.resolve(null);
    if (typeof file.size === 'number' && file.size > MAX_FILE) {
      setMsg(TOO_LARGE);
      App.toast('Импорт не удался: ' + TOO_LARGE, 'err');
      return Promise.resolve(null);
    }
    var store = App.store;
    return App.readFile(file).then(function (bytes) {
      if (store !== App.store) return null;
      if (!bytes || bytes.length > MAX_FILE) throw new Error(TOO_LARGE);
      var text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (e) { throw new Error('Файл не в кодировке UTF-8'); }
      var payload;
      try { payload = JSON.parse(text); } catch (e) { throw new Error('Файл повреждён — это не JSON'); }
      var res = App.store.importData(payload);
      setMsg('Импортировано (' + countsText(res) + ').');
      App.toast('Данные импортированы', 'ok');
      App.logAction('Импорт данных: ' + countsLog(res));
      App.save(true);
      return res;
    }).catch(function (e) {
      var m = (e && e.message) || String(e);
      setMsg('Ошибка импорта: ' + m);
      App.toast('Импорт не удался: ' + m, 'err');
      return null;
    });
  }

  function init() {
    var exp = $('dx-export');
    if (!exp) return;
    exp.onclick = exportSelected;
    var imp = $('dx-import'), inp = $('dx-import-file');
    if (imp && inp) {
      imp.onclick = function () { inp.value = ''; inp.click(); };
      inp.onchange = function () {
        var f = this.files && this.files[0];
        this.value = '';
        if (f) importFile(f);
      };
    }
    var hint = $('dx-path-hint');
    if (hint) {
      hint.textContent = NC.bridge.platform === 'android'
        ? 'Файлы сохраняются в: Download/NoteClean/'
        : 'Файлы сохраняются в: папка приложения/data/exports/';
    }
  }

  NC.dataxfer = {
    selected: selected,
    exportSelected: exportSelected,
    importFile: importFile
  };
  App.exportDataSelected = exportSelected;
  App.importDataFile = importFile;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof globalThis !== 'undefined' ? globalThis : this);
