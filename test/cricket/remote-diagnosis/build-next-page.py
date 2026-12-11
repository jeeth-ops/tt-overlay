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

open(DST, 'w').write(s)
print('OK', len(s.splitlines()), 'lines')
