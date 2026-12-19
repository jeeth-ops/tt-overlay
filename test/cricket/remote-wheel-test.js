// The wagon wheel on the redesigned phone page (/cricket-remote-next), drawn as
// a ground — in real Chromium against the real server and the real laptop
// panel, paired by the laptop's QR code:
//
//  • the heading (batter, off whom, what the ball was worth), OFF / LEG side
//    on the rim, the 16 regions, the hand and Skip off the ground;
//  • aiming: the region lit, its name over the finger, "lift to save";
//    lifting outside the ground saves nothing;
//  • saved: the laptop gets the spot, the wheel stays a moment with "Change"
//    (above the keys, never on them); Change reopens it for the same ball;
//    the next ball ends it at once;
//  • a FOUR runs along the grass to the rope, a SIX flies over it;
//  • this batter's earlier shots, faint, switchable;
//  • a left-hander's field is mirrored, the off side on the right.
//
//   node test/cricket/remote-wheel-test.js          (both panels; PANEL=cricket-panel3 for one)
//   SHOTS=dir  also saves screenshots of each state there
const path = require('path');
const { rig, sleep, until } = require('./remote-diagnosis/remote-rig.js');

let passed = 0, failed = 0;
function ok(name, cond, info){
  if(cond){ passed++; console.log('  ✅ ' + name); }
  else { failed++; console.log('  ❌ ' + name + (info !== undefined ? '  →  ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); }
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
  const panel = process.env.PANEL;
  const R = await rig({ overs: 30, next: true, panel });
  const { L, Ph, tap } = R;
  // THEME=dark|light: the phone's theme for the first part (the screenshots)
  if(process.env.THEME) await Ph.evaluate((t) => { document.documentElement.dataset.theme = t; }, process.env.THEME);
  const shot = async (name) => { if(process.env.SHOTS) await Ph.screenshot({ path: path.join(process.env.SHOTS, `${panel}-${process.env.THEME || ''}${name}.png`) }); };
  const qEmpty = () => until(async () => (await Ph.evaluate(() => window.__crPhone.queue.length)) === 0, 15000, 30);
  const dock = () => Ph.evaluate(() => { const d = document.getElementById('wwdock'); return { show: d.classList.contains('show'), after: d.classList.contains('after'), op: getComputedStyle(d).opacity, vis: getComputedStyle(d).visibility }; });
  const lastBall = () => L.evaluate(() => { const l = state.ballLog || []; const e = l[l.length - 1]; return e ? { id: e.deliveryId, striker: e.striker, shot: e.shot ? { zone: e.shot.zone, depth: e.shot.depth, x: e.shot.x, y: e.shot.y } : null } : null; });
  const box = () => Ph.locator('#wwdock svg#ww').boundingBox();
  // a point on the wheel, in its own field units (batter at the top, rope at 100)
  const at = async (x, y) => { const b = await box(); return [b.x + (x + 112) / 224 * b.width, b.y + (y + 112) / 224 * b.height]; };
  async function press(x, y){ const [px, py] = await at(x, y); await Ph.mouse.move(px, py); await Ph.mouse.down(); await sleep(60); await Ph.mouse.move(px + 1, py + 1); await sleep(80); }
  async function lift(x, y){ if(x != null){ const [px, py] = await at(x, y); await Ph.mouse.move(px, py); } await Ph.mouse.up(); }
  const foot = () => Ph.evaluate(() => { const l = document.getElementById('wwd-lbl'); const f = l && l.closest('.wwd-foot'); return { cls: f ? f.className : '', text: l ? l.textContent : '', change: !!(f && f.querySelector('.wwd-chg')) }; });
  const wheelOpen = (id) => until(async () => (await Ph.evaluate((id) => { const s = document.querySelector('#wwdock.show svg#ww'); return !!s && (!id || s.dataset.id === id); }, id)), 6000, 50);
  // a run pressed on the phone; its own wheel then (never the last ball's, still fading)
  async function ball(k){
    const before = ((await lastBall()) || {}).id;
    await tap(k); await qEmpty();
    const b = await until(async () => { const x = await lastBall(); return x && x.id !== before ? x : null; }, 6000, 50);
    await wheelOpen(b && b.id);
    await sleep(300);
    return b;
  }

  console.log(`\n— the wheel opens (${panel})`);
  await ball('3');
  const head = await Ph.evaluate(() => ({
    av: document.querySelector('#wwdock .wwd-av').textContent,
    kick: document.querySelector('#wwdock .wwd-t small').textContent,
    who: document.querySelector('#wwdock .wwd-t b').textContent,
    runs: document.querySelector('#wwdock .wwd-runs').textContent,
    rim: [...document.querySelectorAll('#wwdock .wwrim')].map(t => t.textContent),
    zones: document.querySelectorAll('#wwdock .wwz').length, labels: document.querySelectorAll('#wwdock .wwl').length,
    hand: [...document.querySelectorAll('#wwdock .wwd-hand button')].map(b => b.textContent + (b.classList.contains('on') ? '*' : '')),
    skip: !!document.querySelector('#wwdock .wwd-skip'), hist: !!document.querySelector('#wwdock .wwd-hist'),
    hint: document.getElementById('wwd-lbl').textContent
  }));
  ok('heading: the batter, off whom, the over', head.av === 'AR' && /Arav/.test(head.who) && /off Lalit/.test(head.who) && /Over 0\.1/i.test(head.kick), head);
  ok('…and what it was worth (3 runs)', /^3\s*runs$/i.test(head.runs.trim()), head.runs);
  ok('a right-hander: OFF SIDE on the left, LEG SIDE on the right', JSON.stringify(head.rim) === JSON.stringify(['OFF SIDE', 'LEG SIDE']), head.rim);
  ok('the laptop\'s 8 zones × inner / deep, named', head.zones === 16 && head.labels === 16, head);
  ok('RHB / LHB and Skip are there', JSON.stringify(head.hand) === JSON.stringify(['RHB*', 'LHB']) && head.skip, head);
  ok('no earlier shots yet: no switch for them', !head.hist);
  ok('the hint says where to tap, or to score on', /Tap where the ball went/.test(head.hint) && /score the next ball/.test(head.hint), head.hint);
  const geo = await Ph.evaluate(() => {
    const s = document.querySelector('#wwdock svg#ww').getBoundingClientRect();
    const cx = s.left + s.width / 2, cy = s.top + s.height / 2, rope = s.width * 100 / 224;
    const near = (el) => { const r = el.getBoundingClientRect(); const dx = Math.max(r.left - cx, 0, cx - r.right), dy = Math.max(r.top - cy, 0, cy - r.bottom); return Math.hypot(dx, dy) - rope; };
    const pad = document.getElementById('pad').getBoundingClientRect(), d = document.getElementById('wwdock').getBoundingClientRect();
    return { hand: near(document.querySelector('#wwdock .wwd-hand')), skip: near(document.querySelector('#wwdock .wwd-skip')), dockBottom: d.bottom, padTop: pad.top };
  });
  ok('the hand and Skip sit outside the rope (never on the ground)', geo.hand > 0 && geo.skip > 0, geo);
  ok('the wheel is above the scoring keys, never on them', geo.dockBottom <= geo.padTop + 1, geo);
  await shot('1-open');

  console.log('\n— aiming');
  await press(-70, 20);
  const aim = await Ph.evaluate(() => {
    const s = document.querySelector('#wwdock svg#ww');
    // (the wheel is layers: the lit region is on the one under the finger's layer)
    const hot = [...s.parentNode.querySelectorAll('.wwz.hot')].map(p => p.dataset.z + '/' + p.dataset.d);
    return { cls: s.getAttribute('class') || '', hot, t1: (s.querySelector('.aim-c .t1') || {}).textContent, t2: (s.querySelector('.aim-c .t2') || {}).textContent,
      line: !!s.querySelector('.aim-l.run'), finger: !!s.querySelector('.aim-f') };
  });
  ok('the region under the finger is lit (deep cover)', JSON.stringify(aim.hot) === JSON.stringify(['cover/deep']), aim);
  ok('its name floats over the finger: DEEP COVER · OFF SIDE · DEEP', aim.t1 === 'DEEP COVER' && aim.t2 === 'OFF SIDE · DEEP', aim);
  ok('a line from the bat, the finger marked', aim.line && aim.finger && /aiming/.test(aim.cls), aim);
  const f1 = await foot();
  ok('the line under it: "Deep cover · lift to save"', /\baim\b/.test(f1.cls) && /Deep cover/.test(f1.text) && /lift to save/.test(f1.text), f1);
  await shot('2-aiming');
  // (-32, 28): inside cover, clear of its edge with mid-off at 225° — (-30, 30) sat exactly on that line
  await Ph.mouse.move(...(await at(-32, 28)));
  await sleep(80);
  const re = await Ph.evaluate(() => [...document.querySelectorAll('#wwdock .wwz.hot')].map(p => p.dataset.z + '/' + p.dataset.d));
  ok('sliding re-aims (now inner: cover)', JSON.stringify(re) === JSON.stringify(['cover/inner']), re);
  await lift(-108, 108);
  await sleep(250);
  const out = await foot();
  ok('lifted outside the ground: nothing saved, and it says so', /\bbad\b/.test(out.cls) && /nothing saved/.test(out.text) && !(await lastBall()).shot, out);
  ok('…the wheel is still there to tap again', (await dock()).show);

  console.log('\n— saved, then Change');
  const b1 = await lastBall();
  await press(-70, 20); await lift();
  await until(async () => !!(await lastBall()).shot, 5000, 50);
  // the laptop has it; the phone shows it once the laptop's answer is back
  await until(async () => /\bok\b/.test((await foot()).cls), 4000, 30);
  const f2 = await foot();
  ok('saved: "Deep cover — saved" with Change', /\bok\b/.test(f2.cls) && /Deep cover/.test(f2.text) && /saved/.test(f2.text) && f2.change, f2);
  const s1 = (await lastBall()).shot;
  ok('the laptop has the spot (cover / deep)', s1 && s1.zone === 'cover' && s1.depth === 'deep', s1);
  await shot('3-saved');
  await until(async () => !(await L.evaluate(() => document.getElementById('ww-overlay').classList.contains('show'))), 4000, 50);
  await sleep(300);
  const d1 = await dock();
  ok('the laptop closed its wheel; the phone keeps the saved wheel a moment', !d1.show && d1.after && d1.op === '1' && d1.vis === 'visible', d1);
  await Ph.tap('#wwdock .wwd-chg');
  await wheelOpen(b1.id);
  const d2 = await dock();
  ok('Change → the wheel again, for the same ball', d2.show && !d2.after && (await L.evaluate(() => ww && ww.id)) === b1.id, d2);
  await sleep(450);
  await press(40, 75); await lift();
  await until(async () => { const s = (await lastBall()).shot; return !!s && s.zone !== 'cover'; }, 5000, 50);
  const s2 = (await lastBall()).shot;
  ok('the new spot replaced the old one on that ball', s2 && s2.zone === 'midon' && s2.depth === 'deep', s2);

  console.log('\n— the next ball ends the saved wheel; Skip');
  await sleep(200);
  ok('(the saved wheel is up)', (await dock()).after);
  await tap('1');
  await sleep(120);
  const d3 = await dock();
  ok('a run pressed while it is up: the saved wheel goes at once', !d3.after, d3);
  await qEmpty();
  const b2 = await until(async () => { const x = await lastBall(); return x && x.id !== b1.id ? x : null; }, 6000, 50);
  await wheelOpen(b2 && b2.id);
  ok('the 1 run\'s own wheel then (Bhavin, 1 run)', await Ph.evaluate(() => /Bhavin/.test(document.querySelector('#wwdock .wwd-t b').textContent) && /^1\s*run$/i.test(document.querySelector('#wwdock .wwd-runs').textContent.trim())));
  await Ph.tap('#wwdock .wwd-skip');
  await until(async () => !(await dock()).show, 4000, 50);
  ok('Skip: the wheel goes, nothing saved', !(await lastBall()).shot);

  console.log('\n— this batter\'s earlier shots');
  await ball('2');
  const h1 = await Ph.evaluate(() => ({ chip: (document.querySelector('#wwdock .wwd-hist') || {}).textContent || '', on: !!document.querySelector('#wwdock .wwd-hist.on'), dots: document.querySelectorAll('#wwdock .wwh circle').length, shown: getComputedStyle(document.querySelector('#wwdock .wwh')).display }));
  ok('Arav again: his earlier shot is on the field, faint ("1 earlier")', /1 earlier/.test(h1.chip) && h1.on && h1.dots === 1 && h1.shown !== 'none', h1);
  await Ph.tap('#wwdock .wwd-hist');
  const h2 = await Ph.evaluate(() => ({ off: !document.querySelector('#wwdock .wwd-hist.on'), hidden: getComputedStyle(document.querySelector('#wwdock .wwh')).display === 'none', saved: localStorage.getItem('crWwHist') }));
  ok('switched off: hidden, and remembered on this phone', h2.off && h2.hidden && h2.saved === '0', h2);
  await Ph.tap('#wwdock .wwd-hist');
  ok('switched on again', await Ph.evaluate(() => !!document.querySelector('#wwdock .wwd-hist.on') && localStorage.getItem('crWwHist') === null));
  ok('nothing was sent to the laptop for the switch (the wheel is still open there)', await L.evaluate(() => document.getElementById('ww-overlay').classList.contains('show')));
  await press(30, -60); await lift();
  await until(async () => !!(await lastBall()).shot, 5000, 50);
  const t0 = Date.now();
  const gone = await until(async () => { const d = await dock(); return !d.after && !d.show; }, 6000, 100);
  ok('the saved wheel goes by itself a moment later', !!gone && Date.now() - t0 > 2000, Date.now() - t0);

  console.log('\n— FOUR and SIX');
  await ball('4');
  const k4 = await Ph.evaluate(() => ({ runs: document.querySelector('#wwdock .wwd-runs').className + '|' + document.querySelector('#wwdock .wwd-runs').textContent, svg: document.querySelector('#wwdock svg#ww').getAttribute('class') || '', hint: document.getElementById('wwd-lbl').textContent }));
  ok('FOUR: a blue "4 Four" heading, "Tap the boundary it went to"', /\bfour\b/.test(k4.runs) && /4\s*Four/i.test(k4.runs) && /\bfour\b/.test(k4.svg) && /boundary it went to/.test(k4.hint), k4);
  await press(-40, 30);
  const a4 = await Ph.evaluate(() => { const s = document.querySelector('#wwdock svg#ww'); const l = s.querySelector('.aim-l.four'); const e = l ? (l.getAttribute('d') || '').match(/-?[\d.]+/g).slice(-2).map(Number) : []; return { line: !!l, x2: e[0], y2: e[1], mark: (s.querySelector('.aim-n text') || {}).textContent, t2: (s.querySelector('.aim-c .t2') || {}).textContent }; });
  ok('along the grass to the rope, with a "4" mark', a4.line && Math.abs(Math.hypot(a4.x2, a4.y2) - 100) < 0.6 && a4.mark === '4' && /BOUNDARY/.test(a4.t2), a4);
  await shot('4-four-aiming');
  await lift();
  await until(async () => !!(await lastBall()).shot, 5000, 50);
  const s4 = (await lastBall()).shot;
  ok('the laptop has the four on the rope, deep', s4 && s4.depth === 'deep' && Math.abs(Math.hypot(s4.x, s4.y) - 1) < 0.01, s4);
  await shot('5-four-saved');
  await sleep(200);
  await ball('6');
  await press(25, 80);
  const a6 = await Ph.evaluate(() => { const s = document.querySelector('#wwdock svg#ww'); return { svg: s.getAttribute('class') || '', arc: !!s.querySelector('path.aim-l.six'), shadow: !!s.querySelector('.aim-s.six'), mark: (s.querySelector('.aim-n text') || {}).textContent, runs: document.querySelector('#wwdock .wwd-runs').className }; });
  ok('SIX: purple heading, a curve over the rope with its shadow, a "6" mark', /\bsix\b/.test(a6.svg) && /\bsix\b/.test(a6.runs) && a6.arc && a6.shadow && a6.mark === '6', a6);
  await lift();
  await until(async () => !!(await lastBall()).shot, 5000, 50);
  await sleep(150);
  await shot('6-six-saved');

  console.log('\n— a left-hander (the over\'s last ball)');
  await sleep(200);
  await ball('1');
  ok('the over\'s last ball: the steps on top (Shot now, Next bowler next)', await Ph.evaluate(() => document.querySelectorAll('#wwdock .oe li').length === 2));
  await Ph.locator('#wwdock .wwd-hand button', { hasText: 'LHB' }).tap();
  await until(async () => (await Ph.evaluate(() => (document.querySelector('#wwdock svg#ww') || {}).dataset ? document.querySelector('#wwdock svg#ww').dataset.hand : '')) === 'L', 5000, 50);
  await sleep(200);
  const lh = await Ph.evaluate(() => ({ rim: [...document.querySelectorAll('#wwdock .wwrim')].map(t => t.textContent), hand: [...document.querySelectorAll('#wwdock .wwd-hand button')].map(b => b.textContent + (b.classList.contains('on') ? '*' : '')) }));
  ok('LHB: the field mirrored, LEG SIDE on the left', JSON.stringify(lh.rim) === JSON.stringify(['LEG SIDE', 'OFF SIDE']) && JSON.stringify(lh.hand) === JSON.stringify(['RHB', 'LHB*']), lh);
  await press(70, 20);
  const al = await Ph.evaluate(() => ({ t1: (document.querySelector('#wwdock .aim-c .t1') || {}).textContent, t2: (document.querySelector('#wwdock .aim-c .t2') || {}).textContent }));
  ok('…the off side on the right: DEEP COVER · OFF SIDE', al.t1 === 'DEEP COVER' && /^OFF SIDE/.test(al.t2), al);
  await shot('7-left-hander');
  await lift();
  await until(async () => !!(await lastBall()).shot, 5000, 50);
  const sl = (await lastBall()).shot;
  ok('the laptop names it the same: cover, for a left-hander', sl && sl.zone === 'cover', sl);
  const bw = await until(async () => { const d = await dock(); const sh = await Ph.evaluate(() => document.getElementById('sheet').classList.contains('show') ? (document.querySelector('#sheet-body h3') || {}).textContent : ''); return !d.show && !d.after && /bowler|over/i.test(sh) ? sh : null; }, 6000, 100);
  ok('then the bowler step; the saved wheel makes way for it at once', !!bw, bw);
  // the next bowler, on the laptop
  await L.evaluate(() => { if(document.getElementById('newover-modal-overlay').classList.contains('show')){ closeNewOverModal(); setLiveBowler('Manav', 'b2'); renderPanel(); } });
  await until(async () => !(await R.laptopOpen()).some(id => id !== 'auto-card-modal-overlay'), 6000, 100);
  await sleep(600);

  console.log('\n— light theme');
  await sleep(200);
  await Ph.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await ball('2');
  await press(-50, -40);
  await shot('8-light-aiming');
  await lift();
  await until(async () => !!(await lastBall()).shot, 5000, 50);
  await shot('9-light-saved');

  ok('no page errors on the phone or the laptop', !R.errors.length, R.errors);
  console.log(`\n${passed} passed, ${failed} failed`);
  await R.browser.close();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
