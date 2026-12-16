// The laptop's Delivery Analysis Workspace (Bowler Type & Pitch Map on) — in
// real Chromium against the real server, the real laptop panel and the real
// phone page:
//
//  • switch off: no workspace after a ball, ever;
//  • after a ball only the quick pitch popup comes (after the wagon wheel when
//    that opens), never the workspace, and no ball is put on a list to
//    analyse: the workspace opens by hand — the card's Analyse;
//  • it names the ball;
//  • over / around the wicket: one tap saves it on that ball (ball log and
//    server, by the delivery's id); the next ball starts on it (suggested,
//    confirmed by a tap or Done) — never guessed from the bowling arm;
//  • variations: one per group, the bowler's own marked from the profile;
//  • the pitch: a length then a line, or a tap on the pitch;
//  • the batter: left → no shot, no direction; played and missed → the shot
//    tried, no direction; a stroke → its shot and the ground (its own map with
//    the wagon wheel off); Other — not on the map, in the scorer's own words;
//  • Done (Enter) closes it, the ball complete;
//  • the wagon wheel on: the wheel, then the quick pitch popup; the workspace
//    opened on that ball shows the wheel's spot as the direction — one
//    record: a tap on the ground moves the wheel's;
//  • Esc closes it (the ball as it was left); a scoring key closes it AND
//    scores the next ball (its quick pitch popup follows, not the workspace);
//    a ball scored meanwhile leaves it on its own ball, an undo of that ball
//    closes it; a ball from the phone never opens anything on the laptop;
//  • a wide: complete with the side and a variation (no spot asked);
//  • a left-hander: the Left-hand button mirrors the ground;
//  • review: balls an earlier build asked about still wait on the card —
//    its Review opens the oldest, Done the next;
//  • over's end: wheel → quick pitch popup → the next bowler;
//  • a reload keeps every answer, and the server has them;
//  • switched off while open: it closes;
//  • the score is exactly what was scored, no page errors.
//
//   node test/cricket/delivery-workspace-test.js          (both panels; PANEL=cricket-panel3 for one)
const { rig, sleep, until } = require('./remote-diagnosis/remote-rig.js');

let passed = 0, failed = 0;
function ok(name, cond, info){
  if(cond){ passed++; console.log('  ✅ ' + name); }
  else { failed++; console.log('  ❌ ' + name + (info !== undefined ? '  →  ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); }
}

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
  console.log(`\n######## ${panel} — the Delivery Analysis Workspace ########`);
  const R = await rig({ overs: 30, next: true, panel, proxy: true });
  const { L, tap, mem } = R;
  await L.setViewportSize({ width: 1440, height: 900 });

  const st = () => L.evaluate(() => {
    const log = state.ballLog || [], last = log[log.length - 1] || {};
    const ws = typeof danWsRef !== 'undefined' ? danWsRef : null;
    return {
      ws: !!(ws && ws.isOpen()), wsId: ws && ws.isOpen() ? ws.openId() : null,
      quick: !!(typeof pmapUIRef !== 'undefined' && pmapUIRef && pmapUIRef.quickOpen && pmapUIRef.quickOpen()),
      wheel: document.getElementById('ww-overlay').classList.contains('show'),
      newover: !!document.querySelector('#newover-modal-overlay.show'),
      n: log.length, id: last.deliveryId || null, pitch: last.pitch || null, shot: last.shot || null,
      an: last.analysis || null, due: !!last.analysisDue,
      runs: state.score.runs, wkts: state.score.wickets
    };
  });
  const ball = (id) => L.evaluate((id) => {
    const e = (state.ballLog || []).find(b => b.deliveryId === id);
    return e ? { an: e.analysis || null, pitch: e.pitch || null, shot: e.shot || null, due: !!e.analysisDue, status: DeliveryAnalysis.statusOf(e), dir: DeliveryAnalysis.directionOf(e) } : null;
  }, id);
  const serverBall = async (id) => mem.collection('balls').findOne({ ballUid: id });
  const wsOpen = () => until(async () => (await st()).ws, 3000, 30);
  const wsShut = () => until(async () => !(await st()).ws, 3000, 30);
  const quickOpen = () => until(async () => (await st()).quick, 3000, 30);
  const quickShut = () => until(async () => !(await st()).quick, 3000, 30);
  // after a ball: the quick pitch popup (as it always was), never the workspace — Esc skips it
  const afterBall = async () => {
    const q = await quickOpen(), w = (await st()).ws;
    await L.keyboard.press('Escape');
    return !!(q && !w && await quickShut());
  };
  // the workspace by hand: the card's Analyse, on the last ball
  const openFromCard = async () => {
    const last = (await st()).id;
    await until(() => L.evaluate((id) => { const b = document.querySelector('#card-analysis [data-dan-open]'); return !!b && b.getAttribute('data-dan-open') === id; }, last), 3000, 30);
    await L.evaluate(() => document.getElementById('card-analysis').scrollIntoView({ block: 'center' }));
    await L.click('#card-analysis [data-dan-open]');
    return !!(await wsOpen()) && (await st()).wsId === last;
  };
  const C = async (sel) => { await L.click('#dan-overlay ' + sel); await sleep(140); };
  const text = (sel) => L.evaluate((sel) => { const e = document.querySelector(sel); return e ? e.textContent.replace(/\s+/g, ' ').trim() : null; }, sel);
  const setWheel = (on) => L.evaluate((on) => {
    const c = document.getElementById('ms-wagon');
    if(c){ c.checked = on; c.dispatchEvent(new Event('change', { bubbles: true })); } else { state.wagonWheelOn = on; pushState(true); }
  }, on);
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
    await L.mouse.click(p[0], p[1]); await sleep(200);
  };
  // a tap on the workspace's pitch at (metres across from the middle stump, metres from the stumps)
  const tapPitch = async (x, y) => {
    await until(() => L.evaluate(() => { const sh = document.querySelector('#dan-overlay .dan-ws'); return sh && !sh.getAnimations().some(a => a.playState === 'running'); }), 3000, 30);
    const p = await L.evaluate(([x, y]) => {
      const svg = document.querySelector('#dan-pitch svg'), r = svg.getBoundingClientRect(), vb = PitchMap.viewBox('batting', true);
      const s = Math.min(r.width / vb.w, r.height / vb.h), ox = r.left + (r.width - vb.w * s) / 2, oy = r.top + (r.height - vb.h * s) / 2;
      const [u, v] = PitchMap.toView(x, y);
      return [ox + (u - vb.x) * s, oy + (v - vb.y) * s];
    }, [x, y]);
    await L.mouse.click(p[0], p[1]); await sleep(200);
  };
  let expRuns = 0, expWkts = 0, s;

  console.log('\n— switch off: nothing asked');
  await setWheel(false);
  await L.evaluate(() => recordBall('0')); await sleep(500);
  s = await st();
  ok('the pitch map off: no workspace after a ball', !s.ws, s);
  ok('…and the ball is not put on the list to analyse', !s.due, s);

  console.log('\n— a dot ball (wagon wheel off)');
  await L.evaluate(() => pmapSetOn(true)); await sleep(300);
  await L.evaluate(() => pmapProfiles().set({ id: 'b1', name: 'Lalit' }, { arm: 'R', type: 'fastmed', variations: ['inswing', 'outswing', 'slower'] }));
  await sleep(500);
  await L.evaluate(() => { const ui = pmapUI(); if(ui && ui.setupOpen && ui.setupOpen()) ui.closeSetup(); });
  await L.evaluate(() => recordBall('0'));
  s = await st();
  const dotId = s.id;
  ok('after the ball: the quick pitch popup, never the workspace', await afterBall(), await st());
  ok('…and the ball is not put on a list to analyse', !(await st()).due && !(await L.evaluate(() => danWsRef ? danWsRef.pending().length : 0)));
  ok('the card\'s Analyse opens the workspace on that ball, by its id', await openFromCard(), await st());
  const kick = await text('#dan-kick');
  ok('it names the ball: innings, over, bowler and batter', /Innings 1/i.test(kick) && /Over 0\.2/i.test(kick) && /Lalit/.test(kick) && /Arav/.test(kick), kick);
  ok('…and what happened', /dot/i.test(await text('#dan-res')));
  ok('…and what it still needs', /over \/ around/i.test(await text('#dan-pill')), await text('#dan-pill'));
  ok('the side is never guessed: none picked yet', !(await L.evaluate(() => document.querySelector('#dan-overlay [data-side].on'))));

  console.log('\n— over / around, a variation, the pitch, the batter');
  await C('[data-side="around"]');
  s = await st();
  ok('one tap saves the side on that ball', s.an && s.an.side === 'around', s.an);
  await C('[data-side="over"]');
  s = await st();
  ok('…and corrects it', s.an && s.an.side === 'over', s.an);
  ok('the bowler\'s own variations are marked', await L.evaluate(() => ['inswing', 'outswing'].every(t => document.querySelector(`#dan-overlay [data-tag="${t}"]`).classList.contains('dan-prof'))));
  await C('[data-tag="inswing"]');
  await C('[data-tag="seamin"]');
  s = await st();
  ok('a swing and a seam tag together', s.an && s.an.swing === 'inswing' && s.an.seam === 'seamin', s.an);
  await C('[data-tag="outswing"]');
  s = await st();
  ok('…one per group: outswing replaces inswing', s.an && s.an.swing === 'outswing' && s.an.seam === 'seamin', s.an);
  await C('#dan-pitch-q [data-len="good"]');
  s = await st();
  ok('a length alone: kept as the length, no spot yet', !s.pitch, s.pitch);
  await C('#dan-pitch-q [data-line="off"]');
  s = await st();
  ok('length + line: the spot saved on the ball', s.pitch && s.pitch.length === 'good' && s.pitch.line === 'off', s.pitch);
  await C('[data-resp="left"]');
  s = await st();
  ok('left alone: no shot and no direction asked', s.an && s.an.response === 'left' && await L.evaluate(() => document.getElementById('dan-s-dir').classList.contains('dan-idle') && document.getElementById('dan-s-shot').classList.contains('dan-idle')), s.an);
  ok('…the ball complete', (await ball(dotId)).status.state === 'complete', (await ball(dotId)).status);
  ok('the server has the analysis, by the ball\'s id', await until(async () => { const d = await serverBall(dotId); return d && d.analysis && d.analysis.side === 'over' && d.analysis.response === 'left'; }, 6000, 100), await serverBall(dotId));
  await L.keyboard.press('Enter');
  ok('Done (Enter) closes it', await wsShut());

  console.log('\n— the next ball starts on the same side');
  await L.evaluate(() => recordBall('0'));
  await afterBall();
  await openFromCard();
  ok('suggested, not saved yet', /suggested/i.test(await text('#dan-bowl')) && !(await st()).an, await text('#dan-bowl'));
  await C('[data-resp="beaten"]');
  s = await st();
  ok('…confirmed by the first tap', s.an && s.an.side === 'over' && s.an.response === 'beaten', s.an);
  await C('[data-resp="playmiss"]');
  ok('played and missed: the shot tried may be picked', await L.evaluate(() => !document.getElementById('dan-s-shot').classList.contains('dan-idle')));
  ok('…but no direction', await L.evaluate(() => document.getElementById('dan-s-dir').classList.contains('dan-idle')));
  await L.keyboard.press('Escape');
  ok('Esc closes it', await wsShut());
  const skipped = (await st()).id;
  ok('…the ball as it was left: in part, on no list (nothing is asked)', (await ball(skipped)).status.state !== 'complete' && (await ball(skipped)).an.response === 'playmiss' && !(await L.evaluate((id) => danWsRef.pending().some(e => e.deliveryId === id), skipped)));

  console.log('\n— a shot with the wagon wheel off: the ground of its own');
  await L.evaluate(() => recordBall('2')); expRuns += 2;
  await afterBall();
  await openFromCard();
  const twoId = (await st()).id;
  await C('[data-resp="controlled"]');
  await L.fill('#dan-shotq', 'cover'); await sleep(150);
  ok('the shot search finds the drives', await L.evaluate(() => !!document.querySelector('#dan-shot [data-shot="coverdrive"]')));
  await C('[data-shot="coverdrive"]');
  await tapGround(255, 0.8, 'R');
  let b = await ball(twoId);
  ok('the ground: deep cover, on the analysis (no wagon wheel spot)', b.an && b.an.dir && b.an.dir.region === 'cover' && b.an.dir.depth === 'deep' && !b.shot, b);
  ok('…shot and direction both kept', b.an.shot === 'coverdrive' && b.dir && b.dir.src === 'an', b);
  await C('[data-dan-dother]');
  await L.fill('#dan-dirtext', 'through the slips'); await L.keyboard.press('Enter'); await sleep(200);
  b = await ball(twoId);
  ok('Other — not on the map, in the scorer\'s words', b.an.dir && b.an.dir.region === 'other' && b.an.dir.text === 'through the slips', b.an.dir);
  await tapGround(255, 0.8, 'R');
  b = await ball(twoId);
  ok('…a tap on the ground puts a spot back', b.an.dir && b.an.dir.region === 'cover', b.an.dir);
  await C('[data-resp="left"]');
  b = await ball(twoId);
  ok('changed to "left": the shot and direction go', b.an.response === 'left' && !b.an.shot && !b.an.dir, b.an);
  await C('[data-resp="controlled"]');
  b = await ball(twoId);
  ok('…and come back with the stroke', b.an.shot === 'coverdrive' && b.an.dir && b.an.dir.region === 'cover', b.an);
  await L.keyboard.press('Escape'); await wsShut();

  console.log('\n— the wagon wheel on: one direction, the wheel\'s');
  await setWheel(true); await sleep(200);
  await L.evaluate(() => recordBall('4')); expRuns += 4;
  await until(async () => (await st()).wheel, 3000, 30);
  s = await st();
  ok('the wagon wheel comes first, the workspace waits', s.wheel && !s.ws, s);
  const fourId = s.id;
  await L.evaluate(() => { const svg = document.getElementById('ww-svg'); const r = svg.getBoundingClientRect(); svg.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + r.width * 0.25, clientY: r.top + r.height * 0.55 })); });
  ok('the shot picked: the quick pitch popup after the wheel, not the workspace', await afterBall(), await st());
  ok('the workspace opened on the four', await openFromCard());
  s = await st();
  ok('…which has the wheel\'s shot', s.wsId === fourId && !!s.shot, s);
  ok('…showing the wheel\'s spot', /wagon wheel/i.test(await text('#dan-dir-read')), await text('#dan-dir-read'));
  await C('[data-resp="aggressive"]');
  b = await ball(fourId);
  ok('a stroke: the direction is the wheel\'s, no second record', !b.an.dir && b.dir && b.dir.src === 'ww', b);
  const before = JSON.stringify(b.shot);
  await tapGround(120, 0.6, 'R');
  b = await ball(fourId);
  ok('a tap on the ground moves the wheel\'s spot (on the rope: a four)', JSON.stringify(b.shot) !== before && !b.an.dir && b.dir.region === 'midwicket', { shot: b.shot, dir: b.dir });
  ok('the server has the wheel\'s spot', await until(async () => { const d = await serverBall(fourId); return d && d.shot && d.shot.zone && JSON.stringify(d.shot) !== before; }, 6000, 100));
  await L.keyboard.press('Escape'); await wsShut();
  await setWheel(false); await sleep(150);

  console.log('\n— keys: a scoring key closes it and scores');
  await L.evaluate(() => recordBall('0'));
  await afterBall();
  await openFromCard();
  const n0 = (await st()).n;
  await L.keyboard.press('1'); expRuns += 1;
  await sleep(350);
  s = await st();
  ok('a "1" key: the workspace goes and the next ball is scored', !s.ws && s.n === n0 + 1 && s.runs === expRuns, { n0, s });
  ok('…its quick pitch popup follows, not the workspace', await afterBall(), await st());

  console.log('\n— a ball scored meanwhile; an undo of its ball');
  await L.evaluate(() => recordBall('0'));
  await afterBall();
  await openFromCard();
  const mine = (await st()).wsId, nM = (await st()).n;
  await tap('0');
  await until(async () => (await st()).n === nM + 1, 6000, 50);
  await sleep(400);
  s = await st();
  ok('a ball from the phone meanwhile: it stays on its own ball', s.ws && s.wsId === mine && s.id !== mine && !s.quick, s);
  await L.evaluate(() => document.getElementById('undo-btn').click());
  await until(async () => (await st()).n === nM, 4000, 50);
  await sleep(300);
  ok('…an undo of the newer ball: still open on its own', (await st()).ws && (await st()).wsId === mine, await st());
  await L.evaluate(() => document.getElementById('undo-btn').click());
  ok('an undo of its own ball: it closes', await wsShut());

  console.log('\n— a wide');
  await L.evaluate(() => recordBall('Wd')); expRuns += 1;
  await afterBall();
  await openFromCard();
  const wdId = (await st()).id;
  ok('the pitch is optional for a wide', /wide/i.test(await text('#dan-pitch-h')), await text('#dan-pitch-h'));
  await C('[data-side="around"]');
  await C('[data-tag="slower"]');
  b = await ball(wdId);
  ok('side + a variation: a wide is complete', b.status.state === 'complete' && !b.pitch, b.status);
  await L.keyboard.press('Enter'); await wsShut();

  console.log('\n— a left-hander');
  await L.evaluate(() => recordBall('3')); expRuns += 3;
  await afterBall();
  await openFromCard();
  const lhId = (await st()).id;
  await C('[data-h="L"]');
  ok('the Left-hand button: the batter is a left-hander', await L.evaluate(() => document.querySelector('#dan-overlay [data-h="L"]').classList.contains('on') || document.querySelector('#dan-overlay [data-h="L"]').getAttribute('aria-pressed') === 'true'));
  await C('[data-resp="controlled"]');
  await L.fill('#dan-shotq', 'pull'); await sleep(120);
  await C('[data-shot="pull"]');
  await tapGround(120, 0.45, 'L');
  b = await ball(lhId);
  ok('…the ground is the left-hander\'s: midwicket on his leg side', b.an.dir && b.an.dir.hand === 'L' && b.an.dir.region === 'midwicket' && b.an.dir.x < 0, b.an.dir);
  await L.keyboard.press('Escape'); await wsShut();

  console.log('\n— a ball from the phone');
  const nPh = (await st()).n;
  await tap('0');
  await until(async () => (await st()).n === nPh + 1, 6000, 50);
  await sleep(800);
  s = await st();
  ok('scored from the phone: nothing opens on the laptop', !s.ws && !s.quick, s);
  ok('…and the ball is not put on a list', !s.due, s);
  const phoneId = s.id;

  console.log('\n— balls an earlier build asked about: they still wait on the card');
  await L.evaluate((ids) => { ids.forEach(id => { const e = state.ballLog.find(b => b.deliveryId === id); if(e) e.analysisDue = 1; }); pmapRender(true); }, [skipped, phoneId]);
  await sleep(300);
  const card = await text('#card-analysis');
  ok('the card under the pitch map says how many wait', /waiting for analysis/i.test(card) && /Review/.test(card), card);
  await L.evaluate(() => document.getElementById('card-analysis').scrollIntoView());
  await L.click('#card-analysis [data-dan-review]');
  ok('Review opens the oldest ball waiting', await wsOpen() && (await st()).wsId === await L.evaluate(() => danWsRef.pending()[0].deliveryId));
  const firstWait = (await st()).wsId;
  ok('…that is the ball skipped with Esc', firstWait === skipped, { firstWait, skipped });
  await C('[data-side="over"]'); await C('[data-tag="outswing"]'); await C('#dan-pitch-q [data-len="full"]'); await C('#dan-pitch-q [data-line="middle"]');
  ok('…its answers kept from before (played and missed)', (await ball(firstWait)).an.response === 'playmiss');
  ok('…now complete', (await ball(firstWait)).status.state === 'complete', (await ball(firstWait)).status);
  await L.keyboard.press('Enter'); await sleep(250);
  s = await st();
  ok('Done goes on to the next ball waiting', s.ws && s.wsId !== firstWait, s);
  await L.keyboard.press('Escape'); await wsShut();

  console.log('\n— the over\'s end: wheel → quick pitch popup → next bowler');
  await setWheel(true); await sleep(150);
  for(let i = 0; i < 8 && (await L.evaluate(() => state.score.balls % 6)) !== 5; i++){
    await L.evaluate(() => { pmapUIRef && pmapUIRef.closeQuick(); closeWagonWheel(); recordBall('0'); });
    await sleep(150);
  }
  await L.evaluate(() => { pmapUIRef && pmapUIRef.closeQuick(); closeWagonWheel(); });
  await sleep(150);
  await L.keyboard.press('4'); expRuns += 4;
  await until(async () => (await st()).wheel, 3000, 30);
  s = await st();
  ok('the last ball: its wagon wheel first', s.wheel && !s.ws && !s.quick, s);
  await L.click('#ww-skip');
  ok('then the quick pitch popup over the next-bowler window, never the workspace', await quickOpen() && (await st()).newover && !(await st()).ws, await st());
  await L.keyboard.press('Escape'); await quickShut();
  ok('…the next bowler is still to be chosen', (await st()).newover);
  await L.evaluate(() => closeNewOverModal());
  await setWheel(false); await sleep(150);

  console.log('\n— a wicket');
  await L.evaluate(() => recordBall('W', { dismissalType: 'Bowled' })); expWkts += 1;
  ok('a wicket ball: the quick pitch popup, not the workspace', await afterBall(), await st());
  await L.evaluate(() => { document.querySelectorAll('.wicket-modal-overlay.show').forEach(m => m.classList.remove('show')); });

  console.log('\n— a reload keeps every answer');
  const saved = await L.evaluate(() => (state.ballLog || []).filter(e => e.analysis).map(e => [e.deliveryId, JSON.stringify(e.analysis)]));
  await sleep(1500);
  await L.reload();
  await L.waitForFunction(() => typeof state !== 'undefined' && (state.ballLog || []).length > 0, null, { timeout: 20000 });
  await sleep(1500);
  const after = await L.evaluate(() => (state.ballLog || []).filter(e => e.analysis).map(e => [e.deliveryId, JSON.stringify(e.analysis)]));
  ok('every analysis is back on its own ball', saved.length > 5 && JSON.stringify(after) === JSON.stringify(saved), { saved: saved.length, after: after.length });
  const onServer = await until(async () => {
    for(const [id, a] of saved){ const d = await serverBall(id); const x = JSON.parse(a); if(!d || !d.analysis || d.analysis.side !== x.side || d.analysis.response !== x.response) return false; }
    return true;
  }, 8000, 200);
  ok('…and the server has each one', !!onServer);

  console.log('\n— switched off while open');
  await L.evaluate(() => recordBall('0'));
  await afterBall();
  await openFromCard();
  await L.evaluate(() => pmapSetOn(false));
  ok('the switch off closes it', await wsShut());
  await L.evaluate(() => recordBall('0')); await sleep(500);
  ok('…and nothing opens after the next ball', !(await st()).ws && !(await st()).quick);
  ok('…the answers already given are kept', (await ball(dotId)).an.side === 'over');

  s = await st();
  ok('the score is exactly what was scored', s.runs === expRuns && s.wkts === expWkts, { s: { runs: s.runs, wkts: s.wkts }, expRuns, expWkts });
  ok('no page errors', !R.errors.length, R.errors);
  await R.browser.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
