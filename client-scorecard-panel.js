/* 🏷️ CLIENT SCORECARD — the panel side (both cricket panels load this file).

   A button beside "WhatsApp Match Share" opens one window to:
     • make a client (organiser) once — name, logo, colours, website, contact,
       tournament name, header / footer text, sponsor logo, banner, and
       (optionally) their own domain — and edit it later;
     • give THIS match to a client: the website makes the client's link to
       the match's scorecard (the same match, its live score and clips, in
       the client's branding — see client-scorecards.js);
     • see / copy / preview / share that link on WhatsApp, switch it off or
       on, make a new link code (the old link stops), take the client off the
       match, or move the match to another client.

   It reads the panel's own match (state, ensureTournamentMatchId(),
   currentMatchTournament(), currentMatchId()) and never changes it: no
   scoring, no saving, no socket event — only the /api/clients and
   /api/client-links routes, signed in with this browser's AllSportsLive
   login (the same sign-in as the homepage). */
(function(){
  'use strict';
  if(window.__clientScorecardPanel) return;
  window.__clientScorecardPanel = true;

  const FIREBASE_CONFIG = {
    apiKey: 'AIzaSyAYc_bEB9C4RhhLhPBEJsJRFRUppcR45yo',
    authDomain: 'auth.allsportslivestreams.com',
    projectId: 'scorvix-faf0e',
    storageBucket: 'scorvix-faf0e.firebasestorage.app'
  };
  const FB_VER = '10.8.0';
  const SINGLE = '__single_matches__';

  const $ = (id) => document.getElementById(id);
  const safe = (fn, d) => { try { const v = fn(); return v === undefined ? d : v; } catch(e){ return d; } };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const say = (msg) => { if(typeof window.toast === 'function') window.toast(msg); else if(safe(() => typeof toast === 'function', false)) toast(msg); };

  /* ------------------------------ sign-in ------------------------------ */
  function loadScript(src){
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.async = true; s.onload = resolve; s.onerror = () => reject(new Error('load ' + src));
      document.head.appendChild(s);
    });
  }
  let authP = null;
  function getAuth(){
    if(authP) return authP;
    authP = (async () => {
      if(!window.firebase || !window.firebase.initializeApp){
        await loadScript(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-app-compat.js`);
        await loadScript(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-auth-compat.js`);
      } else if(!window.firebase.auth){
        await loadScript(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-auth-compat.js`);
      }
      if(!(firebase.apps && firebase.apps.length)) firebase.initializeApp(FIREBASE_CONFIG);
      const auth = firebase.auth();
      await new Promise((res) => { const off = auth.onAuthStateChanged(() => { try{ off && off(); }catch(e){} res(); }); });
      return auth;
    })().catch((e) => { authP = null; throw e; });
    return authP;
  }
  async function api(method, url, body){
    let auth;
    try { auth = await getAuth(); } catch(e){ throw new Error('Could not reach the sign-in service — check the internet connection'); }
    const user = auth.currentUser;
    if(!user) throw new Error('Not signed in — sign in on the AllSportsLive homepage in this browser first');
    const token = await user.getIdToken();
    const res = await fetch(url, { method, headers: Object.assign({ Authorization: `Bearer ${token}` }, body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => null);
    if(!res.ok || !data || !data.success) throw new Error((data && data.error) || `Something went wrong (${res.status})`);
    return data;
  }

  /* ---------------------------- the match ---------------------------- */
  function matchNow(){
    const s = safe(() => state, null) || {};
    const name = (t, k) => String((t && (t.name || t.short)) || ('Team ' + k)).trim();
    const short = (t, k) => String((t && (t.short || t.name)) || k).trim();
    const tour = String(safe(() => currentMatchTournament(), '') || '').trim();
    return {
      s,
      matchId: String(s.tournamentMatchId || '').trim(),
      roomId: String(safe(() => currentMatchId(), '') || '').trim(),
      tournament: tour,
      a: name(s.teamA, 'A'), b: name(s.teamB, 'B'), aShort: short(s.teamA, 'A'), bShort: short(s.teamB, 'B'),
      label: `${name(s.teamA, 'A')} vs ${name(s.teamB, 'B')}`
    };
  }
  function ensureMatchId(){
    const m = matchNow();
    if(m.matchId) return m.matchId;
    return String(safe(() => ensureTournamentMatchId(), '') || '').trim();
  }
  function statusLine(m){
    const s = m.s || {};
    const sc = s.score || {};
    const runs = Number(sc.runs) || 0, wk = Number(sc.wickets) || 0, balls = Number(sc.balls) || 0;
    const ov = (sc.overs !== undefined && sc.overs !== null && String(sc.overs).includes('.')) ? String(sc.overs) : `${Math.floor(balls / 6)}.${balls % 6}`;
    const batting = s.battingTeam === 'B' ? m.bShort : m.aShort;
    const result = String(s.matchResultText || s.resultText || '').trim();
    if(result) return `🏆 ${result}`;
    if(runs || wk || balls) return `🔴 LIVE: ${batting} ${runs}/${wk} (${ov} ov)`;
    return '⏳ Match starting soon';
  }

  /* ------------------------------ pictures ------------------------------ */
  // A picked picture, shrunk to a sensible size before it is sent (max 900 px,
  // under the server's 700 KB): a logo keeps its transparency (PNG), a banner
  // becomes a JPEG.
  function readPicture(file, kind){
    return new Promise((resolve, reject) => {
      if(!file || !/^image\/(png|jpe?g|webp|gif)$/i.test(file.type)) return reject(new Error('Pick a PNG, JPG or WebP picture'));
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const max = kind === 'banner' ? 1600 : 600;
        const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        let out = kind === 'banner' ? c.toDataURL('image/jpeg', 0.85) : c.toDataURL('image/png');
        if(out.length > 900000) out = c.toDataURL('image/jpeg', 0.8);
        if(out.length > 930000) return reject(new Error('That picture is still too large — try a smaller one'));
        resolve(out);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that picture')); };
      img.src = url;
    });
  }

  /* ------------------------------ the window ------------------------------ */
  const css = `
  #csx-btn{display:inline-flex;align-items:center;gap:7px;white-space:nowrap;background:linear-gradient(135deg,#6366f1,#4338ca);color:#fff;border:1px solid rgba(255,255,255,.18);font-weight:700}
  #csx-btn:hover{filter:brightness(1.08)}
  #csx{position:fixed;inset:0;z-index:100000;display:none;align-items:flex-start;justify-content:center;background:rgba(3,6,14,.66);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);overflow:auto;padding:24px 12px}
  #csx.open{display:flex}
  #csx *{box-sizing:border-box}
  #csx .csx-card{width:100%;max-width:720px;background:var(--panel,#121826);color:var(--text,#f2f4f8);border:1px solid var(--border,#232c42);border-radius:16px;box-shadow:0 24px 60px rgba(0,0,0,.45);font:500 14px/1.45 Inter,-apple-system,"Segoe UI",system-ui,sans-serif}
  #csx .csx-head{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--border,#232c42)}
  #csx .csx-head h2{margin:0;font-size:17px;font-weight:800;flex:1}
  #csx .csx-x{background:transparent;border:0;color:inherit;font-size:22px;cursor:pointer;line-height:1;padding:4px 8px}
  #csx .csx-body{padding:16px 18px 18px;display:flex;flex-direction:column;gap:14px}
  #csx .csx-sec{border:1px solid var(--border,#232c42);border-radius:12px;padding:12px 14px;background:var(--panel-2,#182034)}
  #csx .csx-sec h3{margin:0 0 8px;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--text-dim,#8892a6)}
  #csx .csx-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  #csx .csx-muted{color:var(--text-dim,#8892a6);font-size:12.5px}
  #csx .csx-err{color:#f87171;font-size:13px;min-height:1em}
  #csx button.csx-b{display:inline-flex;align-items:center;gap:6px;padding:8px 12px;border-radius:9px;border:1px solid var(--border,#232c42);background:var(--panel,#121826);color:inherit;font:inherit;font-weight:700;font-size:13px;cursor:pointer}
  #csx button.csx-b:hover{filter:brightness(1.15)}
  #csx button.csx-b.pri{background:#4f46e5;border-color:#4f46e5;color:#fff}
  #csx button.csx-b.wa{background:#16a34a;border-color:#16a34a;color:#fff}
  #csx button.csx-b.dng{color:#fca5a5}
  #csx button.csx-b[disabled]{opacity:.5;cursor:not-allowed}
  #csx select,#csx input[type=text],#csx input[type=url],#csx textarea{width:100%;padding:8px 10px;border-radius:9px;border:1px solid var(--border,#232c42);background:var(--panel,#121826);color:inherit;font:inherit;font-size:13.5px}
  #csx textarea{min-height:44px;resize:vertical}
  #csx .csx-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  #csx .csx-grid .full{grid-column:1/-1}
  #csx label.csx-f{display:flex;flex-direction:column;gap:4px;font-size:12.5px;font-weight:700;color:var(--text-dim,#8892a6)}
  #csx label.csx-f span b{color:var(--text,#f2f4f8)}
  #csx .csx-colors{display:flex;gap:10px;flex-wrap:wrap}
  #csx .csx-colors label{flex:1;min-width:120px}
  #csx input[type=color]{width:100%;height:36px;padding:2px;border-radius:9px;border:1px solid var(--border,#232c42);background:var(--panel,#121826)}
  #csx .csx-pic{display:flex;align-items:center;gap:8px}
  #csx .csx-pic img{width:42px;height:42px;object-fit:contain;border-radius:8px;background:#fff;flex:none}
  #csx .csx-pic img.wide{width:96px}
  #csx .csx-pic .csx-none{width:42px;height:42px;border-radius:8px;border:1px dashed var(--border,#232c42);display:grid;place-items:center;font-size:11px;color:var(--text-dim,#8892a6);flex:none}
  #csx .csx-url{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;background:var(--panel,#121826);border:1px solid var(--border,#232c42);border-radius:8px;padding:7px 9px;overflow-wrap:anywhere;flex:1;min-width:0}
  #csx .csx-pill{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:99px;font-size:12px;font-weight:800}
  #csx .csx-pill.on{background:rgba(34,197,94,.15);color:#4ade80}
  #csx .csx-pill.off{background:rgba(248,113,113,.15);color:#fca5a5}
  #csx .csx-client{display:flex;align-items:center;gap:10px}
  #csx .csx-client img,#csx .csx-client .mono{width:36px;height:36px;border-radius:9px;object-fit:contain;background:#fff;flex:none}
  #csx .csx-client .mono{display:grid;place-items:center;font-weight:800;color:#fff}
  #csx details summary{cursor:pointer;font-weight:700;font-size:13px;color:var(--text-dim,#8892a6)}
  @media (max-width:560px){ #csx .csx-grid{grid-template-columns:1fr} #csx{padding:0} #csx .csx-card{border-radius:0;min-height:100vh} }
  `;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  const ov = document.createElement('div');
  ov.id = 'csx';
  ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', 'Client Scorecard');
  ov.innerHTML = `<div class="csx-card">
    <div class="csx-head"><h2>🏷️ Client Scorecard</h2><button type="button" class="csx-x" id="csx-close" aria-label="Close">×</button></div>
    <div class="csx-body" id="csx-body"></div>
  </div>`;
  document.body.appendChild(ov);

  const btn = document.createElement('button');
  btn.id = 'csx-btn'; btn.className = 'small'; btn.type = 'button';
  btn.title = 'Share this match\'s scorecard in a client\'s own branding (their name, logo and colours)';
  btn.innerHTML = '<span aria-hidden="true">🏷️</span><span>Client Scorecard</span>';
  function placeButton(){
    const anchor = $('ms-share-btn') || $('cr-remote-btn') || $('connect-btn');
    if(anchor && anchor.parentNode){ if(anchor.nextElementSibling !== btn) anchor.insertAdjacentElement('afterend', btn); return true; }
    if(!btn.isConnected) document.body.appendChild(btn);
    return false;
  }
  placeButton();
  if(!$('ms-share-btn')){ let n = 0; const t = setInterval(() => { if($('ms-share-btn') || ++n > 40){ placeButton(); clearInterval(t); } }, 250); }

  /* ------------------------------ state ------------------------------ */
  let clients = [];
  let link = null;      // this match's client link, or null
  let view = 'main';    // 'main' | 'form'
  let editing = null;   // the client being edited (null = a new one)
  let pics = {};        // kind -> data URL picked in the form, or null = remove
  let busy = false;
  let errMsg = '';

  function open(){ ov.classList.add('open'); document.documentElement.style.overflow = 'hidden'; view = 'main'; errMsg = ''; load(); }
  function close(){ ov.classList.remove('open'); document.documentElement.style.overflow = ''; }
  btn.addEventListener('click', open);
  $('csx-close').addEventListener('click', close);
  ov.addEventListener('click', (e) => { if(e.target === ov) close(); });
  document.addEventListener('keydown', (e) => { if(e.key === 'Escape' && ov.classList.contains('open')) close(); }, true);
  // typing in the window never reaches the panel's scoring shortcuts
  ov.addEventListener('keydown', (e) => { e.stopPropagation(); });
  ov.addEventListener('keyup', (e) => { e.stopPropagation(); });
  ov.addEventListener('keypress', (e) => { e.stopPropagation(); });

  async function load(){
    render('<div class="csx-muted">Loading…</div>');
    try{
      const m = matchNow();
      const data = await api('GET', '/api/clients');
      clients = data.clients || [];
      link = null;
      if(m.matchId){
        const l = await api('GET', `/api/client-links?matchId=${encodeURIComponent(m.matchId)}`);
        link = l.link || null;
        // keep the link pointing at the room this laptop is scoring in now
        if(link && ((m.roomId && m.roomId !== link.roomId) || (m.label && m.label !== link.label))){
          api('POST', `/api/client-links/${link.code}`, { roomId: m.roomId, label: m.label }).catch(() => {});
        }
      }
      draw();
    }catch(e){
      render(`<div class="csx-err">${esc(e.message)}</div><div class="csx-row" style="margin-top:8px"><button type="button" class="csx-b" id="csx-retry">Try again</button></div>`);
      const r = $('csx-retry'); if(r) r.onclick = load;
    }
  }
  function render(html){ $('csx-body').innerHTML = html; }
  function draw(){ if(view === 'form') drawForm(); else drawMain(); }

  function shareUrl(l){
    if(!l || !l.urls) return '';
    return (l.urls.domains && l.urls.domains[0]) || `${location.origin}${l.urls.path}`;
  }
  function clientBadge(c){
    if(!c) return '';
    const col = (c.colors && c.colors.primary) || '#4f46e5';
    return `<div class="csx-client">${c.logoUrl ? `<img src="${esc(c.logoUrl)}" alt="">` : `<span class="mono" style="background:${esc(col)}">${esc((c.displayName || c.name || '?').slice(0, 1).toUpperCase())}</span>`}
      <div><div style="font-weight:800">${esc(c.displayName || c.name)}</div><div class="csx-muted">${esc(c.tournamentName || c.name)}</div></div></div>`;
  }

  function drawMain(){
    const m = matchNow();
    const opts = clients.map(c => `<option value="${esc(c.clientId)}"${link && link.clientId === c.clientId ? ' selected' : ''}>${esc(c.displayName || c.name)}</option>`).join('');
    const url = shareUrl(link);
    const all = link && link.urls ? [`${location.origin}${link.urls.path}`].concat(link.urls.domains || []) : [];
    render(`
      <div class="csx-sec">
        <h3>This match</h3>
        <div style="font-weight:800;font-size:15px">${esc(m.label)}</div>
        <div class="csx-muted">${esc(m.tournament && m.tournament !== SINGLE ? m.tournament : 'Single match')} · ${esc(statusLine(m))}</div>
      </div>
      ${link ? `
      <div class="csx-sec">
        <h3>Client link for this match</h3>
        <div class="csx-row" style="justify-content:space-between">${clientBadge(link.client)}
          <span class="csx-pill ${link.enabled ? 'on' : 'off'}">${link.enabled ? '● Link is ON' : '● Link is OFF'}</span></div>
        ${all.map((u, i) => `<div class="csx-row" style="margin-top:8px"><div class="csx-url">${esc(u)}</div>${i === 0 && all.length > 1 ? '' : ''}</div>`).join('')}
        ${link.urls && !(link.urls.domains || []).length ? `<div class="csx-muted" style="margin-top:6px">Tip: add the client's own domain in "Edit client" to share a link with their name in the address.</div>` : ''}
        <div class="csx-row" style="margin-top:10px">
          <button type="button" class="csx-b pri" id="csx-copy"${link.enabled ? '' : ' disabled'}>📋 Copy link</button>
          <button type="button" class="csx-b wa" id="csx-wa"${link.enabled ? '' : ' disabled'}>WhatsApp</button>
          <button type="button" class="csx-b" id="csx-preview"${link.enabled ? '' : ' disabled'}>👁 Preview</button>
          <button type="button" class="csx-b" id="csx-toggle">${link.enabled ? '⏸ Switch link off' : '▶ Switch link on'}</button>
        </div>
        <details style="margin-top:10px"><summary>More</summary>
          <div class="csx-row" style="margin-top:8px">
            <button type="button" class="csx-b" id="csx-regen">🔁 New link code</button>
            <button type="button" class="csx-b dng" id="csx-unlink">✖ Take client off this match</button>
          </div>
          <div class="csx-muted" style="margin-top:6px">A new code stops the old link — use it if a link went to the wrong people. Score corrections need nothing here: fix the score as always (panel / Edit Scorecard) and the client link shows it too.</div>
        </details>
      </div>` : ''}
      <div class="csx-sec">
        <h3>${link ? 'Move this match to another client' : 'Give this match to a client'}</h3>
        ${clients.length ? `<div class="csx-row"><select id="csx-pick" style="flex:1;min-width:180px">${opts}</select>
          <button type="button" class="csx-b pri" id="csx-assign">${link ? 'Move' : 'Make client link'}</button></div>` : `<div class="csx-muted">No clients yet — make one first.</div>`}
        <div class="csx-row" style="margin-top:10px">
          <button type="button" class="csx-b" id="csx-new">➕ New client</button>
          ${clients.length ? `<button type="button" class="csx-b" id="csx-edit">✏️ Edit selected client</button>` : ''}
        </div>
      </div>
      <div class="csx-err" id="csx-err">${esc(errMsg)}</div>`);
    const on = (id, fn) => { const el = $(id); if(el) el.onclick = fn; };
    const picked = () => { const s = $('csx-pick'); return s ? clients.find(c => c.clientId === s.value) : null; };
    on('csx-copy', () => copy(url));
    on('csx-wa', () => whatsapp(url, link.client));
    on('csx-preview', () => window.open(`${location.origin}${link.urls.path}`, '_blank', 'noopener'));
    on('csx-toggle', () => act(() => api('POST', `/api/client-links/${link.code}`, { enabled: !link.enabled }).then(d => { link = d.link; say(link.enabled ? '▶ Client link is on' : '⏸ Client link is off'); })));
    on('csx-regen', () => { if(!confirm('Make a new link code? The link already shared will stop working.')) return; act(() => api('POST', `/api/client-links/${link.code}`, { regenerate: true }).then(d => { link = d.link; say('🔁 New client link made — share the new one'); })); });
    on('csx-unlink', () => { if(!confirm('Take the client off this match? Its client link stops working. The match itself is not changed.')) return; act(() => api('DELETE', `/api/client-links/${link.code}`).then(() => { link = null; say('Client taken off this match'); })); });
    on('csx-assign', () => {
      const c = picked(); if(!c) return;
      if(link && link.clientId === c.clientId){ errMsg = 'This match already belongs to that client.'; draw(); return; }
      if(link && !confirm(`Move this match to ${c.displayName || c.name}? The current client link stops working and a new one is made.`)) return;
      const id = ensureMatchId();
      if(!id){ errMsg = 'Set the match up first (teams), then try again.'; draw(); return; }
      const mm = matchNow();
      act(() => api('POST', '/api/client-links', { clientId: c.clientId, matchId: id, leagueName: mm.tournament || SINGLE, roomId: mm.roomId, label: mm.label })
        .then(d => { link = d.link; say('🏷️ Client link ready'); }));
    });
    on('csx-new', () => { editing = null; pics = {}; view = 'form'; errMsg = ''; draw(); });
    on('csx-edit', () => { const c = picked(); if(!c) return; editing = c; pics = {}; view = 'form'; errMsg = ''; draw(); });
  }

  async function act(fn){
    if(busy) return;
    busy = true; errMsg = '';
    try { await fn(); } catch(e){ errMsg = e.message; }
    busy = false;
    draw();
  }
  async function copy(u){
    if(!u) return;
    try { await navigator.clipboard.writeText(u); say('📋 Client link copied'); }
    catch(e){ prompt('Copy the client link:', u); }
  }
  function whatsapp(u, c){
    const m = matchNow();
    const name = (c && (c.displayName || c.name)) || '';
    const tour = (c && c.tournamentName) || (m.tournament && m.tournament !== SINGLE ? m.tournament : '') || name;
    const lines = [];
    if(tour) lines.push(`🏏 *${tour}*`);
    lines.push(`*${m.a}* vs *${m.b}*`);
    lines.push(statusLine(m));
    lines.push('', '📊 Live scorecard:', u);
    if(name && name !== tour) lines.push('', `— ${name}`);
    window.open('https://wa.me/?text=' + encodeURIComponent(lines.join('\n')), '_blank', 'noopener');
  }

  /* ------------------------------ the form ------------------------------ */
  function drawForm(){
    const c = editing || {};
    const isEdit = !!c.clientId;
    const col = Object.assign({ primary: '#22c55e', secondary: '#0f172a', accent: '' }, c.colors || {});
    const pic = (kind, label, wide) => {
      const cur = pics[kind] !== undefined ? pics[kind] : (c[kind + 'Url'] || '');
      return `<label class="csx-f">${label}<div class="csx-pic">${cur ? `<img class="${wide ? 'wide' : ''}" src="${esc(cur)}" alt="">` : '<span class="csx-none">none</span>'}
        <input type="file" accept="image/png,image/jpeg,image/webp" data-kind="${kind}" style="flex:1;min-width:0;font-size:12px">
        ${cur ? `<button type="button" class="csx-b" data-clear="${kind}">Remove</button>` : ''}</div></label>`;
    };
    render(`
      <div class="csx-sec">
        <h3>${isEdit ? 'Edit client' : 'New client'}</h3>
        <div class="csx-grid">
          <label class="csx-f"><span>Client / organisation name <b>*</b></span><input type="text" id="csf-name" maxlength="80" value="${esc(c.name || '')}" placeholder="Fine Grounds Sports Network"></label>
          <label class="csx-f">Name shown on the scorecard<input type="text" id="csf-display" maxlength="80" value="${esc(c.displayName || '')}" placeholder="FGSN"></label>
          ${pic('logo', 'Logo')}
          <label class="csx-f">Tournament name (optional)<input type="text" id="csf-tour" maxlength="120" value="${esc(c.tournamentName || '')}" placeholder="FGSN Premier League 2026"></label>
          <div class="full"><div class="csx-colors">
            <label class="csx-f">Primary colour<input type="color" id="csf-c1" value="${esc(col.primary)}"></label>
            <label class="csx-f">Secondary colour<input type="color" id="csf-c2" value="${esc(col.secondary || '#0f172a')}"></label>
            <label class="csx-f">Accent (optional)<input type="color" id="csf-c3" value="${esc(col.accent || '#f59e0b')}"></label>
          </div></div>
          <label class="csx-f">Website (optional)<input type="url" id="csf-web" maxlength="300" value="${esc(c.website || '')}" placeholder="https://fgsn.com"></label>
          <label class="csx-f">Contact (optional)<input type="text" id="csf-contact" maxlength="120" value="${esc(c.contact || '')}" placeholder="+91 … / info@…"></label>
          <label class="csx-f full">Header text (optional)<input type="text" id="csf-header" maxlength="200" value="${esc(c.headerText || '')}" placeholder="Presented by …"></label>
          <label class="csx-f full">Footer text (optional)<input type="text" id="csf-footer" maxlength="200" value="${esc(c.footerText || '')}" placeholder="© 2026 FGSN · All rights reserved"></label>
          ${pic('sponsor', 'Sponsor logo (optional)')}
          ${pic('banner', 'Banner image (optional)', true)}
        </div>
        <details style="margin-top:12px"${(c.domains || []).length ? ' open' : ''}><summary>Advanced: link name &amp; the client's own domain</summary>
          <div class="csx-grid" style="margin-top:8px">
            <label class="csx-f">Link name (in /c/<i>name</i>/m/…)<input type="text" id="csf-slug" maxlength="42" value="${esc(c.slug || '')}" placeholder="made from the name"></label>
            <label class="csx-f">Client domain(s), one per line<textarea id="csf-domains" placeholder="fgsn.allsportslivestreams.com">${esc((c.domains || []).join('\n'))}</textarea></label>
          </div>
          <div class="csx-muted" style="margin-top:6px">A domain works only once it is pointed at this website (DNS) and added under Custom Domains in Render. Until then, use the normal client link.</div>
        </details>
        <div class="csx-row" style="margin-top:12px">
          <button type="button" class="csx-b pri" id="csf-save">💾 Save client</button>
          <button type="button" class="csx-b" id="csf-cancel">Cancel</button>
          ${isEdit ? '<button type="button" class="csx-b dng" id="csf-del" style="margin-left:auto">🗑 Delete client</button>' : ''}
        </div>
        <div class="csx-err" id="csx-err" style="margin-top:8px">${esc(errMsg)}</div>
      </div>`);
    const body = $('csx-body');
    // keep what was typed across a redraw (a picture picked / removed)
    const keep = () => { editing = Object.assign({}, editing || {}, readForm(true)); };
    body.querySelectorAll('input[type=file]').forEach(inp => inp.addEventListener('change', async () => {
      const f = inp.files && inp.files[0]; if(!f) return;
      try { pics[inp.dataset.kind] = await readPicture(f, inp.dataset.kind); errMsg = ''; }
      catch(e){ errMsg = e.message; }
      keep(); drawForm();
    }));
    body.querySelectorAll('[data-clear]').forEach(b => b.addEventListener('click', () => { pics[b.dataset.clear] = null; keep(); drawForm(); }));
    $('csf-cancel').onclick = () => { view = 'main'; errMsg = ''; editing = null; draw(); };
    $('csf-save').onclick = save;
    const del = $('csf-del');
    if(del) del.onclick = () => {
      if(!confirm(`Delete ${editing.displayName || editing.name}? Every client link of this client stops working. Matches are not changed.`)) return;
      act(async () => { await api('DELETE', `/api/clients/${editing.clientId}`); say('Client deleted'); view = 'main'; editing = null; await reload(); });
    };
  }
  function readForm(loose){
    const v = (id) => { const el = $(id); return el ? el.value.trim() : ''; };
    const out = {
      name: v('csf-name'), displayName: v('csf-display'), tournamentName: v('csf-tour'),
      website: v('csf-web'), contact: v('csf-contact'), headerText: v('csf-header'), footerText: v('csf-footer'),
      colors: { primary: v('csf-c1'), secondary: v('csf-c2'), accent: v('csf-c3') },
      slug: v('csf-slug'), domains: v('csf-domains').split(/[\s,]+/).filter(Boolean)
    };
    if(loose){ // for redraws: what the form shows (pictures are kept in `pics`)
      return Object.assign({}, out, editing && editing.clientId ? { clientId: editing.clientId, logoUrl: editing.logoUrl, sponsorUrl: editing.sponsorUrl, bannerUrl: editing.bannerUrl } : {});
    }
    return out;
  }
  async function save(){
    const f = readForm(false);
    if(!f.name){ errMsg = 'The client / organisation name is needed'; editing = Object.assign({}, editing || {}, readForm(true)); drawForm(); return; }
    const body = Object.assign({}, f);
    if(!body.slug) delete body.slug;
    const images = {};
    Object.keys(pics).forEach(k => { images[k] = pics[k]; });
    if(Object.keys(images).length) body.images = images;
    if(busy) return;
    busy = true; errMsg = '';
    const b = $('csf-save'); if(b){ b.disabled = true; b.textContent = 'Saving…'; }
    try{
      const isEdit = editing && editing.clientId;
      const d = isEdit ? await api('PUT', `/api/clients/${editing.clientId}`, body) : await api('POST', '/api/clients', body);
      say(isEdit ? '💾 Client saved' : '➕ Client made');
      busy = false;
      view = 'main'; editing = null; pics = {};
      await reload(d.client && d.client.clientId);
    }catch(e){
      busy = false;
      errMsg = e.message;
      editing = Object.assign({}, editing || {}, readForm(true));
      drawForm();
    }
  }
  async function reload(selectId){
    await load();
    if(selectId){ const s = $('csx-pick'); if(s && !link){ s.value = selectId; } }
  }
})();
