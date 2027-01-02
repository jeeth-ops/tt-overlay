// The pitch map on the redesigned phone page (/cricket-remote-next) — in real
// Chromium against the real server and the real laptop panel, paired by the
// laptop's QR code:
//
//  • the laptop's Bowler Type & Pitch Map switch off: nothing on the phone;
//  • on: one row under the over — the last ball, "tap to mark";
//  • the sheet: the laptop's own drawing (/pitch-map.js, fetched once the map is on),
//    every length its own colour and name; a tap where it pitched is saved on
//    the laptop by the ball's id (the ball log and the server), and the
//    newest ball marked closes the sheet by itself;
//  • an older ball from the chips (the sheet stays), Full toss, Clear;
//  • a ball undone while the mark is on its way: nothing saved on any ball;
//  • the laptop's own pitch sheet open: phone balls still go through, and the
//    phone is never shown it;
//  • the four switch combinations (wagon wheel × pitch map): the score is the
//    same, a ball can carry a shot and a pitch, off keeps every mark.
//
//   node test/cricket/remote-pitch-test.js          (both panels; PANEL=cricket-panel3 for one)
//   SHOTS=dir  also saves screenshots of each state there (THEME=dark|light)
const path = require('path');
const { rig, sleep, until } = require('./remote-diagnosis/remote-rig.js');
const { overEnd } = require('./remote-diagnosis/overend-helpers.js');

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
  const R = await rig({ overs: 30, next: true, panel, proxy: true });
  const { L, Ph, tap, ppx, mem } = R;
  const O = overEnd(R);
  if(process.env.THEME) await Ph.evaluate((t) => { document.documentElement.dataset.theme = t; }, process.env.THEME);
  const shot = async (name) => { if(process.env.SHOTS) await Ph.screenshot({ path: path.join(process.env.SHOTS, `${panel}-${process.env.THEME || ''}pitch-${name}.png`) }); };
  const qEmpty = () => until(async () => (await Ph.evaluate(() => window.__crPhone.queue.length)) === 0, 15000, 30);

  // ---- the laptop
  const ballLog = () => L.evaluate(() => (state.ballLog || []).map(e => ({ id: e.deliveryId, over: e.over, runs: e.runs, pitch: e.pitch || null, shot: e.shot ? e.shot.zone : null })));
  const lastBall = async () => { const l = await ballLog(); return l[l.length - 1] || null; };
  const byId = async (id) => (await ballLog()).find(b => b.id === id) || null;
  const score = () => L.evaluate(() => ({ runs: state.score.runs, wkts: state.score.wickets, balls: state.score.balls, overs: state.score.overs }));
  const setWheel = (on) => L.evaluate((on) => {
    const c = document.getElementById('ms-wagon');
    if(c){ c.checked = on; c.dispatchEvent(new Event('change', { bubbles: true })); } else { state.wagonWheelOn = on; pushState(true); }
  }, on);
  const setPitch = (on) => L.evaluate((on) => pmapSetOn(on), on);
  const serverPitch = async (id) => { const d = await mem.collection('balls').findOne({ ballUid: id }); return d ? (d.pitch || null) : undefined; };

  // ---- the phone
  const row = () => Ph.evaluate(() => { const r = document.getElementById('pmrow'); return { hidden: r.hidden, shown: !r.hidden && r.getBoundingClientRect().height > 0, done: r.classList.contains('done'), text: document.getElementById('pm-s').textContent }; });
  const sheet = () => Ph.evaluate(() => {
    const s = document.getElementById('sheet'), h = document.querySelector('#sheet-body h3');
    const read = document.getElementById('pms-read');
    return { open: s.classList.contains('show'), title: h ? h.textContent : '', pitch: !!(s.classList.contains('show') && document.querySelector('#pms-pitch svg.pmap-svg')),
      sub: (document.getElementById('pms-sub') || {}).textContent || '', read: read ? read.textContent : '',
      chips: [...document.querySelectorAll('#pms-balls [data-pm-ball]')].map(b => b.textContent + (b.classList.contains('on') ? '*' : '') + (b.classList.contains('mk') ? '✓' : '')),
      ft: !!(document.querySelector('#sheet-body [data-pm="ft"]') || {}).disabled, clear: !!(document.querySelector('#sheet-body [data-pm="clear"]') || {}).disabled };
  });
  // the pitch as a step after a ball from the phone: docked where the wheel goes, above the keys
  const pdock = () => Ph.evaluate(() => {
    const d = document.getElementById('pmdock'), pad = document.getElementById('pad').getBoundingClientRect(), r = d.getBoundingClientRect(), em = d.querySelector('.wwd-t small em');
    return { show: d.classList.contains('show'), over: em ? em.textContent : '', above: r.bottom <= pad.top + 1, pitch: !!d.querySelector('.pms-pitch svg.pmap-svg'),
      btns: [...d.querySelectorAll('.pmd-foot button')].map(b => b.textContent).join('|') };
  });
  const isPitchSheet = async () => { const s = await sheet(); return s.open && /Where did it pitch/.test(s.title); };
  const press = () => Ph.evaluate(() => (document.getElementById('press') || {}).textContent || '');
  // the sheet slides up (.32 s): a point is taken only once it has stopped —
  // no transition running, the sheet at rest, the pitch where it was a frame ago
  const settle = () => until(() => Ph.evaluate(() => new Promise((res) => {
    const sheet = document.getElementById('sheet'), svg = document.querySelector('#pms-pitch svg.pmap-svg');
    if(!svg || !sheet.classList.contains('show')) return res(false);
    const read = () => { const b = svg.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(v => Math.round(v * 10)).join(); };
    const before = read();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const t = getComputedStyle(sheet).transform, moving = sheet.getAnimations().some(a => a.playState !== 'finished');
      res(!moving && (t === 'none' || t === 'matrix(1, 0, 0, 1, 0, 0)') && read() === before);
    }));
  })), 6000, 30);
  // a point of the pitch, in metres (x across from middle stump as the bowler sees it, y from the batter's stumps) → the screen
  const at = (x, y) => Ph.evaluate(([x, y]) => {
    const svg = document.querySelector('#pms-pitch svg.pmap-svg'), PM = window.PitchMap;
    const r = svg.getBoundingClientRect(), vb = PM.viewBox('batting', true);
    const s = Math.min(r.width / vb.w, r.height / vb.h);
    const ox = r.left + (r.width - vb.w * s) / 2, oy = r.top + (r.height - vb.h * s) / 2;
    const [u, v] = PM.toView(x, y);
    return [ox + (u - vb.x) * s, oy + (v - vb.y) * s];
  }, [x, y]);
  // a finger on the pitch (touch, as on a phone), once the sheet is at rest
  async function fingerTap(x, y){ await settle(); const [px, py] = await at(x, y); await Ph.touchscreen.tap(px, py); }
  async function openSheet(from){
    await Ph.tap(from || '#pmrow');
    await until(isPitchSheet, 4000, 40);
    const got = await until(async () => (await sheet()).pitch, 8000, 40);
    await settle();
    return got;
  }
  async function phoneBall(k){
    const before = ((await lastBall()) || {}).id;
    await tap(k); await qEmpty();
    return until(async () => { const b = await lastBall(); return b && b.id !== before ? b : null; }, 6000, 40);
  }
  // a finger on a key where it is now: Playwright's own tap first scrolls the score card to its end,
  // which leaves too little room above the keys for a docked pitch (the step then comes in the sheet)
  async function phoneBallHere(k){
    const before = ((await lastBall()) || {}).id;
    // (once the key is the one under the finger: nothing fading out over it, as Playwright's own tap waits)
    const [x, y] = await until(() => Ph.evaluate((k) => {
      const b = document.querySelector(`#pad [data-ball="${k}"]`), r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      const e = document.elementFromPoint(x, y);
      return e && b.contains(e) && !b.disabled ? [x, y] : null;
    }, k), 4000, 30);
    await Ph.touchscreen.tap(x, y); await qEmpty();
    return until(async () => { const b = await lastBall(); return b && b.id !== before ? b : null; }, 6000, 40);
  }
  const near = (a, b, d) => Math.abs(a - b) <= d;

  // ---------------------------------------------------------------- off
  console.log(`\n— the switch off (${panel})`);
  await setWheel(false); await sleep(300);
  const b1 = await phoneBall('1');
  await sleep(500);
  ok('a ball from the phone is scored as always', b1 && b1.runs === 1, b1);
  ok('no pitch row on the phone, nothing asked', (await row()).hidden && !(await sheet()).open, await row());
  ok('the phone has not loaded the pitch drawing', !(await Ph.evaluate(() => !!window.PitchMap)));

  // ---------------------------------------------------------------- on
  console.log('\n— on: one row under the over');
  await setPitch(true);
  const r1 = await until(async () => { const r = await row(); return r.shown ? r : null; }, 5000, 40);
  ok('the row shows by itself when the laptop turns it on', !!r1, await row());
  ok('…for the last ball: “0.1 · tap to mark where it pitched”', r1 && /^0\.1 · tap to mark where it pitched$/.test(r1.text), r1);
  // (the drawing is fetched in the background once the map is on — only then — so the sheet opens at once)
  ok('…and the drawing is fetched in the background, ready before the sheet is opened',
    !!(await until(() => Ph.evaluate(() => !!(window.PitchMap && window.PitchMap.createView)), 8000, 40)));
  await shot('row');

  console.log('\n— the sheet');
  await openSheet();
  const s1 = await sheet();
  ok('“Where did it pitch?” opens with the laptop\'s own drawing', s1.open && s1.pitch, s1);
  ok('/pitch-map.js loaded from this server', await Ph.evaluate(() => [...document.scripts].some(s => /\/pitch-map\.js$/.test(s.src)) && !!window.PitchMap.createView));
  ok('the ball: 0.1, 1 run, Lalit to Arav (right-handed)', /0\.1/.test(s1.sub) && /1 run/.test(s1.sub) && /Lalit to Arav \(right-handed\)/.test(s1.sub), s1.sub);
  ok('…no bowling type made up: “not set (set it on the laptop)”', /Bowling type not set \(set it on the laptop\)/.test(s1.sub), s1.sub);
  ok('…“0 of 1 marked this innings”', /0 of 1 marked this innings/.test(s1.sub), s1.sub);
  ok('one ball: no chips; Full toss on, Clear off (nothing to clear)', s1.chips.length === 0 && !s1.ft && s1.clear, s1);
  const bands = await Ph.evaluate(() => [...document.querySelectorAll('#pms-pitch .pmap-len')].map(r => ({ len: r.dataset.len, fill: (r.getAttribute('fill') || '').toLowerCase(), tint: String(window.PitchMap.ZONE_TINT[r.dataset.len] || '').toLowerCase() })));
  ok('every length its own colour (yorker … bouncer)', bands.length === 6 && bands.every(b => b.fill && b.fill === b.tint) && new Set(bands.map(b => b.fill)).size === 6, bands);
  const names = await Ph.evaluate(() => [...document.querySelectorAll('#pms-pitch .pmap-len-t')].map(t => t.textContent));
  ok('…and its name on it', ['GOOD LENGTH', 'FULL', 'SHORT'].every(n => names.some(t => t.includes(n))), names);
  ok('the read-out: “Tap where it pitched — optional, scoring never waits”', /Tap where it pitched/.test(s1.read) && /scoring never waits/.test(s1.read), s1.read);
  await shot('sheet');

  // the finger down: the zone under it lights, its name over it
  {
    const [px, py] = await at(-0.35, 7.0);
    await Ph.mouse.move(px, py); await Ph.mouse.down(); await sleep(60); await Ph.mouse.move(px + 1, py); await sleep(120);
    const live = await Ph.evaluate(() => ({ hot: [...document.querySelectorAll('#pms-pitch .pmap-len.pmap-hot')].map(r => r.dataset.len), read: (document.querySelector('#pms-pitch .pmap-readout') || {}).textContent || '' }));
    ok('finger down: good length lights up, “Good length · Outside off” over it', live.hot.join() === 'good' && /Good length/.test(live.read) && /Outside off/.test(live.read), live);
    await shot('aim');
    await Ph.mouse.move(px, py); await Ph.mouse.up();   // (a mouse lift: the same as a finger's)
  }
  const m1 = await until(async () => { const b = await byId(b1.id); return b && b.pitch ? b : null; }, 5000, 40);
  ok('lifted: the laptop has the mark on that ball', !!m1, await byId(b1.id));
  ok('…good length, outside off, a right-hander, where the finger was', m1 && m1.pitch.length === 'good' && m1.pitch.line === 'outoff' && m1.pitch.hand === 'R' && near(m1.pitch.x, -0.35, 0.05) && near(m1.pitch.y, 7.0, 0.12), m1 && m1.pitch);
  const saved = await until(async () => /✓ saved/.test((await sheet()).read), 3000, 30);
  ok('the phone says “✓ saved”', saved, (await sheet()).read);
  const closed = await until(async () => !(await sheet()).open, 3000, 40);
  ok('the newest ball marked: back to the keys by itself', closed, await sheet());
  const r2 = await row();
  ok('the row: “0.1 · Good length · Outside off ✓”', r2.done && r2.text === '0.1 · Good length · Outside off ✓', r2);
  ok('the press line: “Pitch 0.1 · done”', /Pitch 0\.1 · done/.test(await press()), await press());
  const sp = await until(() => serverPitch(b1.id), 8000, 100);
  ok('…and the server has it on that ball (by its id)', sp && sp.line === 'outoff' && sp.length === 'good', sp);
  const card = await L.evaluate((id) => { const c = document.querySelector('.pmap-card'); return { shown: !!(c && !c.hidden), mark: !!(c && c.querySelector(`[data-id="${id}"]`)) }; }, b1.id);
  ok('the laptop\'s own card shows the mark too', card.shown && card.mark, card);
  await shot('row-done');

  // ---------------------------------------------------------------- older balls
  console.log('\n— a ball from the phone: its pitch comes up by itself');
  // the score card at its top, as when the page opens: room above the keys for a pitch to aim at
  // (the card scrolled up leaves too little — under 240 px of pitch — and the step comes in the
  // sheet instead: pitch-map-layout-test)
  await Ph.evaluate(() => { document.getElementById('v-score').scrollTop = 0; });
  await sleep(150);
  const b2 = await phoneBallHere('0');
  const st2 = await until(async () => { const d = await pdock(); return d.show && d.pitch ? d : null; }, 6000, 40);
  ok('the pitch comes up by itself after the ball, above the keys (0.2)', !!st2 && st2.over === '0.2' && st2.above, st2 || [await pdock(), await Ph.evaluate(() => window.__crPhone.pitchStep()), await Ph.evaluate(() => ({ last: null })), await R.phoneView(), await R.laptopOpen()]);
  ok('…with “Full toss” and “Skip”', !!st2 && st2.btns === 'Full toss|Skip', st2);
  await sleep(350); await shot('step-dock');
  ok('…the sheet stays shut (the keys are free)', !(await sheet()).open);
  const b3 = await phoneBallHere('4');
  const st3 = await until(async () => { const d = await pdock(); return d.show && d.over === '0.3' ? d : null; }, 6000, 40);
  ok('the next ball scored while it is up: 0.2 is let go, the pitch of 0.3 comes up', !!st3 && !(await byId(b2.id)).pitch, st3 || [await pdock(), await Ph.evaluate(() => window.__crPhone.pitchStep()), await R.phoneView(), await R.laptopOpen()]);
  await Ph.tap('#pmdock [data-pm="done"]');
  await until(async () => !(await pdock()).show, 3000, 40);
  ok('Skip: it goes, nothing saved on 0.3', !(await pdock()).show && !(await byId(b3.id)).pitch);
  await sleep(700);
  ok('…and it is not asked again', !(await pdock()).show && !(await sheet()).open);

  console.log('\n— an older ball, Full toss, Clear');
  await until(async () => /^0\.3 · tap to mark/.test((await row()).text), 4000, 40);
  ok('a new ball: the row moves on to it (“0.3 · tap to mark …”)', /^0\.3 · tap to mark where it pitched$/.test((await row()).text), await row());
  await openSheet();
  const s2 = await sheet();
  ok('the chips: the last three balls, 0.1 marked, the newest picked', JSON.stringify(s2.chips) === JSON.stringify(['10.1✓', '•0.2', '40.3*']) || (s2.chips.length === 3 && /✓$/.test(s2.chips[0]) && /\*$/.test(s2.chips[2])), s2.chips);
  await Ph.tap('#pms-balls [data-pm-ball="' + b2.id + '"]');
  await until(async () => /0\.2/.test((await sheet()).sub), 2000, 30);
  ok('a chip picks that ball (0.2, dot ball)', /0\.2/.test((await sheet()).sub) && /dot/i.test((await sheet()).sub), (await sheet()).sub);
  await fingerTap(0.40, 11.0);    // a right-hander's leg side: +x as the bowler sees it
  const m2 = await until(async () => { const b = await byId(b2.id); return b && b.pitch ? b : null; }, 5000, 40);
  ok('a finger tap marks 0.2: short, outside leg', m2 && m2.pitch.length === 'short' && m2.pitch.line === 'outleg', m2 && m2.pitch);
  ok('…and only 0.2 (0.3 untouched, 0.1 as it was)', !(await byId(b3.id)).pitch && (await byId(b1.id)).pitch.line === 'outoff');
  await sleep(1300);
  ok('an older ball marked: the sheet stays open for more', await isPitchSheet());
  ok('…0.2 now has its ✓ chip, “✓ saved” under the pitch', (await sheet()).chips.filter(c => /✓$/.test(c)).length === 2 && /✓ saved/.test((await sheet()).read), await sheet());
  await shot('chips');

  await Ph.tap('#pms-balls [data-pm-ball="' + b3.id + '"]');
  await until(async () => /0\.3/.test((await sheet()).sub), 2000, 30);
  await Ph.tap('#sheet-body [data-pm="ft"]');
  const m3 = await until(async () => { const b = await byId(b3.id); return b && b.pitch ? b : null; }, 5000, 40);
  ok('Full toss: saved on 0.3 as a full toss (no spot)', m3 && m3.pitch.ft === true && m3.pitch.x == null, m3 && m3.pitch);
  await until(async () => !(await sheet()).open, 3000, 40);
  ok('…the newest ball: back to the keys; the row “0.3 · Full toss ✓”', !(await sheet()).open && (await row()).text === '0.3 · Full toss ✓', await row());

  await openSheet();
  ok('reopened on the newest: Clear is on (it has a mark)', !(await sheet()).clear, await sheet());
  await Ph.tap('#sheet-body [data-pm="clear"]');
  const c3 = await until(async () => { const b = await byId(b3.id); return b && !b.pitch ? b : null; }, 5000, 40);
  ok('Clear: 0.3 has no mark on the laptop', !!c3, await byId(b3.id));
  await until(async () => /Tap where it pitched/.test((await sheet()).read), 3000, 30);
  ok('…the sheet stays, “Tap where it pitched” again', await isPitchSheet() && /Tap where it pitched/.test((await sheet()).read), await sheet());
  const sc3 = await until(async () => ((await serverPitch(b3.id)) === null ? true : null), 8000, 100);
  ok('…and the server\'s copy is cleared too', !!sc3, await serverPitch(b3.id));
  await Ph.tap('#sheet-body [data-pm="done"]');
  await until(async () => !(await sheet()).open, 3000, 40);
  ok('Done closes it', !(await sheet()).open);

  // ---------------------------------------------------------------- the wrong ball, never
  console.log('\n— a ball undone while its mark is on the way');
  const stale = await L.evaluate(() => pmapRemoteMark({ id: 'no-such-ball', x: 0, y: 7 }));
  ok('the laptop refuses a ball that is not one of the last balls', stale && stale.ok === false && stale.error === 'stale', stale);
  await openSheet();
  const before = await ballLog();
  ppx.delay(700);                                   // the phone's line is slow…
  await L.evaluate(() => document.getElementById('undo-btn').click());   // …the laptop undoes 0.3
  await until(async () => (await ballLog()).length === before.length - 1, 4000, 30);
  await L.evaluate(() => recordBall('2'));          // …and scores a 2 in its place
  await sleep(60);
  await fingerTap(-0.05, 4.0);                      // the phone still shows the old 0.3: a tap on it
  const said = await until(async () => /not done/.test(await press()) ? await press() : null, 8000, 50);
  ppx.delay(0);
  ok('the phone is told plainly: not done — that ball is gone', !!said && /no longer one of the last balls/.test(said), await press());
  await sleep(600);
  const after = await ballLog();
  const nb = after[after.length - 1];
  ok('the new 0.3 has no mark, nothing moved onto it', nb && nb.id !== b3.id && nb.runs === 2 && !nb.pitch, nb);
  ok('…and no other ball changed', JSON.stringify(after.slice(0, -1).map(b => b.pitch)) === JSON.stringify(before.slice(0, -1).map(b => b.pitch)));
  await until(async () => /0\.3 · tap to mark/.test((await row()).text), 4000, 40);
  ok('the row is on the new 0.3', /^0\.3 · tap to mark where it pitched$/.test((await row()).text), await row());
  if(await isPitchSheet()){ await Ph.tap('#sheet-body [data-pm="done"]'); await until(async () => !(await sheet()).open, 3000, 40); }

  // ---------------------------------------------------------------- the laptop's own sheet
  console.log('\n— the laptop\'s pitch sheet open');
  await L.evaluate(() => pmapUI().openSheet());
  await sleep(400);
  ok('(the laptop shows its big pitch)', await L.evaluate(() => !!document.querySelector('#pmap-overlay.show')));
  const n0 = (await ballLog()).length;
  const b4 = await phoneBall('1');
  ok('a ball from the phone still goes through (no “close it first”)', b4 && (await ballLog()).length === n0 + 1 && b4.runs === 1, await press());
  ok('…and the phone is never shown the laptop\'s pitch sheet', !(await sheet()).open && !/close it|first/i.test(await press()), { sheet: await sheet(), press: await press() });
  await L.evaluate(() => pmapUI().closeSheet());

  // ---------------------------------------------------------------- the four combinations
  console.log('\n— the wagon wheel and the pitch map together');
  await setWheel(true); await sleep(300);
  await tap('3'); await qEmpty();
  const b5 = await until(async () => { const b = await lastBall(); return b && b.id !== b4.id ? b : null; }, 6000, 40);
  const dockUp = await until(() => Ph.evaluate(() => document.getElementById('wwdock').classList.contains('show')), 5000, 40);
  const dockBtn = () => Ph.evaluate(() => {
    const b = document.querySelector('#wwdock.show .wwd-pm, #wwdock.after .wwd-pm'); if(!b) return null;
    const r = b.getBoundingClientRect(), el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { text: b.textContent, id: b.dataset.pmOpen, top: !!el && !!el.closest('.wwd-pm'), over: el && !el.closest('.wwd-pm') ? (el.id || el.className || el.tagName) + ' in ' + ((el.closest('[id]') || {}).id || '') : '' };
  });
  // (reachable once any sheet just closed has let go of taps — its 0.4 s shield against a tap going through)
  const db = await until(async () => { const d = await dockBtn(); return d && d.top ? d : null; }, 4000, 40) || await dockBtn();
  ok('a run: the wheel docks over the score card, with its own “🎯 Pitch” for that ball', dockUp && db && db.text === '🎯 Pitch' && db.id === b5.id && db.top, { dockUp, db });
  await shot('wheel-pitch-btn');
  // the pitch first, the shot after: the wheel waits for it
  await openSheet('#wwdock .wwd-pm');
  ok('“🎯 Pitch” opens the pitch of that ball (0.5, 3 runs)', /^0\.5 · 3 runs/.test((await sheet()).sub), (await sheet()).sub);
  await fingerTap(-0.10, 1.4);                      // off stump, a yorker
  const m5 = await until(async () => { const b = await byId(b5.id); return b && b.pitch ? b : null; }, 5000, 40);
  ok('a yorker on off stump, saved on 0.5', m5 && m5.pitch.length === 'yorker' && m5.pitch.line === 'off', m5 && m5.pitch);
  await until(async () => !(await sheet()).open, 3000, 40);
  const back = { dock: await Ph.evaluate(() => document.getElementById('wwdock').classList.contains('show')), laptop: await R.laptopOpen(), btn: await dockBtn() };
  ok('back on the wheel, still waiting for the shot (the laptop\'s wheel still open)', back.dock && back.laptop.includes('ww-overlay'), back);
  ok('…its button now “🎯 Pitch ✓”', back.btn && back.btn.text === '🎯 Pitch ✓', back.btn);
  await sleep(500);   // (a tap in the first 0.4 s after a sheet goes is never taken as a shot — the wheel's own guard)
  await O.tapWheel(0.72, 0.25);
  const sh5 = await until(async () => { const b = await byId(b5.id); return b && b.shot ? b : null; }, 5000, 40);
  ok('the shot is saved as always: the ball has both, the pitch untouched', sh5 && sh5.pitch && sh5.pitch.length === 'yorker' && sh5.pitch.line === 'off', sh5);
  await sleep(300);
  await shot('wheel-saved');
  await until(async () => !(await Ph.evaluate(() => { const d = document.getElementById('wwdock'); return d.classList.contains('show') || d.classList.contains('after'); })), 8000, 80);

  console.log('\n— the wagon wheel on, the pitch map off');
  await setPitch(false);
  await until(async () => (await row()).hidden, 4000, 40);
  ok('off: the row goes from the phone', (await row()).hidden);
  const kept = (await ballLog()).filter(b => b.pitch).length;
  ok('…every mark is kept (0.1, 0.2, 0.5)', kept === 3, await ballLog());
  ok('…and the laptop refuses a mark while off', (await L.evaluate((id) => pmapRemoteMark({ id, x: 0, y: 7 }), b5.id)).error === 'disabled');
  await tap('2'); await qEmpty();
  const b6 = await until(async () => { const b = await lastBall(); return b && b.id !== b5.id ? b : null; }, 6000, 40);
  ok('the 6th ball scores, the wheel opens', !!b6 && await until(() => Ph.evaluate(() => document.getElementById('wwdock').classList.contains('show')), 5000, 40));
  ok('…with no “🎯 Pitch” on it', !(await Ph.evaluate(() => !!document.querySelector('#wwdock .wwd-pm'))));
  const end = await O.walk();
  ok('the over ends as always (shot, then the next bowler)', JSON.stringify(end.order) === JSON.stringify(['shot', 'bowler']) && !end.mismatches.length, end);
  ok('…no pitch row anywhere in it', (await row()).hidden);

  console.log('\n— both off');
  await setWheel(false); await sleep(300);
  const b7 = await phoneBall('1');
  await sleep(500);
  ok('a ball: no wheel, no pitch row — scoring exactly as before', b7 && !b7.pitch && !b7.shot && !(await Ph.evaluate(() => document.getElementById('wwdock').classList.contains('show'))) && (await row()).hidden, b7);

  console.log('\n— back on');
  await setPitch(true);
  const r7 = await until(async () => { const r = await row(); return r.shown ? r : null; }, 5000, 40);
  ok('the row is back, on the newest ball (1.1)', r7 && /^1\.1 · tap to mark where it pitched$/.test(r7.text), r7);
  await openSheet();
  const s7 = await sheet();
  ok('the new bowler and the innings so far: “3 of 7 marked this innings”', /Manav to/.test(s7.sub) && /3 of 7 marked this innings/.test(s7.sub), s7.sub);
  ok('every earlier mark is still there on the laptop', (await ballLog()).filter(b => b.pitch).length === 3);

  console.log('\n— the laptop stops answering');
  const conn = () => Ph.evaluate(() => window.__crPhone.state()[1]);
  R.lpx.switchNet();                                // the laptop's line goes silent
  const dark = await until(async () => /not answering/i.test(await conn()), 15000, 100);
  ok('(the phone shows the laptop is not answering)', dark, await conn());
  await fingerTap(-0.30, 5.0);
  await sleep(400);
  const s8 = await sheet();
  ok('a tap then: nothing pretends to be saving — “Tap where it pitched” again', /Tap where it pitched/.test(s8.read) && !/saving/.test(s8.read), s8.read);
  ok('…and the phone says it needs the laptop, nothing sent', /needs the laptop, nothing was sent/.test(await Ph.evaluate(() => document.body.textContent)), await press());
  const synced = await until(async () => (await conn()) === 'Synced', 30000, 200);
  ok('the laptop comes back by itself', synced, await conn());
  ok('…and nothing was marked meanwhile', (await ballLog()).filter(b => b.pitch).length === 3 && !(await lastBall()).pitch);
  await Ph.tap('#sheet-body [data-pm="done"]');

  const sc = await score();
  ok('the score is the runs pressed: 1+0+2+1+3+2+1 = 10, no wicket, 7 balls', sc.runs === 10 && sc.wkts === 0 && sc.overs === 1 && sc.balls === 1, sc);
  ok('no errors on either page', !R.errors.length, R.errors);

  console.log(`\n${failed ? '❌' : '✅'} ${passed} passed, ${failed} failed (${panel})`);
  await R.browser.close();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
