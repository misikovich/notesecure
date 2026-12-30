/* NoteClean — юнит-тесты ядра: крипто, хранилище, домен, синхронизация.
 * Запуск:  node --test tests/        (из корня проекта) */
'use strict';
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

/* --- загрузка ядра (байт-код навешивает NC на globalThis) --- */
for (const f of ['util', 'kdf', 'crypto', 'vault', 'store', 'sync']) {
  require(path.join(__dirname, '..', 'web', 'core', f + '.js'));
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

test('util: charCount считает символы Unicode, а не UTF-16-единицы', () => {
  assert.equal(NC.util.charCount(''), 0);
  assert.equal(NC.util.charCount(null), 0);
  assert.equal(NC.util.charCount('привет'), 6);
  assert.equal(NC.util.charCount('a b\nc'), 5);
  assert.equal(NC.util.charCount('😀'), 1, 'эмодзи вне BMP — один символ');
  assert.equal(NC.util.charCount('a😀b'), 3);
  assert.equal(NC.util.charCount('𝄞 нота'), 6);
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

test('crypto: шифрованный .ncdata — roundtrip, неверный пароль, подмена, старый v1', async () => {
  const payload = {
    app: 'NoteClean', kind: 'dataxfer', v: 1,
    notes: [{ title: 'Секретная заметка', body: 'пароль от сейфа 1234' }]
  };
  const env = await NC.crypto.sealDataxfer(payload, 'файл-пароль-1', FAST_KDF);
  assert.equal(env.app, 'NoteClean');
  assert.equal(env.kind, 'dataxfer');
  assert.equal(env.v, 2);
  assert.equal(env.enc, 'A256GCM');
  assert.equal(env.kdf.alg, 'pbkdf2-sha512');
  assert.equal(NC.crypto.isEncDataxfer(env), true);
  /* в открытом виде в конверте нет ни заголовка заметки, ни тела */
  const raw = JSON.stringify(env);
  assert.equal(raw.includes('Секретная'), false);
  assert.equal(raw.includes('1234'), false);
  assert.equal(NC.crypto.isEncDataxfer(payload), false);
  /* верный пароль */
  const opened = await NC.crypto.openDataxfer(env, 'файл-пароль-1');
  assert.deepEqual(opened, payload);
  /* неверный пароль */
  await assert.rejects(
    () => NC.crypto.openDataxfer(env, 'другой-пароль'),
    (e) => e.code === 'BAD_PASSWORD'
  );
  /* подмена шифротекста/IV/заголовка KDF ломает расшифровку */
  const ct = NC.util.b64decode(env.ct);
  ct[0] ^= 1;
  await assert.rejects(
    () => NC.crypto.openDataxfer({ ...env, ct: NC.util.b64encode(ct) }, 'файл-пароль-1'),
    (e) => e.code === 'BAD_PASSWORD'
  );
  await assert.rejects(
    () => NC.crypto.openDataxfer({ ...env, kdf: { ...env.kdf, salt: NC.util.b64encode(NC.util.randomBytes(16)) } }, 'файл-пароль-1'),
    (e) => e.code === 'BAD_PASSWORD'
  );
  /* повреждённый конверт и пустой пароль */
  await assert.rejects(() => NC.crypto.openDataxfer({ ...env, iv: 'AA==' }, 'файл-пароль-1'), (e) => e.code === 'CORRUPT');
  await assert.rejects(() => NC.crypto.openDataxfer({ ...env, kdf: null }, 'файл-пароль-1'), (e) => e.code === 'CORRUPT');
  await assert.rejects(() => NC.crypto.openDataxfer(env, ''), (e) => e.code === 'BAD_PASSWORD');
  await assert.rejects(() => NC.crypto.sealDataxfer(payload, '', FAST_KDF), (e) => e.code === 'BAD_PASSWORD');
  /* два экспорта одного payload дают разный шифротекст (случайные соль и IV) */
  const env2 = await NC.crypto.sealDataxfer(payload, 'файл-пароль-1', FAST_KDF);
  assert.notEqual(env2.ct, env.ct);
  assert.notEqual(env2.kdf.salt, env.kdf.salt);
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

test('store: цепочки — создание, шаги, статусы, поиск (возвращены в 2.3)', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  const n = s.createNote({ title: 'Источник' });
  const c = s.createChain({ title: 'Расследование', desc: 'цель' });
  assert.equal(c.t, 'chain');
  s.chainAddItem(c.id, { ref: n.id, refType: 'note', comment: 'начало' });
  s.chainAddItem(c.id, { ref: '', refType: '', comment: 'второй шаг' });
  s.chainUpdateItem(c.id, 0, { status: 'done' });
  s.chainMoveItem(c.id, 1, 0);
  const got = s.getChain(c.id);
  assert.equal(got.items.length, 2);
  assert.equal(got.items[0].comment, 'второй шаг');
  assert.equal(got.items[1].status, 'done');
  assert.equal(got.items[1].ref, n.id);
  assert.equal(s.search('расследование').chains.length, 1, 'цепочка находится поиском');
  s.chainRemoveItem(c.id, 0);
  assert.equal(s.getChain(c.id).items.length, 1);
  assert.equal(s.listChains().length, 1);
  assert.equal(s.deleteChain(c.id), true);
  assert.equal(s.listChains().length, 0);
  assert.equal(s.getChain(c.id), null);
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

test('sync: splitParts режет байты на части, каждая влезает в u16-кадрирование', () => {
  const bytes = Uint8Array.from({ length: 140000 }, (_, i) => (i * 31 + 7) & 255);
  const parts = NC.sync.splitParts(bytes, 2); /* 2 * 65535 = 131070 байт на часть */
  assert.equal(parts.length, 2);
  const f0 = NC.sync.chunk(4, 2, parts[0], 2);
  const f1 = NC.sync.chunk(4, 3, parts[1], 2);
  assert.equal(f0.length, 65535);
  assert.equal(f1.length, 4465);
  assert.deepEqual(NC.util.concat(parts), bytes);
  assert.equal(NC.sync.splitParts(new Uint8Array(50), 180).length, 1, 'маленький файл — одна часть');
});

test('sync: profile part msgIds wrap around 65534 without losing parts', () => {
  /* после 65534 частей msgId снова становится 2; получатель начинает
   * Deframer заново после каждого собранного сообщения */
  assert.equal(NC.sync.profilePartMsgId(0), 2);
  assert.equal(NC.sync.profilePartMsgId(65533), 65535);
  assert.equal(NC.sync.profilePartMsgId(65534), 2);
  let def = new NC.sync.Deframer();
  let got = 0;
  for (let i = 0; i < 65540; i++) {
    const frames = NC.sync.chunk(4, NC.sync.profilePartMsgId(i), Uint8Array.of(i & 255), 1);
    let m = null;
    for (const f of frames) m = def.push(f);
    assert.ok(m);
    assert.equal(m.bytes[0], i & 255);
    got++;
    def = new NC.sync.Deframer();
  }
  assert.equal(got, 65540);
});

function fastPair(maxChunk) {
  function T() {
    this.peer = null; this.maxChunk = maxChunk; this._h = []; this.closed = false;
  }
  T.prototype.onFrame = function (h) { this._h.push(h); };
  T.prototype.close = function () { this.closed = true; };
  T.prototype.send = function (frame) {
    var self = this;
    if (this.closed || !this.peer) return Promise.resolve();
    return Promise.resolve().then(function () {
      var peer = self.peer;
      if (!peer || peer.closed) return;
      var copy = new Uint8Array(frame);
      peer._h.forEach(function (h) { h(copy); });
    });
  };
  var a = new T(), b = new T();
  a.peer = b; b.peer = a;
  return [a, b];
}

test('sync: сообщение больше 65535 кадров режется на части и доезжает целиком', async () => {
  const { idA, idB } = await makePair();
  const { vA, vB, sA, sB } = await freshStores('devA', 'devB');
  /* 4.5 МБ текста при 64 байтах на кадр: одно сообщение = 65535 кадров = 4 194 240 байт */
  const body = 'x'.repeat(4500000);
  const n = sA.createNote({ title: 'Большая заметка', body });
  const trustedA = { [idB.id]: { name: 'Droid' } }, trustedB = { [idA.id]: { name: 'Win' } };
  const [tA, tB] = fastPair(64);
  const A = runEngines({ side: 'A', ident: idA, name: 'W', trusted: trustedA, vault: vA, store: sA, transport: tA });
  const B = runEngines({ side: 'B', ident: idB, name: 'D', trusted: trustedB, vault: vB, store: sB, transport: tB });
  await Promise.all([A.run, B.run]);
  const got = vB.get(n.id);
  assert.ok(got, 'заметка доехала');
  assert.equal(got.body.length, body.length);
  assert.equal(got.body, body);
  assert.equal(A.eng.hs.peerBig, true);
  assert.equal(B.eng.hs.peerBig, true);
});

/* ===== .ncdata экспорт/импорт (возвращено в 2.3 из нашего 1.3.1) ===== */

test('store: экспорт/импорт данных — заметки, таблицы, цепочки, паутины (новые id и ссылки)', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  /* заметки: активная с вложением, архивная, корзина и tombstone (не экспортируются) */
  const n = s.createNote({ title: 'Активная', body: 'Текст `nc-att:pic1`', tags: ['важное'], folder: 'Дела', pinned: true });
  s.updateNote(n.id, { att: { pic1: { n: 'p.png', m: 'image/png', d: 'QUJD' } } });
  const nArch = s.createNote({ title: 'Архивная', body: 'из архива' });
  s.archiveNote(nArch.id);
  const nTrash = s.createNote({ title: 'В корзине', body: 'мусор' });
  s.deleteNote(nTrash.id);
  const nTomb = s.createNote({ title: 'Удалена навсегда', body: 'тоже' });
  s.deleteNote(nTomb.id);
  s.purgeNote(nTomb.id);

  const sh = s.createSheet({ title: 'Бюджет', cols: 3, rows: 4, data: [['Статья', 'Сумма', 'Итог'], ['Еда', '1200', '=B2*2']] });
  const w2 = s.addWeb('Проект X');
  const a = s.addNode({ label: 'Узел A', kind: 'person' });
  const b = s.addNode({ label: 'Узел B', web: w2.id, desc: 'описание B' });
  const c = s.addNode({ label: 'Узел C', web: w2.id });
  s.addNodeEdge(a.id, b.id, 'межпаутинная');
  s.addNodeEdge(b.id, c.id, 'внутри', w2.id);
  const ch = s.createChain({ title: 'Цепочка 1', desc: 'описание' });
  s.chainAddItem(ch.id, { ref: n.id, refType: 'note', comment: 'шаг к заметке' });
  s.chainAddItem(ch.id, { ref: a.id, refType: 'node', comment: 'шаг к узлу' });
  s.chainAddItem(ch.id, { ref: 'нет-такого', refType: 'note', comment: 'битая ссылка' });
  s.chainAddItem(ch.id, { ref: '', refType: '', comment: 'без ссылки', status: 'done' });

  /* экспорт только заметок и таблиц */
  const part = s.exportData({ notes: true, sheets: true });
  assert.equal(part.app, 'NoteClean');
  assert.equal(part.kind, 'dataxfer');
  assert.equal(part.v, 1);
  assert.equal(part.notes.length, 2, 'активная + архивная, без корзины и tombstone');
  assert.equal(part.sheets.length, 1);
  assert.equal(part.chains, undefined, 'невыбранные разделы не попадают в файл');
  assert.equal(part.nodes, undefined);
  assert.ok(part.notes.some((x) => x.arch === 1 && x.title === 'Архивная'));
  const expNote = part.notes.find((x) => x.title === 'Активная');
  assert.equal(expNote.pinned, 1);
  assert.deepEqual(expNote.tags, ['важное']);
  assert.equal(expNote.folder, 'Дела');
  assert.equal(expNote.att.pic1.d, 'QUJD');

  /* полный экспорт */
  const full = s.exportData({ notes: true, sheets: true, chains: true, webs: true });
  assert.equal(full.sheets[0].data[1][2], '=B2*2');
  assert.equal(full.chains[0].items.length, 4);
  assert.equal(full.webs.length, 2);
  assert.equal(full.nodes.length, 3);
  assert.equal(full.edges.length, 2);
  assert.equal(full.nodes.find((x) => x.id === b.id).web, w2.id);
  assert.equal(full.edges.find((x) => x.rel === 'внутри').web, w2.id);

  /* импорт в чистый профиль: всё добавляется, id новые, ссылки переназначены */
  const v2 = await NC.vault.create('pw2', null, FAST_KDF);
  const t = new NC.store(v2, 'devB');
  const res = t.importData(JSON.parse(JSON.stringify(full)));
  assert.deepEqual(res, { notes: 2, sheets: 1, chains: 1, webs: 2, nodes: 3, edges: 2 });
  const tn = t.listNotes().concat(t.listNotes({ arch: true }));
  assert.equal(tn.length, 2);
  assert.ok(tn.every((x) => x.id !== n.id && x.id !== nArch.id), 'импортированным выданы новые id');
  const impActive = tn.find((x) => x.title === 'Активная');
  assert.ok(impActive);
  assert.equal(impActive.body, 'Текст `nc-att:pic1`');
  assert.equal(impActive.folder, 'Дела');
  assert.equal(impActive.pinned, 1);
  assert.deepEqual(impActive.tags, ['важное']);
  assert.equal(impActive.att.pic1.d, 'QUJD');
  assert.ok(tn.find((x) => x.title === 'Архивная').arch === 1);
  assert.equal(t.listTrash().length, 0);
  const tsh = t.listSheets();
  assert.equal(tsh.length, 1);
  assert.equal(tsh[0].title, 'Бюджет');
  assert.equal(tsh[0].cols, 3);
  assert.equal(tsh[0].rows, 4);
  assert.equal(tsh[0].data[1][2], '=B2*2');
  assert.equal(tsh[0].data[3][0], '');
  const tw = t.listWebs();
  assert.equal(tw.length, 2, 'main переиспользована, вторая паутина создана');
  assert.ok(tw.some((x) => x.id === 'main'));
  assert.ok(tw.some((x) => x.id === w2.id && x.name === 'Проект X'));
  assert.equal(t.listNodes('main').length, 1);
  assert.equal(t.listNodes(w2.id).length, 2);
  const impA = t.listNodes('main')[0];
  const impB = t.listNodes(w2.id).find((x) => x.label === 'Узел B');
  const impC = t.listNodes(w2.id).find((x) => x.label === 'Узел C');
  assert.ok(impA && impB && impC);
  assert.equal(impB.desc, 'описание B');
  const tEdges = t.listEdges();
  assert.equal(tEdges.length, 2);
  const eMain = tEdges.find((e) => e.web === 'main');
  const eW2 = tEdges.find((e) => e.web === w2.id);
  assert.ok(eMain && eMain.from === impA.id && eMain.to === impB.id && eMain.rel === 'межпаутинная');
  assert.ok(eW2 && eW2.from === impB.id && eW2.to === impC.id && eW2.rel === 'внутри');
  const tch = t.listChains();
  assert.equal(tch.length, 1);
  assert.equal(tch[0].title, 'Цепочка 1');
  assert.equal(tch[0].desc, 'описание');
  assert.equal(tch[0].items.length, 4);
  assert.equal(tch[0].items[0].ref, impActive.id, 'ссылка на заметку переназначена');
  assert.equal(tch[0].items[0].refType, 'note');
  assert.equal(tch[0].items[0].comment, 'шаг к заметке');
  assert.equal(tch[0].items[1].ref, impA.id, 'ссылка на узел переназначена');
  assert.equal(tch[0].items[1].refType, 'node');
  assert.equal(tch[0].items[2].ref, '', 'битая ссылка очищена');
  assert.equal(tch[0].items[2].comment, 'битая ссылка');
  assert.equal(tch[0].items[3].status, 'done');
  assert.equal(tch[0].items[3].ref, '');

  /* импорт в тот же профиль — добавление копий, существующие не заменяются */
  const res2 = s.importData(JSON.parse(JSON.stringify(full)));
  assert.equal(res2.notes, 2);
  assert.equal(s.listNotes().length, 2);
  assert.equal(s.listNotes({ arch: true }).length, 2);
  assert.equal(s.listSheets().length, 2);
  assert.equal(s.listChains().length, 2);
  assert.equal(s.listWebs().length, 2, 'существующая паутина w2 переиспользована');
  assert.equal(s.listNodes().length, 6);
  assert.equal(s.listEdges().length, 4);

  /* импорт переживает сохранение/повторное открытие */
  const bytes2 = await v2.serialize();
  const v3 = await NC.vault.open(bytes2, 'pw2');
  const t3 = new NC.store(v3, 'devC');
  assert.equal(t3.listNotes().length, 1);
  assert.equal(t3.listNotes({ arch: true }).length, 1);
  assert.equal(t3.listSheets()[0].data[1][2], '=B2*2');
  assert.equal(t3.listChains()[0].items[0].ref, impActive.id);
});

test('store: выборочный экспорт .ncdata — только отмеченные записи, их узлы и связи', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  const n1 = s.createNote({ title: 'Первая', body: 'текст' });
  s.createNote({ title: 'Вторая', body: 'не берём' });
  const n3 = s.createNote({ title: 'Архивная', body: 'в архиве' });
  s.archiveNote(n3.id);
  s.createSheet({ title: 'Лист 1' });
  const s2 = s.createSheet({ title: 'Лист 2' });
  s.createChain({ title: 'Цепочка 1' });
  const c2 = s.createChain({ title: 'Цепочка 2' });
  const w2 = s.addWeb('Вторая паутина');
  const w3 = s.addWeb('Третья паутина');
  const a = s.addNode({ label: 'A' });
  const b = s.addNode({ label: 'B', web: w2.id });
  const c = s.addNode({ label: 'C', web: w2.id });
  const d = s.addNode({ label: 'D', web: w3.id });
  const e = s.addNode({ label: 'E', web: w2.id });
  s.deleteNode(e.id);
  s.addNodeEdge(a.id, b.id, 'из main во вторую'); /* web = main, не выбран */
  const eBC = s.addNodeEdge(b.id, c.id, 'внутри второй', w2.id);
  s.addNodeEdge(c.id, d.id, 'из второй в третью', w2.id); /* d не выбран */
  s.addNodeEdge(b.id, e.id, 'на удалённый', w2.id);
  const eCD3 = s.addNodeEdge(c.id, d.id, 'в третьей', w3.id); /* w3 не выбрана */
  s.chainAddItem(c2.id, { ref: n1.id, refType: 'note', comment: 'к первой' });
  s.chainAddItem(c2.id, { ref: b.id, refType: 'node', comment: 'ко второй' });
  s.chainAddItem(c2.id, { ref: c.id, refType: 'node', comment: 'к C' });

  const part = s.exportData({ notes: [n1.id, n3.id], sheets: [s2.id], chains: [c2.id], webs: [w2.id] });
  assert.equal(part.kind, 'dataxfer');
  assert.deepEqual(part.notes.map((x) => x.title), ['Первая', 'Архивная']);
  assert.equal(part.notes.find((x) => x.title === 'Архивная').arch, 1);
  assert.deepEqual(part.sheets.map((x) => x.title), ['Лист 2']);
  assert.deepEqual(part.chains.map((x) => x.title), ['Цепочка 2']);
  assert.deepEqual(part.webs.map((x) => x.id), [w2.id]);
  assert.deepEqual(part.nodes.map((x) => x.label).sort(), ['B', 'C']);
  assert.deepEqual(part.edges.map((x) => x.rel), ['внутри второй']);
  assert.equal(part.edges[0].id, eBC.id);
  assert.ok(!part.edges.some((x) => x.id === eCD3.id));

  /* пустой выбор и неизвестные id не превращаются в «весь раздел» */
  const empty = s.exportData({ notes: [], sheets: ['нет-такого'], webs: [] });
  assert.deepEqual(empty.notes, []);
  assert.deepEqual(empty.sheets, []);
  assert.deepEqual(empty.webs, []);
  assert.deepEqual(empty.nodes, []);
  assert.deepEqual(empty.edges, []);
  assert.equal(empty.chains, undefined);
  const emptyRes = new NC.store(await NC.vault.create('pw2', null, FAST_KDF), 'devB').importData(empty);
  assert.deepEqual(emptyRes, { notes: 0, sheets: 0, chains: 0, webs: 0, nodes: 0, edges: 0 });

  /* импорт выбранного в чистый профиль: только выбранное, ссылки цепочки переназначены */
  const v2 = await NC.vault.create('pw2', null, FAST_KDF);
  const t = new NC.store(v2, 'devB');
  const res = t.importData(JSON.parse(JSON.stringify(part)));
  assert.deepEqual(res, { notes: 2, sheets: 1, chains: 1, webs: 1, nodes: 2, edges: 1 });
  const tn = t.listNotes().concat(t.listArchive());
  assert.equal(tn.length, 2);
  const ti1 = tn.find((x) => x.title === 'Первая');
  const ti3 = tn.find((x) => x.title === 'Архивная');
  assert.ok(ti1 && ti3 && ti3.arch === 1);
  assert.equal(t.listSheets().length, 1);
  assert.equal(t.listSheets()[0].title, 'Лист 2');
  assert.equal(t.listWebs().length, 2, 'основная паутина профиля + импортированная w2');
  assert.ok(t.listWebs().some((w) => w.id === w2.id));
  assert.equal(t.listNodes(w2.id).length, 2);
  const tb = t.listNodes(w2.id).find((x) => x.label === 'B');
  const tc = t.listNodes(w2.id).find((x) => x.label === 'C');
  assert.ok(tb && tc);
  assert.equal(t.listEdges().length, 1);
  assert.equal(t.listEdges()[0].from, tb.id);
  assert.equal(t.listEdges()[0].to, tc.id);
  const tch = t.listChains()[0];
  assert.equal(tch.title, 'Цепочка 2');
  assert.equal(tch.items.length, 3);
  assert.equal(tch.items[0].ref, ti1.id);
  assert.equal(tch.items[0].refType, 'note');
  assert.equal(tch.items[1].ref, tb.id);
  assert.equal(tch.items[1].refType, 'node');
  assert.equal(tch.items[2].ref, tc.id);
});

test('store: импорт данных — проверка формата, ограничения размеров, устойчивость к мусору', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  assert.throws(() => s.importData(null), /не похож/);
  assert.throws(() => s.importData([]), /не похож/);
  assert.throws(() => s.importData({ app: 'Other', kind: 'dataxfer', v: 1, notes: [] }), /Неподдерживаемый/);
  assert.throws(() => s.importData({ app: 'NoteClean', kind: 'dataxfer', v: 2, notes: [] }), /Неподдерживаемый/);
  assert.throws(() => s.importData({ app: 'NoteClean', kind: 'dataxfer', v: 1 }), /не содержит данных/);
  assert.throws(() => s.importData({ app: 'NoteClean', kind: 'dataxfer', v: 1, notes: 'нет' }), /Неподдерживаемый/);

  /* таблица шире 26 столбцов и выше 500 строк не обрезается;
   * лишние/битые поля игнорируются, прототипы не загрязняются */
  const bigRow = [];
  for (let i = 0; i < 30; i++) bigRow.push('c' + i);
  const payload = {
    app: 'NoteClean', kind: 'dataxfer', v: 1,
    notes: [
      { id: 'n1', title: '  Заголовок  ', body: 123, tags: ['a', '', 5, null], pinned: true, folder: 7, arch: true, att: { '__proto__': { d: 'x' }, ok: { n: 'f', m: 'image/png', d: 'QQ==' } } },
      null, 42, { id: 'n2', title: 'Без тела' }
    ],
    sheets: [{ id: 's1', title: 'Широкая', cols: 30, rows: 600, data: [bigRow, ['x']] }],
    webs: [{ id: 'main', name: 'Основная' }, { id: 'w-custom', name: 'Своя' }, { id: 'плохой id', name: 'skip' }],
    nodes: [{ id: 'a', web: 'w-custom', label: 'A', x: 'bad', y: 12 }, { id: 'b', web: 'неизвестная', label: 'B' }],
    edges: [{ from: 'a', to: 'b', rel: 'r', web: 'w-custom' }, { from: 'a', to: 'нет' }, { from: 'a', to: 'a' }],
    chains: [{ id: 'c1', title: 'C', items: [{ ref: 'n1', refType: 'note', comment: 'k', status: 'чужой' }, { ref: 'a', refType: 'node', comment: 'u', status: 'lead' }] }]
  };
  const res = s.importData(payload);
  assert.equal(res.notes, 2);
  assert.equal(res.sheets, 1);
  assert.equal(res.chains, 1);
  assert.equal(res.nodes, 2);
  assert.equal(res.edges, 1);
  const nn = s.listNotes().concat(s.listNotes({ arch: true })).find((x) => x.title === '  Заголовок  ');
  assert.ok(nn, 'строка заголовка сохранена как есть');
  assert.equal(nn.body, '123');
  assert.deepEqual(nn.tags, ['a', '5']);
  assert.equal(nn.folder, '7');
  assert.equal(nn.pinned, 1);
  assert.equal(nn.arch, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(nn.att, 'ok'), true);
  assert.equal(Object.prototype.hasOwnProperty.call(nn.att, '__proto__'), false, '__proto__ в вложения не попал');
  assert.equal({}.polluted, undefined);
  const sh = s.listSheets()[0];
  assert.equal(sh.cols, 30, 'все 30 столбцов сохранены');
  assert.equal(sh.rows, 600, 'все 600 строк сохранены');
  assert.equal(sh.data[0][25], 'c25');
  assert.equal(sh.data[0][29], 'c29');
  assert.equal(sh.data[1][0], 'x');
  const webs = s.listWebs();
  assert.equal(webs.length, 2);
  const custom = webs.find((w) => w.id === 'w-custom');
  assert.ok(custom && custom.name === 'Своя');
  const nodes = s.listNodes();
  assert.equal(nodes.length, 2);
  const na = nodes.find((x) => x.label === 'A');
  const nb = nodes.find((x) => x.label === 'B');
  assert.equal(na.web, 'w-custom');
  assert.equal(na.x, 0);
  assert.equal(na.y, 12);
  assert.ok(na.id !== 'a' && nb.id !== 'b', 'id узлов новые');
  assert.equal(nb.web, 'main', 'некорректный id паутины кладётся в первую паутину профиля');
  const edges = s.listEdges();
  assert.equal(edges.length, 1);
  assert.equal(edges[0].from, na.id);
  assert.equal(edges[0].to, nb.id);
  const ch = s.listChains()[0];
  assert.equal(ch.items[0].ref, nn.id);
  assert.equal(ch.items[0].status, 'todo');
  assert.equal(ch.items[1].ref, na.id);
  assert.equal(ch.items[1].status, 'lead');
});

/* ===== словарь орфографии (возвращён в 2.3 из нашего 1.3.1) ===== */

test('spell: словарь EN + RU + молодёжные слова', () => {
  const spell = require(path.join(__dirname, '..', 'web', 'core', 'spell.js'));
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

test('ncdata exports and imports long text, many tags and long chains without truncation', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  const rep = (ch, n) => ch.repeat(n);
  const title = rep('З', 6000), body = rep('я', 200000), folder = rep('п', 1500);
  const tags = Array.from({ length: 700 }, (_, i) => 'тег-' + i + '-' + rep('т', 250));
  const n = s.createNote({ title, body, tags, folder });
  const attN = rep('и', 400), attM = rep('m', 150), attD = 'A'.repeat(1200000);
  s.updateNote(n.id, { att: { 'a_b-c': { n: attN, m: attM, d: attD } } });
  const c = s.createChain({ title: rep('Ц', 1500), desc: rep('о', 120000) });
  const items = Array.from({ length: 5001 }, (_, i) => ({
    ref: n.id, refType: 'note', comment: i === 0 ? rep('к', 120000) : 'шаг ' + i, status: 'todo'
  }));
  v.put(Object.assign({}, c, { items }), s.deviceId);
  s.reindex();
  const w = s.addWeb(rep('П', 250));
  const a = s.addNode({ web: w.id, label: rep('У', 2500), kind: rep('k', 100), color: rep('c', 100), desc: rep('д', 120000) });
  const b = s.addNode({ web: w.id, label: 'B' });
  const e = s.addNodeEdge(a.id, b.id, rep('с', 1500), w.id);
  const sh = s.createSheet({ title: rep('Т', 1500) });
  s.updateSheet(sh.id, { data: [[rep('я', 1200000)]] });

  const exported = s.exportData({ notes: true, sheets: true, chains: true, webs: true });
  assert.equal(exported.notes[0].title, title);
  assert.equal(exported.notes[0].body, body);
  assert.equal(exported.notes[0].folder, folder);
  assert.deepEqual(exported.notes[0].tags, tags);
  assert.deepEqual(exported.notes[0].att['a_b-c'], { n: attN, m: attM, d: attD });
  assert.equal(exported.chains[0].title, rep('Ц', 1500));
  assert.equal(exported.chains[0].desc, rep('о', 120000));
  assert.equal(exported.chains[0].items.length, 5001);
  assert.equal(exported.chains[0].items[0].comment, rep('к', 120000));
  assert.equal(exported.webs.find((x) => x.id === w.id).name, rep('П', 250));
  const exNode = exported.nodes.find((x) => x.label === rep('У', 2500));
  assert.ok(exNode, 'длинная подпись узла в экспорте');
  assert.equal(exNode.desc, rep('д', 120000));
  assert.equal(exNode.kind, rep('k', 100));
  assert.equal(exNode.color, rep('c', 100));
  assert.equal(exported.edges.find((x) => x.id && x.from === a.id).rel, rep('с', 1500));
  assert.equal(exported.sheets[0].title, rep('Т', 1500));
  assert.equal(exported.sheets[0].data[0][0], rep('я', 1200000));

  /* импорт в чистое хранилище: ничего не обрезано */
  const v2 = await NC.vault.create('pw', null, FAST_KDF);
  const s2 = new NC.store(v2, 'devB');
  const res = s2.importData(JSON.parse(JSON.stringify(exported)));
  assert.equal(res.notes, 1);
  assert.equal(res.sheets, 1);
  assert.equal(res.chains, 1);
  const n2 = s2.listNotes()[0];
  assert.equal(n2.title, title);
  assert.equal(n2.body, body);
  assert.equal(n2.folder, folder);
  assert.deepEqual(n2.tags, tags);
  assert.deepEqual(n2.att['a_b-c'], { n: attN, m: attM, d: attD });
  const c2 = s2.listChains()[0];
  assert.equal(c2.title, rep('Ц', 1500));
  assert.equal(c2.desc, rep('о', 120000));
  assert.equal(c2.items.length, 5001);
  assert.equal(c2.items[0].comment, rep('к', 120000));
  assert.equal(c2.items[5000].comment, 'шаг 5000');
  const w2 = s2.listWebs().find((x) => x.name === rep('П', 250));
  assert.ok(w2, 'длинное имя паутины сохранено');
  const a2 = s2.listNodes(w2.id).find((x) => x.label === rep('У', 2500));
  assert.ok(a2, 'длинная подпись узла сохранена');
  assert.equal(a2.desc, rep('д', 120000));
  assert.equal(a2.kind, rep('k', 100));
  assert.equal(a2.color, rep('c', 100));
  const e2 = s2.listEdges(w2.id)[0];
  assert.equal(e2.rel, rep('с', 1500));
  const sh2 = s2.listSheets()[0];
  assert.equal(sh2.title, rep('Т', 1500));
  assert.equal(sh2.data[0][0], rep('я', 1200000));
});

test('vault: applyRemote accepts a record whose JSON exceeds 8 MiB', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const body = 'x'.repeat(9 * 1024 * 1024);
  const rec = { id: 'big-note', t: 'note', title: 'Big', body, v: 1, ts: 1 };
  assert.equal(v.applyRemote(rec), true);
  assert.equal(v.get('big-note').body.length, body.length);
});

test('sheets: Excel sizes and cell styles are validated, exported and imported', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  const sh = s.createSheet({
    title: 'Цветная', rows: 3, cols: 3, data: [['A', 'B', 'C'], ['1', '2', '3'], ['', '', '']],
    colWidths: [220, 94, 2, 99999], rowHeights: [40, -5, 60],
    styles: [
      { b: 1, bg: '#FFFF00', c: '#FF0000', fs: 18.66, al: 'center' },
      { b: 0, bg: 'javascript:alert(1)', c: 'red', fs: 500, al: 'justify' }
    ],
    cellStyles: { '0,0': 0, '1,1': 1, '9,0': 0, bad: 0, '0,2': 7 }
  });
  assert.deepEqual(sh.colWidths, [220, 94, 8], 'в пределах 8..1600 и по числу столбцов');
  assert.deepEqual(sh.rowHeights, [40, 0, 60], 'отрицательная высота → по умолчанию');
  assert.deepEqual(sh.styles, [{ b: 1, bg: '#ffff00', c: '#ff0000', fs: 18.7, al: 'center' }, null]);
  assert.deepEqual(sh.cellStyles, { '0,0': 0 }, 'ссылки на пустой стиль и вне сетки отброшены');

  const upd = s.updateSheet(sh.id, {
    cols: 2, data: [['A', 'B'], ['1', '2'], ['', '']],
    colWidths: [220, 94], cellStyles: { '0,0': 0, '1,1': 1 }
  });
  assert.equal(upd.cols, 2);
  assert.deepEqual(upd.colWidths, [220, 94]);
  assert.deepEqual(upd.cellStyles, { '0,0': 0 });

  const part = s.exportData({ sheets: [sh.id] });
  assert.deepEqual(part.sheets[0].colWidths, [220, 94]);
  assert.deepEqual(part.sheets[0].rowHeights, [40, 0, 60]);
  assert.deepEqual(part.sheets[0].styles, [{ b: 1, bg: '#ffff00', c: '#ff0000', fs: 18.7, al: 'center' }, null]);
  assert.deepEqual(part.sheets[0].cellStyles, { '0,0': 0 });

  const v2 = await NC.vault.create('pw2', null, FAST_KDF);
  const t = new NC.store(v2, 'devB');
  const res = t.importData(JSON.parse(JSON.stringify(part)));
  assert.equal(res.sheets, 1);
  const sh2 = t.listSheets()[0];
  assert.deepEqual(sh2.colWidths, [220, 94]);
  assert.deepEqual(sh2.rowHeights, [40, 0, 60]);
  assert.deepEqual(sh2.styles, [{ b: 1, bg: '#ffff00', c: '#ff0000', fs: 18.7, al: 'center' }, null]);
  assert.deepEqual(sh2.cellStyles, { '0,0': 0 });

  /* обычная таблица без оформления не получает лишних полей */
  const plain = s.createSheet({ title: 'Обычная', rows: 2, cols: 2 });
  assert.equal(plain.colWidths, undefined);
  assert.equal(plain.rowHeights, undefined);
  assert.equal(plain.styles, undefined);
  assert.equal(plain.cellStyles, undefined);
});

test('sheets: grid has no 500x26 cap in create, update, export and import', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  const data = Array.from({ length: 501 }, (_, r) =>
    Array.from({ length: 28 }, (_, c) => (r === 500 && c === 27 ? 'далеко' : '')));
  const sh = s.createSheet({ title: 'Большая', rows: 501, cols: 28, data });
  assert.equal(sh.rows, 501);
  assert.equal(sh.cols, 28);
  assert.equal(sh.data[500][27], 'далеко');

  const upd = s.updateSheet(sh.id, { rows: 1000, cols: 40 });
  assert.equal(upd.rows, 1000);
  assert.equal(upd.cols, 40);
  assert.equal(upd.data[500][27], 'далеко');

  const part = s.exportData({ sheets: [sh.id] });
  assert.equal(part.sheets[0].rows, 1000);
  assert.equal(part.sheets[0].cols, 40);

  const v2 = await NC.vault.create('pw2', null, FAST_KDF);
  const t = new NC.store(v2, 'devB');
  t.importData(JSON.parse(JSON.stringify(part)));
  const sh2 = t.listSheets()[0];
  assert.equal(sh2.rows, 1000);
  assert.equal(sh2.cols, 40);
  assert.equal(sh2.data[500][27], 'далеко');
});

test('sheets: style palette and cell style map have no 512/50000 caps', async () => {
  const v = await NC.vault.create('pw', null, FAST_KDF);
  const s = new NC.store(v, 'devA');
  const rows = 224, cols = 225; /* 50400 ячеек */
  const styles = Array.from({ length: 600 }, (_, i) => ({ b: i % 2, bg: '#112233' }));
  const cellStyles = {};
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) cellStyles[r + ',' + c] = (r * cols + c) % 600;
  }
  const sh = s.createSheet({ title: 'Стили', rows, cols, styles, cellStyles });
  assert.equal(sh.styles.length, 600);
  assert.equal(Object.keys(sh.cellStyles).length, rows * cols);
  const part = s.exportData({ sheets: [sh.id] });
  const v2 = await NC.vault.create('pw2', null, FAST_KDF);
  const t = new NC.store(v2, 'devB');
  t.importData(JSON.parse(JSON.stringify(part)));
  const sh2 = t.listSheets()[0];
  assert.equal(sh2.styles.length, 600);
  assert.equal(Object.keys(sh2.cellStyles).length, rows * cols);
  assert.equal(sh2.cellStyles['223,224'], ((223 * cols + 224) % 600));
});

test('sync: disconnect aborts a pending first send and settles run only once', async () => {
  const { idA } = await makePair();
  let disconnect, started, closes = 0;
  const sending = new Promise(resolve => { started = resolve; });
  const transport = {
    onFrame() {}, onClose(cb) { disconnect = cb; },
    send() { started(); return new Promise(() => {}); },
    close() { closes++; }
  };
  const { eng, run } = runEngines({ side: 'A', ident: idA, name: 'A', trusted: {}, transport });
  await sending;
  disconnect(new Error('offline'));
  await assert.rejects(run, /offline/);
  eng.cancel();
  assert.equal(eng.state, 'error');
  assert.equal(closes, 1);
  assert.equal(eng._timer, null);
});
