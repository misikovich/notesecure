/* NoteClean core — vault.js
 *
 * Формат файла vault.nce:
 *   [1 строка]  незашифрованный JSON-заголовок: KDF-параметры + обёрнутый DEK
 *               (без заголовка данные нечитаемы; пароль не хранится)
 *   [дальше]    кадры: [len u32BE][seq u32BE][nonce 12][AES-256-GCM(ct||tag)]
 *               — каждая запись шифруется отдельно (случайный nonce),
 *               накладные расходы 36 байт/запись.
 *
 * Полная перезапись файла при сохранении (tmp + rename) = атомарность +
 * автоматическая компактификация (удалённые payload'ы не тащатся). */
(function (global) {
  'use strict';
  var NC = global.NC;
  var U = NC.util;
  var C = NC.crypto;

  function Vault(header, dek) {
    this.header = header;
    this.dek = dek;
    this.recs = [];              /* [{seq, obj}] — plaintext в памяти, пока открыто */
    this.byId = new Map();
    this.maxV = 0;
    this.seqCounter = 0;
    this.dirty = false;
    this._seqs = new Set();
  }

  /* ---------- открытие/создание ---------- */

  Vault.create = function (password, keyfileBytes, params) {
    return C.createHeader(password, keyfileBytes, params).then(function (r) {
      return new Vault(r.header, r.dek);
    });
  };

  /* bytes: Uint8Array всего файла.
   * Формат с манифестом (wrap.v=2): тело начинается служебным кадром seq=0
   * (C.sealManifest) и обязано содержать манифест. Старые файлы (wrap.v=1,
   * без манифеста) открываются как раньше и при первом открытии получают
   * новую обёртку DEK (needsUpgrade=true) — UI сохранит их уже с манифестом. */
  Vault.open = function (bytes, password, keyfileBytes) {
    var nl = bytes.indexOf(10); /* '\n' */
    if (nl < 0) return Promise.reject(C.err('BAD_VAULT', 'Нет заголовка'));
    var header;
    try { header = JSON.parse(U.fromUtf8(bytes.subarray(0, nl))); }
    catch (e) { return Promise.reject(C.err('BAD_VAULT', 'Заголовок повреждён')); }
    return C.openHeader(header, password, keyfileBytes).then(function (dek) {
      var v = new Vault(header, dek);
      var wrapV2 = C.isWrapV2(header);
      return v._loadFrames(bytes.subarray(nl + 1), wrapV2).then(function () {
        if (wrapV2) return v;
        /* старый формат без обязательного манифеста — обновляем обёртку DEK
         * (тот же пароль/файл-ключ, KDF-параметры и соль не меняются) */
        return C.upgradeHeader(header, dek, password, keyfileBytes).then(function (nh) {
          v.header = nh;
          v.needsUpgrade = true;
          return v;
        });
      });
    });
  };

  var MAN_HASH_BYTES = 16; /* усечённый SHA-256 в манифесте (как дайджест синхронизации) */

  Vault.prototype._loadFrames = function (bin, requireManifest) {
    var off = 0, frames = [];
    while (off + 4 <= bin.length) {
      var len = (bin[off] << 24 | bin[off + 1] << 16 | bin[off + 2] << 8 | bin[off + 3]) >>> 0;
      off += 4;
      if (len < 24 || off + len > bin.length) throw C.err('CORRUPT', 'Повреждён кадр #' + frames.length);
      var frame = bin.subarray(off, off + len);
      off += len;
      var fseq = (frame[0] << 24 | frame[1] << 16 | frame[2] << 8 | frame[3]) >>> 0;
      frames.push({ seq: fseq, frame: frame });
    }
    if (off !== bin.length) throw C.err('CORRUPT', 'Лишние байты в конце файла');
    /* Первый кадр с seq=0 — служебный манифест; записи всегда имеют seq>=1 */
    var manFrame = null, recFrames = frames;
    if (frames.length && frames[0].seq === 0) {
      manFrame = frames[0].frame;
      recFrames = frames.slice(1);
    } else if (requireManifest) {
      throw C.err('CORRUPT', 'Отсутствует аутентифицированный манифест хранилища');
    }
    this._seqs = new Set();
    this.recs = [];
    for (var i = 0; i < recFrames.length; i++) {
      var sq = recFrames[i].seq;
      if (sq === 0) throw C.err('CORRUPT', 'Служебный кадр манифеста не на своём месте');
      if (this._seqs.has(sq)) throw C.err('CORRUPT', 'Дублирующийся seq ' + sq);
      this._seqs.add(sq);
      if (sq > this.seqCounter) this.seqCounter = sq;
      this.recs.push({ seq: sq, frame: recFrames[i].frame, obj: null });
    }
    /* расшифровка манифеста и всех кадров: ключ импортируется один раз на весь
     * vault (а не на каждый кадр) — заметно быстрее открытие профиля */
    var self = this;
    var manObj = null;
    return C.importAes(this.dek, ['decrypt']).then(function (key) {
      var jobs = [];
      if (manFrame) jobs.push(C.openManifest(key, manFrame).then(function (m) { manObj = m; }));
      self.recs.forEach(function (r) {
        jobs.push(C.openKey(key, r.seq, r.frame).then(function (obj) {
          r.obj = obj; delete r.frame;
        }));
      });
      return Promise.all(jobs);
    }).then(function () {
      if (!manFrame) return;
      return self._verifyManifest(manObj).then(function () {
        self.manifest = manObj;
        self.hasManifest = true;
      });
    }).then(function () {
      self._reindex();
    });
  };

  /* Проверка манифеста: количество записей, порядок кадров, id, seq и хеш
   * канонического содержимого каждой записи. Любое расхождение — CORRUPT. */
  Vault.prototype._verifyManifest = function (m) {
    var self = this;
    if (!m || typeof m !== 'object' || m.v !== 1 || !Array.isArray(m.rec)) {
      return Promise.reject(C.err('CORRUPT', 'Манифест повреждён'));
    }
    if (m.n !== self.recs.length || m.rec.length !== self.recs.length) {
      return Promise.reject(C.err('CORRUPT', 'Число записей не совпадает с манифестом'));
    }
    return Promise.all(self.recs.map(function (r) {
      return U.sha256(U.canonBytes(r.obj)).then(function (h) {
        return U.b64encode(h.subarray(0, MAN_HASH_BYTES));
      });
    })).then(function (hashes) {
      for (var i = 0; i < self.recs.length; i++) {
        var e = m.rec[i], r = self.recs[i];
        if (!Array.isArray(e) || e.length !== 3) throw C.err('CORRUPT', 'Манифест повреждён');
        if (e[0] !== r.obj.id || e[1] !== r.seq || e[2] !== hashes[i]) {
          throw C.err('CORRUPT', 'Запись #' + (i + 1) + ' не совпадает с манифестом (удаление, перестановка или подмена)');
        }
      }
    });
  };

  Vault.prototype._reindex = function () {
    this.byId = new Map();
    this.maxV = 0;
    var i, r;
    for (i = 0; i < this.recs.length; i++) {
      r = this.recs[i];
      this.byId.set(r.obj.id, r);
      if ((r.obj.v || 0) > this.maxV) this.maxV = r.obj.v || 0;
    }
  };

  /* ---------- работа с записями ---------- */

  /* put(obj, deviceId): создать или обновить (bump Lamport-версии) */
  Vault.prototype.put = function (obj, deviceId) {
    if (!obj.id) obj.id = U.id();
    obj.v = ++this.maxV;
    obj.d = deviceId;
    obj.ts = U.now();
    /* флаг del НЕ трогаем: put() используется и для tombstone/восстановления */
    var r = this.byId.get(obj.id);
    if (r) { r.obj = obj; }
    else { r = { seq: 0, obj: obj }; this.recs.push(r); this.byId.set(obj.id, r); }
    this.dirty = true;
    return obj;
  };

  /* Принять запись извне (синхронизация). Версия НЕ bump'ится.
   * force=true — принять при РАВНОЙ версии (разрешение конфликта: победитель
   * имеет ту же версию, но другое содержимое). */
  var REMOTE_TYPES = { note: 1, node: 1, edge: 1, chain: 1, sheet: 1, setting: 1 };
  var REMOTE_MAX_BYTES = 8 * 1024 * 1024;
  function validRemote(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    if (typeof obj.id !== 'string' || !/^[A-Za-z0-9:_~-]{1,120}$/.test(obj.id)) return false;
    if (typeof obj.t !== 'string' || !REMOTE_TYPES[obj.t]) return false;
    var v = obj.v;
    if (typeof v !== 'number' || !isFinite(v) || Math.floor(v) !== v || v < 0 || v > 0x7fffffff) return false;
    if (obj.d != null && (typeof obj.d !== 'string' || obj.d.length > 80)) return false;
    if (obj.ts != null && (typeof obj.ts !== 'number' || !isFinite(obj.ts))) return false;
    try { if (JSON.stringify(obj).length > REMOTE_MAX_BYTES) return false; } catch (e) { return false; }
    return true;
  }
  Vault.validRemote = validRemote;

  Vault.prototype.applyRemote = function (obj, force) {
    if (!validRemote(obj)) return false; /* запрос №18: схема, тип, диапазон v, размер */
    var r = this.byId.get(obj.id);
    if (!r) {
      r = { seq: 0, obj: obj };
      this.recs.push(r);
      this.byId.set(obj.id, r);
      if ((obj.v || 0) > this.maxV) this.maxV = obj.v || 0;
      this.dirty = true;
      return true;
    }
    var lv = r.obj.v || 0, rv = obj.v || 0;
    if (rv > lv || (force && rv === lv)) { r.obj = obj; this.dirty = true; if (rv > this.maxV) this.maxV = rv; return true; }
    return false; /* rv < lv (или равные без force) — оставляем своё */
  };

  Vault.prototype.get = function (id) { var r = this.byId.get(id); return r ? r.obj : null; };
  Vault.prototype.all = function () { return this.recs.map(function (r) { return r.obj; }); };
  Vault.prototype.byType = function (t) {
    return this.recs.filter(function (r) { return r.obj.t === t; }).map(function (r) { return r.obj; });
  };
  Vault.prototype.remove = function (id) { /* физически (только локально, compaction) */
    var r = this.byId.get(id);
    if (!r) return;
    this.recs.splice(this.recs.indexOf(r), 1);
    this.byId.delete(id);
    this.dirty = true;
  };

  /* ---------- сериализация ---------- */

  /* Только кадры (без строки-заголовка) — для файлов, шифруемых существующим
   * DEK (например, локальный файл симулятора). Назначает seq, шифрует, считает
   * статистику; dirty=false. */
  function withLen(payload) {
    var frame = new Uint8Array(4 + payload.length);
    frame[0] = (payload.length >>> 24) & 255;
    frame[1] = (payload.length >>> 16) & 255;
    frame[2] = (payload.length >>> 8) & 255;
    frame[3] = payload.length & 255;
    frame.set(payload, 4);
    return frame;
  }

  Vault.prototype.serializeBody = function () {
    var self = this;
    var parts = new Array(this.recs.length), pts = new Array(this.recs.length);
    var manRecs = new Array(this.recs.length);
    var encBytes = 0, plainBytes = 0;
    var i, r;
    /* seq присваивается стабильно (не меняется между сохранениями);
     * канонический JSON считается один раз на запись */
    for (i = 0; i < this.recs.length; i++) {
      r = this.recs[i];
      if (!r.seq) {
        this.seqCounter++;
        r.seq = this.seqCounter;
        this._seqs.add(r.seq);
      }
      pts[i] = U.canonBytes(r.obj);
      plainBytes += pts[i].length;
      manRecs[i] = [r.obj.id, r.seq, ''];
    }
    var man = { v: 1, n: this.recs.length, rec: manRecs };
    return C.importAes(this.dek, ['encrypt']).then(function (key) {
      var hashJobs = self.recs.map(function (rec, idx) {
        return U.sha256(pts[idx]).then(function (h) {
          manRecs[idx] = [rec.obj.id, rec.seq, U.b64encode(h.subarray(0, MAN_HASH_BYTES))];
        });
      });
      return Promise.all(hashJobs).then(function () {
        var jobs = self.recs.map(function (rec, idx) {
          return C.sealBytes(key, rec.seq, pts[idx]).then(function (payload) {
            var frame = withLen(payload);
            parts[idx] = frame;
            encBytes += frame.length;
          });
        });
        return Promise.all(jobs).then(function () { return C.sealManifest(key, man); });
      });
    }).then(function (manPayload) {
      var manFrame = withLen(manPayload);
      encBytes += manFrame.length;
      self.dirty = false;
      self.lastStats = { plain: plainBytes, enc: encBytes, records: self.recs.length, manifest: manFrame.length };
      return U.concat([manFrame].concat(parts));
    });
  };

  Vault.prototype.serialize = function () {
    var head = U.utf8(JSON.stringify(this.header) + '\n');
    return this.serializeBody().then(function (body) {
      return U.concat([head, body]);
    });
  };

  /* Открыть файл без собственного заголовка (только кадры, DEK известен) */
  Vault.openBody = function (bin, dek) {
    var v = new Vault(null, dek);
    return v._loadFrames(bin, false).then(function () { return v; });
  };

  /* Дайджест для синхронизации: id -> {v, d, h} (h = sha256(canon), 16 байт:
   * 128 бит — усечение до 8 байт было слишком коротким для антиколлизий) */
  var DIGEST_BYTES = 16;
  Vault.prototype.digest = function () {
    var out = [], jobs = [];
    for (var i = 0; i < this.recs.length; i++) {
      (function (r) {
        jobs.push(U.sha256(U.canonBytes(r.obj)).then(function (h) {
          out.push({ id: r.obj.id, v: r.obj.v || 0, d: r.obj.d || '', h: U.b64encode(h.subarray(0, DIGEST_BYTES)) });
        }));
      })(this.recs[i]);
    }
    return Promise.all(jobs).then(function () {
      out.sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
      return out;
    });
  };

  Vault.prototype.hashOf = function (obj) {
    return U.sha256(U.canonBytes(obj)).then(function (h) { return U.b64encode(h.subarray(0, DIGEST_BYTES)); });
  };
  Vault.DIGEST_BYTES = DIGEST_BYTES;

  /* Статистика размеров (для UI: «во сколько обошлось шифрование») */
  Vault.prototype.stats = function () {
    var plain = 0, i;
    for (i = 0; i < this.recs.length; i++) plain += U.canonBytes(this.recs[i].obj).length;
    var enc = this.lastStats ? this.lastStats.enc : (plain + this.recs.length * 36 + 256);
    return { records: this.recs.length, plain: plain, enc: enc, overhead: plain ? (enc - plain) / plain : 0 };
  };

  NC.vault = Vault;
})(typeof globalThis !== 'undefined' ? globalThis : this);
