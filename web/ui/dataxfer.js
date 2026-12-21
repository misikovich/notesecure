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

  var MAX_FILE = 32 * 1024 * 1024;
  var TYPES = [['dx-notes', 'notes'], ['dx-sheets', 'sheets'], ['dx-chains', 'chains'], ['dx-webs', 'webs']];

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function stamp() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      '-' + pad2(d.getHours()) + pad2(d.getMinutes());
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

  function exportSelected() {
    if (!App.store) return;
    var sel = selected();
    if (!sel.notes && !sel.sheets && !sel.chains && !sel.webs) {
      setMsg('Отметьте хотя бы один раздел для экспорта.');
      App.toast('Нечего экспортировать', 'err');
      return;
    }
    var data = App.store.exportData(sel);
    var c = counts(data);
    if (!c.notes && !c.sheets && !c.chains && !c.nodes) {
      setMsg('Нет данных для экспорта.');
      App.toast('Нечего экспортировать', 'err');
      return;
    }
    data.appVersion = App.VERSION || '';
    data.profile = App.profileName ? App.profileName() : '';
    var name = 'NoteClean-data-' + stamp() + '.ncdata';
    var bytes = U.utf8(JSON.stringify(data, null, 2));
    try {
      var where = App.downloadExport
        ? App.downloadExport(name, bytes, 'application/json;charset=utf-8')
        : 'blob';
      var place = where === 'android' ? 'в папку Download/NoteClean.' : 'в папку data/exports.';
      setMsg('Экспортировано (' + countsText(c) + ') ' + place);
      App.toast('Экспорт данных выполнен', 'ok');
      App.logAction('Экспорт данных: ' + countsLog(c));
    } catch (e) {
      setMsg('Ошибка экспорта: ' + ((e && e.message) || e));
      App.toast('Ошибка экспорта: ' + ((e && e.message) || e), 'err');
    }
  }

  function importFile(file) {
    if (!App.store || !file) return Promise.resolve(null);
    if (typeof file.size === 'number' && file.size > MAX_FILE) {
      setMsg('Файл слишком большой (максимум 32 МБ).');
      App.toast('Импорт не удался: Файл слишком большой (максимум 32 МБ).', 'err');
      return Promise.resolve(null);
    }
    return App.readFile(file).then(function (bytes) {
      if (!bytes || bytes.length > MAX_FILE) throw new Error('Файл слишком большой (максимум 32 МБ).');
      var text;
      try { text = U.fromUtf8(bytes); } catch (e) { throw new Error('Файл не в кодировке UTF-8'); }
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
