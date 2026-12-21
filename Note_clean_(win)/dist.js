/* NoteClean - dist.js: раскладка артефактов сборки.
 *
 * Авторы: Zентриzт, misikovich · СЕРКЕТНЫЙ ДИПСИК API
 * Запускается после `electron-builder` (target: dir):
 *   1) dist\win-unpacked\    → <папка приложения>\NoteClean\  (основная
 *      распакованная сборка; окно открывается ~1,1 с);
 *   2) dist\win-unpacked\    → NoteClean-<версия>-portable.exe — быстрый
 *      portable-лаунчер (portable-launcher.cs): архив приложения дописан к
 *      small .NET-заглушке; при первом запуске (или после обновления)
 *      распаковывается ОДИН раз в %LOCALAPPDATA%\NoteClean\portable\<id>,
 *      дальше запускается сразу оттуда (вместо повторной распаковки 290 МБ
 *      в %TEMP% на каждом старте, как делал штатный NSIS-portable);
 *   3) dist\ удаляется.
 * Каталог NoteClean\data (данные пользователя) при обновлении сохраняется. */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const root = __dirname;
const dist = path.join(root, 'dist');

if (!fs.existsSync(dist)) {
  console.error('dist.js: нет папки dist - сначала electron-builder.');
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;

/* 1) на всякий случай переносим готовый portable из dist (если собирали
 *    штатный target portable) — ниже его заменит быстрый лаунчер */
for (const f of fs.readdirSync(dist)) {
  if (f.toLowerCase().endsWith('.exe')) {
    fs.renameSync(path.join(dist, f), path.join(root, f));
  }
}

/* 2) win-unpacked → NoteClean\ (без затирания data пользователя) */
const src = path.join(dist, 'win-unpacked');
const dst = path.join(root, 'NoteClean');
if (!fs.existsSync(src)) {
  console.error('dist.js: нет dist\\win-unpacked (target "dir" обязателен).');
  process.exit(1);
}
if (fs.existsSync(dst)) {
  for (const f of fs.readdirSync(dst)) {
    if (f !== 'data') fs.rmSync(path.join(dst, f), { recursive: true, force: true });
  }
}
fs.cpSync(src, dst, { recursive: true });
fs.rmSync(dst + '.tmp', { recursive: true, force: true });

/* 3) быстрый portable exe из чистой сборки win-unpacked */
async function buildFastPortable() {
  /* electron-builder 26 отдаёт 7za через app-builder-lib (ленивая загрузка
   * тулсета в кэш electron-builder, без отдельного пакета 7zip-bin) */
  const sevenZip = await require('app-builder-lib/out/toolsets/7zip').getPath7za();
  const csc = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!fs.existsSync(csc)) throw new Error('не найден csc.exe (.NET Framework 4.x): ' + csc);
  const outExe = path.join(root, 'NoteClean-' + version + '-portable.exe');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-port-'));
  try {
    const zipPath = path.join(tmp, 'payload.zip');
    const r = spawnSync(sevenZip, ['a', '-tzip', '-mx=5', '-bso0', '-bsp0', zipPath, '*'], {
      cwd: src, stdio: 'inherit'
    });
    if (r.status !== 0 || !fs.existsSync(zipPath)) throw new Error('7za: не удалось собрать payload.zip');

    const zipSize = fs.statSync(zipPath).size;
    const hash = crypto.createHash('sha256');
    const fdZip = fs.openSync(zipPath, 'r');
    const buf = Buffer.alloc(1024 * 1024);
    for (let pos = 0; pos < zipSize;) {
      const n = fs.readSync(fdZip, buf, 0, Math.min(buf.length, zipSize - pos), pos);
      if (!n) break;
      hash.update(buf.subarray(0, n));
      pos += n;
    }
    fs.closeSync(fdZip);
    const payloadSha = hash.digest('hex');
    const buildId = version + '-' + payloadSha.slice(0, 12);

    const csSrc = fs.readFileSync(path.join(root, 'portable-launcher.cs'), 'utf8');
    const csPath = path.join(tmp, 'launcher.cs');
    fs.writeFileSync(csPath, csSrc
      .replace(/__BUILD_ID__/g, buildId)
      .replace(/__PAYLOAD_SHA256__/g, payloadSha), 'utf8');
    const stubPath = path.join(tmp, 'stub.exe');
    const icon = path.join(root, 'assets', 'app.ico');
    const cscArgs = [
      '/nologo', '/target:winexe', '/optimize+', '/platform:anycpu',
      '/r:System.dll', '/r:System.Core.dll',
      '/r:System.IO.Compression.dll', '/r:System.IO.Compression.FileSystem.dll',
      '/win32icon:' + icon,
      '/out:' + stubPath, csPath
    ];
    const c = spawnSync(csc, cscArgs, { cwd: tmp, encoding: 'utf8' });
    if (c.status !== 0 || !fs.existsSync(stubPath)) {
      throw new Error('csc: не удалось собрать лаунчер: ' + (c.stdout || '') + (c.stderr || ''));
    }
    const stubSize = fs.statSync(stubPath).size;

    /* [stub.exe][payload.zip][offset u64le][size u64le] */
    const fdOut = fs.openSync(outExe, 'w');
    const fdStub = fs.openSync(stubPath, 'r');
    const s = Buffer.alloc(1024 * 1024);
    for (let pos = 0; pos < stubSize;) {
      const n = fs.readSync(fdStub, s, 0, Math.min(s.length, stubSize - pos), pos);
      if (!n) break;
      fs.writeSync(fdOut, s, 0, n);
      pos += n;
    }
    fs.closeSync(fdStub);
    const fdZip2 = fs.openSync(zipPath, 'r');
    for (let pos = 0; pos < zipSize;) {
      const n = fs.readSync(fdZip2, buf, 0, Math.min(buf.length, zipSize - pos), pos);
      if (!n) break;
      fs.writeSync(fdOut, buf, 0, n);
      pos += n;
    }
    fs.closeSync(fdZip2);
    const trailer = Buffer.alloc(16);
    trailer.writeBigUInt64LE(BigInt(stubSize), 0);
    trailer.writeBigUInt64LE(BigInt(zipSize), 8);
    fs.writeSync(fdOut, trailer, 0, 16);
    fs.closeSync(fdOut);
    console.log('dist.js: portable → ' + path.basename(outExe) +
      ' (zip ' + Math.round(zipSize / 1048576) + ' МБ, cache id ' + buildId + ')');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
(async function main() {
  await buildFastPortable();

  /* 4) временную папку сборки убираем */
  fs.rmSync(dist, { recursive: true, force: true });

  console.log('dist.js: OK - NoteClean\\ + быстрый portable exe готовы, dist удалён.');
})().catch((e) => {
  console.error('dist.js: ' + ((e && e.stack) || e));
  process.exit(1);
});
