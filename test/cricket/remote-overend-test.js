// The end of an over, scored from the PHONE — in real Chromium, against the
// real server, the real laptop panel (main panel and Panel3) and the real phone
// page, paired by the laptop's QR link.
//
// The order must be the one the over ends in, on the phone exactly as on the
// laptop: LAST BALL → (wicket details → new batter) → SHOT (if the wagon wheel
// applies) → NEXT BOWLER → next over. Wides / no-balls that do not finish the
// over never ask for a bowler. The shot is saved on the right ball and striker,
// can be skipped and changed, and the order survives a dropped line, a page
// refresh and a late or repeated answer.
//
//   node test/cricket/remote-overend-test.js          (both panels, one process each)
//   PANEL=cricket-panel3 node test/cricket/remote-overend-test.js
const { rig, sleep, until } = require('./remote-diagnosis/remote-rig.js');

let passed = 0, failed = 0;
function ok(name, cond, info){
  if(cond){ passed++; console.log('  ✅ ' + name); }
  else { failed++; console.log('  ❌ ' + name + (info !== undefined ? '  →  ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); }
}

const STEP_OF_OVERLAY = { 'ww-overlay': 'shot', 'newover-modal-overlay': 'bowler', 'midover-bowler-overlay': 'bowler',
  'wd-overlay': 'wicket', 'wicket-modal-overlay': 'wicket', 'caught-modal-overlay': 'wicket', 'stumped-modal-overlay': 'wicket', 'runout-modal-overlay': 'wicket',
  'newbat-modal-overlay': 'batter', 'extras-modal-overlay': 'extras', 'auto-card-modal-overlay': 'card' };

async function suite(panel){
  console.log(`\n######## ${panel} — the over ends on the phone ########`);
  const R = await rig({ overs: 30, proxy: true, panel });
  const { L, Ph, ppx, tap, laptopOpen } = R;
  const T = (s) => `${panel === 'cricket-panel3' ? 'P3' : 'P1'}: ${s}`;
  const qEmpty = () => until(async () => (await Ph.evaluate(() => window.__crPhone.queue.length)) === 0, 15000, 30);
  // what the phone shows now, as a step
  const phoneStep = () => Ph.evaluate(() => {
    if(document.getElementById('wwdock').classList.contains('show')) return 'shot';
    const sh = document.getElementById('sheet');
    if(!sh.classList.contains('show')) return null;
    const t = (document.querySelector('#sheet-body h3') || {}).textContent || '';
    if(/card\?/i.test(t)) return 'card';
    if(/where did it go|wagon/i.test(t)) return 'shot';
    if(/over complete|bowler/i.test(t)) return 'bowler';
    if(/wicket|dismiss|how out/i.test(t)) return 'wicket';
    if(/bats|batter/i.test(t)) return 'batter';
    if(/wide|no.?ball/i.test(t)) return 'extras';
    return 'other:' + t;
  });
  // what the laptop operator sees on top (highest z-index, then the last in the page)
  const laptopTop = () => L.evaluate((map) => {
    const els = [...document.querySelectorAll('[id$="overlay"].show')].filter(e => e.id !== 'cr-remote-overlay');
    let top = null, z = -Infinity;
    els.forEach(e => { const zi = Number(getComputedStyle(e).zIndex) || 0; if(zi >= z){ z = zi; top = e; } });
    return top ? (map[top.id] || top.id) : null;
  }, STEP_OF_OVERLAY);
  const lastBall = () => L.evaluate(() => { const l = state.ballLog || []; const e = l[l.length - 1]; return e ? { id: e.deliveryId, over: e.over, kind: e.ballType, striker: e.striker, strikerId: e.strikerId, shot: e.shot ? e.shot.zone + '/' + e.shot.depth : null } : null; });
  const ballById = (id) => L.evaluate((id) => { const e = (state.ballLog || []).find(b => b.deliveryId === id); return e ? { over: e.over, striker: e.striker, strikerId: e.strikerId, shot: e.shot ? e.shot.zone + '/' + e.shot.depth : null, x: e.shot && e.shot.x, y: e.shot && e.shot.y } : null; }, id);
  async function toFifthBall(){
    for(let guard = 0; guard < 40; guard++){
      const st = await L.evaluate(() => {
        const open = [...document.querySelectorAll('[id$="overlay"].show')].map(e => e.id).filter(id => id !== 'cr-remote-overlay');
        if(open.includes('ww-overlay')) closeWagonWheel();
        if(open.includes('newover-modal-overlay')){ closeNewOverModal(); const b = state.bowler && state.bowler.id === 'b2' ? ['Lalit', 'b1'] : ['Manav', 'b2']; setLiveBowler(b[0], b[1]); renderPanel(); }
        const left = [...document.querySelectorAll('[id$="overlay"].show')].map(e => e.id).filter(id => id !== 'cr-remote-overlay');
        return { left, balls: state.score.balls };
      });
      if(st.left.length){ await sleep(300); continue; }
      if(st.balls === 5) break;
      await L.evaluate(() => recordBall('0'));
      await sleep(100);
    }
    await sleep(900);
  }
  async function tapWheel(fx, fy){
    const box = await Ph.locator('#wwdock svg#ww').boundingBox();
    await Ph.mouse.click(box.x + box.width * (fx || 0.72), box.y + box.height * (fy || 0.25));
  }
  async function answer(step){
    if(step === 'shot'){ await tapWheel(); return; }
    if(step === 'bowler'){
      await Ph.tap('#sheet-body [data-pick]', { timeout: 4000 }); await sleep(250);
      const cur = await L.evaluate(() => state.bowler && state.bowler.name);
      const rows = Ph.locator('#pk .pk-row'); const n = await rows.count();
      for(let i = 0; i < n; i++){ const t = await rows.nth(i).textContent(); if(!t.includes(cur) && !/Bowling/.test(t)){ await rows.nth(i).tap(); break; } }
      await sleep(350);
      await Ph.tap('#sheet-body .sb.primary', { timeout: 4000 }).catch(() => {});
      return;
    }
    if(step === 'wicket'){
      await Ph.locator('#sheet-body [data-op]', { hasText: 'Bowled' }).first().tap(); await sleep(250);
      await Ph.locator('#sheet-body .sb.primary').first().tap(); return;
    }
    if(step === 'batter'){
      const p = Ph.locator('#sheet-body [data-pick]').first();
      if(await p.count()){ await p.tap(); await sleep(250); await Ph.locator('#pk .pk-row').first().tap(); await sleep(250); }
      await Ph.tap('#sheet-body .sb.primary'); return;
    }
    if(step === 'extras'){ await Ph.locator('#sheet-body [data-op]').filter({ hasText: /\+ ?0$/ }).first().tap(); return; }
    if(step === 'card'){ await sleep(2500); return; }   // the automatic “show card?” prompt answers itself
  }
  // answer everything the phone shows, in its order; record the order and whether the laptop's top matched
  async function walk(opts){
    opts = opts || {};
    const order = [], mismatches = [];
    for(let i = 0; i < 8; i++){
      await qEmpty();
      // a picked shot closes the laptop's wheel 0.7 s later, then the next step shows
      const step = await until(phoneStep, 2600, 100);
      if(!step) break;
      if(step !== 'card'){
        const lt = await laptopTop();
        if(lt !== step) mismatches.push(`phone ${step} / laptop ${lt}`);
        order.push(step);
      }
      if(!(opts.onStep && await opts.onStep(step, order.length))) await answer(step);
      // the answered step leaves the phone first (a picked shot stays on screen until the laptop closes its wheel)
      await until(async () => (await phoneStep()) !== step, 5000, 80);
    }
    return { order, mismatches };
  }
  async function lastBallCase(name, keys, expectOrder, extra){
    console.log(`\n— ${name}`);
    await toFifthBall();
    for(let i = 0; i < keys.length - 1; i++){
      await tap(keys[i]); await qEmpty(); await sleep(400);
      const w = await walk();
      ok(T(`${name}: “${keys[i]}” after the 5th ball does not ask for a bowler`), !w.order.includes('bowler'), w.order);
    }
    await tap(keys[keys.length - 1]); await qEmpty(); await sleep(300);
    const ball = await lastBall();
    const w = await walk(extra && extra.walk);
    ok(T(`${name}: phone order ${expectOrder.join(' → ')}`), JSON.stringify(w.order) === JSON.stringify(expectOrder), w.order);
    ok(T(`${name}: the laptop shows the same step on top each time`), !w.mismatches.length, w.mismatches);
    return { ball, walk: w };
  }

  // C1–C4: a run on the last ball — the shot first, saved on that ball and its striker
  for(const [k, label] of [['2', '6th ball = 2'], ['4', '6th ball = FOUR'], ['6', '6th ball = SIX']]){
    const r = await lastBallCase(label, [k], ['shot', 'bowler']);
    const b = await ballById(r.ball.id);
    ok(T(`${label}: the shot is saved on ball ${r.ball.over} (${r.ball.striker})`), b && b.shot && b.strikerId === r.ball.strikerId, b);
  }
  await lastBallCase('6th ball = dot (no shot)', ['0'], ['bowler']);
  await lastBallCase('6th ball = WICKET', ['W'], ['wicket', 'batter', 'bowler']);
  await lastBallCase('WIDE after the 5th ball, then 1', ['Wd', '1'], ['shot', 'bowler']);
  await lastBallCase('NO BALL after the 5th ball, then 2', ['Nb', '2'], ['shot', 'bowler']);

  // C8: the shot skipped
  {
    const r = await lastBallCase('6th ball = 3, shot skipped', ['3'], ['shot', 'bowler'], { walk: { onStep: async (step) => { if(step === 'shot'){ await Ph.tap('#wwdock .wwd-skip'); return true; } return false; } } });
    const b = await ballById(r.ball.id);
    ok(T('skipped: no shot saved on that ball'), b && !b.shot, b);
  }

  // the modal part tells the phone where it is in the over's end
  {
    console.log('\n— the step list the phone is sent');
    await toFifthBall();
    await tap('1'); await qEmpty(); await sleep(600);
    const parts = await rawJoinParts(Ph);
    const m = parts && parts.modal ? { id: parts.modal.id, flow: parts.modal.flow } : null;
    const ball = await lastBall();
    ok(T('the phone is sent the shot step as the popup'), m && m.id === 'ww-overlay', m);
    if(m){
      ok(T('flow: [shot now, bowler next] for the last ball'), m.flow && JSON.stringify(m.flow.steps) === JSON.stringify([{ k: 'shot', state: 'now' }, { k: 'bowler', state: 'next' }]), m.flow);
      ok(T('flow: carries the ball id, over and striker'), m.flow && m.flow.ball && m.flow.ball.id === ball.id && m.flow.ball.strikerId === ball.strikerId && m.flow.ball.over === ball.over, m.flow && m.flow.ball);
    }
    // C9 — a late "Set Bowler" (sent while the shot is still open) finds nothing to press
    const stale = await rawCmd(Ph, { t: 'ui', op: 'click', ref: '0|#newover-modal-submit', sig: 'btn#newover-modal-submit' });
    ok(T('a bowler answer sent while the shot is open is refused, nothing pressed'), stale && stale.ok === false && /stale/.test(stale.error), stale);
    ok(T('… and the laptop still shows the shot'), (await laptopTop()) === 'shot');
    // the shot, then changed
    await tapWheel(0.72, 0.25); await qEmpty(); await sleep(400);
    const first = await ballById(ball.id);
    const ed = await rawCmd(Ph, { t: 'wwedit', id: ball.id });
    ok(T('change shot: the wheel opens again for the same ball'), ed && ed.ok, ed);
    await sleep(300);
    const reopened = await L.evaluate(() => ({ open: document.getElementById('ww-overlay').classList.contains('show'), id: ww && ww.id, picked: !!(ww && ww.picked) }));
    ok(T('change shot: the laptop wheel is open for that ball, not yet picked — still before the bowler'), reopened.open && reopened.id === ball.id && !reopened.picked && (await laptopTop()) === 'shot', reopened);
    const dup = await rawCmd(Ph, { t: 'wwedit', id: ball.id });
    ok(T('change shot: asked twice, the wheel is not opened a second time'), dup && dup.ok && (await L.evaluate(() => document.querySelectorAll('#ww-overlay.show').length)) === 1, dup);
    const re = await rawCmd(Ph, { t: 'ww', id: ball.id, x: -60, y: 40 });
    ok(T('change shot: the new spot is taken'), re && re.ok, re);
    await sleep(400);
    const second = await ballById(ball.id);
    ok(T('change shot: the new spot replaced the old one on the same ball'), first && second && first.shot && second.shot && (first.x !== second.x || first.y !== second.y) && second.strikerId === ball.strikerId, { first, second });
    const oldId = await rawCmd(Ph, { t: 'wwedit', id: 'not-the-last-ball' });
    ok(T('change shot: refused for any ball but the last'), oldId && oldId.ok === false && oldId.error === 'stale', oldId);
    const w = await walk();
    ok(T('then the bowler'), JSON.stringify(w.order) === JSON.stringify(['bowler']), w.order);
  }

  // C10: the line drops while the shot is asked
  {
    console.log('\n— line drops during the over end');
    await toFifthBall();
    await tap('2'); await qEmpty(); await sleep(500);
    ok(T('drop: the shot is asked first'), (await phoneStep()) === 'shot');
    ppx.kill(); ppx.drop(5000); await sleep(7000);
    await until(async () => (await Ph.evaluate(() => window.__crPhone.state()[1])) === 'Synced', 25000);
    await sleep(600);
    ok(T('drop: after reconnecting the phone is back on the shot'), (await phoneStep()) === 'shot', await phoneStep());
    const w = await walk();
    ok(T('drop: then the bowler'), JSON.stringify(w.order) === JSON.stringify(['shot', 'bowler']), w.order);
  }

  // C11: the phone page is refreshed while the shot is asked
  {
    console.log('\n— phone refreshed during the over end');
    await toFifthBall();
    await tap('4'); await qEmpty(); await sleep(500);
    const ball = await lastBall();
    await Ph.reload();
    await until(async () => (await Ph.evaluate(() => window.__crPhone && window.__crPhone.state()[1])) === 'Synced', 20000);
    await sleep(800);
    ok(T('refresh: the phone is back on the shot'), (await phoneStep()) === 'shot', await phoneStep());
    const w = await walk();
    ok(T('refresh: shot → bowler'), JSON.stringify(w.order) === JSON.stringify(['shot', 'bowler']), w.order);
    const b = await ballById(ball.id);
    ok(T('refresh: the shot is on the FOUR, not another ball'), b && b.shot && b.strikerId === ball.strikerId, b);
  }

  ok(T('no page errors'), !R.errors.length, R.errors);
  await R.browser.close();
}

// the parts the server holds for the phones, read on a second connection of the same pairing
async function rawJoinParts(Ph){
  return Ph.evaluate(async () => {
    const s = io('/cricket-remote', { forceNew: true });
    await new Promise(r => s.on('connect', r));
    const session = localStorage.getItem('cricketRemoteSession');
    const j = await new Promise(r => s.emit('remote:join', { session, label: 'Test' }, r));
    s.close();
    return j && j.parts;
  });
}
// a command sent on a second connection of the same pairing (a late or repeated answer)
async function rawCmd(Ph, cmd){
  return Ph.evaluate(async (cmd) => {
    const s = io('/cricket-remote', { forceNew: true });
    await new Promise(r => s.on('connect', r));
    const session = localStorage.getItem('cricketRemoteSession');
    const j = await new Promise(r => s.emit('remote:join', { session, label: 'Test' }, r));
    if(!j || !j.ok){ s.close(); return { error: 'join', j }; }
    const res = await new Promise(r => s.timeout(9000).emit('remote:cmd', { cmdId: 'raw' + Math.random().toString(36).slice(2, 12), cmd }, (e, x) => r(e ? { error: 'timeout' } : x)));
    s.close();
    return res;
  }, cmd);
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
