/* ⚽ The match clock on the real overlay and the real panel (Chromium via Playwright, the REAL
   server.js): every change of the displayed second is timestamped with this machine's real wall
   clock — the clock the server's match clock is defined on (browser and server share the machine)
   — and compared with the moment the true clock (the server's) reached that second.

     normal running (Shrink to corner and back on the way)    — every second on time
     a network stall of 2.5 s while the server sends          — no wrong second, never backwards
     the PC's wall clock stepped +5 s under a running page    — nothing moves
     a slow first time sync (the answer 1.5 s late)           — no wrong second
     the PC's clock 3.7 s off from the start                  — no wrong second
     slow rendering: CPU 6× slower + a 350 ms task / 700 ms   — late by a task at most, never wrong
     an offline blip, a reload                                — right again as soon as it is back
     pause / resume / adjust                                  — the paused second; on time again
     the panel's clock and the overlay's                      — turn together

   FG_CLOCK_MIN=15 adds a long run of that many minutes on three screens at once (the programme
   overlay, the panel and its preview monitor) with a goal, Shrink and back, pause / resume, an
   overlay reload, an offline blip, a panel reload and adjust +1:00 on the way — checked minute
   by minute for drift.

     NODE_PATH=$(npm root -g) node test/football/clock.test.js
*/
const net = require('net');
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { console.log('Playwright not found — run with NODE_PATH=$(npm root -g)'); process.exit(1); }
const { bootServer } = require('../server-boot.js');
const { connectFg } = require('./fg-socket.js');
const F = require('./fixtures.js');

const LONG_MIN = +(process.env.FG_CLOCK_MIN || 0);
let pass = 0, fail = 0;
// a measurement is printed with its verdict either way (how late, how many, how far apart)
function ok(name, cond, detail) {
  const d = detail !== undefined ? '  ' + JSON.stringify(detail).slice(0, 600) : '';
  if (cond) { pass++; console.log('  PASS  ' + name + d); }
  else { fail++; console.log('  FAIL  ' + name + d); }
}
function head(t) { console.log('\n=== ' + t + ' ==='); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secOf = (txt) => { const m = /^(\d+):(\d\d)/.exec(txt || ''); return m ? (+m[1]) * 60 + (+m[2]) : null; };
const mmss = (sec) => String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');

// a TCP proxy whose server→browser direction can be held (a stalled venue network)
function proxy(target) {
  let held = false;
  const queues = new Set();
  const srv = net.createServer((c) => {
    const s = net.connect(target, '127.0.0.1');
    const q = { buf: [], c };
    queues.add(q);
    c.on('data', (d) => s.write(d));
    s.on('data', (d) => { if (held) q.buf.push(d); else c.write(d); });
    const end = () => { c.destroy(); s.destroy(); queues.delete(q); };
    c.on('error', end); s.on('error', end); c.on('close', end); s.on('close', end);
  });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => res({
    port: srv.address().port,
    hold() { held = true; },
    release() { held = false; queues.forEach((q) => { q.buf.forEach((d) => q.c.write(d)); q.buf = []; }); },
    close() { srv.close(); queues.forEach((q) => q.c.destroy()); }
  })));
}
// in every frame: the PC's wall clock can be off or stepped (Date.now), and each change of the
// displayed clock (#time on an overlay, #clk on the panel) is noted with the real time — and whether
// the scoreboard was showing (a change while it is hidden is not seen by anybody)
const RECORDER = () => {
  const real = Date.now.bind(Date);
  window.__realNow = real;
  window.__skew = +(sessionStorage.getItem('__skew') || 0);
  Date.now = function () { return real() + window.__skew; };
  window.__flips = [];
  let last = null;
  const check = () => {
    const e = document.getElementById('time') || document.getElementById('clk');
    const t = e ? e.textContent : null;
    if (t === last) return;
    last = t;
    if (t == null) return;
    const sb = document.getElementById('sb');
    window.__flips.push([real(), t, sb ? !sb.classList.contains('off') : true]);
  };
  const start = () => { new MutationObserver(check).observe(document.documentElement, { childList: true, characterData: true, subtree: true }); check(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
};
const FAKE_FIREBASE = `(function(){
  if (window.firebase) return;
  var u = window.__fakeUser || null;
  var cur = u ? { email: u.email, uid: u.uid, getIdToken: function(){ return Promise.resolve(u.token); } } : null;
  var authObj = { currentUser: cur, onAuthStateChanged: function(cb){ setTimeout(function(){ cb(cur); }, 0); return function(){}; }, onIdTokenChanged: function(cb){ setTimeout(function(){ cb(cur); }, 0); return function(){}; },
    signInWithPopup: function(){ return Promise.reject({}); }, signInWithRedirect: function(){ return Promise.resolve(); }, getRedirectResult: function(){ return Promise.resolve({ user: null }); }, signOut: function(){ return Promise.resolve(); } };
  var auth = function(){ return authObj; }; auth.GoogleAuthProvider = function(){ this.setCustomParameters = function(){}; };
  window.firebase = { apps: [], initializeApp: function(){ window.firebase.apps.push({}); return {}; }, auth: auth };
})();`;

const USER = { uid: 'u-fg-clock', email: 'clock@example.test', email_verified: true };

(async () => {
  const { port, url } = await bootServer({ idTokens: { tok: USER }, users: { [USER.uid]: USER.email } });
  const S = await F.seedMatch(port, 'tok', null, { videos: false, logos: false, emblem: false });
  const px = await proxy(port);
  const viaProxy = (p) => `http://127.0.0.1:${px.port}${p}`;
  const mgr = await connectFg(port, { idToken: 'tok' });
  await mgr.emitAck('fg:join', { matchId: S.matchId });
  const cmd = (c) => mgr.emitAck('fg:cmd', { matchId: S.matchId, cmd: c });
  const score = (c) => mgr.emitAck('fg:score', { matchId: S.matchId, cmd: c });
  const truths = [];   // the server's clock states, in order
  const clock = async (c) => { const r = await mgr.emitAck('fg:clock', { matchId: S.matchId, cmd: c }); if (r && r.clock) truths.push(r.clock); return r; };
  const truthAt = (t) => { let T = truths[0]; for (const x of truths) if (x.at <= t) T = x; return T; };
  const trueSec = (t) => { const T = truthAt(t); return Math.floor((T.ms + (T.running ? t - T.at : 0)) / 1000); };
  // the changes noted in [t0, t1]: whether any second shown was wrong, and how late each new second
  // appeared (a tick: the next second after the one shown — the first second a freshly loaded page
  // draws is checked for being right, not timed: it is drawn the moment the page joins)
  function judge(list, t0, t1) {
    const e = [];
    let back = 0, wrong = 0, n = 0, prev = null;
    list.forEach(([t, txt, seen]) => {
      if (seen === false) { prev = null; return; }   // the board is hidden (a page loading): nothing seen
      if (t < t0 || t > t1) return;
      const s = secOf(txt);
      if (s == null) return;
      n++;
      const T = truthAt(t);
      if (T.running && prev != null && s === prev + 1) e.push(t - (T.at + (s * 1000 - T.ms)));
      if (s !== trueSec(t) && s !== trueSec(t + 60)) wrong++;   // a few ms early at the boundary is not wrong
      if (prev != null && s < prev && !truths.some((x) => Math.abs(x.at - t) < 1500)) back++;
      prev = s;
    });
    const abs = e.map(Math.abs).sort((a, b) => a - b);
    const q = (p) => (abs.length ? Math.round(abs[Math.min(abs.length - 1, Math.floor(p * abs.length))]) : null);
    return { flips: n, meanMs: e.length ? Math.round(e.reduce((a, b) => a + b, 0) / e.length) : null, p95: q(0.95), max: abs.length ? Math.round(abs[abs.length - 1]) : null, early: e.filter((x) => x < -40).length, wrong, backwards: back };
  }
  const browser = await chromium.launch({ args: ['--disable-gpu'] });
  const errors = [];
  try {
    await clock({ op: 'set', ms: 10 * 60000 });
    await clock({ op: 'start' });
    await cmd({ action: 'sb-show', layout: 'large' });
    const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    await ctx.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ contentType: 'text/css', body: '' }));
    await ctx.addInitScript(RECORDER);
    let slowSync = false;
    await ctx.route('**/api/football/time', async (r) => { if (slowSync) await sleep(1500); r.continue(); });
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    page.on('pageerror', (e) => errors.push('overlay: ' + e.message));
    const open = async () => {
      await page.goto(viaProxy(`/football-graphics-overlay?match=${S.matchId}&key=${S.key}`), { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.__fg && window.__fg.state().joined, null, { timeout: 20000 });
    };
    const flips = [];
    const collect = async () => { flips.push(...await page.evaluate(() => window.__flips.splice(0)).catch(() => [])); };
    const phase = async (fn) => { await collect(); const t0 = Date.now(); await fn(); await collect(); return judge(flips, t0, Date.now()); };
    await open();
    await sleep(2000);
    let r;

    head('NORMAL RUNNING — the large board, Shrink to corner and back');
    r = await phase(async () => { await sleep(8000); await cmd({ action: 'sb-show', layout: 'compact' }); await sleep(6000); await cmd({ action: 'sb-show', layout: 'large' }); await sleep(6000); });
    ok('every second on time (within 100 ms, never early), none wrong — also through the morphs', r.flips >= 18 && r.wrong === 0 && r.max <= 100 && r.early === 0, r);

    head('A NETWORK STALL — the server’s messages held 2.5 s');
    r = await phase(async () => { px.hold(); await sleep(300); await cmd({ action: 'sb-replay' }); await clock({ op: 'added', minutes: 2 }); await sleep(2200); px.release(); await sleep(8000); });
    ok('no wrong second, never backwards, on time', r.wrong === 0 && r.backwards === 0 && r.max <= 150, r);

    head('THE PC’S WALL CLOCK STEPPED +5 s UNDER THE RUNNING PAGE');
    r = await phase(async () => { await page.evaluate(() => { window.__skew = 5000; }); await sleep(12000); });
    ok('nothing moves: the clock lives on the monotonic clock and the server’s time', r.flips >= 10 && r.wrong === 0 && r.max <= 100, r);
    await page.evaluate(() => { window.__skew = 0; });
    await sleep(6000);

    head('A SLOW FIRST TIME SYNC (the answer 1.5 s late) — after a reload');
    slowSync = true;
    r = await phase(async () => { await open(); await sleep(15000); });
    slowSync = false;
    ok('no wrong second: the quicker round trips that follow decide', r.wrong === 0 && r.max <= 100, r);

    head('THE PC’S CLOCK 3.7 s OFF FROM THE START');
    await page.evaluate(() => sessionStorage.setItem('__skew', '3700'));
    r = await phase(async () => { await open(); await sleep(12000); });
    ok('no wrong second', r.wrong === 0 && r.max <= 100, r);
    await page.evaluate(() => sessionStorage.removeItem('__skew'));
    await open();
    await sleep(2000);

    head('SLOW RENDERING — CPU 6× slower and a 350 ms task every 700 ms');
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    r = await phase(async () => {
      await page.evaluate(() => { window.__hog = setInterval(() => { const e = performance.now() + 350; while (performance.now() < e) { /* busy */ } }, 700); });
      await sleep(15000);
      await page.evaluate(() => clearInterval(window.__hog));
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    ok('a second may show late by a long task, never wrong, never backwards, no drift', r.flips >= 12 && r.wrong === 0 && r.backwards === 0 && r.max <= 450, r);

    head('AN OFFLINE BLIP (3 s) AND A RELOAD');
    r = await phase(async () => { await ctx.setOffline(true); await sleep(3000); await ctx.setOffline(false); await sleep(9000); });
    ok('offline and back: no wrong second', r.wrong === 0 && r.max <= 150, r);
    r = await phase(async () => { await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForFunction(() => window.__fg && window.__fg.state().joined, null, { timeout: 20000 }); await sleep(10000); });
    ok('reloaded (vMix / OBS reload a browser source): the right second as soon as the board is up', r.flips >= 8 && r.wrong === 0 && r.max <= 150, r);

    head('PAUSE / RESUME / ADJUST');
    await clock({ op: 'pause' });
    const pT = truths[truths.length - 1];
    await sleep(800);
    const p1 = await page.evaluate(() => document.getElementById('time').textContent);
    await sleep(2500);
    const p2 = await page.evaluate(() => document.getElementById('time').textContent);
    ok('paused: the paused second, standing still', p1 === mmss(Math.floor(pT.ms / 1000)) && p2 === p1, [p1, p2, mmss(Math.floor(pT.ms / 1000))]);
    r = await phase(async () => { await clock({ op: 'start' }); await sleep(8000); });
    ok('resumed: on time again', r.wrong === 0 && r.max <= 100, r);
    const ta = Date.now();
    await clock({ op: 'adjust', deltaMs: 60000 });
    const want = Math.floor(truths[truths.length - 1].ms / 1000);
    await page.waitForFunction((w) => { const m = /^(\d+):(\d\d)/.exec(document.getElementById('time').textContent); return m && (+m[1]) * 60 + (+m[2]) >= w; }, want, { timeout: 5000, polling: 10 }).catch(() => {});
    const shownIn = Date.now() - ta;
    ok('adjust +1:00 is on the overlay at once', shownIn < 1000, { shownWithinMs: shownIn });
    await ctx.close();

    head('THE PANEL’S CLOCK AND THE OVERLAY’S TURN TOGETHER');
    const octx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    await octx.route('https://fonts.googleapis.com/**', (q) => q.fulfill({ contentType: 'text/css', body: '' }));
    await octx.addInitScript(RECORDER);
    const out = await octx.newPage();
    out.on('pageerror', (e) => errors.push('overlay: ' + e.message));
    await out.goto(url(`/football-graphics-overlay?match=${S.matchId}&key=${S.key}`), { waitUntil: 'domcontentloaded' });
    await out.waitForFunction(() => window.__fg && window.__fg.state().joined, null, { timeout: 20000 });
    const pctx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    await pctx.addInitScript((u) => { window.__fakeUser = u; }, { email: USER.email, uid: USER.uid, token: 'tok' });
    await pctx.addInitScript(RECORDER);
    await pctx.route('https://www.gstatic.com/**', (q) => q.fulfill({ contentType: 'application/javascript', body: FAKE_FIREBASE }));
    await pctx.route('https://fonts.googleapis.com/**', (q) => q.fulfill({ contentType: 'text/css', body: '' }));
    const pan = await pctx.newPage();
    pan.on('pageerror', (e) => errors.push('panel: ' + e.message));
    const openPan = async () => {
      await pan.goto(url(`/football-graphics?match=${S.matchId}`));
      await pan.waitForSelector('#conn.ok', { timeout: 20000 });
      await pan.waitForFunction(() => { const f = document.querySelector('#pvw'); return f && f.contentWindow && f.contentWindow.__fg && f.contentWindow.__fg.state().joined; }, null, { timeout: 20000 }).catch(() => {});
      await pan.evaluate(() => { const b = document.querySelector('[data-act="pv-sb"][data-v="large"]'); if (b) b.click(); });
    };
    await openPan();
    await sleep(2500);
    const screens = { overlay: [], panel: [], preview: [] };
    const take = async (fr) => { try { return await fr.evaluate(() => (window.__flips ? window.__flips.splice(0) : [])); } catch (e) { return []; } };
    const gather = async () => {
      screens.overlay.push(...await take(out));
      screens.panel.push(...await take(pan.mainFrame()));
      const pv = pan.frames().find((f) => /preview=1/.test(f.url()));
      if (pv) screens.preview.push(...await take(pv));
    };
    await gather();
    Object.keys(screens).forEach((k) => { screens[k] = []; });
    const quiet = [];   // moments right after a reload, an offline blip or a clock change: not compared
    const firstOf = (list) => { const m = new Map(); let prev = null; list.forEach(([t, txt, seen]) => { if (seen === false) { prev = null; return; } const s = secOf(txt); if (s != null && prev != null && s === prev + 1 && !m.has(s) && !quiet.some((q) => t >= q[0] && t <= q[1])) m.set(s, t); prev = s; }); return m; };
    const apart = (a, b) => { const d = []; a.forEach((t, s) => { if (b.has(s)) d.push(Math.abs(t - b.get(s))); }); d.sort((x, y) => x - y); return { seconds: d.length, p95: d.length ? Math.round(d[Math.floor(d.length * 0.95)]) : null, max: d.length ? Math.round(d[d.length - 1]) : null }; };
    const T0 = Date.now();
    await sleep(15000);
    await gather();
    const fo = firstOf(screens.overlay), fp = firstOf(screens.panel), fv = firstOf(screens.preview);
    const ap = { 'overlay–panel': apart(fo, fp), 'overlay–preview': apart(fo, fv) };
    ok('the overlay, the panel and its preview monitor show each second within 50 ms of each other', ap['overlay–panel'].seconds >= 12 && ap['overlay–panel'].max <= 50 && ap['overlay–preview'].seconds >= 12 && ap['overlay–preview'].max <= 50, ap);
    ok('…each of them on time', ['overlay', 'panel', 'preview'].every((k) => { const j = judge(screens[k], T0, Date.now()); return j.wrong === 0 && j.max <= 100; }), Object.fromEntries(['overlay', 'panel', 'preview'].map((k) => [k, judge(screens[k], T0, Date.now())])));

    if (LONG_MIN > 0) {
      head(`A LONG RUN — ${LONG_MIN} MINUTES ON THREE SCREENS`);
      const ocdp = await octx.newCDPSession(out);
      Object.keys(screens).forEach((k) => { screens[k] = []; });
      const L0 = Date.now();
      const at = (m) => L0 + m * 60000;
      const until = async (m) => { while (Date.now() < at(m)) { await sleep(Math.min(20000, Math.max(50, at(m) - Date.now()))); await gather(); } };
      const k = LONG_MIN / 15;
      const plan = [
        [1, 'goal', () => score({ op: 'goal', team: 'A', delta: 1 }), 0],
        [2, 'Shrink to corner', () => cmd({ action: 'sb-show', layout: 'compact' }), 0],
        [2.5, 'back to large', () => cmd({ action: 'sb-show', layout: 'large' }), 0],
        [3, 'pause', () => clock({ op: 'pause' }), 1500],
        [3.25, 'resume', () => clock({ op: 'start' }), 1500],
        [6, 'overlay reload', async () => { await gather(); await out.reload({ waitUntil: 'domcontentloaded' }); await out.waitForFunction(() => window.__fg && window.__fg.state().joined, null, { timeout: 20000 }); }, 3000],
        [7, 'overlay offline 3 s', async () => { await octx.setOffline(true); await sleep(3000); await octx.setOffline(false); }, 6000],
        [8, 'panel reload', async () => { await gather(); await openPan(); }, 5000],
        [9, 'adjust +1:00', () => clock({ op: 'adjust', deltaMs: 60000 }), 1500],
        [10, 'overlay: slow rendering 30 s', async () => {
          await ocdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
          await out.evaluate(() => { window.__hog = setInterval(() => { const e = performance.now() + 350; while (performance.now() < e) { /* busy */ } }, 700); });
          await sleep(30000 * k);
          await out.evaluate(() => clearInterval(window.__hog));
          await ocdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        }, 0],
        [12, 'overlay: the PC’s clock stepped +5 s', () => out.evaluate(() => { window.__skew = 5000; }), 0]
      ];
      for (const [m, name, fn, q] of plan) {
        await until(m * k);
        console.log('  ' + ((Date.now() - L0) / 60000).toFixed(2) + ' min  ' + name);
        if (q) quiet.push([Date.now(), Date.now() + q]);
        await fn();
      }
      await until(LONG_MIN);
      await gather();
      const W = [['0–1 min', 0, 1], ['1–5 min', 1, 5], ['5–15 min', 5, 15]].map((w) => [w[0], at(w[1] * k), at(w[2] * k)]);
      const steady = (list) => list.filter(([t]) => !quiet.some((q) => t >= q[0] && t <= q[1]));
      const res = {};
      for (const s of Object.keys(screens)) { res[s] = {}; for (const [name, a, b] of W) res[s][name] = judge(steady(screens[s]), a, b); }
      console.log(JSON.stringify(res));
      ok('no wrong second on any screen, in any window, through everything', Object.values(res).every((x) => Object.values(x).every((j) => j.wrong === 0)), res);
      ok('no drift: the last minutes as punctual as the first (95% within 60 ms, every screen)', Object.values(res).every((x) => Object.values(x).every((j) => j.p95 != null && j.p95 <= 60)), res);
      const ag = { 'overlay–panel': apart(firstOf(screens.overlay), firstOf(screens.panel)), 'overlay–preview': apart(firstOf(screens.overlay), firstOf(screens.preview)) };
      ok('the screens still agree at the end (95% within 50 ms)', ag['overlay–panel'].p95 <= 50 && ag['overlay–preview'].p95 <= 50, ag);
    }
    ok('no uncaught page error', errors.length === 0, errors.slice(0, 5));
  } catch (e) {
    fail++;
    console.log('  FAIL  the run stopped: ' + (e.stack || e));
  } finally {
    await mgr.close().catch(() => {});
    await browser.close().catch(() => {});
    px.close();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
