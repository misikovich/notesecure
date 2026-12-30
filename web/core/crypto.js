/* NoteClean core — crypto.js
 *
 * Авторы: Zентриzт, misikovich · СЕРКЕТНЫЙ ДИПСИК API
 * Иерархия ключей:
 *   пароль (+ опционально файл-ключ)
 *     --Argon2id/PBKDF2(salt)-->  KEK (32B)
 *     --AES-256-GCM(wrap)------>  DEK  (32B, случайный)   <- заголовок хранилища
 *   DEK --AES-256-GCM(nonce, AAD=seq)--> каждая запись хранилища
 *
 * Накладные расходы на запись: 4 (len) + 4 (seq) + 12 (nonce) + 16 (tag) = 36 байт.
 * Типичная заметка в 1–10 КБ → менее 1–4% . НЕ 3x.
 *
 * Идентичность устройства (для синхронизации):
 *   ECDSA P-256  — аутентификация (подпись транскрипта handshake)
 *   ECDH   P-256 — эфемерное согласование ключа сессии (FS)
 *   HKDF-SHA256  — ключ сессии + SAS-код подтверждения.
 *
 * Все примитивы — WebCrypto (нет своих реализаций крипто). */
(function (global) {
  'use strict';
  var NC = global.NC;
  var U = NC.util;
  var KDF = NC.kdf;
  var C = (NC.crypto = {});

  var subtle = global.crypto.subtle;
  var AAD_WRAP = U.utf8('NC.wrap.v1');
  var AAD_WRAP2 = U.utf8('NC.wrap.v2'); /* v2: обёртка DEK для формата с манифестом */
  var AAD_REC = U.utf8('NC.rec.v1');
  var AAD_SYNC = U.utf8('NC.sync.v1');
  var AAD_MAN = U.utf8('NC.man.v1');     /* аутентифицированный манифест файла */

  function err(code, msg) {
    var e = new Error(msg || code);
    e.code = code;
    return e;
  }
  C.err = err;

  /* ================= Заголовок хранилища ================= */

  /* create(password, keyfileBytes|null, params?) -> {header, dek}
   * params не передан → KDF.createParams(): Argon2id, если WASM реально
   * работает в этой среде, иначе PBKDF2-SHA512 (записывается в заголовок).
   * Если Argon2 неожиданно упал уже при derivation — повторяем с PBKDF2. */
  C.createHeader = function (password, keyfileBytes, params) {
    var explicit = !!params;
    var paramsP = explicit ? Promise.resolve(params) : KDF.createParams();
    var chosen = null;
    return paramsP.then(function (p) {
      chosen = p;
      var salt = KDF.newSalt();
      var material = makeMaterial(password, keyfileBytes);
      return KDF.derive(material, salt, chosen).catch(function (e) {
        if (explicit || chosen.alg !== 'argon2id') { U.zero(material); throw e; }
        /* Argon2 подвёл в момент создания — тихо переходим на PBKDF2 */
        chosen = KDF.fallbackParams();
        return KDF.derive(material, salt, chosen);
      }).then(function (kek) {
        var dek = U.randomBytes(32);
        return wrapDek(kek, dek, true).then(function (wrap) {
          U.zero(material); U.zero(kek);
          return {
            header: {
              fmt: 'NoteCleanVault', v: 1, created: U.now(),
              kdf: KDF.headerParams(chosen, salt),
              wrap: wrap,
              kf: keyfileBytes && keyfileBytes.length ? 1 : 0
            },
            dek: dek
          };
        });
      });
    });
  };

  /* open(header, password, keyfileBytes|null) -> Promise<dek> ; при неверном
   * пароле/файле — rejected с code='BAD_PASSWORD' (GCM-tag не сошёлся). */
  C.openHeader = function (header, password, keyfileBytes) {
    if (!header || header.fmt !== 'NoteCleanVault') {
      return Promise.reject(err('BAD_VAULT', 'Не файл хранилища NoteClean'));
    }
    var params = KDF.fromHeaderParams(header.kdf);
    var salt = U.b64decode(header.kdf.salt);
    var material = makeMaterial(password, keyfileBytes);
    return KDF.derive(material, salt, params).then(function (kek) {
      U.zero(material);
      return unwrapDek(kek, header.wrap).then(function (dek) {
        U.zero(kek);
        return dek;
      }).catch(function (e) {
        U.zero(kek);
        if (e.code === 'BAD_PASSWORD') throw e;
        throw err('BAD_PASSWORD', 'Неверный пароль или файл-ключ');
      });
    });
  };

  /* rewrap: смена пароля/файла-ключа без перезаписи данных */
  C.rewrap = function (header, dek, oldPassword, oldKeyfile, newPassword, newKeyfile, params) {
    return C.openHeader(header, oldPassword, oldKeyfile).then(function (oldDek) {
      if (!U.equal(oldDek, dek)) throw err('BAD_PASSWORD', 'Старый пароль не подходит');
      var explicit = !!params;
      var paramsP = explicit ? Promise.resolve(params) : KDF.createParams();
      var chosen = null;
      return paramsP.then(function (p) {
        chosen = p;
        var salt = KDF.newSalt();
        var material = makeMaterial(newPassword, newKeyfile);
        return KDF.derive(material, salt, chosen).catch(function (e) {
          if (explicit || chosen.alg !== 'argon2id') { U.zero(material); throw e; }
          chosen = KDF.fallbackParams();
          return KDF.derive(material, salt, chosen);
        }).then(function (kek) {
          U.zero(material);
          return wrapDek(kek, dek, true).then(function (wrap) {
            U.zero(kek);
            return {
              fmt: 'NoteCleanVault', v: 1, created: header.created || U.now(),
              kdf: KDF.headerParams(chosen, salt),
              wrap: wrap,
              kf: newKeyfile && newKeyfile.length ? 1 : 0
            };
          });
        });
      });
    });
  };

  /* upgradeHeader(header, dek, password, keyfileBytes): обновить старый
   * (v1, без манифеста) заголовок до v2 — та же обёртка DEK, но с AAD
   * "NC.wrap.v2", который требует наличия аутентифицированного манифеста.
   * Используется один раз при открытии старых хранилищ; KDF-параметры и
   * соль сохраняются (KEK выводится из введённого пароля/файла-ключа). */
  C.upgradeHeader = function (header, dek, password, keyfileBytes) {
    var params = KDF.fromHeaderParams(header.kdf);
    var salt = U.b64decode(header.kdf.salt);
    var material = makeMaterial(password, keyfileBytes);
    return KDF.derive(material, salt, params).then(function (kek) {
      U.zero(material);
      return wrapDek(kek, dek, true).then(function (wrap) {
        U.zero(kek);
        return {
          fmt: 'NoteCleanVault', v: 1, created: header.created || U.now(),
          kdf: header.kdf, wrap: wrap, kf: header.kf ? 1 : 0
        };
      });
    });
  };
  C.isWrapV2 = function (header) { return !!(header && header.wrap && header.wrap.v === 2); };

  function makeMaterial(password, keyfileBytes) {
    var pw = typeof password === 'string' ? U.utf8(password) : password;
    if (!keyfileBytes || !keyfileBytes.length) return pw;
    return U.concat([pw, new Uint8Array([0x1f]), keyfileBytes]);
  }

  function wrapDek(kek, dek, v2) {
    var iv = U.randomBytes(12);
    return subtle.importKey('raw', kek, 'AES-GCM', false, ['encrypt'])
      .then(function (key) {
        return subtle.encrypt(
          { name: 'AES-GCM', iv: iv, additionalData: v2 ? AAD_WRAP2 : AAD_WRAP, tagLength: 128 },
          key, dek
        );
      })
      .then(function (ct) {
        return { alg: 'A256GCM', v: v2 ? 2 : 1, n: U.b64encode(iv), ct: U.b64encode(new Uint8Array(ct)) };
      });
  }

  function unwrapDek(kek, wrap) {
    if (!wrap || wrap.alg !== 'A256GCM') return Promise.reject(err('BAD_VAULT', 'Неподдерживаемый wrap'));
    var wv = wrap.v;
    if (wv !== undefined && wv !== 1 && wv !== 2) return Promise.reject(err('BAD_VAULT', 'Неподдерживаемая версия wrap'));
    return subtle.importKey('raw', kek, 'AES-GCM', false, ['decrypt'])
      .then(function (key) {
        return subtle.decrypt(
          { name: 'AES-GCM', iv: U.b64decode(wrap.n), additionalData: wv === 2 ? AAD_WRAP2 : AAD_WRAP, tagLength: 128 },
          key, U.b64decode(wrap.ct)
        );
      })
      .then(function (pt) { return new Uint8Array(pt); })
      .catch(function (e) {
        if (e.code === 'BAD_PASSWORD') throw e;
        throw err('BAD_PASSWORD', 'Неверный пароль или файл-ключ');
      });
  }

  /* ================= Записи хранилища =================
   * Кадр: [seq u32BE][nonce 12B][ciphertext || tag16]
   * AAD = "NC.rec.v1" || seq  — перемешивание/подмена кадров ломает расшифровку.
   *
   * Ключ DEK импортируется один раз (importAes) и переиспользуется для
   * всех записей: vault открывает/сохраняет сотни кадров, и отдельный
   * subtle.importKey на каждый кадр был лишней нагрузкой (особенно в
   * WebView на Android). C.seal/C.open оставлены совместимыми. */

  C.importAes = function (dek, usages) {
    return subtle.importKey('raw', dek, 'AES-GCM', false, usages || ['encrypt', 'decrypt']);
  };

  C.sealBytes = function (key, seq, pt) {
    var iv = U.randomBytes(12);
    var aad = U.concat([AAD_REC, u32(seq)]);
    return subtle.encrypt({ name: 'AES-GCM', iv: iv, additionalData: aad, tagLength: 128 }, key, pt)
      .then(function (ct) {
        return U.concat([u32(seq), iv, new Uint8Array(ct)]);
      });
  };

  C.sealKey = function (key, seq, obj) {
    return C.sealBytes(key, seq, U.canonBytes(obj));
  };

  C.seal = function (dek, seq, obj) {
    return C.importAes(dek, ['encrypt']).then(function (key) {
      return C.sealKey(key, seq, obj);
    });
  };

  /* openKey(key, expectedSeq, frame) -> Promise<object> */
  C.openKey = function (key, expectedSeq, frame) {
    if (frame.length < 4 + 12 + 16) return Promise.reject(err('CORRUPT', 'Кадр слишком короткий'));
    var seq = (frame[0] << 24 | frame[1] << 16 | frame[2] << 8 | frame[3]) >>> 0;
    if (seq !== expectedSeq) return Promise.reject(err('CORRUPT', 'Нарушён порядок кадров'));
    var iv = frame.subarray(4, 16);
    var ct = frame.subarray(16);
    var aad = U.concat([AAD_REC, u32(seq)]);
    return subtle.decrypt({ name: 'AES-GCM', iv: iv, additionalData: aad, tagLength: 128 }, key, ct)
      .then(function (pt) {
        return JSON.parse(U.fromUtf8(pt));
      });
  };

  /* open(dek, expectedSeq, frame) -> Promise<object> */
  C.open = function (dek, expectedSeq, frame) {
    if (frame.length < 4 + 12 + 16) return Promise.reject(err('CORRUPT', 'Кадр слишком короткий'));
    var seq = (frame[0] << 24 | frame[1] << 16 | frame[2] << 8 | frame[3]) >>> 0;
    if (seq !== expectedSeq) return Promise.reject(err('CORRUPT', 'Нарушён порядок кадров'));
    return C.importAes(dek, ['decrypt']).then(function (key) {
      return C.openKey(key, expectedSeq, frame);
    });
  };

  /* Локальный файл (identity + trusted devices) — тот же формат, seq=0 */
  C.sealLocal = function (dek, obj) { return C.seal(dek, 0, obj); };
  C.openLocal = function (dek, bytes) { return C.open(dek, 0, bytes); };

  /* ================= Манифест файла хранилища =================
   * Служебный кадр с seq=0 в начале тела vault.nce: [seq=0][nonce][ct||tag],
   * AAD = "NC.man.v1" (отличается от записей "NC.rec.v1" || seq). Внутри —
   * канонический JSON {v:1, n:<число записей>, rec:[[id, seq, h], ...]} в
   * порядке кадров файла, где h = base64(sha256(canon(record))[0..16]).
   * Шифруется тем же DEK; при открытии проверяется, что число записей, их
   * id, seq и хеши совпадают с файлом — удаление, перестановка или подмена
   * записи ломают проверку. Формат с манифестом помечается wrap.v=2
   * (AAD "NC.wrap.v2"): удалить манифест или подменить обёртку DEK, не зная
   * пароля/файл-ключа, нельзя. */
  C.sealManifest = function (key, obj) {
    var iv = U.randomBytes(12);
    return subtle.encrypt({ name: 'AES-GCM', iv: iv, additionalData: AAD_MAN, tagLength: 128 }, key, U.canonBytes(obj))
      .then(function (ct) {
        return U.concat([u32(0), iv, new Uint8Array(ct)]);
      });
  };

  C.openManifest = function (key, frame) {
    if (frame.length < 4 + 12 + 16) return Promise.reject(err('CORRUPT', 'Манифест слишком короткий'));
    var seq = (frame[0] << 24 | frame[1] << 16 | frame[2] << 8 | frame[3]) >>> 0;
    if (seq !== 0) return Promise.reject(err('CORRUPT', 'Повреждён служебный кадр манифеста'));
    var iv = frame.subarray(4, 16);
    var ct = frame.subarray(16);
    return subtle.decrypt({ name: 'AES-GCM', iv: iv, additionalData: AAD_MAN, tagLength: 128 }, key, ct)
      .then(function (pt) { return JSON.parse(U.fromUtf8(pt)); },
        function () { throw err('CORRUPT', 'Манифест хранилища не прошёл проверку подлинности'); });
  };

  /* ================= Шифрованный экспорт данных (.ncdata) =================
   * Файл .ncdata v2 — JSON-конверт:
   *   { app:'NoteClean', kind:'dataxfer', v:2, enc:'A256GCM',
   *     kdf:{alg, salt, dkLen, ...}, iv:<b64 12B>, ct:<b64> }
   * Ключ = KDF(пароль файла), параметры KDF — те же, что в заголовке
   * хранилища (Argon2id с фолбэком на PBKDF2-SHA512). Полезная нагрузка —
   * UTF-8 JSON из Store.exportData (без изменений формата), AES-256-GCM с
   * AAD "NC.dataxfer.v1" — отделяет шифротекст от хранилища и sync.
   * Старые незашифрованные .ncdata (v:1) импортируются как раньше. */
  var AAD_DX = U.utf8('NC.dataxfer.v1');

  C.isEncDataxfer = function (obj) {
    return !!(obj && typeof obj === 'object' && !Array.isArray(obj) &&
      obj.app === 'NoteClean' && obj.kind === 'dataxfer' && obj.v === 2 && obj.enc === 'A256GCM');
  };

  C.sealDataxfer = function (payload, password, params) {
    if (typeof password !== 'string' || !password) {
      return Promise.reject(err('BAD_PASSWORD', 'Пустой пароль файла'));
    }
    var explicit = !!params;
    var paramsP = explicit ? Promise.resolve(params) : KDF.createParams();
    var chosen = null;
    return paramsP.then(function (p) {
      chosen = p;
      var salt = KDF.newSalt();
      var material = U.utf8(password);
      return KDF.derive(material, salt, chosen).catch(function (e) {
        if (explicit || chosen.alg !== 'argon2id') { U.zero(material); throw e; }
        /* Argon2 не сработал в момент шифрования — как и в createHeader,
         * тихо переходим на PBKDF2 и записываем это в заголовок файла */
        chosen = KDF.fallbackParams();
        return KDF.derive(material, salt, chosen);
      }).then(function (kek) {
        var iv = U.randomBytes(12);
        return subtle.importKey('raw', kek, 'AES-GCM', false, ['encrypt']).then(function (key) {
          return subtle.encrypt(
            { name: 'AES-GCM', iv: iv, additionalData: AAD_DX, tagLength: 128 },
            key, U.utf8(JSON.stringify(payload))
          );
        }).then(function (ct) {
          U.zero(material); U.zero(kek);
          return {
            app: 'NoteClean', kind: 'dataxfer', v: 2, enc: 'A256GCM',
            kdf: KDF.headerParams(chosen, salt),
            iv: U.b64encode(iv),
            ct: U.b64encode(new Uint8Array(ct))
          };
        });
      });
    });
  };

  /* openDataxfer(envelope, password) -> Promise<payload>.
   * Неверный пароль/подмена шифротекста → code='BAD_PASSWORD';
   * битый конверт/заголовок → code='CORRUPT'. */
  C.openDataxfer = function (env, password) {
    if (!C.isEncDataxfer(env)) {
      return Promise.reject(err('CORRUPT', 'Не файл .ncdata NoteClean'));
    }
    if (typeof password !== 'string' || !password) {
      return Promise.reject(err('BAD_PASSWORD', 'Введите пароль файла'));
    }
    var params, salt, iv, ct;
    try {
      if (!env.kdf || typeof env.kdf !== 'object') throw new Error('kdf');
      params = KDF.fromHeaderParams(env.kdf);
      if (!params.alg || (params.alg !== 'argon2id' && params.alg !== 'pbkdf2-sha512')) throw new Error('kdf');
      salt = U.b64decode(env.kdf.salt);
      iv = U.b64decode(env.iv);
      ct = U.b64decode(env.ct);
    } catch (e) {
      return Promise.reject(err('CORRUPT', 'Повреждён заголовок файла .ncdata'));
    }
    if (!salt || salt.length < 8 || !iv || iv.length !== 12 || !ct || ct.length < 16) {
      return Promise.reject(err('CORRUPT', 'Повреждён файл .ncdata'));
    }
    var material = U.utf8(password);
    return KDF.derive(material, salt, params).then(function (kek) {
      U.zero(material);
      return subtle.importKey('raw', kek, 'AES-GCM', false, ['decrypt']).then(function (key) {
        return subtle.decrypt({ name: 'AES-GCM', iv: iv, additionalData: AAD_DX, tagLength: 128 }, key, ct);
      }).then(function (pt) {
        U.zero(kek);
        return JSON.parse(U.fromUtf8(pt));
      }, function () {
        U.zero(kek);
        throw err('BAD_PASSWORD', 'Неверный пароль файла .ncdata');
      });
    }, function (e) {
      U.zero(material);
      throw e;
    });
  };

  /* ================= Идентичность устройства ================= */

  C.genIdentity = function () {
    return Promise.all([
      subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']),
      subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits'])
    ]).then(function (pair) {
      var sign = pair[0], ecdh = pair[1];
      return Promise.all([
        subtle.exportKey('spki', sign.publicKey),
        subtle.exportKey('pkcs8', sign.privateKey),
        subtle.exportKey('spki', ecdh.publicKey),
        subtle.exportKey('pkcs8', ecdh.privateKey)
      ]).then(function (ex) {
        var signPub = new Uint8Array(ex[0]);
        return {
          id: U.b64encode(signPub),          /* стабильный id устройства = его ECDSA pub */
          signPub: signPub,
          signPrivBytes: new Uint8Array(ex[1]),
          ecdhPub: new Uint8Array(ex[2]),
          ecdhPrivBytes: new Uint8Array(ex[3])
        };
      });
    });
  };

  C.exportIdentity = function (ident) {
    return {
      v: 1, id: ident.id,
      signPub: U.b64encode(ident.signPub), signPriv: U.b64encode(ident.signPrivBytes),
      ecdhPub: U.b64encode(ident.ecdhPub), ecdhPriv: U.b64encode(ident.ecdhPrivBytes)
    };
  };

  C.importIdentity = function (obj) {
    if (!obj || obj.v !== 1) throw err('BAD_LOCAL', 'Формат локального файла не поддерживается');
    return {
      id: obj.id,
      signPub: U.b64decode(obj.signPub),
      signPrivBytes: U.b64decode(obj.signPriv),
      ecdhPub: U.b64decode(obj.ecdhPub),
      ecdhPrivBytes: U.b64decode(obj.ecdhPriv)
    };
  };

  var _identKeys = new WeakMap();
  function identKeys(ident) {
    var k = _identKeys.get(ident);
    if (k) return Promise.resolve(k);
    return Promise.all([
      subtle.importKey('pkcs8', ident.signPrivBytes, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']),
      subtle.importKey('pkcs8', ident.ecdhPrivBytes, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
    ]).then(function (keys) {
      var v = { sign: keys[0], ecdh: keys[1] };
      _identKeys.set(ident, v);
      return v;
    });
  }

  C.sign = function (ident, bytes) {
    return identKeys(ident).then(function (k) {
      return subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k.sign, bytes);
    }).then(function (sig) { return new Uint8Array(sig); });
  };

  C.verify = function (signPubSpki, sigBytes, bytes) {
    return subtle.importKey('spki', signPubSpki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
      .then(function (key) {
        return subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, sigBytes, bytes);
      })
      .catch(function () { return false; });
  };

  /* Эфемерный ECDH: priv (pkcs8 bytes) + peer pub (spki bytes) -> shared */
  C.ecdh = function (privPkcs8, peerPubSpki) {
    return Promise.all([
      subtle.importKey('pkcs8', privPkcs8, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']),
      subtle.importKey('spki', peerPubSpki, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
    ]).then(function (keys) {
      return subtle.deriveBits({ name: 'ECDH', public: keys[1] }, keys[0], 256);
    }).then(function (buf) { return new Uint8Array(buf); });
  };

  C.genEphKey = function () {
    return subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
      .then(function (pair) {
        return Promise.all([
          subtle.exportKey('spki', pair.publicKey),
          subtle.exportKey('pkcs8', pair.privateKey)
        ]).then(function (ex) {
          return { pub: new Uint8Array(ex[0]), priv: new Uint8Array(ex[1]) };
        });
      });
  };

  C.hkdf = function (ikm, salt, info, len) {
    return subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
      .then(function (key) {
        return subtle.deriveBits(
          { name: 'HKDF', hash: 'SHA-256', salt: salt, info: U.utf8(info) }, key, len * 8
        );
      })
      .then(function (buf) { return new Uint8Array(buf); });
  };

  /* ================= Шифрование сообщений сессии ================= */

  /* nonce = [dir][0 0 0][counter u32 BE][0 0 0 0]
   * dir разводит направления сессии: одна и та же пара (ключ, счётчик) у A→B
   * и B→A больше не даёт одинаковый nonce (повтор nonce в AES-GCM). */
  function nonceFor(counter, dir) {
    var n = new Uint8Array(12);
    n[0] = (dir || 0) & 255;
    n[4] = (counter >>> 24) & 255; n[5] = (counter >>> 16) & 255;
    n[6] = (counter >>> 8) & 255; n[7] = counter & 255;
    return n;
  }

  C.sealMsg = function (key, counter, bytes, dir) {
    return subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']).then(function (k) {
      return subtle.encrypt({ name: 'AES-GCM', iv: nonceFor(counter, dir), additionalData: AAD_SYNC, tagLength: 128 }, k, bytes);
    }).then(function (ct) { return new Uint8Array(ct); });
  };

  C.openMsg = function (key, counter, ct, dir) {
    return subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']).then(function (k) {
      return subtle.decrypt({ name: 'AES-GCM', iv: nonceFor(counter, dir), additionalData: AAD_SYNC, tagLength: 128 }, k, ct);
    }).then(function (pt) { return new Uint8Array(pt); });
  };

  /* ================= SAS-код (сравнение на двух экранах) ================= */
  var B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  C.sas = function (sessionKey, transcript) {
    return U.sha256(U.concat([U.utf8('NC-SAS-v1'), sessionKey, transcript])).then(function (h) {
      var s = '', i;
      for (i = 0; i < 8; i++) s += B32[h[i] & 31];
      return s.slice(0, 4) + '-' + s.slice(4);
    });
  };

  /* ================= Вспомогательное ================= */
  function u32(n) {
    return new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  }
  C.u32 = u32;

  U.zero = function (arr) { if (arr && arr.fill) arr.fill(0); };
})(typeof globalThis !== 'undefined' ? globalThis : this);
