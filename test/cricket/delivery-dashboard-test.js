// The laptop's ball-by-ball Analysis (the dashboard behind the card's
// "📊 Analysis" button) — in real Chromium against the real server, the real
// laptop panel and the real phone page, on two overs whose every number is
// worked out by hand below:
//
//  • switch off: no Analysis button, nothing opens;
//  • a review tool: while it is open no key scores, undoes or swaps ends —
//    Esc closes it (from a filter: Esc only leaves the filter) — and the very
//    same key scores once it is closed;
//  • a ball from the phone while it is open: scored, never refused, and the
//    numbers follow it;
//  • the numbers: balls, analysed, runs, wickets, dots and boundaries; over /
//    around the wicket; what the batters did with its denominators (missed =
//    of the balls played at, a ball left alone never counted as missed); the
//    shot directions by side and region; the pitch spots;
//  • every filter, one at a time and together: innings, bowler, batter,
//    overs, side, variation, length, line, response, shot, direction;
//  • a spot on its pitch → that ball → "Open" → its workspace, above it;
//    a row of the ball list → its workspace; Done → the numbers follow;
//  • a click outside closes it; switched off while open: it closes;
//  • the score is exactly what was scored, no page errors.
//
//   node test/cricket/delivery-dashboard-test.js          (both panels; PANEL=cricket-panel3 for one)
const { rig, sleep, until } = require('./remote-diagnosis/remote-rig.js');

let passed = 0, failed = 0;
function ok(name, cond, info){
  if(cond){ passed++; console.log('  ✅ ' + name); }
  else { failed++; console.log('  ❌ ' + name + (info !== undefined ? '  →  ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); }
}

// The two overs. Arav bats right-handed, Bhavin left-handed. Lalit bowls
// fast-medium, Manav off spin. p = where it pitched (x, y in metres from the
// batter's stumps, as the pitch map stores it); dir = degrees for a
// right-hander and the share of the way to the rope (pointAt mirrors it for
// a left-hander). How each ball is scored: 'js' (the panel's own recordBall),
// 'key' (a key on the laptop), 'phone' (the phone's pad).
//
//   #   ball  bowler  batter  scored  side    variation  length   line         answer       shot / direction
//   1   0.1   Lalit   Arav    0       over    inswing    good     middle       beaten
//   2   0.2   Lalit   Arav    4       over    outswing   full     outside off  controlled   cover drive · deep cover
//   3   0.3   Lalit   Arav    1       over    slower     good     leg stump    controlled   flick · midwicket
//   4   0.4   Lalit   Bhavin  0 (key) around  —          back     outside off  left
//   5   0.4   Lalit   Bhavin  Wd      around  inswing    —        —            —
//   6   0.5   Lalit   Bhavin  0       around  —          good     middle       defended     forward defence
//   7   0.6   Lalit   Bhavin  6       over    —          short    outside leg  aggressive   pull · deep midwicket
//   8   1.1   Manav   Arav    0       over    off break  back     outside off  played & missed  cover drive (tried)
//   9   1.2   Manav   Arav    2       over    doosra     good     leg stump    mistimed     sweep · square leg
//  10   1.3   Manav   Arav    0       over    arm ball   back     off stump    edged        outside edge · third man
//  11   1.4   Manav   Arav    0 (phone) — nothing recorded —
//  12   1.5   Manav   Arav    W bowled around off break  full     middle       beaten
const PLAN = [
  { k: '0', a: { side: 'over', swing: 'inswing', response: 'beaten' }, p: [0, 7] },
  { k: '4', a: { side: 'over', swing: 'outswing', response: 'controlled', shot: 'coverdrive' }, dir: [255, 0.9], p: [-0.3, 5] },
  { k: '1', a: { side: 'over', pace: 'slower', response: 'controlled', shot: 'flick' }, dir: [120, 0.4], p: [0.1, 7.5] },
  { k: '0', by: 'key', a: { side: 'around', response: 'left' }, p: [0.5, 8.5] },
  { k: 'Wd', a: { side: 'around', swing: 'inswing' } },
  { k: '0', a: { side: 'around', response: 'defended', shot: 'fwddef' }, p: [0, 6.5] },
  { k: '6', a: { side: 'over', response: 'aggressive', shot: 'pull' }, dir: [120, 0.95], p: [-0.3, 11] },
  { k: '0', a: { side: 'over', spin: 'offbreak', response: 'playmiss', shot: 'coverdrive' }, p: [-0.2, 5.5] },
  { k: '2', a: { side: 'over', spin: 'doosra', response: 'mistimed', shot: 'sweep' }, dir: [60, 0.6], p: [0.12, 4.5] },
  { k: '0', a: { side: 'over', spin: 'armball', response: 'edged', edge: 'outside' }, dir: [330, 0.3], p: [-0.1, 6] },
  { k: '0', by: 'phone' },
  { k: 'W', a: { side: 'around', spin: 'offbreak', response: 'beaten' }, p: [0, 3] }
];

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
  console.log(`\n######## ${panel} — the ball-by-ball Analysis ########`);
  const R = await rig({ overs: 30, next: true, panel, proxy: false });
  const { L, Ph } = R;
  await L.setViewportSize({ width: 1440, height: 900 });

  const dashOpen = () => L.evaluate(() => !!document.querySelector('#dan-dash-overlay.show'));
  const wsOpen = () => L.evaluate(() => typeof danWsRef !== 'undefined' && !!danWsRef && danWsRef.isOpen());
  const nBalls = () => L.evaluate(() => (state.ballLog || []).length);
  const text = (sel) => L.evaluate((sel) => { const e = document.querySelector(sel); return e ? e.textContent.replace(/\s+/g, ' ').trim() : null; }, sel);
  // a KPI tile: [the number, the line under it]
  const kpi = (label) => L.evaluate((label) => {
    const k = [...document.querySelectorAll('#dan-dash-kpi .dan-kpi')].find(x => x.querySelector('span').textContent === label);
    return k ? [k.querySelector('b').textContent, k.querySelector('em').textContent] : null;
  }, label);
  const tiles = () => L.evaluate(() => [...document.querySelectorAll('#dan-d-resp .dan-tile')].map(t => [t.querySelector('span').textContent, t.querySelector('b').textContent, t.querySelector('em').textContent]));
  // a list of rows (approach, variations, answers): label → "n · pct%"
  const rows = (sel) => L.evaluate((sel) => {
    const o = {};
    document.querySelectorAll(sel + ' .dan-row').forEach(r => { o[r.querySelector('.dan-row-t b').textContent] = r.querySelector('.dan-row-t span').textContent; });
    return o;
  }, sel);
  const fields = () => L.evaluate(() => {
    const o = {};
    document.querySelectorAll('#dan-d-dir .dan-fieldc').forEach(c => { o[c.querySelector('span').textContent] = c.querySelector('b').textContent; });
    return o;
  });
  const regionRows = () => L.evaluate(() => [...document.querySelectorAll('#dan-d-dir tbody tr')].map(tr => [...tr.cells].map(c => c.textContent.trim())));
  const ballRows = () => L.evaluate(() => [...document.querySelectorAll('#dan-d-balls tr[data-ball]')].map(tr => tr.getAttribute('data-ball')));
  const sum = () => text('#dan-dash-sum');
  const count = async () => { const t = await sum(); const m = t && t.match(/^(\d+) of (\d+) balls/); return m ? +m[1] : null; };
  const pick = async (k, v) => {
    const before = await sum();
    await L.selectOption(`#dan-dash-f select[data-f="${k}"]`, v);
    await until(async () => (await sum()) !== before || v === '', 2000, 30);
    await sleep(60);
  };
  const clear = async () => { if(await L.$('#dan-dash-sum [data-dash-clear]')){ await L.click('#dan-dash-sum [data-dash-clear]'); await sleep(120); } };
  const closeWs = async () => { await L.evaluate(() => { if(typeof danWsRef !== 'undefined' && danWsRef && danWsRef.isOpen()) danWsRef.close(); }); await sleep(60); };
  // after a ball: the quick pitch popup (never the workspace)
  const quickOpen = () => L.evaluate(() => !!(typeof pmapUIRef !== 'undefined' && pmapUIRef && pmapUIRef.quickOpen && pmapUIRef.quickOpen()));
  const closeQuick = async () => { await L.evaluate(() => { if(typeof pmapUIRef !== 'undefined' && pmapUIRef && pmapUIRef.quickOpen && pmapUIRef.quickOpen()) pmapUIRef.closeQuick(); }); await sleep(60); };
  const openFromCard = async () => {
    await L.evaluate(() => { const b = document.querySelector('[data-dan-dash]'); if(b) b.scrollIntoView({ block: 'center' }); });
    await L.click('[data-dan-dash]');
    return until(dashOpen, 3000, 30);
  };
  // the answers, as the workspace saves them (the panel's own save: ball log, then the server, by the ball's id)
  const record = (i, id) => L.evaluate(({ b, id }) => {
    const e = (state.ballLog || []).find(x => x.deliveryId === id);
    const hand = danHandOf(e);
    if(b.a){
      const a = Object.assign({}, b.a);
      if(b.dir){ const pt = DeliveryAnalysis.pointAt(b.dir[0], b.dir[1], hand); a.dir = { x: pt[0], y: pt[1], hand }; }
      danSaveAnalysis(e, a);
    }
    if(b.p) pmapSavePitch(e, { x: b.p[0], y: b.p[1], hand, k: danKind(e) || 'pace' });
    pmapRender && pmapRender(true);
  }, { b: PLAN[i], id });
  const lastId = () => L.evaluate(() => { const log = state.ballLog || []; return log.length ? log[log.length - 1].deliveryId : null; });
  const ids = [];
  let expRuns = 0, expWkts = 0;
  const score = (k) => { expRuns += k === 'Wd' ? 1 : k === 'W' ? 0 : +k; if(k === 'W') expWkts++; };
  const play = async (i) => {
    const b = PLAN[i];
    await L.evaluate((k) => {
      // as the panel's run buttons do: the ball, then (at an over's end) who bowls next
      if(k === 'W') recordBall('W', { dismissalType: 'Bowled' }); else { recordBall(k); maybePromptNewBowler(); }
    }, b.k);
    score(b.k);
    await sleep(160);
    await closeWs(); await closeQuick();
    await L.evaluate(() => { document.querySelectorAll('.wicket-modal-overlay.show').forEach(m => { if(m.id !== 'newover-modal-overlay') m.classList.remove('show'); }); });
    const id = await lastId();
    ids[i] = id;
    await record(i, id);
  };

  // setting up: the wagon wheel off (its own map is the workspace's), Bhavin a left-hander, both bowlers' profiles saved
  await L.evaluate(() => {
    pmapLoadedAt = 0;
    const c = document.getElementById('ms-wagon');
    if(c){ c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); } else { state.wagonWheelOn = false; pushState(true); }
  });
  await L.evaluate(() => { setBatHand({ id: 'a2', name: 'Bhavin' }, 'L', { persist: true }); renderBatHandPickers(); });

  console.log('\n— switched off');
  await L.evaluate(() => pmapSetOn(false)); await sleep(300);
  ok('no Analysis button', !(await L.evaluate(() => { const b = document.querySelector('[data-dan-dash]'); return b && b.offsetParent !== null; })));
  await L.evaluate(() => danOpenDashboard()); await sleep(200);
  ok('…and nothing opens', !(await dashOpen()));

  await L.evaluate(() => pmapSetOn(true)); await sleep(300);
  await L.evaluate(() => {
    pmapProfiles().set({ id: 'b1', name: 'Lalit' }, { arm: 'R', type: 'fastmed', variations: ['inswing', 'outswing', 'slower'] });
    pmapProfiles().set({ id: 'b2', name: 'Manav' }, { arm: 'R', type: 'offspin', variations: ['doosra', 'armball'] });
  });
  await sleep(300);
  await L.evaluate(() => { const ui = pmapUI(); if(ui && ui.setupOpen && ui.setupOpen()) ui.closeSetup(); });

  console.log('\n— a review tool: no key scores while it is open');
  for(let i = 0; i < 3; i++) await play(i);
  ok('switched on: the card has its Analysis button', await openFromCard());
  ok('…three balls so far', (await kpi('Balls') || [])[0] === '3', await kpi('Balls'));
  let n = await nBalls();
  const strikerBefore = await L.evaluate(() => state.striker.name);
  await L.keyboard.press('0'); await L.keyboard.press('u'); await L.keyboard.press('s'); await L.keyboard.press('w');
  await sleep(300);
  ok('"0", "u", "s", "w" pressed: no ball, no undo, no swap, no wicket window', await nBalls() === n && (await L.evaluate(() => state.striker.name)) === strikerBefore
    && !(await L.evaluate(() => !!document.querySelector('.wicket-modal-overlay.show'))) && await dashOpen());
  await L.focus('#dan-dash-f select[data-f="bowler"]');
  await L.keyboard.press('Escape'); await sleep(150);
  ok('Esc in a filter: leaves the filter, the analysis stays open', await dashOpen() && !(await L.evaluate(() => document.activeElement && document.activeElement.matches('#dan-dash-f select'))));
  await L.keyboard.press('Escape');
  ok('Esc again: closed', await until(async () => !(await dashOpen()), 2000, 30));
  await L.keyboard.press('0');
  ok('…and now the same "0" scores the ball', await until(async () => (await nBalls()) === n + 1, 3000, 30));
  score('0');
  ok('…its quick pitch popup follows, not the workspace', await until(quickOpen, 3000, 30) && !(await wsOpen()));
  await L.keyboard.press('Escape'); await sleep(120);
  ids[3] = await lastId();
  ok('…Bhavin facing (the single changed ends)', await L.evaluate((id) => (state.ballLog.find(e => e.deliveryId === id) || {}).striker, ids[3]) === 'Bhavin');
  await record(3, ids[3]);

  for(let i = 4; i < 7; i++) await play(i);
  ok('the over is up: who bowls next', await until(() => L.evaluate(() => !!document.querySelector('#newover-modal-overlay.show')), 3000, 30));
  await L.evaluate(() => { applyBowlerChange('Manav', 'b2', {}); closeNewOverModal(); renderPanel(); });
  await sleep(300);
  await L.evaluate(() => { const ui = pmapUI(); if(ui && ui.setupOpen && ui.setupOpen()) ui.closeSetup(); });
  ok('Manav bowls (a saved profile: no setup asked)', await L.evaluate(() => state.bowler.name === 'Manav' && !document.querySelector('#pmap-prof.show')));
  for(let i = 7; i < 10; i++) await play(i);

  console.log('\n— a ball from the phone while it is open');
  await openFromCard();
  n = await nBalls();
  await Ph.tap('#pad [data-ball="0"]'); score('0');
  ok('the phone\'s ball is scored, never held up by it', await until(async () => (await nBalls()) === n + 1, 5000, 50));
  ids[10] = await lastId();
  ok('…no "open on the laptop" refusal on the phone', !(await Ph.evaluate(() => /open on the laptop/i.test(document.body.innerText))));
  ok('…the analysis stays open, no workspace pops over it', await dashOpen() && !(await wsOpen()));
  ok('…and its numbers follow the ball', await until(async () => (await kpi('Balls') || [])[0] === '11', 3000, 50), await kpi('Balls'));
  ok('…and that ball is not put on a list to analyse', await L.evaluate((id) => !(state.ballLog.find(e => e.deliveryId === id) || {}).analysisDue, ids[10]));
  await L.keyboard.press('Escape'); await until(async () => !(await dashOpen()), 2000, 30);
  await play(11);

  console.log('\n— the numbers, worked out by hand');
  ok('the 12 balls are as planned', ids.filter(Boolean).length === 12 && await nBalls() === 12, { ids: ids.length, n: await nBalls() });
  await openFromCard();
  await sleep(200);
  ok('Balls: 12 · 11 legal', JSON.stringify(await kpi('Balls')) === JSON.stringify(['12', '11 legal']), await kpi('Balls'));
  ok('Analysed: 92% · 11 of 12', JSON.stringify(await kpi('Analysed')) === JSON.stringify(['92%', '11 of 12']), await kpi('Analysed'));
  ok('Runs: 14 · 13 runs off the bat', JSON.stringify(await kpi('Runs')) === JSON.stringify(['14', '13 runs off the bat']), await kpi('Runs'));
  ok('Wickets: 1 · to the bowler', JSON.stringify(await kpi('Wickets')) === JSON.stringify(['1', 'to the bowler']), await kpi('Wickets'));
  ok('Dot balls: 64% · 7 of 11 legal', JSON.stringify(await kpi('Dot balls')) === JSON.stringify(['64%', '7 of 11 legal']), await kpi('Dot balls'));
  ok('Boundaries: 18% · 1 four · 1 six', JSON.stringify(await kpi('Boundaries')) === JSON.stringify(['18%', '1 four · 1 six']), await kpi('Boundaries'));
  ok('the head: 12 balls, 11 analysed', (await text('#dan-dash-n')) === '12 balls' && /^11 analysed/.test(await text('#dan-dash-cov')), [await text('#dan-dash-n'), await text('#dan-dash-cov')]);
  let r = await rows('#dan-d-side');
  ok('approach: over 7 · 64%, around 4 · 36% (of the 11 with a side)', r['Over the wicket'] === '7 · 64%' && r['Around the wicket'] === '4 · 36%' && /Out of 11 balls/.test(await text('#dan-d-side')), r);
  r = await rows('#dan-d-var');
  ok('variations: inswing 2, off break 2, outswing 1, slower 1, doosra 1, arm ball 1 (of 8 with one)',
    /^2 · /.test(r['Inswing']) && /^2 · /.test(r['Off break']) && /^1 · /.test(r['Outswing']) && /^1 · /.test(r['Slower ball']) && /^1 · /.test(r['Doosra']) && /^1 · /.test(r['Arm ball'])
    && (await text('#dan-d-var-h')) === 'out of 8 balls with one', { r, h: await text('#dan-d-var-h') });
  let t = await tiles();
  ok('missed: 33% — 3 of the 9 played at (beaten 2 + played and missed 1)', t[0] && t[0][1] === '33%' && t[0][2] === '3 of 9 played at', t);
  ok('bat on ball: 67% — 6 of 9 played at', t[1] && t[1][1] === '67%' && t[1][2] === '6 of 9 played at', t);
  ok('left alone: 1 — not counted as missed', t[2] && t[2][1] === '1' && /not counted as missed/.test(t[2][2]), t);
  ok('…out of the 10 balls with an answer', (await text('#dan-d-resp-h')) === 'out of 10 balls with an answer', await text('#dan-d-resp-h'));
  r = await rows('#dan-d-resp');
  ok('each answer once: beaten 2, controlled 2, left 1, defended 1, played and missed 1, edged 1, aggressive 1, mistimed 1',
    r['Missed / beaten'] === '2 · 20%' && r['Controlled shot'] === '2 · 20%' && r['Left the ball'] === '1 · 10%' && r['Defensive shot'] === '1 · 10%'
    && r['Played and missed'] === '1 · 10%' && r['Edged the ball'] === '1 · 10%' && r['Aggressive shot'] === '1 · 10%' && r['Mistimed shot'] === '1 · 10%', r);
  ok('shot directions: 5, off side 2 · straight 0 · leg side 3', (await text('#dan-d-dir-h')) === '5 with a direction · left-handers mirrored'
    && JSON.stringify(await fields()) === JSON.stringify({ 'Off side': '2', 'Straight': '0', 'Leg side': '3' }), { h: await text('#dan-d-dir-h'), f: await fields() });
  const mw = (await regionRows()).find(x => x[0] === 'Midwicket');
  ok('midwicket: 2 shots, 7 runs, a six (inner and deep together)', mw && mw[1] === '2' && mw[2] === '7' && mw[4] === '1', await regionRows());
  ok('…runs are off the bat, never a direction guessed from them', /never a direction guessed/.test(await text('#dan-d-dir')));
  ok('the pitch: 10 spots (no wide, no spot for the phone\'s ball), left-handers mirrored', (await text('#dan-d-pitch-h')) === '10 marked · left-handers mirrored'
    && await L.evaluate(() => document.querySelectorAll('#dan-d-pitch .pmap-m').length) === 10, await text('#dan-d-pitch-h'));
  const heatBalls = await L.evaluate(() => [...document.querySelectorAll('#dan-d-heat tbody tr:not(.dan-heat-sum)')].reduce((a, tr) => a + (+(tr.querySelector('td.dan-heat-m') || {}).textContent || 0), 0));
  ok('length × line: the 10 balls with a length', heatBalls === 10, heatBalls);
  ok('the ball list: 12 rows, the latest first', JSON.stringify(await ballRows()) === JSON.stringify(ids.slice().reverse()));
  const notes = await L.evaluate(() => [...document.querySelectorAll('#dan-d-notes li span')].map(s => +((s.textContent.match(/(\d+)/) || [])[1] || 0)));
  ok('coach\'s notes: each with its sample, none from fewer than 6 balls', notes.length > 0 && notes.every(x => x >= 6), notes);

  console.log('\n— the filters');
  await pick('bowler', 'id:b1');
  ok('bowler Lalit: 7 of 12 balls', await count() === 7 && (await text('#dan-dash-n')) === '7 balls', await sum());
  ok('…his approach: over 4, around 3', JSON.stringify(await rows('#dan-d-side')) === JSON.stringify({ 'Over the wicket': '4 · 57%', 'Around the wicket': '3 · 43%' }), await rows('#dan-d-side'));
  await pick('length', 'good');
  ok('…and good length: 3 balls (1, 3, 6)', await count() === 3 && JSON.stringify((await ballRows()).sort()) === JSON.stringify([ids[0], ids[2], ids[5]].sort()), await ballRows());
  ok('"Clear filters" is offered', !!(await L.$('#dan-dash-sum [data-dash-clear]')));
  await clear();
  ok('cleared: 12 of 12 balls', await count() === 12 && !(await L.$('#dan-dash-sum [data-dash-clear]')), await sum());
  await pick('length', 'good');
  ok('good length, every bowler (each on his own scale): 4 balls', await count() === 4 && (await ballRows()).includes(ids[8]), await ballRows());
  await clear();
  await pick('batter', 'id:a2');
  ok('batter Bhavin: 4 balls, 7 runs', await count() === 4 && (await kpi('Runs') || [])[0] === '7', [await sum(), await kpi('Runs')]);
  t = await tiles();
  ok('…missed 0 of 2 played at, 1 left alone (not counted as missed)', t[0] && t[0][1] === '0%' && t[0][2] === '0 of 2 played at' && t[2] && t[2][1] === '1', t);
  ok('…his batters row', await L.evaluate(() => [...document.querySelectorAll('#dan-d-who tbody tr')].map(tr => tr.cells[0].textContent)).then(x => JSON.stringify(x) === '["Bhavin"]'));
  await clear();
  await L.fill('#dan-dash-f input[data-f="overFrom"]', '2'); await L.dispatchEvent('#dan-dash-f input[data-f="overFrom"]', 'change'); await sleep(150);
  await L.fill('#dan-dash-f input[data-f="overTo"]', '2'); await L.dispatchEvent('#dan-dash-f input[data-f="overTo"]', 'change'); await sleep(150);
  ok('overs 2 to 2: the second over, 5 balls (1.1 to 1.5)', await count() === 5 && JSON.stringify((await ballRows()).sort()) === JSON.stringify(ids.slice(7).sort()), await sum());
  await clear();
  await pick('side', 'around');
  ok('around the wicket: 4 balls', await count() === 4, await sum());
  await clear();
  await pick('tag', 'inswing');
  ok('variation inswing: 2 balls (one a wide)', await count() === 2 && (await ballRows()).includes(ids[4]), await sum());
  await clear();
  await pick('line', 'middle');
  ok('line middle stump: 3 balls (a left-hander\'s middle is his own)', await count() === 3 && (await ballRows()).includes(ids[5]), await ballRows());
  await clear();
  await pick('response', 'controlled');
  ok('response controlled: 2 balls, 5 runs', await count() === 2 && (await kpi('Runs') || [])[0] === '5', [await sum(), await kpi('Runs')]);
  await clear();
  await pick('shot', 'pull');
  ok('shot pull: 1 ball, the six', await count() === 1 && JSON.stringify(await kpi('Boundaries')) === JSON.stringify(['100%', '0 fours · 1 six']), await kpi('Boundaries'));
  await clear();
  await pick('dir', 'f:leg');
  ok('direction leg side: 3 balls', await count() === 3, await sum());
  await pick('dir', 'r:midwicket');
  ok('direction midwicket: 2 balls (inner and deep)', await count() === 2 && JSON.stringify((await ballRows()).sort()) === JSON.stringify([ids[2], ids[6]].sort()), await ballRows());
  await clear();
  await pick('bowler', 'id:b2'); await pick('response', 'beaten');
  ok('together — Manav and beaten: 1 ball, the wicket', await count() === 1 && (await kpi('Wickets') || [])[0] === '1' && (await ballRows())[0] === ids[11], await sum());
  await clear();
  await L.evaluate(() => danDashRef.setFilters({ innings: '2' })); await sleep(150);
  ok('an innings with no balls: none, said plainly', await count() === 0 && /No balls match these filters/.test(await text('#dan-d-balls')), await sum());
  await clear();
  const inns = await L.evaluate(() => [...document.querySelectorAll('#dan-dash-f select[data-f="innings"] option')].map(o => o.textContent));
  ok('the innings list names the innings', inns.length === 2 && /1st innings/.test(inns[1]), inns);

  console.log('\n— from the analysis to a ball');
  await L.click(`#dan-d-pitch .pmap-m[data-id="${ids[1]}"]`, { force: true }); await sleep(200);
  const selText = await text('#dan-d-sel');
  ok('a spot on its pitch: that ball', /^0\.2 Lalit to Arav/.test(selText || '') && /Open/.test(selText || ''), selText);
  await L.click('#dan-d-sel [data-ball]');
  ok('"Open": its workspace', await until(wsOpen, 3000, 30) && (await L.evaluate(() => danWsRef.openId())) === ids[1]);
  const z = await L.evaluate(() => [+getComputedStyle(document.getElementById('dan-overlay')).zIndex, +getComputedStyle(document.getElementById('dan-dash-overlay')).zIndex]);
  ok('…above the analysis', z[0] > z[1], z);
  await L.keyboard.press('Escape');
  ok('Esc closes the workspace only', await until(async () => !(await wsOpen()), 2000, 30) && await dashOpen());
  await L.click(`#dan-d-balls tr[data-ball="${ids[10]}"]`);
  ok('a row of the list: the phone\'s ball, in its workspace', await until(wsOpen, 3000, 30) && (await L.evaluate(() => danWsRef.openId())) === ids[10]);
  await L.click('#dan-overlay [data-side="over"]'); await sleep(140);
  await L.click('#dan-overlay [data-resp="defended"]'); await sleep(140);
  await L.keyboard.press('Enter');
  ok('Done: the workspace closes, the analysis stays', await until(async () => !(await wsOpen()), 2000, 30) && await dashOpen());
  ok('…and its numbers follow: Analysed 100% · 12 of 12', await until(async () => JSON.stringify(await kpi('Analysed')) === JSON.stringify(['100%', '12 of 12']), 3000, 50), await kpi('Analysed'));
  r = await rows('#dan-d-side');
  ok('…over the wicket now 8', /^8 · /.test(r['Over the wicket'] || ''), r);
  await L.focus(`#dan-d-balls tr[data-ball="${ids[0]}"]`);
  await L.keyboard.press('Enter');
  ok('Enter on a row opens it too', await until(wsOpen, 3000, 30) && (await L.evaluate(() => danWsRef.openId())) === ids[0]);
  await L.keyboard.press('Escape'); await until(async () => !(await wsOpen()), 2000, 30);

  console.log('\n— closing it');
  await L.mouse.click(8, 450);
  ok('a click outside it closes it', await until(async () => !(await dashOpen()), 2000, 30));
  await openFromCard();
  await L.evaluate(() => pmapSetOn(false));
  ok('switched off while open: it closes', await until(async () => !(await dashOpen()), 3000, 30));
  ok('…every answer is kept', await L.evaluate(() => state.ballLog.filter(e => e.analysis).length) === 12);

  const s = await L.evaluate(() => ({ runs: state.score.runs, wkts: state.score.wickets }));
  ok('the score is exactly what was scored', s.runs === expRuns && s.wkts === expWkts, { s, expRuns, expWkts });
  ok('no page errors', !R.errors.length, R.errors);
  await R.browser.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
