/* NoteClean — юнит-тесты ядра: крипто, хранилище, домен, синхронизация.
 * Запуск:  node --test tests/        (из корня проекта) */
'use strict';
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

/* --- загрузка ядра (байт-код навешивает NC на globalThis) --- */
for (const f of ['util', 'kdf', 'crypto', 'vault', 'store', 'sync']) {
  require(path.join(__dirname, '..', 'shared', 'core', f + '.js'));
}
const NC = globalThis.NC;
const FAST_KDF = { alg: 'pbkdf2-sha512', it: 1000, dkLen: 32 };

/* ============ util ============ */

test('util: base64 roundtrip', () => {
  for (const n of [0, 1, 2, 3, 17, 255, 1000]) {
    const b = NC.util.randomBytes(n);
    assert.deepEqual(NC.util.b64decode(NC.util.b64encode(b)), b);
  }
});

test('util: canon стабилен и сортирует ключи', () => {
  const a = NC.util.canon({ b: 1, a: { d: 2, c: 3 }, arr: [1, 2] });
  const b = NC.util.canon({ arr: [1, 2], a: { c: 3, d: 2 }, b: 1 });
  assert.equal(a, b);
  assert.equal(a, '{"a":{"c":3,"d":2},"arr":[1,2],"b":1}');
});

test('util: проверка сложности пароля — слабые отклоняются, нормальные проходят', () => {
  const weak = ['11111111', '00000000', '12345678', '87654321', 'abcdefgh', 'qwertyui', 'asdfghjk',
    'password', 'qwerty123', '12121212', '12341234', 'abcabcabc', 'aaaaaaa1', 'short', 'пароль12'];
  for (const pw of weak) {
    const r = NC.util.pwStrength(pw);
    assert.equal(r.ok, false, 'должен быть отклонён: ' + pw);
    assert.ok(r.reason && r.reason.length > 5, 'есть причина отказа: ' + pw);
  }
  const good = ['star-pass-123', 'novyi-pass-456', 'lockout-pass-123', 'bio-pass-123456', 'Tr0ub4dor&3x', 'Мой-пароль-2026!'];
  for (const pw of good) {
    const r = NC.util.pwStrength(pw);
    assert.equal(r.ok, true, 'должен подойти: ' + pw + ' (' + r.reason + ')');
    assert.ok(r.score >= 3, 'оценка сложности: ' + pw);
  }
  assert.match(NC.util.pwStrength('11111111').reason, /повторяющ/i);
  assert.match(NC.util.pwStrength('12345678').reason, /последовательность/i);
  assert.match(NC.util.pwStrength('short').reason, /минимум 8/);
  assert.equal(NC.util.pwStrength('novyi-pass-456').label, 'Отличный пароль');
});

/* ============ крипто ============ */

test('crypto: создание/открытие хранилища, неверный пароль отклоняется', async () => {
  const { header, dek } = await NC.crypto.createHeader('секретный-пароль-1', null, FAST_KDF);
  assert.equal(header.fmt, 'NoteCleanVault');
  assert.equal(header.kdf.alg, 'pbkdf2-sha512');
  const opened = await NC.crypto.openHeader(header, 'секретный-пароль-1', null);
  assert.deepEqual(opened, dek);
  await assert.rejects(
    () => NC.crypto.openHeader(header, 'неверный', null),
    (e) => e.code === 'BAD_PASSWORD'
  );
  /* смена пароля */
  const h2 = await NC.crypto.rewrap(header, dek, 'секретный-пароль-1', null, 'новый-пароль', null, FAST_KDF);
  const d2 = await NC.crypto.openHeader(h2, 'новый-пароль', null);
  assert.deepEqual(d2, dek);
});

test('crypto: файл-ключ — второй фактор обязателен', async () => {
  const kf = NC.util.randomBytes(32);
  const { header, dek } = await NC.crypto.createHeader('pw', kf, FAST_KDF);
  assert.equal(header.kf, 1);
  const ok = await NC.crypto.openHeader(header, 'pw', kf);
  assert.deepEqual(ok, dek);
  await assert.rejects(() => NC.crypto.openHeader(header, 'pw', null), (e) => e.code === 'BAD_PASSWORD');
  await assert.rejects(() => NC.crypto.openHeader(header, 'pw', NC.util.randomBytes(32)), (e) => e.code === 'BAD_PASSWORD');
});

test('crypto: seal/open записи, подмена байта ломает расшифровку', async () => {
  const dek = NC.util.randomBytes(32);
  const frame = await NC.crypto.seal(dek, 7, { id: 'x', t: 'note', title: 'привет мир' });
  const obj = await NC.crypto.open(dek, 7, frame);
  assert.equal(obj.title, 'привет мир');
  /* неверный seq */
  await assert.rejects(() => NC.crypto.open(dek, 8, frame), (e) => e.code === 'CORRUPT');
  /* подмена ciphertext */
  const bad = new Uint8Array(frame);
  bad[20] ^= 0x40;
  await assert.rejects(() => NC.crypto.open(dek, 7, bad));
});

test('crypto: SAS-код детерминирован и 8 символов', async () => {
  const k = NC.util.randomBytes(32);
  const tr = NC.util.utf8('транскрипт');
  const s1 = await NC.crypto.sas(k, tr);
  const s2 = await NC.crypto.sas(k, tr);
  assert.equal(s1, s2);
  assert.match(s1, /^[A-Z2-7]{4}-[A-Z2-7]{4}$/);
});

/* ============ хранилище ============ */

test('vault: roundtrip сохранения, удаления и статистика', async () => {
  const v = await NC.vault.create('pw123', null, FAST_KDF);
  const dev = 'devA';
  v.put({ id: 'n1', t: 'note', title: 'Заметка', body: 'x'.repeat(1000) }, dev);
  v.put({ id: 'n2', t: 'node', label: 'Узел' }, dev);
  const bytes = await v.serialize();
  const v2 = await NC.vault.open(bytes, 'pw123', null);
  assert.equal(v2.recs.length, 2);
  assert.equal(v2.get('n1').title, 'Заметка');
  assert.equal(v2.get('n2').label, 'Узел');
  /* повторное сохранение не растит файл лавиной */
  const bytes2 = await v2.serialize();
  assert.ok(Math.abs(bytes2.length - bytes.length) < 100, 'стабильный размер');
  /* неверный пароль */
  await assert.rejects(() => NC.vault.open(bytes, 'не тот', null), (e) => e.code === 'BAD_PASSWORD');
  /* порча */
  const corrupt = new Uint8Array(bytes);
  corrupt[corrupt.length - 5] ^= 0xff;
  await assert.rejects(() => NC.vault.open(corrupt, 'pw123', null));
});

test('vault: аутентифицированный манифест — удаление, перестановка и подмена записи отклоняются', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const dev = 'devA';
  v.put({ id: 'n1', t: 'note', title: 'Первая', body: 'старое' }, dev);
  v.put({ id: 'n2', t: 'note', title: 'Вторая', body: 'текст 2' }, dev);
  v.put({ id: 'n3', t: 'note', title: 'Третья', body: 'текст 3' }, dev);
  const bytes1 = await v.serialize();
  /* меняем n2 и сохраняем ещё раз: старый кадр n2 (тот же seq) ломает манифест */
  v.put({ id: 'n2', t: 'note', title: 'Вторая', body: 'новый текст 2' }, dev);
  const bytes2 = await v.serialize();

  const parts = (bytes) => {
    const nl = bytes.indexOf(10);
    const head = bytes.subarray(0, nl + 1);
    const body = bytes.subarray(nl + 1);
    const frames = [];
    let off = 0;
    while (off + 4 <= body.length) {
      const len = (body[off] << 24 | body[off + 1] << 16 | body[off + 2] << 8 | body[off + 3]) >>> 0;
      frames.push(body.subarray(off, off + 4 + len));
      off += 4 + len;
    }
    assert.equal(off, body.length, 'тело разобрано без остатка');
    return { head, frames };
  };
  const join = (head, frames) => NC.util.concat([head].concat(frames));
  const A = parts(bytes1), B = parts(bytes2);
  assert.equal(B.frames.length, 4, 'манифест + 3 записи');
  assert.equal(((B.frames[0][4] << 24) | (B.frames[0][5] << 16) | (B.frames[0][6] << 8) | B.frames[0][7]) >>> 0, 0, 'манифест — служебный кадр seq=0');

  const v2 = await NC.vault.open(bytes2, 'pw', null);
  assert.equal(v2.hasManifest, true);
  assert.equal(v2.manifest.n, 3);
  assert.deepEqual(v2.manifest.rec.map((e) => e[0]), ['n1', 'n2', 'n3'], 'id и порядок записей в манифесте');
  assert.equal(NC.crypto.isWrapV2(v2.header), true);

  /* удаление записи из файла (манифест остался) */
  await assert.rejects(
    () => NC.vault.open(join(B.head, [B.frames[0], B.frames[1], B.frames[2]]), 'pw', null),
    (e) => e.code === 'CORRUPT' && /манифест/i.test(e.message)
  );
  /* перестановка двух записей */
  await assert.rejects(
    () => NC.vault.open(join(B.head, [B.frames[0], B.frames[2], B.frames[1], B.frames[3]]), 'pw', null),
    (e) => e.code === 'CORRUPT' && /манифест/i.test(e.message)
  );
  /* удаление самого манифеста: формат wrap.v=2 требует манифест */
  await assert.rejects(
    () => NC.vault.open(join(B.head, [B.frames[1], B.frames[2], B.frames[3]]), 'pw', null),
    (e) => e.code === 'CORRUPT' && /манифест/i.test(e.message)
  );
  /* подмена кадра n2 старой версией (seq тот же, GCM проходит) — ловится хешем манифеста */
  await assert.rejects(
    () => NC.vault.open(join(B.head, [B.frames[0], B.frames[1], A.frames[2], B.frames[3]]), 'pw', null),
    (e) => e.code === 'CORRUPT' && /манифест/i.test(e.message)
  );
});

test('vault: старый файл без манифеста открывается и обновляется до формата с манифестом', async () => {
  const PW = 'legacy-pass-123';
  const dek = NC.util.randomBytes(32);
  const salt = NC.kdf.newSalt();
  const kek = await NC.kdf.derive(NC.util.utf8(PW), salt, FAST_KDF);
  const subtle = globalThis.crypto.subtle;
  const iv = NC.util.randomBytes(12);
  const key = await subtle.importKey('raw', kek, 'AES-GCM', false, ['encrypt']);
  const ct = await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: NC.util.utf8('NC.wrap.v1'), tagLength: 128 }, key, dek);
  const header = {
    fmt: 'NoteCleanVault', v: 1, created: 1,
    kdf: NC.kdf.headerParams(FAST_KDF, salt),
    wrap: { alg: 'A256GCM', n: NC.util.b64encode(iv), ct: NC.util.b64encode(new Uint8Array(ct)) },
    kf: 0
  };
  const objs = [
    { id: 'leg1', t: 'note', title: 'Старая заметка', body: 'old', v: 1, d: 'devA' },
    { id: 'leg2', t: 'note', title: 'Вторая', body: 'old2', v: 2, d: 'devA' }
  ];
  const frames = [];
  let seq = 0;
  for (const o of objs) {
    const payload = await NC.crypto.seal(dek, ++seq, o);
    const f = new Uint8Array(4 + payload.length);
    f[0] = (payload.length >>> 24) & 255; f[1] = (payload.length >>> 16) & 255;
    f[2] = (payload.length >>> 8) & 255; f[3] = payload.length & 255;
    f.set(payload, 4);
    frames.push(f);
  }
  const legacy = NC.util.concat([NC.util.utf8(JSON.stringify(header) + '\n')].concat(frames));
  const lv = await NC.vault.open(legacy, PW, null);
  assert.equal(lv.get('leg1').title, 'Старая заметка');
  assert.equal(lv.hasManifest, undefined, 'у старого файла манифеста не было');
  assert.equal(lv.needsUpgrade, true);
  assert.equal(NC.crypto.isWrapV2(lv.header), true, 'обёртка DEK обновлена до v2');
  const nb = await lv.serialize();
  const lv2 = await NC.vault.open(nb, PW, null);
  assert.equal(lv2.hasManifest, true);
  assert.equal(lv2.manifest.n, 2);
  assert.ok(!lv2.needsUpgrade);
  assert.equal(lv2.get('leg2').title, 'Вторая');
  /* смена пароля сохраняет формат с манифестом */
  const nh = await NC.crypto.rewrap(lv2.header, lv2.dek, PW, null, 'new-pass-456', null, FAST_KDF);
  assert.equal(NC.crypto.isWrapV2(nh), true);
  lv2.header = nh;
  const nb2 = await lv2.serialize();
  await assert.rejects(() => NC.vault.open(nb2, PW, null), (e) => e.code === 'BAD_PASSWORD');
  const lv3 = await NC.vault.open(nb2, 'new-pass-456', null);
  assert.equal(lv3.hasManifest, true);
  assert.equal(lv3.get('leg1').body, 'old');
  /* старый файл без манифеста по-прежнему открывается (совместимость) */
  const lvOld = await NC.vault.open(legacy, PW, null);
  assert.equal(lvOld.get('leg1').body, 'old');
});

test('vault: накладные расходы шифрования НЕ 3x (защита регрессии)', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  for (let i = 0; i < 50; i++) {
    v.put({ id: 'note' + i, t: 'note', title: 'Заголовок ' + i, body: ('текст заметки. ').repeat(60), tags: ['тег1', 'тег2'] }, 'devA');
  }
  const bytes = await v.serialize();
  const st = v.stats();
  const ratio = st.enc / st.plain;
  assert.ok(ratio < 1.15, `накладные расходы ${ratio.toFixed(3)} должны быть < 15%`);
  assert.ok(ratio > 0.9);
});

/* ============ доменный слой ============ */

test('store: заметки, корзина, поиск, папки, теги', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  const n1 = s.createNote({ title: 'Отчёт по расследованию', body: 'Улика номер один', tags: ['важное'], folder: 'Дела' });
  s.createNote({ title: 'Список покупок', body: 'молоко хлеб' });
  assert.equal(s.listNotes().length, 2);
  assert.equal(s.listFolders()[0], 'Дела');
  assert.deepEqual(s.listTags(), ['важное']);
  const found = s.search('расслед');
  assert.equal(found.notes.length, 1);
  assert.equal(found.notes[0].id, n1.id);
  assert.equal(s.listNotes({ folder: 'Дела' }).length, 1);
  s.updateNote(n1.id, { body: 'обновлено' });
  assert.equal(s.getNote(n1.id).body, 'обновлено');
  s.deleteNote(n1.id);
  assert.equal(s.listNotes().length, 1);
  assert.equal(s.listTrash().length, 1);
  s.restoreNote(n1.id);
  assert.equal(s.listNotes().length, 2);
  /* «удалить навсегда»: payload уничтожен, но запись-маркер остаётся
   * в vault (без неё синхронизация не узнаёт об удалении) */
  s.purgeNote(n1.id);
  assert.equal(s.getNote(n1.id), null, 'tombstone не виден как заметка');
  assert.equal(s.listNotes().length, 1);
  assert.equal(s.listTrash().length, 0, 'tombstone НЕ висит в корзине (баг №6)');
  assert.equal(s.restoreNote(n1.id), false, 'tombstone нельзя восстановить');
  assert.equal(s.purgeNote(n1.id), false, 'повторный purge — no-op');
  const dead = v.get(n1.id);
  assert.ok(dead && dead.del === 1, 'маркер удаления сохранён для синхронизации');
  assert.ok(dead.tomb === 1, 'tombstone помечен');

  /* старые tombstone (без поля tomb, payload вычищен) тоже не показываются */
  v.put({ id: 'legacy1', t: 'note', del: 1, v: 1, d: 'devA' }, 'devA');
  assert.equal(s.listTrash().length, 0, 'легаси-tombstone скрыт из корзины');
  assert.equal(s.getNote('legacy1'), null);
});

test('store: граф — узлы, рёбра, соседи, путь', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  const a = s.addNode({ label: 'Иванов', kind: 'person' });
  const b = s.addNode({ label: 'Схрон', kind: 'place' });
  const c = s.addNode({ label: 'Событие', kind: 'event' });
  s.addNodeEdge(a.id, b.id, 'владелец');
  s.addNodeEdge(b.id, c.id, 'место');
  assert.equal(s.listNodes().length, 3);
  assert.equal(s.listEdges().length, 2);
  assert.equal(s.neighbors(a.id).length, 1);
  const path = s.findPath(a.id, c.id);
  assert.ok(path);
  assert.equal(path.length, 2);
  assert.equal(s.findPath(a.id, a.id).length, 0);
  s.deleteNode(b.id);
  assert.equal(s.listNodes().length, 2);
  assert.equal(s.listEdges().length, 0); /* рёбра узла удалены */
});

test('store: несколько паутин — независимые узлы и связи', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  assert.equal(s.listWebs().length, 1);
  const w2 = s.addWeb('Вторая');
  assert.equal(s.listWebs().length, 2);
  const a = s.addNode({ label: 'A' });
  const b = s.addNode({ label: 'B', web: w2.id });
  s.addNodeEdge(a.id, b.id, 'межпаутинная');
  assert.equal(s.listNodes('main').length, 1);
  assert.equal(s.listNodes(w2.id).length, 1);
  assert.equal(s.listEdges('main').length, 1);
  assert.equal(s.listEdges(w2.id).length, 0);
  s.renameWeb(w2.id, 'Проект X');
  assert.equal(s.listWebs()[1].name, 'Проект X');
  const bytes = await v.serialize();
  const v2 = await NC.vault.open(bytes, 'pw');
  const s2 = new NC.store(v2, 'devB');
  assert.equal(s2.listWebs().length, 2);
  assert.equal(s2.listNodes(w2.id)[0].label, 'B');
  assert.equal(s2.deleteWeb('main'), true);
  assert.equal(s2.listNodes('main').length, 0);
  assert.equal(s2.listNodes(w2.id).length, 1);
  assert.equal(s2.listWebs().length, 1);
  assert.equal(s2.deleteWeb(w2.id), false); /* последнюю нельзя */
});

test('store: цепочки — добавление, порядок, статусы', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  const n = s.createNote({ title: 'Шаг 1' });
  const c = s.createChain({ title: 'Расследование №1' });
  s.chainAddItem(c.id, { ref: n.id, refType: 'note', comment: 'начало' });
  s.chainAddItem(c.id, { ref: '', refType: '', comment: 'второй шаг' });
  s.chainAddItem(c.id, { ref: '', refType: '', comment: 'третий шаг' });
  assert.equal(s.getChain(c.id).items.length, 3);
  s.chainMoveItem(c.id, 2, 0);
  assert.equal(s.getChain(c.id).items[0].comment, 'третий шаг');
  s.chainUpdateItem(c.id, 1, { status: 'done' });
  assert.equal(s.getChain(c.id).items[1].status, 'done');
  s.chainRemoveItem(c.id, 2);
  assert.equal(s.getChain(c.id).items.length, 2);
});

test('store: несколько цепочек — независимость, сохранение, удаление', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  const a = s.createChain({ title: 'Цепочка A' });
  const b = s.createChain({ title: 'Цепочка B' });
  const c = s.createChain({ title: 'Цепочка C' });
  s.chainAddItem(a.id, { comment: 'A-1' });
  s.chainAddItem(a.id, { comment: 'A-2' });
  s.chainAddItem(b.id, { comment: 'B-1' });
  s.chainAddItem(c.id, { comment: 'C-1' });
  s.chainAddItem(c.id, { comment: 'C-2' });
  s.chainAddItem(c.id, { comment: 'C-3' });
  assert.equal(s.listChains().length, 3, 'три цепочки в списке');
  assert.deepEqual(new Set(s.listChains().map((x) => x.title)),
    new Set(['Цепочка A', 'Цепочка B', 'Цепочка C']));

  /* правка одной не затрагивает шаги других */
  s.updateChain(b.id, { title: 'Цепочка B (изм.)' });
  s.chainUpdateItem(a.id, 0, { status: 'done' });
  assert.equal(s.getChain(a.id).items[0].status, 'done');
  assert.equal(s.getChain(b.id).items[0].status, 'todo');
  assert.equal(s.getChain(c.id).items.length, 3);

  /* все цепочки переживают сохранение и повторное открытие */
  const bytes = await v.serialize();
  const v2 = await NC.vault.open(bytes, 'pw');
  const s2 = new NC.store(v2, 'devB');
  assert.equal(s2.listChains().length, 3);
  const byTitle = {};
  s2.listChains().forEach((x) => { byTitle[x.title] = x; });
  assert.equal(byTitle['Цепочка A'].items.length, 2);
  assert.equal(byTitle['Цепочка B (изм.)'].items.length, 1);
  assert.equal(byTitle['Цепочка C'].items.length, 3);

  /* удаление одной не трогает остальные */
  s2.deleteChain(byTitle['Цепочка B (изм.)'].id);
  assert.equal(s2.listChains().length, 2);
  assert.equal(s2.listChains().filter((x) => x.title === 'Цепочка A')[0].items.length, 2);
  assert.equal(s2.listChains().filter((x) => x.title === 'Цепочка C')[0].items.length, 3);
});

test('vault: профиль без пароля — пустой пароль, открытие, установка пароля', async () => {
  /* «без пароля» = пароль пустой: секрет рядом с файлом не хранится,
   * хранилище открывается с пустым паролем и закрывается после rewrap */
  const v = await NC.vault.create('', null, FAST_KDF);
  v.put({ id: 'np-note', t: 'note', title: 'Без пароля', body: 'текст', tags: [], ts: 1 }, 'devA');
  const bytes = await v.serialize();
  const v2 = await NC.vault.open(bytes, '', null);
  assert.equal(v2.get('np-note').title, 'Без пароля');
  await assert.rejects(() => NC.vault.open(bytes, 'wrong-pass', null), (e) => e.code === 'BAD_PASSWORD');
  const nh = await NC.crypto.rewrap(v2.header, v2.dek, '', null, 'new-pass-123', null, FAST_KDF);
  assert.ok(!('nopw' in nh), 'после установки пароля маркер nopw не переносится');
  v2.header = nh;
  const bytes2 = await v2.serialize();
  await assert.rejects(() => NC.vault.open(bytes2, '', null), (e) => e.code === 'BAD_PASSWORD');
  const v3 = await NC.vault.open(bytes2, 'new-pass-123', null);
  assert.equal(v3.get('np-note').title, 'Без пароля');
});

test('store: настройки', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  assert.equal(s.get('autoLock', 300), 300);
  s.set('autoLock', 60);
  assert.equal(s.get('autoLock'), 60);
});

/* ============ синхронизация ============ */

function makePair() {
  return Promise.all([NC.crypto.genIdentity(), NC.crypto.genIdentity()]).then(([idA, idB]) => {
    return { idA, idB };
  });
}

async function freshStores(devA, devB) {
  const vA = await NC.vault.create('pw', null, FAST_KDF);
  const vB = await NC.vault.create('pw', null, FAST_KDF);
  return { vA, vB, sA: new NC.store(vA, devA), sB: new NC.store(vB, devB) };
}

function runEngines(opts) {
  /* opts: {side, ident, name, trusted, vault, store, transport, onNeedConfirm, onTrust} */
  const eng = new NC.sync.Engine(Object.assign({ chunk: 400 }, opts));
  return { eng, run: eng.run() };
}

test('sync: первое сопряжение с подтверждением SAS → обмен записями', async () => {
  const { idA, idB } = await makePair();
  const { vA, vB, sA, sB } = await freshStores('devA', 'devB');
  sA.createNote({ title: 'С ПК', body: 'запись А' });
  sB.createNote({ title: 'С телефона', body: 'запись Б' });
  const trustedA = {}, trustedB = {};
  const [tA, tB] = NC.sync.Loopback.pair();

  let needA = null, needB = null, sasA = null, sasB = null;
  const maybe = () => {
    if (needA && needB) { needA(); needB(); } /* оба показали код → оба подтвердили */
  };

  const A = runEngines({
    side: 'A', ident: idA, name: 'Windows-ПК', trusted: trustedA,
    vault: vA, store: sA, transport: tA,
    onNeedConfirm: (i) => { sasA = i.sas; needA = () => A.eng.userConfirm(); maybe(); },
    onTrust: (id, name) => { trustedA[id] = { name }; }
  });
  const B = runEngines({
    side: 'B', ident: idB, name: 'Redmi', trusted: trustedB,
    vault: vB, store: sB, transport: tB,
    onNeedConfirm: (i) => { sasB = i.sas; needB = () => B.eng.userConfirm(); maybe(); },
    onTrust: (id, name) => { trustedB[id] = { name }; }
  });

  const [ra, rb] = await Promise.all([A.run, B.run]);
  assert.equal(ra.pushed + ra.pulled > 0, true);
  /* оба устройства обменялись записями */
  assert.ok(vA.all().some((r) => r.title === 'С телефона'));
  assert.ok(vB.all().some((r) => r.title === 'С ПК'));
  /* SAS показан на обоих и совпал */
  assert.ok(sasA && sasB && sasA === sasB, 'SAS должен совпасть');
  /* доверие установлено симметрично */
  assert.ok(trustedA[idB.id]);
  assert.ok(trustedB[idA.id]);
  /* состояния завершены */
  assert.equal(A.eng.state, 'done');
  assert.equal(B.eng.state, 'done');
});

test('sync: повторное подключение — trusted, без подтверждений', async () => {
  const { idA, idB } = await makePair();
  const { vA, vB, sA, sB } = await freshStores('devA', 'devB');
  sA.createNote({ title: 'только у А' });
  const trustedA = { [idB.id]: { name: 'Redmi' } };
  const trustedB = { [idA.id]: { name: 'Windows' } };
  const [tA, tB] = NC.sync.Loopback.pair();
  let needCount = 0;
  const A = runEngines({
    side: 'A', ident: idA, name: 'Win', trusted: trustedA, vault: vA, store: sA, transport: tA,
    onNeedConfirm: () => { needCount++; }
  });
  const B = runEngines({
    side: 'B', ident: idB, name: 'Droid', trusted: trustedB, vault: vB, store: sB, transport: tB,
    onNeedConfirm: () => { needCount++; }
  });
  await Promise.all([A.run, B.run]);
  assert.equal(needCount, 0, 'trusted-устройства не спрашивают код');
  assert.ok(vB.all().some((r) => r.title === 'только у А'));
});

test('sync: конфликт одинаковых версий → копия на обеих сторонах', async () => {
  const { idA, idB } = await makePair();
  const { vA, vB, sA, sB } = await freshStores('devA', 'devB');
  const n = sA.createNote({ title: 'Общая', body: 'исходник' });
  /* первая синхронизация */
  {
    const trustedA = {}, trustedB = {};
    const [tA, tB] = NC.sync.Loopback.pair();
    let needA = null, needB = null;
    const maybe = () => { if (needA && needB) { needA(); needB(); } };
    const A = runEngines({
      side: 'A', ident: idA, name: 'Win', trusted: trustedA, vault: vA, store: sA, transport: tA,
      onNeedConfirm: (i) => { needA = () => A.eng.userConfirm(); maybe(); },
      onTrust: (id, name) => { trustedA[id] = { name }; }
    });
    const B = runEngines({
      side: 'B', ident: idB, name: 'Droid', trusted: trustedB, vault: vB, store: sB, transport: tB,
      onNeedConfirm: (i) => { needB = () => B.eng.userConfirm(); maybe(); },
      onTrust: (id, name) => { trustedB[id] = { name }; }
    });
    await Promise.all([A.run, B.run]);
  }
  assert.equal(vA.get(n.id).v, vB.get(n.id).v, 'версии синхронны');
  /* офлайн-правки с обеих сторон: одинаковая новая версия, разное содержимое */
  sA.updateNote(n.id, { body: 'правка с ПК' });
  sB.updateNote(n.id, { body: 'правка с телефона' });
  assert.equal(vA.get(n.id).v, vB.get(n.id).v, 'одинаковая версия');
  /* вторая синхронизация (уже trusted) */
  {
    const trustedA = { [idB.id]: { name: 'R' } }, trustedB = { [idA.id]: { name: 'W' } };
    const [tA, tB] = NC.sync.Loopback.pair();
    const A = runEngines({ side: 'A', ident: idA, name: 'Win', trusted: trustedA, vault: vA, store: sA, transport: tA });
    const B = runEngines({ side: 'B', ident: idB, name: 'Droid', trusted: trustedB, vault: vB, store: sB, transport: tB });
    const [ra, rb] = await Promise.all([A.run, B.run]);
    assert.ok(ra.conflicts + rb.conflicts >= 1, 'конфликт зафиксирован');
  }
  /* победителя по deviceId нет: обе версии сохранены копиями на обоих
   * устройствах, исходная запись заменена копиями */
  assert.equal(vA.get(n.id), null, 'исходная запись заменена копиями (А)');
  assert.equal(vB.get(n.id), null, 'исходная запись заменена копиями (Б)');
  const copiesA = vA.all().filter((r) => r.conf === 1);
  const copiesB = vB.all().filter((r) => r.conf === 1);
  assert.equal(copiesA.length, 2, 'обе версии сохранены копиями на стороне А');
  assert.equal(copiesB.length, 2, 'обе версии сохранены копиями на стороне Б');
  assert.deepEqual(copiesA.map((r) => r.id).sort(), copiesB.map((r) => r.id).sort(), 'копии детерминированы');
  assert.deepEqual(copiesA.map((r) => r.body).sort(), copiesB.map((r) => r.body).sort(), 'содержимое копий совпало');
  assert.deepEqual(copiesA.map((r) => r.body).sort(), ['правка с ПК', 'правка с телефона'].sort(), 'обе правки на месте');
  for (const c of copiesA.concat(copiesB)) {
    assert.equal(c.v, 2, 'версия копии равна версии конфликта');
    assert.match(c.id, /^[A-Za-z0-9:_~-]{1,120}$/, 'id копии безопасен для протокола');
    assert.ok(c.id.includes('~c'), 'id копии помечен ~c');
  }
  /* хранилища полностью сошлись */
  const digA = JSON.stringify(await vA.digest());
  const digB = JSON.stringify(await vB.digest());
  assert.equal(digA, digB, 'дайджесты идентичны');
});

test('sync: дайджест — 16 байт SHA-256 на запись', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  s.createNote({ title: 'Длина хеша', body: 'текст' });
  const dig = await v.digest();
  assert.equal(dig.length, 1);
  assert.equal(NC.util.b64decode(dig[0].h).length, 16, 'digest h = 16 байт');
  const h = await v.hashOf(v.all()[0]);
  assert.equal(h, dig[0].h, 'hashOf совпадает с digest');
  assert.equal(NC.util.b64decode(h).length, 16, 'hashOf = 16 байт');
});

test('store: конфликт не зависит от deviceId (без победителя)', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  const longId = 'x'.repeat(110);
  const a = { id: longId, t: 'note', title: 'версия A', body: 'A', v: 7, d: 'zzzz-большой-ключ', ts: 111 };
  const b = { id: longId, t: 'note', title: 'версия B', body: 'B', v: 7, d: 'aaaa-малый-ключ', ts: 222 };
  const ha = await v.hashOf(a), hb = await v.hashOf(b);
  const r1 = s.resolveConflict(longId, a, ha, b, hb);
  const r2 = s.resolveConflict(longId, b, hb, a, ha);
  assert.equal(r1.remove, longId);
  assert.equal(r2.remove, longId);
  assert.equal(r1.copies.length, 2);
  assert.deepEqual(r1.copies.map((c) => c.id).sort(), r2.copies.map((c) => c.id).sort(), 'порядок/сторона не влияют');
  assert.deepEqual(r1.copies.map((c) => c.body).sort(), ['A', 'B'], 'обе версии сохранены');
  for (const c of r1.copies) {
    assert.match(c.id, /^[A-Za-z0-9:_~-]{1,120}$/, 'id копии безопасен даже для длинного id');
    assert.ok(c.id.length <= 120, 'id копии в лимите протокола');
    assert.equal(c.conf, 1);
    assert.equal(c.v, 7);
  }
});

test('sync: удаления распространяются (tombstone)', async () => {
  const { idA, idB } = await makePair();
  const { vA, vB, sA, sB } = await freshStores('devA', 'devB');
  const n = sA.createNote({ title: 'удалим' });
  const trustedA = { [idB.id]: { name: 'R' } }, trustedB = { [idA.id]: { name: 'W' } };
  /* sync #1 */
  {
    const [tA, tB] = NC.sync.Loopback.pair();
    const A = runEngines({ side: 'A', ident: idA, name: 'W', trusted: trustedA, vault: vA, store: sA, transport: tA });
    const B = runEngines({ side: 'B', ident: idB, name: 'D', trusted: trustedB, vault: vB, store: sB, transport: tB });
    await Promise.all([A.run, B.run]);
  }
  assert.ok(vB.get(n.id));
  sA.deleteNote(n.id);
  /* sync #2 */
  {
    const [tA, tB] = NC.sync.Loopback.pair();
    const A = runEngines({ side: 'A', ident: idA, name: 'W', trusted: trustedA, vault: vA, store: sA, transport: tA });
    const B = runEngines({ side: 'B', ident: idB, name: 'D', trusted: trustedB, vault: vB, store: sB, transport: tB });
    await Promise.all([A.run, B.run]);
  }
  assert.ok(vB.get(n.id).del === 1, 'tombstone доехал');
  assert.equal(sB.listNotes().length, 0, 'у B заметка в корзине');
});

test('sync: кадрирование — сообщение больше MTU собирается обратно', () => {
  const d = new NC.sync.Deframer();
  const big = NC.util.randomBytes(5000);
  const frames = NC.sync.chunk(2, 0x0042, big, 100);
  assert.equal(frames.length, 50);
  let out = null;
  for (const f of frames) out = d.push(f);
  assert.ok(out);
  assert.equal(out.type, 2);
  assert.deepEqual(out.bytes, big);
  /* мусор в заголовке */
  assert.throws(() => d.push(new Uint8Array([2, 0, 0, 1, 9, 0, 1, 0])));
});

/* ============ spell (орфография, запрос №13) ============ */

test('spell: словарь EN + RU + молодёжные слова', () => {
  const spell = require(path.join(__dirname, '..', 'shared', 'core', 'spell.js'));
  const w = spell.words;
  assert.ok(Array.isArray(w) && w.length >= 100, 'минимум 100 слов');
  assert.equal(new Set(w).size, w.length, 'без дублей');
  for (const x of w) {
    assert.equal(x, x.toLowerCase(), 'слово в нижнем регистре: ' + x);
    assert.ok(/^[a-zа-яё0-9-]+$/.test(x), 'допустимые символы: ' + x);
    assert.ok(x.length <= 32, 'разумная длина: ' + x);
  }
  /* контрольные слова из запроса: новые и молодёжные */
  for (const x of ['краш', 'вайб', 'рилс', 'кринж', 'стрим', 'хайп', 'bruh', 'rizz', 'skibidi', 'delulu']) {
    assert.ok(w.includes(x), 'есть слово: ' + x);
  }
  /* не должно попасться мусора/матов */
  for (const x of w) assert.ok(!/^(да|нет|и|в|на)$/.test(x), 'не мешает базовому словарю: ' + x);
});
