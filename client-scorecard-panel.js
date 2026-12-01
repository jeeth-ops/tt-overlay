/* 🏷️ CLIENT SCORECARD MANAGER — the panel side (both cricket panels load this file).

   A button beside "WhatsApp Match Share" opens a workspace over the panel —
   the panel itself keeps running underneath, untouched:

     Dashboard   real totals (clients, active scorecards, client matches,
                 connected / pending domains), the recently generated links,
                 and "This match": pick a client → GENERATE CLIENT SCORECARD
     Clients     every client as a card — search, sort, filter, quick actions
     Wizard      + Create new client: 1 information · 2 brand identity (with
                 a live preview of the real page) · 3 matches · 4 public link
                 · 5 ready to share
     A client    its public link (preview · QR · copy · WhatsApp · share),
                 Matches (filters, on/off, remove), Branding (editor + live
                 preview on desktop / tablet / phone), Custom Domain (the
                 guided setup and its real DNS + HTTPS status), Settings

   It reads the panel's own match (state, ensureTournamentMatchId(),
   currentMatchTournament(), currentMatchId()) and never changes it: no
   scoring, no saving, no socket event — only the /api/clients,
   /api/client-links and /api/client-scorecards routes (client-scorecards.js),
   signed in with this browser's AllSportsLive login (the homepage sign-in).
   Score corrections stay where they always were (panel / Edit Scorecard):
   every client link shows them by itself. */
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
  const QR_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js';
  const SINGLE = '__single_matches__';

  /* ------------------------------ helpers ------------------------------ */
  const $ = (id) => document.getElementById(id);
  const safe = (fn, d) => { try { const v = fn(); return v === undefined ? d : v; } catch(e){ return d; } };
  const E = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const debounce = (fn, ms) => { let t = null; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const HEX = /^#[0-9a-f]{6}$/i;
  const ink = (hex) => {
    if(!HEX.test(hex || '')) return '#ffffff';
    const n = parseInt(hex.slice(1), 16);
    const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) > 0.4 ? '#06170c' : '#ffffff';
  };
  const ago = (t) => {
    if(!t) return '—';
    const s = Math.max(0, (Date.now() - t) / 1000);
    if(s < 60) return 'just now';
    if(s < 3600) return `${Math.floor(s / 60)} min ago`;
    if(s < 86400) return `${Math.floor(s / 3600)} h ago`;
    if(s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
    return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  };
  const dateText = (iso) => {
    if(!/^\d{4}-\d{2}-\d{2}/.test(iso || '')) return '';
    const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  };
  function panelToast(msg){ if(safe(() => typeof toast === 'function', false)) safe(() => toast(msg)); }

  function loadScript(src){
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.async = true; s.onload = resolve; s.onerror = () => reject(new Error('load ' + src));
      document.head.appendChild(s);
    });
  }

  /* ------------------------------ sign-in ------------------------------ */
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
    if(!user) throw Object.assign(new Error('Not signed in — sign in on the AllSportsLive homepage in this browser first, then open this again'), { signin: true });
    const token = await user.getIdToken();
    let res;
    try {
      res = await fetch(url, { method, headers: Object.assign({ Authorization: `Bearer ${token}` }, body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined });
    } catch(e){ throw new Error('The website could not be reached — check the internet connection and try again'); }
    const data = await res.json().catch(() => null);
    if(!res.ok || !data || !data.success) throw Object.assign(new Error((data && data.error) || `Something went wrong (${res.status})`), { status: res.status, code: data && data.code, data });
    return data;
  }

  /* ---------------------------- the panel's match ---------------------------- */
  function matchNow(){
    const s = safe(() => state, null) || {};
    const name = (t, k) => String((t && (t.name || t.short)) || ('Team ' + k)).trim();
    const short = (t, k) => String((t && (t.short || t.name)) || k).trim();
    const tour = String(safe(() => currentMatchTournament(), '') || '').trim();
    return {
      s, matchId: String(s.tournamentMatchId || '').trim(), roomId: String(safe(() => currentMatchId(), '') || '').trim(),
      tournament: tour && tour !== SINGLE ? tour : '', leagueName: tour || SINGLE,
      a: name(s.teamA, 'A'), b: name(s.teamB, 'B'), aShort: short(s.teamA, 'A'), bShort: short(s.teamB, 'B'),
      label: `${name(s.teamA, 'A')} vs ${name(s.teamB, 'B')}`
    };
  }
  function ensureMatchId(){
    const m = matchNow();
    if(m.matchId) return m.matchId;
    return String(safe(() => ensureTournamentMatchId(), '') || '').trim();
  }
  function panelStatus(m){
    const s = m.s || {}, sc = s.score || {};
    const runs = Number(sc.runs) || 0, wk = Number(sc.wickets) || 0, balls = Number(sc.balls) || 0;
    const ov = (sc.overs !== undefined && sc.overs !== null && String(sc.overs).includes('.')) ? String(sc.overs) : `${Math.floor(balls / 6)}.${balls % 6}`;
    const result = String(s.matchResultText || s.resultText || '').trim();
    if(result) return { kind: 'completed', text: result };
    if(runs || wk || balls) return { kind: 'live', text: `${s.battingTeam === 'B' ? m.bShort : m.aShort} ${runs}/${wk} (${ov} ov)` };
    return { kind: 'upcoming', text: 'Not started yet' };
  }

  /* ------------------------------ pictures ------------------------------ */
  // A picked picture, sized for the web before it is sent (the server keeps
  // it under 700 KB). A logo becomes a square PNG — "fit" keeps all of it on
  // a transparent square, "fill" crops it to the square; a sponsor logo keeps
  // its shape; a banner becomes a wide JPEG.
  function readPicture(file, kind, fit){
    return new Promise((resolve, reject) => {
      if(!file || !/^image\/(png|jpe?g|webp|gif)$/i.test(file.type)) return reject(new Error('Pick a PNG, JPG or WebP picture'));
      if(file.size > 15 * 1024 * 1024) return reject(new Error('That picture is very large — pick one under 15 MB'));
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        const W = img.naturalWidth, H = img.naturalHeight;
        if(W < 16 || H < 16) return reject(new Error('That picture is too small'));
        const c = document.createElement('canvas'), g = c.getContext('2d');
        if(kind === 'logo'){
          const S = 512; c.width = S; c.height = S;
          if(fit === 'fill'){ const k = Math.max(S / W, S / H); g.drawImage(img, (S - W * k) / 2, (S - H * k) / 2, W * k, H * k); }
          else { const k = Math.min((S * 0.92) / W, (S * 0.92) / H); g.drawImage(img, (S - W * k) / 2, (S - H * k) / 2, W * k, H * k); }
        } else {
          const max = kind === 'banner' ? 1600 : 600;
          const k = Math.min(1, max / Math.max(W, H));
          c.width = Math.max(1, Math.round(W * k)); c.height = Math.max(1, Math.round(H * k));
          g.drawImage(img, 0, 0, c.width, c.height);
        }
        let out = kind === 'banner' ? c.toDataURL('image/jpeg', 0.85) : c.toDataURL('image/png');
        if(out.length > 900000) out = c.toDataURL('image/jpeg', 0.8);
        if(out.length > 930000) return reject(new Error('That picture is still too large after shrinking — try a simpler one'));
        resolve(out);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that picture')); };
      img.src = url;
    });
  }

  /* ------------------------------ QR codes ------------------------------ */
  async function qrModel(text){
    if(!window.QRCode) await loadScript(QR_SRC);
    const Q = window.QRCode;
    if(!Q) throw new Error('The QR code maker could not load');
    for(const lvl of [Q.CorrectLevel.M, Q.CorrectLevel.L]){
      const div = document.createElement('div');
      try {
        const q = new Q(div, { text, width: 64, height: 64, correctLevel: lvl });
        if(q && q._oQRCode && q._oQRCode.getModuleCount() > 0) return q._oQRCode;
      } catch(e){ /* too long for this level — try the next */ }
    }
    throw new Error('That address is too long for a QR code');
  }
  function qrCanvas(model, px){
    const n = model.getModuleCount(), quiet = 4, cell = Math.max(2, Math.floor(px / (n + quiet * 2)));
    const size = cell * (n + quiet * 2);
    const c = document.createElement('canvas'); c.width = size; c.height = size;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, size, size); g.fillStyle = '#000';
    for(let r = 0; r < n; r++) for(let k = 0; k < n; k++) if(model.isDark(r, k)) g.fillRect((k + quiet) * cell, (r + quiet) * cell, cell, cell);
    return c;
  }
  function qrSvg(model){
    const n = model.getModuleCount(), q = 4, size = n + q * 2;
    let d = '';
    for(let r = 0; r < n; r++) for(let k = 0; k < n; k++) if(model.isDark(r, k)) d += `M${k + q},${r + q}h1v1h-1z`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  }
  function download(name, blobOrUrl){
    const a = document.createElement('a');
    a.download = name;
    a.href = typeof blobOrUrl === 'string' ? blobOrUrl : URL.createObjectURL(blobOrUrl);
    document.body.appendChild(a); a.click(); a.remove();
    if(typeof blobOrUrl !== 'string') setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  /* --------------------------- links and sharing --------------------------- */
  const absolute = (p) => /^https?:\/\//.test(p || '') ? p : `${location.origin}${p || ''}`;
  // the address to share: the client's own domain once it is CONNECTED, else the working default
  const shareUrl = (l) => l && l.urls ? (l.urls.primary || absolute(l.urls.path)) : '';
  function shareText(l){
    const c = l.client || {}, m = l.match || {};
    const tour = c.tournamentName || m.tournament || c.displayName || c.name || '';
    const teams = m.teamA && m.teamB ? `*${m.teamA}* vs *${m.teamB}*` : (l.label || 'Match');
    const lines = [];
    if(tour) lines.push(`🏏 *${tour}*`);
    lines.push(teams);
    if(m.status === 'completed') lines.push(`✅ ${m.result || 'Result'}`, 'FULL CRICKET SCORECARD');
    else if(m.status === 'upcoming') lines.push(`⏳ Upcoming${m.date ? ' · ' + dateText(m.date) : ''}`, 'LIVE CRICKET SCORECARD');
    else lines.push('🔴 LIVE CRICKET SCORECARD');
    lines.push('', 'Watch live scores, match statistics, commentary and available highlights:', shareUrl(l));
    if(c.displayName && c.displayName !== tour) lines.push('', `— ${c.displayName}`);
    return lines.join('\n');
  }
  const whatsapp = (l) => window.open('https://wa.me/?text=' + encodeURIComponent(shareText(l)), '_blank', 'noopener');
  async function nativeShare(l){
    if(!navigator.share) return copyText(shareText(l), 'Share text copied');
    try { await navigator.share({ title: (l.match && l.match.teamA) ? `${l.match.teamA} vs ${l.match.teamB}` : 'Scorecard', text: shareText(l), url: shareUrl(l) }); }
    catch(e){ /* the share sheet was closed */ }
  }
  async function copyText(t, msg){
    try { await navigator.clipboard.writeText(t); toastMsg(msg || 'Copied', 'ok'); }
    catch(e){ window.prompt('Copy this:', t); }
  }

  /* ------------------------------ presets ------------------------------ */
  const PRESETS = [
    { id: 'emerald', name: 'Emerald', primary: '#10b981', secondary: '#052e2b', accent: '#facc15', style: { background: 'tint', header: 'glass' } },
    { id: 'royal', name: 'Royal Blue', primary: '#2563eb', secondary: '#0b1533', accent: '#f59e0b', style: { background: 'deep', header: 'glass' } },
    { id: 'crimson', name: 'Crimson', primary: '#e11d48', secondary: '#1a0610', accent: '#fbbf24', style: { background: 'tint', header: 'solid' } },
    { id: 'gold', name: 'Midnight Gold', primary: '#d4a017', secondary: '#0b0d14', accent: '#ffffff', style: { background: 'deep', header: 'minimal' } },
    { id: 'sunset', name: 'Sunset', primary: '#f97316', secondary: '#2a0f05', accent: '#a855f7', style: { background: 'tint', header: 'glass' } },
    { id: 'violet', name: 'Violet', primary: '#8b5cf6', secondary: '#130a2b', accent: '#22d3ee', style: { background: 'deep', header: 'solid' } },
    { id: 'mono', name: 'Classic', primary: '#111827', secondary: '#e5e7eb', accent: '#16a34a', style: { background: 'theme', header: 'minimal' } }
  ];

  /* ------------------------------ status words ------------------------------ */
  const DOMAIN_STATUS = {
    none: { label: 'Not connected', tone: 'mute' },
    dns_required: { label: 'DNS configuration required', tone: 'warn' },
    dns_pending: { label: 'DNS verification pending', tone: 'warn' },
    dns_verified: { label: 'DNS verified', tone: 'info' },
    https_provisioning: { label: 'HTTPS provisioning', tone: 'info' },
    connected: { label: 'Connected', tone: 'ok' },
    failed: { label: 'Connection failed', tone: 'bad' },
    config_error: { label: 'Configuration error', tone: 'bad' }
  };
  const MATCH_STATUS = { live: ['Live', 'live'], in_progress: ['In progress', 'live'], upcoming: ['Upcoming', 'info'], completed: ['Completed', 'mute'] };
  function domainPill(status){ const s = DOMAIN_STATUS[status] || DOMAIN_STATUS.none; return `<span class="csm-pill t-${s.tone}"><i></i>${E(s.label)}</span>`; }
  function bestDomain(domains){
    const order = ['connected', 'https_provisioning', 'dns_verified', 'dns_pending', 'dns_required', 'config_error', 'failed'];
    return (domains || []).slice().sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status))[0] || null;
  }

  /* ------------------------------ the styles ------------------------------ */
  const CSS = `
  #csm-open{display:inline-flex;align-items:center;gap:7px;white-space:nowrap;background:linear-gradient(135deg,#0a84ff,#5e5ce6);color:#fff;border:1px solid rgba(255,255,255,.2);font-weight:700}
  #csm-open:hover{filter:brightness(1.08)}
  #csm{--bg:#07090f;--bg2:#0d111b;--card:rgba(255,255,255,.045);--card2:rgba(255,255,255,.07);--line:rgba(255,255,255,.09);--line2:rgba(255,255,255,.16);
       --text:#f5f7fb;--dim:#9aa3b5;--faint:#6b7385;--acc:#0a84ff;--acc2:#5e5ce6;--ok:#30d158;--warn:#ffd60a;--bad:#ff453a;--info:#64d2ff;--live:#ff453a;
       --shadow:0 18px 50px rgba(0,0,0,.45);--glass:rgba(20,24,36,.72);
       position:fixed;inset:0;z-index:100000;display:none;color:var(--text);
       font:500 14px/1.45 -apple-system,BlinkMacSystemFont,"SF Pro Text","SF Pro Display",Inter,"Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
  #csm.light{--bg:#f5f5f7;--bg2:#ffffff;--card:#ffffff;--card2:#f2f3f7;--line:rgba(0,0,0,.07);--line2:rgba(0,0,0,.14);--text:#1d1d1f;--dim:#6e6e73;--faint:#98989d;
       --acc:#0071e3;--acc2:#5e5ce6;--ok:#1f9d45;--warn:#b37400;--bad:#d70015;--info:#0071a4;--live:#d70015;--shadow:0 18px 50px rgba(20,20,40,.12);--glass:rgba(255,255,255,.78)}
  #csm.open{display:block}
  #csm *{box-sizing:border-box}
  #csm button,#csm input,#csm select,#csm textarea{font:inherit;color:inherit}
  #csm .csm-app{position:absolute;inset:0;display:flex;flex-direction:column;background:
      radial-gradient(1200px 600px at 0% -10%,color-mix(in srgb,var(--acc) 16%,transparent),transparent 60%),
      radial-gradient(900px 500px at 100% 0%,color-mix(in srgb,var(--acc2) 14%,transparent),transparent 60%),var(--bg);overflow:hidden}
  #csm .csm-top{display:flex;align-items:center;gap:14px;padding:12px 22px;background:var(--glass);backdrop-filter:saturate(180%) blur(18px);-webkit-backdrop-filter:saturate(180%) blur(18px);border-bottom:1px solid var(--line);flex:none}
  #csm .csm-logo{display:flex;align-items:center;gap:10px;min-width:0}
  #csm .csm-mark{width:34px;height:34px;border-radius:10px;display:grid;place-items:center;background:linear-gradient(135deg,var(--acc),var(--acc2));color:#fff;font-size:17px;flex:none;box-shadow:0 6px 18px color-mix(in srgb,var(--acc) 40%,transparent)}
  #csm .csm-logo b{display:block;font-size:15.5px;letter-spacing:-.01em;white-space:nowrap}
  #csm .csm-logo small{display:block;font-size:11.5px;color:var(--dim);font-weight:600}
  #csm .csm-nav{display:flex;gap:4px;margin-left:12px;padding:3px;border-radius:999px;background:var(--card);border:1px solid var(--line)}
  #csm .csm-nav button{border:0;background:transparent;padding:6px 14px;border-radius:999px;font-weight:650;font-size:13px;color:var(--dim);cursor:pointer}
  #csm .csm-nav button.on{background:var(--card2);color:var(--text);box-shadow:0 1px 3px rgba(0,0,0,.18)}
  #csm .csm-sp{flex:1}
  #csm .csm-main{flex:1;overflow:auto;-webkit-overflow-scrolling:touch}
  #csm .csm-wrap{max-width:1280px;margin:0 auto;padding:26px 22px 60px;animation:csmIn .18s ease-out}
  @keyframes csmIn{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
  @media (prefers-reduced-motion:reduce){#csm .csm-wrap,#csm .csm-modal-card{animation:none}}
  #csm h1{font-size:30px;line-height:1.1;letter-spacing:-.025em;margin:0;font-weight:750}
  #csm h2{font-size:19px;letter-spacing:-.015em;margin:0;font-weight:720}
  #csm h3{font-size:12px;letter-spacing:.07em;text-transform:uppercase;color:var(--dim);margin:0 0 10px;font-weight:700}
  #csm .csm-sub{color:var(--dim);margin-top:6px;font-size:15px}
  #csm .csm-muted{color:var(--dim)} #csm .csm-small{font-size:12.5px} #csm .csm-faint{color:var(--faint)}
  #csm .csm-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap} #csm .csm-between{justify-content:space-between}
  #csm .csm-col{display:flex;flex-direction:column;gap:14px}
  #csm .csm-card{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:18px;box-shadow:0 1px 0 rgba(255,255,255,.03) inset}
  #csm.light .csm-card{box-shadow:0 1px 2px rgba(0,0,0,.04),0 6px 20px rgba(0,0,0,.04)}
  #csm .csm-card.hero{padding:22px;background:linear-gradient(135deg,color-mix(in srgb,var(--acc) 14%,var(--card)),color-mix(in srgb,var(--acc2) 10%,var(--card)))}
  #csm .csm-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:36px;padding:0 15px;border-radius:999px;border:1px solid var(--line2);background:var(--card2);font-weight:650;font-size:13.5px;cursor:pointer;white-space:nowrap;transition:transform .12s ease,filter .12s ease,background .12s}
  #csm .csm-btn:hover{filter:brightness(1.08)} #csm .csm-btn:active{transform:scale(.97)}
  #csm .csm-btn.pri{background:linear-gradient(135deg,var(--acc),color-mix(in srgb,var(--acc) 70%,var(--acc2)));border-color:transparent;color:#fff;box-shadow:0 6px 18px color-mix(in srgb,var(--acc) 35%,transparent)}
  #csm .csm-btn.big{height:44px;padding:0 22px;font-size:15px}
  #csm .csm-btn.wa{background:#25d366;border-color:transparent;color:#06240f}
  #csm .csm-btn.ghost{background:transparent}
  #csm .csm-btn.bad{color:var(--bad)}
  #csm .csm-btn.sm{height:30px;padding:0 11px;font-size:12.5px}
  #csm .csm-btn.icon{width:36px;padding:0}
  #csm .csm-btn[disabled]{opacity:.45;cursor:not-allowed;transform:none;filter:none}
  #csm .csm-stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px}
  #csm .csm-stat{padding:16px;border-radius:16px;background:var(--card);border:1px solid var(--line)}
  #csm .csm-stat b{display:block;font-size:28px;letter-spacing:-.02em;font-weight:750;line-height:1.1;margin-top:6px}
  #csm .csm-stat span{font-size:12.5px;color:var(--dim);font-weight:600}
  #csm .csm-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px}
  #csm .csm-client{position:relative;overflow:hidden;padding:16px;border-radius:18px;background:var(--card);border:1px solid var(--line);display:flex;flex-direction:column;gap:12px;transition:transform .15s ease,border-color .15s}
  #csm .csm-client:hover{transform:translateY(-2px);border-color:var(--line2)}
  #csm .csm-client::before{content:"";position:absolute;left:0;right:0;top:0;height:3px;background:var(--cc,var(--acc))}
  #csm .csm-av{width:46px;height:46px;border-radius:13px;background:#fff;object-fit:contain;flex:none;display:grid;place-items:center;font-weight:800;font-size:18px;color:#fff;overflow:hidden}
  #csm .csm-av.lg{width:64px;height:64px;border-radius:18px;font-size:24px}
  #csm .csm-av.sm{width:30px;height:30px;border-radius:9px;font-size:13px}
  #csm .csm-name{font-weight:720;font-size:15.5px;letter-spacing:-.01em;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #csm .csm-kv{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
  #csm .csm-kv div{padding:8px 10px;border-radius:12px;background:var(--card2)} #csm .csm-kv b{display:block;font-size:16px} #csm .csm-kv span{font-size:11.5px;color:var(--dim)}
  #csm .csm-pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:700;background:var(--card2);white-space:nowrap}
  #csm .csm-pill i{width:7px;height:7px;border-radius:50%;background:currentColor}
  #csm .t-ok{color:var(--ok);background:color-mix(in srgb,var(--ok) 14%,transparent)} #csm .t-warn{color:var(--warn);background:color-mix(in srgb,var(--warn) 14%,transparent)}
  #csm .t-bad{color:var(--bad);background:color-mix(in srgb,var(--bad) 14%,transparent)} #csm .t-info{color:var(--info);background:color-mix(in srgb,var(--info) 14%,transparent)}
  #csm .t-live{color:var(--live);background:color-mix(in srgb,var(--live) 14%,transparent)} #csm .t-mute{color:var(--dim)}
  #csm .t-live i{animation:csmPulse 1.6s ease-in-out infinite} @keyframes csmPulse{50%{opacity:.35}}
  #csm .csm-input,#csm select.csm-input,#csm textarea.csm-input{width:100%;height:40px;padding:0 12px;border-radius:12px;border:1px solid var(--line2);background:var(--bg2);outline:none;transition:border-color .12s,box-shadow .12s}
  #csm textarea.csm-input{height:auto;min-height:70px;padding:10px 12px;resize:vertical}
  #csm .csm-input:focus{border-color:var(--acc);box-shadow:0 0 0 3px color-mix(in srgb,var(--acc) 25%,transparent)}
  #csm label.csm-f{display:flex;flex-direction:column;gap:6px;font-size:12.5px;font-weight:650;color:var(--dim)}
  #csm label.csm-f .req{color:var(--bad)}
  #csm .csm-form{display:grid;grid-template-columns:1fr 1fr;gap:14px} #csm .csm-form .full{grid-column:1/-1}
  #csm .csm-hint{font-size:12px;color:var(--faint);font-weight:500}
  #csm .csm-err{color:var(--bad);font-size:13px;font-weight:600;min-height:1em}
  #csm .csm-seg{display:inline-flex;padding:3px;border-radius:12px;background:var(--card2);border:1px solid var(--line);gap:2px;flex-wrap:wrap}
  #csm .csm-seg button{border:0;background:transparent;padding:7px 12px;border-radius:9px;font-size:12.5px;font-weight:650;color:var(--dim);cursor:pointer}
  #csm .csm-seg button.on{background:var(--bg2);color:var(--text);box-shadow:0 1px 3px rgba(0,0,0,.2)}
  #csm .csm-chips{display:flex;gap:8px;flex-wrap:wrap}
  #csm .csm-chip{display:inline-flex;align-items:center;gap:7px;padding:6px 12px;border-radius:999px;border:1px solid var(--line2);background:var(--card);font-size:12.5px;font-weight:650;cursor:pointer}
  #csm .csm-chip.on{border-color:var(--acc);background:color-mix(in srgb,var(--acc) 14%,transparent)}
  #csm .csm-chip .sw{width:14px;height:14px;border-radius:50%;box-shadow:inset 0 0 0 1px rgba(255,255,255,.25)}
  #csm .csm-colors{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
  #csm .csm-color{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:12px;border:1px solid var(--line2);background:var(--bg2)}
  #csm .csm-color input[type=color]{width:34px;height:28px;border:0;padding:0;background:none;cursor:pointer}
  #csm .csm-color input[type=text]{flex:1;min-width:0;border:0;background:transparent;outline:none;font-family:ui-monospace,Menlo,monospace;font-size:12.5px}
  #csm .csm-pic{display:flex;align-items:center;gap:12px;padding:10px;border-radius:14px;border:1px dashed var(--line2);background:var(--bg2)}
  #csm .csm-pic img,#csm .csm-pic .none{width:56px;height:56px;border-radius:12px;object-fit:contain;background:#fff;flex:none}
  #csm .csm-pic img.wide{width:120px;object-fit:cover}
  #csm .csm-pic .none{display:grid;place-items:center;color:#98989d;font-size:11px;background:var(--card2)}
  #csm .csm-pic input[type=file]{display:none}
  #csm .csm-steps{display:flex;gap:6px;align-items:center;margin:18px 0 22px;flex-wrap:wrap}
  #csm .csm-step{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:700;color:var(--faint)}
  #csm .csm-step i{width:26px;height:26px;border-radius:50%;display:grid;place-items:center;font-style:normal;border:1.5px solid var(--line2);font-size:12px}
  #csm .csm-step.on{color:var(--text)} #csm .csm-step.on i{background:var(--acc);border-color:var(--acc);color:#fff}
  #csm .csm-step.done{color:var(--dim)} #csm .csm-step.done i{background:color-mix(in srgb,var(--ok) 20%,transparent);border-color:var(--ok);color:var(--ok)}
  #csm .csm-step + .csm-step::before{content:"";width:26px;height:1.5px;background:var(--line2);margin-right:2px}
  #csm .csm-split{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.15fr);gap:18px;align-items:start}
  #csm .csm-sticky{position:sticky;top:12px}
  #csm .csm-frame{position:relative;width:100%;border-radius:16px;overflow:hidden;border:1px solid var(--line2);background:#0b0f18}
  #csm .csm-frame iframe{position:absolute;left:0;top:0;border:0;transform-origin:0 0;background:#0b0f18}
  #csm .csm-frame .csm-loading{position:absolute;inset:0;display:grid;place-items:center;color:#9aa3b5;font-size:13px}
  #csm .csm-device{margin:0 auto;transition:width .2s ease}
  #csm .csm-url{display:flex;align-items:center;gap:8px;padding:9px 12px;border-radius:12px;background:var(--bg2);border:1px solid var(--line2);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;min-width:0}
  #csm .csm-url span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
  #csm .csm-table{width:100%;border-collapse:separate;border-spacing:0}
  #csm .csm-table th{font-size:11.5px;text-transform:uppercase;letter-spacing:.06em;color:var(--faint);text-align:left;padding:8px 10px;font-weight:700;border-bottom:1px solid var(--line)}
  #csm .csm-table td{padding:12px 10px;border-bottom:1px solid var(--line);vertical-align:middle}
  #csm .csm-table tr:last-child td{border-bottom:0}
  #csm .csm-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
  #csm .csm-tabs2{display:flex;gap:4px;border-bottom:1px solid var(--line);margin:22px 0 18px;overflow-x:auto}
  #csm .csm-tabs2 button{border:0;background:transparent;padding:10px 14px;font-weight:650;color:var(--dim);border-bottom:2px solid transparent;cursor:pointer;white-space:nowrap}
  #csm .csm-tabs2 button.on{color:var(--text);border-bottom-color:var(--acc)}
  #csm .csm-dns{display:grid;grid-template-columns:auto 1fr auto;gap:8px 14px;align-items:center;padding:14px;border-radius:14px;background:var(--bg2);border:1px solid var(--line2)}
  #csm .csm-dns .k{font-size:12px;color:var(--dim);font-weight:650} #csm .csm-dns .v{font-family:ui-monospace,Menlo,monospace;font-size:13.5px;overflow-wrap:anywhere}
  #csm .csm-gs{display:flex;flex-direction:column;gap:12px;counter-reset:gs}
  #csm .csm-g{display:flex;gap:14px;padding:16px;border-radius:16px;background:var(--card);border:1px solid var(--line)}
  #csm .csm-g > .n{width:30px;height:30px;border-radius:50%;display:grid;place-items:center;background:var(--card2);font-weight:800;font-size:13px;flex:none;border:1px solid var(--line2)}
  #csm .csm-g.done > .n{background:color-mix(in srgb,var(--ok) 20%,transparent);color:var(--ok);border-color:var(--ok)}
  #csm .csm-g > div{flex:1;min-width:0}
  #csm .csm-g ol{margin:8px 0 0;padding-left:20px;color:var(--dim)} #csm .csm-g ol li{margin:3px 0}
  #csm .csm-g b.h{display:block;font-size:14.5px;margin-bottom:2px}
  #csm .csm-note{padding:12px 14px;border-radius:14px;font-size:13px;background:color-mix(in srgb,var(--warn) 10%,transparent);border:1px solid color-mix(in srgb,var(--warn) 30%,transparent)}
  #csm .csm-note.info{background:color-mix(in srgb,var(--acc) 9%,transparent);border-color:color-mix(in srgb,var(--acc) 26%,transparent)}
  #csm .csm-note.okk{background:color-mix(in srgb,var(--ok) 10%,transparent);border-color:color-mix(in srgb,var(--ok) 30%,transparent)}
  #csm details.csm-more{border:1px solid var(--line);border-radius:14px;padding:12px 14px;background:var(--card)}
  #csm details.csm-more summary{cursor:pointer;font-weight:700}
  #csm .csm-empty{text-align:center;padding:40px 20px;color:var(--dim)}
  #csm .csm-empty .ic{font-size:34px;margin-bottom:8px}
  #csm .csm-ready{text-align:center;padding:26px 18px}
  #csm .csm-ready .tick{width:64px;height:64px;border-radius:50%;margin:0 auto 12px;display:grid;place-items:center;font-size:30px;background:color-mix(in srgb,var(--ok) 18%,transparent);color:var(--ok)}
  #csm .csm-mlist{max-height:52vh;overflow:auto;border:1px solid var(--line);border-radius:14px}
  #csm .csm-mi{display:flex;align-items:center;gap:12px;padding:11px 14px;border-bottom:1px solid var(--line);cursor:pointer}
  #csm .csm-mi:last-child{border-bottom:0} #csm .csm-mi:hover{background:var(--card2)}
  #csm .csm-mi input{width:18px;height:18px;accent-color:var(--acc);flex:none}
  #csm .csm-mi.dis{opacity:.55;cursor:default}
  #csm .csm-modal{position:fixed;inset:0;z-index:2;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(0,0,0,.5);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)}
  #csm .csm-modal-card{width:100%;max-width:560px;max-height:calc(100vh - 40px);overflow:auto;background:var(--bg2);border:1px solid var(--line2);border-radius:22px;box-shadow:var(--shadow);padding:22px;animation:csmIn .16s ease-out}
  #csm .csm-modal-card.wide{max-width:1240px}
  #csm .csm-toasts{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:3;display:flex;flex-direction:column;gap:8px;align-items:center;pointer-events:none}
  #csm .csm-toast{padding:10px 16px;border-radius:999px;background:var(--glass);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border:1px solid var(--line2);font-weight:650;box-shadow:var(--shadow);animation:csmIn .16s ease-out}
  #csm .csm-toast.ok{color:var(--ok)} #csm .csm-toast.bad{color:var(--bad)}
  #csm .csm-checks{display:flex;flex-direction:column;gap:6px;font-size:13px}
  #csm .csm-checks div{display:flex;gap:8px;align-items:flex-start} #csm .csm-checks .y{color:var(--ok)} #csm .csm-checks .n{color:var(--bad)} #csm .csm-checks .w{color:var(--faint)}
  #csm .csm-sketch{border-radius:16px;overflow:hidden;border:1px solid var(--line2)}
  #csm .csm-sketch .bar{display:flex;align-items:center;gap:10px;padding:12px 14px}
  #csm .csm-sketch .body{padding:16px;background:#0f1420;color:#eef1f6}
  #csm .csm-tgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:14px}
  #csm .csm-tcard{display:flex;flex-direction:column;overflow:hidden;border-radius:18px;background:var(--card);border:1px solid var(--line)}
  #csm .csm-tcover{position:relative;aspect-ratio:16/6;background:linear-gradient(135deg,var(--tc,var(--acc)),color-mix(in srgb,var(--tc,var(--acc)) 40%,#000));overflow:hidden}
  #csm .csm-tcover img{width:100%;height:100%;object-fit:cover;display:block}
  #csm .csm-tcover .csm-pill{position:absolute;top:10px;left:10px;background:rgba(255,255,255,.92);color:#12161f}
  #csm .csm-tcover .csm-pill.t-live{background:#ff453a;color:#fff}
  #csm .csm-tcover .csm-pub{position:absolute;top:10px;left:auto;right:10px}
  #csm .csm-tbody{padding:14px 16px 16px;display:flex;flex-direction:column;gap:10px}
  #csm .csm-tlogo{width:44px;height:44px;border-radius:12px;background:#fff;object-fit:contain;flex:none;margin-top:-34px;border:2px solid var(--bg2);box-shadow:0 4px 12px rgba(0,0,0,.25)}
  #csm .csm-ostats{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px;margin-top:18px}
  #csm .csm-ostats .csm-stat{padding:12px 14px} #csm .csm-ostats .csm-stat b{font-size:22px}
  @media (max-width:980px){ #csm .csm-split{grid-template-columns:1fr} #csm .csm-sticky{position:static} }
  @media (max-width:640px){
    #csm .csm-top{padding:10px 12px;gap:8px;flex-wrap:wrap} #csm .csm-nav{order:3;margin-left:0;width:100%;justify-content:center}
    #csm .csm-top .csm-btn.pri .lbl{display:none} #csm .csm-wrap{padding:18px 14px 50px} #csm h1{font-size:24px}
    #csm .csm-form{grid-template-columns:1fr} #csm .csm-colors{grid-template-columns:1fr} #csm .csm-kv{grid-template-columns:repeat(3,1fr)}
    #csm .csm-table thead{display:none} #csm .csm-table tr{display:block;padding:10px 0;border-bottom:1px solid var(--line)} #csm .csm-table td{display:block;border:0;padding:4px 2px}
    #csm .csm-modal{padding:0;align-items:flex-end} #csm .csm-modal-card{border-radius:22px 22px 0 0;max-height:92vh}
    #csm .csm-dns{grid-template-columns:1fr auto} #csm .csm-dns .k{grid-column:1/-1}
  }`;

  /* ------------------------------ the shell ------------------------------ */
  const st = document.createElement('style'); st.id = 'csm-style'; st.textContent = CSS; document.head.appendChild(st);
  const root = document.createElement('div');
  root.id = 'csm';
  root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Client Scorecard Manager');
  root.innerHTML = `<div class="csm-app">
    <header class="csm-top">
      <div class="csm-logo"><span class="csm-mark" aria-hidden="true">🏷️</span><div><b>Client Scorecard Manager</b><small>Admin</small></div></div>
      <nav class="csm-nav" aria-label="Sections"><button type="button" data-a="go" data-v="home">Dashboard</button><button type="button" data-a="go" data-v="clients">Clients</button></nav>
      <div class="csm-sp"></div>
      <button type="button" class="csm-btn pri" data-a="wizard">＋<span class="lbl"> Create new client</span></button>
      <button type="button" class="csm-btn icon ghost" data-a="theme" title="Light / dark" aria-label="Light or dark">◐</button>
      <button type="button" class="csm-btn icon ghost" data-a="close" title="Close" aria-label="Close">✕</button>
    </header>
    <main class="csm-main" id="csm-main"></main>
  </div>
  <div id="csm-modal-layer"></div>
  <div class="csm-toasts" id="csm-toasts" role="status" aria-live="polite"></div>`;
  document.body.appendChild(root);
  try { if(localStorage.getItem('csm-theme') === 'light') root.classList.add('light'); } catch(e){}

  const openBtn = document.createElement('button');
  openBtn.id = 'csm-open'; openBtn.className = 'small'; openBtn.type = 'button';
  openBtn.title = 'Client Scorecards — this match\'s scorecard in a client\'s own branding, name and domain';
  openBtn.innerHTML = '<span aria-hidden="true">🏷️</span><span>Client Scorecards</span>';
  function placeButton(){
    const anchor = $('ms-share-btn') || $('cr-remote-btn') || $('connect-btn');
    if(anchor && anchor.parentNode){ if(anchor.nextElementSibling !== openBtn) anchor.insertAdjacentElement('afterend', openBtn); return true; }
    if(!openBtn.isConnected) document.body.appendChild(openBtn);
    return false;
  }
  placeButton();
  if(!$('ms-share-btn')){ let n = 0; const t = setInterval(() => { if($('ms-share-btn') || ++n > 40){ placeButton(); clearInterval(t); } }, 250); }

  function toastMsg(msg, kind){
    const box = $('csm-toasts');
    if(!root.classList.contains('open')){ panelToast(msg); return; }
    const t = document.createElement('div'); t.className = `csm-toast ${kind || ''}`; t.textContent = msg;
    box.appendChild(t); setTimeout(() => t.remove(), 2600);
  }

  /* ------------------------------ state ------------------------------ */
  const S = {
    view: 'home', clientId: null, tab: 'matches',
    overview: null, clients: null, setup: null, client: null, clientLinks: [], clientDomains: [],
    matches: null, panelLink: undefined,
    q: '', sort: 'recent', filter: 'all', mfilter: 'all',
    wiz: null,            // { step, clientId, form, pics, picked:Set, links, err }
    form: null, pics: {}, logoFile: null, logoFit: 'fit',
    preview: null,        // { url, client } for the editor iframe
    linkSel: null,        // the link shown in a client's public-link card
    domainDraft: { domain: '', sub: 'scorecard', provider: '' },
    clientTournaments: [], tournaments: null, tq: '', tpicked: new Set(),
    tcode: null, tform: null, tpics: {}, tpreview: null,
    providerTab: {},
    busy: false, err: ''
  };

  root.tabIndex = -1;
  function open(){
    root.classList.add('open'); document.documentElement.style.overflow = 'hidden';
    try { root.focus({ preventScroll: true }); } catch(e){}
    placeButton();
    S.view = S.view === 'client' && S.clientId ? 'client' : 'home';
    refreshAll();
  }
  function close(){ root.classList.remove('open'); document.documentElement.style.overflow = ''; closeModal(); }
  openBtn.addEventListener('click', open);

  async function refreshAll(){
    render();
    try {
      const m = matchNow();
      const [ov, cl, setup, pl] = await Promise.all([
        api('GET', '/api/client-scorecards/overview'),
        api('GET', '/api/clients'),
        S.setup ? Promise.resolve({ setup: S.setup }) : api('GET', '/api/client-scorecards/domain-setup').then(d => ({ setup: d })),
        m.matchId ? api('GET', `/api/client-links?matchId=${encodeURIComponent(m.matchId)}`).catch(() => ({ link: null })) : Promise.resolve({ link: null })
      ]);
      S.overview = ov; S.clients = cl.clients || []; S.setup = setup.setup; S.panelLink = pl.link || null; S.err = '';
      // keep this match's link pointing at the room this laptop is scoring in now
      if(S.panelLink && ((m.roomId && m.roomId !== S.panelLink.roomId) || (m.label && m.label !== S.panelLink.label))){
        api('POST', `/api/client-links/${S.panelLink.code}`, { roomId: m.roomId, label: m.label }).catch(() => {});
      }
      if(S.view === 'client' && S.clientId) await loadClient(S.clientId, true);
    } catch(e){ S.err = e.message; S.signin = !!e.signin; }
    render();
  }
  async function loadClient(id, quiet){
    try {
      const [d, t] = await Promise.all([api('GET', `/api/clients/${encodeURIComponent(id)}`), api('GET', `/api/clients/${encodeURIComponent(id)}/tournaments`).catch(() => ({ tournaments: [] }))]);
      S.client = d.client; S.clientLinks = d.links || []; S.clientDomains = d.domains || []; S.clientTournaments = t.tournaments || [];
      if(!S.linkSel || !S.clientLinks.some(l => l.code === S.linkSel)) S.linkSel = S.clientLinks[0] ? S.clientLinks[0].code : null;
    } catch(e){ if(!quiet) toastMsg(e.message, 'bad'); if(e.status === 404){ S.view = 'clients'; S.clientId = null; } }
  }

  /* ============================== rendering ============================== */
  function render(){
    root.querySelectorAll('.csm-nav button').forEach(b => b.classList.toggle('on', (b.dataset.v === 'home' && S.view === 'home') || (b.dataset.v === 'clients' && (S.view === 'clients' || S.view === 'client' || S.view === 'tournament'))));
    const main = $('csm-main');
    let html;
    if(S.err && !S.clients) html = vError();
    else if(!S.clients) html = `<div class="csm-wrap"><div class="csm-empty"><div class="ic">⏳</div>Loading your clients…</div></div>`;
    else if(S.view === 'wizard') html = vWizard();
    else if(S.view === 'client') html = S.client ? vClient() : `<div class="csm-wrap"><div class="csm-empty">Loading…</div></div>`;
    else if(S.view === 'tournament') html = S.client && S.tform ? vTournamentEditor() : `<div class="csm-wrap"><div class="csm-empty">Loading…</div></div>`;
    else if(S.view === 'clients') html = `<div class="csm-wrap">${vDirectory(true)}</div>`;
    else html = vHome();
    main.innerHTML = html;
    afterRender();
  }
  function vError(){
    return `<div class="csm-wrap"><div class="csm-card csm-empty"><div class="ic">${S.signin ? '🔐' : '⚠️'}</div>
      <h2>${S.signin ? 'Sign in first' : 'Could not load'}</h2><p class="csm-muted" style="max-width:460px;margin:8px auto 16px">${E(S.err)}</p>
      <button type="button" class="csm-btn pri" data-a="reload">Try again</button></div></div>`;
  }
  function avatar(c, cls){
    const col = (c && c.colors && c.colors.primary) || '#0a84ff';
    if(c && c.logoUrl) return `<img class="csm-av ${cls || ''}" src="${E(c.logoUrl)}" alt="">`;
    return `<span class="csm-av ${cls || ''}" style="background:${E(col)};color:${ink(col)}">${E(((c && (c.shortName || c.displayName || c.name)) || '?').slice(0, 1).toUpperCase())}</span>`;
  }
  const clientById = (id) => (S.clients || []).find(c => c.clientId === id) || (S.client && S.client.clientId === id ? S.client : null);

  /* ------------------------------ dashboard ------------------------------ */
  function vHome(){
    const t = (S.overview && S.overview.totals) || {};
    const stat = (n, label) => `<div class="csm-stat"><span>${E(label)}</span><b>${Number(n) || 0}</b></div>`;
    const recent = (S.overview && S.overview.recentLinks) || [];
    return `<div class="csm-wrap csm-col" style="gap:22px">
      <div class="csm-row csm-between" style="align-items:flex-end">
        <div><h1>Create a client scorecard</h1><div class="csm-sub">Manage branding, matches and public links from one place.</div></div>
        <button type="button" class="csm-btn pri big" data-a="wizard">＋ CREATE NEW CLIENT</button>
      </div>
      ${vThisMatch()}
      <div class="csm-stats">
        ${stat(t.clients, 'Total clients')}${stat(t.publishedTournaments, 'Tournament pages')}${stat(t.activeScorecards, 'Active client scorecards')}${stat(t.clientMatches, 'Total client matches')}
        ${stat(t.connectedDomains, 'Connected custom domains')}${stat(t.pendingDomains, 'Domains pending verification')}${stat(recent.length, 'Recently generated links')}
      </div>
      ${recent.length ? `<div class="csm-card"><h3>Recently generated links</h3>${vLinkTable(recent, { showClient: true, compact: true })}</div>` : ''}
      ${vDirectory(false)}
    </div>`;
  }
  function vThisMatch(){
    const m = matchNow();
    const ps = panelStatus(m);
    const l = S.panelLink;
    const clients = (S.clients || []).filter(c => c.active);
    const tone = ps.kind === 'live' ? 'live' : ps.kind === 'completed' ? 'mute' : 'info';
    let body;
    if(l && l.client){
      body = `<div class="csm-row csm-between" style="margin-top:12px">
          <div class="csm-row">${avatar(l.client, 'sm')}<div><b>${E(l.client.displayName)}</b> <span class="csm-pill ${l.enabled ? 't-ok' : 't-bad'}"><i></i>${l.enabled ? 'Link is on' : 'Link is off'}</span></div></div>
        </div>
        <div class="csm-url" style="margin-top:10px"><span>${E(shareUrl(l))}</span></div>
        <div class="csm-row" style="margin-top:10px">${linkActions(l, { from: 'panel' })}</div>`;
    } else if(!clients.length){
      body = `<div class="csm-row" style="margin-top:12px"><span class="csm-muted">Make your first client, then its scorecard for this match is one click away.</span><button type="button" class="csm-btn pri" data-a="wizard">＋ Create new client</button></div>`;
    } else {
      body = `<div class="csm-row" style="margin-top:12px">
          <select class="csm-input" id="csm-quick-client" style="max-width:320px">${clients.map(c => `<option value="${E(c.clientId)}">${E(c.displayName)}</option>`).join('')}</select>
          <button type="button" class="csm-btn pri" data-a="quick-generate">⚡ GENERATE CLIENT SCORECARD</button>
        </div><div class="csm-hint" style="margin-top:8px">Works at once — no domain needed. When the match starts, the same link shows the live score; when it ends, the final scorecard.</div>`;
    }
    return `<div class="csm-card hero">
      <div class="csm-row csm-between"><h3 style="margin:0">This match on the panel</h3><span class="csm-pill t-${tone}"><i></i>${E(ps.kind === 'live' ? 'Live' : ps.kind === 'completed' ? 'Completed' : 'Upcoming')}</span></div>
      <div style="margin-top:8px;font-size:19px;font-weight:720;letter-spacing:-.01em">${E(m.label)}</div>
      <div class="csm-muted">${E(m.tournament || 'Single match')} · ${E(ps.text)}</div>
      ${body}
    </div>`;
  }

  /* ------------------------------ the directory ------------------------------ */
  function vDirectory(full){
    let list = (S.clients || []).slice();
    const q = S.q.trim().toLowerCase();
    if(q) list = list.filter(c => [c.name, c.displayName, c.shortName, c.tournamentName, c.slug, (c.domains || []).map(d => d.hostname).join(' ')].join(' ').toLowerCase().includes(q));
    if(S.filter === 'active') list = list.filter(c => c.active);
    if(S.filter === 'disabled') list = list.filter(c => !c.active);
    if(S.filter === 'domain') list = list.filter(c => c.primaryHost);
    if(S.filter === 'pending') list = list.filter(c => (c.domains || []).some(d => d.status !== 'connected'));
    if(S.sort === 'name') list.sort((a, b) => (a.displayName || '').localeCompare(b.displayName || ''));
    else if(S.sort === 'matches') list.sort((a, b) => (b.stats.matches - a.stats.matches));
    else list.sort((a, b) => (b.stats.lastActivityAt || 0) - (a.stats.lastActivityAt || 0));
    const filters = [['all', 'All'], ['active', 'Active'], ['disabled', 'Disabled'], ['domain', 'With domain'], ['pending', 'Domain pending']];
    const head = `<div class="csm-row csm-between" style="margin-bottom:14px">
        <h2>${full ? 'Clients' : 'Client directory'} <span class="csm-faint" style="font-weight:600">${(S.clients || []).length}</span></h2>
        <div class="csm-row">
          <input class="csm-input" style="width:220px;height:36px" type="search" placeholder="Search clients" data-f="dir-q" value="${E(S.q)}" aria-label="Search clients">
          <select class="csm-input" style="width:auto;height:36px" data-f="dir-sort" aria-label="Sort">
            <option value="recent"${S.sort === 'recent' ? ' selected' : ''}>Recently updated</option><option value="name"${S.sort === 'name' ? ' selected' : ''}>Name A–Z</option><option value="matches"${S.sort === 'matches' ? ' selected' : ''}>Most matches</option>
          </select>
        </div>
      </div>
      <div class="csm-chips" style="margin-bottom:14px">${filters.map(([k, v]) => `<button type="button" class="csm-chip${S.filter === k ? ' on' : ''}" data-a="dir-filter" data-v="${k}">${v}</button>`).join('')}</div>`;
    if(!(S.clients || []).length){
      return `<div>${head}<div class="csm-card csm-empty"><div class="ic">🏷️</div><h2>No clients yet</h2><p class="csm-muted">A client is an organiser you score for. Make one: name, logo, colours — then pick a match and share its link.</p><button type="button" class="csm-btn pri" data-a="wizard">＋ Create new client</button></div></div>`;
    }
    return `<div id="csm-dir">${head}${list.length ? `<div class="csm-grid">${list.map(clientCard).join('')}</div>` : `<div class="csm-card csm-empty">No client matches that search.</div>`}</div>`;
  }
  function clientCard(c){
    const d = bestDomain(c.domains);
    return `<div class="csm-client" style="--cc:${E(c.colors.primary)}">
      <div class="csm-row" style="flex-wrap:nowrap">${avatar(c)}<div style="min-width:0;flex:1"><div class="csm-name">${E(c.displayName)}</div>
        <div class="csm-small csm-muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${E(c.tournamentName || c.name)}</div></div>
        <span class="csm-pill ${c.active ? 't-ok' : 't-bad'}"><i></i>${c.active ? 'Active' : 'Disabled'}</span></div>
      <div class="csm-kv"><div><b>${c.stats.tournaments || 0}</b><span>Tournaments</span></div><div><b>${c.stats.matches}</b><span>Matches</span></div><div><b>${c.stats.active}</b><span>Active links</span></div></div>
      <div class="csm-row csm-between"><span>${d ? domainPill(d.status) : domainPill('none')}</span><span class="csm-small csm-faint">Updated ${E(ago(c.stats.lastActivityAt || c.updatedAt))}</span></div>
      <div class="csm-row">
        <button type="button" class="csm-btn sm pri" data-a="open-client" data-id="${E(c.clientId)}">Open</button>
        <button type="button" class="csm-btn sm" data-a="open-client" data-id="${E(c.clientId)}" data-tab="branding">Edit branding</button>
        <button type="button" class="csm-btn sm" data-a="open-client" data-id="${E(c.clientId)}" data-tab="tournaments">Tournaments</button>
        <button type="button" class="csm-btn sm" data-a="open-client" data-id="${E(c.clientId)}" data-tab="matches">Matches</button>
        <button type="button" class="csm-btn sm" data-a="open-client" data-id="${E(c.clientId)}" data-tab="domain">Domain</button>
        <button type="button" class="csm-btn sm" data-a="client-preview" data-id="${E(c.clientId)}">Preview</button>
        <button type="button" class="csm-btn sm" data-a="client-copy" data-id="${E(c.clientId)}"${c.stats.matches ? '' : ' disabled title="No match yet"'}>Copy link</button>
        <button type="button" class="csm-btn sm ${c.active ? 'bad' : ''}" data-a="client-active" data-id="${E(c.clientId)}" data-v="${c.active ? '0' : '1'}">${c.active ? 'Disable' : 'Enable'}</button>
      </div>
    </div>`;
  }

  /* ------------------------------ links ------------------------------ */
  function matchCell(m, l){
    if(!m || !m.found) return `<b>${E((l && l.label) || 'Match')}</b><div class="csm-small csm-faint">Not saved on the website yet</div>`;
    return `<b>${E(m.teamA)} <span class="csm-faint">vs</span> ${E(m.teamB)}</b><div class="csm-small csm-muted">${E([m.title, m.venue].filter(Boolean).join(' · ') || (m.scoreA ? `${m.shortA} ${m.scoreA}${m.scoreB ? ' · ' + m.shortB + ' ' + m.scoreB : ''}` : ''))}</div>`;
  }
  function statusPill(l){
    if(!l.enabled) return `<span class="csm-pill t-bad"><i></i>Hidden</span>`;
    const s = MATCH_STATUS[(l.match && l.match.status) || 'upcoming'] || MATCH_STATUS.upcoming;
    return `<span class="csm-pill t-${s[1]}"><i></i>${s[0]}</span>`;
  }
  function linkActions(l, o){
    o = o || {};
    const dis = l.enabled ? '' : ' disabled';
    return `<button type="button" class="csm-btn sm" data-a="link-preview" data-code="${E(l.code)}"${dis}>👁 Preview</button>
      <button type="button" class="csm-btn sm" data-a="link-open" data-code="${E(l.code)}"${dis}>Open ↗</button>
      <button type="button" class="csm-btn sm pri" data-a="link-copy" data-code="${E(l.code)}"${dis}>Copy link</button>
      <button type="button" class="csm-btn sm wa" data-a="link-wa" data-code="${E(l.code)}"${dis}>WhatsApp</button>
      <button type="button" class="csm-btn sm" data-a="link-share" data-code="${E(l.code)}"${dis}>Share</button>
      <button type="button" class="csm-btn sm" data-a="link-qr" data-code="${E(l.code)}"${dis}>QR code</button>
      ${o.compact ? '' : `<button type="button" class="csm-btn sm" data-a="link-toggle" data-code="${E(l.code)}">${l.enabled ? '⏸ Hide' : '▶ Show'}</button>`}
      ${o.compact || o.from === 'panel' ? '' : `<button type="button" class="csm-btn sm bad" data-a="link-remove" data-code="${E(l.code)}">Remove</button>`}`;
  }
  function vLinkTable(links, o){
    o = o || {};
    return `<table class="csm-table"><thead><tr>${o.showClient ? '<th>Client</th>' : ''}<th>Tournament</th><th>Match</th><th>Date</th><th>Status</th>${o.compact ? '' : '<th>Match ID</th><th>Domain</th>'}<th>Updated</th><th></th></tr></thead><tbody>
      ${links.map(l => {
        const m = l.match || {};
        const dom = l.urls && l.urls.primary ? `<span class="csm-pill t-ok"><i></i>Custom domain</span>` : (l.urls && l.urls.domains && l.urls.domains.length ? domainPill(l.urls.domains[0].status) : '<span class="csm-faint csm-small">Default link</span>');
        return `<tr>
          ${o.showClient ? `<td><div class="csm-row" style="flex-wrap:nowrap">${avatar(l.client, 'sm')}<b>${E(l.client ? l.client.displayName : '')}</b></div></td>` : ''}
          <td>${E(m.tournament || (m.found ? 'Single match' : ''))}</td>
          <td>${matchCell(m, l)}</td>
          <td class="csm-small">${E(dateText(m.date) || '—')}</td>
          <td>${statusPill(l)}</td>
          ${o.compact ? '' : `<td><span class="csm-mono csm-faint" title="Original match id (admins only)">${E(l.matchId)}</span></td><td>${dom}</td>`}
          <td class="csm-small csm-faint">${E(ago(l.updatedAt || l.createdAt))}</td>
          <td><div class="csm-row" style="justify-content:flex-end">${o.compact
            ? `<button type="button" class="csm-btn sm pri" data-a="link-copy" data-code="${E(l.code)}">Copy</button><button type="button" class="csm-btn sm" data-a="link-preview" data-code="${E(l.code)}">Preview</button>`
            : linkActions(l)}</div></td>
        </tr>`;
      }).join('')}</tbody></table>`;
  }
  function findLink(code){
    return (S.clientLinks || []).find(l => l.code === code)
      || ((S.overview && S.overview.recentLinks) || []).find(l => l.code === code)
      || (S.panelLink && S.panelLink.code === code ? S.panelLink : null)
      || (S.wiz && S.wiz.links ? S.wiz.links.find(l => l.code === code) : null)
      || (S.ready && S.ready.code === code ? S.ready : null);
  }

  /* ------------------------------ a client ------------------------------ */
  function vClient(){
    const c = S.client;
    const d = bestDomain(S.clientDomains);
    const sel = S.clientLinks.find(l => l.code === S.linkSel) || S.clientLinks[0];
    const tabs = [['tournaments', `Tournament Pages <span class="csm-faint">${S.clientTournaments.length}</span>`], ['matches', `Match Scorecards <span class="csm-faint">${S.clientLinks.length}</span>`], ['branding', 'Branding'], ['domain', 'Custom Domain'], ['settings', 'Settings']];
    return `<div class="csm-wrap">
      <button type="button" class="csm-btn ghost sm" data-a="go" data-v="clients">‹ All clients</button>
      <div class="csm-row csm-between" style="margin-top:14px">
        <div class="csm-row" style="flex-wrap:nowrap;min-width:0">${avatar(c, 'lg')}<div style="min-width:0"><h1 style="font-size:26px">${E(c.displayName)}</h1>
          <div class="csm-muted">${E(c.name)}${c.tournamentName ? ' · ' + E(c.tournamentName) : ''}</div>
          <div class="csm-row" style="margin-top:6px"><span class="csm-pill t-ok"><i></i>Client branding configured</span><span class="csm-pill ${c.active ? 't-ok' : 't-bad'}"><i></i>${c.active ? 'Active' : 'Disabled'}</span></div></div></div>
        <div class="csm-row"><button type="button" class="csm-btn" data-a="client-preview" data-id="${E(c.clientId)}">👁 Preview</button><button type="button" class="csm-btn pri" data-a="t-add-open">＋ Add tournament</button><button type="button" class="csm-btn" data-a="assign-open">＋ Assign matches</button></div>
      </div>
      ${vClientOverview()}
      <div class="csm-split" style="margin-top:20px;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr)">
        <div class="csm-card">
          <h3>Public scorecard link</h3>
          ${sel ? `${S.clientLinks.length > 1 ? `<select class="csm-input" data-f="link-sel" style="margin-bottom:10px">${S.clientLinks.map(l => `<option value="${E(l.code)}"${l.code === sel.code ? ' selected' : ''}>${E(l.match && l.match.found ? `${l.match.teamA} vs ${l.match.teamB}${l.match.date ? ' · ' + dateText(l.match.date) : ''}` : (l.label || l.matchId))}</option>`).join('')}</select>` : ''}
            <div class="csm-url"><span>${E(shareUrl(sel))}</span></div>
            <div class="csm-row" style="margin-top:12px">${linkActions(sel, { compact: true })}</div>
            ${sel.urls.primary ? '' : `<div class="csm-hint" style="margin-top:10px">This default link works now. Once a custom domain is connected, it becomes the main link by itself.</div>`}`
          : `<div class="csm-muted">No match yet. <button type="button" class="csm-btn sm pri" data-a="assign-open">＋ Assign a match</button></div>`}
        </div>
        <div class="csm-card">
          <div class="csm-row csm-between"><h3 style="margin:0">Custom domain</h3>${d ? domainPill(d.status) : domainPill('none')}</div>
          ${d ? `<div class="csm-url" style="margin-top:10px"><span>${E(d.hostname)}</span></div><div class="csm-small csm-muted" style="margin-top:8px">${E(d.detail || 'Follow the guided setup to finish connecting it.')}</div>`
            : `<p class="csm-muted" style="margin:10px 0">Use a subdomain of your client's existing website, like <b>scorecard.${E((c.website && safe(() => new URL(c.website).hostname.replace(/^www\./, ''), '')) || 'clientdomain.com')}</b>.</p>`}
          <button type="button" class="csm-btn${d ? '' : ' pri'}" style="margin-top:12px" data-a="tab" data-v="domain">${d ? 'Manage domain' : 'Connect existing domain'}</button>
        </div>
      </div>
      <div class="csm-tabs2" role="tablist">${tabs.map(([k, v]) => `<button type="button" role="tab" class="${S.tab === k ? 'on' : ''}" data-a="tab" data-v="${k}">${v}</button>`).join('')}</div>
      <div id="csm-tab">${S.tab === 'branding' ? vBranding(false) : S.tab === 'domain' ? vDomain() : S.tab === 'settings' ? vSettings() : S.tab === 'tournaments' ? vTournaments() : vMatches()}</div>
    </div>`;
  }
  function vMatches(){
    const all = S.clientLinks;
    const f = S.mfilter;
    const list = all.filter(l => f === 'all' ? true : f === 'hidden' ? !l.enabled : l.enabled && ((l.match && l.match.status) === f || (f === 'live' && l.match && l.match.status === 'in_progress')));
    const count = (k) => all.filter(l => k === 'all' ? true : k === 'hidden' ? !l.enabled : l.enabled && ((l.match && l.match.status) === k || (k === 'live' && l.match && l.match.status === 'in_progress'))).length;
    const chips = [['all', 'All'], ['upcoming', 'Upcoming'], ['live', 'Live'], ['completed', 'Completed'], ['hidden', 'Hidden']];
    if(!all.length) return `<div class="csm-card csm-empty"><div class="ic">🏏</div><h2>No matches yet</h2><p class="csm-muted">Pick existing tournament matches for this client — each gets its own branded link.</p><button type="button" class="csm-btn pri" data-a="assign-open">＋ Assign matches</button></div>`;
    return `<div class="csm-row csm-between" style="margin-bottom:12px"><div class="csm-chips">${chips.map(([k, v]) => `<button type="button" class="csm-chip${f === k ? ' on' : ''}" data-a="mfilter" data-v="${k}">${v} <span class="csm-faint">${count(k)}</span></button>`).join('')}</div>
      <button type="button" class="csm-btn pri" data-a="assign-open">＋ Assign matches</button></div>
      <div class="csm-card" style="padding:6px 10px">${list.length ? vLinkTable(list) : '<div class="csm-empty">Nothing here.</div>'}</div>
      <p class="csm-hint" style="margin-top:10px">Hide / Show only changes this client's public view. Remove only takes the client off the match — the match, its tournament, scores and clips are never changed here. Score mistakes: fix them on the panel or with Edit Scorecard as always; every client link shows the fix.</p>`;
  }
  function vSettings(){
    const c = S.client;
    return `<div class="csm-col" style="max-width:760px">
      <div class="csm-card"><h3>Link name</h3>
        <div class="csm-row" style="flex-wrap:nowrap"><span class="csm-muted csm-mono">${E(location.host)}/client/</span><input class="csm-input" style="max-width:260px" data-f="set-slug" value="${E(c.slug)}" maxlength="42"><span class="csm-muted csm-mono">/match/…</span></div>
        <div class="csm-hint" style="margin-top:8px">Letters, numbers and dashes. Links already shared keep working (the code at the end decides).</div>
        <button type="button" class="csm-btn" style="margin-top:12px" data-a="save-slug">Save link name</button></div>
      <div class="csm-card"><h3>Search engines</h3>
        <label class="csm-row" style="cursor:pointer;flex-wrap:nowrap"><input type="checkbox" data-f="set-seo"${c.seo.indexable ? ' checked' : ''} style="width:18px;height:18px;accent-color:var(--acc)"> <span><b>Let Google show this client's scorecards</b><br><span class="csm-small csm-muted">Only on the client's own connected domain. The allsportslivestreams.com address of a client page always stays out of search, so it never competes with your original scorecards.</span></span></label></div>
      <div class="csm-card"><h3>Public view</h3>
        <p class="csm-muted" style="margin:0 0 12px">${c.active ? 'Switching the client off hides every one of its scorecards at once ("not available"). Switching it back on brings them back.' : 'All of this client\'s scorecards are hidden right now.'}</p>
        <button type="button" class="csm-btn ${c.active ? 'bad' : 'pri'}" data-a="client-active" data-id="${E(c.clientId)}" data-v="${c.active ? '0' : '1'}">${c.active ? '⏸ Disable client scorecards' : '▶ Enable client scorecards'}</button></div>
      <div class="csm-card"><h3>Delete client</h3>
        <p class="csm-muted" style="margin:0 0 12px">Its links stop working and its domains are released. The matches, tournaments, scores and clips are not touched.</p>
        <button type="button" class="csm-btn bad" data-a="client-delete">🗑 Delete ${E(c.displayName)}</button></div>
    </div>`;
  }

  /* ------------------------------ branding ------------------------------ */
  function formFrom(c){
    c = c || {};
    return {
      name: c.name || '', displayName: c.displayName || '', shortName: c.shortName || '', website: c.website || '', contact: c.contact || '', description: c.description || '',
      tournamentName: c.tournamentName || '', headerText: c.headerText || '', footerText: c.footerText || '',
      colors: Object.assign({ primary: '#0a84ff', secondary: '#0b1220', accent: '' }, c.colors || {}),
      style: Object.assign({ background: 'theme', logoPosition: 'left', header: 'glass', preset: '' }, c.style || {}),
      logoUrl: c.logoUrl || '', sponsorUrl: c.sponsorUrl || '', bannerUrl: c.bannerUrl || ''
    };
  }
  const picOf = (k) => S.pics[k] !== undefined ? (S.pics[k] || '') : (S.form[k + 'Url'] || '');
  const PIC_TEXT = {
    logo: ['Client logo', 'PNG/JPG/WebP — a transparent PNG looks best. “Fit” keeps the whole logo; “Fill” crops it to a square. Shown in the brand bar, footer, video loader and link previews.'],
    sponsor: ['Sponsor logo (optional)', 'Shown in the footer as “Sponsored by”.'],
    banner: ['Banner (optional)', 'A wide picture shown above the scorecard; also used for WhatsApp previews.']
  };
  function redrawPic(kind){
    const inp = root.querySelector(`input[data-pic="${kind}"]`);
    const lab = inp && inp.closest('label.csm-f');
    if(lab) lab.outerHTML = vPic(kind); else keepScrollRender();
  }
  function vPic(kind, label, hint){
    label = label || PIC_TEXT[kind][0]; hint = hint || PIC_TEXT[kind][1];
    const cur = picOf(kind);
    return `<label class="csm-f">${label}<div class="csm-pic">${cur ? `<img data-thumb="${kind}" class="${kind === 'banner' ? 'wide' : ''}" src="${E(cur)}" alt="">` : `<span class="none" data-thumb="${kind}">none</span>`}
      <div style="flex:1;min-width:0"><div class="csm-row"><button type="button" class="csm-btn sm" data-a="pick" data-v="${kind}">${cur ? 'Replace' : 'Upload'}</button>${cur ? `<button type="button" class="csm-btn sm ghost" data-a="unpick" data-v="${kind}">Remove</button>` : ''}
      ${kind === 'logo' ? `<div class="csm-seg" style="margin-left:4px"><button type="button" class="${S.logoFit === 'fit' ? 'on' : ''}" data-a="logo-fit" data-v="fit" title="Keep the whole logo">Fit</button><button type="button" class="${S.logoFit === 'fill' ? 'on' : ''}" data-a="logo-fit" data-v="fill" title="Crop to a square">Fill</button></div>` : ''}</div>
      <div class="csm-hint" style="margin-top:6px">${hint}</div></div>
      <input type="file" accept="image/png,image/jpeg,image/webp" data-pic="${kind}"></div></label>`;
  }
  function seg(key, options){
    const [grp, k] = key.split('.');
    const cur = S.form[grp][k];
    return `<div class="csm-seg" data-seg="${key}">${options.map(([v, label]) => `<button type="button" class="${cur === v ? 'on' : ''}" data-a="choose" data-k="${key}" data-v="${v}">${label}</button>`).join('')}</div>`;
  }
  function colorField(k, label){
    const v = S.form.colors[k] || '';
    return `<label class="csm-f">${label}<div class="csm-color"><input type="color" data-f="colors.${k}" value="${E(HEX.test(v) ? v : (k === 'accent' ? '#f59e0b' : '#0a84ff'))}"><input type="text" data-f="colors.${k}" value="${E(v)}" placeholder="${k === 'accent' ? 'optional' : '#0a84ff'}" maxlength="7"></div></label>`;
  }
  function vBrandFields(){
    return `<div class="csm-col">
      <div class="csm-card"><h3>Presets</h3><div class="csm-chips">${PRESETS.map(p => `<button type="button" class="csm-chip${S.form.style.preset === p.id ? ' on' : ''}" data-a="preset" data-v="${p.id}"><span class="sw" style="background:linear-gradient(135deg,${p.primary},${p.secondary})"></span>${p.name}</button>`).join('')}</div></div>
      <div class="csm-card"><h3>Colours</h3><div class="csm-colors">${colorField('primary', 'Primary')}${colorField('secondary', 'Secondary')}${colorField('accent', 'Accent (optional)')}</div></div>
      <div class="csm-card csm-col"><h3 style="margin:0">Look</h3>
        <label class="csm-f">Background appearance ${seg('style.background', [['theme', 'Standard'], ['tint', 'Brand tinted'], ['deep', 'Deep brand']])}</label>
        <label class="csm-f">Header style ${seg('style.header', [['glass', 'Glass'], ['solid', 'Solid colour'], ['minimal', 'Minimal']])}</label>
        <label class="csm-f">Logo position ${seg('style.logoPosition', [['left', 'Left'], ['center', 'Centre']])}</label>
      </div>
      <div class="csm-card csm-form"><h3 class="full" style="margin:0">Client details</h3>
        <label class="csm-f">Organisation / client name<input class="csm-input" data-f="name" maxlength="80" value="${E(S.form.name)}" placeholder="Fine Grounds Sports Network"></label>
        <label class="csm-f">Short name <span class="csm-hint">up to 3 letters show on the badge when there is no logo</span><input class="csm-input" data-f="shortName" maxlength="20" value="${E(S.form.shortName)}" placeholder="FGSN"></label>
        <label class="csm-f">Website <span class="csm-hint">optional — a chip in the footer and Visit Website</span><input class="csm-input" data-f="website" maxlength="300" value="${E(S.form.website)}" placeholder="https://fgsn.com"></label>
        <label class="csm-f">Contact <span class="csm-hint">optional — phone / e-mail, tap-to-call in the footer</span><input class="csm-input" data-f="contact" maxlength="120" value="${E(S.form.contact)}" placeholder="+91 … / info@…"></label>
      </div>
      <div class="csm-card csm-form"><h3 class="full" style="margin:0">Text</h3>
        <label class="csm-f">Name on the scorecard<input class="csm-input" data-f="displayName" maxlength="80" value="${E(S.form.displayName)}" placeholder="FGSN Cricket"></label>
        <label class="csm-f">Tournament display name<input class="csm-input" data-f="tournamentName" maxlength="120" value="${E(S.form.tournamentName)}" placeholder="FGSN Premier League 2026"></label>
        <label class="csm-f full">Header / branding text <span class="csm-hint">optional — shown under the brand bar</span><input class="csm-input" data-f="headerText" maxlength="200" value="${E(S.form.headerText)}" placeholder="Presented by …"></label>
        <label class="csm-f full">Footer text <span class="csm-hint">optional</span><input class="csm-input" data-f="footerText" maxlength="200" value="${E(S.form.footerText)}" placeholder="© 2026 FGSN · All rights reserved"></label>
      </div>
      <div class="csm-card csm-col"><h3 style="margin:0">Pictures</h3>
        ${vPic('logo')}
        ${vPic('sponsor')}
        ${vPic('banner')}
      </div>
    </div>`;
  }
  function vPreviewPane(){
    return `<div class="csm-sticky csm-col">
      <div class="csm-row csm-between"><h3 style="margin:0">Live preview</h3>${seg2()}</div>
      <div id="csm-pv-box">${S.preview && S.preview.url ? frameHtml(S.preview.url, 'pv') : S.preview && S.preview.none ? sketch() : `<div class="csm-frame" style="height:420px"><div class="csm-loading">Loading the real scorecard…</div></div>`}</div>
      <div class="csm-hint">${S.preview && S.preview.none ? 'There is no saved match on this account to preview with yet — this is a sketch of the colours. The real page appears here once a match exists.' : 'This is the real scorecard page, in this client\'s branding. Changes show here as you type; nothing is public until you save.'}</div>
    </div>`;
  }
  let device = 'desktop';
  const DEVICES = { desktop: [1280, 800], tablet: [820, 1100], mobile: [390, 780] };
  function seg2(){ return `<div class="csm-seg">${[['desktop', '🖥 Desktop'], ['tablet', 'Tablet'], ['mobile', '📱 Phone']].map(([k, v]) => `<button type="button" class="${device === k ? 'on' : ''}" data-a="device" data-v="${k}">${v}</button>`).join('')}</div>`; }
  function frameHtml(src, id){
    const [w, h] = DEVICES[device];
    return `<div class="csm-device" data-device-box style="width:100%"><div class="csm-frame" data-frame data-w="${w}" data-h="${h}"><div class="csm-loading">Loading…</div><iframe id="csm-${id}" title="Scorecard preview" src="${E(src)}" width="${w}" height="${h}" loading="eager"></iframe></div></div>`;
  }
  function sketch(){
    const f = S.form, P = f.colors.primary, I = ink(P), logo = picOf('logo');
    const solid = f.style.header === 'solid';
    return `<div class="csm-sketch"><div class="bar" style="background:${solid ? E(P) : '#121826'};color:${solid ? I : '#eef1f6'}">${logo ? `<img src="${E(logo)}" style="width:34px;height:34px;border-radius:9px;background:#fff;object-fit:contain">` : `<span style="width:34px;height:34px;border-radius:9px;display:grid;place-items:center;background:${E(P)};color:${I};font-weight:800">${E((f.displayName || f.name || '?').slice(0, 1).toUpperCase())}</span>`}
      <div><b data-sk="name">Scorecard by ${E(f.displayName || f.name || 'Client')}</b><div style="font-size:11px;opacity:.7" data-sk="tag">${E(f.tournamentName || 'Live match scorecard')}</div></div></div>
      <div class="body" style="background:radial-gradient(80% 60% at 0% 0%, ${E(P)}33, transparent 60%), #0f1420"><div style="font-weight:800;font-size:22px">Team A 142/6 <span style="opacity:.6;font-size:14px">(18.2 ov)</span></div><div style="margin-top:10px;height:8px;border-radius:9px;background:${E(P)}"></div><div style="margin-top:8px;opacity:.7;font-size:12px">${E(f.footerText || '© ' + new Date().getFullYear() + ' ' + (f.displayName || f.name || 'Client'))}</div></div></div>`;
  }
  function vBranding(inWizard){
    if(!S.form) S.form = formFrom(S.client);
    return `<div class="csm-split">
      <div>${vBrandFields()}${inWizard ? '' : `<div class="csm-row" style="margin-top:14px;position:sticky;bottom:0;padding:12px 0;background:linear-gradient(transparent,var(--bg) 30%)"><button type="button" class="csm-btn pri big" data-a="brand-save">💾 Save branding</button><button type="button" class="csm-btn" data-a="brand-reset">Undo changes</button><span class="csm-err" id="csm-brand-err">${E(S.err)}</span></div>`}</div>
      ${vPreviewPane()}
    </div>`;
  }
  function brandForPreview(){
    const f = S.form; if(!f) return null;
    const P = HEX.test(f.colors.primary) ? f.colors.primary : '#0a84ff';
    return { name: f.displayName || f.name || 'Client', fullName: f.name, shortName: f.shortName, tournament: f.tournamentName,
      primary: P, ink: ink(P), secondary: HEX.test(f.colors.secondary) ? f.colors.secondary : '#0b1220', accent: HEX.test(f.colors.accent || '') ? f.colors.accent : '',
      background: f.style.background, header: f.style.header, logoPosition: f.style.logoPosition, logo: picOf('logo'), sponsor: picOf('sponsor'), banner: picOf('banner'),
      headerText: f.headerText, footerText: f.footerText, contact: f.contact, website: f.website };
  }
  const pushPreview = debounce(() => {
    const fr = $('csm-pv');
    if(fr && fr.contentWindow) try { fr.contentWindow.postMessage({ type: 'asl-cs-brand', brand: brandForPreview() }, location.origin); } catch(e){}
    const box = $('csm-pv-box');
    if(box && S.preview && S.preview.none) box.innerHTML = sketch();
  }, 90);
  window.addEventListener('message', (e) => {
    if(e.origin !== location.origin || !e.data || e.data.type !== 'asl-cs-ready') return;
    const fr = $('csm-pv');
    if(fr && e.source === fr.contentWindow && S.form) pushPreview();
    const tf = $('csm-tpv');
    if(tf && e.source === tf.contentWindow && S.tform) pushTPreview();
  });
  async function ensurePreview(clientId){
    if(S.preview && S.preview.clientId === clientId) return;
    S.preview = { clientId };
    try {
      const d = await api('POST', '/api/client-scorecards/preview', { clientId });
      S.preview = { clientId, url: d.url, match: d.match };
    } catch(e){ S.preview = { clientId, none: true }; }
    const box = $('csm-pv-box');
    if(box){ box.innerHTML = S.preview.url ? frameHtml(S.preview.url, 'pv') : sketch(); afterRender(); }
  }
  function brandBody(){
    const f = S.form, body = {
      displayName: f.displayName, shortName: f.shortName, website: f.website, contact: f.contact, description: f.description,
      tournamentName: f.tournamentName, headerText: f.headerText, footerText: f.footerText,
      colors: { primary: f.colors.primary, secondary: f.colors.secondary, accent: f.colors.accent }, style: f.style
    };
    if(f.name) body.name = f.name;
    const imgs = {}; Object.keys(S.pics).forEach(k => { imgs[k] = S.pics[k]; });
    if(Object.keys(imgs).length) body.images = imgs;
    return body;
  }

  /* ------------------------------ custom domain ------------------------------ */
  const PROVIDERS = {
    godaddy: { name: 'GoDaddy', steps: ['Sign in at godaddy.com and open “My Products”.', 'Next to the domain, choose “DNS” (or Domain → Manage DNS).', 'In “DNS Records”, choose “Add New Record”.', 'Type: CNAME. Name: the Name shown above. Value: the Target shown above. TTL: default (1 hour).', 'Save.'] },
    cloudflare: { name: 'Cloudflare', steps: ['Sign in at dash.cloudflare.com and pick the domain.', 'Open “DNS” → “Records” and press “Add record”.', 'Type: CNAME. Name: the Name shown above. Target: the Target shown above.', 'Proxy status: switch the orange cloud OFF so it says “DNS only” (grey cloud) — the hosting service needs this to issue the HTTPS certificate. It can be switched back on after the domain shows Connected.', 'Save.'] },
    hostinger: { name: 'Hostinger', steps: ['Sign in at hostinger.com → “Domains” and pick the domain.', 'Open “DNS / Nameservers” → “DNS records”.', 'Type: CNAME. Name: the Name shown above. Points to / Target: the Target shown above. TTL: default.', 'Press “Add Record”.'] },
    namecheap: { name: 'Namecheap', steps: ['Sign in at namecheap.com → “Domain List” → “Manage” next to the domain.', 'Open the “Advanced DNS” tab and press “Add New Record”.', 'Type: CNAME Record. Host: the Name shown above. Value: the Target shown above. TTL: Automatic.', 'Press the green tick to save.'] },
    other: { name: 'Other provider', steps: ['Sign in where the domain is managed (the company the client bought it from, or their DNS service).', 'Open the domain, then “DNS”, “DNS management”, “Zone editor” or “DNS records”.', 'Add a new record — Type: CNAME. Name / Host: the Name shown above. Target / Value / Points to: the Target shown above. TTL: automatic or the default.', 'Save. If a record with the same name already exists (CNAME or A), it must be removed first — only that one record, nothing else.'] }
  };
  function domainParts(host){
    const parts = host.split('.');
    return { sub: parts[0], parent: parts.slice(1).join('.') };
  }
  function clientInstructions(d){
    const tgt = (S.setup && S.setup.target) || '[the target shown in the dashboard]';
    const p = domainParts(d.hostname);
    return [
      `Hello — to put the live cricket scorecard on ${d.hostname}, please add ONE DNS record for the domain ${p.parent}:`,
      '',
      `  Type:   CNAME`,
      `  Name:   ${p.sub}`,
      `  Target: ${tgt}`,
      `  TTL:    Automatic / default`,
      '',
      'Please do NOT change the nameservers, the main website records, or any email records (MX, SPF, DKIM) — only add this one record.',
      'If the domain uses Cloudflare, set this record to "DNS only" (grey cloud) until we confirm it is connected.',
      'Never send account passwords — adding this record is all we need. Thank you!'
    ].join('\n');
  }
  function vDomain(){
    const doms = S.clientDomains || [];
    const setup = S.setup || {};
    const dd = S.domainDraft;
    const preview = dd.sub && dd.domain ? `${dd.sub.trim().toLowerCase()}.${dd.domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '')}` : '';
    const add = doms.length < 3 ? `<div class="csm-card"><h3>Connect custom domain</h3>
      <div class="csm-form">
        <label class="csm-f">Client's existing domain<input class="csm-input" data-f="dom-domain" value="${E(dd.domain)}" placeholder="fgsn.com" autocomplete="off" spellcheck="false"></label>
        <label class="csm-f">Subdomain name<input class="csm-input" data-f="dom-sub" value="${E(dd.sub)}" placeholder="scorecard" autocomplete="off" spellcheck="false"></label>
        <div class="full csm-chips">${['scorecard', 'live', 'cricket', 'scores'].map(s => `<button type="button" class="csm-chip${dd.sub === s ? ' on' : ''}" data-a="dom-sub" data-v="${s}">${s}</button>`).join('')}</div>
        <label class="csm-f full">Where the client's domain is managed <select class="csm-input" data-f="dom-provider"><option value="">Not sure yet</option>${Object.keys(PROVIDERS).map(k => `<option value="${k}"${dd.provider === k ? ' selected' : ''}>${PROVIDERS[k].name}</option>`).join('')}</select></label>
      </div>
      <div class="csm-row" style="margin-top:14px"><div class="csm-url" style="flex:1"><span id="csm-dom-preview">${E(preview || 'scorecard.clientdomain.com')}</span></div><button type="button" class="csm-btn pri" data-a="dom-add">Add domain</button></div>
      <div class="csm-hint" style="margin-top:8px">The client's main website and email stay exactly as they are — only this one subdomain is used for the scorecard.</div>
      <div class="csm-err" id="csm-dom-err"></div></div>` : '';
    return `<div class="csm-col" style="max-width:980px">
      ${doms.map(vDomainOne).join('')}
      ${add}
      <details class="csm-more"${doms.length ? '' : ' open'}><summary>How to connect your client's existing domain</summary>
        <div class="csm-col" style="margin-top:12px">
          <div class="csm-g"><div class="n">1</div><div><b class="h">Client adds the DNS record <span class="csm-pill t-ok">Recommended</span></b><span class="csm-muted">You send the client the record and the short instructions (step 3 of the setup has a ready message). They add it in their domain account. You never need their password.</span></div></div>
          <div class="csm-g"><div class="n">2</div><div><b class="h">Their IT / domain administrator adds it</b><span class="csm-muted">The client forwards the same message to whoever manages their domain. You watch the status here — it turns Connected by itself after they finish (press Refresh status).</span></div></div>
          <div class="csm-g"><div class="n">3</div><div><b class="h">Limited DNS access for a trusted administrator</b><span class="csm-muted">Only if needed: most providers (GoDaddy “Delegate Access”, Cloudflare “Members”) can give someone access to DNS alone. The client should never share the main account password — not on WhatsApp, not by email, not in this panel. This panel never asks for domain passwords.</span></div></div>
        </div>
      </details>
      ${setup.target ? '' : `<div class="csm-note">The DNS target of this website could not be read automatically. Open <b>dashboard.render.com</b> → this web service → <b>Settings → Custom Domains</b>: after the domain is added there, Render shows the exact record — use that.</div>`}
    </div>`;
  }
  function vDomainOne(d){
    const setup = S.setup || {};
    const p = domainParts(d.hostname);
    const tgt = setup.target;
    const prov = S.providerTab[d.hostname] || d.provider || 'other';
    const steps = (PROVIDERS[prov] || PROVIDERS.other).steps;
    const connected = d.status === 'connected';
    const linkFor = (S.clientLinks || [])[0];
    const status = DOMAIN_STATUS[d.status] || DOMAIN_STATUS.dns_required;
    const renderState = d.render && d.render.state;
    const copyBtn = (v, label) => `<button type="button" class="csm-btn sm" data-a="copy" data-v="${E(v)}" aria-label="Copy ${E(label)}">Copy</button>`;
    if(connected){
      const u = linkFor ? `https://${d.hostname}/match/${linkFor.code}` : `https://${d.hostname}`;
      return `<div class="csm-card" style="border-color:color-mix(in srgb,var(--ok) 40%,transparent)">
        <div class="csm-ready" style="padding:10px 0 4px"><div class="tick">✓</div><h2>CUSTOM DOMAIN CONNECTED</h2><p class="csm-muted" style="margin:6px 0 14px">${E(d.hostname)} reaches this scorecard over HTTPS. It is now the main link of every ${E(S.client.displayName)} scorecard.</p>
        <div class="csm-url" style="max-width:640px;margin:0 auto"><span>${E(u)}</span></div>
        <div class="csm-row" style="justify-content:center;margin-top:14px">${linkFor ? linkActions(linkFor, { compact: true }) : `<button type="button" class="csm-btn" data-a="copy" data-v="${E(u)}">Copy URL</button>`}<button type="button" class="csm-btn sm" data-a="dom-check" data-v="${E(d.hostname)}">↻ Refresh status</button><button type="button" class="csm-btn sm bad" data-a="dom-remove" data-v="${E(d.hostname)}">Remove domain</button></div></div>
        <div class="csm-small csm-faint" style="text-align:center">Last checked ${E(ago(d.lastCheckedAt))}</div>
      </div>`;
    }
    return `<div class="csm-card csm-col">
      <div class="csm-row csm-between"><div><h2 class="csm-mono" style="font-size:18px">${E(d.hostname)}</h2><div class="csm-small csm-muted">Added ${E(ago(d.createdAt))}${d.lastCheckedAt ? ' · last checked ' + E(ago(d.lastCheckedAt)) : ''}</div></div>
        <div class="csm-row">${domainPill(d.status)}<button type="button" class="csm-btn sm pri" data-a="dom-check" data-v="${E(d.hostname)}">↻ Refresh status</button></div></div>
      ${d.detail ? `<div class="csm-note ${status.tone === 'bad' ? '' : 'info'}">${E(d.detail)}</div>` : `<div class="csm-note info">Follow the 4 steps below. Until the domain is connected, the default link keeps working — nobody has to wait for it.</div>`}
      <div class="csm-gs">
        <div class="csm-g${renderState === 'added' || ['dns_verified', 'https_provisioning'].includes(d.status) ? ' done' : ''}"><div class="n">1</div><div><b class="h">Add this domain to the hosting service (Render)</b>
          ${setup.renderApi ? `<div class="csm-row" style="margin:8px 0"><button type="button" class="csm-btn pri sm" data-a="dom-render" data-v="${E(d.hostname)}">Add to Render automatically</button>${renderState ? `<span class="csm-small ${renderState === 'added' ? 'csm-muted' : ''}" style="color:${renderState === 'error' || renderState === 'missing' ? 'var(--bad)' : ''}">${E(d.render.message || '')}</span>` : ''}</div><div class="csm-small csm-faint">Or by hand:</div>` : ''}
          <ol><li>Open <b>dashboard.render.com</b> and sign in.</li><li>Open the web service of this website${setup.serviceName ? ` (<b>${E(setup.serviceName)}</b>)` : ''}.</li><li>Go to <b>Settings</b> → <b>Custom Domains</b> → <b>+ Add Custom Domain</b>.</li><li>Type <b class="csm-mono">${E(d.hostname)}</b> ${copyBtn(d.hostname, 'domain')} and press <b>Save</b>.</li><li>Render shows the DNS record it expects — it should match step 2.</li></ol>
          <div class="csm-hint" style="margin-top:6px">This counts as one custom domain on your Render plan (Pro includes a set number; check Render → Billing if you are near the limit).</div></div></div>
        <div class="csm-g${d.dns && d.dns.ok ? ' done' : ''}"><div class="n">2</div><div><b class="h">The DNS record to add</b>
          ${tgt ? `<div class="csm-dns" style="margin-top:10px">
            <span class="k">Record type</span><span class="v">CNAME</span>${copyBtn('CNAME', 'record type')}
            <span class="k">Name / Host</span><span class="v">${E(p.sub)}</span>${copyBtn(p.sub, 'name')}
            <span class="k">Target / Value</span><span class="v">${E(tgt)}</span>${copyBtn(tgt, 'target')}
            <span class="k">TTL</span><span class="v">Automatic (or the provider's default)</span><span></span>
          </div>` : `<div class="csm-note" style="margin-top:10px">Use the record Render shows after step 1 (Type CNAME, Name <b class="csm-mono">${E(p.sub)}</b>, Target: your service's <b>…onrender.com</b> address).</div>`}
          <div class="csm-row" style="margin:12px 0 4px"><span class="csm-small csm-muted">Show the steps for:</span><div class="csm-seg">${Object.keys(PROVIDERS).map(k => `<button type="button" class="${prov === k ? 'on' : ''}" data-a="dom-prov" data-h="${E(d.hostname)}" data-v="${k}">${PROVIDERS[k].name}</button>`).join('')}</div></div>
          <ol>${steps.map(s => `<li>${E(s)}</li>`).join('')}</ol>
          <div class="csm-note" style="margin-top:10px">Only ADD this one record. Never delete or change the MX, SPF, DKIM or other email records, the main website's records, or the nameservers.</div></div></div>
        <div class="csm-g"><div class="n">3</div><div><b class="h">Send it to the client's domain administrator</b>
          <span class="csm-muted">A ready message with the record and the safety notes — no passwords needed.</span>
          <div class="csm-row" style="margin-top:10px"><button type="button" class="csm-btn sm pri" data-a="dom-copy-msg" data-v="${E(d.hostname)}">📋 Copy instructions</button><button type="button" class="csm-btn sm wa" data-a="dom-wa-msg" data-v="${E(d.hostname)}">WhatsApp</button><button type="button" class="csm-btn sm" data-a="dom-mail-msg" data-v="${E(d.hostname)}">Email</button></div></div></div>
        <div class="csm-g${d.status === 'connected' ? ' done' : ''}"><div class="n">4</div><div><b class="h">Verify DNS and HTTPS</b>
          <span class="csm-muted">After the record is added press <b>Refresh status</b>. DNS changes can show quickly or take a few hours to reach everywhere — that is normal; there is no fixed time. It turns <b>Connected</b> only when the address really opens this scorecard over HTTPS.</span>
          <div class="csm-row" style="margin-top:10px">${domainPill(d.status)}<button type="button" class="csm-btn sm" data-a="dom-check" data-v="${E(d.hostname)}">↻ Refresh status</button></div>
          ${d.dns && (d.dns.cname.length || d.dns.a.length) ? `<div class="csm-small csm-faint" style="margin-top:8px">DNS answers now: ${E(d.dns.cname.length ? 'CNAME → ' + d.dns.cname.join(', ') : 'A → ' + d.dns.a.join(', '))}</div>` : ''}</div></div>
      </div>
      <details class="csm-more"><summary>Troubleshooting</summary><ul class="csm-muted" style="margin:10px 0 0;padding-left:20px">
        <li><b>“DNS verification pending” for a long time:</b> check the record's Name is only <span class="csm-mono">${E(p.sub)}</span> (many providers add the domain by themselves — <span class="csm-mono">${E(p.sub)}.${E(p.parent)}.${E(p.parent)}</span> is a common mistake).</li>
        <li><b>“Configuration error — points to another server”:</b> an old A or CNAME record with the same name is still there, or Cloudflare's orange cloud is on. Remove the old record for this name only, or set it to “DNS only”.</li>
        <li><b>“HTTPS provisioning”:</b> DNS is fine; the certificate is issued after Render verifies the domain. In Render → Custom Domains press <b>Verify</b> next to the domain, wait, then Refresh status here.</li>
        <li><b>“DNS verified” but not connected:</b> make sure step 1 is done — the domain must be listed in Render → Custom Domains.</li>
        <li>CAA records on the client's domain can block certificates. If they have CAA records, ask them to allow letsencrypt.org and pki.goog.</li>
      </ul></details>
      <div class="csm-row"><button type="button" class="csm-btn sm bad" data-a="dom-remove" data-v="${E(d.hostname)}">Remove domain</button></div>
    </div>`;
  }

  /* ------------------------------ the wizard ------------------------------ */
  const WIZ = ['Client information', 'Brand identity', 'Tournaments & matches', 'Public links', 'Ready to share'];
  function vWizard(){
    const w = S.wiz;
    const steps = `<div class="csm-steps">${WIZ.map((t, i) => `<div class="csm-step${i + 1 === w.step ? ' on' : i + 1 < w.step ? ' done' : ''}"><i>${i + 1 < w.step ? '✓' : i + 1}</i>${t}</div>`).join('')}</div>`;
    let body = '';
    if(w.step === 1) body = vWiz1();
    else if(w.step === 2) body = vBranding(true);
    else if(w.step === 3) body = `<div class="csm-card csm-col" style="margin-bottom:14px"><div class="csm-row csm-between"><h3 style="margin:0">Tournament pages</h3><span class="csm-small csm-muted">${S.tpicked.size} selected</span></div><div class="csm-small csm-muted">A whole tournament — fixtures, results, points table, leaderboards — with every match opening as this client's scorecard.</div>${vTourPicker(w.clientId, true)}</div>${vAssign(true)}`;
    else if(w.step === 4) body = vWiz4();
    else body = vReady();
    const nav = w.step < 5 ? `<div class="csm-row csm-between" style="margin-top:18px;position:sticky;bottom:0;padding:14px 0;background:linear-gradient(transparent,var(--bg) 35%)">
      <button type="button" class="csm-btn" data-a="wiz-back">${w.step === 1 ? 'Cancel' : '‹ Back'}</button>
      <span class="csm-err" id="csm-wiz-err">${E(w.err || '')}</span>
      <button type="button" class="csm-btn pri big" data-a="wiz-next"${S.busy ? ' disabled' : ''}>${S.busy ? 'Saving…' : w.step === 3 ? 'Generate client scorecard ›' : w.step === 4 ? 'Finish ›' : 'Next ›'}</button></div>` : '';
    return `<div class="csm-wrap"><h1>${w.clientId ? E((S.form && (S.form.displayName || S.form.name)) || 'New client') : 'New client'}</h1><div class="csm-sub">Step ${w.step} of 5 — ${WIZ[w.step - 1]}</div>${steps}${body}${nav}</div>`;
  }
  function vWiz1(){
    const f = S.form;
    return `<div class="csm-split" style="grid-template-columns:minmax(0,1.3fr) minmax(0,1fr)"><div class="csm-card csm-form">
      <label class="csm-f full">Organisation / client name <span class="req">*</span><input class="csm-input" data-f="name" maxlength="80" value="${E(f.name)}" placeholder="Fine Grounds Sports Network" autofocus></label>
      <label class="csm-f">Display name <span class="csm-hint">shown on the scorecard</span><input class="csm-input" data-f="displayName" maxlength="80" value="${E(f.displayName)}" placeholder="FGSN Cricket"></label>
      <label class="csm-f">Short name<input class="csm-input" data-f="shortName" maxlength="20" value="${E(f.shortName)}" placeholder="FGSN"></label>
      <div class="full">${vPic('logo')}</div>
      <label class="csm-f">Website <span class="csm-hint">optional</span><input class="csm-input" data-f="website" maxlength="300" value="${E(f.website)}" placeholder="https://fgsn.com"></label>
      <label class="csm-f">Contact <span class="csm-hint">optional</span><input class="csm-input" data-f="contact" maxlength="120" value="${E(f.contact)}" placeholder="+91 … / info@…"></label>
      <label class="csm-f full">Description <span class="csm-hint">optional, for you</span><textarea class="csm-input" data-f="description" maxlength="300" placeholder="Club cricket in …">${E(f.description)}</textarea></label>
    </div>
    <div class="csm-card"><h3>What happens next</h3><ol class="csm-muted" style="margin:0;padding-left:18px;line-height:1.8"><li>Pick colours and the look — with a live preview.</li><li>Choose the matches for this client.</li><li>Get a working branded link at once.</li><li>Optionally connect the client's own domain later.</li></ol></div></div>`;
  }
  function vAssign(inWizard){
    const list = S.matches;
    const m = matchNow();
    const cid = inWizard ? S.wiz.clientId : S.client && S.client.clientId;
    const picked = S.picked || (S.picked = new Set());
    const q = (S.mq || '').toLowerCase();
    if(!list) return `<div class="csm-card csm-empty">Loading your matches…</div>`;
    const panelId = m.matchId;
    const panelInList = panelId && list.some(x => x.matchId === panelId);
    const items = list.filter(x => !q || [x.teamA, x.teamB, x.tournament, x.title, x.venue, x.date].join(' ').toLowerCase().includes(q));
    const tours = [...new Set(list.map(x => x.tournament || 'Single matches'))];
    const tf = S.mtour || '';
    const shown = items.filter(x => !tf || (x.tournament || 'Single matches') === tf);
    const row = (x) => {
      const mine = x.link && x.link.clientId === cid;
      const other = x.link && !mine;
      const s = MATCH_STATUS[x.status] || MATCH_STATUS.upcoming;
      return `<label class="csm-mi${mine ? ' dis' : ''}"><input type="checkbox" data-pick="${E(x.matchId)}"${mine || picked.has(x.matchId) ? ' checked' : ''}${mine ? ' disabled' : ''}>
        <div style="flex:1;min-width:0"><b>${E(x.teamA)} <span class="csm-faint">vs</span> ${E(x.teamB)}</b><div class="csm-small csm-muted">${E([x.tournament || 'Single match', dateText(x.date), x.venue].filter(Boolean).join(' · '))}</div></div>
        <span class="csm-pill t-${s[1]}"><i></i>${s[0]}</span>${mine ? '<span class="csm-pill t-ok">Assigned</span>' : other ? `<span class="csm-pill t-warn" title="This match belongs to another client">With ${E(x.link.clientName)}</span>` : ''}</label>`;
    };
    return `<div class="csm-card csm-col">
      <div class="csm-row csm-between"><h3 style="margin:0">Choose matches</h3><span class="csm-small csm-muted" id="csm-pick-count">${picked.size} selected</span></div>
      ${panelId || m.s.teamA ? `<label class="csm-mi" style="border:1px solid var(--acc);border-radius:14px;background:color-mix(in srgb,var(--acc) 8%,transparent)"><input type="checkbox" data-pick="__panel__"${picked.has('__panel__') ? ' checked' : ''}><div style="flex:1"><b>On the panel now: ${E(m.label)}</b><div class="csm-small csm-muted">${E(m.tournament || 'Single match')} — the match open on this panel${panelInList ? '' : ' (not on the website yet — it is linked now and shows up when it starts)'}</div></div></label>` : ''}
      <div class="csm-row"><input class="csm-input" type="search" style="flex:1;min-width:200px" placeholder="Search team, tournament, venue, date" data-f="mq" value="${E(S.mq || '')}">
        <select class="csm-input" style="width:auto" data-f="mtour"><option value="">All tournaments</option>${tours.map(t => `<option${t === tf ? ' selected' : ''}>${E(t)}</option>`).join('')}</select>
        <button type="button" class="csm-btn sm" data-a="matches-reload">↻</button></div>
      <div class="csm-mlist" id="csm-mlist">${shown.length ? shown.map(row).join('') : '<div class="csm-empty">No match found.</div>'}</div>
      <label class="csm-row csm-small csm-muted" style="cursor:pointer"><input type="checkbox" data-f="move"${S.moveOther ? ' checked' : ''} style="accent-color:var(--acc)"> Move picked matches that belong to another client here (their old links stop working)</label>
      ${inWizard ? '<div class="csm-hint">You can skip this and add matches later.</div>' : `<div class="csm-row"><button type="button" class="csm-btn pri" data-a="assign-save">Assign ${picked.size || ''} match${picked.size === 1 ? '' : 'es'}</button><button type="button" class="csm-btn" data-a="modal-close">Cancel</button><span class="csm-err" id="csm-assign-err"></span></div>`}
    </div>`;
  }
  function vWiz4(){
    const links = S.wiz.links || [], tours = S.wiz.tours || [];
    if(!links.length && !tours.length) return `<div class="csm-card csm-empty"><div class="ic">🔗</div><h2>Nothing picked</h2><p class="csm-muted">The client is saved. Add a tournament or a match any time from its profile — the link is made at once.</p></div>`;
    return `<div class="csm-card csm-col"><div class="csm-note okk">✓ ${tours.length ? `${tours.length} tournament page${tours.length === 1 ? '' : 's'}` : ''}${tours.length && links.length ? ' and ' : ''}${links.length ? `${links.length} match link${links.length === 1 ? '' : 's'}` : ''} generated — they work right now, on any phone, without a domain.</div>
      ${tours.map(t => `<div><div class="csm-small csm-muted" style="margin-bottom:6px">🏆 ${E(t.name)} — tournament page</div><div class="csm-row" style="flex-wrap:nowrap"><div class="csm-url" style="flex:1"><span>${E(tUrl(t))}</span></div><button type="button" class="csm-btn sm pri" data-a="t-copy" data-t="${E(t.code)}">Copy</button></div></div>`).join('')}
      ${links.map(l => `<div><div class="csm-small csm-muted" style="margin-bottom:6px">${E(l.match && l.match.found ? `${l.match.teamA} vs ${l.match.teamB}` : l.label)}</div><div class="csm-row" style="flex-wrap:nowrap"><div class="csm-url" style="flex:1"><span>${E(shareUrl(l))}</span></div><button type="button" class="csm-btn sm pri" data-a="link-copy" data-code="${E(l.code)}">Copy</button></div></div>`).join('')}
      <div class="csm-hint">The addresses are made for you. After a custom domain is connected, the client's own address is used instead — the same links keep working.</div></div>`;
  }
  function vReady(){
    const w = S.wiz || {};
    const l = S.ready || (w.links || [])[0];
    const tt = S.treadyT || (w.tours || [])[0];
    const c = (l && l.client) || S.client || clientById(w.clientId) || {};
    return `<div class="csm-split" style="grid-template-columns:minmax(0,1fr) minmax(0,1.1fr)">
      <div class="csm-card csm-ready">
        <div class="tick">✓</div><h2>YOUR CLIENT SCORECARD IS READY</h2>
        <div class="csm-row" style="justify-content:center;margin:16px 0">${avatar(c, 'lg')}<div style="text-align:left"><b style="font-size:17px">${E(c.displayName || c.name || '')}</b><div class="csm-muted">${E(l && l.match && l.match.found ? `${l.match.teamA} vs ${l.match.teamB}` : (l ? l.label : 'No match yet'))}</div></div></div>
        ${tt ? `<div class="csm-small csm-muted" style="margin:4px 0 6px">🏆 ${E(tt.name)} — tournament page</div><div class="csm-url"><span>${E(tUrl(tt))}</span></div>
          <div class="csm-row" style="justify-content:center;margin:12px 0 18px"><button type="button" class="csm-btn pri" data-a="t-copy" data-t="${E(tt.code)}">📋 Copy tournament link</button><button type="button" class="csm-btn wa" data-a="t-wa" data-t="${E(tt.code)}">WhatsApp</button><button type="button" class="csm-btn" data-a="t-qr" data-t="${E(tt.code)}">QR code</button><button type="button" class="csm-btn" data-a="t-preview" data-t="${E(tt.code)}">👁 Preview</button></div>` : ''}
        ${l ? `${tt ? '<div class="csm-small csm-muted" style="margin:4px 0 6px">Match scorecard</div>' : ''}<div class="csm-url"><span>${E(shareUrl(l))}</span></div>
          <div class="csm-row" style="justify-content:center;margin-top:14px"><button type="button" class="csm-btn pri" data-a="link-copy" data-code="${E(l.code)}">📋 Copy link</button><button type="button" class="csm-btn wa" data-a="link-wa" data-code="${E(l.code)}">WhatsApp</button><button type="button" class="csm-btn" data-a="link-qr" data-code="${E(l.code)}">Download QR code</button><button type="button" class="csm-btn" data-a="link-preview" data-code="${E(l.code)}">👁 Preview</button><button type="button" class="csm-btn" data-a="link-share" data-code="${E(l.code)}">Share</button></div>` : ''}
        <div class="csm-row" style="justify-content:center;margin-top:18px"><button type="button" class="csm-btn" data-a="open-client" data-id="${E(c.clientId || w.clientId || '')}" data-tab="domain">🌐 Manage custom domain</button><button type="button" class="csm-btn ghost" data-a="open-client" data-id="${E(c.clientId || w.clientId || '')}">Open client</button></div>
      </div>
      <div class="csm-col"><h3 style="margin:0">${tt ? 'Tournament page preview' : 'Scorecard preview'}</h3>${tt ? frameHtml(absolute(tt.urls.path), 'ready') : l ? frameHtml(absolute(l.urls.path), 'ready') : '<div class="csm-card csm-empty">Add a tournament or a match to see it here.</div>'}</div>
    </div>`;
  }

  /* ------------------------------ tournament pages ------------------------------ */
  const T_STATUS = { live: ['Live', 'live'], ongoing: ['Ongoing', 'ok'], completed: ['Completed', 'mute'], upcoming: ['Upcoming', 'info'] };
  const tUrl = (t) => t && t.urls ? (t.urls.primary || absolute(t.urls.path)) : '';
  const findT = (code) => (S.clientTournaments || []).find(t => t.code === code) || ((S.wiz && S.wiz.tours) || []).find(t => t.code === code) || (S.treadyT && S.treadyT.code === code ? S.treadyT : null);
  // a tournament page shaped like a link, for the QR / share helpers
  const tAsLink = (t) => ({ code: t.code, urls: { primary: t.urls.primary, path: t.urls.path }, client: S.client || clientById(t.clientId) || {} });
  function shareTextT(t){
    const c = S.client || clientById(t.clientId) || {};
    const lines = [`🏏 *${t.name}*`];
    if(t.stats && t.stats.live) lines.push(`🔴 ${t.stats.live} match${t.stats.live === 1 ? '' : 'es'} live now`);
    lines.push('Follow fixtures, live scores, match results, points table, teams, player statistics and available highlights.', '', 'View tournament:', tUrl(t));
    if(c.displayName && c.displayName !== t.name) lines.push('', `— ${c.displayName}`);
    return lines.join('\n');
  }
  function vClientOverview(){
    const T = S.clientTournaments || [], L = S.clientLinks || [];
    const sum = (k) => T.reduce((n, t) => n + ((t.stats && t.stats[k]) || 0), 0);
    const inT = new Set(T.map(t => t.leagueKey));
    const loose = L.filter(l => !(l.match && l.match.leagueKey && inT.has(l.match.leagueKey)));
    const liveL = loose.filter(l => l.match && (l.match.status === 'live' || l.match.status === 'in_progress')).length;
    const doneL = loose.filter(l => l.match && l.match.status === 'completed').length;
    const d = bestDomain(S.clientDomains);
    const stat = (n, label) => `<div class="csm-stat"><span>${E(label)}</span><b>${n}</b></div>`;
    return `<div class="csm-ostats">
      ${stat(T.length, 'Tournaments')}${stat(T.filter(t => t.published).length, 'Published pages')}${stat(sum('matches') + sum('upcoming') + loose.length, 'Total matches')}
      ${stat(sum('live') + liveL, 'Live matches')}${stat(sum('completed') + doneL, 'Completed')}
      <div class="csm-stat"><span>Custom domain</span><div style="margin-top:8px">${d ? domainPill(d.status) : domainPill('none')}</div></div>
    </div>`;
  }
  function tCard(t){
    const c = S.client || {};
    const st = T_STATUS[t.status] || T_STATUS.upcoming;
    const logo = t.images.logo || c.logoUrl;
    return `<div class="csm-tcard" style="--tc:${E((t.overrides.colors && t.overrides.colors.primary) || (c.colors && c.colors.primary) || '#0a84ff')}">
      <div class="csm-tcover">${t.images.cover ? `<img src="${E(t.images.cover)}" alt="" loading="lazy">` : ''}<span class="csm-pill t-${st[1]}"><i></i>${st[0]}</span>
        <span class="csm-pill csm-pub ${t.published ? 't-ok' : 't-bad'}" style="background:rgba(255,255,255,.92)"><i></i>${t.published ? 'Published' : 'Hidden'}</span></div>
      <div class="csm-tbody">
        <div class="csm-row" style="flex-wrap:nowrap;align-items:flex-start">${logo ? `<img class="csm-tlogo" src="${E(logo)}" alt="">` : ''}<div style="min-width:0;flex:1"><div class="csm-name" style="white-space:normal">${E(t.name)}</div>
          <div class="csm-small csm-muted">${E([t.name !== t.originalName ? `AllSportsLive name: ${t.originalName}` : '', t.season].filter(Boolean).join(' · ') || 'Existing AllSportsLive tournament')}</div></div></div>
        <div class="csm-kv"><div><b>${(t.stats && t.stats.matches) || 0}</b><span>Played</span></div><div><b>${(t.stats && t.stats.live) || 0}</b><span>Live</span></div><div><b>${(t.stats && t.stats.upcoming) || 0}</b><span>Upcoming</span></div></div>
        <div class="csm-url"><span>${E(tUrl(t))}</span></div>
        <div class="csm-row">
          <button type="button" class="csm-btn sm pri" data-a="t-copy" data-t="${E(t.code)}"${t.published ? '' : ' disabled'}>Copy link</button>
          <button type="button" class="csm-btn sm wa" data-a="t-wa" data-t="${E(t.code)}"${t.published ? '' : ' disabled'}>WhatsApp</button>
          <button type="button" class="csm-btn sm" data-a="t-preview" data-t="${E(t.code)}"${t.published ? '' : ' disabled'}>👁 Preview</button>
          <button type="button" class="csm-btn sm" data-a="t-open" data-t="${E(t.code)}"${t.published ? '' : ' disabled'}>Open ↗</button>
          <button type="button" class="csm-btn sm" data-a="t-share" data-t="${E(t.code)}"${t.published ? '' : ' disabled'}>Share</button>
          <button type="button" class="csm-btn sm" data-a="t-qr" data-t="${E(t.code)}"${t.published ? '' : ' disabled'}>QR code</button>
        </div>
        <div class="csm-row">
          <button type="button" class="csm-btn sm" data-a="t-edit" data-t="${E(t.code)}">🎨 Edit branding</button>
          <button type="button" class="csm-btn sm" data-a="t-matches" data-t="${E(t.code)}">Matches shown</button>
          <button type="button" class="csm-btn sm" data-a="t-publish" data-t="${E(t.code)}">${t.published ? '⏸ Hide page' : '▶ Publish page'}</button>
          <button type="button" class="csm-btn sm bad" data-a="t-remove" data-t="${E(t.code)}">Remove</button>
        </div>
      </div>
    </div>`;
  }
  function vTournaments(){
    const T = S.clientTournaments || [];
    const hub = T[0] && T[0].urls ? (T[0].urls.hubPrimary || absolute(T[0].urls.hubPath)) : '';
    if(!T.length) return `<div class="csm-card csm-empty"><div class="ic">🏆</div><h2>No tournament page yet</h2><p class="csm-muted" style="max-width:520px;margin:8px auto 16px">Pick one of your existing tournaments. The client gets a full tournament page — fixtures, live scores, results, points table, leaderboards — in their branding, and every match opens as their scorecard. Nothing is copied: it is the same tournament.</p><button type="button" class="csm-btn pri big" data-a="t-add-open">＋ ADD TOURNAMENT</button></div>`;
    return `<div class="csm-row csm-between" style="margin-bottom:12px"><div class="csm-small csm-muted">All of ${E(S.client.displayName)}'s published tournaments: <a href="${E(hub)}" target="_blank" rel="noopener" style="color:var(--acc)">${E(hub)}</a></div>
      <button type="button" class="csm-btn pri" data-a="t-add-open">＋ ADD TOURNAMENT</button></div>
      <div class="csm-tgrid">${T.map(tCard).join('')}</div>
      <p class="csm-hint" style="margin-top:12px">Hide / Remove only change this client's page — the tournament, its matches, scores and clips are never changed here. Fix scores as always (panel / Edit Scorecard): the tournament page shows the fix by itself.</p>`;
  }
  async function loadTournaments(force){
    if(S.tournaments && !force) return;
    try { S.tournaments = (await api('GET', '/api/client-scorecards/tournaments')).tournaments || []; }
    catch(e){ S.tournaments = []; toastMsg(e.message, 'bad'); }
  }
  function tourRow(x, cid, multi){
    const mine = x.page && x.page.clientId === cid;
    const other = x.page && !mine;
    const st = T_STATUS[x.status] || T_STATUS.upcoming;
    const checked = multi ? S.tpicked.has(x.leagueKey) : S.tpick === x.leagueKey;
    return `<label class="csm-mi${mine ? ' dis' : ''}"><input type="${multi ? 'checkbox' : 'radio'}" name="csm-tpick" data-tpick="${E(x.leagueKey)}"${mine || checked ? ' checked' : ''}${mine ? ' disabled' : ''}>
      <div style="flex:1;min-width:0"><b>${E(x.name)}</b><div class="csm-small csm-muted">${E([x.season, `${x.stats.matches} played`, x.stats.upcoming ? `${x.stats.upcoming} upcoming` : ''].filter(Boolean).join(' · '))}</div></div>
      <span class="csm-pill t-${st[1]}"><i></i>${st[0]}</span>${mine ? '<span class="csm-pill t-ok">Added</span>' : other ? `<span class="csm-pill t-warn">With ${E(x.page.clientName)}</span>` : ''}</label>`;
  }
  function vTourPicker(cid, multi){
    const list = S.tournaments;
    if(!list) return `<div class="csm-empty">Loading your tournaments…</div>`;
    const q = (S.tq || '').toLowerCase();
    const shown = list.filter(x => !q || [x.name, x.season].join(' ').toLowerCase().includes(q));
    return `<div class="csm-row"><input class="csm-input" type="search" style="flex:1;min-width:200px" placeholder="Search tournaments" data-f="tq" value="${E(S.tq || '')}"><button type="button" class="csm-btn sm" data-a="t-reload">↻</button></div>
      <div class="csm-mlist" id="csm-tlist" style="margin-top:10px">${shown.length ? shown.map(x => tourRow(x, cid, multi)).join('') : '<div class="csm-empty">No tournament found. Tournaments are made on the panel (Create Tournament) — they show here at once.</div>'}</div>`;
  }
  async function tAddModal(){
    S.modal = 't-add'; S.tpick = null; S.tq = '';
    modal(`<div class="csm-row csm-between" style="margin-bottom:12px"><div><h2>Add a tournament to ${E(S.client.displayName)}</h2><div class="csm-small csm-muted">Pick an existing tournament — its page is made at once, no copy of anything.</div></div><button type="button" class="csm-btn icon ghost" data-a="modal-close" aria-label="Close">✕</button></div>
      <div id="csm-tadd-box">${vTourPicker(S.client.clientId, false)}</div>
      <div class="csm-row" style="margin-top:14px"><button type="button" class="csm-btn pri big" data-a="t-generate">🏆 GENERATE TOURNAMENT PAGE</button><button type="button" class="csm-btn" data-a="modal-close">Cancel</button><span class="csm-err" id="csm-tadd-err"></span></div>`, true);
    await loadTournaments(true);
    const box = $('csm-tadd-box'); if(box) box.innerHTML = vTourPicker(S.client.clientId, false);
  }
  function redrawTourList(){
    const box = $('csm-tadd-box');
    if(box){ box.innerHTML = vTourPicker(S.client.clientId, false); return; }
    if(S.view === 'wizard' && S.wiz && S.wiz.step === 3){ const y = $('csm-main').scrollTop; render(); $('csm-main').scrollTop = y; }
  }
  // make a client's page for one tournament — asking first before moving anything
  async function generateTournament(clientId, leagueKey){
    const body = { leagueKey };
    for(let i = 0; i < 3; i++){
      try { return await api('POST', `/api/clients/${encodeURIComponent(clientId)}/tournaments`, body); }
      catch(e){
        if(e.code === 'OTHER_CLIENT'){
          if(!(await confirmBox('Move this tournament?', `Its page belongs to ${e.data.clientName}. Moving it here makes a new link; the old tournament link stops working.`, 'Move it here'))) throw Object.assign(new Error('Not moved'), { quiet: true });
          closeModal(); body.move = true; continue;
        }
        if(e.code === 'MATCH_CONFLICTS'){
          const list = (e.data.conflicts || []).slice(0, 6).map(c => `${c.label || c.matchId} (${c.clientName})`).join(', ');
          if(!(await confirmBox(`${e.data.conflicts.length} of its matches belong to another client`, `${list}. A match shows one client's branding only, so they move here with the tournament — their old links stop working.`, 'Move them here'))) throw Object.assign(new Error('Not moved'), { quiet: true });
          closeModal(); body.move = true; continue;
        }
        throw e;
      }
    }
    throw new Error('Could not make the tournament page');
  }
  function tReadyModal(t){
    S.modal = 't-ready'; S.treadyT = t;
    const c = S.client || clientById(t.clientId) || {};
    modal(`<div class="csm-ready"><div class="tick">✓</div><h2>YOUR TOURNAMENT PAGE IS READY</h2>
      <div class="csm-row" style="justify-content:center;margin:14px 0">${avatar(c, 'lg')}<div style="text-align:left"><b style="font-size:17px">${E(t.name)}</b><div class="csm-muted">${E(c.displayName || '')} · fixtures, live scores, results, points table, leaderboards</div></div></div>
      <div class="csm-url"><span>${E(tUrl(t))}</span></div>
      <div class="csm-row" style="justify-content:center;margin-top:14px"><button type="button" class="csm-btn pri" data-a="t-copy" data-t="${E(t.code)}">📋 Copy link</button><button type="button" class="csm-btn wa" data-a="t-wa" data-t="${E(t.code)}">WhatsApp</button><button type="button" class="csm-btn" data-a="t-qr" data-t="${E(t.code)}">QR code</button><button type="button" class="csm-btn" data-a="t-preview" data-t="${E(t.code)}">👁 Preview</button><button type="button" class="csm-btn" data-a="t-edit" data-t="${E(t.code)}">🎨 Edit branding</button></div>
      <p class="csm-hint" style="margin-top:14px">Every match of the tournament opens from this page as ${E(c.displayName || 'the client')}'s scorecard — new fixtures appear by themselves.${t.urls.primary ? '' : ' Once a custom domain is connected, this page moves to it by itself.'}</p>
      <button type="button" class="csm-btn ghost" style="margin-top:6px" data-a="modal-close">Done</button></div>`);
  }
  async function tMatchesModal(t){
    S.modal = 't-matches'; S.tmCode = t.code;
    modal(`<div class="csm-row csm-between" style="margin-bottom:12px"><div><h2>Matches shown — ${E(t.name)}</h2><div class="csm-small csm-muted">Untick a match to hide it from ${E((S.client || {}).displayName || 'the client')}'s page. Its score, the points table and the AllSportsLive page do not change.</div></div><button type="button" class="csm-btn icon ghost" data-a="modal-close" aria-label="Close">✕</button></div>
      <div class="csm-mlist" id="csm-tm-list"><div class="csm-empty">Loading…</div></div>
      <div class="csm-row" style="margin-top:14px"><button type="button" class="csm-btn pri" data-a="t-matches-save">Save</button><button type="button" class="csm-btn" data-a="modal-close">Cancel</button></div>`, true);
    try {
      const d = await api('GET', `/api/client-tournaments/${t.code}/matches`);
      const box = $('csm-tm-list');
      if(box) box.innerHTML = (d.matches || []).map(x => {
        const st = MATCH_STATUS[x.status] || MATCH_STATUS.upcoming;
        return `<label class="csm-mi"><input type="checkbox" data-tshow="${E(x.matchId)}"${x.hidden ? '' : ' checked'}><div style="flex:1;min-width:0"><b>${E(x.teamA || 'Team A')} <span class="csm-faint">vs</span> ${E(x.teamB || 'Team B')}</b><div class="csm-small csm-muted">${E([x.matchNo ? 'Match ' + x.matchNo : '', dateText(x.date), x.venue].filter(Boolean).join(' · '))}</div></div><span class="csm-pill t-${st[1]}"><i></i>${st[0]}</span></label>`;
      }).join('') || '<div class="csm-empty">This tournament has no matches yet.</div>';
    } catch(e){ const box = $('csm-tm-list'); if(box) box.innerHTML = `<div class="csm-err">${E(e.message)}</div>`; }
  }
  function tPreviewModal(t){
    S.modal = 'preview';
    modal(`<div class="csm-row csm-between"><div><h2>Preview — ${E(t.name)}</h2><div class="csm-small csm-muted">The real tournament page, as the audience sees it</div></div>
      <div class="csm-row">${seg2()}<button type="button" class="csm-btn icon ghost" data-a="modal-close" aria-label="Close">✕</button></div></div>
      <div class="csm-split" style="margin-top:14px;grid-template-columns:minmax(0,2.4fr) minmax(240px,1fr)">
        <div>${frameHtml(absolute(t.urls.path), 'pvm')}</div>
        <div class="csm-col"><div class="csm-card"><h3>Checks</h3><div class="csm-checks" id="csm-checks"><div class="w">Checking…</div></div></div>
          <div class="csm-card"><h3>Address</h3><div class="csm-url"><span>${E(tUrl(t))}</span></div>
          <div class="csm-row" style="margin-top:10px"><button type="button" class="csm-btn sm pri" data-a="t-copy" data-t="${E(t.code)}">Copy</button><button type="button" class="csm-btn sm" data-a="t-open" data-t="${E(t.code)}">Open ↗</button><button type="button" class="csm-btn sm" data-a="t-qr" data-t="${E(t.code)}">QR</button></div></div></div>
      </div>`, true);
    tRunChecks(t);
  }
  async function tRunChecks(t){
    const out = [];
    const put = () => { const box = $('csm-checks'); if(box) box.innerHTML = out.map(([ok, txt]) => `<div class="${ok === null ? 'w' : ok ? 'y' : 'n'}"><span>${ok === null ? '•' : ok ? '✓' : '✕'}</span><span>${E(txt)}</span></div>`).join(''); };
    const c = S.client || {};
    try {
      const r = await fetch(t.urls.path, { cache: 'no-store' });
      const html = await r.text();
      out.push([r.ok, r.ok ? 'The page opens (no login needed)' : `The page does not open (${r.status})`]);
      out.push([html.includes(`"code":"${t.code}"`), 'The address leads to this client\'s tournament page']);
      out.push([html.includes(`</span>${E(c.displayName || '')}</span>`), `“${c.displayName}” is the name on the page`]);
      out.push([!/All Sports Live|AllSportsLive/.test(html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<!--[\s\S]*?-->/g, '')), 'No AllSportsLive name on the page']);
      put();
      const d = await (await fetch(`/api/public/client-tournament/${t.code}`, { cache: 'no-store' })).json().catch(() => null);
      const okd = d && d.success;
      out.push([okd, okd ? `Tournament data loads: ${d.displayName}` : 'The tournament data did not load']);
      if(okd){
        const played = (d.matches || []).filter(m => m.upcoming !== true).length, up = (d.matches || []).length - played;
        out.push([true, `${played} match${played === 1 ? '' : 'es'} on the page${up ? ` · ${up} upcoming` : ''} — each opens as ${c.displayName}'s scorecard`]);
        out.push([(d.pointsTable || []).length ? true : null, (d.pointsTable || []).length ? `Points table: ${(d.pointsTable || []).length} teams (the same table as the AllSportsLive page)` : 'No points table yet']);
        const lb = d.leaderboards || {};
        out.push([(lb.topRuns || []).length ? true : null, (lb.topRuns || []).length ? `Leaderboards: ${(lb.topRuns || []).length} batters, ${(lb.topWickets || []).length} bowlers` : 'No leaderboard yet']);
      }
    } catch(e){ out.push([false, 'Could not check — ' + e.message]); }
    put();
  }

  /* -------- the tournament's own look (on top of the client's) -------- */
  function tformFrom(t){
    const o = t.overrides || {};
    return { code: t.code, slug: t.slug, originalName: t.originalName, displayName: o.displayName || '', description: o.description || '', headerText: o.headerText || '', footerText: o.footerText || '',
      ownColors: !!(o.colors && o.colors.primary), colors: Object.assign({ primary: (S.client.colors || {}).primary || '#0a84ff', secondary: (S.client.colors || {}).secondary || '#0b1220', accent: (S.client.colors || {}).accent || '' }, o.colors || {}),
      images: Object.assign({}, t.images || {}) };
  }
  const tPicOf = (k) => S.tpics[k] !== undefined ? (S.tpics[k] || '') : (S.tform.images[k] || '');
  const T_PIC_TEXT = {
    logo: ['Tournament logo', 'Shown in the tournament\'s hero (the client logo stays in the brand bar).'],
    cover: ['Cover / hero picture', 'The big picture behind the tournament name; also the card on the client\'s tournaments page and the WhatsApp preview.'],
    sponsor: ['Sponsor logo', 'This tournament\'s sponsor — instead of the client\'s own sponsor.'],
    sponsorBanner: ['Sponsor banner', 'A wide sponsor picture under the hero, shown whole.']
  };
  function tPic(kind){
    const cur = tPicOf(kind), [label, hint] = T_PIC_TEXT[kind];
    const wide = kind === 'cover' || kind === 'sponsorBanner';
    return `<label class="csm-f">${label}<div class="csm-pic">${cur ? `<img class="${wide ? 'wide' : ''}" src="${E(cur)}" alt="">` : '<span class="none">none</span>'}
      <div style="flex:1;min-width:0"><div class="csm-row"><button type="button" class="csm-btn sm" data-a="tpick-img" data-v="${kind}">${cur ? 'Replace' : 'Upload'}</button>${cur ? `<button type="button" class="csm-btn sm ghost" data-a="tunpick-img" data-v="${kind}">Remove</button>` : ''}</div>
      <div class="csm-hint" style="margin-top:6px">${hint}</div></div><input type="file" accept="image/png,image/jpeg,image/webp" data-tpic="${kind}"></div></label>`;
  }
  function redrawTPic(kind){
    const inp = root.querySelector(`input[data-tpic="${kind}"]`);
    const lab = inp && inp.closest('label.csm-f');
    if(lab) lab.outerHTML = tPic(kind); else keepScrollRender();
  }
  function tColor(k, label){
    const v = S.tform.colors[k] || '';
    return `<label class="csm-f">${label}<div class="csm-color"><input type="color" data-tf="colors.${k}" value="${E(HEX.test(v) ? v : '#f59e0b')}"${S.tform.ownColors ? '' : ' disabled'}><input type="text" data-tf="colors.${k}" value="${E(v)}" maxlength="7"${S.tform.ownColors ? '' : ' disabled'}></div></label>`;
  }
  function vTournamentEditor(){
    const f = S.tform, c = S.client;
    const t = findT(f.code) || {};
    return `<div class="csm-wrap">
      <button type="button" class="csm-btn ghost sm" data-a="t-back">‹ ${E(c.displayName)} · Tournament Pages</button>
      <div class="csm-row csm-between" style="margin-top:14px"><div><h1 style="font-size:26px">${E(f.displayName || f.originalName)}</h1><div class="csm-muted">Tournament page branding · on top of ${E(c.displayName)}'s branding · the AllSportsLive tournament is not changed</div></div>
        <div class="csm-row"><button type="button" class="csm-btn" data-a="t-preview" data-t="${E(f.code)}">👁 Preview</button><button type="button" class="csm-btn" data-a="t-copy" data-t="${E(f.code)}">Copy link</button></div></div>
      <div class="csm-split" style="margin-top:18px">
        <div class="csm-col">
          <div class="csm-card csm-form"><h3 class="full" style="margin:0">Tournament</h3>
            <label class="csm-f full">Tournament display name<input class="csm-input" data-tf="displayName" maxlength="120" value="${E(f.displayName)}" placeholder="${E(f.originalName)}"></label>
            <label class="csm-f full">Description <span class="csm-hint">optional — shown in the tournament's information card</span><textarea class="csm-input" data-tf="description" maxlength="1200" placeholder="About the tournament…">${E(f.description)}</textarea></label>
            <label class="csm-f">Header line <span class="csm-hint">optional</span><input class="csm-input" data-tf="headerText" maxlength="200" value="${E(f.headerText)}" placeholder="Presented by …"></label>
            <label class="csm-f">Footer text <span class="csm-hint">optional</span><input class="csm-input" data-tf="footerText" maxlength="200" value="${E(f.footerText)}" placeholder="© 2027 …"></label>
            <label class="csm-f full">Page name <span class="csm-hint">in the address: …/tournament/<b>${E(f.slug)}</b> — old links keep working</span><input class="csm-input" data-tf="slug" maxlength="42" value="${E(f.slug)}"></label>
          </div>
          <div class="csm-card csm-col"><h3 style="margin:0">Colours</h3>
            <label class="csm-row" style="cursor:pointer;flex-wrap:nowrap"><input type="checkbox" data-tf-own${f.ownColors ? ' checked' : ''} style="width:18px;height:18px;accent-color:var(--acc)"> <span><b>Own colours for this tournament</b><br><span class="csm-small csm-muted">Off: ${E(c.displayName)}'s colours.</span></span></label>
            <div class="csm-colors">${tColor('primary', 'Primary')}${tColor('secondary', 'Secondary')}${tColor('accent', 'Accent')}</div>
          </div>
          <div class="csm-card csm-col"><h3 style="margin:0">Pictures</h3>${tPic('logo')}${tPic('cover')}${tPic('sponsor')}${tPic('sponsorBanner')}</div>
          <div class="csm-row" style="position:sticky;bottom:0;padding:12px 0;background:linear-gradient(transparent,var(--bg) 30%)"><button type="button" class="csm-btn pri big" data-a="t-save">💾 Save tournament branding</button><button type="button" class="csm-btn" data-a="t-undo">Undo changes</button><span class="csm-err" id="csm-t-err"></span></div>
        </div>
        <div class="csm-sticky csm-col">
          <div class="csm-row csm-between"><h3 style="margin:0">Live preview</h3>${seg2()}</div>
          <div id="csm-tpv-box">${S.tpreview ? frameHtml(S.tpreview, 'tpv') : `<div class="csm-frame" style="height:420px"><div class="csm-loading">Loading the real tournament page…</div></div>`}</div>
          <div class="csm-hint">The real tournament page — ${E(t.published === false ? 'hidden from the public right now' : 'as the audience sees it')}. Changes show here as you type; nothing is public until you save.</div>
        </div>
      </div>
    </div>`;
  }
  function brandForTPreview(){
    const f = S.tform, c = S.client;
    const P = f.ownColors && HEX.test(f.colors.primary) ? f.colors.primary : ((c.colors && c.colors.primary) || '#0a84ff');
    const sec = f.ownColors && HEX.test(f.colors.secondary) ? f.colors.secondary : ((c.colors && c.colors.secondary) || '#0b1220');
    const acc = f.ownColors && HEX.test(f.colors.accent || '') ? f.colors.accent : ((c.colors && c.colors.accent) || '');
    return { name: c.displayName || c.name, fullName: c.name, shortName: c.shortName, tournament: f.displayName || f.originalName,
      primary: P, ink: ink(P), secondary: sec, accent: acc, background: c.style.background, header: c.style.header, logoPosition: c.style.logoPosition,
      logo: c.logoUrl, sponsor: tPicOf('sponsor') || c.sponsorUrl, banner: tPicOf('sponsorBanner'), headerText: f.headerText || c.headerText, footerText: f.footerText || c.footerText,
      contact: c.contact, website: c.website, tLogo: tPicOf('logo'), cover: tPicOf('cover'), description: f.description };
  }
  const pushTPreview = debounce(() => {
    const fr = $('csm-tpv');
    if(fr && fr.contentWindow && S.tform) try { fr.contentWindow.postMessage({ type: 'asl-cs-brand', brand: brandForTPreview() }, location.origin); } catch(e){}
  }, 90);
  async function ensureTPreview(code){
    if(S.tpreviewFor === code && S.tpreview) return;
    S.tpreviewFor = code;
    try { S.tpreview = (await api('POST', '/api/client-scorecards/tournament-preview', { code })).url; } catch(e){ S.tpreview = null; }
    const box = $('csm-tpv-box');
    if(box && S.tpreview){ box.innerHTML = frameHtml(S.tpreview, 'tpv'); afterRender(); }
  }
  async function openTournamentEditor(code){
    const t = findT(code); if(!t) return;
    closeModal();
    S.view = 'tournament'; S.tcode = code; S.tform = tformFrom(t); S.tpics = {}; S.tpreview = null; S.tpreviewFor = null;
    render(); $('csm-main').scrollTop = 0;
  }
  function tBody(){
    const f = S.tform, body = { overrides: { displayName: f.displayName, description: f.description, headerText: f.headerText, footerText: f.footerText, colors: f.ownColors ? { primary: f.colors.primary, secondary: f.colors.secondary, accent: f.colors.accent } : {} } };
    if(f.slug && f.slug !== (findT(f.code) || {}).slug) body.slug = f.slug;
    const imgs = {}; Object.keys(S.tpics).forEach(k => { imgs[k] = S.tpics[k]; });
    if(Object.keys(imgs).length) body.images = imgs;
    return body;
  }
  function replaceT(t){ S.clientTournaments = (S.clientTournaments || []).map(x => x.code === t.code ? t : x); }

  /* ------------------------------ modals ------------------------------ */
  function modal(html, wide){
    $('csm-modal-layer').innerHTML = `<div class="csm-modal" data-a="modal-bg"><div class="csm-modal-card${wide ? ' wide' : ''}" role="dialog" aria-modal="true">${html}</div></div>`;
    afterRender();
  }
  function closeModal(){ $('csm-modal-layer').innerHTML = ''; S.modal = null; }
  function confirmBox(title, text, okLabel, danger){
    return new Promise((resolve) => {
      S.modal = 'confirm';
      modal(`<h2>${E(title)}</h2><p class="csm-muted" style="margin:10px 0 18px">${E(text)}</p><div class="csm-row" style="justify-content:flex-end"><button type="button" class="csm-btn" data-a="cf-no">Cancel</button><button type="button" class="csm-btn ${danger ? 'bad' : 'pri'}" data-a="cf-yes">${E(okLabel || 'OK')}</button></div>`);
      S.confirm = resolve;
    });
  }
  function previewModal(l){
    S.modal = 'preview'; S.previewLink = l;
    const c = l.client || {};
    modal(`<div class="csm-row csm-between"><div><h2>Preview — ${E(c.displayName || '')}</h2><div class="csm-small csm-muted">${E(l.match && l.match.found ? `${l.match.teamA} vs ${l.match.teamB}` : l.label)} · the real public page</div></div>
      <div class="csm-row">${seg2()}<button type="button" class="csm-btn icon ghost" data-a="modal-close" aria-label="Close">✕</button></div></div>
      <div class="csm-split" style="margin-top:14px;grid-template-columns:minmax(0,2.4fr) minmax(240px,1fr)">
        <div id="csm-pvm-box">${frameHtml(absolute(l.urls.path), 'pvm')}</div>
        <div class="csm-col"><div class="csm-card"><h3>Checks</h3><div class="csm-checks" id="csm-checks"><div class="w">Checking…</div></div></div>
          <div class="csm-card"><h3>Address</h3><div class="csm-url"><span>${E(shareUrl(l))}</span></div>${l.urls.primary ? '' : '<div class="csm-hint" style="margin-top:6px">Default address — works now.</div>'}
          <div class="csm-row" style="margin-top:10px"><button type="button" class="csm-btn sm pri" data-a="link-copy" data-code="${E(l.code)}">Copy</button><button type="button" class="csm-btn sm" data-a="link-open" data-code="${E(l.code)}">Open ↗</button><button type="button" class="csm-btn sm" data-a="link-qr" data-code="${E(l.code)}">QR</button></div></div></div>
      </div>`, true);
    runChecks(l);
  }
  // real checks of the real link: the page, its branding, its data, its clips
  async function runChecks(l){
    const out = [];
    const put = () => { const box = $('csm-checks'); if(box) box.innerHTML = out.map(([ok, t]) => `<div class="${ok === null ? 'w' : ok ? 'y' : 'n'}"><span>${ok === null ? '•' : ok ? '✓' : '✕'}</span><span>${E(t)}</span></div>`).join(''); };
    const c = l.client || {};
    try {
      const r = await fetch(l.urls.path, { cache: 'no-store' });
      const html = await r.text();
      out.push([r.ok, r.ok ? 'The link opens (no login needed)' : `The link does not open (${r.status})`]);
      out.push([html.includes(`"code":"${l.code}"`), 'The address leads to this client\'s scorecard']);
      out.push([html.includes(`Scorecard by </span>${E(c.displayName || '')}`), `“${c.displayName}” is the name on the page`]);
      out.push([c.logoUrl ? html.includes(c.logoUrl.split('?')[0]) : null, c.logoUrl ? 'The client logo is on the page' : 'No logo uploaded (a letter is shown instead)']);
      out.push([html.includes(`--cs-p:${c.colors && c.colors.primary}`), `Brand colour ${c.colors && c.colors.primary} applied`]);
      out.push([!/All Sports Live|AllSportsLive/.test(html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<!--[\s\S]*?-->/g, '')), 'No AllSportsLive name on the page']);
      put();
      const d = await (await fetch(`/api/public/client/${l.code}/match`, { cache: 'no-store' })).json().catch(() => null);
      const has = d && d.success;
      out.push([has, has ? (d.match ? `Match data loads (${d.match.teamA && d.match.teamA.name} vs ${d.match.teamB && d.match.teamB.name})` : 'Live room found — the score shows as it is played') : 'Match data did not load']);
      put();
      const room = (d && ((d.match && d.match.roomId) || d.roomId)) || l.matchId;
      const cl = await (await fetch(`/api/clips/match/${encodeURIComponent(room)}?limit=100`, { cache: 'no-store' })).json().catch(() => null);
      const n = cl && cl.success ? (cl.clips || []).length : 0;
      out.push([n > 0 ? true : null, n > 0 ? `${n} clip${n === 1 ? '' : 's'} available (they play inside the page)` : 'No clips for this match yet']);
    } catch(e){ out.push([false, 'Could not check — ' + e.message]); }
    put();
  }
  async function qrModal(l){
    S.modal = 'qr';
    const u = shareUrl(l);
    modal(`<div class="csm-row csm-between"><h2>QR code</h2><button type="button" class="csm-btn icon ghost" data-a="modal-close" aria-label="Close">✕</button></div>
      <div style="text-align:center;margin:16px 0"><div id="csm-qr" style="display:inline-block;padding:14px;background:#fff;border-radius:18px">Making…</div></div>
      <div class="csm-url"><span>${E(u)}</span></div>
      <div class="csm-row" style="justify-content:center;margin-top:14px"><button type="button" class="csm-btn pri" data-a="qr-png">Download PNG</button><button type="button" class="csm-btn" data-a="qr-svg">Download SVG</button></div>`);
    try {
      const model = await qrModel(u);
      S.qr = { model, name: `${((l.client && l.client.slug) || 'scorecard')}-${l.code}` };
      const cv = qrCanvas(model, 260); cv.style.width = '240px'; cv.style.height = '240px';
      const box = $('csm-qr'); if(box){ box.innerHTML = ''; box.appendChild(cv); }
    } catch(e){ const box = $('csm-qr'); if(box) box.textContent = e.message; }
  }
  async function assignModal(){
    S.modal = 'assign'; S.picked = new Set(); S.mq = ''; S.mtour = ''; S.moveOther = false;
    modal(`<div class="csm-row csm-between" style="margin-bottom:12px"><h2>Assign matches to ${E(S.client.displayName)}</h2><button type="button" class="csm-btn icon ghost" data-a="modal-close" aria-label="Close">✕</button></div><div id="csm-assign-box">${vAssign(false)}</div>`, true);
    await loadMatches();
    const box = $('csm-assign-box'); if(box) box.innerHTML = vAssign(false);
  }
  async function loadMatches(force){
    if(S.matches && !force) return;
    try { S.matches = (await api('GET', '/api/client-scorecards/matches')).matches || []; }
    catch(e){ S.matches = []; toastMsg(e.message, 'bad'); }
  }
  function redrawAssign(){
    const box = $('csm-assign-box');
    if(box) box.innerHTML = vAssign(false);
    else if(S.view === 'wizard' && S.wiz && S.wiz.step === 3) { const mainScroll = $('csm-main').scrollTop; render(); $('csm-main').scrollTop = mainScroll; }
  }

  /* ------------------------------ after render ------------------------------ */
  function fitFrames(){
    root.querySelectorAll('[data-device-box]').forEach(b => { b.style.maxWidth = device === 'desktop' ? '100%' : device === 'tablet' ? '560px' : '330px'; });
    root.querySelectorAll('[data-frame]').forEach(fr => {
      const box = fr.parentElement;
      const w = Number(fr.dataset.w), h = Number(fr.dataset.h);
      const avail = box.clientWidth || 600;
      const scale = Math.min(1, avail / w);
      const boxH = Math.round(Math.min(h * scale, Math.max(380, window.innerHeight * 0.62)));
      fr.style.height = boxH + 'px';
      const ifr = fr.querySelector('iframe');
      if(ifr){ ifr.style.transform = `scale(${scale})`; ifr.style.width = w + 'px'; ifr.style.height = Math.ceil(boxH / scale) + 'px'; }
    });
  }
  function afterRender(){
    fitFrames();
    root.querySelectorAll('[data-frame] iframe').forEach(f => { if(!f.__csm){ f.__csm = true; f.addEventListener('load', () => { const l = f.parentElement.querySelector('.csm-loading'); if(l) l.remove(); if(f.id === 'csm-pv') pushPreview(); if(f.id === 'csm-tpv') pushTPreview(); }); } });
    if(S.view === 'tournament' && S.tcode) ensureTPreview(S.tcode);
    if((S.view === 'client' && S.tab === 'branding') || (S.view === 'wizard' && S.wiz && S.wiz.step === 2)){
      const id = S.view === 'client' ? S.client.clientId : S.wiz.clientId;
      if(id) ensurePreview(id);
    }
  }
  window.addEventListener('resize', debounce(() => { if(root.classList.contains('open')) fitFrames(); }, 120));

  /* ============================== actions ============================== */
  const go = (view) => { S.view = view; S.err = ''; render(); $('csm-main').scrollTop = 0; };
  async function openClient(id, tab){
    S.view = 'client'; S.clientId = id; S.tab = tab || 'tournaments'; S.form = null; S.pics = {}; S.preview = null; S.mfilter = 'all';
    if(!S.client || S.client.clientId !== id){ S.client = null; render(); }
    await loadClient(id);
    S.form = formFrom(S.client);
    render(); $('csm-main').scrollTop = 0;
    if(S.tab === 'domain') autoCheckDomains();
  }
  async function autoCheckDomains(){
    for(const d of (S.clientDomains || [])){
      if(d.status === 'connected' && d.lastCheckedAt && Date.now() - d.lastCheckedAt < 6 * 3600 * 1000) continue;
      if(d.lastCheckedAt && Date.now() - d.lastCheckedAt < 120000) continue;
      checkDomain(d.hostname, true);
    }
  }
  async function checkDomain(host, quiet){
    const btns = root.querySelectorAll(`[data-a="dom-check"][data-v="${window.CSS.escape(host)}"]`);
    btns.forEach(b => { b.disabled = true; b.textContent = 'Checking…'; });
    try {
      const d = await api('POST', `/api/clients/${encodeURIComponent(S.client.clientId)}/domains/${encodeURIComponent(host)}/check`);
      S.clientDomains = S.clientDomains.map(x => x.hostname === host ? d.domain : x);
      if(!quiet) toastMsg(d.domain.status === 'connected' ? '✓ Connected' : (DOMAIN_STATUS[d.domain.status] || {}).label || 'Checked', d.domain.status === 'connected' ? 'ok' : '');
      if(d.domain.status === 'connected') await loadClient(S.client.clientId, true);
    } catch(e){ if(!quiet) toastMsg(e.message, 'bad'); }
    if(S.view === 'client') { const y = $('csm-main').scrollTop; render(); $('csm-main').scrollTop = y; }
  }
  function startWizard(){
    S.wiz = { step: 1, clientId: null, links: [], tours: [], err: '' }; S.tpicked = new Set(); S.treadyT = null;
    S.form = formFrom(null); S.pics = {}; S.preview = null; S.picked = new Set(); S.mq = ''; S.mtour = ''; S.moveOther = false; S.ready = null; S.logoFit = 'fit';
    go('wizard');
  }
  async function wizNext(){
    const w = S.wiz;
    w.err = '';
    if(w.step === 1){
      if(!S.form.name.trim()){ w.err = 'The organisation / client name is needed'; render(); return; }
      S.busy = true; render();
      try {
        const d = w.clientId ? await api('PUT', `/api/clients/${w.clientId}`, brandBody()) : await api('POST', '/api/clients', brandBody());
        w.clientId = d.client.clientId; S.pics = {}; S.form = formFrom(d.client); S.preview = null;
        w.step = 2;
      } catch(e){ w.err = e.message; }
      S.busy = false; render(); $('csm-main').scrollTop = 0; return;
    }
    if(w.step === 2){
      S.busy = true; render();
      try { const d = await api('PUT', `/api/clients/${w.clientId}`, brandBody()); S.pics = {}; S.form = formFrom(d.client); w.step = 3; S.tpicked = new Set(); S.tq = ''; await Promise.all([loadMatches(true), loadTournaments(true)]); }
      catch(e){ w.err = e.message; }
      S.busy = false; render(); $('csm-main').scrollTop = 0; return;
    }
    if(w.step === 3){
      S.busy = true; render();
      try {
        w.tours = w.tours || [];
        for(const lk of [...S.tpicked]){
          if(w.tours.some(t => t.leagueKey === lk)) continue;
          const d = await generateTournament(w.clientId, lk);
          w.tours.push(d.tournament);
        }
        w.links = await assignPicked(w.clientId); w.step = 4;
      }
      catch(e){ if(!e.quiet) w.err = e.message; }
      S.busy = false; render(); $('csm-main').scrollTop = 0; return;
    }
    if(w.step === 4){
      S.ready = w.links[0] || null; S.treadyT = (w.tours || [])[0] || null; w.step = 5;
      refreshSilently(); render(); $('csm-main').scrollTop = 0;
    }
  }
  // the picked matches → links (the panel's own match through the single route, with its live room)
  async function assignPicked(clientId){
    const picked = [...(S.picked || [])];
    const m = matchNow();
    let links = [];
    const rest = picked.filter(id => id !== '__panel__' && id !== m.matchId);
    if(picked.includes('__panel__') || (m.matchId && picked.includes(m.matchId))){
      const id = ensureMatchId();
      if(!id) throw new Error('The match on the panel has no teams set up yet');
      const other = S.panelLink && S.panelLink.clientId !== clientId;
      if(other && !S.moveOther && !(await confirmBox('Move the panel\'s match?', `It belongs to ${S.panelLink.client ? S.panelLink.client.displayName : 'another client'}. Moving it makes a new link; the old one stops.`, 'Move it'))) throw new Error('Not moved');
      closeModal();
      const d = await api('POST', '/api/client-links', { clientId, matchId: id, leagueName: m.leagueName, roomId: m.roomId, label: m.label, move: true });
      links.push(d.link); S.panelLink = d.link;
    }
    if(rest.length){
      const byId = new Map((S.matches || []).map(x => [x.matchId, x]));
      const d = await api('POST', '/api/client-links/bulk', { clientId, move: !!S.moveOther, matches: rest.map(id => ({ matchId: id, leagueKey: (byId.get(id) || {}).leagueKey })) });
      const r = d.result;
      if(r.conflicts.length) toastMsg(`${r.conflicts.length} match${r.conflicts.length === 1 ? '' : 'es'} left with another client (tick “Move” to bring them)`, 'bad');
      const want = new Set([...r.created, ...r.kept, ...r.moved]);
      links = links.concat(d.links.filter(l => want.has(l.matchId) && !links.some(x => x.code === l.code)));
    }
    return links;
  }
  async function refreshSilently(){
    try { const [ov, cl] = await Promise.all([api('GET', '/api/client-scorecards/overview'), api('GET', '/api/clients')]); S.overview = ov; S.clients = cl.clients || []; } catch(e){}
  }
  async function quickGenerate(){
    const sel = $('csm-quick-client'); if(!sel) return;
    const c = (S.clients || []).find(x => x.clientId === sel.value); if(!c) return;
    const m = matchNow();
    const id = ensureMatchId();
    if(!id){ toastMsg('Set the match up first (teams), then try again', 'bad'); return; }
    const btn = root.querySelector('[data-a="quick-generate"]'); if(btn){ btn.disabled = true; btn.textContent = 'Generating…'; }
    try {
      const d = await api('POST', '/api/client-links', { clientId: c.clientId, matchId: id, leagueName: m.leagueName, roomId: m.roomId, label: m.label, move: true });
      S.panelLink = d.link; S.ready = d.link; S.treadyT = null; S.wiz = { step: 5, clientId: c.clientId, links: [d.link], tours: [] };
      await refreshSilently();
      go('wizard');
      toastMsg('⚡ Client scorecard ready', 'ok');
    } catch(e){ toastMsg(e.message, 'bad'); if(btn){ btn.disabled = false; btn.textContent = '⚡ GENERATE CLIENT SCORECARD'; } }
  }
  async function saveBranding(){
    const btn = root.querySelector('[data-a="brand-save"]'); if(btn){ btn.disabled = true; btn.textContent = 'Saving…'; }
    try {
      const d = await api('PUT', `/api/clients/${S.client.clientId}`, brandBody());
      S.client = Object.assign({}, S.client, d.client); S.form = formFrom(d.client); S.pics = {};
      toastMsg('💾 Branding saved — every link shows it now', 'ok');
      const errEl = $('csm-brand-err'); if(errEl) errEl.textContent = '';
      refreshSilently();
    } catch(e){ const errEl = $('csm-brand-err'); if(errEl) errEl.textContent = e.message; toastMsg(e.message, 'bad'); }
    if(btn){ btn.disabled = false; btn.textContent = '💾 Save branding'; }
  }
  function linkAndClient(code){ const l = findLink(code); return l; }
  function updateLinkEverywhere(l){
    const rep = (arr) => (arr || []).map(x => x.code === l.code ? l : x);
    S.clientLinks = rep(S.clientLinks);
    if(S.overview) S.overview.recentLinks = rep(S.overview.recentLinks);
    if(S.panelLink && S.panelLink.code === l.code) S.panelLink = l;
  }

  const A = {
    close, reload: refreshAll,
    theme(){ root.classList.toggle('light'); try { localStorage.setItem('csm-theme', root.classList.contains('light') ? 'light' : 'dark'); } catch(e){} },
    go(el){ go(el.dataset.v === 'clients' ? 'clients' : 'home'); },
    wizard: startWizard,
    'wiz-back'(){ if(S.wiz.step === 1){ go('home'); return; } S.wiz.step--; S.wiz.err = ''; render(); },
    'wiz-next': wizNext,
    'quick-generate': quickGenerate,
    'open-client'(el){ if(el.dataset.id) openClient(el.dataset.id, el.dataset.tab); },
    tab(el){ S.tab = el.dataset.v; S.err = ''; if(S.tab === 'branding' && !S.form) S.form = formFrom(S.client); render(); if(S.tab === 'domain') autoCheckDomains(); },
    'dir-filter'(el){ S.filter = el.dataset.v; render(); },
    mfilter(el){ S.mfilter = el.dataset.v; const y = $('csm-main').scrollTop; render(); $('csm-main').scrollTop = y; },
    async 'client-active'(el){
      const on = el.dataset.v === '1';
      const c = clientById(el.dataset.id);
      if(!on && !(await confirmBox(`Disable ${c ? c.displayName : 'this client'}?`, 'Every scorecard link of this client will show "not available" until you enable it again. Nothing is deleted.', 'Disable', true))) return;
      closeModal();
      try { await api('POST', `/api/clients/${el.dataset.id}/status`, { active: on }); toastMsg(on ? '▶ Client scorecards enabled' : '⏸ Client scorecards disabled', 'ok'); await refreshSilently(); if(S.view === 'client') await loadClient(S.clientId, true); render(); }
      catch(e){ toastMsg(e.message, 'bad'); }
    },
    async 'client-preview'(el){
      const id = el.dataset.id;
      try {
        let links = S.client && S.client.clientId === id ? S.clientLinks : (await api('GET', `/api/client-links?clientId=${encodeURIComponent(id)}`)).links;
        const l = (links || []).find(x => x.enabled) || (links || [])[0];
        if(l){ previewModal(l); return; }
        const d = await api('POST', '/api/client-scorecards/preview', { clientId: id });
        S.modal = 'preview';
        modal(`<div class="csm-row csm-between"><div><h2>Preview</h2><div class="csm-small csm-muted">No match for this client yet — shown on ${E(d.match && d.match.found ? `${d.match.teamA} vs ${d.match.teamB}` : 'a recent match')}.</div></div><div class="csm-row">${seg2()}<button type="button" class="csm-btn icon ghost" data-a="modal-close">✕</button></div></div><div style="margin-top:14px">${frameHtml(d.url, 'pvm')}</div>`, true);
      } catch(e){ toastMsg(e.message, 'bad'); }
    },
    async 'client-copy'(el){
      try {
        const links = (await api('GET', `/api/client-links?clientId=${encodeURIComponent(el.dataset.id)}`)).links || [];
        const l = links.find(x => x.enabled) || links[0];
        if(l) copyText(shareUrl(l), 'Client link copied'); else toastMsg('No match for this client yet', 'bad');
      } catch(e){ toastMsg(e.message, 'bad'); }
    },
    async 'client-delete'(){
      const c = S.client;
      if(!(await confirmBox(`Delete ${c.displayName}?`, 'Its links stop working and its domains are released. Matches, tournaments, scores and clips are not touched.', 'Delete client', true))) return;
      closeModal();
      try { await api('DELETE', `/api/clients/${c.clientId}`); toastMsg('Client deleted', 'ok'); S.client = null; S.clientId = null; await refreshSilently(); go('clients'); }
      catch(e){ toastMsg(e.message, 'bad'); }
    },
    async 'save-slug'(){
      const el = root.querySelector('[data-f="set-slug"]');
      try { const d = await api('PUT', `/api/clients/${S.client.clientId}`, { slug: el.value }); S.client = Object.assign({}, S.client, d.client); await loadClient(S.client.clientId, true); toastMsg('Link name saved', 'ok'); render(); }
      catch(e){ toastMsg(e.message, 'bad'); }
    },
    'link-copy'(el){ const l = linkAndClient(el.dataset.code); if(l) copyText(shareUrl(l), '📋 Link copied'); },
    'link-open'(el){ const l = linkAndClient(el.dataset.code); if(l) window.open(shareUrl(l), '_blank', 'noopener'); },
    'link-wa'(el){ const l = linkAndClient(el.dataset.code); if(l) whatsapp(l); },
    'link-share'(el){ const l = linkAndClient(el.dataset.code); if(l) nativeShare(l); },
    'link-qr'(el){ const l = linkAndClient(el.dataset.code); if(l) qrModal(l); },
    'link-preview'(el){ const l = linkAndClient(el.dataset.code); if(l) previewModal(l); },
    async 'link-toggle'(el){
      const l = linkAndClient(el.dataset.code); if(!l) return;
      try { const d = await api('POST', `/api/client-links/${l.code}`, { enabled: !l.enabled }); updateLinkEverywhere(d.link); toastMsg(d.link.enabled ? '▶ Public view on' : '⏸ Public view hidden', 'ok'); const y = $('csm-main').scrollTop; render(); $('csm-main').scrollTop = y; }
      catch(e){ toastMsg(e.message, 'bad'); }
    },
    async 'link-remove'(el){
      const l = linkAndClient(el.dataset.code); if(!l) return;
      if(!(await confirmBox('Remove this match from the client?', 'Its client link stops working. The match itself, its tournament, scores and clips are not changed.', 'Remove', true))) return;
      closeModal();
      try { await api('DELETE', `/api/client-links/${l.code}`); S.clientLinks = S.clientLinks.filter(x => x.code !== l.code); if(S.panelLink && S.panelLink.code === l.code) S.panelLink = null; toastMsg('Removed', 'ok'); refreshSilently(); render(); }
      catch(e){ toastMsg(e.message, 'bad'); }
    },
    'assign-open': assignModal,
    async 'assign-save'(){
      const btn = root.querySelector('[data-a="assign-save"]'); if(btn){ btn.disabled = true; btn.textContent = 'Assigning…'; }
      try {
        if(!(S.picked && S.picked.size)) throw new Error('Pick at least one match');
        const links = await assignPicked(S.client.clientId);
        closeModal(); await loadClient(S.client.clientId, true); await refreshSilently(); S.matches = null;
        toastMsg(`✓ ${links.length} link${links.length === 1 ? '' : 's'} ready`, 'ok'); S.tab = 'matches'; render();
      } catch(e){ const er = $('csm-assign-err'); if(er) er.textContent = e.message; if(btn){ btn.disabled = false; btn.textContent = 'Assign'; } }
    },
    async 'matches-reload'(){ await loadMatches(true); redrawAssign(); },
    'modal-close': closeModal,
    'modal-bg'(el, e){ if(e.target === el && S.modal !== 'confirm') closeModal(); },
    'cf-yes'(){ const r = S.confirm; S.confirm = null; if(r) r(true); },
    'cf-no'(){ const r = S.confirm; S.confirm = null; closeModal(); if(r) r(false); },
    'qr-png'(){ if(!S.qr) return; qrCanvas(S.qr.model, 1024).toBlob(b => download(`${S.qr.name}.png`, b)); },
    'qr-svg'(){ if(!S.qr) return; download(`${S.qr.name}.svg`, new Blob([qrSvg(S.qr.model)], { type: 'image/svg+xml' })); },
    device(el){
      device = el.dataset.v;
      root.querySelectorAll('[data-a="device"]').forEach(b => b.classList.toggle('on', b.dataset.v === device));
      root.querySelectorAll('[data-frame]').forEach(fr => { const [w, h] = DEVICES[device]; fr.dataset.w = w; fr.dataset.h = h; const f = fr.querySelector('iframe'); if(f){ f.width = w; f.height = h; } });
      fitFrames();
    },
    choose(el){
      const [g, k] = el.dataset.k.split('.');
      S.form[g][k] = el.dataset.v;
      el.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === el));
      pushPreview();
    },
    preset(el){
      const p = PRESETS.find(x => x.id === el.dataset.v); if(!p) return;
      S.form.colors = { primary: p.primary, secondary: p.secondary, accent: p.accent };
      S.form.style = Object.assign({}, S.form.style, p.style, { preset: p.id });
      root.querySelectorAll('[data-f^="colors."]').forEach(inp => { const k = inp.dataset.f.split('.')[1]; inp.value = S.form.colors[k] || (inp.type === 'color' ? '#f59e0b' : ''); });
      root.querySelectorAll('[data-a="preset"]').forEach(b => b.classList.toggle('on', b === el));
      root.querySelectorAll('[data-seg]').forEach(sg => { const [g, k] = sg.dataset.seg.split('.'); sg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === S.form[g][k])); });
      pushPreview();
    },
    pick(el){ const inp = root.querySelector(`input[data-pic="${el.dataset.v}"]`); if(inp) inp.click(); },
    unpick(el){ S.pics[el.dataset.v] = null; redrawPic(el.dataset.v); pushPreview(); },
    async 'logo-fit'(el){
      S.logoFit = el.dataset.v;
      if(S.logoFile){ try { S.pics.logo = await readPicture(S.logoFile, 'logo', S.logoFit); } catch(e){ toastMsg(e.message, 'bad'); } }
      redrawPic('logo'); pushPreview();
    },
    copy(el){ copyText(el.dataset.v, 'Copied'); },
    'dom-sub'(el){ S.domainDraft.sub = el.dataset.v; keepScrollRender(); },
    async 'dom-add'(){
      const dd = S.domainDraft;
      const err = $('csm-dom-err');
      const dom = dd.domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
      if(!dom || !dd.sub.trim()){ if(err) err.textContent = 'Type the client\'s domain and a subdomain name'; return; }
      try {
        const d = await api('POST', `/api/clients/${S.client.clientId}/domains`, { domain: dom, subdomain: dd.sub.trim().toLowerCase(), provider: dd.provider });
        S.clientDomains = S.clientDomains.concat([d.domain]); S.domainDraft = { domain: '', sub: 'scorecard', provider: '' };
        toastMsg('Domain added — follow the 4 steps', 'ok'); keepScrollRender(); refreshSilently();
      } catch(e){ if(err) err.textContent = e.message; }
    },
    'dom-check'(el){ checkDomain(el.dataset.v); },
    async 'dom-render'(el){
      try { const d = await api('POST', `/api/clients/${S.client.clientId}/domains/${encodeURIComponent(el.dataset.v)}/render`); S.clientDomains = S.clientDomains.map(x => x.hostname === d.domain.hostname ? d.domain : x); toastMsg('Added to Render', 'ok'); }
      catch(e){ toastMsg(e.message, 'bad'); if(e.data && e.data.domain) S.clientDomains = S.clientDomains.map(x => x.hostname === e.data.domain.hostname ? e.data.domain : x); }
      keepScrollRender();
    },
    'dom-prov'(el){
      S.providerTab[el.dataset.h] = el.dataset.v;
      api('PUT', `/api/clients/${S.client.clientId}/domains/${encodeURIComponent(el.dataset.h)}`, { provider: el.dataset.v }).catch(() => {});
      keepScrollRender();
    },
    'dom-copy-msg'(el){ const d = S.clientDomains.find(x => x.hostname === el.dataset.v); if(d) copyText(clientInstructions(d), '📋 Instructions copied — paste them to the client'); },
    'dom-wa-msg'(el){ const d = S.clientDomains.find(x => x.hostname === el.dataset.v); if(d) window.open('https://wa.me/?text=' + encodeURIComponent(clientInstructions(d)), '_blank', 'noopener'); },
    'dom-mail-msg'(el){ const d = S.clientDomains.find(x => x.hostname === el.dataset.v); if(d) location.href = `mailto:?subject=${encodeURIComponent('DNS record for ' + d.hostname)}&body=${encodeURIComponent(clientInstructions(d))}`; },
    async 'dom-remove'(el){
      const host = el.dataset.v;
      const d = S.clientDomains.find(x => x.hostname === host);
      const viaRender = S.setup && S.setup.renderApi && d && d.render && d.render.state === 'added';
      if(!(await confirmBox(`Remove ${host}?`, `Shared links go back to the default address. ${viaRender ? 'It is also removed from Render.' : 'If it was added in Render, remove it there too (Settings → Custom Domains).'} The client can delete their DNS record.`, 'Remove domain', true))) return;
      closeModal();
      try { await api('DELETE', `/api/clients/${S.client.clientId}/domains/${encodeURIComponent(host)}${viaRender ? '?render=1' : ''}`); await loadClient(S.client.clientId, true); toastMsg('Domain removed', 'ok'); refreshSilently(); keepScrollRender(); }
      catch(e){ toastMsg(e.message, 'bad'); }
    },
    'brand-save': saveBranding,
    't-add-open': tAddModal,
    async 't-reload'(){ await loadTournaments(true); redrawTourList(); },
    async 't-generate'(){
      const err = $('csm-tadd-err');
      if(!S.tpick){ if(err) err.textContent = 'Pick a tournament first'; return; }
      const btn = root.querySelector('[data-a="t-generate"]'); if(btn){ btn.disabled = true; btn.textContent = 'Generating…'; }
      try {
        const d = await generateTournament(S.client.clientId, S.tpick);
        await loadClient(S.client.clientId, true); refreshSilently(); S.tournaments = null;
        S.tab = 'tournaments'; render();
        tReadyModal(findT(d.tournament.code) || d.tournament);
        toastMsg('🏆 Tournament page ready', 'ok');
      } catch(e){ if(!e.quiet){ const er = $('csm-tadd-err'); if(er) er.textContent = e.message; else toastMsg(e.message, 'bad'); } if(btn){ btn.disabled = false; btn.textContent = '🏆 GENERATE TOURNAMENT PAGE'; } }
    },
    't-copy'(el){ const t = findT(el.dataset.t); if(t) copyText(tUrl(t), '📋 Tournament link copied'); },
    't-open'(el){ const t = findT(el.dataset.t); if(t) window.open(tUrl(t), '_blank', 'noopener'); },
    't-wa'(el){ const t = findT(el.dataset.t); if(t) window.open('https://wa.me/?text=' + encodeURIComponent(shareTextT(t)), '_blank', 'noopener'); },
    async 't-share'(el){
      const t = findT(el.dataset.t); if(!t) return;
      if(!navigator.share) return copyText(shareTextT(t), 'Share text copied');
      try { await navigator.share({ title: t.name, text: shareTextT(t), url: tUrl(t) }); } catch(e){}
    },
    't-qr'(el){ const t = findT(el.dataset.t); if(t) qrModal(tAsLink(t)); },
    't-preview'(el){ const t = findT(el.dataset.t); if(t) tPreviewModal(t); },
    't-edit'(el){ openTournamentEditor(el.dataset.t); },
    't-matches'(el){ const t = findT(el.dataset.t); if(t) tMatchesModal(t); },
    async 't-matches-save'(){
      const hidden = [...root.querySelectorAll('[data-tshow]')].filter(x => !x.checked).map(x => x.dataset.tshow);
      try { const d = await api('PUT', `/api/client-tournaments/${S.tmCode}`, { hiddenMatches: hidden }); replaceT(d.tournament); closeModal(); toastMsg(hidden.length ? `${hidden.length} match${hidden.length === 1 ? '' : 'es'} hidden from the page` : 'Every match shows', 'ok'); keepScrollRender(); }
      catch(e){ toastMsg(e.message, 'bad'); }
    },
    async 't-publish'(el){
      const t = findT(el.dataset.t); if(!t) return;
      if(t.published && !(await confirmBox(`Hide ${t.name}?`, 'Its tournament page shows "not available" until you publish it again. The tournament and its matches are not changed.', 'Hide page', true))) return;
      closeModal();
      try { const d = await api('PUT', `/api/client-tournaments/${t.code}`, { published: !t.published }); replaceT(d.tournament); toastMsg(d.tournament.published ? '▶ Tournament page published' : '⏸ Tournament page hidden', 'ok'); refreshSilently(); keepScrollRender(); }
      catch(e){ toastMsg(e.message, 'bad'); }
    },
    async 't-remove'(el){
      const t = findT(el.dataset.t); if(!t) return;
      if(!(await confirmBox(`Remove ${t.name} from ${S.client.displayName}?`, 'Its tournament page link stops working. The tournament, its matches, scores and clips are not changed — you can add it again any time.', 'Remove', true))) return;
      closeModal();
      try { await api('DELETE', `/api/client-tournaments/${t.code}`); S.clientTournaments = S.clientTournaments.filter(x => x.code !== t.code); toastMsg('Removed from the client', 'ok'); refreshSilently(); keepScrollRender(); }
      catch(e){ toastMsg(e.message, 'bad'); }
    },
    't-back'(){ S.view = 'client'; S.tab = 'tournaments'; S.tform = null; render(); $('csm-main').scrollTop = 0; },
    async 't-save'(){
      const btn = root.querySelector('[data-a="t-save"]'); if(btn){ btn.disabled = true; btn.textContent = 'Saving…'; }
      try {
        const d = await api('PUT', `/api/client-tournaments/${S.tform.code}`, tBody());
        replaceT(d.tournament); S.tform = tformFrom(d.tournament); S.tpics = {};
        const er = $('csm-t-err'); if(er) er.textContent = '';
        toastMsg('💾 Tournament branding saved — the page shows it now', 'ok');
      } catch(e){ const er = $('csm-t-err'); if(er) er.textContent = e.message; toastMsg(e.message, 'bad'); }
      if(btn){ btn.disabled = false; btn.textContent = '💾 Save tournament branding'; }
    },
    't-undo'(){ const t = findT(S.tform.code); if(t){ S.tform = tformFrom(t); S.tpics = {}; keepScrollRender(); pushTPreview(); } },
    'tpick-img'(el){ const inp = root.querySelector(`input[data-tpic="${el.dataset.v}"]`); if(inp) inp.click(); },
    'tunpick-img'(el){ S.tpics[el.dataset.v] = null; redrawTPic(el.dataset.v); pushTPreview(); },
    'brand-reset'(){ S.form = formFrom(S.client); S.pics = {}; S.logoFile = null; keepScrollRender(); pushPreview(); }
  };
  function keepScrollRender(){ const y = $('csm-main').scrollTop; render(); $('csm-main').scrollTop = y; }

  root.addEventListener('click', (e) => {
    const el = e.target.closest('[data-a]');
    if(!el || !root.contains(el) || el.disabled) return;
    const fn = A[el.dataset.a];
    if(!fn) return;
    if(el.dataset.a === 'modal-bg' && e.target !== el) return;
    e.preventDefault();
    Promise.resolve(fn(el, e)).catch(err => toastMsg(err.message, 'bad'));
  });
  const onDirQ = debounce(() => { const d = $('csm-dir'); if(!d) return; const y = $('csm-main').scrollTop; render(); $('csm-main').scrollTop = y; const inp = root.querySelector('[data-f="dir-q"]'); if(inp){ inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } }, 180);
  const onMq = debounce(() => { const list = $('csm-mlist'); if(!list) return; const keep = root.querySelector('[data-f="mq"]'); const pos = keep ? keep.selectionStart : 0; redrawAssign(); const inp = root.querySelector('[data-f="mq"]'); if(inp){ inp.focus(); inp.setSelectionRange(pos, pos); } }, 160);
  const onTq = debounce(() => { const keep = root.querySelector('[data-f="tq"]'); const pos = keep ? keep.selectionStart : 0; redrawTourList(); const inp = root.querySelector('[data-f="tq"]'); if(inp){ inp.focus(); inp.setSelectionRange(pos, pos); } }, 160);
  root.addEventListener('input', (e) => {
    const tf = e.target.dataset && e.target.dataset.tf;
    if(tf && S.tform){
      const el = e.target;
      if(tf.startsWith('colors.')){
        const k = tf.split('.')[1], v = el.value.trim();
        if(el.type === 'text' && v && !HEX.test(v)) return;
        S.tform.colors[k] = v;
        root.querySelectorAll(`[data-tf="${tf}"]`).forEach(o => { if(o !== el) o.value = v || (o.type === 'color' ? '#f59e0b' : ''); });
      } else S.tform[tf] = el.value;
      pushTPreview(); return;
    }
  });
  root.addEventListener('input', (e) => {
    const el = e.target, f = el.dataset && el.dataset.f;
    if(!f) return;
    if(f === 'dir-q'){ S.q = el.value; onDirQ(); return; }
    if(f === 'mq'){ S.mq = el.value; onMq(); return; }
    if(f === 'tq'){ S.tq = el.value; onTq(); return; }
    if(f === 'dom-domain' || f === 'dom-sub'){
      S.domainDraft[f === 'dom-domain' ? 'domain' : 'sub'] = el.value;
      const dd = S.domainDraft, pv = $('csm-dom-preview');
      if(pv) pv.textContent = dd.sub && dd.domain ? `${dd.sub.trim().toLowerCase()}.${dd.domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '')}` : 'scorecard.clientdomain.com';
      return;
    }
    if(!S.form) return;
    if(f.startsWith('colors.')){
      const k = f.split('.')[1];
      const v = el.value.trim();
      if(el.type === 'text' && v && !HEX.test(v)) return;
      S.form.colors[k] = v;
      root.querySelectorAll(`[data-f="${f}"]`).forEach(o => { if(o !== el) o.value = v || (o.type === 'color' ? '#f59e0b' : ''); });
      S.form.style.preset = '';
      root.querySelectorAll('[data-a="preset"]').forEach(b => b.classList.remove('on'));
      pushPreview(); return;
    }
    if(f in S.form){ S.form[f] = el.value; pushPreview(); }
  });
  root.addEventListener('change', async (e) => {
    const el = e.target;
    if(el.dataset && el.dataset.tpic){
      const kind = el.dataset.tpic, file = el.files && el.files[0];
      if(!file) return;
      try { S.tpics[kind] = await readPicture(file, kind === 'cover' || kind === 'sponsorBanner' ? 'banner' : kind === 'logo' ? 'logo' : 'sponsor', 'fit'); }
      catch(err){ toastMsg(err.message, 'bad'); }
      el.value = ''; redrawTPic(kind); pushTPreview(); return;
    }
    if(el.dataset && el.dataset.tpick !== undefined){
      const lk = el.dataset.tpick;
      if(el.type === 'radio') S.tpick = lk;
      else { if(el.checked) S.tpicked.add(lk); else S.tpicked.delete(lk); keepScrollRender(); }
      return;
    }
    if(el.hasAttribute && el.hasAttribute('data-tf-own') && S.tform){ S.tform.ownColors = el.checked; root.querySelectorAll('[data-tf^="colors."]').forEach(x => { x.disabled = !el.checked; }); pushTPreview(); return; }
    if(el.dataset && el.dataset.pic){
      const kind = el.dataset.pic, file = el.files && el.files[0];
      if(!file) return;
      try {
        S.pics[kind] = await readPicture(file, kind, S.logoFit);
        if(kind === 'logo') S.logoFile = file;
      } catch(err){ toastMsg(err.message, 'bad'); }
      el.value = '';
      redrawPic(kind); pushPreview(); return;
    }
    const f = el.dataset && el.dataset.f;
    if(f === 'dir-sort'){ S.sort = el.value; keepScrollRender(); }
    else if(f === 'link-sel'){ S.linkSel = el.value; keepScrollRender(); }
    else if(f === 'mtour'){ S.mtour = el.value; redrawAssign(); }
    else if(f === 'move'){ S.moveOther = el.checked; }
    else if(f === 'dom-provider'){ S.domainDraft.provider = el.value; }
    else if(f === 'set-seo'){
      try { const d = await api('PUT', `/api/clients/${S.client.clientId}`, { seo: { indexable: el.checked } }); S.client = Object.assign({}, S.client, d.client); toastMsg(el.checked ? 'Search engines allowed on the client\'s domain' : 'Kept out of search engines', 'ok'); }
      catch(err){ el.checked = !el.checked; toastMsg(err.message, 'bad'); }
    }
    else if(el.dataset && el.dataset.pick){
      const id = el.dataset.pick;
      if(!S.picked) S.picked = new Set();
      if(el.checked) S.picked.add(id); else S.picked.delete(id);
      const cnt = $('csm-pick-count'); if(cnt) cnt.textContent = `${S.picked.size} selected`;
      const btn = root.querySelector('[data-a="assign-save"]'); if(btn) btn.textContent = `Assign ${S.picked.size || ''} match${S.picked.size === 1 ? '' : 'es'}`;
    }
  });
  // While the workspace is open, no key reaches the panel's scoring
  // shortcuts (a "4" typed anywhere must never score a FOUR behind it) —
  // the same window-level guard the panel's own Match Lock window uses.
  // Typing into the workspace's fields still works (that is the browser's
  // default action, not a listener).
  ['keydown', 'keyup', 'keypress'].forEach(t => window.addEventListener(t, (e) => {
    if(!root.classList.contains('open')) return;
    if(t === 'keydown' && e.key === 'Escape'){
      e.preventDefault();
      if(S.modal === 'confirm') A['cf-no']();
      else if($('csm-modal-layer').innerHTML) closeModal();
      else close();
    }
    e.stopImmediatePropagation();
  }, true));
})();
