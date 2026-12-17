// 🏏 THE DELIVERY ANALYSIS — the brief's 30 scenarios, one after another in
// one match: real Chromium against the real server, the real laptop panel and
// the real phone page (both panels, each on its own). Every check names its
// scenario:
//   S01 a new bowler's setup              S16 a left-hander
//   S02 a saved profile                   S17 a right-hander
//   S03 the profile in another            S18 wagon wheel on, analysis off
//       tournament, on another laptop     S19 wagon wheel off, analysis on
//   S04 over / around the wicket          S20 both on
//   S05 a pace bowler's variations        S21 both off
//   S06 a spinner's variations            S22 wides and no-balls
//   S07 inswing / outswing                S23 wickets and run outs
//   S08 where it pitched                  S24 corrections (and an undo)
//   S09 missed                            S25 a reload, and the server
//   S10 left alone                        S26 the PDF, every ball analysed
//   S11 defended                          S27 the PDF, some balls analysed
//   S12 edged                             S28 balls from before the analysis
//   S13 a shot                            S29 a phone-sized screen
//   S14 several shots                     S30 the line cut mid-over
//   S15 where it went
// After a ball only the quick pitch popup comes (after the wagon wheel when
// that opens), as it always did: each analysis here is opened by hand — the
// card's Analyse, or the ball itself.
// The match: three overs, 30 runs, 2 wickets. At the end the score, each
// bowler's figures and the server's balls (each exactly once) are checked:
// the analysis never changes a score.
//
//   node test/cricket/delivery-analysis-scenarios-test.js          (both panels; PANEL=cricket-panel3 for one)
//   MR_LIBS=<dir> node test/cricket/delivery-analysis-scenarios-test.js
//        (jspdf installed there: S26 and S27 build the real PDF of the match;
//         PDF_OUT=<dir> also writes both PDFs there, to look at)
'use strict';
const path = require('path');
const { rig, sleep, until } = require('./remote-diagnosis/remote-rig.js');
const F = require('../merge-fixtures.js');
const M = require('../../match-report.js');
require('../../pitch-map.js');
const DA = require('../../delivery-analysis.js');
const ROOT = path.join(__dirname, '..', '..');

let passed = 0, failed = 0;
const tally = {};
function ok(sc, name, cond, info){
  const k = sc ? 'S' + String(sc).padStart(2, '0') : 'ALL';
  tally[k] = tally[k] || { p: 0, f: 0 };
  if(cond){ passed++; tally[k].p++; console.log(`  ✅ ${k} ${name}`); }
  else { failed++; tally[k].f++; console.log(`  ❌ ${k} ${name}` + (info !== undefined ? '  →  ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); }
}
function lib(name){
  for(const d of [process.env.MR_LIBS, ROOT].filter(Boolean)){
    try{ return require(require.resolve(name, { paths: [d] })); }catch(e){ /* next */ }
  }
  return null;
}
const FIREBASE_STUB = `window.firebase = { initializeApp: function(){ return {}; }, auth: function(){ return { currentUser: null,
  onAuthStateChanged: function(cb){ setTimeout(function(){ cb(null); }, 0); return function(){}; }, signOut: function(){ return Promise.resolve(); } }; } };`;

(async () => {
  if(!process.env.PANEL){
    const { spawnSync } = require('child_process');
    let bad = 0;
    for(const p of ['cricket-panel3', 'cricket-panel']){
      const r = spawnSync(process.execPath, [__filename], { stdio: 'inherit', env: Object.assign({}, process.env, { PANEL: p }) });
      if(r.status !== 0) bad++;
    }
    console.log(bad ? `\n❌ ${bad} panel(s) failed` : '\n✅ both panels passed');
    process.exit(bad ? 1 : 0);
  }
  const panel = process.env.PANEL;
  console.log(`\n######## ${panel} — the delivery analysis, scenario by scenario ########`);
  const R = await rig({ overs: 30, next: true, panel, proxy: true });
  const { L, mem } = R;
  await L.setViewportSize({ width: 1440, height: 900 });

  /* ---------- what the page shows ---------- */
  const st = () => L.evaluate(() => {
    const log = state.ballLog || [], last = log[log.length - 1] || {};
    const ws = typeof danWsRef !== 'undefined' ? danWsRef : null;
    const pr = document.getElementById('pmap-prof');
    return {
      ws: !!(ws && ws.isOpen()), wsId: ws && ws.isOpen() ? ws.openId() : null,
      wheel: document.getElementById('ww-overlay').classList.contains('show'),
      setup: !!(pr && pr.classList.contains('show')),
      who: pr && pr.classList.contains('show') ? (document.getElementById('pmap-prof-title') || {}).textContent : null,
      newover: !!document.querySelector('#newover-modal-overlay.show'),
      n: log.length, id: last.deliveryId || null, shot: last.shot || null, an: last.analysis || null, due: !!last.analysisDue,
      runs: state.score.runs, wkts: state.score.wickets, balls: state.score.balls,
      striker: state.striker && state.striker.name, bowler: state.bowler && state.bowler.name,
      online: !!(socket && socket.connected)
    };
  });
  const ball = (id) => L.evaluate((id) => {
    const e = (state.ballLog || []).find(b => b.deliveryId === id);
    return e ? { an: e.analysis || null, pitch: e.pitch || null, shot: e.shot || null, due: !!e.analysisDue,
      status: DeliveryAnalysis.statusOf(e), dir: DeliveryAnalysis.directionOf(e), striker: e.striker, bowler: e.bowler, type: e.ballType } : null;
  }, id);
  const an = async (id) => ((await ball(id)) || {}).an || {};
  const serverBall = (id) => mem.collection('balls').findOne({ ballUid: id });
  const serverCopies = async (id) => (await mem.collection('balls').find({ ballUid: id }).toArray()).length;
  const serverBowling = async (id) => { const d = await mem.collection('players').findOne({ playerId: id }); return d ? (d.bowling || null) : undefined; };
  const wsOpen = () => until(async () => (await st()).ws, 4000, 30);
  const wsShut = () => until(async () => !(await st()).ws, 3000, 30);
  const setupOpen = () => until(async () => (await st()).setup, 6000, 40);
  const setupShut = () => until(async () => !(await st()).setup, 3000, 40);
  const noSetup = async (ms) => { const end = Date.now() + (ms || 1500); while(Date.now() < end){ if((await st()).setup) return false; await sleep(100); } return true; };
  const C = async (sel) => { await L.click('#dan-overlay ' + sel); await sleep(140); };
  const has = (sel) => L.evaluate((sel) => !!document.querySelector('#dan-overlay ' + sel), sel);
  const idle = (id) => L.evaluate((id) => document.getElementById(id).classList.contains('dan-idle'), id);
  const text = (sel) => L.evaluate((sel) => { const e = document.querySelector(sel); return e ? e.textContent.replace(/\s+/g, ' ').trim() : ''; }, sel);
  const firstGroup = () => L.evaluate(() => { const g = document.querySelector('#dan-var .dan-g[data-g]'); return g && g.getAttribute('data-g'); });
  const profMarked = (ids) => L.evaluate((ids) => ids.every(t => { const c = document.querySelector(`#dan-overlay [data-tag="${t}"]`); return c && c.classList.contains('dan-prof'); }), ids);
  const pending = () => L.evaluate(() => danWs().pending().map(e => e.deliveryId));
  // as the panel's own buttons score a ball: the ball, then (at an over's end) who bowls next
  const score = (k, meta) => L.evaluate(([k, meta]) => { recordBall(k, meta || undefined); maybePromptNewBowler(); }, [k, meta || null]);
  const done = async () => { await L.keyboard.press('Enter'); return wsShut(); };
  const quickIsOpen = () => L.evaluate(() => !!(typeof pmapUIRef !== 'undefined' && pmapUIRef && pmapUIRef.quickOpen && pmapUIRef.quickOpen()));
  // after a ball: the quick pitch popup (as it always was), never the workspace — Esc skips it
  const afterBall = async () => {
    const q = await until(quickIsOpen, 3000, 30), w = (await st()).ws;
    await L.keyboard.press('Escape');
    return !!(q && !w && await until(async () => !(await quickIsOpen()), 3000, 30));
  };
  // the last ball's workspace, by hand: the card's Analyse (the ball itself when a window covers the card)
  const openLast = async () => {
    const id = (await st()).id;
    if(await L.evaluate(() => !!document.querySelector('#newover-modal-overlay.show, .wicket-modal-overlay.show'))){
      await L.evaluate((id) => danWs().open(id, { mode: 'edit' }), id);
    } else {
      await until(() => L.evaluate((id) => { const b = document.querySelector('#card-analysis [data-dan-open]'); return !!b && b.getAttribute('data-dan-open') === id; }, id), 3000, 30);
      await L.evaluate(() => document.getElementById('card-analysis').scrollIntoView({ block: 'center' }));
      await L.click('#card-analysis [data-dan-open]');
    }
    return !!(await wsOpen()) && (await st()).wsId === id;
  };
  const analyseLast = async () => (await afterBall()) && (await openLast());
  const skip = async () => { await L.keyboard.press('Escape'); return wsShut(); };
  const setWheel = (on) => L.evaluate((on) => {
    const c = document.getElementById('ms-wagon');
    if(c){ c.checked = on; c.dispatchEvent(new Event('change', { bubbles: true })); } else { state.wagonWheelOn = on; pushState(true); }
  }, on);
  // the panel's own Set Bowler: a new over's bowler at an over's end, else from the next ball
  const setBowler = (name, id) => L.evaluate(([name, id]) => {
    const mode = state.score.balls % 6 ? { mode: 'replace' } : {};
    applyBowlerChange(name, id, mode); renderPanel();
  }, [name, id]);
  const newBatter = (name, id) => L.evaluate(([name, id]) => {
    document.querySelectorAll('.wicket-modal-overlay.show').forEach(m => m.classList.remove('show'));
    sendInNewBatsman(name, id); renderPanel();
  }, [name, id]);
  // a few answers in one go
  const answer = async (o) => {
    if(o.side) await C(`[data-side="${o.side}"]`);
    for(const t of o.tags || []) await C(`[data-tag="${t}"]`);
    if(o.len) await C(`#dan-pitch-q [data-len="${o.len}"]`);
    if(o.line) await C(`#dan-pitch-q [data-line="${o.line}"]`);
    if(o.resp) await C(`[data-resp="${o.resp}"]`);
    if(o.shot){
      await L.fill('#dan-shotq', o.q || o.shot); await sleep(150); await C(`[data-shot="${o.shot}"]`);
      await L.fill('#dan-shotq', ''); await L.evaluate(() => document.activeElement && document.activeElement.blur()); await sleep(100);
    }
  };
  const settled = () => until(() => L.evaluate(() => { const sh = document.querySelector('#dan-overlay .dan-ws'); return sh && !sh.getAnimations({ subtree: true }).some(a => a.playState === 'running'); }), 3000, 30);
  // a tap on the workspace's ground at a right-hander's angle (degrees from
  // behind the stumps) and a share of the way to the rope, for that batter
  const tapGround = async (deg, share, hand) => {
    const p = await L.evaluate(([deg, share, hand]) => {
      const svg = document.querySelector('#dan-ground svg');
      svg.scrollIntoView({ block: 'center' });
      const r = svg.getBoundingClientRect(), s = Math.min(r.width, r.height) / 224;
      const [x, y] = DeliveryAnalysis.pointAt(deg, share, hand);
      return [r.left + r.width / 2 + x * 100 * s, r.top + r.height / 2 + y * 100 * s];
    }, [deg, share, hand || 'R']);
    await L.mouse.click(p[0], p[1]); await sleep(220);
  };
  // where a spot on the pitch (metres across from the middle stump, metres from the stumps) is on the screen
  const pitchXY = (x, y) => L.evaluate(([x, y]) => {
    const svg = document.querySelector('#dan-pitch svg'), r = svg.getBoundingClientRect(), vb = PitchMap.viewBox('batting', true);
    const s = Math.min(r.width / vb.w, r.height / vb.h), ox = r.left + (r.width - vb.w * s) / 2, oy = r.top + (r.height - vb.h * s) / 2;
    const [u, v] = PitchMap.toView(x, y);
    return [ox + (u - vb.x) * s, oy + (v - vb.y) * s];
  }, [x, y]);
  const tapPitch = async (x, y) => {
    await settled();
    await L.evaluate(() => document.querySelector('#dan-pitch svg').scrollIntoView({ block: 'center' }));
    const p = await pitchXY(x, y);
    await L.mouse.click(p[0], p[1]); await sleep(220);
  };
  // the ball's marker on the workspace's pitch: how far it is from where its spot says
  const markerOff = async (id) => {
    await settled(); await sleep(250);
    const b = await ball(id);
    const want = await pitchXY(b.pitch.x, b.pitch.y);
    const got = await L.evaluate((id) => {
      const g = [...document.querySelectorAll('#dan-pitch svg g.pmap-m')].filter(m => m.getAttribute('data-id') === id && !m.classList.contains('pmap-gone'));
      if(g.length !== 1) return { n: g.length };
      const r = g[0].querySelector('.pmap-m-dot').getBoundingClientRect();
      return { n: 1, x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, id);
    return got.n === 1 ? { n: 1, off: Math.hypot(got.x - want[0], got.y - want[1]) } : got;
  };
  const summary = (filter) => L.evaluate((filter) => {
    const s = DeliveryAnalysis.summarise((state.ballLog || []).filter(e => !filter || e.bowlerId === filter));
    const pick = (o) => { const r = {}; Object.keys(o || {}).forEach(k => { r[k] = { n: o[k].n, bat: o[k].bat, fours: o[k].fours, sixes: o[k].sixes, wickets: o[k].wickets, outs: o[k].outs }; }); return r; };
    return { total: s.total, analysed: s.analysed, complete: s.complete, recorded: s.recorded, misses: s.misses, leaves: s.leaves, contacts: s.contacts, playedAt: s.playedAt,
      missPct: s.missPct, contactPct: s.contactPct, tags: pick(s.tags), shots: pick(s.shots), regions: pick(s.regions), all: pick({ all: s.all }).all, dirKnown: s.dirKnown };
  }, filter || null);

  let expRuns = 0, expWkts = 0, s, b;
  const exp = { Lalit: { runs: 0, wkts: 0, balls: 0 }, Nikhil: { runs: 0, wkts: 0, balls: 0 } };
  const bowled = (who, runs, legal, wkt) => { exp[who].runs += runs; exp[who].balls += legal ? 1 : 0; exp[who].wkts += wkt ? 1 : 0; };

  // a bowler the page brings back on load is never asked about: start the clock as a person meets it
  await L.evaluate(() => { pmapLoadedAt = 0; state.matchLeague = 'Monsoon Cup'; saveLocal(); });

  /* ================= over 1 — Lalit ================= */
  console.log('\n— both off (0.1)');
  await setWheel(false);
  await score('1'); expRuns += 1; bowled('Lalit', 1, true);
  await sleep(700);
  s = await st();
  const id01 = s.id;
  ok(21, 'a ball: no wagon wheel, no workspace, no bowler setup', !s.wheel && !s.ws && !s.setup, s);
  ok(21, '…nothing put on the list to analyse', !s.due, s);
  ok(21, '…the ball scored as ever', s.runs === expRuns && s.n === 1, s);

  console.log('\n— wagon wheel on, analysis off (0.2)');
  await setWheel(true); await sleep(200);
  await score('2'); expRuns += 2; bowled('Lalit', 2, true);
  ok(18, 'the wagon wheel opens for the shot', await until(async () => (await st()).wheel, 3000, 30));
  await L.evaluate(() => { const svg = document.getElementById('ww-svg'); const r = svg.getBoundingClientRect(); svg.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + r.width * 0.3, clientY: r.top + r.height * 0.35 })); });
  await until(async () => !(await st()).wheel, 3000, 30);
  await sleep(900);
  s = await st();
  const id02 = s.id;
  ok(18, '…its spot saved on the ball', !!(s.shot && s.shot.zone), s.shot);
  ok(18, 'no analysis workspace and no bowler setup', !s.ws && !s.setup, s);
  ok(18, '…the ball not put on the list to analyse', !s.due, s);
  ok(18, 'the server has the wheel\'s spot', await until(async () => { const d = await serverBall(id02); return d && d.shot && d.shot.zone; }, 6000, 100));
  await setWheel(false); await sleep(150);

  console.log('\n— the switch on: a new bowler\'s setup');
  await L.evaluate(() => pmapSetOn(true));
  ok(1, 'the setup opens by itself for the bowler on', await setupOpen() && (await st()).who === 'Lalit');
  ok(1, '…as a new bowler, asked once', /New bowler/.test(await text('#pmap-prof-kick')) && /once/.test(await text('#pmap-prof-kick')), await text('#pmap-prof-kick'));
  await L.click('#pmap-prof [data-arm="R"]');
  const types = await L.evaluate(() => [...document.querySelectorAll('#pmap-prof [data-type]')].map(x => x.getAttribute('data-type')));
  ok(1, 'the bowling types as they always were: Fast, Fast medium, Medium fast, Medium, Off spin, Leg spin, the left-arm spin types, Other', JSON.stringify(types) === JSON.stringify(['fast', 'fastmed', 'medfast', 'medium', 'offspin', 'legspin', 'lao', 'lawrist', 'other']), types);
  await L.click('#pmap-prof [data-type="fastmed"]');
  for(const v of ['inswing', 'outswing', 'slower']) await L.click(`#pmap-prof [data-var="${v}"]`);
  await L.click('#pmap-prof [data-pmap-save]');
  ok(1, 'Save closes it', await setupShut());
  ok(1, '…the profile is on the player on the server: arm, type, variations', await until(async () => { const v = await serverBowling('b1'); return v && v.arm === 'R' && v.type === 'fastmed' && (v.variations || []).join() === 'inswing,outswing,slower'; }, 6000, 100), await serverBowling('b1'));
  const pend0 = await pending();
  ok(28, 'the balls scored before the switch are not waiting for analysis', !pend0.includes(id01) && !pend0.includes(id02), pend0);
  ok(28, '…nor counted as analysed', (await ball(id01)).status.state === 'none' && (await ball(id02)).status.state === 'none');

  console.log('\n— 0.3: the profile, the side, the variations, the pitch, missed');
  await score('0'); bowled('Lalit', 0, true);
  ok(2, 'a saved bowler: no setup; after the ball the quick pitch popup, never the workspace', await afterBall() && !(await st()).setup);
  ok(2, '…and nothing put on a list to analyse', !(await st()).due && !(await pending()).length, await pending());
  ok(2, 'the card\'s Analyse: the ball\'s workspace', await openLast());
  const id03 = (await st()).id;
  const bowlTxt = await text('#dan-bowl');
  ok(2, '…it shows the saved type and variations', /Fast medium/i.test(bowlTxt) && /Inswing/.test(bowlTxt) && /Outswing/.test(bowlTxt), bowlTxt);
  ok(4, 'the side is never guessed (nor from the bowling arm): none picked', !(await has('[data-side].on')));
  ok(4, '…and the workspace says it is needed', /over \/ around/i.test(await text('#dan-pill')), await text('#dan-pill'));
  await C('[data-side="around"]');
  ok(4, 'one tap saves it on the ball: around', (await an(id03)).side === 'around');
  await C('[data-side="over"]');
  ok(4, '…corrected: over', (await an(id03)).side === 'over');
  ok(4, '…the server has it, by the ball\'s id', await until(async () => { const d = await serverBall(id03); return d && d.analysis && d.analysis.side === 'over'; }, 6000, 100));
  ok(5, 'a pace bowler: swing, seam and pace first', /swing, seam, pace/.test(await text('#dan-var-h')) && await firstGroup() === 'swing' && !(await has('[data-g="spin"]')), await text('#dan-var-h'));
  ok(5, '…his own variations marked from the profile', await profMarked(['inswing', 'outswing', 'slower']));
  await answer({ tags: ['slower', 'outswing'] });
  let a = await an(id03);
  ok(5, 'two variations on one ball: outswing and the slower ball', a.swing === 'outswing' && a.pace === 'slower', a);
  await C('[data-dan-ownvar]');
  await L.fill('#dan-vartext', 'wobble seam'); await L.keyboard.press('Enter'); await sleep(200);
  a = await an(id03);
  ok(5, '…and one in the scorer\'s own words', a.varText === 'wobble seam' && a.swing === 'outswing', a);
  await C('[data-tag="inswing"]');
  a = await an(id03);
  ok(7, 'inswing replaces outswing (one a group); the slower ball stays', a.swing === 'inswing' && a.pace === 'slower', a);
  // (a right-hander's off side is on the left of the drawing: x < 0)
  await tapPitch(-0.12, 7);
  b = await ball(id03);
  ok(8, 'a tap on the pitch: the spot saved on the ball — off stump, good length', b.pitch && b.pitch.line === 'off' && b.pitch.length === 'good', b.pitch);
  const first = b.pitch;
  await tapPitch(0.35, 3.2);
  b = await ball(id03);
  ok(8, '…a second tap moves it: outside leg, full', b.pitch && b.pitch.line === 'outleg' && b.pitch.length === 'full' && b.pitch.x !== first.x, b.pitch);
  let mk = await markerOff(id03);
  ok(8, '…one marker for the ball, where the spot is', mk.n === 1 && mk.off < 3, mk);
  ok(8, 'the server has the moved spot', await until(async () => { const d = await serverBall(id03); return d && d.pitch && d.pitch.line === 'outleg'; }, 6000, 100));
  await C('[data-dan-pclear]');
  ok(8, 'Clear takes it off', !(await ball(id03)).pitch);
  await tapPitch(-0.12, 7);
  ok(8, '…and a tap puts it back', ((await ball(id03)).pitch || {}).line === 'off');
  const spot = JSON.stringify((await ball(id03)).pitch);
  await L.setViewportSize({ width: 1180, height: 760 }); await sleep(400);
  mk = await markerOff(id03);
  ok(8, 'the window resized: the marker is still on its spot', mk.n === 1 && mk.off < 3, mk);
  await L.setViewportSize({ width: 1440, height: 900 }); await sleep(400);
  mk = await markerOff(id03);
  ok(8, '…and back', mk.n === 1 && mk.off < 3, mk);
  ok(8, '…the spot itself never changed by a resize', JSON.stringify((await ball(id03)).pitch) === spot, { before: spot, after: (await ball(id03)).pitch });
  await C('[data-resp="beaten"]');
  ok(9, 'missed / beaten: no shot and no direction asked', await idle('dan-s-shot') && await idle('dan-s-dir'));
  ok(9, '…the ball complete', (await ball(id03)).status.state === 'complete', (await ball(id03)).status);
  ok(9, 'Done closes it', await done());

  console.log('\n— 0.4: the side suggested, changed for one ball; left alone');
  await score('0'); bowled('Lalit', 0, true);
  await analyseLast();
  const id04 = (await st()).id;
  ok(4, 'the next ball starts on the bowler\'s side — suggested, not saved until confirmed', /suggested/i.test(await text('#dan-bowl')) && await has('[data-side="over"].on') && !(await ball(id04)).an, await text('#dan-bowl'));
  await C('[data-side="around"]');
  ok(4, 'changed for this ball: around', (await an(id04)).side === 'around');
  ok(4, '…the ball before keeps its own side', (await an(id03)).side === 'over');
  await answer({ tags: ['outswing'], len: 'good', line: 'off', resp: 'left' });
  ok(10, 'left alone: no shot and no direction asked', await idle('dan-s-shot') && await idle('dan-s-dir'));
  ok(10, '…the ball complete', (await ball(id04)).status.state === 'complete', (await ball(id04)).status);
  await done();

  console.log('\n— 0.5: defended');
  await score('1'); expRuns += 1; bowled('Lalit', 1, true);
  await analyseLast();
  const id05 = (await st()).id;
  ok(4, 'the next ball starts on the latest side: around', await has('[data-side="around"].on'));
  await answer({ side: 'over', tags: ['seamin'], len: 'full', line: 'middle', resp: 'defended' });
  ok(11, 'defended: the defensive shots offered', await text('#dan-shot-t') === 'Defensive shot'
    && JSON.stringify(await L.evaluate(() => [...document.querySelectorAll('#dan-shot [data-shot]')].map(x => x.getAttribute('data-shot')))) === JSON.stringify(['fwddef', 'backdef', 'deadbat', 'defother']));
  await C('[data-shot="fwddef"]');
  b = await ball(id05);
  ok(11, '…forward defence; the ball complete without a direction (optional)', b.an.shot === 'fwddef' && b.status.state === 'complete' && !b.dir, b);
  ok(11, '…a direction can still be given', !(await idle('dan-s-dir')));
  await tapGround(205, 0.3, 'R');
  ok(11, '…given: mid off', ((await an(id05)).dir || {}).region === 'midoff', (await an(id05)).dir);
  await done();

  console.log('\n— 0.6: edged; the over ends');
  await score('0'); bowled('Lalit', 0, true);
  await analyseLast();
  const id06 = (await st()).id;
  ok(4, 'the other batter on strike: still the bowler\'s latest side, suggested', (await ball(id06)).striker === 'Arav' && await has('[data-side="over"].on'), (await ball(id06)).striker);
  await answer({ side: 'over', tags: ['outswing'], len: 'good', line: 'off', resp: 'edged' });
  ok(12, 'edged: the edge asked, and the direction open', await has('[data-edge="outside"]') && !(await idle('dan-s-dir')));
  await C('[data-edge="outside"]');
  b = await ball(id06);
  ok(12, '…outside edge; complete without a direction (optional)', b.an.edge === 'outside' && b.status.state === 'complete' && !b.dir, b);
  await tapGround(328, 0.8, 'R');
  ok(12, '…where it went: third man', ((await an(id06)).dir || {}).region === 'thirdman', (await an(id06)).dir);
  await done();
  ok(null, 'the over is over: who bowls next is asked, as ever', (await st()).newover);
  let sum = await summary('b1');
  ok(9, 'missed: 1 of the 3 balls played at (33%)', sum.misses === 1 && sum.playedAt === 3 && sum.missPct === 33, sum);
  ok(10, 'a ball left alone is not a miss, nor played at', sum.leaves === 1 && sum.contacts === 2, sum);
  ok(7, 'counted as tagged: inswing 1, outswing 2', sum.tags.inswing.n === 1 && sum.tags.outswing.n === 2, sum.tags);
  await L.evaluate(() => closeNewOverModal());

  /* ================= over 2 — Nikhil ================= */
  console.log('\n— a spinner\'s setup');
  await setBowler('Nikhil', 'b3');
  ok(1, 'a second new bowler: the setup again', await setupOpen() && (await st()).who === 'Nikhil');
  await L.click('#pmap-prof [data-arm="R"]');
  await L.click('#pmap-prof [data-type="offspin"]');
  for(const v of ['doosra', 'armball']) await L.click(`#pmap-prof [data-var="${v}"]`);
  await L.click('#pmap-prof [data-pmap-save]');
  await setupShut();
  ok(1, '…a right-arm off spinner, on the server', await until(async () => { const v = await serverBowling('b3'); return v && v.type === 'offspin' && (v.variations || []).join() === 'doosra,armball'; }, 6000, 100), await serverBowling('b3'));

  console.log('\n— 1.1: spin variations; a shot needs its direction');
  await score('0'); bowled('Nikhil', 0, true);
  await analyseLast();
  const id11 = (await st()).id;
  ok(6, 'a spinner: the spin variations first, the pace groups out of the way', /spin first/.test(await text('#dan-var-h')) && await firstGroup() === 'spin' && !(await has('[data-g="swing"]')), await text('#dan-var-h'));
  ok(6, '…his own marked: doosra and arm ball', await profMarked(['doosra', 'armball']));
  ok(4, 'a new bowler\'s first ball: no side picked', !(await has('[data-side].on')));
  await answer({ tags: ['armball', 'doosra'] });
  ok(6, 'one spin variation a ball: the doosra replaces the arm ball', (await an(id11)).spin === 'doosra', await an(id11));
  await C('[data-dan-more]');
  ok(6, '…swing, seam and pace one tap away', await has('[data-g="swing"]') && await has('[data-g="pace"]'));
  await answer({ side: 'around', len: 'good', line: 'middle', resp: 'controlled', shot: 'sweep' });
  b = await ball(id11);
  ok(13, 'a stroke: its shot saved, the direction still asked', b.an.shot === 'sweep' && b.status.state === 'partial' && b.status.missing.includes('direction'), b.status);
  await tapGround(22, 0.8, 'R');
  b = await ball(id11);
  ok(13, '…the direction given: fine leg — complete', b.an.dir && b.an.dir.region === 'fineleg' && b.status.state === 'complete', b);
  await done();

  console.log('\n— 1.2: a right-hander\'s pull for four');
  await score('4'); expRuns += 4; bowled('Nikhil', 4, true);
  await analyseLast();
  const id12 = (await st()).id;
  ok(15, 'a four: no direction until one is marked (never worked out from the runs)', !(await ball(id12)).dir);
  ok(19, 'wagon wheel off: no wheel, the workspace\'s own ground', !(await st()).wheel && await has('#dan-ground svg'));
  await answer({ side: 'around', tags: ['offbreak'], len: 'short', line: 'middle', resp: 'aggressive', shot: 'pull' });
  await tapGround(120, 0.92, 'R');
  b = await ball(id12);
  ok(17, 'a right-hander: midwicket is on the leg side (x > 0)', b.an.dir && b.an.dir.hand === 'R' && b.an.dir.region === 'midwicket' && b.an.dir.x > 0, b.an.dir);
  ok(19, '…the direction kept on the analysis, no wagon wheel spot', !b.shot && b.dir && b.dir.src === 'an', b);
  await done();

  console.log('\n— 1.3: where it went — marked, own words, corrected');
  await score('2'); expRuns += 2; bowled('Nikhil', 2, true);
  await analyseLast();
  const id13 = (await st()).id;
  await answer({ side: 'around', tags: ['offbreak'], len: 'full', line: 'off', resp: 'controlled', shot: 'coverdrive', q: 'cover' });
  const pitchBefore = JSON.stringify((await ball(id13)).pitch);
  await tapGround(255, 0.8, 'R');
  b = await ball(id13);
  ok(15, 'a tap on the ground: deep cover', b.an.dir && b.an.dir.region === 'cover' && b.an.dir.depth === 'deep', b.an.dir);
  ok(15, '…the ground is not the pitch: where it pitched is unchanged', JSON.stringify(b.pitch) === pitchBefore, { before: pitchBefore, after: b.pitch });
  await C('[data-dan-dother]');
  await L.fill('#dan-dirtext', 'over the bowler'); await L.keyboard.press('Enter'); await sleep(200);
  b = await ball(id13);
  ok(15, 'Other — in the scorer\'s own words', b.an.dir && b.an.dir.region === 'other' && b.an.dir.text === 'over the bowler', b.an.dir);
  await tapGround(255, 0.8, 'R');
  ok(15, '…corrected with a tap: deep cover again', ((await an(id13)).dir || {}).region === 'cover');
  ok(15, 'the server has the direction', await until(async () => { const d = await serverBall(id13); return d && d.analysis && d.analysis.dir && d.analysis.dir.region === 'cover'; }, 6000, 100));
  await done();

  console.log('\n— a no-ball, then a wide');
  await score('Nb', { runsOffBat: 1 }); expRuns += 2; bowled('Nikhil', 2, false);
  await analyseLast();
  const idNb = (await st()).id;
  ok(22, 'a no-ball: the spot is optional', /no-ball/i.test(await text('#dan-pitch-h')), await text('#dan-pitch-h'));
  await answer({ side: 'around', tags: ['offbreak'], resp: 'defended', shot: 'backdef', q: 'back foot' });
  b = await ball(idNb);
  ok(22, '…side, variation and what the batter did: complete, no spot asked', b.status.state === 'complete' && !b.pitch, b.status);
  ok(15, '…its run off the bat gives it no direction', !b.dir, b.dir);
  await done();
  await score('Wd'); expRuns += 1; bowled('Nikhil', 1, false);
  await analyseLast();
  const idWd = (await st()).id;
  ok(22, 'a wide: the spot is optional', /wide/i.test(await text('#dan-pitch-h')), await text('#dan-pitch-h'));
  await answer({ side: 'around', tags: ['armball'] });
  b = await ball(idWd);
  ok(22, '…side and a variation: complete, no spot, no batter asked', b.status.state === 'complete' && !b.pitch && !b.an.response, b.status);
  await done();

  console.log('\n— 1.4: a left-hander');
  s = await st();
  ok(16, 'the batters crossed on the no-ball: Arav on strike', s.striker === 'Arav', s.striker);
  await score('4'); expRuns += 4; bowled('Nikhil', 4, true);
  await analyseLast();
  const id14 = (await st()).id;
  await C('[data-h="L"]');
  ok(16, 'the Left-hand button: a left-hander', await L.evaluate(() => batHandOf({ id: 'a1', name: 'Arav' }) === 'L'));
  await answer({ side: 'around', tags: ['doosra'], len: 'short', line: 'outoff', resp: 'aggressive', shot: 'pull' });
  await tapGround(120, 0.92, 'L');
  b = await ball(id14);
  ok(16, '…his midwicket is on his leg side: the other side of the drawing (x < 0)', b.an.dir && b.an.dir.hand === 'L' && b.an.dir.region === 'midwicket' && b.an.dir.x < 0, b.an.dir);
  await done();

  console.log('\n— 1.5: played and missed');
  await score('0'); bowled('Nikhil', 0, true);
  await analyseLast();
  const id15 = (await st()).id;
  ok(16, 'the next ball: still a left-hander', await L.evaluate(() => document.querySelector('#dan-overlay [data-h="L"]').classList.contains('on')));
  await answer({ side: 'around', tags: ['offbreak'], len: 'good', line: 'off', resp: 'playmiss' });
  ok(9, 'played and missed: the shot tried may be given, never a direction', !(await idle('dan-s-shot')) && await idle('dan-s-dir'));
  await answer({ shot: 'coverdrive', q: 'cover' });
  ok(9, '…the cover drive he tried; complete', (await an(id15)).shot === 'coverdrive' && (await ball(id15)).status.state === 'complete');
  await done();

  console.log('\n— 1.6: six; several shots in the over');
  await score('6'); expRuns += 6; bowled('Nikhil', 6, true);
  await analyseLast();
  const id16 = (await st()).id;
  await answer({ side: 'around', tags: ['topspinner'], len: 'full', line: 'middle', resp: 'aggressive', shot: 'lofted', q: 'lofted' });
  await tapGround(150, 0.98, 'L');
  ok(16, 'a six over long on, for the left-hander', ((await an(id16)).dir || {}).region === 'midon', (await an(id16)).dir);
  await done();
  sum = await summary('b3');
  ok(14, 'every shot counted with its own runs: pull 2 for 8, cover drive 2 for 2, sweep 1 for 0, lofted 1 for 6 (a six), back foot defence 1 for 1',
    sum.shots.pull && sum.shots.pull.n === 2 && sum.shots.pull.bat === 8 && sum.shots.pull.fours === 2
    && sum.shots.coverdrive && sum.shots.coverdrive.n === 2 && sum.shots.coverdrive.bat === 2
    && sum.shots.sweep && sum.shots.sweep.n === 1 && sum.shots.sweep.bat === 0
    && sum.shots.lofted && sum.shots.lofted.sixes === 1 && sum.shots.lofted.bat === 6
    && sum.shots.backdef && sum.shots.backdef.n === 1 && sum.shots.backdef.bat === 1, sum.shots);
  ok(14, '…the directions only where marked: 5 of the 8 balls', sum.dirKnown === 5 && sum.regions.midwicket.n === 2 && sum.regions.midwicket.bat === 8, { dirKnown: sum.dirKnown, regions: sum.regions });
  ok(9, 'missed: the played-and-missed counted, a stroke not', sum.misses === 1 && sum.playedAt === 7, sum);
  await L.evaluate(() => closeNewOverModal());

  console.log('\n— the profile in another tournament, on another laptop');
  {
    const ctx = await R.browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.route('**/*', (r) => {
      const u = r.request().url();
      if(u.startsWith('http://127.0.0.1:')) return r.continue();
      if(/gstatic\.com\/firebasejs\/.*firebase-app-compat/.test(u)) return r.fulfill({ status: 200, contentType: 'application/javascript', body: FIREBASE_STUB });
      if(/fonts\.(googleapis|gstatic)\.com/.test(u)) return r.fulfill({ status: 200, contentType: 'text/css', body: '' });
      return r.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
    });
    const P = await ctx.newPage();
    P.on('dialog', d => d.accept());
    P.on('pageerror', e => R.errors.push('laptop 2: ' + e.message));
    await P.goto(`${R.base}/${panel}?uid=${F.USERS.work.uid}`);
    await P.waitForFunction(() => typeof state !== 'undefined' && typeof socket !== 'undefined' && document.getElementById('connect-btn'), null, { timeout: 20000 });
    const ROOM2 = 'RMT' + Math.random().toString(36).slice(2, 6).toUpperCase();
    await P.fill('#match-id', ROOM2);
    await P.click('#connect-btn');
    await P.waitForFunction((r) => socket && socket.connected && String(socket.io.opts.query.uid) === r, ROOM2, { timeout: 15000 });
    await sleep(2200);
    await P.evaluate(() => {
      const lions = ['Arav', 'Bhavin', 'Chirag', 'Dev', 'Eshan', 'Farhan', 'Gaurav', 'Harsh', 'Ishaan', 'Jay', 'Kunal'];
      const tigers = ['Lalit', 'Manav', 'Nikhil', 'Om', 'Pranav', 'Qadir', 'Rohan', 'Sahil', 'Tanmay', 'Uday', 'Varun'];
      state.teamA.name = 'Lions XI'; state.teamA.short = 'LIO'; state.teamB.name = 'Tigers XI'; state.teamB.short = 'TIG';
      state.teamA.players = lions.map((n, i) => ({ id: 'a' + (i + 1), name: n, isXI: true }));
      state.teamB.players = tigers.map((n, i) => ({ id: 'b' + (i + 1), name: n, isXI: true }));
      state.format = 'Custom'; state.customOvers = 20; state.oversPerInnings = 20; state.battingTeam = 'A';
      state.matchLeague = 'Winter Shield';
      state.striker = { name: 'Arav', id: 'a1', runs: 0, balls: 0, fours: 0, sixes: 0 };
      state.nonStriker = { name: 'Bhavin', id: 'a2', runs: 0, balls: 0, fours: 0, sixes: 0 };
      state.bowler = { name: 'Nikhil', id: 'b3', overs: 0, balls: 0, maidens: 0, runs: 0, wickets: 0, runsThisOver: 0, wicketsThisOver: 0 };
      saveLocal(); renderPanel(); pushState(true);
    });
    const fresh = await P.evaluate(() => [localStorage.getItem('cricket-bowler-profiles'), currentMatchTournament(), (state.ballLog || []).length]);
    ok(3, 'a laptop that never saw the profile, a new match in another tournament', !fresh[0] && fresh[1] === 'Winter Shield' && fresh[2] === 0, fresh);
    await P.evaluate(() => { pmapLoadedAt = 0; pmapSetOn(true); });
    const card = await until(() => P.evaluate(() => { const c = document.getElementById('card-pitch'); const t = c ? c.textContent.replace(/\s+/g, ' ') : ''; return /Profile saved/.test(t) ? t : null; }), 8000, 100);
    ok(3, 'the bowler\'s profile comes from the player, by his id: off spin, saved', !!card && /Off spin/.test(card), card);
    const asked = await (async () => { const end = Date.now() + 2000; while(Date.now() < end){ if(await P.evaluate(() => { const o = document.getElementById('pmap-prof'); return !!(o && o.classList.contains('show')); })) return true; await sleep(100); } return false; })();
    ok(3, '…never asked again', !asked);
    await P.evaluate(() => recordBall('0'));
    ok(3, '…his first ball there: the quick pitch popup', !!(await until(() => P.evaluate(() => !!(typeof pmapUIRef !== 'undefined' && pmapUIRef && pmapUIRef.quickOpen())), 4000, 40)));
    await P.keyboard.press('Escape');
    await P.evaluate(() => { const log = state.ballLog || []; danWs().open(log[log.length - 1].deliveryId, { mode: 'edit' }); });
    const ws2 = await until(() => P.evaluate(() => typeof danWsRef !== 'undefined' && danWsRef && danWsRef.isOpen()), 4000, 40);
    const marked = ws2 && await P.evaluate(() => /spin first/.test(document.getElementById('dan-var-h').textContent)
      && ['doosra', 'armball'].every(t => { const c = document.querySelector(`#dan-overlay [data-tag="${t}"]`); return c && c.classList.contains('dan-prof'); }));
    ok(3, '…its workspace: the spin variations first, his own marked', !!marked);
    await ctx.close();
  }

  /* ================= over 3 — Lalit ================= */
  console.log('\n— 2.1: both on — the wheel\'s spot is the direction');
  await setBowler('Lalit', 'b1');
  ok(2, 'a saved bowler back on: not asked again', await noSetup(1500));
  await setWheel(true); await sleep(200);
  await score('4'); expRuns += 4; bowled('Lalit', 4, true);
  await until(async () => (await st()).wheel, 3000, 30);
  s = await st();
  const id21 = s.id;
  ok(20, 'the wagon wheel first', s.wheel && !s.ws, s);
  await L.evaluate(() => { const svg = document.getElementById('ww-svg'); const r = svg.getBoundingClientRect(); svg.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + r.width * 0.25, clientY: r.top + r.height * 0.55 })); });
  ok(20, '…the shot placed: then the quick pitch popup, never the workspace', await afterBall());
  ok(20, 'the workspace opened by hand on the same ball', await openLast() && (await st()).wsId === id21);
  ok(20, '…showing the wheel\'s spot', /wagon wheel/i.test(await text('#dan-dir-read')), await text('#dan-dir-read'));
  await answer({ side: 'over', tags: ['outswing'], len: 'full', line: 'off', resp: 'controlled', shot: 'ondrive', q: 'on drive' });
  b = await ball(id21);
  ok(20, 'one direction, the wheel\'s: nothing copied onto the analysis', !b.an.dir && b.dir && b.dir.src === 'ww' && b.status.state === 'complete', b);
  const wheelBefore = JSON.stringify(b.shot);
  await tapGround(150, 0.5, 'R');
  b = await ball(id21);
  ok(20, 'a tap on the ground moves the wheel\'s own spot (still one record)', JSON.stringify(b.shot) !== wheelBefore && !b.an.dir && b.dir.region === 'midon', { shot: b.shot, dir: b.dir });
  ok(20, 'the server has the moved spot', await until(async () => { const d = await serverBall(id21); return d && d.shot && JSON.stringify(d.shot) !== wheelBefore; }, 6000, 100));
  await done();
  await setWheel(false); await sleep(150);

  console.log('\n— 2.2: bowled; 2.3: a run out');
  await score('W', { dismissalType: 'Bowled' }); expWkts += 1; bowled('Lalit', 0, true, true);
  ok(23, 'a wicket: its quick pitch popup too, never the workspace', await afterBall());
  const id22 = (await st()).id;
  await newBatter('Chirag', 'a3');
  ok(23, '…its workspace by hand', await openLast() && (await st()).wsId === id22);
  await answer({ side: 'over', tags: ['inswing'], len: 'full', line: 'middle', resp: 'beaten' });
  ok(23, '…answered like any ball: complete', (await ball(id22)).status.state === 'complete', (await ball(id22)).status);
  await done();
  await score('W', { dismissalType: 'Run Out', runsCompleted: 0, runOutWho: 'nonStriker', dismissedPlayerId: 'a1', dismissedPlayerName: 'Arav' });
  expWkts += 1; bowled('Lalit', 0, true, false);
  ok(23, 'a run out: its quick pitch popup too, never the workspace', await afterBall());
  const id23 = (await st()).id;
  await newBatter('Dev', 'a4');
  ok(23, '…its workspace by hand', await openLast() && (await st()).wsId === id23);
  await answer({ side: 'over', tags: ['outswing'], len: 'good', line: 'off', resp: 'defended', shot: 'fwddef', q: 'forward' });
  ok(23, '…answered: complete', (await ball(id23)).status.state === 'complete', (await ball(id23)).status);
  await done();
  const wk = await L.evaluate(([a, b]) => { const log = state.ballLog || []; const s = DeliveryAnalysis.summarise(log.filter(e => e.deliveryId === a || e.deliveryId === b)); return { wickets: s.all.wickets, outs: s.all.outs }; }, [id22, id23]);
  ok(23, 'the bowler\'s wickets: the bowled, not the run out; both are outs', wk.wickets === 1 && wk.outs === 2, wk);
  s = await st();
  ok(23, 'the score: 2 wickets', s.wkts === 2, s);

  console.log('\n— 2.4: corrections, an undo, the ball scored again');
  await L.evaluate((id) => danWs().open(id, { mode: 'edit' }), id03);
  ok(24, 'an earlier ball opens to be corrected', await wsOpen() && (await st()).wsId === id03);
  await C('[data-resp="playmiss"]');
  await C('[data-side="around"]');
  a = await an(id03);
  ok(24, '…what the batter did and the side corrected; the rest kept', a.response === 'playmiss' && a.side === 'around' && a.swing === 'inswing' && a.varText === 'wobble seam', a);
  ok(24, '…the server has the correction', await until(async () => { const d = await serverBall(id03); return d && d.analysis && d.analysis.response === 'playmiss' && d.analysis.side === 'around'; }, 6000, 100));
  ok(24, '…on the same ball: one record on the server, not two', await serverCopies(id03) === 1, await serverCopies(id03));
  await skip();
  await score('0');
  await analyseLast();
  const undone = (await st()).id;
  await C('[data-side="around"]');
  ok(24, 'a ball answered, then undone', !!(await ball(undone)).an);
  await L.evaluate(() => document.getElementById('undo-btn').click());
  ok(24, '…the undo closes its workspace', await wsShut());
  ok(24, '…the ball is gone, and not waiting', !(await ball(undone)) && !(await pending()).includes(undone));
  ok(24, '…the server lets it go too', await until(async () => !(await serverBall(undone)), 6000, 100));
  await score('1'); expRuns += 1; bowled('Lalit', 1, true);
  await analyseLast();
  const id24 = (await st()).id;
  ok(24, 'the ball scored again: a new delivery id, nothing of the old answer on it', id24 !== undone && !(await ball(id24)).an, { id24, undone, an: (await ball(id24)).an });
  await skip();
  ok(24, 'Esc: the ball as it was, no answer, on no list (nothing is asked)', !(await pending()).includes(id24) && (await ball(id24)).status.state === 'none');

  console.log('\n— 2.5: a phone-sized screen');
  await L.setViewportSize({ width: 390, height: 844 }); await sleep(300);
  await score('0'); bowled('Lalit', 0, true);
  await analyseLast(); await settled(); await sleep(200);
  const id25 = (await st()).id;
  const sheet = await L.evaluate(() => {
    const sh = document.querySelector('#dan-overlay .dan-ws'), r = sh.getBoundingClientRect();
    const tall = (sel) => [...document.querySelectorAll('#dan-overlay ' + sel)].filter(x => x.getClientRects().length).map(x => Math.round(x.getBoundingClientRect().height));
    return { left: r.left, width: r.width, bottom: r.bottom, vw: innerWidth, vh: innerHeight, over: sh.scrollWidth - sh.clientWidth,
      grab: !!document.querySelector('#dan-overlay .dan-grab') && getComputedStyle(document.querySelector('#dan-overlay .dan-grab')).display !== 'none',
      side: tall('[data-side]'), resp: tall('[data-resp]'), chip: tall('[data-tag]'), done: tall('[data-dan-done]') };
  });
  ok(29, 'a bottom sheet across the screen', Math.abs(sheet.left) <= 1 && Math.abs(sheet.width - sheet.vw) <= 1 && Math.abs(sheet.bottom - sheet.vh) <= 1 && sheet.grab, sheet);
  ok(29, '…nothing wider than the screen', sheet.over <= 1, sheet.over);
  ok(29, '…buttons big enough for a thumb (40 px and more)', [...sheet.side, ...sheet.resp, ...sheet.chip, ...sheet.done].every(h => h >= 40), sheet);
  await answer({ side: 'over', resp: 'left' });
  await L.click('#dan-overlay [data-dan-done]');
  ok(29, '…answered, and Done within reach', await wsShut() && (await an(id25)).response === 'left');
  await L.setViewportSize({ width: 1440, height: 900 }); await sleep(300);

  console.log('\n— a reload');
  const saved = await L.evaluate(() => (state.ballLog || []).filter(e => e.analysis).map(e => [e.deliveryId, JSON.stringify(e.analysis), JSON.stringify(e.pitch || null)]));
  const pendBefore = await pending();
  await sleep(1500);
  await L.reload();
  await L.waitForFunction(() => typeof state !== 'undefined' && (state.ballLog || []).length > 0 && typeof danWs === 'function', null, { timeout: 20000 });
  await sleep(1800);
  const after = await L.evaluate(() => (state.ballLog || []).filter(e => e.analysis).map(e => [e.deliveryId, JSON.stringify(e.analysis), JSON.stringify(e.pitch || null)]));
  ok(25, 'every answer and spot back on its own ball', saved.length >= 14 && JSON.stringify(after) === JSON.stringify(saved), { saved: saved.length, after: after.length });
  ok(25, '…the same balls waiting', JSON.stringify(await pending()) === JSON.stringify(pendBefore), { before: pendBefore, after: await pending() });
  ok(25, '…and the server has each one', !!(await until(async () => {
    for(const [id, x, p] of saved){ const d = await serverBall(id); const w = JSON.parse(x), pw = JSON.parse(p); if(!d || !d.analysis || d.analysis.side !== w.side || d.analysis.response !== w.response || d.analysis.shot !== w.shot || (pw && (!d.pitch || d.pitch.line !== pw.line))) return false; }
    return true;
  }, 8000, 200)));
  ok(2, 'the profiles load with the page: never asked again', await noSetup(1500) && await L.evaluate(() => { const c = document.getElementById('card-pitch'); return /Profile saved/.test(c ? c.textContent : ''); }));

  console.log('\n— 2.6: the line cut mid-over');
  R.lpx.drop(14000); R.lpx.kill();
  ok(30, 'the laptop is offline', await until(async () => !(await st()).online, 6000, 50));
  await score('2'); expRuns += 2; bowled('Lalit', 2, true);
  ok(30, 'scoring never waits: the ball is scored offline, its quick pitch popup follows', await afterBall() && (await st()).runs === expRuns);
  ok(30, '…its workspace opens by hand, offline too', await openLast());
  const id26 = (await st()).id;
  await answer({ side: 'over', tags: ['slower'], len: 'short', line: 'leg', resp: 'controlled', shot: 'pull' });
  await tapGround(80, 0.7, 'R');
  b = await ball(id26);
  ok(30, '…answered offline: complete on the ball', b.status.state === 'complete' && b.an.dir && b.an.dir.region === 'squareleg', b);
  await done();
  const kept = await L.evaluate((id) => ({
    ball: (JSON.parse(localStorage.getItem('cricket-ball-outbox') || '[]') || []).some(x => x.uid === id),
    an: (JSON.parse(localStorage.getItem('cricket-ball-analysis-queue') || '[]') || []).some(x => x.uid === id) || (JSON.parse(localStorage.getItem('cricket-ball-outbox') || '[]') || []).some(x => x.uid === id && x.payload && x.payload.analysis)
  }), id26);
  ok(30, '…kept on this laptop until the server has it (the ball, its answer)', kept.ball && kept.an, kept);
  ok(30, '…the server does not have it yet', !(await serverBall(id26)));
  await L.evaluate(() => closeNewOverModal());
  ok(30, 'the line back: connected again', !!(await until(async () => (await st()).online, 40000, 200)));
  ok(30, '…the ball reaches the server, with its answer and spot', !!(await until(async () => { const d = await serverBall(id26); return d && d.analysis && d.analysis.response === 'controlled' && d.analysis.shot === 'pull' && d.analysis.dir && d.pitch && d.pitch.length === 'short'; }, 20000, 200)), await serverBall(id26));
  ok(30, '…nothing left waiting to be sent', !!(await until(() => L.evaluate(() => (danQueue() ? danQueue().size() : 0) === 0 && !(JSON.parse(localStorage.getItem('cricket-ball-outbox') || '[]') || []).length), 15000, 200)));

  /* ================= the report ================= */
  console.log('\n— the PDF: some balls analysed');
  const jspdf = lib('jspdf');
  const { spyPdf } = require('./pdf-spy');
  const snapNow = () => L.evaluate(() => JSON.parse(JSON.stringify(mrSnapshot())));
  const appendixRows = (r) => { const app = r.parts.find(p => p.title === 'Appendix - ball by ball'); return app ? r.texts.filter(x => x.pg >= app.pg && Math.abs(x.x - 17.4) < 0.01 && x.size === 8.4 && /^\d+\.\d+$/.test(x.t)).length : 0; };
  const anKids = (r) => r.kids.filter(k => / - ball by ball$/.test(k.title)).map(k => k.title).sort();
  const checkReport = (sc, snap, label) => {
    const m = M.buildModel(snap), inn = m.innings[0], A = inn.analysis;
    const withAn = snap.balls.filter(e => (e.innings || 1) === 1 && e.analysis && DA.cleanAnalysis(e.analysis)).length;
    ok(sc, `${label}: the analysis counts what was recorded — ${A.recorded} of ${A.total} balls`, A.total === snap.balls.filter(e => (e.innings || 1) === 1).length && A.recorded === withAn, A);
    const out = { m, A };
    if(!jspdf){ console.log('  ⏭  the PDF itself — jspdf not installed (set MR_LIBS)'); return out; }
    const r = spyPdf(jspdf, M, m, {});
    out.r = r;
    if(process.env.PDF_OUT) require('fs').writeFileSync(path.join(process.env.PDF_OUT, `${panel}-${sc === 26 ? 'every-ball' : 'some-balls'}.pdf`), r.bytes);
    ok(sc, `${label}: a "ball by ball" part for each bowler with answers`, JSON.stringify(anKids(r)) === JSON.stringify(['Lalit - ball by ball', 'Nikhil - ball by ball']), anKids(r));
    ['Lalit', 'Nikhil'].forEach(who => {
      const balls = snap.balls.filter(e => e.bowler === who && (e.innings || 1) === 1);
      const sw = DA.summarise(balls);
      const line = `${sw.analysed} of ${sw.total} balls analysed (${sw.coverage}%)`;
      ok(sc, `${label}: ${who} — "${line}", "${sw.complete} complete · ${sw.analysed - sw.complete} in part"`, r.has(line) && r.has(`${sw.complete} complete  ·  ${sw.analysed - sw.complete} in part`));
    });
    const all = snap.balls.filter(e => (e.innings || 1) === 1).length;
    ok(sc, `${label}: the appendix — every ball of the innings in its own row (${all})`, appendixRows(r) === all, appendixRows(r));
    ok(sc, `${label}: nothing reads NaN, undefined or null`, !r.texts.some(x => /\bNaN\b|undefined|\bnull\b/.test(x.t)), r.texts.filter(x => /\bNaN\b|undefined|\bnull\b/.test(x.t)).map(x => x.t));
    const notes = r.texts.map(x => /\(sample: (\d+) balls?\)$/.exec(x.t)).filter(Boolean).map(x => +x[1]);
    ok(sc, `${label}: every coach's note names its sample, none under 6 balls`, notes.every(n => n >= 6), notes);
    ok(sc, `${label}: a real PDF file`, r.bytes.slice(0, 5).toString() === '%PDF-' && r.pages > 4, r.pages);
    return out;
  };
  const part = checkReport(27, await snapNow(), 'some balls analysed');
  ok(27, '…the share says so: not every ball', part.A.analysed < part.A.total && part.A.recorded < part.A.total, part.A);
  const bare = part.A.rows.filter(r => [id01, id02, id24].includes(r.id));
  ok(27, '…a ball with no answer (0.1, 0.2 from before the switch, 2.4 skipped): its row has the result, nothing made up', bare.length === 3
    && bare.every(r => r.state === 'none' && !r.side && !r.varShort && !r.respShort && !r.shot && r.result), bare);
  const halfRow = part.A.rows.find(r => r.id === id25) || {};
  ok(27, '…the ball answered in part (2.5): only what was given', halfRow.state === 'partial' && halfRow.side === 'over' && halfRow.respShort === 'Left' && !halfRow.varShort, halfRow);

  console.log('\n— every ball analysed');
  // the ball left without an answer (2.4) and the one answered in part (2.5): later, from the ball itself
  await L.evaluate((id) => danWs().open(id, { mode: 'edit' }), id24);
  ok(26, 'a ball left without an answer opens later, from the ball itself', await wsOpen() && (await st()).wsId === id24);
  await answer({ side: 'over', tags: ['outswing'], len: 'good', line: 'off', resp: 'controlled', shot: 'flick', q: 'flick' });
  await tapGround(60, 0.45, 'R');
  ok(26, '…answered: complete', (await ball(id24)).status.state === 'complete', (await ball(id24)).status);
  await done();
  await L.evaluate((id) => danWs().open(id, { mode: 'edit' }), id25);
  ok(26, 'the ball answered in part: its answers kept', await wsOpen() && (await st()).wsId === id25 && (await an(id25)).response === 'left');
  await answer({ tags: ['noswing'], len: 'good', line: 'outoff' });
  ok(26, '…answered: complete', (await ball(id25)).status.state === 'complete', (await ball(id25)).status);
  await done();
  ok(26, 'nothing waits', (await pending()).length === 0, await pending());
  // the two balls scored before the switch: analysed later, from the ball itself
  for(const [id, o] of [[id01, { side: 'over', tags: ['outswing'], len: 'good', line: 'off', resp: 'controlled', shot: 'squarecut', q: 'square', dir: [280, 0.6] }],
                        [id02, { side: 'over', tags: ['inswing'], len: 'full', line: 'middle', resp: 'controlled', shot: 'ondrive', q: 'on drive' }]]){
    await L.evaluate((id) => danWs().open(id, { mode: 'edit' }), id);
    await wsOpen();
    await answer(o);
    if(o.dir) await tapGround(o.dir[0], o.dir[1], 'R');
    await done();
  }
  ok(28, 'a ball from before the switch can still be analysed later, from the ball itself', (await ball(id01)).status.state === 'complete' && (await ball(id02)).status.state === 'complete', [(await ball(id01)).status, (await ball(id02)).status]);
  ok(18, '…the wheel\'s spot of that ball is its direction (no second one)', !(await an(id02)).dir && ((await ball(id02)).dir || {}).src === 'ww', await ball(id02));
  const full = checkReport(26, await snapNow(), 'every ball analysed');
  ok(26, '…all of them, complete', full.A.analysed === full.A.total && full.A.complete === full.A.total, full.A);
  if(full.r){
    const r = full.r;
    ok(26, '…every section for each bowler', ['Over or Around the Wicket', 'Variations Bowled', 'What the Batters Did', 'Length by Line', 'Coach\'s Notes'].every(t => r.count(t) === 2) && r.count('Shots and Where They Went') + r.count('Where the Shots Went') === 2);
    ok(26, '…the run out and the bowled say how in the appendix', r.texts.some(x => /^run out/i.test(x.t) && x.size === 7.5) && r.texts.some(x => /^bowled/i.test(x.t) && x.size === 7.5));
    ok(26, '…the appendix last, on landscape pages', r.parts[r.parts.length - 1].title === 'Appendix - ball by ball' && (r.bytes.toString('latin1').match(/\/MediaBox \[0 0 841\.8\d* 595\.2\d*\]/g) || []).length >= 1);
    // the Player of the Match's card on the records page: how many of their balls were marked, never "none"
    const star = full.m.star, sw = star && full.m.innings.filter(i => i.team !== star.team).map(i => i.bowling.find(w => w.name === star.name)).find(Boolean);
    const pa = sw && sw.pitch && sw.pitch.a;
    ok(26, `…the Player of the Match's card (${star && star.name}): "${pa && pa.mapped} of ${pa && pa.total} balls marked", never "none"`,
      !!(pa && pa.mapped) && r.has(`${pa.mapped} of ${pa.total} ball${pa.total === 1 ? '' : 's'} marked on the pitch map (${pa.coverage}%)`) && !r.texts.some(x => /^None of the .* was marked on the pitch map$/.test(x.t)), pa);
  }

  console.log('\n— a match without any analysis');
  const oldSnap = await snapNow();
  oldSnap.balls.forEach(e => { delete e.analysis; delete e.analysisDue; delete e.pitch; });
  oldSnap.pitchMap = null;
  const om = M.buildModel(oldSnap);
  ok(28, 'the report of a match from before: no analysis in it', !om.innings.some(i => i.analysis && i.analysis.recorded), om.innings.map(i => i.analysis && i.analysis.recorded));
  if(jspdf){
    const r = spyPdf(jspdf, M, om, {});
    ok(28, '…no "ball by ball" pages and no appendix', anKids(r).length === 0 && !r.parts.some(p => p.title === 'Appendix - ball by ball'), r.parts.map(p => p.title));
    ok(28, '…the same runs on its scorecard', om.innings[0].runs === full.m.innings[0].runs && om.innings[0].wickets === full.m.innings[0].wickets);
  }
  const offSnap = await snapNow(); offSnap.pitchMap = null;
  const offM = M.buildModel(offSnap);
  ok(21, 'the switch off at the end: the report shows none of it (kept on the balls)', !offM.innings.some(i => i.analysis && i.analysis.recorded) && offSnap.balls.filter(e => e.analysis).length >= 16, offM.innings.map(i => i.analysis && i.analysis.recorded));

  /* ================= the scoring, untouched ================= */
  console.log('\n— the score');
  s = await st();
  ok(null, `the score is exactly what was scored: ${expRuns}/${expWkts}`, s.runs === expRuns && s.wkts === expWkts, { runs: s.runs, wkts: s.wkts });
  const figs = full.m.innings[0].bowling.reduce((o, r) => { o[r.name] = r; return o; }, {});
  ['Lalit', 'Nikhil'].forEach(who => {
    const f = figs[who] || {}, e = exp[who];
    const [o, bb] = String(f.overs || '0').split('.');
    ok(null, `${who}'s figures as bowled: ${e.balls} legal balls, ${e.runs} runs, ${e.wkts} wicket(s)`, f.runs === e.runs && f.wickets === e.wkts && (+o) * 6 + (+(bb || 0)) === e.balls, f);
  });
  const log = await L.evaluate(() => (state.ballLog || []).map(e => e.deliveryId));
  const onServer = await until(async () => { for(const id of log){ if(await serverCopies(id) !== 1) return false; } return true; }, 10000, 300);
  ok(null, `the server has every ball of the log exactly once (${log.length})`, !!onServer);
  ok(null, 'no page errors', !R.errors.length, R.errors);
  await R.browser.close();

  const keys = Array.from({ length: 30 }, (_, i) => 'S' + String(i + 1).padStart(2, '0'));
  const missing = keys.filter(k => !tally[k]);
  console.log('\n' + keys.map(k => `${k} ${tally[k] ? (tally[k].f ? '❌' : '✅') + ' ' + tally[k].p + '/' + (tally[k].p + tally[k].f) : '— none'}`).join('  '));
  if(missing.length){ failed++; console.log(`  ❌ scenarios with no check: ${missing.join(', ')}`); }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
