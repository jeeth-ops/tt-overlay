#!/usr/bin/env python3
# How cricket-remote-next.html was first built from cricket-remote.html (kept
# for review: every change the redesign makes to the current page, in one place)
# Builds cricket-remote-next.html from cricket-remote.html: the redesigned phone
# page (Liquid Glass look + the new connection layer). Every edit must apply
# exactly once, or the build stops.
import os, sys
REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '../../..'))
SRC = os.path.join(REPO, 'cricket-remote.html')
DST = os.path.join(REPO, 'cricket-remote-next.html')
s = open(SRC).read()

def rep(old, new, cnt=1):
    global s
    n = s.count(old)
    if n != cnt:
        sys.exit(f'EDIT FAILED ({n} matches): {old[:90]!r}')
    s = s.replace(old, new)

# ---------------------------------------------------------------- head
rep('''<meta name="theme-color" content="#090c14">''', '''<meta name="theme-color" content="#05070A">''')
rep('''<link rel="apple-touch-icon" href="/apple-touch-icon.png">''', '''<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<!-- Inter, loaded without holding up the first paint (the system font shows until it is in) -->
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap" media="print" onload="this.media='all'">''')
rep('''<!-- 📱 PHONE REMOTE — the phone side: a wireless control surface for the''', '''<!-- 📱 PHONE REMOTE (redesign, /cricket-remote-next) — tested side by side
     with /cricket-remote: same pairing, same messages, same laptop. What is
     new here: the Liquid Glass look, a 2 s line check that reconnects a dead
     line itself, every press shown as sending → done / checking / not done
     (never "failed" unless the laptop said so), a double-tap guard, Undo
     that names the ball, the over-end steps, and the main-scorer lock.
     📱 PHONE REMOTE — the phone side: a wireless control surface for the''')

# ---------------------------------------------------------------- tokens
OLD_DARK_START = '''  :root{
    color-scheme:dark;'''
i0 = s.index(OLD_DARK_START)
i1 = s.index('''  /* the theme switch: colours ease across instead of snapping''')
s = s[:i0] + '''  :root{
    color-scheme:dark;
    /* Liquid Glass, dark: a near-black ground, translucent layered fills with a
       top highlight (no backdrop blur — it drops frames on ordinary Android) */
    --bg:#05070A; --bg-2:#080B10;
    --s1:#0D1117; --s2:#121822; --s3:#18202C; --s4:#212A38;
    --line:rgba(255,255,255,.07); --line-2:rgba(255,255,255,.10); --line-3:rgba(255,255,255,.18);
    --tx:#F5F7FA; --tx-2:#A7B0BE; --tx-3:#7C8696; --tx-inv:#05070A;
    --acc:#1F6FEB; --acc-2:#4C8DFF; --acc-soft:rgba(31,111,235,.16); --acc-line:rgba(76,141,255,.55); --acc-ink:#ffffff; --acc-tx:#9EC3FF;
    --ok:#32D74B; --ok-soft:rgba(50,215,75,.13); --ok-tx:#8EF0A0;
    --warn:#FFC233; --warn-soft:rgba(255,194,51,.13); --warn-tx:#FFD873;
    --bad:#FF5A4F; --bad-soft:rgba(255,90,79,.14); --bad-tx:#FFA59E;
    --info:#5AC8FA; --info-soft:rgba(90,200,250,.13); --info-tx:#B8E6FC;
    --air:#FF453A;
    --four:#1F6FEB; --four-2:#4C8DFF; --six:#7C5BD6; --six-2:#B392F0; --wkt:#D93A30; --wkt-2:#FF5A4F;
    /* glass */
    --glass:linear-gradient(180deg,rgba(255,255,255,.075),rgba(255,255,255,.035));
    --glass-line:rgba(255,255,255,.09);
    --glass-hi:inset 0 1px 0 rgba(255,255,255,.08);
    /* scoring keys */
    --key-bg:linear-gradient(180deg,rgba(255,255,255,.09),rgba(255,255,255,.04)); --key-line:rgba(255,255,255,.09); --key-tx:#F5F7FA;
    --key-ext-bg:linear-gradient(180deg,rgba(255,194,51,.14),rgba(255,194,51,.06)); --key-ext-line:rgba(255,194,51,.28); --key-ext-tx:#FFD873;
    --key-sh:inset 0 1px 0 rgba(255,255,255,.08),0 6px 18px rgba(0,0,0,.35);
    /* chrome */
    --hdr-bg:#080B10; --nav-bg:#080B10; --scrim:rgba(0,0,0,.62);
    --sheet:#0E131B; --sheet-line:rgba(255,255,255,.1);
    --field:#0A0E14; --field-line:#232C3B;
    --chip-bg:rgba(255,255,255,.055); --track:rgba(255,255,255,.08);
    --hero-1:#101622; --hero-2:#0A0E15; --hero-tint:24%;
    --sh-1:0 10px 30px rgba(0,0,0,.35);
    --sh-2:0 24px 60px rgba(0,0,0,.6);
    --sw-off:#2A3242;
    /* shape + motion */
    --r-xs:10px; --r-sm:12px; --r-md:16px; --r-lg:20px; --r-xl:26px;
    --ease:cubic-bezier(.2,.8,.2,1); --ease-out:cubic-bezier(.16,1,.3,1);
    --hdr:96px; --nav:64px;
    --safe-b:env(safe-area-inset-bottom); --safe-t:env(safe-area-inset-top);
    --team:#1F6FEB;
    --font:"Inter",-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
  }
  :root[data-theme="light"]{
    color-scheme:light;
    --bg:#F2F4F8; --bg-2:#E9EDF3;
    --s1:#ffffff; --s2:#F6F8FB; --s3:#EEF1F6; --s4:#E2E7EF;
    --line:rgba(15,23,42,.08); --line-2:rgba(15,23,42,.12); --line-3:rgba(15,23,42,.2);
    --tx:#0B1220; --tx-2:#4A5568; --tx-3:#8A94A7; --tx-inv:#ffffff;
    --acc:#1F6FEB; --acc-2:#3B82F6; --acc-soft:rgba(31,111,235,.1); --acc-line:rgba(31,111,235,.45); --acc-ink:#ffffff; --acc-tx:#1452C2;
    --ok:#1FA83A; --ok-soft:rgba(31,168,58,.1); --ok-tx:#15803D;
    --warn:#D98E00; --warn-soft:rgba(217,142,0,.12); --warn-tx:#9A6100;
    --bad:#D93A30; --bad-soft:rgba(217,58,48,.09); --bad-tx:#B42318;
    --info:#0284C7; --info-soft:rgba(2,132,199,.1); --info-tx:#0369A1;
    --air:#D93A30;
    --four:#1F6FEB; --four-2:#3B82F6; --six:#7C5BD6; --six-2:#9B7BE8; --wkt:#D93A30; --wkt-2:#EF5A4F;
    --glass:linear-gradient(180deg,#ffffff,#F8FAFD);
    --glass-line:rgba(15,23,42,.08);
    --glass-hi:inset 0 1px 0 #ffffff;
    --key-bg:linear-gradient(180deg,#ffffff,#F5F7FB); --key-line:rgba(15,23,42,.1); --key-tx:#0B1220;
    --key-ext-bg:linear-gradient(180deg,#FFF9EC,#FFF1D6); --key-ext-line:rgba(217,142,0,.35); --key-ext-tx:#8A5600;
    --key-sh:inset 0 1px 0 #fff,0 1px 2px rgba(15,23,42,.06),0 4px 12px rgba(15,23,42,.07);
    --hdr-bg:#ffffff; --nav-bg:#ffffff; --scrim:rgba(15,23,42,.38);
    --sheet:#ffffff; --sheet-line:rgba(15,23,42,.1);
    --field:#ffffff; --field-line:#D3D9E4;
    --chip-bg:rgba(15,23,42,.045); --track:rgba(15,23,42,.08);
    --hero-1:#ffffff; --hero-2:#F7F9FC; --hero-tint:12%;
    --sh-1:0 1px 2px rgba(15,23,42,.06),0 6px 18px rgba(15,23,42,.07);
    --sh-2:0 20px 50px rgba(15,23,42,.2);
    --sw-off:#CFD6E2;
  }
''' + s[i1:]

# ---------------------------------------------------------------- component styles (appended last, so they win)
rep('''  @media (prefers-reduced-motion:reduce){ *{animation:none!important;transition:none!important} }
</style>''', '''  /* =====================================================================
     NEXT — the redesigned look, on top of the components above
     ===================================================================== */
  body{font-feature-settings:"cv11","ss01";letter-spacing:-.005em}
  .num,#runs,#overs,.pip,.k{font-variant-numeric:tabular-nums}
  .card{background:var(--glass),var(--s1);border:1px solid var(--glass-line);box-shadow:var(--glass-hi),var(--sh-1);border-radius:var(--r-lg)}
  .hero{background:radial-gradient(120% 140% at 0% 0%,color-mix(in srgb,var(--team) var(--hero-tint),transparent),transparent 62%),var(--glass),linear-gradient(180deg,var(--hero-1),var(--hero-2))}
  .hero::before{width:0}
  #runs{font-size:56px;font-weight:800;letter-spacing:-2.5px}
  #overs{font-weight:700}
  .stats{background:transparent;border-color:var(--glass-line)}
  .hdr{border-bottom:1px solid var(--glass-line)}
  .conn{height:30px}
  /* striker · non-striker · bowler: three small glass cards */
  .crease{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px;border-top:0;padding-top:0;margin-top:12px}
  .crease .prow{position:relative;padding:22px 11px 9px;border-radius:14px;background:var(--chip-bg);border:1px solid var(--line);min-height:62px;align-content:center}
  .crease .prow::after{content:attr(data-role);position:absolute;left:11px;top:7px;font-size:9.5px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;color:var(--tx-3)}
  .crease .prow.on{border-color:var(--acc-line);background:var(--acc-soft)}
  .crease .prow.on::after{color:var(--acc-tx)}
  .crease .prow .st{display:none}
  .crease .prow:not(.bw){grid-template-columns:minmax(0,1fr) auto}
  .crease .prow:not(.bw) .sr{grid-column:1/-1}
  .crease #p-b{grid-column:1/-1}
  .crease .prow.bw > span:first-child{display:none}
  /* keys: runs 68 px, extras 52 px (both well over the 48 px minimum) */
  .pad{gap:9px}
  .k{min-height:68px;border-radius:18px;font-size:28px;font-weight:800}
  .k.four,.k.six{min-height:68px;font-size:30px}
  .k.wkt{min-height:68px;font-size:16px;font-weight:800}
  .k.ext{min-height:52px;font-size:14px;font-weight:700}
  .k.act,.k.tool{min-height:52px;font-weight:700}
  .k.four{background:linear-gradient(160deg,var(--four-2),var(--four))}
  .k.six{background:linear-gradient(160deg,var(--six-2),var(--six))}
  /* a press: sending (dashed amber) → done (green) / checking (amber ?) / not done (red) */
  .k.sending{box-shadow:inset 0 0 0 2px transparent;outline:2px dashed var(--warn);outline-offset:-5px}
  .k.checking{outline:2px dashed var(--warn);outline-offset:-5px}
  .k.checking::before{content:"?";position:absolute;right:8px;top:6px;font-size:12px;font-weight:900;color:var(--warn-tx)}
  .k.ok{outline:0}
  .press{display:flex;justify-content:center;min-height:30px}
  .press:empty{display:none}
  .press .pp{display:inline-flex;align-items:center;gap:7px;height:30px;padding:0 12px;border-radius:999px;font-size:12.5px;font-weight:700;background:var(--chip-bg);border:1px solid var(--line);color:var(--tx-2);max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .press .pp b{color:var(--tx);font-weight:800}
  .press .pp.sending{border-style:dashed;border-color:color-mix(in srgb,var(--warn) 60%,transparent);color:var(--warn-tx)}
  .press .pp.checking{border-style:dashed;border-color:color-mix(in srgb,var(--warn) 60%,transparent);color:var(--warn-tx);background:var(--warn-soft)}
  .press .pp.ok{border-color:color-mix(in srgb,var(--ok) 50%,transparent);color:var(--ok-tx);background:var(--ok-soft)}
  .press .pp.bad{border-color:color-mix(in srgb,var(--bad) 55%,transparent);color:var(--bad-tx);background:var(--bad-soft)}
  .press .pp.warn{border-color:color-mix(in srgb,var(--warn) 55%,transparent);color:var(--warn-tx);background:var(--warn-soft)}
  .dlg p{white-space:pre-line}
  /* the main scorer */
  .chip.op{color:var(--acc-tx);border-color:var(--acc-line);background:var(--acc-soft)} .chip.op i{background:var(--acc)}
  .chip.op.watch{color:var(--warn-tx);border-color:color-mix(in srgb,var(--warn) 40%,transparent);background:var(--warn-soft)} .chip.op.watch i{background:var(--warn)}
  .chip[hidden]{display:none}
  .banner.watch{background:var(--warn-soft);border:1px solid color-mix(in srgb,var(--warn) 38%,transparent);color:var(--warn-tx);font-size:13px}
  .banner.watch button{background:var(--acc);border-color:transparent;color:#fff}
  body.watching #pad .k,body.watching .pad.acts .k,body.watching #t-undo,body.watching #t-swap{opacity:.45}
  /* the over-end steps (wicket → new batter → shot → next bowler) */
  .oe{display:flex;align-items:center;gap:6px;margin:2px 0 10px;flex-wrap:wrap;list-style:none;padding:0}
  .oe li{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px 0 5px;border-radius:999px;font-size:12px;font-weight:750;background:var(--chip-bg);border:1px solid var(--line);color:var(--tx-3)}
  .oe li i{width:19px;height:19px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-style:normal;font-size:10.5px;font-weight:900;background:var(--s3);color:var(--tx-2)}
  .oe li.now{color:var(--tx);border-color:var(--acc-line);background:var(--acc-soft)} .oe li.now i{background:var(--acc);color:#fff}
  .oe li.done{color:var(--ok-tx)} .oe li.done i{background:var(--ok);color:#fff}
  .oe .oe-sep{color:var(--tx-3);font-size:11px}
  .oe-ball{font-size:12px;color:var(--tx-2);margin:-4px 0 10px;font-weight:650}
  .oe-ball b{color:var(--tx)}
  .oe-edit{display:flex;align-items:center;gap:10px;margin:0 0 10px;padding:9px 10px 9px 12px;border-radius:14px;background:var(--chip-bg);border:1px solid var(--line);font-size:12.5px;color:var(--tx-2);font-weight:650}
  .oe-edit span{flex:1;min-width:0}
  .oe-edit b{color:var(--ok-tx)}
  .oe-edit button{height:34px;padding:0 13px;border-radius:11px;background:var(--s3);border:1px solid var(--line-2);font-weight:800;font-size:12.5px;color:var(--tx);flex:none}
  .wwdock .oe{margin:0}
  /* settings: this phone + connection health */
  .hl-rows{display:grid;grid-template-columns:auto 1fr;gap:6px 12px;font-size:13px;margin:4px 2px 2px}
  .hl-rows span:nth-child(odd){color:var(--tx-2)}
  .hl-rows span:nth-child(even){text-align:right;font-weight:700}
  .hl-rows .ok{color:var(--ok-tx)} .hl-rows .bad{color:var(--bad-tx)} .hl-rows .warn{color:var(--warn-tx)}
  .fld-name{display:flex;gap:8px;align-items:center;margin:2px 0}
  .fld-name input{flex:1;min-width:0;height:44px;border-radius:12px;background:var(--field);border:1px solid var(--field-line);padding:0 12px;font-size:15px}
  .mrow .act-b{height:34px;padding:0 12px;border-radius:11px;background:var(--s3);border:1px solid var(--line-2);font-weight:800;font-size:12.5px;flex:none}
  .mrow .act-b.pri{background:var(--acc);border-color:transparent;color:#fff}
  @media (prefers-reduced-motion:reduce){ *{animation:none!important;transition:none!important} }
</style>''')

# ---------------------------------------------------------------- markup
rep('''    <span class="chip" id="ch-gfx"><i></i>Graphics</span>
  </div>''', '''    <span class="chip" id="ch-gfx"><i></i>Graphics</span>
    <span class="chip op" id="ch-op" hidden><i></i>Main scorer</span>
  </div>''')
rep('''          <div class="prow on" id="p-s"><i class="st"></i>''', '''          <div class="prow on" id="p-s" data-role="Striker"><i class="st"></i>''')
rep('''          <div class="prow" id="p-ns"><i class="st"></i>''', '''          <div class="prow" id="p-ns" data-role="Non-striker"><i class="st"></i>''')
rep('''          <div class="prow bw" id="p-b"><span>🎯</span>''', '''          <div class="prow bw" id="p-b" data-role="Bowler"><span>🎯</span>''')
rep('''      <div class="banner busy" id="busy"></div>''', '''      <div class="banner busy" id="busy"></div>
      <div class="banner watch" id="watch"><span class="sp" id="watch-t"></span><button id="watch-take" type="button">Take over</button></div>''')
rep('''      <div class="queue" id="queue"></div>''', '''      <div class="press" id="press" aria-live="polite"></div>
      <div class="queue" id="queue"></div>''')

# ---------------------------------------------------------------- script: identity, settings flags
rep('''  const label = /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Android/.test(navigator.userAgent) ? 'Android phone' : 'Phone';''',
'''  const LABEL0 = /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Android/.test(navigator.userAgent) ? 'Android phone' : 'Phone';
  // the name the laptop shows for this phone (Settings → This phone)
  let label = (store.get('crLabel') || '').replace(/[^\\w .,'()-]/g, '').slice(0, 40) || LABEL0;
  // 🆔 this phone, for good: every press carries it, with its own sequence
  // number (the laptop's main-scorer lock and "who scored it" use it)
  const DEVICE_KEY = 'cricketRemoteDevice';
  let DEVICE = store.get(DEVICE_KEY);
  if(!/^[A-Za-z0-9_-]{8,64}$/.test(DEVICE || '')){ DEVICE = 'd' + uuid().slice(0, 23); store.set(DEVICE_KEY, DEVICE); }
  let seq = Number(store.get('crSeq')) || 0;
  const nextSeq = () => { seq += 1; store.set('crSeq', String(seq)); return seq; };
  // the same run key twice within 0.7 s is a double tap, not two balls (Settings can switch it off)
  let tapGuard = store.get('crGuard') !== '0';
  let wakeOn = store.get('crWake') !== '0';
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));''')

# ---------------------------------------------------------------- connection
rep('''  const sock = io('/cricket-remote');
  let joined = false, hostOnline = false, everConnected = false, synced = false, joinedAt = 0, gateUp = false;''',
'''  // reconnect quickly (0.5 s, growing to 5 s, with jitter so phones do not stampede)
  const sock = io('/cricket-remote', { reconnectionDelay: 500, reconnectionDelayMax: 5000, randomizationFactor: 0.5 });
  let joined = false, hostOnline = false, everConnected = false, synced = false, joinedAt = 0, gateUp = false;
  // the laptop is connected AND answering the server's checks (false: connected but silent)
  let answering = true;''')
rep('''    const body = pairToken ? { pair: pairToken, label } : session ? { session, label } : null;''',
'''    const body = pairToken ? { pair: pairToken, label, device: DEVICE } : session ? { session, label, device: DEVICE } : null;''')
rep('''        joined = true; hostOnline = !!res.hostOnline; joinedAt = Date.now();''',
'''        joined = true; hostOnline = !!res.hostOnline; joinedAt = Date.now();
        answering = res.answering !== false;''')
rep('''        pump();
        setTimeout(pingLoop, 50);
        return;''', '''        pump();
        setTimeout(beat, 50);
        maybeClaim();
        return;''')
rep('''  sock.on('remote:host', (d) => { hostOnline = !!(d && d.online); renderQueue(); if(hostOnline) pump(); });''',
'''  sock.on('remote:host', (d) => {
    hostOnline = !!(d && d.online);
    if(d && typeof d.answering === 'boolean') answering = d.answering;
    renderQueue(); if(hostOnline && answering) pump();
  });''')
rep('''    if(!hostOnline) return ['bad', runs ? `Laptop offline · ${runs} saved` : 'Laptop offline'];''',
'''    if(!hostOnline) return ['bad', runs ? `Laptop offline · ${runs} saved` : 'Laptop offline'];
    if(!answering) return ['bad', runs ? `Laptop not answering · ${runs} saved` : 'Laptop not answering'];''')
rep('''    const live = sock.connected && joined && hostOnline;''', '''    const live = sock.connected && joined && hostOnline && answering;''')
rep('''    else if(joined && !hostOnline) bar = '💻 The laptop panel is offline — open it (or check its internet). Runs (0–6) are saved on this phone until it is back; nothing else is sent.';''',
'''    else if(joined && !hostOnline) bar = '💻 The laptop panel is offline — open it (or check its internet). Runs (0–6) are saved on this phone until it is back; nothing else is sent.';
    else if(joined && !answering) bar = '💻 The laptop is not answering — its internet may have dropped. It usually comes back by itself in seconds; runs (0–6) are saved here meanwhile, nothing else is sent.';''')
rep('''    document.documentElement.style.setProperty('--team', /^#[0-9a-f]{3,8}$/i.test(team.color || '') ? team.color : '#ff7a00');''',
'''    document.documentElement.style.setProperty('--team', /^#[0-9a-f]{3,8}$/i.test(team.color || '') ? team.color : '#1F6FEB');''')

# ---------------------------------------------------------------- the main scorer (operator lock)
rep('''  renderers.modal = function(){ renderModal(P.modal); };''', '''  renderers.modal = function(){ renderModal(P.modal); };

  /* ---------------- 🎯 main scorer ----------------
     One phone scores, the others watch the score (graphics and clips work
     from any phone). This phone asks to be it when it joins and nobody is;
     taking it from a connected phone is asked first, and that phone is told.
     The laptop enforces it — this only shows it and saves a pointless press. */
  const opOf = () => P.op || null;
  const iAmOp = () => { const o = opOf(); return !!(o && o.device === DEVICE); };
  const watching = () => { const o = opOf(); return !!(o && o.device !== DEVICE); };
  let claimedOnce = false;
  function maybeClaim(){
    if(claimedOnce || !joined) return;
    claimedOnce = true;
    if(opOf()) return;   // someone holds it (or this phone already does)
    send({ t: 'op', op: 'claim' }, null, { quiet: true, done: (res) => { if(res && res.ok && !res.already) toast('🎯 This phone is the main scorer', 'ok', 2200); } });
  }
  function takeOver(){
    const o = opOf();
    if(!o || iAmOp()) return;
    askConfirm(`${o.label || 'Another phone'} is scoring this match right now.\\nTake over? ${o.label || 'That phone'} is told at once and can only watch the score.`,
      () => send({ t: 'op', op: 'claim', force: true }, null, { label: 'Take over', done: (res) => { if(res && res.ok) toast('🎯 This phone is the main scorer now', 'ok', 2400); } }),
      null, { title: 'Take over scoring?', yes: 'Take over', no: 'Cancel', danger: false, icon: '🎯' });
  }
  renderers.op = function(){
    const o = opOf(), mine = iAmOp(), w = watching();
    const ch = $('ch-op');
    ch.hidden = !o;
    ch.classList.toggle('watch', w);
    ch.lastChild.textContent = mine ? 'Main scorer' : o ? `Watching · ${o.label || 'Phone'} scores` : '';
    $('watch').classList.toggle('show', w);
    $('watch-t').textContent = w ? `🎯 ${o.label || 'Another phone'} is scoring — this phone is watching` : '';
    document.body.classList.toggle('watching', w);
    if(sheetMode === 'settings') openSettings();
  };
  $('watch-take').addEventListener('click', takeOver);''')

# ---------------------------------------------------------------- over-end steps in the popup / the docked wheel
rep('''  const SOFT = new Set(['ww-overlay', 'auto-card-modal-overlay']);''', '''  const SOFT = new Set(['ww-overlay', 'auto-card-modal-overlay']);
  // The over's end, as the laptop runs it: what is done, what is now, what is next.
  const STEP_NAME = { wicket: 'Wicket', batter: 'New batter', shot: 'Shot', bowler: 'Next bowler' };
  function flowHtml(m){
    const f = m && m.flow;
    if(!f || !Array.isArray(f.steps) || !f.steps.length) return '';
    const steps = f.steps.map((x, i) => `<li class="${esc(x.state)}"><i>${x.state === 'done' ? '✓' : i + 1}</i>${esc(STEP_NAME[x.k] || x.k)}</li>`).join('<span class="oe-sep">›</span>');
    const b = f.ball;
    const ball = b ? `<div class="oe-ball">Last ball <b>${esc(b.over || '')}</b>${b.striker ? ` · ${esc(b.striker)}` : ''}${b.kind ? ` · ${esc(KIND_TEXT[b.kind] || b.kind)}` : ''}</div>` : '';
    // the shot is saved: it can still be changed, until the next ball
    const shot = f.steps.find(x => x.k === 'shot');
    const edit = m.id !== 'ww-overlay' && shot && shot.state === 'done' && b && b.id
      ? `<div class="oe-edit"><span>${b.shot ? `Shot saved: <b>${esc(b.shot)}</b>` : 'Shot saved'}</span><button type="button" data-wwedit="${esc(b.id)}">Change shot</button></div>` : '';
    return `<ol class="oe" aria-label="End of the over">${steps}</ol>${ball}${edit}`;
  }
  const KIND_TEXT = { '0': 'dot', '4': 'FOUR', '6': 'SIX', W: 'wicket', Wd: 'wide', Nb: 'no ball', B: 'bye', LB: 'leg bye', OT: 'overthrow', PEN: 'penalty' };''')
rep('''    const html = `<div class="wwd-top"><div class="wwd-t"><b>${esc(m.title)}</b><small>${esc(kicker ? kicker.text : '')}</small></div>`''',
'''    const html = (m.flow ? flowHtml(m) : '') + `<div class="wwd-top"><div class="wwd-t"><b>${esc(m.title)}</b><small>${esc(kicker ? kicker.text : '')}</small></div>`''')
rep('''    const html = `<h3>${esc(m.title)}</h3>` + (m.tooBig ? ''', '''    const html = `<h3>${esc(m.title)}</h3>` + flowHtml(m) + (m.tooBig ? ''')

# ---------------------------------------------------------------- settings
rep('''    const saved = queue.filter(it => it.durable).length;
    return `<h3>Settings</h3>`''', '''    const saved = queue.filter(it => it.durable).length;
    const o = opOf();
    const opRow = iAmOp()
      ? `<div class="mrow"><span class="mi">🎯</span><span class="mt2"><b>This phone is the main scorer</b><small>Other phones watch the score; graphics and clips work everywhere</small></span><button type="button" class="act-b" data-op-release>Stop</button></div>`
      : o ? `<div class="mrow"><span class="mi">👀</span><span class="mt2"><b>${esc(o.label || 'Another phone')} is scoring</b><small>This phone watches the score</small></span><button type="button" class="act-b pri" data-op-take>Take over</button></div>`
      : `<div class="mrow"><span class="mi">🎯</span><span class="mt2"><b>No main scorer</b><small>Any phone can score — make this one the only one</small></span><button type="button" class="act-b pri" data-op-claim>Score here</button></div>`;
    return `<h3>Settings</h3>`
      + `<div class="mgrp"><span class="lbl">This phone</span>`
      + `<div class="fld-name"><input type="text" id="set-label" maxlength="40" value="${esc(label)}" aria-label="This phone’s name" enterkeyhint="done"></div>`
      + `<div class="it-t tone-hint full">The name the laptop shows for this phone.</div>${opRow}</div>`
      + `<div class="mgrp"><span class="lbl">Connection health</span><div class="hl-rows" id="set-health">${healthHtml()}</div></div>`''')
rep('''      + `<div class="mgrp"><span class="lbl">Feel</span><button type="button" class="tg${haptics ? ' on' : ''}" data-set-haptics role="switch" aria-checked="${haptics}"><span>Vibrate on presses<small class="tg-d">A short buzz when you press, and when the laptop answers</small></span><i class="sw"></i></button></div>`''',
'''      + `<div class="mgrp"><span class="lbl">Feel</span><button type="button" class="tg${haptics ? ' on' : ''}" data-set-haptics role="switch" aria-checked="${haptics}"><span>Vibrate on presses<small class="tg-d">A short buzz when you press, and when the laptop answers</small></span><i class="sw"></i></button>`
      + `<button type="button" class="tg${tapGuard ? ' on' : ''}" data-set-guard role="switch" aria-checked="${tapGuard}"><span>Double-tap guard<small class="tg-d">The same run key twice within 0.7 s counts once — tap again to score it</small></span><i class="sw"></i></button>`
      + `<button type="button" class="tg${wakeOn ? ' on' : ''}" data-set-wake role="switch" aria-checked="${wakeOn}"><span>Keep the screen on<small class="tg-d">While this page is open</small></span><i class="sw"></i></button></div>`''')
rep('''    if(e.target.closest && e.target.closest('[data-set-haptics]')){ haptics = !haptics; store.set('crHaptics', haptics ? null : '0'); vibrate(10); openSettings(); return; }''',
'''    if(e.target.closest && e.target.closest('[data-set-haptics]')){ haptics = !haptics; store.set('crHaptics', haptics ? null : '0'); vibrate(10); openSettings(); return; }
    if(e.target.closest && e.target.closest('[data-set-guard]')){ tapGuard = !tapGuard; store.set('crGuard', tapGuard ? null : '0'); vibrate(10); openSettings(); return; }
    if(e.target.closest && e.target.closest('[data-set-wake]')){ wakeOn = !wakeOn; store.set('crWake', wakeOn ? null : '0'); if(!wakeOn && wake){ try{ wake.release(); }catch(err){} wake = null; } else keepAwake(); openSettings(); return; }
    if(e.target.closest && e.target.closest('[data-op-take]')){ takeOver(); return; }
    if(e.target.closest && e.target.closest('[data-op-claim]')){ send({ t: 'op', op: 'claim' }, null, { label: 'Main scorer' }); return; }
    if(e.target.closest && e.target.closest('[data-op-release]')){
      askConfirm('Any phone will be able to score again.', () => send({ t: 'op', op: 'release' }, null, { label: 'Main scorer' }), null, { title: 'Stop being the main scorer?', yes: 'Stop', danger: false, icon: '🎯' });
      return;
    }
    const we = e.target.closest && e.target.closest('[data-wwedit]');
    if(we){
      // the shot of the last ball, again: the laptop reopens its wheel for that ball
      hiddenSig = null; lastModalJson = ''; $('wwdock').innerHTML = '';
      send({ t: 'wwedit', id: we.dataset.wwedit }, we, { label: 'Change shot', done: (res) => { if(res && res.ok){ hiddenSig = null; lastModalJson = ''; $('wwdock').innerHTML = ''; renderModal(P.modal); } } });
      return;
    }''')
rep('''  function openSettings(){ openSheet(settingsHtml(), 'settings', { closable: true }); }''',
'''  function openSettings(){
    // typing the name: the sheet is not redrawn under the finger
    if(sheetMode === 'settings' && document.activeElement && document.activeElement.id === 'set-label') return;
    openSheet(settingsHtml(), 'settings', { closable: true });
  }
  document.addEventListener('change', (e) => {
    if(!e.target || e.target.id !== 'set-label') return;
    const v = String(e.target.value || '').replace(/[^\\w .,'()-]/g, '').trim().slice(0, 40);
    label = v || LABEL0; store.set('crLabel', v || null); e.target.value = label;
    if(sock.connected && joined) join();   // the laptop shows the new name
    toast('✓ This phone is now “' + label + '”', 'ok', 1800);
  });
  setInterval(() => { const h = $('set-health'); if(h && sheetMode === 'settings') h.innerHTML = healthHtml(); }, 1500);''')

# ---------------------------------------------------------------- presses
rep('''  const canReach = () => sock.connected && joined && hostOnline;''', '''  const canReach = () => sock.connected && joined && hostOnline && answering;
  // what the operator pressed, in words
  function pressName(cmd, meta){
    if(meta && meta.label) return meta.label;
    if(!cmd) return '';
    if(cmd.t === 'ball') return cmd.pick || DESC[cmd.v] || String(cmd.v);
    return { undo: 'Undo', swap: 'Swap strike', highlight: 'Clip', hl: 'Highlight answer', ww: 'Shot', wwedit: 'Change shot', op: 'Main scorer', quick: cmd.id, gfxoff: 'Off air', ui: 'Tap' }[cmd.t] || cmd.t;
  }
  // scoring presses — the ones the main-scorer lock covers
  const isScoring = (cmd) => !!cmd && (['ball', 'undo', 'swap', 'ww', 'wwedit', 'quick'].includes(cmd.t) || (cmd.t === 'ui' && (!cmd.sec || ((P['sec:' + cmd.sec] || {}).tab === 'match'))));
  /* the last press, in one line under the keys:
     sending → done · checking (the line dropped — asking the laptop) · not done (the laptop's reason) */
  let pressShown = null, pressTimer = null;
  function setPress(it, state, extra){
    pressShown = { id: it.cmdId, state };
    const name = pressName(it.cmd, it.meta);
    const t = { sending: `⏳ <b>${esc(name)}</b> · sending…`, saved: `📥 <b>${esc(name)}</b> · saved on this phone`, checking: `? <b>${esc(name)}</b> · line dropped — asking the laptop if it was done…`,
      ok: `✓ <b>${esc(name)}</b> · done${extra ? ' · ' + esc(extra) : ''}`, bad: `✕ <b>${esc(name)}</b> · not done${extra ? ' — ' + esc(extra) : ''}`, warn: `⚠️ <b>${esc(name)}</b> · ${esc(extra || 'could not confirm')}` }[state] || '';
    $('press').innerHTML = t ? `<span class="pp ${state}">${t}</span>` : '';
    clearTimeout(pressTimer);
    if(state === 'ok') pressTimer = setTimeout(() => { if(pressShown && pressShown.id === it.cmdId && pressShown.state === 'ok') $('press').innerHTML = ''; }, 3500);
    if(it.btn && it.btn.isConnected) it.btn.classList.toggle('checking', state === 'checking');
  }''')
rep('''  function send(cmd, btn, meta){
    meta = meta || {};
    const durable = isRun(cmd);''', '''  function send(cmd, btn, meta){
    meta = meta || {};
    if(watching() && isScoring(cmd)){
      const o = opOf();
      toast(`🎯 ${(o && o.label) || 'Another phone'} is the main scorer — tap “Take over” to score on this phone`, 'bad', 3600);
      vibrate([30, 40, 30]); flash(btn, 'bad'); return;
    }
    const durable = isRun(cmd);''')
rep('''      const why = !sock.connected ? 'No connection' : !joined ? 'Not paired yet' : 'The laptop is offline';''',
'''      const why = !sock.connected ? 'No connection' : !joined ? 'Not paired yet' : !hostOnline ? 'The laptop is offline' : 'The laptop is not answering';''')
rep('''    const it = { cmdId: uuid(), cmd, btn, meta, t0: Date.now(), durable, offline: !canReach(), state: 'saved' };''',
'''    const it = { cmdId: uuid(), seq: nextSeq(), cmd, btn, meta, t0: Date.now(), durable, offline: !canReach(), state: 'saved' };''')
rep('''    if(it.offline) toast(`📥 ${cmd.v} saved on this phone — it goes to the laptop as soon as it is back`, '', 2600);''',
'''    if(it.offline) toast(`📥 ${cmd.v} saved on this phone — it goes to the laptop as soon as it is back`, '', 2600);
    if(!meta.quiet) setPress(it, it.offline ? 'saved' : 'sending');''')
rep('''  function emitAck(ev, data, ms){
    return new Promise((resolve) => sock.timeout(ms).emit(ev, data, (err, res) => resolve(err ? null : res)));
  }''', '''  function emitAck(ev, data, ms){
    return new Promise((resolve) => sock.timeout(ms).emit(ev, data, (err, res) => resolve(err ? null : res)));
  }
  // a press on its way: if the line drops, it is not waited out (10 s) — it is
  // checked with the laptop as soon as the line is back
  let lostPress = null;
  function emitPress(data, ms){
    return new Promise((resolve) => {
      let over = false, slow = null;
      const fin = (v) => { if(over) return; over = true; clearTimeout(slow); if(lostPress === lose) lostPress = null; resolve(v); };
      const lose = () => fin({ lost: true });
      lostPress = lose;
      // a press is answered in 0.1–1 s, even on a slow line: no answer in 2 s → check the line now
      // (the check is answered by the server, not the laptop: a busy laptop never counts as a dead line)
      slow = setTimeout(() => { if(!over) beat(true); }, 2000);
      sock.timeout(ms).emit('remote:cmd', data, (err, res) => fin(err ? null : res));
    });
  }
  sock.on('disconnect', () => { if(lostPress) lostPress(); });
  /* "Was it done?" — a press whose answer was lost (the line dropped, or the
     laptop took too long) is never guessed and never sent again blindly: the
     phone asks the laptop about that press id (a question that changes
     nothing) and shows what the laptop says. */
  async function checkUnknown(it){
    const t0 = Date.now();
    it.state = 'checking';
    setPress(it, 'checking');
    renderQueue();
    for(;;){
      if(!queue.includes(it) || queue[0] !== it) return;
      if(Date.now() - t0 > 45000) return settleUnknown(it, 'gave-up');
      if(!(sock.connected && joined)){ await sleep(400); continue; }
      const r = await emitAck('remote:status', { ids: [it.cmdId] }, 5000);
      const st = r && r.ok && r.st && r.st[it.cmdId];
      if(st && st.state === 'running'){ await sleep(600); continue; }
      if(st && st.state === 'done'){
        queue.shift();
        if(it.durable) saveQueue();
        diag.checked++;
        settle(it, { ok: st.ok, error: st.error || undefined, message: st.message || undefined, recorded: st.recorded, checked: true });
        return;
      }
      if(st && st.state === 'unknown') return settleUnknown(it, 'unknown');
      if(r && r.error === 'unsupported') return settleUnknown(it, 'unsupported');
      await sleep(900);   // no answer yet (the laptop is reconnecting): ask again
    }
  }
  function settleUnknown(it, why){
    if(queue[0] === it) queue.shift();
    diag.checked++;
    sending = false;
    const name = pressName(it.cmd, it.meta);
    if(why === 'unknown'){
      diag.failed++; diag.lastErr = 'did not reach the laptop';
      flash(it.btn, 'bad'); vibrate([30, 40, 30]);
      setPress(it, 'bad', 'it never reached the laptop. Press it again if you still want it.');
      toast(`❌ “${name}” never reached the laptop — it was NOT done. Press it again if you still want it.`, 'bad', 5000);
    } else {
      flash(it.btn, 'bad'); vibrate([30, 40, 30]);
      setPress(it, 'warn', 'could not confirm — check the laptop before pressing again');
      toast(`⚠️ Could not confirm “${name}” — check the score on the laptop before pressing again`, 'bad', 5000);
    }
    if(it.btn && it.btn.isConnected) it.btn.classList.remove('checking');
    if(it.meta.done) it.meta.done(null);
    renderQueue(); renderDiag(); pump();
  }''')
rep('''    if(it.state === 'blocked'){ renderQueue(); return; }   // the operator decides (Try again / ✕)
    if(!hostOnline){''', '''    if(it.state === 'blocked' || it.state === 'checking'){ renderQueue(); return; }   // the operator decides (Try again / ✕) · the laptop is being asked
    if(!hostOnline || !answering){''')
rep('''      if(!it.durable){ queue.shift(); flash(it.btn, 'bad'); toast('💻 The laptop is offline — that was not done', 'bad', 3500); return pump(); }''',
'''      if(!it.durable){ queue.shift(); flash(it.btn, 'bad'); setPress(it, 'bad', hostOnline ? 'the laptop is not answering' : 'the laptop is offline'); toast(hostOnline ? '💻 The laptop is not answering — that was not sent' : '💻 The laptop is offline — that was not done', 'bad', 3500); return pump(); }''')
rep('''    const res = await emitAck('remote:cmd', { cmdId: it.cmdId, cmd: wire }, 10000);''',
'''    const res = await emitPress({ cmdId: it.cmdId, cmd: wire, seq: it.seq }, 10000);''')
rep('''    if(res && res.tm) note(diag.cmds, { rtt: Math.round(rtt), srv: res.tm.srv, host: res.tm.host, at: Date.now() });
    diag.lastCmdId = it.cmdId;
    if(!res || res.retry || res.error === 'laptop-offline'){''', '''    if(res && res.tm) note(diag.cmds, { rtt: Math.round(rtt), srv: res.tm.srv, host: res.tm.host, at: Date.now() });
    diag.lastCmdId = it.cmdId;
    // the answer was lost on the way (the line dropped, or no answer in time):
    // a run is sent again with the SAME id (the laptop does an id once); anything
    // else is checked with the laptop — never guessed, never pressed twice
    if(!it.durable && (!res || res.lost || res.error === 'timeout')){ checkUnknown(it); return; }
    if(res && res.lost){ it.state = 'saved'; retrySoon(400); renderQueue(); return; }
    if(!res || res.retry || res.error === 'laptop-offline'){''')
rep('''      queue.shift(); diag.failed++;
      flash(it.btn, 'bad'); vibrate([30, 40, 30]);
      toast(res && res.error === 'laptop-offline' ? '💻 The laptop is offline — that was not done' : '⚠️ No answer from the laptop — check before pressing again', 'bad', 4500);
      if(it.meta.done) it.meta.done(res);
      return pump();
    }
    queue.shift();
    if(it.durable) saveQueue();
    Object.keys(res.parts || {}).forEach(k => applyPart(k, res.parts[k]));
    if(res.ok){''', '''      queue.shift(); diag.failed++;
      flash(it.btn, 'bad'); vibrate([30, 40, 30]);
      setPress(it, 'bad', res && res.error === 'laptop-offline' ? 'the laptop is offline' : 'no answer from the laptop');
      toast(res && res.error === 'laptop-offline' ? '💻 The laptop is offline — that was not done' : '⚠️ No answer from the laptop — check before pressing again', 'bad', 4500);
      if(it.meta.done) it.meta.done(res);
      return pump();
    }
    queue.shift();
    if(it.durable) saveQueue();
    Object.keys(res.parts || {}).forEach(k => applyPart(k, res.parts[k]));
    settle(it, res, rtt);
  }
  // the laptop's answer to a press (straight away, or found by asking after a lost line)
  function settle(it, res, rtt){
    if(it.btn && it.btn.isConnected) it.btn.classList.remove('checking');
    if(res.ok){
      if(!it.meta.quiet) setPress(it, 'ok', res.checked ? 'confirmed after the line came back' : rtt != null ? Math.round(rtt) + ' ms' : '');
      if(res.checked) toast(`✓ “${pressName(it.cmd, it.meta)}” was done on the laptop — confirmed after the line came back`, 'ok', 3200);''')
rep('''    } else {
      diag.failed++; diag.lastErr = res.message || res.error || '';
      flash(it.btn, 'bad'); vibrate([30, 40, 30]);
      toast('❌ ' + (res.message || 'Not done on the laptop'), 'bad', 4000);''', '''    } else {
      diag.failed++; diag.lastErr = res.message || res.error || '';
      flash(it.btn, 'bad'); vibrate([30, 40, 30]);
      if(!it.meta.quiet || res.error !== 'operator-busy') setPress(it, 'bad', res.message || res.error || '');
      if(!(it.meta.quiet && res.error === 'operator-busy')) toast('❌ ' + (res.message || 'Not done on the laptop'), 'bad', 4000);''')
rep('''    if(it.meta.done) it.meta.done(res);
    renderQueue();
    renderDiag();
    pump();
  }
  document.querySelectorAll('#pad [data-ball]').forEach(b => b.addEventListener('click', () => {
    if(b.disabled) return;''', '''    if(it.meta.done) it.meta.done(res);
    renderQueue();
    renderDiag();
    pump();
  }
  let lastTap = { k: null, at: 0 };
  document.querySelectorAll('#pad [data-ball]').forEach(b => b.addEventListener('click', () => {
    if(b.disabled) return;
    // ✋ a double tap: the same key again within 0.7 s is not a second ball
    const now = performance.now(), k = b.dataset.ball;
    if(tapGuard && lastTap.k === k && now - lastTap.at < 700){
      lastTap = { k: null, at: 0 };   // the next tap counts
      diag.guarded++;
      vibrate([8, 30, 8]);
      toast(`✋ Second “${k}” ignored (double tap) — tap again to score another`, '', 2200);
      return;
    }
    lastTap = { k, at: now };''')
rep('''  $('t-undo').addEventListener('click', (e) => {
    const s = P.score;
    if(!s || !s.last || !s.last.n){ toast('Nothing to undo'); return; }
    send({ t: 'undo', last: { id: s.last.id, n: s.last.n } }, e.currentTarget);
  });''', '''  /* ↩️ Undo names the exact ball first, and says plainly when it was not
     scored on this phone; the laptop still refuses it if the score changed */
  function ballWords(L){
    if(L.wkt) return 'WICKET';
    const k = L.kind;
    if(k === '0') return 'Dot ball';
    if(k === '4') return 'FOUR'; if(k === '6') return 'SIX';
    if(KIND_TEXT[k] && !/^\\d$/.test(k)) return KIND_TEXT[k].replace(/^./, c => c.toUpperCase()) + (L.runs ? ` (${L.runs})` : '');
    return L.runs != null ? `${L.runs} run${L.runs === 1 ? '' : 's'}` : 'The last ball';
  }
  $('t-undo').addEventListener('click', (e) => {
    const s = P.score, btn = e.currentTarget;
    if(!s || !s.last || !s.last.n){ toast('Nothing to undo'); return; }
    const L = s.last;
    const mine = !!(L.byDevice && L.byDevice === DEVICE);
    const from = L.by ? (mine ? 'this phone' : L.by === 'Laptop' ? 'the laptop' : L.by) : null;
    const who = L.bowler || L.striker ? ` · ${L.bowler || '?'} to ${L.striker || '?'}` : '';
    const msg = `${ballWords(L)}${who}${L.over ? ` · ${L.over}` : ''}`
      + (from ? `\\nScored on ${from}.` : '')
      + (from && !mine ? `\\n⚠️ This ball was not scored on this phone — make sure it is the one you mean.` : '');
    askConfirm(msg, () => send({ t: 'undo', last: { id: L.id, n: L.n } }, btn), null,
      { title: 'Undo the last ball?', yes: 'Undo it', no: 'Keep it', danger: true, icon: '↩️' });
  });''')

# ---------------------------------------------------------------- the 2 s line check
i0 = s.index('''  /* ---------------- line check + diagnostics ---------------- */''')
i1 = s.index('''  function renderDiag(){''')
s = s[:i0] + '''  /* ---------------- line check + diagnostics ----------------
     Every 2 s (while the page is on screen): a tiny question to the server,
     answered in 2 s. Two missed in a row (or one right after the network
     changed) means the line is dead even if the phone has not noticed — it
     is dropped and reconnects at once (0.5 s, then growing to 5 s), instead
     of the ~25–30 s a silent line takes to be noticed. The answer also says
     whether the laptop is there and answering. */
  let pingTimer = null, misses = 0;
  function forceReconnect(why){
    diag.reconnects++; diag.lastReconnect = why + ' · ' + timeOf(Date.now());
    try{ if(sock.io && sock.io.engine) sock.io.engine.close(); else { sock.disconnect(); sock.connect(); } }catch(e){}
  }
  async function beat(fast){
    clearTimeout(pingTimer);
    if(document.visibilityState === 'visible' && sock.connected && joined){
      const t = performance.now(), on = sock.id;
      const r = await emitAck('remote:ping', {}, fast ? 1500 : 2000);
      if(sock.id !== on){ pingTimer = setTimeout(beat, 500); return; }   // an answer (or miss) from an older connection
      if(r){
        misses = 0;
        note(diag.pings, Math.round(performance.now() - t), 30); diag.pingFails = 0; diag.lastPingAt = Date.now();
        if(typeof r.hostOnline === 'boolean' && r.hostOnline !== hostOnline){ hostOnline = r.hostOnline; renderQueue(); if(hostOnline) pump(); }
        if(typeof r.answering === 'boolean' && r.answering !== answering){ answering = r.answering; renderQueue(); if(answering) pump(); }
        diag.hostRtt = r.hostRtt == null ? null : r.hostRtt; diag.beatAge = r.beatAge == null ? null : r.beatAge;
      } else {
        misses++; diag.pingFails++;
        if(misses >= 2 || fast){ misses = 0; forceReconnect(fast ? 'network changed' : 'two checks unanswered'); }
      }
      renderConn(); renderDiag();
    } else if(document.visibilityState === 'visible' && !sock.connected && everConnected){
      try{ sock.connect(); }catch(e){}   // still down: try now rather than wait out the backoff
    }
    pingTimer = setTimeout(beat, 2000);
  }
  pingTimer = setTimeout(beat, 1500);
  // the network changed (Wi-Fi ↔ mobile data, back from no signal, screen on again): check at once
  function probeNow(){ if(!sock.connected){ try{ sock.connect(); }catch(e){} return; } beat(true); }
  window.addEventListener('online', probeNow);
  window.addEventListener('offline', () => renderConn());
  try{ const nc = navigator.connection; if(nc && nc.addEventListener) nc.addEventListener('change', probeNow); }catch(e){}
  // a fresh connection starts with a clean line check (misses from while it was down do not count)
  sock.on('connect', () => { diag.pingFails = 0; diag.pings.length = 0; misses = 0; });
  function healthHtml(){
    const ms = (v) => v == null ? '—' : v + ' ms';
    const lastPing = diag.pings.length ? diag.pings[diag.pings.length - 1] : null;
    const runs = queue.filter(it => it.durable).length, live = queue.length - runs;
    const rows = [
      ['Phone ↔ server', !sock.connected ? '<span class="bad">no connection</span>' : `<span class="${lastPing != null && lastPing > 600 ? 'warn' : 'ok'}">${ms(lastPing)}</span>`],
      ['Laptop', !sock.connected || !joined ? '—' : !hostOnline ? '<span class="bad">offline</span>' : !answering ? '<span class="bad">not answering</span>' : `<span class="ok">answering</span>${diag.hostRtt != null ? ' · ' + ms(diag.hostRtt) : ''}`],
      ['Last check', diag.lastPingAt ? esc(timeOf(diag.lastPingAt)) : '—'],
      ['Waiting to send', runs || live ? `<span class="warn">${runs ? runs + ' saved run' + (runs === 1 ? '' : 's') : ''}${runs && live ? ' · ' : ''}${live ? live + ' press' + (live === 1 ? '' : 'es') : ''}</span>` : '0'],
      ['Line dropped & rejoined', String(diag.reconnects) + (diag.lastReconnect ? ` <small class="muted">(${esc(diag.lastReconnect)})</small>` : '')],
      ['Presses checked after a drop', String(diag.checked)],
      ['Double taps stopped', String(diag.guarded)]
    ];
    return rows.map(r => `<span>${esc(r[0])}</span><span>${r[1]}</span>`).join('');
  }
''' + s[i1:]
rep('''  const diag = { cmds: [], pings: [], pingFails: 0, failed: 0, lastOkAt: 0, lastCmdId: '', lastErr: '' };''',
'''  const diag = { cmds: [], pings: [], pingFails: 0, failed: 0, lastOkAt: 0, lastCmdId: '', lastErr: '', reconnects: 0, lastReconnect: '', checked: 0, guarded: 0, hostRtt: null, beatAge: null, lastPingAt: 0 };''')
rep('''      ['Laptop', !sock.connected ? '—' : hostOnline ? (s && !s.online ? '<span class="warn">Connected · lost the server</span>' : '<span class="ok">Connected</span>') : '<span class="bad">Offline</span>'],''',
'''      ['Laptop', !sock.connected ? '—' : hostOnline ? (!answering ? '<span class="bad">Connected · not answering</span>' : s && !s.online ? '<span class="warn">Connected · lost the server</span>' : '<span class="ok">Answering</span>') : '<span class="bad">Offline</span>'],
      ['Server ↔ laptop (check)', diag.hostRtt != null ? ms(diag.hostRtt) : '—'],
      ['Line dropped & rejoined', String(diag.reconnects)],''')
rep('''  window.__crPhone = { diag, queue, state: () => connState() };''',
'''  window.__crPhone = { diag, queue, state: () => connState(), device: DEVICE, next: true, press: () => pressShown, op: () => opOf() };''')
rep('''  async function keepAwake(){ try{ if(navigator.wakeLock && document.visibilityState === 'visible' && !wake){''',
'''  async function keepAwake(){ try{ if(wakeOn && navigator.wakeLock && document.visibilityState === 'visible' && !wake){''')
rep('''  document.addEventListener('visibilitychange', () => { keepAwake(); if(document.visibilityState === 'visible' && !sock.connected) sock.connect(); });''',
'''  document.addEventListener('visibilitychange', () => { keepAwake(); if(document.visibilityState === 'visible') probeNow(); });''')
# for 0.4 s after the sheet closes a full-screen shield takes taps (a double
# tap's second tap must not land on a scoring key). When the sheet closed
# because the docked wheel came back ("Change shot"), a quick tap on the wheel
# landed on the shield with nothing said: say it, as the sheet's wheel does.
rep('''  $('sheet-bg').addEventListener('click', () => { if($('sheet').classList.contains('show')) hideSheet(); });''',
'''  $('sheet-bg').addEventListener('click', () => { if($('sheet').classList.contains('show')) hideSheet(); });
  $('sheet-bg').addEventListener('pointerdown', (e) => {
    if(!$('sheet-bg').classList.contains('shield') || $('sheet').classList.contains('show')) return;
    const svg = document.querySelector('#wwdock.show svg#ww'); if(!svg) return;
    const r = svg.getBoundingClientRect();
    if(e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
    const lbl = $('wwd-lbl'); if(lbl){ lbl.className = 'bad'; lbl.textContent = 'The wheel just opened — tap the spot again'; }
  });''')

# ---------------------------------------------------------------- the wagon wheel: drawn as a ground
# The same 8 zones × inner / deep and the same field units as the laptop (the
# laptop is sent the same x / y): only the phone's drawing changes. A ground
# (rope, 30-yard ring, pitch, OFF / LEG side on the rim), the zone being aimed
# at lit with its name over the finger, a FOUR along the grass to the rope, a
# SIX in the air over it, "saved" with Change for a wrong tap, and this
# batter's earlier shots, faint (switchable).
def cut(start, end, new, keep_end=True):
    global s
    if s.count(start) != 1:
        sys.exit(f'CUT FAILED ({s.count(start)} matches): {start[:90]!r}')
    i0 = s.index(start)
    i1 = s.index(end, i0)
    s = s[:i0] + new + (s[i1:] if keep_end else s[i1 + len(end):])

rep('''  .wwbox{display:flex;justify-content:center;margin:6px 0}''', '''  .wwbox{display:flex;justify-content:center;margin:6px 0;position:relative}''')
rep('''  .wwz{fill:rgba(255,255,255,.04);stroke:rgba(255,255,255,.25);stroke-width:.6}
  .wwz.hot{fill:rgba(250,204,21,.45)}
  .wwl{font-size:6.5px;fill:#fff;text-anchor:middle;dominant-baseline:middle;pointer-events:none;font-weight:700;opacity:.9}
  .wwl.in{font-size:5.2px;opacity:.75}''', r'''  /* the ground: the zones are invisible until one is aimed at */
  .wwz{fill:transparent;stroke:none}
  .wwz.hot{fill:rgba(250,204,21,.5);stroke:#FACC15;stroke-width:1.1;stroke-linejoin:round;filter:drop-shadow(0 0 2px rgba(250,204,21,.7))}
  svg#ww.four .wwz.hot{fill:rgba(76,141,255,.5);stroke:#4C8DFF;filter:drop-shadow(0 0 2px rgba(76,141,255,.7))}
  svg#ww.six .wwz.hot{fill:rgba(167,139,250,.55);stroke:#A78BFA;filter:drop-shadow(0 0 2px rgba(167,139,250,.7))}
  .wwl{font-family:var(--font);font-size:7.3px;font-weight:800;fill:#fff;text-anchor:middle;dominant-baseline:central;pointer-events:none;paint-order:stroke;stroke:rgba(4,30,8,.55);stroke-width:1.5;stroke-linejoin:round;transition:opacity .16s ease-out,font-size .2s ease-out}
  .wwl.in{font-size:5.5px;font-weight:700;fill:rgba(255,255,255,.86);stroke-width:1.2}
  svg#ww.aiming .wwl,svg#ww.picked .wwl{opacity:.38}
  svg#ww.aiming .wwl.hot{opacity:0}
  svg#ww.picked .wwl.hot{opacity:1;font-size:8.4px;fill:#fff}
  svg#ww.picked .wwl.in.hot{font-size:7px}
  .wwrim{font-family:var(--font);font-size:4.6px;font-weight:900;letter-spacing:1.6px;fill:rgba(255,255,255,.55);pointer-events:none}
  svg#ww.nohist .wwh{display:none}''')

cut('''  .wwd-top{display:flex;align-items:center;gap:8px;min-height:34px}''', '''  /* ---------- landscape (a phone on its side''', r'''  /* saved: the wheel stays up a moment (above the keys, never on them) with "Change" */
  .wwdock.after{opacity:1;visibility:visible;transform:none;transition:none}
  .wwdock.after .wwd-skip,.wwdock.after .wwd-hand,.wwdock.after .wwd-off,.wwdock.after .wwd-hist{visibility:hidden}
  .wwdock .oe-ball{display:none}   /* the heading below already names the ball */
  .wwd-top{display:flex;align-items:center;gap:10px;min-height:40px}
  .wwd-av{flex:none;width:38px;height:38px;border-radius:50%;display:grid;place-items:center;font-size:13px;font-weight:900;color:#fff;background:linear-gradient(135deg,#2E7BFF,#1A4FB8);box-shadow:0 0 0 2px var(--acc-line)}
  .wwd-t{flex:1;min-width:0;display:flex;flex-direction:column}
  .wwd-t small{font-size:10.5px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--tx-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .wwd-t small em{font-style:normal;color:var(--acc-tx)}
  .wwd-t b{font-size:18px;font-weight:850;letter-spacing:-.3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .wwd-t b span{font-size:13px;font-weight:600;color:var(--tx-2);letter-spacing:0}
  .wwd-runs{flex:none;display:flex;align-items:center;gap:5px;height:40px;max-width:46%;padding:0 13px;border-radius:13px;background:var(--glass);border:1px solid var(--line-3);box-shadow:var(--glass-hi)}
  .wwd-runs b{font-size:23px;font-weight:900;letter-spacing:-.5px}
  .wwd-runs small{font-size:10.5px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--tx-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .wwd-runs.four{background:linear-gradient(180deg,#3A82FF,#1F5FD8);border-color:rgba(158,195,255,.5);box-shadow:0 6px 20px rgba(31,111,235,.4);color:#fff}
  .wwd-runs.six{background:linear-gradient(180deg,#A783F5,#7048D0);border-color:rgba(214,198,255,.5);box-shadow:0 6px 20px rgba(124,91,214,.4);color:#fff}
  .wwd-runs.four small,.wwd-runs.six small{color:rgba(255,255,255,.88)}
  .wwd-field{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;position:relative}
  .wwd-field .wwbox{height:100%;width:auto;aspect-ratio:1;max-width:100%;margin:0}
  .wwd-field svg{width:100%;height:100%;display:block}
  /* batter's hand, Skip and the earlier shots sit in the corners, off the ground */
  .wwd-hand{position:absolute;left:0;top:0;z-index:1;display:flex;padding:3px;border-radius:11px;background:var(--s3);border:1px solid var(--line)}
  .wwd-hand button{height:28px;padding:0 10px;border-radius:8px;font-size:12px;font-weight:800;color:var(--tx-3)}
  .wwd-hand button.on{background:var(--s1);color:var(--tx);box-shadow:var(--sh-1)}
  .wwd-skip{position:absolute;right:0;top:0;z-index:1;height:34px;padding:0 14px;border-radius:11px;background:var(--s3);border:1px solid var(--line-2);font-weight:800;font-size:13px;color:var(--tx)}
  .wwd-hist{position:absolute;left:0;bottom:0;z-index:1;display:flex;align-items:center;gap:6px;height:28px;padding:0 10px 0 6px;border-radius:999px;font-size:11px;font-weight:800;color:var(--tx-3);background:var(--s3);border:1px solid var(--line-2)}
  .wwd-hist i{width:24px;height:14px;border-radius:7px;background:var(--sw-off);position:relative;transition:background .15s}
  .wwd-hist i:after{content:"";position:absolute;left:2px;top:2px;width:10px;height:10px;border-radius:50%;background:#fff;transition:transform .15s}
  .wwd-hist.on{color:var(--tx)} .wwd-hist.on i{background:var(--ok)} .wwd-hist.on i:after{transform:translateX(10px)}
  .wwd-foot{display:flex;align-items:center;gap:9px;min-height:38px;padding:3px 5px 3px 12px;border-radius:13px;background:var(--chip-bg);border:1px solid var(--line);font-size:12.5px;color:var(--tx-2)}
  .wwd-foot .wwd-ic{flex:none;display:none}
  .wwd-foot #wwd-lbl{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.25}
  .wwd-foot #wwd-lbl b{color:var(--tx);font-weight:800;font-size:13.5px}
  .wwd-foot #wwd-lbl small{display:block;font-size:11px;color:var(--tx-3);overflow:hidden;text-overflow:ellipsis}
  .wwd-foot.aim{background:var(--warn-soft);border-color:color-mix(in srgb,var(--warn) 45%,transparent)}
  .wwd-foot.aim #wwd-lbl{color:var(--warn-tx)}
  .wwd-foot.aim #wwd-lbl b{font-size:14.5px}
  .wwd-foot.aim .wwd-ic{display:block;width:10px;height:10px;border-radius:50%;background:var(--warn);box-shadow:0 0 0 4px color-mix(in srgb,var(--warn) 25%,transparent);animation:wwpulse 1s ease-in-out infinite}
  .wwd-foot.ok{background:var(--ok-soft);border-color:color-mix(in srgb,var(--ok) 50%,transparent)}
  .wwd-foot.ok #wwd-lbl,.wwd-foot #wwd-lbl.done{color:var(--ok-tx)}
  .wwd-foot.ok .wwd-ic{display:grid;place-items:center;width:24px;height:24px;border-radius:50%;background:var(--ok);color:#05230b;font-weight:900;font-size:13px}
  .wwd-foot.bad{background:var(--bad-soft);border-color:color-mix(in srgb,var(--bad) 45%,transparent)}
  .wwd-foot #wwd-lbl.bad{color:var(--bad-tx);font-weight:700}
  .wwd-foot.aim .wwd-off,.wwd-foot.ok .wwd-off{display:none}
  .wwd-off,.wwd-chg{flex:none;height:30px;padding:0 11px;border-radius:10px;border:1px solid var(--line-2);font-size:12px;font-weight:800;color:var(--tx-2);background:var(--s2)}
  .wwd-chg{color:var(--tx)}
  @keyframes wwpulse{50%{box-shadow:0 0 0 7px color-mix(in srgb,var(--warn) 0%,transparent)}}
  svg#ww{touch-action:none}
  svg#ww .aim-l{fill:none;stroke:#fff;stroke-width:1.7;stroke-linecap:round}
  svg#ww .aim-l.run{stroke-dasharray:3 2}
  svg#ww.picked .aim-l.run{stroke-dasharray:none}
  svg#ww .aim-l.four{stroke:#93C5FD} svg#ww .aim-l.six{stroke:#C4B5FD;stroke-width:1.9}
  svg#ww .aim-s{fill:none;stroke:rgba(0,0,0,.35);stroke-width:2.6;stroke-linecap:round}
  svg#ww .aim-s.six{stroke-width:1.1;stroke-dasharray:1.4 1.6}
  svg#ww .aim-b{fill:#fff;stroke:#0b1220;stroke-width:.8}
  svg#ww .aim-r{fill:none;stroke-width:.7}
  svg#ww .aim-f{fill:rgba(255,255,255,.16);stroke:rgba(255,255,255,.65);stroke-width:.6}
  svg#ww .aim-f2{fill:none;stroke:rgba(255,255,255,.22);stroke-width:.5}
  svg#ww .aim-c rect,svg#ww .aim-c path{fill:#0B1018;stroke:#FACC15;stroke-width:.9;stroke-linejoin:round}
  svg#ww .aim-c rect.tc{stroke:none}
  svg#ww .aim-c text{font-family:var(--font);text-anchor:middle;dominant-baseline:central}
  svg#ww .aim-c .t1{font-size:8.6px;font-weight:900;fill:#fff;letter-spacing:.2px}
  svg#ww .aim-c .t2{font-size:5px;font-weight:800;fill:#FDE68A;letter-spacing:.5px}
  svg#ww .aim-n text{font-family:var(--font);font-size:8.6px;font-weight:900;fill:#fff;text-anchor:middle;dominant-baseline:central}
  /* the aim layer is built once and moved: what a kind of shot does not use stays hidden */
  svg#ww .aim:not(.on){display:none}
  svg#ww .aim-r,svg#ww .aim-n{display:none}
  svg#ww .aim.four .aim-r,svg#ww .aim.four .aim-n,svg#ww .aim.six .aim-r.r1,svg#ww .aim.six .aim-n{display:inline}
  svg#ww .aim-n circle{stroke:#fff;stroke-width:1}
  svg#ww .aim-rp{fill:none;stroke:#FDE047;stroke-width:1.1;opacity:0}
  svg#ww .aim.four .aim-rp{stroke:#93C5FD} svg#ww .aim.six .aim-rp{stroke:#C4B5FD}
  svg#ww .aim-b,svg#ww .aim-f,svg#ww .aim-f2,svg#ww .aim-n,svg#ww .aim-r,svg#ww .aim-rp,svg#ww .aim-c,svg#ww .wwbat,svg#ww .wwh circle,svg#ww .wwl{transform-box:fill-box;transform-origin:center}
  /* the zone lights up softly, and flashes once when the shot is saved */
  svg#ww .wwz{transition:fill .15s ease-out}
  svg#ww.picked .wwz.hot{animation:wwFlash .55s ease-out}
  @keyframes wwFlash{from{fill:rgba(255,255,255,.6)}}
  /* the line under the wheel: colours fade over, "saved" ticks in, a mistake shakes */
  .wwd-foot{transition:background-color .2s ease-out,border-color .2s ease-out}
  .wwd-foot.ok .wwd-ic{animation:wwTick .45s cubic-bezier(.2,1.5,.4,1)}
  @keyframes wwTick{from{transform:scale(0) rotate(-45deg)}}
  .wwd-foot.ok #wwd-lbl{animation:wwTxt .26s ease-out}
  .wwd-chg{animation:wwTxt .28s .12s ease-out both}
  @keyframes wwTxt{from{opacity:0;transform:translateY(5px)}}
  .wwd-foot.bad{animation:wwShake .34s ease-in-out}
  @keyframes wwShake{20%{transform:translateX(-5px)}40%{transform:translateX(4px)}60%{transform:translateX(-3px)}80%{transform:translateX(2px)}}

''')

# the dock's heading: who, off whom, what it was worth; the hand, Skip and
# the earlier shots in the field's corners; the line under it
cut('''    const html = (m.flow ? flowHtml(m) : '') + `<div class="wwd-top">''', '''    const rc = dockRect() ||''', r'''    const hint = `<b>${it && it.boundary ? 'Tap the boundary it went to' : 'Tap where the ball went'}</b><small>or just score the next ball</small>`;
    const html = (m.flow ? flowHtml(m) : '') + wwHead(m, it, kicker)
      + `<div class="wwd-field">${it ? wheelSvg(it) : ''}`
      + (hands.length ? `<div class="wwd-hand">${hands.map(h => `<button class="${h.on ? 'on' : ''}" ${ds(h)}>${/^btn:Right/.test(h.sig) ? 'RHB' : 'LHB'}</button>`).join('')}</div>` : '')
      + (skip ? `<button class="wwd-skip" ${ds(skip)}>Skip</button>` : '')
      + (it && Array.isArray(it.hist) && it.hist.length ? `<button type="button" class="wwd-hist${wwHistOn ? ' on' : ''}" data-ww-hist aria-pressed="${wwHistOn}"><i></i>${it.hist.length} earlier</button>` : '')
      + `</div>`
      + `<div class="wwd-foot"><span class="wwd-ic"></span><span id="wwd-lbl">${hint}</span>${off ? `<button class="wwd-off" ${ds(off)}>Turn off</button>` : ''}</div>`;
''')
rep('''  function showDock(m){
    const d = $('wwdock'), items = m.items || [];''', '''  function showDock(m){
    wwEndAfter();
    const d = $('wwdock'), items = m.items || [];''')
rep('''    wwItem = isWw ? (m.items || []).find(x => x.k === 'ww') || null : null;''', '''    wwItem = isWw ? (m.items || []).find(x => x.k === 'ww') || null : null;
    if(m && !isWw) wwEndAfter();   // another popup: the saved wheel goes''')
rep('''  function go(t){
    if(!TABS.includes(t)) return;''', '''  function go(t){
    if(!TABS.includes(t)) return;
    if(t !== tab) wwEndAfter();''')
rep('''  function send(cmd, btn, meta){
    meta = meta || {};''', '''  function send(cmd, btn, meta){
    meta = meta || {};
    if(cmd && /^(ball|undo|swap|quick)$/.test(cmd.t)) wwEndAfter();   // the next ball: the saved wheel goes''')
rep('''      hiddenSig = null; lastModalJson = ''; $('wwdock').innerHTML = '';
      send({ t: 'wwedit',''', '''      wwEndAfter(); hiddenSig = null; lastModalJson = ''; $('wwdock').innerHTML = '';
      send({ t: 'wwedit',''')
rep('''    const lbl = $('wwd-lbl'); if(lbl){ lbl.className = 'bad'; lbl.textContent = 'The wheel just opened — tap the spot again'; }''',
    '''    wwFoot('bad', 'The wheel just opened — tap the spot again');''', 2)

cut('''  function wheelSvg(it){''', '''  const armed = new Map();''', r'''  /* The wagon wheel drawn as a ground: the rope, the 30-yard ring (the line
     between "inner" and "deep"), the pitch with the batter at the top, OFF /
     LEG side on the rim (mirrored for a left-hander) and this batter's earlier
     shots, faint. The zones are the laptop's, in the laptop's field units. */
  var wwHistOn = store.get('crWwHist') !== '0';
  var wwAfterT = 0;
  const WW_SHORT = { 'Deep square leg': 'Deep sq. leg', 'Deep mid-wicket': 'Deep mid-wkt' };
  function wwSixOf(it){ return it && it.ball ? !!it.ball.six : /\bSIX\b/i.test((P.modal && P.modal.title) || ''); }
  function wheelSvg(it){
    const zones = it.zones || [], L = it.hand === 'L', six = wwSixOf(it);
    const P2 = (r, d) => pt(r, d).map(f2).join(' ');
    const parts = [`<defs>`
      + `<radialGradient id="wwg-og" r=".62"><stop offset="0" stop-color="#4FAE33"/><stop offset=".55" stop-color="#3C9628"/><stop offset="1" stop-color="#2A7A1D"/></radialGradient>`
      + `<radialGradient id="wwg-in" r=".5"><stop offset="0" stop-color="#5CBB3C" stop-opacity=".55"/><stop offset="1" stop-color="#5CBB3C" stop-opacity="0"/></radialGradient>`
      + `<linearGradient id="wwg-band" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#123D0E"/><stop offset="1" stop-color="#0B2C09"/></linearGradient>`
      + `<linearGradient id="wwg-pitch" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#E3C48C"/><stop offset=".5" stop-color="#D2B074"/><stop offset="1" stop-color="#C49E62"/></linearGradient>`
      + `<pattern id="wwg-st" width="16" height="16" patternUnits="userSpaceOnUse" x="-8"><rect width="8" height="16" fill="rgba(255,255,255,.045)"/></pattern>`
      + `<clipPath id="wwg-clip"><circle r="100"/></clipPath>`
      + `<path id="wwg-arcl" d="M${P2(105, 200)}A105 105 0 0 1 ${P2(105, 340)}"/><path id="wwg-arcr" d="M${P2(105, 20)}A105 105 0 0 1 ${P2(105, 160)}"/>`
      + `</defs>`];
    // the stands' edge, with the off / leg side written on it
    parts.push(`<circle r="110.5" fill="url(#wwg-band)"/><circle r="110.2" fill="none" stroke="rgba(255,255,255,.08)" stroke-width=".6"/>`);
    parts.push(`<text class="wwrim"><textPath href="#wwg-arcl" xlink:href="#wwg-arcl" startOffset="50%" text-anchor="middle">${L ? 'LEG SIDE' : 'OFF SIDE'}</textPath></text>`
      + `<text class="wwrim"><textPath href="#wwg-arcr" xlink:href="#wwg-arcr" startOffset="50%" text-anchor="middle">${L ? 'OFF SIDE' : 'LEG SIDE'}</textPath></text>`);
    // the grass: mowing stripes, a lighter square in the middle
    parts.push(`<g clip-path="url(#wwg-clip)"><circle r="100" fill="url(#wwg-og)"/><rect x="-100" y="-100" width="200" height="200" fill="url(#wwg-st)"/><circle r="55" fill="url(#wwg-in)"/></g>`);
    zones.forEach(z => {
      parts.push(`<path class="wwz" data-z="${esc(z.id)}" data-d="inner" d="${sector(16, 55, z.a0, z.a1)}"/>`);
      parts.push(`<path class="wwz" data-z="${esc(z.id)}" data-d="deep" d="${sector(55, 100, z.a0, z.a1)}"/>`);
    });
    parts.push(`<g stroke="rgba(255,255,255,.13)" stroke-width=".45" pointer-events="none">` + zones.map(z => { const [x0, y0] = pt(16, z.a0), [x1, y1] = pt(100, z.a0); return `<line x1="${f2(x0)}" y1="${f2(y0)}" x2="${f2(x1)}" y2="${f2(y1)}"/>`; }).join('') + `</g>`);
    // the 30-yard ring and the rope
    parts.push(`<circle r="55" fill="none" stroke="rgba(255,255,255,.75)" stroke-width=".7" stroke-dasharray="2.6 2.2" pointer-events="none"/>`);
    parts.push(`<circle r="100" fill="none" stroke="rgba(0,0,0,.35)" stroke-width="2.2" pointer-events="none"/><circle r="100" fill="none" stroke="#F4F7FB" stroke-width="1.1" pointer-events="none"/>`);
    // the pitch, its creases and stumps
    parts.push(`<g pointer-events="none"><rect x="-4" y="-15.5" width="8" height="31" rx="1.2" fill="url(#wwg-pitch)"/>`
      + `<path d="M-4 -11.5h8M-4 11.5h8" stroke="rgba(255,255,255,.9)" stroke-width=".35"/>`
      + `<path d="M-1.3 -14h.7v1.6h-.7zM-.35 -14h.7v1.6h-.7zM.6 -14h.7v1.6h-.7zM-1.3 12.4h.7v1.6h-.7zM-.35 12.4h.7v1.6h-.7zM.6 12.4h.7v1.6h-.7z" fill="#7A4A1E"/></g>`);
    // this batter's earlier shots, faint
    const hist = (Array.isArray(it.hist) ? it.hist : []).slice(-36);
    if(hist.length){
      parts.push(`<g class="wwh" pointer-events="none">` + hist.map(h => {
        const x = Number(h.x), y = Number(h.y);
        if(!isFinite(x) || !isFinite(y) || Math.hypot(x, y) > 112) return '';
        const c = h.k === 6 ? '#C4B5FD' : h.k === 4 ? '#93C5FD' : '#FFFFFF';
        const ln = h.k === 6
          ? `<path d="M0 -11.5Q${f2(x / 2 + (y + 11.5) * .18)} ${f2((y - 11.5) / 2 - x * .18)} ${f2(x)} ${f2(y)}" fill="none" stroke="${c}" stroke-opacity=".55" stroke-width=".8" stroke-dasharray="1.6 1.2"/>`
          : `<line x1="0" y1="-11.5" x2="${f2(x)}" y2="${f2(y)}" stroke="${c}" stroke-opacity=".45" stroke-width=".75"/>`;
        return ln + `<circle cx="${f2(x)}" cy="${f2(y)}" r="1.7" fill="${c}" fill-opacity=".85" stroke="rgba(0,0,0,.35)" stroke-width=".4"/>`;
      }).join('') + `</g>`);
    }
    zones.forEach(z => {
      const m = (z.a0 + z.a1) / 2, [xd, yd] = pt(79, m), [xi, yi] = pt(37, m);
      parts.push(`<text class="wwl" data-z="${esc(z.id)}" data-d="deep" x="${f2(xd)}" y="${f2(yd)}">${esc(WW_SHORT[z.deep] || z.deep)}</text>`
        + `<text class="wwl in" data-z="${esc(z.id)}" data-d="inner" x="${f2(xi)}" y="${f2(yi)}">${esc(z.inner)}</text>`);
    });
    parts.push(`<g class="aim" pointer-events="none"></g>`);
    // the batter, at the top
    parts.push(`<g pointer-events="none"><circle class="wwbat" cx="0" cy="-11.5" r="4.6" fill="rgba(76,141,255,.28)"/><circle cx="0" cy="-11.5" r="2.4" fill="#fff" stroke="#1F6FEB" stroke-width=".9"/></g>`);
    const sig = zones.map(z => z.a0).join(',') + '|' + (it.boundary ? 1 : 0);
    const cls = ((six ? 'six' : it.boundary ? 'four' : '') + (wwHistOn ? '' : ' nohist')).trim();
    return `<div class="wwbox"><svg id="ww"${cls ? ` class="${cls}"` : ''} viewBox="-112 -112 224 224" data-boundary="${it.boundary ? 1 : 0}" data-hand="${L ? 'L' : 'R'}" data-id="${esc(it.id || '')}" data-sig="${esc(sig)}">${parts.join('')}</svg></div>`;
  }
  // the heading over the docked wheel: the batter, off whom, what it was worth
  function wwInitials(n){
    const w = String(n || '').trim().split(/\s+/).filter(Boolean);
    if(!w.length) return '?';
    return (w.length > 1 ? w[0][0] + w[w.length - 1][0] : w[0].slice(0, 2)).toUpperCase();
  }
  function wwHead(m, it, kicker){
    const b = (it && it.ball) || {};
    let over = b.over, bat = b.bat, bowl = b.bowl, runs = b.runs;
    // a laptop still on the older page script sends no heading: read its words
    if(!bat && kicker){ const k = /^Over\s+(.+?)\s+·\s+(.+?)(?:\s+off\s+(.+))?$/.exec(kicker.text || ''); if(k){ over = k[1]; bat = k[2]; bowl = k[3] || ''; } }
    if(!runs) runs = String(m.title || '').replace(/^\s*Where did it go\??\s*/i, '').trim();
    const six = b.six || /^SIX$/i.test(runs), four = !six && (b.boundary || /^FOUR$/i.test(runs));
    const n = /^(\d+)\s+(.+)$/.exec(runs || '');
    const inner = /^SIX$/i.test(runs) ? '<b>6</b><small>Six</small>' : /^FOUR$/i.test(runs) ? '<b>4</b><small>Four</small>'
      : n ? `<b>${esc(n[1])}</b><small>${esc(n[2])}</small>` : `<small>${esc(runs)}</small>`;
    return `<div class="wwd-top"><div class="wwd-av">${esc(wwInitials(bat))}</div>`
      + `<div class="wwd-t"><small>Shot${over ? ` · Over <em>${esc(over)}</em>` : ''}</small><b>${esc(bat || m.title || 'Shot')}${bowl ? ` <span>off ${esc(bowl)}</span>` : ''}</b></div>`
      + (runs ? `<div class="wwd-runs${six ? ' six' : four ? ' four' : ''}">${inner}</div>` : '') + `</div>`;
  }
  // the line under the docked wheel: a hint, the spot aimed at, saved (with Change), or what went wrong
  function wwFoot(cls, html, changeId){
    const lbl = $('wwd-lbl'); if(!lbl) return;
    const foot = lbl.closest('.wwd-foot');
    if(foot){
      // a second mistake in a row shakes again
      if((cls === 'bad' || cls === 'ok') && foot.classList.contains(cls)){ foot.className = 'wwd-foot'; void foot.offsetWidth; }
      foot.className = 'wwd-foot' + (cls ? ' ' + cls : '');
      const ic = foot.querySelector('.wwd-ic'); if(ic) ic.textContent = cls === 'ok' ? '✓' : '';
      const old = foot.querySelector('.wwd-chg'); if(old) old.remove();
      if(changeId){ const b = document.createElement('button'); b.type = 'button'; b.className = 'wwd-chg'; b.dataset.wwedit = changeId; b.textContent = 'Change'; foot.appendChild(b); }
    }
    lbl.className = cls === 'ok' ? 'done' : cls === 'bad' ? 'bad' : '';
    lbl.innerHTML = html;
  }
  // saved: the docked wheel stays up a moment with the shot and "Change"; the
  // next ball, another popup or another tab ends it at once
  function wwAfter(ms){ const d = $('wwdock'); clearTimeout(wwAfterT); d.classList.add('after'); wwAfterT = setTimeout(wwEndAfter, ms || 3500); }
  function wwEndAfter(){ clearTimeout(wwAfterT); wwAfterT = 0; const d = $('wwdock'); if(d && d.classList.contains('after')) d.classList.remove('after'); }
  // the earlier shots: on / off, remembered on this phone
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-ww-hist]'); if(!b) return;
    wwHistOn = !wwHistOn; store.set('crWwHist', wwHistOn ? null : '0');
    document.querySelectorAll('[data-ww-hist]').forEach(x => { x.classList.toggle('on', wwHistOn); x.setAttribute('aria-pressed', String(wwHistOn)); });
    document.querySelectorAll('svg#ww').forEach(s => s.classList.toggle('nohist', !wwHistOn));
    vibrate(5);
  });

''')

cut('''  function wwDraw(svg, x, y, hit, final){''', '''  function wwPoint(svg, e){''', r'''  /* The aim layer: built once per wheel and then only moved, so what is on it
     can animate — the finger's ring and the spot's name pop in, the name bumps
     when the finger crosses into another zone (with a light buzz), and on
     release the shot is drawn out from the bat, the ball lands, a ring spreads
     and a FOUR / SIX mark pops up. Only these marks move: the field itself
     never moves, so a quick tap always lands where it looks. */
  const WW_RM = (() => { try{ return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); }catch(e){ return false; } })();
  const WW_POP = 'cubic-bezier(.2,1.5,.4,1)', WW_OUT = 'cubic-bezier(.16,1,.3,1)';
  function wwAnim(el, kf, o){ if(WW_RM || !el || typeof el.animate !== 'function') return null; try{ return el.animate(kf, o); }catch(e){ return null; } }
  function wwLen(el){ try{ const n = el.getTotalLength(); if(n > 0) return n; }catch(e){} return 0; }
  const wwSet = (el, o) => { for(const k in o) el.setAttribute(k, o[k]); };
  function wwLayer(svg){
    const g = svg.querySelector('.aim'); if(!g) return null;
    if(g._l && g._l.l.parentNode === g) return g._l;
    g.innerHTML = '<path class="aim-s"/><path class="aim-l"/><circle class="aim-r r1"/><circle class="aim-r r2"/><circle class="aim-rp" r="3"/><circle class="aim-b"/>'
      + '<g class="aim-n"><circle r="7"/><text></text></g><circle class="aim-f2" r="15.5"/><circle class="aim-f" r="11"/>'
      + '<g class="aim-c"><rect class="cb" height="22" rx="6"/><path class="tip"/><rect class="tc" width="8" height="2"/><text class="t1"></text><text class="t2"></text></g>';
    const q = (sel) => g.querySelector(sel);
    g._l = { g, s: q('.aim-s'), l: q('.aim-l'), r1: q('.r1'), r2: q('.r2'), rp: q('.aim-rp'), b: q('.aim-b'), n: q('.aim-n'), nc: q('.aim-n circle'), nt: q('.aim-n text'),
      f: q('.aim-f'), f2: q('.aim-f2'), c: q('.aim-c'), cb: q('.aim-c .cb'), tip: q('.aim-c .tip'), tc: q('.aim-c .tc'), t1: q('.aim-c .t1'), t2: q('.aim-c .t2'), key: '', fades: [] };
    return g._l;
  }
  // the field's opening: the names and the rim come up, this batter's earlier shots run out from the bat
  function wwEnter(svg){
    if(WW_RM) return;
    wwAnim(svg, [{ opacity: .35 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
    svg.querySelectorAll('.wwl').forEach((t, i) => wwAnim(t, [{ opacity: 0, transform: 'translateY(2.5px)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: 50 + i * 14, easing: WW_OUT, fill: 'backwards' }));
    svg.querySelectorAll('.wwrim').forEach(t => wwAnim(t, [{ opacity: 0 }, { opacity: 1 }], { duration: 400, delay: 120, easing: 'ease-out', fill: 'backwards' }));
    svg.querySelectorAll('.wwh line').forEach((p, i) => {
      const n = wwLen(p) || Math.hypot(p.x2.baseVal.value - p.x1.baseVal.value, p.y2.baseVal.value - p.y1.baseVal.value);
      if(n) wwAnim(p, [{ strokeDasharray: `${n}`, strokeDashoffset: n }, { strokeDasharray: `${n}`, strokeDashoffset: 0 }], { duration: 420, delay: 160 + i * 45, easing: WW_OUT, fill: 'backwards' });
    });
    svg.querySelectorAll('.wwh path').forEach((p, i) => wwAnim(p, [{ opacity: 0 }, { opacity: 1 }], { duration: 380, delay: 160 + i * 45, easing: 'ease-out', fill: 'backwards' }));
    svg.querySelectorAll('.wwh circle').forEach((c, i) => wwAnim(c, [{ transform: 'scale(0)' }, { transform: 'scale(1)' }], { duration: 260, delay: 420 + i * 45, easing: WW_POP, fill: 'backwards' }));
    const h = svg.querySelector('.wwbat'); if(h) wwAnim(h, [{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(2.4)', opacity: 0 }], { duration: 900, iterations: 2, easing: 'ease-out' });
    // docked: the batter's badge and the runs pop in over the wheel
    const dk = svg.closest('#wwdock');
    if(dk) dk.querySelectorAll('.wwd-av, .wwd-runs').forEach((el, i) => wwAnim(el, [{ transform: 'scale(.55)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 380, delay: 40 + i * 70, easing: WW_POP, fill: 'backwards' }));
  }
  // a wheel shown for a ball: the opening plays once; the same ball's wheel
  // mirrored for the other hand only cross-fades its names
  var wwSeen = null;
  function wwShown(svg){
    const id = svg.dataset.id || '-', hand = svg.dataset.hand || 'R';
    if(wwSeen && wwSeen.id === id && wwSeen.hand !== hand) wwRelabel(svg); else wwEnter(svg);
    wwSeen = { id, hand };
  }
  // the batter's hand changed: the mirrored names cross-fade in
  function wwRelabel(svg){
    svg.querySelectorAll('.wwl, .wwrim').forEach((t, i) => wwAnim(t, [{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: i * 8, easing: 'ease-out', fill: 'backwards' }));
  }
  // a "4" / "6" mark beside where the ball reached the rope
  function wwMarkAt(ang){ const a = ang + .16; return [r1(86 * Math.sin(a)), r1(-86 * Math.cos(a))]; }
  function wwDraw(svg, x, y, hit, final){
    svg.querySelectorAll('.wwz, .wwl').forEach(p => p.classList.toggle('hot', !!hit && p.dataset.z === hit.z.id && p.dataset.d === hit.depth));
    svg.classList.toggle('aiming', !!hit && !final);
    svg.classList.toggle('picked', !!hit && !!final);
    const L = wwLayer(svg); if(!L) return;
    L.fades.forEach(a => { try{ a.cancel(); }catch(e){} }); L.fades = [];
    if(!hit){ L.g.setAttribute('class', 'aim'); L.key = ''; return; }
    const boundary = svg.dataset.boundary === '1';
    const kind = svg.classList.contains('six') ? 'six' : boundary ? 'four' : 'run';
    const ang = Math.atan2(x, -y);
    const at = (r) => [r1(r * Math.sin(ang)), r1(-r * Math.cos(ang))];
    const end = boundary ? at(WW_ROUT) : [r1(x), r1(y)];
    const [bx, by] = WW_BAT;
    let tipPt = end;
    if(kind === 'six'){
      // in the air: a curve over the rope, its shadow straight along the grass
      const land = at(107); tipPt = land;
      const cx = r1((bx + land[0]) / 2 + (land[1] - by) * .3), cy = r1((by + land[1]) / 2 - (land[0] - bx) * .3);
      wwSet(L.l, { d: `M${bx} ${by}Q${cx} ${cy} ${land[0]} ${land[1]}`, class: 'aim-l six' });
      wwSet(L.s, { d: `M${bx} ${by}L${land[0]} ${land[1]}`, class: 'aim-s six' });
      wwSet(L.r1, { cx: land[0], cy: land[1], r: 5.5, stroke: '#C4B5FD', 'stroke-opacity': .55 });
    } else {
      // along the grass (to the rope for a four)
      const d = `M${bx} ${by}L${end[0]} ${end[1]}`;
      wwSet(L.l, { d, class: 'aim-l ' + kind });
      wwSet(L.s, { d, class: 'aim-s' });
      wwSet(L.r1, { cx: end[0], cy: end[1], r: 7, stroke: '#93C5FD', 'stroke-opacity': .35 });
      wwSet(L.r2, { cx: end[0], cy: end[1], r: 4.6, stroke: '#93C5FD', 'stroke-opacity': .7 });
    }
    wwSet(L.b, { cx: tipPt[0], cy: tipPt[1], r: final ? 3 : 2.7 });
    L.b.style.stroke = kind === 'six' ? '#5B21B6' : '';
    wwSet(L.rp, { cx: tipPt[0], cy: tipPt[1] });
    if(kind !== 'run'){
      const [mx, my] = wwMarkAt(ang);
      wwSet(L.nc, { cx: mx, cy: my, fill: kind === 'six' ? '#7C5BD6' : '#1F6FEB' });
      wwSet(L.nt, { x: mx, y: r1(my + .3) }); L.nt.textContent = kind === 'six' ? '6' : '4';
    }
    // the finger on the glass, and the spot's name above it (never under the finger)
    const fx = r1(x), fy = r1(y);
    wwSet(L.f, { cx: fx, cy: fy }); wwSet(L.f2, { cx: fx, cy: fy });
    const side = Math.abs(x) < 3 ? 'STRAIGHT' : ((x < 0) !== (svg.dataset.hand === 'L') ? 'OFF SIDE' : 'LEG SIDE');
    const name = String(hit.label || '').toUpperCase();
    const sub = side + ' · ' + (kind === 'six' ? 'SIX' : kind === 'four' ? 'BOUNDARY' : hit.depth === 'deep' ? 'DEEP' : 'INFIELD');
    const w = Math.max(52, name.length * 6 + 16, sub.length * 3.6 + 14);
    const below = fy - 41 < -108;
    const cy = below ? fy + 30 : fy - 30;
    const cx = r1(Math.max(-108 + w / 2, Math.min(108 - w / 2, fx)));
    wwSet(L.cb, { x: r1(cx - w / 2), y: r1(cy - 11), width: r1(w) });
    wwSet(L.tip, { d: below ? `M${r1(fx - 3.4)} ${r1(cy - 11)}L${fx} ${r1(cy - 15)}L${r1(fx + 3.4)} ${r1(cy - 11)}Z` : `M${r1(fx - 3.4)} ${r1(cy + 11)}L${fx} ${r1(cy + 15)}L${r1(fx + 3.4)} ${r1(cy + 11)}Z` });
    wwSet(L.tc, { x: r1(fx - 4), y: r1(below ? cy - 11.9 : cy + 9.9) });
    wwSet(L.t1, { x: cx, y: r1(cy - 3) }); L.t1.textContent = name;
    wwSet(L.t2, { x: cx, y: r1(cy + 5.6) }); L.t2.textContent = sub;
    L.c.style.transformOrigin = below ? '50% 0%' : '50% 100%';
    L.g.setAttribute('class', `aim on ${kind}${final ? ' final' : ''}`);
    const key = hit.z.id + '/' + hit.depth;
    if(!final){
      if(!L.key){
        wwAnim(L.f, [{ transform: 'scale(.3)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 200, easing: WW_POP });
        wwAnim(L.f2, [{ transform: 'scale(.5)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 300, easing: WW_OUT });
        wwAnim(L.c, [{ transform: 'scale(.6) translateY(6px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 220, easing: WW_POP });
      } else if(key !== L.key){
        wwAnim(L.c, [{ transform: 'scale(1.09)' }, { transform: 'none' }], { duration: 160, easing: 'ease-out' });
        vibrate(6);
      }
      L.key = key;
    } else {
      // saved: the finger and its name fade, the shot runs out from the bat, the ball lands, a ring spreads
      const dur = kind === 'six' ? 420 : 280;
      [L.f, L.f2, L.c].forEach(el => {
        const a = wwAnim(el, [{ opacity: 1 }, { opacity: 0 }], { duration: 180, easing: 'ease-out', fill: 'forwards' });
        if(a) L.fades.push(a); else { el.style.opacity = '0'; L.fades.push({ cancel: () => { el.style.opacity = ''; } }); }
      });
      const n = wwLen(L.l);
      if(n) wwAnim(L.l, [{ strokeDasharray: `${n}`, strokeDashoffset: n }, { strokeDasharray: `${n}`, strokeDashoffset: 0 }], { duration: dur, easing: WW_OUT });
      const ns = kind === 'six' ? 0 : wwLen(L.s);
      if(ns) wwAnim(L.s, [{ strokeDasharray: `${ns}`, strokeDashoffset: ns }, { strokeDasharray: `${ns}`, strokeDashoffset: 0 }], { duration: dur, easing: WW_OUT });
      wwAnim(L.b, [{ transform: 'scale(0)' }, { transform: 'scale(0)', offset: .7 }, { transform: 'scale(1.4)', offset: .88 }, { transform: 'scale(1)' }], { duration: dur + 160, easing: 'ease-out' });
      wwAnim(L.rp, [{ opacity: .9, transform: 'scale(.3)' }, { opacity: 0, transform: 'scale(3.2)' }], { duration: 620, delay: dur - 40, easing: 'ease-out' });
      if(kind !== 'run'){
        wwAnim(L.n, [{ transform: 'scale(0)', opacity: 0 }, { transform: 'scale(1.25)', opacity: 1, offset: .65 }, { transform: 'scale(1)', opacity: 1 }], { duration: 380, delay: dur - 60, easing: 'ease-out', fill: 'backwards' });
        [L.r1, L.r2].forEach((r, i) => wwAnim(r, [{ transform: 'scale(.2)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 420, delay: dur - 80 + i * 70, easing: WW_OUT, fill: 'backwards' }));
      }
      L.key = '';
    }
    if(svg.closest('#wwdock')) wwFoot(final ? '' : 'aim', final ? `📍 <b>${esc(hit.label)}</b> — saving…` : `<b>${esc(hit.label)}</b> · lift to save`);
  }
''')

cut('''    if(!a.hit){
      wwDraw(a.svg, 0, 0, null);''', '''  // no long-press menu / zoom gesture on the field''', r'''    if(!a.hit){
      wwDraw(a.svg, 0, 0, null);
      wwFoot('bad', 'Outside the field — nothing saved. Tap inside the ground.');
      return;
    }
    a.svg.classList.add('done');
    wwDraw(a.svg, a.x, a.y, a.hit, true);
    const label = a.hit.label, id = a.svg.dataset.id || '', docked = !!a.svg.closest('#wwdock');
    send({ t: 'ww', x: r1(a.x), y: r1(a.y), id: id || undefined }, null, { done: (res) => {
      if(res && res.ok){
        // (a late answer, the wheel already gone or another ball's: nothing comes back)
        if(docked && a.svg.isConnected && a.svg.closest('#wwdock.show')){ wwFoot('ok', `<b>${esc(label)}</b> — saved`, id); wwAfter(); }
        // the laptop closes its wheel a moment later; the phone does not wait for it
        const sig = sigOfModal(P.modal);
        setTimeout(() => { if(P.modal && P.modal.id === 'ww-overlay' && sigOfModal(P.modal) === sig){ hiddenSig = sig; lastModalJson = ''; renderModal(P.modal); } }, 450);
      } else {
        a.svg.classList.remove('done'); wwDraw(a.svg, 0, 0, null);
        wwFoot('bad', esc((res && res.message) || 'Not saved — tap again'));
      }
    } });
  });
''')

# the wheel's opening animation, once per ball (armWheels is the old page's)
rep('''      const g = svg.querySelector('.aim'); if(g) g.innerHTML = '';
      svg.querySelectorAll('.wwz.hot').forEach(p => p.classList.remove('hot'));
    });''', '''      const g = svg.querySelector('.aim'); if(g) g.innerHTML = '';
      svg.querySelectorAll('.wwz.hot').forEach(p => p.classList.remove('hot'));
      wwShown(svg);
    });''')

# ---------------------------------------------------------------- 🎯 pitch map
# The laptop's Bowler Type & Pitch Map switch on: one row on the score card for
# the last ball (and a "🎯 Pitch" on the docked wagon wheel, which covers that
# row), and a sheet with the pitch — the laptop's /pitch-map.js, loaded only
# then. A tap is where the ball pitched, saved on the laptop by its id.
rep(r'''  .mrow .act-b.pri{background:var(--acc);border-color:transparent;color:#fff}''', r'''  .mrow .act-b.pri{background:var(--acc);border-color:transparent;color:#fff}
  /* 🎯 pitch map (the laptop's Bowler Type & Pitch Map switch on): one row on
     the score card for the last ball; the pitch itself in a sheet */
  .pmrow{display:flex;align-items:center;gap:9px;width:100%;margin-top:10px;min-height:40px;padding:0 10px 0 7px;border-radius:13px;background:var(--chip-bg);border:1px solid var(--line-2);color:var(--tx);font:inherit;text-align:left;transition:background .18s var(--ease),border-color .18s var(--ease)}
  .pmrow[hidden]{display:none}
  .pmrow:active{background:var(--acc-soft)}
  .pmrow .pm-ic{flex:none;width:26px;height:26px;border-radius:9px;display:grid;place-items:center;background:var(--acc-soft);font-size:14px}
  .pmrow .pm-t{flex:none;font-size:13px;font-weight:800}
  .pmrow .pm-s{flex:1;min-width:0;font-size:12.5px;font-weight:650;color:var(--tx-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .pmrow.done .pm-s{color:var(--ok-tx)}
  .pmrow .pm-go{flex:none;width:16px;height:16px;opacity:.55}
  .pms-sub{margin:-2px 0 12px;font-size:12.5px;font-weight:600;color:var(--tx-2);line-height:1.5}
  .pms-sub b{color:var(--tx);font-weight:800}
  .pms-balls{display:flex;gap:6px;overflow-x:auto;margin:0 -2px 12px;padding:0 2px 2px;scrollbar-width:none}
  .pms-balls:empty{display:none}
  .pms-balls::-webkit-scrollbar{display:none}
  .pms-balls button{flex:none;display:flex;flex-direction:column;align-items:center;gap:4px;min-width:52px;padding:7px 6px 6px;border-radius:13px;background:var(--chip-bg);border:1px solid var(--line-2);color:var(--tx-2);font:inherit;font-size:11px;font-weight:750;transition:background .18s var(--ease),border-color .18s var(--ease),transform .12s var(--ease)}
  .pms-balls button:active{transform:scale(.96)}
  .pms-balls button.on{background:var(--acc-soft);border-color:var(--acc-line);color:var(--tx)}
  .pms-balls i{display:grid;place-items:center;min-width:24px;height:24px;padding:0 5px;border-radius:12px;font-style:normal;font-size:11px;font-weight:850;color:#fff;background:#94a3b8}
  .pms-balls i.o-wicket{background:#ef4444} .pms-balls i.o-six{background:#ec4899} .pms-balls i.o-four{background:#f59e0b} .pms-balls i.o-runs{background:#38bdf8} .pms-balls i.o-extra{background:#a855f7}
  .pms-balls button.mk i{box-shadow:0 0 0 2px var(--sheet),0 0 0 3.5px var(--ok)}
  .pms-pitch{position:relative;min-height:180px;display:flex;flex-direction:column;justify-content:center}
  .pms-pitch .pmap-view{width:fit-content;max-width:100%;margin:0 auto}
  .pms-pitch .pmap-svg{width:auto;max-width:100%;height:min(42vh,400px);margin:0 auto}
  .pms-pitch .pmap-readout{backdrop-filter:none;-webkit-backdrop-filter:none;background:rgba(15,20,34,.94)}
  /* the phone's pitch is drawn smaller than the laptop's: its words a size up, to be read at a glance */
  .pms-pitch .pmap-svg .pmap-len-t{font-size:8.2px;letter-spacing:1.1px}
  .pms-pitch .pmap-svg .pmap-rail-m{font-size:7.6px}
  .pms-pitch .pmap-svg .pmap-rail-h{font-size:5.2px}
  .pms-load{text-align:center;color:var(--tx-3);font-size:13px;font-weight:650}
  .pms-read{display:flex;align-items:center;gap:10px;margin-top:12px;padding:10px 12px;border-radius:14px;background:var(--chip-bg);border:1px solid var(--line-2)}
  .pms-read .r{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
  .pms-read b{font-size:14.5px;font-weight:800}
  .pms-read span{font-size:12px;font-weight:600;color:var(--tx-2)}
  .pms-read em{flex:none;font-style:normal;font-size:12px;font-weight:800;color:var(--ok-tx)}
  .pms-read em.wait{color:var(--tx-3)}
  .pms-acts{display:flex;gap:8px;margin-top:10px}
  .pms-acts button{flex:1;height:46px;border-radius:14px;background:var(--s3);border:1px solid var(--line-2);font:inherit;font-size:14px;font-weight:800;color:var(--tx);transition:transform .12s var(--ease),opacity .18s}
  .pms-acts button:active{transform:scale(.97)}
  .pms-acts button:disabled{opacity:.4}
  .pms-acts .pri{background:var(--acc);border-color:transparent;color:var(--acc-ink)}
  /* the wagon wheel docked over the score card covers the row: the way to the pitch is on the wheel then */
  .wwd-pm{position:absolute;right:0;bottom:0;z-index:1;display:flex;align-items:center;gap:5px;height:30px;padding:0 12px 0 9px;border-radius:999px;font:inherit;font-size:12px;font-weight:800;color:var(--tx);background:var(--s3);border:1px solid var(--line-2);transition:transform .12s var(--ease),background .18s var(--ease),border-color .18s var(--ease)}
  .wwd-pm:active{transform:scale(.96);background:var(--acc-soft)}
  .wwd-pm.done{color:var(--ok-tx);border-color:color-mix(in srgb,var(--ok) 45%,transparent)}''')

rep(r'''        <div class="ovrow"><span class="ovl" id="ovl">This over</span><div class="pips" id="pips"></div><span class="lastb" id="lastball"></span></div>''', r'''        <div class="ovrow"><span class="ovl" id="ovl">This over</span><div class="pips" id="pips"></div><span class="lastb" id="lastball"></span></div>
        <button type="button" class="pmrow" id="pmrow" hidden aria-label="Pitch map: where the last ball pitched"><span class="pm-ic" aria-hidden="true">🎯</span><span class="pm-t">Pitch</span><span class="pm-s" id="pm-s"></span><svg class="ic pm-go" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg></button>''')

rep(r'''  // laptop's own popups do not — they are answered, or closed on the laptop
  const LAYERED = (m) => !!m && (m.startsWith('sec:') || m === 'settings');''', r'''  // laptop's own popups do not — they are answered, or closed on the laptop
  const LAYERED = (m) => !!m && (m.startsWith('sec:') || m === 'settings' || m === 'pmap');''')

rep(r'''    setHtml(d, html);
    d.classList.add('show');''', r'''    setHtml(d, html);
    if(typeof pmDock === 'function') pmDock();
    d.classList.add('show');''')

rep(r'''  /* ---------------- the phone's own question: a centred dialog ----------------''', r'''  /* ---------------- 🎯 PITCH MAP ----------------
     While the laptop's Bowler Type & Pitch Map switch is on, the score card
     has one row: where the last ball pitched, or a tap to mark it. The pitch
     opens in a sheet — the laptop's own drawing (/pitch-map.js, loaded only
     then): a tap is where it pitched, saved on the laptop by the ball's id.
     Optional: scoring never waits for it, and a tap for a ball that is no
     longer one of the last few is refused there, never put on another. */
  let pmLoading = null, pmView = null, pmSel = null, pmHeld = null, pmCloseT = 0, pmBusy = null;
  function pmLoad(){
    if(window.PitchMap && window.PitchMap.createView) return Promise.resolve(window.PitchMap);
    if(!pmLoading) pmLoading = new Promise((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = '/pitch-map.js'; sc.async = true;
      sc.onload = () => (window.PitchMap && window.PitchMap.createView ? resolve(window.PitchMap) : reject(new Error('missing')));
      sc.onerror = () => reject(new Error('load'));
      document.head.appendChild(sc);
    }).then(PM => { try{ PM.injectCss(document); }catch(e){} return PM; }, (e) => { pmLoading = null; throw e; });
    return pmLoading;
  }
  const pmBalls = () => (P.pmap && Array.isArray(P.pmap.balls) ? P.pmap.balls : []);
  const pmNewest = () => { const b = pmBalls(); return b.length ? b[b.length - 1] : null; };
  const pmTarget = () => (pmSel && pmBalls().find(b => b.id === pmSel)) || pmNewest();
  const pmWords = (m) => !m ? '' : m.ft ? 'Full toss' : `${m.text} · ${m.sub}`;
  renderers.pmap = function(){
    const v = P.pmap, row = $('pmrow');
    pmDock();
    if(!v){
      if(!row.hidden) row.hidden = true;
      if(sheetMode === 'pmap') closeSheet();
      return;
    }
    const b = pmNewest();
    row.hidden = false;
    row.classList.toggle('done', !!(b && b.mark));
    $('pm-s').textContent = !b ? 'After a ball, tap here to mark where it pitched' : b.mark ? `${b.over} · ${pmWords(b.mark)} ✓` : `${b.over} · tap to mark where it pitched`;
    if(sheetMode === 'pmap') pmRender();
  };
  // the wheel docked over the score card (the row under it): its ball's pitch is one tap on the wheel
  function pmDock(){
    const field = document.querySelector('#wwdock .wwd-field');
    if(!field) return;
    const svg = field.querySelector('svg#ww'), id = svg ? svg.dataset.id || '' : '';
    const list = P.pmap && Array.isArray(P.pmap.balls) ? P.pmap.balls : [];
    const b = id ? list.find(x => x.id === id) : null;
    let btn = field.querySelector('.wwd-pm');
    if(!b){ if(btn) btn.remove(); return; }
    if(!btn){ btn = document.createElement('button'); btn.type = 'button'; btn.className = 'wwd-pm'; field.appendChild(btn); }
    btn.dataset.pmOpen = b.id;
    btn.classList.toggle('done', !!b.mark);
    const txt = b.mark ? '🎯 Pitch ✓' : '🎯 Pitch';
    if(btn.textContent !== txt) btn.textContent = txt;
    btn.setAttribute('aria-label', b.mark ? `Pitch of ${b.over}: ${b.mark.text}, ${b.mark.sub} — change it` : `Mark where ${b.over} pitched`);
  }
  function pmOpen(id){
    if(!P.pmap) return;
    pmSel = typeof id === 'string' && id ? id : null; pmHeld = null; pmBusy = null; pmView = null; clearTimeout(pmCloseT);
    openSheet(`<h3>🎯 Where did it pitch?</h3><div class="pms-sub" id="pms-sub"></div><div class="pms-balls" id="pms-balls"></div>`
      + `<div class="pms-pitch" id="pms-pitch"><div class="pms-load">Loading the pitch…</div></div>`
      + `<div class="pms-read" id="pms-read"></div>`
      + `<div class="pms-acts"><button type="button" data-pm="ft">Full toss</button><button type="button" data-pm="clear">Clear</button><button type="button" class="pri" data-pm="done">Done</button></div>`, 'pmap', { closable: true });
    pmRender();
    pmLoad().then(() => { if(sheetMode === 'pmap') pmRender(); }, () => {
      const box = $('pms-pitch');
      if(box && sheetMode === 'pmap') box.innerHTML = '<div class="pms-load">The pitch could not load — check the connection, then open it again.</div>';
    });
  }
  function pmRender(){
    const box = $('pms-pitch');
    if(!box || sheetMode !== 'pmap') return;
    const v = P.pmap || {}, list = pmBalls();
    if(pmSel && !list.some(b => b.id === pmSel)) pmSel = null;   // no longer one of the last balls: the newest again
    const t = pmTarget(), bw = v.bowler;
    $('pms-sub').innerHTML = t
      ? `<b>${esc(t.over)}</b> · ${esc(t.result)} · ${esc(t.bowler || (bw && bw.name) || 'Bowler')} to ${esc(t.striker || 'the batter')} (${t.hand === 'L' ? 'left' : 'right'}-handed)<br>`
        + `${bw && bw.type ? esc(bw.type) : 'Bowling type not set (set it on the laptop)'} · ${v.marked || 0} of ${v.total || 0} marked ${esc(v.scope || '')}`
      : 'No ball bowled yet — the pitch is ready for the first one.';
    setHtml($('pms-balls'), list.length > 1 ? list.map(b => `<button type="button" data-pm-ball="${esc(b.id)}" class="${t && b.id === t.id ? 'on' : ''}${b.mark ? ' mk' : ''}" aria-pressed="${!!(t && b.id === t.id)}"><i class="o-${esc(b.outcome)}">${esc(b.glyph)}</i>${esc(b.over)}</button>`).join('') : '');
    const m = t && t.mark, busy = !!(pmBusy && t && pmBusy.id === t.id);
    $('pms-read').innerHTML = busy ? `<div class="r"><b>${esc(pmBusy.text || 'Saving')}</b><span>${esc(pmBusy.sub || '')}</span></div><em class="wait">saving…</em>`
      : m ? `<div class="r"><b>${esc(m.text)}</b><span>${esc(m.sub)}</span></div><em>✓ saved</em>`
      : `<div class="r"><b>${t ? 'Tap where it pitched' : 'Nothing to mark yet'}</b><span>Optional — scoring never waits</span></div>`;
    const ft = document.querySelector('#sheet-body [data-pm="ft"]'), cl = document.querySelector('#sheet-body [data-pm="clear"]');
    if(ft) ft.disabled = !t;
    if(cl) cl.disabled = !(t && m);
    const PM = window.PitchMap;
    if(!PM || !PM.createView) return;
    const hand = t ? t.hand : 'R', k = t ? t.k : ((bw && bw.k) || 'pace');
    if(!pmView || !box.contains(pmView.el)){
      box.innerHTML = '';
      pmView = PM.createView(box, { range: 'batting', rail: true, uid: 'pmr', hand, k, mode: t ? 'capture' : 'static', onPick: pmPick });
    } else pmView.update({ hand, k, mode: t ? 'capture' : 'static' });
    // the other balls' marks faint, the one being marked picked (where the finger put it while it saves)
    const flip = (mk) => (mk.hand && mk.hand !== hand ? -mk.x : mk.x);
    const marks = list.filter(b => b.mark && !b.mark.ft && !(busy && b.id === t.id)).map(b => ({ id: b.id, x: flip(b.mark), y: b.mark.y, hand, outcome: b.outcome, faint: !t || b.id !== t.id }));
    if(busy && pmBusy.x != null) marks.push({ id: t.id, x: pmBusy.x, y: pmBusy.y, hand, outcome: t.outcome });
    pmView.setMarkers(marks, (busy && pmBusy.x != null) || (m && !m.ft) ? t.id : null);
  }
  function pmPick(pt){
    const PM = window.PitchMap, id = pmHeld || (pmTarget() && pmTarget().id);
    pmHeld = null;
    const t = pmBalls().find(b => b.id === id);
    if(!t || !PM){ toast('That ball is no longer one of the last balls — nothing was saved', 'bad', 3000); return; }
    const c = PM.cleanPitch({ x: pt.x, y: pt.y, hand: t.hand, k: t.k });
    const lz = c && PM.lengthZone(c.length, c.k), ln = c && c.line ? PM.lineZone(c.line) : null;
    pmBusy = { id: t.id, x: pt.x, y: pt.y, text: lz ? lz.label : '', sub: ln ? ln.label : '' };
    pmSend({ t: 'pmap', id: t.id, x: pt.x, y: pt.y, hand: t.hand }, t, null);
  }
  function pmSend(cmd, t, btn){
    clearTimeout(pmCloseT);
    const newest = pmNewest(), wasNewest = !!(newest && newest.id === t.id);
    send(cmd, btn, { label: `Pitch ${t.over}`, done: (res) => {
      if(pmBusy && pmBusy.id === t.id) pmBusy = null;
      if(res && res.ok && res.ball && P.pmap && Array.isArray(P.pmap.balls)) P.pmap = Object.assign({}, P.pmap, { balls: P.pmap.balls.map(b => (b.id === res.ball.id ? res.ball : b)) });
      renderers.pmap();
      // the newest ball marked: back to the scoring keys
      if(res && res.ok && !cmd.clear && wasNewest && sheetMode === 'pmap') pmCloseT = setTimeout(() => { if(sheetMode === 'pmap') closeSheet(); }, 850);
    } });
    // refused before it went (another phone is the main scorer, no line to the laptop): nothing is on its way
    if(!queue.some(it => it.cmd === cmd) && pmBusy && pmBusy.id === t.id) pmBusy = null;
    if(sheetMode === 'pmap') pmRender();
  }
  $('pmrow').addEventListener('click', () => pmOpen());
  document.addEventListener('click', (e) => { const b = e.target.closest && e.target.closest('[data-pm-open]'); if(b){ vibrate(6); pmOpen(b.dataset.pmOpen); } });
  // the ball under the finger is the one shown when it went down (a new ball arriving mid-tap never takes the mark)
  $('sheet-body').addEventListener('pointerdown', (e) => {
    if(sheetMode !== 'pmap' || !(e.target.closest && e.target.closest('#pms-pitch svg'))) return;
    const t = pmTarget(); pmHeld = t ? t.id : null; clearTimeout(pmCloseT);
  }, true);
  $('sheet-body').addEventListener('click', (e) => {
    if(sheetMode !== 'pmap') return;
    const ball = e.target.closest && e.target.closest('[data-pm-ball]');
    if(ball){ pmSel = ball.dataset.pmBall; clearTimeout(pmCloseT); vibrate(6); pmRender(); return; }
    const b = e.target.closest && e.target.closest('[data-pm]');
    if(!b || b.disabled) return;
    if(b.dataset.pm === 'done'){ closeSheet(); return; }
    const t = pmTarget();
    if(!t) return;
    if(b.dataset.pm === 'ft'){ pmBusy = { id: t.id, text: 'Full toss', sub: 'did not pitch' }; pmSend({ t: 'pmap', id: t.id, ft: true }, t, b); }
    else if(b.dataset.pm === 'clear') pmSend({ t: 'pmap', id: t.id, clear: true }, t, b);
  });

  /* ---------------- the phone's own question: a centred dialog ----------------''')

rep(r'''    if(cmd.t === 'ball') return cmd.pick || DESC[cmd.v] || String(cmd.v);
    return { undo: 'Undo', swap: 'Swap strike', highlight: 'Clip', hl: 'Highlight answer', ww: 'Shot', wwedit: 'Change shot', op: 'Main scorer', quick: cmd.id, gfxoff: 'Off air', ui: 'Tap' }[cmd.t] || cmd.t;''', r'''    if(cmd.t === 'ball') return cmd.pick || DESC[cmd.v] || String(cmd.v);
    return { undo: 'Undo', swap: 'Swap strike', highlight: 'Clip', hl: 'Highlight answer', ww: 'Shot', wwedit: 'Change shot', pmap: 'Pitch', op: 'Main scorer', quick: cmd.id, gfxoff: 'Off air', ui: 'Tap' }[cmd.t] || cmd.t;''')

rep(r'''  // scoring presses — the ones the main-scorer lock covers
  const isScoring = (cmd) => !!cmd && (['ball', 'undo', 'swap', 'ww', 'wwedit', 'quick'].includes(cmd.t) || (cmd.t === 'ui' && (!cmd.sec || ((P['sec:' + cmd.sec] || {}).tab === 'match'))));''', r'''  // scoring presses — the ones the main-scorer lock covers
  const isScoring = (cmd) => !!cmd && (['ball', 'undo', 'swap', 'ww', 'wwedit', 'pmap', 'quick'].includes(cmd.t) || (cmd.t === 'ui' && (!cmd.sec || ((P['sec:' + cmd.sec] || {}).tab === 'match'))));''')


open(DST, 'w').write(s)
print('OK', len(s.splitlines()), 'lines')
