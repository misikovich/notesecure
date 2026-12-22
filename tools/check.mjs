#!/usr/bin/env node
// Static checks for the web UI.
//
// 1. Every Russian string the UI shows has an English translation in
//    web/ui/i18n.js (exact key or one of its rules).
// 2. Dictionary keys that no source file uses any more (reported, not fatal).
// 3. Every JS file index.html loads exists, and no inline style/script is
//    present (the CSP forbids both).
//
// Usage: node tools/check.mjs [--dead]   (exit code 1 on missing translations)
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ui = join(root, 'web', 'ui');
const core = join(root, 'web', 'core');
const CYR = /[А-Яа-яЁё]/;

// ---- load the dictionary ----
const sandbox = { NC: {}, document: undefined };
sandbox.window = sandbox;
vm.runInNewContext(readFileSync(join(ui, 'i18n.js'), 'utf8'), sandbox);
const I = sandbox.NC.i18n;
const tr = (s) => I.tr(s);
const norm = (s) => String(s).replace(/\s+/g, ' ').trim();

const problems = [];
const found = new Map(); // string -> first location

function want(s, where) {
  s = norm(s);
  if (!s || !CYR.test(s)) return;
  if (!found.has(s)) found.set(s, where);
}

// text and translated attributes inside a piece of markup
function markup(src, where) {
  for (const m of src.matchAll(/>([^<]+)</g)) want(m[1], where);
  for (const m of src.matchAll(/\b(?:placeholder|title|aria-label|data-short)="([^"]*)"/g)) want(m[1], where);
}

// ---- HTML: text nodes and translated attributes ----
const htmlPath = join(ui, 'index.html');
const html = readFileSync(htmlPath, 'utf8');
const body = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '');
markup(body, 'index.html');
if (/\sstyle="/.test(body)) problems.push('index.html: inline style attribute (blocked by CSP)');
for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
  const src = /src="([^"]+)"/.exec(m[1]);
  if (!src && m[2].trim()) problems.push('index.html: inline <script> (blocked by CSP)');
  if (src && !existsSync(join(ui, src[1]))) problems.push('index.html: missing script ' + src[1]);
}

// ---- JS: whole string literals with Cyrillic, not glued to other parts ----
function stripComments(src) {
  let out = '', i = 0, q = null;
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (q) {
      out += c;
      if (c === '\\') { out += d ?? ''; i += 2; continue; }
      if (c === q) q = null;
      i++; continue;
    }
    if (c === "'" || c === '"' || c === '`') { q = c; out += c; i++; continue; }
    if (c === '/' && d === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') {  // keep newlines so line numbers stay right
      let j = src.indexOf('*/', i + 2); j = j < 0 ? src.length : j + 2;
      out += src.slice(i, j).replace(/[^\n]/g, ''); i = j; continue;
    }
    out += c; i++;
  }
  return out;
}
const jsFiles = readdirSync(ui).filter((f) => f.endsWith('.js') && f !== 'i18n.js');
const sources = [html];
for (const f of jsFiles) {
  const raw = readFileSync(join(ui, f), 'utf8');
  sources.push(raw);
  const src = stripComments(raw);
  for (const m of src.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g)) {
    const s = m[1] ?? m[2];
    if (!CYR.test(s)) continue;
    const before = src.slice(Math.max(0, m.index - 40), m.index).trimEnd();
    const after = src.slice(m.index + m[0].length, m.index + m[0].length + 40).trimStart();
    const line = src.slice(0, m.index).split('\n').length;
    const text = s.replace(/\\n/g, '\n').replace(/\\(.)/g, '$1');
    if (/[<>]/.test(text) && tr(text) === norm(text)) { markup(text, `${f}:${line}`); continue; }
    if (before.endsWith('+') || after.startsWith('+')) continue; // a fragment of a longer string
    if (/\bdata-nc-notr\b/.test(src.slice(Math.max(0, m.index - 120), m.index))) continue;
    want(text, `${f}:${line}`);
  }
}
for (const f of readdirSync(core).filter((x) => x.endsWith('.js'))) sources.push(readFileSync(join(core, f), 'utf8'));
for (const d of ['desktop/host', 'desktop/src', 'android/app/src/main/java/local/noteclean']) {
  for (const f of readdirSync(join(root, d))) sources.push(readFileSync(join(root, d, f), 'utf8'));
}

// strings that are data, not interface text
const IGNORE = [
  /^[А-ЯЁа-яё]$/,             // single letters: toolbar glyphs and RU-layout hotkeys
  /^Цепочки$/,                // folder name written into user data by the migration
  // text written into exported files, logs or error objects, not shown as UI
  /^NoteClean — экспорт заметок$/, /^Без названия$/, /^пустой файл хранилища$/,
  /^\((DOCX без пароля|с паролем профиля)\)$/, /^Таблица$/, /^\[фото$/, /^\[фото: $/,
];
const missing = [];
for (const [s, where] of found) {
  if (IGNORE.some((r) => r.test(s))) continue;
  if (tr(s) === norm(s)) missing.push(`${where}: ${JSON.stringify(s)}`);
}

// ---- dead keys ----
function loadDict(file) {
  const sb = { NC: {} }; sb.window = sb;
  vm.runInNewContext(readFileSync(file, 'utf8'), sb);
  return sb.NC.i18n._dict;
}
// join literals split with +, so 'a ' + 'b' counts as "a b"
const all = norm(sources.join('\n').replace(/(['"])\s*\+\s*\1/g, ''));
const dict = process.env.DICT ? loadDict(process.env.DICT) : sandbox.NC.i18n._dict;
const dead = Object.keys(dict || {}).filter((k) => !all.includes(norm(k)));

if (missing.length) {
  console.log(`Missing English for ${missing.length} string(s):`);
  for (const m of missing) console.log('  ' + m);
}
for (const p of problems) console.log(p);
if (process.argv.includes('--dead')) {
  console.log(`${dead.length} dictionary key(s) not found in the sources (strings assembled from variables show up here too; check before deleting):`);
  for (const k of dead) console.log('  ' + JSON.stringify(k));
}
if (!missing.length && !problems.length) console.log(`ok: ${found.size} strings checked, ${jsFiles.length} scripts`);
process.exit(missing.length || problems.length ? 1 : 0);
