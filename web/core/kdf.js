/* NoteClean core — kdf.js
 * Функция вывода ключа из пароля.
 * Приоритет: Argon2id (WASM, argon2-browser) — memory-hard.
 * Fallback: PBKDF2-HMAC-SHA512 (WebCrypto) — везде доступен.
 * Какой KDF использовался — пишется в незашифрованный заголовок хранилища,
 * поэтому старые хранилища всегда открываются.
 *
 * НАДЁЖНОСТЬ: параметры Argon2id m=64 MiB, t=3, p=1 (OWASP-рекомендации
 * для password hashing) либо PBKDF2-SHA512 600k итераций. */
(function (global) {
  'use strict';
  var NC = global.NC;
  var U = NC.util;
  var KDF = (NC.kdf = {});

  var ARGON2 = { alg: 'argon2id', m: 65536 /* KiB = 64 MiB */, t: 3, p: 1, dkLen: 32 };
  var PBKDF2 = { alg: 'pbkdf2-sha512', it: 600000, dkLen: 32 };

  KDF.defaultParams = function () {
    if (global.argon2 && typeof global.argon2.hash === 'function') {
      return Object.assign({}, ARGON2);
    }
    return Object.assign({}, PBKDF2);
  };

  /* Явный фолбэк-набор (PBKDF2) — используется при сбое Argon2 */
  KDF.fallbackParams = function () { return Object.assign({}, PBKDF2); };

  /* probeArgon2(): Promise<bool> — реально ли WASM Argon2 работает в этой
   * среде (CSP без 'wasm-unsafe-eval', отсутствие WebAssembly и т.п.).
   * Результат кэшируется. Нужен для ВЫБОРА параметров при создании:
   * если Argon2 не работает — сразу кладём в заголовок PBKDF2. */
  KDF._probe = null;
  KDF.probeArgon2 = function () {
    if (KDF._probe) return KDF._probe;
    if (!global.argon2 || typeof global.argon2.hash !== 'function') {
      KDF._probe = Promise.resolve(false);
      return KDF._probe;
    }
    KDF._probe = Promise.resolve().then(function () {
      return global.argon2.hash({
        pass: U.utf8('probe'),
        salt: new Uint8Array([7, 7, 7, 7, 7, 7, 7, 7]),
        time: 1, mem: 1024, hashLen: 4, parallelism: 1, type: 2
      });
    }).then(function () { return true; }, function () { return false; });
    return KDF._probe;
  };

  /* createParams(): Promise<params> — лучший доступный набор (Argon2id, если
   * он реально работает, иначе PBKDF2-SHA512). Вызывать при СОЗДАНИИ/смене
   * пароля; при ОТКРЫТИИ параметры берутся из заголовка без фолбэка. */
  KDF.createParams = function () {
    return KDF.probeArgon2().then(function (ok) {
      return Object.assign({}, ok ? ARGON2 : PBKDF2);
    });
  };

  KDF.kind = function (params) { return params && params.alg === 'argon2id' ? 'argon2id' : 'pbkdf2-sha512'; };

  /* derive(material: Uint8Array, salt: Uint8Array, params) -> Promise<Uint8Array(32)>
   * material = пароль (UTF-8) || keyfile-байты (если есть). */
  KDF.derive = function (material, salt, params) {
    params = params || KDF.defaultParams();
    if (params.alg === 'argon2id' && global.argon2 && typeof global.argon2.hash === 'function') {
      return KDF._argon2(material, salt, params);
    }
    return KDF._pbkdf2(material, salt, params);
  };

  KDF._argon2 = function (material, salt, params) {
    /* argon2-browser принимает pass/salt строками или Uint8Array;
     * Uint8Array проходит без искажений (encodeUtf8 возвращает как есть).
     * Promise.resolve().then — чтобы синхронный throw (ошибка компиляции WASM
     * при жёстком CSP) превратился в rejected promise, а не ронял вызов. */
    return Promise.resolve().then(function () {
      return global.argon2.hash({
        pass: material,
        salt: salt,
        time: params.t || 3,
        mem: params.m || 65536,
        hashLen: params.dkLen || 32,
        parallelism: params.p || 1,
        type: 2 /* Argon2id */
      });
    }).then(function (r) {
      return r.hash instanceof Uint8Array ? r.hash : new Uint8Array(r.hash);
    });
  };

  KDF._pbkdf2 = function (material, salt, params) {
    var subtle = global.crypto.subtle;
    return subtle.importKey('raw', material, 'PBKDF2', false, ['deriveBits'])
      .then(function (key) {
        return subtle.deriveBits(
          { name: 'PBKDF2', hash: 'SHA-512', salt: salt, iterations: params.it || 600000 },
          key,
          (params.dkLen || 32) * 8
        );
      })
      .then(function (buf) { return new Uint8Array(buf); });
  };

  /* Смена/генерация соли */
  KDF.newSalt = function () { return U.randomBytes(16); };

  /* Нормализация заголовка KDF (для сериализации в header) */
  KDF.headerParams = function (params, salt) {
    var h = { alg: params.alg, salt: U.b64encode(salt), dkLen: params.dkLen || 32 };
    if (params.alg === 'argon2id') { h.m = params.m; h.t = params.t; h.p = params.p; }
    else { h.it = params.it; }
    return h;
  };
  KDF.fromHeaderParams = function (h) {
    var p = { alg: h.alg, dkLen: h.dkLen || 32 };
    if (h.alg === 'argon2id') { p.m = h.m; p.t = h.t; p.p = h.p; }
    else { p.it = h.it || 600000; }
    return p;
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
