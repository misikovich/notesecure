/* NoteClean core — sync.js
 *
 * Синхронизация ТОЛЬКО по кнопке (решение пользователя): без фоновых режимов.
 *
 * Протокол (везёт любой байтовый транспорт; у нас — BLE GATT):
 *
 *  1. Кадрирование: [type u8][flags u8][msgId u16][idx u16][count u16][payload]
 *     type: 1 = handshake (JSON открыто — там только публичные значения),
 *           2 = приложение (payload = AES-256-GCM сессии).
 *     msgId: старший бит = сторона (A: 0x0001.., B: 0x8001..) — без коллизий.
 *
 *  2. Handshake (первое сопряжение):
 *     A→B: h1 {nA, eA(eph ECDH pub), iA(id ECDSA pub), nm, sA=sign(h1)}
 *     B→A: h2 {nB, eB, iB, nm, rA=sha256(h1), sB=sign(h2base)}
 *     K  = HKDF(ECDH(eph), salt=sha256(транскрипт), info="NoteCleanSession-v1")
 *     SAS = 8-значный код: пользователь сверяет на двух экранах и жмёт
 *     «Подтвердить» (только первое сопряжение; дальше — trusted, без вопросов).
 *     ok  = AES-GCM маркер знания K (nonce 0/1) — взаимная проверка.
 *     До подтверждения входящие ok и данные буферизуются (нельзя стартовать
 *     синхронизацию с неподтверждённым устройством).
 *
 *  3. Обмен (после установления сессии, каждая сторона шлёт digest первой):
 *     digest: все записи {id, v, d, h=sha256(canon) (16 байт)}
 *     → push:  записи, которых нет у собеседника или он отстал (batches of 50)
 *     → want:  только конфликты (равные v, разные h) → recs → симметричное
 *              разрешение БЕЗ выбора победителя: исходная запись заменяется
 *              двумя конфликтными копиями (id от хеша содержимого) на ОБЕИХ
 *              сторонах — ничего не теряется, deviceId не влияет
 *     → done:  когда всё отправлено и получено; закрытие транспорта.
 *     Протокол идемпотентен: повторное нажатие кнопки = повторный полный дифф.
 */
(function (global) {
  'use strict';
  var NC = global.NC;
  var U = NC.util;
  var C = NC.crypto;
  var S = (NC.sync = {});

  var HDR = 8;
  var TYPE_HS = 1, TYPE_APP = 2;
  var PUSH_BATCH = 50;
  var FRAME_COUNT_MAX = 65535;
  /* Большие сообщения (свыше 65535 кадров по u16-счётчику) новые версии
   * режут на части 'part' с base64; возможность объявляется в handshake
   * (поле big), старые собеседники его игнорируют. */
  var PART_CAP_RAW = 8 * 1024 * 1024;

  /* ================= Кадрирование ================= */

  S.frame = function (type, msgId, idx, count, payload) {
    var out = new Uint8Array(HDR + payload.length);
    out[0] = type;
    out[1] = idx === count - 1 ? 1 : 0;
    out[2] = (msgId >>> 8) & 255; out[3] = msgId & 255;
    out[4] = (idx >>> 8) & 255; out[5] = idx & 255;
    out[6] = (count >>> 8) & 255; out[7] = count & 255;
    out.set(payload, HDR);
    return out;
  };

  S.chunk = function (type, msgId, bytes, chunkSize) {
    var count = Math.max(1, Math.ceil(bytes.length / chunkSize));
    if (count > FRAME_COUNT_MAX) throw C.err('TOO_BIG', 'Сообщение слишком большое');
    var frames = [], i;
    for (i = 0; i < count; i++) {
      var part = bytes.subarray(i * chunkSize, Math.min((i + 1) * chunkSize, bytes.length));
      frames.push(S.frame(type, msgId, i, count, part));
    }
    return frames;
  };

  /* Разбить байты (например, vault.nce при передаче профиля) на части,
   * каждая из которых помещается в одно сообщение кадрирования. */
  S.splitParts = function (bytes, chunkSize) {
    var cs = chunkSize || 180;
    var cap = Math.max(1, cs * FRAME_COUNT_MAX);
    var parts = [], i;
    for (i = 0; i < bytes.length; i += cap) parts.push(bytes.subarray(i, Math.min(bytes.length, i + cap)));
    if (!parts.length) parts.push(bytes.subarray(0, 0));
    return parts;
  };

  /* msgId для частей профиля: 2..65535 (u16). Частей может быть сколько
   * угодно — после 65534-й id повторяется, получатель к этому моменту уже
   * собрал предыдущее сообщение и начинает Deframer заново. */
  S.profilePartMsgId = function (idx) { return 2 + (idx % 65534); };

  function Deframer() {
    this.cur = null;
    this.seen = new Set();
  }
  Deframer.prototype.push = function (frame) {
    if (frame.length < HDR) throw C.err('PROTO', 'Кадр короче заголовка');
    var type = frame[0];
    var msgId = (frame[2] << 8 | frame[3]) & 0xffff;
    var idx = (frame[4] << 8 | frame[5]) & 0xffff;
    var count = (frame[6] << 8 | frame[7]) & 0xffff;
    var payload = frame.subarray(HDR);
    if (count === 0 || idx >= count) throw C.err('PROTO', 'Плохой индекс кадра');
    if (!this.cur || this.cur.msgId !== msgId) {
      if (this.seen.has(msgId)) throw C.err('PROTO', 'Повторный msgId ' + msgId);
      this.seen.add(msgId);
      if (this.seen.size > 4096) this.seen.clear();
      this.cur = { type: type, msgId: msgId, count: count, parts: new Array(count), got: 0, len: 0 };
    }
    if (this.cur.type !== type || this.cur.count !== count) throw C.err('PROTO', 'Несогласованные части');
    if (this.cur.parts[idx]) throw C.err('PROTO', 'Дубль части');
    this.cur.parts[idx] = payload;
    this.cur.got++;
    this.cur.len += payload.length;
    if (this.cur.got === this.cur.count) {
      var msg = U.concat(this.cur.parts);
      var t = this.cur.type;
      this.cur = null;
      return { type: t, bytes: msg };
    }
    return null;
  };
  S.Deframer = Deframer;

  /* ================= Loopback-транспорт (тесты/симулятор) ================= */

  function Loopback() {
    this.peer = null;
    this.maxChunk = 400;
    this._handlers = [];
    this.closed = false;
  }
  Loopback.pair = function () {
    var a = new Loopback(), b = new Loopback();
    a.peer = b; b.peer = a;
    return [a, b];
  };
  Loopback.prototype.send = function (frame) {
    var self = this;
    if (this.closed || !this.peer) return Promise.resolve();
    return new Promise(function (res) {
      setTimeout(function () {
        if (self.peer.closed) return res();
        var copy = new Uint8Array(frame);
        self.peer._handlers.forEach(function (h) { h(copy); });
        res();
      }, 0);
    });
  };
  Loopback.prototype.onFrame = function (h) { this._handlers.push(h); };
  Loopback.prototype.close = function () { this.closed = true; };
  S.Loopback = Loopback;

  /* ================= Handshake ================= */

  function Handshake(opts) {
    this.side = opts.side;                /* 'A' = инициатор (Windows), 'B' = Android */
    this.ident = opts.ident;
    this.name = opts.name || 'device';
    this.trusted = opts.trusted || {};    /* {idPubB64: {name}} */
    this.onNeedConfirm = opts.onNeedConfirm || function () {};
    this.onTrust = opts.onTrust || function () {};
    this.state = 'start';
    this.k = null;
    this.sas = null;
    this.peer = null;
    this.peerBig = false;
    this.transcript = null;
    this._waitConfirm = null;
  }

  Handshake.prototype.start = function () {
    var self = this;
    this.state = 'h1';
    this.nA = U.randomBytes(16);
    return C.genEphKey().then(function (eph) {
      self.eph = eph;
      var h1 = {
        k: 'h1', v: 1,
        nm: self.name,
        nA: U.b64encode(self.nA),
        eA: U.b64encode(eph.pub),
        iA: U.b64encode(self.ident.signPub)
      };
      return C.sign(self.ident, U.canonBytes(h1)).then(function (sig) {
        h1.sA = U.b64encode(sig);
        h1.big = 1;
        self.h1 = h1;
        return JSON.stringify(h1);
      });
    });
  };

  Handshake.prototype.processH1 = function (json) {
    var self = this;
    var h1;
    try { h1 = JSON.parse(json); } catch (e) { throw C.err('PROTO', 'h1 не JSON'); }
    if (h1.k !== 'h1' || h1.v !== 1) throw C.err('PROTO', 'Плохой h1');
    /* подпись считалась БЕЗ поля sA — проверяем по тому же базовому набору */
    var h1base = { k: h1.k, v: h1.v, nm: h1.nm, nA: h1.nA, eA: h1.eA, iA: h1.iA };
    return C.verify(U.b64decode(h1.iA), U.b64decode(h1.sA), U.canonBytes(h1base)).then(function (ok) {
      if (!ok) throw C.err('AUTH', 'Подпись h1 неверна');
      self.h1 = h1;
      self.peerBig = !!h1.big;
      self.nA = U.b64decode(h1.nA);
      self.peer = { id: h1.iA, name: h1.nm || 'устройство', trusted: !!self.trusted[h1.iA] };
      self.state = 'h2';
      self.nB = U.randomBytes(16);
      return C.genEphKey();
    }).then(function (eph) {
      self.eph = eph;
      return U.sha256(U.canonBytes(h1)).then(function (rh) {
        var h2base = {
          k: 'h2', v: 1,
          nm: self.name,
          nB: U.b64encode(self.nB),
          eB: U.b64encode(eph.pub),
          iB: U.b64encode(self.ident.signPub),
          rA: U.b64encode(rh)
        };
        return C.sign(self.ident, U.canonBytes(h2base)).then(function (sig) {
          var h2 = Object.assign({}, h2base, { sB: U.b64encode(sig), big: 1 });
          self.h2 = h2;
          return self._derive(h1, h2);
        }).then(function () {
          self.state = 'waitOk';
          return JSON.stringify(self.h2);
        });
      });
    });
  };

  Handshake.prototype.processH2 = function (json) {
    var self = this;
    var h2;
    try { h2 = JSON.parse(json); } catch (e) { throw C.err('PROTO', 'h2 не JSON'); }
    if (h2.k !== 'h2' || h2.v !== 1) throw C.err('PROTO', 'Плохой h2');
    if (!this.h1) throw C.err('PROTO', 'h2 без h1');
    var h2base = { k: h2.k, v: h2.v, nm: h2.nm, nB: h2.nB, eB: h2.eB, iB: h2.iB, rA: h2.rA };
    return U.sha256(U.canonBytes(this.h1)).then(function (rh) {
      if (U.b64encode(rh) !== h2.rA) throw C.err('AUTH', 'rA не совпал (подменён h1)');
      return C.verify(U.b64decode(h2.iB), U.b64decode(h2.sB), U.canonBytes(h2base));
    }).then(function (ok) {
      if (!ok) throw C.err('AUTH', 'Подпись h2 неверна');
      self.peer = { id: h2.iB, name: h2.nm || 'устройство', trusted: !!self.trusted[h2.iB] };
      self.peerBig = !!h2.big;
      return self._derive(self.h1, h2);
    }).then(function () {
      self.state = 'waitOk';
      return null;
    });
  };

  Handshake.prototype._derive = function (h1, h2) {
    var self = this;
    this.transcript = U.canonBytes({ h1: h1, h2: h2 });
    var peerEph = U.b64decode(this.side === 'A' ? h2.eB : h1.eA);
    return C.ecdh(this.eph.priv, peerEph).then(function (shared) {
      return U.sha256(self.transcript).then(function (tsalt) {
        return C.hkdf(shared, tsalt, 'NoteCleanSession-v1', 32);
      }).then(function (k) {
        U.zero(shared);
        self.k = k;
        return C.sas(k, self.transcript);
      }).then(function (sas) { self.sas = sas; });
    });
  };

  Handshake.prototype.confirm = function () {
    if (!this.k) throw C.err('PROTO', 'Ещё не дошли до подтверждения');
    if (!this.peer.trusted) {
      this.peer.trusted = true;
      this.onTrust(this.peer.id, this.peer.name);
    }
    this.state = 'ok';
    return this._okMsg();
  };

  Handshake.prototype.decide = function () {
    var self = this;
    if (this.peer.trusted) return Promise.resolve(this.confirm());
    return new Promise(function (res, rej) {
      self._waitConfirm = { res: res, rej: rej };
      self.state = 'needConfirm';
      self.onNeedConfirm({ sas: self.sas, peer: self.peer });
    });
  };

  Handshake.prototype.userConfirm = function () {
    if (this._waitConfirm) {
      var w = this._waitConfirm; this._waitConfirm = null;
      w.res(this.confirm());
    }
  };
  Handshake.prototype.userReject = function () {
    if (this._waitConfirm) {
      var w = this._waitConfirm; this._waitConfirm = null;
      this.state = 'rejected';
      w.rej(C.err('REJECTED', 'Сопряжение отклонено пользователем'));
    }
  };

  Handshake.prototype._okMsg = function () {
    var self = this;
    var counter = this.side === 'A' ? 0 : 1;
    return C.sealMsg(this.k, counter, U.utf8('OK-' + this.side)).then(function (ct) {
      return JSON.stringify({ k: 'ok', side: self.side, c: U.b64encode(ct) });
    });
  };

  Handshake.prototype.processOk = function (json) {
    var self = this;
    var m;
    try { m = JSON.parse(json); } catch (e) { throw C.err('PROTO', 'ok не JSON'); }
    if (m.k !== 'ok') throw C.err('PROTO', 'Ожидался ok');
    var expectSide = this.side === 'A' ? 'B' : 'A';
    var counter = expectSide === 'A' ? 0 : 1;
    return C.openMsg(this.k, counter, U.b64decode(m.c)).then(function (pt) {
      if (U.fromUtf8(pt) !== 'OK-' + expectSide) throw C.err('AUTH', 'Маркер ok неверен');
      self.state = 'established';
      return true;
    });
  };

  S.Handshake = Handshake;

  /* ================= Сессия ================= */

  function Session(k, side) {
    this.k = k;
    this.sendCtr = 2;
    this.recvCtr = 2;
    this.side = side;
    /* направление в nonce: A→B = 1, B→A = 2; ok-сообщения (dir=0) не конфликтуют */
    this.sendDir = side === 'A' ? 1 : 2;
    this.recvDir = side === 'A' ? 2 : 1;
  }
  Session.prototype.seal = function (bytes /* Uint8Array уже-сериализованного JSON */) {
    return C.sealMsg(this.k, this.sendCtr++, bytes, this.sendDir);
  };
  Session.prototype.open = function (ct) {
    var self = this;
    return C.openMsg(this.k, this.recvCtr++, ct, this.recvDir).then(function (bytes) {
      return JSON.parse(U.fromUtf8(bytes));
    });
  };
  S.Session = Session;

  /* ================= Движок синхронизации ================= */

  function Engine(opts) {
    this.o = opts;
    this.state = 'idle';
    this.deframer = new Deframer();
    this.hs = null;
    this.session = null;
    this.msgId = opts.side === 'A' ? 1 : 0x8001;
    this.stats = { pushed: 0, pulled: 0, conflicts: 0 };
    this._preSession = [];     /* кадры до установления сессии */
    this._pendingOk = null;    /* ok, пришедший во время needConfirm */
    this._started = false;
    this._done = null;
    this._sendQ = Promise.resolve(); /* очередь исходящих сообщений */
    this._rxQ = Promise.resolve();   /* FIFO-очередь обработки входящих */
    this._inParts = Object.create(null); /* sid -> сборка больших сообщений */
    this._partSeq = 0;
    /* счётчики завершения */
    this._expectedPushes = null; /* сколько записей ожидаем от пира (по его digest) */
    this._pushGot = 0;
    this._recsExpected = 0;      /* сколько ответов recs ждём (по числу want) */
    this._recsGot = 0;
    this._pushesSent = false;
    this._sendingDone = false;
    this._sentDone = false;
    this._peerDone = false;
    this._wantHashes = null;     /* id -> h из digest пира (для проверки want-recs) */
  }

  Engine.prototype._setState = function (s) {
    this.state = s;
    if (this.o.onState) this.o.onState(s);
  };

  Engine.prototype._send = function (type, obj) {
    var self = this;
    /* очередь: кадры одного сообщения не перемешиваются с другим */
    var p = this._sendQ.then(function () { return self._sendNow(type, obj); });
    this._sendQ = p.then(function () {}, function () {});
    return p;
  };

  Engine.prototype._emit = function (type, bytes) {
    var self = this;
    var prep;
    if (type === TYPE_APP) {
      if (!this.session) return Promise.reject(C.err('PROTO', 'Сообщение до установления сессии'));
      prep = this.session.seal(bytes);           /* AES-256-GCM сессии */
    } else {
      prep = Promise.resolve(bytes);             /* handshake — только публичные значения */
    }
    return prep.then(function (payload) {
      /* размер полезной части кадра берём у транспорта на момент отправки:
       * BLE-адаптер уточняет его по мере согласования MTU */
      var cs = (self.o.transport && self.o.transport.maxChunk) || self.o.chunk || 400;
      var frames = S.chunk(type, self.msgId++, payload, cs);
      var chain = Promise.resolve();
      frames.forEach(function (f) { chain = chain.then(function () { return self.o.transport.send(f); }); });
      return chain;
    });
  };

  Engine.prototype._sendNow = function (type, obj) {
    var self = this;
    var bytes = typeof obj === 'string' ? U.utf8(obj) : U.utf8(JSON.stringify(obj));
    var cs = (this.o.transport && this.o.transport.maxChunk) || this.o.chunk || 400;
    var cap = cs * FRAME_COUNT_MAX;
    /* Сообщение, не влезающее в u16-счётчик кадров: режем на части 'part'
     * (только если собеседник понимает big; старый протокол — как раньше). */
    if (type === TYPE_APP && bytes.length + 64 > cap) {
      if (!(this.hs && this.hs.peerBig)) return Promise.reject(C.err('TOO_BIG', 'Сообщение слишком большое'));
      var rawLimit = Math.min(PART_CAP_RAW, Math.floor((cap - 4096) * 3 / 4));
      if (rawLimit < 1) return Promise.reject(C.err('TOO_BIG', 'Сообщение слишком большое'));
      var sid = U.id() + '-' + (++this._partSeq);
      var n = Math.ceil(bytes.length / rawLimit);
      var chain = Promise.resolve();
      for (var i = 0; i < n; i++) {
        (function (idx) {
          var piece = bytes.subarray(idx * rawLimit, Math.min(bytes.length, (idx + 1) * rawLimit));
          var partObj = { k: 'part', sid: sid, i: idx, n: n, b: U.b64encode(piece) };
          chain = chain.then(function () { return self._emit(TYPE_APP, U.utf8(JSON.stringify(partObj))); });
        })(i);
      }
      return chain;
    }
    return this._emit(type, bytes);
  };

  Engine.prototype.onFrame = function (frame) {
    var self = this;
    var msg;
    try { msg = this.deframer.push(frame); } catch (e) { return this._fail(e); }
    if (!msg) return;
    this._armTimeout(this.state === 'needConfirm' ? 600000 : 180000);
    /* сообщения обрабатываются строго по порядку: иначе ok может обработать
     * до завершения processH1/processH2 (гонка в trusted-режиме) */
    this._rxQ = this._rxQ.then(function () {
      if (self.state === 'error' || self.state === 'done') return null;
      if (msg.type === TYPE_HS) return self._onHandshake(U.fromUtf8(msg.bytes));
      if (!self.session) { self._preSession.push(msg); return null; }
      return self._onApp(msg.bytes);
    }).catch(function (e) { self._fail(e); });
  };

  Engine.prototype._onHandshake = function (json) {
    var self = this;
    var m = JSON.parse(json);
    if (m.k === 'h1') {
      if (!this.hs || this.hs.side !== 'B') throw C.err('PROTO', 'Неожиданный h1');
      return this.hs.processH1(json)
        .then(function (h2json) { return self._send(TYPE_HS, h2json); })
        .then(function () { return self.hs.decide(); })
        .then(function (okjson) { return self._send(TYPE_HS, okjson); });
    }
    if (m.k === 'h2') {
      return this.hs.processH2(json)
        .then(function () { return self.hs.decide(); })
        .then(function (okjson) { return self._send(TYPE_HS, okjson); });
    }
    if (m.k === 'ok') {
      /* нельзя принимать ok, пока пользователь не подтвердил pairing */
      if (this.hs.state === 'needConfirm') { this._pendingOk = json; return null; }
      return this.hs.processOk(json).then(function () { return self._establish(); });
    }
    return Promise.reject(C.err('PROTO', 'Неизвестный handshake-тип ' + m.k));
  };

  Engine.prototype._establish = function () {
    var self = this;
    if (this.state === 'error' || this.session) return null;
    this.session = new Session(this.hs.k, this.hs.side);
    this._setState('established');
    /* сначала свой digest (первое сообщение каждой стороны), затем — буфер */
    return this.o.vault.digest().then(function (dig) {
      return self._send(TYPE_APP, { k: 'digest', recs: dig });
    }).then(function () {
      var buffered = self._preSession;
      self._preSession = [];
      var chain = Promise.resolve();
      buffered.forEach(function (msg) {
        chain = chain.then(function () {
          if (msg.type === TYPE_HS) return self._onHandshake(U.fromUtf8(msg.bytes));
          return self._onApp(msg.bytes);
        });
      });
      return chain;
    }).then(function () {
      if (self.state === 'established') self._setState('syncing');
      return null;
    });
  };

  Engine.prototype._onApp = function (ct) {
    var self = this;
    if (!this.session) { this._preSession.push({ type: TYPE_APP, bytes: ct }); return null; }
    return this.session.open(ct).then(function (m) { return self._handle(m); });
  };

  Engine.prototype._handle = function (m) {
    var self = this;
    var v = this.o.vault;
    switch (m.k) {
      case 'part': {
        if (typeof m.sid !== 'string' || !m.sid || m.sid.length > 200 || typeof m.b !== 'string' ||
            typeof m.i !== 'number' || typeof m.n !== 'number' ||
            !isFinite(m.i) || !isFinite(m.n) || Math.floor(m.i) !== m.i || Math.floor(m.n) !== m.n ||
            m.n < 1 || m.i < 0 || m.i >= m.n) {
          throw C.err('PROTO', 'Плохая часть сообщения');
        }
        var st = this._inParts[m.sid];
        if (!st) { st = this._inParts[m.sid] = { n: m.n, got: 0, parts: new Array(m.n) }; }
        if (st.n !== m.n || st.parts[m.i] !== undefined) throw C.err('PROTO', 'Плохая часть сообщения');
        st.parts[m.i] = U.b64decode(m.b);
        st.got++;
        if (st.got < st.n) return null;
        delete this._inParts[m.sid];
        var full = U.concat(st.parts);
        var inner;
        try { inner = JSON.parse(U.fromUtf8(full)); } catch (e) { throw C.err('PROTO', 'Повреждённая часть сообщения'); }
        if (!inner || typeof inner !== 'object' || inner.k === 'part') throw C.err('PROTO', 'Плохая часть сообщения');
        return this._handle(inner);
      }
      case 'digest': {
        var remote = new Map();
        m.recs.forEach(function (e) { remote.set(e.id, e); });
        this._wantHashes = new Map();
        return v.digest().then(function (localArr) {
          var local = new Map();
          localArr.forEach(function (e) { local.set(e.id, e); });
          var pushes = [], conflicts = [], expected = 0;
          local.forEach(function (L, id) {
            var R = remote.get(id);
            if (!R) pushes.push(id);
            else if (L.v > R.v) pushes.push(id);
            else if (L.v < R.v) { expected++; self._wantHashes.set(id, R.h); }
            else if (L.h !== R.h) { conflicts.push(id); self._wantHashes.set(id, R.h); }
          });
          remote.forEach(function (R, id) {
            if (!local.has(id)) { expected++; self._wantHashes.set(id, R.h); }
          });
          self._expectedPushes = expected;
          var pushObjs = pushes.map(function (id) { return v.get(id); }).filter(Boolean);
          var jobs = [];
          for (var i = 0; i < pushObjs.length; i += PUSH_BATCH) {
            (function (batch) {
              jobs.push(self._send(TYPE_APP, { k: 'push', recs: batch }).then(function () {
                self.stats.pushed += batch.length;
              }));
            })(pushObjs.slice(i, i + PUSH_BATCH));
          }
          if (conflicts.length) {
            jobs.push(self._send(TYPE_APP, { k: 'want', ids: conflicts }).then(function () {
              self._recsExpected++;
            }));
          }
          return Promise.all(jobs).then(function () {
            self._pushesSent = true;
            self._maybeFinish();
          });
        });
      }
      case 'want': {
        var recs = [];
        (m.ids || []).forEach(function (id) { var r = v.get(id); if (r) recs.push(r); });
        /* один ответ на один want (сообщения у нас батчингом не режутся —
         * кадрирование само справится с размером) */
        return this._send(TYPE_APP, { k: 'recs', recs: recs });
      }
      case 'push':
      case 'recs': {
        var chain = Promise.resolve();
        (m.recs || []).forEach(function (obj) {
          chain = chain.then(function () { return self._apply(obj, m.k === 'recs'); });
        });
        return chain.then(function () {
          if (m.k === 'push') self._pushGot += (m.recs || []).length;
          else self._recsGot++;
          self._maybeFinish();
        });
      }
      case 'done': {
        this._peerDone = true;
        this._maybeFinish();
        return null;
      }
      default:
        throw C.err('PROTO', 'Неизвестный тип сообщения ' + m.k);
    }
  };

  Engine.prototype._apply = function (obj, fromWant) {
    var self = this;
    var v = this.o.vault;
    var store = this.o.store;
    if (!obj || !obj.id) return null;
    /* проверка: если запись запрашивали по digest — h обязан совпасть */
    if (fromWant && this._wantHashes && this._wantHashes.has(obj.id)) {
      var expected = this._wantHashes.get(obj.id);
      return v.hashOf(obj).then(function (h) {
        if (h !== expected) throw C.err('CORRUPT', 'Хеш записи не совпал с digest');
        return self._applyInner(obj);
      });
    }
    return this._applyInner(obj);
  };

  Engine.prototype._applyInner = function (obj) {
    var self = this;
    var v = this.o.vault;
    var store = this.o.store;
    if (this.state === 'error') return null;
    var local = v.get(obj.id);
    if (!local) {
      if (v.applyRemote(obj)) this.stats.pulled++;
      store.reindex();
      return null;
    }
    var lv = local.v || 0, rv = obj.v || 0;
    if (rv > lv) {
      if (v.applyRemote(obj)) this.stats.pulled++;
      store.reindex();
      return null;
    }
    if (rv < lv) return null;
    return Promise.all([v.hashOf(local), v.hashOf(obj)]).then(function (hs) {
      if (self.state === 'error' || hs[0] === hs[1]) return null;
      self.stats.conflicts++;
      /* без «победителя»: обе версии → конфликтные копии, исходная запись
       * удаляется на обеих сторонах (набор записей сходится полностью) */
      var res = store.resolveConflict(obj.id, local, hs[0], obj, hs[1]);
      (res.copies || []).forEach(function (c) {
        if (v.applyRemote(c, true)) self.stats.pulled++;
      });
      if (res.remove) v.remove(res.remove);
      store.reindex();
      return null;
    });
  };

  Engine.prototype._maybeFinish = function () {
    if (this.state === 'done' || this.state === 'error') return;
    if (!this._pushesSent) return;
    if (this._expectedPushes === null) return;
    if (this._pushGot < this._expectedPushes) return;
    if (this._recsGot < this._recsExpected) return;
    var self = this;
    if (!this._sentDone) {
      if (this._sendingDone) return;
      this._sendingDone = true;
      this._send(TYPE_APP, { k: 'done', stats: this.stats }).then(function () {
        self._sentDone = true;
        if (self._peerDone) self._finish();
      }).catch(function (e) { self._fail(e); });
      return;
    }
    if (this._peerDone) this._finish();
  };

  Engine.prototype._finish = function () {
    if (this.state === 'done' || this.state === 'error') return;
    this._clearTimer();
    this._setState('done');
    if (this.o.transport.close) this.o.transport.close();
    if (this._done) { this._done.resolve(this.stats); this._done = null; }
  };

  Engine.prototype._fail = function (e) {
    if (this.state === 'done' || this.state === 'error') return;
    this._clearTimer();
    this._setState('error');
    this.error = e;
    if (this.hs) this.hs.userReject();
    if (this.o.transport.close) this.o.transport.close();
    if (this._done) { this._done.reject(e); this._done = null; }
    if (this.o.onError) this.o.onError(e);
  };

  /* side 'A' — инициатор (шлёт h1 первым); 'B' — ждёт h1 */
  Engine.prototype._armTimeout = function (ms) {
    var self = this;
    if (this._timer) clearTimeout(this._timer);
    this._timer = setTimeout(function () {
      self._fail(C.err('TIMEOUT', 'Синхронизация прервана: устройство не отвечает'));
    }, ms);
  };
  Engine.prototype._clearTimer = function () {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
  };

  Engine.prototype.run = function () {
    var self = this;
    if (this._started) return Promise.reject(C.err('PROTO', 'Уже запущен'));
    this._started = true;
    var p = new Promise(function (res, rej) { self._done = { resolve: res, reject: rej }; });
    this.o.transport.onFrame(function (f) { self.onFrame(f); });
    this.hs = new Handshake({
      side: this.o.side,
      ident: this.o.ident,
      name: this.o.name,
      trusted: this.o.trusted,
      onNeedConfirm: function (info) {
        if (self.state === 'error') return self.hs.userReject();
        self._setState('needConfirm');
        if (self.o.onNeedConfirm) self.o.onNeedConfirm(info);
      },
      onTrust: function (id, name) { if (self.o.onTrust) self.o.onTrust(id, name); }
    });
    this._setState('handshake');
    // No reply to the initial hello usually means the other GATT server has gone away.
    this._armTimeout(this.o.side === 'A' ? 15000 : 180000);
    if (this.o.transport.onClose) {
      this.o.transport.onClose(function (err) { self._fail(err); });
    }
    if (this._done && this.o.side === 'A') {
      this.hs.start().then(function (h1json) {
        return self._send(TYPE_HS, h1json);
      }).catch(function (e) { self._fail(e); });
    }
    return p;
  };

  Engine.prototype.cancel = function () {
    this._fail(C.err('CANCELLED', 'Синхронизация отменена'));
  };

  Engine.prototype.userConfirm = function () {
    var self = this;
    if (!this.hs) return Promise.resolve();
    var pending = this._pendingOk;
    this._pendingOk = null;
    this.hs.userConfirm(); /* разрешает decide → цепочка в _onHandshake шлёт ok */
    if (pending && this.hs.state !== 'needConfirm') {
      return this.hs.processOk(pending).then(function () { return self._establish(); });
    }
    return Promise.resolve();
  };

  Engine.prototype.userReject = function () {
    if (!this.hs) return;
    try { this.hs.userReject(); } catch (e) { this._fail(e); }
  };

  S.Engine = Engine;
})(typeof globalThis !== 'undefined' ? globalThis : this);
