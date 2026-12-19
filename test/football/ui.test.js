/* ⚽ Football broadcast graphics in a REAL browser (Chromium via Playwright),
   against the REAL server.js (in-memory MongoDB, stand-in Firebase):

     overlay    — 1920×1080 and transparent (nothing drawn while nothing is
                  on air); the large scoreboard at the bottom, then SHRINK TO
                  CORNER: the same board moves to the corner (one board, one
                  morph — never a second board); the clock ticks; a goal
                  rolls in; the line-up plays the picked player's OWN video,
                  else the photo, else a number card; the formation changes
                  in place; each set piece replaces the last; after a
                  network blip and after a reload (vMix / OBS reload a
                  browser source) it shows what is on air — once, not twice
     panel      — desktop, dark: clock and score; Preview stays in the
                  preview monitor; Take live → ON AIR only once the
                  programme output shows it; Shrink; line-up pick / next /
                  substitutes / other team / formation; a formation dragged
                  and saved; a corner with players placed; free kick;
                  handball; penalty (an outcome never changes the score);
                  rename keeps the video; upload / play / remove a video; add
                  a player; the overlay link; Clear all; a reload and a
                  network blip keep ON AIR
     mobile     — 390×844, light: every section without sideways scrolling;
                  the home page lists the match and the teams
     signed out — the panel asks for a sign-in and shows no data
     no uncaught page error anywhere.

   Screenshots: test/out/football/*.png
   Fonts: Google Fonts is not called; FG_FONT_DIR=<…/@fontsource/barlow-condensed/files>
   serves the broadcast font from a local copy (else a fallback font draws).

     NODE_PATH=$(npm root -g) node test/football/ui.test.js
*/
const fs = require('fs');
const os = require('os');
const path = require('path');
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { console.log('Playwright not found — run with NODE_PATH=$(npm root -g)'); process.exit(1); }
const { bootServer } = require('../server-boot.js');
const { connectFg } = require('./fg-socket.js');
const F = require('./fixtures.js');

const OUT = path.join(__dirname, '..', 'out', 'football');
fs.mkdirSync(OUT, { recursive: true });
const MEDIA_ROOT = path.join(__dirname, '..', '..', 'clips', 'football-media');

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail !== undefined ? ' :: ' + JSON.stringify(detail).slice(0, 500) : '')); }
}
function head(t) { console.log('\n=== ' + t + ' ==='); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// firebase (gstatic) stand-in: window.__fakeUser is the signed-in user, or nobody
const FAKE_FIREBASE = `(function(){
  if (window.firebase) return;
  var u = window.__fakeUser || null;
  var cur = u ? { email: u.email, uid: u.uid, getIdToken: function(){ return Promise.resolve(u.token); } } : null;
  var authObj = { currentUser: cur, onAuthStateChanged: function(cb){ setTimeout(function(){ cb(cur); }, 0); return function(){}; }, onIdTokenChanged: function(cb){ setTimeout(function(){ cb(cur); }, 0); return function(){}; },
    signInWithPopup: function(){ window.__signInClicked = true; return Promise.reject({}); }, signInWithRedirect: function(){ return Promise.resolve(); }, getRedirectResult: function(){ return Promise.resolve({ user: null }); }, signOut: function(){ return Promise.resolve(); } };
  var auth = function(){ return authObj; }; auth.GoogleAuthProvider = function(){ this.setCustomParameters = function(){}; };
  window.firebase = { apps: [], initializeApp: function(){ window.firebase.apps.push({}); return {}; }, auth: auth };
})();`;
const FONT_DIR = process.env.FG_FONT_DIR || '';
const FONT_CSS = [500, 600, 700, 800].map((w) => `@font-face{font-family:'Barlow Condensed';font-style:normal;font-weight:${w};src:url(https://fonts.gstatic.com/t/bc-${w}.woff2) format('woff2')}`).join('\n')
  + [700, 800].map((w) => `@font-face{font-family:'Barlow Condensed';font-style:italic;font-weight:${w};src:url(https://fonts.gstatic.com/t/bc-${w}i.woff2) format('woff2')}`).join('\n');
async function fonts(page) {
  if (!FONT_DIR) { await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ contentType: 'text/css', body: '' })); return; }
  await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ contentType: 'text/css', body: FONT_CSS }));
  await page.route('https://fonts.gstatic.com/t/**', (r) => {
    const m = /bc-(\d+)(i?)\.woff2/.exec(r.request().url());
    r.fulfill({ contentType: 'font/woff2', body: fs.readFileSync(path.join(FONT_DIR, `barlow-condensed-latin-${m[1]}-${m[2] ? 'italic' : 'normal'}.woff2`)) });
  });
}

const USER = { uid: 'u-fg-ui', email: 'op1@example.test', email_verified: true };

(async () => {
  const media = F.makeMedia(path.join(os.tmpdir(), 'allsportslive-football-test-media'));
  const { port, url } = await bootServer({ idTokens: { tok: USER }, users: { [USER.uid]: USER.email } });
  const S = await F.seedMatch(port, 'tok', media);
  const A = S.ids.A, B = S.ids.B;
  const browser = await chromium.launch();
  const errors = [];
  const mgr = await connectFg(port, { idToken: 'tok' });
  await mgr.emitAck('fg:join', { matchId: S.matchId });
  const cmd = (c) => mgr.emitAck('fg:cmd', { matchId: S.matchId, cmd: c });
  const clock = (c) => mgr.emitAck('fg:clock', { matchId: S.matchId, cmd: c });
  const score = (c) => mgr.emitAck('fg:score', { matchId: S.matchId, cmd: c });
  try {
    // which pixels a screenshot really draws (alpha), worked out in a blank page
    const ana = await browser.newPage();
    const drawn = async (pg) => {
      const b64 = (await pg.screenshot({ omitBackground: true })).toString('base64');
      return ana.evaluate(async (src) => {
        const img = new Image(); img.src = 'data:image/png;base64,' + src; await img.decode();
        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
        const x = c.getContext('2d'); x.drawImage(img, 0, 0);
        const d = x.getImageData(0, 0, c.width, c.height).data;
        let n = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
        for (let i = 3; i < d.length; i += 4) {
          if (d[i] > 8) { const p = (i - 3) / 4, px = p % c.width, py = (p - px) / c.width; n++; if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py; }
        }
        return { n, x0, y0, x1, y1, w: c.width, h: c.height };
      }, b64);
    };

    /* ================================================================ overlay */
    head('OVERLAY — 1920×1080, TRANSPARENT');
    const octx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const out = await octx.newPage();
    await fonts(out);
    out.on('pageerror', (e) => errors.push('overlay: ' + e.message));
    await out.goto(url(`/football-graphics-overlay?match=${S.matchId}&key=${S.key}`), { waitUntil: 'domcontentloaded' });
    await out.waitForFunction(() => window.__fg && window.__fg.state().joined, null, { timeout: 15000 });
    const st = () => out.evaluate(() => window.__fg.state());
    const counts = () => out.evaluate(() => window.__fg.counts());
    const idle = () => out.waitForFunction(() => !window.__fg.state().busy, null, { timeout: 15000 }).catch(() => {});
    const shot = (name, pg) => pg.screenshot({ path: path.join(OUT, name + '.png') });
    const bg = await out.evaluate(() => [getComputedStyle(document.documentElement).backgroundColor, getComputedStyle(document.body).backgroundColor]);
    let px = await drawn(out);
    ok('the page is transparent: nothing is drawn while nothing is on air', bg.every((c) => c === 'rgba(0, 0, 0, 0)') && px.n === 0 && px.w === 1920 && px.h === 1080, { bg, px });

    await clock({ op: 'set', ms: (23 * 60 + 41) * 1000 });
    await clock({ op: 'start' });
    let r = await cmd({ action: 'sb-show', layout: 'large' });
    await sleep(300);
    await idle();
    let s = await st();
    px = await drawn(out);
    ok('SHOW LARGE SCOREBOARD: the board comes in at the bottom centre', r.ok && s.sb === 'large' && s.sbState === 'VISIBLE' && px.y0 > 700 && px.x0 > 150 && px.x1 < 1770 && Math.abs((px.x0 + px.x1) / 2 - 960) < 60, { s, px });
    await shot('o01-large', out);
    const t1 = await out.evaluate(() => window.__fg.clock());
    await sleep(1300);
    const t2 = await out.evaluate(() => window.__fg.clock());
    ok('the clock runs on the overlay (from the server’s clock)', /^23:4\d$/.test(t1) && t2 !== t1, [t1, t2]);
    await score({ op: 'goal', team: 'A', delta: 1 });
    await out.waitForFunction(() => { const b = document.querySelectorAll('#rA b'); return b.length && b[b.length - 1].textContent === '1'; }, null, { timeout: 5000 }).catch(() => {});
    ok('a goal rolls into the score', await out.evaluate(() => { const b = document.querySelectorAll('#rA b'); return b[b.length - 1].textContent === '1'; }));
    await sleep(900);
    r = await cmd({ action: 'sb-show', layout: 'compact' });
    await sleep(300);
    await idle();
    s = await st();
    let c = await counts();
    px = await drawn(out);
    ok('SHRINK TO CORNER: the same board moves to the top-left corner', r.ok && s.sb === 'compact' && s.sbState === 'VISIBLE' && px.x1 < 900 && px.y1 < 300, { s, px });
    ok('…one board, one morph — no second scoreboard', c.sbIn === 1 && c.morph === 1 && (await out.$$('#sb')).length === 1, c);
    await shot('o02-compact', out);

    head('OVERLAY — LINE-UP: THE PLAYER’S OWN VIDEO');
    await cmd({ action: 'take', scene: 'lineup', data: { team: 'A', view: 'intro', list: 'xi', playerId: A['10'] } });
    await out.waitForFunction(() => { const m = window.__fg.state().media; return m && m.state === 'playing'; }, null, { timeout: 15000 }).catch(() => {});
    await idle();
    s = await st();
    const vid = await out.evaluate(() => { const v = document.querySelector('#gfx .ms video.on'); return v ? { src: v.currentSrc || v.src, paused: v.paused, muted: v.muted } : null; });
    ok('the line-up plays the picked player’s own video (by player id)', s.scene === 'lineup' && s.media && s.media.playerId === A['10'] && s.media.state === 'playing' && vid && vid.src.includes(`/api/football/players/${A['10']}/video`) && !vid.paused, { s, vid });
    ok('…muted unless the operator turns the sound on', vid && vid.muted === true);
    await sleep(600);
    await shot('o03-lineup-video', out);
    await cmd({ action: 'update', data: { playerId: A['8'] } });
    await out.waitForFunction(() => !!document.querySelector('#gfx .ms .mimg.on'), null, { timeout: 8000 }).catch(() => {});
    ok('a player with no video and a photo: the photo', !!(await out.$('#gfx .ms .mimg.on')) && (await st()).media.playerId === A['8']);
    await cmd({ action: 'update', data: { playerId: A['4'] } });
    await out.waitForFunction(() => !!document.querySelector('#gfx .ms .mcard.on'), null, { timeout: 8000 }).catch(() => {});
    ok('a player with neither: a designed card with the shirt number (no stock video)', (await out.evaluate(() => { const k = document.querySelector('#gfx .ms .mcard.on .mbig'); return k && k.textContent; })) === '4');
    await idle();
    await sleep(500);
    await shot('o04-lineup-card', out);
    const c0 = await counts();
    const g0 = (await st()).gfxId;
    await cmd({ action: 'update', data: { view: 'formation' } });
    await sleep(300);
    await idle();
    await sleep(400);
    c = await counts();
    ok('TACTICAL FORMATION: the same graphic changes in place (no exit and re-entry)', (await st()).gfxId === g0 && c.gfxIn === c0.gfxIn && c.updates > c0.updates, { c0, c });
    await shot('o05-formation', out);

    head('OVERLAY — SET PIECES, ONE AT A TIME');
    const scenes = [
      ['corner', { team: 'A', takerId: A['7'], side: 'R', target: 'far', targetId: A['9'], trajectory: true, time: "67'" }],
      ['freekick', { team: 'B', takerId: B['10'], kind: 'direct', zone: 'L', distance: 24, wall: 4, target: 'tr', trajectory: true, time: "71'" }],
      ['handball', { team: 'A', playerId: A['4'], decision: 'penalty', card: 'yellow', var: 'review', time: "78'" }],
      ['penalty', { team: 'B', takerId: B['9'], keeperId: A['1'], time: "79'" }]
    ];
    for (const [scene, data] of scenes) {
      r = await cmd({ action: 'take', scene, durationSec: null, data });
      await sleep(300);
      await idle();
      await sleep(1200);
      s = await st();
      const n = await out.evaluate(() => document.querySelectorAll('#gfx > *').length);
      ok(`${scene}: on the output, alone (the previous graphic gone), the corner scorebug kept`, r.ok && s.scene === scene && s.gfxState === 'VISIBLE' && n === 1 && s.sb === 'compact', { s, n });
      await shot('o06-' + scene, out);
    }
    const scoreBefore = await out.evaluate(() => [document.querySelector('#rA').textContent, document.querySelector('#rB').textContent].join('-'));
    await cmd({ action: 'update', data: { outcome: 'saved' } });
    await sleep(300);
    await idle();
    await sleep(800);
    const scoreAfter = await out.evaluate(() => [document.querySelector('#rA').textContent, document.querySelector('#rB').textContent].join('-'));
    ok('the penalty outcome (saved) is shown; the score does not change', scoreAfter === scoreBefore, [scoreBefore, scoreAfter]);
    await shot('o07-penalty-saved', out);

    head('OVERLAY — NETWORK BLIP AND RELOAD: SHOWN ONCE');
    const cb = await counts();
    await octx.setOffline(true);
    await sleep(800);
    r = await cmd({ action: 'take', scene: 'freekick', durationSec: null, data: scenes[1][1] });
    await sleep(800);
    await octx.setOffline(false);
    await out.waitForFunction((seq) => window.__fg.state().joined && window.__fg.state().airSeq >= seq, r.air.seq, { timeout: 30000 }).catch(() => {});
    await sleep(300);
    await idle();
    await sleep(600);
    s = await st();
    c = await counts();
    ok('after the network comes back: what is on air now, shown once', s.joined && s.scene === 'freekick' && s.gfxState === 'VISIBLE' && s.sb === 'compact' && c.gfxIn - cb.gfxIn === 1 && c.sbIn === cb.sbIn && (await out.$$('#gfx > *')).length === 1, { s, cb, c });
    await out.reload({ waitUntil: 'domcontentloaded' });
    await out.waitForFunction(() => window.__fg && window.__fg.state().joined, null, { timeout: 15000 });
    await sleep(300);
    await idle();
    await sleep(600);
    s = await st();
    c = await counts();
    ok('after a reload (vMix / OBS): the scorebug and the free kick, each once', s.scene === 'freekick' && s.sb === 'compact' && c.gfxIn === 1 && c.sbIn === 1 && (await out.$$('#gfx > *')).length === 1 && (await out.$$('#sb')).length === 1, { s, c });
    r = await cmd({ action: 'clear' });
    await sleep(300);
    await idle();
    await sleep(400);
    px = await drawn(out);
    ok('CLEAR: everything leaves — transparent again', r.ok && px.n === 0, px);
    await clock({ op: 'reset' });
    await score({ op: 'set', A: 0, B: 0 });

    head('OVERLAY — THE SCORE ROLLS (never overlapping), THE CORNER SHOWS THE PERIOD');
    await clock({ op: 'start' });
    await clock({ op: 'set', ms: 20 * 60000 });
    await score({ op: 'set', A: 9, B: 0 });
    await cmd({ action: 'sb-show', layout: 'large' });
    await sleep(300);
    await idle();
    await sleep(400);
    const boxW = () => out.evaluate(() => Math.round(document.querySelector('#sb .scA').getBoundingClientRect().width * 10) / 10);
    const rollNow = (sel) => out.evaluate((q) => {
      const sc = document.querySelector(q).closest('.sc');
      return { clip: getComputedStyle(sc).overflow, bs: [...document.querySelectorAll(q + ' b')].map((b) => { const r = b.getBoundingClientRect(); return { t: b.textContent, top: Math.round(r.top), bottom: Math.round(r.bottom) }; }) };
    }, sel);
    const twoIn = (sel) => out.waitForFunction((q) => document.querySelectorAll(q + ' b').length === 2, sel, { timeout: 3000, polling: 5 }).catch(() => {});
    const w9 = await boxW();
    await score({ op: 'goal', team: 'A', delta: 1 });
    await twoIn('#rA');
    await sleep(240);
    let mid = await rollNow('#rA');
    ok('a goal (9 → 10) rolls up: the old number leaves above as the new one comes in — never on top of each other, clipped by its box', mid.clip === 'hidden' && mid.bs.length === 2 && mid.bs[0].t === '9' && mid.bs[1].t === '10' && mid.bs[0].bottom <= mid.bs[1].top + 1, mid);
    await sleep(800);
    ok('…the box keeps its size from 9 to 10 (tabular figures, a fixed box)', (await boxW()) === w9, [w9, await boxW()]);
    await score({ op: 'goal', team: 'A', delta: -1 });
    await twoIn('#rA');
    await sleep(240);
    mid = await rollNow('#rA');
    ok('a correction (10 → 9) rolls the other way, down', mid.bs.length === 2 && mid.bs[0].t === '10' && mid.bs[1].t === '9' && mid.bs[1].bottom <= mid.bs[0].top + 1, mid);
    await sleep(800);
    let most = 0;
    const watch = setInterval(async () => { const n = await out.evaluate(() => document.querySelectorAll('#rB b').length).catch(() => 0); if (n > most) most = n; }, 20);
    for (let i = 0; i < 4; i++) await score({ op: 'goal', team: 'B', delta: 1 });
    await sleep(1200);
    clearInterval(watch);
    const fin = await out.evaluate(() => [...document.querySelectorAll('#rB b')].map((b) => b.textContent));
    ok('four quick goals: never more than two numbers in the box, and it ends on the right one', most <= 2 && fin.join() === '4', { most, fin });
    await out.reload({ waitUntil: 'domcontentloaded' });
    await out.waitForFunction(() => window.__fg && window.__fg.state().joined, null, { timeout: 15000 });
    await sleep(60);
    const rl = await out.evaluate(() => ['#rA', '#rB'].map((q) => [...document.querySelectorAll(q + ' b')].map((b) => b.textContent + ':' + b.getAnimations().length).join()));
    ok('after a reload (or a reconnect) the score is simply there — no roll', rl.join('|') === '9:0|4:0', rl);
    await idle();
    await cmd({ action: 'sb-show', layout: 'compact' });
    await sleep(300);
    await idle();
    await sleep(500);
    const per = await out.evaluate(() => {
      const p = document.querySelector('#perC'), r = p.getBoundingClientRect(), t = document.querySelector('#sb .clk').getBoundingClientRect(), sb = document.querySelector('#sb .bcM').getBoundingClientRect();
      // the tab tucks a few px under the clock's box (the clock is drawn over that strip) and hangs below it
      return { text: p.textContent.trim(), op: getComputedStyle(p).opacity, w: Math.round(r.width), h: Math.round(r.height), below: r.top >= t.bottom - 8 && r.bottom - t.bottom >= 24, under: Math.abs((r.left + r.right) / 2 - (t.left + t.right) / 2) < 30, none: p.classList.contains('none'), barH: Math.round(sb.height), tallest: Math.round(r.bottom - Math.min(t.top, sb.top)) };
    });
    ok('the corner scorebug shows the period under its clock (1ST HALF)', per.text === '1ST HALF' && +per.op === 1 && per.w > 60 && per.h > 20 && per.below && per.under && !per.none, per);
    ok('…in a tab no taller than the bar itself (the bug stays small)', per.h <= per.barH && per.tallest <= per.barH * 1.8, per);
    await shot('o08-compact-period', out);

    head('OVERLAY — ONE LOGO COMPONENT: SCOREBOARD, SET PIECES, LINE-UP, MATCH INTRODUCTION');
    const logoBoxes = (sel) => out.evaluate((q) => [...document.querySelectorAll(q)].map((b) => {
      const r = b.getBoundingClientRect(), f = b.querySelector('.lfit'), i = b.querySelector('.lfit img');
      const fr = f && f.getBoundingClientRect();
      return { box: [Math.round(r.width), Math.round(r.height)], fit: fr ? [Math.round(fr.width * 10) / 10, Math.round(fr.height * 10) / 10] : null, inside: !!fr && fr.left >= r.left - 0.6 && fr.right <= r.right + 0.6 && fr.top >= r.top - 0.6 && fr.bottom <= r.bottom + 0.6, src: i ? i.getAttribute('src').split('?')[0] : null };
    }), sel);
    const lgC = await logoBoxes('#fA, #fB');
    await cmd({ action: 'take', scene: 'corner', durationSec: null, data: { team: 'A', takerId: A['7'], side: 'L', time: "21'" } });
    await sleep(300);
    await idle();
    await sleep(600);
    const lgK = await logoBoxes('#gfx .logo[data-side]');
    await cmd({ action: 'take', scene: 'lineup', durationSec: null, data: { team: 'B', view: 'intro', list: 'xi', playerId: B['9'] } });
    await sleep(300);
    await idle();
    await sleep(600);
    const lgL = await logoBoxes('#gfx .lu-flag');
    const flagShape = (l) => l.fit && Math.abs(l.fit[0] / l.fit[1] - 1.5) < 0.06;
    ok('the same logo drawing everywhere: each flag whole inside its box, in its own 3:2 shape (never stretched, never cropped)',
      [lgC, lgK, lgL].every((list) => list.length >= 1 && list.every((l) => l.inside && flagShape(l))), { lgC, lgK, lgL });
    ok('…with a size of its own on each graphic', lgC[0].box[0] !== lgL[0].box[0] || lgC[0].box[0] !== (lgK[0] || { box: [0] }).box[0], { corner: lgC[0].box, setPiece: lgK[0] && lgK[0].box, lineup: lgL[0].box });

    head('OVERLAY — MATCH INTRODUCTION');
    await F.api(port, 'tok', 'PUT', `/api/football/matches/${S.matchId}`, { kickoffDate: '2026-12-20', kickoffTime: '19:30', note: 'Matchday 17' });
    const scoreIn = await out.evaluate(() => window.__fg.score());
    const clockIn = (await F.api(port, 'tok', 'GET', `/api/football/matches/${S.matchId}`)).match.clock;
    const ci = await counts();
    r = await cmd({ action: 'take', scene: 'intro', durationSec: null, data: { then: 'large', pace: 'quick' } });
    await sleep(300);
    await idle();
    await sleep(500);
    s = await st();
    const ix = await out.evaluate(() => { const el = document.querySelector('#gfx .ix'); return el ? { text: el.innerText.replace(/\s+/g, ' '), logos: [...el.querySelectorAll('.ix-logo')].map((b) => !!b.querySelector('.lfit img')), sbOff: getComputedStyle(document.querySelector('#sb')).opacity === '0' || document.querySelector('#sb').classList.contains('off') } : null; });
    ok('MATCH INTRODUCTION: both teams with their logos, the date, the kick-off, the venue and the description', r.ok && s.scene === 'intro' && s.gfxState === 'VISIBLE' && ix && /RIVERSIDE ATHLETIC/i.test(ix.text) && /NORTHBRIDGE UNITED/i.test(ix.text) && /SUN 20 DEC 2026/i.test(ix.text) && /KICK-OFF 19:30/i.test(ix.text) && /MATCHDAY 17/i.test(ix.text) && ix.logos.join() === 'true,true', { s, ix });
    ok('…full screen: the scoreboard is not drawn over it', ix && ix.sbOff, ix);
    await shot('o09-intro', out);
    r = await cmd({ action: 'stop', id: s.gfxId });
    await sleep(300);
    await idle();
    await sleep(600);
    s = await st();
    c = await counts();
    const clockOut = (await F.api(port, 'tok', 'GET', `/api/football/matches/${S.matchId}`)).match.clock;
    ok('it leaves and the large scoreboard comes in (as chosen)', !s.scene && s.sb === 'large' && s.sbState === 'VISIBLE' && c.gfxIn === ci.gfxIn + 1, { s, c });
    ok('…the score and the clock were never touched', JSON.stringify(await out.evaluate(() => window.__fg.score())) === JSON.stringify(scoreIn) && clockOut.rev === clockIn.rev && clockOut.running === true, { scoreIn, clockIn, clockOut });
    await shot('o10-after-intro', out);
    r = await cmd({ action: 'clear' });
    await sleep(300);
    await idle();
    await sleep(400);
    await clock({ op: 'reset' });
    await score({ op: 'set', A: 0, B: 0 });

    head('OVERLAY — THE OUTLINE LOOK (a see-through logo, a thin white line round its own shape)');
    // a see-through PNG: a red disc on nothing
    const disc = await out.evaluate(() => { const c = document.createElement('canvas'); c.width = 200; c.height = 200; const g = c.getContext('2d'); g.fillStyle = '#c8102e'; g.beginPath(); g.arc(100, 100, 80, 0, Math.PI * 2); g.fill(); return c.toDataURL('image/png'); });
    const olTeam = await F.api(port, 'tok', 'PUT', `/api/football/teams/${S.teams.A.teamId}`, { logo: disc, logoBg: 'outline', logoMeta: { w: 200, h: 200, trim: [0.1, 0.1, 0.8, 0.8], bg: null, alpha: true } });
    ok('a team saved with the Outline look', olTeam.team && olTeam.team.logoBg === 'outline', olTeam.team && olTeam.team.logoBg);
    await cmd({ action: 'sb-show', layout: 'large' });
    await sleep(300);
    await idle();
    await out.waitForFunction(() => { const i = document.querySelector('#fA .lfit img'); return i && /^blob:/.test(i.src); }, null, { timeout: 8000 }).catch(() => {});
    const olA = await out.evaluate(async () => {
      const b = document.querySelector('#fA'), f = b.querySelector('.lfit'), im = f && f.querySelector('img');
      const res = { cls: b.className, src: im ? im.getAttribute('src').slice(0, 5) : null, filter: getComputedStyle(b).filter + '|' + (im ? getComputedStyle(im).filter : '') };
      if (!im || res.src !== 'blob:') return res;
      if (im.decode) await im.decode().catch(() => {});
      // the drawing: the logo in the middle, a white ring just outside its edge, nothing far from it
      const W = im.naturalWidth, H = im.naturalHeight, c = document.createElement('canvas'); c.width = W; c.height = H;
      const g = c.getContext('2d'); g.drawImage(im, 0, 0);
      const O = window.FootballGraphics.OUTLINE, M = Math.round(W / (1 + 2 * O.pad)), P = (W - M) / 2;
      const px = (x, y) => Array.from(g.getImageData(Math.round(x), Math.round(y), 1, 1).data);
      res.ring = px(P - M * O.line * 0.5, H / 2);
      res.logo = px(W / 2, H / 2);
      res.far = px(2, H / 2);
      // the logo itself keeps the size it has with no line: its box is the logo's, the picture reaches past it
      const fr = f.getBoundingClientRect(), ir = im.getBoundingClientRect();
      res.reach = [Math.round(fr.left - ir.left), Math.round(ir.right - fr.right)];
      res.fit = [Math.round(fr.width), Math.round(fr.height)];
      return res;
    });
    const white = (p) => p && p[0] > 225 && p[1] > 225 && p[2] > 225 && p[3] > 225;
    ok('the scoreboard shows the logo with its white outline, drawn once into a picture (no CSS filter)', /\bol\b/.test(olA.cls) && /\bnobg\b/.test(olA.cls) && olA.src === 'blob:' && !/drop-shadow|blur/.test(olA.filter), olA);
    ok('…a white line right outside the logo’s own edge, the logo’s colour inside, nothing far away', white(olA.ring) && olA.logo && olA.logo[0] > 150 && olA.logo[1] < 60 && olA.far && olA.far[3] < 40, olA);
    ok('…the logo keeps its own size and place; only the line and its shadow reach past it', olA.reach && olA.reach[0] > 0 && olA.reach[1] > 0 && olA.reach[0] < olA.fit[0] * 0.2, olA);
    await shot('o11-outline-logo', out);
    await cmd({ action: 'sb-hide' });
    await sleep(300);
    await idle();

    /* ================================================================ panel */
    const outState = () => out.evaluate(() => window.__fg.state());
    const outIdle = idle;
    async function openPanel(viewport, theme, user) {
      const ctx = await browser.newContext({ viewport });
      const page = await ctx.newPage();
      await page.addInitScript((a) => { window.__fakeUser = a.u; if (a.theme) localStorage.setItem('fg_theme', JSON.stringify(a.theme)); }, { u: user === undefined ? { email: USER.email, uid: USER.uid, token: 'tok' } : user, theme: theme || null });
      await page.route('https://www.gstatic.com/**', (q) => q.fulfill({ contentType: 'application/javascript', body: FAKE_FIREBASE }));
      await fonts(page);
      page.on('pageerror', (e) => errors.push('panel: ' + e.message));
      page.on('console', (m) => { if (m.type() === 'error' && !/net::ERR_/.test(m.text())) errors.push('panel console: ' + m.text()); });
      return { ctx, page };
    }
    head('PANEL — SCOREBOARD (desktop, dark)');
    const { ctx, page } = await openPanel({ width: 1440, height: 950 }, 'dark');
    const pshot = (name) => page.screenshot({ path: path.join(OUT, name + '.png') });
    const waitStatus = (k, re, t) => page.waitForFunction((a) => { const e = document.querySelector(`.pane.on [data-status="${a.k}"]`) || document.querySelector(`[data-status="${a.k}"]`); return e && new RegExp(a.re).test(e.textContent); }, { k, re: re.source }, { timeout: t || 12000 }).then(() => true, () => false);
    const tab = async (name) => { await page.click(`#tabs [data-pane="${name}"]`); await sleep(250); };
    const pvwState = () => page.frame({ url: /preview=1/ }).evaluate(() => window.__fg && window.__fg.state());
    const noSideways = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
    await page.goto(url(`/football-graphics?match=${S.matchId}`));
    ok('the panel connects (Live)', await page.waitForSelector('#conn.ok', { timeout: 15000 }).then(() => true, () => false));
    await page.waitForFunction(() => { const f = document.querySelector('#pvw'); return f && f.contentWindow && f.contentWindow.__fg && f.contentWindow.__fg.state().joined; }, null, { timeout: 15000 }).catch(() => {});
    await sleep(600);
    await page.click('#clkBtn');
    await sleep(1300);
    const clk = await page.$eval('#clk', (e) => e.textContent);
    ok('Start clock: the 1st half runs', /^00:0[1-2]$/.test(clk) && /1st half/.test(await page.$eval('#clkPer', (e) => e.textContent)), clk);
    await page.click('[data-act="goal"][data-team="A"][data-d="1"]');
    await sleep(300);
    ok('+ adds a goal', (await page.$eval('[data-goals="A"]', (e) => e.textContent)) === '1');
    await page.click('[data-act="pv-sb"][data-v="large"]');
    await sleep(1600);
    const pv = await pvwState();
    ok('Preview: the large scoreboard in the preview monitor only, not on the programme', pv && pv.sb === 'large' && (await outState()).sb == null, pv);
    await page.click('[data-act="sb-show"][data-v="large"]');
    ok('Show large scoreboard → ON AIR, once the programme output shows it', await waitStatus('sb', /Large scoreboard · ● ON AIR/));
    await outIdle();
    await pshot('p01-scoreboard-on-air');
    await page.click('[data-act="sb-show"][data-v="compact"]');
    ok('Shrink to corner → corner scorebug ON AIR', await waitStatus('sb', /Corner scorebug · ● ON AIR/));
    ok('…one scoreboard on the output', (await outState()).sb === 'compact');
    await outIdle();
    await page.click('[data-act="period"][data-v="2H"]');
    await sleep(300);
    const dlg = await page.$('.scrim .sheet');
    ok('a new period while the clock runs asks first', !!dlg);
    if (dlg) { await page.click('.scrim [data-ok]'); await sleep(500); }
    ok('2nd half: 45:00, waiting for the whistle', /^45:00/.test(await page.$eval('#clk', (e) => e.textContent)) && (await page.$eval('#clkBtn', (e) => e.textContent)) === 'Resume clock');
    await page.fill('#setClk', '91:30');
    await page.press('#setClk', 'Enter');
    for (let i = 0; i < 3; i++) await page.click('[data-act="added"][data-d="1"]');
    await sleep(500);
    const ck = await page.$eval('#clk', (e) => e.textContent);
    ok('set the clock to 91:30 with +3 added: 90:00 +1:30', /^90:00\+1:30$/.test(ck) && (await page.$eval('#addedV', (e) => e.textContent)) === '+3', ck);
    await page.click('[data-act="clock-adj"][data-v="-60000"]');
    await sleep(300);
    ok('−1:00 adjusts the clock', /^90:00\+0:30$/.test(await page.$eval('#clk', (e) => e.textContent)));
    await page.click('#clkBtn');
    await sleep(800);
    await pshot('p02-scoreboard-2h');
    await shot('p02b-output-stoppage', out);

    await tab('intro');
    const ixPrev = await page.waitForFunction(() => { const i = document.querySelector('.pane.on .ixt .lgp.ol .lfit img'); return i && /^data:image\/png/.test(i.getAttribute('src')) ? i.getAttribute('src').length : 0; }, null, { timeout: 8000 }).then((h) => h.jsonValue(), () => 0);
    ok('the panel previews the Outline look as the graphics draw it (the same drawing, on a dark tile)', ixPrev > 1000, ixPrev);
    // an emblem saved on its own shaded background (a screenshot): Remove background in Setup
    const shotEmb = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 300; c.height = 120;
      const g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 120);
      gr.addColorStop(0, '#1e2937'); gr.addColorStop(1, '#505e6e');
      g.fillStyle = gr; g.fillRect(0, 0, 300, 120);
      g.fillStyle = '#ffffff'; g.fillRect(40, 35, 160, 50);
      g.fillStyle = '#d0202a'; g.beginPath(); g.arc(240, 60, 22, 0, Math.PI * 2); g.fill();
      return c.toDataURL('image/png');
    });
    await F.api(port, 'tok', 'PUT', `/api/football/matches/${S.matchId}/competition-logo`, { logo: shotEmb, meta: { w: 300, h: 120, trim: [0, 0, 1, 1], bg: null, alpha: false } });
    await F.api(port, 'tok', 'PUT', `/api/football/matches/${S.matchId}`, { emblemBg: '#ffffff' });
    await tab('setup');
    const cutBtn = await page.waitForSelector('.pane.on [data-act="emblem-cut"]', { timeout: 8000 }).then(() => true, () => false);
    ok('Setup offers Remove background for an emblem saved on its own background', cutBtn);
    let embAfter = null;
    if (cutBtn) {
      await page.click('.pane.on [data-act="emblem-cut"]');
      for (let i = 0; i < 40; i++) {
        await sleep(200);
        const c = (await F.api(port, 'tok', 'GET', `/api/football/matches/${S.matchId}`)).match.competition || {};
        if (c.logoMeta && c.logoMeta.alpha && c.logoBg === 'none') { embAfter = c; break; }
      }
    }
    ok('…its background is taken out (a see-through PNG, trimmed to the emblem) and, white-edged, it gets None', !!embAfter && embAfter.logoMeta.trim[0] > 0.1 && embAfter.logoMeta.trim[2] < 0.8, embAfter && { bg: embAfter.logoBg, meta: embAfter.logoMeta });
    ok('…and the button goes (nothing left to remove)', !!embAfter && await page.waitForFunction(() => !document.querySelector('.pane.on [data-act="emblem-cut"]'), null, { timeout: 5000 }).then(() => true, () => false));
    await tab('scoreboard');

    head('PANEL — TEAM LINEUP');
    await tab('lineup');
    const p10 = A['10'];
    await page.click(`.pick[data-v="${p10}"]`);
    await sleep(200);
    ok('a picked player is selected', await page.$eval(`.pick[data-v="${p10}"]`, (e) => e.classList.contains('sel')));
    await page.click('.pane.on [data-act="preview"]');
    await sleep(2600);
    let pvs = await pvwState();
    ok('Preview: the line-up in the preview monitor, the programme untouched', pvs && pvs.scene === 'lineup' && (await outState()).scene == null, pvs);
    await page.click('.pane.on [data-act="take"]');
    ok('Take live → line-up ON AIR', await waitStatus('lineup', /ON AIR/, 15000));
    await outIdle();
    await sleep(1500);
    let os2 = await outState();
    ok('…the output plays the picked player’s video', os2.scene === 'lineup' && os2.media && os2.media.state === 'playing' && os2.media.playerId === p10, os2);
    await pshot('p03-lineup-on-air');
    ok('the take button now reads Update live', (await page.$eval('.pane.on [data-act="take"]', (e) => e.textContent)) === 'Update live');
    await page.click('[data-act="lu-step"][data-d="1"]');
    await sleep(1500);
    const liveSel = await page.$eval('.pick.live', (e) => e.getAttribute('data-v')).catch(() => null);
    const order = S.match.lineups.A.slots.filter(Boolean);
    ok('Next → the next player is live at once', liveSel === order[order.indexOf(p10) + 1], { liveSel });
    await page.click('[data-act="vid"][data-v="pause"]');
    await sleep(800);
    await page.click('[data-f="list"][data-v="subs"]');
    await sleep(1500);
    os2 = await outState();
    ok('Substitutes → the list on air changes in place', os2.scene === 'lineup' && os2.gfxId && (await page.$$eval('.pick', (a) => a.length)) === S.match.lineups.A.subs.length, os2);
    await page.click('[data-f="team"][data-v="B"]');
    await sleep(2500);
    await outIdle();
    await shot('p04-output-team-b', out);
    await page.click('[data-act="lu-quick"][data-v="formation"]');
    await sleep(2500);
    await outIdle();
    await shot('p05-output-formation', out);
    await page.click('.pane.on [data-act="hide"]');
    ok('Hide → off air', await waitStatus('lineup', /Off air/, 8000));
    await outIdle();

    head('PANEL — TACTICAL FORMATION');
    await tab('formation');
    const mk = await page.$('#fmPitch .pm[data-i="9"]');
    const bb = await mk.boundingBox();
    await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
    await page.mouse.down();
    await page.mouse.move(bb.x + bb.width / 2 - 30, bb.y + bb.height / 2 - 40, { steps: 6 });
    await page.mouse.up();
    await sleep(300);
    ok('dragging a player marks the formation unsaved', await page.$eval('.pane.on [data-act="ed-save"]', (e) => !e.disabled));
    await page.fill('.pane.on [data-act="ed-label"]', '4-3-3 false 9');
    await page.click('.pane.on [data-act="ed-save"]');
    await sleep(1200);
    ok('Save formation keeps the moved position', await page.$eval('#fmPitch .pm[data-i="9"]', (e) => e.classList.contains('custom')) && await page.$eval('.pane.on [data-act="ed-save"]', (e) => e.disabled));
    await pshot('p06-formation');
    await page.click('.pane.on [data-act="take"]');
    ok('Formation Take live → ON AIR', await waitStatus('lineup', /ON AIR/, 15000));
    await outIdle();
    await sleep(500);
    await shot('p07-output-formation-custom', out);

    head('PANEL — SET PIECES');
    await tab('corner');
    await page.selectOption('.pane.on [data-f="takerId"]', A['7']);
    await sleep(150);
    await page.click('.pane.on [data-f="side"][data-v="R"]');
    await page.selectOption('.pane.on [data-f="target"]', 'far');
    await sleep(150);
    await page.selectOption('.pane.on [data-f="targetId"]', A['9']);
    await sleep(150);
    await page.click('.pane.on [data-f="trajectory"]');
    await sleep(150);
    const pitch = await page.$('.pane.on [data-pitch="corner"]');
    const pb = await pitch.boundingBox();
    await page.fill('.pane.on [data-act="mk-no"]', '9');
    await page.mouse.click(pb.x + pb.width * 0.62, pb.y + pb.height * 0.2);
    await sleep(150);
    await page.click('.pane.on [data-act="place"][data-v="def"]');
    await sleep(100);
    await page.mouse.click(pb.x + pb.width * 0.55, pb.y + pb.height * 0.15);
    await sleep(150);
    ok('corner: two players placed on the pitch by the operator', (await page.$$('.pane.on [data-mk]')).length === 2);
    await page.click('.pane.on [data-act="time-now"]');
    await sleep(150);
    await pshot('p08-corner');
    await page.click('.pane.on [data-act="take"]');
    ok('Corner Take live → ON AIR (the line-up makes way)', await waitStatus('corner', /ON AIR/, 15000));
    await outIdle();
    await sleep(1600);
    await shot('p09-output-corner', out);
    await tab('freekick');
    await page.click('.pane.on [data-f="team"][data-v="B"]');
    await sleep(150);
    await page.selectOption('.pane.on [data-f="takerId"]', B['10']);
    await sleep(150);
    await page.click('.pane.on [data-f="zone"][data-v="L"]');
    await sleep(150);
    for (let i = 0; i < 4; i++) { await page.click('.pane.on [data-act="wall"][data-d="1"]'); await sleep(60); }
    await page.click('.pane.on [data-f="showDist"]');
    await sleep(150);
    await page.selectOption('.pane.on [data-f="target"]', 'tr');
    await sleep(150);
    await page.click('.pane.on [data-f="trajectory"]');
    await sleep(150);
    await page.click('.pane.on [data-act="take"]');
    ok('Free kick Take live → ON AIR', await waitStatus('freekick', /ON AIR/, 15000));
    await outIdle();
    await sleep(1800);
    ok('…the output draws the free kick', (await outState()).scene === 'freekick');
    await shot('p10-output-freekick', out);
    await tab('handball');
    await page.selectOption('.pane.on [data-f="playerId"]', A['4']);
    await sleep(150);
    await page.click('.pane.on [data-f="decision"][data-v="penalty"]');
    await page.click('.pane.on [data-f="card"][data-v="yellow"]');
    await page.selectOption('.pane.on [data-f="var"]', 'review');
    await sleep(150);
    await page.click('.pane.on [data-act="take"]');
    ok('Handball Take live → ON AIR', await waitStatus('handball', /ON AIR/, 15000));
    await outIdle();
    await sleep(1500);
    await shot('p11-output-handball', out);
    await tab('penalty');
    const before = await page.$eval('[data-goals="A"]', (e) => e.textContent).catch(() => null);
    await page.selectOption('.pane.on [data-f="takerId"]', A['10']);
    await sleep(150);
    await page.selectOption('.pane.on [data-f="keeperId"]', B['1']);
    await sleep(150);
    await page.click('.pane.on [data-act="take"]');
    ok('Penalty Take live → ON AIR', await waitStatus('penalty', /ON AIR/, 15000));
    await outIdle();
    await sleep(1200);
    await page.click('.pane.on [data-f="outcome"][data-v="goal"]');
    await sleep(1800);
    await shot('p12-output-penalty-goal', out);
    await pshot('p13-penalty');
    const sc = await page.evaluate(() => document.querySelector('[data-goals="A"]') && document.querySelector('[data-goals="A"]').textContent);
    ok('the outcome (goal) never changes the score', sc === before, { before, sc });
    await page.click('.pane.on [data-act="hide"]');
    ok('Hide → penalty off air', await waitStatus('penalty', /Off air/, 8000));
    await outIdle();

    head('PANEL — PLAYER VIDEOS');
    await tab('videos');
    const row = `.prow[data-pid="${p10}"]`;
    await page.click(`${row} [data-act="p-edit"]`);
    await sleep(200);
    await page.fill(`${row} [data-e="name"]`, 'Adrian Novák-Renamed');
    await page.fill(`${row} [data-e="number"]`, '99');
    await page.click(`${row} [data-act="p-save"]`);
    await sleep(1500);
    const txt = await page.$eval(row, (e) => e.textContent);
    ok('rename + a new number: the player keeps their video', /Renamed/.test(txt) && /Video/.test(txt) && /99/.test(txt), txt.slice(0, 160));
    const p4 = A['4'];
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click(`.prow[data-pid="${p4}"] [data-act="vid-up"]`)]);
    await fc.setFiles(media.clips[3]);
    await page.waitForFunction((pid) => { const e = document.querySelector(`.prow[data-pid="${pid}"]`); return e && /Video ·/.test(e.textContent); }, p4, { timeout: 30000 }).catch(() => {});
    ok('upload a video from the panel → that player has it', /Video ·/.test(await page.$eval(`.prow[data-pid="${p4}"]`, (e) => e.textContent)));
    await pshot('p14-videos');
    await page.click(`.prow[data-pid="${p4}"] [data-act="vid-play"]`);
    await sleep(700);
    ok('Play opens the video', !!(await page.$('.scrim video.pv')));
    await page.keyboard.press('Escape');
    await sleep(300);
    await page.click(`.prow[data-pid="${p4}"] [data-act="vid-del"]`);
    await sleep(300);
    await page.click('.scrim [data-ok]');
    await sleep(1200);
    ok('Remove video → no video', /No video/.test(await page.$eval(`.prow[data-pid="${p4}"]`, (e) => e.textContent)));
    await page.fill('.pane.on [data-new="number"]', '33');
    await page.fill('.pane.on [data-new="name"]', 'Test Newcomer');
    await page.selectOption('.pane.on [data-new="position"]', 'CM');
    await page.press('.pane.on [data-new="name"]', 'Enter');
    await sleep(1500);
    ok('add a player (Enter) → in the squad', /Test Newcomer/.test(await page.$eval('.pane.on .plist', (e) => e.textContent)));

    head('PANEL — SETUP, CLEAR, RELOAD, NETWORK');
    await tab('setup');
    const link = await page.$eval('.pane.on .linkbox input', (e) => e.value);
    ok('Setup gives the programme overlay link, with the match key', link.includes('/football-graphics-overlay?match=' + S.matchId) && link.includes('key=' + S.key), link);
    await page.click('.pane.on [data-act="speed"][data-v="1.25"]');
    await sleep(800);
    ok('the animation pace is saved', await page.$eval('.pane.on [data-act="speed"][data-v="1.25"]', (e) => e.classList.contains('on')));
    await pshot('p15-setup');
    // the competition emblem: NFL (the default), the match's upload, or none
    const emSeg = (v) => page.$eval(`.pane.on [data-act="emblem-mode"][data-v="${v}"]`, (e) => e.classList.contains('on'));
    ok('Setup offers the emblem as NFL (default), Uploaded or None — this match shows its upload', await emSeg('custom') && !(await emSeg('nfl')));
    await page.click('.pane.on [data-act="emblem-mode"][data-v="nfl"]');
    await page.waitForFunction(() => { const b = document.querySelector('.pane.on [data-act="emblem-mode"][data-v="nfl"]'); return b && b.classList.contains('on'); }, null, { timeout: 8000 }).catch(() => {});
    ok('…NFL chosen: shown as chosen, with its picture, and the upload can still be changed or removed', await emSeg('nfl') && /The NFL emblem/.test(await page.$eval('.pane.on', (e) => e.textContent)) && !!(await page.$('.pane.on [data-act="emblem-del"]')));
    const emGroup = await page.$eval('.pane.on [data-act="emblem-mode"]', (e) => { const g = e.closest('.group'); g.scrollIntoView(); return true; });
    if (emGroup) await (await page.$('.pane.on [data-act="emblem-mode"]')).evaluateHandle((e) => e.closest('.group')).then((h) => h.asElement().screenshot({ path: path.join(OUT, 'p15b-emblem.png') }));
    await page.click('.pane.on [data-act="emblem-mode"][data-v="custom"]');
    await page.waitForFunction(() => { const b = document.querySelector('.pane.on [data-act="emblem-mode"][data-v="custom"]'); return b && b.classList.contains('on'); }, null, { timeout: 8000 }).catch(() => {});
    ok('…and back to the upload', await emSeg('custom'));
    await tab('scoreboard');
    await page.click('#clearAll');
    await sleep(250);
    await page.click('.scrim [data-ok]');
    ok('Clear all → the scoreboard leaves', await waitStatus('sb', /Off air/, 8000));
    await outIdle();
    await page.click('[data-act="sb-show"][data-v="compact"]');
    await waitStatus('sb', /ON AIR/);
    await page.reload();
    await page.waitForSelector('#conn.ok', { timeout: 15000 });
    ok('after a panel reload the scorebug is still ON AIR (the server keeps it)', await waitStatus('sb', /Corner scorebug · ● ON AIR/));
    await ctx.setOffline(true);
    await sleep(500);
    await ctx.setOffline(false);
    await sleep(500);
    ok('the panel is Live again after a network blip', await page.waitForSelector('#conn.ok', { timeout: 20000 }).then(() => true, () => false));
    await ctx.close();

    head('PANEL — MOBILE (390×844, light) AND HOME');
    const m = await openPanel({ width: 390, height: 844 }, 'light');
    await m.page.goto(url(`/football-graphics?match=${S.matchId}`));
    await m.page.waitForSelector('#conn.ok', { timeout: 15000 });
    await sleep(1200);
    await m.page.screenshot({ path: path.join(OUT, 'm01-scoreboard.png') });
    const wide = [];
    if (!(await noSideways(m.page))) wide.push('scoreboard');
    for (const p of ['lineup', 'videos', 'formation', 'corner', 'freekick', 'handball', 'penalty', 'setup']) {
      await m.page.click(`#tabs [data-pane="${p}"]`);
      await sleep(300);
      if (!(await noSideways(m.page))) wide.push(p);
      if (p === 'lineup' || p === 'corner') await m.page.screenshot({ path: path.join(OUT, `m02-${p}.png`), fullPage: p === 'corner' });
    }
    ok('every section fits a phone (no sideways scrolling)', wide.length === 0, wide);
    await m.page.goto(url('/football-graphics'));
    await m.page.waitForSelector('#matchList .tile', { timeout: 10000 }).catch(() => {});
    await sleep(400);
    await m.page.screenshot({ path: path.join(OUT, 'm03-home.png') });
    ok('the home page lists the match and both teams', (await m.page.$$('#matchList .tile')).length === 1 && (await m.page.$$('#teamList .tile')).length === 2 && await noSideways(m.page));
    await m.ctx.close();

    head('SIGNED OUT');
    const so = await openPanel({ width: 1280, height: 800 }, null, null);
    await so.page.goto(url('/football-graphics'));
    await so.page.waitForSelector('#signin:not([hidden])', { timeout: 10000 }).catch(() => {});
    let gate = await so.page.evaluate(() => ({ shown: !document.querySelector('#signin').hidden, text: document.body.innerText }));
    ok('the home page asks for a sign-in and lists nothing', gate.shown && /Sign in with Google/.test(gate.text) && !/Riverside Athletic|Northbridge United/.test(gate.text), gate.text.slice(0, 200));
    await so.page.screenshot({ path: path.join(OUT, 's01-signed-out.png') });
    await so.page.goto(url(`/football-graphics?match=${S.matchId}`));
    await so.page.waitForFunction(() => /Sign in to run this match/.test(document.body.innerText), null, { timeout: 10000 }).catch(() => {});
    gate = await so.page.evaluate(() => ({ text: document.body.innerText }));
    ok('a match link asks for a sign-in and shows none of the match', /Sign in to run this match/.test(gate.text) && /Sign in with Google/.test(gate.text) && !/Riverside Athletic|Northbridge United/.test(gate.text), gate.text.slice(0, 200));
    await so.ctx.close();

    ok('no uncaught page error anywhere', errors.length === 0, errors.slice(0, 10));
  } catch (e) {
    fail++;
    console.log('  FAIL  the run stopped: ' + (e.stack || e));
  } finally {
    await mgr.close().catch(() => {});
    await browser.close().catch(() => {});
    for (const id of Object.values(A).concat(Object.values(B))) fs.rmSync(path.join(MEDIA_ROOT, id), { recursive: true, force: true });
  }
  console.log(`\nScreenshots: ${OUT}`);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
