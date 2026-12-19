// The pitch as a step after the shot, on the redesigned phone page
// (/cricket-remote-next), with the laptop's pitch map on — in real Chromium
// against the real server and the real laptop panel, paired by its QR code:
//
//  • a ball scored on the phone: the wagon wheel, then the pitch comes up by
//    itself where the wheel was (above the keys, never on them); a tap saves
//    it on the laptop's ball and it goes by itself;
//  • the over's last ball: shot → pitch → next bowler — the laptop's "next
//    bowler" waits on the phone until the pitch is marked or skipped, and
//    the steps strip says where the operator is;
//  • Skip saves nothing; a ball is asked once; another screen ends the step;
//  • the wheel off: pitch → bowler; a ball scored on the laptop is not asked
//    on the phone (the laptop has its own popup); the map off: as before.
//
//   node test/cricket/remote-pitch-step-test.js     (both panels; PANEL=cricket-panel3 for one)
//   SHOTS=dir  also saves screenshots of each state there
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
  const O = overEnd(R);
  const shot = async (name) => { if(process.env.SHOTS) await Ph.screenshot({ path: path.join(process.env.SHOTS, `${panel}-step-${name}.png`) }); };

  const ballLog = () => L.evaluate(() => (state.ballLog || []).map(e => ({ id: e.deliveryId, over: e.over, runs: e.runs, pitch: e.pitch ? (e.pitch.ft ? 'fulltoss' : e.pitch.length) : null, shot: e.shot ? e.shot.zone : null })));
  const lastBall = async () => { const l = await ballLog(); return l[l.length - 1] || null; };
  const byId = async (id) => (await ballLog()).find(b => b.id === id) || null;
  const setWheel = (on) => L.evaluate((on) => {
    const c = document.getElementById('ms-wagon');
    if(c){ c.checked = on; c.dispatchEvent(new Event('change', { bubbles: true })); } else { state.wagonWheelOn = on; pushState(true); }
  }, on);
  const setPitch = (on) => L.evaluate((on) => pmapSetOn(on), on);
  const pdock = () => Ph.evaluate(() => {
    const d = document.getElementById('pmdock'), pad = document.getElementById('pad').getBoundingClientRect(), r = d.getBoundingClientRect(), em = d.querySelector('.wwd-t small em');
    return { show: d.classList.contains('show'), over: em ? em.textContent : '', who: (d.querySelector('.wwd-t b') || {}).textContent || '', res: (d.querySelector('.wwd-runs') || {}).textContent || '',
      above: r.bottom <= pad.top + 1, pitch: !!d.querySelector('.pms-pitch svg.pmap-svg'), read: (d.querySelector('.pms-read') || {}).textContent || '',
      btns: [...d.querySelectorAll('.pmd-foot button')].map(b => b.textContent).join('|'),
      steps: [...d.querySelectorAll('.pmd-flow .oe li')].map(l => l.className + ':' + l.textContent.replace(/^[✓\d]+/, '')) };
  });
  const sheetSteps = () => Ph.evaluate(() => [...document.querySelectorAll('#sheet.show #sheet-body .oe li')].map(l => l.className + ':' + l.textContent.replace(/^[✓\d]+/, '')));
  const wheelOpen = (id) => until(async () => (await Ph.evaluate((id) => { const s = document.querySelector('#wwdock.show svg#ww'); return !!s && (!id || s.dataset.id === id); }, id)), 6000, 40);
  const pitchUp = (over) => until(async () => { const d = await pdock(); return d.show && d.pitch && (!over || d.over === over) ? d : null; }, 6000, 40);
  async function phoneBall(k){
    const before = ((await lastBall()) || {}).id;
    await tap(k); await O.qEmpty();
    return until(async () => { const b = await lastBall(); return b && b.id !== before ? b : null; }, 6000, 40);
  }

  await setPitch(true); await setWheel(true);
  await sleep(600);

  // ------------------------------------------------------------------ mid-over
  console.log(`\n— a ball from the phone: the wheel, then the pitch (${panel})`);
  const b1 = await phoneBall('1');
  ok('the wheel comes first, docked', await wheelOpen(b1.id));
  ok('…and no pitch yet', !(await pdock()).show);
  await sleep(350);
  await O.tapWheel();
  const p1 = await pitchUp('0.1');
  ok('the shot saved: the pitch comes up by itself where the wheel was', !!p1 && p1.above, p1 || await pdock());
  ok('…for that ball: “Pitch · Over 0.1”, Lalit to Arav, 1 run', !!p1 && /Lalit/.test(p1.who) && /to Arav/.test(p1.who) && /1 run/i.test(p1.res), p1);
  ok('…“Tap where it pitched”, with Full toss and Skip', !!p1 && /Tap where it pitched/.test(p1.read) && p1.btns === 'Full toss|Skip', p1);
  ok('the wheel has gone (one thing at a time above the keys)', !(await Ph.evaluate(() => document.getElementById('wwdock').classList.contains('show'))));
  // (the laptop closes its own wheel 0.7 s after the pick — the phone's pitch may come up just before)
  const lclear = await until(async () => !(await R.laptopOpen()).some(id => id !== 'pmap-overlay'), 3000, 40);
  ok('the laptop shows nothing on top (its own pitch popup is for its own balls)', lclear, await R.laptopOpen());
  ok('the shot is on the laptop\'s ball', !!(await byId(b1.id)).shot);
  await sleep(350); await shot('1-pitch');
  await O.tapPitch(-0.1, 6.5);
  const m1 = await until(async () => { const b = await byId(b1.id); return b && b.pitch ? b : null; }, 5000, 40);
  ok('a tap: the laptop has the pitch on that ball (good length)', !!m1 && m1.pitch === 'good', m1 || await byId(b1.id));
  const tick = await until(async () => { const d = await pdock(); return /✓ saved/.test(d.read) ? d : null; }, 3000, 30);
  ok('…“✓ saved” on the phone', !!tick, await pdock());
  await shot('2-saved');
  ok('…then it goes by itself, back to the keys', await until(async () => !(await pdock()).show, 3000, 40));
  ok('the row on the score card: “0.1 · Good length …✓”', /^0\.1 · Good length.*✓$/.test(await Ph.evaluate(() => document.getElementById('pm-s').textContent)), await Ph.evaluate(() => document.getElementById('pm-s').textContent));

  console.log('\n— a dot ball (no wheel for it): straight to the pitch; Skip');
  const b2 = await phoneBall('0');
  const p2 = await pitchUp('0.2');
  ok('no wheel for a dot ball: the pitch comes up by itself', !!p2 && !(await Ph.evaluate(() => document.getElementById('wwdock').classList.contains('show'))), p2 || await pdock());
  await Ph.tap('#pmdock [data-pm="done"]');
  ok('Skip: it goes', await until(async () => !(await pdock()).show, 3000, 40));
  await sleep(900);
  ok('…nothing saved on 0.2, and it is not asked again', !(await byId(b2.id)).pitch && !(await pdock()).show);

  console.log('\n— another screen ends it; the next ball ends it');
  await phoneBall('0');
  await pitchUp('0.3');
  await Ph.tap('.tab[data-go="match"]');
  ok('to the Match tab: the step goes', await until(async () => !(await pdock()).show, 3000, 40));
  await Ph.tap('.tab[data-go="score"]');
  await sleep(900);
  ok('…back on Scoring: not asked again (the row still marks it)', !(await pdock()).show);
  const b4 = await phoneBall('0');
  await pitchUp('0.4');
  const b5 = await phoneBall('2');
  ok('the next ball scored while it is up: the wheel of 0.5 comes, 0.4 is let go', await wheelOpen(b5.id) && !(await byId(b4.id)).pitch);
  ok('…the pitch never covers the wheel', await Ph.evaluate(() => {
    const s = document.querySelector('#wwdock.show svg#ww'); if(!s) return false;
    const r = s.getBoundingClientRect(), el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height * 0.3);
    return !!el && !!el.closest('#wwdock');
  }));
  await sleep(300);
  await O.tapWheel();
  await pitchUp('0.5');
  await Ph.tap('#pmdock [data-pm="ft"]');
  const m5 = await until(async () => { const b = await byId(b5.id); return b && b.pitch ? b : null; }, 5000, 40);
  ok('Full toss from the step: saved as a full toss', !!m5 && m5.pitch === 'fulltoss', m5);
  await until(async () => !(await pdock()).show, 3000, 40);

  // ------------------------------------------------------------------ the over's end
  console.log('\n— the over\'s last ball: shot → pitch → next bowler');
  const b6 = await phoneBall('3');
  await wheelOpen(b6.id);
  const wst = await Ph.evaluate(() => [...document.querySelectorAll('#wwdock.show .oe li')].map(l => l.className + ':' + l.textContent.replace(/^[✓\d]+/, '')));
  ok('the wheel\'s steps: Shot now, Pitch next, Next bowler next', JSON.stringify(wst) === JSON.stringify(['now:Shot', 'next:Pitch', 'next:Next bowler']), wst);
  const seen = {};
  const w1 = await O.walk({ onStep: async (step) => {
    if(step === 'pitch'){
      await sleep(350);
      seen.pitch = await pdock(); seen.laptop = await O.laptopTop(); seen.sheet = await Ph.evaluate(() => document.getElementById('sheet').classList.contains('show'));
      await shot('3-overend-pitch');
    }
    if(step === 'bowler'){ await sleep(400); seen.bowler = await sheetSteps(); await shot('4-overend-bowler'); }
    return false;
  } });
  ok('the order on the phone: shot, pitch, next bowler', JSON.stringify(w1.order) === JSON.stringify(['shot', 'pitch', 'bowler']) && !w1.mismatches.length, w1);
  ok('during the pitch: the laptop already asks for the bowler — the phone keeps it for after', seen.laptop === 'bowler' && seen.sheet === false, seen);
  ok('…its steps: Shot done, Pitch now, Next bowler next', !!seen.pitch && JSON.stringify(seen.pitch.steps) === JSON.stringify(['done:Shot', 'now:Pitch', 'next:Next bowler']), seen.pitch && seen.pitch.steps);
  ok('then the bowler: Shot done, Pitch done, Next bowler now', JSON.stringify(seen.bowler) === JSON.stringify(['done:Shot', 'done:Pitch', 'now:Next bowler']), seen.bowler);
  const e6 = await byId(b6.id);
  ok('the over\'s last ball has its shot and its pitch on the laptop', !!e6.shot && e6.pitch === 'good', e6);
  ok('the new over has its bowler (Manav)', await L.evaluate(() => state.bowler && state.bowler.name === 'Manav'), await L.evaluate(() => state.bowler && state.bowler.name));

  console.log('\n— the over\'s end, the pitch skipped');
  await O.toFifthBall();
  const b7 = await phoneBall('1');
  await wheelOpen(b7.id);
  const w2 = await O.walk({ onStep: async (step) => { if(step === 'pitch'){ await sleep(350); await Ph.tap('#pmdock [data-pm="done"]'); return true; } return false; } });
  ok('shot, pitch (skipped), next bowler', JSON.stringify(w2.order) === JSON.stringify(['shot', 'pitch', 'bowler']) && !w2.mismatches.length, w2);
  ok('…no pitch saved on that ball', !(await byId(b7.id)).pitch);

  console.log('\n— the wheel off: pitch → next bowler');
  await setWheel(false); await sleep(400);
  await O.toFifthBall();
  const b8 = await phoneBall('2');
  const w3 = await O.walk();
  ok('the over\'s last ball with the wheel off: pitch, then the next bowler', JSON.stringify(w3.order) === JSON.stringify(['pitch', 'bowler']) && !w3.mismatches.length, w3);
  ok('…the pitch saved, no shot asked', (await byId(b8.id)).pitch === 'good' && !(await byId(b8.id)).shot, await byId(b8.id));

  console.log('\n— a ball scored on the laptop');
  const n0 = (await ballLog()).length;
  await L.evaluate(() => recordBall('1'));
  await until(async () => (await ballLog()).length === n0 + 1, 4000, 40);
  await sleep(1200);
  ok('the phone does not ask its pitch (the laptop has its own popup for it)', !(await pdock()).show && !(await Ph.evaluate(() => document.getElementById('sheet').classList.contains('show'))));
  await L.evaluate(() => { try{ pmapUI().closeQuick(); }catch(e){} });

  console.log('\n— the map off: as before');
  await setPitch(false); await sleep(500);
  await O.toFifthBall();
  const b9 = await phoneBall('0');
  const w4 = await O.walk();
  ok('the over\'s last ball: straight to the next bowler, no pitch step', JSON.stringify(w4.order) === JSON.stringify(['bowler']) && !w4.mismatches.length, w4);
  ok('…nothing marked', !(await byId(b9.id)).pitch);

  ok('no errors on either page', !R.errors.length, R.errors);
  console.log(`\n${failed ? '❌' : '✅'} ${passed} passed, ${failed} failed (${panel})`);
  await R.browser.close();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
