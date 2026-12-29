/* NoteClean — тесты папок заметок (Store) и нумерации списков в Markdown-превью.
 * Запуск:  node --test tests/*.test.js  (из корня проекта) */
'use strict';
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

for (const f of ['util', 'kdf', 'crypto', 'vault', 'store']) {
  require(path.join(__dirname, '..', 'web', 'core', f + '.js'));
}
require(path.join(__dirname, '..', 'web', 'ui', 'md.js'));
const NC = globalThis.NC;
const FAST_KDF = { alg: 'pbkdf2-sha512', it: 1000, dkLen: 32 };

/* ============ папки заметок ============ */

test('folders: создание пустой папки, нормализация пробелов, дубли и пустые имена', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  assert.deepEqual(s.listFolders(), []);

  assert.equal(s.addFolder('  Работа   и  дом  '), 'Работа и дом');
  assert.deepEqual(s.listFolders(), ['Работа и дом'], 'пустая папка видна без заметок');
  assert.deepEqual(s.get('folders', []), ['Работа и дом'], 'список хранится в настройке профиля');

  assert.equal(s.addFolder('Работа и дом'), null, 'дубль отклоняется');
  assert.equal(s.addFolder('  Работа  и дом '), null, 'дубль после нормализации отклоняется');
  assert.equal(s.addFolder(''), null);
  assert.equal(s.addFolder('   '), null);
  assert.equal(s.addFolder(null), null);
  assert.equal(s.addFolder(undefined), null);
  assert.deepEqual(s.listFolders(), ['Работа и дом']);

  /* папка, которая есть только у заметки (старый профиль), тоже считается занятой */
  s.createNote({ title: 'Старая', folder: 'Дела' });
  assert.deepEqual(s.listFolders(), ['Дела', 'Работа и дом']);
  assert.equal(s.addFolder('Дела'), null);
  /* и наоборот: переименование в папку из заметки запрещено */
  assert.equal(s.renameFolder('Работа и дом', 'Дела'), false);
});

test('folders: переименование обновляет список и все заметки, включая архив и корзину', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  assert.equal(s.addFolder('Дела'), 'Дела');
  assert.equal(s.addFolder('Личное'), 'Личное');
  const active = s.createNote({ title: 'Активная', folder: 'Дела' });
  const archived = s.createNote({ title: 'Архивная', folder: 'Дела' });
  const trashed = s.createNote({ title: 'В корзине', folder: 'Дела' });
  const tomb = s.createNote({ title: 'Удалена навсегда', folder: 'Дела' });
  const other = s.createNote({ title: 'Другая', folder: 'Личное' });
  s.archiveNote(archived.id);
  s.deleteNote(trashed.id);
  s.purgeNote(tomb.id);

  assert.equal(s.renameFolder('Дела', '  Проекты  2026 '), true);
  assert.deepEqual(s.listFolders(), ['Личное', 'Проекты 2026']);
  assert.equal(s.getNote(active.id).folder, 'Проекты 2026');
  assert.equal(s.getNote(tomb.id), null);
  assert.equal(v.get(archived.id).folder, 'Проекты 2026', 'архивная заметка переехала');
  assert.equal(v.get(trashed.id).folder, 'Проекты 2026', 'заметка из корзины переехала');
  assert.equal(s.getNote(other.id).folder, 'Личное', 'другие папки не затронуты');
  assert.equal(v.get(tomb.id).tomb, 1);
  assert.equal(v.get(tomb.id).folder, undefined, 'tombstone не трогаем (имя папки в него не пишется)');

  /* восстановленные заметки не возвращают старое имя папки */
  s.restoreNote(trashed.id);
  s.unarchiveNote(archived.id);
  assert.deepEqual(s.listFolders(), ['Личное', 'Проекты 2026']);

  /* ошибки и no-op */
  assert.equal(s.renameFolder('Дела', 'Ещё'), false, 'старой папки уже нет');
  assert.equal(s.renameFolder('Личное', 'Проекты 2026'), false, 'дубль');
  assert.equal(s.renameFolder('Личное', ''), false);
  assert.equal(s.renameFolder('Личное', '   '), false);
  assert.equal(s.renameFolder('Личное', 'Личное'), true, 'то же имя — no-op');
  assert.equal(s.renameFolder('Нет такой', 'Нет такой'), false, 'несуществующая папка — не no-op');
  assert.deepEqual(s.listFolders(), ['Личное', 'Проекты 2026']);

  /* переименование пустой папки и папки из старого профиля (без списка в настройках) */
  assert.equal(s.renameFolder('Личное', 'Семья'), true);
  assert.deepEqual(s.listFolders(), ['Проекты 2026', 'Семья']);
  s.set('folders', []);
  assert.deepEqual(s.listFolders(), ['Проекты 2026', 'Семья'], 'папки берутся из заметок');
  assert.equal(s.renameFolder('Семья', 'Родные'), true);
  assert.deepEqual(s.listFolders(), ['Проекты 2026', 'Родные']);
  assert.equal(s.getNote(other.id).folder, 'Родные');
});

test('folders: удаление переносит заметки в «Без папки», не удаляя их', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  s.addFolder('Дела');
  s.addFolder('Пустая');
  const active = s.createNote({ title: 'Активная', folder: 'Дела' });
  const archived = s.createNote({ title: 'Архивная', folder: 'Дела' });
  const trashed = s.createNote({ title: 'В корзине', folder: 'Дела' });
  s.archiveNote(archived.id);
  s.deleteNote(trashed.id);
  const plain = s.createNote({ title: 'Без папки' });

  assert.equal(s.deleteFolder('Дела'), true);
  assert.deepEqual(s.listFolders(), ['Пустая']);
  assert.equal(active.folder, '');
  assert.equal(v.get(archived.id).folder, '', 'архивная заметка тоже без папки');
  assert.equal(v.get(trashed.id).folder, '', 'заметка из корзины тоже без папки');
  assert.equal(s.listNotes().length, 2, 'заметки остались');
  assert.equal(s.listArchive().length, 1);
  assert.equal(s.listTrash().length, 1);
  assert.equal(s.getNote(plain.id).folder, '');
  assert.equal(s.listNotes({ folder: '' }).length, 2, 'обе активные заметки теперь без папки');

  /* пустая папка удаляется из списка; повторное и несуществующее — no-op */
  assert.equal(s.deleteFolder('Пустая'), true);
  assert.deepEqual(s.listFolders(), []);
  assert.equal(s.deleteFolder('Пустая'), false);
  assert.equal(s.deleteFolder('Нет такой'), false);
  assert.equal(s.deleteFolder(''), false);

  /* папка только из старого профиля (без явного списка) удаляется по заметкам */
  s.createNote({ title: 'Старая папка', folder: 'Архив дел' });
  s.createNote({ title: 'С пробелами', folder: 'Старые   дела' });
  assert.deepEqual(s.listFolders(), ['Архив дел', 'Старые дела']);
  assert.equal(s.deleteFolder('Архив дел'), true);
  assert.equal(s.getNote(active.id).folder, '');
  assert.equal(s.deleteFolder('Старые дела'), true, 'нормализованное имя находит заметку');
  assert.deepEqual(s.listFolders(), []);
});

test('folders: список папок сохраняется в vault и восстанавливается после открытия', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  s.addFolder('Работа');
  s.addFolder('Пустая');
  const n = s.createNote({ title: 'Отчёт', folder: 'Работа' });
  s.archiveNote(n.id);
  s.addFolder('Архивная папка');
  const a = s.createNote({ title: 'Старое', folder: 'Архивная папка' });
  s.archiveNote(a.id);
  s.deleteNote(a.id);

  const bytes = await v.serialize();
  const v2 = await NC.vault.open(bytes, 'pw', null);
  const s2 = new NC.store(v2, 'devB');
  assert.deepEqual(s2.listFolders(), ['Архивная папка', 'Пустая', 'Работа'],
    'пустые папки и папки архивных/удалённых заметок не теряются');
  assert.equal(s2.listNotes().length, 0);
  assert.equal(s2.listArchive().length, 1);
  assert.equal(s2.listTrash().length, 1);

  s.deleteFolder('Работа');
  const bytes2 = await v.serialize();
  const v3 = await NC.vault.open(bytes2, 'pw', null);
  const s3 = new NC.store(v3, 'devC');
  assert.deepEqual(s3.listFolders(), ['Архивная папка', 'Пустая']);
});

/* ============ Markdown: нумерация списков ============ */

test('md: упорядоченный список нумеруется по порядку, а не «1.» у каждого пункта', () => {
  assert.equal(
    NC.md.render('1. первый\n2. второй\n3. третий'),
    '<ol><li>первый</li><li>второй</li><li>третий</li></ol>');
});

test('md: пункты, разделённые пустыми строками, остаются одним списком', () => {
  assert.equal(
    NC.md.render('1. первый\n\n2. второй\n\n3. третий'),
    '<ol><li>первый</li><li>второй</li><li>третий</li></ol>');
  assert.equal(
    NC.md.render('1. первый\n\n\n2. второй'),
    '<ol><li>первый</li><li>второй</li></ol>');
  assert.equal(
    NC.md.render('- раз\n\n- два'),
    '<ul><li>раз</li><li>два</li></ul>');
});

test('md: список начинается с указанного числа (<ol start>)', () => {
  assert.equal(
    NC.md.render('3. третий\n4. четвёртый'),
    '<ol start="3"><li>третий</li><li>четвёртый</li></ol>');
  assert.equal(
    NC.md.render('2. второй\n\n3. третий'),
    '<ol start="2"><li>второй</li><li>третий</li></ol>');
  assert.equal(NC.md.render('1. один'), '<ol><li>один</li></ol>');
  assert.equal(NC.md.render('1) один\n2) два'), '<ol><li>один</li><li>два</li></ol>');
  assert.equal(NC.md.render('5) пять'), '<ol start="5"><li>пять</li></ol>');
});

test('md: смена вида списка или обычный текст завершает список', () => {
  assert.equal(
    NC.md.render('1. раз\n\n- пункт\n\n2. два'),
    '<ol><li>раз</li></ol>\n<ul><li>пункт</li></ul>\n<ol start="2"><li>два</li></ol>');
  assert.equal(
    NC.md.render('1. раз\n- пункт\n2. два'),
    '<ol><li>раз</li></ol>\n<ul><li>пункт</li></ul>\n<ol start="2"><li>два</li></ol>');
  assert.equal(
    NC.md.render('1. раз\n\nобычный текст\n\n2. два'),
    '<ol><li>раз</li></ol>\n<p>обычный текст</p>\n<ol start="2"><li>два</li></ol>');
});

test('md: задачи и нумерованные пункты-задачи сохраняют нумерацию', () => {
  assert.equal(
    NC.md.render('2. [ ] сделать\n3. [x] готово'),
    '<ol start="2"><li class="task"><span class="tick" aria-hidden="true"></span><span class="sr">[ ] </span>сделать</li>' +
    '<li class="task done"><span class="tick" aria-hidden="true"></span><span class="sr">[x] </span>готово</li></ol>');
  assert.equal(
    NC.md.render('1. a <script>alert(1)</script>'),
    '<ol><li>a &lt;script&gt;alert(1)&lt;/script&gt;</li></ol>',
    'HTML в пунктах по-прежнему экранируется');
});
