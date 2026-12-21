/* NoteClean UI — m3.js: Material 3 behaviour for the phone layout.
 *
 * Only runs when body.android is set (the Android WebView, or a browser with
 * ?skin=android). It adds what CSS cannot do alone:
 *  - ripples from the touch point on buttons, cards and chips;
 *  - floating action buttons in one fixed dock, so view transitions (which
 *    transform the views) never move them, and an extended FAB that shrinks
 *    to its icon while the list scrolls down;
 *  - shared-axis transitions into and out of a note or table;
 *  - a raised search bar once the list scrolls under it;
 *  - status bar icons that follow the theme, and Material You colours from
 *    the wallpaper when picked in Settings. */
(function (global) {
  'use strict';
  var NC = global.NC;
  var App = global.App;
  var doc = global.document;
  var M3 = (NC.m3 = {});

  function on() { return doc.body.classList.contains('android'); }
  function reduced() {
    try { return global.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; }
  }

  /* ============ ripple ============ */
  var RIPPLE = 'button, .note-card, .folder-item, .tag-item, .neighbor, .gr-item, label.check, label.file-pick';
  function ripple(e) {
    if (!on() || e.button > 0) return;
    var el = e.target.closest && e.target.closest(RIPPLE);
    if (!el || el.disabled || el.closest('#sidebar nav')) return;
    var r = el.getBoundingClientRect();
    var x = e.clientX - r.left, y = e.clientY - r.top;
    /* radius reaches the farthest corner */
    var rad = Math.sqrt(Math.pow(Math.max(x, r.width - x), 2) + Math.pow(Math.max(y, r.height - y), 2));
    var s = doc.createElement('span');
    s.className = 'm3-ripple';
    s.setAttribute('aria-hidden', 'true');
    s.style.width = s.style.height = (rad * 2) + 'px';
    s.style.left = (x - rad) + 'px';
    s.style.top = (y - rad) + 'px';
    el.appendChild(s);
    var born = Date.now();
    function release() {
      doc.removeEventListener('pointerup', release, true);
      doc.removeEventListener('pointercancel', release, true);
      /* a quick tap still shows most of the wave before it fades */
      setTimeout(function () {
        s.classList.add('out');
        setTimeout(function () { s.remove(); }, 300);
      }, Math.max(0, 160 - (Date.now() - born)));
    }
    doc.addEventListener('pointerup', release, true);
    doc.addEventListener('pointercancel', release, true);
  }

  /* ============ FAB dock ============ */
  function dockFabs() {
    var dock = doc.getElementById('fab-dock');
    if (!dock) {
      dock = doc.createElement('div');
      dock.id = 'fab-dock';
      doc.body.appendChild(dock);
    }
    ['btn-new-note', 'btn-new-sheet', 'btn-new-chain', 'g-add'].forEach(function (id) {
      var b = doc.getElementById(id);
      if (b && b.parentNode !== dock) dock.appendChild(b);
    });
  }

  /* the extended FAB shrinks while scrolling down and grows back going up */
  var lastTop = new WeakMap();
  function onScroll(e) {
    var el = e.target;
    if (!on() || !el || !el.classList) return;
    if (!el.classList.contains('panel') && !el.classList.contains('settings-col') && !el.classList.contains('sync-col')) return;
    var top = el.scrollTop, prev = lastTop.get(el) || 0;
    el.classList.toggle('scrolled', top > 4);
    if (Math.abs(top - prev) > 6) {
      doc.body.classList.toggle('fab-mini', top > prev && top > 48);
      lastTop.set(el, top);
    }
  }

  /* ============ transitions ============ */
  function pulse(el, cls, ms) {
    if (!el || reduced()) return;
    el.classList.remove('m3-push', 'm3-pop', 'm3-enter');
    void el.offsetWidth;
    el.classList.add(cls);
    clearTimeout(el._m3t);
    el._m3t = setTimeout(function () { el.classList.remove(cls); }, ms);
  }
  function currentView() {
    return doc.querySelector('#main > .view:not(.hidden)');
  }
  var wasEditing = false;
  function watchBody() {
    new MutationObserver(function () {
      var editing = doc.body.classList.contains('editing');
      if (editing !== wasEditing) {
        wasEditing = editing;
        if (on()) {
          doc.body.classList.remove('fab-mini');
          pulse(currentView(), editing ? 'm3-push' : 'm3-pop', 420);
        }
      }
      systemBars();
    }).observe(doc.body, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    /* cards rise in once, when the app opens after unlocking */
    var app = doc.getElementById('app');
    if (app) {
      new MutationObserver(function () {
        if (on() && app.classList.contains('arriving')) pulse(currentView(), 'm3-enter', 900);
      }).observe(app, { attributes: true, attributeFilter: ['class'] });
    }
  }

  /* ============ theme: system bars and Material You ============ */
  function isLight() {
    /* 2.3: наши дизайны (Material 3 · Pixel и Office классический) — тёмные */
    var d = doc.documentElement.getAttribute('data-design') || (doc.body && doc.body.getAttribute('data-design'));
    if (d === 'm3' || d === 'classic') return false;
    var t = doc.body.getAttribute('data-theme');
    if (t === 'light') return true;
    if (t === 'dark') return false;
    try { return global.matchMedia('(prefers-color-scheme: light)').matches; } catch (e) { return false; }
  }
  var lastBars = '';
  function systemBars() {
    if (!on() || !NC.bridge.setSystemBars) return;
    var light = isLight();
    var bg = global.getComputedStyle(doc.body).getPropertyValue('--md-surface').trim();
    var key = light + bg;
    if (key === lastBars) return;
    lastBars = key;
    NC.bridge.setSystemBars(light, bg);
  }

  function hex(h) {
    h = String(h || '').replace('#', '');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  function toHex(c) {
    return '#' + c.map(function (v) { return ('0' + Math.round(v).toString(16)).slice(-2); }).join('');
  }
  /* a share of the way from colour a to colour b */
  function mix(a, b, t) {
    var x = hex(a), y = hex(b);
    return toHex([0, 1, 2].map(function (i) { return x[i] + (y[i] - x[i]) * t; }));
  }
  function rgba(h, a) { var c = hex(h); return 'rgba(' + c[0] + ', ' + c[1] + ', ' + c[2] + ', ' + a + ')'; }

  /* Android tones: 0 (white) … 1000 (black); 100 ≈ M3 tone 90, 900 ≈ tone 10. */
  function roles(p, light) {
    var a1 = p.a1, a2 = p.a2, n1 = p.n1, n2 = p.n2;
    if (light) {
      return {
        primary: a1[600], 'on-primary': a1[0], 'primary-container': a1[100], 'on-primary-container': a1[900],
        'secondary-container': a2[100], 'on-secondary-container': a2[900],
        surface: n1[10], 'surface-container-lowest': n1[0], 'surface-container-low': mix(n1[10], n1[50], .5),
        'surface-container': n1[50], 'surface-container-high': mix(n1[50], n1[100], .5), 'surface-container-highest': n1[100],
        'on-surface': n1[900], 'on-surface-variant': n2[700], outline: n2[500], 'outline-variant': n2[200],
        'inverse-surface': n1[800], 'inverse-on-surface': n1[50], 'inverse-primary': a1[200],
        'state-hover': rgba(n1[900], .08), 'state-press': rgba(n1[900], .12),
        'primary-12': rgba(a1[600], .12), 'primary-24': rgba(a1[600], .24)
      };
    }
    return {
      primary: a1[200], 'on-primary': a1[800], 'primary-container': a1[700], 'on-primary-container': a1[100],
      'secondary-container': a2[700], 'on-secondary-container': a2[100],
      surface: mix(n1[900], n1[1000], .4), 'surface-container-lowest': mix(n1[900], n1[1000], .6),
      'surface-container-low': n1[900], 'surface-container': mix(n1[900], n1[800], .2),
      'surface-container-high': mix(n1[900], n1[800], .6), 'surface-container-highest': mix(n1[800], n1[700], .2),
      'on-surface': n1[100], 'on-surface-variant': n2[200], outline: n2[400], 'outline-variant': n2[700],
      'inverse-surface': n1[100], 'inverse-on-surface': n1[800], 'inverse-primary': a1[600],
      'state-hover': rgba(n1[100], .08), 'state-press': rgba(n1[100], .12),
      'primary-12': rgba(a1[200], .12), 'primary-24': rgba(a1[200], .24)
    };
  }
  var ROLE_KEYS = Object.keys(roles({ a1: {}, a2: {}, n1: {}, n2: {} }, false));

  function paletteSetting() {
    try { return global.localStorage.getItem('nc.palette') || 'brand'; } catch (e) { return 'brand'; }
  }
  M3.dynamicAvailable = function () { return !!NC.bridge.systemPalette && !!NC.bridge.systemPalette(); };
  M3.applyPalette = function () {
    var st = doc.body.style;
    var p = paletteSetting() === 'system' && NC.bridge.systemPalette ? NC.bridge.systemPalette() : null;
    if (!on() || !p) {
      ROLE_KEYS.forEach(function (k) { st.removeProperty('--md-' + k); });
    } else {
      var r = roles(p, isLight());
      ROLE_KEYS.forEach(function (k) { if (r[k]) st.setProperty('--md-' + k, r[k]); });
    }
    lastBars = '';
    systemBars();
  };
  M3.setPalette = function (v) {
    try { global.localStorage.setItem('nc.palette', v === 'system' ? 'system' : 'brand'); } catch (e) { /* только на сеанс */ }
    M3.applyPalette();
  };

  /* ============ init ============ */
  function init() {
    doc.addEventListener('pointerdown', ripple, { passive: true });
    doc.addEventListener('scroll', onScroll, { capture: true, passive: true });
    watchBody();
    if (on()) {
      dockFabs();
      var sync = doc.querySelector('#sidebar nav button[data-view="sync"]');
      sync.className = 'ghost';
      sync.querySelector('.nav-label').classList.remove('nav-label');
      sync.querySelector('svg').setAttribute('class', 'btn-ico');
      sync.onclick = function () { App.navigate('sync'); };
      doc.querySelector('.settings-col .view-title').after(sync);
    }
    /* App.applyTheme changes data-theme: palette and bars follow */
    var applyTheme = App.applyTheme;
    App.applyTheme = function (v) {
      applyTheme(v);
      M3.applyPalette();
    };
    try {
      global.matchMedia('(prefers-color-scheme: light)').addEventListener('change', M3.applyPalette);
    } catch (e) { /* old WebView */ }
    M3.applyPalette();
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof globalThis !== 'undefined' ? globalThis : this);
