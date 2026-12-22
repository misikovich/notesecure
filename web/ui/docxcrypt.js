/* NoteClean UI — docxcrypt.js
 *
 * Настоящее шифрование экспортируемого DOCX паролем профиля по
 * ECMA-376 Agile Encryption ([MS-OFFCRYPTO] 2.3.4):
 *   - пакет OOXML (ZIP) шифруется AES-256-CBC по сегментам 4 КБ;
 *   - ключ шифрования случайный, упакован паролем (SHA-512, 100000 итераций);
 *   - целостность — HMAC-SHA512;
 *   - результат — OLE/CFB-контейнер с потоками EncryptionInfo и
 *     EncryptedPackage (как у Word «Зашифровать паролем»).
 *
 * Всё считает WebCrypto (SHA-512, AES-CBC, HMAC). CFB-писатель минимальный, только под
 * этот формат; при файле больше ~7 МБ добавляются DIFAT-сектора (нужны для
 * DOCX с фотографиями).
 */
(function (global) {
  'use strict';
  var NC = global.NC || (global.NC = {});

  var BLK_VERIFIER_INPUT = new Uint8Array([0xFE, 0xA7, 0xD2, 0x76, 0x3B, 0x4B, 0x9E, 0x79]);
  var BLK_VERIFIER_HASH = new Uint8Array([0xD7, 0xAA, 0x0F, 0x6D, 0x30, 0x61, 0x34, 0x4E]);
  var BLK_KEY_VALUE = new Uint8Array([0x14, 0x6E, 0x0B, 0xE7, 0xAB, 0xAC, 0xD0, 0xD6]);
  var BLK_INTEGRITY1 = new Uint8Array([0x5F, 0xB2, 0xAD, 0x01, 0x0C, 0xB9, 0xE1, 0xF6]);
  var BLK_INTEGRITY2 = new Uint8Array([0xA0, 0x67, 0x7F, 0x02, 0xB2, 0x2C, 0x84, 0x33]);

  /* ---------- байтовые утилиты ---------- */
  function cat() {
    var n = 0, i;
    for (i = 0; i < arguments.length; i++) n += arguments[i].length;
    var out = new Uint8Array(n), off = 0;
    for (i = 0; i < arguments.length; i++) { out.set(arguments[i], off); off += arguments[i].length; }
    return out;
  }
  function le32(n) {
    return new Uint8Array([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);
  }
  function le64(n) {
    var b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, BigInt(n), true);
    return b;
  }
  function utf16le(s) {
    var b = new Uint8Array(s.length * 2);
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      b[i * 2] = c & 255; b[i * 2 + 1] = (c >>> 8) & 255;
    }
    return b;
  }
  function utf8(s) {
    if (global.TextEncoder) return new TextEncoder().encode(s);
    var b = []; for (var i = 0; i < s.length; i++) b.push(s.charCodeAt(i) & 255);
    return new Uint8Array(b);
  }
  function rand(n) {
    var b = new Uint8Array(n);
    global.crypto.getRandomValues(b);
    return b;
  }
  function b64(bytes) {
    if (NC.util && NC.util.b64encode) return NC.util.b64encode(bytes);
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    var s = '', CH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    for (var i = 0; i < bytes.length; i += 3) {
      var a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
      s += CH[a >>> 2] + CH[((a & 3) << 4) | ((b || 0) >>> 4)] +
        (i + 1 < bytes.length ? CH[((b & 15) << 2) | ((c || 0) >>> 6)] : '=') +
        (i + 2 < bytes.length ? CH[c & 63] : '=');
    }
    return s;
  }
  function unb64(s) {
    if (NC.util && NC.util.b64decode) return NC.util.b64decode(s);
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(s, 'base64'));
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function concat(a, b) { return cat(a, b); }

  /* ---------- SHA-512 и парольная деривация ---------- */
  function sha512() {
    return global.crypto.subtle.digest('SHA-512', cat.apply(null, arguments))
      .then(function (b) { return new Uint8Array(b); });
  }
  async function spinHash(password, salt, spin) {
    var h = await sha512(salt, utf16le(password));
    var buf = new Uint8Array(68);
    for (var i = 0; i < spin; i++) {
      buf[0] = i & 255; buf[1] = (i >>> 8) & 255; buf[2] = (i >>> 16) & 255; buf[3] = (i >>> 24) & 255;
      buf.set(h, 4);
      h = new Uint8Array(await global.crypto.subtle.digest('SHA-512', buf));
    }
    return h;
  }
  function deriveKey(h, blockKey) {
    return sha512(h, blockKey).then(function (full) { return full.slice(0, 32); });
  }
  function iv16(keySalt, block) {
    return sha512(keySalt, block).then(function (d) { return d.slice(0, 16); });
  }

  /* ---------- AES-CBC без PKCS#7 (WebCrypto всегда добавляет блок) ---------- */
  var keyCache = {};
  function aesKey(raw) {
    var id = b64(raw);
    if (keyCache[id]) return keyCache[id];
    keyCache[id] = global.crypto.subtle.importKey('raw', raw, { name: 'AES-CBC' }, false, ['encrypt', 'decrypt']);
    return keyCache[id];
  }
  function aesCbcRaw(key, iv, data) {
    /* data.length обязан быть кратен 16; WebCrypto добавит ещё один
     * padding-блок — отрезаем его, получая «сырой» CBC как в спецификации. */
    return aesKey(key).then(function (k) {
      return global.crypto.subtle.encrypt({ name: 'AES-CBC', iv: iv }, k, data);
    }).then(function (buf) {
      var out = new Uint8Array(buf);
      return out.slice(0, out.length - 16);
    });
  }
  function hmac512(key, data) {
    return global.crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-512' }, false, ['sign'])
      .then(function (k) { return global.crypto.subtle.sign('HMAC', k, data); })
      .then(function (sig) { return new Uint8Array(sig); });
  }

  /* ---------- шифрование пакета ---------- */
  function encryptPayload(zip, secret, keySalt) {
    var total = zip.length;
    var head = le64(total);
    var jobs = [], i;
    for (i = 0; i * 4096 < total; i++) {
      (function (idx) {
        var seg = zip.slice(idx * 4096, Math.min(total, (idx + 1) * 4096));
        if (seg.length % 16) {
          var p = new Uint8Array(seg.length + (16 - (seg.length % 16)));
          p.set(seg); seg = p;
        }
        jobs.push(iv16(keySalt, le32(idx)).then(function (iv) { return aesCbcRaw(secret, iv, seg); }));
      })(i);
    }
    return Promise.all(jobs).then(function (parts) {
      var out = new Uint8Array(head.length + parts.reduce(function (s, p) { return s + p.length; }, 0));
      out.set(head, 0);
      var off = head.length;
      parts.forEach(function (p) { out.set(p, off); off += p.length; });
      return out;
    });
  }

  function makeIntegrity(pkg, secret, keySalt) {
    var hmacSalt = rand(64);
    return Promise.all([
      iv16(keySalt, BLK_INTEGRITY1).then(function (iv1) { return aesCbcRaw(secret, iv1, hmacSalt); }),
      hmac512(hmacSalt, pkg),
      iv16(keySalt, BLK_INTEGRITY2)
    ]).then(function (r) {
      return aesCbcRaw(secret, r[2], r[1]).then(function (encVal) {
        return { key: r[0], value: encVal };
      });
    });
  }

  function infoXml(o) {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<encryption xmlns="http://schemas.microsoft.com/office/2006/encryption" ' +
      'xmlns:p="http://schemas.microsoft.com/office/2006/keyEncryptor/password" ' +
      'xmlns:c="http://schemas.microsoft.com/office/2006/keyEncryptor/certificate">' +
      '<keyData saltSize="16" blockSize="16" keyBits="256" hashSize="64" ' +
      'cipherAlgorithm="AES" cipherChaining="ChainingModeCBC" hashAlgorithm="SHA512" ' +
      'saltValue="' + b64(o.keySalt) + '"/>' +
      '<dataIntegrity encryptedHmacKey="' + b64(o.hmacKey) + '" ' +
      'encryptedHmacValue="' + b64(o.hmacValue) + '"/>' +
      '<keyEncryptors><keyEncryptor uri="http://schemas.microsoft.com/office/2006/keyEncryptor/password">' +
      '<p:encryptedKey spinCount="' + o.spin + '" saltSize="16" blockSize="16" keyBits="256" hashSize="64" ' +
      'cipherAlgorithm="AES" cipherChaining="ChainingModeCBC" hashAlgorithm="SHA512" ' +
      'saltValue="' + b64(o.pwSalt) + '" ' +
      'encryptedVerifierHashInput="' + b64(o.encVerifierInput) + '" ' +
      'encryptedVerifierHashValue="' + b64(o.encVerifierHash) + '" ' +
      'encryptedKeyValue="' + b64(o.encKey) + '"/>' +
      '</keyEncryptor></keyEncryptors></encryption>';
  }

  /* ---------- OLE/CFB-контейнер ---------- */
  var FREESECT = 0xFFFFFFFF, ENDOFCHAIN = 0xFFFFFFFE, FATSECT = 0xFFFFFFFD;
  var MINI_CUTOFF = 4096, SECTOR = 512;

  /* Служебные потоки DataSpaces — те же байты, что у Word (см. msoffcrypto-tool) */
  var DS_VERSION = unb64('PAAAAE0AaQBjAHIAbwBzAG8AZgB0AC4AQwBvAG4AdABhAGkAbgBlAHIALgBEAGEAdABhAFMAcABhAGMAZQBzAAEAAAABAAAAAQAAAA==');
  var DS_PRIMARY = unb64('WAAAAAEAAABMAAAAewBGAEYAOQBBADMARgAwADMALQA1ADYARQBGAC0ANAA2ADEAMwAtAEIARABEADUALQA1AEEANAAxAEMAMQBEADAANwAyADQANgB9AE4AAABNAGkAYwByAG8AcwBvAGYAdAAuAEMAbwBuAHQAYQBpAG4AZQByAC4ARQBuAGMAcgB5AHAAdABpAG8AbgBUAHIAYQBuAHMAZgBvAHIAbQAAAAEAAAABAAAAAQAAAAAAAAAAAAAAAAAAAAQAAAA=');
  var DS_MAP = unb64('CAAAAAEAAABoAAAAAQAAAAAAAAAgAAAARQBuAGMAcgB5AHAAdABlAGQAUABhAGMAawBhAGcAZQAyAAAAUwB0AHIAbwBuAGcARQBuAGMAcgB5AHAAdABpAG8AbgBEAGEAdABhAFMAcABhAGMAZQAAAA==');
  var DS_STRONG = unb64('CAAAAAEAAAAyAAAAUwB0AHIAbwBuAGcARQBuAGMAcgB5AHAAdABpAG8AbgBUAHIAYQBuAHMAZgBvAHIAbQAAAA==');

  function buildCfb(encryptionInfo, encryptedPackage) {
    function entry(name, type, color, left, right, child, content, start) {
      return {
        name: name, type: type, color: color,
        left: left === undefined ? FREESECT : left,
        right: right === undefined ? FREESECT : right,
        child: child === undefined ? FREESECT : child,
        content: content || new Uint8Array(0),
        start: start || 0
      };
    }
    var dirs = [
      entry('Root Entry', 5, 0, FREESECT, FREESECT, 10, null, 0),
      entry('EncryptedPackage', 2, 0, FREESECT, FREESECT, FREESECT, encryptedPackage, 0),
      entry('\u0006DataSpaces', 1, 0, FREESECT, FREESECT, 4, null, 0),
      entry('Version', 2, 1, FREESECT, FREESECT, FREESECT, DS_VERSION, 0),
      entry('DataSpaceMap', 2, 1, 3, 5, FREESECT, DS_MAP, 0),
      entry('DataSpaceInfo', 1, 1, FREESECT, 7, 6, null, 0),
      entry('StrongEncryptionDataSpace', 2, 1, FREESECT, FREESECT, FREESECT, DS_STRONG, 0),
      entry('TransformInfo', 1, 0, FREESECT, FREESECT, 8, null, 0),
      entry('StrongEncryptionTransform', 1, 1, FREESECT, FREESECT, 9, null, 0),
      entry('\u0006Primary', 2, 1, FREESECT, FREESECT, FREESECT, DS_PRIMARY, 0),
      entry('EncryptionInfo', 2, 1, 2, 1, FREESECT, encryptionInfo, 0)
    ];

    /* маленькие потоки — в mini-stream, EncryptedPackage — в обычные сектора */
    var miniPos = 0, miniChains = [];
    dirs.forEach(function (d) {
      if (d.type !== 2 || !d.content.length) return;
      if (d.content.length >= MINI_CUTOFF) return;
      var n = Math.ceil(d.content.length / 64);
      d.start = miniPos;
      miniChains.push(n);
      miniPos += n;
    });
    var miniDataSectors = Math.ceil(miniPos / 8);
    var numMiniFat = Math.max(1, Math.ceil(miniPos / 128));
    var dirSectors = Math.ceil(dirs.length / 4);
    /* Очень маленький DOCX даёт EncryptedPackage < 4096 байт — тогда он,
     * как и остальные маленькие потоки, живёт в mini-stream (как в msoffcrypto). */
    var pkgLarge = encryptedPackage.length >= MINI_CUTOFF;
    var pkgSectors = pkgLarge ? Math.ceil(encryptedPackage.length / SECTOR) : 0;

    /* сколько секторов нужно под FAT/DIFAT (как в msoffcrypto);
     * свыше 109 секторов FAT (файл ~7 МБ+) — дополнительные DIFAT-сектора,
     * чтобы в DOCX влезали фотографии */
    var contentSectors = numMiniFat + dirSectors + miniDataSectors + pkgSectors;
    var difatSectors = 0, fatSectors = 0, it, a, b;
    for (it = 0; it < 30; it++) {
      a = Math.ceil((difatSectors + fatSectors + contentSectors) / 128);
      b = a <= 109 ? 0 : Math.ceil((a - 109) / 127);
      if (a === fatSectors && b === difatSectors) break;
      fatSectors = a; difatSectors = b;
    }
    if (difatSectors > 0 && fatSectors <= 109) difatSectors = 0;

    var fatPos = difatSectors;
    var miniFatPos = fatPos + fatSectors;
    var dirPos = miniFatPos + numMiniFat;
    var miniDataPos = dirPos + dirSectors;
    var pkgPos = miniDataPos + miniDataSectors;
    var totalSectors = pkgPos + pkgSectors;
    var out = new Uint8Array(SECTOR + totalSectors * SECTOR);

    /* Root Entry хранит mini-stream как обычный поток */
    dirs[0].content = new Uint8Array(miniPos * 64);
    dirs[0].start = miniDataPos;
    if (pkgLarge) dirs[1].start = pkgPos;

    /* заголовок CFB */
    out.set([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1], 0);
    var dv = new DataView(out.buffer);
    dv.setUint16(24, 0x003E, true);       /* minor */
    dv.setUint16(26, 3, true);            /* major (v3, 512-byte sectors) */
    dv.setUint16(28, 0xFFFE, true);       /* byte order */
    dv.setUint16(30, 9, true);            /* sector shift */
    dv.setUint16(32, 6, true);            /* mini sector shift */
    dv.setUint32(40, 0, true);            /* num directory sectors (v3 = 0) */
    dv.setUint32(44, fatSectors, true);
    dv.setUint32(48, dirPos, true);
    dv.setUint32(56, MINI_CUTOFF, true);
    dv.setUint32(60, miniFatPos, true);
    dv.setUint32(64, numMiniFat, true);
    dv.setUint32(68, difatSectors > 0 ? 0 : ENDOFCHAIN, true);   /* первый DIFAT-сектор */
    dv.setUint32(72, difatSectors, true);
    for (it = 0; it < 109; it++) {
      dv.setUint32(76 + it * 4, it < fatSectors ? fatPos + it : FREESECT, true);
    }
    /* DIFAT-сектора (если FAT не влез в 109 ссылок заголовка): по 127 ссылок
     * на сектор FAT + ссылка на следующий DIFAT-сектор */
    for (var ds = 0; ds < difatSectors; ds++) {
      var dOff = SECTOR + ds * SECTOR;
      for (var dk = 0; dk < 127; dk++) {
        var fIdx = 109 + ds * 127 + dk;
        dv.setUint32(dOff + dk * 4, fIdx < fatSectors ? fatPos + fIdx : FREESECT, true);
      }
      dv.setUint32(dOff + 127 * 4, ds + 1 < difatSectors ? ds + 1 : ENDOFCHAIN, true);
    }

    /* FAT */
    var fat = new Uint32Array(fatSectors * 128); fat.fill(FREESECT);
    for (it = 0; it < fatSectors; it++) fat[fatPos + it] = FATSECT;
    for (it = 0; it < difatSectors; it++) fat[it] = FATSECT;
    var fi = fatPos + fatSectors;
    function fatChain(count) {
      for (var j = 0; j < count; j++) {
        fat[fi] = (j === count - 1) ? ENDOFCHAIN : fi + 1;
        fi++;
      }
    }
    fatChain(numMiniFat); fatChain(dirSectors); fatChain(miniDataSectors); fatChain(pkgSectors);
    new Uint8Array(out.buffer, SECTOR + fatPos * SECTOR, fatSectors * SECTOR)
      .set(new Uint8Array(fat.buffer));

    /* MiniFAT */
    var mf = new Uint32Array(numMiniFat * 128); mf.fill(FREESECT);
    var mi = 0;
    miniChains.forEach(function (n) {
      for (var j = 0; j < n; j++) {
        mf[mi] = (j === n - 1) ? ENDOFCHAIN : mi + 1;
        mi++;
      }
    });
    new Uint8Array(out.buffer, SECTOR + miniFatPos * SECTOR, numMiniFat * SECTOR)
      .set(new Uint8Array(mf.buffer));

    /* каталог */
    var now = BigInt(Date.now()) * 10000n + 116444736000000000n;
    var dirOff = SECTOR + dirPos * SECTOR;
    dirs.forEach(function (d, idx) {
      var off = dirOff + idx * 128;
      var nameBytes = utf16le(d.name);
      out.set(nameBytes, off);
      dv.setUint16(off + 64, nameBytes.length + 2, true);
      dv.setUint8(off + 66, d.type);
      dv.setUint8(off + 67, d.color);
      dv.setUint32(off + 68, d.left, true);
      dv.setUint32(off + 72, d.right, true);
      dv.setUint32(off + 76, d.child, true);
      /* CLSID = 0, state bits = 0 */
      dv.setBigUint64(off + 100, now, true);
      dv.setBigUint64(off + 108, now, true);
      dv.setUint32(off + 116, d.start, true);
      dv.setBigUint64(off + 120, BigInt(d.content.length), true);
    });

    /* содержимое потоков */
    dirs.forEach(function (d) {
      if (d.type !== 2 || !d.content.length) return;
      var off = d.content.length < MINI_CUTOFF
        ? SECTOR + miniDataPos * SECTOR + d.start * 64
        : SECTOR + pkgPos * SECTOR;
      out.set(d.content, off);
    });
    return out;
  }

  /* ---------- публичный API ---------- */
  async function encrypt(zipBytes, password, opts) {
    if (!global.crypto || !global.crypto.subtle) return Promise.reject(new Error('WebCrypto недоступен'));
    var zip = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes);
    var spin = (opts && opts.spin) || 100000;
    var pwSalt = rand(16);
    var keySalt = rand(16);
    var verifier = rand(16);
    var secret = rand(32);

    var h = await spinHash(String(password), pwSalt, spin);
    var key1 = await deriveKey(h, BLK_VERIFIER_INPUT);
    var key2 = await deriveKey(h, BLK_VERIFIER_HASH);
    var key3 = await deriveKey(h, BLK_KEY_VALUE);
    var verifierHash = await sha512(verifier);

    return Promise.all([
      aesCbcRaw(key1, pwSalt, verifier),
      aesCbcRaw(key2, pwSalt, verifierHash),
      aesCbcRaw(key3, pwSalt, secret)
    ]).then(function (enc) {
      return encryptPayload(zip, secret, keySalt).then(function (pkg) {
        return makeIntegrity(pkg, secret, keySalt).then(function (intg) {
          var xml = infoXml({
            keySalt: keySalt, hmacKey: intg.key, hmacValue: intg.value,
            spin: spin, pwSalt: pwSalt,
            encVerifierInput: enc[0], encVerifierHash: enc[1], encKey: enc[2]
          });
          var infoBody = utf8(xml);
          var info = new Uint8Array(8 + infoBody.length);
          info.set([4, 0, 4, 0, 0x40, 0, 0, 0], 0);
          info.set(infoBody, 8);
          return buildCfb(info, pkg);
        });
      });
    });
  }

  NC.docxCrypt = encrypt;
  NC.docxCrypt._sha512 = sha512;
  NC.docxCrypt._spinHash = spinHash;
  NC.docxCrypt._buildCfb = buildCfb;
  if (typeof module !== 'undefined' && module.exports) module.exports = encrypt;
})(typeof globalThis !== 'undefined' ? globalThis : this);
