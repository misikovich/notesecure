/* NoteClean tests — cdp-bio.js (порт 9364, запросы №29, №30, №34)
 * №30: арность вызовов совпадает с Java (bioUnlock(String) — 1 арг,
 *      bioEnroll(String,String) — 2 арг), без undefined.
 * №34: привязка биометрии — своя на каждый профиль (id профиля уходит
 *      в Java и возвращается в ответе; disable трогает только свой профиль;
 *      чужой/устаревший пароль из биометрии сбрасывает привязку профиля).
 * №29: при показе экрана входа биометрия предлагается автоматически. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9364;
const PW = 'bio-pass-123456';
const R = makeReporter('cdp-bio');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-bio-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  try {
    await sleep(2500);
    const { cdp } = await connect(PORT);
    collectErrors(cdp).forEach((e) => errs.push(e));

    await waitFor(cdp, "!document.getElementById('scr-create').classList.contains('hidden')");
    await evalJs(cdp, "document.getElementById('cr-pw1').value='" + PW + "';document.getElementById('cr-pw2').value='" + PW + "'");
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('cr-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);

    /* ---------- №30/№34: id профиля передаётся в Java, привязки изолированы ---------- */
    await evalJs(cdp, `(function(){
      window.__bioCalls = [];
      window.__bioSecrets = {};
      NC.bridge.platform = 'android';
      window.ncAndroid = {
        bioAvailable: function(){ window.__bioCalls.push(['available', arguments.length]); return true; },
        bioHasSecret: function(pid){ window.__bioCalls.push(['has', arguments.length, pid]); return !!window.__bioSecrets[pid]; },
        bioUnlock: function(pid){
          window.__bioCalls.push(['unlock', arguments.length, pid]);
          NC.bridge._bioResult(JSON.stringify({ ok: true, password: window.__bioSecrets[pid], profile: pid }));
        },
        bioEnroll: function(pid, pw){
          window.__bioCalls.push(['enroll', arguments.length, pid, pw]);
          window.__bioSecrets[pid] = pw;
          NC.bridge._bioResult(JSON.stringify({ ok: true, kind: 'enroll', profile: pid }));
        },
        bioDisable: function(pid){
          window.__bioCalls.push(['disable', arguments.length, pid]);
          delete window.__bioSecrets[pid];
          NC.bridge._bioResult(JSON.stringify({ ok: true, kind: 'disable', profile: pid }));
        }
      };
      return true;
    })()`);
    const enr1 = JSON.parse(await evalJs(cdp, "NC.bridge.bio.enroll('p1', 'pass-p1').then(function(r){return JSON.stringify(r)})"));
    const enr2 = JSON.parse(await evalJs(cdp, "NC.bridge.bio.enroll('p2', 'pass-p2').then(function(r){return JSON.stringify(r)})"));
    const enrollCalls = JSON.stringify(await evalJs(cdp, "window.__bioCalls.filter(function(c){return c[0]==='enroll'})"));
    R.check('bioEnroll получает 2 аргумента: id профиля и пароль (№30/№34)',
      enr1.ok === true && enr2.ok === true &&
      enrollCalls === JSON.stringify([['enroll', 2, 'p1', 'pass-p1'], ['enroll', 2, 'p2', 'pass-p2']]),
      enrollCalls);
    const st1 = await evalJs(cdp, "NC.bridge.bio.status('p1')");
    const st2 = await evalJs(cdp, "NC.bridge.bio.status('p2')");
    R.check('статус биометрии — по профилю (№34)',
      st1.enabled === true && st2.enabled === true && st1.profile === 'p1' && st2.profile === 'p2',
      JSON.stringify([st1, st2]));
    const u1 = JSON.parse(await evalJs(cdp, "NC.bridge.bio.unlock('p1').then(function(r){return JSON.stringify(r)})"));
    const u2 = JSON.parse(await evalJs(cdp, "NC.bridge.bio.unlock('p2').then(function(r){return JSON.stringify(r)})"));
    const unlockCalls = JSON.stringify(await evalJs(cdp, "window.__bioCalls.filter(function(c){return c[0]==='unlock'})"));
    R.check('bioUnlock вызывается с 1 аргументом (id профиля) и возвращает пароль своего профиля (№30/№34)',
      u1.password === 'pass-p1' && u2.password === 'pass-p2' &&
      unlockCalls === JSON.stringify([['unlock', 1, 'p1'], ['unlock', 1, 'p2']]),
      u1.password + ' / ' + u2.password + ' ' + unlockCalls);
    R.check('ответ биометрии доставлен в JS', u1.ok === true && u2.ok === true);
    await evalJs(cdp, "NC.bridge.bio.disable('p1').then(function(){return true;})");
    const stAfter = await evalJs(cdp, "NC.bridge.bio.status('p1')");
    const stOther = await evalJs(cdp, "NC.bridge.bio.status('p2')");
    R.check('bioDisable стирает привязку только своего профиля (№34)',
      stAfter.enabled === false && stOther.enabled === true,
      JSON.stringify([stAfter, stOther]));

    /* ---------- «Биометрия: null» — пустой текст ошибки ---------- */
    await evalJs(cdp, `(function(){
      NC.bridge.platform = 'android';
      window.ncAndroid = {
        bioUnlock: function(pid){ NC.bridge._bioResult(JSON.stringify({ ok: false, error: null, profile: pid })); },
        bioEnroll: function(pid, pw){ NC.bridge._bioResult(JSON.stringify({ ok: false, error: 'привязка устарела — включите заново', profile: pid })); }
      };
      window.__errP = NC.bridge.bio.unlock('px').then(function(r){ return r.error; });
      return true;
    })()`);
    const bioErr = await evalJs(cdp, "window.__errP");
    R.check('пустой текст ошибки не показывается как «null»',
      typeof bioErr === 'string' && !/^(null|undefined)$/i.test(bioErr) && bioErr.length > 5, bioErr);

    const enrRes = JSON.parse(await evalJs(cdp, "NC.bridge.bio.enroll('px', 'pw').then(function(r){ return JSON.stringify(r); })"));
    R.check('bioEnroll возвращает понятный текст ошибки, а не только false',
      enrRes.ok === false && /привязка устарела/.test(enrRes.error), JSON.stringify(enrRes));
    /* ответ пришёл для другого профиля — не путаем привязки */
    const mismatch = JSON.parse(await evalJs(cdp, `(function(){
      NC.bridge.platform = 'android';
      window.ncAndroid = { bioUnlock: function(){ NC.bridge._bioResult(JSON.stringify({ ok: true, password: 'x', profile: 'other' })); } };
      return NC.bridge.bio.unlock('mine').then(function(r){ return JSON.stringify(r); });
    })()`));
    R.check('ответ биометрии другого профиля отбрасывается (№34)',
      mismatch.ok === false && /другому профилю/.test(mismatch.error || ''), JSON.stringify(mismatch));
    await evalJs(cdp, "NC.bridge.platform = 'win'; delete window.ncAndroid; true");

    /* ---------- №29: авто-предложение на экране входа ---------- */
    await evalJs(cdp, "App.lock(false)");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden')", 15000);
    await evalJs(cdp, `(function(){
      window.__bioAsked = 0;
      window.__bioStatusPid = null;
      NC.bridge.bio.status = function(pid){ window.__bioStatusPid = pid; return Promise.resolve({ available: true, enabled: true, profile: pid }); };
      NC.bridge.bio.unlock = function(pid){ window.__bioAsked++; window.__bioUnlockPid = pid; return Promise.resolve({ ok: false, error: 'тест' }); };
      return App.refreshBioButton(true);
    })()`);
    await sleep(900);
    R.check('экран входа: биометрия предложена автоматически (№29)',
      (await evalJs(cdp, "window.__bioAsked")) === 1,
      'asked=' + (await evalJs(cdp, "window.__bioAsked")));
    R.check('экран входа: статус и вход по биометрии — для текущего профиля (№34)',
      (await evalJs(cdp, "window.__bioStatusPid")) === (await evalJs(cdp, "App.profileId")) &&
      (await evalJs(cdp, "window.__bioUnlockPid")) === (await evalJs(cdp, "App.profileId")),
      'profileId=' + (await evalJs(cdp, "App.profileId")));

    /* выключенная биометрия не должна предлагаться */
    await evalJs(cdp, `(function(){
      window.__bioAsked2 = 0;
      NC.bridge.bio.status = function(){ return Promise.resolve({ available: true, enabled: false }); };
      NC.bridge.bio.unlock = function(){ window.__bioAsked2++; return Promise.resolve({ ok: false }); };
      return App.refreshBioButton(true);
    })()`);
    await sleep(900);
    R.check('без включённой биометрии автопредложение не запускается',
      (await evalJs(cdp, "window.__bioAsked2")) === 0);

    /* ---------- №34: биометрия вернула пароль, не подходящий к ЭТОМУ профилю ----------
     * (например, привязка осталась от другого профиля после обновления/переноса):
     * привязка профиля сбрасывается, показывается понятное сообщение, вход не пускает. */
    await evalJs(cdp, `(function(){
      window.__bioDisabledPid = null;
      NC.bridge.bio.status = function(){ return Promise.resolve({ available: true, enabled: true }); };
      NC.bridge.bio.unlock = function(pid){ return Promise.resolve({ ok: true, password: 'WRONG-PASS-999', profile: pid }); };
      NC.bridge.bio.disable = function(pid){ window.__bioDisabledPid = pid; return Promise.resolve({ ok: true }); };
      return App.refreshBioButton(false);
    })()`);
    await waitFor(cdp, "!document.getElementById('lk-bio').classList.contains('hidden') && !document.getElementById('lk-bio').disabled", 5000);
    await evalJs(cdp, "document.getElementById('lk-bio').click()");
    await waitFor(cdp, "!document.getElementById('lk-err').classList.contains('hidden')", 10000);
    await sleep(600);
    const lockPid = await evalJs(cdp, "App.profileId");
    const wrongErr = await evalJs(cdp, "document.getElementById('lk-err').textContent");
    R.check('биометрия с чужим паролем: привязка профиля сбрасывается (№34)',
      (await evalJs(cdp, "window.__bioDisabledPid")) === lockPid &&
      (await evalJs(cdp, "document.getElementById('lk-bio').classList.contains('hidden')")) === true,
      'disabled=' + (await evalJs(cdp, "window.__bioDisabledPid")) + ' profile=' + lockPid);
    R.check('биометрия с чужим паролем: понятное сообщение и вход не выполнен (№34)',
      /не подходит к профилю/.test(wrongErr) && (await evalJs(cdp, "App.vault === null")),
      wrongErr);
    await sleep(3500); /* дать закрыться тостам */

    /* ---------- BioAuth.java: данные обязаны уходить в doFinal ----------
     * Была ошибка «Биометрия: ошибка биометрии (IllegalBlockSizeException)»:
     * doFinal() вызывался без аргументов — Keystore получал пустой буфер. */
    const bioSrc = fs.readFileSync(path.join(__dirname, '..', 'Note_clean_(android)',
      'app', 'src', 'main', 'java', 'local', 'noteclean', 'BioAuth.java'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    R.check('BioAuth: пароль и шифртекст передаются в doFinal, пустого doFinal() нет',
      /doFinal\(plain\)/.test(bioSrc) && /doFinal\(ct\)/.test(bioSrc) &&
      !/doFinal\(\s*\)/.test(bioSrc) &&
      /instanceof IllegalBlockSizeException/.test(bioSrc) &&
      /ct\.length > 16/.test(bioSrc));

    /* ---------- №34: Java хранит привязки ПО ПРОФИЛЯМ, а не один общий секрет ---------- */
    R.check('BioAuth: ключи SharedPreferences с id профиля (iv_<id>/ct_<id>), а не общие iv/ct (№34)',
      /PREFIX_IV\s*=\s*"iv_"/.test(bioSrc) && /PREFIX_CT\s*=\s*"ct_"/.test(bioSrc) &&
      /PREFIX_IV\s*\+\s*pid\b/.test(bioSrc) && /PREFIX_CT\s*\+\s*pid\b/.test(bioSrc) &&
      (bioSrc.match(/PREFIX_IV\s*\+\s*pid\b/g) || []).length >= 3 &&
      (bioSrc.match(/PREFIX_CT\s*\+\s*pid\b/g) || []).length >= 3 &&
      /hasSecret\s*\(\s*String\s+profileId\s*\)/.test(bioSrc) &&
      /migrateLegacy\s*\(/.test(bioSrc));
    R.check('BioAuth: enroll/unlock/disable принимают profileId (№34)',
      /void\s+enroll\s*\(\s*String\s+profileId\s*,/.test(bioSrc) &&
      /void\s+unlock\s*\(\s*String\s+profileId\s*\)/.test(bioSrc) &&
      /void\s+disable\s*\(\s*String\s+profileId\s*\)/.test(bioSrc) &&
      /hasSecretFor\s*\(\s*pid\s*\)/.test(bioSrc) &&
      /clearSecret\s*\(\s*pid\s*\)/.test(bioSrc));
    const bridgeSrc = fs.readFileSync(path.join(__dirname, '..', 'Note_clean_(android)',
      'app', 'src', 'main', 'java', 'local', 'noteclean', 'VaultBridge.java'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    R.check('VaultBridge: bioHasSecret/bioUnlock/bioDisable(String) и bioEnroll(String,String) (№30/№34)',
      /boolean\s+bioHasSecret\s*\(\s*String\s+profileId\s*\)/.test(bridgeSrc) &&
      /void\s+bioEnroll\s*\(\s*String\s+profileId\s*,\s*String\s+password\s*\)/.test(bridgeSrc) &&
      /void\s+bioUnlock\s*\(\s*String\s+profileId\s*\)/.test(bridgeSrc) &&
      /void\s+bioDisable\s*\(\s*String\s+profileId\s*\)/.test(bridgeSrc) &&
      /boolean\s+bioAvailable\s*\(\s*\)/.test(bridgeSrc));

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 400));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
