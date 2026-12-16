/* ============================================================
   📱 PHONE REMOTE — the LAPTOP side (cricket-panel.html and
   cricket-panel3.html both load this file, after their own script).

   A phone paired with the QR code here sends COMMANDS; this panel carries
   each one out by pressing its OWN controls — the very buttons, modals and
   handlers the operator uses. Nothing is re-implemented:
     • 4 on the phone  →  this panel's [data-ball="4"] is clicked →
       recordBall() → the overlay update, the ball log, the outbox and the
       FOUR clip (triggerClip → this laptop's Clipper / Stream Engine, its
       recording, its timing, its file names, its upload) — exactly as a
       click here.
     • WICKET / Wide / No Ball / … open this panel's own popups; the phone
       shows a copy of the popup that is open here and answers it through
       the same controls, so every rule and check of the panel applies.
     • GRAPHICS / CLIPPER / MATCH: the panel's own cards (Broadcast Graphics,
       Stat Cards, Summary Graphics, Milestones, Recording, Bowler, …) are
       read off this page as they are — every button, switch and choice with
       its live state — and shown on the phone. A tap there presses the same
       control here. A control added to one of those cards later shows up on
       the phone by itself.
     • Clips: every clip request this panel sends to its local Clipper /
       Stream Engine is followed by its clip id until the laptop reports the
       file cut and saved — only then does the phone say "Clip Done!".
   Commands run one at a time, in order, and each has an id: a command the
   phone sends twice (a retry after a dropped answer) is done once.
   ============================================================ */
(function(){
  'use strict';
  if(window.__crRemoteHost) return;
  if(typeof io !== 'function' || typeof state === 'undefined' || typeof currentMatchId !== 'function') return;
  window.__crRemoteHost = true;

  const PANEL = document.getElementById('save-highlight-btn') ? 'panel3' : 'panel';
  // The popups the phone may see and answer — scoring only. Setup screens,
  // the match-lock code, Drive folders, Edit Scorecard etc. stay on the laptop.
  const MIRROR = new Set(['wd-overlay', 'wicket-modal-overlay', 'caught-modal-overlay', 'stumped-modal-overlay', 'runout-modal-overlay',
    'retired-modal-overlay', 'extras-modal-overlay', 'overthrow-modal-overlay', 'newbat-modal-overlay', 'newover-modal-overlay',
    'midover-bowler-overlay', 'ww-overlay', 'penalty-modal-overlay', 'auto-card-modal-overlay', 'correct-batsman-modal-overlay',
    'ba-overlay', 'ip-overlay',
    // ✏️ Edit Scorecard (owner accounts only — its button shows only there): delete from the end, transfer an over
    'ball-edit-modal-overlay',
    // 📜 the follow-on choice (Test): both cards, answered from the phone as on the laptop
    'fo-overlay']);
  // Open, but never in the way of the next delivery (it answers itself).
  const NONBLOCKING = new Set(['auto-card-modal-overlay']);
  // Not popups at all: this window, and the pitch map's full view (a tool on
  // the laptop — open there, it never holds up a ball from a phone, never
  // hides a scoring popup from it, and is never sent to it).
  // The laptop's own quick pitch popup (after a ball scored on the laptop) is
  // one of them too: the phone marks its balls on its own pitch sheet. So is
  // the Delivery Analysis Workspace (a ball's over/around, variation, the
  // batter's response): it never stops the next ball, scored anywhere —
  // nor does the analysis built from it (a review tool on the laptop).
  const NOT_POPUPS = new Set(['cr-remote-overlay', 'pmap-overlay', 'pmap-quick-overlay', 'dan-overlay', 'dan-dash-overlay']);
  const BALL_KINDS = ['0', '1', '2', '3', '4', '5', '6', 'W', 'Wd', 'Nb', 'B', 'LB', 'OT'];
  // WICKET straight into one dismissal of the panel's own Wicket Details.
  const BALL_PICKS = ['Run Out'];
  const QUICK = { penalty: 'lc-penalty-btn', retired: 'lc-retired-btn', impact: 'lc-impact-btn' };
  const DONE_KEEP = 300;

  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const norm = (t) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim();
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safe = (fn, dflt) => { try{ const v = fn(); return v === undefined ? dflt : v; }catch(e){ return dflt; } };
  const mid = () => safe(() => currentMatchId(), '') || '';
  const rev = () => Number(state && state.localRev) || 0;
  function randId(n){
    const a = new Uint8Array(n);
    (window.crypto || {}).getRandomValues ? window.crypto.getRandomValues(a) : a.forEach((_, i) => { a[i] = Math.floor(Math.random() * 256); });
    return Array.from(a, b => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'[b & 63]).join('');
  }
  const store = {
    get(k){ try{ return JSON.parse(localStorage.getItem(k) || 'null'); }catch(e){ return null; } },
    set(k, v){ try{ localStorage.setItem(k, JSON.stringify(v)); }catch(e){} }
  };
  // This laptop's identity for one match: phones pair with it. The epoch is
  // bumped by "Disconnect phones", which ends every earlier pairing.
  function hostRec(matchId){
    const k = 'cricketRemoteHost:' + matchId;
    let r = store.get(k);
    if(!r || typeof r.id !== 'string' || !Number.isSafeInteger(r.epoch)){ r = { id: randId(18), epoch: 1 }; store.set(k, r); }
    return r;
  }

  /* ---------------- toasts: what the panel tells the operator, the phone hears too ---------------- */
  let capturing = null;
  let rs = null;
  const origToast = window.toast;
  if(typeof origToast === 'function'){
    window.toast = function(msg){
      const text = norm(msg);
      if(capturing) capturing.push(text);
      if(text && rs && rs.connected && registeredFor) rs.emit('remoteHost:toast', { text });
      return origToast.apply(this, arguments);
    };
  }

  /* ---------------- which popup is open ---------------- */
  function overlayTitle(el){
    const h = el.querySelector('h1, h2, h3, h4');
    return norm(h ? textOf(h) : (el.getAttribute('aria-label') || '')) || 'a window';
  }
  // 🐛 The end of an over: the panel opens its next-bowler window at once and
  // the wagon wheel of the last ball a moment later — both stay open, the
  // wheel on top (z-index), so the LAPTOP asks shot → bowler. The phone was
  // sent the last open window in page order, and the next-bowler window comes
  // after the wheel in both panels' pages: the phone asked for the bowler
  // first and the shot after. The phone now gets them in the order the over
  // ends — what the ball itself still needs (wicket details, new batter, its
  // shot), then the next bowler, then the card prompt. It is read from the
  // laptop's own open windows every time, so a refresh, a reconnect or a
  // repeated message lands on the same step, and an answer meant for a later
  // step (a stale "Set bowler") finds nothing to press while the shot is open.
  const STEP_RANK = { 'ww-overlay': 2, 'newover-modal-overlay': 3, 'midover-bowler-overlay': 3, 'auto-card-modal-overlay': 4 };
  function openOverlay(){
    const list = Array.prototype.filter.call(document.querySelectorAll('[id$="overlay"].show'), el => !NOT_POPUPS.has(el.id));
    let el = null, best = Infinity;
    // lowest rank first; among equals, the last in page order (as before)
    list.forEach(x => { const r = STEP_RANK[x.id] || 1; if(r <= best){ best = r; el = x; } });
    return el ? { el, id: el.id, title: overlayTitle(el) } : null;
  }
  // The steps of an over's end, for the phone to show where it is:
  // [{ k: 'wicket'|'batter'|'shot'|'bowler', state: 'done'|'now'|'next' }] and the
  // ball they belong to. Only while the next bowler is still to be chosen.
  const FLOW_OF = { 'wd-overlay': 'wicket', 'wicket-modal-overlay': 'wicket', 'caught-modal-overlay': 'wicket', 'stumped-modal-overlay': 'wicket',
    'runout-modal-overlay': 'wicket', 'newbat-modal-overlay': 'batter', 'ww-overlay': 'shot', 'newover-modal-overlay': 'bowler' };
  const FLOW_ORDER = ['wicket', 'batter', 'shot', 'bowler'];
  let flowSeen = { id: null, steps: new Set() };
  function overEndFlow(ov){
    const open = new Set(Array.prototype.filter.call(document.querySelectorAll('[id$="overlay"].show'), el => FLOW_OF[el.id]).map(el => FLOW_OF[el.id]));
    if(!open.has('bowler')){ if(!open.size) flowSeen = { id: null, steps: new Set() }; return null; }
    const log = state.ballLog || [];
    const last = log[log.length - 1] || null;
    const id = last ? (last.deliveryId || String(log.length)) : null;
    if(flowSeen.id !== id) flowSeen = { id, steps: new Set() };
    open.forEach(k => flowSeen.steps.add(k));
    const now = ov && FLOW_OF[ov.id];
    const steps = FLOW_ORDER.filter(k => flowSeen.steps.has(k)).map(k => ({ k, state: k === now ? 'now' : open.has(k) ? 'next' : 'done' }));
    const shotFor = safe(() => (ww && ww.id) || null, null);
    return {
      steps,
      ball: last ? { id: last.deliveryId || null, over: last.over || '', kind: last.ballType || '', runs: last.runs || 0, striker: last.striker || '', strikerId: last.strikerId || '', shot: shotName(last.shot) } : null,
      shotFor
    };
  }
  // A popup that stops the next delivery until it is answered.
  function blockingOverlay(){
    const list = Array.prototype.filter.call(document.querySelectorAll('[id$="overlay"].show'),
      el => !NOT_POPUPS.has(el.id) && el.id !== 'ww-overlay' && !NONBLOCKING.has(el.id));
    const el = list[list.length - 1];
    return el ? { el, id: el.id, title: overlayTitle(el) } : null;
  }

  /* ---------------- reading the panel's own controls ----------------
     Straight off this page's DOM: headings, text, status rows, buttons (with
     their on / disabled state), on-off switches, choice groups, dropdowns,
     inputs, the wagon wheel. A control is named by its id, or its position
     inside its card; the phone hands that name back, and it is checked
     against the control's text before anything is pressed. */
  function shown(el){
    if(el.hidden) return false;
    if(el.style && (el.style.display === 'none' || el.style.visibility === 'hidden')) return false;
    const cs = window.getComputedStyle ? getComputedStyle(el) : null;
    return !(cs && (cs.display === 'none' || cs.visibility === 'hidden'));
  }
  function shownChain(el){
    for(let n = el; n && n !== document.body; n = n.parentElement) if(!(n.tagName === 'SELECT' && n._proDD) && !shown(n)) return false;
    return true;
  }
  function shownUpTo(el, root){
    for(let n = el; n; n = n.parentElement){
      if(!(n.tagName === 'SELECT' && n._proDD) && !shown(n)) return false;
      if(n === root) return true;
    }
    return true;
  }
  function textOf(el){
    let out = '';
    (function walk(n){
      for(const c of n.childNodes){
        if(c.nodeType === 3) out += ' ' + c.nodeValue;
        else if(c.nodeType === 1 && !/^(SVG|svg|KBD|STYLE|SCRIPT|SELECT|OPTION|TEMPLATE|DATALIST)$/.test(c.tagName) && shown(c)) walk(c);
      }
    })(el);
    return norm(out);
  }
  function refIn(el, root){
    if(el.id) return '#' + el.id;
    const path = [];
    for(let n = el; n && n !== root; n = n.parentElement) path.unshift(Array.prototype.indexOf.call(n.parentElement.children, n));
    return 'p:' + path.join('.');
  }
  function resolveIn(root, ref){
    if(typeof ref !== 'string' || !root) return null;
    if(ref[0] === '#'){ const el = document.getElementById(ref.slice(1)); return el && (el === root || root.contains(el)) ? el : null; }
    if(!ref.startsWith('p:')) return null;
    let n = root;
    if(ref.length > 2) for(const i of ref.slice(2).split('.')){ n = n && n.children[Number(i)]; }
    return n || null;
  }
  const isBtn = (el) => el.tagName === 'BUTTON' || /^(button|radio|tab|option)$/.test(el.getAttribute('role') || '') || el.classList.contains('wm-pill');
  const isOn = (el) => ['on', 'active', 'selected', 'sel', 'picked'].some(c => el.classList.contains(c)) || el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-checked') === 'true';
  const INTERACTIVE = 'button, input, select, textarea, [role=button], [role=radio], [role=tab], .wm-pill, #ww-svg';
  function sigOf(el){
    if(el.tagName === 'SELECT') return 'select';
    if(el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return 'input:' + (el.type || 'text');
    if(el.tagName === 'svg' || el.tagName === 'SVG') return 'svg';
    // a button is checked by its id, or its title — never by a status line under it that keeps changing
    if(el.id) return 'btn#' + el.id;
    const b = el.querySelector('b');
    return 'btn:' + textOf(b || el).slice(0, 60);
  }
  function toneOf(el){
    const c = ' ' + (el.className && el.className.baseVal == null ? el.className : '') + ' ';
    if(/ (bcg-stop) /.test(c) || /border-color:var\(--red\)/.test(el.getAttribute('style') || '')) return 'stop';
    if(/ (primary|wd-confirm) /.test(c)) return 'primary';
    if(/ (b-wicket) /.test(c)) return 'wicket';
    if(/ (b-extra) /.test(c)) return 'extra';
    if(/ (ghost|wm-cancel|ww-off) /.test(c)) return 'ghost';
    return '';
  }
  function selectItems(sel){
    if(sel._proDD && typeof sel._proDD.items === 'function'){
      const items = safe(() => sel._proDD.items(), []) || [];
      if(items.length) return items.filter(it => String(it.id) !== '').map(it => ({ v: String(it.id), l: norm(it.label), sub: it.sub ? norm(it.sub) : '' }));
    }
    return Array.prototype.filter.call(sel.options, o => o.value !== '' && !o.disabled).map(o => ({ v: o.value, l: norm(o.textContent) }));
  }
  // What a dropdown holds, for the phone's picker: players of one team (each
  // with what the panel knows — captain, keeper, bench, left-hander, at the
  // crease, bowling), the two teams, or a plain list. The values stay the
  // panel's own (a player's permanent id), so the phone never changes who is who.
  function selectMeta(opts){
    const vals = opts.map(o => String(o.v));
    if(vals.length && vals.every(v => v === 'A' || v === 'B')) return { kind: 'team', opts };
    const roster = (k) => safe(() => (typeof rosterPlayers === 'function' ? rosterPlayers(k) : []), []) || [];
    const ra = roster('A'), rb = roster('B');
    const ia = new Set(ra.map(p => String(p.id))), ib = new Set(rb.map(p => String(p.id)));
    let a = 0, b = 0;
    vals.forEach(v => { if(ia.has(v)) a++; if(ib.has(v)) b++; });
    if(!a && !b) return { kind: 'list', opts };
    const key = a >= b ? 'A' : 'B';
    const t = (key === 'A' ? state.teamA : state.teamB) || {};
    const byId = new Map((key === 'A' ? ra : rb).map(p => [String(p.id), p]));
    const s = state || {};
    const same = (x, p) => x && p && x.id && String(x.id) === String(p.id);
    return { kind: 'player', team: { name: t.name || '', short: t.short || '', color: t.color || '' }, side: key === s.battingTeam ? 'bat' : 'bowl', opts: opts.map(o => {
      const p = byId.get(String(o.v));
      if(!p) return o;
      const tags = [];
      if(t.captainId && String(t.captainId) === String(p.id)) tags.push('C');
      if(t.wkId && String(t.wkId) === String(p.id)) tags.push('WK');
      if(same(s.striker, p)) tags.push('On strike'); else if(same(s.nonStriker, p)) tags.push('Non-striker');
      if(same(s.bowler, p)) tags.push('Bowling');
      if(p.isXI === false) tags.push('Bench');
      if(p.hand === 'L') tags.push('LHB');
      // the name without the panel's " (C)" / " (WK)" badge — the tags carry it
      return Object.assign({}, o, { l: norm(p.name) || o.l, tags });
    }) };
  }
  function placeholderOf(sel){
    const first = sel.options[0];
    return first && first.value === '' ? norm(first.textContent) : '';
  }
  // A styled dropdown's own prompt ("— choose bowler —"): what its button
  // shows while nothing is chosen. Remembered, because once a player is
  // picked the button shows the name instead.
  function proPlaceholder(sel, opts){
    const dd = sel._proDD;
    const shownText = norm(safe(() => dd.trigger.textContent, '') || '');
    if(!sel.value && shownText && !opts.some(o => o.l === shownText || norm(o.l) === shownText)) sel._crPh = shownText;
    return sel._crPh || placeholderOf(sel) || '— choose —';
  }
  // A card's title without its "— note" tail.
  function cardTitle(card){
    const h = card && card.querySelector(':scope > h2, :scope > div > h2');
    if(!h) return '';
    const c = h.cloneNode(true);
    c.querySelectorAll('.note, span[id]').forEach(n => n.remove());
    return norm(c.textContent);
  }
  // Reads one or more roots (cards, rows or single buttons) into items.
  // A ref is "<root index>|<ref inside that root>".
  function serialize(roots, exclude){
    const items = [];
    let tooBig = false;
    const push = (it) => { if(items.length >= 260){ tooBig = true; return; } items.push(it); };
    const ex = exclude || new Set();
    roots.forEach((root, ri) => {
      // a root the laptop does not show (its card or a parent is hidden — e.g.
      // tournament controls in Single Match mode) is not on the phone either
      if(!root || !shownChain(root)) return;
      const R = (el) => ri + '|' + refIn(el, root);
      function visit(c){
        if(tooBig || ex.has(c)) return;
        if(c.tagName === 'SELECT' && c._proDD){
          if(c._proDD.wrap && !shown(c._proDD.wrap)) return;
          const opts = selectItems(c);
          push(Object.assign({ k: 's', ref: R(c), sig: 'select', value: c.value, ph: proPlaceholder(c, opts), dis: !!c.disabled }, selectMeta(opts)));
          return;
        }
        if(c.classList && c.classList.contains('pro-dd')) return;      // shown above, as its select
        if(/^(SCRIPT|STYLE|TEMPLATE|DATALIST|A)$/.test(c.tagName) || !shown(c)) return;
        if(c.id === 'ww-svg'){
          // id: the delivery this wheel is for — a pick for any other ball is refused
          push({ k: 'ww', ref: R(c), zones: wwZones(), boundary: c.classList.contains('boundary'), id: safe(() => (ww && ww.id) || null, null), hand: safe(() => (ww && ww.hand) || 'R', 'R'), ball: wwBall(), hist: wwHist() });
          return;
        }
        if(c.tagName === 'svg' || c.tagName === 'SVG') return;
        if(c.tagName === 'H2' && c.parentElement && (c.parentElement === root && root.classList.contains('card') || c.parentElement.parentElement === root && root.classList.contains('card'))) return;   // the card title is the section's name
        if(c.getAttribute('role') === 'radiogroup'){
          const opts = Array.prototype.filter.call(c.querySelectorAll('[role=radio]'), b => shown(b)).map(b => ({ ref: R(b), sig: sigOf(b), text: textOf(b), on: isOn(b), dis: !!b.disabled || b.getAttribute('aria-disabled') === 'true' }));
          const lbId = c.getAttribute('aria-labelledby');
          const label = norm(c.getAttribute('aria-label') || (lbId && $(lbId) ? textOf($(lbId)) : ''));
          // its label already went out as text just before: once is enough
          const prev = items[items.length - 1];
          if(label && prev && prev.k === 't' && prev.text.toLowerCase() === label.toLowerCase()) items.pop();
          if(opts.length) push({ k: 'seg', label, opts });
          for(const x of c.children) if(x.getAttribute('role') !== 'radio') visit(x);
          return;
        }
        if(isBtn(c)){
          const label = textOf(c);
          if(!label) return;
          const b = c.querySelector('b'), sm = c.querySelector('small'), ico = c.querySelector('.bcg-ico');
          const it = { k: 'b', ref: R(c), sig: sigOf(c), text: label, on: isOn(c), dis: !!c.disabled || c.getAttribute('aria-disabled') === 'true', tone: toneOf(c) };
          if(b){ it.title = textOf(b); it.sub = sm ? textOf(sm) : ''; it.ico = ico ? textOf(ico) : ''; it.tile = true; }
          push(it);
          return;
        }
        if(c.tagName === 'SELECT'){
          push(Object.assign({ k: 's', ref: R(c), sig: 'select', value: c.value, ph: placeholderOf(c), dis: !!c.disabled }, selectMeta(selectItems(c))));
          return;
        }
        if(c.tagName === 'INPUT' || c.tagName === 'TEXTAREA'){
          const type = (c.type || 'text').toLowerCase();
          if(type === 'password' || type === 'hidden' || type === 'file' || type === 'color') return;
          if(type === 'checkbox' || type === 'radio'){
            const lab = c.closest('label');
            let text = lab ? textOf(lab) : norm(c.getAttribute('aria-label') || '');
            // a bare box in a row (a squad player's XI tick): named by the row's name field and the box's own title
            if(!text){ const nm = c.parentElement && c.parentElement.querySelector('input[type=text]'); text = [nm && norm(nm.value), norm(c.title).replace(/\s*\(.*$/, '')].filter(Boolean).join(' — '); }
            push({ k: 'tg', ref: R(c), sig: sigOf(c), on: !!c.checked, text, radio: type === 'radio', dis: !!c.disabled });
          } else {
            push({ k: 'i', ref: R(c), sig: sigOf(c), value: String(c.value || '').slice(0, 200), ph: c.placeholder || '', num: type === 'number', dis: !!c.disabled });
          }
          return;
        }
        // one switch + its words (a .toggle-row, a <label> with text): one item
        const controls = c.querySelectorAll('input, button, select, textarea');
        if(controls.length === 1 && controls[0].type === 'checkbox' && shown(controls[0].closest('label') || controls[0])){
          const inp = controls[0];
          push({ k: 'tg', ref: R(inp), sig: sigOf(inp), on: !!inp.checked, text: textOf(c), dis: !!inp.disabled });
          return;
        }
        if(/^H[1-4]$/.test(c.tagName)){ const t = textOf(c); if(t) push({ k: 'h', text: t }); return; }
        const interactive = c.querySelector(INTERACTIVE + ', h1, h2, h3, h4');
        if(!interactive){
          const cs = window.getComputedStyle ? getComputedStyle(c) : null;
          const kids = Array.prototype.filter.call(c.children, x => shown(x));
          // the panel's stat tiles (Bowler / Overs / Maidens / Runs / Wickets):
          // label + value pairs, a full-width tile kept full width
          if(c.classList && c.classList.contains('stat-grid')){
            const rows = kids.filter(x => x.querySelector('.k') && x.querySelector('.v'))
              .map(x => [textOf(x.querySelector('.k')), textOf(x.querySelector('.v')), /grid-column:\s*1\s*\/\s*-1/.test(x.getAttribute('style') || '') ? 1 : 0]);
            if(rows.length){ push({ k: 'kv', look: 'tiles', rows }); return; }
          }
          // a label / value grid (Recording ● Active, Buffer ● 12 s, …)
          if(cs && cs.display === 'grid' && kids.length >= 2 && kids.length % 2 === 0 && kids.every(x => !x.children.length || x.querySelector('b, small'))){
            const rows = [];
            for(let i = 0; i < kids.length; i += 2) rows.push([textOf(kids[i]), textOf(kids[i + 1])]);
            push({ k: 'kv', rows });
            return;
          }
          const t = textOf(c);
          if(t){
            const cls = String(c.className || '');
            const small = /font-size:\s*1[01](\.\d+)?px/.test(c.getAttribute('style') || '') && /opacity/.test(c.getAttribute('style') || '');
            const it = { k: 't', text: t.slice(0, 600), tone: c.getAttribute('role') === 'status' ? (c.classList.contains('on') ? 'air' : 'status') : /shortcut-hint|hint/.test(cls) || small || t.length > 160 ? 'hint' : /err|warn|bad/.test(cls) ? 'warn' : /preview|summary|note|sub|ctx|status|result/.test(cls) ? 'note' : '' };
            const dot = c.querySelector('.dot') || (c.classList.contains('dot') ? c : null);
            if(dot) it.dot = dot.classList.contains('on');
            push(it);
          }
          return;
        }
        for(const x of c.children) visit(x);
      }
      visit(root);
    });
    return { items, tooBig };
  }
  // The wagon wheel's regions as the laptop draws them (right/left-hander).
  function wwZones(){
    return safe(() => {
      if(typeof WW_ZONES === 'undefined' || typeof wwRange !== 'function' || typeof ww === 'undefined' || !ww) return [];
      return WW_ZONES.map(z => { const [a0, a1] = wwRange(z, ww.hand); return { id: z.id, a0, a1, inner: z.inner, deep: z.deep }; });
    }, []);
  }
  // The ball the wheel is open for, as the laptop's wheel heads it (who, off
  // whom, what it was worth) — read only, for the phone's heading.
  function wwBall(){
    return safe(() => {
      if(typeof ww === 'undefined' || !ww || typeof wwEntry !== 'function') return null;
      const e = wwEntry(ww.id); if(!e) return null;
      return { over: String(e.over || ''), bat: String(e.striker || ''), bowl: String(e.bowler || ''),
        runs: typeof wwRunsText === 'function' ? String(wwRunsText(e)) : '',
        six: typeof wwIsSix === 'function' ? !!wwIsSix(e) : false, boundary: typeof wwIsBoundary === 'function' ? !!wwIsBoundary(e) : false };
    }, null);
  }
  // This batter's earlier shots in these innings (the spots saved on the ball
  // log, in field units), so the phone can show them faintly — read only.
  function wwHist(){
    return safe(() => {
      if(typeof ww === 'undefined' || !ww || typeof wwEntry !== 'function') return [];
      const e = wwEntry(ww.id); if(!e) return [];
      const same = (b) => b && b !== e && b.shot && isFinite(b.shot.x) && isFinite(b.shot.y) && b.innings === e.innings && b.battingTeam === e.battingTeam
        && (e.strikerId && b.strikerId ? b.strikerId === e.strikerId : !!e.striker && b.striker === e.striker);
      return (state.ballLog || []).filter(same).slice(-36).map(b => ({
        x: Math.round(b.shot.x * 1000) / 10, y: Math.round(b.shot.y * 1000) / 10,
        k: typeof wwIsSix === 'function' && wwIsSix(b) ? 6 : typeof wwIsBoundary === 'function' && wwIsBoundary(b) ? 4 : (b.runs || 0) }));
    }, []);
  }
  // a saved shot in words, as the wheel names it ("Deep cover", "Point")
  function shotName(sh){
    if(!sh || !sh.zone) return '';
    const z = safe(() => (typeof WW_ZONES !== 'undefined' ? WW_ZONES.find(q => q.id === sh.zone) : null), null);
    return z ? String((sh.depth === 'inner' ? z.inner : z.deep) || sh.zone) : String(sh.zone);
  }
  function serializeOverlay(ov){
    const s = serialize([ov.el]);
    return s.tooBig ? { id: ov.id, title: ov.title, tooBig: true } : { id: ov.id, title: ov.title, items: s.items };
  }

  /* ---------------- the panel's cards the phone gets ----------------
     Each is the panel's own card (or rows / buttons of it), read as it is.
     tab: gfx = GRAPHICS, clip = CLIPPER, match = MATCH. */
  const up = (el, n) => { let x = el; for(let i = 0; x && i < (n || 1); i++) x = x.parentElement; return x; };
  const SECTIONS = [
    { id: 'scorebug', tab: 'gfx', icon: '📺', title: 'Score Bug', roots: () => [up($('visible-toggle'), 2)] },
    // the toss result itself (who won, what they chose) — the Toss graphic shows it
    { id: 'toss', tab: 'gfx', icon: '🪙', roots: () => [$('card-toss')] },
    { id: 'bcg', tab: 'gfx', icon: '🎬', roots: () => [$('card-broadcast-graphics')] },
    { id: 'playercards', tab: 'gfx', icon: '🧑', title: 'Player & Bowler Cards', roots: () => [$('card-live-players')] },
    { id: 'statcards', tab: 'gfx', icon: '🃏', roots: () => [$('card-stat-cards')] },
    { id: 'summary', tab: 'gfx', icon: '📊', roots: () => [$('card-summary-graphics')] },
    { id: 'milestones', tab: 'gfx', icon: '⚡', roots: () => [$('card-milestone-trigger')] },
    { id: 'tournament', tab: 'gfx', icon: '🏆', title: 'Tournament Graphics',
      // the history / points views only — never the Matches list (Resume / Delete stay on the laptop)
      roots: () => [up($('view-player-history-btn')), $('view-points-table-btn'),
        safe(() => (['player', 'team', 'points'].includes(historyPanelView) ? $('league-matches-list') : null), null)] },
    { id: 'recording', tab: 'clip', icon: '🎥', roots: () => [$('card-recording')],
      exclude: () => [up($('connect-drive-btn')), up($('drive-folder-link'), 2), $('rec-data-root-input'), $('rec-data-root-browse-btn'),
        $('rec-data-root-save-btn'), $('ce-clip-jobs-list'), $('clip-jobs-list'), $('rec-resolution-select') && $('rec-resolution-select').closest('label')] },
    { id: 'clipper', tab: 'clip', icon: '✂️', roots: () => (PANEL === 'panel' ? [$('card-clipper-helper')] : []),
      exclude: () => [$('clipper-first'), $('clip-jobs-list'), $('clipper-open-btn')] },
    { id: 'tossm', tab: 'match', icon: '🪙', roots: () => [$('card-toss')] },
    // who is in each XI (the Playing XI graphic shows it) — removing / renaming players stays on the laptop
    { id: 'squads', tab: 'match', icon: '🧑‍🤝‍🧑', roots: () => [$('card-team-squads')],
      exclude: () => Array.from(document.querySelectorAll('#card-team-squads .remove-player-btn, #card-team-squads .squad-import-btn, #card-team-squads .squad-player-row input[type=text], #card-team-squads .player-id-badge')) },
    { id: 'crease', tab: 'match', icon: '👥', roots: () => [$('card-players')] },
    { id: 'bowler', tab: 'match', icon: '🎯', roots: () => [$('card-bowler')] },
    { id: 'newbat', tab: 'match', icon: '🆕', roots: () => [$('card-new-batsman')] },
    { id: 'events', tab: 'match', icon: '🩹', title: 'Match Events', roots: () => [$('lc-retired-btn'), $('lc-penalty-btn'), $('lc-impact-btn'), $('freehit-banner'), $('so-bar'), $('edit-scorecard-btn')] },
    // ▶ the end of Match Setup: its review and Start Match (teams, logos, format stay on the laptop)
    { id: 'start', tab: 'match', icon: '▶️', title: 'Start Match', roots: () => [up($('ms-start'))] },
    // 📅 what changes during a match: the venue, the YouTube link(s) — one per day in a Test — and the DAY on the overlay
    { id: 'daystream', tab: 'match', icon: '📅', title: 'Day, Venue & Stream', roots: () => [document.querySelector('label[for="venue"]'), $('venue'),
      document.querySelector('label[for="stream-url"]'), up($('stream-url')), $('stream-days'), document.querySelector('label[for="day-label"]'), $('day-label') ? up($('day-label')) : null] },
    // 💾 saving to the tournament, the innings check, the reports (made and saved on this laptop) — Reset stays on the laptop
    { id: 'reports', tab: 'match', icon: '📄', title: 'Save, Reports & Checks', roots: () => [$('save-match-league-btn'), $('reconcile-btn'), $('reconcile-out'),
      $('download-match-excel-btn'), $('mr-pdf-btn'), $('mr-both-btn'), $('mr-auto') ? $('mr-auto').closest('.toggle-row') || $('mr-auto') : null, $('download-tournament-excel-btn')] },
    // 🔴 Panel 3's YouTube live: health, GO LIVE / STOP / lower quality — the stream key, URL and devices stay on the laptop
    { id: 'live', tab: 'clip', icon: '🔴', title: 'Live Stream (YouTube)', roots: () => (PANEL === 'panel3' ? [$('ls-health-grid'), $('ls-cannot-start'), $('start-live-btn'), $('stop-live-btn'), $('ls-stream-health')] : []) },
    { id: 'innings', tab: 'match', icon: '🔁', title: 'Innings', roots: () => ['next-innings-btn', 'declare-btn', 'stumps-btn', 'resume-day-btn', 'draw-btn'].map($) }
  ];
  const SEC = Object.fromEntries(SECTIONS.map(s => [s.id, s]));
  function secRoots(sec){ return (safe(() => sec.roots(), []) || []).map(r => r || null); }
  function secExclude(sec){ return new Set((safe(() => (sec.exclude ? sec.exclude() : []), []) || []).filter(Boolean)); }
  function readSection(sec){
    const roots = secRoots(sec);
    if(!roots.some(r => r && shownChain(r))) return null;
    const s = serialize(roots, secExclude(sec));
    if(!s.items.length) return null;
    const first = roots.find(r => r && r.classList && r.classList.contains('card'));
    // (the card's own leading emoji gives way to the section icon)
    const title = (sec.title || cardTitle(first) || sec.id).replace(/^[^\p{L}\p{N}]+/u, '') || sec.id;
    return { id: sec.id, tab: sec.tab, icon: sec.icon, title, items: s.items, tooBig: s.tooBig || undefined };
  }
  // A control of a section, as a ready-made command for the phone.
  function secAct(secId, el, op, value){
    const sec = SEC[secId];
    if(!sec || !el) return null;
    const roots = secRoots(sec);
    const i = roots.findIndex(r => r && (r === el || r.contains(el)));
    if(i < 0) return null;
    const a = { t: 'ui', sec: secId, ref: i + '|' + refIn(el, roots[i]), sig: sigOf(el), op: op || 'click' };
    if(value !== undefined) a.value = value;
    return a;
  }

  /* ---------------- what is on air right now ----------------
     From what the panel itself holds: the Broadcast Graphics state (kept by
     the server, rendered on this card), the switches that put cards on the
     overlay, the active player card, the tournament cards. Each comes with
     the panel's own control that takes it off. */
  function onAirList(){
    const L = [];
    const vis = $('visible-toggle');
    if(vis && vis.checked) L.push({ id: 'scorebug', label: 'Scorecard (score bug)', act: secAct('scorebug', vis, 'set', false) });
    // each Broadcast Graphics tile takes its own graphic off again
    document.querySelectorAll('#card-broadcast-graphics .bcg-btn.on').forEach(b => {
      L.push({ id: b.id, label: textOf(b.querySelector('b') || b), act: secAct('bcg', b, 'click') });
    });
    const toggles = [['player-stat-toggle', 'Player stat card', 'player'], ['bowler-stat-toggle', 'Bowler stat card', 'bowler'], ['team-stat-toggle', 'Team stats card', 'team']];
    toggles.forEach(([id, label]) => { const t = $(id); if(t && t.checked) L.push({ id, label, act: secAct('statcards', t, 'set', false) }); });
    const kind = state.activeCardKind, hideBtn = $('hide-current-card-btn');
    const shadowed = toggles.some(([id, , k]) => k === kind && $(id) && $(id).checked);
    if(kind && hideBtn && !hideBtn.disabled && !shadowed) L.push({ id: 'activecard', label: norm(state.activeCardLabel) || 'Player card', act: secAct('playercards', hideBtn, 'click') });
    if(state.showPointsTableCard) L.push({ id: 'points', label: 'Points table', act: { t: 'gfxoff', id: 'points' } });
    if(state.showPlayerHistoryCard) L.push({ id: 'playerhistory', label: 'Player history' + (state.playerHistoryOverlayName ? ' · ' + state.playerHistoryOverlayName : ''), act: { t: 'gfxoff', id: 'playerhistory' } });
    if(state.showTeamHistoryCard) L.push({ id: 'teamhistory', label: 'Team history' + (state.teamHistoryOverlayName ? ' · ' + state.teamHistoryOverlayName : ''), act: { t: 'gfxoff', id: 'teamhistory' } });
    return L;
  }
  // Every graphic this panel sends to the overlay, from either device —
  // the phone's "sent ✓" line for graphics the overlay times out by itself.
  const GFX_EVENTS = {
    cricketInningsSummary: 'Innings Summary — on air', cricketHideInningsSummary: 'Innings Summary — off air',
    cricketMatchSummary: 'Match Summary — on air', cricketHideMatchSummary: 'Match Summary — off air',
    cricketPlayerStat: 'Player stat card — on air', cricketHidePlayerStat: 'Player stat card — off air',
    cricketBowlerStat: 'Bowler stat card — on air', cricketHideBowlerStat: 'Bowler stat card — off air',
    cricketTeamStat: 'Team stats — on air', cricketHideTeamStat: 'Team stats — off air',
    cricketPlayerHistory: 'Player history — on air', cricketHidePlayerHistory: 'Player history — off air',
    cricketTeamHistory: 'Team history — on air', cricketHideTeamHistory: 'Team history — off air',
    cricketPointsTable: 'Points table — on air', cricketHidePointsTable: 'Points table — off air',
    cricketOverSummary: 'Over summary', cricketEvent: 'Animation', cricketGraphic: 'Broadcast graphic'
  };
  const gfxLog = [];
  const SP = io.Socket && io.Socket.prototype;
  if(SP && typeof SP.emit === 'function' && !SP.__crWrapped){
    const emit0 = SP.emit;
    SP.__crWrapped = true;
    SP.emit = function(ev, data){
      try{
        // the overlay just got the new state — the phones get theirs in the same breath
        // (sent whole, or as only what changed: 'ls:up', see /live-sync.js)
        if(this !== rs && (ev === 'updateCricketScore' || (ev === 'ls:up' && data && data.k === 'cricket') || GFX_EVENTS[ev])) schedulePublish();
        if(this !== rs && GFX_EVENTS[ev]){
          let label = GFX_EVENTS[ev];
          if(ev === 'cricketEvent'){ const e = (data && data.event) || data || {}; label = '⚡ ' + (norm(e.text || e.kind) || 'Animation'); }
          if(ev === 'cricketGraphic'){ const d = data || {}; label = '🎬 ' + norm([d.action || d.cmd || d.type, d.mode || d.kind].filter(Boolean).join(' ')) || label; }
          const lastSame = gfxLog.find(x => x.label === label);
          if(!lastSame || Date.now() - lastSame.at > 8000){
            gfxLog.unshift({ label, at: Date.now(), from: capturing ? 'phone' : 'laptop' });
            gfxLog.length = Math.min(gfxLog.length, 10);
          }
        }
      }catch(e){}
      return emit0.apply(this, arguments);
    };
  }

  /* ---------------- clips: from request to "saved on the laptop" ----------------
     Every POST this panel makes to its local Clipper (localhost:5005) or
     Stream Engine (127.0.0.1:5006) /clip is noted with its clip id; the
     job is then followed through the same engine's own job record. The
     phone's "Clip Done!" comes only from that record saying the file is
     cut and saved. */
  const clipJobs = new Map();   // clipId -> job
  const nativeFetch = window.fetch;
  const isClipEngine = (u) => (u.hostname === '127.0.0.1' && u.port === '5006') || (u.hostname === 'localhost' && u.port === '5005');
  const PROCESSING = ['WAITING', 'WAITING_FOR_POSTROLL', 'QUEUED', 'CUTTING', 'CUT_RETRY', 'PENDING', 'STARTED'];
  const FAILED = ['CUT_FAILED', 'FAILED_PERMANENT', 'FAILED'];
  const UPLOADED = ['COMPLETE', 'SYNC_COMPLETE'];
  function stageOf(job){
    const st = String(job.syncStatus || job.status || '').toUpperCase();
    if(UPLOADED.includes(st)) return 'uploaded';
    if(FAILED.includes(st)) return job.localSaved || job.localPath || job.localFilePath ? 'saved' : 'failed';
    if(PROCESSING.includes(st)) return 'processing';
    if(job.localSaved || st) return 'saved';   // LOCAL_SAVED, LOCAL_ONLY, FORWARDING, SENDING, SENT, OFFLINE_PENDING, …
    return 'processing';
  }
  function ballLabel(meta){
    if(!meta) return '';
    const over = meta.over != null && meta.ballInOver != null ? `${meta.over}.${meta.ballInOver}` : '';
    return [over, meta.striker].filter(Boolean).join(' · ');
  }
  function noteClipRequest(body){
    const clipId = String(body.clipId || '');
    if(!clipId) return null;
    let job = clipJobs.get(clipId);
    if(!job){
      job = { clipId, eventType: String(body.eventType || 'CLIP').toUpperCase(), label: ballLabel(body.ballMeta), t0: Number(body.timestamp) || Date.now(),
        origin: capturing ? 'phone' : 'laptop', stage: 'requested', status: '', error: '', at: Date.now() };
      clipJobs.set(clipId, job);
      while(clipJobs.size > 40) clipJobs.delete(clipJobs.keys().next().value);
    }
    return job;
  }
  function setStage(job, stage, error){
    if(job.stage === stage && (error || '') === job.error) return;
    if(job.stage === 'uploaded' || (job.stage === 'saved' && stage === 'processing')) return;
    job.stage = stage; job.error = error || ''; job.changedAt = Date.now();
    if(stage === 'saved' && !job.doneAt) job.doneAt = Date.now();
  }
  if(typeof nativeFetch === 'function'){
    window.fetch = function(input, init){
      let job = null;
      try{
        const url = new URL(typeof input === 'string' ? input : (input && input.url) || '', location.href);
        if(init && /^post$/i.test(init.method || '') && isClipEngine(url) && url.pathname === '/clip'){
          job = noteClipRequest(JSON.parse(init.body || '{}'));
        }
      }catch(e){}
      const p = nativeFetch.apply(this, arguments);
      if(job){
        Promise.resolve(p).then(r => (r && typeof r.clone === 'function' ? r.clone() : r).json()).then(res => {
          if(res && res.success === false && !res.duplicate) setStage(job, 'failed', res.error || 'The clipper did not accept the clip');
          else if(job.stage === 'requested' || job.stage === 'waiting') setStage(job, 'processing');
          pollClipsSoon();
        }).catch(() => {
          // Panel 1 keeps the request in its clip outbox and re-sends it; Panel 3 cannot start it.
          setStage(job, PANEL === 'panel' ? 'waiting' : 'failed', PANEL === 'panel' ? 'Clipper Helper not reachable — kept, will be sent when it is back' : 'Local Stream Engine not reachable — clip could not be started');
        });
      }
      return p;
    };
  }
  let clipPollTimer = null, clipPolling = false;
  function pollClipsSoon(){ clearTimeout(clipPollTimer); clipPollTimer = setTimeout(pollClips, 600); }
  async function pollClips(){
    if(clipPolling) return;
    const live = [...clipJobs.values()].filter(j => ['requested', 'processing', 'waiting'].includes(j.stage) || (j.stage === 'saved' && Date.now() - (j.doneAt || 0) < 180000));
    if(!live.length) return;
    clipPolling = true;
    try{
      if(PANEL === 'panel3'){
        for(const j of live){
          let job = safe(() => { const u = clipUiJobs.get(j.clipId); return u && u.job; }, null);
          if(!job){
            const r = await nativeFetch.call(window, `${STREAM_ENGINE_URL}/clip-jobs/${encodeURIComponent(j.clipId)}`).then(x => x.json()).catch(() => null);
            job = r && r.success && r.job;
          }
          if(job){ j.status = job.status || ''; setStage(j, stageOf(job), stageOf(job) === 'failed' ? (job.error || 'Clip failed') : ''); }
        }
      } else {
        const m = String(mid()).replace(/[^a-zA-Z0-9_-]/g, '');
        const r = await nativeFetch.call(window, `${CLIPPER_HELPER_URL}/clip-jobs?limit=25${m ? `&matchId=${encodeURIComponent(m)}` : ''}`).then(x => x.json()).catch(() => null);
        const byId = new Map(((r && r.jobs) || []).map(x => [x.clipId, x]));
        for(const j of live){
          const job = byId.get(j.clipId);
          if(job){ j.status = job.syncStatus || job.status || ''; setStage(j, stageOf(job), stageOf(job) === 'failed' ? (job.error || 'Clip failed') : ''); }
        }
      }
      // a request that never became a job on the laptop
      live.forEach(j => { if(j.stage === 'requested' && Date.now() - j.at > 20000) setStage(j, 'failed', 'The clipper never started this clip'); });
    } finally { clipPolling = false; }
    clipPollTimer = setTimeout(pollClips, 1200);
  }
  function dotOn(id){ const d = $(id); return !!(d && d.classList.contains('on')); }
  function clipperStatus(){
    if(PANEL === 'panel3'){
      return {
        engine: { name: 'Stream Engine', on: dotOn('ce-engine-dot'), text: norm($('ce-engine-status') && $('ce-engine-status').textContent) },
        // the panel writes "● RECORDING" (capitals) while it records, "● Not recording" when it does not
        rec: { on: dotOn('rec-dot') || /\bRECORDING\b/.test(norm($('rec-status') && $('rec-status').textContent)), text: norm($('rec-status') && $('rec-status').textContent) },
        path: norm($('rec-data-root-status') && $('rec-data-root-status').textContent),
        rows: [['Buffer', 'ce-buffer'], ['Clip worker', 'ce-worker'], ['Cloudflare', 'ce-cloudflare'], ['Recording file', 'rec-duration']].map(([l, id]) => [l, norm($(id) && $(id).textContent)]).filter(r => r[1] && r[1] !== '—')
      };
    }
    return {
      engine: { name: 'Clipper Helper', on: dotOn('clipper-status-dot'), text: norm($('clipper-status-text') && $('clipper-status-text').textContent) },
      rec: { on: dotOn('rec-dot'), text: norm($('rec-status') && $('rec-status').textContent) },
      path: '', rows: []
    };
  }
  function clipsPart(){
    const jobs = [...clipJobs.values()].sort((a, b) => b.at - a.at).slice(0, 15)
      .map(j => ({ clipId: j.clipId, eventType: j.eventType, label: j.label, t0: j.t0, origin: j.origin, stage: j.stage, status: j.status, error: j.error, at: j.at, doneAt: j.doneAt || null }));
    return { jobs, status: clipperStatus(), canHighlight: !!($('save-highlight-btn') || $('highlight-btn')) };
  }

  /* ---------------- the match, as the phone shows it ---------------- */
  function teamOf(t){
    const logo = t && typeof t.logoUrl === 'string' && (/^https?:\/\//.test(t.logoUrl) || (/^data:image\//.test(t.logoUrl) && t.logoUrl.length < 90000)) ? t.logoUrl : '';
    return { name: (t && t.name) || '', short: (t && t.short) || '', color: (t && t.color) || '', logo };
  }
  function batterOf(p){ return p && p.name ? { name: p.name, runs: p.runs || 0, balls: p.balls || 0, fours: p.fours || 0, sixes: p.sixes || 0 } : null; }
  function summary(){
    const s = state || {};
    const bk = s.battingTeam === 'B' ? 'B' : 'A';
    const score = s.score || {};
    const b = s.bowler || {};
    const log = s.ballLog || [];
    const last = log[log.length - 1];
    const ov = openOverlay();
    const crr = safe(() => calcCRR(), null), rrr = safe(() => calcRRR(), null);
    return {
      v: 2, panel: PANEL, matchId: mid(),
      online: !!(typeof socket !== 'undefined' && socket && socket.connected),
      bat: teamOf(bk === 'A' ? s.teamA : s.teamB), bowl: teamOf(bk === 'A' ? s.teamB : s.teamA), battingKey: bk,
      runs: score.runs || 0, wkts: score.wickets || 0,
      overs: safe(() => fmtOvers(score.overs || 0, score.balls || 0), `${score.overs || 0}.${score.balls || 0}`),
      maxOvers: s.oversPerInnings || null, innings: s.inningsNumber || 1,
      target: s.target || null,
      crr: typeof crr === 'number' && isFinite(crr) ? crr.toFixed(2) : null,
      rrr: typeof rrr === 'number' && isFinite(rrr) ? rrr.toFixed(2) : null,
      ballsLeft: safe(() => calcBallsLeft(), null),
      striker: batterOf(s.striker), nonStriker: batterOf(s.nonStriker),
      bowler: b.name ? { name: b.name, figs: `${b.overs || 0}.${b.balls || 0}-${b.maidens || 0}-${b.runs || 0}-${b.wickets || 0}` } : null,
      thisOver: (s.thisOver || []).slice(-14).map(x => String(x)),
      freeHit: !!s.freeHit,
      inningsOver: !!safe(() => isInningsOver(), false),
      off: BALL_KINDS.filter(k => { const el = document.querySelector(`[data-ball="${k}"]`); return !el || el.disabled; }),
      quick: Object.keys(QUICK).filter(k => { const el = $(QUICK[k]); return el && !el.disabled && shown(el); }),
      last: last ? Object.assign({ id: last.deliveryId || null, over: last.over || '', n: log.length,
        kind: last.ballType || '', runs: last.runs || 0, wkt: !!last.isWicket, striker: last.striker || '', bowler: last.bowler || '' }, byOf(last.deliveryId)) : { id: null, over: '', n: 0 },
      hl: { asks: document.querySelectorAll('#hl-prompts .hl-prompt').length, pending: safe(() => pendingHighlights.length, 0) },
      busy: ov && !MIRROR.has(ov.id) ? ov.title : null,
      rev: rev()
    };
  }
  function matchPart(){
    const s = state || {};
    const bk = s.battingTeam === 'B' ? 'B' : 'A', wk = bk === 'A' ? 'B' : 'A';
    const inn = s.inningsNumber || 1;
    const bat = ((s.battingCard && s.battingCard[bk]) || []).filter(r => (r.inningsNo || inn) === inn).map(r => ({ name: r.name, runs: r.runs || 0, balls: r.balls || 0, fours: r.fours || 0, sixes: r.sixes || 0, how: r.out ? norm(r.howOut) : '' }));
    [s.striker, s.nonStriker].forEach((p, i) => {
      if(p && p.name && !bat.some(r => r.name === p.name)) bat.push({ name: p.name, runs: p.runs || 0, balls: p.balls || 0, fours: p.fours || 0, sixes: p.sixes || 0, how: '' });
      const row = p && bat.find(r => r.name === p.name && !r.how);
      if(row){ Object.assign(row, { runs: p.runs || 0, balls: p.balls || 0, fours: p.fours || 0, sixes: p.sixes || 0, crease: i === 0 ? 'striker' : 'non-striker' }); }
    });
    const bowl = ((s.bowlingCard && s.bowlingCard[wk]) || []).filter(r => (r.inningsNo || inn) === inn).map(r => ({ name: r.name, o: `${r.overs || 0}.${r.balls || 0}`, m: r.maidens || 0, r: r.runs || 0, w: r.wickets || 0 }));
    const b = s.bowler || {};
    if(b.name){
      const row = bowl.find(r => r.name === b.name);
      const live = { name: b.name, o: `${b.overs || 0}.${b.balls || 0}`, m: b.maidens || 0, r: b.runs || 0, w: b.wickets || 0, now: true };
      if(row) Object.assign(row, live); else bowl.push(live);
    }
    const tossWinner = s.toss && (s.toss.winner === 'A' ? s.teamA : s.toss.winner === 'B' ? s.teamB : null);
    return {
      matchId: mid(), title: norm(s.matchTitle) || (s.matchNo ? `Match ${s.matchNo}` : ''), stage: s.matchStage || '',
      tournament: norm(s.matchLeague || s.leagueName || ''), venue: norm(s.venue), format: s.format || '', overs: s.oversPerInnings || null,
      date: s.matchDate || '', innings: inn, battingKey: bk, target: s.target || null,
      teamA: teamOf(s.teamA), teamB: teamOf(s.teamB),
      toss: tossWinner ? `${tossWinner.name || tossWinner.short} won the toss · chose to ${s.toss.decision === 'BOWL' ? 'bowl' : 'bat'}` : '',
      archive: (s.inningsArchive || []).map(a => ({ no: a.no, team: a.team, score: `${a.runs}/${a.wickets}`, overs: a.overs })),
      batting: bat, bowling: bowl,
      extras: s.extras && s.extras[bk] ? s.extras[bk] : null,
      partnership: { runs: s.partnershipRuns || 0, balls: s.partnershipBalls || 0 },
      // the links the laptop shows (overlay for vMix/OBS, public scorecard, LED) — copied / shared on the phone
      links: ['overlay', 'scorecard', 'led'].map(k => ({ k, url: norm($(k + '-link') && $(k + '-link').value) })).filter(x => /^https?:\/\//.test(x.url)),
      lastBall: (() => { const l = s.ballLog || []; const e = l[l.length - 1]; return e ? { over: e.over || '', kind: e.ballType || '', runs: e.runs || 0, wicket: !!e.isWicket, striker: e.striker || '', bowler: e.bowler || '' } : null; })()
    };
  }

  /* ---------------- carrying out a command ---------------- */
  const fail = (error, message) => ({ ok: false, error, message });
  function press(el){
    if(!el) return fail('missing', 'That control is not on the laptop panel.');
    if(el.disabled) return fail('disabled', 'That button is switched off on the laptop right now.');
    el.click();
    return { ok: true };
  }
  function pressBall(v, pick){
    if(!BALL_KINDS.includes(v)) return fail('bad-request', 'Unknown ball.');
    if(pick != null && (v !== 'W' || !BALL_PICKS.includes(pick))) return fail('bad-request', 'Unknown dismissal.');
    const block = blockingOverlay();
    if(block) return fail('modal-open', MIRROR.has(block.id) ? `Finish “${block.title}” first.` : `“${block.title}” is open on the laptop — close it there first.`);
    // A new delivery: the wagon wheel of the last one is skipped, as Esc does.
    const wheel = $('ww-overlay');
    if(wheel && wheel.classList.contains('show')){ const skip = $('ww-skip'); if(skip) skip.click(); }
    const btn = document.querySelector(`[data-ball="${v}"]`);
    if(btn && btn.disabled) return fail('disabled', 'Scoring is closed on the laptop (innings or match over).');
    const r = press(btn);
    if(r.ok && pick){
      const chip = Array.prototype.find.call(document.querySelectorAll('#wd-types [data-wd-type]'), b => b.dataset.wdType === pick);
      if(chip && !chip.disabled) chip.click();
    }
    return r;
  }
  async function pressUndo(cmd){
    const block = blockingOverlay();
    if(block) return fail('modal-open', `Finish “${block.title}” first.`);
    // Undo removes the LAST ball: only when it is the ball the phone was looking at.
    const log = state.ballLog || [];
    const last = log[log.length - 1];
    const lastId = last ? (last.deliveryId || null) : null;
    if(cmd.last !== undefined && (!cmd.last || cmd.last.id !== lastId || cmd.last.n !== log.length))
      return fail('changed', 'The score just changed — check it, then press Undo again.');
    const r0 = rev();
    const seen = capturing ? capturing.length : 0;
    const r = press($('undo-btn'));
    if(!r.ok) return r;
    for(let i = 0; i < 60 && rev() === r0 && !(capturing && capturing.length > seen); i++) await sleep(50);
    return rev() !== r0 ? { ok: true } : fail('not-undone', (capturing && capturing[seen]) || 'Nothing was undone.');
  }
  function setSelect(sel, value){
    value = String(value == null ? '' : value);
    if(sel.disabled) return fail('disabled', 'That choice is locked on the laptop right now.');
    if(value && !Array.prototype.some.call(sel.options, o => o.value === value)){
      const it = selectItems(sel).find(x => x.v === value);
      if(!it) return fail('stale', 'That choice is not in the list any more — choose again.');
      const opt = document.createElement('option');
      opt.value = it.v; opt.textContent = it.l;
      sel.appendChild(opt);
    }
    sel.value = value;
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    if(sel._proDD && typeof sel._proDD.refreshLabel === 'function') safe(() => sel._proDD.refreshLabel());
    return { ok: true };
  }
  function applyOp(el, cmd){
    if(cmd.sig && sigOf(el) !== cmd.sig) return fail('stale', 'The screen changed — try again.');
    if(cmd.op === 'click') return press(el);
    if(cmd.op === 'set'){
      if(el.tagName === 'SELECT') return setSelect(el, cmd.value);
      if(el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')){
        if(el.disabled) return fail('disabled', 'That option is switched off.');
        if(el.checked !== !!cmd.value) el.click();
        return { ok: true };
      }
      if(el.tagName === 'INPUT' || el.tagName === 'TEXTAREA'){
        if(el.disabled || el.readOnly) return fail('disabled', 'That field is locked on the laptop.');
        el.value = String(cmd.value == null ? '' : cmd.value).slice(0, 200);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return { ok: true };
      }
    }
    return fail('bad-request', 'Unknown action.');
  }
  function modalAction(cmd){
    const ov = openOverlay();
    if(!ov || !MIRROR.has(ov.id)) return fail('stale', 'That window is already closed on the laptop.');
    const ref = String(cmd.ref || '').replace(/^0\|/, '');
    const el = resolveIn(ov.el, ref);
    if(!el || !shownUpTo(el, ov.el)) return fail('stale', 'The screen changed — try again.');
    return applyOp(el, cmd);
  }
  // A Broadcast Graphics start / stop is answered by the server: wait for
  // that answer, and when the panel says why nothing went on air ("no
  // Playing XI yet", "no toss result yet", …) the phone gets that reason.
  const BCG_ACTIONS = new Set(['bcg-xi-btn', 'bcg-toss-btn', 'bcg-intro-btn', 'bcg-bat-btn', 'bcg-bowl-btn',
    'bcg-xi-skip', 'show-toss-btn', 'hide-toss-btn']);
  async function bcgAct(el, fn){
    const c = safe(() => bcgInit(), null);
    if(!c) return fn();
    const gidOf = () => (c.g ? c.g.gid + ':' + c.g.mode : '');
    const g0 = gidOf(), m0 = c.msg || '';
    const r = fn();
    if(!r.ok) return r;
    await waitFor(() => !c.pending, 4000);
    if(!BCG_ACTIONS.has(el.id)) return r;
    const changed = gidOf() !== g0, msg = c.msg || '';
    if(msg && (c.msgBad || !changed)) return fail('not-done', msg);
    return msg && msg !== m0 ? { ok: true, note: msg } : r;
  }
  async function sectionAction(cmd){
    const sec = SEC[cmd.sec];
    if(!sec) return fail('bad-request', 'Unknown section.');
    if(sec.tab === 'match'){
      const block = blockingOverlay();
      if(block) return fail('modal-open', `Finish “${block.title}” first.`);
    }
    const [i, ...rest] = String(cmd.ref || '').split('|');
    const roots = secRoots(sec);
    const root = roots[Number(i)];
    const el = root && resolveIn(root, rest.join('|'));
    if(!el || !shownUpTo(el, root)) return fail('stale', 'The screen changed — try again.');
    const ex = secExclude(sec);
    for(let n = el; n && n !== root.parentElement; n = n.parentElement) if(ex.has(n)) return fail('bad-request', 'That control stays on the laptop.');
    if(cmd.sig && sigOf(el) !== cmd.sig) return fail('stale', 'The screen changed — try again.');
    if(el.closest('#card-broadcast-graphics') || BCG_ACTIONS.has(el.id)) return bcgAct(el, () => applyOp(el, cmd));
    return applyOp(el, cmd);
  }
  async function waitFor(fn, ms){ for(let t = 0; t < (ms || 2000); t += 50){ const v = safe(fn, null); if(v) return v; await sleep(50); } return null; }
  // Taking a tournament card off air needs its view open on the panel first.
  async function gfxOff(id){
    const spec = {
      points: { flag: 'showPointsTableCard', view: 'points', toggle: 'points-table-overlay-toggle', open: () => {} },
      playerhistory: { flag: 'showPlayerHistoryCard', view: 'player', toggle: 'player-history-overlay-toggle', open: () => renderPlayerHistoryResults(state.playerHistoryOverlayName, currentLeagueMatchesLive()) },
      teamhistory: { flag: 'showTeamHistoryCard', view: 'team', toggle: 'team-history-overlay-toggle', open: () => renderTeamHistoryResults(state.teamHistoryOverlayName, currentLeagueMatchesLive()) }
    }[id];
    if(!spec) return fail('bad-request', 'Unknown graphic.');
    if(!state[spec.flag]) return { ok: true, already: true };
    if(!$(spec.toggle)){
      safe(() => { if(historyPanelView !== spec.view || $('league-matches-list').style.display === 'none') setHistoryPanelView(spec.view); });
      await sleep(80);
      if(!$(spec.toggle)) safe(spec.open);
    }
    const t = await waitFor(() => $(spec.toggle), 2500);
    if(!t) return fail('missing', 'Could not open that card on the laptop — take it off there.');
    t.click();
    await waitFor(() => !state[spec.flag], 2500);
    return state[spec.flag] ? fail('not-done', 'The laptop did not take it off air.') : { ok: true };
  }
  // A run pressed on the phone a while ago (it was offline, or the line was
  // slow): the ball — and its clip — keep the moment it was pressed, not the
  // moment it got here. cmd.age = ms between the press and this send (the
  // phone's own clock difference, so the two clocks never need to agree).
  const EVENT_AGE_MIN = 1500, EVENT_AGE_MAX = 15 * 60 * 1000;
  function eventTimeOf(cmd){
    const age = Number(cmd && cmd.age);
    return Number.isFinite(age) && age >= EVENT_AGE_MIN && age <= EVENT_AGE_MAX ? Date.now() - Math.round(age) : null;
  }
  const RUN_KINDS = new Set(['0', '1', '2', '3', '4', '5', '6']);
  // The phone says how many balls it saw when it pressed: if the laptop's
  // ball log is not there any more (someone scored or undid in between), the
  // press is not applied blindly — the phone asks the operator.
  function scoreChanged(cmd){
    if(cmd.confirmed || !cmd.expect || !Number.isSafeInteger(cmd.expect.n)) return null;
    const n = (state.ballLog || []).length;
    if(n === cmd.expect.n) return null;
    const sc = state.score || {};
    const now = `${sc.runs || 0}/${sc.wickets || 0} in ${safe(() => fmtOvers(sc.overs || 0, sc.balls || 0), (sc.overs || 0) + '.' + (sc.balls || 0))} ov`;
    const what = describe(cmd) || 'this';
    const diff = n - cmd.expect.n;
    const why = diff > 0 ? `${diff} ball${diff === 1 ? ' was' : 's were'} scored on the laptop after you pressed it` : 'the score was changed on the laptop (undo / edit) after you pressed it';
    return { ok: false, error: 'confirm', conflict: true, message: `“${what}” was not scored yet: ${why}. The score is now ${now}. Score “${what}” anyway?` };
  }
  // the bowler as the panel's pitch card keys it (id|name)
  function bowlerKeyNow(){
    const b = (typeof state !== 'undefined' && state && state.bowler) || {};
    return b.name ? `${b.id || ''}|${String(b.name).trim().toLowerCase()}` : '';
  }
  async function run(cmd){
    if(!mid()) return fail('no-match', 'No match is connected on the laptop.');
    if(cmd && cmd.t === 'ball' && RUN_KINDS.has(String(cmd.v))){
      const c = scoreChanged(cmd);
      if(c) return Object.assign(c, { recorded: false, toasts: [] });
    }
    const n0 = (state.ballLog || []).length;
    const toasts = [];
    capturing = toasts;
    // A laptop confirm() never blocks a phone press: the phone asks the
    // question itself and sends the press again with confirmed:true.
    const c0 = window.confirm, a0 = window.alert, p0 = window.prompt;
    let asked = null;
    // a ball recorded while this runs came from the phone: the laptop's quick
    // pitch popup stays shut for it (read by the panel's pmapScheduleQuick);
    // a bowler this press brings on came from the phone: the laptop's
    // new-bowler setup does not open for that bowler (window.__crRemoteBowler,
    // read by the panel's pmapBowlerChanged, which runs a moment later)
    window.__crRemoteCmd = (window.__crRemoteCmd || 0) + 1;
    const bowler0 = bowlerKeyNow();
    window.confirm = (msg) => { if(cmd && cmd.confirmed) return true; if(asked == null) asked = norm(msg); return false; };
    window.alert = (msg) => { const t = norm(msg); if(t){ toasts.push(t); safe(() => origToast && origToast.call(window, t, 5000)); } };
    window.prompt = (msg) => { if(asked == null) asked = norm(msg); return null; };
    let r;
    // (a press the operator confirmed after the score changed is out of its
    // original order: it is scored at the current moment, so the ball log
    // stays in order — its clip may then need a check)
    const evAt = cmd && cmd.t === 'ball' && !cmd.confirmed ? eventTimeOf(cmd) : null;
    const lateConfirmed = cmd && cmd.t === 'ball' && cmd.confirmed && eventTimeOf(cmd) != null;
    try{
      switch(cmd && cmd.t){
        case 'ball':
          window.__crRemoteEventTime = evAt;   // read by the panel's recordBall() (see remoteBallTime there)
          try{ r = pressBall(String(cmd.v), cmd.pick == null ? null : String(cmd.pick)); }
          finally{ window.__crRemoteEventTime = null; }
          if(r.ok && evAt) r.eventAgeMs = Date.now() - evAt;
          if(r.ok && lateConfirmed) r.note = 'Scored now, after the laptop’s balls — its clip is cut from this moment, not from when you pressed it. Check that clip.';
          break;
        case 'undo': r = await pressUndo(cmd); break;
        case 'swap': {
          const block = blockingOverlay();
          r = block ? fail('modal-open', `Finish “${block.title}” first.`) : press($('swap-strike'));
          break;
        }
        case 'quick': {
          const block = blockingOverlay();
          r = !QUICK[cmd.id] ? fail('bad-request', 'Unknown action.') : block ? fail('modal-open', `Finish “${block.title}” first.`) : press($(QUICK[cmd.id]));
          break;
        }
        case 'highlight': r = press($('save-highlight-btn') || $('highlight-btn')); break;
        case 'hl': r = (typeof answerOldestHighlightPrompt === 'function' && answerOldestHighlightPrompt(!!cmd.yes)) ? { ok: true } : fail('stale', 'No highlight question is open.'); break;
        case 'ui': r = cmd.sec ? await sectionAction(cmd) : modalAction(cmd); break;
        case 'gfxoff': r = await gfxOff(String(cmd.id)); break;
        case 'ww': r = wwPick(cmd); break;
        case 'wwedit': r = await wwEdit(cmd); break;
        case 'pmap': r = pmapMark(cmd); break;
        case 'op': r = operatorCmd(cmd, curFrom); break;
        default: r = fail('bad-request', 'Unknown command.');
      }
      // let what the press schedules right away (the wagon wheel opens on a
      // 0 ms timer) open, so the reply already carries it — anything later goes
      // out by itself (schedulePublish), never on a fixed wait here
      await sleep(0);
    } finally {
      window.__crRemoteCmd = Math.max(0, (window.__crRemoteCmd || 1) - 1);
      const bowler1 = bowlerKeyNow();
      if(bowler1 && bowler1 !== bowler0) window.__crRemoteBowler = { key: bowler1, at: Date.now() };
      capturing = null;
      window.confirm = c0; window.alert = a0; window.prompt = p0;
    }
    if(asked != null && !(cmd && cmd.confirmed)) r = { ok: false, error: 'confirm', message: asked };
    r.recorded = (state.ballLog || []).length > n0;
    r.toasts = toasts.slice(0, 4);
    if(!r.ok && !r.message && toasts.length) r.message = toasts[0];
    return r;
  }
  function wwPick(cmd){
    const x = Number(cmd.x), y = Number(cmd.y);
    if(!isFinite(x) || !isFinite(y) || Math.abs(x) > 130 || Math.abs(y) > 130) return fail('bad-request', 'Bad position.');
    if(typeof wwPickAt !== 'function') return fail('missing', 'No wagon wheel on this panel.');
    const wheel = $('ww-overlay');
    if(!wheel || !wheel.classList.contains('show')) return fail('stale', 'The wagon wheel is already closed.');
    const openFor = safe(() => (ww && ww.id) || null, null);
    if(cmd.id && openFor && cmd.id !== openFor) return fail('stale', 'That wagon wheel was for an earlier ball — nothing was saved. Pick again on the new wheel.');
    if(safe(() => ww && ww.picked, false)) return fail('stale', 'The shot for this ball is already saved.');
    return wwPickAt(x, y) ? { ok: true } : fail('stale', 'Tap inside the field.');
  }

  // ✏️ Change the shot of the last ball, until the next ball is scored: the
  // panel's own wheel opens again for that ball and the new pick replaces the
  // old one (setBallShot keeps one shot per ball id, sent or not yet sent).
  async function wwEdit(cmd){
    if(typeof openWagonWheel !== 'function') return fail('missing', 'No wagon wheel on this panel.');
    const log = state.ballLog || [];
    const last = log[log.length - 1];
    if(!last || !cmd.id || last.deliveryId !== cmd.id) return fail('stale', 'Another ball was scored since — only the last ball’s shot can be changed.');
    if(!safe(() => wwQualifies(last), false)) return fail('bad-request', 'This ball has no shot to place.');
    if(!safe(() => wwOn(), true)) return fail('disabled', 'The wagon wheel is switched off on the laptop.');
    const wheel = $('ww-overlay');
    const isOpen = () => !!(wheel && wheel.classList.contains('show'));
    if(isOpen() && safe(() => ww && ww.id === cmd.id && !ww.picked, false)) return { ok: true };
    // a pick closes the wheel 0.7 s later: let that happen first, or it would close the reopened one
    if(isOpen()) await waitFor(() => !isOpen(), 1500);
    openWagonWheel(cmd.id);
    return isOpen() ? { ok: true } : fail('not-done', 'The wagon wheel did not open on the laptop.');
  }

  // 🎯 Where a ball pitched (Bowler Type & Pitch Map on): the ball is named by
  // its delivery id and must still be one of the panel's last few — a late
  // tap is refused, never put on the next ball. Saved by the panel exactly as
  // a mark made on its own card (ball log, server, the card itself).
  function pmapMark(cmd){
    if(typeof pmapRemoteMark !== 'function') return fail('missing', 'No pitch map on this panel.');
    if(!cmd.id || typeof cmd.id !== 'string') return fail('bad-request', 'Which ball?');
    const r = safe(() => pmapRemoteMark({ id: cmd.id, x: cmd.x, y: cmd.y, hand: cmd.hand, ft: !!cmd.ft, clear: !!cmd.clear }), null);
    if(!r) return fail('not-done', 'The mark was not saved.');
    return r.ok ? { ok: true, ball: r.ball || null } : fail(r.error || 'not-done', r.message || 'The mark was not saved.');
  }

  // One at a time, in the order they came; a repeated id answers from memory.
  const doneKey = () => 'cricketRemoteDone:' + mid();
  let done = new Map(), doneFor = null;
  function loadDone(){
    if(doneFor === mid()) return;
    doneFor = mid();
    done = new Map((store.get(doneKey()) || []).filter(x => Array.isArray(x) && x.length === 2));
  }
  function remember(id, res){
    done.set(id, res);
    while(done.size > DONE_KEEP) done.delete(done.keys().next().value);
    store.set(doneKey(), [...done.entries()].map(([k, v]) => [k, { ok: v.ok, error: v.error, message: v.message, recorded: v.recorded }]));
  }
  const inflight = new Map();
  let chain = Promise.resolve();
  let lastAction = null;
  let curFrom = null;   // the phone whose press is running now

  /* ---------------- 🎯 main scorer (operator lock) ----------------
     One phone per match can be the MAIN SCORER: then only that phone's
     scoring presses are done, and other phones watch the score (they are
     told who scores) — graphics and clips work from any phone.
     A phone becomes it by asking ('op' claim) when nobody holds it, or the
     holder's phone is not connected; taking it from a connected phone needs
     the phone to say so (force) and the holder is told at once. The laptop
     can hand it to any phone or free it. Kept per match in this browser.
     The laptop's own presses are never stopped by it. */
  const opKey = () => 'cricketRemoteOperator:' + mid();
  function operator(){ const o = mid() ? store.get(opKey()) : null; return o && typeof o.device === 'string' ? o : null; }
  function setOperator(o){
    if(!mid()) return;
    store.set(opKey(), o || null);
    schedulePublish(); renderModal();
  }
  function opPart(){ const o = operator(); return o ? { device: o.device, label: o.label || 'Phone', at: o.at || 0 } : null; }
  const opConnected = (o) => !!(o && phones.some(p => p.device === o.device));
  function tellAll(text){
    safe(() => origToast && origToast.call(window, text, 4000));
    if(rs && rs.connected && registeredFor) rs.emit('remoteHost:toast', { text });
  }
  function operatorCmd(cmd, from){
    const dev = from && from.device;
    if(!dev) return fail('bad-request', 'This phone page is too old for the main-scorer lock — reload it.');
    const label = (from && from.label) || 'Phone';
    const o = operator();
    if(cmd.op === 'claim'){
      if(o && o.device === dev){ if(o.label !== label) setOperator(Object.assign({}, o, { label })); return { ok: true, already: true }; }
      if(o && opConnected(o) && !cmd.force) return Object.assign(fail('operator-busy', `${o.label || 'Another phone'} is the main scorer right now.`), { holder: o.label || 'Phone' });
      setOperator({ device: dev, label, at: Date.now() });
      if(o) tellAll(`🎯 ${label} took over scoring from ${o.label || 'another phone'}`);
      return { ok: true };
    }
    if(cmd.op === 'release'){
      if(o && o.device === dev){ setOperator(null); tellAll(`🎯 ${label} stopped being the main scorer — any phone can score`); }
      return { ok: true };
    }
    return fail('bad-request', 'Unknown action.');
  }
  // what the lock covers: the score — balls, undo, strike, the shot, the
  // scoring popups (wicket details, next bowler, …) and the match cards.
  // Graphics and clips stay open to every phone (a second phone running the
  // graphics never fights the scorer).
  const SCORING_CMDS = new Set(['ball', 'undo', 'swap', 'ww', 'wwedit', 'pmap', 'quick']);
  function isScoringCmd(cmd){
    if(!cmd) return false;
    if(SCORING_CMDS.has(cmd.t)) return true;
    if(cmd.t === 'ui') return !cmd.sec || !!(SEC[cmd.sec] && SEC[cmd.sec].tab === 'match');
    return false;
  }
  function notOperator(msg){
    const o = operator();
    if(!o || !isScoringCmd(msg.cmd)) return null;
    if(msg.from && msg.from.device && msg.from.device === o.device) return null;
    return Object.assign(fail('not-operator', `${o.label || 'Another phone'} is the main scorer for this match — this phone can watch (graphics and clips still work here). To score here, take over on this phone, or change it on the laptop.`), { holder: o.label || 'Phone', recorded: false });
  }

  /* ---------------- who scored each ball (for Undo) ----------------
     A ball scored from a phone remembers that phone; any other ball was
     scored on the laptop. The phone's Undo names it, and warns when the
     ball came from somewhere else. */
  const byKey = () => 'cricketRemoteBy:' + mid();
  let byMap = null, byFor = null;
  function byLoad(){ if(byFor !== mid()){ byFor = mid(); byMap = new Map((store.get(byKey()) || []).filter(x => Array.isArray(x) && x.length === 2)); } return byMap; }
  function byOf(id){
    if(!id || !mid()) return { by: 'Laptop', byDevice: null };
    const b = byLoad().get(id);
    return b ? { by: b.label || 'Phone', byDevice: b.device || null } : { by: 'Laptop', byDevice: null };
  }
  function byRemember(from, n0){
    const log = state.ballLog || [];
    if(!mid() || log.length <= n0) return;
    const m = byLoad();
    for(let i = n0; i < log.length; i++){ const id = log[i] && log[i].deliveryId; if(id) m.set(id, { label: (from && from.label) || 'Phone', device: (from && from.device) || null }); }
    while(m.size > 120) m.delete(m.keys().next().value);
    store.set(byKey(), [...m.entries()]);
  }

  /* ---------------- "was my press done?" ----------------
     Asked by a phone after its line came back: looks the ids up, does nothing. */
  function onStatus(msg, ack){
    const reply = typeof ack === 'function' ? ack : () => {};
    if(!msg || !Array.isArray(msg.ids)) return reply({ ok: false, error: 'bad-request' });
    loadDone();
    const st = {};
    msg.ids.slice(0, 20).forEach(id => {
      if(typeof id !== 'string') return;
      if(done.has(id)){ const r = done.get(id) || {}; st[id] = { state: 'done', ok: !!r.ok, error: r.error || null, message: r.message || null, recorded: !!r.recorded }; }
      else if(inflight.has(id)) st[id] = { state: 'running' };
      else st[id] = { state: 'unknown' };
    });
    const log = state.ballLog || [];
    const last = log[log.length - 1];
    reply({ ok: true, st, n: log.length, last: last ? (last.deliveryId || null) : null });
  }

  function onCmd(msg, ack){
    const t0 = performance.now();
    const reply0 = typeof ack === 'function' ? ack : () => {};
    // tm.host: ms this laptop took, from the command arriving to the answer (queue wait included)
    const reply = (res) => reply0(Object.assign({}, res, { tm: Object.assign({}, res && res.tm, { host: Math.round(performance.now() - t0) }) }));
    if(!msg || typeof msg.cmdId !== 'string') return reply(fail('bad-request'));
    loadDone();
    if(done.has(msg.cmdId)) return reply(Object.assign({}, done.get(msg.cmdId), { duplicate: true, parts: freshParts() }));
    if(inflight.has(msg.cmdId)){ inflight.get(msg.cmdId).then(r => reply(Object.assign({}, r, { duplicate: true, parts: freshParts() }))); return; }
    const p = chain.then(async () => {
      // checked when its turn comes (a take-over just before it counts)
      const no = notOperator(msg);
      if(no) return Object.assign(no, { toasts: [] });
      const n0 = (state.ballLog || []).length;
      curFrom = msg.from || null;
      try{ const r = await run(msg.cmd || {}); if(r && r.recorded) byRemember(msg.from, n0); return r; }
      finally{ curFrom = null; }
    }).catch(e => fail('host-error', 'Laptop error: ' + ((e && e.message) || e)));
    chain = p.then(() => {}, () => {});
    inflight.set(msg.cmdId, p);
    p.then(res => {
      inflight.delete(msg.cmdId);
      remember(msg.cmdId, res);
      lastAction = { text: describe(msg.cmd), ok: res.ok, at: Date.now(), who: (msg.from && msg.from.label) || 'Phone' };
      renderChip(true);
      markDirty();
      reply(Object.assign({}, res, { parts: freshParts() }));
    });
  }
  function describe(cmd){
    if(!cmd) return '';
    if(cmd.t === 'ball') return cmd.pick || { W: 'WICKET', Wd: 'Wide', Nb: 'No Ball', B: 'Bye', LB: 'Leg Bye', OT: 'Overthrow' }[cmd.v] || String(cmd.v);
    return { undo: 'Undo', swap: 'Swap strike', quick: cmd.id, highlight: 'Highlight', hl: 'Highlight answer', ui: cmd.sec ? 'Panel: ' + cmd.sec : 'Popup', gfxoff: 'Off air', ww: 'Wagon wheel', wwedit: 'Change shot', pmap: 'Pitch map' }[cmd.t] || '';
  }

  /* ---------------- publishing to the phones, in parts ----------------
     score · modal · onair · clips · match · gfxlog · pmap · sections · sec:<id>.
     A part goes out only when it changed; a card is re-read when something
     on the page moved (or every 2 s, for values set without a DOM change). */
  const sent = new Map();   // part -> json
  const secDirty = new Set(SECTIONS.map(s => s.id));
  const secReadAt = new Map(), secPresent = new Map();
  const observed = new WeakMap();   // root -> the sections showing it
  function markDirty(){ SECTIONS.forEach(s => secDirty.add(s.id)); }
  // the laptop operator touching anything may change any card
  ['click', 'change', 'input'].forEach(ev => document.addEventListener(ev, () => { markDirty(); schedulePublish(); }, true));
  // each card is watched on its own: a card is re-read only when it moved
  function armObservers(){
    if(typeof MutationObserver !== 'function') return;
    SECTIONS.forEach(sec => secRoots(sec).forEach(r => {
      if(!r) return;
      let ids = observed.get(r);
      if(!ids){
        ids = new Set();
        observed.set(r, ids);
        new MutationObserver(() => ids.forEach(id => secDirty.add(id))).observe(r, { subtree: true, childList: true, attributes: true, characterData: true });
      }
      ids.add(sec.id);
    }));
  }
  function parts(full){
    armObservers();
    const out = { score: summary(), onair: onAirList(), clips: clipsPart(), gfxlog: gfxLog.slice(0, 8), match: matchPart(), op: opPart() };
    // 🎯 the pitch map's last balls — only while the panel's switch is on (else null: the phone shows nothing)
    out.pmap = safe(() => (typeof pmapRemoteView === 'function' ? pmapRemoteView() : null), null);
    const ov = openOverlay();
    out.modal = ov && MIRROR.has(ov.id) ? serializeOverlay(ov) : null;
    if(out.modal){ const f = safe(() => overEndFlow(ov), null); if(f) out.modal.flow = f; }
    const now = Date.now();
    const list = [];
    SECTIONS.forEach(sec => {
      const k = 'sec:' + sec.id;
      // (values a panel sets without touching the DOM — a switch's .checked — are caught every 2 s)
      if(full || secDirty.has(sec.id) || now - (secReadAt.get(sec.id) || 0) > 2000){
        out[k] = readSection(sec);
        secPresent.set(sec.id, !!out[k]);
        secReadAt.set(sec.id, now);
        secDirty.delete(sec.id);
      }
      if(secPresent.get(sec.id)) list.push({ id: sec.id, tab: sec.tab });
    });
    out.sections = list;
    return out;
  }
  function freshParts(){
    const p = parts(true), changed = {};
    Object.keys(p).forEach(k => { const j = JSON.stringify(p[k]); if(sent.get(k) !== j){ sent.set(k, j); changed[k] = p[k]; } });
    // the reply carries them; the other phones get them the usual way
    Object.keys(changed).forEach(k => { if(rs && rs.connected) rs.emit('remoteHost:part', { k, v: changed[k] }); });
    return changed;
  }
  // Event-driven: a new state for the overlay, a popup opening or closing, a
  // click on the laptop — the phones get it within a frame or two, instead
  // of waiting for the next 350 ms tick (which stays as the safety net).
  let pubTimer = null;
  function schedulePublish(){
    if(pubTimer) return;
    pubTimer = setTimeout(() => { pubTimer = null; publish(); }, 24);
  }
  (function watchPopups(){
    if(typeof MutationObserver !== 'function') return;
    const mo = new MutationObserver(() => schedulePublish());
    document.querySelectorAll('[id$="overlay"]').forEach(el => { if(el.id !== 'cr-remote-overlay') mo.observe(el, { attributes: true, attributeFilter: ['class'] }); });
  })();
  function publish(){
    if(!rs || !rs.connected || !registeredFor || !phones.length) return;   // nobody to show it to
    const p = parts(false);
    Object.keys(p).forEach(k => {
      const j = JSON.stringify(p[k]);
      if(sent.get(k) === j) return;
      sent.set(k, j);
      rs.emit('remoteHost:part', { k, v: p[k] });
    });
  }

  /* ---------------- the connection ---------------- */
  let registeredFor = null, registeredLock = null, regError = null, lastReg = 0, phones = [];
  // what this server can do (an older server says nothing: none of it is used)
  let serverCaps = new Set();
  // the server asks "are you there?" every 3 s while phones are connected
  let lastProbe = 0, lastSelfCheck = 0, selfChecks = 0, reconnects = 0;
  const revokedKey = () => 'cricketRemoteRevoked:' + mid();
  function lockTokenFor(m){ return safe(() => (typeof mlToken === 'function' ? mlToken(m) : null), null) || null; }
  function ensureSocket(){
    if(rs) return rs;
    let s = null;
    try{ s = io('/cricket-remote'); }catch(e){ s = null; }
    if(!s || typeof s.on !== 'function' || typeof s.emit !== 'function') return null;
    rs = s;
    rs.on('connect', () => { registeredFor = null; register(); });
    rs.on('disconnect', () => { registeredFor = null; renderChip(); renderModal(); });
    rs.on('remote:cmd', onCmd);
    rs.on('remote:status', onStatus);
    rs.on('remoteHost:probe', (d, ack) => { lastProbe = Date.now(); if(typeof ack === 'function') ack({ ok: true }); });
    rs.on('remoteHost:phones', (list) => {
      const grew = Array.isArray(list) && list.length > phones.length;
      phones = Array.isArray(list) ? list : [];
      if(grew){ sent.clear(); markDirty(); }   // a phone that just joined gets everything at once
      publish();
      renderChip(); renderModal();
      if(grew){
        safe(() => origToast && origToast.call(window, `📱 ${phones[phones.length - 1].label || 'Phone'} connected as a remote`, 3500));
        if(modalOpen()) newQr();   // that code is used up — the next phone gets a fresh one
      }
    });
    return rs;
  }
  function register(){
    const m = mid();
    if(!m || !rs || !rs.connected) return;
    const rec = hostRec(m), lockToken = lockTokenFor(m);
    lastReg = Date.now();
    const revoked = (store.get(revokedKey()) || []).filter(x => typeof x === 'string');
    rs.emit('remoteHost:register', { matchId: m, hostId: rec.id, epoch: rec.epoch, lockToken, panel: PANEL, caps: ['beat', 'status', 'op'], revoked }, (res) => {
      if(mid() !== m) return;
      if(res && res.ok){ registeredFor = m; registeredLock = lockToken; regError = null; phones = res.phones || []; serverCaps = new Set(Array.isArray(res.caps) ? res.caps : []); lastProbe = Date.now(); sent.clear(); markDirty(); publish(); }
      else { registeredFor = null; regError = (res && res.error) || 'error'; }
      renderChip(); renderModal();
    });
  }
  // Nothing connects until the operator opens the Phone Remote window, or
  // this browser already paired a phone for this match (a reload mid-match
  // brings its phones back by itself).
  let wanted = false;
  function tick(){
    const m = mid();
    if(!m) return;
    if(!wanted && !store.get('cricketRemoteHost:' + m)) return;
    if(!ensureSocket()) return;
    if(rs.connected){
      const stale = registeredFor !== m || registeredLock !== lockTokenFor(m);
      if(stale && Date.now() - lastReg > (regError ? 4000 : 800)) register();
      else if(registeredFor === m){
        publish();
        // phones are connected but the server has not asked for a while: this line may be dead
        if(phones.length && serverCaps.has('beat') && Date.now() - lastProbe > 9000) selfCheck('quiet');
      }
    }
  }
  setInterval(tick, 350);
  // 🔌 This laptop's line: when the server stops asking (or the network just
  // came back), ask it once; no answer in 2.5 s means the connection is dead
  // although the browser has not noticed — drop it, so it reconnects now
  // instead of after ~30 s. The panel's own match connection shares it and
  // comes back with it, through its usual reconnect.
  function selfCheck(why){
    if(!rs || !rs.connected || !serverCaps.has('beat') || Date.now() - lastSelfCheck < 10000) return;
    lastSelfCheck = Date.now(); selfChecks++;
    rs.timeout(2500).emit('remoteHost:beat', { why }, (err, res) => {
      if(err){
        reconnects++;
        safe(() => { if(rs.io && rs.io.engine) rs.io.engine.close(); });
        return;
      }
      lastProbe = Date.now();
      if(res && !res.ok){ registeredFor = null; register(); }
    });
  }
  window.addEventListener('online', () => setTimeout(() => selfCheck('online'), 300));

  /* ---------------- the laptop's own controls: 📱 button + pairing window ---------------- */
  const css = document.createElement('style');
  css.textContent = `
    #cr-remote-btn{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
    #cr-remote-btn .cr-n{display:none;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:#16a34a;color:#fff;font-size:11px;font-weight:800;align-items:center;justify-content:center}
    #cr-remote-btn.has .cr-n{display:inline-flex}
    #cr-remote-btn.flash{box-shadow:0 0 0 3px rgba(34,197,94,.55);transition:box-shadow .2s}
    #cr-remote-btn.flash-bad{box-shadow:0 0 0 3px rgba(239,68,68,.6)}
    .cr-modal{max-width:440px}
    .cr-qr{display:flex;justify-content:center;align-items:center;min-height:228px;background:#fff;border-radius:14px;padding:12px;margin:12px auto 8px;width:236px}
    .cr-qr img,.cr-qr canvas{display:block}
    .cr-link{display:flex;gap:6px;margin:8px 0}
    .cr-link input{flex:1;font-size:12px}
    .cr-exp{font-size:12px;opacity:.75;text-align:center}
    .cr-status{font-size:13px;margin:10px 0;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,.06)}
    .cr-status.bad{background:rgba(239,68,68,.15);color:#fca5a5}
    .cr-phones{margin:6px 0 10px;padding:0;list-style:none;font-size:13px}
    .cr-phones li{padding:6px 0;border-bottom:1px solid rgba(255,255,255,.08)}
    .cr-phones li.cr-ph{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
    .cr-ph-act{margin-left:auto;display:inline-flex;gap:6px}
    .cr-op{color:#4ade80;font-size:12px}
    .cr-how{font-size:12.5px;opacity:.85;line-height:1.45;margin:6px 0 0}
    .cr-row{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:12px}
    .cr-next{display:flex;align-items:center;gap:8px;font-size:12.5px;margin:8px 0 0;opacity:.9;cursor:pointer}
  `;
  document.head.appendChild(css);

  const btn = document.createElement('button');
  btn.id = 'cr-remote-btn';
  btn.className = 'small';
  btn.type = 'button';
  btn.title = 'Control this match from a phone — scoring, graphics and clips; everything still runs on this laptop';
  btn.innerHTML = '📱 Phone Remote <span class="cr-n">0</span>';
  const anchor = $('connect-btn');
  if(anchor && anchor.parentNode) anchor.insertAdjacentElement('afterend', btn);
  else document.body.appendChild(btn);

  const ovl = document.createElement('div');
  ovl.className = 'wicket-modal-overlay';
  ovl.id = 'cr-remote-overlay';
  ovl.innerHTML = `
    <div class="wicket-modal cr-modal" role="dialog" aria-labelledby="cr-title">
      <h3 id="cr-title">📱 Phone Remote</h3>
      <div class="wm-sub">Scan with the phone. It opens this match as a wireless control panel — scoring, broadcast graphics and clips. Every tap on the phone presses this panel's own control: the overlay, the graphics and the clips run from this laptop, exactly as always.</div>
      <div class="cr-status" id="cr-status"></div>
      <div class="cr-qr" id="cr-qr"></div>
      <div class="cr-exp" id="cr-exp"></div>
      <div class="cr-link"><input type="text" id="cr-link" readonly><button type="button" class="small ghost" id="cr-copy">Copy</button></div>
      <div class="wm-sub" style="margin-top:10px"><b>Connected phones</b></div>
      <ul class="cr-phones" id="cr-phones"></ul>
      <label class="cr-next"><input type="checkbox" id="cr-next"> New phone design (test) — the code opens the redesigned phone page</label>
      <p class="cr-how">One QR code pairs one phone and works for 10 minutes. A paired phone reconnects by itself for 24 hours. The phone never records video — clips are cut here, from this laptop's recording.</p>
      <div class="cr-row">
        <button type="button" class="ghost" id="cr-revoke">Disconnect all phones</button>
        <button type="button" class="ghost" id="cr-new">New QR code</button>
        <button type="button" class="primary" id="cr-close">Done</button>
      </div>
    </div>`;
  document.body.appendChild(ovl);

  let qr = null;   // { token, expiresAt, url }
  let expTimer = null;
  const modalOpen = () => ovl.classList.contains('show');
  function renderChip(flash){
    btn.classList.toggle('has', phones.length > 0);
    btn.querySelector('.cr-n').textContent = String(phones.length);
    if(flash && lastAction){
      const cls = lastAction.ok ? 'flash' : 'flash-bad';
      btn.classList.add(cls);
      btn.title = `${lastAction.who}: ${lastAction.text} ${lastAction.ok ? '✓' : '✗'}`;
      setTimeout(() => btn.classList.remove(cls), 450);
    }
  }
  function statusText(){
    if(!mid()) return ['Connect a match on this panel first (Match ID → Connect).', true];
    if(!rs || !rs.connected) return ['Connecting to the server…', true];
    if(regError === 'match-locked') return ['This match is locked with a code and this laptop does not hold it — enter the match code here first.', true];
    if(regError) return ['Could not start the phone remote (' + regError + ') — retrying…', true];
    if(registeredFor !== mid()) return ['Starting…', false];
    return [phones.length ? `✅ Ready — ${phones.length} phone${phones.length === 1 ? '' : 's'} connected to match ${mid()}` : `✅ Ready — scan the code to connect a phone to match ${mid()}`, false];
  }
  function renderModal(){
    if(!modalOpen()) return;
    const [t, bad] = statusText();
    const st = $('cr-status');
    st.textContent = t;
    st.classList.toggle('bad', !!bad);
    const o = operator();
    const seen = new Set();
    $('cr-phones').innerHTML = (phones.length
      ? phones.filter(p => { const k = p.sid + '|' + (p.device || ''); if(seen.has(k)) return false; seen.add(k); return true; }).map(p => {
        const isOp = !!(o && p.device && p.device === o.device);
        return `<li class="cr-ph">📱 ${esc(p.label || 'Phone')} ${isOp ? '<b class="cr-op">🎯 Main scorer</b>' : ''} <span style="opacity:.6">· since ${esc(new Date(p.at).toLocaleTimeString())}</span>`
          + `<span class="cr-ph-act">${p.device && !isOp ? `<button type="button" class="small ghost" data-cr-op="${esc(p.device)}" data-cr-label="${esc(p.label || 'Phone')}">Make main scorer</button>` : ''}`
          + `${serverCaps.has('revoke') ? `<button type="button" class="small ghost" data-cr-kick="${esc(p.sid)}" data-cr-label="${esc(p.label || 'Phone')}">Disconnect</button>` : ''}</span></li>`;
      }).join('')
      : '<li style="opacity:.6">No phone connected yet</li>')
      + (o ? `<li class="cr-ph"><span>🎯 Main scorer: <b>${esc(o.label || 'Phone')}</b>${opConnected(o) ? '' : ' <span style="opacity:.6">(not connected)</span>'} — other phones can only watch.</span><span class="cr-ph-act"><button type="button" class="small ghost" data-cr-free="1">Let any phone score</button></span></li>` : '');
    if(!qr && registeredFor === mid()) newQr();
  }
  function drawQr(){
    const box = $('cr-qr');
    box.innerHTML = '';
    if(!qr){ box.textContent = ''; $('cr-link').value = ''; $('cr-exp').textContent = ''; return; }
    $('cr-link').value = qr.url;
    if(window.QRCode){
      try{ new QRCode(box, { text: qr.url, width: 212, height: 212, correctLevel: QRCode.CorrectLevel ? QRCode.CorrectLevel.M : undefined }); }
      catch(e){ box.innerHTML = '<span style="color:#0f172a;font-weight:700;text-align:center">Open the link below on the phone</span>'; }
    } else box.innerHTML = '<span style="color:#0f172a;font-weight:700;text-align:center">QR could not be drawn — open the link below on the phone</span>';
    renderExp();
  }
  function renderExp(){
    if(!qr){ $('cr-exp').textContent = ''; return; }
    const left = Math.max(0, qr.expiresAt - Date.now());
    if(!left){ qr = null; drawQr(); if(modalOpen()) newQr(); return; }
    const m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
    $('cr-exp').textContent = `Code works for ${m}:${String(s).padStart(2, '0')} more · one phone per code`;
  }
  function newQr(){
    if(!rs || !rs.connected || registeredFor !== mid()) return;
    rs.emit('remoteHost:pair', {}, (res) => {
      if(!res || !res.ok){ qr = null; drawQr(); regError = (res && res.error) || 'error'; renderModal(); return; }
      // the redesigned phone page while it is tested (same pairing, same messages)
      const page = store.get('cricketRemoteNextUi') ? '/cricket-remote-next' : '/cricket-remote';
      qr = { token: res.token, expiresAt: res.expiresAt, url: `${location.origin}${page}?pair=${encodeURIComponent(res.token)}` };
      drawQr();
    });
  }
  function openModal(){
    wanted = true;
    tick();
    ovl.classList.add('show');
    qr = null; drawQr();
    renderModal();
    clearInterval(expTimer);
    expTimer = setInterval(() => { if(!modalOpen()){ clearInterval(expTimer); return; } renderExp(); renderModal(); }, 1000);
  }
  function closeModal(){ ovl.classList.remove('show'); clearInterval(expTimer); qr = null; }
  btn.addEventListener('click', openModal);
  $('cr-close').addEventListener('click', closeModal);
  ovl.addEventListener('click', (e) => { if(e.target === ovl) closeModal(); });
  $('cr-new').addEventListener('click', () => { qr = null; drawQr(); newQr(); });
  $('cr-next').checked = !!store.get('cricketRemoteNextUi');
  $('cr-next').addEventListener('change', (e) => { store.set('cricketRemoteNextUi', e.target.checked ? 1 : null); qr = null; drawQr(); newQr(); });
  $('cr-copy').addEventListener('click', () => {
    const v = $('cr-link').value;
    if(!v) return;
    try{ navigator.clipboard.writeText(v); origToast && origToast.call(window, '📋 Link copied'); }catch(e){}
  });
  $('cr-revoke').addEventListener('click', () => {
    const m = mid();
    if(!m || !rs || !rs.connected) return;
    if(!confirm('Disconnect every phone from this match? They will need to scan a new QR code.')) return;
    rs.emit('remoteHost:revokeAll', {}, () => {
      const rec = hostRec(m);
      rec.epoch += 1;
      store.set('cricketRemoteHost:' + m, rec);
      phones = [];
      registeredFor = null; qr = null; drawQr();
      register();
      setTimeout(() => { if(modalOpen()) newQr(); }, 400);
    });
  });
  $('cr-phones').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if(!b || !mid()) return;
    if(b.dataset.crOp){ setOperator({ device: b.dataset.crOp, label: b.dataset.crLabel || 'Phone', at: Date.now() }); tellAll(`🎯 ${b.dataset.crLabel || 'Phone'} is now the main scorer (set on the laptop)`); return; }
    if(b.dataset.crFree){ setOperator(null); tellAll('🎯 Any phone can score now (set on the laptop)'); return; }
    if(b.dataset.crKick && rs && rs.connected){
      const sid = b.dataset.crKick, label = b.dataset.crLabel || 'Phone';
      if(!confirm(`Disconnect ${label}? It will need to scan a new QR code. Other phones stay connected.`)) return;
      const o = operator();
      const wasOp = !!(o && phones.some(p => p.sid === sid && p.device === o.device));
      rs.emit('remoteHost:revoke', { sid }, (res) => {
        if(!res || !res.ok) return;
        const list = (store.get(revokedKey()) || []).filter(x => x !== sid).concat([sid]).slice(-50);
        store.set(revokedKey(), list);
        if(wasOp) setOperator(null);   // a disconnected phone is no longer the main scorer
        safe(() => origToast && origToast.call(window, `📱 ${label} disconnected`, 3000));
      });
    }
  });
  window.addEventListener('keydown', (e) => {
    if(!modalOpen()) return;
    if(e.key === 'Escape'){ e.preventDefault(); closeModal(); }
    e.stopImmediatePropagation();   // no scoring shortcuts behind the window
  }, true);

  // For tests / support: what the phone would see right now.
  window.__crRemote = { summary, parts: () => parts(true), onAirList, readSection: (id) => readSection(SEC[id]), clipJobs, run, onCmd, hostRec,
    sectionRoots: (id) => secRoots(SEC[id]), sectionExclude: (id) => [...secExclude(SEC[id])], sections: SECTIONS.map(x => ({ id: x.id, tab: x.tab })),
    get registeredFor(){ return registeredFor; }, get phones(){ return phones; },
    operator, setOperator, selfCheck, get link(){ return { lastProbe, selfChecks, reconnects, serverCaps: [...serverCaps] }; } };
})();
