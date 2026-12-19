// 📊 LEAD / TRAIL, TARGET and the BETWEEN-OVERS panel — end to end.
// Real server, the real Clipper panel (cricket-panel.html) and the real
// overlay (cricket-overlay.html) in Chromium, joined to the same match:
// what the panel works out is what goes on air, through the server.
//   1. a Test: Lions 250 all out, Tigers batting — the panel's Situation box
//      and the overlay's chase panel both say TIG TRAIL BY 250; as Tigers
//      score, both move together
//   2. Match Setup's "Show Lead / Trail runs" off → gone from the overlay;
//      on → back
//   3. an over ends: the between-overs panel shows that over, the two
//      batters after the strike change, and the bowler who bowled it — not
//      the next over's bowler the operator has already picked
//   4. the 4th innings: the target and what is needed, on both
//
//   node test/cricket/situation-e2e-test.js
const fs = require('fs');
const path = require('path');
const { rig, sleep, until } = require('./remote-diagnosis/remote-rig.js');

let passed = 0, failed = 0;
function ok(name, cond, info){
  if(cond){ passed++; console.log('  ✅ ' + name); }
  else { failed++; console.log('  ❌ ' + name + (info !== undefined ? '  →  ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); }
}

(async () => {
  const R = await rig({ overs: 20, panel: 'cricket-panel.html' });
  const { L, browser, base, ROOM } = R;
  const GSAP = require.resolve('gsap/dist/gsap.min.js', { paths: [path.join(__dirname, '..', '..')] });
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
  await O.goto(`${base}/cricket-overlay.html?room=${ROOM}&debug=1`);
  await sleep(2500);

  const clear = () => L.evaluate(() => {
    const open = (id) => document.getElementById(id) && document.getElementById(id).classList.contains('show');
    if(open('ww-overlay')) closeWagonWheel();
    if(open('newover-modal-overlay')) closeNewOverModal();
    if(open('auto-card-modal-overlay')){ const s = document.querySelector('#auto-card-modal-overlay .btn-skip, #auto-card-modal-overlay [data-act="skip"]'); if(s) s.click(); }
  });
  const ball = async (k) => { await clear(); await L.evaluate((k) => recordBall(k), k); await sleep(200); await clear(); };
  // what the laptop's Match Setup Situation box says, and what is on air
  const panelLead = () => L.evaluate(() => { renderMatchSituation(); const i = [...document.querySelectorAll('#ms-sit .ms-sit-i')].find(e => /Lead/.test(e.textContent)); return i ? i.querySelector('b').textContent.trim() : null; });
  const panelTarget = () => L.evaluate(() => { renderMatchSituation(); return [...document.querySelectorAll('#ms-sit .ms-sit-i')].map(e => e.textContent.replace(/\s+/g, ' ').trim()).filter(t => /Target|Runs required/.test(t)); });
  const airLead = () => O.evaluate(() => {
    const f = document.getElementById('ch-face-lead');
    if(!f || getComputedStyle(document.getElementById('crr-seg')).display === 'none') return null;
    const shown = +getComputedStyle(f).opacity > 0.5 && getComputedStyle(f).visibility !== 'hidden';
    if(!shown) return null;
    return [document.getElementById('ch-lead-team').textContent, document.getElementById('ch-lead-w').textContent, document.getElementById('ch-lead-n').textContent].join(' ').replace(/\s+/g, ' ').trim();
  });

  console.log('\n— 1. a Test: Lions 250 all out, Tigers batting');
  await L.evaluate(() => {
    state.format = 'Test'; state.customOvers = null; state.oversPerInnings = 0;
    state.inningsArchive = [{ no: 1, team: 'A', runs: 250, wickets: 10, overs: '80.0', declared: false, extras: 0 }];
    state.inningsNumber = 2; state.battingTeam = 'B';
    state.score = { runs: 0, wickets: 0, overs: 0, balls: 0 }; state.thisOver = []; state.target = null;
    state.striker = { name: 'Lalit', id: 'b1', runs: 0, balls: 0, fours: 0, sixes: 0 };
    state.nonStriker = { name: 'Manav', id: 'b2', runs: 0, balls: 0, fours: 0, sixes: 0 };
    state.bowler = { name: 'Arav', id: 'a1', overs: 0, balls: 0, maidens: 0, runs: 0, wickets: 0, runsThisOver: 0, wicketsThisOver: 0 };
    applyTestButtonsVisibility(); saveLocal(); renderPanel(); pushState(true);
  });
  const l1 = await until(airLead, 6000);
  ok('the overlay: TIG TRAIL BY 250', l1 === 'TIG TRAIL BY 250', l1);
  ok('…the very figure the panel shows', (await panelLead()) === 'TIG TRAIL BY 250', await panelLead());
  for(const k of ['4', '1', '2']) await ball(k);
  const l2 = await until(async () => { const v = await airLead(); return v === 'TIG TRAIL BY 243' ? v : null; }, 6000);
  ok('Tigers score 7: both say TRAIL BY 243', l2 === 'TIG TRAIL BY 243' && (await panelLead()) === 'TIG TRAIL BY 243', [await airLead(), await panelLead()]);

  console.log('\n— 2. the Match Setup switch');
  await L.evaluate(() => { const c = document.getElementById('ms-show-lead'); c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); });
  const off = await until(async () => (await airLead()) === null ? 'gone' : null, 6000);
  ok('"Show Lead / Trail runs" off: gone from the overlay', off === 'gone', await airLead());
  await L.evaluate(() => { const c = document.getElementById('ms-show-lead'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); });
  ok('…on again: back', (await until(airLead, 6000)) === 'TIG TRAIL BY 243', await airLead());

  console.log('\n— 3. an over ends: the between-overs panel');
  for(const k of ['0', '1']) await ball(k);            // the over's 4th, 5th balls
  const before = await L.evaluate(() => [state.striker.name, state.nonStriker.name]);
  await ball('0');                                      // the 6th: a dot — the strike changes with the over
  const after = await L.evaluate(() => [state.striker.name, state.nonStriker.name]);
  // the operator picks the next over's bowler at once
  await L.evaluate(() => { const open = (id) => document.getElementById(id) && document.getElementById(id).classList.contains('show'); if(open('newover-modal-overlay')) closeNewOverModal(); setLiveBowler('Bhavin', 'a2'); renderPanel(); pushState(true); });
  const up = await until(() => O.evaluate(() => window.__overlayDebug.overFlow.phase === 'holding' ? 1 : 0), 6000);
  ok('the panel is on air 2.5 s after the over', !!up);
  ok('…that over: number, balls, runs', JSON.stringify(await O.evaluate(() => [document.getElementById('bo-over-n').textContent, [...document.querySelectorAll('#bo-pips .bo-pip')].map(p => p.textContent).join(' '), document.getElementById('bo-ov-runs').textContent])) === JSON.stringify(['1', '4 1 2 • 1 •', '8']),
    await O.evaluate(() => [document.getElementById('bo-over-n').textContent, [...document.querySelectorAll('#bo-pips .bo-pip')].map(p => p.textContent).join(' '), document.getElementById('bo-ov-runs').textContent]));
  await until(() => O.evaluate(() => window.__overlayDebug.overFlow.face === 'bat' ? 1 : 0), 7000);
  await sleep(900);
  const bat = await O.evaluate(() => [0, 1].map(i => { const r = document.getElementById('bo-bat-' + i); return [r.querySelector('.bo-name-txt').textContent, r.classList.contains('st')]; }));
  ok(`the batters after the strike change (${after.join(', ')}; the striker marked)`, JSON.stringify(bat) === JSON.stringify([[after[0], true], [after[1], false]]) && after[0] === before[1] && after[1] === before[0], { bat, before, after });
  await until(() => O.evaluate(() => window.__overlayDebug.overFlow.face === 'bowl' ? 1 : 0), 7000);
  await sleep(900);
  const bowl = await O.evaluate(() => [document.querySelector('#bo-bowl-0 .bo-name-txt').textContent, ...[...document.querySelectorAll('#bo-bowl-0 > b, #bo-bowl-0 > i')].map(c => c.textContent)]);
  ok('the bowler of that over (Arav 1.0-0-8-0), not the next one already picked (Bhavin)', JSON.stringify(bowl) === JSON.stringify(['Arav', '1.0', '0', '8', '0', '8.00']), bowl);
  await until(() => O.evaluate(() => window.__overlayDebug.overFlow.phase === 'idle' ? 1 : 0), 12000);
  ok('…then the bar is back, trailing by 242', (await until(async () => (await airLead()) === 'TIG TRAIL BY 242' ? 1 : null, 6000)) === 1, await airLead());

  console.log('\n— 4. the 4th innings: the target');
  await L.evaluate(() => {
    state.inningsArchive = [{ no: 1, team: 'A', runs: 250, wickets: 10, overs: '80.0', declared: false, extras: 0 },
      { no: 2, team: 'B', runs: 300, wickets: 10, overs: '90.0', declared: false, extras: 0 },
      { no: 3, team: 'A', runs: 200, wickets: 10, overs: '70.0', declared: false, extras: 0 }];
    state.inningsNumber = 4; state.battingTeam = 'B';
    state.score = { runs: 40, wickets: 1, overs: 12, balls: 0 }; state.thisOver = [];
    saveLocal(); renderPanel(); pushState(true);
  });
  const t4 = await until(() => O.evaluate(() => { const t = document.getElementById('crr-seg'); return /151/.test(t.textContent) ? t.textContent.replace(/\s+/g, ' ').trim() : null; }), 6000);
  ok('the overlay: target 151 (250 + 200 − 300 + 1)', !!t4, t4);
  const pt = await panelTarget();
  ok('…the panel: Target 151, 111 runs required', pt.some(t => /151/.test(t)) && pt.some(t => /111/.test(t)), pt);
  ok('…and the overlay\'s need is the same 111', await until(() => O.evaluate(() => /111/.test(document.getElementById('crr-seg').textContent) ? 1 : 0), 10000), await O.evaluate(() => document.getElementById('crr-seg').textContent.replace(/\s+/g, ' ')));

  ok('no overlay errors', !oerr.length, oerr);
  ok('no panel errors', !R.errors.length, R.errors);
  await browser.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
