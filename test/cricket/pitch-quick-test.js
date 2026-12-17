// The laptop's quick pitch popup (Bowler Type & Pitch Map on) — in real
// Chromium against the real server and the real laptop panel:
//
//  • switch off: no popup after a ball, ever;
//  • a dot ball: the popup opens by itself; a click on the pitch saves that
//    ball's spot (ball log and server, by its delivery id) and it closes;
//  • a scoring shot with the wagon wheel on: the wheel first, the popup only
//    once the wheel is answered (picked or skipped);
//  • the easy buttons: a length, then a line — saved in the middle of that
//    zone; a length alone saves nothing; Full toss; on a marked ball one
//    button changes just its half (also on the card under the bowler card);
//  • Esc skips; a scoring key skips AND scores the next ball; a newer ball or
//    an undo closes it; a ball from the phone never opens it on the laptop;
//  • over's end: wheel → pitch → the next bowler; a wicket: the popup too;
//  • the score is exactly what was scored, no page errors.
//
//   node test/cricket/pitch-quick-test.js          (both panels; PANEL=cricket-panel3 for one)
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
  const R = await rig({ overs: 30, next: true, panel, proxy: true });
  const { L, tap, mem } = R;
  await L.setViewportSize({ width: 1440, height: 900 });

  const st = () => L.evaluate(() => {
    const log = state.ballLog || [], last = log[log.length - 1] || {};
    return {
      quick: !!(typeof pmapUIRef !== 'undefined' && pmapUIRef && pmapUIRef.quickOpen()),
      wheel: document.getElementById('ww-overlay').classList.contains('show'),
      newover: !!document.querySelector('#newover-modal-overlay.show'),
      n: log.length, id: last.deliveryId || null, pitch: last.pitch || null, shot: last.shot ? last.shot.zone : null,
      runs: state.score.runs, wkts: state.score.wickets
    };
  });
  const quickOpen = () => until(async () => (await st()).quick, 3000, 30);
  const quickShut = () => until(async () => !(await st()).quick, 3000, 30);
  const serverPitch = async (id) => { const d = await mem.collection('balls').findOne({ ballUid: id }); return d ? (d.pitch || null) : undefined; };
  const setWheel = (on) => L.evaluate((on) => {
    const c = document.getElementById('ms-wagon');
    if(c){ c.checked = on; c.dispatchEvent(new Event('change', { bubbles: true })); } else { state.wagonWheelOn = on; pushState(true); }
  }, on);
  // a click on the popup's pitch at (metres across from the middle stump, metres from the stumps)
  const clickPitch = async (x, y) => {
    // the popup springs in (0.4 s): measure once it has settled
    await until(() => L.evaluate(() => { const sh = document.querySelector('#pmap-quick-overlay .pmap-sheet'); return sh && !sh.getAnimations().some(a => a.playState === 'running'); }), 3000, 30);
    const p = await L.evaluate(([x, y]) => {
      const svg = document.querySelector('#pmap-q-pitch svg'), r = svg.getBoundingClientRect(), vb = PitchMap.viewBox('batting', true);
      const s = Math.min(r.width / vb.w, r.height / vb.h), ox = r.left + (r.width - vb.w * s) / 2, oy = r.top + (r.height - vb.h * s) / 2;
      const [u, v] = PitchMap.toView(x, y);
      return [ox + (u - vb.x) * s, oy + (v - vb.y) * s];
    }, [x, y]);
    await L.mouse.click(p[0], p[1]);
  };
  let expRuns = 0, expWkts = 0;

  console.log('\n— switch off: no popup');
  await setWheel(false);
  await L.evaluate(() => recordBall('0')); await sleep(400);
  ok('the pitch map off: no popup after a ball', !(await st()).quick);

  console.log('\n— a dot ball (wagon wheel off)');
  await L.evaluate(() => pmapSetOn(true)); await sleep(300);
  await L.evaluate(() => recordBall('0'));
  ok('the popup opens by itself after the ball', await quickOpen());
  const kick = await L.textContent('#pmap-q-kick');
  ok('it names the ball: over, bowler and batter', /Over 0\.2/.test(kick), kick);
  ok('…and what happened', /dot/i.test(await L.textContent('#pmap-q-res')));
  ok('every length a button, Full toss too, and seven lines', (await L.$$('#pmap-quick-overlay [data-q-len]')).length === 6 && !!(await L.$('#pmap-quick-overlay [data-pmap-ft]')) && (await L.$$('#pmap-quick-overlay [data-q-line]')).length === 7);
  let s = await st();
  const dotId = s.id;
  await clickPitch(-0.3, 7);
  await sleep(150);
  s = await st();
  ok('a click saves where it pitched on that ball', s.pitch && s.pitch.length === 'good' && s.pitch.line === 'outoff', s.pitch);
  ok('…and shows ✓ saved', /saved/.test(await L.textContent('#pmap-q-read')));
  ok('…then the popup closes by itself', await quickShut());
  ok('the server has it by the ball\'s id', await until(async () => { const p = await serverPitch(dotId); return p && p.length === 'good'; }, 6000, 100));

  console.log('\n— a scoring shot with the wagon wheel on');
  await setWheel(true); await sleep(200);
  await L.evaluate(() => recordBall('1')); expRuns += 1;
  await until(async () => (await st()).wheel, 3000, 30);
  s = await st();
  ok('the wagon wheel comes first, the popup waits', s.wheel && !s.quick, s);
  const runId = s.id;
  await L.click('#ww-skip');
  ok('the wheel skipped: now the popup', await quickOpen());
  await L.click('#pmap-quick-overlay [data-q-len="short"]'); await sleep(150);
  s = await st();
  ok('a length alone saves nothing yet', !s.pitch && s.quick, s);
  ok('…and asks for the line', /pick the line/i.test(await L.textContent('#pmap-q-read')));
  await L.click('#pmap-quick-overlay [data-q-line="leg"]'); await sleep(150);
  s = await st();
  ok('length + line: saved in the middle of that zone', s.pitch && s.pitch.length === 'short' && s.pitch.line === 'leg' && s.pitch.y === 11, s.pitch);
  ok('…on the shot ball, by its id', s.id === runId);
  await quickShut();

  console.log('\n— a picked shot, then Full toss');
  await L.evaluate(() => recordBall('2')); expRuns += 2;
  await until(async () => (await st()).wheel, 3000, 30);
  await L.evaluate(() => { const svg = document.getElementById('ww-svg'); const r = svg.getBoundingClientRect(); svg.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + r.width * 0.3, clientY: r.top + r.height * 0.3 })); });
  ok('the shot picked: the popup after the wheel', await quickOpen());
  await L.click('#pmap-quick-overlay [data-pmap-ft]'); await sleep(150);
  s = await st();
  ok('Full toss saved, and the shot kept', s.pitch && s.pitch.ft === true && !!s.shot, s);
  await quickShut();

  console.log('\n— keys: Esc skips; a scoring key skips and scores');
  await L.evaluate(() => recordBall('0'));
  await quickOpen();
  await L.keyboard.press('Escape');
  s = await st();
  ok('Esc closes it, nothing saved', !s.quick && !s.pitch, s);
  await L.evaluate(() => recordBall('0'));
  await quickOpen();
  const n0 = (await st()).n;
  await L.keyboard.press('0');
  await sleep(300);
  s = await st();
  ok('a "0" key: the popup goes and the next ball is scored', s.n === n0 + 1, { n0, s });
  ok('…whose own popup opens', await quickOpen());

  console.log('\n— a newer ball or an undo closes it');
  const before = (await st()).id;
  await L.evaluate(() => recordBall('0'));
  await sleep(300);
  s = await st();
  ok('a newer ball: the popup is for the new ball', s.quick && s.id !== before && (await L.textContent('#pmap-q-kick')).includes(s.id ? '' : ''));
  await L.evaluate(() => document.getElementById('undo-btn').click());
  ok('undo: the popup closes', await quickShut());

  console.log('\n— a ball from the phone');
  await L.evaluate(() => { pmapUIRef && pmapUIRef.closeQuick(); });
  await tap('0');
  await until(async () => (await st()).n >= 1 && (await L.evaluate(() => typeof window.__crRemoteCmd === 'number')), 6000, 50);
  await sleep(800);
  s = await st();
  ok('scored from the phone: no popup on the laptop', !s.quick, s);

  console.log('\n— the card under the bowler card: the same buttons');
  await L.evaluate(() => { const c = document.getElementById('card-pitch'); c.scrollIntoView(); });
  await L.click('#card-pitch [data-q-len="yorker"]'); await sleep(100);
  ok('card: a length alone saves nothing', !(await st()).pitch);
  await L.click('#card-pitch [data-q-line="off"]'); await sleep(150);
  s = await st();
  ok('card: length + line saved', s.pitch && s.pitch.length === 'yorker' && s.pitch.line === 'off', s.pitch);
  await L.click('#card-pitch [data-q-len="good"]'); await sleep(150);
  s = await st();
  ok('card: on a marked ball, one button changes just the length', s.pitch && s.pitch.length === 'good' && s.pitch.line === 'off', s.pitch);

  console.log('\n— the over\'s end: wheel → pitch → next bowler');
  // finish the over from the keyboard (the first scored keys close each popup)
  for(let i = 0; i < 6 && (await L.evaluate(() => state.score.balls)) !== 5; i++){
    await L.evaluate(() => { pmapUIRef && pmapUIRef.closeQuick(); closeWagonWheel(); recordBall('0'); });
    await sleep(150);
  }
  await L.evaluate(() => { pmapUIRef && pmapUIRef.closeQuick(); });
  await L.keyboard.press('4'); expRuns += 4;
  await until(async () => (await st()).wheel, 3000, 30);
  s = await st();
  ok('the last ball: its wagon wheel, the popup waits', s.wheel && !s.quick);
  await L.click('#ww-skip');
  ok('then the popup, over the next-bowler window', await quickOpen() && (await st()).newover);
  await L.click('#pmap-quick-overlay [data-q-len="full"]'); await L.click('#pmap-quick-overlay [data-q-line="middle"]');
  await quickShut();
  s = await st();
  ok('saved, and the next bowler is still to be chosen', s.pitch && s.pitch.length === 'full' && s.newover, s);
  await L.evaluate(() => closeNewOverModal());

  console.log('\n— a wicket');
  await L.evaluate(() => recordBall('W', { dismissalType: 'Bowled' })); expWkts += 1;
  ok('a wicket ball: the popup too', await quickOpen());
  await L.keyboard.press('Escape');

  console.log('\n— switched off while open');
  await L.evaluate(() => { document.querySelectorAll('.wicket-modal-overlay.show').forEach(m => m.classList.remove('show')); recordBall('0'); });
  await quickOpen();
  await L.evaluate(() => pmapSetOn(false));
  ok('the switch off closes it', await quickShut());

  s = await st();
  ok('the score is exactly what was scored', s.runs === expRuns && s.wkts === expWkts, { s, expRuns, expWkts });
  ok('no page errors', !R.errors.length, R.errors);
  await R.browser.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
