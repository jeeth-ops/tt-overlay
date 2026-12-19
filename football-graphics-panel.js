/* ================================================================
   ⚽ AllSportsLive football graphics — the operator's panel
   (football-graphics.html). The rules it shares with the overlay and the
   server live in football-graphics.js (window.FootballGraphics).

   It sends commands over socket.io (/football-graphics) and edits teams,
   players, photos, videos and line-ups over REST (/api/football/...).
   What is on air is the server's word; ON AIR comes from what the
   programme overlays report (fg:output), never from a button press.
   Player photos and videos belong to the player's stable ID.
   ================================================================ */
(function () {
  'use strict';
  const G = window.FootballGraphics;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.prototype.slice.call((r || document).querySelectorAll(s));
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const cssEsc = (s) => (window.CSS && CSS.escape ? CSS.escape(String(s)) : String(s).replace(/["\\]/g, '\\$&'));
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  };
  const PANES = ['scoreboard', 'intro', 'lineup', 'videos', 'formation', 'corner', 'freekick', 'handball', 'penalty', 'setup'];
  const DURS = [null, 5, 8, 10, 12, 15, 20, 30, 45, 60, 90, 120];
  const VIDEO_MAX = 250 * 1024 * 1024;
  const SP = {
    corner: { title: 'Corner kick', sub: 'The taker and the corner it is taken from — and, only if you choose them, the target, the delivery and players on the pitch.' },
    freekick: { title: 'Free kick', sub: 'Direct or indirect, where the ball is, the wall at 9.15 m and the distance to goal — each only as you set it.' },
    handball: { title: 'Handball', sub: 'The referee’s decision as you enter it: a direct free kick or a penalty kick, a card, and VAR.' },
    penalty: { title: 'Penalty kick', sub: 'The taker against the goalkeeper. An outcome appears only when you choose one — and never changes the score.' }
  };

  /* ---------------------------------------------------------- state */
  const S = {
    matchId: null, view: null, key: null, mine: null,
    score: G.cleanScore({}), clock: G.cleanClock({}), air: G.publicAir(G.idle(0), 0), outputs: [],
    socket: null, joined: false, everJoined: false,
    pane: store.get('fg_pane', 'scoreboard'), forms: null,
    draft: { A: null, B: null },
    side: { videos: 'A', formation: 'A' },
    place: { corner: 'att', freekick: 'ball' }, markNo: { corner: '', freekick: '' },
    editing: null, luSig: '',
    preview: { scene: null, data: null, sb: null, id: 0, rev: 0, sbReplay: 0 }, pvwReady: false
  };
  const U = {};   // playerId → { pct }: the video uploads running now

  /* ---------------------------------------------------------- appearance (automatic, light, dark) */
  const Theme = {
    mode: store.get('fg_theme', 'auto'),
    mq: window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null,
    apply() {
      const dark = this.mode === 'dark' || (this.mode !== 'light' && !!(this.mq && this.mq.matches));
      document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
      const m = $('meta[name="theme-color"]');
      if (m) m.setAttribute('content', dark ? '#0b0d12' : '#f2f2f7');
      const b = $('#themeBtn');
      if (b) b.title = 'Appearance: ' + (this.mode === 'auto' ? 'automatic' : this.mode);
    },
    next() {
      this.mode = this.mode === 'auto' ? 'dark' : this.mode === 'dark' ? 'light' : 'auto';
      store.set('fg_theme', this.mode);
      this.apply();
      toast('Appearance: ' + (this.mode === 'auto' ? 'automatic, as the device' : this.mode));
    }
  };
  Theme.apply();
  if (Theme.mq) {
    const f = () => Theme.apply();
    if (Theme.mq.addEventListener) Theme.mq.addEventListener('change', f); else if (Theme.mq.addListener) Theme.mq.addListener(f);
  }

  /* ---------------------------------------------------------- sign-in (Firebase, as the other AllSportsLive panels) */
  const firebaseConfig = {
    apiKey: 'AIzaSyAYc_bEB9C4RhhLhPBEJsJRFRUppcR45yo',
    authDomain: 'auth.allsportslivestreams.com',
    projectId: 'scorvix-faf0e',
    storageBucket: 'scorvix-faf0e.firebasestorage.app',
    messagingSenderId: '725629580596',
    appId: '1:725629580596:web:7737847e7194650f276161'
  };
  const Auth = { user: null, fb: null };
  let authReady;
  Auth.ready = new Promise((r) => { authReady = r; });
  try {
    if (window.firebase) {
      if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
      Auth.fb = firebase.auth();
      let first = true;
      Auth.fb.onAuthStateChanged((u) => {
        const prev = Auth.user ? Auth.user.uid : null;
        Auth.user = u || null;
        renderAcct();
        if (first) { first = false; authReady(Auth.user); return; }
        if (prev !== (u ? u.uid : null)) route(true);
      });
      if (Auth.fb.onIdTokenChanged) {
        // a refreshed token is handed to the live connection, so a long match never loses it
        Auth.fb.onIdTokenChanged((u) => {
          if (!u || !S.socket) return;
          u.getIdToken().then((t) => { if (S.socket) { S.socket.auth = { idToken: t }; S.socket.emit('fg:auth', { idToken: t }); } }).catch(() => {});
        });
      }
    } else authReady(null);
  } catch (e) { console.warn('[football-graphics] sign-in unavailable', e); authReady(null); }
  function token(force) {
    return Auth.ready.then(() => (Auth.fb && Auth.fb.currentUser ? Auth.fb.currentUser.getIdToken(!!force) : null)).catch(() => null);
  }
  function signIn() {
    if (!Auth.fb) { toast('Sign-in is not available right now — reload the page', 'err'); return; }
    const p = new firebase.auth.GoogleAuthProvider();
    if (p.setCustomParameters) p.setCustomParameters({ prompt: 'select_account' });
    Auth.fb.signInWithPopup(p).catch((e) => {
      if (/popup-closed|cancelled-popup/.test((e && e.code) || '')) return null;
      return Auth.fb.signInWithRedirect(p);
    }).catch(() => toast('Sign-in did not finish — try again', 'err'));
  }
  function signOut() { if (Auth.fb) Auth.fb.signOut().catch(() => {}); }

  /* ---------------------------------------------------------- the API */
  async function api(method, url, body) {
    const go = async (force) => {
      const tok = await token(force);
      const h = {};
      if (tok) h.Authorization = 'Bearer ' + tok;
      if (body !== undefined) h['Content-Type'] = 'application/json';
      const r = await fetch(url, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      return { ok: r.ok && j.success !== false, status: r.status, json: j };
    };
    try {
      const r = await go(false);
      return r.status === 401 ? await go(true) : r;
    } catch (e) {
      return { ok: false, status: 0, json: { error: 'No connection — check the internet and try again' } };
    }
  }
  const errOf = (r, d) => (r && r.json && r.json.error) || d || 'Not done — try again';
  const mid = () => encodeURIComponent(S.matchId || '');

  // A player's video goes up as the file itself (never as text in the
  // database), streamed with its progress shown on the player's row.
  const VIDEO_EXT = { mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime', webm: 'video/webm' };
  function videoType(file) {
    const t = String(file.type || '').toLowerCase();
    if (['video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v'].indexOf(t) >= 0) return t;
    return VIDEO_EXT[String(file.name || '').split('.').pop().toLowerCase()] || null;
  }
  async function uploadVideo(pid, file, ctx) {
    const type = videoType(file);
    if (!type) { toast('Choose an MP4, MOV or WebM video (H.264)', 'err'); return; }
    if (file.size > VIDEO_MAX) { toast('That video is over 250 MB — trim or compress it first', 'err'); return; }
    if (U[pid]) return;
    const tok = await token(false);
    U[pid] = { pct: 0 };
    ctx.render();
    const res = await new Promise((resolve) => {
      const x = new XMLHttpRequest();
      x.open('PUT', '/api/football/players/' + encodeURIComponent(pid) + '/video');
      if (tok) x.setRequestHeader('Authorization', 'Bearer ' + tok);
      x.setRequestHeader('Content-Type', type);
      x.setRequestHeader('X-File-Name', encodeURIComponent(file.name || 'video').slice(0, 240));
      x.upload.onprogress = (e) => { if (e.lengthComputable && U[pid]) { U[pid].pct = e.loaded / e.total; paintUpload(pid); } };
      x.upload.onload = () => { if (U[pid]) { U[pid].pct = 1; paintUpload(pid); } };
      x.onload = () => {
        let j = {};
        try { j = JSON.parse(x.responseText); } catch (e) { /* not JSON */ }
        resolve({ ok: x.status >= 200 && x.status < 300 && j.success !== false, json: j });
      };
      x.onerror = () => resolve({ ok: false, json: { error: 'The upload stopped — check the connection and try again' } });
      x.onabort = () => resolve({ ok: false, json: { error: 'The upload was cancelled' } });
      x.send(file);
    });
    delete U[pid];
    if (!res.ok) toast(errOf(res, 'The video could not be uploaded'), 'err');
    else {
      toast('Video ready — it plays whenever this player is picked', 'ok');
      if (res.json.player) ctx.patch(res.json.player);
    }
    await ctx.refresh();
  }
  function paintUpload(pid) {
    const u = U[pid];
    if (!u) return;
    $$('[data-pid="' + cssEsc(pid) + '"]').forEach((row) => {
      const bar = row.querySelector('.prog i');
      if (bar) bar.style.width = Math.round(u.pct * 100) + '%';
      const b = row.querySelector('.badge.proc');
      if (b) b.textContent = u.pct >= 1 ? 'Processing on the server…' : 'Uploading ' + Math.round(u.pct * 100) + '%';
    });
  }
  // a photo or a logo is made small enough on this device before it goes up
  const bytesOf = (d) => Math.floor((d.length - d.indexOf(',') - 1) * 3 / 4);
  // an SVG's own shape (width / height), from its size or its viewBox — 1 when it has neither
  async function svgShape(file) {
    try {
      const tag = (/<svg\b[^>]*>/i.exec(await file.text()) || [''])[0];
      const vb = /viewBox\s*=\s*["']\s*[-\d.e]+[\s,]+[-\d.e]+[\s,]+([\d.e]+)[\s,]+([\d.e]+)/i.exec(tag);
      const size = (k) => { const m = new RegExp('\\s' + k + '\\s*=\\s*["\']\\s*([\\d.]+)(px)?\\s*["\']', 'i').exec(tag); return m ? +m[1] : 0; };
      const w = size('width') || (vb ? +vb[1] : 0), h = size('height') || (vb ? +vb[2] : 0);
      return w > 0 && h > 0 ? w / h : 1;
    } catch (e) { return 1; }
  }
  // an SVG is drawn into a PNG here, at the size the graphics need: what is stored is always a picture
  function readImage(file, maxSide, maxBytes, keepAlpha) {
    const svg = /^image\/svg\+xml$/i.test(file.type || '') || /\.svg$/i.test(file.name || '');
    if (!svg && !/^image\/(png|jpe?g|webp)$/i.test(file.type || '')) return Promise.reject(new Error('Choose a PNG, JPEG, WebP or SVG image'));
    return (svg ? svgShape(file) : Promise.resolve(0)).then((svgAr) => new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        let w = img.naturalWidth || 1, h = img.naturalHeight || 1;
        if (svg) {   // a vector has no pixels of its own: drawn at the size wanted, in its own shape
          const ar = svgAr || (img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 1);
          w = ar >= 1 ? maxSide : maxSide * ar; h = ar >= 1 ? maxSide / ar : maxSide;
        }
        const k = Math.min(1, maxSide / Math.max(w, h));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(w * k));
        c.height = Math.max(1, Math.round(h * k));
        const g = c.getContext('2d');
        if (!keepAlpha) { g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height); }
        g.drawImage(img, 0, 0, c.width, c.height);
        const tries = keepAlpha ? [['image/png'], ['image/webp', 0.92], ['image/webp', 0.8]] : [['image/jpeg', 0.88], ['image/jpeg', 0.78], ['image/jpeg', 0.66]];
        for (let i = 0; i < tries.length; i++) {
          const d = c.toDataURL(tries[i][0], tries[i][1]);
          if (d.indexOf('data:' + tries[i][0]) === 0 && bytesOf(d) <= maxBytes) { resolve(d); return; }
        }
        reject(new Error('That image is too large — try a smaller one'));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(svg ? 'That SVG could not be drawn — save it as a PNG and try again' : 'That image could not be read')); };
      img.src = url;
    }));
  }
  const LOGO_TYPES = 'image/png,image/jpeg,image/webp,image/svg+xml,.svg';
  // a logo read on this device by the shared rules (the overlays read it the same way):
  // { meta: its size, where it really is, its own plain background; palette; auto colour } or null
  function analyseImage(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const w0 = img.naturalWidth || 0, h0 = img.naturalHeight || 0;
          if (!w0 || !h0) { resolve(null); return; }
          const k = Math.min(1, 96 / Math.max(w0, h0));
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(w0 * k));
          c.height = Math.max(1, Math.round(h0 * k));
          const g = c.getContext('2d');
          g.drawImage(img, 0, 0, c.width, c.height);
          const a = G.analyseLogo(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
          resolve(a ? { meta: G.cleanLogoMeta({ w: w0, h: h0, trim: a.trim, bg: a.bg, alpha: a.alpha }), palette: a.palette, auto: a.auto, rimLight: a.rimLight || 0 } : null);
        } catch (e) { resolve(null); }   // a picture this page may not read
      };
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }
  function pickFile(accept, cb) {
    const i = document.createElement('input');
    i.type = 'file';
    i.accept = accept;
    i.style.display = 'none';
    i.addEventListener('change', () => { const f = i.files && i.files[0]; i.remove(); if (f) cb(f); });
    document.body.appendChild(i);
    i.click();
  }

  /* ---------------------------------------------------------- toasts, sheets, confirmations */
  function toast(msg, kind) {
    const host = $('#toasts');
    if (!host) return;
    const t = document.createElement('div');
    t.className = 'toast' + (kind ? ' ' + kind : '');
    t.textContent = msg;
    host.appendChild(t);
    while (host.children.length > 3) host.removeChild(host.firstChild);
    setTimeout(() => { t.style.transition = 'opacity .3s'; t.style.opacity = '0'; setTimeout(() => t.remove(), 320); }, kind === 'err' ? 5200 : 2600);
  }
  function sheet(title, body, opts) {
    opts = opts || {};
    const scrim = document.createElement('div');
    scrim.className = 'scrim';
    scrim.innerHTML = `<div class="sheet${opts.wide ? ' wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">` +
      `<div class="sheet-h glass"><h3>${esc(title)}</h3>${opts.noClose ? '' : `<button class="btn sm" type="button" data-close>${esc(opts.closeLabel || 'Done')}</button>`}</div>` +
      `<div class="sheet-b">${body}</div>${opts.foot ? `<div class="sheet-f">${opts.foot}</div>` : ''}</div>`;
    document.body.appendChild(scrim);
    const before = document.activeElement;
    let closed = false;
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
    function close() {
      if (closed) return;
      closed = true;
      scrim.classList.remove('show');
      document.removeEventListener('keydown', onKey, true);
      setTimeout(() => scrim.remove(), 220);
      if (opts.onClose) opts.onClose();
      if (before && before.focus) { try { before.focus(); } catch (e) { /* gone */ } }
    }
    document.addEventListener('keydown', onKey, true);
    scrim.addEventListener('mousedown', (e) => { if (e.target === scrim && !opts.sticky) close(); });
    scrim.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) close(); });
    requestAnimationFrame(() => { scrim.classList.add('show'); const f = scrim.querySelector('[autofocus]'); if (f) f.focus(); });
    return { el: scrim.querySelector('.sheet'), close };
  }
  function confirmBox(title, text, okLabel, danger, cancelLabel) {
    return new Promise((resolve) => {
      let yes = false;
      const s = sheet(title, `<p style="margin:0;color:var(--text2)">${esc(text)}</p>`, {
        noClose: true,
        foot: `<button class="btn" type="button" data-close>${esc(cancelLabel || 'Cancel')}</button><button class="btn ${danger ? 'danger' : 'primary'}" type="button" data-ok>${esc(okLabel || 'OK')}</button>`,
        onClose: () => resolve(yes)
      });
      s.el.querySelector('[data-ok]').addEventListener('click', () => { yes = true; s.close(); });
    });
  }
  async function busy(btn, fn) {
    if (btn && btn.classList) btn.classList.add('busy');
    try { return await fn(); } finally { if (btn && btn.classList) btn.classList.remove('busy'); }
  }
  function copyText(text) {
    const ok = () => toast('Link copied', 'ok');
    const fallback = () => {
      const t = document.createElement('textarea');
      t.value = text;
      t.style.position = 'fixed';
      t.style.opacity = '0';
      document.body.appendChild(t);
      t.select();
      try { document.execCommand('copy'); ok(); } catch (e) { toast('Select the link and copy it', 'err'); }
      t.remove();
    };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(ok, fallback);
    else fallback();
  }

  /* ---------------------------------------------------------- small helpers */
  function inkOf(hex) {
    const n = parseInt(String(hex || '#000000').slice(1), 16) || 0;
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.62 ? '#111111' : '#ffffff';
  }
  const initials = (name) => String(name || '?').trim().split(/\s+/).map((w) => w[0] || '').join('').slice(0, 2).toUpperCase();
  function crest(t, cls) {
    if (!t) return '';
    const c = (t.colors && t.colors.primary) || '#3a3f4b';
    return t.logo ? `<span class="crest ${cls || ''}"><img src="${esc(t.logo)}" alt=""></span>`
      : `<span class="crest ${cls || ''}" style="background:${esc(c)};color:${inkOf(c)}">${esc(t.shortName || initials(t.name))}</span>`;
  }
  // a logo as the graphics draw it: its empty margin left out, its own shape, the same visual weight
  // in its box (boxAr wide), on the box's background — white, a colour, or none (the board shows through)
  /* the Outline look, drawn by the same code as the graphics (G.outlineLogo),
     once per logo: a preview shows the logo on nothing until it is ready,
     then its picture is swapped in where it stands */
  const outlines = new Map();   // url|trim -> { src, pad } | 'busy' | 'no'
  function outlineFor(url, t) {
    const key = url + '|' + t.join(',');
    if (outlines.has(key)) return outlines.get(key);
    outlines.set(key, 'busy');
    const img = new Image();
    img.onload = () => {
      let o = 'no';
      try {
        const r = G.outlineLogo(img, t, (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; });
        if (r) o = { src: r.canvas.toDataURL('image/png'), pad: r.pad };
      } catch (e) { o = 'no'; }   // a picture this page may not read
      outlines.set(key, o);
      if (o !== 'no') document.querySelectorAll('img[data-ol]').forEach((im) => { if (im.getAttribute('data-ol') === key) placeOutline(im, o); });
    };
    img.onerror = () => outlines.set(key, 'no');
    img.src = url;
    return 'busy';
  }
  function placeOutline(im, o) {
    const w = +im.getAttribute('data-w'), h = +im.getAttribute('data-h');
    im.src = o.src;
    Object.assign(im.style, { left: (-o.pad[0] * w).toFixed(1) + 'px', top: (-o.pad[1] * h).toFixed(1) + 'px', width: (w * (1 + 2 * o.pad[0])).toFixed(1) + 'px', height: (h * (1 + 2 * o.pad[1])).toFixed(1) + 'px' });
    im.removeAttribute('data-ol');
  }
  function logoPreview(url, meta, bg, fb, px, boxAr, k) {
    px = px || 64; boxAr = boxAr || 1; k = k || 0.66;
    const ol = bg === 'outline';
    const bw = Math.round(px * boxAr), none = bg === 'none' || ol;
    const style = `width:${bw}px;height:${px}px;border-radius:${Math.round(px * 0.22)}px;` + (none ? '' : `background:${esc(G.logoBg(bg))};`);
    if (!url) {
      const c = (fb && fb.color) || '#3a3f4b';
      return `<span class="lgp mono" style="${style}background:${esc(c)};color:${G.inkFor(c)};font-size:${Math.round(px * 0.3)}px">${esc((fb && fb.text) || '')}</span>`;
    }
    let inner;
    if (meta && meta.w && meta.h) {
      const t = meta.trim || [0, 0, 1, 1], ar = (meta.w * t[2]) / (meta.h * t[3]);
      const room = none ? G.LOGO_ROOM : 1;   // as the graphics fit a logo with no box
      const f = G.logoFit(bw * room, px * room, ar, k / (room * room)), W = f.w / t[2], H = f.h / t[3];
      const o = ol ? outlineFor(url, t) : null;
      const pic = o && o.src
        ? `<img src="${esc(o.src)}" alt="" style="left:${(-o.pad[0] * f.w).toFixed(1)}px;top:${(-o.pad[1] * f.h).toFixed(1)}px;width:${(f.w * (1 + 2 * o.pad[0])).toFixed(1)}px;height:${(f.h * (1 + 2 * o.pad[1])).toFixed(1)}px">`
        : `<img src="${esc(url)}" alt="" style="width:${W.toFixed(1)}px;height:${H.toFixed(1)}px;left:${(-t[0] * W).toFixed(1)}px;top:${(-t[1] * H).toFixed(1)}px"` +
          (o === 'busy' ? ` data-ol="${esc(url + '|' + t.join(','))}" data-w="${f.w}" data-h="${f.h}"` : '') + '>';
      inner = `<span class="lfit" style="left:${((bw - f.w) / 2).toFixed(1)}px;top:${((px - f.h) / 2).toFixed(1)}px;width:${f.w}px;height:${f.h}px">${pic}</span>`;
    } else {   // not read yet: kept whole in a square of the same weight
      const f = G.logoFit(bw, px, 1, k);
      inner = `<img class="ctn" src="${esc(url)}" alt="" style="width:${f.w}px;height:${f.h}px">`;
    }
    return `<span class="lgp${none ? ' see' : ''}${ol ? ' ol' : ''}" style="${style}">${inner}</span>`;
  }
  // the emblem's box on the board: wider for a wide mark, as the overlay draws it
  const embAr = (meta) => { const t = meta && meta.trim ? meta.trim : [0, 0, 1, 1]; const ar = meta && meta.w && meta.h ? (meta.w * t[2]) / (meta.h * t[3]) : 1; return Math.max(1, Math.min(1.75, ar * 0.85)); };
  // a background choice → the stored value (white, a colour, outline, none)
  const bgKind = (v) => (v === 'none' || v === 'outline' ? v : String(v || '#ffffff').toLowerCase() === '#ffffff' ? 'white' : 'colour');
  const EMBLEM_CHOICES = [['nfl', 'NFL (default)'], ['custom', 'Uploaded'], ['none', 'None']];
  const BG_CHOICES = [['white', 'White'], ['colour', 'Colour'], ['outline', 'Outline'], ['none', 'None']];
  // a see-through logo just uploaded: the Outline look, unless a look other than the default was chosen
  const seeThrough = (meta) => !!(meta && meta.alpha && !meta.bg);
  // the look a see-through logo gets by itself: the Outline — or None when its own
  // edge is mostly white (white lettering would run into a white line). Only in
  // place of the default White box, unless its background was just taken out.
  const lookFor = (a, cur, cut) => (!a || !seeThrough(a.meta) || (!cut && bgKind(cur) !== 'white') ? cur : a.rimLight >= 0.35 ? 'none' : 'outline');
  const LOOK_NAME = { none: 'None', outline: 'Outline' };
  /* a logo saved on its own plain or shaded background (a screenshot, a logo cut
     from a poster): G.removeGround takes that background out, edges inwards, and
     the result is a PNG with a see-through background — null when the picture
     has no such background (it is see-through already, or its colour running to
     the edges is the design: a flag, a tile) */
  function cutGround(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const w = img.naturalWidth, h = img.naturalHeight;
          if (!w || !h) { resolve(null); return; }
          const k = Math.min(1, 512 / Math.max(w, h)), c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
          const g = c.getContext('2d');
          g.drawImage(img, 0, 0, c.width, c.height);
          const d = g.getImageData(0, 0, c.width, c.height), r = G.removeGround(d.data, c.width, c.height);
          if (!r) { resolve(null); return; }
          d.data.set(r.px);
          g.putImageData(d, 0, 0);
          const u = c.toDataURL('image/png');
          resolve(u.indexOf('data:image/png') === 0 && bytesOf(u) <= 580 * 1024 ? u : null);
        } catch (e) { resolve(null); }   // a picture this page may not read
      };
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }
  // a new picture with its own background: asked once whether to take it out
  async function offerCut(d) {
    const cut = await cutGround(d);
    if (!cut) return { d, cut: false };
    const yes = await confirmBox('Remove the logo’s background?',
      'This picture has its own plain or shaded background round the logo, right to its edges (like a screenshot). Remove it and only the logo shows: on the graphics it stands on the board itself, with no box or rectangle round it.',
      'Remove background', false, 'Keep it');
    return yes ? { d: cut, cut: true } : { d, cut: false };
  }
  const NO_GROUND = 'There is no plain background round this logo to take out — its colour at the edges is part of the design. A PNG with a see-through background works best.';
  function face(p, color) {
    const c = color || '#3a3f4b';
    return `<div class="face" style="background:${esc(c)};color:${inkOf(c)}">${p.photo ? `<img src="${esc(p.photo)}" alt="" loading="lazy">` : esc(p.number || initials(p.name))}</div>`;
  }
  const posName = (p) => G.POSITIONS[p.position] || 'No position';
  const pLabel = (p) => (p.number ? '#' + p.number + ' ' : '') + p.name + (p.position ? ' · ' + p.position : '');
  const shortOf = (p) => p.display || String(p.name || '').trim().split(/\s+/).slice(-1)[0].toUpperCase();
  const posOptions = (sel) => '<option value="">Position</option>' + Object.keys(G.POSITIONS).map((k) => `<option value="${k}"${k === sel ? ' selected' : ''}>${k} · ${esc(G.POSITIONS[k])}</option>`).join('');
  function fmtDur(s) { if (!s) return ''; s = Math.round(s); return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
  function ago(ms) {
    if (!ms) return '';
    const d = Date.now() - ms;
    if (d < 60000) return 'just now';
    if (d < 3600000) return Math.round(d / 60000) + ' min ago';
    if (d < 86400000) return Math.round(d / 3600000) + ' h ago';
    return new Date(ms).toLocaleDateString();
  }
  function parseClock(s) {
    const m = /^\s*(\d{1,3})(?:[:.](\d{1,2}))?\s*$/.exec(String(s || ''));
    if (!m) return null;
    const sec = m[2] != null ? +m[2] : 0;
    if (sec > 59) return null;
    const ms = (+m[1] * 60 + sec) * 1000;
    return ms <= 200 * 60000 ? ms : null;
  }
  // the server's time: round trips timed on this device's steady clock — never its wall clock, which
  // can be set or jump — and the tightest one wins (the overlays do the same, so both read alike)
  const ST = new G.ServerTime();
  const serverNow = () => { const t = ST.now(); return isNaN(t) ? Date.now() : t; };
  const minuteNow = () => G.clockView(S.clock, serverNow()).minute;
  const teamOf = (side) => (S.view && S.view.teams && S.view.teams[side]) || { name: side === 'A' ? 'Home' : 'Away', colors: { primary: '#3a3f4b' } };
  const teamColor = (side) => (teamOf(side).colors || {}).primary || '#3a3f4b';
  const sideName = (side) => teamOf(side).name;
  const byOrder = (a, b) => (a.order || 0) - (b.order || 0) || (parseInt(a.number, 10) || 999) - (parseInt(b.number, 10) || 999) || String(a.name).localeCompare(String(b.name));
  function teamPlayers(side) {
    const P = (S.view && S.view.players) || {};
    return Object.keys(P).map((k) => P[k]).filter((p) => p.team === side).sort(byOrder);
  }
  const onAir = (scene) => !!(S.air && S.air.gfx && S.air.gfx.scene === scene);
  const reqId = () => 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const overlayUrl = (extra) => location.origin + '/football-graphics-overlay?match=' + encodeURIComponent(S.matchId || '') + '&key=' + encodeURIComponent(S.key || '') + (extra || '');

  /* ---------------------------------------------------------- the operator's forms (kept per match on this device) */
  function defaults() {
    return {
      intro: { then: 'none', pace: 'standard', dur: G.SCENES.intro.def },
      lineup: { team: 'A', list: 'xi', view: 'intro', playerId: null, auto: { on: false, every: 8 }, video: { sound: false, loop: true }, dur: null },
      corner: { team: 'A', takerId: null, side: 'L', target: null, targetId: null, trajectory: false, markers: [], time: '', media: 'auto', dur: G.SCENES.corner.def },
      freekick: { team: 'A', takerId: null, kind: 'direct', zone: 'C', dist: 22, showDist: false, ball: null, wall: 0, target: null, targetId: null, trajectory: false, markers: [], time: '', media: 'auto', dur: G.SCENES.freekick.def },
      handball: { team: 'A', playerId: null, time: '', decision: 'dfk', card: 'none', var: 'none', media: 'auto', dur: G.SCENES.handball.def },
      penalty: { team: 'A', takerId: null, keeperId: null, time: '', outcome: null, media: 'auto', dur: G.SCENES.penalty.def }
    };
  }
  function loadForms(id) {
    const d = defaults(), saved = store.get('fg_forms_' + id, {}) || {};
    Object.keys(d).forEach((k) => { if (saved[k] && typeof saved[k] === 'object') d[k] = Object.assign(d[k], saved[k]); });
    d.lineup.auto = Object.assign({ on: false, every: 8 }, d.lineup.auto);
    d.lineup.video = Object.assign({ sound: false, loop: true }, d.lineup.video);
    ['corner', 'freekick'].forEach((k) => { if (!Array.isArray(d[k].markers)) d[k].markers = []; });
    return d;
  }
  function saveForms() { if (S.matchId && S.forms) store.set('fg_forms_' + S.matchId, S.forms); }

  // a scene's data from its form, as the server and the overlay take it (null: not ready)
  function sceneData(scene, extra) {
    const F = Object.assign({}, S.forms[scene], extra || {});
    if (scene === 'intro') {
      if (!teamOf('A').teamId || !teamOf('B').teamId) { toast('Choose both teams under Setup first', 'err'); return null; }
      return G.cleanData('intro', { then: F.then, pace: F.pace });
    }
    const t = teamOf(F.team);
    if (!t.teamId) { toast(`Choose the ${F.team === 'A' ? 'home' : 'away'} team under Setup first`, 'err'); return null; }
    if (scene === 'lineup') {
      const lu = S.view.lineups[F.team];
      if (!G.orderOf(lu, 'xi').length && !G.orderOf(lu, 'subs').length) { toast(`Pick ${t.name}’s starting XI first — Team line-up → Edit the line-up`, 'err'); return null; }
      const list = F.view === 'formation' ? 'xi' : F.list;
      const order = G.orderOf(lu, list);
      if (!order.length) { toast(list === 'subs' ? `${t.name} has no substitutes listed` : `${t.name} has no starting XI yet`, 'err'); return null; }
      const pid = order.indexOf(F.playerId) >= 0 ? F.playerId : order[0];
      return G.cleanData('lineup', { team: F.team, view: F.view, list: F.view === 'formation' ? F.list : list, playerId: pid, auto: { on: !!F.auto.on, every: F.auto.every }, video: { state: 'play', sound: !!F.video.sound, loop: F.video.loop !== false } });
    }
    if (scene === 'freekick') {
      const ball = F.ball || G.zoneSpot(F.zone, F.dist);
      return G.cleanData('freekick', {
        team: F.team, takerId: F.takerId, kind: F.kind, zone: F.zone, ball, distance: F.showDist ? G.distanceToGoal(ball) : null,
        wall: F.wall, targetId: F.targetId, target: F.target, trajectory: F.trajectory, markers: F.markers, time: F.time, media: F.media
      });
    }
    const d = Object.assign({}, F);
    delete d.dur;
    return G.cleanData(scene, d);
  }
  function extraFor(scene, view) { return scene === 'lineup' && view === 'formation' ? { view: 'formation', team: S.side.formation } : null; }

  /* ---------------------------------------------------------- commands (the server decides; the overlays report) */
  function emit(ev, payload, ms) {
    return new Promise((resolve) => {
      const s = S.socket;
      if (!s || !s.connected || !S.joined) { resolve({ ok: false, error: 'Not connected — wait for “Live” in the top bar, then try again' }); return; }
      let done = false;
      const t = setTimeout(() => { if (!done) { done = true; resolve({ ok: false, timeout: true, error: 'No answer from the server — look at the Program monitor before pressing again' }); } }, ms || 10000);
      s.emit(ev, payload, (r) => { if (done) return; done = true; clearTimeout(t); resolve(r || { ok: false }); });
    });
  }
  async function cmd(c, quiet) {
    const r = await emit('fg:cmd', { matchId: S.matchId, cmd: c });
    if (r && r.air) setAir(r.air);
    if (!r.ok && !quiet) toast(r.error || 'Not done — try again', 'err');
    return r;
  }
  async function scoreCmd(c) {
    const r = await emit('fg:score', { matchId: S.matchId, cmd: c });
    if (r && r.score) setScore(r.score);
    if (!r.ok) toast(r.error || 'Not done — try again', 'err');
    return r;
  }
  async function clockCmd(c) {
    const r = await emit('fg:clock', { matchId: S.matchId, cmd: c });
    if (r && r.clock) setClock(r.clock);
    if (!r.ok) toast(r.error || 'Not done — try again', 'err');
    return r;
  }
  async function takeScene(scene, view) {
    const data = sceneData(scene, extraFor(scene, view));
    if (!data) return null;
    // the same graphic already up changes in place — no second entrance
    if (onAir(scene)) {
      // the video keeps playing where it is, and auto-advance keeps its turn
      if (scene === 'lineup') { delete data.video.nonce; delete data.auto.at; }
      return cmd({ action: 'update', id: S.air.gfx.id, data });
    }
    const F = S.forms[scene];
    return cmd({ action: 'take', scene, data, durationSec: F.dur == null ? null : F.dur, reqId: reqId() });
  }
  function hideScene(scene) { if (onAir(scene)) return cmd({ action: 'stop', id: S.air.gfx.id }); toast('It is not on air'); return null; }
  function replayScene(scene) { if (onAir(scene)) return cmd({ action: 'replay', id: S.air.gfx.id }); toast('It is not on air'); return null; }
  function setDuration(scene, val) {
    const d = val === '' || val == null ? null : +val;
    S.forms[scene].dur = d;
    saveForms();
    if (onAir(scene)) cmd({ action: 'duration', id: S.air.gfx.id, durationSec: d });
  }
  async function setPeriod(p) {
    if (p === S.clock.period) return null;
    const label = G.PERIODS[p].label;
    if (S.clock.running && !(await confirmBox('Move to ' + label + '?', 'The clock is running. A half starts from its own kick-off time; a break stops the clock where it is.', 'Move to ' + label))) return null;
    return clockCmd({ op: 'period', period: p });
  }

  /* ---------------------------------------------------------- the preview monitor (this panel only, never on air) */
  function pushPreview() {
    const f = $('#pvw');
    if (!S.pvwReady || !f || !f.contentWindow) return;
    const P = S.preview;
    const air = { seq: 0, sb: { layout: P.sb, replay: P.sbReplay }, gfx: P.scene ? { id: 'pv' + P.id, scene: P.scene, data: P.data, rev: P.rev, replay: 0 } : null };
    f.contentWindow.postMessage({ type: 'fg-preview', air }, location.origin);
  }
  function previewScene(scene, view) {
    const data = sceneData(scene, extraFor(scene, view));
    if (!data) return;
    const P = S.preview;
    if (P.scene === scene) P.rev++; else { P.id++; P.rev = 1; }
    P.scene = scene;
    P.data = data;
    P.sb = S.air && S.air.sb ? S.air.sb.layout : null;
    pushPreview();
    paintPreviewLabel();
    showMon('pvw');
  }
  function previewSb(layout) {
    const P = S.preview;
    P.scene = null; P.data = null; P.sb = layout; P.sbReplay++;
    pushPreview();
    paintPreviewLabel();
    showMon('pvw');
  }
  function previewClear() {
    const P = S.preview;
    P.scene = null; P.data = null; P.sb = null;
    pushPreview();
    paintPreviewLabel();
  }
  function afterFormChange(scene) { if (S.preview.scene === scene) previewScene(scene, S.preview.data && S.preview.data.view === 'formation' && scene === 'lineup' ? 'formation' : null); }
  function paintPreviewLabel() {
    const P = S.preview, l = $('#pvwLabel');
    if (!l) return;
    l.textContent = P.scene ? G.SCENES[P.scene].label + (P.scene === 'lineup' ? ' · ' + (P.data.view === 'formation' ? 'formation' : P.data.list === 'subs' ? 'substitutes' : 'starting XI') : '')
      : P.sb ? G.LAYOUTS[P.sb] : 'Nothing in preview';
  }
  function showMon(which) {
    const m = $('#monitors');
    if (!m) return;
    m.setAttribute('data-show', which);
    $$('#monSwitch [data-mon]').forEach((b) => b.classList.toggle('on', b.getAttribute('data-mon') === which));
  }

  /* ---------------------------------------------------------- state from the server */
  function setAir(a, force) {
    if (!a || typeof a.seq !== 'number') return;
    if (!force && S.air && a.seq < S.air.seq) return;
    S.air = a;
    syncLineupForm();
    paintAir();
  }
  // while the line-up is on air its controls show what is live (auto-advance moves on its own)
  function syncLineupForm() {
    const g = S.air && S.air.gfx;
    if (!g || g.scene !== 'lineup' || !S.forms) return;
    const F = S.forms.lineup, d = g.data || {};
    F.team = d.team || F.team; F.list = d.list || F.list; F.view = d.view || F.view; F.playerId = d.playerId || F.playerId;
    if (d.auto) F.auto = { on: !!d.auto.on, every: d.auto.every || F.auto.every };
    if (d.video) F.video = { sound: !!d.video.sound, loop: d.video.loop !== false };
    saveForms();
  }
  function setView(v) {
    if (!v || !S.matchId) return;
    S.view = v;
    resetDrafts();
    renderAll();
  }
  function setScore(s) { S.score = G.cleanScore(s); paintScore(); }
  function setClock(c) { S.clock = G.cleanClock(c); clockTick(); paintClockCfg(); }
  function resetDrafts() {
    ['A', 'B'].forEach((s) => {
      if (S.draft[s] && S.draft[s].dirty) return;
      S.draft[s] = Object.assign(JSON.parse(JSON.stringify(G.cleanLineup(S.view.lineups && S.view.lineups[s]))), { dirty: false });
    });
  }

  /* ================================================================ RENDERING */
  const row = (label, ctl, hint) => `<div class="row"><div class="lbl">${label}</div><div class="ctl">${ctl}${hint ? `<span class="hint">${hint}</span>` : ''}</div></div>`;
  function seg(f, opts, cur, cls, act) {
    return `<div class="seg${cls || ''}" role="group">` + opts.map((o) => {
      const v = o[0] == null ? '' : String(o[0]);
      const on = v === (cur == null ? '' : String(cur));
      return `<button type="button" ${act ? `data-act="${act}"` : `data-f="${f}"`} data-v="${esc(v)}" class="${on ? 'on' : ''}" aria-pressed="${on}">${esc(o[1])}</button>`;
    }).join('') + '</div>';
  }
  const sw = (f, on, label) => `<label class="switch"><input type="checkbox" data-f="${f}"${on ? ' checked' : ''}${label ? ` aria-label="${esc(label)}"` : ''}><span></span></label>`;
  function playerOptions(side, sel, none, keepers) {
    const P = S.view.players, lu = S.view.lineups[side] || {};
    const all = teamPlayers(side), taken = {}, groups = [];
    const add = (label, ids) => {
      const list = ids.filter((id) => id && P[id] && !taken[id]);
      list.forEach((id) => { taken[id] = 1; });
      if (list.length) groups.push([label, list]);
    };
    if (keepers) add('Goalkeepers', [lu.slots && lu.slots[0]].concat(all.filter((p) => p.position === 'GK').map((p) => p.playerId)));
    add('Starting XI', G.orderOf(lu, 'xi'));
    add('Substitutes', G.orderOf(lu, 'subs'));
    add(groups.length ? 'Rest of the squad' : 'Squad', all.map((p) => p.playerId));
    const o = (id) => `<option value="${esc(id)}"${id === sel ? ' selected' : ''}>${esc(pLabel(P[id]))}</option>`;
    return `<option value="">${esc(none || '— None —')}</option>` + groups.map((g) => `<optgroup label="${esc(g[0])}">${g[1].map(o).join('')}</optgroup>`).join('');
  }
  function actionBar(scene, opts) {
    opts = opts || {};
    const F = S.forms[scene];
    const cur = F.dur == null ? null : F.dur;
    const list = DURS.indexOf(cur) >= 0 ? DURS : DURS.concat([cur]);
    const durs = list.map((d) => `<option value="${d == null ? '' : d}"${d === cur ? ' selected' : ''}>${d == null ? 'Hold' : d + ' s'}</option>`).join('');
    return `<div class="actions glass" data-scene="${scene}"${opts.view ? ` data-view="${opts.view}"` : ''}>
      <span class="status" data-status="${scene}">Off air</span><span class="grow"></span>
      <label class="dur">On screen <select data-act="dur" aria-label="Time on screen">${durs}</select></label>
      <button class="btn pvw" type="button" data-act="preview">Preview</button>
      <button class="btn live" type="button" data-act="take">Take live</button>
      <button class="btn" type="button" data-act="hide">Hide</button>
      <button class="btn" type="button" data-act="replay">Replay</button>
      <button class="btn plain" type="button" data-act="clear" title="Reset this form and the preview — nothing on air changes">Clear</button>
    </div>`;
  }
  const RENDER = {
    scoreboard: paneScoreboard, intro: paneIntro, lineup: paneLineup, videos: paneVideos, formation: paneFormation,
    corner: () => paneSetPiece('corner'), freekick: () => paneSetPiece('freekick'), handball: () => paneSetPiece('handball'), penalty: () => paneSetPiece('penalty'),
    setup: paneSetup
  };
  const paneEl = (name) => $('#panes .pane[data-pane="' + name + '"]');
  // a pane is drawn again from the state — but not under the operator's typing
  function safeRender(name) {
    const el = paneEl(name);
    if (!el || !S.view || !S.forms) return;
    const a = document.activeElement;
    if (a && el.contains(a) && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && /^(text|number|search|url)$/.test(a.type)))) { el.setAttribute('data-dirty', '1'); return; }
    el.removeAttribute('data-dirty');
    el.innerHTML = RENDER[name]();
    paintLive();
  }
  function renderAll() {
    if (!S.view || !S.forms) return;
    renderCrumb();
    PANES.forEach(safeRender);
    paintLive();
  }
  const renderLineupPanes = () => { safeRender('lineup'); safeRender('formation'); };
  function paintLive() { paintStatus(); paintActions(); paintScore(); clockTick(); paintClockCfg(); paintPreviewLabel(); }
  function renderCrumb() {
    const c = $('#crumb');
    if (!c) return;
    if (!S.view) { c.innerHTML = ''; return; }
    const t = S.view.title || (S.view.teams.A.name + ' v ' + S.view.teams.B.name);
    c.innerHTML = `<span>/</span><b>${esc(t)}</b>`;
    document.title = t + ' · Football Graphics';
  }
  function renderAcct() {
    const a = $('#acct');
    if (!a) return;
    a.innerHTML = Auth.user
      ? `<span class="who" title="${esc(Auth.user.email || '')}">${esc(Auth.user.email || 'Signed in')}</span><button class="btn sm" type="button" data-top="signout">Sign out</button>`
      : (Auth.fb ? '<button class="btn sm primary" type="button" data-top="signin">Sign in</button>' : '');
  }

  /* ---------------------------------------------------------- Scoreboard */
  function paneScoreboard() {
    const T = S.view.teams;
    const side = (s) => `<div class="side">${crest(T[s], 'big')}<div class="nm">${esc(T[s].name)}</div><div class="goals" data-goals="${s}">${S.score[s]}</div>
      <div class="ctl"><button class="btn" type="button" data-act="goal" data-team="${s}" data-d="-1" aria-label="Take a goal off ${esc(T[s].name)}">−</button><button class="btn primary" type="button" data-act="goal" data-team="${s}" data-d="1" aria-label="Goal for ${esc(T[s].name)}">+</button></div></div>`;
    const periods = G.PERIOD_ORDER.map((p) => `<button class="btn sm" type="button" data-act="period" data-v="${p}">${esc(G.PERIODS[p].label)}</button>`).join('');
    const adj = [[-60000, '−1:00'], [-10000, '−0:10'], [-1000, '−0:01'], [1000, '+0:01'], [10000, '+0:10'], [60000, '+1:00']].map((a) => `<button class="btn sm" type="button" data-act="clock-adj" data-v="${a[0]}">${a[1]}</button>`).join('');
    const halves = G.HALVES.map((h) => `<option value="${h}">${h}-minute halves</option>`).join('');
    const ets = G.ET_HALVES.map((h) => `<option value="${h}">Extra time ${h} + ${h}</option>`).join('');
    return `
    <div class="pane-h"><h2>Match scoreboard</h2><span class="status" data-status="sb">Off air</span>
      <div class="sub">One scoreboard in two sizes: the large intro board shrinks into the corner scorebug — the same live score and clock, never two boards.</div></div>
    <div class="group"><div class="gh"><h3>On air</h3></div>
      <div class="row"><div class="sbbtns" style="width:100%">
        <button class="btn" type="button" data-act="sb-show" data-v="large"><span>Show large scoreboard</span><small>Bottom centre · staged entrance</small></button>
        <button class="btn" type="button" data-act="sb-show" data-v="compact"><span>Shrink to corner</span><small>Morphs into the corner scorebug</small></button>
        <button class="btn" type="button" data-act="sb-hide"><span>Hide scoreboard</span><small>Plays its exit</small></button>
        <button class="btn" type="button" data-act="sb-replay"><span>Replay animation</span><small>Its entrance again</small></button>
      </div></div>
      ${row('Preview', '<button class="btn pvw sm" type="button" data-act="pv-sb" data-v="large">Large scoreboard</button><button class="btn pvw sm" type="button" data-act="pv-sb" data-v="compact">Corner scorebug</button>')}
    </div>
    <div class="card" style="margin-top:14px"><div class="score-card">${side('A')}
      <div class="score-mid"><div class="clock num" id="clk">00:00</div><div class="period"><span class="run" id="clkRun"></span><span id="clkPer">Pre-match</span></div><button class="btn primary" type="button" data-act="clock-toggle" id="clkBtn">Start clock</button></div>
      ${side('B')}</div></div>
    <div class="group"><div class="gh"><h3>Period</h3></div>
      <div class="row"><div class="btngrid" style="width:100%">${periods}</div></div>
      <div class="row"><div class="ctl"><span class="hint">A half is set to its kick-off time (the 2nd half to ${S.clock.half}:00) — press Start clock at the whistle. A break stops the clock.</span></div></div></div>
    <div class="group"><div class="gh"><h3>Clock</h3></div>
      ${row('Adjust', adj)}
      ${row('Set the clock', '<input type="text" id="setClk" inputmode="numeric" placeholder="mm:ss" maxlength="6" style="width:110px"><button class="btn sm" type="button" data-act="clock-set">Set</button>')}
      ${row('Added time', '<div class="stepper"><button type="button" data-act="added" data-d="-1" aria-label="Less added time">−</button><b class="num" id="addedV">+0</b><button type="button" data-act="added" data-d="1" aria-label="More added time">+</button></div>', 'The fourth official’s board — shown beside the clock in stoppage time.')}
      ${row('Match format', `<select data-act="clock-half" style="width:auto">${halves}</select><select data-act="clock-et" style="width:auto">${ets}</select>`)}
      ${row('Stoppage time', '<label class="switch"><input type="checkbox" data-act="clock-split" aria-label="Show stoppage time beside the clock"><span></span></label>', 'On: 45:00 +2:13 · Off: the clock runs on (47:13)')}
      ${row('Reset', '<button class="btn sm danger" type="button" data-act="clock-reset">Reset the clock</button>')}
    </div>
    <div class="group"><div class="gh"><h3>Penalty shoot-out</h3></div>
      ${row('Show the shoot-out', `<label class="switch"><input type="checkbox" data-act="pens-on"${S.score.pens.on ? ' checked' : ''} aria-label="Show the shoot-out score"><span></span></label>`, 'Shows the kicks scored, e.g. (4–3), beside the score.')}
      ${['A', 'B'].map((s) => row(esc(T[s].name), `<div class="stepper"><button type="button" data-act="pens" data-team="${s}" data-d="-1" aria-label="One fewer">−</button><b class="num" data-pens="${s}">${S.score.pens[s]}</b><button type="button" data-act="pens" data-team="${s}" data-d="1" aria-label="One more">+</button></div>`)).join('')}
      ${row('', '<button class="btn sm" type="button" data-act="pens-reset">Reset the shoot-out</button>')}
    </div>
    <div class="group"><div class="gh"><h3>Correct the score</h3></div>
      ${row('Score', `<input type="number" id="setA" min="0" max="99" style="width:84px" aria-label="${esc(T.A.name)} goals" placeholder="${S.score.A}"><span class="muted">–</span><input type="number" id="setB" min="0" max="99" style="width:84px" aria-label="${esc(T.B.name)} goals" placeholder="${S.score.B}"><button class="btn sm" type="button" data-act="score-set">Set the score</button>`)}
    </div>`;
  }
  function paintScore() {
    if (!S.view) return;
    ['A', 'B'].forEach((s) => {
      $$('[data-goals="' + s + '"]').forEach((e) => { e.textContent = S.score[s]; });
      $$('[data-pens="' + s + '"]').forEach((e) => { e.textContent = S.score.pens[s]; });
    });
    const po = $('[data-act="pens-on"]');
    if (po) po.checked = !!S.score.pens.on;
  }
  function paintClockUi() {
    if (!S.view) return;
    const cv = G.clockView(S.clock, serverNow());
    const el = $('#clk');
    if (el) {
      el.innerHTML = esc(cv.main) + (cv.plus ? `<small>${esc(cv.plus)}</small>` : '');
      $('#clkPer').textContent = cv.label + (cv.added ? ' · +' + cv.added + ' added' : '');
      $('#clkRun').className = 'run' + (cv.running ? ' on' : '');
      const b = $('#clkBtn');
      const word = cv.running ? 'Pause clock' : cv.ms > 0 ? 'Resume clock' : 'Start clock';
      if (b.textContent !== word) b.textContent = word;
      b.className = 'btn' + (cv.running ? '' : ' primary');
    }
    $$('[data-minute]').forEach((e) => { if (e.textContent !== cv.minute) e.textContent = cv.minute; });
  }
  // the clock is drawn when what it shows changes — at each whole second of match time, timed on
  // the server's clock — never by counting timer callbacks (a late or skipped one cannot make it drift)
  let clockTimer = 0;
  function clockTick() {
    clearTimeout(clockTimer);
    clockTimer = 0;
    if (!S.matchId || !S.view) return;
    paintClockUi();
    const next = G.clockNextChange(S.clock, serverNow());
    if (next != null) clockTimer = setTimeout(clockTick, next + 2);
  }
  function paintClockCfg() {
    const a = $('#addedV');
    if (a) a.textContent = '+' + S.clock.added;
    const h = $('[data-act="clock-half"]');
    if (h && document.activeElement !== h) h.value = String(S.clock.half);
    const e = $('[data-act="clock-et"]');
    if (e && document.activeElement !== e) e.value = String(S.clock.et);
    const sp = $('[data-act="clock-split"]');
    if (sp) sp.checked = S.clock.split !== false;
    $$('[data-act="period"]').forEach((b) => b.classList.toggle('on', b.getAttribute('data-v') === S.clock.period));
  }

  /* ---------------------------------------------------------- Match introduction */
  function paneIntro() {
    const v = S.view, T = v.teams, F = S.forms.intro, ko = v.kickoff || {}, comp = v.competition || {};
    const team = (s) => {
      const t = T[s], c = (t.colors || {});
      return `<div class="ixt">${logoPreview(t.logo, t.logoMeta, t.logoBg, { color: c.primary, text: t.shortName }, 56)}
        <div class="ixn"><b>${esc(t.name)}</b><span class="tiny">${s === 'A' ? 'Home' : 'Away'} · <i class="sw" style="background:${esc(c.primary || '#3a3f4b')}"></i>${t.teamId ? (c.mode === 'auto' && c.auto ? 'colour from the logo' : 'colour set by hand') : 'no team chosen'}</span></div>
        ${t.teamId ? `<button class="btn sm" type="button" data-act="team-edit" data-v="${s}">Edit</button>` : ''}</div>`;
    };
    return `
    <div class="pane-h"><h2>Match introduction</h2><span class="status" data-status="intro">Off air</span>
      <div class="sub">Both teams, the competition, the venue and the kick-off on one full-screen board before the match. It never changes the score or the clock.</div></div>
    <div class="group"><div class="gh"><h3>Teams</h3></div>
      <div class="row"><div class="ixteams">${team('A')}<span class="ixvs">VS</span>${team('B')}</div></div>
      <div class="row"><div class="ctl"><span class="hint">Names, logos and colours come from each team — Edit changes them everywhere. The teams themselves are chosen under Setup.</span></div></div>
    </div>
    <div class="group"><div class="gh"><h3>Details</h3></div>
      ${row('Competition', `<input type="text" data-s="competition" value="${esc(comp.name || '')}" maxlength="60" placeholder="Optional">`, comp.logo ? 'Its emblem (Setup) sits above the VS' : 'Upload its emblem under Setup')}
      ${row('Venue', `<input type="text" data-s="venue" value="${esc(v.venue)}" maxlength="80" placeholder="Optional">`)}
      ${row('Date', `<input type="date" data-s="kickoffDate" value="${esc(ko.date || '')}" style="width:auto">`)}
      ${row('Kick-off', `<input type="time" data-s="kickoffTime" value="${esc(ko.time || '')}" style="width:auto">`, 'Local time, as written — shown as it is')}
      ${row('Description', `<input type="text" data-s="note" value="${esc(v.note || '')}" maxlength="60" placeholder="e.g. Matchday 17 · Semi-final">`, 'Optional — on the bottom bar, after the venue')}
      ${row('', '<button class="btn primary sm" type="button" data-act="details-save">Save details</button>', 'Saved details reach the graphic at once, even while it is on air')}
    </div>
    <div class="group"><div class="gh"><h3>Animation</h3></div>
      ${row('Entrance', seg('pace', [['quick', 'Quick'], ['standard', 'Standard'], ['slow', 'Slow']], F.pace || 'standard'), 'Emblem, the panel opening from the centre, the team names, VS, the crests, venue and kick-off — in about ' + (G.enterMsOf('intro', { pace: F.pace }) / 1000).toFixed(1) + ' s')}
      ${row('When it ends', seg('then', [['none', 'Nothing'], ['large', 'Large scoreboard'], ['compact', 'Corner scorebug']], F.then || 'none'), 'The scoreboard you choose comes in as the introduction leaves. Used when you take it live.')}
      ${row('', '<span class="hint">On screen (below) is how long it stays before it leaves by itself — Hold keeps it up until you press Hide.</span>')}
    </div>
    ${actionBar('intro')}`;
  }

  /* ---------------------------------------------------------- Team line-up (player introduction) */
  function paneLineup() {
    const F = S.forms.lineup, T = S.view.teams, t = T[F.team];
    const lu = S.view.lineups[F.team] || {};
    const order = G.orderOf(lu, F.list);
    const live = onAir('lineup') ? S.air.gfx.data : null;
    const pick = (id) => {
      const p = S.view.players[id];
      if (!p) return '';
      const media = p.video ? '<i class="vid">▶ Video</i>' : p.photo ? '<i class="pho">Photo</i>' : '<i>No picture</i>';
      const isLive = live && live.team === F.team && live.playerId === id;
      const role = p.position ? p.position : '';
      return `<button type="button" class="pick${id === F.playerId ? ' sel' : ''}${isLive ? ' live' : ''}" data-act="lu-pick" data-v="${esc(id)}" title="${esc(pLabel(p) + (lu.captainId === id ? ' · Captain' : ''))}">${face(p, teamColor(F.team))}` +
        `<span class="pn"><b>${esc(p.number ? p.number + ' · ' : '')}${esc(p.name)}${lu.captainId === id ? ' (C)' : ''}</b><small>${isLive ? '<i class="air">● ON AIR</i> · ' : ''}${esc(role)}${role ? ' · ' : ''}${media}</small></span></button>`;
    };
    const none = !t.teamId ? `Choose the ${F.team === 'A' ? 'home' : 'away'} team under Setup first.`
      : F.list === 'subs' ? 'No substitutes listed yet — pick them below.' : 'No starting XI yet — build it below, under Edit the line-up.';
    const everies = [4, 5, 6, 8, 10, 12, 15, 20, 30].map((s) => `<option value="${s}"${s === F.auto.every ? ' selected' : ''}>every ${s} s</option>`).join('');
    return `
    <div class="pane-h"><h2>Team line-up</h2><span class="status" data-status="lineup">Off air</span>
      <div class="sub">Player introduction: the line-up beside each player’s own video. While the line-up is on air, every choice here goes live at once.</div></div>
    <div class="group">
      ${row('Team', seg('team', [['A', T.A.name], ['B', T.B.name]], F.team, ' wide'))}
      ${row('List', seg('list', [['xi', 'Starting XI'], ['subs', 'Substitutes']], F.list, ' wide'))}
      ${row('Show', seg('view', [['intro', 'Player introduction'], ['formation', 'Tactical formation']], F.view, ' wide'))}
    </div>
    <div class="group"><div class="gh"><h3>${F.list === 'subs' ? 'Substitutes' : 'Starting XI'} · ${esc(t.name)}</h3><span class="spacer"></span>
      <button class="btn sm" type="button" data-act="lu-step" data-d="-1">‹ Previous</button><button class="btn sm" type="button" data-act="lu-step" data-d="1">Next ›</button></div>
      <div class="picks">${order.length ? order.map(pick).join('') : `<div class="empty" style="grid-column:1/-1">${esc(none)}</div>`}</div></div>
    <div class="group"><div class="gh"><h3>Player video</h3></div>
      <div class="row"><div class="ctl vctl">
        <button class="btn sm" type="button" data-act="vid" data-v="play">▶ Play</button><button class="btn sm" type="button" data-act="vid" data-v="pause">❚❚ Pause</button><button class="btn sm" type="button" data-act="vid" data-v="replay">↺ Replay</button>
        <span class="spacer" style="flex:1"></span><span class="tiny">Sound</span>${sw('video.sound', F.video.sound, 'Video sound')}<span class="tiny">Loop</span>${sw('video.loop', F.video.loop !== false, 'Loop the video')}</div></div>
      ${row('Auto-advance', `${sw('auto.on', F.auto.on, 'Auto-advance')}<select data-f="auto.every" data-num style="width:auto">${everies}</select>`, 'Moves to the next player by itself and stops on the last one.')}
    </div>
    <div class="group"><div class="gh"><h3>Quick takes</h3></div><div class="row"><div class="ctl">
      <button class="btn tint" type="button" data-act="lu-quick" data-v="xi">Show starting XI</button>
      <button class="btn tint" type="button" data-act="lu-quick" data-v="subs">Show substitutes</button>
      <button class="btn tint" type="button" data-act="lu-quick" data-v="formation">Show tactical formation</button>
      <button class="btn" type="button" data-act="hide">Hide line-up graphic</button></div></div></div>
    ${editorHtml(F.team)}
    ${actionBar('lineup')}`;
  }
  function editorHtml(side) {
    const D = S.draft[side], t = teamOf(side);
    if (!t.teamId) return `<div class="group"><div class="empty">Choose the ${side === 'A' ? 'home' : 'away'} team under Setup to build its line-up.</div></div>`;
    const players = teamPlayers(side);
    if (!players.length) return `<div class="group"><div class="empty">${esc(t.name)} has no players yet — add them under Player videos.</div></div>`;
    const slots = G.slotsOf(D.formation);
    const inXi = {}, inSubs = {};
    D.slots.forEach((id) => { if (id) inXi[id] = 1; });
    D.subs.forEach((id) => { inSubs[id] = 1; });
    const opt = (sel) => '<option value="">— Empty —</option>' + players.map((p) => `<option value="${esc(p.playerId)}"${p.playerId === sel ? ' selected' : ''}>${esc(pLabel(p))}${p.playerId !== sel && inXi[p.playerId] ? ' (in XI)' : inSubs[p.playerId] ? ' (sub)' : ''}</option>`).join('');
    const xi = slots.map((s, i) => `<div class="slot"><span class="role">${s.role}</span><select data-act="ed-slot" data-v="${i}" aria-label="${esc(G.POSITIONS[s.role] || s.role)}">${opt(D.slots[i])}</select></div>`).join('');
    const bench = players.filter((p) => !inXi[p.playerId]);
    const chips = bench.map((p) => { const k = D.subs.indexOf(p.playerId); return `<button type="button" class="chip${k >= 0 ? ' on' : ''}" data-act="ed-sub" data-v="${esc(p.playerId)}">${k >= 0 ? (k + 1) + ' · ' : ''}${esc((p.number ? '#' + p.number + ' ' : '') + p.name)}</button>`; }).join('');
    const capIds = D.slots.filter(Boolean).concat(D.subs);
    const caps = '<option value="">— No captain —</option>' + capIds.map((id) => S.view.players[id] ? `<option value="${esc(id)}"${id === D.captainId ? ' selected' : ''}>${esc(pLabel(S.view.players[id]))}</option>` : '').join('');
    const forms = G.FORMATION_ORDER.map((f) => `<option value="${f}"${f === D.formation ? ' selected' : ''}>${f}</option>`).join('');
    return `<div class="group" id="luEditor"><div class="gh"><h3>Edit the line-up · ${esc(t.name)}</h3><span class="spacer"></span><span data-draft>${D.dirty ? '<span class="badge proc">Not saved</span>' : '<span class="badge">Saved</span>'}</span></div>
      ${row('Formation', `<select data-act="ed-formation" style="width:auto">${forms}</select><button class="btn sm" type="button" data-act="ed-fill">Fill from the squad</button>`, D.slots.filter(Boolean).length + '/11 picked')}
      <div class="xi">${xi}</div>
      <div class="gh"><h3>Substitutes · ${D.subs.length}</h3><span class="spacer"></span><span class="tiny">Tap them in the order they are listed</span></div>
      <div class="chips">${chips || '<span class="tiny">Everyone is in the starting XI.</span>'}</div>
      ${row('Captain', `<select data-act="ed-captain">${caps}</select>`)}
      ${row('Head coach', `<input type="text" data-act="ed-coach" value="${esc(D.coach)}" maxlength="60" placeholder="${esc(t.coach || 'Optional')}">`)}
      <div class="row"><div class="ctl" style="justify-content:flex-end"><button class="btn" type="button" data-act="ed-discard"${D.dirty ? '' : ' disabled'}>Discard</button><button class="btn primary" type="button" data-act="ed-save"${D.dirty ? '' : ' disabled'}>Save line-up</button></div></div>
    </div>`;
  }
  // light changes (coach, label): the save buttons wake up without drawing the panes again
  function paintDraftState() {
    ['lineup', 'formation'].forEach((pane) => {
      const side = edSide(pane), D = S.draft[side], el = paneEl(pane);
      if (!el || !D) return;
      $$('[data-act="ed-save"],[data-act="ed-discard"]', el).forEach((b) => { b.disabled = !D.dirty; });
      $$('[data-draft]', el).forEach((b) => { b.innerHTML = D.dirty ? '<span class="badge proc">Not saved</span>' : '<span class="badge">Saved</span>'; });
    });
  }

  /* ---------------------------------------------------------- Player videos (each player's media, by ID) */
  function addPlayerHtml(teamId) {
    return `<div class="group"><div class="gh"><h3>Add a player</h3></div>
      <div class="row"><div class="pedit">
        <input type="text" data-new="number" inputmode="numeric" maxlength="3" placeholder="No." aria-label="Shirt number">
        <input type="text" data-new="name" maxlength="60" placeholder="Full name" aria-label="Full name">
        <select data-new="position" aria-label="Position">${posOptions('')}</select>
        <button class="btn primary" type="button" data-act="p-add" data-team="${esc(teamId)}">Add</button></div></div>
      ${row('', `<button class="btn sm" type="button" data-act="p-bulk" data-team="${esc(teamId)}">Add several players…</button>`, 'Paste a squad list — one player per line, e.g. “10 Adrian Novak AM”.')}
    </div>`;
  }
  function prowHtml(p, color) {
    if (S.editing === p.playerId) {
      return `<div class="prow" data-pid="${esc(p.playerId)}">${face(p, color)}
        <div class="pedit"><input type="text" data-e="number" value="${esc(p.number)}" inputmode="numeric" maxlength="3" placeholder="No." aria-label="Shirt number">
          <input type="text" data-e="name" value="${esc(p.name)}" maxlength="60" placeholder="Full name" aria-label="Full name">
          <select data-e="position" aria-label="Position">${posOptions(p.position)}</select>
          <span style="display:flex;gap:6px"><button class="btn sm primary" type="button" data-act="p-save">Save</button><button class="btn sm" type="button" data-act="p-cancel">Cancel</button></span></div>
        <div class="pacts">${p.photo ? '<button class="btn sm" type="button" data-act="pho-del">Remove photo</button>' : ''}<button class="btn sm danger" type="button" data-act="p-del">Delete player</button></div></div>`;
    }
    const up = U[p.playerId];
    let st;
    if (up) st = `<span class="badge proc">${up.pct >= 1 ? 'Processing on the server…' : 'Uploading ' + Math.round(up.pct * 100) + '%'}</span>`;
    else if (p.video) st = `<span class="badge vid">Video${p.video.durationSec ? ' · ' + fmtDur(p.video.durationSec) : ''}${p.video.height ? ' · ' + p.video.height + 'p' : ''}</span>`;
    else if (p.videoStatus === 'failed') st = `<span class="badge err" title="${esc(p.videoError || '')}">Video failed — upload again</span>`;
    else if (p.videoStatus === 'processing') st = '<span class="badge proc">Processing…</span>';
    else st = '<span class="badge">No video</span>';
    return `<div class="prow" data-pid="${esc(p.playerId)}">${face(p, color)}
      <div class="pinfo"><div class="pname"><span class="no">${esc(p.number || '–')}</span>${esc(p.name)}</div>
        <div class="pmeta"><span>${esc(posName(p))}</span>${st}${p.photo ? '<span class="badge pho">Photo</span>' : ''}</div>
        ${up ? `<div class="prog"><i style="width:${Math.round(up.pct * 100)}%"></i></div>` : ''}</div>
      <div class="pacts">
        ${p.video ? '<button class="btn sm" type="button" data-act="vid-play">Play</button>' : ''}
        <button class="btn sm${p.video ? '' : ' tint'}" type="button" data-act="vid-up"${up ? ' disabled' : ''}>${p.video ? 'Replace video' : 'Upload video'}</button>
        ${p.video ? '<button class="btn sm" type="button" data-act="vid-del">Remove video</button>' : ''}
        <button class="btn sm" type="button" data-act="pho-up">${p.photo ? 'Change photo' : 'Add photo'}</button>
        <button class="btn sm plain" type="button" data-act="p-edit">Edit</button>
      </div></div>`;
  }
  function squadHtml(players, team, color) {
    const vids = players.filter((p) => p.video).length;
    return `<div class="group" data-squad><div class="gh"><h3>${esc(team.name)} · ${players.length} player${players.length === 1 ? '' : 's'} · ${vids} video${vids === 1 ? '' : 's'}</h3></div>
      <div class="plist">${players.length ? players.map((p) => prowHtml(p, color)).join('') : '<div class="empty">No players yet.</div>'}</div></div>`;
  }
  function paneVideos() {
    const side = S.side.videos, T = S.view.teams, t = T[side];
    const head = `<div class="pane-h"><h2>Player videos</h2>
      <div class="sub">Each player’s photo and video are kept with the player’s ID: renaming a player or changing the shirt number keeps them, and replacing one player’s video changes only theirs.</div></div>
      <div style="margin-bottom:14px">${seg(null, [['A', T.A.name], ['B', T.B.name]], side, ' wide', 'pane-side')}</div>`;
    if (!t.teamId) return head + `<div class="group"><div class="empty">Choose the ${side === 'A' ? 'home' : 'away'} team under Setup first.</div></div>`;
    return head + addPlayerHtml(t.teamId) + squadHtml(teamPlayers(side), t, teamColor(side)) +
      '<div class="note"><span>🎬</span><span>Videos play in the line-up graphic when their player is picked. MP4 (H.264) works everywhere — up to 250 MB each; the server keeps them as files, never inside the database.</span></div>';
  }
  function matchSquad() {
    return {
      player: (pid) => S.view.players[pid],
      patch(pl) { const old = S.view.players[pl.playerId]; S.view.players[pl.playerId] = Object.assign({}, old || {}, pl, { team: old ? old.team : S.side.videos }); },
      render() { safeRender('videos'); },
      async refresh() {
        const r = await api('GET', '/api/football/matches/' + mid());
        if (r.ok && S.matchId) setView(r.json.match); else safeRender('videos');
      }
    };
  }
  function parseSquad(text) {
    return String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
      let number = '', position = '', name = l;
      let m = /^#?(\d{1,3})[\s.)\-:]+(.+)$/.exec(name);
      if (m) { number = m[1]; name = m[2].trim(); }
      m = /^(.+?)[\s,;(\-]+([A-Za-z]{2,3})\)?$/.exec(name);
      if (m && G.POSITIONS[m[2].toUpperCase()]) { position = m[2].toUpperCase(); name = m[1].trim(); }
      return { name: name.replace(/[,;\-]+$/, '').trim(), number, position };
    }).filter((p) => p.name);
  }
  async function squadAction(a, el, ctx) {
    const host = el.closest('.sheet') || paneEl('videos');
    const rowEl = el.closest('[data-pid]');
    const pid = rowEl ? rowEl.getAttribute('data-pid') : null;
    const p = pid ? ctx.player(pid) : null;
    if (a === 'p-add') {
      const box = el.closest('.pedit');
      const name = box.querySelector('[data-new="name"]').value.trim();
      const number = box.querySelector('[data-new="number"]').value.trim();
      const position = box.querySelector('[data-new="position"]').value;
      if (!name) { toast('Type the player’s name', 'err'); box.querySelector('[data-new="name"]').focus(); return; }
      const r = await busy(el, () => api('POST', '/api/football/teams/' + encodeURIComponent(el.getAttribute('data-team')) + '/players', { name, number, position }));
      if (!r.ok) { toast(errOf(r), 'err'); return; }
      toast(name + ' added', 'ok');
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();   // so the list is drawn again at once
      await ctx.refresh();
      const again = host && $('[data-new="number"]', host);
      if (again) again.focus();
      return;
    }
    if (a === 'p-bulk') { bulkSheet(el.getAttribute('data-team'), ctx); return; }
    if (!p) return;
    if (a === 'p-edit') { S.editing = pid; ctx.render(); const n = host && $('[data-pid="' + cssEsc(pid) + '"] [data-e="name"]', host); if (n) n.focus(); return; }
    if (a === 'p-cancel') { S.editing = null; ctx.render(); return; }
    if (a === 'p-save') {
      const val = (k) => rowEl.querySelector('[data-e="' + k + '"]').value.trim();
      if (!val('name')) { toast('A player needs a name', 'err'); return; }
      const r = await busy(el, () => api('PUT', '/api/football/players/' + encodeURIComponent(pid), { name: val('name'), number: val('number'), position: val('position') }));
      if (!r.ok) { toast(errOf(r), 'err'); return; }
      S.editing = null;
      ctx.patch(r.json.player);
      ctx.render();
      toast('Saved — the photo and video stay with the player', 'ok');
      await ctx.refresh();
      return;
    }
    if (a === 'p-del') {
      if (!(await confirmBox('Delete ' + p.name + '?', 'Their photo and video go too, and line-ups drop them.', 'Delete player', true))) return;
      const r = await api('DELETE', '/api/football/players/' + encodeURIComponent(pid));
      if (!r.ok) { toast(errOf(r), 'err'); return; }
      S.editing = null;
      toast(p.name + ' deleted');
      await ctx.refresh();
      return;
    }
    if (a === 'vid-up') { pickFile('video/mp4,video/quicktime,video/webm,video/x-m4v,.mp4,.mov,.m4v,.webm', (f) => uploadVideo(pid, f, ctx)); return; }
    if (a === 'vid-play') { playSheet(p); return; }
    if (a === 'vid-del') {
      if (!(await confirmBox('Remove ' + p.name + '’s video?', 'The line-up shows their photo, or a clean card, instead.', 'Remove video', true))) return;
      const r = await api('DELETE', '/api/football/players/' + encodeURIComponent(pid) + '/video');
      if (!r.ok) { toast(errOf(r), 'err'); return; }
      ctx.patch(r.json.player);
      toast('Video removed');
      await ctx.refresh();
      return;
    }
    if (a === 'pho-up') {
      pickFile('image/png,image/jpeg,image/webp', async (f) => {
        let d;
        try { d = await readImage(f, 720, 440 * 1024, false); } catch (e) { toast(e.message, 'err'); return; }
        const r = await api('PUT', '/api/football/players/' + encodeURIComponent(pid) + '/photo', { photo: d });
        if (!r.ok) { toast(errOf(r), 'err'); return; }
        ctx.patch(r.json.player);
        toast('Photo saved', 'ok');
        await ctx.refresh();
      });
      return;
    }
    if (a === 'pho-del') {
      const r = await busy(el, () => api('PUT', '/api/football/players/' + encodeURIComponent(pid) + '/photo', { photo: null }));
      if (!r.ok) { toast(errOf(r), 'err'); return; }
      ctx.patch(r.json.player);
      toast('Photo removed');
      await ctx.refresh();
    }
  }
  function bulkSheet(teamId, ctx) {
    const s = sheet('Add several players',
      '<p class="muted" style="margin:0 0 10px">One player per line: the shirt number, the name and — if you like — a position code (GK, CB, CM, ST…).</p>' +
      '<textarea id="bkText" placeholder="1 Tomas Varga GK&#10;4 Jonas Keller CB&#10;10 Adrian Novak AM" autofocus></textarea><div class="tiny" id="bkCount" style="margin-top:8px">No players yet</div>',
      { closeLabel: 'Cancel', foot: '<button class="btn primary" type="button" id="bkGo">Add players</button>' });
    const ta = s.el.querySelector('#bkText'), cnt = s.el.querySelector('#bkCount');
    ta.addEventListener('input', () => { const n = parseSquad(ta.value).length; cnt.textContent = n ? n + ' player' + (n > 1 ? 's' : '') + ' found' : 'No players yet'; });
    s.el.querySelector('#bkGo').addEventListener('click', async (e) => {
      const list = parseSquad(ta.value);
      if (!list.length) { toast('Type at least one player', 'err'); return; }
      const r = await busy(e.currentTarget, () => api('POST', '/api/football/teams/' + encodeURIComponent(teamId) + '/players', { players: list }));
      const made = (r.json && r.json.players) || [];
      if (!r.ok) { toast(errOf(r) + (made.length ? ' — ' + made.length + ' added before it' : ''), 'err'); if (made.length) ctx.refresh(); return; }
      toast(made.length + ' player' + (made.length > 1 ? 's' : '') + ' added', 'ok');
      s.close();
      ctx.refresh();
    });
  }
  function playSheet(p) {
    if (!p || !p.video) return;
    const v = p.video;
    const info = [v.name, fmtDur(v.durationSec), v.width && v.height ? v.width + '×' + v.height : '', v.bytes ? (v.bytes / 1048576).toFixed(1) + ' MB' : ''].filter(Boolean).join(' · ');
    const s = sheet(p.name, `<video class="pv" controls autoplay muted playsinline preload="auto" src="${esc(v.url)}"${v.poster ? ` poster="${esc(v.poster)}"` : ''}></video><div class="tiny" style="margin-top:10px">${esc(info)}</div>`, {
      onClose: () => { const el = s.el.querySelector('video'); if (el) { el.pause(); el.removeAttribute('src'); el.load(); } }
    });
  }

  /* ---------------------------------------------------------- Tactical formation */
  function pitchSvgFull() {
    const st = 'fill="none" stroke="rgba(255,255,255,.72)" stroke-width="1.5" vector-effect="non-scaling-stroke"';
    let stripes = '';
    for (let i = 0; i < 10; i++) if (i % 2) stripes += `<rect x="0" y="${i * 10.5}" width="68" height="10.5" fill="rgba(255,255,255,.045)"/>`;
    return `<svg viewBox="0 0 68 105" preserveAspectRatio="none" aria-hidden="true">${stripes}<g ${st}>
      <rect x="0" y="0" width="68" height="105"/><line x1="0" y1="52.5" x2="68" y2="52.5"/><circle cx="34" cy="52.5" r="9.15"/>
      <rect x="13.84" y="0" width="40.32" height="16.5"/><rect x="24.84" y="0" width="18.32" height="5.5"/>
      <rect x="13.84" y="88.5" width="40.32" height="16.5"/><rect x="24.84" y="99.5" width="18.32" height="5.5"/>
      <path d="M26.69 16.5A9.15 9.15 0 0 0 41.31 16.5"/><path d="M26.69 88.5A9.15 9.15 0 0 1 41.31 88.5"/></g>
      <g fill="rgba(255,255,255,.8)"><circle cx="34" cy="52.5" r=".55"/><circle cx="34" cy="11" r=".45"/><circle cx="34" cy="94" r=".45"/></g></svg>`;
  }
  function paneFormation() {
    const side = S.side.formation, T = S.view.teams, t = T[side], D = S.draft[side];
    const head = `<div class="pane-h"><h2>Tactical formation</h2><span class="status" data-status="lineup">Off air</span>
      <div class="sub">The starting XI on a full pitch in its formation, with the substitutes beside it. Drag a player to place them yourself — attacking upwards.</div></div>
      <div style="margin-bottom:14px">${seg(null, [['A', T.A.name], ['B', T.B.name]], side, ' wide', 'pane-side')}</div>`;
    if (!t.teamId) return head + `<div class="group"><div class="empty">Choose the ${side === 'A' ? 'home' : 'away'} team under Setup first.</div></div>`;
    const P = S.view.players, col = teamColor(side), ink = inkOf(col);
    const marks = G.positionsOf(D).map((s, i) => {
      const p = P[D.slots[i]];
      return `<div class="pm${D.pos[i] ? ' custom' : ''}" data-i="${i}" style="left:${s.x}%;top:${((105 - s.y) / 105 * 100).toFixed(2)}%;background:${esc(col)};color:${ink}" title="${esc(p ? p.name : s.role)}">${esc(p ? (p.number || '•') : '')}<small>${esc(p ? shortOf(p) : s.role)}</small></div>`;
    }).join('');
    const forms = G.FORMATION_ORDER.map((f) => `<option value="${f}"${f === D.formation ? ' selected' : ''}>${f}</option>`).join('');
    const filled = D.slots.filter(Boolean).length;
    return head + `<div class="group">
      ${row('Formation', `<select data-act="ed-formation" style="width:auto">${forms}</select><span data-draft>${D.dirty ? '<span class="badge proc">Not saved</span>' : '<span class="badge">Saved</span>'}</span>`, filled < 11 ? filled + '/11 picked — pick the rest under Team line-up' : '')}
      ${row('Name on air', `<input type="text" data-act="ed-label" value="${esc(D.label)}" maxlength="16" placeholder="${esc(D.formation)}" style="max-width:220px">`, 'Optional — a name for your own shape, e.g. 4-2-2-2')}
      <div class="pitchwrap"><div class="pitch full" id="fmPitch">${pitchSvgFull()}${marks}</div></div>
      <div class="row"><div class="ctl"><button class="btn sm" type="button" data-act="fm-reset"${D.pos.some(Boolean) ? '' : ' disabled'}>Reset positions</button><span class="hint">Yellow ring: a position you moved.</span><span class="spacer" style="flex:1"></span>
        <button class="btn" type="button" data-act="ed-discard"${D.dirty ? '' : ' disabled'}>Discard</button><button class="btn primary" type="button" data-act="ed-save"${D.dirty ? '' : ' disabled'}>Save formation</button></div></div>
    </div>${actionBar('lineup', { view: 'formation' })}`;
  }
  function onPitchDrag(e) {
    const m = e.target.closest('#fmPitch .pm');
    if (!m) return;
    const pitch = m.parentNode, D = S.draft[S.side.formation], i = +m.getAttribute('data-i');
    if (!D) return;
    e.preventDefault();
    try { m.setPointerCapture(e.pointerId); } catch (err) { /* older browser */ }
    let moved = false;
    const move = (ev) => {
      const r = pitch.getBoundingClientRect();
      const x = Math.max(2, Math.min(98, (ev.clientX - r.left) / r.width * 100));
      const y = Math.max(2, Math.min(98, (1 - (ev.clientY - r.top) / r.height) * 105));
      D.pos[i] = { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
      m.style.left = x + '%';
      m.style.top = ((105 - y) / 105 * 100) + '%';
      m.classList.add('custom');
      moved = true;
    };
    const up = () => {
      m.removeEventListener('pointermove', move);
      m.removeEventListener('pointerup', up);
      m.removeEventListener('pointercancel', up);
      if (moved) { D.dirty = true; renderLineupPanes(); }
    };
    m.addEventListener('pointermove', move);
    m.addEventListener('pointerup', up);
    m.addEventListener('pointercancel', up);
  }

  /* ---------------------------------------------------------- Corner kick · Free kick · Handball · Penalty */
  function halfSvg() {
    const st = 'fill="none" stroke="rgba(255,255,255,.78)" stroke-width="1.5" vector-effect="non-scaling-stroke"';
    let stripes = '';
    for (let i = 0; i < 5; i++) if (i % 2 === 0) stripes += `<rect x="0" y="${i * 10.5}" width="68" height="10.5" fill="rgba(255,255,255,.045)"/>`;
    return `<svg viewBox="-2 -3 72 56.5" preserveAspectRatio="none" aria-hidden="true">${stripes}<g ${st}>
      <rect x="0" y="0" width="68" height="52.5"/><rect x="13.84" y="0" width="40.32" height="16.5"/><rect x="24.84" y="0" width="18.32" height="5.5"/>
      <path d="M30.34 0V-2.2H37.66V0"/><path d="M26.69 16.5A9.15 9.15 0 0 0 41.31 16.5"/><path d="M24.85 52.5A9.15 9.15 0 0 1 43.15 52.5"/>
      <path d="M1 0A1 1 0 0 1 0 1"/><path d="M67 0A1 1 0 0 0 68 1"/></g>
      <g fill="rgba(255,255,255,.85)"><circle cx="34" cy="11" r=".45"/><circle cx="34" cy="52.5" r=".55"/></g></svg>`;
  }
  const spotStyle = (p) => `left:${((p.x + 2) / 72 * 100).toFixed(2)}%;top:${((p.y + 3) / 56.5 * 100).toFixed(2)}%`;
  function halfPitchHtml(scene) {
    const F = S.forms[scene], tc = teamColor(F.team), oc = teamColor(G.other(F.team));
    let marks = F.markers.map((m, i) => { const c = m.side === 'def' ? oc : tc; return `<span class="mk" data-mk="${i}" title="Tap to remove" style="${spotStyle(m)};background:${esc(c)};color:${inkOf(c)}">${esc(m.n || '')}</span>`; }).join('');
    if (scene === 'freekick') marks += `<span class="mk ball" style="${spotStyle(F.ball || G.zoneSpot(F.zone, F.dist))}" title="The ball"></span>`;
    else marks += `<span class="mk ball" style="${spotStyle({ x: F.side === 'R' ? 68 : 0, y: 0 })}" title="The corner"></span>`;
    const modes = scene === 'freekick' ? [['ball', 'Place the ball'], ['att', 'Add attacker'], ['def', 'Add defender']] : [['att', 'Add attacker'], ['def', 'Add defender']];
    return `<div class="group"><div class="gh"><h3>On the pitch · optional</h3></div>
      <div class="place">${seg(null, modes, S.place[scene], '', 'place')}<input type="text" data-act="mk-no" value="${esc(S.markNo[scene])}" maxlength="2" inputmode="numeric" placeholder="No." aria-label="Shirt number of the next player" style="width:64px">
        <button class="btn sm" type="button" data-act="mk-clear"${F.markers.length ? '' : ' disabled'}>Clear players</button></div>
      <div class="pitchwrap"><div class="pitch half" data-pitch="${scene}" style="aspect-ratio:72/56.5">${halfSvg()}${marks}</div></div>
      <div class="row"><span class="hint">The goal is at the top. Tap the pitch to place; tap a player to remove them. Only what you place is shown — up to 12 players.</span></div></div>`;
  }
  function pitchClick(e, pitch) {
    const scene = pitch.getAttribute('data-pitch'), F = S.forms[scene];
    if (!F) return;
    const mk = e.target.closest('[data-mk]');
    if (mk) { F.markers.splice(+mk.getAttribute('data-mk'), 1); formChanged(scene); return; }
    const r = pitch.getBoundingClientRect();
    const x = Math.round(Math.max(0, Math.min(68, (e.clientX - r.left) / r.width * 72 - 2)) * 10) / 10;
    const y = Math.round(Math.max(0, Math.min(52.5, (e.clientY - r.top) / r.height * 56.5 - 3)) * 10) / 10;
    const mode = S.place[scene];
    if (scene === 'freekick' && mode === 'ball') { F.ball = { x, y }; formChanged(scene); return; }
    if (F.markers.length >= 12) { toast('Up to 12 players on the pitch', 'err'); return; }
    F.markers.push({ x, y, side: mode === 'def' ? 'def' : 'att', n: String(S.markNo[scene] || '').replace(/\D/g, '').slice(0, 2) });
    S.markNo[scene] = '';
    formChanged(scene);
  }
  function paneSetPiece(scene) {
    const F = S.forms[scene], T = S.view.teams, opp = G.other(F.team);
    const teamSeg = seg('team', [['A', T.A.name], ['B', T.B.name]], F.team, ' wide');
    const time = `<input type="text" data-f="time" value="${esc(F.time || '')}" maxlength="9" placeholder="e.g. 23'" style="width:110px" aria-label="Time"><button class="btn sm" type="button" data-act="time-now">Now · <span data-minute>${esc(minuteNow())}</span></button>` +
      (F.time ? '<button class="btn sm plain" type="button" data-act="time-clear">No time</button>' : '');
    const media = seg('media', Object.keys(G.MEDIA).map((k) => [k, G.MEDIA[k]]), F.media);
    const select = (f, opts, none) => `<select data-f="${f}"><option value="">${esc(none)}</option>${Object.keys(opts).map((k) => `<option value="${k}"${k === F[f] ? ' selected' : ''}>${esc(opts[k])}</option>`).join('')}</select>`;
    let h = `<div class="pane-h"><h2>${SP[scene].title}</h2><span class="status" data-status="${scene}">Off air</span><div class="sub">${esc(SP[scene].sub)}</div></div><div class="group">`;
    if (scene === 'corner') {
      h += row('Attacking team', teamSeg) +
        row('Taker', `<select data-f="takerId">${playerOptions(F.team, F.takerId, '— Choose the taker —')}</select>`) +
        row('Corner', seg('side', [['L', 'Left corner'], ['R', 'Right corner']], F.side), 'As you face the goal being attacked') +
        row('Target', select('target', G.CORNER_TARGETS, '— No target —')) +
        row('Target player', `<select data-f="targetId">${playerOptions(F.team, F.targetId, '— No target player —')}</select>`) +
        row('Ball path', sw('trajectory', F.trajectory, 'Ball path'), F.target ? 'Draws the delivery to the target you chose' : 'Choose a target first — no path is drawn without one') +
        row('Time', time) + row('Picture', media);
    } else if (scene === 'freekick') {
      const ball = F.ball || G.zoneSpot(F.zone, F.dist);
      const dists = [14, 16, 18, 20, 22, 24, 25, 26, 28, 30, 32, 35, 38, 40].map((d) => `<option value="${d}"${d === F.dist ? ' selected' : ''}>${d} m from goal</option>`).join('');
      h += row('Attacking team', teamSeg) +
        row('Taker', `<select data-f="takerId">${playerOptions(F.team, F.takerId, '— Choose the taker —')}</select>`) +
        row('Kind', seg('kind', [['direct', 'Direct free kick'], ['indirect', 'Indirect free kick']], F.kind, ' wide')) +
        row('Position', F.ball ? `<span class="badge pho">Placed on the pitch · ${G.distanceToGoal(ball)} m from goal</span><button class="btn sm" type="button" data-act="ball-reset">Use left / centre / right</button>`
          : seg('zone', [['L', 'Left'], ['C', 'Centre'], ['R', 'Right']], F.zone) + `<select data-f="dist" data-num style="width:auto" aria-label="Distance from goal">${dists}</select>`) +
        row('Show the distance', sw('showDist', F.showDist, 'Show the distance'), F.showDist ? G.distanceToGoal(ball) + ' m to the goal is shown' : 'Not shown') +
        row('Wall', `<div class="stepper"><button type="button" data-act="wall" data-d="-1" aria-label="One player fewer">−</button><b class="num">${F.wall}</b><button type="button" data-act="wall" data-d="1" aria-label="One player more">+</button></div>`, F.wall ? F.wall + ' defender' + (F.wall > 1 ? 's' : '') + ' at 9.15 m' : 'No wall') +
        row('Target', select('target', G.FK_TARGETS, '— No target —')) +
        row('Target player', `<select data-f="targetId">${playerOptions(F.team, F.targetId, '— No target player —')}</select>`) +
        row('Ball path', sw('trajectory', F.trajectory, 'Ball path'), F.target ? 'Draws the shot or cross you chose' : 'Choose a target first — no path is drawn without one') +
        row('Time', time) + row('Picture', media);
    } else if (scene === 'handball') {
      h += row('Team', teamSeg, 'The team of the player whose hand or arm it was') +
        row('Player', `<select data-f="playerId">${playerOptions(F.team, F.playerId, '— Choose the player —')}</select>`) +
        row('Time', time) +
        row('Referee’s decision', seg('decision', [['dfk', 'Direct free kick'], ['penalty', 'Penalty kick']], F.decision, ' wide')) +
        row('Card', seg('card', [['none', 'No card'], ['yellow', 'Yellow card'], ['red', 'Red card']], F.card)) +
        row('VAR', `<select data-f="var">${Object.keys(G.VAR).map((k) => `<option value="${k}"${k === F.var ? ' selected' : ''}>${esc(G.VAR[k])}</option>`).join('')}</select>`) +
        row('Picture', media);
    } else if (scene === 'penalty') {
      h += row('Attacking team', teamSeg) +
        row('Taker', `<select data-f="takerId">${playerOptions(F.team, F.takerId, '— Choose the taker —')}</select>`) +
        row('Goalkeeper', `<select data-f="keeperId">${playerOptions(opp, F.keeperId, '— Choose ' + sideName(opp) + '’s goalkeeper —', true)}</select>`) +
        row('Time', time) + row('Pictures', media);
    }
    h += '</div>';
    if (scene === 'corner' || scene === 'freekick') h += halfPitchHtml(scene);
    if (scene === 'handball') h += '<div class="note"><span>⚖️</span><span>This graphic shows the referee’s decision <b>as you enter it</b>. It never decides whether a contact was a handball offence, and it never awards a free kick or a penalty by itself (IFAB Law 12).</span></div>';
    if (scene === 'penalty') {
      h += `<div class="group"><div class="gh"><h3>Outcome</h3></div>
        <div class="row"><div class="ctl">${seg('outcome', [[null, 'Not shown']].concat(Object.keys(G.OUTCOMES).map((k) => [k, G.OUTCOMES[k]])), F.outcome)}</div></div>
        <div class="row"><span class="hint">While the penalty is on air, the outcome you choose appears at once.</span></div></div>
        <div class="note warn"><span>⚠️</span><span>An outcome never changes the score — add the goal on the Scoreboard yourself.</span></div>`;
    }
    return h + actionBar(scene);
  }

  /* ---------------------------------------------------------- Setup */
  function paneSetup() {
    const v = S.view, st = v.style || {}, T = v.teams;
    const pgm = overlayUrl(''), mon = overlayUrl('&monitor=1');
    const mine = S.mine ? S.mine.teams : null;
    const teamSel = (side) => {
      const cur = T[side].teamId || '';
      if (!mine) return '<select disabled><option>Loading your teams…</option></select>';
      const list = mine.slice();
      if (cur && !list.some((t) => t.teamId === cur)) list.unshift(T[side]);
      return `<select data-act="team-pick" data-v="${side}" aria-label="${side === 'A' ? 'Home' : 'Away'} team" style="flex:1 1 220px;width:auto"><option value="">— No team —</option>${list.map((t) => `<option value="${esc(t.teamId)}"${t.teamId === cur ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}</select>`;
    };
    const comp = v.competition || {};
    const emMode = comp.emblem || (comp.logo ? 'custom' : 'nfl');
    return `
    <div class="pane-h"><h2>Setup</h2><div class="sub">The overlay link for vMix and OBS, this match’s details and teams, and the look of its graphics.</div></div>
    <div class="group"><div class="gh"><h3>Overlay for vMix / OBS</h3></div>
      <div class="row stack"><label>Programme output — what viewers see</label><div class="linkbox"><input type="text" readonly value="${esc(pgm)}" aria-label="Programme overlay link"><button class="btn sm" type="button" data-act="copy" data-v="${esc(pgm)}">Copy</button><a class="btn sm" href="${esc(pgm)}" target="_blank" rel="noopener">Open</a></div>
        <span class="hint">vMix: Add Input → Web Browser, 1920 × 1080. OBS: Browser Source, 1920 × 1080 — the background stays transparent. Keep this link private.</span></div>
      <div class="row stack"><label>Studio monitor — follows the programme, never counted as on air</label><div class="linkbox"><input type="text" readonly value="${esc(mon)}" aria-label="Monitor overlay link"><button class="btn sm" type="button" data-act="copy" data-v="${esc(mon)}">Copy</button></div></div>
    </div>
    <div class="group"><div class="gh"><h3>Match</h3></div>
      ${row('Title', `<input type="text" data-s="title" value="${esc(v.title)}" maxlength="80" placeholder="e.g. Final">`)}
      ${row('Competition', `<input type="text" data-s="competition" value="${esc(comp.name || '')}" maxlength="60" placeholder="Optional">`)}
      ${row('Venue', `<input type="text" data-s="venue" value="${esc(v.venue)}" maxlength="80" placeholder="Optional">`)}
      ${row('', '<button class="btn primary sm" type="button" data-act="match-save">Save details</button>')}
      ${row('Competition emblem', seg(null, EMBLEM_CHOICES, emMode, '', 'emblem-mode') +
        (comp.logo ? `<span class="lgstage">${logoPreview(comp.logo, comp.logoMeta, comp.logoBg, null, 52, embAr(comp.logoMeta), 0.62)}</span>` : '<span class="crest big">—</span>') +
        `<button class="btn sm" type="button" data-act="emblem-up">${comp.hasUpload ? 'Change upload' : 'Upload'}</button>${comp.hasUpload ? '<button class="btn sm" type="button" data-act="emblem-del">Remove upload</button>' : ''}` +
        (emMode === 'custom' && !(comp.logoMeta && comp.logoMeta.alpha) ? '<button class="btn sm" type="button" data-act="emblem-cut">Remove background</button>' : ''),
        emMode === 'nfl' ? 'The NFL emblem — the default. In the middle of the scoreboard, and in the match introduction it builds itself as in its own film: the ball rolls in, then the letters and the name. Upload puts your own in its place.'
          : emMode === 'none' ? 'No emblem in the match introduction (its centre line runs unbroken). The scoreboard keeps the small AllSportsLive mark in its middle.'
          : 'Your own emblem: in the middle of the scoreboard and on the centre line of the match introduction. A wide one gets a wider box — never cropped.')}
      ${emMode === 'custom' ? row('Emblem background', seg(null, BG_CHOICES, bgKind(comp.logoBg), '', 'emblem-bg') +
        (bgKind(comp.logoBg) === 'colour' ? `<input type="color" data-act="emblem-bgc" value="${esc(comp.logoBg)}" aria-label="Emblem background colour">` : ''),
        comp.logoMeta && comp.logoMeta.bg && (bgKind(comp.logoBg) === 'none' || bgKind(comp.logoBg) === 'outline') ? 'This picture has its own plain background, which still shows with ' + (bgKind(comp.logoBg) === 'none' ? 'None' : 'Outline') + '. Remove background (above) takes it out.'
          : 'The box the emblem sits in. Outline: no box — the emblem in its own shape with a thin white line round it. None lets the board show through a see-through PNG.') : ''}
    </div>
    <div class="group"><div class="gh"><h3>vMix check</h3></div>
      ${row('Measure', '<button class="btn sm tint" type="button" data-act="diag-run" data-v="15">Measure for 15 s</button><button class="btn sm" type="button" data-act="diag-run" data-v="60">60 s</button>',
        'Each programme output measures how smoothly it really draws — inside vMix’s own browser, on that computer — and reports it here. Nothing on air changes. Measure while a graphic animates, too.')}
      <div class="row stack"><div class="diag" id="diagOut"></div></div>
    </div>
    <div class="group"><div class="gh"><h3>Teams</h3></div>
      ${row('Home team', teamSel('A') + (T.A.teamId ? '<button class="btn sm" type="button" data-act="team-edit" data-v="A">Edit</button>' : ''))}
      ${row('Away team', teamSel('B') + (T.B.teamId ? '<button class="btn sm" type="button" data-act="team-edit" data-v="B">Edit</button>' : ''))}
      ${row('', '<button class="btn sm tint" type="button" data-act="team-new">New team</button>', 'Changing a team clears that side’s line-up for this match.')}
    </div>
    <div class="group"><div class="gh"><h3>Look</h3></div>
      ${row('Accent colour', `<input type="color" data-act="style" data-k="accent" value="${esc(st.accent || '#22d3a6')}" aria-label="Accent colour">`, 'Highlights, the score capsule, the selected player')}
      ${row('Board colour', `<input type="color" data-act="style" data-k="base" value="${esc(st.base || '#0b1017')}" aria-label="Board colour">`)}
      ${row('Clock colour', `<input type="color" data-act="style" data-k="clockBg" value="${esc(st.clockBg || '#f4f6fa')}" aria-label="Clock colour">`)}
      ${row('Animation pace', seg(null, [['1.25', 'Calm'], ['1', 'Standard'], ['0.8', 'Brisk']], String(st.speed || 1), '', 'speed'))}
      ${row('Period on the scoreboard', `<label class="switch"><input type="checkbox" data-act="style" data-k="showPeriod"${st.showPeriod !== false ? ' checked' : ''} aria-label="Show the period"><span></span></label>`, '1st half, HT, 2nd half… beside the clock')}
    </div>
    <div class="group"><div class="gh"><h3>Remove</h3></div>
      ${row('', '<button class="btn danger" type="button" data-act="match-del">Delete this match</button>', 'Teams, players, photos and videos stay.')}
    </div>`;
  }

  /* ---------------------------------------------------------- live status (what the outputs really show) */
  function paintStatus() {
    if (!S.matchId || !S.view) return;
    const now = serverNow(), g = S.air.gfx;
    const left = (sc) => (g && g.scene === sc && g.expiresAt ? ' · ' + Math.max(0, Math.ceil((g.expiresAt - now) / 1000)) + ' s' : '');
    G.ORDER.forEach((sc) => {
      const c = G.sceneCard(sc, S.air, S.outputs, now);
      $$('[data-status="' + sc + '"]').forEach((el) => {
        el.className = 'status' + (c ? ' ' + c.k : '') + (c && c.warn ? ' warn' : '');
        el.textContent = c ? c.word + (c.k === 'on' ? left(sc) : '') : 'Off air';
        el.title = c && c.why ? c.why : '';
      });
    });
    paintDiag();
    const sb = G.sbCard(S.air, S.outputs, now);
    $$('[data-status="sb"]').forEach((el) => {
      el.className = 'status ' + sb.k + (sb.warn ? ' warn' : '');
      el.textContent = (sb.layout && sb.k !== 'off' ? G.LAYOUTS[sb.layout] + ' · ' : '') + sb.word;
    });
    $$('[data-act="sb-show"]').forEach((b) => b.classList.toggle('on', S.air.sb && S.air.sb.layout === b.getAttribute('data-v')));
    // the bar under the monitors
    const gc = g ? G.sceneCard(g.scene, S.air, S.outputs, now) : null;
    const ag = $('#airGfx');
    if (ag) {
      ag.textContent = g ? g.label + (g.scene === 'lineup' && g.data ? ' · ' + (g.data.view === 'formation' ? 'formation' : g.data.list === 'subs' ? 'substitutes' : 'starting XI') : '') + (gc ? ' — ' + gc.word + (gc.k === 'on' ? left(g.scene) : '') : '') : 'None';
      ag.className = gc && gc.k === 'on' && !gc.warn ? 'on' : gc ? 'warn' : '';
      $('#airHide').disabled = !g;
      const as = $('#airSb');
      as.textContent = (S.air.sb.layout ? G.LAYOUTS[S.air.sb.layout] + ' — ' : '') + sb.word;
      as.className = sb.k === 'on' && !sb.warn ? 'on' : sb.k === 'off' ? '' : 'warn';
      $('#airSbHide').disabled = !S.air.sb.layout;
      const live = S.outputs.filter((o) => !o.monitor && now - (o.at || 0) < G.OUTPUT_FRESH_MS);
      const mons = S.outputs.filter((o) => o.monitor).length;
      const ao = $('#airOut');
      ao.textContent = live.length ? live.length + ' programme output' + (live.length > 1 ? 's' : '') + (live[0].w ? ' · ' + live[0].w + '×' + live[0].h : '') + (mons ? ' · ' + mons + ' monitor' + (mons > 1 ? 's' : '') : '')
        : 'None — add the overlay link (Setup) to vMix / OBS';
      ao.className = live.length ? '' : 'warn';
      $('#pgmTag').classList.toggle('on', !!(gc && gc.k === 'on') || sb.k === 'on');
      $('#pgmLabel').textContent = g ? g.label + (S.air.sb.layout ? ' · ' + G.LAYOUTS[S.air.sb.layout] : '') : S.air.sb.layout ? G.LAYOUTS[S.air.sb.layout] : 'Nothing on air';
    }
    // a dot on the tabs whose graphic is up
    const up = {};
    if (S.air.sb.layout) up.scoreboard = 1;
    if (g) up[g.scene === 'lineup' ? (g.data && g.data.view === 'formation' ? 'formation' : 'lineup') : g.scene] = 1;
    $$('#tabs [data-pane]').forEach((b) => {
      const dot = b.querySelector('.dot'), want = !!up[b.getAttribute('data-pane')];
      if (want && !dot) b.insertAdjacentHTML('beforeend', '<span class="dot" aria-label="on air"></span>');
      if (!want && dot) dot.remove();
    });
  }
  /* ---------------------------------------------------------- the vMix check (what each output measured itself) */
  async function runDiag(sec) {
    const r = await emit('fg:diag', { matchId: S.matchId, sec });
    if (!r.ok) { toast(r.error || 'Not done — try again', 'err'); return; }
    if (!S.outputs.some((o) => !o.monitor)) toast('No programme output is connected — add the overlay link to vMix first', 'err');
    else toast('Measuring for ' + r.sec + ' s — keep the vMix input running');
  }
  // what the numbers mean, in words — only what was measured
  function diagVerdict(d) {
    const tips = [];
    let k = 'ok';
    const fps = d.fps || 0, hz = d.hz || 0, low = d.fpsMin || 0;
    if (d.hidden) { tips.push('The page was hidden while it measured (vMix may pause an input that is not in use) — measure again with the input in Preview or on air.'); k = 'warn'; }
    if (hz && hz < 45) tips.push(`vMix draws this page ${Math.round(hz)} times a second — its Master Frame Rate. Motion cannot be smoother than that: for 50/60 fps graphics set vMix → Settings → Display → Master Frame Rate to 50p or 59.94p (and keep the outputs on the same rate).`);
    if (hz && fps < hz * 0.9) { tips.push(`It reached ${fps.toFixed(1)} of ${Math.round(hz)} frames a second — this computer could not keep up. Close other Web Browser inputs (each is a whole browser on the CPU), keep the monitor link out of vMix, and look at the CPU in vMix’s status bar.`); k = 'bad'; }
    else if (hz && low < hz * 0.8) { tips.push(`Its slowest second had ${Math.round(low)} frames — a short stall, most likely other work on this computer at that moment. Measure again during the match.`); if (k === 'ok') k = 'warn'; }
    if (d.software) tips.push('Drawn by the CPU, without the graphics card (vMix’s browser does this on many systems). The graphics only move and fade layers, which stays smooth this way — the limit is the CPU shared with the other inputs.');
    if (d.longTasks > 0) tips.push(`${d.longTasks} long task${d.longTasks > 1 ? 's' : ''} (${Math.round(d.longTaskMs)} ms) in the page while it measured.`);
    if (d.clock && d.clock.errMs != null && d.clock.errMs > 250) { tips.push(`Its link to the server is slow (±${Math.round(d.clock.errMs)} ms): the clock is still exact to that much — check the network of the vMix computer.`); if (k === 'ok') k = 'warn'; }
    if (d.errors && d.errors.length) { tips.push('Errors in the page: ' + d.errors.join(' · ')); k = 'bad'; }
    const head = k === 'ok' ? 'Smooth' : k === 'warn' ? 'Check this' : 'Not smooth';
    return { k, head, tips };
  }
  let diagKey = '';
  function paintDiag() {
    const host = $('#diagOut');
    if (!host) return;
    const outs = S.outputs.filter((o) => !o.monitor);
    const key = JSON.stringify(outs.map((o) => [o.outputId, o.w, o.h, o.diag]));
    if (key === diagKey && host.childElementCount) return;
    diagKey = key;
    if (!outs.length) { host.innerHTML = '<div class="dg"><span class="tiny">No programme output connected — add the overlay link to vMix (Web Browser input, 1920 × 1080).</span></div>'; return; }
    host.innerHTML = outs.map((o, i) => {
      const d = o.diag, name = 'Output ' + (i + 1) + (o.w ? ' · ' + o.w + ' × ' + o.h : '');
      if (!d) return `<div class="dg"><b>${esc(name)}</b><span class="tiny">Not measured yet</span></div>`;
      if (d.state === 'measuring') return `<div class="dg"><b>${esc(name)}</b><span class="tiny">Measuring for ${d.sec || 15} s…</span></div>`;
      const v = diagVerdict(d), n = (x, u) => (x == null ? '–' : Math.round(x * 10) / 10 + (u || ''));
      return `<div class="dg ${v.k}"><div class="dgh"><b>${esc(name)}</b><span class="pill ${v.k === 'ok' ? 'ok' : v.k === 'warn' ? 'warn' : 'bad'}">${v.head}</span></div>
        <div class="dgn"><span class="num big">${d.fps != null ? d.fps.toFixed(1) : '–'}</span><span>frames a second</span><span class="tiny">slowest second ${n(d.fpsMin)} · vMix draws ${d.hz ? Math.round(d.hz) : '–'} a second · ${n(d.sec, ' s')} measured</span></div>
        <div class="tiny">Frame time: typical ${n(d.p50, ' ms')} · 95% within ${n(d.p95, ' ms')} · 99% within ${n(d.p99, ' ms')} · longest ${n(d.maxMs, ' ms')} · ${n(d.janks)} late frames</div>
        <div class="tiny">Browser: Chrome ${esc(d.chrome || '?')} · ${d.software === true ? 'CPU drawing (no graphics card)' : d.software === false ? 'graphics card' : 'drawing unknown'}${d.gpu ? ' — ' + esc(d.gpu) : ''}${d.memMb ? ' · page memory ' + Math.round(d.memMb) + ' MB' : ''}${d.cores ? ' · ' + d.cores + ' cores' : ''}</div>
        <div class="tiny">Clock: server time known to ±${n(d.clock && d.clock.errMs, ' ms')} · each second appears ${n(d.clock && d.clock.lateP95, ' ms')} after it starts (95%)</div>
        ${v.tips.length ? '<ul class="tips">' + v.tips.map((t) => '<li>' + esc(t) + '</li>').join('') + '</ul>' : ''}</div>`;
    }).join('');
  }
  function paintActions() {
    $$('.actions[data-scene]').forEach((bar) => {
      const sc = bar.getAttribute('data-scene'), on = onAir(sc);
      const take = bar.querySelector('[data-act="take"]');
      if (take) take.textContent = on ? 'Update live' : 'Take live';
      ['hide', 'replay'].forEach((a) => { const b = bar.querySelector('[data-act="' + a + '"]'); if (b) b.disabled = !on; });
      const sel = bar.querySelector('[data-act="dur"]');
      if (sel && document.activeElement !== sel) {
        const want = on ? S.air.gfx.durationSec : S.forms[sc].dur;
        const val = want == null ? '' : String(want);
        if (!$$('option', sel).some((o) => o.value === val)) sel.insertAdjacentHTML('beforeend', `<option value="${val}">${val} s</option>`);
        sel.value = val;
      }
    });
  }
  function paintAir() {
    const g = S.air && S.air.gfx;
    const sig = g && g.scene === 'lineup' && g.data ? JSON.stringify([g.id, g.data.team, g.data.list, g.data.view, g.data.playerId, g.data.auto && g.data.auto.on, g.data.auto && g.data.auto.every, g.data.video && g.data.video.sound, g.data.video && g.data.video.loop]) : '';
    if (sig !== S.luSig) { S.luSig = sig; safeRender('lineup'); }
    paintStatus();
    paintActions();
  }
  function paintConn() {
    const p = $('#conn'), ban = $('#offline');
    if (!S.matchId) { p.hidden = true; ban.hidden = true; return; }
    const ok = !!(S.socket && S.socket.connected && S.joined);
    p.hidden = false;
    p.className = 'pill ' + (ok ? 'ok' : S.everJoined ? 'warn' : '');
    p.innerHTML = '<i></i>' + (ok ? 'Live' : S.everJoined ? 'Reconnecting…' : 'Connecting…');
    ban.hidden = ok || !S.everJoined;
  }

  /* ================================================================ ACTIONS */
  const paneOf = (el) => { const p = el.closest('.pane'); return p ? p.getAttribute('data-pane') : null; };
  const sceneOfPane = (pane) => (pane === 'formation' ? 'lineup' : pane);
  const edSide = (pane) => (pane === 'formation' ? S.side.formation : S.forms.lineup.team);
  function parseVal(raw, el) {
    if (el && el.type === 'checkbox') return el.checked;
    if (raw === '' || raw == null) return null;
    if (el && el.hasAttribute && el.hasAttribute('data-num')) { const n = Number(raw); return isFinite(n) ? n : null; }
    return raw;
  }
  function formChanged(scene) { saveForms(); safeRender(scene); afterFormChange(scene); }
  function setField(scene, f, raw, el) {
    if (!S.forms || !S.forms[scene]) return;
    const v = parseVal(raw, el);
    if (scene === 'lineup') { setLineupField(f, v); return; }
    const F = S.forms[scene];
    if (f === 'time') { F.time = v || ''; saveForms(); if (el && el.tagName === 'BUTTON') safeRender(scene); afterFormChange(scene); return; }
    if (f === 'team') {
      if (F.team === v) return;
      F.team = v === 'B' ? 'B' : 'A';
      ['takerId', 'targetId', 'playerId', 'keeperId'].forEach((k) => { if (k in F) F[k] = null; });
    } else if (f === 'outcome') {
      F.outcome = v;
      saveForms();
      safeRender(scene);
      // the outcome goes straight to air when the penalty is up — the score never changes with it
      if (onAir('penalty')) { cmd({ action: 'update', id: S.air.gfx.id, data: { outcome: v } }); return; }
      afterFormChange(scene);
      return;
    } else if (f === 'zone' || f === 'dist') {
      if (v != null) F[f] = v;
      F.ball = null;
    } else F[f] = v;
    formChanged(scene);
  }
  async function lineupLive(partial) {
    if (!onAir('lineup')) return null;
    const r = await cmd({ action: 'update', id: S.air.gfx.id, data: partial });
    if (!r.ok) { syncLineupForm(); S.luSig = ''; paintAir(); }
    return r;
  }
  function lineupChanged(partial) {
    saveForms();
    safeRender('lineup');
    if (onAir('lineup')) { if (partial) lineupLive(partial); }
    else afterFormChange('lineup');
  }
  function firstOf(team, list) { return G.orderOf(S.view.lineups[team], list)[0] || null; }
  function setLineupField(f, v) {
    const F = S.forms.lineup;
    if (f === 'team') {
      if (F.team === v) return;
      F.team = v === 'B' ? 'B' : 'A';
      if (!firstOf(F.team, F.list)) F.list = 'xi';
      F.playerId = firstOf(F.team, F.list);
      lineupChanged({ team: F.team, list: F.list, playerId: F.playerId });
    } else if (f === 'list') {
      F.list = v === 'subs' ? 'subs' : 'xi';
      F.playerId = firstOf(F.team, F.list);
      lineupChanged({ list: F.list, playerId: F.playerId });
    } else if (f === 'view') { F.view = v === 'formation' ? 'formation' : 'intro'; lineupChanged({ view: F.view }); }
    else if (f === 'video.sound') { F.video.sound = !!v; lineupChanged({ video: { sound: !!v } }); }
    else if (f === 'video.loop') { F.video.loop = !!v; lineupChanged({ video: { loop: !!v } }); }
    else if (f === 'auto.on') { F.auto.on = !!v; lineupChanged({ auto: { on: !!v, every: F.auto.every } }); }
    else if (f === 'auto.every') { F.auto.every = v || 8; lineupChanged({ auto: { on: F.auto.on, every: F.auto.every } }); }
  }
  function pickPlayer(pid) {
    const F = S.forms.lineup, lu = S.view.lineups[F.team];
    const inXi = G.orderOf(lu, 'xi').indexOf(pid) >= 0, inSubs = G.orderOf(lu, 'subs').indexOf(pid) >= 0;
    F.playerId = pid;
    if (!inXi && inSubs) F.list = 'subs';
    else if (inXi && !inSubs) F.list = 'xi';
    lineupChanged({ playerId: pid, list: F.list });
  }
  function stepPlayer(d) {
    const F = S.forms.lineup, order = G.orderOf(S.view.lineups[F.team], F.list);
    if (!order.length) return;
    let i = order.indexOf(F.playerId);
    i = i < 0 ? 0 : Math.max(0, Math.min(order.length - 1, i + d));
    if (order[i] === F.playerId) { toast(d > 0 ? 'That is the last player' : 'That is the first player'); return; }
    F.playerId = order[i];
    lineupChanged({ playerId: F.playerId });
  }
  function quickTake(what) {
    const F = S.forms.lineup;
    if (what === 'formation') F.view = 'formation';
    else { F.view = 'intro'; F.list = what === 'subs' ? 'subs' : 'xi'; F.playerId = firstOf(F.team, F.list); }
    saveForms();
    safeRender('lineup');
    return takeScene('lineup');
  }
  function videoCtl(v) {
    const video = v === 'pause' ? { state: 'pause' } : v === 'replay' ? { state: 'play', nonce: 'next' } : { state: 'play' };
    if (onAir('lineup')) return lineupLive({ video });
    if (S.preview.scene === 'lineup' && S.preview.data) {
      const d = S.preview.data;
      d.video = Object.assign({}, d.video, { state: video.state, nonce: (d.video.nonce || 0) + (v === 'replay' ? 1 : 0) });
      S.preview.rev++;
      pushPreview();
      return null;
    }
    toast('The line-up is not on air — the video controls work on the live graphic and the preview');
    return null;
  }
  function clearForm(scene, pane) {
    const d = defaults()[scene];
    d.team = S.forms[scene].team;
    if (scene === 'lineup' && pane === 'formation') d.view = 'formation';
    S.forms[scene] = d;
    if (S.markNo[scene] != null) S.markNo[scene] = '';
    if (scene === 'lineup' && onAir('lineup')) syncLineupForm();
    saveForms();
    if (S.preview.scene === scene) previewClear();
    if (scene === 'lineup') renderLineupPanes(); else safeRender(scene);
    toast('Cleared — nothing on air changed');
  }
  // the line-up editor
  function fixCaptain(D) { if (D.captainId && D.slots.indexOf(D.captainId) < 0 && D.subs.indexOf(D.captainId) < 0) D.captainId = null; }
  function edSlot(side, i, id) {
    const D = S.draft[side], prev = D.slots[i];
    if (id) {
      const j = D.slots.indexOf(id);
      if (j >= 0 && j !== i) D.slots[j] = prev;   // the two swap places
      const k = D.subs.indexOf(id);
      if (k >= 0) D.subs.splice(k, 1);
    }
    D.slots[i] = id;
    fixCaptain(D);
    D.dirty = true;
    renderLineupPanes();
  }
  function edSub(side, id) {
    const D = S.draft[side], k = D.subs.indexOf(id);
    if (k >= 0) D.subs.splice(k, 1); else if (D.subs.length < 23) D.subs.push(id);
    fixCaptain(D);
    D.dirty = true;
    renderLineupPanes();
  }
  function edFormation(side, f) {
    const D = S.draft[side];
    if (!G.FORMATIONS[f] || f === D.formation) return;
    D.formation = f;
    D.pos = D.pos.map(() => null);
    D.label = '';
    D.dirty = true;
    renderLineupPanes();
  }
  // each slot takes a player of that position, else of the same group (DF / MF / FW), else the next free one
  function edFill(side) {
    const D = S.draft[side], players = teamPlayers(side);
    if (!players.length) return;
    const used = {};
    const pickFor = (role) => {
      const free = players.filter((p) => !used[p.playerId]);
      const grp = G.POSITION_GROUPS[role];
      return free.filter((p) => p.position === role)[0] || free.filter((p) => G.POSITION_GROUPS[p.position] === grp)[0] ||
        free.filter((p) => (role === 'GK' ? true : p.position !== 'GK'))[0] || free[0] || null;
    };
    D.slots = G.slotsOf(D.formation).map((s) => { const p = pickFor(s.role); if (p) used[p.playerId] = 1; return p ? p.playerId : null; });
    D.subs = players.filter((p) => !used[p.playerId]).slice(0, 12).map((p) => p.playerId);
    fixCaptain(D);
    D.dirty = true;
    renderLineupPanes();
    toast('Filled from the squad — check it, then Save line-up');
  }
  async function saveDraft(side, el) {
    const D = S.draft[side];
    if (!teamOf(side).teamId) { toast('Choose the team under Setup first', 'err'); return; }
    const body = { formation: D.formation, label: D.label, slots: D.slots, pos: D.pos, subs: D.subs, captainId: D.captainId, coach: D.coach };
    const r = await busy(el, () => api('PUT', '/api/football/matches/' + mid() + '/lineups/' + side, body));
    if (!r.ok) { toast(errOf(r), 'err'); return; }
    S.draft[side] = null;
    setView(r.json.match);
    toast(sideName(side) + ' line-up saved', 'ok');
  }
  // Setup
  // the details typed in this pane (Setup and the match introduction each have their own)
  async function saveMatchDetails(el) {
    const pane = el.closest('.pane') || document, body = {};
    $$('[data-s]', pane).forEach((i) => { body[i.getAttribute('data-s')] = i.value.trim(); });
    const r = await busy(el, () => api('PUT', '/api/football/matches/' + mid(), body));
    if (!r.ok) { toast(errOf(r), 'err'); return; }
    setView(r.json.match);
    toast('Match details saved', 'ok');
  }
  function emblemUp() {
    pickFile(LOGO_TYPES, async (f) => {
      let d;
      try { d = await readImage(f, 512, 580 * 1024, true); } catch (e) { toast(e.message, 'err'); return; }
      const o = await offerCut(d);
      await saveEmblem(o.d, o.cut);
    });
  }
  // a new emblem picture, and the look a see-through one gets by itself
  async function saveEmblem(d, cut) {
    const a = await analyseImage(d);
    const r = await api('PUT', '/api/football/matches/' + mid() + '/competition-logo', { logo: d, meta: a ? a.meta : null });
    if (!r.ok) { toast(errOf(r), 'err'); return; }
    setView(r.json.match);
    const cur = (r.json.match.competition || {}).logoBg || '#ffffff', look = lookFor(a, cur, cut);
    if (look !== cur) await emblemBg(look);
    toast('Competition emblem saved' + (cut ? ', its background removed' : '') + (look !== cur ? ' — Emblem background: ' + LOOK_NAME[look] : ''), 'ok');
  }
  async function emblemCut(el) {
    const comp = S.view.competition || {};
    if (!comp.logo) return;
    const cut = await busy(el, () => cutGround(comp.logo));
    if (!cut) { toast(NO_GROUND, 'err'); return; }
    await busy(el, () => saveEmblem(cut, true));
  }
  async function emblemBg(v) {
    const r = await api('PUT', '/api/football/matches/' + mid(), { emblemBg: v });
    if (!r.ok) { toast(errOf(r), 'err'); return; }
    setView(r.json.match);
  }
  // which emblem the match shows: the default, its upload (none yet: pick one), or none
  async function emblemMode(v, el) {
    const comp = S.view.competition || {};
    if (v === (comp.emblem || '')) return;
    if (v === 'custom' && !comp.hasUpload) return emblemUp();
    const r = await busy(el, () => api('PUT', '/api/football/matches/' + mid(), { emblem: v }));
    if (!r.ok) { toast(errOf(r), 'err'); return; }
    setView(r.json.match);
    toast(v === 'nfl' ? 'Emblem: NFL (default)' : v === 'none' ? 'Emblem: none' : 'Emblem: your upload', 'ok');
  }
  async function emblemDel(el) {
    const r = await busy(el, () => api('PUT', '/api/football/matches/' + mid() + '/competition-logo', { logo: null }));
    if (!r.ok) { toast(errOf(r), 'err'); return; }
    setView(r.json.match);
    toast((r.json.match.competition || {}).emblem === 'none' ? 'Upload removed' : 'Upload removed — back to the NFL emblem (default)');
  }
  async function pickTeam(side, el) {
    const id = el.value || null, cur = teamOf(side).teamId || null;
    if (id === cur) return;
    const ok = await confirmBox('Change the ' + (side === 'A' ? 'home' : 'away') + ' team?', 'This side’s line-up for this match is cleared. Players, photos and videos stay with their team.', 'Change team');
    if (!ok) { el.value = cur || ''; return; }
    const r = await api('PUT', '/api/football/matches/' + mid(), { ['team' + side]: id });
    if (!r.ok) { el.value = cur || ''; toast(errOf(r), 'err'); return; }
    S.draft[side] = null;
    setView(r.json.match);
    toast('Team changed', 'ok');
  }
  async function setStyle(k, v) {
    const r = await api('PUT', '/api/football/matches/' + mid(), { style: { [k]: v } });
    if (!r.ok) { toast(errOf(r), 'err'); return; }
    setView(r.json.match);
  }
  async function deleteMatch() {
    if (!(await confirmBox('Delete this match?', 'Its overlay link stops working. Teams, players, photos and videos stay.', 'Delete match', true))) return;
    const r = await api('DELETE', '/api/football/matches/' + mid());
    if (!r.ok) { toast(errOf(r), 'err'); return; }
    toast('Match deleted');
    go('/football-graphics');
  }
  async function refreshMine() {
    const r = await api('GET', '/api/football/mine');
    if (r.ok) S.mine = r.json;
    return S.mine;
  }

  async function act(a, el, pane) {
    const bar = el.closest('[data-scene]');
    const scene = bar ? bar.getAttribute('data-scene') : sceneOfPane(pane);
    const view = bar && bar.getAttribute('data-view') ? bar.getAttribute('data-view') : null;
    const v = el.getAttribute('data-v');
    switch (a) {
      /* the scoreboard */
      case 'sb-show': return busy(el, () => cmd({ action: 'sb-show', layout: v }));
      case 'sb-hide': return busy(el, () => cmd({ action: 'sb-hide' }));
      case 'sb-replay': return busy(el, () => cmd({ action: 'sb-replay' }));
      case 'pv-sb': return previewSb(v);
      case 'goal': return scoreCmd({ op: 'goal', team: el.getAttribute('data-team'), delta: +el.getAttribute('data-d') });
      case 'score-set': {
        const A = parseInt($('#setA').value, 10), B = parseInt($('#setB').value, 10);
        if (!(A >= 0 && A <= 99 && B >= 0 && B <= 99)) { toast('Type both scores, 0–99', 'err'); return null; }
        const r = await scoreCmd({ op: 'set', A, B });
        if (r.ok) { $('#setA').value = ''; $('#setB').value = ''; toast('Score set', 'ok'); }
        return r;
      }
      case 'pens-on': return scoreCmd({ op: 'pens', on: el.checked });
      case 'pens': return scoreCmd({ op: 'pens', team: el.getAttribute('data-team'), delta: +el.getAttribute('data-d') });
      case 'pens-reset': return scoreCmd({ op: 'pens', reset: true });
      case 'clock-toggle': return clockCmd({ op: S.clock.running ? 'pause' : 'start' });
      case 'period': return setPeriod(v);
      case 'clock-adj': return clockCmd({ op: 'adjust', deltaMs: +v });
      case 'clock-set': {
        const ms = parseClock($('#setClk').value);
        if (ms == null) { toast('Type the time as mm:ss — e.g. 44:30', 'err'); return null; }
        const r = await clockCmd({ op: 'set', ms });
        if (r.ok) $('#setClk').value = '';
        return r;
      }
      case 'added': return clockCmd({ op: 'added', minutes: Math.max(0, Math.min(30, S.clock.added + +el.getAttribute('data-d'))) });
      case 'clock-half': return clockCmd({ op: 'config', half: +el.value });
      case 'clock-et': return clockCmd({ op: 'config', et: +el.value });
      case 'clock-split': return clockCmd({ op: 'config', split: el.checked });
      case 'clock-reset':
        if (await confirmBox('Reset the clock?', 'The clock goes back to 00:00 and the match to pre-match. The score stays.', 'Reset the clock', true)) return clockCmd({ op: 'reset' });
        return null;
      /* every graphic's bar */
      case 'preview': return previewScene(scene, view);
      case 'take': return busy(el, () => takeScene(scene, view));
      case 'hide': return busy(el, () => hideScene(scene));
      case 'replay': return busy(el, () => replayScene(scene));
      case 'clear': return clearForm(scene, pane);
      case 'dur': return setDuration(scene, el.value);
      /* the line-up */
      case 'lu-pick': return pickPlayer(v);
      case 'lu-step': return stepPlayer(+el.getAttribute('data-d'));
      case 'lu-quick': return busy(el, () => quickTake(v));
      case 'vid': return videoCtl(v);
      /* the line-up editor (Team line-up and Formation) */
      case 'ed-slot': return edSlot(edSide(pane), +v, el.value || null);
      case 'ed-sub': return edSub(edSide(pane), v);
      case 'ed-formation': return edFormation(edSide(pane), el.value);
      case 'ed-fill': return edFill(edSide(pane));
      case 'ed-captain': { const D = S.draft[edSide(pane)]; D.captainId = el.value || null; D.dirty = true; return renderLineupPanes(); }
      case 'ed-coach': { const D = S.draft[edSide(pane)]; D.coach = el.value.trim().slice(0, 60); D.dirty = true; return paintDraftState(); }
      case 'ed-label': { const D = S.draft[edSide(pane)]; D.label = el.value.trim().slice(0, 16); D.dirty = true; return paintDraftState(); }
      case 'ed-discard': { const sd = edSide(pane); S.draft[sd] = null; resetDrafts(); return renderLineupPanes(); }
      case 'ed-save': return saveDraft(edSide(pane), el);
      case 'fm-reset': { const D = S.draft[edSide(pane)]; D.pos = D.pos.map(() => null); D.dirty = true; return renderLineupPanes(); }
      case 'pane-side': S.side[pane] = v === 'B' ? 'B' : 'A'; S.editing = null; return safeRender(pane);
      /* set pieces */
      case 'time-now': return setField(scene, 'time', minuteNow(), el);
      case 'time-clear': return setField(scene, 'time', '', el);
      case 'wall': { const F = S.forms.freekick; F.wall = Math.max(0, Math.min(7, (F.wall || 0) + +el.getAttribute('data-d'))); return formChanged('freekick'); }
      case 'place': S.place[pane] = v; return safeRender(pane);
      case 'mk-clear': S.forms[scene].markers = []; return formChanged(scene);
      case 'ball-reset': S.forms.freekick.ball = null; return formChanged('freekick');
      /* the squads */
      case 'p-add': case 'p-bulk': case 'p-edit': case 'p-cancel': case 'p-save': case 'p-del':
      case 'vid-up': case 'vid-del': case 'vid-play': case 'pho-up': case 'pho-del':
        return squadAction(a, el, matchSquad());
      /* setup */
      case 'copy': return copyText(v);
      case 'match-save': case 'details-save': return saveMatchDetails(el);
      case 'emblem-bg': {
        const cur = (S.view.competition || {}).logoBg || '#ffffff';
        return emblemBg(v === 'white' ? '#ffffff' : v === 'none' || v === 'outline' ? v : bgKind(cur) === 'colour' ? cur : '#0b1017');
      }
      case 'emblem-bgc': return emblemBg(el.value);
      case 'diag-run': return busy(el, () => runDiag(+v || 15));
      case 'emblem-up': return emblemUp();
      case 'emblem-mode': return emblemMode(v, el);
      case 'emblem-cut': return emblemCut(el);
      case 'emblem-del': return emblemDel(el);
      case 'team-pick': return pickTeam(v, el);
      case 'team-edit': { const t = teamOf(v); if (t.teamId) teamSheet(t.teamId, () => refreshMine()); return null; }
      case 'team-new': return teamSheet(null, () => refreshMine().then(() => safeRender('setup')));
      case 'style': return setStyle(el.getAttribute('data-k'), el.type === 'checkbox' ? el.checked : el.value);
      case 'speed': return setStyle('speed', +v);
      case 'match-del': return deleteMatch();
      default: return null;
    }
  }
  function onPaneClick(e) {
    const pitch = e.target.closest('[data-pitch]');
    if (pitch) { pitchClick(e, pitch); return; }
    const el = e.target.closest('[data-act],[data-f]');
    if (!el || el.disabled) return;
    if (el.tagName === 'SELECT' || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return;   // their change event does it
    const pane = paneOf(el);
    if (el.hasAttribute('data-f')) { setField(sceneOfPane(pane), el.getAttribute('data-f'), el.getAttribute('data-v'), el); return; }
    act(el.getAttribute('data-act'), el, pane);
  }
  function onPaneChange(e) {
    const el = e.target;
    if (!el || !el.matches || !el.matches('select,input,textarea')) return;
    const pane = paneOf(el);
    if (el.hasAttribute('data-f')) { setField(sceneOfPane(pane), el.getAttribute('data-f'), el.value, el); return; }
    if (el.hasAttribute('data-act')) act(el.getAttribute('data-act'), el, pane);
  }
  function onPaneInput(e) {
    const el = e.target;
    if (!el || el.tagName !== 'INPUT' || el.type === 'checkbox') return;
    const pane = paneOf(el);
    if (el.getAttribute('data-f') === 'time' && S.forms[sceneOfPane(pane)]) { S.forms[sceneOfPane(pane)].time = el.value; saveForms(); }
    else if (el.getAttribute('data-act') === 'mk-no') S.markNo[pane] = el.value;
  }

  /* ---------------------------------------------------------- teams (create / edit, with their squad) */
  async function teamSheet(teamId, onDone) {
    let team = null, players = [], logo;   // logo: undefined = as it is, null = remove, a data URL = new
    if (teamId) {
      const r = await api('GET', '/api/football/teams/' + encodeURIComponent(teamId));
      if (!r.ok) { toast(errOf(r), 'err'); return; }
      team = r.json.team;
      players = r.json.players || [];
    }
    // colours: primary is the operator's own (manual) colour; auto the one read from the logo; mode says which is used
    const fromTeam = (t) => ({ primary: t.colors.manual || t.colors.primary, secondary: t.colors.secondary, text: t.colors.text,
      mode: t.colors.mode === 'auto' ? 'auto' : 'manual', auto: t.colors.auto || null, palette: (t.colors.palette || []).slice(), logoBg: t.logoBg || '#ffffff' });
    const form = Object.assign(team
      ? { name: team.name, shortName: team.shortName, coach: team.coach, formation: team.formation }
      : { name: '', shortName: '', coach: '', formation: '4-3-3' },
    team ? fromTeam(team) : { primary: '#1d4ed8', secondary: '#ffffff', text: '#ffffff', mode: 'auto', auto: null, palette: [], logoBg: '#ffffff' });
    let meta;   // undefined = as saved; else what this device read from the logo (sent with Save)
    const s = sheet(team ? team.name : 'New team', '<div data-ts-fields></div><div data-ts-look></div><div data-ts-save></div><div data-ts-squad></div>', { wide: true, onClose: () => { S.editing = null; if (onDone) onDone(); } });
    const body = s.el.querySelector('.sheet-b');
    const ctx = {
      player: (pid) => players.filter((p) => p.playerId === pid)[0],
      patch(pl) { players = players.map((p) => (p.playerId === pl.playerId ? Object.assign({}, p, pl) : p)); },
      render() { paintSquad(); },
      async refresh() {
        const r = await api('GET', '/api/football/teams/' + encodeURIComponent(team.teamId));
        if (r.ok) { team = r.json.team; players = r.json.players || []; }
        paintSquad();
        if (S.matchId && (teamOf('A').teamId === team.teamId || teamOf('B').teamId === team.teamId)) {
          const m = await api('GET', '/api/football/matches/' + mid());
          if (m.ok && S.matchId) setView(m.json.match);
        }
      }
    };
    function paintFields() {
      body.querySelector('[data-ts-fields]').innerHTML = `<div class="group">
        ${row('Name', `<input type="text" data-t="name" value="${esc(form.name)}" maxlength="48" placeholder="Team name" autofocus>`)}
        ${row('Short name', `<input type="text" data-t="shortName" value="${esc(form.shortName)}" maxlength="4" placeholder="e.g. RIV" style="width:100px;text-transform:uppercase">`, '3–4 letters, on the corner scorebug')}
        ${row('Head coach', `<input type="text" data-t="coach" value="${esc(form.coach)}" maxlength="60" placeholder="Optional">`)}
        ${row('Usual formation', `<select data-t="formation" style="width:auto">${G.FORMATION_ORDER.map((f) => `<option${f === form.formation ? ' selected' : ''}>${f}</option>`).join('')}</select>`)}
      </div>`;
      body.querySelector('[data-ts-save]').innerHTML = `<div class="group"><div class="row"><div class="ctl">${team ? '<button class="btn danger" type="button" data-ts="del">Delete team</button>' : ''}<span class="spacer" style="flex:1"></span><button class="btn primary" type="button" data-ts="save">${team ? 'Save team' : 'Create team'}</button></div></div></div>`;
      paintLook();
    }
    const tsSeg = (what, opts, cur, off) => '<div class="seg" role="group">' + opts.map((o) =>
      `<button type="button" data-ts="${what}" data-v="${o[0]}" class="${o[0] === cur ? 'on' : ''}" aria-pressed="${o[0] === cur}"${off && off(o[0]) ? ' disabled' : ''}>${esc(o[1])}</button>`).join('') + '</div>';
    // the logo, its box and the team's colours — drawn as the graphics will draw them
    function paintLook() {
      const lg = logo === undefined ? (team && team.logo) : logo;
      const lm = meta !== undefined ? meta : (logo === undefined && team ? team.logoMeta : null);
      const autoOk = !!(lg && form.auto);
      const mode = form.mode === 'auto' && autoOk ? 'auto' : 'manual';
      const eff = mode === 'auto' ? form.auto : form.primary;
      const bk = bgKind(form.logoBg), tag = String(form.shortName || initials(form.name) || '?').toUpperCase();
      const chips = (form.palette || []).map((c) => `<button type="button" class="chipc${c === eff ? ' on' : ''}" data-ts="pal" data-v="${esc(c)}" style="background:${esc(c)}" title="Use ${esc(c)}" aria-label="Use ${esc(c)}"></button>`).join('');
      const ownBg = lg && (bk === 'none' || bk === 'outline') && lm && lm.bg;
      body.querySelector('[data-ts-look]').innerHTML = `<div class="group"><div class="gh"><h3>Logo and colours</h3></div>
        ${row('Logo or flag', `<span class="lgstage">${logoPreview(lg, lm, form.logoBg, { color: eff, text: tag }, 64)}</span>` +
          `<button class="btn sm" type="button" data-ts="logo-up">${lg ? 'Change' : 'Upload'}</button>${lg ? '<button class="btn sm" type="button" data-ts="logo-del">Remove</button>' : ''}` +
          (lg && !(lm && lm.alpha) ? '<button class="btn sm" type="button" data-ts="logo-cut">Remove background</button>' : ''),
          'PNG, JPEG, WebP or SVG. Its empty margin is left out and every logo gets the same visual size in its box — never stretched, never cropped. The same on the scoreboard, the set pieces and the match introduction.')}
        ${row('Logo background', tsSeg('bg', BG_CHOICES, bk) +
          (bk === 'colour' ? `<input type="color" data-t="logoBg" value="${esc(form.logoBg)}" aria-label="Logo background colour">` : ''),
          ownBg ? 'This picture has its own plain background, which still shows with ' + (bk === 'none' ? 'None' : 'Outline') + '. Remove background (above) takes it out.'
            : 'The box the logo sits in. Outline: no box — the logo in its own shape with a thin white line round it (chosen by itself for a see-through PNG). None lets the board show through a see-through PNG.')}
        ${row('Team colour', tsSeg('cmode', [['auto', 'Automatic'], ['manual', 'Manual']], mode, (v) => v === 'auto' && !autoOk) +
          `<input type="color" data-t="primary" value="${esc(eff)}" aria-label="Team colour"${mode === 'auto' ? ' disabled' : ''}>` +
          (chips ? `<span class="chips">${chips}</span>` : '') +
          (mode === 'manual' && autoOk ? '<button class="btn sm plain" type="button" data-ts="cauto">Reset to automatic</button>' : ''),
          mode === 'auto' ? 'Read from the logo: its strongest brand colour — see-through, white and grey parts are left out. Tap a colour above to choose your own.'
            : autoOk ? 'Your own choice — it stays until you press Reset to automatic.' : lg ? 'Your own choice.' : 'Upload a logo and the colour is read from it — or choose it here.')}
        ${row('Second colour', `<input type="color" data-t="secondary" value="${esc(form.secondary)}" aria-label="Second colour">`, 'The accent line under the team’s name')}
        ${row('On air', `<span class="sbchip"><i style="background:${esc(eff)};color:${G.inkFor(eff)}">2</i><b>${esc(tag)}</b><em style="background:linear-gradient(90deg,${esc(eff)},${esc(form.secondary)})"></em></span>`,
          'The score box in the team colour — its digits turn white or black by themselves, whichever reads better')}
      </div>`;
    }
    function paintSquad() {
      body.querySelector('[data-ts-squad]').innerHTML = team
        ? addPlayerHtml(team.teamId) + squadHtml(players.slice().sort(byOrder), team, team.colors.primary)
        : '<div class="note">Create the team first — then add its players, their photos and videos here.</div>';
    }
    paintFields();
    paintSquad();
    // a team saved before logos were read: read its logo now (saved with the team when it is next saved)
    if (team && team.logo && (!team.logoMeta || !form.palette.length)) {
      analyseImage(team.logo).then((a) => {
        if (!a || logo !== undefined) return;   // a new logo was chosen meanwhile
        if (!team.logoMeta) meta = a.meta;
        if (!form.palette.length) { form.palette = a.palette; form.auto = a.auto; }
        paintLook();
      });
    }
    // a new picture for the logo (sent with Save): its shape and colours read, the look a see-through one gets
    async function useLogo(d, cut) {
      const a = await analyseImage(d);
      logo = d;
      meta = a ? a.meta : null;
      form.palette = a ? a.palette : [];
      form.auto = a ? a.auto : null;
      const was = form.logoBg;
      form.logoBg = lookFor(a, form.logoBg, cut);
      paintLook();
      toast('Logo ready' + (cut ? ', its background removed' : '') + (form.logoBg !== was ? ' — Logo background: ' + LOOK_NAME[form.logoBg] : '') + ' — press ' + (team ? 'Save team' : 'Create team'));
    }
    const LOOK = { primary: 1, secondary: 1, logoBg: 1 };
    const keep = (e) => {
      const k = e.target.getAttribute && e.target.getAttribute('data-t');
      if (!k) return;
      form[k] = e.target.value;
      if (k === 'primary') form.mode = 'manual';
      if (e.type === 'change' && LOOK[k]) paintLook();   // a colour well is redrawn once it closes
      if (k === 'shortName' && e.type === 'change') paintLook();
    };
    body.addEventListener('input', keep);
    body.addEventListener('change', keep);
    body.addEventListener('click', async (e) => {
      const t = e.target.closest('[data-ts]');
      if (t) {
        const what = t.getAttribute('data-ts');
        if (what === 'logo-up') {
          pickFile(LOGO_TYPES, async (f) => {
            let d;
            try { d = await readImage(f, 512, 580 * 1024, true); } catch (err) { toast(err.message, 'err'); return; }
            const o = await offerCut(d);
            await useLogo(o.d, o.cut);
          });
        } else if (what === 'logo-cut') {
          const cur = logo === undefined ? (team && team.logo) : logo;
          const cut = cur ? await busy(t, () => cutGround(cur)) : null;
          if (!cut) { toast(NO_GROUND, 'err'); return; }
          await useLogo(cut, true);
        } else if (what === 'logo-del') {
          // the team keeps the colour it shows now, as its own
          if (form.mode === 'auto' && form.auto) form.primary = form.auto;
          logo = null; meta = null; form.auto = null; form.palette = []; form.mode = 'manual';
          paintLook();
        } else if (what === 'bg') {
          const v = t.getAttribute('data-v');
          const eff = form.mode === 'auto' && form.auto ? form.auto : form.primary;
          form.logoBg = v === 'white' ? '#ffffff' : v === 'none' || v === 'outline' ? v : bgKind(form.logoBg) === 'colour' ? form.logoBg : (bgKind(eff) === 'colour' ? eff : '#0b1017');
          paintLook();
        } else if (what === 'cmode') { form.mode = t.getAttribute('data-v') === 'auto' ? 'auto' : 'manual'; paintLook(); }
        else if (what === 'pal') { form.primary = t.getAttribute('data-v'); form.mode = 'manual'; paintLook(); }
        else if (what === 'cauto') { form.mode = 'auto'; paintLook(); }
        else if (what === 'save') {
          if (!form.name.trim()) { toast('The team needs a name', 'err'); return; }
          const b = { name: form.name.trim(), shortName: String(form.shortName || '').trim(), coach: String(form.coach || '').trim(), formation: form.formation,
            colors: { primary: form.primary, secondary: form.secondary, text: form.text, mode: form.mode, auto: form.auto, palette: form.palette }, logoBg: form.logoBg };
          if (logo !== undefined) b.logo = logo;
          if (meta !== undefined) b.logoMeta = meta;
          const r = await busy(t, () => (team ? api('PUT', '/api/football/teams/' + encodeURIComponent(team.teamId), b) : api('POST', '/api/football/teams', b)));
          if (!r.ok) { toast(errOf(r), 'err'); return; }
          const created = !team;
          team = r.json.team;
          logo = undefined;
          meta = undefined;
          Object.assign(form, fromTeam(team));
          form.shortName = team.shortName;
          s.el.querySelector('.sheet-h h3').textContent = team.name;
          paintFields();
          if (created) paintSquad(); else await ctx.refresh();
          toast(created ? 'Team created — now add its players' : 'Team saved', 'ok');
        } else if (what === 'del') {
          if (!(await confirmBox('Delete ' + team.name + '?', 'Its players, their photos and videos go too. A team that plays in a match cannot be deleted.', 'Delete team', true))) return;
          const r = await api('DELETE', '/api/football/teams/' + encodeURIComponent(team.teamId));
          if (!r.ok) { toast(errOf(r), 'err'); return; }
          toast(team.name + ' deleted');
          s.close();
        }
        return;
      }
      const el = e.target.closest('[data-act]');
      if (el && !el.disabled && el.tagName !== 'SELECT' && el.tagName !== 'INPUT') squadAction(el.getAttribute('data-act'), el, ctx);
    });
    // Enter in the add-a-player row adds the player
    body.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.target.tagName !== 'INPUT' || !e.target.getAttribute('data-new')) return;
      e.preventDefault();
      const b = e.target.closest('.pedit').querySelector('[data-act="p-add"]');
      if (b) b.click();
    });
  }

  /* ---------------------------------------------------------- home: matches and teams */
  function renderHome() {
    const m = S.mine || { matches: [], teams: [] };
    $('#matchList').innerHTML = m.matches.length ? m.matches.map((x) => `<button type="button" class="tile" data-open="${esc(x.matchId)}">
        <div class="t1">${esc(x.title || (x.nameA + ' v ' + x.nameB))}</div>
        <div class="vs"><span>${esc(x.nameA)}</span><span class="muted">v</span><span>${esc(x.nameB)}</span><span class="sc">${x.score.A}–${x.score.B}</span></div>
        <div class="meta"><span>${esc((G.PERIODS[x.period] || {}).label || '')}</span><span>· ${esc(ago(x.updatedAt))}</span></div></button>`).join('')
      : '<div class="card empty" style="grid-column:1/-1">No matches yet. Create one to get its overlay link for vMix / OBS.</div>';
    $('#teamList').innerHTML = m.teams.length ? m.teams.map((t) => `<button type="button" class="tile" data-team="${esc(t.teamId)}"><div class="vs">${crest(t, 'big')}
        <div style="min-width:0"><div class="t1" style="margin:0">${esc(t.name)}</div><div class="meta" style="margin-top:4px"><span>${t.players} player${t.players === 1 ? '' : 's'}</span><span>· ${t.videos} video${t.videos === 1 ? '' : 's'}</span><span>· ${esc(t.formation)}</span></div></div></div></button>`).join('')
      : '<div class="card empty" style="grid-column:1/-1">No teams yet. A team holds its players with their photos and videos, and is used again in every match.</div>';
  }
  function newMatchSheet() {
    const teams = (S.mine && S.mine.teams) || [];
    const opts = '<option value="">— Choose later —</option>' + teams.map((t) => `<option value="${esc(t.teamId)}">${esc(t.name)}</option>`).join('');
    const s = sheet('New match', `<div class="group">
        ${row('Title', '<input type="text" id="nmTitle" maxlength="80" placeholder="e.g. Final" autofocus>')}
        ${row('Competition', '<input type="text" id="nmComp" maxlength="60" placeholder="Optional">')}
        ${row('Venue', '<input type="text" id="nmVenue" maxlength="80" placeholder="Optional">')}
        ${row('Home team', `<select id="nmA">${opts}</select>`)}
        ${row('Away team', `<select id="nmB">${opts}</select>`)}
        ${row('Halves', `<select id="nmHalf" style="width:auto">${G.HALVES.map((h) => `<option value="${h}">${h} minutes</option>`).join('')}</select>`)}
      </div>${teams.length < 2 ? '<div class="note">Create the two teams first (Teams → New team) — or choose them later under Setup.</div>' : ''}`,
    { closeLabel: 'Cancel', foot: '<button class="btn primary" type="button" id="nmGo">Create match</button>' });
    s.el.querySelector('#nmGo').addEventListener('click', async (e) => {
      const g = (id) => s.el.querySelector(id).value.trim();
      const b = { title: g('#nmTitle'), competition: g('#nmComp'), venue: g('#nmVenue'), teamA: g('#nmA') || null, teamB: g('#nmB') || null, half: +g('#nmHalf') };
      if (b.teamA && b.teamA === b.teamB) { toast('Pick two different teams', 'err'); return; }
      const r = await busy(e.currentTarget, () => api('POST', '/api/football/matches', b));
      if (!r.ok) { toast(errOf(r), 'err'); return; }
      s.close();
      go('/football-graphics?match=' + encodeURIComponent(r.json.match.matchId));
    });
  }

  /* ================================================================ PAGES AND THE CONNECTION */
  function show(id) { ['home', 'match', 'msg'].forEach((k) => { $('#' + k).hidden = k !== id; }); }
  function setPane(name) {
    if (PANES.indexOf(name) < 0) name = 'scoreboard';
    S.pane = name;
    store.set('fg_pane', name);
    $$('#tabs [data-pane]').forEach((b) => { b.classList.toggle('on', b.getAttribute('data-pane') === name); b.setAttribute('aria-selected', String(b.getAttribute('data-pane') === name)); });
    $$('#panes .pane').forEach((p) => p.classList.toggle('on', p.getAttribute('data-pane') === name));
  }
  function leaveMatch() {
    if (S.socket) { try { S.socket.disconnect(); } catch (e) { /* gone */ } }
    S.socket = null; S.joined = false; S.everJoined = false; S.matchId = null; S.view = null; S.pvwReady = false; S.luSig = ''; S.editing = null;
    clearTimeout(clockTimer); clockTimer = 0;
    S.air = G.publicAir(G.idle(0), 0); S.outputs = [];
    ['#pvw', '#pgm'].forEach((k) => { const f = $(k); if (f && f.getAttribute('src')) f.setAttribute('src', 'about:blank'); });
    $$('#panes .pane').forEach((p) => { p.innerHTML = ''; });
    paintConn();
  }
  function showMsg(title, text, signin) {
    leaveMatch();
    show('msg');
    $('#msgTitle').textContent = title;
    $('#msgText').textContent = text || '';
    $('#msgSignIn').hidden = !signin;
  }
  function route(force) {
    const id = new URLSearchParams(location.search).get('match');
    if (force) leaveMatch();
    if (id) openMatch(id); else openHome();
  }
  function go(url) {
    if (url !== location.pathname + location.search) history.pushState(null, '', url);
    route();
  }
  async function openHome() {
    leaveMatch();
    show('home');
    document.title = 'AllSportsLive · Football Graphics';
    renderCrumb();
    await Auth.ready;
    if (S.matchId) return;
    if (!Auth.user) { $('#signin').hidden = false; $('#lists').hidden = true; return; }
    $('#signin').hidden = true;
    $('#lists').hidden = false;
    if (!S.mine) { $('#matchList').innerHTML = '<div class="card empty" style="grid-column:1/-1">Loading…</div>'; $('#teamList').innerHTML = ''; }
    const r = await api('GET', '/api/football/mine');
    if (S.matchId) return;   // the operator moved on meanwhile
    if (!r.ok) { $('#matchList').innerHTML = `<div class="card empty" style="grid-column:1/-1">${esc(errOf(r))}</div>`; return; }
    S.mine = r.json;
    renderHome();
  }
  async function openMatch(id) {
    if (S.matchId === id && S.view) { show('match'); return; }
    leaveMatch();
    S.matchId = id;
    show('match');
    paintConn();
    await Auth.ready;
    if (S.matchId !== id) return;
    if (!Auth.user) { showMsg('Sign in to run this match', 'A match belongs to the Google account that made it.', true); return; }
    const r = await api('GET', '/api/football/matches/' + encodeURIComponent(id));
    if (S.matchId !== id) return;
    if (!r.ok) { showMsg(r.status === 404 ? 'Match not found' : r.status === 403 ? 'This is not your match' : 'Could not open the match', errOf(r)); return; }
    const m = r.json.match;
    S.key = m.key;
    S.score = G.cleanScore(m.score);
    S.clock = G.cleanClock(m.clock);
    S.air = m.air || S.air;
    S.outputs = r.json.outputs || [];
    S.forms = loadForms(id);
    S.draft = { A: null, B: null };
    S.preview = { scene: null, data: null, sb: null, id: 0, rev: 0, sbReplay: 0 };
    S.view = m;
    resetDrafts();
    $('#pvw').setAttribute('src', overlayUrl('&preview=1'));
    $('#pgm').setAttribute('src', overlayUrl('&monitor=1'));
    setPane(S.pane);
    renderAll();
    connect();
    syncTime();
    if (!S.mine) refreshMine().then(() => { if (S.matchId === id) safeRender('setup'); });
  }
  // one round trip → a sample; the clock is redrawn only if the estimate moved
  function took(t0, server) { if (ST.add(t0, G.monoNow(), server)) clockTick(); }
  async function pingHttp() {
    const t0 = G.monoNow();
    try { const j = await (await fetch('/api/football/time', { cache: 'no-store' })).json(); took(t0, j && j.now); } catch (e) { /* the next one */ }
  }
  function pingSocket() {
    const s = S.socket;
    if (!s || !s.connected) return Promise.resolve();
    return new Promise((resolve) => {
      const t0 = G.monoNow();
      let over = false;
      const to = setTimeout(() => { over = true; resolve(); }, 5000);
      s.emit('fg:time', {}, (r) => { if (over) return; over = true; clearTimeout(to); took(t0, r && r.now); resolve(); });
    });
  }
  let syncing = false;
  async function syncTime(n) {
    if (syncing) return;
    syncing = true;
    try {
      for (let i = 0; i < (n || 4); i++) {
        if (i) await new Promise((r) => setTimeout(r, 120));
        await pingHttp();
      }
    } finally { syncing = false; }
  }
  async function connect() {
    const id = S.matchId;
    const tok = await token(false);
    if (S.matchId !== id) return;
    if (typeof io !== 'function') { toast('The live connection did not load — reload the page', 'err'); return; }
    const s = io('/football-graphics', { auth: tok ? { idToken: tok } : {}, transports: ['websocket', 'polling'], reconnectionDelay: 600, reconnectionDelayMax: 4000 });
    S.socket = s;
    let tries = 0;
    const join = () => {
      const t0 = G.monoNow();
      s.emit('fg:join', { matchId: id }, (r) => {
        if (S.socket !== s) return;
        if (!r || !r.ok) {
          S.joined = false;
          paintConn();
          if (r && r.error === 'not-found') { showMsg('Match not found', 'It may have been deleted.'); return; }
          if (r && r.error === 'not-authorised' && tries++ < 3) {
            token(true).then((t) => { if (S.socket !== s) return; s.auth = { idToken: t }; s.emit('fg:auth', { idToken: t }, () => setTimeout(join, 200)); });
            return;
          }
          setTimeout(() => { if (S.socket === s && s.connected) join(); }, 2500);
          return;
        }
        if (!r.manage) { showMsg('This is not your match', 'Only the account that made it can run its graphics.'); return; }
        tries = 0;
        S.joined = true;
        S.everJoined = true;
        if (r.key) S.key = r.key;
        if (r.now) took(t0, r.now);
        S.score = G.cleanScore(r.score);
        S.clock = G.cleanClock(r.clock);
        S.outputs = r.outputs || [];
        S.air = r.air || S.air;
        syncLineupForm();
        S.luSig = '';
        setView(r.view);
        paintConn();
      });
    };
    s.on('connect', join);
    s.on('disconnect', () => { S.joined = false; paintConn(); });
    s.on('connect_error', paintConn);
    s.on('fg:air', (d) => { if (d && d.matchId === S.matchId) setAir(d.air); });
    s.on('fg:view', (d) => { if (d && d.matchId === S.matchId) setView(d.view); });
    s.on('fg:score', (d) => { if (d && d.matchId === S.matchId) setScore(d.score); });
    s.on('fg:clock', (d) => { if (d && d.matchId === S.matchId) setClock(d.clock); });
    s.on('fg:outputs', (d) => { if (d && d.matchId === S.matchId) { S.outputs = d.outputs || []; paintStatus(); } });
    s.on('fg:gone', (d) => { if (d && d.matchId === S.matchId) showMsg('This match was deleted', 'Its overlay link no longer works.'); });
  }
  function onPreviewMessage(e) {
    if (e.origin !== location.origin) return;
    const f = $('#pvw');
    if (!f || e.source !== f.contentWindow) return;
    if (e.data && e.data.type === 'fg-preview-ready') { S.pvwReady = true; pushPreview(); }
  }

  function init() {
    $('#themeBtn').addEventListener('click', () => Theme.next());
    $('#acct').addEventListener('click', (e) => { const b = e.target.closest('[data-top]'); if (!b) return; if (b.getAttribute('data-top') === 'signin') signIn(); else signOut(); });
    $('#signInBtn').addEventListener('click', signIn);
    $('#msgSignIn').addEventListener('click', signIn);
    $('#newMatchBtn').addEventListener('click', newMatchSheet);
    $('#newTeamBtn').addEventListener('click', () => teamSheet(null, () => { S.mine = null; openHome(); }));
    $('#matchList').addEventListener('click', (e) => { const t = e.target.closest('[data-open]'); if (t) go('/football-graphics?match=' + encodeURIComponent(t.getAttribute('data-open'))); });
    $('#teamList').addEventListener('click', (e) => { const t = e.target.closest('[data-team]'); if (t) teamSheet(t.getAttribute('data-team'), () => { openHome(); }); });
    $('#tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-pane]'); if (b) setPane(b.getAttribute('data-pane')); });
    const panes = $('#panes');
    panes.addEventListener('click', onPaneClick);
    panes.addEventListener('change', onPaneChange);
    panes.addEventListener('input', onPaneInput);
    panes.addEventListener('pointerdown', onPitchDrag);
    panes.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
      if (e.target.id === 'setClk') act('clock-set', e.target, 'scoreboard');
      else if (e.target.getAttribute('data-new')) { const b = e.target.closest('.pedit').querySelector('[data-act="p-add"]'); if (b) b.click(); }
    });
    // a pane that changed under the operator's typing is drawn again when they leave it
    panes.addEventListener('focusout', () => setTimeout(() => {
      $$('#panes .pane[data-dirty="1"]').forEach((p) => { if (!p.contains(document.activeElement)) safeRender(p.getAttribute('data-pane')); });
    }, 0));
    $('#monSwitch').addEventListener('click', (e) => { const b = e.target.closest('[data-mon]'); if (b) showMon(b.getAttribute('data-mon')); });
    $('#pvwClear').addEventListener('click', previewClear);
    $('#airHide').addEventListener('click', (e) => { if (S.air.gfx) busy(e.currentTarget, () => cmd({ action: 'stop', id: S.air.gfx.id })); });
    $('#airSbHide').addEventListener('click', (e) => busy(e.currentTarget, () => cmd({ action: 'sb-hide' })));
    $('#clearAll').addEventListener('click', async () => {
      if (await confirmBox('Clear all graphics?', 'The graphic on air and the scoreboard both leave the screen.', 'Clear all', true)) cmd({ action: 'clear' });
    });
    window.addEventListener('message', onPreviewMessage);
    window.addEventListener('popstate', () => route());
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[data-nav]');
      if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      go(a.getAttribute('href') || '/football-graphics');
    });
    // the server time is checked again every 30 s, at once when this tab comes back to the front, and
    // from scratch when this computer's own clock jumps (it slept, or its time was set)
    setInterval(() => { if (S.matchId) pingSocket(); }, 30000);
    let wallGap = Date.now() - G.monoNow();
    setInterval(() => {
      const gap = Date.now() - G.monoNow();
      if (Math.abs(gap - wallGap) > 1000 && S.matchId) { ST.forget(); syncTime(4); }
      wallGap = gap;
    }, 5000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && S.matchId) { pingSocket(); clockTick(); } });
    setInterval(() => { if (S.matchId && S.view) paintStatus(); }, 1000);
    renderAcct();
    route();
  }
  init();
})();
