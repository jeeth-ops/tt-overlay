// The new-bowler setup (Bowler Type & Pitch Map on) — in real Chromium
// against the real server, the real laptop panel and the real phone page:
//
//  • the switch on with an unsaved bowler, or an unsaved bowler chosen on the
//    laptop: the setup opens by itself (arm, type, variations) once the
//    server has answered that the player has no profile;
//  • Skip / Esc / a click outside: kept as skipped on the match, never asked
//    again for that bowler this match; the card's "Set up bowler" finishes it;
//  • the next ball's key closes it and still scores that ball;
//  • Save: on the player's profile on the server and on the match's own copy
//    (state.pitchProfiles), never asked again; the card says "Profile saved";
//  • a profile with only the arm: only what is missing is asked;
//  • the "who's bowling next?" window shows the chosen bowler's profile;
//  • a bowler chosen on the phone: no setup on the laptop;
//  • the switch off: never;
//  • the score is exactly what was scored, no page errors.
//
//   node test/cricket/bowler-setup-test.js          (both panels; PANEL=cricket-panel3 for one)
//   SHOTS=dir node test/cricket/bowler-setup-test.js  (screenshots of the setup)
const path = require('path');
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
  const tag = panel === 'cricket-panel3' ? 'p3' : 'p1';
  const shot = async (name) => {
    if(!process.env.SHOTS) return;
    // the window springs in: once it has settled
    await until(() => L.evaluate(() => !document.getAnimations().some(a => a.playState === 'running' && a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('#pmap-prof'))), 3000, 40);
    await sleep(150);
    await L.screenshot({ path: path.join(process.env.SHOTS, `setup-${tag}-${name}.png`) });
  };
  console.log(`\n######## ${panel} — the new-bowler setup ########`);
  const R = await rig({ overs: 30, next: true, panel, proxy: true });
  const { L, Ph, mem } = R;
  await L.setViewportSize({ width: 1440, height: 900 });

  const st = () => L.evaluate(() => {
    const ov = document.getElementById('pmap-prof');
    const open = !!(ov && ov.classList.contains('show'));
    const vis = (id) => { const e = document.getElementById(id); return !!(e && !e.hidden && e.getClientRects().length); };
    const text = (id) => { const e = document.getElementById(id); return e && !e.hidden ? e.textContent.trim() : null; };
    const card = document.getElementById('card-pitch');
    return {
      open, setup: !!(typeof pmapUIRef !== 'undefined' && pmapUIRef && pmapUIRef.setupOpen && pmapUIRef.setupOpen()),
      who: open ? text('pmap-prof-title') : null,
      kick: open ? text('pmap-prof-kick') : null,
      lead: open ? text('pmap-prof-lead') : null,
      have: open ? text('pmap-prof-have') : null,
      secs: open ? { arm: vis('pmap-psec-arm'), type: vis('pmap-psec-type'), vars: vis('pmap-psec-vars') } : null,
      skip: open ? text('pmap-prof-skip') : null,
      skipped: Object.keys(state.pitchSetupSkipped || {}),
      kept: state.pitchProfiles || {},
      quick: !!(typeof pmapUIRef !== 'undefined' && pmapUIRef && pmapUIRef.quickOpen && pmapUIRef.quickOpen()),
      card: card ? card.textContent.replace(/\s+/g, ' ') : '',
      n: (state.ballLog || []).length, runs: state.score.runs, balls: state.score.balls,
      bowler: state.bowler && state.bowler.name
    };
  });
  const opened = () => until(async () => (await st()).open, 5000, 40);
  const shut = () => until(async () => !(await st()).open, 3000, 40);
  const stayShut = async (ms) => { const end = Date.now() + (ms || 1500); while(Date.now() < end){ if((await st()).open) return false; await sleep(100); } return true; };
  const setBowler = (name, id) => L.evaluate(([name, id]) => {
    const mode = state.score.balls % 6 ? { mode: 'replace' } : {};
    applyBowlerChange(name, id, mode); renderPanel();
  }, [name, id]);
  const serverBowling = async (id) => { const d = await mem.collection('players').findOne({ playerId: id }); return d ? (d.bowling || null) : undefined; };
  let expRuns = 0;

  // the setup as a person meets it — the rig's laptop was loaded seconds ago:
  // a bowler the page brings back on load is never asked about, so start the clock
  await L.evaluate(() => {
    pmapLoadedAt = 0;
    const c = document.getElementById('ms-wagon');
    if(c){ c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); } else { state.wagonWheelOn = false; pushState(true); }
  });

  console.log('\n— the switch on, the bowler never set up');
  await L.evaluate(() => pmapSetOn(true));
  ok('the setup opens by itself for the current bowler', await opened());
  let s = await st();
  ok('…named, as a new bowler, set up once', s.who === 'Lalit' && /New bowler/.test(s.kick) && /once/.test(s.kick), s);
  ok('…asks arm, type and variations', s.secs && s.secs.arm && s.secs.type && s.secs.vars, s.secs);
  ok('…and can be skipped (Esc)', /Skip for now/.test(s.skip) && /Esc/.test(s.skip), s.skip);
  await shot('1-new');
  await L.keyboard.press('Escape');
  ok('Esc closes it', await shut());
  s = await st();
  ok('…kept as skipped on the match (by the player\'s id)', s.skipped.includes('id:b1'), s.skipped);
  ok('…not asked again by itself', await stayShut(1500));
  ok('the card says not set up, with "Set up bowler"', /Not set up/.test(s.card) && /Set up bowler/.test(s.card), s.card);
  await L.click('#card-pitch [data-pmap-prof]');
  ok('the card\'s button opens the profile when wanted', await opened());
  s = await st();
  ok('…as the plain editor ("Not now"), not the setup', !s.setup && /Not now/.test(s.skip), s);
  await L.keyboard.press('Escape');
  await shut();

  console.log('\n— a new bowler, then the next ball\'s key');
  await setBowler('Manav', 'b2');
  ok('an unsaved bowler chosen: the setup opens', await opened());
  s = await st();
  ok('…for that bowler', s.who === 'Manav', s.who);
  const n0 = s.n;
  await L.keyboard.press('1'); expRuns += 1;
  ok('the "1" key closes it', await shut());
  s = await until(async () => { const v = await st(); return v.n === n0 + 1 ? v : null; }, 3000, 40) || await st();
  ok('…and that ball is scored', s.n === n0 + 1 && s.runs === expRuns, { n0, s: { n: s.n, runs: s.runs } });
  ok('…kept as skipped', s.skipped.includes('id:b2'), s.skipped);
  ok('the ball\'s own pitch popup follows', await until(async () => (await st()).quick, 3000, 40));
  await L.keyboard.press('Escape');
  await until(async () => !(await st()).quick, 3000, 40);

  console.log('\n— set up and saved');
  await setBowler('Nikhil', 'b3');
  ok('the setup opens for the next new bowler', await opened() && (await st()).who === 'Nikhil');
  await L.click('#pmap-prof [data-arm="R"]');
  await L.click('#pmap-prof [data-type="offspin"]');
  await L.click('#pmap-prof [data-var="doosra"]');
  await L.click('#pmap-prof [data-var="armball"]');
  const offered = await L.evaluate(() => ({
    types: Array.from(document.querySelectorAll('#pmap-prof [data-type]')).map(b => b.querySelector('b').textContent),
    vars: document.querySelectorAll('#pmap-prof [data-var]').length,
    desc: !!document.querySelector('#pmap-prof #pmap-desc')
  }));
  ok('…the bowling types it always offered, whatever the arm', offered.types.join('|') === 'Fast|Fast medium|Medium fast|Medium|Off spin|Leg spin|Left-arm orthodox|Left-arm wrist spin|Other', offered.types);
  ok('…its 16 variations, and no description to fill in', offered.vars === 16 && !offered.desc, offered);
  await shot('2-picked');
  await L.click('#pmap-prof [data-pmap-save]');
  ok('Save closes it', await shut());
  ok('…the profile is on the player on the server', await until(async () => { const b = await serverBowling('b3'); return b && b.arm === 'R' && b.type === 'offspin' && (b.variations || []).join() === 'doosra,armball'; }, 6000, 100), await serverBowling('b3'));
  s = await st();
  ok('…and on this match\'s own copy (for the report)', s.kept['id:b3'] && s.kept['id:b3'].profile.type === 'offspin', s.kept['id:b3']);
  ok('…not marked skipped', !s.skipped.includes('id:b3'), s.skipped);
  ok('the card shows it saved', /Profile saved/.test(s.card) && /Off spin/.test(s.card), s.card);

  console.log('\n— never asked again');
  await setBowler('Lalit', 'b1');
  ok('a bowler skipped this match: not asked again', await stayShut(1500));
  await setBowler('Nikhil', 'b3');
  ok('a bowler set up: not asked again', await stayShut(1500));

  console.log('\n— only the arm saved: only what is missing');
  await L.evaluate(() => pmapProfiles().set({ id: 'b4', name: 'Om' }, { arm: 'L' }));
  await until(async () => { const b = await serverBowling('b4'); return b && b.arm === 'L'; }, 6000, 100);
  await setBowler('Om', 'b4');
  ok('the setup opens to finish it', await opened());
  s = await st();
  ok('…as "finish setting up"', /finish setting up/i.test(s.kick), s.kick);
  ok('…the arm is not asked again, the type is', s.secs && !s.secs.arm && s.secs.type, s.secs);
  ok('…and says what is missing and what is saved', /type/i.test(s.lead || '') && /Left arm/i.test(s.have || ''), { lead: s.lead, have: s.have });
  await shot('3-partial');
  await L.click('#pmap-prof [data-type="legspin"]');
  await L.click('#pmap-prof [data-pmap-save]');
  await shut();
  ok('saved: arm kept, type added', await until(async () => { const b = await serverBowling('b4'); return b && b.arm === 'L' && b.type === 'legspin'; }, 6000, 100), await serverBowling('b4'));

  console.log('\n— a profile saved with a type the setup no longer offers');
  await L.evaluate(() => pmapProfiles().set({ id: 'b7', name: 'Ravi' }, { arm: 'R', type: 'medslow', variations: ['knuckle', 'yorker'] }));
  await until(async () => { const b = await serverBowling('b7'); return b && b.type === 'medslow'; }, 6000, 100);
  await L.evaluate(() => pmapUIRef.openProfile({ id: 'b7', name: 'Ravi' }));
  ok('its editor opens', await opened());
  const keptView = await L.evaluate(() => ({
    on: Array.from(document.querySelectorAll('#pmap-prof [data-type].on')).map(b => b.getAttribute('data-type')),
    types: document.querySelectorAll('#pmap-prof [data-type]').length,
    vars: Array.from(document.querySelectorAll('#pmap-prof [data-var].on')).map(b => b.getAttribute('data-var'))
  }));
  ok('…shows it as saved (Medium slow, Knuckle ball), beside the usual list', keptView.on.join() === 'medslow' && keptView.types === 10 && keptView.vars.join() === 'yorker,knuckle', keptView);
  await L.keyboard.press('Escape');
  ok('…and closes, the profile unchanged', await shut() && await until(async () => { const b = await serverBowling('b7'); return b && b.type === 'medslow' && (b.variations || []).join() === 'knuckle,yorker'; }, 3000, 100));

  console.log('\n— who\'s bowling next: the chosen bowler\'s profile');
  const nextInfo = (id) => L.evaluate((id) => {
    openNewOverModal();
    const sel = document.getElementById('newover-modal-select');
    sel.value = id; sel.dispatchEvent(new Event('change', { bubbles: true }));
    const b = document.getElementById('pmap-nb-info');
    return b && b.style.display !== 'none' ? b.textContent : null;
  }, id);
  let info = await nextInfo('b3');
  ok('a saved bowler: arm, type, variations', info && /Nikhil/.test(info) && /off spin/i.test(info) && /Doosra/.test(info) && /profile saved/.test(info), info);
  info = await nextInfo('b5');
  ok('a new bowler: not set yet, asked once (optional)', info && /Pranav/.test(info) && /not set yet/.test(info) && /optional/.test(info), info);
  await L.evaluate(() => closeNewOverModal());

  console.log('\n— a bowler chosen on the phone');
  for(let i = 0; i < 12 && (await L.evaluate(() => state.score.balls % 6)) !== 5; i++){
    await L.evaluate(() => { pmapUIRef && pmapUIRef.closeQuick(); recordBall('0'); });
    await sleep(120);
  }
  await L.evaluate(() => { pmapUIRef && pmapUIRef.closeQuick(); });
  await sleep(300);
  await Ph.tap('#pad [data-ball="0"]');
  const sheet = await until(() => Ph.evaluate(() => { const sh = document.getElementById('sheet'); const h = document.querySelector('#sheet-body h3'); return sh.classList.contains('show') && h && /over complete|bowler/i.test(h.textContent) ? h.textContent : null; }), 8000, 100);
  ok('the over ends on the phone: who\'s bowling next?', !!sheet, sheet);
  await Ph.tap('#sheet-body [data-pick]', { timeout: 4000 }); await sleep(300);
  const rows = Ph.locator('#pk .pk-row'), rn = await rows.count();
  for(let i = 0; i < rn; i++){ const t = await rows.nth(i).textContent(); if(/Pranav/.test(t)){ await rows.nth(i).tap(); break; } }
  await sleep(500);
  info = await L.evaluate(() => { const b = document.getElementById('pmap-nb-info'); return b && b.style.display !== 'none' ? b.textContent : null; });
  ok('the laptop\'s window shows the phone\'s choice: not set yet', info && /Pranav/.test(info) && /not set yet/.test(info), info);
  const phoneInfo = await Ph.evaluate(() => (document.getElementById('sheet-body') || {}).textContent || '');
  ok('…and the phone shows the same line', /Pranav: bowling type not set yet/.test(phoneInfo), phoneInfo.slice(0, 300));
  await Ph.tap('#sheet-body .sb.primary', { timeout: 4000 });
  ok('the phone set the bowler', await until(async () => (await st()).bowler === 'Pranav', 6000, 80));
  ok('…no setup opens on the laptop (nobody is there)', await stayShut(2500));
  s = await st();
  ok('…the card asks for it instead', /Not set up/.test(s.card) && /Set up bowler/.test(s.card), s.card);
  const phoneCard = await Ph.evaluate(() => document.body.textContent.replace(/\s+/g, ' '));
  ok('…and the phone says to set it on the laptop', /set it on the laptop/i.test(phoneCard) || /Bowling type not set/i.test(phoneCard), phoneCard.slice(0, 200));

  console.log('\n— the switch off');
  await L.evaluate(() => pmapSetOn(false));
  await setBowler('Qadir', 'b6');
  ok('off: an unsaved bowler is never asked about', await stayShut(2000));
  await L.evaluate(() => pmapSetOn(true));
  ok('back on: asked once for the current bowler', await opened() && (await st()).who === 'Qadir');
  await L.mouse.click(8, 450);
  ok('a click outside closes it', await shut());
  ok('…as skipped', (await st()).skipped.includes('id:b6'));

  s = await st();
  ok('the score is exactly what was scored', s.runs === expRuns, { runs: s.runs, expRuns });
  ok('no page errors', !R.errors.length, R.errors);
  await R.browser.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
