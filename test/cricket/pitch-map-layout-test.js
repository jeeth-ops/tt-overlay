// The pitch map stays on screen, the right size, and answers a finger — on
// the phone (/cricket-remote-next) and on the laptop — in real Chromium
// against the real server and the real laptop panel, paired by the QR:
//
//  • the phone's "Where did it pitch?" sheet at 320–430 px wide: the pitch
//    at least half the screen's height, in the pitch's own shape (never
//    stretched), wholly on screen, Done on screen; on its side (landscape)
//    and on a tablet too;
//  • turned back and forth while open: the same size each way, every time;
//  • opened and closed 30 times: drawn every time, one drawing at a time;
//  • a ball scored on the laptop while it is open: the same drawing, the
//    same size (nothing redrawn from scratch);
//  • a finger lands where it is put (metres in, metres saved); a second
//    finger while the first is down is not a second mark;
//  • the laptop's "Over Complete" popup takes the sheet: answered, the pitch
//    comes back;
//  • the line drops and comes back, the tab goes to the background and
//    back: the pitch is still there (it used to vanish until a reload);
//  • the pitch docked above the keys after a ball from the phone follows a
//    turn of the phone and a shorter screen (keyboard / address bar) — never
//    over a scoring key;
//  • /pitch-map.js failing or hanging: tried again by itself (bounded), and
//    after the last try a Retry that works; scoring is never held up;
//  • the old phone page (/cricket-remote): what it showed stays shown while
//    the line comes back (it went blank for a moment);
//  • the laptop at 1366×768 and 1920×1080: the quick pitch popup and the
//    full Pitch Map on screen, a click saved where it was made; a pitch card
//    that is made again is filled in at once.
//
//   node test/cricket/pitch-map-layout-test.js          (both panels; PANEL=cricket-panel3 for one)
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
  const { L, Ph, ppx, tap } = R;
  const AR = 274 / 343.2;   // the batting half with the length names (PitchMap.viewBox('batting', true))

  // ---- the laptop
  const ballLog = () => L.evaluate(() => (state.ballLog || []).map(e => ({ id: e.deliveryId, over: e.over, pitch: e.pitch || null })));
  const lastBall = async () => { const l = await ballLog(); return l[l.length - 1] || null; };
  const byId = async (id) => (await ballLog()).find(b => b.id === id) || null;
  const laptopBall = async (k) => {
    const before = ((await lastBall()) || {}).id;
    await L.evaluate((k) => document.querySelector(`button[data-ball="${k}"]`).click(), k);
    await until(async () => { const b = await lastBall(); return b && b.id !== before; }, 6000, 40);
    await sleep(350);
    await L.evaluate(() => { try{ pmapUI().closeSheet(); }catch(e){} });
    await L.keyboard.press('Escape');   // the laptop's own quick pitch popup: skipped
    await sleep(150);
  };
  await L.evaluate(() => pmapSetOn(true));
  await L.evaluate(() => { const c = document.getElementById('ms-wagon'); if(c){ c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); } else { state.wagonWheelOn = false; pushState(true); } });
  await sleep(300);
  for(const k of ['1', '0', '2']) await laptopBall(k);
  await until(() => Ph.evaluate(() => !document.getElementById('pmrow').hidden), 8000, 40);

  // ---- the phone
  const isPitchSheet = () => Ph.evaluate(() => document.getElementById('sheet').classList.contains('show') && /Where did it pitch/.test((document.querySelector('#sheet-body h3') || {}).textContent || ''));
  const geo = () => Ph.evaluate(() => {
    const vv = window.visualViewport, vh = vv ? vv.height : innerHeight, vw = vv ? vv.width : innerWidth;
    const sheet = document.getElementById('sheet'), svg = document.querySelector('#pms-pitch svg.pmap-svg');
    const r = svg ? svg.getBoundingClientRect() : null;
    const done = document.querySelector('#sheet-body [data-pm="done"]'), dr = done ? done.getBoundingClientRect() : null;
    return { open: sheet.classList.contains('show'), vw, vh, w: r ? r.width : 0, h: r ? r.height : 0,
      inView: !!r && r.top >= -0.5 && r.left >= -0.5 && r.bottom <= vh + 0.5 && r.right <= vw + 0.5,
      done: !!dr && dr.top >= 0 && dr.bottom <= vh + 0.5, svgs: document.querySelectorAll('#pms-pitch svg.pmap-svg').length,
      views: document.querySelectorAll('.pmap-view').length };
  });
  // the sheet slides up (.44 s): measured once it has stopped, the pitch where it was a frame ago
  const settle = () => until(() => Ph.evaluate(() => new Promise((res) => {
    const sheet = document.getElementById('sheet'), svg = document.querySelector('#pms-pitch svg.pmap-svg');
    if(!svg || !sheet.classList.contains('show')) return res(false);
    const read = () => { const b = svg.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(v => Math.round(v)).join(); };
    const before = read();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const moving = sheet.getAnimations().some(a => a.playState !== 'finished');
      const t = getComputedStyle(sheet).transform;
      res(!moving && (t === 'none' || t === 'matrix(1, 0, 0, 1, 0, 0)') && read() === before);
    }));
  })), 6000, 30);
  async function openSheet(){
    await Ph.tap('#pmrow');
    await until(isPitchSheet, 4000, 30);
    await until(() => Ph.evaluate(() => !!document.querySelector('#pms-pitch svg.pmap-svg')), 9000, 30);
    await settle();
  }
  async function closeSheet(){
    await Ph.tap('#sheet-body [data-pm="done"]');
    await until(async () => !(await isPitchSheet()), 4000, 30);
  }
  const shapeOk = (g) => g.w > 0 && g.h > 0 && Math.abs(g.w / g.h - AR) / AR < 0.02;
  const half = (g) => g.h >= g.vh * 0.5 - 0.5;
  const pct = (g) => Math.round(g.h * 100 / g.vh) + '% of ' + Math.round(g.vh) + ' px (' + Math.round(g.w) + '×' + Math.round(g.h) + ')';

  // ---------------------------------------------------------------- sizes
  console.log(`\n— the pitch sheet on phones (${panel})`);
  const sizes = {};
  for(const [w, h] of [[320, 568], [360, 740], [375, 667], [390, 844], [412, 915], [430, 932]]){
    await Ph.setViewportSize({ width: w, height: h }); await sleep(200);
    await openSheet();
    const g = await geo();
    sizes[w + 'x' + h] = g;
    ok(`${w}×${h}: the pitch is at least half the screen's height — ${pct(g)}`, half(g), g);
    ok(`${w}×${h}: …in the pitch's own shape, wholly on screen, Done on screen`, shapeOk(g) && g.inView && g.done, g);
    await closeSheet();
  }
  console.log(`\n— on its side, and on a tablet`);
  for(const [w, h, what] of [[740, 360, 'phone on its side'], [915, 412, 'phone on its side'], [768, 1024, 'tablet'], [1024, 768, 'tablet on its side']]){
    await Ph.setViewportSize({ width: w, height: h }); await sleep(200);
    await openSheet();
    const g = await geo();
    sizes[w + 'x' + h] = g;
    ok(`${w}×${h} (${what}): the pitch at least half the height, its own shape, on screen, Done on screen — ${pct(g)}`, half(g) && shapeOk(g) && g.inView && g.done, g);
    await closeSheet();
  }

  console.log(`\n— turned while open, back and forth`);
  await Ph.setViewportSize({ width: 412, height: 915 }); await sleep(200);
  await openSheet();
  let turnsOk = true; const turnInfo = [];
  for(let i = 0; i < 4; i++){
    for(const [w, h] of [[915, 412], [412, 915]]){
      await Ph.setViewportSize({ width: w, height: h }); await sleep(120); await settle();
      const g = await geo(), want = sizes[w + 'x' + h];
      const same = Math.abs(g.h - want.h) <= 1.5 && Math.abs(g.w - want.w) <= 1.5;
      if(!(same && g.inView && g.done && g.svgs === 1)){ turnsOk = false; turnInfo.push({ w, h, got: [g.w, g.h], want: [want.w, want.h], inView: g.inView, done: g.done }); }
    }
  }
  ok('8 turns: the pitch the same size each way as when opened that way, on screen, one drawing', turnsOk, turnInfo);

  // ---------------------------------------------------------------- live updates
  console.log(`\n— a ball scored on the laptop while the sheet is open`);
  await Ph.evaluate(() => { document.querySelector('#pms-pitch svg.pmap-svg').__probe = 1; });
  const g0 = await geo();
  await laptopBall('0');
  await sleep(500);
  const g1 = await geo();
  ok('the sheet stays, with the very same drawing (not made again) and the same size',
    (await isPitchSheet()) && (await Ph.evaluate(() => (document.querySelector('#pms-pitch svg.pmap-svg') || {}).__probe === 1)) && Math.abs(g1.h - g0.h) <= 1, { g0, g1 });

  // ---------------------------------------------------------------- a finger
  console.log(`\n— a finger lands where it is put`);
  const at = (x, y) => Ph.evaluate(([x, y]) => {
    const svg = document.querySelector('#pms-pitch svg.pmap-svg'), PM = window.PitchMap;
    const r = svg.getBoundingClientRect(), vb = PM.viewBox('batting', true);
    const s = Math.min(r.width / vb.w, r.height / vb.h);
    const ox = r.left + (r.width - vb.w * s) / 2, oy = r.top + (r.height - vb.h * s) / 2;
    const [u, v] = PM.toView(x, y);
    return [ox + (u - vb.x) * s, oy + (v - vb.y) * s];
  }, [x, y]);
  await L.evaluate(() => { window.__pmMarks = 0; const o = pmapRemoteMark; pmapRemoteMark = function(c){ window.__pmMarks++; return o(c); }; });
  const target = await lastBall();
  // (the sheet marks the newest ball; once marked it closes by itself)
  let [px, py] = await at(-0.5, 6.0);
  await Ph.touchscreen.tap(px, py);
  const saved = await until(async () => { const b = await byId(target.id); return b && b.pitch && !b.pitch.ft ? b.pitch : null; }, 6000, 40);
  // x is stored as the bowler sees it; the striker here is a right-hander, drawn as such
  ok('a tap at 0.5 m off the middle-stump line, 6 m down, is saved there (±6 cm, ±10 cm)',
    !!saved && Math.abs(saved.x - (-0.5)) <= 0.06 && Math.abs(saved.y - 6.0) <= 0.1, saved);
  ok('…one tap, one mark', (await L.evaluate(() => window.__pmMarks)) === 1, await L.evaluate(() => window.__pmMarks));
  await until(async () => !(await isPitchSheet()), 4000, 30);
  await laptopBall('1');
  await openSheet();
  const t2 = await lastBall();
  const a = await at(0.3, 8.5), b = await at(-1.0, 3.0);
  await L.evaluate(() => { window.__pmMarks = 0; });
  const cdp = await Ph.context().newCDPSession(Ph);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: a[0], y: a[1], id: 1 }] });
  await sleep(60);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: a[0], y: a[1], id: 1 }, { x: b[0], y: b[1], id: 2 }] });
  await sleep(60);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [{ x: a[0], y: a[1], id: 1 }] });
  await sleep(60);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const saved2 = await until(async () => { const x = await byId(t2.id); return x && x.pitch && !x.pitch.ft ? x.pitch : null; }, 6000, 40);
  await sleep(600);
  ok('a second finger while the first is down: one mark, where the first finger was',
    !!saved2 && (await L.evaluate(() => window.__pmMarks)) === 1 && Math.abs(saved2.x - 0.3) <= 0.06 && Math.abs(saved2.y - 8.5) <= 0.1, { saved2, marks: await L.evaluate(() => window.__pmMarks) });
  await until(async () => !(await isPitchSheet()), 4000, 30);

  // ---------------------------------------------------------------- 30 times
  console.log(`\n— opened and closed 30 times`);
  await Ph.setViewportSize({ width: 390, height: 844 }); await sleep(200);
  let cyclesOk = 0; const cycleBad = [];
  for(let i = 0; i < 30; i++){
    await openSheet();
    const g = await geo(), want = sizes['390x844'];
    if(g.svgs === 1 && g.views <= 2 && g.inView && Math.abs(g.h - want.h) <= 1.5) cyclesOk++; else cycleBad.push({ i, g });
    await closeSheet();
  }
  ok('30 of 30: drawn at once, the same size, on screen, one drawing at a time', cyclesOk === 30, cycleBad.slice(0, 3));

  // ---------------------------------------------------------------- the laptop's popup
  console.log(`\n— the laptop's "Over Complete" takes the sheet`);
  await openSheet();
  const balls = await L.evaluate(() => state.score.balls);
  for(let i = balls % 6; i < 6; i++) await laptopBall('0');
  await until(async () => /Over Complete/.test(await Ph.evaluate(() => (document.querySelector('#sheet-body h3') || {}).textContent || '')), 6000, 40);
  ok('the laptop\'s popup is answered first (it has the sheet)', /Over Complete/.test(await Ph.evaluate(() => (document.querySelector('#sheet-body h3') || {}).textContent || '')));
  await L.evaluate(() => { closeNewOverModal(); setLiveBowler('Manav', 'b2'); });
  const back = await until(async () => (await isPitchSheet()) && (await Ph.evaluate(() => !!document.querySelector('#pms-pitch svg.pmap-svg'))), 6000, 40);
  ok('…answered on the laptop: the pitch being marked comes back', !!back);
  await settle();

  // ---------------------------------------------------------------- six balls in the sheet
  console.log(`\n— six balls to pick from`);
  const picked = () => Ph.evaluate(() => {
    const row = document.getElementById('pms-balls'), c = row && row.querySelector('button.on'); if(!c) return null;
    const cr = row.getBoundingClientRect(), r = c.getBoundingClientRect();
    return { n: row.children.length, inView: r.left >= cr.left - 0.5 && r.right <= cr.right + 0.5 && r.right <= innerWidth + 0.5, more: row.scrollWidth > row.clientWidth + 1, edge: row.classList.contains('more-l') || row.classList.contains('more-r'), text: c.textContent.trim() };
  });
  for(const [w, h] of [[390, 844], [320, 568], [360, 740]]){
    await Ph.setViewportSize({ width: w, height: h }); await sleep(400);
    const pk = await picked();
    ok(`${w}×${h}: the picked ball's chip (${pk && pk.text}) in view among ${pk && pk.n}${pk && pk.more ? ', the row scrolls and its edge shows there are more' : ''}`, !!pk && pk.n === 6 && pk.inView && (!pk.more || pk.edge), pk);
  }
  await Ph.setViewportSize({ width: 390, height: 844 }); await sleep(300);
  await settle();

  // ---------------------------------------------------------------- the line, the tab
  console.log(`\n— the line drops, the tab goes away`);
  ppx.kill(); await sleep(200); ppx.drop(2500);
  await sleep(600);
  await until(() => Ph.evaluate(() => window.__crPhone.state()[1] === 'Synced'), 20000, 100);
  await sleep(800);
  ok('the line came back: the pitch sheet is still open and drawn, the score-card row still there',
    (await isPitchSheet()) && (await Ph.evaluate(() => !!document.querySelector('#pms-pitch svg.pmap-svg') && !document.getElementById('pmrow').hidden)));
  await Ph.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await sleep(400);
  await Ph.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await sleep(1200);
  const gv = await geo();
  ok('the tab away and back: still open, drawn, the same size', (await isPitchSheet()) && gv.svgs === 1 && Math.abs(gv.h - sizes['390x844'].h) <= 1.5, gv);
  await closeSheet();

  // ---------------------------------------------------------------- the dock
  console.log(`\n— the pitch docked above the keys (a ball from the phone)`);
  const dock = () => Ph.evaluate(() => {
    const vv = window.visualViewport, vh = vv ? vv.height : innerHeight, vw = vv ? vv.width : innerWidth;
    const d = document.getElementById('pmdock'), svg = d.querySelector('svg.pmap-svg'), pad = document.getElementById('pad').getBoundingClientRect();
    const r = d.getBoundingClientRect(), s = svg ? svg.getBoundingClientRect() : null;
    const over = r.bottom > pad.top + 1 && r.right > pad.left + 1 && r.top < pad.bottom && r.left < pad.right;
    const f = d.querySelector('.pmd-field'), fr = f ? f.getBoundingClientRect() : null;
    return { show: d.classList.contains('show'), vh, w: s ? s.width : 0, h: s ? s.height : 0, over, cls: d.className, dock: [r.width, r.height].map(Math.round), field: fr ? [fr.width, fr.height].map(Math.round) : null,
      inView: !!s && s.top >= -0.5 && s.bottom <= vh + 0.5 && s.right <= vw + 0.5, inDock: !!s && s.top >= r.top - 0.5 && s.bottom <= r.bottom + 0.5 && s.right <= r.right + 0.5 };
  });
  await Ph.setViewportSize({ width: 412, height: 915 }); await sleep(200);
  await Ph.evaluate(() => { document.getElementById('v-score').scrollTop = 0; });
  await sleep(200);
  await tap('0');
  await until(async () => { const d = await dock(); return d.show && d.h > 0; }, 8000, 40);
  await sleep(400);
  let d = await dock();
  ok(`412×915: docked above the keys, the pitch in the dock and on screen, its own shape, at least 300 px — ${Math.round(d.h)} px, ${Math.round(d.h * 100 / d.vh)}% of the screen`,
    d.show && !d.over && d.inView && d.inDock && d.h >= 300 && Math.abs(d.w / d.h - AR) / AR < 0.02, d);
  await Ph.setViewportSize({ width: 915, height: 412 }); await sleep(500);
  d = await dock();
  ok('turned on its side: the dock moves beside the keys, the pitch still wholly on screen', d.show && !d.over && d.inView && d.inDock, d);
  await Ph.setViewportSize({ width: 412, height: 915 }); await sleep(500);
  d = await dock();
  ok('turned back: above the keys again', d.show && !d.over && d.inView && d.inDock, d);
  await Ph.setViewportSize({ width: 412, height: 700 }); await sleep(500);
  d = await dock();
  ok('a shorter screen (keyboard / address bar): the dock shrinks with it — never over a key', d.show && !d.over && d.inView && d.inDock, d);
  await Ph.setViewportSize({ width: 412, height: 915 }); await sleep(300);
  await Ph.tap('#pmdock [data-pm="done"]');
  await until(() => Ph.evaluate(() => !document.getElementById('pmdock').classList.contains('show')), 4000, 30);
  // the score card scrolled to its end on a Pixel 7 (412 × 839): the keys high up, too little room above
  // them for a pitch to aim at (the old dock drew it 122 × 201 px there)
  await Ph.setViewportSize({ width: 412, height: 839 }); await sleep(300);
  await Ph.evaluate(() => { const v = document.getElementById('v-score'); v.scrollTop = v.scrollHeight; });
  await sleep(300);
  const padTop = await Ph.evaluate(() => Math.round(document.getElementById('pad').getBoundingClientRect().top));
  await tap('0');
  const inSheet = await until(async () => (await isPitchSheet()) && (await Ph.evaluate(() => !!document.querySelector('#pms-pitch svg.pmap-svg'))), 8000, 40);
  await settle();
  const gs = await geo();
  ok(`the keys scrolled up (keys at ${padTop} px: room above them for a pitch under 240 px): the step comes in the sheet instead — ${pct(gs)}`,
    !!inSheet && !(await Ph.evaluate(() => document.getElementById('pmdock').classList.contains('show'))) && half(gs) && gs.inView, { gs, padTop });
  await Ph.tap('#sheet-body [data-pm="done"]');
  await until(async () => !(await isPitchSheet()), 4000, 30);
  await Ph.evaluate(() => { document.getElementById('v-score').scrollTop = 0; });
  await Ph.setViewportSize({ width: 412, height: 915 }); await sleep(300);

  // ---------------------------------------------------------------- loading
  console.log(`\n— /pitch-map.js failing or hanging`);
  const reloadPhone = async () => {
    await Ph.reload();
    await until(() => Ph.evaluate(() => window.__crPhone && window.__crPhone.state()[1] === 'Synced'), 20000, 50);
    await until(() => Ph.evaluate(() => !document.getElementById('pmrow').hidden), 8000, 40);
  };
  let calls = 0;
  await Ph.route('**/pitch-map.js*', (r) => { calls++; return calls <= 2 ? r.abort('connectionreset') : r.continue(); });
  await reloadPhone();
  await Ph.tap('#pmrow');
  const healed = await until(() => Ph.evaluate(() => !!document.querySelector('#pms-pitch svg.pmap-svg')), 12000, 50);
  ok('the first two tries fail: it loads on the third by itself — no Retry needed', !!healed && calls === 3, { calls });
  await closeSheet();
  await Ph.unroute('**/pitch-map.js*');
  calls = 0;
  await Ph.route('**/pitch-map.js*', (r) => { calls++; if(calls === 1) return; return r.continue(); });   // the first never answers
  await reloadPhone();
  await Ph.tap('#pmrow');
  const spinner = await Ph.evaluate(() => !!document.querySelector('#pms-pitch .pms-spin'));
  const hung = await until(() => Ph.evaluate(() => !!document.querySelector('#pms-pitch svg.pmap-svg')), 14000, 50);
  ok('a try that hangs: a spinner meanwhile, then tried again — drawn', spinner && !!hung && calls === 2, { spinner, calls });
  await closeSheet();
  await Ph.unroute('**/pitch-map.js*');
  await Ph.route('**/pitch-map.js*', (r) => r.abort('connectionreset'));
  await reloadPhone();
  await Ph.tap('#pmrow');
  const retry = await until(() => Ph.evaluate(() => !!document.querySelector('#pms-pitch [data-pm="retry"]')), 20000, 50);
  const room = await Ph.evaluate(() => document.getElementById('pms-pitch').getBoundingClientRect().height);
  ok('every try fails: a Retry in the pitch\'s place, which keeps the pitch\'s room', !!retry && room >= 300, { room });
  // (the sheet covers the keys, as always: Done, a run, and the pitch again)
  await closeSheet();
  const before = (await lastBall()).id;
  await tap('1');
  const scored = await until(async () => { const b = await lastBall(); return b && b.id !== before; }, 6000, 40);
  ok('…scoring carries on meanwhile (a run from the phone counts)', !!scored);
  await Ph.evaluate(() => { const b = document.querySelector('#pmdock.show [data-pm="done"]'); if(b) b.click(); });
  await sleep(300);
  await Ph.unroute('**/pitch-map.js*');
  if(!(await isPitchSheet())) await Ph.tap('#pmrow');
  await until(() => Ph.evaluate(() => !!document.querySelector('#pms-pitch [data-pm="retry"], #pms-pitch svg.pmap-svg')), 6000, 40);
  if(await Ph.evaluate(() => !!document.querySelector('#pms-pitch [data-pm="retry"]'))) await Ph.tap('#pms-pitch [data-pm="retry"]');
  const recovered = await until(() => Ph.evaluate(() => !!document.querySelector('#pms-pitch svg.pmap-svg')), 10000, 50);
  ok('Retry, with the line back: the pitch is drawn', !!recovered);
  await closeSheet();
  await Ph.evaluate(() => { const b = document.querySelector('#pmdock.show [data-pm="done"]'); if(b) b.click(); });

  // ---------------------------------------------------------------- the old phone page
  console.log(`\n— the old phone page after the line comes back`);
  const Old = await R.pctx.newPage();
  Old.on('pageerror', e => R.errors.push('old phone: ' + e.message));
  await Old.goto(`http://127.0.0.1:${ppx.port}/cricket-remote`);
  await until(() => Old.evaluate(() => window.__crPhone && window.__crPhone.state()[1] === 'Synced'), 20000, 50);
  await sleep(800);
  const oldView = () => Old.evaluate(() => ({ runs: (document.getElementById('runs') || {}).textContent, onair: (document.getElementById('oa-count') || {}).hidden === false ? document.getElementById('oa-count').textContent : '' }));
  const ov0 = await oldView();
  // (it used to go blank for a moment: what had not changed was dropped when the phone joined again)
  await Old.evaluate(() => { window.__blank = 0; const el = document.getElementById('oa-count'); new MutationObserver(() => { if(el.hidden) window.__blank++; }).observe(el, { attributes: true }); });
  ppx.kill(); await sleep(200); ppx.drop(2500);
  await sleep(600);
  await until(() => Old.evaluate(() => window.__crPhone.state()[1] === 'Synced'), 20000, 100);
  await sleep(800);
  const ov1 = await oldView(), blank = await Old.evaluate(() => window.__blank);
  ok('the score and the on-air list it showed stay shown — never blank for a moment while it joins again', !!ov0.onair && ov1.runs === ov0.runs && ov1.onair === ov0.onair && blank === 0, { ov0, ov1, blank });
  await Old.close();

  // ---------------------------------------------------------------- the laptop
  console.log(`\n— the laptop`);
  const lrect = (sel) => L.evaluate((sel) => { const e = document.querySelector(sel); if(!e) return null; const r = e.getBoundingClientRect(); return { top: r.top, left: r.left, w: r.width, h: r.height, bottom: r.bottom, right: r.right, vw: innerWidth, vh: innerHeight }; }, sel);
  const onScreen = (r) => !!r && r.w > 0 && r.top >= -0.5 && r.left >= -0.5 && r.bottom <= r.vh + 0.5 && r.right <= r.vw + 0.5;
  for(const [w, h] of [[1366, 768], [1920, 1080]]){
    await L.setViewportSize({ width: w, height: h }); await sleep(300);
    const before2 = ((await lastBall()) || {}).id;
    await L.evaluate(() => document.querySelector('button[data-ball="0"]').click());
    const eb = await until(async () => { const b = await lastBall(); return b && b.id !== before2 ? b : null; }, 6000, 40);
    const q = await until(() => lrect('#pmap-quick-overlay.show #pmap-q-pitch svg'), 4000, 40);
    ok(`${w}×${h}: the quick pitch popup after a laptop ball — on screen, ${q ? Math.round(q.w) + '×' + Math.round(q.h) : '—'}`, onScreen(q) && q.h >= 300, q);
    if(q){
      const [cx, cy] = await L.evaluate(([x, y]) => {
        const svg = document.querySelector('#pmap-q-pitch svg'), PM = PitchMap;
        const r = svg.getBoundingClientRect(), vb = PM.viewBox('batting', true);
        const s = Math.min(r.width / vb.w, r.height / vb.h);
        const ox = r.left + (r.width - vb.w * s) / 2, oy = r.top + (r.height - vb.h * s) / 2;
        const [u, v] = PM.toView(x, y);
        return [ox + (u - vb.x) * s, oy + (v - vb.y) * s];
      }, [0.2, 5.0]);
      await L.mouse.click(cx, cy);
      const p = await until(async () => { const b = await byId(eb.id); return b && b.pitch && !b.pitch.ft ? b.pitch : null; }, 4000, 40);
      ok(`${w}×${h}: a click on it is saved where it was made (±5 cm)`, !!p && Math.abs(p.x - 0.2) <= 0.05 && Math.abs(p.y - 5.0) <= 0.05, p);
    }
    await L.keyboard.press('Escape'); await sleep(200);
    await L.evaluate(() => pmapUI().openSheet()); await sleep(500);
    const big = await lrect('#pmap-big-pitch svg');
    ok(`${w}×${h}: the full Pitch Map's pitch is on screen — ${big ? Math.round(big.w) + '×' + Math.round(big.h) : '—'}`, onScreen(big) && big.h >= 360, big);
    await L.evaluate(() => pmapUI().closeSheet()); await sleep(200);
  }
  await L.evaluate(() => pmapUI().openSheet()); await sleep(400);
  await L.setViewportSize({ width: 1366, height: 768 }); await sleep(400);
  const big2 = await lrect('#pmap-big-pitch svg');
  ok('the window made smaller with the full Pitch Map open: the pitch follows, still on screen', onScreen(big2), big2);
  await L.evaluate(() => pmapUI().closeSheet()); await sleep(200);
  await L.setViewportSize({ width: 1500, height: 950 }); await sleep(200);
  await L.evaluate(() => { const c = document.getElementById('card-pitch'); if(c) c.remove(); pmapRender(); });
  const refilled = await until(() => L.evaluate(() => { const c = document.getElementById('card-pitch'); return !!(c && !c.hidden && c.querySelector('#pmap-hero').textContent.trim() && c.querySelector('#pmap-cap-pitch svg')); }), 3000, 40);
  ok('a pitch card made again (the old one left the page) is filled in at once', !!refilled);

  ok('no page errors', R.errors.length === 0, R.errors);
  console.log(`\n${passed} passed, ${failed} failed`);
  await R.browser.close();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
