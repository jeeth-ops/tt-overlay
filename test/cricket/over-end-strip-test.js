// 🏏 The over's LAST ball on the overlay's strip, then the over summary.
// Real server, real laptop panel (both panels), real overlay (cricket-overlay.html)
// in Chromium, joined to the same match.
//
// The bug: the panel starts the next over's empty strip the instant the
// over's last ball is scored, so on air the strip jumped to six empty slots —
// the last ball was never seen (only its runs and the strike), then the bar
// left for the over summary 2 s later.
// Now: the six balls stay on the strip, last one included; 2.5 s after the
// over the summary takes the bar off air; the bar comes back with the new over.
//   1. a run off the last ball: on the strip at once, six balls, for the 2.5 s
//   2. the summary 2.5 s after the over; the bar comes back with the new over
//   3. Undo of the last ball within the 2.5 s: five balls again, no summary;
//      re-bowled: six balls, its summary 2.5 s later
//   4. the next over's first ball before the summary: the strip moves on to it
//   5. a FOUR or WICKET off the last ball: its own graphic hides the strip; it
//      yields when the summary is due (2.5 s), as it always has, then the six
//      balls for 2.5 s, then the summary (the FOUR also ends the powerplay: the
//      POWERPLAY END queued behind it goes with it, as before)
//   6. an overlay opened between overs shows the panel's strip as it is
//
//   node test/cricket/over-end-strip-test.js          (both panels, one process each)
const fs = require('fs');
const { rig, sleep, until } = require('./remote-diagnosis/remote-rig.js');

let passed = 0, failed = 0;
function ok(name, cond, info){
  if(cond){ passed++; console.log('  ✅ ' + name); }
  else { failed++; console.log('  ❌ ' + name + (info !== undefined ? '  →  ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); }
}

async function suite(panel){
  const P = panel === 'cricket-panel3' ? 'P3' : 'P1';
  console.log(`\n######## ${panel} + cricket-overlay.html ########`);
  const R = await rig({ overs: 20, panel });
  const { L, browser, base, ROOM } = R;
  const GSAP = require.resolve('gsap/dist/gsap.min.js', { paths: [require('path').join(__dirname, '..', '..')] });
  const octx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  await octx.route('**/*', (r) => {
    const u = r.request().url();
    if(u.startsWith('http://127.0.0.1:')) return r.continue();
    if(/gsap/.test(u)) return r.fulfill({ status: 200, contentType: 'application/javascript', body: fs.readFileSync(GSAP, 'utf8') });
    if(/fonts\.(googleapis|gstatic)\.com/.test(u)) return r.fulfill({ status: 200, contentType: 'text/css', body: '' });
    return r.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
  });
  const O = await octx.newPage();
  const oerr = [];
  O.on('pageerror', e => oerr.push(e.message));
  const openOverlay = async () => { await O.goto(`${base}/cricket-overlay.html?room=${ROOM}&debug=1`); await sleep(2500); };
  await openOverlay();
  const T = (s) => `${P}: ${s}`;
  const view = () => O.evaluate(() => {
    const D = window.__overlayDebug;
    const pips = [...document.querySelectorAll('#thisover-row .pip')].map(p => p.classList.contains('empty') ? '_' : p.textContent).join(' ');
    const tr = D.overFlow.trace;
    return { pips, onAir: !D.overFlow.holdsBar() && D.hasEntered, phase: D.overFlow.phase, ev: D.eventState, q: eventQueue.map(e => String(e.kind || e.type || JSON.stringify(e).slice(0, 50))).join(','), starts: tr.filter(x => /^(start|supersede):/.test(x[0])).length };
  });
  const laptopClear = () => L.evaluate(() => {
    const open = (id) => document.getElementById(id) && document.getElementById(id).classList.contains('show');
    if(open('ww-overlay')) closeWagonWheel();
    if(open('newover-modal-overlay')){ closeNewOverModal(); const b = state.bowler && state.bowler.id === 'b2' ? ['Lalit', 'b1'] : ['Manav', 'b2']; setLiveBowler(b[0], b[1]); renderPanel(); }
    if(open('auto-card-modal-overlay')){ const s = document.querySelector('#auto-card-modal-overlay .btn-skip, #auto-card-modal-overlay [data-act="skip"]'); if(s) s.click(); }
  });
  const ball = async (k, meta) => { await L.evaluate(([k, meta]) => recordBall(k, meta || undefined), [k, meta || null]); };
  // to the 5th ball of an over, from wherever the match is (no boundaries: no event graphic on the bar)
  async function toFifth(keys){
    keys = keys || ['1', '2', '0', '1', '2'];
    await until(async () => (await view()).phase === 'idle', 15000, 100);
    // a new over first (a summary of its own, if one ended), then its first five balls
    if(await L.evaluate(() => state.score.balls) !== 0){
      while(await L.evaluate(() => state.score.balls) !== 0){ await laptopClear(); await ball('0'); await sleep(250); }
      await until(async () => (await view()).phase !== 'idle', 4000, 50);   // its summary (2.5 s later)…
      await until(async () => (await view()).phase === 'idle', 15000, 100); // …and gone
    }
    for(const k of keys){ await laptopClear(); await ball(k); await sleep(250); }
    await laptopClear();
    await until(async () => (await view()).pips.split(' ').filter(x => x !== '_').length === 5, 6000, 50);
    await sleep(300);
  }
  // what the overlay does from the moment of the over's last ball
  async function watch(ms, onTick){
    const t0 = Date.now(); const log = []; let last = '';
    while(Date.now() - t0 < ms){
      const v = await view(); const at = Date.now() - t0;
      const sig = v.pips + '|' + v.onAir + '|' + v.phase + '|' + v.ev;
      if(sig !== last){ log.push(Object.assign({ at }, v)); last = sig; }
      if(onTick) await onTick(at, v);
      await sleep(30);
    }
    return log;
  }
  const firstAt = (log, f) => { const e = log.find(f); return e ? e.at : null; };

  console.log('\n— 1/2. a run off the over\'s last ball');
  await toFifth();
  ok(T('five balls on the strip'), (await view()).pips === '1 2 • 1 2 _', (await view()).pips);
  const s0 = (await view()).starts;
  await ball('1');
  const log = await watch(5200);
  const six = firstAt(log, v => v.pips === '1 2 • 1 2 1');
  ok(T(`the last ball is on the strip at once, with the other five (after ${six} ms)`), six !== null && six < 400, log.slice(0, 3));
  const gone = log.find(v => v.at > (six || 0) && v.pips !== '1 2 • 1 2 1');
  const summaryAt = firstAt(log, v => v.phase === 'entering');
  ok(T('the six balls stay on air until the summary takes the bar (nothing empties the strip before)'), summaryAt !== null && (!gone || gone.at >= summaryAt) && !log.some(v => v.at < summaryAt && !v.onAir), log);
  ok(T(`the over summary comes 2.5 s after the over (${summaryAt} ms)`), summaryAt !== null && summaryAt >= 2400 && summaryAt < 2900, summaryAt);
  await until(async () => (await view()).phase === 'idle', 20000, 100);   // (the over, the batters, the bowler)
  const after = await view();
  ok(T('the bar comes back with the new over (six empty slots)'), after.onAir && after.pips === '_ _ _ _ _ _', after);
  ok(T('one summary for the over'), after.starts === s0 + 1, { before: s0, after: after.starts });

  console.log('\n— 3. Undo of the last ball within the 2.5 s');
  await laptopClear();
  await toFifth();
  const s1 = (await view()).starts;
  await ball('2');
  await until(async () => (await view()).pips === '1 2 • 1 2 2', 1500, 30);
  ok(T('six balls on the strip'), (await view()).pips === '1 2 • 1 2 2');
  await sleep(700);
  await L.evaluate(() => { const open = (id) => document.getElementById(id).classList.contains('show'); if(open('ww-overlay')) closeWagonWheel(); });
  await L.evaluate(() => document.getElementById('undo-btn').click());
  const u = await until(async () => { const v = await view(); return v.pips === '1 2 • 1 2 _' ? v : null; }, 2000, 30);
  ok(T('Undo: five balls again, at once'), !!u, await view());
  await sleep(2600);
  ok(T('…and no summary for the over that was undone; the bar stays on'), (await view()).starts === s1 && (await view()).onAir, await view());
  await laptopClear();
  await ball('0');
  const rlog = await watch(3300);
  ok(T('re-bowled: six balls, the new last ball included'), rlog.some(v => v.pips === '1 2 • 1 2 •'), rlog);
  const rAt = firstAt(rlog, v => v.phase === 'entering');
  ok(T(`…and its summary 2.5 s later (${rAt} ms)`), rAt !== null && rAt >= 2400 && rAt < 2900, rAt);
  await until(async () => (await view()).phase === 'idle', 20000, 100);   // (the over, the batters, the bowler)

  console.log('\n— 4. the next over\'s first ball before the summary');
  await laptopClear();
  await toFifth();
  await ball('1');
  await sleep(900);
  await laptopClear();
  await ball('3');
  const n = await until(async () => { const v = await view(); return v.pips === '3 _ _ _ _ _' ? v : null; }, 1500, 30);
  ok(T('the strip moves on to the new over\'s first ball'), !!n, await view());
  const nAt = await until(async () => (await view()).phase === 'entering', 3000, 30);
  ok(T('the summary still comes for the over that ended'), !!nAt);
  await until(async () => (await view()).phase === 'idle', 20000, 100);   // (the over, the batters, the bowler)
  ok(T('the bar comes back with the new over as it is now'), (await view()).pips === '3 _ _ _ _ _', await view());

  // 5. a FOUR / WICKET off the last ball: its graphic on the bar hides the strip; at 2.5 s it
  //    yields (as it always has to the summary), the six balls show for 2.5 s, then the summary
  for(const [name, last, strip] of [['WICKET', 'W', '1 • 2 • 1 W'], ['FOUR', '4', '1 • 2 • 1 4']]){
    console.log(`\n— 5. a ${name} off the last ball`);
    await laptopClear();
    await toFifth(['1', '0', '2', '0', '1']);
    const s5 = (await view()).starts;
    if(last === 'W') await L.evaluate(() => { recordBall('W', { dismissalType: 'Bowled' }); sendInNewBatsman('Ishaan', 'a9'); });
    else await ball(last);
    const wlog = await watch(7000);
    const evOn = firstAt(wlog, v => v.ev !== 'idle');
    const evOff = firstAt(wlog, v => evOn !== null && v.at > evOn && v.ev === 'idle');
    const t6 = firstAt(wlog, v => v.pips === strip && v.onAir && v.ev === 'idle');
    const wAt = firstAt(wlog, v => v.phase === 'entering');
    ok(T(`${name}: its graphic is on the bar, and yields when the summary is due (${evOn}–${evOff} ms)`), evOn !== null && evOn < 1500 && evOff !== null && evOff >= 2400 && evOff < 2900, wlog);
    ok(T(`${name}: then the six balls, ${name.toLowerCase()} last, on the bar (from ${t6} ms)`), t6 !== null && evOff !== null && t6 - evOff < 300, wlog);
    ok(T(`${name}: then the summary, 2.5 s after the six balls were on air (${wAt === null || t6 === null ? '?' : wAt - t6} ms)`), wAt !== null && t6 !== null && wAt - t6 >= 2400 && wAt - t6 < 2900, { t6, wAt });
    ok(T(`${name}: one summary, nothing else on the bar before it`), (await view()).starts === s5 + 1 && !wlog.some(v => v.at > (evOff || 0) && v.at < (wAt || 0) && v.ev !== 'idle'), wlog);
    await until(async () => (await view()).phase === 'idle', 20000, 100);   // (the over, the batters, the bowler)
    ok(T(`${name}: then the bar with the new over`), (await view()).pips === '_ _ _ _ _ _' && (await view()).onAir, await view());
  }

  console.log('\n— 6. an overlay opened between overs');
  await laptopClear();
  await toFifth();
  await ball('2');
  await sleep(300);
  await openOverlay();
  ok(T('shows the panel\'s strip as it is (the new over)'), (await view()).pips === '_ _ _ _ _ _', await view());

  ok(T('no overlay errors'), !oerr.length, oerr);
  ok(T('no panel errors'), !R.errors.length, R.errors);
  await browser.close();
}

(async () => {
  if(!process.env.PANEL){
    // the server boots once per process: each panel runs in its own
    const { spawnSync } = require('child_process');
    let bad = 0;
    for(const p of ['cricket-panel3', 'cricket-panel']){
      const r = spawnSync(process.execPath, [__filename], { stdio: 'inherit', env: Object.assign({}, process.env, { PANEL: p }) });
      if(r.status !== 0) bad++;
    }
    console.log(bad ? `\n❌ ${bad} panel(s) failed` : '\n✅ both panels passed');
    process.exit(bad ? 1 : 0);
  }
  await suite(process.env.PANEL);
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
