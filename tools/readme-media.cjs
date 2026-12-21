// Renders the README pictures and animations in docs/media from the real UI.
// Needs the dev server (npm run dev) and ffmpeg with libwebp.
// Usage: npm run media   (MEDIA_ONLY=phone-notes,undo renders just those)
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const OUT = path.join(__dirname, '..', 'docs', 'media');
const TMP = fs.mkdtempSync(path.join(require('os').tmpdir(), 'nc-media-'));
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ONLY = process.env.MEDIA_ONLY ? process.env.MEDIA_ONLY.split(',') : null;
const want = (name) => !ONLY || ONLY.includes(name);

async function boot(b, opt) {
  const p = await b.newPage({ viewport: opt.vp || { width: 1280, height: 800 }, deviceScaleFactor: opt.dsf || 1, colorScheme: opt.scheme || 'dark', locale: 'en-US', bypassCSP: true, ...(opt.page || {}) });
  // ?skin=android starts the Material 3 phone skin the way the APK does
  await p.goto('http://127.0.0.1:5173/ui/index.html' + (opt.android ? '?skin=android' : '')); await sleep(400);
  await p.click('#cr-start');
  await p.fill('#cr-pw1', 'Tr0ub4dor&3x-zz'); await p.fill('#cr-pw2', 'Tr0ub4dor&3x-zz');
  await p.click('#cr-go'); await p.waitForSelector('#app:not(.hidden)', { timeout: 30000 });
  await p.evaluate(() => {
    const s = App.store;
    s.createNote({ title: 'Harbour meeting, 14 March', folder: 'Case 17', tags: ['harbour', 'witnesses'], pinned: 1,
      body: '# Harbour meeting\n\nThe witness saw a **grey van** by warehouse 4 around 23:40.\n\n- [x] Ask for the camera footage\n- [ ] Request the security log\n- [ ] Find out who leases the van' });
    s.createNote({ title: 'Warehouse security log', folder: 'Case 17', tags: ['harbour'], body: 'Night shift 22:00–06:00. No entries for vehicles after 23:00.' });
    s.createNote({ title: 'Call from L. Orlova', folder: 'Case 17', tags: ['witnesses'], body: 'Says the van belongs to North Transit Ltd. Will send a photo tomorrow.' });
    s.createNote({ title: 'North Transit Ltd', folder: 'Case 17', body: 'Registered 2019. Director: I. Karpov.' });
    s.createNote({ title: 'Reading list', body: 'The Wire, season 2\nKeeping notes the old way' });
    const n = (label, kind, x, y) => s.addNode({ label, kind, x, y }).id;
    const a = n('Lydia Orlova', 'person', -260, 0), w = n('Warehouse 4', 'place', -60, -140), v = n('Grey van', 'event', -40, 120),
      t = n('North Transit Ltd', 'other', 180, 40), l = n('Security log', 'document', 140, -230), k = n('I. Karpov', 'person', 380, -60),
      m = n('Harbour meeting', 'note', -380, 170), d = n('Dock 2', 'place', 300, 230);
    s.addNodeEdge(a, w, 'saw'); s.addNodeEdge(a, v, 'reported'); s.addNodeEdge(v, t, 'owned by'); s.addNodeEdge(w, l, 'log');
    s.addNodeEdge(t, k, 'director'); s.addNodeEdge(a, m, 'source'); s.addNodeEdge(w, v, 'parked at'); s.addNodeEdge(t, d, 'leases');
    App.save(true);
    App.renderView(); // the data went straight into the store: redraw lists and chips
    document.getElementById('sb-status').textContent = 'Laptop · WIN · Main';
  });
  await p.addStyleTag({ content: '#nc-cursor{position:fixed;z-index:9999;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;background:rgba(255,255,255,.85);box-shadow:0 0 0 2px rgba(0,0,0,.35);pointer-events:none;transition:transform .12s}#nc-cursor.down{transform:scale(.7)}' });
  await sleep(3600); // let the startup toasts leave
  return p;
}
function cursor(p) {
  return p.evaluate(() => {
    const c = document.createElement('div'); c.id = 'nc-cursor'; c.style.left = '-20px'; document.body.appendChild(c);
    addEventListener('mousemove', (e) => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
    addEventListener('mousedown', () => c.classList.add('down'), true);
    addEventListener('mouseup', () => c.classList.remove('down'), true);
  });
}
async function record(p, name, fn) {
  const dir = path.join(TMP, name); fs.mkdirSync(dir, { recursive: true });
  let i = 0, on = true;
  const loop = (async () => { while (on) { const t = Date.now(); await p.screenshot({ path: `${dir}/${String(i++).padStart(4, '0')}.png` }); const dt = Date.now() - t; if (dt < 80) await sleep(80 - dt); } })();
  await fn(); on = false; await loop;
  return i;
}
async function nodeAt(p, label) {
  return p.evaluate((label) => { const n = NC.graph.nodes().find((x) => x.label === label); return NC.graph.toScreen(n.x, n.y); }, label);
}
async function glide(p, to, steps = 18) { await p.mouse.move(to.x, to.y, { steps }); }

(async () => {
  const b = await chromium.launch();
  // stills
  for (const [scheme, tag] of [['dark', 'dark'], ['light', 'light']]) {
    if (!want('notes-' + tag)) continue;
    const p = await boot(b, { scheme, dsf: 2 });
    await p.click('nav button[data-view=notes]'); await p.locator('.note-card').first().click(); await p.click('#note-preview'); await sleep(400);
    await p.screenshot({ path: path.join(TMP, `notes-${tag}.png`) });
    await p.close();
  }
  // phone
  if (want('phone-notes')) {
    const p = await boot(b, { android: true, dsf: 2, page: { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true } });
    await p.click('nav button[data-view=notes]'); await sleep(400);
    await p.screenshot({ path: path.join(TMP, 'phone-notes.png') });
    await p.close();
  }
  // animation: find a path in the web
  if (want('path')) {
    const p = await boot(b, { vp: { width: 1440, height: 900 } });
    await p.click('nav button[data-view=graph]'); await sleep(300); await p.click('#g-fit'); await sleep(800);
    await cursor(p); await p.mouse.move(720, 860);
    const n = await record(p, 'path', async () => {
      await sleep(500);
      const a = await nodeAt(p, 'Lydia Orlova'); await glide(p, a); await sleep(200); await p.mouse.click(a.x, a.y); await sleep(700);
      const f = await p.locator('#g-fit').boundingBox(); await glide(p, { x: f.x + f.width / 2, y: f.y + f.height / 2 }); await sleep(150);
      await p.mouse.click(f.x + f.width / 2, f.y + f.height / 2); await sleep(700);
      const btn = await p.locator('#gi-path').boundingBox(); await glide(p, { x: btn.x + btn.width / 2, y: btn.y + btn.height / 2 }); await sleep(250);
      await p.mouse.click(btn.x + btn.width / 2, btn.y + btn.height / 2); await sleep(400);
      const k = await nodeAt(p, 'I. Karpov'); await glide(p, k, 24); await sleep(250); await p.mouse.click(k.x, k.y); await sleep(2600);
    });
    await p.close();
  }
  // animation: delete, then undo
  if (want('undo')) {
    const p = await boot(b, { vp: { width: 1440, height: 900 } });
    await p.click('nav button[data-view=notes]'); await p.locator('.note-card', { hasText: 'Warehouse security log' }).click(); await sleep(500);
    await cursor(p); await p.mouse.move(1000, 560);
    const n = await record(p, 'undo', async () => {
      await sleep(500);
      const del = await p.locator('#note-del').boundingBox(); await glide(p, { x: del.x + del.width / 2, y: del.y + del.height / 2 }); await sleep(250);
      await p.mouse.click(del.x + del.width / 2, del.y + del.height / 2); await sleep(1100);
      const u = await p.locator('.toast button').last().boundingBox(); await glide(p, { x: u.x + u.width / 2, y: u.y + u.height / 2 }, 24); await sleep(300);
      await p.mouse.click(u.x + u.width / 2, u.y + u.height / 2); await sleep(1800);
    });
    await p.close();
  }
  await b.close();

  // encode: stills as WebP, animations as looping animated WebP at 10 fps
  const ff = (args) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args]);
  for (const f of ['notes-dark', 'notes-light', 'phone-notes'].filter(want)) {
    ff(['-i', path.join(TMP, f + '.png'), '-c:v', 'libwebp', '-quality', '88', path.join(OUT, f + '.webp')]);
  }
  for (const f of ['path', 'undo'].filter(want)) {
    ff(['-framerate', '10', '-i', path.join(TMP, f, '%04d.png'), '-vf', 'scale=1200:-1:flags=lanczos', '-loop', '0',
      '-c:v', 'libwebp_anim', '-lossless', '1', '-compression_level', '6', path.join(OUT, f + '.webp')]);
  }
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('wrote', fs.readdirSync(OUT).join(', '));
})();
